import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { AppDatabase } from '../server/db/database.js';
import { PlatformOrchestrator } from '../server/services/orchestrator.js';
import type { Candle, EconomicEvent } from '../shared/types.js';

function makeCandles(count: number, startPrice: number, stepSec: number, baseSec: number): Candle[] {
  const out: Candle[] = [];
  let price = startPrice;
  for (let i = 0; i < count; i++) {
    const open = price;
    const close = Number((open + Math.sin(i / 3) * 1.2 + 0.15).toFixed(2));
    out.push({
      time: baseSec - (count - i) * stepSec,
      open,
      high: Number((Math.max(open, close) + 0.8).toFixed(2)),
      low: Number((Math.min(open, close) - 0.8).toFixed(2)),
      close,
      volume: 100 + i,
      isComplete: true,
    });
    price = close;
  }
  return out;
}

describe('Market CLOSED Guard — Skip Technical Analysis & Signals, Keep News Radar Active', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('skips technical analysis and signal generation during Saturday weekend close while preserving News Radar', () => {
    // Saturday 2026-12-26 12:00 UTC -> CLOSED
    const satMs = Date.UTC(2026, 11, 26, 12, 0, 0);
    vi.setSystemTime(satMs);

    const db = new AppDatabase(':memory:');
    const orch = new PlatformOrchestrator(db);

    const indSpy = vi.spyOn(orch.indicatorEngine, 'compute');
    const chartSpy = vi.spyOn(orch.chartAnalyzer, 'analyze');
    const evalSpy = vi.spyOn(orch.zodiceEngine, 'evaluate');
    const macroSpy = vi.spyOn(orch.macroService, 'evaluateMacro');
    const alertSpy = vi.spyOn(orch.alertService, 'trigger');

    // Seed a high-impact USD news event 20 minutes from now (inside warning window)
    const event: EconomicEvent = {
      id: 'tv_usd_test_closed_1',
      title: 'US Core PCE Price Index',
      currency: 'USD',
      date: '2026-12-26',
      timeUtc: '12:20',
      timestamp: satMs + 20 * 60_000,
      impact: 'HIGH',
      previous: '2.7%',
      forecast: '2.8%',
      actual: null,
      releaseStatus: 'UPCOMING',
      surprise: 'UNKNOWN',
      lifecycle: 'PRE_NEWS',
      usdInterpretation: 'Pending release',
      goldInterpretation: 'Pending release',
      preReleaseAnalysis: 'Watch USD volatility',
      postReleaseAnalysis: '',
      sourceUrl: 'https://www.tradingview.com/economic-calendar/',
      retrievedAt: satMs,
      isManualEntry: false,
    };
    db.upsertEconomicEvents([event]);

    const nowSec = Math.floor(satMs / 1000);
    orch.xauFeed.ingest(
      {
        tick: {
          symbol: 'XAUUSD',
          bid: 2650,
          ask: 2650.25,
          spread: 0.25,
          spreadPoints: 25,
          last: 2650.1,
          time: satMs,
          source: 'TRADINGVIEW',
        },
        candles: {
          H4: makeCandles(50, 2600, 14400, nowSec),
          H1: makeCandles(60, 2610, 3600, nowSec),
          M30: makeCandles(60, 2620, 1800, nowSec),
          M15: makeCandles(60, 2630, 900, nowSec),
          M5: makeCandles(60, 2640, 300, nowSec),
        },
      },
      satMs
    );

    const overview = orch.runFullAnalysisCycle(true);

    expect(overview.sessions.marketStatusLabel).toBe('CLOSED');
    // Technical analysis & signal generation strictly skipped
    expect(indSpy).not.toHaveBeenCalled();
    expect(chartSpy).not.toHaveBeenCalled();
    expect(evalSpy).not.toHaveBeenCalled();
    expect(overview.lastSuccessfulAnalysisAt).toBeNull();
    expect(db.getSignals(50, 'XAUUSD', true)).toHaveLength(0);

    // News Radar remains active and continues processing news normally
    expect(macroSpy).toHaveBeenCalled();
    expect(overview.newsSignals?.some((ns) => ns.eventId === event.id)).toBe(true);
    expect(alertSpy).toHaveBeenCalledWith(
      'HIGH_IMPACT_NEWS',
      expect.any(String),
      expect.stringContaining('US Core PCE Price Index'),
      expect.any(String),
      expect.objectContaining({ eventId: event.id }),
      expect.any(Number)
    );

    // Explicit computeTimeframe call is also skipped while CLOSED
    orch.computeTimeframe('M15', true);
    expect(indSpy).not.toHaveBeenCalled();
    expect(chartSpy).not.toHaveBeenCalled();

    db.close();
  });

  it('skips technical analysis during Mon-Thu 22:30 UTC daily rollover break', () => {
    // Wednesday 2026-12-23 22:30 UTC -> CLOSED (Daily Rollover Break)
    const rolloverMs = Date.UTC(2026, 11, 23, 22, 30, 0);
    vi.setSystemTime(rolloverMs);

    const db = new AppDatabase(':memory:');
    const orch = new PlatformOrchestrator(db);
    const indSpy = vi.spyOn(orch.indicatorEngine, 'compute');
    const evalSpy = vi.spyOn(orch.zodiceEngine, 'evaluate');

    const overview = orch.runFullAnalysisCycle(true);
    expect(overview.sessions.marketStatusLabel).toBe('CLOSED');
    expect(overview.sessions.marketReason).toBe('Daily Rollover Break');
    expect(indSpy).not.toHaveBeenCalled();
    expect(evalSpy).not.toHaveBeenCalled();

    db.close();
  });

  it('runs technical analysis and signal evaluation normally when market state is OPEN', () => {
    // Wednesday 2026-12-23 14:00 UTC -> OPEN
    const wedMs = Date.UTC(2026, 11, 23, 14, 0, 0);
    vi.setSystemTime(wedMs);

    const db = new AppDatabase(':memory:');
    const orch = new PlatformOrchestrator(db);
    const indSpy = vi.spyOn(orch.indicatorEngine, 'compute');
    const evalSpy = vi.spyOn(orch.zodiceEngine, 'evaluate');

    const nowSec = Math.floor(wedMs / 1000);
    orch.xauFeed.ingest(
      {
        tick: {
          symbol: 'XAUUSD',
          bid: 2650,
          ask: 2650.25,
          spread: 0.25,
          spreadPoints: 25,
          last: 2650.1,
          time: wedMs,
          source: 'TRADINGVIEW',
        },
        candles: {
          H4: makeCandles(50, 2600, 14400, nowSec),
          H1: makeCandles(60, 2610, 3600, nowSec),
          M30: makeCandles(60, 2620, 1800, nowSec),
          M15: makeCandles(60, 2630, 900, nowSec),
          M5: makeCandles(60, 2640, 300, nowSec),
        },
      },
      wedMs
    );

    const overview = orch.runFullAnalysisCycle(false);
    expect(overview.sessions.marketStatusLabel).toBe('OPEN');
    expect(indSpy).toHaveBeenCalled();
    expect(evalSpy).toHaveBeenCalled();
    expect(overview.lastSuccessfulAnalysisAt).not.toBeNull();

    db.close();
  });

  it('continues fetching News Radar in refreshV3ExternalIntelligence while skipping market quote & AI test when CLOSED', async () => {
    const satMs = Date.UTC(2026, 11, 26, 12, 0, 0);
    vi.setSystemTime(satMs);

    const db = new AppDatabase(':memory:');
    const orch = new PlatformOrchestrator(db);

    const refSpy = vi
      .spyOn(orch.marketVerification, 'fetchReferenceQuote')
      .mockResolvedValue(null);
    const macroRefreshSpy = vi
      .spyOn(orch.macroService, 'refreshLiveMacroQuotes')
      .mockResolvedValue(undefined as never);
    const ffRefreshSpy = vi
      .spyOn(orch.forexFactory, 'refresh')
      .mockResolvedValue({
        available: true,
        lastFetchAt: satMs,
        sourceUsed: 'mock',
        errorMessage: null,
        isStale: false,
      });
    const newsRefreshSpy = vi
      .spyOn(orch.multiSourceNews, 'refresh')
      .mockResolvedValue({} as never);
    const aiTestSpy = vi.spyOn(orch.apiRegistry, 'testProvider');

    await orch.refreshV3ExternalIntelligence();

    expect(refSpy).not.toHaveBeenCalled();
    expect(aiTestSpy).not.toHaveBeenCalled();
    expect(ffRefreshSpy).toHaveBeenCalledTimes(1);
    expect(newsRefreshSpy).toHaveBeenCalledTimes(1);
    expect(macroRefreshSpy).toHaveBeenCalledTimes(1);

    db.close();
  });
});
