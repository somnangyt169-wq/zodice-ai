import type {
  IndicatorSnapshot,
  LiquidityLevel,
  Timeframe,
  TimeframeAnalysis,
} from '../../shared/types.js';

export interface AdaptiveStopLossInput {
  symbol: 'XAUUSD' | 'BTCUSDT';
  isBuy: boolean;
  entryPrice: number;
  spread: number;
  analyses: Record<Timeframe, TimeframeAnalysis | null>;
  indicators: Record<Timeframe, IndicatorSnapshot | null>;
}

export interface AdaptiveStopLossResult {
  approved: boolean;
  stopLoss: number;
  riskUnits: number;
  invalidationLevel: number;
  slMethod: string;
  slJustification: string;
  rejectionReason: string | null;
}

/**
 * Adaptive Stop-Loss Intelligence Engine (Section 4).
 * Computes SL from swing highs/lows, OB invalidation, ATR volatility,
 * surrounding liquidity sweep pools, S/R, and spread.
 * Rejects the trade if technically valid SL requires excessive risk.
 */
export function computeAdaptiveStopLoss(input: AdaptiveStopLossInput): AdaptiveStopLossResult {
  const { symbol, isBuy, entryPrice, spread, analyses, indicators } = input;
  const m5Atr = indicators.M5?.atr ?? (symbol === 'BTCUSDT' ? Math.max(entryPrice * 0.0025, 80) : 4.0);
  const m15Atr = indicators.M15?.atr ?? m5Atr * 1.7;
  const m15 = analyses.M15;

  const minSl =
    symbol === 'BTCUSDT'
      ? Math.max(m5Atr * 1.5, entryPrice * 0.0025)
      : Math.min(8.5, Math.max(m5Atr * 1.5, 5.0));
  const maxSl =
    symbol === 'BTCUSDT'
      ? Math.max(m15Atr * 2.6, entryPrice * 0.025)
      : 10.0;

  // Gather structural invalidation candidates within acceptable risk range (15M OB -> 5M OB -> 15M/5M Swing -> S/R)
  let structInvalidation: number | null = null;
  let structLabel = 'ATR volatility structure';
  let slMethod = 'ATR_VOLATILITY_FALLBACK';

  const m5 = analyses.M5;
  const maxAcceptableRaw = maxSl * 1.25;
  const withinRisk = (lvl: number) => {
    const d = isBuy ? entryPrice - lvl : lvl - entryPrice;
    return d > 0 && d <= maxAcceptableRaw;
  };

  const m15Ob = m15?.orderBlocks
    .filter((o) => !o.mitigated && o.direction === (isBuy ? 'BULLISH' : 'BEARISH'))
    .filter((o) => withinRisk(isBuy ? o.bottom : o.top))
    .slice(-1)[0];
  const m5Ob = m5?.orderBlocks
    .filter((o) => !o.mitigated && o.direction === (isBuy ? 'BULLISH' : 'BEARISH'))
    .filter((o) => withinRisk(isBuy ? o.bottom : o.top))
    .slice(-1)[0];

  if (m15Ob) {
    structInvalidation = isBuy ? m15Ob.bottom : m15Ob.top;
    structLabel = `15M ${m15Ob.direction} OB invalidation (${structInvalidation.toFixed(2)})`;
    slMethod = 'ORDER_BLOCK_INVALIDATION';
  } else if (m5Ob) {
    structInvalidation = isBuy ? m5Ob.bottom : m5Ob.top;
    structLabel = `5M ${m5Ob.direction} OB invalidation (${structInvalidation.toFixed(2)})`;
    slMethod = 'ORDER_BLOCK_INVALIDATION';
  } else {
    const allSwings = [...(m15?.swings ?? []), ...(m5?.swings ?? [])].filter((s) =>
      isBuy
        ? (s.type === 'HL' || s.type === 'LL' || s.type === 'LOW') && withinRisk(s.price)
        : (s.type === 'HH' || s.type === 'LH' || s.type === 'HIGH') && withinRisk(s.price)
    );
    const nearestSwing = allSwings.sort((a, b) =>
      isBuy ? b.price - a.price : a.price - b.price
    )[0];
    const srZone = (m15?.srZones ?? [])
      .filter((z) =>
        isBuy
          ? z.type === 'SUPPORT' && withinRisk(z.bottom)
          : z.type === 'RESISTANCE' && withinRisk(z.top)
      )
      .sort((a, b) => (isBuy ? b.bottom - a.bottom : a.top - b.top))[0];

    if (nearestSwing) {
      structInvalidation = nearestSwing.price;
      structLabel = `15M/5M ${nearestSwing.type} swing (${nearestSwing.price.toFixed(2)})`;
      slMethod = 'SWING_INVALIDATION';
    } else if (srZone) {
      structInvalidation = isBuy ? srZone.bottom : srZone.top;
      structLabel = `15M ${srZone.type} zone (${structInvalidation.toFixed(2)})`;
      slMethod = 'SR_ZONE_INVALIDATION';
    } else {
      const distantM15Ob = m15?.orderBlocks
        .filter((o) => !o.mitigated && o.direction === (isBuy ? 'BULLISH' : 'BEARISH'))
        .filter((o) => (isBuy ? o.bottom < entryPrice : o.top > entryPrice))
        .slice(-1)[0];
      if (distantM15Ob) {
        structInvalidation = isBuy ? distantM15Ob.bottom : distantM15Ob.top;
        structLabel = `15M ${distantM15Ob.direction} OB invalidation (${structInvalidation.toFixed(2)})`;
        slMethod = 'ORDER_BLOCK_INVALIDATION';
      }
    }
  }

  // Avoid placing SL directly on an obvious unswept liquidity pool; pad past it by 0.4x M5 ATR + spread
  const liqBuffer = m5Atr * 0.4 + spread;
  let slDist = minSl;

  if (structInvalidation !== null) {
    const rawDist = isBuy ? entryPrice - structInvalidation : structInvalidation - entryPrice;
    if (symbol !== 'XAUUSD' && rawDist > maxSl * 1.25) {
      return {
        approved: false,
        stopLoss: 0,
        riskUnits: 0,
        invalidationLevel: structInvalidation,
        slMethod,
        slJustification: `Rejected: ${structLabel} requires $${rawDist.toFixed(2)} SL (> max $${maxSl.toFixed(2)}).`,
        rejectionReason: `Technically valid SL ($${rawDist.toFixed(2)}) exceeds maximum acceptable risk ($${maxSl.toFixed(2)}).`,
      };
    }
    if (rawDist >= minSl) {
      slDist = Math.min(maxSl, rawDist + liqBuffer);
    }
  }

  let candidateSl = Number((isBuy ? entryPrice - slDist : entryPrice + slDist).toFixed(2));

  // Ensure BUY SL sits below opposing Support/Demand invalidation and SELL SL above Resistance/Supply invalidation when within maxSl
  const sdZones = (m15?.supplyDemandZones ?? []).filter((z) =>
    z.status !== 'BROKEN' && (isBuy ? z.type === 'DEMAND' && z.bottom < entryPrice : z.type === 'SUPPLY' && z.top > entryPrice)
  );
  const nearestSd = sdZones.sort((a, b) => (isBuy ? b.bottom - a.bottom : a.top - b.top))[0];
  if (nearestSd) {
    const sdInvalidation = isBuy ? nearestSd.bottom : nearestSd.top;
    const sdDist = Math.abs(entryPrice - sdInvalidation) + liqBuffer;
    if (sdDist > slDist && sdDist <= maxSl) {
      slDist = sdDist;
      candidateSl = Number((isBuy ? entryPrice - slDist : entryPrice + slDist).toFixed(2));
      structLabel += ` + ${nearestSd.type} edge (${sdInvalidation.toFixed(2)})`;
    }
  }

  // Check if candidateSl sits right on an obvious liquidity pool (SSL/EQL for BUY, BSL/EQH for SELL) or recent sweep extreme
  const liqPools: LiquidityLevel[] = [...(m15?.liquidityLevels ?? []), ...(analyses.M30?.liquidityLevels ?? [])].filter(
    (l) =>
      isBuy
        ? l.type === 'SSL' || l.type === 'EQL'
        : l.type === 'BSL' || l.type === 'EQH'
  );
  const nearPool = liqPools.find((l) => Math.abs(l.price - candidateSl) < m5Atr * 0.45);
  if (nearPool) {
    const paddedDist = Math.abs(entryPrice - nearPool.price) + liqBuffer;
    if (paddedDist <= maxSl) {
      slDist = paddedDist;
      candidateSl = Number((isBuy ? entryPrice - slDist : entryPrice + slDist).toFixed(2));
      structLabel += ` + liquidity cushion past ${nearPool.label}`;
      slMethod = 'LIQUIDITY_PROTECTED_SL';
    }
  }

  // Hard cap: XAUUSD Stop Loss must never exceed $10.00
  if (symbol === 'XAUUSD' && slDist > 10.0) {
    slDist = 10.0;
    candidateSl = Number((isBuy ? entryPrice - slDist : entryPrice + slDist).toFixed(2));
  }

  const riskUnits = Number(Math.abs(entryPrice - candidateSl).toFixed(2));
  const slJustification = `SL @ $${candidateSl.toFixed(2)} ($${riskUnits.toFixed(2)} risk, max $${maxSl.toFixed(2)}, ${slMethod}) placed beyond ${structLabel} with ${m5Atr.toFixed(2)} M5 ATR + $${spread.toFixed(2)} spread buffer.`;

  return {
    approved: true,
    stopLoss: candidateSl,
    riskUnits,
    invalidationLevel: structInvalidation ?? candidateSl,
    slMethod,
    slJustification,
    rejectionReason: null,
  };
}
