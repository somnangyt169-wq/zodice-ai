import type {
  BtcRiskMetrics,
  IndicatorSnapshot,
  Timeframe,
  TimeframeAnalysis,
} from '../../../shared/types.js';

export interface BtcRiskInput {
  isBuy: boolean;
  entryPrice: number;
  spread: number;
  invalidationPrice: number | null;
  analyses: Record<Timeframe, TimeframeAnalysis | null>;
  indicators: Record<Timeframe, IndicatorSnapshot | null>;
  trendStrength: 'STRONG' | 'MODERATE' | 'WEAK';
  riskPercent: number;
  accountBalanceUsd?: number | null;
  minRiskReward?: number;
}

/**
 * Dynamic BTCUSDT Risk & Structural Exit Engine.
 * Calculates ATR-based structural SL, realistic nearby liquidity TP1/TP2/TP3,
 * exchange fee/spread/slippage impact, and optional position sizing (never assumes balance/leverage).
 */
export function evaluateBtcRisk(input: BtcRiskInput): BtcRiskMetrics {
  const { isBuy, entryPrice, spread, invalidationPrice, analyses, indicators } = input;
  const m5Atr = indicators.M5?.atr ?? Math.max(entryPrice * 0.0025, 80);
  const m15Atr = indicators.M15?.atr ?? m5Atr * 1.6;
  const minRr = input.minRiskReward ?? 1.5;

  const warnings: string[] = [];
  const blockReasons: string[] = [];

  // Structural + ATR Stop Loss bounds for BTCUSDT
  const minSlDist = Math.max(m5Atr * 1.5, entryPrice * 0.0025);
  const maxSlDist = Math.max(m15Atr * 2.6, entryPrice * 0.025);
  let slMethod = 'ATR_VOLATILITY_FALLBACK';

  let stopDist = minSlDist;
  if (invalidationPrice !== null && invalidationPrice > 0) {
    const structDist = isBuy ? entryPrice - invalidationPrice : invalidationPrice - entryPrice;
    if (structDist > maxSlDist) {
      blockReasons.push(
        `Structural SL too wide ($${structDist.toFixed(2)} > max $${maxSlDist.toFixed(2)}) — rejecting poor R:R setup.`
      );
    } else if (structDist >= minSlDist) {
      stopDist = structDist + m5Atr * 0.25 + spread;
      slMethod = 'STRUCTURE_INVALIDATION';
    }
  }
  stopDist = Math.min(maxSlDist, Math.max(minSlDist, stopDist));

  const stopLoss = Number((isBuy ? entryPrice - stopDist : entryPrice + stopDist).toFixed(2));
  const stopDistanceUsd = Number(Math.abs(entryPrice - stopLoss).toFixed(2));
  const stopDistancePct = entryPrice > 0 ? Number(((stopDistanceUsd / entryPrice) * 100).toFixed(3)) : 0;

  // Exchange taker fee (~0.10% round trip) + spread + slippage estimate
  const spreadPct = entryPrice > 0 ? (spread / entryPrice) * 100 : 0;
  const estimatedFeeAndSlippagePct = Number((0.1 + spreadPct + 0.02).toFixed(3));
  const executionCostUsd = Number(((entryPrice * estimatedFeeAndSlippagePct) / 100).toFixed(2));
  if (spreadPct > 0.15) {
    blockReasons.push(`BTCUSDT spread too wide (${spreadPct.toFixed(3)}% > 0.15%).`);
  }

  // Nearby liquidity / structure targets & barriers across M15, M30, H1, H4
  const m15 = analyses.M15;
  const h1 = analyses.H1;
  const candidates: number[] = [];
  const barriers: number[] = [];

  for (const tfAna of [m15, analyses.M30, h1, analyses.H4]) {
    if (!tfAna) continue;
    for (const liq of tfAna.liquidityLevels) {
      if (isBuy && liq.price > entryPrice + stopDistanceUsd * Math.min(1.0, minRr * 0.7)) {
        candidates.push(liq.price);
      } else if (!isBuy && liq.price < entryPrice - stopDistanceUsd * Math.min(1.0, minRr * 0.7)) {
        candidates.push(liq.price);
      }
    }
    for (const sr of tfAna.srZones ?? []) {
      const target = isBuy ? sr.bottom - spread : sr.top + spread;
      if (isBuy && target > entryPrice) {
        candidates.push(target);
        barriers.push(target);
      } else if (!isBuy && target < entryPrice) {
        candidates.push(target);
        barriers.push(target);
      }
    }
    for (const sd of tfAna.supplyDemandZones ?? []) {
      if (sd.status === 'BROKEN') continue;
      if (isBuy && sd.type === 'SUPPLY' && sd.bottom > entryPrice) {
        barriers.push(sd.bottom - spread);
      } else if (!isBuy && sd.type === 'DEMAND' && sd.top < entryPrice) {
        barriers.push(sd.top + spread);
      }
    }
  }

  const sortedTargets = Array.from(new Set(candidates.map((p) => Number(p.toFixed(2))))).sort((a, b) =>
    isBuy ? a - b : b - a
  );
  const nearestBarrier = Array.from(new Set(barriers.map((p) => Number(p.toFixed(2))))).sort((a, b) =>
    isBuy ? a - b : b - a
  )[0] ?? null;

  const defaultTp1 = Number(
    (isBuy
      ? entryPrice + stopDistanceUsd * Math.max(1.5, minRr) + executionCostUsd
      : entryPrice - stopDistanceUsd * Math.max(1.5, minRr) - executionCostUsd
    ).toFixed(2)
  );
  const maxRealisticTp1Dist = Math.max(m15Atr * 3.5, stopDistanceUsd * 2.2);
  const qualifiedTargets = sortedTargets.filter((p) => {
    const dist = Math.abs(p - entryPrice);
    return dist >= stopDistanceUsd * minRr + executionCostUsd && dist <= maxRealisticTp1Dist;
  });
  const structTp1 = qualifiedTargets[0] ?? null;
  let tp1 = structTp1 ?? defaultTp1;
  let tpMethod = structTp1 ? 'LIQUIDITY_SR_TARGET' : 'ATR_RR_TARGET';

  if (nearestBarrier !== null) {
    const barrierDist = Math.abs(nearestBarrier - entryPrice);
    if (barrierDist < Math.abs(tp1 - entryPrice)) {
      tp1 = nearestBarrier;
      tpMethod = 'BARRIER_CAPPED_STRUCTURE';
    }
  }

  const tp1Dist = Math.abs(tp1 - entryPrice);
  const defaultTp2 = Number(
    (isBuy ? entryPrice + Math.max(stopDistanceUsd * 2.3, tp1Dist * 1.35) : entryPrice - Math.max(stopDistanceUsd * 2.3, tp1Dist * 1.35)).toFixed(2)
  );
  const structTp2 = sortedTargets.find((p) =>
    isBuy ? p >= tp1 + stopDistanceUsd * 0.4 && p <= entryPrice + stopDistanceUsd * 3.2 : p <= tp1 - stopDistanceUsd * 0.4 && p >= entryPrice - stopDistanceUsd * 3.2
  );
  const tp2 = structTp2 ?? defaultTp2;

  const tp2Dist = Math.abs(tp2 - entryPrice);
  const tp3 =
    input.trendStrength === 'STRONG'
      ? Number(
          (isBuy
            ? entryPrice + Math.max(stopDistanceUsd * 3.1, tp2Dist * 1.3)
            : entryPrice - Math.max(stopDistanceUsd * 3.1, tp2Dist * 1.3)
          ).toFixed(2)
        )
      : Number(
          (isBuy
            ? entryPrice + Math.max(stopDistanceUsd * 2.8, tp2Dist * 1.2)
            : entryPrice - Math.max(stopDistanceUsd * 2.8, tp2Dist * 1.2)
          ).toFixed(2)
        );

  const rr1 = stopDistanceUsd > 0 ? Number((Math.abs(tp1 - entryPrice) / stopDistanceUsd).toFixed(2)) : 0;
  const netRr1 =
    stopDistanceUsd > 0
      ? Number((Math.max(0, Math.abs(tp1 - entryPrice) - executionCostUsd) / stopDistanceUsd).toFixed(2))
      : 0;
  const rr2 = stopDistanceUsd > 0 ? Number((Math.abs(tp2 - entryPrice) / stopDistanceUsd).toFixed(2)) : 0;
  const rr3 = stopDistanceUsd > 0 ? Number((Math.abs(tp3 - entryPrice) / stopDistanceUsd).toFixed(2)) : 0;

  if (netRr1 < minRr) {
    blockReasons.push(
      `BTCUSDT Net R:R to TP1 (${netRr1} after ${estimatedFeeAndSlippagePct}% fees/spread/slippage, gross ${rr1}) below minimum (${minRr}).`
    );
  }

  const riskPercent = Math.min(2.0, Math.max(0.25, input.riskPercent || 0.5));
  const bal =
    input.accountBalanceUsd !== undefined &&
    input.accountBalanceUsd !== null &&
    input.accountBalanceUsd > 0
      ? input.accountBalanceUsd
      : null;

  const riskAmountUsd = bal !== null ? Number(((bal * riskPercent) / 100).toFixed(2)) : null;
  const rawBtcQty =
    riskAmountUsd !== null && stopDistanceUsd > 0 ? riskAmountUsd / (stopDistanceUsd + executionCostUsd * 0.25) : null;
  const recommendedBtcQty = rawBtcQty !== null ? Number(rawBtcQty.toFixed(4)) : null;
  if (recommendedBtcQty !== null && riskAmountUsd !== null && recommendedBtcQty > 0 && recommendedBtcQty < 0.0001) {
    blockReasons.push(
      `Minimum BTC order qty (0.0001 BTC) exceeds configured risk budget ($${riskAmountUsd.toFixed(2)}).`
    );
  }
  const recommendedNotionalUsd =
    recommendedBtcQty !== null ? Number((recommendedBtcQty * entryPrice).toFixed(2)) : null;

  if (bal === null) {
    warnings.push('Account balance not configured — configure balance in Risk Management for BTC qty sizing.');
  }

  return {
    approved: blockReasons.length === 0,
    entryPrice,
    stopLoss,
    tp1,
    tp2,
    tp3,
    atrDistance: Number(m5Atr.toFixed(2)),
    stopDistanceUsd,
    stopDistancePct,
    riskReward1: rr1,
    netRiskReward1: netRr1,
    riskReward2: rr2,
    riskReward3: rr3,
    estimatedFeeAndSlippagePct,
    executionCostUsd,
    slMethod,
    tpMethod,
    riskPercent,
    configuredAccountBalanceUsd: bal,
    riskAmountUsd,
    recommendedBtcQty,
    recommendedNotionalUsd,
    warnings,
    blockReasons,
  };
}
