import { describe, expect, it } from 'vitest';
import type {
  Candle,
  EconomicEvent,
  Timeframe,
  TimeframeAnalysis,
  TradingViewStatus,
  UserPreferences,
} from '../shared/types.js';
import { ForexFactoryService } from '../server/services/forexFactoryService.js';
import { ZodiceIntelligenceEngine } from '../server/engines/zodiceIntelligence.js';
import { IndicatorEngine } from '../server/engines/indicatorEngine.js';
import { ChartAnalyzerEngine } from '../server/engines/chartAnalyzerEngine.js';
import { WORKER_DEFAULT_PREFERENCES } from '../worker/db.js';
import type { AppDatabase } from '../server/db/database.js';

function makeMockDb(initialEvents: EconomicEvent[] = []): AppDatabase {
  let events = [...initialEvents];
  const signals: never[] = [];
  const prefs: UserPreferences = { ...WORKER_DEFAULT_PREFERENCES };
  return {
    getEconomicEvents: (limit = 100) => events.slice(0, limit),
    saveEconomicEvents: (next: EconomicEvent[]) => {
      events = [...next];
    },
    getSignals: () => signals,
    getActiveSignals: () => signals,
    saveSignal: () => {},
    getPreferences: () => prefs,
    log: () => {},
    getLearningOutcomes: () => [],
    recordLearningOutcome: () => {},
  } as unknown as AppDatabase;
}

function makeCandles(count: number, tfSec: number, startPrice = 3650): Candle[] {
  const nowSec = Math.floor(Date.now() / tfSec) * tfSec;
  const out: Candle[] = [];
  for (let i = 0; i < count; i++) {
    const p = startPrice + i * 0.4 + Math.sin(i / 3) * 1.2;
    const prev = startPrice + (i - 1) * 0.4 + Math.sin((i - 1) / 3) * 1.2;
    out.push({
      time: nowSec - (count - i) * tfSec,
      open: Number(prev.toFixed(2)),
      high: Number((Math.max(p, prev) + 1.1).toFixed(2)),
      low: Number((Math.min(p, prev) - 0.9).toFixed(2)),
      close: Number(p.toFixed(2)),
      volume: 100 + (i % 10) * 10,
      isComplete: i < count - 1,
    });
  }
  return out;
}

describe('ZODICE AI Major Repair Verification Suite', () => {
  it('returns UNKNOWN news risk when calendar is empty or stale', () => {
    const db = makeMockDb([]);
    const ff = new ForexFactoryService(db);
    expect(ff.getNewsRisk()).toBe('UNKNOWN');
  });

  it('parses ForexFactory USD events, deduplicates duplicates, and detects HIGH/EXTREME risk', () => {
    const now = Date.now();
    const db = makeMockDb([]);
    const ff = new ForexFactoryService(db);
    const soonIso = new Date(now + 10 * 60 * 1000).toISOString();
    const parsed = ff.parseFeedJson(
      [
        { title: 'CPI m/m', country: 'USD', date: soonIso, impact: 'High', forecast: '0.3%', previous: '0.2%' },
        { title: 'CPI m/m', country: 'USD', date: soonIso, impact: 'High', forecast: '0.3%', previous: '0.2%' },
        { title: 'EUR Retail Sales', country: 'EUR', date: soonIso, impact: 'High', forecast: '0.1%', previous: '0.0%' },
      ],
      'https://nfs.faireconomy.media/ff_calendar_thisweek.json',
      now
    );
    expect(parsed.length).toBe(1);
    expect(parsed[0].currency).toBe('USD');
    db.saveEconomicEvents(parsed);
    (ff as unknown as { status: { available: boolean; isStale: boolean; lastFetchAt: number } }).status = {
      available: true,
      isStale: false,
      lastFetchAt: now,
    };
    expect(ff.getNewsRisk(now)).toBe('EXTREME');
  });

  it('never reports Data 5/5 when H1/M15/M5 candles are missing even if TV feed is LIVE', () => {
    const db = makeMockDb([]);
    const engine = new ZodiceIntelligenceEngine(db);
    const tvStatus: TradingViewStatus = {
      symbol: 'XAUUSD',
      state: 'CONNECTED',
      feedStatus: 'LIVE',
      sourceName: 'TradingView Scanner (OANDA:XAUUSD)',
      tvSymbol: 'OANDA:XAUUSD',
      lastTickTime: Date.now(),
      lastCandleTime: { D1: null, H4: null, H1: null, M30: null, M15: null, M5: null, M1: null },
      missingCandles: { D1: 0, H4: 0, H1: 0, M30: 0, M15: 0, M5: 0, M1: 0 },
      dataAgeMs: 0,
      isStale: false,
      reconnectAttempts: 0,
      errorMessage: null,
    };
    const emptyAnalyses: Record<Timeframe, TimeframeAnalysis | null> = {
      D1: null,
      H4: null,
      H1: null,
      M30: null,
      M15: null,
      M5: null,
      M1: null,
    };
    const res = engine.evaluate({
      tvStatus,
      tick: { symbol: 'XAUUSD', bid: 3675, ask: 3675.35, spread: 0.35, spreadPoints: 35, last: 3675, time: Date.now(), source: 'TRADINGVIEW' },
      symbolSpec: { symbol: 'XAUUSD', tickSize: 0.01, tickValue: 1, minLot: 0.01, maxLot: 100, lotStep: 0.01, contractSize: 100, digits: 2, marketStatus: 'OPEN', tradingSessions: ['LONDON'] },
      analyses: emptyAnalyses,
      indicators: { D1: null, H4: null, H1: null, M30: null, M15: null, M5: null, M1: null },
      newsRisk: 'LOW',
      newsConditions: 'None',
      macroBias: 'NEUTRAL',
      preferences: db.getPreferences(),
    });
    expect(res.signal.decision).toBe('WAIT');
    expect(res.summary.confidenceBreakdown.dataQuality).toBe(0);
  });

  it('computes all 5 canonical timeframes (D1, H4, H1, M15, M5) with no M1/M30 dependency', () => {
    const db = makeMockDb([]);
    const prefs = db.getPreferences();
    const indEngine = new IndicatorEngine();
    const chartEngine = new ChartAnalyzerEngine();
    const tfs: Array<[Timeframe, number]> = [
      ['D1', 86400],
      ['H4', 14400],
      ['H1', 3600],
      ['M15', 900],
      ['M5', 300],
    ];
    for (const [tf, sec] of tfs) {
      const bars = makeCandles(60, sec);
      const ind = indEngine.compute(tf, bars, prefs.indicators);
      const ana = chartEngine.analyze(tf, bars, ind);
      expect(ana.timeframe).toBe(tf);
      expect(ana.candleCount).toBe(59); // uses closed candles only (excludes forming bar)
    }
  });

  it('always equals the exact sum of earned ConfidenceBreakdown components (never 0 when components are > 0)', () => {
    const db = makeMockDb([]);
    const prefs = db.getPreferences();
    const indEngine = new IndicatorEngine();
    const chartEngine = new ChartAnalyzerEngine();
    const engine = new ZodiceIntelligenceEngine(db);

    const d1Bars = makeCandles(60, 86400);
    const h4Bars = makeCandles(60, 14400);
    const h1Bars = makeCandles(60, 3600);
    const m15Bars = makeCandles(60, 900);
    const m5Bars = makeCandles(60, 300);

    const indicators = {
      D1: indEngine.compute('D1', d1Bars, prefs.indicators),
      H4: indEngine.compute('H4', h4Bars, prefs.indicators),
      H1: indEngine.compute('H1', h1Bars, prefs.indicators),
      M30: null,
      M15: indEngine.compute('M15', m15Bars, prefs.indicators),
      M5: indEngine.compute('M5', m5Bars, prefs.indicators),
      M1: null,
    };
    const analyses = {
      D1: chartEngine.analyze('D1', d1Bars, indicators.D1),
      H4: chartEngine.analyze('H4', h4Bars, indicators.H4),
      H1: chartEngine.analyze('H1', h1Bars, indicators.H1),
      M30: null,
      M15: chartEngine.analyze('M15', m15Bars, indicators.M15),
      M5: chartEngine.analyze('M5', m5Bars, indicators.M5),
      M1: null,
    };

    const res = engine.evaluate({
      tvStatus: {
        symbol: 'XAUUSD',
        state: 'CONNECTED',
        feedStatus: 'LIVE',
        sourceName: 'TradingView Scanner (OANDA:XAUUSD)',
        tvSymbol: 'OANDA:XAUUSD',
        lastTickTime: Date.now(),
        lastCandleTime: { D1: null, H4: null, H1: null, M30: null, M15: null, M5: null, M1: null },
        missingCandles: { D1: 0, H4: 0, H1: 0, M30: 0, M15: 0, M5: 0, M1: 0 },
        dataAgeMs: 0,
        isStale: false,
        reconnectAttempts: 0,
        errorMessage: null,
      },
      tick: {
        symbol: 'XAUUSD',
        bid: 3681.36,
        ask: 3681.66,
        spread: 0.3,
        spreadPoints: 30,
        last: 3681.36,
        time: Date.now(),
        source: 'TRADINGVIEW',
      },
      symbolSpec: {
        symbol: 'XAUUSD',
        tickSize: 0.01,
        tickValue: 1,
        minLot: 0.01,
        maxLot: 100,
        lotStep: 0.01,
        contractSize: 100,
        digits: 2,
        marketStatus: 'OPEN',
        tradingSessions: ['LONDON'],
      },
      analyses,
      indicators,
      newsRisk: 'LOW',
      newsConditions: 'None',
      macroBias: 'NEUTRAL',
      preferences: prefs,
    });

    const cb = res.summary.confidenceBreakdown;
    const sum =
      cb.timeframeAgreement +
      (cb.m15SetupScore ?? cb.structureQuality) +
      (cb.m5EntryScore ?? cb.entryConfirmation) +
      cb.liquidityConditions +
      (cb.momentumScore ?? 0) +
      (cb.riskExecutionScore ?? cb.riskReward) +
      (cb.marketConditionScore ?? cb.volatility) +
      cb.dataQuality;

    expect(cb.dataQuality).toBe(5);
    expect(cb.timeframeAgreement).toBeGreaterThan(0);
    expect(cb.total).toBe(Math.min(100, sum));
    expect(cb.total).toBeGreaterThan(0);
  });
});
