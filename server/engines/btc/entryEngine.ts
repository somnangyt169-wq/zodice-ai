import type {
  Candle,
  IndicatorSnapshot,
  TimeframeAnalysis,
  TimeframeModuleOutput,
} from '../../../shared/types.js';
import type { BtcSetupResult } from './setupEngine.js';

export interface BtcEntryResult {
  bias: 'BUY' | 'SELL' | 'WAIT';
  entryType: 'MARKET' | 'LIMIT';
  entryPrice: number;
  entryZoneLow: number;
  entryZoneHigh: number;
  lateEntryRejected: boolean;
  confirmations: string[];
  moduleOutput: TimeframeModuleOutput;
}

/**
 * BTC 5M — Entry Intelligence (Independent Module).
 * Validates rejection candles, engulfing patterns, breakout/retest, momentum, and rejects late entries.
 */
export function analyzeBtc5MEntry(
  m5: TimeframeAnalysis | null,
  m5Ind: IndicatorSnapshot | null,
  m5Candles: Candle[],
  livePrice: number,
  setup15M: BtcSetupResult
): BtcEntryResult {
  const atr = m5Ind?.atr ?? Math.max(livePrice * 0.0025, 80);

  if (!m5 || m5Candles.length < 20 || livePrice <= 0) {
    return {
      bias: 'WAIT',
      entryType: 'MARKET',
      entryPrice: livePrice,
      entryZoneLow: livePrice,
      entryZoneHigh: livePrice,
      lateEntryRejected: false,
      confirmations: [],
      moduleOutput: {
        timeframe: 'M5',
        role: 'ENTRY EXECUTION',
        outputLabel: 'WAIT',
        direction: 'WAIT',
        trendStrength: 'WEAK',
        marketStructure: 'Unavailable',
        currentPrice: livePrice,
        confirmationStatus: 'UNAVAILABLE',
        lastCandleUpdate: null,
        details: 'Waiting for live BTCUSDT 5M entry data.',
        confidence: 0,
        keyLevels: [],
        evidence: ['Waiting for live BTCUSDT 5M entry data.'],
        blockers: ['Insufficient 5M data'],
      },
    };
  }

  const dir = setup15M.bias;
  const isBuy = dir === 'BUY';
  const expectedDir = isBuy ? 'BULLISH' : 'BEARISH';

  const confirmations: string[] = [];
  const blockers: string[] = [];

  if (dir === 'WAIT') {
    blockers.push('15M setup not active — 5M standing by');
  } else {
    const dirPatterns = m5.patterns.filter((p) => p.direction === expectedDir);
    if (dirPatterns.length > 0) {
      confirmations.push(`5M pattern: ${dirPatterns[dirPatterns.length - 1].name}`);
    }
    if (m5.displacementDetected && m5.displacementDirection === expectedDir) {
      confirmations.push(`5M ${expectedDir} displacement`);
    }
    const lastBreak = m5.structureBreaks[m5.structureBreaks.length - 1];
    if (lastBreak && lastBreak.direction === expectedDir) {
      confirmations.push(`5M ${lastBreak.type} ${expectedDir}`);
    }
    const momentumAligned = isBuy
      ? m5.momentum === 'BULLISH' || m5.momentum === 'STRONG_BULL'
      : m5.momentum === 'BEARISH' || m5.momentum === 'STRONG_BEAR';
    if (momentumAligned) {
      confirmations.push(`5M momentum ${m5.momentum}`);
    }

    // Buying / Selling pressure check on last 2 closed 5M candles
    const c = m5Candles[m5Candles.length - 1];
    const range = Math.max(0.01, c.high - c.low);
    const closePos = (c.close - c.low) / range;
    if ((isBuy && closePos >= 0.58) || (!isBuy && closePos <= 0.42)) {
      confirmations.push(isBuy ? 'Strong 5M buying close' : 'Strong 5M selling close');
    }

    // Counter-momentum check
    const opposingMomentum = isBuy
      ? m5.momentum === 'BEARISH' || m5.momentum === 'STRONG_BEAR'
      : m5.momentum === 'BULLISH' || m5.momentum === 'STRONG_BULL';
    if (opposingMomentum) {
      blockers.push(`Opposing 5M momentum (${m5.momentum})`);
    }
  }

  // Late-entry / overextension rejection against 5M EMA20 (> 2.2x ATR)
  let lateEntryRejected = false;
  const ema20 = m5Ind?.ema20;
  if (dir !== 'WAIT' && ema20 !== null && ema20 !== undefined && atr > 0) {
    const ext = isBuy ? livePrice - ema20 : ema20 - livePrice;
    if (ext > atr * 2.2) {
      lateEntryRejected = true;
      blockers.push(`Late entry rejected: BTC moved ${ext.toFixed(2)} (> 2.2x 5M ATR) past EMA20`);
    }
  }

  let bias: 'BUY' | 'SELL' | 'WAIT' = dir;
  if (blockers.length > 0 || confirmations.length < 2) {
    if (dir !== 'WAIT' && confirmations.length < 2) {
      blockers.push(`Need >= 2 5M entry confirmations (have ${confirmations.length})`);
    }
    bias = 'WAIT';
  }

  const entryZoneLow = Number((livePrice - atr * 0.2).toFixed(2));
  const entryZoneHigh = Number((livePrice + atr * 0.2).toFixed(2));

  return {
    bias,
    entryType: 'MARKET',
    entryPrice: Number(livePrice.toFixed(2)),
    entryZoneLow,
    entryZoneHigh,
    lateEntryRejected,
    confirmations,
    moduleOutput: {
      timeframe: 'M5',
      role: 'ENTRY EXECUTION',
      outputLabel: bias === 'BUY' ? 'BUY ENTRY' : bias === 'SELL' ? 'SELL ENTRY' : 'WAIT',
      direction: bias,
      trendStrength: m5.momentum,
      marketStructure: m5.trend,
      currentPrice: livePrice,
      confirmationStatus: bias === 'WAIT' ? 'PENDING' : 'CONFIRMED',
      lastCandleUpdate: m5.lastCandleTime ?? null,
      details: confirmations.length > 0 ? confirmations.join(' · ') : m5.summary,
      confidence: bias === 'WAIT' ? 25 : Math.min(96, 55 + confirmations.length * 10),
      keyLevels: [
        `Entry Zone ${entryZoneLow.toFixed(2)}–${entryZoneHigh.toFixed(2)}`,
        ...(ema20 ? [`5M EMA20 ${ema20.toFixed(2)}`] : []),
      ],
      evidence: confirmations.length > 0 ? confirmations : [m5.summary],
      blockers,
    },
  };
}
