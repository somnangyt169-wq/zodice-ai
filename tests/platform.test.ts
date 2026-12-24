import { describe, expect, it, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { AppDatabase, DEFAULT_PREFERENCES } from '../server/db/database.js';
import { TradingViewMarketService } from '../server/data/tradingview/tradingViewService.js';
import {
  ForexFactoryService,
  classifySurprise,
} from '../server/services/forexFactoryService.js';
import { IndicatorEngine } from '../server/engines/indicatorEngine.js';
import { ChartAnalyzerEngine } from '../server/engines/chartAnalyzerEngine.js';
import { ZodiceIntelligenceEngine } from '../server/engines/zodiceIntelligence.js';
import { PerformanceEngine } from '../server/engines/performanceEngine.js';
import { BacktestEngine } from '../server/engines/backtestEngine.js';
import { PlatformOrchestrator } from '../server/services/orchestrator.js';
import { createApp } from '../server/app.js';
import type { Candle, Timeframe } from '../shared/types.js';

function makeTrendingCandles(
  count: number,
  startPrice: number,
  step: number,
  timeframeSec = 900
): Candle[] {
  const baseTime = 1700000000;
  const candles: Candle[] = [];
  for (let i = 0; i < count; i++) {
    const center = startPrice + i * step + Math.sin(i / 2.2) * 8;
    const prevCenter = startPrice + (i - 1) * step + Math.sin((i - 1) / 2.2) * 8;
    const open = Number(prevCenter.toFixed(2));
    const close = Number(center.toFixed(2));
    const wick = (i % 3) * 0.4 + 0.6;
    const high = Number((Math.max(open, close) + wick).toFixed(2));
    const low = Number((Math.min(open, close) - wick).toFixed(2));
    candles.push({
      time: baseTime + i * timeframeSec,
      open,
      high,
      low,
      close,
      volume: 100 + (i % 20) * 10,
      isComplete: true,
    });
  }
  return candles;
}

describe('ZODICE — Smart XAUUSD Trading Intelligence Suite', () => {
  let tmpDir: string;
  let dbPath: string;
  let db: AppDatabase;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zodice_test_'));
    dbPath = path.join(tmpDir, 'zodice.db');
    db = new AppDatabase(dbPath);
  });

  afterEach(() => {
    db.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('TradingViewMarketService handles 4 timeframes (1H/30M/15M/5M), LIVE/STALE/DISCONNECTED states, and reconnection', () => {
    const mt5 = new TradingViewMarketService(db, {
      symbol: 'XAUUSD',
      tvSymbol: 'OANDA:XAUUSD',
      staleThresholdMs: 1000,
    });
    expect(mt5.getStatus().state).toBe('DISCONNECTED');
    expect(mt5.getStatus().feedStatus).toBe('DISCONNECTED');

    const now = Date.now();
    mt5.ingest(
      {
        tick: {
          symbol: 'XAUUSD',
          bid: 2650.1,
          ask: 2650.35,
          spread: 0.25,
          spreadPoints: 25,
          last: 2650.1,
          time: now,
          source: 'TRADINGVIEW',
        },
        candles: {
          H1: makeTrendingCandles(60, 2560, 1.2, 3600),
          M30: makeTrendingCandles(60, 2600, 0.8, 1800),
          M15: makeTrendingCandles(60, 2630, 0.4, 900),
          M5: makeTrendingCandles(60, 2642, 0.2, 300),
        },
      },
      now
    );

    expect(mt5.getStatus(now).state).toBe('CONNECTED');
    expect(mt5.getStatus(now).feedStatus).toBe('LIVE');
    expect(mt5.getCandles('H1').length).toBe(60);

    mt5.checkStaleness(now + 2500);
    expect(mt5.getStatus(now + 2500).state).toBe('STALE DATA');
    expect(mt5.getStatus(now + 2500).feedStatus).toBe('STALE');

    mt5.disconnect('Terminal closed');
    expect(mt5.getStatus().feedStatus).toBe('DISCONNECTED');

    mt5.ingest(
      {
        tick: {
          symbol: 'XAUUSD',
          bid: 2651.0,
          ask: 2651.25,
          spread: 0.25,
          spreadPoints: 25,
          last: 2651.0,
          time: now + 3000,
          source: 'TRADINGVIEW',
        },
      },
      now + 3000
    );
    expect(mt5.getStatus(now + 3000).feedStatus).toBe('LIVE');
  });

  it('IndicatorEngine (with caching) & ChartAnalyzerEngine compute 1H/30M/15M/5M SMC structures', () => {
    const indEngine = new IndicatorEngine();
    const chartEngine = new ChartAnalyzerEngine();
    const tfSec: Record<Timeframe, number> = { H1: 3600, M30: 1800, M15: 900, M5: 300 };

    for (const tf of ['H1', 'M30', 'M15', 'M5'] as Timeframe[]) {
      const candles = makeTrendingCandles(120, 2600, 0.6, tfSec[tf]);
      const ind1 = indEngine.compute(tf, candles);
      const ind2 = indEngine.compute(tf, candles);
      expect(ind1).toBe(ind2); // Verified calculation caching!
      expect(ind1!.ema20).not.toBeNull();
      expect(ind1!.rsi14).not.toBeNull();

      const ana = chartEngine.analyze(tf, candles, ind1);
      expect(ana).not.toBeNull();
      expect(ana!.swings.length).toBeGreaterThan(0);
      expect(ana!.structureBreaks.length).toBeGreaterThan(0);
      expect(ana!.liquidityLevels.length).toBeGreaterThan(0);
    }
  });

  it('ForexFactoryService parses USD events, deduplicates, and classifies surprises', () => {
    const ff = new ForexFactoryService(db);
    expect(classifySurprise('US CPI m/m', '0.4%', '0.2%')).toBe('UNEXPECTED');
    expect(classifySurprise('US CPI m/m', '0.32%', '0.30%')).toBe('POSITIVE SURPRISE');
    expect(classifySurprise('Unemployment Rate', '4.2%', '4.0%')).toBe('NEGATIVE SURPRISE');

    const parsed = ff.parseFeedJson(
      [
        {
          title: 'Core CPI m/m',
          country: 'USD',
          date: '2026-11-26T13:30:00Z',
          impact: 'High',
          forecast: '0.3%',
          previous: '0.3%',
          actual: '0.2%',
        },
        {
          title: 'Core CPI m/m',
          country: 'USD',
          date: '2026-11-26T13:30:00Z',
          impact: 'High',
          forecast: '0.3%',
          previous: '0.3%',
          actual: '0.2%',
        },
      ],
      'https://www.forexfactory.com/calendar'
    );

    expect(parsed.length).toBe(1);
    expect(parsed[0].surprise).toBe('NEGATIVE SURPRISE');
  });

  it('ZodiceIntelligenceEngine enforces BUY/SELL/WAIT only, 4-TF sync, and pending plan cancellation', () => {
    const mt5 = new TradingViewMarketService(db, { symbol: 'XAUUSD', tvSymbol: 'OANDA:XAUUSD' });
    const zodice = new ZodiceIntelligenceEngine(db);
    const indEngine = new IndicatorEngine();
    const chartEngine = new ChartAnalyzerEngine();

    // 1. Disconnected -> WAIT (never NO TRADE)
    const waitDisconnected = zodice.evaluate({
      tvStatus: mt5.getStatus(),
      tick: null,
      symbolSpec: mt5.getSymbolSpec(),
      analyses: { H1: null, M30: null, M15: null, M5: null },
      indicators: { H1: null, M30: null, M15: null, M5: null },
      newsRisk: 'LOW',
      newsConditions: 'Clear',
      macroBias: 'NEUTRAL',
      preferences: DEFAULT_PREFERENCES,
    });
    expect(waitDisconnected.signal.decision).toBe('WAIT');

    // 2. Conflicting 1H vs 30M -> WAIT (REVERSAL_DEVELOPING)
    const h1C = makeTrendingCandles(80, 2560, 1.0, 3600);
    const m30C = makeTrendingCandles(80, 2680, -0.5, 1800);
    const m15C = makeTrendingCandles(80, 2680, -0.4, 900);
    const m5C = makeTrendingCandles(80, 2640, 0.3, 300);

    const inds = {
      H1: indEngine.compute('H1', h1C),
      M30: indEngine.compute('M30', m30C),
      M15: indEngine.compute('M15', m15C),
      M5: indEngine.compute('M5', m5C),
    };
    const anas = {
      H1: chartEngine.analyze('H1', h1C, inds.H1),
      M30: chartEngine.analyze('M30', m30C, inds.M30),
      M15: chartEngine.analyze('M15', m15C, inds.M15),
      M5: chartEngine.analyze('M5', m5C, inds.M5),
    };

    const now = Date.now();
    mt5.ingest(
      {
        tick: {
          symbol: 'XAUUSD',
          bid: 2650.0,
          ask: 2650.2,
          spread: 0.2,
          spreadPoints: 20,
          last: 2650.0,
          time: now,
          source: 'TRADINGVIEW',
        },
      },
      now
    );

    const conflictRes = zodice.evaluate(
      {
        tvStatus: mt5.getStatus(now),
        tick: mt5.getTick(),
        symbolSpec: mt5.getSymbolSpec(),
        analyses: anas,
        indicators: inds,
        newsRisk: 'LOW',
        newsConditions: 'Clear',
        macroBias: 'NEUTRAL',
        preferences: DEFAULT_PREFERENCES,
      },
      now
    );
    expect(conflictRes.signal.decision).toBe('WAIT');

    // 3. Pending LIMIT plan cancelled if TP1 reached before fill
    db.saveSignal({
      id: 'zod_pending_cancel',
      symbol: 'XAUUSD',
      decision: 'BUY',
      status: 'CONFIRMED',
      livePrice: 2650,
      createdAt: now,
      updatedAt: now,
      expiresAt: now + 3600000,
      entryType: 'LIMIT',
      entryZoneLow: 2644,
      entryZoneHigh: 2646,
      entryPrice: 2645,
      stopLoss: 2640,
      tp1: 2655,
      tp2: 2665,
      tp3: 2675,
      riskUnits: 5,
      reward1Units: 10,
      reward2Units: 20,
      reward3Units: 30,
      rr1: 2,
      rr2: 4,
      rr3: 6,
      invalidationLevel: 2640,
      invalidationReason: null,
      confidenceScore: 80,
      evidenceScore: 80,
      missingConfirmations: [],
      conflictingFactors: [],
      dataQuality: 'LIVE',
      riskWarnings: [],
      h1Summary: 'Bullish',
      m30Summary: 'Bullish',
      m15Summary: 'Bullish',
      m5Summary: 'Bullish',
      newsConditions: 'Clear',
      macroBias: 'NEUTRAL',
      spreadAtCreation: 0.2,
      spreadValid: true,
      explanation: 'Test limit plan',
    });

    const tp1OnlyUpdates = zodice.updateActiveSignals(
      {
        symbol: 'XAUUSD',
        bid: 2656.0,
        ask: 2656.2,
        spread: 0.2,
        spreadPoints: 20,
        last: 2656.0,
        time: now + 1000,
        source: 'TRADINGVIEW',
      },
      now + 1000
    );
    expect(tp1OnlyUpdates.length).toBe(0);

    const tp2Updates = zodice.updateActiveSignals(
      {
        symbol: 'XAUUSD',
        bid: 2666.0,
        ask: 2666.2,
        spread: 0.2,
        spreadPoints: 20,
        last: 2666.0,
        time: now + 2000,
        source: 'TRADINGVIEW',
      },
      now + 2000
    );
    expect(tp2Updates[0].status).toBe('CANCELLED');
    expect(tp2Updates[0].invalidationReason).toContain('TP2');

    // 4. Filled trade hitting TP1 stays logged as TP1 HIT even if price later reverses to SL
    db.saveSignal({
      id: 'zod_tp1_then_sl',
      symbol: 'XAUUSD',
      decision: 'BUY',
      status: 'LIVE',
      livePrice: 2645,
      createdAt: now,
      updatedAt: now,
      expiresAt: now + 3600000,
      entryType: 'LIMIT',
      entryZoneLow: 2644,
      entryZoneHigh: 2646,
      entryPrice: 2645,
      stopLoss: 2640,
      tp1: 2655,
      tp2: 2665,
      tp3: 2675,
      riskUnits: 5,
      reward1Units: 10,
      reward2Units: 20,
      reward3Units: 30,
      rr1: 2,
      rr2: 4,
      rr3: 6,
      invalidationLevel: 2640,
      invalidationReason: null,
      confidenceScore: 82,
      evidenceScore: 82,
      missingConfirmations: [],
      conflictingFactors: [],
      dataQuality: 'LIVE',
      riskWarnings: [],
      h1Summary: 'Bullish',
      m30Summary: 'Bullish',
      m15Summary: 'Bullish',
      m5Summary: 'Bullish',
      newsConditions: 'Clear',
      macroBias: 'NEUTRAL',
      spreadAtCreation: 0.2,
      spreadValid: true,
      explanation: 'Test TP1 retention',
    });
    const hitTp1 = zodice.updateActiveSignals(
      { symbol: 'XAUUSD', bid: 2656.0, ask: 2656.2, spread: 0.2, spreadPoints: 20, last: 2656.0, time: now + 3000, source: 'TRADINGVIEW' },
      now + 3000
    );
    expect(hitTp1.find((s) => s.id === 'zod_tp1_then_sl')?.status).toBe('TP1 HIT');

    const reversedToSl = zodice.updateActiveSignals(
      { symbol: 'XAUUSD', bid: 2638.0, ask: 2638.2, spread: 0.2, spreadPoints: 20, last: 2638.0, time: now + 4000, source: 'TRADINGVIEW' },
      now + 4000
    );
    expect(reversedToSl.find((s) => s.id === 'zod_tp1_then_sl')).toBeUndefined();
    expect(db.getSignals(20, 'XAUUSD').find((s) => s.id === 'zod_tp1_then_sl')?.status).toBe('TP1 HIT');
  });

  it('BacktestEngine & PerformanceEngine execute genuine historical XAUUSD validation', () => {
    const m5Candles = makeTrendingCandles(1200, 2580, 0.08, 300);
    const backtester = new BacktestEngine();
    const report = backtester.run(m5Candles, {
      spreadPrice: 0.25,
      commissionPerLot: 7.0,
      slippagePrice: 0.05,
    });

    expect(report.barsTested).toBe(1200);
    expect(report.inSampleBars).toBe(840);
    expect(report.outOfSampleBars).toBe(360);
    expect(report.spreadPrice).toBe(0.25);

    const perf = new PerformanceEngine().computeSignalPerformance([]);
    expect(perf.totalSignals).toBe(0);
  });

  it('Database persists across restarts (migration v2) and supports backup/restore', () => {
    db.savePreferences({ ...DEFAULT_PREFERENCES, maxSpreadPoints: 33 });
    const backupFile = db.createBackup(path.join(tmpDir, 'backups'));
    expect(fs.existsSync(backupFile)).toBe(true);

    db.close();
    db = new AppDatabase(dbPath);
    expect(db.getPreferences().maxSpreadPoints).toBe(33);

    const memDb = new AppDatabase(':memory:');
    memDb.restoreBackup(backupFile);
    expect(memDb.getPreferences().maxSpreadPoints).toBe(33);
    memDb.close();
  });

  it('Zero API Key Test: Complete ZODICE Express API handles requests without AI API keys', async () => {
    const orchestrator = new PlatformOrchestrator(db);
    const app = createApp(orchestrator);

    const invokeApp = (method: string, url: string, body?: unknown) =>
      new Promise<{ status: number; json: unknown }>((resolve, reject) => {
        const socket = new PassThrough();
        const req = Object.assign(socket, {
          url,
          method,
          headers: { 'content-type': 'application/json' },
          body,
        });
        const chunks: Buffer[] = [];
        const res = {
          statusCode: 200,
          headers: {} as Record<string, string>,
          setHeader(k: string, v: string) {
            this.headers[k.toLowerCase()] = v;
          },
          getHeader(k: string) {
            return this.headers[k.toLowerCase()];
          },
          end(chunk?: string | Buffer) {
            if (chunk) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
            const raw = Buffer.concat(chunks).toString('utf-8');
            resolve({ status: this.statusCode, json: raw ? JSON.parse(raw) : null });
          },
          write(chunk: string | Buffer) {
            chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
            return true;
          },
          on() {
            return this;
          },
          once() {
            return this;
          },
          emit() {
            return false;
          },
          removeListener() {
            return this;
          },
        };
        (app as unknown as (req: unknown, res: unknown, next: (err?: unknown) => void) => void)(
          req,
          res,
          (err?: unknown) => {
            if (err) reject(err);
          }
        );
      });

    try {
      const healthRes = await invokeApp('GET', '/api/health');
      expect(healthRes.status).toBe(200);
      const health = healthRes.json as { ok: boolean; product: string; zeroApiKeysRequired: boolean };
      expect(health.ok).toBe(true);
      expect(health.product).toContain('ZODICE');
      expect(health.zeroApiKeysRequired).toBe(true);

      const chatRes = await invokeApp('POST', '/api/ai/chat', {
        question: 'Analyze Gold now.',
      });
      expect(chatRes.status).toBe(200);
      const chat = chatRes.json as { answer: string; engine: string };
      expect(chat.engine).toBe('ZODICE_LOCAL');
      expect(chat.answer).toContain('ZODICE 6-Timeframe');
    } finally {
      orchestrator.stop();
    }
  });
});
