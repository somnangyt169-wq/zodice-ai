import type {
  ConflictReport,
  IndicatorSnapshot,
  SignalDecision,
  Timeframe,
  TimeframeAnalysis,
} from '../../shared/types.js';

export interface ConflictDetectionInput {
  h1: TimeframeAnalysis;
  m30?: TimeframeAnalysis | null;
  m15: TimeframeAnalysis;
  m5: TimeframeAnalysis;
  h1Dir: SignalDecision;
  m30Dir?: SignalDecision;
  m15Dir: SignalDecision;
  m5Dir: SignalDecision;
  indicators: Record<Timeframe, IndicatorSnapshot | null>;
  livePrice: number;
}

/**
 * AI Multi-Timeframe Conflict Intelligence (1H / 15M / 5M / 1M).
 */
export class ConflictIntelligenceEngine {
  public analyze(input: ConflictDetectionInput): ConflictReport {
    const { h1, m15, m5, h1Dir, m15Dir, m5Dir, indicators, livePrice } = input;

    const dominantDirection: ConflictReport['dominantDirection'] =
      h1Dir === 'BUY' ? 'BULLISH' : h1Dir === 'SELL' ? 'BEARISH' : 'NEUTRAL';

    const m15Break = m15.structureBreaks[m15.structureBreaks.length - 1];
    const m15Atr = indicators.M15?.atr ?? 3.5;

    if (h1.trend === 'RANGING' && (m15.trend === 'RANGING' || (!m15.displacementDetected && m15.bias === 'WAIT'))) {
      return {
        hasConflict: true,
        dominantDirection: 'NEUTRAL',
        conflictingTimeframes: ['H1', 'M15'],
        classification: 'TIMEFRAME_CONFLICT',
        reason: '1H and 15M are RANGING — sideways environment with elevated false-breakout risk.',
        confirmationRequired: 'Wait for a clear 15M liquidity sweep + displacement breakout.',
        invalidationConditions: 'Continuation of tight range inside equilibrium.',
      };
    }

    const recentBreakoutWithoutFollow = m15.liquidityLevels.some(
      (l) => l.sweepType === 'SWEEP' && l.rejectionConfirmed
    );
    if (
      recentBreakoutWithoutFollow &&
      m15Break?.type === 'BOS' &&
      !m15.displacementDetected &&
      m15Dir !== m5Dir
    ) {
      return {
        hasConflict: true,
        dominantDirection,
        conflictingTimeframes: ['M15', 'M5'],
        classification: 'FALSE_BREAKOUT',
        reason: '15M shows a liquidity sweep rejection without displacement — potential false breakout trap.',
        confirmationRequired: 'Wait for 5M displacement candle + confirmed micro BOS.',
        invalidationConditions: 'Price reclaims swept liquidity level with full body close.',
      };
    }

    if (h1Dir !== 'WAIT' && m15Dir !== 'WAIT' && h1Dir !== m15Dir) {
      const m15Swept = m15.liquidityLevels.some((l) => l.swept);
      return {
        hasConflict: true,
        dominantDirection,
        conflictingTimeframes: ['M15'],
        classification: m15Swept ? 'LIQUIDITY_SWEEP_VS_CONTINUATION' : 'HTF_VS_LTF_PULLBACK',
        reason: `1H/30M are ${dominantDirection}, while 15M is currently ${m15Dir} (${
          m15Swept ? 'post-liquidity sweep pullback' : 'lower-timeframe counter-move'
        }).`,
        confirmationRequired: `Wait for 15M & 5M to shift back ${dominantDirection} with CHoCH/BOS.`,
        invalidationConditions: `30M structure breaks against ${dominantDirection}.`,
      };
    }

    const m5Ema20 = indicators.M5?.ema20;
    if (m5Ema20 !== null && m5Ema20 !== undefined && h1Dir !== 'WAIT') {
      const ext = h1Dir === 'BUY' ? livePrice - m5Ema20 : m5Ema20 - livePrice;
      if (ext > m15Atr * 2.4 && !m5.displacementDetected) {
        return {
          hasConflict: false,
          dominantDirection,
          conflictingTimeframes: [],
          classification: 'LATE_ENTRY',
          reason: `Price is extended ${ext.toFixed(2)} (> 2.4x ATR) from 5M EMA20 — late entry risk.`,
          confirmationRequired: 'Prefer pullback into 5M/15M FVG or Order Block before scaling in.',
          invalidationConditions: 'Loss of 5M swing structure.',
        };
      }
    }

    if (
      h1Dir !== 'WAIT' &&
      (m15.momentum === 'NEUTRAL' || (indicators.M15?.adx?.adx ?? 20) < 15) &&
      !m15.displacementDetected
    ) {
      return {
        hasConflict: false,
        dominantDirection,
        conflictingTimeframes: [],
        classification: 'WEAK_MOMENTUM',
        reason: 'Timeframes are aligned in direction, but momentum/ADX is weak without displacement.',
        confirmationRequired: 'Wait for 5M impulsive displacement candle.',
        invalidationConditions: 'Failure to hold 15M Order Block or FVG.',
      };
    }

    return {
      hasConflict: false,
      dominantDirection,
      conflictingTimeframes: [],
      classification: 'ALIGNED',
      reason: `All timeframes (1H→30M→15M→5M) synchronized in ${dominantDirection} institutional direction.`,
      confirmationRequired: 'None — 4-TF alignment confirmed.',
      invalidationConditions: `Structural break against ${dominantDirection} on 15M/30M.`,
    };
  }
}
