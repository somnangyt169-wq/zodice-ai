import type {
  Candle,
  IndicatorSnapshot,
  TimeframeAnalysis,
  TimeframeModuleOutput,
} from '../../../shared/types.js';

export interface BtcTrendResult {
  bias: 'BUY' | 'SELL' | 'WAIT';
  label: 'BUY BIAS' | 'SELL BIAS' | 'WAIT';
  trendStrength: 'STRONG' | 'MODERATE' | 'WEAK';
  adx: number;
  keySupport: number | null;
  keyResistance: number | null;
  liquidityNote: string;
  moduleOutput: TimeframeModuleOutput;
}

/**
 * BTC 1H — Trend Intelligence (Independent Module).
 * Analyzes 24/7 BTCUSDT 1H direction, major market structure, S/R, liquidity zones, and ADX trend strength.
 */
export function analyzeBtc1HTrend(
  h1: TimeframeAnalysis | null,
  h1Ind: IndicatorSnapshot | null,
  h1Candles: Candle[]
): BtcTrendResult {
  if (!h1 || h1Candles.length < 25) {
    return {
      bias: 'WAIT',
      label: 'WAIT',
      trendStrength: 'WEAK',
      adx: 0,
      keySupport: null,
      keyResistance: null,
      liquidityNote: 'Insufficient BTC 1H candle history',
      moduleOutput: {
        timeframe: 'H1',
        role: 'MACRO TREND',
        outputLabel: 'WAIT',
        direction: 'WAIT',
        trendStrength: 'WEAK',
        marketStructure: 'Unavailable',
        currentPrice: 0,
        confirmationStatus: 'UNAVAILABLE',
        lastCandleUpdate: null,
        details: 'Waiting for at least 25 BTCUSDT 1H candles.',
        confidence: 0,
        keyLevels: [],
        evidence: ['Waiting for at least 25 BTCUSDT 1H candles.'],
        blockers: ['Insufficient 1H historical depth'],
      },
    };
  }

  const adx = h1Ind?.adx?.adx ?? 18;
  const rsi = h1Ind?.rsi14 ?? 50;
  const emaBull = h1Ind?.emaAlignment === 'BULLISH';
  const emaBear = h1Ind?.emaAlignment === 'BEARISH';
  const trendStrength: BtcTrendResult['trendStrength'] =
    adx >= 28 ? 'STRONG' : adx >= 20 ? 'MODERATE' : 'WEAK';

  const supports = h1.srZones.filter((z) => z.type === 'SUPPORT' || z.type === 'DEMAND');
  const resistances = h1.srZones.filter((z) => z.type === 'RESISTANCE' || z.type === 'SUPPLY');
  const keySupport = supports.length > 0 ? supports[supports.length - 1].top : null;
  const keyResistance = resistances.length > 0 ? resistances[resistances.length - 1].bottom : null;

  const latestBreak = h1.structureBreaks[h1.structureBreaks.length - 1];
  const bslCount = h1.liquidityLevels.filter((l) => l.type === 'BSL' && !l.swept).length;
  const sslCount = h1.liquidityLevels.filter((l) => l.type === 'SSL' && !l.swept).length;
  const liquidityNote = `1H Liquidity: ${bslCount} unswept BSL / ${sslCount} unswept SSL`;

  let bias: 'BUY' | 'SELL' | 'WAIT' = 'WAIT';
  const evidence: string[] = [];
  const blockers: string[] = [];

  if (h1.trend === 'BULLISH' && (emaBull || h1.bias === 'BUY' || rsi >= 52)) {
    bias = 'BUY';
    evidence.push(`1H trend BULLISH (ADX ${adx.toFixed(1)} · ${trendStrength})`);
    if (emaBull) evidence.push('1H EMAs stacked bullish');
    if (latestBreak?.direction === 'BULLISH') evidence.push(`1H ${latestBreak.type} bullish @ ${latestBreak.price}`);
  } else if (h1.trend === 'BEARISH' && (emaBear || h1.bias === 'SELL' || rsi <= 48)) {
    bias = 'SELL';
    evidence.push(`1H trend BEARISH (ADX ${adx.toFixed(1)} · ${trendStrength})`);
    if (emaBear) evidence.push('1H EMAs stacked bearish');
    if (latestBreak?.direction === 'BEARISH') evidence.push(`1H ${latestBreak.type} bearish @ ${latestBreak.price}`);
  } else {
    blockers.push(`1H direction unclear (${h1.trend}, ADX ${adx.toFixed(1)}, RSI ${rsi.toFixed(1)})`);
  }

  if (adx < 16 && bias !== 'WAIT') {
    blockers.push(`Weak 1H trend strength (ADX ${adx.toFixed(1)} < 16)`);
    bias = 'WAIT';
  }

  const label: BtcTrendResult['label'] =
    bias === 'BUY' ? 'BUY BIAS' : bias === 'SELL' ? 'SELL BIAS' : 'WAIT';

  const keyLevels: string[] = [];
  if (keySupport) keyLevels.push(`1H Support ${keySupport.toFixed(2)}`);
  if (keyResistance) keyLevels.push(`1H Resistance ${keyResistance.toFixed(2)}`);
  if (h1.premiumDiscount) keyLevels.push(`1H EQ ${h1.premiumDiscount.equilibrium.toFixed(2)}`);

  const confidence =
    bias === 'WAIT'
      ? 35
      : Math.min(95, Math.round(58 + (trendStrength === 'STRONG' ? 22 : 12) + (emaBull || emaBear ? 10 : 0)));

  return {
    bias,
    label,
    trendStrength,
    adx,
    keySupport,
    keyResistance,
    liquidityNote,
    moduleOutput: {
      timeframe: 'H1',
      role: 'MACRO TREND',
      outputLabel: label,
      direction: bias,
      trendStrength,
      marketStructure: latestBreak ? `${latestBreak.type} ${latestBreak.direction}` : h1.trend,
      currentPrice: h1.lastCandleClose ?? 0,
      confirmationStatus: bias === 'WAIT' ? 'PENDING' : 'CONFIRMED',
      lastCandleUpdate: h1.lastCandleTime ?? null,
      details: evidence.length > 0 ? evidence.join(' · ') : h1.summary,
      confidence,
      keyLevels,
      evidence: evidence.length > 0 ? evidence : [h1.summary],
      blockers,
    },
  };
}
