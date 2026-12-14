import type {
  IndicatorSnapshot,
  TimeframeAnalysis,
  TimeframeModuleOutput,
} from '../../../shared/types.js';
import type { BtcTrendResult } from './trendEngine.js';

export interface BtcStructureResult {
  bias: 'BUY' | 'SELL' | 'WAIT';
  alignedWith1H: boolean;
  bosOrChoch: string;
  sweepDetected: boolean;
  moduleOutput: TimeframeModuleOutput;
}

/**
 * BTC 30M — Structure Intelligence (Independent Module).
 * Analyzes intermediate market structure, BOS/CHoCH, supply/demand, liquidity sweeps, and 1H alignment.
 */
export function analyzeBtc30MStructure(
  m30: TimeframeAnalysis | null,
  m30Ind: IndicatorSnapshot | null,
  h1Trend: BtcTrendResult
): BtcStructureResult {
  if (!m30 || m30.candleCount < 25) {
    return {
      bias: 'WAIT',
      alignedWith1H: false,
      bosOrChoch: 'Insufficient 30M data',
      sweepDetected: false,
      moduleOutput: {
        timeframe: 'M30',
        role: 'STRUCTURE CONFIRMATION',
        outputLabel: 'WAIT',
        direction: 'WAIT',
        trendStrength: 'WEAK',
        marketStructure: 'Unavailable',
        currentPrice: 0,
        confirmationStatus: 'UNAVAILABLE',
        lastCandleUpdate: null,
        details: 'Waiting for BTCUSDT 30M structure data.',
        confidence: 0,
        keyLevels: [],
        evidence: ['Waiting for BTCUSDT 30M structure data.'],
        blockers: ['Insufficient 30M candles'],
      },
    };
  }

  const latestBreak = m30.structureBreaks[m30.structureBreaks.length - 1];
  const bosOrChoch = latestBreak
    ? `${latestBreak.type} ${latestBreak.direction} @ ${latestBreak.price.toFixed(2)}`
    : 'No recent 30M BOS/CHoCH';

  const recentSweep = m30.liquidityLevels.find((l) => l.swept && l.sweepType === 'SWEEP');
  const sweepDetected = Boolean(recentSweep);

  const evidence: string[] = [];
  const blockers: string[] = [];

  let bias: 'BUY' | 'SELL' | 'WAIT' = 'WAIT';
  const macdBull = (m30Ind?.macd?.histogram ?? 0) > 0;
  const macdBear = (m30Ind?.macd?.histogram ?? 0) < 0;

  if (
    m30.trend === 'BULLISH' &&
    (m30.bias === 'BUY' || latestBreak?.direction === 'BULLISH' || macdBull)
  ) {
    bias = 'BUY';
    evidence.push(`30M structure BULLISH (${bosOrChoch})`);
  } else if (
    m30.trend === 'BEARISH' &&
    (m30.bias === 'SELL' || latestBreak?.direction === 'BEARISH' || macdBear)
  ) {
    bias = 'SELL';
    evidence.push(`30M structure BEARISH (${bosOrChoch})`);
  } else {
    blockers.push(`30M intermediate structure ranging/neutral (${m30.trend})`);
  }

  if (recentSweep) {
    evidence.push(`30M liquidity sweep detected: ${recentSweep.label}`);
  }

  const alignedWith1H = h1Trend.bias !== 'WAIT' && bias === h1Trend.bias;
  if (h1Trend.bias !== 'WAIT' && bias !== 'WAIT' && !alignedWith1H) {
    blockers.push(`30M (${bias}) conflicts with 1H (${h1Trend.bias})`);
  }

  const keyLevels = m30.srZones
    .slice(-2)
    .map((z) => `${z.type} ${z.bottom.toFixed(2)}–${z.top.toFixed(2)}`);

  const confidence =
    bias === 'WAIT'
      ? 30
      : Math.min(95, 55 + (alignedWith1H ? 25 : 0) + (sweepDetected ? 10 : 0) + (latestBreak ? 5 : 0));

  return {
    bias,
    alignedWith1H,
    bosOrChoch,
    sweepDetected,
    moduleOutput: {
      timeframe: 'M30',
      role: 'STRUCTURE CONFIRMATION',
      outputLabel: bias === 'BUY' ? 'BULLISH STRUCTURE' : bias === 'SELL' ? 'BEARISH STRUCTURE' : 'WAIT',
      direction: bias,
      trendStrength: alignedWith1H ? 'ALIGNED' : 'MIXED',
      marketStructure: bosOrChoch,
      currentPrice: m30.lastCandleClose ?? 0,
      confirmationStatus: bias === 'WAIT' ? 'PENDING' : alignedWith1H ? 'CONFIRMED' : 'CONFLICT',
      lastCandleUpdate: m30.lastCandleTime ?? null,
      details: evidence.length > 0 ? evidence.join(' · ') : m30.summary,
      confidence,
      keyLevels,
      evidence: evidence.length > 0 ? evidence : [m30.summary],
      blockers,
    },
  };
}
