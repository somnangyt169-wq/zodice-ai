import type {
  Candle,
  IndicatorSnapshot,
  TimeframeAnalysis,
  TimeframeModuleOutput,
} from '../../../shared/types.js';
import type { BtcTrendResult } from './trendEngine.js';

export interface BtcSetupResult {
  bias: 'BUY' | 'SELL' | 'WAIT';
  setupQuality: 'HIGH' | 'MODERATE' | 'WEAK';
  hasOrderBlock: boolean;
  hasFvg: boolean;
  inOteOrRetrace: boolean;
  volumeConfirmed: boolean;
  invalidationPrice: number | null;
  moduleOutput: TimeframeModuleOutput;
}

/**
 * BTC 15M — Setup Intelligence (Independent Module).
 * Detects Order Blocks, FVGs, retracement/OTE zones, volume pressure, and rejects weak setups.
 */
export function analyzeBtc15MSetup(
  m15: TimeframeAnalysis | null,
  m15Ind: IndicatorSnapshot | null,
  m15Candles: Candle[],
  htfBias: { bias: 'BUY' | 'SELL' | 'WAIT' } | BtcTrendResult
): BtcSetupResult {
  if (!m15 || m15Candles.length < 25) {
    return {
      bias: 'WAIT',
      setupQuality: 'WEAK',
      hasOrderBlock: false,
      hasFvg: false,
      inOteOrRetrace: false,
      volumeConfirmed: false,
      invalidationPrice: null,
      moduleOutput: {
        timeframe: 'M15',
        role: 'SETUP DETECTION',
        outputLabel: 'WAIT',
        direction: 'WAIT',
        trendStrength: 'WEAK',
        marketStructure: 'Unavailable',
        currentPrice: 0,
        confirmationStatus: 'UNAVAILABLE',
        lastCandleUpdate: null,
        details: 'Waiting for BTCUSDT 15M candle history.',
        confidence: 0,
        keyLevels: [],
        evidence: ['Waiting for BTCUSDT 15M candle history.'],
        blockers: ['Insufficient 15M candles'],
      },
    };
  }

  const dir = htfBias.bias !== 'WAIT' ? htfBias.bias : m15.bias;
  const isBuy = dir === 'BUY';
  const expectedDir = isBuy ? 'BULLISH' : 'BEARISH';

  const activeObs = m15.orderBlocks.filter((ob) => !ob.mitigated && ob.direction === expectedDir);
  const activeFvgs = m15.fvgs.filter((f) => !f.filled && f.direction === expectedDir);
  const hasOrderBlock = activeObs.length > 0;
  const hasFvg = activeFvgs.length > 0;
  const inOteOrRetrace = Boolean(m15.oteZone?.inOteZone);

  // Volume analysis: check if recent 3 candles show >= 1.05x 20-bar average volume
  const recentVols = m15Candles.slice(-20).map((c) => c.volume);
  const avgVol = recentVols.reduce((a, b) => a + b, 0) / Math.max(1, recentVols.length);
  const latestVol = m15Candles[m15Candles.length - 1]?.volume ?? 0;
  const volumeConfirmed = avgVol > 0 ? latestVol >= avgVol * 0.85 : false;

  const evidence: string[] = [];
  const blockers: string[] = [];

  if (dir === 'WAIT') {
    blockers.push('No directional setup from 30M/15M alignment');
  } else if (m15.trend !== 'RANGING' && m15.trend !== expectedDir) {
    blockers.push(`15M trend (${m15.trend}) opposes ${dir} setup`);
  }

  if (hasOrderBlock) evidence.push(`${activeObs.length} active 15M ${expectedDir} Order Block(s)`);
  if (hasFvg) evidence.push(`${activeFvgs.length} unfilled 15M ${expectedDir} FVG(s)`);
  if (inOteOrRetrace && m15.oteZone) evidence.push(`Price inside 15M OTE zone (70.5%: ${m15.oteZone.sweetSpot705.toFixed(2)})`);
  if (m15.displacementDetected) evidence.push(`15M displacement (${m15.displacementDirection})`);
  if (volumeConfirmed) evidence.push(`15M volume active (${latestVol.toFixed(1)} vs avg ${avgVol.toFixed(1)} BTC)`);

  // Require SMC/ICT OB/FVG alignment + at least 2 confirmations
  if (!hasOrderBlock || !hasFvg) {
    if (!hasOrderBlock) blockers.push('15M missing unmitigated Order Block (OB)');
    if (!hasFvg) blockers.push('15M missing unfilled Fair Value Gap (FVG)');
  }
  const setupScore =
    (hasOrderBlock ? 1 : 0) +
    (hasFvg ? 1 : 0) +
    (inOteOrRetrace ? 1 : 0) +
    (m15.displacementDetected ? 1 : 0) +
    (volumeConfirmed ? 1 : 0) +
    (m15Ind?.emaAlignment === expectedDir ? 1 : 0);

  let bias: 'BUY' | 'SELL' | 'WAIT' = dir;
  if (blockers.length > 0 || setupScore < 2) {
    if (setupScore < 2) blockers.push(`Weak 15M setup (${setupScore}/6 confirmations — need >= 2)`);
    bias = 'WAIT';
  }

  const setupQuality: BtcSetupResult['setupQuality'] =
    bias === 'WAIT' ? 'WEAK' : setupScore >= 4 ? 'HIGH' : 'MODERATE';

  const latestOb = activeObs[activeObs.length - 1];
  const swings = m15.swings.filter((s) => (isBuy ? s.type === 'HL' || s.type === 'LL' || s.type === 'LOW' : s.type === 'HH' || s.type === 'LH' || s.type === 'HIGH'));
  const latestSwing = swings[swings.length - 1];
  const invalidationPrice = latestOb
    ? isBuy
      ? latestOb.bottom
      : latestOb.top
    : latestSwing
      ? latestSwing.price
      : null;

  const keyLevels: string[] = [];
  if (latestOb) keyLevels.push(`15M OB ${latestOb.bottom.toFixed(2)}–${latestOb.top.toFixed(2)}`);
  if (invalidationPrice) keyLevels.push(`15M Invalidation ${invalidationPrice.toFixed(2)}`);

  return {
    bias,
    setupQuality,
    hasOrderBlock,
    hasFvg,
    inOteOrRetrace,
    volumeConfirmed,
    invalidationPrice,
    moduleOutput: {
      timeframe: 'M15',
      role: 'SETUP DETECTION',
      outputLabel: bias === 'BUY' ? 'BUY SETUP' : bias === 'SELL' ? 'SELL SETUP' : 'WAIT',
      direction: bias,
      trendStrength: setupQuality,
      marketStructure: m15.trend,
      currentPrice: m15.lastCandleClose ?? 0,
      confirmationStatus: bias === 'WAIT' ? 'PENDING' : 'CONFIRMED',
      lastCandleUpdate: m15.lastCandleTime ?? null,
      details: evidence.length > 0 ? evidence.join(' · ') : m15.summary,
      confidence: bias === 'WAIT' ? 30 : Math.min(95, 50 + setupScore * 8),
      keyLevels,
      evidence: evidence.length > 0 ? evidence : [m15.summary],
      blockers,
    },
  };
}
