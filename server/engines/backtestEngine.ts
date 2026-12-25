import type {
  BacktestReport,
  BacktestTrade,
  Candle,
  MarketSymbol,
  SignalRecord,
  SignalStatus,
  Timeframe,
  TradingViewStatus,
  UserPreferences,
} from '../../shared/types.js';
import { BASE_DEFAULT_PREFERENCES, DEFAULT_XAUUSD_SPEC } from '../../shared/defaults.js';
import type { AppDatabase } from '../db/database.js';
import { ChartAnalyzerEngine } from './chartAnalyzerEngine.js';
import { IndicatorEngine } from './indicatorEngine.js';
import { computeWilsonCi } from './performanceEngine.js';
import { ZodiceIntelligenceEngine } from './zodiceIntelligence.js';

function createBacktestDbShim(): AppDatabase {
  const signals: SignalRecord[] = [];
  const learning: Array<Record<string, unknown>> = [];
  return {
    getSignals: (limit = 200, symbol?: MarketSymbol) =>
      signals.filter((s) => !symbol || s.symbol === symbol).slice(0, limit),
    getActiveSignals: (symbol?: MarketSymbol) =>
      signals.filter(
        (s) =>
          (!symbol || s.symbol === symbol) &&
          (s.status === 'WATCHING' || s.status === 'CONFIRMED' || s.status === 'LIVE' || s.status === 'ANALYZING')
      ),
    updateSignalStatus: (id: string, status: SignalStatus, reason?: string) => {
      const idx = signals.findIndex((s) => s.id === id);
      if (idx >= 0) {
        signals[idx] = {
          ...signals[idx],
          status,
          updatedAt: Date.now(),
          ...(reason !== undefined ? { invalidationReason: reason } : {}),
        };
      }
    },
    getLearningOutcomes: (limit = 200) => learning.slice(0, limit),
    saveLearningOutcome: (entry: Record<string, unknown>) => {
      learning.unshift(entry);
      if (learning.length > 200) learning.length = 200;
    },
  } as unknown as AppDatabase;
}

export interface BacktestOptions {
  spreadPrice?: number; // e.g., 0.25 ($0.25)
  commissionPerLot?: number; // e.g., $7.00 round-turn
  slippagePrice?: number; // e.g., 0.05
  lotSize?: number; // e.g., 0.10
  preferences?: UserPreferences;
}

export function aggregateCandles(m5Candles: Candle[], intervalSec: number): Candle[] {
  const buckets = new Map<number, Candle>();
  for (const c of m5Candles) {
    const bucketTime = Math.floor(c.time / intervalSec) * intervalSec;
    const existing = buckets.get(bucketTime);
    if (!existing) {
      buckets.set(bucketTime, {
        time: bucketTime,
        open: c.open,
        high: c.high,
        low: c.low,
        close: c.close,
        volume: c.volume,
        isComplete: true,
      });
    } else {
      existing.high = Math.max(existing.high, c.high);
      existing.low = Math.min(existing.low, c.low);
      existing.close = c.close;
      existing.volume += c.volume;
    }
  }
  return Array.from(buckets.values()).sort((a, b) => a.time - b.time);
}

export class BacktestEngine {
  public run(m5Candles: Candle[], options?: BacktestOptions): BacktestReport {
    const spreadPrice = options?.spreadPrice ?? 0.25;
    const commissionPerLot = options?.commissionPerLot ?? 7.0;
    const slippagePrice = options?.slippagePrice ?? 0.05;
    const lotSize = options?.lotSize ?? 0.1;
    const prefs = options?.preferences ?? BASE_DEFAULT_PREFERENCES;

    const memDb = createBacktestDbShim();
    const indEngine = new IndicatorEngine();
    const chartEngine = new ChartAnalyzerEngine();
    const zodice = new ZodiceIntelligenceEngine(memDb);

    const trades: BacktestTrade[] = [];
    const warmup = 240; // ~20 hours of M5 candles so H1/M30/M15/M5 all have history
    const inSampleEnd = Math.floor(m5Candles.length * 0.7);

    let openPos: {
      entryTime: number;
      direction: 'BUY' | 'SELL';
      entryPrice: number;
      stopLoss: number;
      tp1: number;
      confidence: number;
      regime: string;
    } | null = null;

    for (let i = warmup; i < m5Candles.length; i++) {
      const bar = m5Candles[i];

      // Check exit on open position first (conservative: SL checked before TP on same bar)
      if (openPos) {
        let exitPrice: number | null = null;
        let outcome: 'WIN' | 'LOSS' | null = null;

        if (openPos.direction === 'BUY') {
          if (bar.low <= openPos.stopLoss) {
            exitPrice = openPos.stopLoss - slippagePrice;
            outcome = 'LOSS';
          } else if (bar.high >= openPos.tp1) {
            exitPrice = openPos.tp1 - slippagePrice;
            outcome = 'WIN';
          }
        } else {
          if (bar.high >= openPos.stopLoss) {
            exitPrice = openPos.stopLoss + slippagePrice;
            outcome = 'LOSS';
          } else if (bar.low <= openPos.tp1) {
            exitPrice = openPos.tp1 + slippagePrice;
            outcome = 'WIN';
          }
        }

        if (exitPrice !== null && outcome !== null) {
          const diff =
            openPos.direction === 'BUY'
              ? exitPrice - openPos.entryPrice
              : openPos.entryPrice - exitPrice;
          const grossDollars = diff * lotSize * 100;
          const commission = commissionPerLot * lotSize;
          const netPnlDollars = Number((grossDollars - commission).toFixed(2));
          const risk = Math.abs(openPos.entryPrice - openPos.stopLoss);
          const rrRealized = risk > 0 ? Number((diff / risk).toFixed(2)) : 0;

          trades.push({
            entryTime: openPos.entryTime,
            exitTime: bar.time,
            direction: openPos.direction,
            entryPrice: openPos.entryPrice,
            stopLoss: openPos.stopLoss,
            tp1: openPos.tp1,
            exitPrice: Number(exitPrice.toFixed(2)),
            outcome,
            netPnlDollars,
            rrRealized,
            confidence: openPos.confidence,
            regime: openPos.regime,
          });
          openPos = null;
        }
        continue;
      }

      // Evaluate every 3 bars (15 min) on strictly past completed bars (zero look-ahead)
      if (i % 3 !== 0) continue;

      const sliceM5 = m5Candles.slice(Math.max(0, i - 300), i + 1);
      const sliceM15 = aggregateCandles(sliceM5, 900);
      const sliceM30 = aggregateCandles(sliceM5, 1800);
      const sliceH1 = aggregateCandles(sliceM5, 3600);
      const sliceH4 = aggregateCandles(sliceM5, 14400);

      if (sliceH1.length < 18 || sliceM30.length < 18 || sliceM15.length < 20) continue;

      const indMap = {
        D1: null,
        H4: sliceH4.length >= 15 ? indEngine.compute('H4', sliceH4, prefs.indicators) : null,
        H1: indEngine.compute('H1', sliceH1, prefs.indicators),
        M30: indEngine.compute('M30', sliceM30, prefs.indicators),
        M15: indEngine.compute('M15', sliceM15, prefs.indicators),
        M5: indEngine.compute('M5', sliceM5, prefs.indicators),
        M1: null,
      };

      const anaMap = {
        D1: null,
        H4: sliceH4.length >= 15 ? chartEngine.analyze('H4', sliceH4, indMap.H4) : null,
        H1: chartEngine.analyze('H1', sliceH1, indMap.H1),
        M30: chartEngine.analyze('M30', sliceM30, indMap.M30),
        M15: chartEngine.analyze('M15', sliceM15, indMap.M15),
        M5: chartEngine.analyze('M5', sliceM5, indMap.M5),
        M1: null,
      };

      const mockStatus: TradingViewStatus = {
        symbol: 'XAUUSD',
        tvSymbol: 'FX:XAUUSD',
        sourceName: 'TradingView Historical Replay',
        state: 'CONNECTED',
        feedStatus: 'LIVE',
        lastTickTime: bar.time * 1000,
        lastCandleTime: {
          D1: bar.time * 1000,
          H4: bar.time * 1000,
          H1: bar.time * 1000,
          M30: bar.time * 1000,
          M15: bar.time * 1000,
          M5: bar.time * 1000,
          M1: bar.time * 1000,
        },
        missingCandles: { D1: 0, H4: 0, H1: 0, M30: 0, M15: 0, M5: 0, M1: 0 },
        reconnectAttempts: 0,
        errorMessage: null,
        isStale: false,
        dataAgeMs: 0,
      };

      const res = zodice.evaluate(
        {
          tvStatus: mockStatus,
          tick: {
            symbol: 'XAUUSD',
            bid: bar.close,
            ask: Number((bar.close + spreadPrice).toFixed(2)),
            spread: spreadPrice,
            spreadPoints: Math.round(spreadPrice * 100),
            last: bar.close,
            time: bar.time * 1000,
            source: 'TRADINGVIEW',
          },
          symbolSpec: DEFAULT_XAUUSD_SPEC,
          analyses: anaMap,
          indicators: indMap,
          newsRisk: 'LOW',
          newsConditions: 'Historical Backtest',
          macroBias: 'NEUTRAL',
          preferences: prefs,
        },
        bar.time * 1000
      );

      if (res.signal.decision === 'BUY' || res.signal.decision === 'SELL') {
        const entryWithSlip =
          res.signal.decision === 'BUY'
            ? bar.close + spreadPrice + slippagePrice
            : bar.close - slippagePrice;
        const regimeLabel =
          anaMap.H1?.trend === 'RANGING'
            ? 'RANGING'
            : anaMap.M15?.volatility === 'HIGH' || anaMap.M15?.volatility === 'EXTREME'
              ? 'HIGH_VOLATILITY'
              : 'TRENDING';

        openPos = {
          entryTime: bar.time,
          direction: res.signal.decision,
          entryPrice: Number(entryWithSlip.toFixed(2)),
          stopLoss: res.signal.stopLoss,
          tp1: res.signal.tp1,
          confidence: res.signal.confidenceScore,
          regime: regimeLabel,
        };
      }
    }

    const summarize = (list: BacktestTrade[]) => {
      const wins = list.filter((t) => t.outcome === 'WIN');
      const losses = list.filter((t) => t.outcome === 'LOSS');
      const grossWin = wins.reduce((s, t) => s + Math.max(0, t.netPnlDollars), 0);
      const grossLoss = Math.abs(losses.reduce((s, t) => s + Math.min(0, t.netPnlDollars), 0));
      const winRate = list.length > 0 ? Number(((wins.length / list.length) * 100).toFixed(1)) : 0;
      const pf =
        grossLoss > 0 ? Number((grossWin / grossLoss).toFixed(2)) : grossWin > 0 ? 99.99 : 0;
      return { wins: wins.length, losses: losses.length, winRate, pf };
    };

    const allSum = summarize(trades);
    const oosSplitTime = m5Candles[inSampleEnd]?.time ?? Infinity;
    const oosTrades = trades.filter((t) => t.entryTime >= oosSplitTime);
    const oosSum = summarize(oosTrades);

    let equity = 0;
    let peak = 0;
    let maxDd = 0;
    for (const t of trades) {
      equity += t.netPnlDollars;
      if (equity > peak) peak = equity;
      const dd = peak - equity;
      if (dd > maxDd) maxDd = dd;
    }

    const buyTrades = trades.filter((t) => t.direction === 'BUY');
    const sellTrades = trades.filter((t) => t.direction === 'SELL');
    const buyWins = buyTrades.filter((t) => t.outcome === 'WIN').length;
    const sellWins = sellTrades.filter((t) => t.outcome === 'WIN').length;

    const regimeSummary: BacktestReport['regimeSummary'] = {};
    for (const t of trades) {
      if (!regimeSummary[t.regime]) {
        regimeSummary[t.regime] = { trades: 0, winRate: 0, netPnl: 0 };
      }
      regimeSummary[t.regime].trades += 1;
      regimeSummary[t.regime].netPnl = Number(
        (regimeSummary[t.regime].netPnl + t.netPnlDollars).toFixed(2)
      );
    }
    for (const reg of Object.keys(regimeSummary)) {
      const sub = trades.filter((t) => t.regime === reg);
      regimeSummary[reg].winRate = summarize(sub).winRate;
    }

    return {
      runAt: Date.now(),
      barsTested: m5Candles.length,
      inSampleBars: inSampleEnd,
      outOfSampleBars: m5Candles.length - inSampleEnd,
      spreadPrice,
      commissionPerLot,
      slippagePrice,
      totalTrades: trades.length,
      wins: allSum.wins,
      losses: allSum.losses,
      winRate: allSum.winRate,
      profitFactor: allSum.pf,
      expectancyDollars:
        trades.length > 0 ? Number((equity / trades.length).toFixed(2)) : 0,
      maxDrawdownDollars: Number(maxDd.toFixed(2)),
      averageRR:
        trades.length > 0
          ? Number((trades.reduce((s, t) => s + t.rrRealized, 0) / trades.length).toFixed(2))
          : 0,
      buyAccuracy:
        buyTrades.length > 0 ? Number(((buyWins / buyTrades.length) * 100).toFixed(1)) : 0,
      sellAccuracy:
        sellTrades.length > 0 ? Number(((sellWins / sellTrades.length) * 100).toFixed(1)) : 0,
      outOfSampleWinRate: oosSum.winRate,
      outOfSampleProfitFactor: oosSum.pf,
      winRateCiLow: computeWilsonCi(allSum.wins, trades.length).low,
      winRateCiHigh: computeWilsonCi(allSum.wins, trades.length).high,
      sampleSizeNote:
        trades.length < 30
          ? `Small sample (n=${trades.length} < 30) — wider 95% CI; collect >= 30 OOS trades before tuning thresholds.`
          : `Validated sample (n=${trades.length}) with OOS split.`,
      regimeSummary,
      trades,
    };
  }
}
