import type {
  Candle,
  LossAnalysisItem,
  LossAnalysisReport,
  LossCauseCategory,
  LossReplayDiagnosis,
  SignalRecord,
  TradeReviewReport,
  WinAnalysisItem,
} from '../../shared/types.js';

/**
 * Loss Analysis Engine.
 * Diagnoses every closed STOP LOSS HIT trade into its most likely root cause
 * without modifying live strategy parameters on small samples.
 */
export class LossAnalysisEngine {
  public analyze(signals: SignalRecord[]): LossAnalysisReport {
    const countsByCause: Record<LossCauseCategory, number> = {
      INCORRECT_DIRECTION: 0,
      PREMATURE_ENTRY: 0,
      LIQUIDITY_SWEEP: 0,
      WEAK_CONFIRMATION: 0,
      INCORRECT_SL: 0,
      NEWS_VOLATILITY: 0,
      SPREAD_OR_SLIPPAGE: 0,
      REGIME_CHANGE: 0,
    };

    const losses = signals
      .filter(
        (s) =>
          (s.decision === 'BUY' || s.decision === 'SELL') &&
          s.status === 'STOP LOSS HIT'
      )
      .sort((a, b) => b.updatedAt - a.updatedAt);

    const recentDiagnoses: LossAnalysisItem[] = [];

    for (const s of losses) {
      const cause = this.classifyLoss(s);
      countsByCause[cause] += 1;

      if (recentDiagnoses.length < 10) {
        recentDiagnoses.push({
          signalId: s.id,
          direction: s.decision as 'BUY' | 'SELL',
          createdAt: s.createdAt,
          closedAt: s.updatedAt,
          entryPrice: s.entryPrice,
          stopLoss: s.stopLoss,
          cause,
          summary: this.describeCause(cause, s),
          slMethod: s.slMethod ?? 'STRUCTURE_ADAPTIVE',
          tpMethod: s.tpMethod ?? 'STRUCTURE_TARGET',
          maeR: s.maeR ?? null,
          mfeR: s.mfeR ?? null,
        });
      }
    }

    // Detect consecutive pattern clusters (e.g., repeated SELL/BUY SL streaks or premature entries)
    const clusterWarnings: string[] = [];
    if (losses.length >= 2) {
      let sameDirStreak = 1;
      for (let i = 1; i < losses.length; i++) {
        if (losses[i].decision === losses[0].decision) sameDirStreak += 1;
        else break;
      }
      if (sameDirStreak >= 2) {
        clusterWarnings.push(
          `${sameDirStreak} consecutive ${losses[0].decision} stop-losses detected — enforce review lock & opposing S/R barrier check.`
        );
      }
    }
    if (countsByCause.PREMATURE_ENTRY >= 2) {
      clusterWarnings.push(
        `${countsByCause.PREMATURE_ENTRY} premature entries in extended PREMIUM/DISCOUNT zones — tighten 15M zone filter.`
      );
    }

    let topCause: LossCauseCategory | null = null;
    let topCount = 0;
    for (const [k, count] of Object.entries(countsByCause) as [LossCauseCategory, number][]) {
      if (count > topCount) {
        topCount = count;
        topCause = k;
      }
    }

    return {
      totalLossesAnalyzed: losses.length,
      countsByCause,
      topCause,
      recentDiagnoses,
      clusterWarnings,
    };
  }

  /**
   * Section 13: Historical Candle Loss Replay Engine.
   * Reconstructs exact MFE/MAE and candle behavior from actual SQLite candle history
   * without inventing causes when historical bars are absent.
   */
  public replayRecordedLosses(
    signals: SignalRecord[],
    candles: Candle[],
    limit = 10
  ): LossReplayDiagnosis[] {
    const losses = signals
      .filter((s) => (s.decision === 'BUY' || s.decision === 'SELL') && s.status === 'STOP LOSS HIT')
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .slice(0, limit);

    return losses.map((s) => {
      const cause = this.classifyLoss(s);
      const createdSec = Math.floor(s.createdAt / 1000);
      const updatedSec = Math.floor(s.updatedAt / 1000) + 1800;
      const traceCandles = candles.filter((c) => c.time >= createdSec && c.time <= updatedSec);
      const isBuy = s.decision === 'BUY';
      const risk = Math.max(0.1, Math.abs(s.entryPrice - s.stopLoss));

      let maxFav: number | null = null;
      let maxAdv: number | null = null;
      let slObserved = false;

      if (traceCandles.length > 0) {
        if (isBuy) {
          maxFav = Math.max(...traceCandles.map((c) => c.high));
          maxAdv = Math.min(...traceCandles.map((c) => c.low));
          slObserved = maxAdv <= s.stopLoss;
        } else {
          maxFav = Math.min(...traceCandles.map((c) => c.low));
          maxAdv = Math.max(...traceCandles.map((c) => c.high));
          slObserved = maxAdv >= s.stopLoss;
        }
      }

      const mfeR =
        maxFav !== null
          ? Number(((isBuy ? maxFav - s.entryPrice : s.entryPrice - maxFav) / risk).toFixed(2))
          : s.mfeR ?? null;
      const maeR =
        maxAdv !== null
          ? Number((-(isBuy ? s.entryPrice - maxAdv : maxAdv - s.entryPrice) / risk).toFixed(2))
          : s.maeR ?? null;

      const evidence: string[] = [this.describeCause(cause, s)];
      if (s.h1Summary) evidence.push(`1H snapshot: ${s.h1Summary}`);
      if (s.m5Summary) evidence.push(`5M snapshot: ${s.m5Summary}`);
      for (const w of (s.riskWarnings ?? []).slice(0, 3)) {
        evidence.push(`Warning at creation: ${w}`);
      }
      if (traceCandles.length === 0) {
        evidence.push('Historical M15 candles unavailable for post-entry tick replay.');
      }

      const recMap: Record<LossCauseCategory, { en: string; km: string }> = {
        INCORRECT_DIRECTION: {
          en: 'Require aligned 1H/30M direction and block entries opposing 1H or 5M CHoCH.',
          km: 'តម្រូវឱ្យ 1H/30M ស្របទិសដៅគ្នា និងបដិសេធការចូលផ្ទុយនឹង CHoCH របស់ 1H ឬ 5M។',
        },
        PREMATURE_ENTRY: {
          en: 'Reject SELL in DISCOUNT / BUY in PREMIUM when approaching opposing S/R barriers.',
          km: 'ហាម SELL ក្នុងតំបន់ DISCOUNT ឬ BUY ក្នុងតំបន់ PREMIUM ពេលជិតដល់តំបន់ Support/Resistance។',
        },
        LIQUIDITY_SWEEP: {
          en: 'Wait for sweep-and-reclaim confirmation and buffer SL past obvious pool levels.',
          km: 'រង់ចាំការបញ្ជាក់ Sweep-and-Reclaim និងដាក់ SL ហួសពីកម្រិតសាច់ប្រាក់ច្បាស់លាស់។',
        },
        WEAK_CONFIRMATION: {
          en: 'Enforce all 14 Entry Quality Gates and require ADX + displacement confirmation.',
          km: 'អនុវត្តលក្ខខណ្ឌទាំង ១៤ និងតម្រូវឱ្យមាន ADX + Displacement ច្បាស់លាស់។',
        },
        INCORRECT_SL: {
          en: 'Anchor SL behind 15M OB/Swing invalidation + ATR/spread buffer rather than tight fixed stops.',
          km: 'ដាក់ SL ខាងក្រោយ 15M OB/Swing Invalidation បូក ATR និង Spread។',
        },
        NEWS_VOLATILITY: {
          en: 'Respect high-impact event blackout window until M15 volatility stabilizes.',
          km: 'ផ្អាកជួញដូរអំឡុងម៉ោងព័ត៌មានធំ រហូតដល់ស្ថានភាពទីផ្សារ M15 មានស្ថេរភាព។',
        },
        SPREAD_OR_SLIPPAGE: {
          en: 'Verify spread <= limit and compute Net R:R after spread + slippage + commission.',
          km: 'ផ្ទៀងផ្ទាត់ Spread និងគណនា Net R:R បន្ទាប់ពីដកថ្លៃសេវាពិត។',
        },
        REGIME_CHANGE: {
          en: 'Stand aside during RANGING/choppy regime switches until new BOS confirms.',
          km: 'រង់ចាំនៅពេលទីផ្សារផ្លាស់ប្តូរចូលស្ថានភាព RANGING រហូតដល់មាន BOS ថ្មីបញ្ជាក់។',
        },
      };

      return {
        signalId: s.id,
        symbol: s.symbol,
        direction: s.decision as 'BUY' | 'SELL',
        entryPrice: s.entryPrice,
        stopLoss: s.stopLoss,
        tp1: s.tp1,
        outcome: s.status,
        reconstructedCause: cause,
        candleTrace: {
          m15BarsInspected: traceCandles.length,
          maxFavorablePrice: maxFav !== null ? Number(maxFav.toFixed(2)) : null,
          maxAdversePrice: maxAdv !== null ? Number(maxAdv.toFixed(2)) : null,
          mfeR,
          maeR,
          slHitObservedInCandles: slObserved,
        },
        evidence,
        recommendationEn: recMap[cause].en,
        recommendationKm: recMap[cause].km,
      };
    });
  }

  /**
   * Unified AI Trade Review analyzing both completed WINs (what structure worked)
   * and completed LOSSes (failure categories) without premature auto-tuning on small samples.
   */
  public analyzeCompletedTrades(signals: SignalRecord[]): TradeReviewReport {
    const lossAnalysis = this.analyze(signals);
    const wins = signals
      .filter(
        (s) =>
          (s.decision === 'BUY' || s.decision === 'SELL') &&
          (s.status === 'TP1 HIT' || s.status === 'TP2 HIT' || s.status === 'TP3 HIT')
      )
      .sort((a, b) => b.updatedAt - a.updatedAt);

    const recentWins: WinAnalysisItem[] = wins.slice(0, 10).map((s) => {
      const realizedR =
        s.status === 'TP3 HIT' ? s.rr3 || 3 : s.status === 'TP2 HIT' ? s.rr2 || 2 : s.rr1 || 1.5;
      return {
        signalId: s.id,
        symbol: s.symbol,
        direction: s.decision as 'BUY' | 'SELL',
        status: s.status,
        createdAt: s.createdAt,
        closedAt: s.updatedAt,
        entryPrice: s.entryPrice,
        realizedR: Number(realizedR.toFixed(2)),
        regime: s.marketRegimeClass ?? 'ALIGNED',
        summary: `${s.symbol} ${s.decision} @ $${s.entryPrice.toFixed(2)} reached ${s.status} (+${realizedR.toFixed(2)}R) via ${s.alignmentStatus ?? '6-TF sync'} (${s.confidenceScore}/100).`,
      };
    });

    const totalCompleted = wins.length + lossAnalysis.totalLossesAnalyzed;
    const winRate =
      totalCompleted > 0 ? Number(((wins.length / totalCompleted) * 100).toFixed(1)) : 0;
    const learningNote =
      totalCompleted < 30
        ? `Sample size ${totalCompleted} < 30 completed trades — collecting out-of-sample evidence before adjusting live thresholds.`
        : `Sample size ${totalCompleted} trades analyzed. Top failure cause: ${lossAnalysis.topCause ?? 'NONE'}.`;

    return {
      totalCompleted,
      totalWins: wins.length,
      totalLosses: lossAnalysis.totalLossesAnalyzed,
      winRate,
      recentWins,
      lossAnalysis,
      learningNote,
    };
  }

  private classifyLoss(s: SignalRecord): LossCauseCategory {
    const warningsText = (s.riskWarnings ?? []).join(' ').toLowerCase();
    const newsLower = (s.newsConditions ?? '').toLowerCase();

    if (
      warningsText.includes('news') ||
      newsLower.includes('high') ||
      newsLower.includes('extreme')
    ) {
      return 'NEWS_VOLATILITY';
    }

    if (s.spreadAtCreation > 0.6) {
      return 'SPREAD_OR_SLIPPAGE';
    }

    if (s.conflictReport?.hasConflict || s.conflictingFactors.length > 0) {
      return 'INCORRECT_DIRECTION';
    }

    if (
      s.marketRegimeClass === 'REVERSAL FORMING' ||
      s.marketRegimeClass === 'RANGING' ||
      s.marketRegimeClass === 'CONSOLIDATION'
    ) {
      return 'REGIME_CHANGE';
    }

    if (warningsText.includes('premium') || warningsText.includes('discount')) {
      return 'PREMATURE_ENTRY';
    }

    const slDist = Math.abs(s.entryPrice - s.stopLoss);
    if (slDist > 0 && slDist < 5.0) {
      return 'INCORRECT_SL';
    }

    if (s.confidenceScore < 80 || s.missingConfirmations.length > 0) {
      return 'WEAK_CONFIRMATION';
    }

    const durMin = (s.updatedAt - s.createdAt) / 60000;
    if (durMin <= 20) {
      return 'LIQUIDITY_SWEEP';
    }

    return 'INCORRECT_DIRECTION';
  }

  private describeCause(cause: LossCauseCategory, s: SignalRecord): string {
    switch (cause) {
      case 'NEWS_VOLATILITY':
        return `${s.decision} stopped out during elevated USD news volatility.`;
      case 'SPREAD_OR_SLIPPAGE':
        return `${s.decision} stopped out with wide spread ($${s.spreadAtCreation.toFixed(2)}).`;
      case 'INCORRECT_DIRECTION':
        return `${s.decision} @ ${s.entryPrice.toFixed(2)} failed against broader directional shift.`;
      case 'REGIME_CHANGE':
        return `${s.decision} failed as regime shifted (${s.marketRegimeClass ?? 'MIXED'}).`;
      case 'PREMATURE_ENTRY':
        return `${s.decision} entered in extended ${s.decision === 'BUY' ? 'PREMIUM' : 'DISCOUNT'} zone before pullback.`;
      case 'INCORRECT_SL':
        return `${s.decision} SL ($${Math.abs(s.entryPrice - s.stopLoss).toFixed(2)}) was too tight for XAUUSD noise.`;
      case 'WEAK_CONFIRMATION':
        return `${s.decision} had insufficient confirmation (${s.confidenceScore}/100).`;
      case 'LIQUIDITY_SWEEP':
        return `${s.decision} hit SL ($${s.stopLoss.toFixed(2)}) within 20m — likely stop-hunt sweep.`;
    }
  }
}
