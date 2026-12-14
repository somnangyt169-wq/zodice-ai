import type {
  IndicatorSnapshot,
  MarketRegimeClass,
  Timeframe,
  TimeframeAnalysis,
} from '../../shared/types.js';

export interface MarketRegimeAssessment {
  regime: MarketRegimeClass;
  strategyGuidance: string;
  isTrendFollowingAllowed: boolean;
  isRangeTradingOnly: boolean;
  isHighRiskVolatility: boolean;
}

/**
 * Dedicated Market Regime Detection Engine (1H / 30M / 15M / 5M).
 */
export class MarketRegimeEngine {
  public classify(
    analyses: Record<Timeframe, TimeframeAnalysis | null>,
    indicators: Record<Timeframe, IndicatorSnapshot | null>
  ): MarketRegimeAssessment {
    const h1 = analyses.H1;
    const m30 = analyses.M30;
    const m15 = analyses.M15;
    const m5 = analyses.M5;

    if (!h1 || !m30 || !m15 || !m5) {
      return {
        regime: 'UNCERTAIN',
        strategyGuidance: 'Incomplete 4-TF structure (1H/30M/15M/5M). Wait for all timeframes to synchronize.',
        isTrendFollowingAllowed: false,
        isRangeTradingOnly: false,
        isHighRiskVolatility: false,
      };
    }

    const m15Adx = indicators.M15?.adx?.adx ?? indicators.M30?.adx?.adx ?? 18;
    const m30LatestBreak = m30.structureBreaks[m30.structureBreaks.length - 1];
    const m15LatestBreak = m15.structureBreaks[m15.structureBreaks.length - 1];

    if (m15.volatility === 'EXTREME' || m30.volatility === 'EXTREME') {
      return {
        regime: 'HIGH VOLATILITY',
        strategyGuidance: 'Extreme volatility detected — widen stops or stand aside until candles normalize.',
        isTrendFollowingAllowed: false,
        isRangeTradingOnly: false,
        isHighRiskVolatility: true,
      };
    }

    if (m15.volatility === 'LOW' && m30.volatility === 'LOW' && m15Adx < 16) {
      return {
        regime: 'CONSOLIDATION',
        strategyGuidance: 'Low-volatility compression. Do not force trend trades; watch for liquidity sweep + displacement breakout.',
        isTrendFollowingAllowed: false,
        isRangeTradingOnly: true,
        isHighRiskVolatility: false,
      };
    }

    if (m15.volatility === 'LOW' && m30.trend === 'RANGING') {
      return {
        regime: 'LOW VOLATILITY',
        strategyGuidance: 'Low volatility environment — wait for session expansion (London/NY) or clear displacement.',
        isTrendFollowingAllowed: false,
        isRangeTradingOnly: true,
        isHighRiskVolatility: false,
      };
    }

    if (
      (h1.trend === 'BULLISH' && m30.trend === 'BEARISH') ||
      (h1.trend === 'BEARISH' && m30.trend === 'BULLISH') ||
      (m30LatestBreak?.type === 'CHoCH' &&
        ((h1.trend === 'BULLISH' && m30LatestBreak.direction === 'BEARISH') ||
          (h1.trend === 'BEARISH' && m30LatestBreak.direction === 'BULLISH')))
    ) {
      return {
        regime: 'REVERSAL FORMING',
        strategyGuidance: '30M structure opposing 1H direction — reversal or deep correction forming. Wait for resolution.',
        isTrendFollowingAllowed: false,
        isRangeTradingOnly: false,
        isHighRiskVolatility: false,
      };
    }

    if (
      (m30.trend === 'RANGING' || m15.trend === 'RANGING') &&
      (m15.displacementDetected || m5.displacementDetected || m15LatestBreak?.type === 'BOS')
    ) {
      return {
        regime: 'BREAKOUT FORMING',
        strategyGuidance: 'Displacement emerging out of range — confirm close & retest to avoid false breakout.',
        isTrendFollowingAllowed: true,
        isRangeTradingOnly: false,
        isHighRiskVolatility: false,
      };
    }

    if (
      (h1.trend === 'RANGING' && m30.trend === 'RANGING') ||
      (m30.trend === 'RANGING' && m15.trend === 'RANGING') ||
      (m15Adx < 16 && m15.trend === 'RANGING')
    ) {
      return {
        regime: 'RANGING',
        strategyGuidance: 'Ranging market detected — do not apply trend-following blindly. Require liquidity sweep at range extremes.',
        isTrendFollowingAllowed: false,
        isRangeTradingOnly: true,
        isHighRiskVolatility: false,
      };
    }

    const m15Rsi = indicators.M15?.rsi14 ?? 50;
    const m15Exhausted =
      (h1.trend === 'BULLISH' && m15Rsi >= 76 && m15.patterns.some((p) => p.direction === 'BEARISH')) ||
      (h1.trend === 'BEARISH' && m15Rsi <= 24 && m15.patterns.some((p) => p.direction === 'BULLISH'));
    if (m15Exhausted) {
      return {
        regime: 'TREND EXHAUSTION',
        strategyGuidance: 'Extreme RSI + opposing rejection pattern detected — avoid chasing late trend entries; watch for pullback.',
        isTrendFollowingAllowed: false,
        isRangeTradingOnly: false,
        isHighRiskVolatility: false,
      };
    }

    if (h1.trend === 'BULLISH' && (m30.trend === 'BULLISH' || m15.trend === 'BULLISH')) {
      const strong = m15Adx >= 22 && m30.trend === 'BULLISH';
      return {
        regime: strong ? 'STRONG BULLISH TREND' : 'WEAK BULLISH TREND',
        strategyGuidance: strong
          ? 'Strong institutional bullish trend — seek discount/OTE pullbacks and bullish BOS/FVG continuations.'
          : 'Moderate/weak bullish trend — require clean 15M/5M structure confirmation.',
        isTrendFollowingAllowed: true,
        isRangeTradingOnly: false,
        isHighRiskVolatility: false,
      };
    }

    if (h1.trend === 'BEARISH' && (m30.trend === 'BEARISH' || m15.trend === 'BEARISH')) {
      const strong = m15Adx >= 22 && m30.trend === 'BEARISH';
      return {
        regime: strong ? 'STRONG BEARISH TREND' : 'WEAK BEARISH TREND',
        strategyGuidance: strong
          ? 'Strong institutional bearish trend — seek premium/OTE pullbacks and bearish BOS/FVG continuations.'
          : 'Moderate/weak bearish trend — require clean 15M/5M structure confirmation.',
        isTrendFollowingAllowed: true,
        isRangeTradingOnly: false,
        isHighRiskVolatility: false,
      };
    }

    return {
      regime: 'UNCERTAIN',
      strategyGuidance: 'Mixed signals across timeframes — capital preservation prioritized.',
      isTrendFollowingAllowed: false,
      isRangeTradingOnly: false,
      isHighRiskVolatility: false,
    };
  }
}
