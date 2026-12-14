import type {
  DataFeedStatus,
  IndicatorSnapshot,
  MarketSymbol,
  RouterMarketRegime,
  StrategyEvaluation,
  StrategyRouterReport,
  Timeframe,
  TimeframeAnalysis,
} from '../../shared/types.js';

export interface StrategyRouterInput {
  market: MarketSymbol;
  dataQuality: DataFeedStatus;
  newsRisk: 'LOW' | 'MEDIUM' | 'HIGH' | 'EXTREME';
  analyses: Record<Timeframe, TimeframeAnalysis | null>;
  indicators: Record<Timeframe, IndicatorSnapshot | null>;
  livePrice: number;
}

/**
 * Classifies the market into one of the 10 institutional regimes.
 */
export function detectRouterMarketRegime(input: StrategyRouterInput): RouterMarketRegime {
  const { dataQuality, newsRisk, analyses, indicators } = input;
  const h1 = analyses.H1;
  const m15 = analyses.M15;

  if (dataQuality !== 'LIVE' || !h1 || !m15) {
    return 'UNCERTAIN_OR_DISCONNECTED';
  }
  if (newsRisk === 'EXTREME') {
    return 'NEWS_DRIVEN_MARKET';
  }

  const m15Adx = indicators.M15?.adx?.adx ?? 18;
  const m15Vol = m15.volatility;
  const m30Break = analyses.M30?.structureBreaks[analyses.M30.structureBreaks.length - 1];

  if (m30Break?.type === 'CHoCH' && ((h1.trend === 'BULLISH' && m30Break.direction === 'BEARISH') || (h1.trend === 'BEARISH' && m30Break.direction === 'BULLISH'))) {
    return 'REVERSAL_CONDITIONS';
  }
  if (m15.displacementDetected && m15.structureBreaks.some((b) => b.type === 'BOS')) {
    if (m15Adx >= 26 && h1.trend === 'BULLISH') return 'STRONG_UPTREND';
    if (m15Adx >= 26 && h1.trend === 'BEARISH') return 'STRONG_DOWNTREND';
    return 'BREAKOUT_CONDITIONS';
  }
  if (m15Vol === 'HIGH' || m15Vol === 'EXTREME') {
    return 'HIGH_VOLATILITY';
  }
  if (m15Vol === 'LOW' && m15Adx < 16) {
    return 'LOW_VOLATILITY';
  }
  if (h1.trend === 'BULLISH' && m15Adx >= 24) return 'STRONG_UPTREND';
  if (h1.trend === 'BEARISH' && m15Adx >= 24) return 'STRONG_DOWNTREND';
  if (m15.trend === 'RANGING' || m15Adx < 18) return 'SIDEWAYS_MARKET';
  return 'WEAK_TREND';
}

/**
 * Central Intelligent Strategy Router (Sections 5 & 6).
 * Evaluates all 11 strategy families independently and selects only regime-appropriate strategies,
 * disabling/ignoring conflicting or unsuited families and never double-counting correlated indicators.
 */
export function routeStrategies(input: StrategyRouterInput): StrategyRouterReport {
  const regime = detectRouterMarketRegime(input);
  const { market, dataQuality, analyses, indicators, livePrice, newsRisk } = input;
  const h4 = analyses.H4;
  const m15 = analyses.M15;
  const m5 = analyses.M5;
  const m1 = analyses.M1;
  const h1 = analyses.H1;
  const m30 = analyses.M30;
  const m15Ind = indicators.M15;
  const m5Ind = indicators.M5;

  const isTrending =
    regime === 'STRONG_UPTREND' || regime === 'STRONG_DOWNTREND' || regime === 'WEAK_TREND';
  const isSideways = regime === 'SIDEWAYS_MARKET' || regime === 'LOW_VOLATILITY';
  const isBlockedRegime =
    regime === 'UNCERTAIN_OR_DISCONNECTED' || regime === 'NEWS_DRIVEN_MARKET';

  const strategies: StrategyEvaluation[] = [];

  // 0. 4H Macro Context (Advisory only — active decision stack is 1H · 30M · 15M · 5M · 1M)
  strategies.push({
    strategyId: 'MACRO_TREND_4H',
    strategyName: '4H Macro Trend Context (Advisory)',
    family: 'TREND_FOLLOWING',
    market,
    timeframe: 'H4',
    regime,
    bias: h4?.trend === 'BULLISH' ? 'BULLISH' : h4?.trend === 'BEARISH' ? 'BEARISH' : 'NEUTRAL',
    detectedConditions: [
      h4 ? `4H Trend: ${h4.trend}` : '4H Data unavailable',
      h4?.trendIntelligence ? `Strength ${h4.trendIntelligence.strengthScore}/100` : 'No strength score',
    ],
    entryRelevance: 'LOW',
    invalidatingConditions: h4?.trendIntelligence?.exhaustionDetected ? ['4H exhaustion detected'] : [],
    dataQuality: h4 ? dataQuality : 'DISCONNECTED',
    status: !h4 ? 'DISABLED' : 'IGNORED',
    reason: h4
      ? 'Advisory background only; active signal stack uses 1H · 30M · 15M · 5M · 1M.'
      : '4H advisory candle data unavailable.',
  });

  // 1. Smart Money Concepts & ICT (Mandatory OB + CHoCH + FVG gate across 1H–1M)
  const activeObCount = m15?.orderBlocks.filter((o) => !o.mitigated).length ?? 0;
  const activeFvgCount = m15?.fvgs.filter((f) => !f.filled).length ?? 0;
  const chochCount =
    (m15?.structureBreaks.filter((b) => b.type === 'CHoCH').length ?? 0) +
    (m5?.structureBreaks.filter((b) => b.type === 'CHoCH').length ?? 0);
  const smcBull =
    (m15?.structureBreaks.slice(-1)[0]?.direction === 'BULLISH' ||
      m15?.orderBlocks.some((o) => !o.mitigated && o.direction === 'BULLISH')) ?? false;
  const smcBear =
    (m15?.structureBreaks.slice(-1)[0]?.direction === 'BEARISH' ||
      m15?.orderBlocks.some((o) => !o.mitigated && o.direction === 'BEARISH')) ?? false;
  strategies.push({
    strategyId: 'SMC_STRUCTURE',
    strategyName: 'Smart Money Concepts & ICT (OB + CHoCH + FVG)',
    family: 'SMC',
    market,
    timeframe: 'M15',
    regime,
    bias: smcBull && !smcBear ? 'BULLISH' : smcBear && !smcBull ? 'BEARISH' : 'NEUTRAL',
    detectedConditions: [
      `${activeObCount} active OB`,
      `${chochCount} CHoCH`,
      `${activeFvgCount} unfilled FVG`,
    ],
    entryRelevance: 'HIGH',
    invalidatingConditions: isBlockedRegime ? ['Data/news restriction active'] : [],
    dataQuality,
    status: isBlockedRegime ? 'DISABLED' : 'SELECTED',
    reason: isBlockedRegime
      ? `Disabled during ${regime}.`
      : 'Mandatory SMC & ICT strategy across 1H · 30M · 15M · 5M · 1M (requires OB + CHoCH + FVG).',
  });

  // 2. Price Action (Candlestick rejection, engulfing, pin bars)
  const m5BullPat = m5?.patterns.some((p) => p.direction === 'BULLISH') ?? false;
  const m5BearPat = m5?.patterns.some((p) => p.direction === 'BEARISH') ?? false;
  strategies.push({
    strategyId: 'PRICE_ACTION_REJECTION',
    strategyName: 'Price Action Rejection & Engulfing',
    family: 'PRICE_ACTION',
    market,
    timeframe: 'M5',
    regime,
    bias: m5BullPat && !m5BearPat ? 'BULLISH' : m5BearPat && !m5BullPat ? 'BEARISH' : 'NEUTRAL',
    detectedConditions: m5?.patterns.slice(-2).map((p) => p.name) ?? ['No 5M pattern'],
    entryRelevance: 'HIGH',
    invalidatingConditions: [],
    dataQuality,
    status: isBlockedRegime ? 'DISABLED' : 'SELECTED',
    reason: isBlockedRegime
      ? `Disabled during ${regime}.`
      : 'Selected to verify actual candle confirmation on 5M.',
  });

  // 3. Trend-Following (EMA + ADX) — enabled only in trending/breakout markets, disabled in sideways
  const emaBull = m15Ind?.emaAlignment === 'BULLISH' && (m15Ind?.adx?.adx ?? 0) >= 18;
  const emaBear = m15Ind?.emaAlignment === 'BEARISH' && (m15Ind?.adx?.adx ?? 0) >= 18;
  strategies.push({
    strategyId: 'TREND_EMA_ADX',
    strategyName: 'EMA Stack & ADX Trend Continuation',
    family: 'TREND_FOLLOWING',
    market,
    timeframe: 'H1',
    regime,
    bias: emaBull ? 'BULLISH' : emaBear ? 'BEARISH' : h1?.trend === 'BULLISH' ? 'BULLISH' : h1?.trend === 'BEARISH' ? 'BEARISH' : 'NEUTRAL',
    detectedConditions: [
      `15M EMA: ${m15Ind?.emaAlignment ?? 'NEUTRAL'}`,
      `15M ADX: ${(m15Ind?.adx?.adx ?? 0).toFixed(1)}`,
    ],
    entryRelevance: isTrending ? 'HIGH' : 'LOW',
    invalidatingConditions: isSideways ? ['Sideways/low-ADX chop invalidates trend-following'] : [],
    dataQuality,
    status: isBlockedRegime ? 'DISABLED' : isSideways ? 'IGNORED' : 'SELECTED',
    reason: isSideways
      ? 'Ignored: market is sideways/low-volatility — trend-following disabled to avoid chop.'
      : isBlockedRegime
        ? `Disabled during ${regime}.`
        : 'Selected: directional trend & ADX regime confirmed.',
  });

  // 4. Momentum (RSI + MACD — confirmation only, never standalone command)
  const rsi = m5Ind?.rsi14 ?? 50;
  const macdHist = m5Ind?.macd?.histogram ?? 0;
  strategies.push({
    strategyId: 'MOMENTUM_RSI_MACD',
    strategyName: 'RSI & MACD Momentum Confirmation',
    family: 'MOMENTUM',
    market,
    timeframe: 'M5',
    regime,
    bias: rsi >= 54 && macdHist > 0 ? 'BULLISH' : rsi <= 46 && macdHist < 0 ? 'BEARISH' : 'NEUTRAL',
    detectedConditions: [`5M RSI ${rsi.toFixed(1)}`, `MACD Hist ${macdHist.toFixed(3)}`],
    entryRelevance: 'MEDIUM',
    invalidatingConditions: rsi > 72 || rsi < 28 ? ['Momentum exhaustion extreme'] : [],
    dataQuality,
    status: isBlockedRegime ? 'DISABLED' : 'SELECTED',
    reason: isBlockedRegime
      ? `Disabled during ${regime}.`
      : 'Selected strictly as secondary momentum confirmation (never standalone).',
  });

  // 5. Support, Resistance & Supply/Demand
  const nearSr = m15?.srZones.slice(-2).map((z) => `${z.type} ${z.bottom.toFixed(2)}–${z.top.toFixed(2)}`) ?? [];
  strategies.push({
    strategyId: 'SR_SUPPLY_DEMAND',
    strategyName: 'Supply, Demand & Major S/R Zones',
    family: 'SR_SUPPLY_DEMAND',
    market,
    timeframe: 'M30',
    regime,
    bias:
      m30?.premiumDiscount?.currentZone === 'DISCOUNT'
        ? 'BULLISH'
        : m30?.premiumDiscount?.currentZone === 'PREMIUM'
          ? 'BEARISH'
          : 'NEUTRAL',
    detectedConditions: nearSr.length > 0 ? nearSr : ['No immediate S/R zone'],
    entryRelevance: 'HIGH',
    invalidatingConditions: [],
    dataQuality,
    status: isBlockedRegime ? 'DISABLED' : 'SELECTED',
    reason: isBlockedRegime
      ? `Disabled during ${regime}.`
      : 'Selected to validate structural S/R & supply/demand barriers.',
  });

  // 6. Breakout Strategy — selected only in BREAKOUT_CONDITIONS / HIGH_VOLATILITY
  const isBreakoutRegime = regime === 'BREAKOUT_CONDITIONS' || regime === 'HIGH_VOLATILITY';
  strategies.push({
    strategyId: 'BREAKOUT_EXPANSION',
    strategyName: 'Displacement & Volatility Breakout',
    family: 'BREAKOUT',
    market,
    timeframe: 'M15',
    regime,
    bias:
      m15?.displacementDetected && m15.displacementDirection === 'BULLISH'
        ? 'BULLISH'
        : m15?.displacementDetected && m15.displacementDirection === 'BEARISH'
          ? 'BEARISH'
          : 'NEUTRAL',
    detectedConditions: [m15?.displacementDetected ? `Displacement ${m15.displacementDirection}` : 'No displacement'],
    entryRelevance: isBreakoutRegime ? 'HIGH' : 'LOW',
    invalidatingConditions: isSideways ? ['High fake-breakout risk in sideways chop'] : [],
    dataQuality,
    status: isBlockedRegime ? 'DISABLED' : isBreakoutRegime ? 'SELECTED' : 'IGNORED',
    reason: isBreakoutRegime
      ? 'Selected: active displacement & expansion detected.'
      : 'Ignored: current regime is not a validated breakout.',
  });

  // 7. Liquidity Sweep Strategy
  const swept = m30?.liquidityLevels.filter((l) => l.swept && l.sweepType === 'SWEEP') ?? [];
  const lastSweep = swept[swept.length - 1];
  strategies.push({
    strategyId: 'LIQUIDITY_SWEEP',
    strategyName: 'BSL/SSL Liquidity Sweep & Reversal',
    family: 'LIQUIDITY',
    market,
    timeframe: 'M30',
    regime,
    bias: lastSweep ? (lastSweep.type === 'SSL' ? 'BULLISH' : 'BEARISH') : 'NEUTRAL',
    detectedConditions: lastSweep ? [`Swept ${lastSweep.label}`] : ['No recent sweep'],
    entryRelevance: regime === 'REVERSAL_CONDITIONS' || swept.length > 0 ? 'HIGH' : 'MEDIUM',
    invalidatingConditions: [],
    dataQuality,
    status: isBlockedRegime ? 'DISABLED' : 'SELECTED',
    reason: isBlockedRegime ? `Disabled during ${regime}.` : 'Selected to track BSL/SSL traps and stop-hunts.',
  });

  // 8. Range & Mean-Reversion (Bollinger + RSI) — ONLY in SIDEWAYS_MARKET / LOW_VOLATILITY!
  const bb = m15Ind?.bollinger;
  const bbBias =
    bb && livePrice > 0
      ? livePrice <= bb.lower && rsi < 40
        ? 'BULLISH'
        : livePrice >= bb.upper && rsi > 60
          ? 'BEARISH'
          : 'NEUTRAL'
      : 'NEUTRAL';
  strategies.push({
    strategyId: 'MEAN_REVERSION_BB_RSI',
    strategyName: 'Range Mean-Reversion (Bollinger + RSI)',
    family: 'MEAN_REVERSION',
    market,
    timeframe: 'M15',
    regime,
    bias: bbBias,
    detectedConditions: bb ? [`BB ${bb.lower.toFixed(2)}–${bb.upper.toFixed(2)}`] : ['No BB'],
    entryRelevance: isSideways ? 'HIGH' : 'LOW',
    invalidatingConditions: isTrending ? ['Trending market invalidates mean-reversion fading'] : [],
    dataQuality,
    status: isBlockedRegime ? 'DISABLED' : isSideways ? 'SELECTED' : 'DISABLED',
    reason: isSideways
      ? 'Selected: sideways/low-volatility range confirmed.'
      : 'Disabled: never use mean-reversion counter-trend in active trend/breakout regimes.',
  });

  // 9. Volatility & Volume Analysis (ATR + VWAP + Tick/Exchange Volume)
  const vwap = m15Ind?.vwap;
  strategies.push({
    strategyId: 'VOLATILITY_VOLUME',
    strategyName: 'ATR Volatility & VWAP/Volume Filter',
    family: 'VOLATILITY_VOLUME',
    market,
    timeframe: 'M15',
    regime,
    bias: vwap && livePrice > 0 ? (livePrice > vwap ? 'BULLISH' : 'BEARISH') : 'NEUTRAL',
    detectedConditions: [
      `15M ATR ${(m15Ind?.atr ?? 0).toFixed(2)}`,
      vwap ? `VWAP ${vwap.toFixed(2)}` : 'VWAP N/A',
    ],
    entryRelevance: 'MEDIUM',
    invalidatingConditions: m15?.volatility === 'EXTREME' ? ['Extreme volatility spike'] : [],
    dataQuality,
    status: isBlockedRegime ? 'DISABLED' : 'SELECTED',
    reason: 'Selected to calibrate SL cushions and detect abnormal volatility spikes.',
  });

  // 10. Fibonacci & OTE Retracement Confluence
  const ote = m15?.oteZone;
  strategies.push({
    strategyId: 'FIBONACCI_OTE',
    strategyName: 'Fibonacci OTE (62%–79%) Retracement',
    family: 'FIBONACCI_GEOMETRY',
    market,
    timeframe: 'M15',
    regime,
    bias: ote?.inOteZone ? ote.direction : 'NEUTRAL',
    detectedConditions: ote
      ? [`OTE 70.5%: ${ote.sweetSpot705.toFixed(2)} (${ote.inOteZone ? 'IN ZONE' : 'OUT'})`]
      : ['No active OTE swing'],
    entryRelevance: ote?.inOteZone ? 'HIGH' : 'LOW',
    invalidatingConditions: [],
    dataQuality,
    status: isBlockedRegime ? 'DISABLED' : ote ? 'SELECTED' : 'IGNORED',
    reason: ote
      ? 'Selected for Fibonacci retracement confluence.'
      : 'Ignored: no clear Fibonacci OTE swing available.',
  });

  // 11. News & Macro Event Risk Filter
  strategies.push({
    strategyId: 'NEWS_MACRO',
    strategyName: `${market === 'XAUUSD' ? 'USD ForexFactory' : 'Crypto & Fed'} News Risk Gate`,
    family: 'NEWS_MACRO',
    market,
    timeframe: 'H1',
    regime,
    bias: 'NEUTRAL',
    detectedConditions: [`News Risk: ${newsRisk}`],
    entryRelevance: newsRisk === 'HIGH' || newsRisk === 'EXTREME' ? 'HIGH' : 'LOW',
    invalidatingConditions: newsRisk === 'EXTREME' ? ['Extreme event risk window'] : [],
    dataQuality,
    status: 'SELECTED',
    reason:
      newsRisk === 'EXTREME'
        ? 'Active protection: blocks technical entries during high-impact release.'
        : 'Monitoring macro/crypto event risk.',
  });

  // 12. 1M Precision Micro-Trigger & Slippage Filter
  const m1Bull = m1?.bias === 'BUY' || m1?.patterns.some((p) => p.direction === 'BULLISH') || false;
  const m1Bear = m1?.bias === 'SELL' || m1?.patterns.some((p) => p.direction === 'BEARISH') || false;
  strategies.push({
    strategyId: 'PRECISION_MICRO_M1',
    strategyName: '1M Precision Micro-Trigger & Execution Filter',
    family: 'PRICE_ACTION',
    market,
    timeframe: 'M1',
    regime,
    bias: m1Bull && !m1Bear ? 'BULLISH' : m1Bear && !m1Bull ? 'BEARISH' : 'NEUTRAL',
    detectedConditions: [
      m1 ? `1M Vol: ${m1.volatility}` : '1M candles pending',
      m1?.patterns.slice(-1)[0]?.name ?? 'No 1M micro pattern',
    ],
    entryRelevance: m1 && m1.volatility !== 'EXTREME' ? 'MEDIUM' : 'LOW',
    invalidatingConditions:
      m1?.volatility === 'EXTREME' ? ['1M noise/extreme micro volatility spikes blocked'] : [],
    dataQuality: m1 ? dataQuality : 'DISCONNECTED',
    status: !m1 || isBlockedRegime || m1.volatility === 'EXTREME' ? 'DISABLED' : 'SELECTED',
    reason: !m1
      ? 'Disabled: 1M (1-minute) data unavailable.'
      : m1.volatility === 'EXTREME'
        ? 'Disabled: 1M extreme micro noise — HTF protection active.'
        : 'Selected for precision entry timing only (subordinated to 4H/1H/30M/15M/5M).',
  });

  const selectedStrategies = strategies.filter((s) => s.status === 'SELECTED');
  const ignoredStrategies = strategies.filter((s) => s.status === 'IGNORED');
  const disabledStrategies = strategies.filter((s) => s.status === 'DISABLED');

  // Deduplicate correlated indicator/momentum votes by strategy family before computing consensus
  const familyBias = new Map<string, 'BULLISH' | 'BEARISH' | 'NEUTRAL'>();
  for (const s of selectedStrategies) {
    const existing = familyBias.get(s.family);
    if (!existing || existing === 'NEUTRAL') {
      familyBias.set(s.family, s.bias);
    } else if (existing !== s.bias && s.bias !== 'NEUTRAL') {
      familyBias.set(s.family, 'NEUTRAL');
    }
  }
  let bullVotes = 0;
  let bearVotes = 0;
  for (const b of familyBias.values()) {
    if (b === 'BULLISH') bullVotes += 1;
    else if (b === 'BEARISH') bearVotes += 1;
  }
  const consensusDirection =
    bullVotes > bearVotes + 1 ? 'BULLISH' : bearVotes > bullVotes + 1 ? 'BEARISH' : 'NEUTRAL';
  const disagreementCount = Math.min(bullVotes, bearVotes);

  return {
    market,
    regime,
    routingSummary: `Regime ${regime}: ${selectedStrategies.length} strategies selected across ${familyBias.size} independent families, ${ignoredStrategies.length} ignored, ${disabledStrategies.length} disabled.`,
    selectedStrategies,
    ignoredStrategies,
    disabledStrategies,
    consensusDirection,
    disagreementCount,
  };
}
