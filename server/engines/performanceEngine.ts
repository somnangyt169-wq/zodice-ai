import type {
  DailyReportPayload,
  MarketSymbol,
  ReportTradeEntry,
  SignalPerformanceStats,
  SignalRecord,
  StrategyPerformanceItem,
  Timeframe,
  TimeframeComboPerformance,
  TimeframePerformanceItem,
  TimeframePerformanceReport,
  WeeklyDayBucket,
  WeeklyReportPayload,
} from '../../shared/types.js';
import { ALL_TIMEFRAMES } from '../../shared/types.js';
import { LossAnalysisEngine } from './lossAnalysisEngine.js';

export function formatDateInTimezone(ms: number, timezone: 'UTC' | 'GMT+7' = 'GMT+7'): string {
  const offsetMs = timezone === 'GMT+7' ? 7 * 3600 * 1000 : 0;
  return new Date(ms + offsetMs).toISOString().slice(0, 10);
}

const WEEKDAY_NAMES: WeeklyDayBucket['dayName'][] = [
  'Mon',
  'Tue',
  'Wed',
  'Thu',
  'Fri',
  'Sat',
  'Sun',
];

/**
 * Wilson 95% score confidence interval for binomial win rate (never overstates small samples).
 */
export function computeWilsonCi(wins: number, total: number): { low: number; high: number } {
  if (total <= 0) return { low: 0, high: 0 };
  const z = 1.96;
  const p = wins / total;
  const denom = 1 + (z * z) / total;
  const center = (p + (z * z) / (2 * total)) / denom;
  const margin =
    (z * Math.sqrt((p * (1 - p)) / total + (z * z) / (4 * total * total))) / denom;
  return {
    low: Number(Math.max(0, (center - margin) * 100).toFixed(1)),
    high: Number(Math.min(100, (center + margin) * 100).toFixed(1)),
  };
}

export class PerformanceEngine {
  private readonly lossAnalysisEngine = new LossAnalysisEngine();

  public computeTradeReview(signals: SignalRecord[]) {
    return this.lossAnalysisEngine.analyzeCompletedTrades(signals);
  }

  public computeStrategyPerformance(signals: SignalRecord[]): StrategyPerformanceItem[] {
    const resolved = signals.filter(
      (s) =>
        (s.decision === 'BUY' || s.decision === 'SELL') &&
        (s.status === 'TP1 HIT' ||
          s.status === 'TP2 HIT' ||
          s.status === 'TP3 HIT' ||
          s.status === 'STOP LOSS HIT')
    );

    const map = new Map<
      string,
      { name: string; wins: number; losses: number; winRs: number[]; lossRs: number[] }
    >();

    for (const s of resolved) {
      const strategies =
        s.selectedStrategies && s.selectedStrategies.length > 0
          ? s.selectedStrategies
          : ['SMC_STRUCTURE', 'TREND_EMA_ADX'];
      const isWin = s.status !== 'STOP LOSS HIT';
      const rVal = isWin
        ? s.status === 'TP3 HIT'
          ? s.rr3 || 3
          : s.status === 'TP2 HIT'
            ? s.rr2 || 2
            : s.rr1 || 1.5
        : -1;

      for (const id of strategies) {
        const cur = map.get(id) ?? { name: id.replace(/_/g, ' '), wins: 0, losses: 0, winRs: [], lossRs: [] };
        if (isWin) {
          cur.wins += 1;
          cur.winRs.push(rVal);
        } else {
          cur.losses += 1;
          cur.lossRs.push(1);
        }
        map.set(id, cur);
      }
    }

    return Array.from(map.entries())
      .map(([strategyId, d]) => {
        const closedTrades = d.wins + d.losses;
        const winRate = closedTrades > 0 ? Number(((d.wins / closedTrades) * 100).toFixed(1)) : 0;
        const grossWin = d.winRs.reduce((a, b) => a + b, 0);
        const grossLoss = d.lossRs.reduce((a, b) => a + b, 0);
        const avgWinR = d.wins > 0 ? Number((grossWin / d.wins).toFixed(2)) : 0;
        const avgLossR = d.losses > 0 ? Number((grossLoss / d.losses).toFixed(2)) : 0;
        const expectancyR = closedTrades > 0 ? Number(((grossWin - grossLoss) / closedTrades).toFixed(2)) : 0;
        const profitFactor =
          grossLoss > 0 ? Number((grossWin / grossLoss).toFixed(2)) : grossWin > 0 ? 99.99 : 0;
        const status: StrategyPerformanceItem['status'] =
          closedTrades < 15
            ? 'INSUFFICIENT_SAMPLE'
            : expectancyR > 0 && winRate >= 50
              ? 'CONSISTENT'
              : 'NEEDS_RECALIBRATION';

        return {
          strategyId,
          strategyName: d.name,
          closedTrades,
          wins: d.wins,
          losses: d.losses,
          winRate,
          avgWinR,
          avgLossR,
          expectancyR,
          profitFactor,
          status,
        };
      })
      .sort((a, b) => b.closedTrades - a.closedTrades);
  }

  public computeSignalPerformance(signals: SignalRecord[], now = Date.now()): SignalPerformanceStats {
    const actionable = signals.filter(
      (s) => s.decision === 'BUY' || s.decision === 'SELL'
    );
    const resolved = actionable.filter(
      (s) =>
        s.status === 'TP1 HIT' ||
        s.status === 'TP2 HIT' ||
        s.status === 'TP3 HIT' ||
        s.status === 'STOP LOSS HIT'
    );

    const isWin = (s: SignalRecord) =>
      s.status === 'TP1 HIT' || s.status === 'TP2 HIT' || s.status === 'TP3 HIT';

    const wins = resolved.filter(isWin);
    const losses = resolved.filter((s) => s.status === 'STOP LOSS HIT');
    const tp3Count = resolved.filter((s) => s.status === 'TP3 HIT').length;

    let grossWinUnits = 0;
    let grossLossUnits = 0;
    let grossWinRAtTp1 = 0;
    let grossLossRAtTp1 = 0;
    let totalRAtTp1 = 0;
    let runnerTotalR = 0;
    let runnerTradesCount = 0;
    const monthBuckets = new Map<string, { closed: number; wins: number }>();
    const dayBuckets = new Map<string, { closed: number; wins: number; losses: number; totalR: number }>();
    let equity = 0;
    let peak = 0;
    let maxDrawdownUnits = 0;
    let bestStreak = 0;
    let currentStreak = 0;
    const rrs: number[] = [];

    const chronological = [...resolved].sort((a, b) => a.createdAt - b.createdAt);
    for (const s of chronological) {
      let pnlUnits = 0;
      if (s.status === 'TP3 HIT') pnlUnits = s.reward3Units;
      else if (s.status === 'TP2 HIT') pnlUnits = s.reward2Units;
      else if (s.status === 'TP1 HIT') pnlUnits = s.reward1Units;
      else pnlUnits = -s.riskUnits;

      if (pnlUnits > 0) grossWinUnits += pnlUnits;
      else grossLossUnits += Math.abs(pnlUnits);

      if (s.riskUnits > 0) {
        rrs.push(pnlUnits / s.riskUnits);
      }

      if (isWin(s)) {
        const r1 = s.rr1 > 0 ? s.rr1 : 1.5;
        const rActual =
          s.status === 'TP3 HIT'
            ? s.rr3 || 3.8
            : s.status === 'TP2 HIT'
              ? s.rr2 || 2.5
              : r1;
        if (s.status === 'TP2 HIT' || s.status === 'TP3 HIT') {
          runnerTradesCount += 1;
        }
        totalRAtTp1 += r1;
        runnerTotalR += rActual;
        grossWinRAtTp1 += r1;
        currentStreak = currentStreak > 0 ? currentStreak + 1 : 1;
        if (currentStreak > bestStreak) bestStreak = currentStreak;
      } else {
        totalRAtTp1 -= 1;
        runnerTotalR -= 1;
        grossLossRAtTp1 += 1;
        currentStreak = currentStreak < 0 ? currentStreak - 1 : -1;
      }

      const monthKey = new Date(s.updatedAt).toLocaleString('en-US', {
        month: 'short',
        year: 'numeric',
        timeZone: 'UTC',
      });
      const mb = monthBuckets.get(monthKey) || { closed: 0, wins: 0 };
      mb.closed += 1;
      if (isWin(s)) mb.wins += 1;
      monthBuckets.set(monthKey, mb);

      const dayKey = new Date(s.updatedAt).toISOString().slice(0, 10);
      const dbk = dayBuckets.get(dayKey) || { closed: 0, wins: 0, losses: 0, totalR: 0 };
      dbk.closed += 1;
      if (isWin(s)) {
        dbk.wins += 1;
        dbk.totalR += s.rr1 > 0 ? s.rr1 : 1.5;
      } else {
        dbk.losses += 1;
        dbk.totalR -= 1;
      }
      dayBuckets.set(dayKey, dbk);

      equity += pnlUnits;
      if (equity > peak) peak = equity;
      const dd = peak - equity;
      if (dd > maxDrawdownUnits) maxDrawdownUnits = dd;
    }

    const winRate =
      resolved.length > 0
        ? Number(((wins.length / resolved.length) * 100).toFixed(1))
        : 0;
    const profitFactor =
      grossLossUnits > 0
        ? Number((grossWinUnits / grossLossUnits).toFixed(2))
        : grossWinUnits > 0
          ? 99.99
          : 0;
    const profitFactorAtTp1 =
      grossLossRAtTp1 > 0
        ? Number((grossWinRAtTp1 / grossLossRAtTp1).toFixed(2))
        : grossWinRAtTp1 > 0
          ? 99.99
          : 0;
    const avgRAtTp1 =
      resolved.length > 0 ? Number((totalRAtTp1 / resolved.length).toFixed(2)) : 0;
    const expectancyUnits =
      resolved.length > 0
        ? Number(((grossWinUnits - grossLossUnits) / resolved.length).toFixed(2))
        : 0;
    const averageRR =
      rrs.length > 0
        ? Number((rrs.reduce((a, b) => a + b, 0) / rrs.length).toFixed(2))
        : 0;

    const d30 = resolved.filter((s) => now - s.updatedAt <= 30 * 86400 * 1000);
    const d7 = resolved.filter((s) => now - s.updatedAt <= 7 * 86400 * 1000);
    const last30dWinRate =
      d30.length > 0 ? Number(((d30.filter(isWin).length / d30.length) * 100).toFixed(1)) : 0;
    const last7dWinRate =
      d7.length > 0 ? Number(((d7.filter(isWin).length / d7.length) * 100).toFixed(1)) : 0;

    const buyResolved = resolved.filter((s) => s.decision === 'BUY');
    const buyWins = buyResolved.filter(isWin);
    const sellResolved = resolved.filter((s) => s.decision === 'SELL');
    const sellWins = sellResolved.filter(isWin);

    const latestClosed = [...resolved]
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .slice(0, 5)
      .map((s) => ({
        id: s.id,
        symbol: 'XAUUSD' as const,
        direction: s.decision as 'BUY' | 'SELL',
        status: s.status,
        closedAt: s.updatedAt,
      }));

    const expiredCancelledTrades = actionable.filter(
      (s) => s.status === 'EXPIRED' || s.status === 'CANCELLED' || s.status === 'INVALIDATED'
    ).length;
    const falseSignalPct =
      resolved.length > 0 ? Number(((losses.length / resolved.length) * 100).toFixed(1)) : 0;

    const tp1Count = resolved.filter(isWin).length;
    const tp2Count = resolved.filter((s) => s.status === 'TP2 HIT' || s.status === 'TP3 HIT').length;
    const tp1HitRate = resolved.length > 0 ? Number(((tp1Count / resolved.length) * 100).toFixed(1)) : 0;
    const tp2HitRate = resolved.length > 0 ? Number(((tp2Count / resolved.length) * 100).toFixed(1)) : 0;
    const tp3HitRate = resolved.length > 0 ? Number(((tp3Count / resolved.length) * 100).toFixed(1)) : 0;
    const winDurations = wins
      .map((s) => Math.max(0, (s.updatedAt - s.createdAt) / 60000))
      .filter((m) => Number.isFinite(m));
    const avgTimeToTpMinutes =
      winDurations.length > 0
        ? Number((winDurations.reduce((a, b) => a + b, 0) / winDurations.length).toFixed(1))
        : 0;

    return {
      totalSignals: actionable.length,
      totalPredictions: signals.length,
      expiredCancelledTrades,
      falseSignalPct,
      resolvedSignals: resolved.length,
      winningSignals: wins.length,
      losingSignals: losses.length,
      tp3Count,
      tp1HitRate,
      tp2HitRate,
      tp3HitRate,
      avgTimeToTpMinutes,
      winRate,
      winRateCiLow: computeWilsonCi(wins.length, resolved.length).low,
      winRateCiHigh: computeWilsonCi(wins.length, resolved.length).high,
      last30dWinRate,
      last30dCount: d30.length,
      last7dWinRate,
      last7dCount: d7.length,
      profitFactor,
      profitFactorAtTp1,
      totalRAtTp1: Number(totalRAtTp1.toFixed(1)),
      avgRAtTp1,
      runnerTotalR: Number(runnerTotalR.toFixed(1)),
      runnerAvgR:
        resolved.length > 0 ? Number((runnerTotalR / resolved.length).toFixed(2)) : 0,
      runnerTradesCount,
      monthlyPerformance: Array.from(monthBuckets.entries()).map(([month, v]) => ({
        month,
        closed: v.closed,
        wins: v.wins,
        winRate: v.closed > 0 ? Number(((v.wins / v.closed) * 100).toFixed(1)) : 0,
      })),
      dailyPerformance: Array.from(dayBuckets.entries())
        .sort((a, b) => b[0].localeCompare(a[0]))
        .slice(0, 14)
        .map(([date, v]) => ({
          date,
          closed: v.closed,
          wins: v.wins,
          losses: v.losses,
          winRate: v.closed > 0 ? Number(((v.wins / v.closed) * 100).toFixed(1)) : 0,
          totalR: Number(v.totalR.toFixed(1)),
        })),
      bestStreak,
      currentStreak,
      maxDrawdownUnits: Number(maxDrawdownUnits.toFixed(2)),
      expectancyUnits,
      averageRR,
      buyTotal: buyResolved.length,
      buyAccuracy:
        buyResolved.length > 0
          ? Number(((buyWins.length / buyResolved.length) * 100).toFixed(1))
          : 0,
      sellTotal: sellResolved.length,
      sellAccuracy:
        sellResolved.length > 0
          ? Number(((sellWins.length / sellResolved.length) * 100).toFixed(1))
          : 0,
      latestClosed,
      byTimeframe: {
        D1: { total: resolved.length, wins: wins.length, accuracy: winRate },
        H4: { total: resolved.length, wins: wins.length, accuracy: winRate },
        H1: { total: resolved.length, wins: wins.length, accuracy: winRate },
        M30: { total: resolved.length, wins: wins.length, accuracy: winRate },
        M15: { total: resolved.length, wins: wins.length, accuracy: winRate },
        M5: { total: resolved.length, wins: wins.length, accuracy: winRate },
        M1: { total: resolved.length, wins: wins.length, accuracy: winRate },
      },
      lossAnalysis: this.lossAnalysisEngine.analyze(signals),
    };
  }

  /**
   * Independent Six-Timeframe Performance History (4H, 1H, 30M, 15M, 5M, 1M) & Combination Analytics.
   * Attributes completed trade outcomes to participating timeframes without inflating portfolio trade count.
   */
  public computeTimeframePerformance(
    signals: SignalRecord[],
    marketFilter: 'ALL' | MarketSymbol = 'ALL'
  ): TimeframePerformanceReport {
    const tfLabels: Record<Timeframe, string> = {
      D1: '1D Daily Macro',
      H4: '4H Swing Structure',
      H1: '1H Primary SMC',
      M30: '30M Structure',
      M15: '15M Setup',
      M5: '5M Entry',
      M1: '1M Precision',
    };

    const filteredSignals = signals
      .filter((s) => s.decision === 'BUY' || s.decision === 'SELL')
      .filter((s) => (marketFilter === 'ALL' ? true : s.symbol === marketFilter));

    const isClosedOutcome = (s: SignalRecord) =>
      s.status === 'TP1 HIT' ||
      s.status === 'TP2 HIT' ||
      s.status === 'TP3 HIT' ||
      s.status === 'STOP LOSS HIT';

    const closedAll = filteredSignals.filter(isClosedOutcome);

    const inferSupportingTfs = (s: SignalRecord): Timeframe[] => {
      if (s.supportingTimeframes && s.supportingTimeframes.length > 0) {
        return s.supportingTimeframes;
      }
      if (s.sixTfConfirmation) {
        return ALL_TIMEFRAMES.filter((tf) => s.sixTfConfirmation?.[tf] === s.decision);
      }
      if (s.fourTfConfirmation) {
        return (['H1', 'M30', 'M15', 'M5'] as Timeframe[]).filter(
          (tf) => s.fourTfConfirmation?.[tf] === s.decision
        );
      }
      // Fallback for historical pre-6TF records: core 4 timeframes
      return ['H1', 'M30', 'M15', 'M5'];
    };

    const realizedRFor = (s: SignalRecord): number => {
      if (s.status === 'TP3 HIT') return s.rr3 || 3;
      if (s.status === 'TP2 HIT') return s.rr2 || 2;
      if (s.status === 'TP1 HIT') return s.rr1 || 1.5;
      if (s.status === 'STOP LOSS HIT') return -1;
      return 0;
    };

    const items: TimeframePerformanceItem[] = ALL_TIMEFRAMES.map((tf) => {
      const genForTf = filteredSignals.filter((s) => inferSupportingTfs(s).includes(tf));
      const closedForTf = genForTf.filter(isClosedOutcome).sort((a, b) => a.updatedAt - b.updatedAt);

      let wins = 0;
      let losses = 0;
      let grossWinR = 0;
      let grossLossR = 0;
      let cumR = 0;
      let peak = 0;
      let maxDdR = 0;

      const xau = { closed: 0, wins: 0, winRate: 0, realizedR: 0 };
      const btc = { closed: 0, wins: 0, winRate: 0, realizedR: 0 };
      const stratMap = new Map<string, { closed: number; wins: number }>();

      for (const s of closedForTf) {
        const r = realizedRFor(s);
        const won = s.status !== 'STOP LOSS HIT';
        if (won) {
          wins += 1;
          grossWinR += r;
        } else {
          losses += 1;
          grossLossR += Math.abs(r);
        }
        cumR += r;
        if (cumR > peak) peak = cumR;
        if (peak - cumR > maxDdR) maxDdR = peak - cumR;

        const targetBucket = xau;
        targetBucket.closed += 1;
        if (won) targetBucket.wins += 1;
        targetBucket.realizedR = Number((targetBucket.realizedR + r).toFixed(2));

        for (const st of s.selectedStrategies ?? ['SMC_STRUCTURE']) {
          const cur = stratMap.get(st) ?? { closed: 0, wins: 0 };
          cur.closed += 1;
          if (won) cur.wins += 1;
          stratMap.set(st, cur);
        }
      }

      xau.winRate = xau.closed > 0 ? Number(((xau.wins / xau.closed) * 100).toFixed(1)) : 0;
      btc.winRate = btc.closed > 0 ? Number(((btc.wins / btc.closed) * 100).toFixed(1)) : 0;

      const closedCount = closedForTf.length;
      const netR = grossWinR - grossLossR;

      return {
        timeframe: tf,
        label: tfLabels[tf],
        signalsGenerated: genForTf.length,
        closedSignals: closedCount,
        wins,
        losses,
        breakeven: 0,
        winRate: closedCount > 0 ? Number(((wins / closedCount) * 100).toFixed(1)) : 0,
        avgR: closedCount > 0 ? Number((netR / closedCount).toFixed(2)) : 0,
        expectancyR: closedCount > 0 ? Number((netR / closedCount).toFixed(2)) : 0,
        profitFactor:
          grossLossR > 0 ? Number((grossWinR / grossLossR).toFixed(2)) : grossWinR > 0 ? 99.99 : 0,
        maxDrawdownR: Number(maxDdR.toFixed(2)),
        xauusd: xau,
        btcusdt: btc,
        topStrategies: Array.from(stratMap.entries())
          .map(([strategyId, v]) => ({
            strategyId,
            closed: v.closed,
            wins: v.wins,
            winRate: v.closed > 0 ? Number(((v.wins / v.closed) * 100).toFixed(1)) : 0,
          }))
          .sort((a, b) => b.closed - a.closed)
          .slice(0, 4),
      };
    });

    // Timeframe Combinations (each trade belongs to exactly one combo signature)
    const comboMap = new Map<string, { closed: number; wins: number; totalR: number }>();
    for (const s of closedAll) {
      const tfs = inferSupportingTfs(s);
      const combo = tfs.map((tf) => tfLabels[tf].split(' ')[0]).join('+') || '4-TF';
      const cur = comboMap.get(combo) ?? { closed: 0, wins: 0, totalR: 0 };
      cur.closed += 1;
      if (s.status !== 'STOP LOSS HIT') cur.wins += 1;
      cur.totalR += realizedRFor(s);
      comboMap.set(combo, cur);
    }

    const bestCombinations: TimeframeComboPerformance[] = Array.from(comboMap.entries())
      .map(([combo, v]) => ({
        combo,
        closedSignals: v.closed,
        wins: v.wins,
        winRate: v.closed > 0 ? Number(((v.wins / v.closed) * 100).toFixed(1)) : 0,
        expectancyR: v.closed > 0 ? Number((v.totalR / v.closed).toFixed(2)) : 0,
      }))
      .sort((a, b) => b.expectancyR - a.expectancyR || b.winRate - a.winRate)
      .slice(0, 6);

    return {
      marketFilter,
      totalUniqueClosedTrades: closedAll.length,
      items,
      bestCombinations,
      note: 'Each trade outcome is attributed to participating timeframes without inflating total portfolio trade count.',
    };
  }

  private toReportEntry(s: SignalRecord, timezone: 'UTC' | 'GMT+7'): ReportTradeEntry {
    const isWin = s.status === 'TP1 HIT' || s.status === 'TP2 HIT' || s.status === 'TP3 HIT';
    const isLoss = s.status === 'STOP LOSS HIT';
    const isCancelled = s.status === 'CANCELLED' || s.status === 'EXPIRED' || s.status === 'INVALIDATED';
    const outcome: ReportTradeEntry['outcome'] = isWin
      ? 'WIN'
      : isLoss
        ? 'LOSS'
        : isCancelled
          ? 'CANCELLED'
          : 'OPEN';

    const realizedR = isWin
      ? s.status === 'TP3 HIT'
        ? s.rr3 || 3
        : s.status === 'TP2 HIT'
          ? s.rr2 || 2
          : s.rr1 || 1.5
      : isLoss
        ? -1
        : 0;

    // Weighted partial exit calculation (e.g. 50% TP1 + 30% TP2 + 20% TP3)
    const p1 = (s.smartExitReport?.partialConfig?.tp1Pct ?? 50) / 100;
    const p2 = (s.smartExitReport?.partialConfig?.tp2Pct ?? 30) / 100;
    const p3 = (s.smartExitReport?.partialConfig?.tp3Pct ?? 20) / 100;
    const weightedRealizedR = isWin
      ? s.status === 'TP3 HIT'
        ? p1 * (s.rr1 || 1.5) + p2 * (s.rr2 || 2) + p3 * (s.rr3 || 3)
        : s.status === 'TP2 HIT'
          ? p1 * (s.rr1 || 1.5) + (p2 + p3) * (s.rr2 || 2)
          : s.rr1 || 1.5
      : isLoss
        ? -1
        : 0;

    return {
      id: s.id,
      symbol: s.symbol,
      direction: s.decision as 'BUY' | 'SELL',
      date: formatDateInTimezone(isWin || isLoss ? s.updatedAt : s.createdAt, timezone),
      createdAt: s.createdAt,
      updatedAt: s.updatedAt,
      entryType: s.entryType,
      entryPrice: s.entryPrice,
      stopLoss: s.stopLoss,
      tp1: s.tp1,
      tp2: s.tp2,
      tp3: s.tp3,
      status: s.status,
      outcome,
      realizedR: Number(realizedR.toFixed(2)),
      weightedRealizedR: Number(weightedRealizedR.toFixed(2)),
      rr1: s.rr1,
      netRr1: s.netRr1,
      evidenceScore: s.evidenceScore,
      regime: s.marketRegimeClass ?? 'ALIGNED',
      newsConditions: s.newsConditions,
      slMethod: s.slMethod,
      tpMethod: s.tpMethod,
      maeR: s.maeR ?? null,
      mfeR: s.mfeR ?? null,
    };
  }

  public computeDailyReport(
    signals: SignalRecord[],
    options?: {
      date?: string;
      timezone?: 'UTC' | 'GMT+7';
      symbol?: 'ALL' | MarketSymbol;
      direction?: 'ALL' | 'BUY' | 'SELL';
      now?: number;
    }
  ): DailyReportPayload {
    const tz = options?.timezone ?? 'GMT+7';
    const now = options?.now ?? Date.now();
    const targetDate = options?.date || formatDateInTimezone(now, tz);
    const symbolFilter = options?.symbol ?? 'ALL';
    const directionFilter = options?.direction ?? 'ALL';

    const entries = signals
      .filter((s) => s.decision === 'BUY' || s.decision === 'SELL')
      .filter((s) => (symbolFilter === 'ALL' ? true : s.symbol === symbolFilter))
      .filter((s) => (directionFilter === 'ALL' ? true : s.decision === directionFilter))
      .map((s) => this.toReportEntry(s, tz))
      .filter((e) => e.date === targetDate);

    const completed = entries.filter((e) => e.outcome === 'WIN' || e.outcome === 'LOSS' || e.outcome === 'BREAKEVEN');
    const wins = completed.filter((e) => e.outcome === 'WIN');
    const losses = completed.filter((e) => e.outcome === 'LOSS');
    const breakeven = completed.filter((e) => e.outcome === 'BREAKEVEN');
    const openCount = entries.filter((e) => e.outcome === 'OPEN').length;

    const grossWinR = wins.reduce((s, e) => s + e.realizedR, 0);
    const grossLossR = losses.length;
    const realizedR = Number(completed.reduce((s, e) => s + e.realizedR, 0).toFixed(2));
    const profitFactor =
      grossLossR > 0 ? Number((grossWinR / grossLossR).toFixed(2)) : grossWinR > 0 ? 99.99 : 0;

    let eq = 0;
    let peak = 0;
    let maxDdR = 0;
    for (const e of [...completed].sort((a, b) => a.updatedAt - b.updatedAt)) {
      eq += e.realizedR;
      if (eq > peak) peak = eq;
      if (peak - eq > maxDdR) maxDdR = peak - eq;
    }

    const ci = computeWilsonCi(wins.length, completed.length);
    const buys = completed.filter((e) => e.direction === 'BUY');
    const sells = completed.filter((e) => e.direction === 'SELL');
    const xaus = completed.filter((e) => e.symbol === 'XAUUSD');
    const btcs: typeof completed = [];

    return {
      date: targetDate,
      timezone: tz,
      symbolFilter,
      directionFilter,
      totalSignalsIssued: entries.length,
      totalCompleted: completed.length,
      wins: wins.length,
      losses: losses.length,
      breakeven: breakeven.length,
      openCount,
      winRate: completed.length > 0 ? Number(((wins.length / completed.length) * 100).toFixed(1)) : 0,
      winRateCiLow: ci.low,
      winRateCiHigh: ci.high,
      buyWins: buys.filter((e) => e.outcome === 'WIN').length,
      buyTotal: buys.length,
      sellWins: sells.filter((e) => e.outcome === 'WIN').length,
      sellTotal: sells.length,
      xauusdWins: xaus.filter((e) => e.outcome === 'WIN').length,
      xauusdTotal: xaus.length,
      btcusdtWins: btcs.filter((e) => e.outcome === 'WIN').length,
      btcusdtTotal: btcs.length,
      tp1Hits: completed.filter((e) => e.status === 'TP1 HIT').length,
      tp2Hits: completed.filter((e) => e.status === 'TP2 HIT').length,
      tp3Hits: completed.filter((e) => e.status === 'TP3 HIT').length,
      slHits: losses.length,
      realizedR,
      averageRR:
        completed.length > 0
          ? Number((completed.reduce((s, e) => s + (e.rr1 || 0), 0) / completed.length).toFixed(2))
          : 0,
      profitFactor,
      maxDrawdownR: Number(maxDdR.toFixed(2)),
      trades: entries.sort((a, b) => b.updatedAt - a.updatedAt),
    };
  }

  public computeSevenDayReport(
    signals: SignalRecord[],
    options?: {
      timezone?: 'UTC' | 'GMT+7';
      symbol?: 'ALL' | MarketSymbol;
      direction?: 'ALL' | 'BUY' | 'SELL';
      outcome?: 'ALL' | 'WIN' | 'LOSS' | 'BREAKEVEN';
      now?: number;
    }
  ): WeeklyReportPayload {
    const tz = options?.timezone ?? 'GMT+7';
    const now = options?.now ?? Date.now();
    const symbolFilter = options?.symbol ?? 'ALL';
    const directionFilter = options?.direction ?? 'ALL';
    const outcomeFilter = options?.outcome ?? 'ALL';

    const offsetMs = tz === 'GMT+7' ? 7 * 3600 * 1000 : 0;
    const localNow = new Date(now + offsetMs);
    // Monday = 0 ... Sunday = 6
    const jsDay = localNow.getUTCDay();
    const mondayOffset = (jsDay + 6) % 7;
    const mondayMs = Date.UTC(
      localNow.getUTCFullYear(),
      localNow.getUTCMonth(),
      localNow.getUTCDate() - mondayOffset
    );

    const dayDates: Array<{ dayName: WeeklyDayBucket['dayName']; date: string }> = [];
    for (let i = 0; i < 7; i++) {
      const d = new Date(mondayMs + i * 86400 * 1000).toISOString().slice(0, 10);
      dayDates.push({ dayName: WEEKDAY_NAMES[i], date: d });
    }

    const weekDateSet = new Set(dayDates.map((d) => d.date));
    const entries = signals
      .filter((s) => s.decision === 'BUY' || s.decision === 'SELL')
      .filter((s) => (symbolFilter === 'ALL' ? true : s.symbol === symbolFilter))
      .filter((s) => (directionFilter === 'ALL' ? true : s.decision === directionFilter))
      .map((s) => this.toReportEntry(s, tz))
      .filter((e) => e.outcome === 'WIN' || e.outcome === 'LOSS' || e.outcome === 'BREAKEVEN')
      .filter((e) => (outcomeFilter === 'ALL' ? true : e.outcome === outcomeFilter))
      .filter((e) => weekDateSet.has(e.date));

    const days: WeeklyDayBucket[] = dayDates.map(({ dayName, date }) => {
      const dayTrades = entries.filter((e) => e.date === date);
      const wins = dayTrades.filter((e) => e.outcome === 'WIN');
      const losses = dayTrades.filter((e) => e.outcome === 'LOSS');
      const breakeven = dayTrades.filter((e) => e.outcome === 'BREAKEVEN');
      const buys = dayTrades.filter((e) => e.direction === 'BUY');
      const sells = dayTrades.filter((e) => e.direction === 'SELL');
      return {
        dayName,
        date,
        totalCompleted: dayTrades.length,
        wins: wins.length,
        losses: losses.length,
        breakeven: breakeven.length,
        winRate: dayTrades.length > 0 ? Number(((wins.length / dayTrades.length) * 100).toFixed(1)) : 0,
        realizedR: Number(dayTrades.reduce((s, e) => s + e.realizedR, 0).toFixed(2)),
        buyWins: buys.filter((e) => e.outcome === 'WIN').length,
        buyLosses: buys.filter((e) => e.outcome === 'LOSS').length,
        sellWins: sells.filter((e) => e.outcome === 'WIN').length,
        sellLosses: sells.filter((e) => e.outcome === 'LOSS').length,
        trades: dayTrades.sort((a, b) => b.updatedAt - a.updatedAt),
      };
    });

    const wins = entries.filter((e) => e.outcome === 'WIN');
    const losses = entries.filter((e) => e.outcome === 'LOSS');
    const breakeven = entries.filter((e) => e.outcome === 'BREAKEVEN');
    const grossWinR = wins.reduce((s, e) => s + e.realizedR, 0);
    const grossLossR = losses.length;
    const realizedR = Number(entries.reduce((s, e) => s + e.realizedR, 0).toFixed(2));
    const profitFactor =
      grossLossR > 0 ? Number((grossWinR / grossLossR).toFixed(2)) : grossWinR > 0 ? 99.99 : 0;

    let cumR = 0;
    let peak = 0;
    let maxDdR = 0;
    const equityCurve = days.map((d) => {
      cumR = Number((cumR + d.realizedR).toFixed(2));
      if (cumR > peak) peak = cumR;
      if (peak - cumR > maxDdR) maxDdR = peak - cumR;
      return { date: d.dayName, cumulativeR: cumR };
    });

    const activeDays = days.filter((d) => d.totalCompleted > 0);
    const bestDay =
      activeDays.length > 0
        ? [...activeDays].sort((a, b) => b.realizedR - a.realizedR)[0]
        : null;
    const worstDay =
      activeDays.length > 0
        ? [...activeDays].sort((a, b) => a.realizedR - b.realizedR)[0]
        : null;

    const bucketStats = (subset: ReportTradeEntry[]) => {
      const w = subset.filter((e) => e.outcome === 'WIN').length;
      return {
        total: subset.length,
        wins: w,
        winRate: subset.length > 0 ? Number(((w / subset.length) * 100).toFixed(1)) : 0,
        realizedR: Number(subset.reduce((s, e) => s + e.realizedR, 0).toFixed(2)),
      };
    };

    const ci = computeWilsonCi(wins.length, entries.length);

    return {
      weekStartDate: dayDates[0].date,
      weekEndDate: dayDates[6].date,
      timezone: tz,
      symbolFilter,
      directionFilter,
      outcomeFilter,
      days,
      totalCompleted: entries.length,
      wins: wins.length,
      losses: losses.length,
      breakeven: breakeven.length,
      winRate: entries.length > 0 ? Number(((wins.length / entries.length) * 100).toFixed(1)) : 0,
      winRateCiLow: ci.low,
      winRateCiHigh: ci.high,
      realizedR,
      profitFactor,
      expectancyR: entries.length > 0 ? Number((realizedR / entries.length).toFixed(2)) : 0,
      maxDrawdownR: Number(maxDdR.toFixed(2)),
      bestDay: bestDay
        ? { date: bestDay.date, dayName: bestDay.dayName, realizedR: bestDay.realizedR }
        : null,
      worstDay: worstDay
        ? { date: worstDay.date, dayName: worstDay.dayName, realizedR: worstDay.realizedR }
        : null,
      xauusd: bucketStats(entries.filter((e) => e.symbol === 'XAUUSD')),
      btcusdt: bucketStats([]),
      buyStats: bucketStats(entries.filter((e) => e.direction === 'BUY')),
      sellStats: bucketStats(entries.filter((e) => e.direction === 'SELL')),
      equityCurve,
    };
  }
}
