import type {
  IndicatorSnapshot,
  MarketRegimeClass,
  SignalRecord,
  SmartExitReport,
  SmartTpTarget,
  Timeframe,
  TimeframeAnalysis,
  UserPreferences,
} from '../../shared/types.js';

export interface SmartTpInput {
  isBuy: boolean;
  entryPrice: number;
  entryZoneLow: number;
  entryZoneHigh: number;
  stopLoss: number;
  spreadCost: number;
  tickSize?: number;
  analyses: Record<Timeframe, TimeframeAnalysis | null>;
  indicators: Record<Timeframe, IndicatorSnapshot | null>;
  regime: MarketRegimeClass;
  newsRisk: 'LOW' | 'MEDIUM' | 'HIGH' | 'EXTREME';
  preferences: UserPreferences;
  historicalSignals: SignalRecord[];
}

interface CandidateLevel {
  price: number;
  tf: Timeframe;
  label: string;
  isBarrier?: boolean;
}

/**
 * ZODICE AI — Smart Take Profit Intelligence Engine.
 * Selects structure-backed, ATR-validated TP1 (nearest realistic), TP2 (secondary),
 * and optional TP3 (extended) targets instead of blind fixed R:R multipliers.
 */
export class SmartTakeProfitEngine {
  private roundPrice(price: number, tickSize = 0.01): number {
    const step = tickSize > 0 ? tickSize : 0.01;
    const rounded = Math.round(price / step) * step;
    return Number(rounded.toFixed(2));
  }

  private collectTargets(
    isBuy: boolean,
    refPrice: number,
    tfs: Timeframe[],
    analyses: Record<Timeframe, TimeframeAnalysis | null>,
    spreadCost: number
  ): CandidateLevel[] {
    const out: CandidateLevel[] = [];
    const buffer = Math.max(0.2, spreadCost * 1.2);

    for (const tf of tfs) {
      const a = analyses[tf];
      if (!a) continue;

      for (const l of a.liquidityLevels) {
        const validDir = isBuy
          ? (l.type === 'BSL' || l.type === 'EQH') && l.price > refPrice
          : (l.type === 'SSL' || l.type === 'EQL') && l.price < refPrice;
        if (validDir) {
          out.push({
            price: isBuy ? l.price - buffer * 0.5 : l.price + buffer * 0.5,
            tf,
            label: `${tf} ${l.label}`,
          });
        }
      }

      for (const s of a.swings) {
        const validSwing = isBuy
          ? s.type === 'HIGH' && s.price > refPrice
          : s.type === 'LOW' && s.price < refPrice;
        if (validSwing) {
          out.push({
            price: isBuy ? s.price - buffer * 0.5 : s.price + buffer * 0.5,
            tf,
            label: `${tf} Swing ${s.type} $${s.price.toFixed(2)}`,
          });
        }
      }

      for (const ob of a.orderBlocks) {
        if (ob.mitigated) continue;
        if (isBuy && ob.direction === 'BEARISH' && ob.bottom > refPrice) {
          out.push({
            price: ob.bottom - buffer,
            tf,
            label: `${tf} Pre-Bearish OB ($${ob.bottom.toFixed(2)})`,
            isBarrier: true,
          });
        } else if (!isBuy && ob.direction === 'BULLISH' && ob.top < refPrice) {
          out.push({
            price: ob.top + buffer,
            tf,
            label: `${tf} Pre-Bullish OB ($${ob.top.toFixed(2)})`,
            isBarrier: true,
          });
        }
      }

      for (const fvg of a.fvgs) {
        if (fvg.filled) continue;
        if (isBuy && fvg.direction === 'BEARISH' && fvg.bottom > refPrice) {
          out.push({
            price: fvg.bottom - buffer * 0.5,
            tf,
            label: `${tf} Bearish FVG ($${fvg.bottom.toFixed(2)})`,
          });
        } else if (!isBuy && fvg.direction === 'BULLISH' && fvg.top < refPrice) {
          out.push({
            price: fvg.top + buffer * 0.5,
            tf,
            label: `${tf} Bullish FVG ($${fvg.top.toFixed(2)})`,
          });
        }
      }

      for (const sr of a.srZones ?? []) {
        if (isBuy && sr.type === 'RESISTANCE' && sr.bottom > refPrice) {
          out.push({
            price: sr.bottom - buffer,
            tf,
            label: `${tf} Resistance ($${sr.bottom.toFixed(2)})`,
            isBarrier: true,
          });
        } else if (!isBuy && sr.type === 'SUPPORT' && sr.top < refPrice) {
          out.push({
            price: sr.top + buffer,
            tf,
            label: `${tf} Support ($${sr.top.toFixed(2)})`,
            isBarrier: true,
          });
        }
      }

      for (const sd of a.supplyDemandZones ?? []) {
        if (sd.status === 'BROKEN') continue;
        if (isBuy && sd.type === 'SUPPLY' && sd.bottom > refPrice) {
          out.push({
            price: sd.bottom - buffer,
            tf,
            label: `${tf} Supply Zone ($${sd.bottom.toFixed(2)})`,
            isBarrier: true,
          });
        } else if (!isBuy && sd.type === 'DEMAND' && sd.top < refPrice) {
          out.push({
            price: sd.top + buffer,
            tf,
            label: `${tf} Demand Zone ($${sd.top.toFixed(2)})`,
            isBarrier: true,
          });
        }
      }

      // Include PDH/PDL/PWH/PWL liquidity targets
      const li = a.liquidityIntelligence;
      if (li) {
        if (isBuy) {
          if (li.previousDayHigh && li.previousDayHigh > refPrice) {
            out.push({ price: li.previousDayHigh - buffer * 0.5, tf, label: `${tf} PDH ($${li.previousDayHigh.toFixed(2)})` });
          }
          if (li.previousWeekHigh && li.previousWeekHigh > refPrice) {
            out.push({ price: li.previousWeekHigh - buffer * 0.5, tf, label: `${tf} PWH ($${li.previousWeekHigh.toFixed(2)})` });
          }
        } else {
          if (li.previousDayLow && li.previousDayLow < refPrice) {
            out.push({ price: li.previousDayLow + buffer * 0.5, tf, label: `${tf} PDL ($${li.previousDayLow.toFixed(2)})` });
          }
          if (li.previousWeekLow && li.previousWeekLow < refPrice) {
            out.push({ price: li.previousWeekLow + buffer * 0.5, tf, label: `${tf} PWL ($${li.previousWeekLow.toFixed(2)})` });
          }
        }
      }
    }

    return out.sort((a, b) => (isBuy ? a.price - b.price : b.price - a.price));
  }

  private computeHitRates(historicalSignals: SignalRecord[]) {
    const resolved = historicalSignals.filter(
      (s) =>
        (s.decision === 'BUY' || s.decision === 'SELL') &&
        (s.status === 'TP1 HIT' ||
          s.status === 'TP2 HIT' ||
          s.status === 'TP3 HIT' ||
          s.status === 'STOP LOSS HIT')
    );
    const n = resolved.length;
    if (n === 0) {
      return {
        tp1: { ratePct: null, sampleSize: 0, note: 'No closed signals yet' },
        tp2: { ratePct: null, sampleSize: 0, note: 'No closed signals yet' },
        tp3: { ratePct: null, sampleSize: 0, note: 'No closed signals yet' },
      };
    }
    const tp1Hits = resolved.filter(
      (s) => s.status === 'TP1 HIT' || s.status === 'TP2 HIT' || s.status === 'TP3 HIT'
    ).length;
    const tp2Hits = resolved.filter(
      (s) => s.status === 'TP2 HIT' || s.status === 'TP3 HIT'
    ).length;
    const tp3Hits = resolved.filter((s) => s.status === 'TP3 HIT').length;

    return {
      tp1: {
        ratePct: Number(((tp1Hits / n) * 100).toFixed(1)),
        sampleSize: n,
        note: `${tp1Hits}/${n} closed signals reached TP1`,
      },
      tp2: {
        ratePct: Number(((tp2Hits / n) * 100).toFixed(1)),
        sampleSize: n,
        note: `${tp2Hits}/${n} closed signals reached TP2`,
      },
      tp3: {
        ratePct: Number(((tp3Hits / n) * 100).toFixed(1)),
        sampleSize: n,
        note: `${tp3Hits}/${n} closed signals reached TP3`,
      },
    };
  }

  public calculate(input: SmartTpInput): SmartExitReport {
    const {
      isBuy,
      entryPrice,
      entryZoneLow,
      entryZoneHigh,
      stopLoss,
      spreadCost,
      tickSize = 0.01,
      analyses,
      indicators,
      regime,
      newsRisk,
      preferences,
      historicalSignals,
    } = input;

    const m5Atr = indicators.M5?.atr ?? 3.0;
    const m15Atr = indicators.M15?.atr ?? m5Atr * 1.4;
    const m30Atr = indicators.M30?.atr ?? m15Atr * 1.3;
    const h1Atr = indicators.H1?.atr ?? m30Atr * 1.3;

    const riskUnits = Number(Math.max(0.5, Math.abs(entryPrice - stopLoss)).toFixed(2));
    const warnings: string[] = [];
    const exitReasoning: string[] = [];

    const m15Adx = indicators.M15?.adx?.adx ?? 18;
    const m30Adx = indicators.M30?.adx?.adx ?? m15Adx;
    const m15Mom = analyses.M15?.momentum ?? 'NEUTRAL';
    const strongMomentum =
      m15Adx >= 20 ||
      m30Adx >= 20 ||
      m15Mom === 'STRONG_BULL' ||
      m15Mom === 'STRONG_BEAR' ||
      regime === 'STRONG BULLISH TREND' ||
      regime === 'STRONG BEARISH TREND' ||
      regime === 'BREAKOUT FORMATION';

    // Partial close configuration (default 50 / 30 / 20)
    const tp1Pct = preferences.partialTp1Pct ?? 50;
    const tp2Pct = preferences.partialTp2Pct ?? 30;
    const tp3Pct = preferences.partialTp3Pct ?? 20;

    // Execution cost model: spread + slippage + commission equivalent in price units
    const slippageCost = Number((preferences.expectedSlippage ?? Math.max(spreadCost * 0.25, m5Atr * 0.05)).toFixed(3));
    const commissionCostPerUnit = Number((((preferences.commissionPerLot ?? 7) / 100)).toFixed(3));
    const totalExecutionCostUnits = Number((spreadCost + slippageCost + commissionCostPerUnit).toFixed(3));

    // Inspect ALL opposing barriers (M5, M15, M30, H1, H4 S/R + Supply/Demand + unmitigated OB)
    const allBarriers = this.collectTargets(
      isBuy,
      entryPrice,
      ['M5', 'M15', 'M30', 'H1', 'H4'],
      analyses,
      spreadCost
    ).filter((c) => c.isBarrier && (c.tf === 'M15' || c.tf === 'M30' || c.tf === 'H1' || c.tf === 'H4'));
    const nearestMajorBarrier = allBarriers[0] ?? null;

    // 1. TP1 — Nearest realistic target (>= minRiskReward net when free of barriers; NEVER artificially pushed past major barrier)
    const minTp1Dist = Math.max(
      (riskUnits + slippageCost) * preferences.minRiskReward + totalExecutionCostUnits,
      Math.min(18.0, Math.max(m5Atr * 1.5, spreadCost * 4, 6.0))
    );
    const maxTp1Dist = Math.min(28.0, Math.max(minTp1Dist + 4.0, m15Atr * 1.8, 16.0));
    const tp1Candidates = this.collectTargets(isBuy, entryPrice, ['M5', 'M15', 'M30'], analyses, spreadCost).filter(
      (c) => {
        const d = Math.abs(c.price - entryPrice);
        return d >= riskUnits * Math.min(1.0, preferences.minRiskReward * 0.7) && d <= maxTp1Dist;
      }
    );

    const tp1QualifiedCandidates = tp1Candidates.filter((c) => Math.abs(c.price - entryPrice) >= minTp1Dist);
    const firstBarrier = tp1QualifiedCandidates.find((c) => c.isBarrier);
    const preferredTp1 =
      (firstBarrier &&
        tp1QualifiedCandidates[0] &&
        Math.abs(firstBarrier.price - entryPrice) < Math.abs(tp1QualifiedCandidates[0].price - entryPrice) * 1.15
        ? firstBarrier
        : tp1QualifiedCandidates[0]) ?? tp1Candidates[0];

    let tp1Price: number;
    let tp1Level: string;
    let tp1Tf: Timeframe | 'ATR';
    let tp1Reason: string;
    let tp1Method = 'STRUCTURE_TARGET';
    let tp1CappedByBarrier = false;

    if (nearestMajorBarrier) {
      const barrierDist = Math.abs(nearestMajorBarrier.price - entryPrice);
      const plannedTargetDist = preferredTp1 ? Math.abs(preferredTp1.price - entryPrice) : minTp1Dist;
      if (barrierDist < plannedTargetDist) {
        tp1Price = this.roundPrice(nearestMajorBarrier.price, tickSize);
        tp1Level = nearestMajorBarrier.label;
        tp1Tf = nearestMajorBarrier.tf;
        tp1Method = 'BARRIER_CAPPED_STRUCTURE';
        tp1CappedByBarrier = true;
        tp1Reason = `Capped ahead of opposing barrier ${nearestMajorBarrier.label} ($${barrierDist.toFixed(2)}) — never pushing TP1 past S/R.`;
      } else if (preferredTp1) {
        tp1Price = this.roundPrice(preferredTp1.price, tickSize);
        tp1Level = preferredTp1.label;
        tp1Tf = preferredTp1.tf;
        tp1Method = preferredTp1.isBarrier ? 'OPPOSING_ZONE_FRONT_RUN' : 'LIQUIDITY_TARGET';
        tp1Reason = `Nearest realistic ${preferredTp1.tf} objective (${preferredTp1.label}) ahead of ${nearestMajorBarrier.label}.`;
      } else {
        const atrDist = Math.min(maxTp1Dist, barrierDist, Math.max(minTp1Dist, m15Atr * 1.6));
        tp1Price = this.roundPrice(isBuy ? entryPrice + atrDist : entryPrice - atrDist, tickSize);
        tp1Level = `ATR Dynamic Target (${(atrDist / Math.max(0.1, m15Atr)).toFixed(1)}x 15M ATR)`;
        tp1Tf = 'ATR';
        tp1Method = 'ATR_CALIBRATED_TARGET';
        tp1Reason = `No clean 5M/15M structural level before barrier; volatility-calibrated to ${(atrDist / Math.max(0.1, m15Atr)).toFixed(1)}x 15M ATR.`;
      }
    } else if (preferredTp1) {
      tp1Price = this.roundPrice(preferredTp1.price, tickSize);
      tp1Level = preferredTp1.label;
      tp1Tf = preferredTp1.tf;
      tp1Method = preferredTp1.isBarrier ? 'OPPOSING_ZONE_FRONT_RUN' : 'LIQUIDITY_TARGET';
      tp1Reason = `Nearest realistic ${preferredTp1.tf} objective (${preferredTp1.label}) within ${maxTp1Dist.toFixed(1)} ATR horizon.`;
    } else {
      const atrDist = Math.min(maxTp1Dist, Math.max(minTp1Dist, m15Atr * 1.6, riskUnits * Math.min(1.5, preferences.minRiskReward) + totalExecutionCostUnits));
      tp1Price = this.roundPrice(isBuy ? entryPrice + atrDist : entryPrice - atrDist, tickSize);
      tp1Level = `ATR Dynamic Target (${(atrDist / Math.max(0.1, m15Atr)).toFixed(1)}x 15M ATR)`;
      tp1Tf = 'ATR';
      tp1Method = 'ATR_CALIBRATED_TARGET';
      tp1Reason = `No clean 5M/15M structural level in window; volatility-calibrated to ${(atrDist / Math.max(0.1, m15Atr)).toFixed(1)}x 15M ATR.`;
    }

    const tp1Dist = Math.abs(tp1Price - entryPrice);
    const tp1Rr = Number((tp1Dist / riskUnits).toFixed(2));
    const tp1NetRr = Number(
      (Math.max(0, tp1Dist - totalExecutionCostUnits) / Math.max(0.5, riskUnits + slippageCost)).toFixed(2)
    );
    if (tp1NetRr < preferences.minRiskReward) {
      warnings.push(
        `Net R:R to realistic TP1 ($${tp1Price.toFixed(2)}) is ${tp1NetRr}R (gross ${tp1Rr}R minus $${totalExecutionCostUnits.toFixed(2)} cost) < min 1:${preferences.minRiskReward} — rejecting trade rather than stretching TP.`
      );
    }

    // 2. TP2 — Secondary structural target (15M / 30M, ~2.05R–2.5R)
    const minTp2Dist = Math.max(tp1Dist + 3.5, riskUnits * 2.05);
    const maxTp2Dist = Math.min(32.0, Math.max(minTp2Dist + 5.0, m15Atr * 2.1, 22.0));
    const tp2Candidates = this.collectTargets(isBuy, entryPrice, ['M15', 'M30'], analyses, spreadCost).filter(
      (c) => {
        const d = Math.abs(c.price - entryPrice);
        return d >= minTp2Dist && d <= maxTp2Dist;
      }
    );

    let tp2Price: number;
    let tp2Level: string;
    let tp2Tf: Timeframe | 'ATR';
    let tp2Reason: string;

    if (tp2Candidates[0]) {
      tp2Price = this.roundPrice(tp2Candidates[0].price, tickSize);
      tp2Level = tp2Candidates[0].label;
      tp2Tf = tp2Candidates[0].tf;
      tp2Reason = `Secondary ${tp2Candidates[0].tf} structural/liquidity objective (${tp2Candidates[0].label}).`;
    } else {
      const atrDist2 = Math.min(maxTp2Dist, tp1Dist + Math.max(m15Atr * 1.15, m5Atr * 1.8));
      tp2Price = this.roundPrice(isBuy ? entryPrice + atrDist2 : entryPrice - atrDist2, tickSize);
      tp2Level = `Secondary ATR Expansion (${(atrDist2 / Math.max(0.1, m15Atr)).toFixed(1)}x 15M ATR)`;
      tp2Tf = 'ATR';
      tp2Reason = `Secondary target scaled by 15M/30M ATR above TP1.`;
    }

    const tp2Dist = Math.abs(tp2Price - entryPrice);
    const tp2Rr = Number((tp2Dist / riskUnits).toFixed(2));

    // 3. TP3 — Optional extended target (30M / 1H, ONLY when momentum/trend justifies it)
    let tp3Target: SmartTpTarget | null = null;
    const hitRates = this.computeHitRates(historicalSignals);

    if (strongMomentum && newsRisk !== 'EXTREME') {
      const minTp3Dist = Math.max(tp2Dist + 5.0, riskUnits * 2.8);
      const maxTp3Dist = Math.min(42.0, Math.max(minTp3Dist + 6.0, m30Atr * 2.0, 28.0));
      const tp3Candidates = this.collectTargets(isBuy, entryPrice, ['M30', 'H1'], analyses, spreadCost).filter(
        (c) => {
          const d = Math.abs(c.price - entryPrice);
          return d >= minTp3Dist && d <= maxTp3Dist;
        }
      );

      let tp3Price: number;
      let tp3Level: string;
      let tp3Tf: Timeframe | 'ATR';
      let tp3Reason: string;

      if (tp3Candidates[0]) {
        tp3Price = this.roundPrice(tp3Candidates[0].price, tickSize);
        tp3Level = tp3Candidates[0].label;
        tp3Tf = tp3Candidates[0].tf;
        tp3Reason = `Extended ${tp3Candidates[0].tf} liquidity/swing objective supported by strong trend momentum.`;
      } else {
        const atrDist3 = Math.min(maxTp3Dist, tp2Dist + Math.max(m30Atr * 1.1, m15Atr * 1.5));
        tp3Price = this.roundPrice(isBuy ? entryPrice + atrDist3 : entryPrice - atrDist3, tickSize);
        tp3Level = `Extended 30M/1H ATR Runner (${(atrDist3 / Math.max(0.1, m30Atr)).toFixed(1)}x 30M ATR)`;
        tp3Tf = 'ATR';
        tp3Reason = `Extended runner target justified by trend momentum (15M ADX ${Math.round(m15Adx)}).`;
      }

      const tp3Dist = Math.abs(tp3Price - entryPrice);
      const tp3Rr = Number((tp3Dist / riskUnits).toFixed(2));
      tp3Target = {
        price: tp3Price,
        rr: tp3Rr,
        marketLevel: tp3Level,
        sourceTf: tp3Tf,
        reason: tp3Reason,
        atrMultiple: Number((tp3Dist / Math.max(0.1, m15Atr)).toFixed(2)),
        partialClosePct: tp3Pct,
        available: true,
        hitRateHistory: hitRates.tp3,
      };
    } else {
      warnings.push(
        `TP3 omitted: momentum/ADX (15M ADX ${Math.round(m15Adx)}, ${m15Mom}) does not justify an extended 1H runner.`
      );
    }

    // Entry-zone R:R range (across [entryZoneLow, entryZoneHigh])
    const worstEntry = isBuy ? entryZoneHigh : entryZoneLow;
    const bestEntry = isBuy ? entryZoneLow : entryZoneHigh;
    const worstRisk = Math.max(0.5, Math.abs(worstEntry - stopLoss));
    const bestRisk = Math.max(0.5, Math.abs(bestEntry - stopLoss));
    const rrRangeMin = Number((Math.max(0, Math.abs(tp1Price - worstEntry) - spreadCost) / worstRisk).toFixed(2));
    const rrRangeMax = Number((Math.max(0, Math.abs(tp1Price - bestEntry) - spreadCost) / bestRisk).toFixed(2));

    if (!strongMomentum) {
      warnings.push('Weak/moderate momentum — focus on TP1 partial profit-taking.');
    }
    if (analyses.M15?.volatility === 'HIGH' || analyses.M15?.volatility === 'EXTREME') {
      warnings.push(`Elevated volatility (${analyses.M15.volatility}) — monitor spreads and break-even rules.`);
    }
    if (newsRisk === 'HIGH') {
      warnings.push('High-impact USD news approaching — consider securing profit at TP1.');
    }

    // Nearest resistance & support summary
    const allUpper = this.collectTargets(true, entryPrice, ['M15', 'M30', 'H1'], analyses, 0);
    const allLower = this.collectTargets(false, entryPrice, ['M15', 'M30', 'H1'], analyses, 0);
    const nearestResistance = allUpper[0] ? this.roundPrice(allUpper[0].price, tickSize) : null;
    const nearestSupport = allLower[0] ? this.roundPrice(allLower[0].price, tickSize) : null;

    exitReasoning.push(
      `TP1 ($${tp1Price.toFixed(2)}, ${tp1Rr}R): ${tp1Reason}`,
      `TP2 ($${tp2Price.toFixed(2)}, ${tp2Rr}R): ${tp2Reason}`,
      tp3Target
        ? `TP3 ($${tp3Target.price.toFixed(2)}, ${tp3Target.rr}R): ${tp3Target.reason}`
        : `TP3: Unavailable — momentum/regime does not support an extended runner.`
    );

    const breakevenRule =
      `After TP1 (${tp1Pct}% close), move SL to entry + spread buffer ($${(isBuy ? entryPrice + spreadCost : entryPrice - spreadCost).toFixed(2)}) only if 5M structure holds.`;

    return {
      direction: isBuy ? 'BUY' : 'SELL',
      assumedEntryPrice: entryPrice,
      entryZoneLow,
      entryZoneHigh,
      stopLoss,
      riskUnits,
      rrRangeMin: Math.min(rrRangeMin, rrRangeMax),
      rrRangeMax: Math.max(rrRangeMin, rrRangeMax),
      netRr1: tp1NetRr,
      spreadCost: Number(spreadCost.toFixed(2)),
      slippageCost,
      commissionCost: commissionCostPerUnit,
      totalExecutionCostUnits,
      tpMethod: tp1Method,
      tp1: {
        price: tp1Price,
        rr: tp1Rr,
        netRr: tp1NetRr,
        rrRangeMin: Math.min(rrRangeMin, rrRangeMax),
        rrRangeMax: Math.max(rrRangeMin, rrRangeMax),
        marketLevel: tp1Level,
        sourceTf: tp1Tf,
        reason: tp1Reason,
        atrMultiple: Number((tp1Dist / Math.max(0.1, m15Atr)).toFixed(2)),
        partialClosePct: tp1Pct,
        available: true,
        cappedByBarrier: tp1CappedByBarrier,
        hitRateHistory: hitRates.tp1,
      },
      tp2: {
        price: tp2Price,
        rr: tp2Rr,
        netRr: Number((Math.max(0, tp2Dist - totalExecutionCostUnits) / Math.max(0.5, riskUnits + slippageCost)).toFixed(2)),
        marketLevel: tp2Level,
        sourceTf: tp2Tf,
        reason: tp2Reason,
        atrMultiple: Number((tp2Dist / Math.max(0.1, m15Atr)).toFixed(2)),
        partialClosePct: tp2Pct,
        available: true,
        hitRateHistory: hitRates.tp2,
      },
      tp3: tp3Target,
      atrSummary: {
        m5Atr: Number(m5Atr.toFixed(2)),
        m15Atr: Number(m15Atr.toFixed(2)),
        m30Atr: Number(m30Atr.toFixed(2)),
        h1Atr: Number(h1Atr.toFixed(2)),
      },
      nearestResistance,
      nearestSupport,
      liquidityTarget: tp1Level,
      validationPassed: tp1NetRr >= preferences.minRiskReward,
      warnings,
      breakevenRule,
      partialConfig: {
        tp1Pct,
        tp2Pct,
        tp3Pct,
      },
      exitReasoning,
    };
  }
}
