import type {
  Candle,
  IndicatorSnapshot,
  TimeframeAnalysis,
  TimeframeModuleOutput,
} from '../../../shared/types.js';
import type { BtcEntryResult } from './entryEngine.js';

export interface BtcM1PrecisionResult {
  bias: 'BUY' | 'SELL' | 'WAIT';
  precisionPrice: number;
  executionRisk: 'LOW' | 'MEDIUM' | 'HIGH';
  confirmations: string[];
  moduleOutput: TimeframeModuleOutput;
}

/**
 * BTC 1M (1-minute) — Precision Entry Intelligence.
 * Subordinated to 4H/1H/30M/15M/5M context; filters 1-minute crypto noise and assesses slippage/spread risk.
 */
export function analyzeBtc1MPrecision(
  m1: TimeframeAnalysis | null,
  m1Ind: IndicatorSnapshot | null,
  m1Candles: Candle[],
  livePrice: number,
  spreadUsd: number,
  entry5M: BtcEntryResult
): BtcM1PrecisionResult {
  const executionRisk: BtcM1PrecisionResult['executionRisk'] =
    m1?.volatility === 'EXTREME' || spreadUsd > Math.max(livePrice * 0.001, 60)
      ? 'HIGH'
      : m1?.volatility === 'HIGH'
        ? 'MEDIUM'
        : 'LOW';

  if (!m1 || m1Candles.length < 15 || livePrice <= 0) {
    return {
      bias: 'WAIT',
      precisionPrice: livePrice,
      executionRisk,
      confirmations: [],
      moduleOutput: {
        timeframe: 'M1',
        role: 'PRECISION ENTRY',
        outputLabel: 'WAIT',
        timeframeState: m1 ? 'WAIT' : 'DATA UNAVAILABLE',
        direction: 'WAIT',
        trendStrength: 'WEAK',
        marketStructure: 'Unavailable',
        currentPrice: livePrice,
        confirmationStatus: 'UNAVAILABLE',
        dataFreshness: 'UNAVAILABLE',
        lastCandleUpdate: null,
        executionRisk,
        details: '1M (1-minute) BTC candles pending — 5M/15M gates remain primary.',
        confidence: 0,
        keyLevels: [],
        evidence: [],
        blockers: ['1M stream unavailable'],
      },
    };
  }

  const confirmations: string[] = [];
  const blockers: string[] = [];
  const dir = entry5M.bias;
  const expectedDir = dir === 'BUY' ? 'BULLISH' : 'BEARISH';

  if (dir === 'WAIT') {
    blockers.push('1M cannot initiate trades without 5M/15M confirmation');
  } else {
    if (m1.patterns.some((p) => p.direction === expectedDir)) {
      confirmations.push(`1M ${expectedDir.toLowerCase()} candle confirmation`);
    }
    if (m1.structureBreaks.some((b) => b.direction === expectedDir)) {
      confirmations.push(`1M micro ${expectedDir} BOS/CHoCH`);
    }
    if (
      (dir === 'BUY' && (m1.momentum === 'BULLISH' || m1.momentum === 'STRONG_BULL')) ||
      (dir === 'SELL' && (m1.momentum === 'BEARISH' || m1.momentum === 'STRONG_BEAR'))
    ) {
      confirmations.push(`1M momentum ${m1.momentum}`);
    }
    if (confirmations.length === 0) {
      blockers.push('1M waiting for micro pullback / engulfing trigger');
    }
  }

  const triggered = dir !== 'WAIT' && confirmations.length > 0 && executionRisk !== 'HIGH';
  const outBias: 'BUY' | 'SELL' | 'WAIT' = triggered ? dir : 'WAIT';

  return {
    bias: outBias,
    precisionPrice: livePrice,
    executionRisk,
    confirmations,
    moduleOutput: {
      timeframe: 'M1',
      role: 'PRECISION ENTRY',
      outputLabel: triggered ? (outBias === 'BUY' ? 'PRECISION BUY' : 'PRECISION SELL') : 'WAIT',
      timeframeState: triggered
        ? outBias === 'BUY'
          ? 'BULLISH'
          : 'BEARISH'
        : 'WAIT',
      direction: outBias,
      trendStrength: m1.momentum,
      marketStructure: m1.structureBreaks.slice(-1)[0]
        ? `${m1.structureBreaks.slice(-1)[0].type} ${m1.structureBreaks.slice(-1)[0].direction}`
        : m1.trend,
      currentPrice: m1.lastCandleClose ?? livePrice,
      confirmationStatus: triggered ? 'CONFIRMED' : blockers.length > 0 ? 'PENDING' : 'PENDING',
      dataFreshness: m1.dataFreshness ?? 'LIVE',
      lastCandleUpdate: m1.lastCandleTime ?? null,
      executionRisk,
      details: triggered
        ? `BTC 1M precision trigger (${outBias}) · Exec risk ${executionRisk}`
        : blockers[0] || `1M waiting (Exec risk ${executionRisk})`,
      confidence: triggered ? 84 : 42,
      keyLevels: [`Live $${livePrice.toFixed(2)}`],
      bullishEvidence: outBias === 'BUY' ? confirmations : [],
      bearishEvidence: outBias === 'SELL' ? confirmations : [],
      evidence: confirmations,
      blockers,
    },
  };
}
