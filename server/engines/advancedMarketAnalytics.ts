import type {
  Candle,
  CandlestickPattern,
  ChartPatternDetection,
  IndicatorSnapshot,
  LiquidityIntelligenceMetrics,
  LiquidityLevel,
  SessionContextMetrics,
  StructureBreak,
  StructureIntelligenceMetrics,
  SupplyDemandZone,
  SupportResistanceZone,
  SwingPoint,
  TimeframeAnalysis,
  TrendIntelligenceMetrics,
  VolatilityIntelligenceMetrics,
} from '../../shared/types.js';
import { calculateRsiSeries } from './indicatorEngine.js';

/**
 * Trend Intelligence (direction, strength, age in bars, exhaustion, continuation, reversal risk).
 */
export function computeTrendIntelligence(params: {
  candles: Candle[];
  trend: TimeframeAnalysis['trend'];
  momentum: TimeframeAnalysis['momentum'];
  indicators: IndicatorSnapshot | null;
  structureBreaks: StructureBreak[];
  divergence: 'BULLISH' | 'BEARISH' | 'NONE';
}): TrendIntelligenceMetrics {
  const { candles, trend, momentum, indicators, structureBreaks, divergence } = params;
  const direction: TrendIntelligenceMetrics['direction'] =
    trend === 'BULLISH' ? 'BULLISH' : trend === 'BEARISH' ? 'BEARISH' : 'NEUTRAL';

  const adx = indicators?.adx?.adx ?? 18;
  const rsi = indicators?.rsi14 ?? 50;
  let strengthScore = Math.min(100, Math.round(adx * 2.1));
  if (
    (direction === 'BULLISH' && (momentum === 'STRONG_BULL' || momentum === 'BULLISH')) ||
    (direction === 'BEARISH' && (momentum === 'STRONG_BEAR' || momentum === 'BEARISH'))
  ) {
    strengthScore = Math.min(100, strengthScore + 15);
  }
  if (
    (direction === 'BULLISH' && indicators?.emaAlignment === 'BULLISH') ||
    (direction === 'BEARISH' && indicators?.emaAlignment === 'BEARISH')
  ) {
    strengthScore = Math.min(100, strengthScore + 15);
  }
  if (direction === 'NEUTRAL') {
    strengthScore = Math.min(strengthScore, 45);
  }

  const strengthLabel: TrendIntelligenceMetrics['strengthLabel'] =
    strengthScore >= 70 ? 'STRONG' : strengthScore >= 45 ? 'MODERATE' : 'WEAK';

  const latestBreak = structureBreaks[structureBreaks.length - 1];
  const lastCandle = candles[candles.length - 1];
  const ageBars =
    latestBreak && lastCandle
      ? Math.max(1, candles.filter((c) => c.time >= latestBreak.time).length)
      : Math.min(candles.length, 15);

  const overstretched =
    (direction === 'BULLISH' && rsi >= 76) || (direction === 'BEARISH' && rsi <= 24);
  const shrinkingRun =
    candles.length >= 4 &&
    Math.abs(candles[candles.length - 1].close - candles[candles.length - 1].open) <
      Math.abs(candles[candles.length - 3].close - candles[candles.length - 3].open) * 0.45;
  const exhaustionDetected = Boolean(
    overstretched ||
      (direction === 'BULLISH' && divergence === 'BEARISH') ||
      (direction === 'BEARISH' && divergence === 'BULLISH') ||
      (ageBars > 35 && shrinkingRun)
  );

  const reversalRisk: TrendIntelligenceMetrics['reversalRisk'] = exhaustionDetected
    ? 'HIGH'
    : latestBreak?.type === 'CHoCH' &&
        ((direction === 'BULLISH' && latestBreak.direction === 'BEARISH') ||
          (direction === 'BEARISH' && latestBreak.direction === 'BULLISH'))
      ? 'HIGH'
      : ageBars > 25
        ? 'MEDIUM'
        : 'LOW';

  const continuationLikelihood: TrendIntelligenceMetrics['continuationLikelihood'] =
    direction !== 'NEUTRAL' && !exhaustionDetected && strengthLabel !== 'WEAK'
      ? 'HIGH'
      : direction !== 'NEUTRAL' && reversalRisk !== 'HIGH'
        ? 'MEDIUM'
        : 'LOW';

  return {
    direction,
    strengthScore,
    strengthLabel,
    ageBars,
    exhaustionDetected,
    continuationLikelihood,
    reversalRisk,
  };
}

/**
 * Market Structure Intelligence (internal, external, swing, BOS, CHoCH, MSS, invalidation).
 */
export function computeStructureIntelligence(params: {
  candles: Candle[];
  swings: SwingPoint[];
  structureBreaks: StructureBreak[];
  displacementDetected: boolean;
  displacementDirection: 'BULLISH' | 'BEARISH' | 'NONE';
  trend: TimeframeAnalysis['trend'];
}): StructureIntelligenceMetrics {
  const { candles, swings, structureBreaks, displacementDetected, displacementDirection, trend } = params;
  const lastClose = candles[candles.length - 1]?.close ?? 0;

  const recentSwings = swings.slice(-6);
  const hh = recentSwings.filter((s) => s.type === 'HH').length;
  const hl = recentSwings.filter((s) => s.type === 'HL').length;
  const lh = recentSwings.filter((s) => s.type === 'LH').length;
  const ll = recentSwings.filter((s) => s.type === 'LL').length;

  const externalStructure: StructureIntelligenceMetrics['externalStructure'] =
    trend === 'BULLISH' ? 'BULLISH' : trend === 'BEARISH' ? 'BEARISH' : 'RANGING';

  const latestBosObj = [...structureBreaks].reverse().find((b) => b.type === 'BOS') ?? null;
  const latestChochObj = [...structureBreaks].reverse().find((b) => b.type === 'CHoCH') ?? null;
  const latestBreak = structureBreaks[structureBreaks.length - 1] ?? null;

  const internalStructure: StructureIntelligenceMetrics['internalStructure'] =
    latestBreak?.direction === 'BULLISH'
      ? 'BULLISH'
      : latestBreak?.direction === 'BEARISH'
        ? 'BEARISH'
        : hh + hl > lh + ll
          ? 'BULLISH'
          : lh + ll > hh + hl
            ? 'BEARISH'
            : 'RANGING';

  const mssDetected = Boolean(
    latestBreak &&
      displacementDetected &&
      latestBreak.direction === displacementDirection &&
      (latestBreak.type === 'CHoCH' || latestBreak.type === 'BOS')
  );

  const swingLow = [...swings].reverse().find((s) => s.type === 'HL' || s.type === 'LL' || s.type === 'LOW');
  const swingHigh = [...swings].reverse().find((s) => s.type === 'HH' || s.type === 'LH' || s.type === 'HIGH');
  const invalidationLevel =
    externalStructure === 'BULLISH'
      ? swingLow?.price ?? (lastClose > 0 ? Number((lastClose * 0.996).toFixed(2)) : null)
      : externalStructure === 'BEARISH'
        ? swingHigh?.price ?? (lastClose > 0 ? Number((lastClose * 1.004).toFixed(2)) : null)
        : null;

  return {
    internalStructure,
    externalStructure,
    swingStructure: `${hh}HH/${hl}HL vs ${lh}LH/${ll}LL`,
    latestBos: latestBosObj ? `${latestBosObj.direction} @ ${latestBosObj.price.toFixed(2)}` : null,
    latestChoch: latestChochObj ? `${latestChochObj.direction} @ ${latestChochObj.price.toFixed(2)}` : null,
    mssDetected,
    invalidationLevel,
  };
}

/**
 * Liquidity Intelligence (BSL, SSL, EQH, EQL, PDH/PDL, PWH/PWL, Session H/L, sweeps, targets).
 */
export function computeLiquidityIntelligence(params: {
  candles: Candle[];
  liquidityLevels: LiquidityLevel[];
  lastClose: number;
  nowMs?: number;
}): LiquidityIntelligenceMetrics {
  const { candles, liquidityLevels, lastClose, nowMs = Date.now() } = params;

  const buySideLevels = liquidityLevels
    .filter((l) => l.type === 'BSL' || l.type === 'EQH')
    .map((l) => l.price)
    .slice(-5);
  const sellSideLevels = liquidityLevels
    .filter((l) => l.type === 'SSL' || l.type === 'EQL')
    .map((l) => l.price)
    .slice(-5);

  const equalHighs = liquidityLevels.filter((l) => l.type === 'EQH').map((l) => l.price);
  const equalLows = liquidityLevels.filter((l) => l.type === 'EQL').map((l) => l.price);
  const sweptCount = liquidityLevels.filter((l) => l.swept).length;

  const todayStr = new Date(nowMs).toISOString().slice(0, 10);
  const prevDayCandles = candles.filter(
    (c) => new Date(c.time * 1000).toISOString().slice(0, 10) < todayStr
  );
  const previousDayHigh =
    prevDayCandles.length > 0
      ? Number(Math.max(...prevDayCandles.slice(-96).map((c) => c.high)).toFixed(2))
      : null;
  const previousDayLow =
    prevDayCandles.length > 0
      ? Number(Math.min(...prevDayCandles.slice(-96).map((c) => c.low)).toFixed(2))
      : null;

  const sevenDaysAgoSec = Math.floor(nowMs / 1000) - 7 * 86400;
  const prevWeekCandles = candles.filter((c) => c.time < sevenDaysAgoSec);
  const previousWeekHigh =
    prevWeekCandles.length > 0
      ? Number(Math.max(...prevWeekCandles.map((c) => c.high)).toFixed(2))
      : null;
  const previousWeekLow =
    prevWeekCandles.length > 0
      ? Number(Math.min(...prevWeekCandles.map((c) => c.low)).toFixed(2))
      : null;

  const lastSessionWindow = candles.slice(-16);
  const sessionHigh =
    lastSessionWindow.length > 0
      ? Number(Math.max(...lastSessionWindow.map((c) => c.high)).toFixed(2))
      : null;
  const sessionLow =
    lastSessionWindow.length > 0
      ? Number(Math.min(...lastSessionWindow.map((c) => c.low)).toFixed(2))
      : null;

  const unswept = liquidityLevels.filter((l) => !l.swept);
  let nearestTarget: number | null = null;
  let minDist = Infinity;
  for (const lvl of unswept) {
    const dist = Math.abs(lvl.price - lastClose);
    if (dist < minDist) {
      minDist = dist;
      nearestTarget = lvl.price;
    }
  }

  const latestSweep = [...liquidityLevels].reverse().find((l) => l.swept);
  const condition = latestSweep
    ? `${latestSweep.label} SWEPT${latestSweep.rejectionConfirmed ? ' + Rejected' : ''}`
    : unswept.length > 0
      ? `${unswept.length} unswept pool(s) nearby`
      : 'Liquidity balanced';

  return {
    buySideLevels,
    sellSideLevels,
    equalHighs,
    equalLows,
    previousDayHigh,
    previousDayLow,
    previousWeekHigh,
    previousWeekLow,
    sessionHigh,
    sessionLow,
    sweptCount,
    nearestTarget,
    condition,
  };
}

/**
 * Supply & Demand Intelligence (Fresh / Tested / Mitigated / Broken status tracking).
 */
export function computeSupplyDemandIntelligence(
  candles: Candle[],
  srZones: SupportResistanceZone[]
): SupplyDemandZone[] {
  if (candles.length < 5 || srZones.length === 0) return [];
  const lastClose = candles[candles.length - 1].close;
  const recentBars = candles.slice(-8);

  return srZones.slice(0, 6).map((z) => {
    const isDemand = z.type === 'SUPPORT' || z.type === 'DEMAND';
    let status: SupplyDemandZone['status'] = 'FRESH';

    if ((isDemand && lastClose < z.bottom) || (!isDemand && lastClose > z.top)) {
      status = 'BROKEN';
    } else {
      const touched = recentBars.some((b) => b.low <= z.top && b.high >= z.bottom);
      if (touched && z.touches >= 3) status = 'MITIGATED';
      else if (touched || z.touches >= 2) status = 'TESTED';
    }

    return {
      id: z.id,
      type: isDemand ? 'DEMAND' : 'SUPPLY',
      top: z.top,
      bottom: z.bottom,
      status,
      strength: status === 'BROKEN' ? 10 : z.strength,
    };
  });
}

/**
 * Extended Candle Intelligence (adds Hammer, Shooting Star, Morning Star, Evening Star).
 */
export function detectExtendedCandlestickPatterns(
  candles: Candle[],
  existing: CandlestickPattern[]
): CandlestickPattern[] {
  const out = [...existing];
  if (candles.length < 3) return out;

  const idx = candles.length - 1;
  const c0 = candles[idx - 2];
  const c1 = candles[idx - 1];
  const c2 = candles[idx];

  const body = Math.abs(c2.close - c2.open);
  const range = Math.max(0.0001, c2.high - c2.low);
  const upperWick = c2.high - Math.max(c2.open, c2.close);
  const lowerWick = Math.min(c2.open, c2.close) - c2.low;

  if (lowerWick >= body * 2 && upperWick <= body * 0.4 && c2.close > c2.open) {
    if (!out.some((p) => p.index === idx && p.name.includes('Pin Bar'))) {
      out.push({ name: 'Hammer', direction: 'BULLISH', time: c2.time, index: idx });
    }
  } else if (upperWick >= body * 2 && lowerWick <= body * 0.4 && c2.close < c2.open) {
    if (!out.some((p) => p.index === idx && p.name.includes('Pin Bar'))) {
      out.push({ name: 'Shooting Star', direction: 'BEARISH', time: c2.time, index: idx });
    }
  }

  // Morning Star & Evening Star (3-bar reversal patterns)
  const b0 = Math.abs(c0.close - c0.open);
  const b1 = Math.abs(c1.close - c1.open);
  if (
    c0.close < c0.open &&
    b0 > 0 &&
    b1 < b0 * 0.45 &&
    c2.close > c2.open &&
    c2.close > (c0.open + c0.close) / 2
  ) {
    out.push({ name: 'Morning Star', direction: 'BULLISH', time: c2.time, index: idx });
  } else if (
    c0.close > c0.open &&
    b0 > 0 &&
    b1 < b0 * 0.45 &&
    c2.close < c2.open &&
    c2.close < (c0.open + c0.close) / 2
  ) {
    out.push({ name: 'Evening Star', direction: 'BEARISH', time: c2.time, index: idx });
  }

  // Momentum candle highlight if strong full-body close
  if (body / range >= 0.78 && !out.some((p) => p.index === idx && p.name.includes('Momentum'))) {
    out.push({
      name: c2.close > c2.open ? 'Bullish Momentum Candle' : 'Bearish Momentum Candle',
      direction: c2.close > c2.open ? 'BULLISH' : 'BEARISH',
      time: c2.time,
      index: idx,
    });
  }

  return out.slice(-8);
}

/**
 * RSI Regular Divergence Detector across recent swing highs & lows.
 */
export function detectRsiDivergence(candles: Candle[], swings: SwingPoint[]): 'BULLISH' | 'BEARISH' | 'NONE' {
  if (candles.length < 30 || swings.length < 4) return 'NONE';
  const closes = candles.map((c) => c.close);
  const rsiSeries = calculateRsiSeries(closes, 14);

  const highSwings = swings.filter((s) => s.type === 'HH' || s.type === 'LH' || s.type === 'HIGH').slice(-2);
  if (highSwings.length === 2) {
    const r1 = rsiSeries[highSwings[0].index];
    const r2 = rsiSeries[highSwings[1].index];
    if (r1 !== null && r2 !== null && highSwings[1].price > highSwings[0].price && r2 < r1 - 2.5) {
      return 'BEARISH';
    }
  }

  const lowSwings = swings.filter((s) => s.type === 'LL' || s.type === 'HL' || s.type === 'LOW').slice(-2);
  if (lowSwings.length === 2) {
    const r1 = rsiSeries[lowSwings[0].index];
    const r2 = rsiSeries[lowSwings[1].index];
    if (r1 !== null && r2 !== null && lowSwings[1].price < lowSwings[0].price && r2 > r1 + 2.5) {
      return 'BULLISH';
    }
  }

  return 'NONE';
}

/**
 * Volatility Intelligence (ATR, BB Width, state classification, volatility-based SL buffer).
 */
export function computeVolatilityIntelligence(
  candles: Candle[],
  indicators: IndicatorSnapshot | null,
  baseVolatility: TimeframeAnalysis['volatility']
): VolatilityIntelligenceMetrics {
  const atr = indicators?.atr ?? null;
  const bb = indicators?.bollinger ?? null;
  const lastClose = candles[candles.length - 1]?.close ?? 1;
  const bbWidth =
    bb && bb.middle > 0 ? Number((((bb.upper - bb.lower) / bb.middle) * 100).toFixed(2)) : null;

  let state: VolatilityIntelligenceMetrics['state'] = 'NORMAL';
  if (baseVolatility === 'EXTREME') state = 'ABNORMAL';
  else if (baseVolatility === 'HIGH' || (bbWidth !== null && bbWidth > 1.8)) state = 'EXPANSION';
  else if (baseVolatility === 'LOW' || (bbWidth !== null && bbWidth < 0.45)) state = 'CONTRACTION';

  const slBuffer = atr !== null ? Number((atr * 0.35).toFixed(2)) : Number((lastClose * 0.001).toFixed(2));
  return { atr, bbWidth, state, slBuffer };
}

/**
 * Classical Chart Pattern Recognition (Double Top/Bottom, H&S/Inv H&S, Triangle, Wedge, Flag/Pennant, Channel, Range Breakout).
 */
export function detectChartPatterns(
  candles: Candle[],
  swings: SwingPoint[],
  atr: number
): ChartPatternDetection[] {
  const detected: ChartPatternDetection[] = [];
  if (candles.length < 25 || swings.length < 4) return detected;

  const lastClose = candles[candles.length - 1].close;
  const highs = swings.filter((s) => s.type === 'HH' || s.type === 'LH' || s.type === 'HIGH').slice(-4);
  const lows = swings.filter((s) => s.type === 'LL' || s.type === 'HL' || s.type === 'LOW').slice(-4);
  const tol = Math.max(atr * 0.6, lastClose * 0.0008);

  // Double Top / Double Bottom
  if (highs.length >= 2) {
    const h1 = highs[highs.length - 2];
    const h2 = highs[highs.length - 1];
    if (Math.abs(h1.price - h2.price) <= tol && h2.index - h1.index >= 4) {
      detected.push({
        name: 'Double Top',
        direction: 'BEARISH',
        confidence: 72,
        targetPrice: Number((h2.price - atr * 2.5).toFixed(2)),
      });
    }
  }
  if (lows.length >= 2) {
    const l1 = lows[lows.length - 2];
    const l2 = lows[lows.length - 1];
    if (Math.abs(l1.price - l2.price) <= tol && l2.index - l1.index >= 4) {
      detected.push({
        name: 'Double Bottom',
        direction: 'BULLISH',
        confidence: 72,
        targetPrice: Number((l2.price + atr * 2.5).toFixed(2)),
      });
    }
  }

  // Head & Shoulders / Inverse H&S
  if (highs.length >= 3) {
    const [ls, head, rs] = highs.slice(-3);
    if (head.price > ls.price + tol * 0.5 && head.price > rs.price + tol * 0.5 && Math.abs(ls.price - rs.price) <= tol * 1.5) {
      detected.push({ name: 'Head and Shoulders', direction: 'BEARISH', confidence: 76 });
    }
  }
  if (lows.length >= 3) {
    const [ls, head, rs] = lows.slice(-3);
    if (head.price < ls.price - tol * 0.5 && head.price < rs.price - tol * 0.5 && Math.abs(ls.price - rs.price) <= tol * 1.5) {
      detected.push({ name: 'Inverse Head and Shoulders', direction: 'BULLISH', confidence: 76 });
    }
  }

  // Triangles, Wedges & Channels from slope comparison
  if (highs.length >= 2 && lows.length >= 2) {
    const hSlope = highs[highs.length - 1].price - highs[highs.length - 2].price;
    const lSlope = lows[lows.length - 1].price - lows[lows.length - 2].price;
    if (hSlope < -tol * 0.3 && lSlope > tol * 0.3) {
      detected.push({ name: 'Symmetrical Triangle', direction: 'NEUTRAL', confidence: 65 });
    } else if (Math.abs(hSlope) <= tol * 0.4 && lSlope > tol * 0.4) {
      detected.push({ name: 'Ascending Triangle', direction: 'BULLISH', confidence: 70 });
    } else if (Math.abs(lSlope) <= tol * 0.4 && hSlope < -tol * 0.4) {
      detected.push({ name: 'Descending Triangle', direction: 'BEARISH', confidence: 70 });
    } else if (hSlope < 0 && lSlope < 0 && lSlope > hSlope) {
      detected.push({ name: 'Falling Wedge', direction: 'BULLISH', confidence: 68 });
    } else if (hSlope > 0 && lSlope > 0 && hSlope < lSlope) {
      detected.push({ name: 'Rising Wedge', direction: 'BEARISH', confidence: 68 });
    } else if (Math.abs(hSlope - lSlope) <= tol * 0.8 && Math.abs(hSlope) > tol * 0.4) {
      detected.push({
        name: hSlope > 0 ? 'Ascending Channel' : 'Descending Channel',
        direction: hSlope > 0 ? 'BULLISH' : 'BEARISH',
        confidence: 64,
      });
    }
  }

  // Flags / Pennants & Range Breakouts
  const recent20 = candles.slice(-20, -1);
  if (recent20.length >= 10) {
    const rHigh = Math.max(...recent20.map((c) => c.high));
    const rLow = Math.min(...recent20.map((c) => c.low));
    const rSpan = rHigh - rLow;
    if (lastClose > rHigh) {
      detected.push({
        name: rSpan <= atr * 4 ? 'Bull Flag / Range Breakout' : 'Bullish Range Breakout',
        direction: 'BULLISH',
        confidence: 70,
      });
    } else if (lastClose < rLow) {
      detected.push({
        name: rSpan <= atr * 4 ? 'Bear Flag / Range Breakout' : 'Bearish Range Breakout',
        direction: 'BEARISH',
        confidence: 70,
      });
    }
  }

  return detected.slice(0, 5);
}

/**
 * Session Intelligence (Asian, London, NY, Overlap, Session High/Low, Breakout & Liquidity Sweep).
 */
export function computeSessionContext(candles: Candle[], nowMs = Date.now()): SessionContextMetrics {
  const hourUtc = new Date(nowMs).getUTCHours();
  const session: SessionContextMetrics['session'] =
    hourUtc >= 12 && hourUtc < 16
      ? 'LDN_NY_OVERLAP'
      : hourUtc >= 7 && hourUtc < 12
        ? 'LONDON'
        : hourUtc >= 16 && hourUtc < 21
          ? 'NEW_YORK'
          : hourUtc >= 0 && hourUtc < 7
            ? 'ASIAN'
            : 'OFF_HOURS';

  const recent = candles.slice(-24);
  if (recent.length < 4) {
    return { session, sessionHigh: null, sessionLow: null, breakout: 'NONE', sweep: 'NONE' };
  }

  const prevWindow = recent.slice(0, -1);
  const last = recent[recent.length - 1];
  const sessionHigh = Number(Math.max(...prevWindow.map((c) => c.high)).toFixed(2));
  const sessionLow = Number(Math.min(...prevWindow.map((c) => c.low)).toFixed(2));

  const breakout: SessionContextMetrics['breakout'] =
    last.close > sessionHigh ? 'BULLISH' : last.close < sessionLow ? 'BEARISH' : 'NONE';
  const sweep: SessionContextMetrics['sweep'] =
    last.high > sessionHigh && last.close < sessionHigh
      ? 'BEARISH'
      : last.low < sessionLow && last.close > sessionLow
        ? 'BULLISH'
        : 'NONE';

  return { session, sessionHigh, sessionLow, breakout, sweep };
}
