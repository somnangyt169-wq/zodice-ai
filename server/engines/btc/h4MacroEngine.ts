import type {
  Candle,
  IndicatorSnapshot,
  TimeframeAnalysis,
  TimeframeModuleOutput,
} from '../../../shared/types.js';

export interface BtcH4MacroResult {
  bias: 'BUY' | 'SELL' | 'WAIT';
  label: 'BULLISH' | 'BEARISH' | 'NEUTRAL' | 'WAIT';
  trendStrength: 'STRONG' | 'MODERATE' | 'WEAK';
  keySupport: number | null;
  keyResistance: number | null;
  exhaustionDetected: boolean;
  moduleOutput: TimeframeModuleOutput;
}

/**
 * BTC 4H — Macro Trend Intelligence (Independent Module).
 * Provides strategic crypto macro direction, major support/resistance, and exhaustion context.
 */
export function analyzeBtc4HMacro(
  h4: TimeframeAnalysis | null,
  h4Ind: IndicatorSnapshot | null,
  h4Candles: Candle[]
): BtcH4MacroResult {
  if (!h4 || h4Candles.length < 20) {
    return {
      bias: 'WAIT',
      label: 'WAIT',
      trendStrength: 'WEAK',
      keySupport: null,
      keyResistance: null,
      exhaustionDetected: false,
      moduleOutput: {
        timeframe: 'H4',
        role: 'MACRO TREND',
        outputLabel: 'WAIT',
        timeframeState: h4 ? 'WAIT' : 'DATA UNAVAILABLE',
        direction: 'WAIT',
        trendStrength: 'WEAK',
        marketStructure: 'Unavailable',
        currentPrice: 0,
        confirmationStatus: 'UNAVAILABLE',
        dataFreshness: 'UNAVAILABLE',
        lastCandleUpdate: null,
        details: 'Waiting for BTCUSDT 4H strategic macro candles (min 20 bars).',
        confidence: 0,
        keyLevels: [],
        evidence: [],
        blockers: ['Insufficient 4H depth'],
      },
    };
  }

  const adx = h4Ind?.adx?.adx ?? 18;
  const trendStrength: BtcH4MacroResult['trendStrength'] =
    adx >= 28 ? 'STRONG' : adx >= 20 ? 'MODERATE' : 'WEAK';
  const exhaustionDetected = Boolean(h4.trendIntelligence?.exhaustionDetected);

  const supports = h4.srZones.filter((z) => z.type === 'SUPPORT' || z.type === 'DEMAND');
  const resistances = h4.srZones.filter((z) => z.type === 'RESISTANCE' || z.type === 'SUPPLY');
  const keySupport = supports[0]?.top ?? null;
  const keyResistance = resistances[0]?.bottom ?? null;

  let bias: 'BUY' | 'SELL' | 'WAIT' = 'WAIT';
  if (h4.trend === 'BULLISH') bias = 'BUY';
  else if (h4.trend === 'BEARISH') bias = 'SELL';

  const label: BtcH4MacroResult['label'] =
    bias === 'BUY' ? 'BULLISH' : bias === 'SELL' ? 'BEARISH' : 'NEUTRAL';

  const keyLevels: string[] = [];
  if (keySupport) keyLevels.push(`4H Support ${keySupport.toFixed(2)}`);
  if (keyResistance) keyLevels.push(`4H Resistance ${keyResistance.toFixed(2)}`);

  const latestBreak = h4.structureBreaks[h4.structureBreaks.length - 1];
  return {
    bias,
    label,
    trendStrength,
    keySupport,
    keyResistance,
    exhaustionDetected,
    moduleOutput: {
      timeframe: 'H4',
      role: 'MACRO TREND',
      outputLabel: label,
      timeframeState:
        bias === 'BUY'
          ? trendStrength === 'STRONG'
            ? 'STRONG BULLISH'
            : 'BULLISH'
          : bias === 'SELL'
            ? trendStrength === 'STRONG'
              ? 'STRONG BEARISH'
              : 'BEARISH'
            : 'NEUTRAL',
      direction: bias,
      trendStrength: `${trendStrength} (ADX ${adx.toFixed(1)})`,
      marketStructure: latestBreak ? `${latestBreak.type} ${latestBreak.direction}` : h4.trend,
      currentPrice: h4.lastCandleClose ?? 0,
      confirmationStatus: bias !== 'WAIT' ? 'CONFIRMED' : 'PENDING',
      dataFreshness: h4.dataFreshness ?? 'CONFIRMED',
      lastCandleUpdate: h4.lastCandleTime ?? null,
      supportLevel: keySupport,
      resistanceLevel: keyResistance,
      details: `BTC 4H Macro ${label} · Cycle: ${h4.marketCycle ?? 'N/A'} · Exhaustion: ${exhaustionDetected ? 'YES' : 'NO'}`,
      confidence: bias !== 'WAIT' ? (trendStrength === 'STRONG' ? 88 : 74) : 45,
      keyLevels,
      bullishEvidence: bias === 'BUY' ? [`4H ${h4.trend}`, `Cycle ${h4.marketCycle ?? 'MARKUP'}`] : [],
      bearishEvidence: bias === 'SELL' ? [`4H ${h4.trend}`, `Cycle ${h4.marketCycle ?? 'MARKDOWN'}`] : [],
      evidence: [`4H ${label} macro regime (${trendStrength})`],
      blockers: exhaustionDetected ? ['4H trend exhaustion warning'] : [],
    },
  };
}
