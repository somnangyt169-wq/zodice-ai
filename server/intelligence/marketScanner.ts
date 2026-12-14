import type {
  BtcOverviewPayload,
  MarketScannerPayload,
  MarketScannerRow,
  SystemOverviewPayload,
} from '../../shared/types.js';

/**
 * Multi-Asset Market Scanner comparing XAUUSD and BTCUSDT independently in real time.
 */
export function buildMarketScannerPayload(
  xauOverview: SystemOverviewPayload,
  btcOverview: BtcOverviewPayload
): MarketScannerPayload {
  const xauRow: MarketScannerRow = {
    symbol: 'XAUUSD',
    name: 'Gold Spot / USD',
    feedStatus: xauOverview.tvStatus.feedStatus,
    price: xauOverview.tick?.bid ?? null,
    dailyChangePercent: xauOverview.tick?.dailyChangePercent ?? null,
    spread: xauOverview.tick?.spread ?? null,
    sessionLabel: xauOverview.sessions.marketStatusLabel,
    h4Bias: xauOverview.zodiceSummary?.timeframeStates.H4?.bias ?? 'WAIT',
    h1Bias: xauOverview.zodiceSummary?.timeframeStates.H1.bias ?? 'WAIT',
    m30Bias: xauOverview.zodiceSummary?.timeframeStates.M30.bias ?? 'WAIT',
    m15Bias: xauOverview.zodiceSummary?.timeframeStates.M15.bias ?? 'WAIT',
    m5Bias: xauOverview.zodiceSummary?.timeframeStates.M5.bias ?? 'WAIT',
    m1Bias: xauOverview.zodiceSummary?.timeframeStates.M1?.bias ?? 'WAIT',
    decision:
      xauOverview.latestSignal?.tradeDecision ??
      xauOverview.latestSignal?.decision ??
      'WAIT',
    confidenceScore: xauOverview.latestSignal?.confidenceScore ?? 0,
    volatility: xauOverview.analysis.M15?.volatility ?? 'NORMAL',
    regime: xauOverview.zodiceSummary?.marketRegimeClass ?? 'UNCERTAIN',
    entryPrice:
      xauOverview.latestSignal &&
      (xauOverview.latestSignal.decision === 'BUY' || xauOverview.latestSignal.decision === 'SELL')
        ? xauOverview.latestSignal.entryPrice
        : null,
    stopLoss:
      xauOverview.latestSignal &&
      (xauOverview.latestSignal.decision === 'BUY' || xauOverview.latestSignal.decision === 'SELL')
        ? xauOverview.latestSignal.stopLoss
        : null,
    tp1:
      xauOverview.latestSignal &&
      (xauOverview.latestSignal.decision === 'BUY' || xauOverview.latestSignal.decision === 'SELL')
        ? xauOverview.latestSignal.tp1
        : null,
    updatedAt: xauOverview.lastSuccessfulAnalysisAt,
  };

  const btcRow: MarketScannerRow = {
    symbol: 'BTCUSDT',
    name: 'Bitcoin / TetherUS',
    feedStatus: btcOverview.feedStatus.feedStatus,
    price: btcOverview.tick?.last ?? btcOverview.tick?.bid ?? null,
    dailyChangePercent: btcOverview.tick?.dailyChangePercent ?? null,
    spread: btcOverview.tick?.spread ?? null,
    sessionLabel: '24/7 CRYPTO',
    h4Bias: btcOverview.zodiceSummary?.timeframeStates.H4?.bias ?? 'WAIT',
    h1Bias: btcOverview.zodiceSummary?.timeframeStates.H1.bias ?? 'WAIT',
    m30Bias: btcOverview.zodiceSummary?.timeframeStates.M30.bias ?? 'WAIT',
    m15Bias: btcOverview.zodiceSummary?.timeframeStates.M15.bias ?? 'WAIT',
    m5Bias: btcOverview.zodiceSummary?.timeframeStates.M5.bias ?? 'WAIT',
    m1Bias: btcOverview.zodiceSummary?.timeframeStates.M1?.bias ?? 'WAIT',
    decision:
      btcOverview.latestSignal?.tradeDecision ??
      btcOverview.latestSignal?.decision ??
      'WAIT',
    confidenceScore: btcOverview.latestSignal?.confidenceScore ?? 0,
    volatility: btcOverview.analysis.M15?.volatility ?? 'NORMAL',
    regime: btcOverview.zodiceSummary?.marketRegimeClass ?? 'UNCERTAIN',
    entryPrice:
      btcOverview.latestSignal &&
      (btcOverview.latestSignal.decision === 'BUY' || btcOverview.latestSignal.decision === 'SELL')
        ? btcOverview.latestSignal.entryPrice
        : null,
    stopLoss:
      btcOverview.latestSignal &&
      (btcOverview.latestSignal.decision === 'BUY' || btcOverview.latestSignal.decision === 'SELL')
        ? btcOverview.latestSignal.stopLoss
        : null,
    tp1:
      btcOverview.latestSignal &&
      (btcOverview.latestSignal.decision === 'BUY' || btcOverview.latestSignal.decision === 'SELL')
        ? btcOverview.latestSignal.tp1
        : null,
    updatedAt: btcOverview.lastSuccessfulAnalysisAt,
  };

  return {
    timestamp: Date.now(),
    markets: [xauRow, btcRow],
  };
}
