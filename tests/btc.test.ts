import { describe, expect, it } from 'vitest';
import type { Candle, Timeframe } from '../shared/types.js';
import { AppDatabase } from '../server/db/database.js';
import { DEFAULT_BTCUSDT_SPEC, TradingViewMarketService } from '../server/data/tradingview/tradingViewService.js';
import { IndicatorEngine } from '../server/engines/indicatorEngine.js';
import { ChartAnalyzerEngine } from '../server/engines/chartAnalyzerEngine.js';
import { BtcIntelligenceEngine } from '../server/engines/btc/btcIntelligenceEngine.js';
import { evaluateBtcRisk } from '../server/engines/btc/riskEngine.js';
import { PlatformOrchestrator } from '../server/services/orchestrator.js';

function makeBtcCandles(count: number, startPrice: number, step: number, intervalSec: number): Candle[] {
  const baseTime = Math.floor(Date.now() / 1000) - count * intervalSec;
  const out: Candle[] = [];
  for (let i = 0; i < count; i++) {
    const prev = startPrice + (i - 1) * step + Math.sin((i - 1) / 4) * 90;
    const close = startPrice + i * step + Math.sin(i / 4) * 90;
    const open = i === 0 ? startPrice : prev;
    const wick = 65 + (i % 4) * 20;
    out.push({
      time: baseTime + i * intervalSec,
      open: Number(open.toFixed(2)),
      high: Number((Math.max(open, close) + wick).toFixed(2)),
      low: Number((Math.min(open, close) - wick).toFixed(2)),
      close: Number(close.toFixed(2)),
      volume: 120 + (i % 10) * 25,
      isComplete: true,
    });
  }
  return out;
}

describe('ZODICE Multi-Asset BTCUSDT Intelligence Suite', () => {
  it('1. Rejects stale or disconnected BTCUSDT feeds and never fabricates LIVE signals', () => {
    const db = new AppDatabase(':memory:');
    const btcFeed = new TradingViewMarketService(db, {
      symbol: 'BTCUSDT',
      tvSymbol: 'BINANCE:BTCUSDT',
      staleThresholdMs: 5000,
    });
    const btcEngine = new BtcIntelligenceEngine(db);

    // Disconnected state -> WAIT
    const disconnectedRes = btcEngine.evaluate({
      feedStatus: btcFeed.getStatus(),
      tick: null,
      symbolSpec: DEFAULT_BTCUSDT_SPEC,
      candles: { H1: [], M30: [], M15: [], M5: [] },
      analyses: { H1: null, M30: null, M15: null, M5: null },
      indicators: { H1: null, M30: null, M15: null, M5: null },
      btcNews: [],
      preferences: db.getPreferences(),
    });
    expect(disconnectedRes.signal.decision).toBe('WAIT');
    expect(disconnectedRes.signal.rejectionReasons?.[0]).toContain('DATA DISCONNECTED');

    // Stale state -> WAIT
    const now = Date.now();
    btcFeed.ingest({
      tick: {
        symbol: 'BTCUSDT',
        bid: 96500,
        ask: 96502,
        spread: 2,
        spreadPoints: 200,
        last: 96501,
        time: now - 20000,
        source: 'TRADINGVIEW',
      },
    }, now - 20000);
    btcFeed.checkStaleness(now);
    const staleStatus = btcFeed.getStatus(now);
    expect(staleStatus.isStale).toBe(true);
    expect(staleStatus.feedStatus).toBe('STALE');

    const staleRes = btcEngine.evaluate(
      {
        feedStatus: staleStatus,
        tick: btcFeed.getTick(),
        symbolSpec: DEFAULT_BTCUSDT_SPEC,
        candles: { H1: [], M30: [], M15: [], M5: [] },
        analyses: { H1: null, M30: null, M15: null, M5: null },
        indicators: { H1: null, M30: null, M15: null, M5: null },
        btcNews: [],
        preferences: db.getPreferences(),
      },
      now
    );
    expect(staleRes.signal.decision).toBe('WAIT');
    expect(staleRes.signal.rejectionReasons?.[0]).toContain('STALE DATA');
    db.close();
  });

  it('2. Persists BTCUSDT candles independently from XAUUSD and recovers after restart', () => {
    const db = new AppDatabase(':memory:');
    const m5Btc = makeBtcCandles(80, 95000, 35, 300);
    const m5Xau = makeBtcCandles(80, 3600, 0.5, 300);

    db.saveCandles('M5', m5Xau, 'XAUUSD');
    db.saveCandles('M5', m5Btc, 'BTCUSDT');

    const recoveredXau = db.getCachedCandles('M5', 100, 'XAUUSD');
    const recoveredBtc = db.getCachedCandles('M5', 100, 'BTCUSDT');

    expect(recoveredXau.length).toBe(80);
    expect(recoveredBtc.length).toBe(80);
    expect(recoveredXau[0].close).toBeLessThan(5000);
    expect(recoveredBtc[0].close).toBeGreaterThan(90000);

    // BTC TradingView service constructor recovers BTC candles automatically
    const btcService = new TradingViewMarketService(db, {
      symbol: 'BTCUSDT',
      tvSymbol: 'BINANCE:BTCUSDT',
    });
    expect(btcService.getCandles('M5').length).toBe(80);
    db.close();
  });

  it('3. Evaluates BTC 4-TF modules independently and computes dynamic ATR/structure SL & TP without assuming balance', () => {
    const db = new AppDatabase(':memory:');
    const indEngine = new IndicatorEngine();
    const chartEngine = new ChartAnalyzerEngine();
    const btcEngine = new BtcIntelligenceEngine(db);

    const h1 = makeBtcCandles(120, 91000, 55, 3600);
    const m30 = makeBtcCandles(120, 93500, 32, 1800);
    const m15 = makeBtcCandles(120, 95200, 20, 900);
    const m5 = makeBtcCandles(120, 96500, 14, 300);
    const lastPrice = m5[m5.length - 1].close;

    const candles: Record<Timeframe, Candle[]> = { H1: h1, M30: m30, M15: m15, M5: m5 };
    const indicators = {
      H1: indEngine.compute('H1', h1),
      M30: indEngine.compute('M30', m30),
      M15: indEngine.compute('M15', m15),
      M5: indEngine.compute('M5', m5),
    };
    const analyses = {
      H1: chartEngine.analyze('H1', h1, indicators.H1),
      M30: chartEngine.analyze('M30', m30, indicators.M30),
      M15: chartEngine.analyze('M15', m15, indicators.M15),
      M5: chartEngine.analyze('M5', m5, indicators.M5),
    };

    const now = Date.now();
    const res = btcEngine.evaluate(
      {
        feedStatus: {
          state: 'CONNECTED',
          feedStatus: 'LIVE',
          sourceName: 'Binance Spot WS (BTCUSDT)',
          lastTickTime: now,
          lastCandleTime: { H1: now, M30: now, M15: now, M5: now },
          reconnectAttempts: 0,
          errorMessage: null,
          isStale: false,
          dataAgeMs: 100,
          volume24h: 25000,
          quoteVolume24h: 2400000000,
        },
        tick: {
          symbol: 'BTCUSDT',
          bid: lastPrice,
          ask: lastPrice + 1.5,
          spread: 1.5,
          spreadPoints: 150,
          last: lastPrice,
          time: now,
          dailyChangePercent: 2.4,
          source: 'TRADINGVIEW',
        },
        symbolSpec: DEFAULT_BTCUSDT_SPEC,
        candles,
        analyses,
        indicators,
        btcNews: [],
        preferences: db.getPreferences(),
      },
      now
    );

    expect(res.summary.timeframeModules?.H1.role).toBe('MACRO TREND');
    expect(res.summary.timeframeModules?.M30.role).toBe('STRUCTURE CONFIRMATION');
    expect(res.summary.timeframeModules?.M15.role).toBe('SETUP DETECTION');
    expect(res.summary.timeframeModules?.M5.role).toBe('ENTRY EXECUTION');

    // Risk engine never assumes account balance when omitted
    const riskNoBal = evaluateBtcRisk({
      isBuy: true,
      entryPrice: lastPrice,
      spread: 1.5,
      invalidationPrice: lastPrice - 420,
      analyses,
      indicators,
      trendStrength: 'STRONG',
      riskPercent: 0.5,
      accountBalanceUsd: null,
    });
    expect(riskNoBal.configuredAccountBalanceUsd).toBeNull();
    expect(riskNoBal.recommendedBtcQty).toBeNull();
    expect(riskNoBal.riskReward1).toBeGreaterThanOrEqual(1.5);
    expect(riskNoBal.tp1).toBeGreaterThan(lastPrice);
    expect(riskNoBal.stopLoss).toBeLessThan(lastPrice);

    // With explicit account balance, calculates BTC qty
    const riskWithBal = evaluateBtcRisk({
      isBuy: true,
      entryPrice: lastPrice,
      spread: 1.5,
      invalidationPrice: lastPrice - 420,
      analyses,
      indicators,
      trendStrength: 'STRONG',
      riskPercent: 0.5,
      accountBalanceUsd: 10000,
    });
    expect(riskWithBal.riskAmountUsd).toBe(50);
    expect(riskWithBal.recommendedBtcQty).toBeGreaterThan(0);
    db.close();
  });

  it('4. Orchestrator runs XAUUSD and BTCUSDT independently and populates MarketScanner', () => {
    const db = new AppDatabase(':memory:');
    const orch = new PlatformOrchestrator(db);
    const now = Date.now();

    orch.xauFeed.ingest({
      tick: {
        symbol: 'XAUUSD',
        bid: 3650.0,
        ask: 3650.3,
        spread: 0.3,
        spreadPoints: 30,
        last: 3650.0,
        time: now,
        source: 'TRADINGVIEW',
      },
      candles: {
        H1: makeBtcCandles(60, 3600, 0.8, 3600),
        M30: makeBtcCandles(60, 3620, 0.5, 1800),
        M15: makeBtcCandles(60, 3635, 0.3, 900),
        M5: makeBtcCandles(60, 3642, 0.2, 300),
      },
    });

    orch.btcFeed.ingest({
      tick: {
        symbol: 'BTCUSDT',
        bid: 97000,
        ask: 97002,
        spread: 2,
        spreadPoints: 200,
        last: 97001,
        time: now,
        dailyChangePercent: 1.85,
        source: 'TRADINGVIEW',
      },
      candles: {
        H1: makeBtcCandles(60, 94000, 45, 3600),
        M30: makeBtcCandles(60, 95500, 25, 1800),
        M15: makeBtcCandles(60, 96200, 15, 900),
        M5: makeBtcCandles(60, 96600, 8, 300),
      },
    });

    const xauOv = orch.runFullAnalysisCycle();
    const btcOv = orch.runBtcAnalysisCycle();
    const scanner = orch.getMarketScanner();

    expect(xauOv.tick?.symbol).toBe('XAUUSD');
    expect(btcOv.tick?.symbol).toBe('BTCUSDT');
    expect(scanner.markets.length).toBe(2);
    expect(scanner.markets[0].symbol).toBe('XAUUSD');
    expect(scanner.markets[1].symbol).toBe('BTCUSDT');
    expect(scanner.markets[0].price).toBe(3650);
    expect(scanner.markets[1].price).toBe(97001);

    orch.stop();
    db.close();
  });
});
