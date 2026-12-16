import type {
  MarketScannerPayload,
  MarketScannerRow,
  SystemOverviewPayload,
} from '../../shared/types.js';

/**
 * XAUUSD Market Scanner (3-TF: 1H / 15M / 5M).
 */
export function buildMarketScannerPayload(
  xauOverview: SystemOverviewPayload
): MarketScannerPayload {
  const xauRow: MarketScannerRow = {
    symbol: 'XAUUSD',
    name: 'Gold Spot / USD',
    feedStatus: xauOverview.tvStatus.feedStatus,
    price: xauOverview.tick?.bid ?? null,
    dailyChangePercent: xauOverview.tick?.dailyChangePercent ?? null,
    spread: xauOverview.tick?.spread ?? null,
    sessionLabel: xauOverview.sessions.marketStatusLabel,
    h4Bias: xauOverview.zodiceSummary?.timeframeStates.H1.bias ?? 'WAIT',
    h1Bias: xauOverview.zodiceSummary?.timeframeStates.H1.bias ?? 'WAIT',
    m30Bias: xauOverview.zodiceSummary?.timeframeStates.M30.bias ?? 'WAIT',
    m15Bias: xauOverview.zodiceSummary?.timeframeStates.M15.bias ?? 'WAIT',
    m5Bias: xauOverview.zodiceSummary?.timeframeStates.M5.bias ?? 'WAIT',
    m1Bias: 'WAIT',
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
    updatedAt: Date.now(),
  };

  return {
    timestamp: Date.now(),
    markets: [xauRow],
  };
}
