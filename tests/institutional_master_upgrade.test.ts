import { describe, expect, it } from 'vitest';
import type { EconomicEvent, SystemOverviewPayload } from '../shared/types.js';
import { evaluateNewsBlackout } from '../server/services/multiSourceNewsService.js';
import { formatInstitutionalJson } from '../server/engines/institutionalJsonFormatter.js';
import { WORKER_DEFAULT_PREFERENCES } from '../worker/db.js';

describe('ZODICE AI Institutional Gold Intelligence Master Upgrade', () => {
  it('never blocks on stale past USD events (>15m ago without actual), but blocks 0-30m upcoming HIGH USD events', () => {
    const now = Date.now();
    const stalePastEvent: EconomicEvent = {
      id: 'past_1',
      title: 'US CPI m/m',
      currency: 'USD',
      date: new Date(now - 45 * 60_000).toISOString().slice(0, 10),
      timeUtc: '12:30',
      timestamp: now - 45 * 60_000,
      impact: 'HIGH',
      previous: '0.2%',
      forecast: '0.3%',
      actual: null,
      releaseStatus: 'DELAYED',
      surprise: 'UNKNOWN',
      lifecycle: 'AWAITING_ACTUAL',
      usdInterpretation: '',
      goldInterpretation: '',
      preReleaseAnalysis: '',
      postReleaseAnalysis: '',
      sourceUrl: 'test',
      retrievedAt: now,
    };

    const resPast = evaluateNewsBlackout('XAUUSD', [stalePastEvent], WORKER_DEFAULT_PREFERENCES, now);
    expect(resPast.blackoutActive).toBe(false);

    const upcomingHighEvent: EconomicEvent = {
      ...stalePastEvent,
      id: 'future_1',
      timestamp: now + 15 * 60_000,
      releaseStatus: 'UPCOMING',
      lifecycle: 'PRE_RELEASE',
    };
    const resFuture = evaluateNewsBlackout('XAUUSD', [upcomingHighEvent], WORKER_DEFAULT_PREFERENCES, now);
    expect(resFuture.blackoutActive).toBe(true);
    expect(resFuture.reason).toContain('News Hold');
  });

  it('outputs strict Section 12 JSON schema with null for unavailable fields and NEWS_HOLD when blackout is active', () => {
    const now = Date.now();
    const mockOverview = {
      activeMarket: 'XAUUSD',
      tvStatus: {
        symbol: 'XAUUSD',
        state: 'CONNECTED',
        feedStatus: 'LIVE',
        sourceName: 'TradingView Scanner (OANDA:XAUUSD)',
        tvSymbol: 'OANDA:XAUUSD',
        lastTickTime: now,
        lastCandleTime: { D1: now, H4: now, H1: now, M30: null, M15: now, M5: now, M1: null },
        missingCandles: { D1: 0, H4: 0, H1: 0, M30: 0, M15: 0, M5: 0, M1: 0 },
        dataAgeMs: 0,
        isStale: false,
        reconnectAttempts: 0,
        errorMessage: null,
      },
      tick: {
        symbol: 'XAUUSD',
        bid: 3680.5,
        ask: 3680.8,
        spread: 0.3,
        spreadPoints: 30,
        last: 3680.5,
        time: now,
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
      indicators: { D1: null, H4: null, H1: null, M30: null, M15: null, M5: null, M1: null },
      analysis: { D1: null, H4: null, H1: null, M30: null, M15: null, M5: null, M1: null },
      latestSignal: null,
      zodiceSummary: null,
      signalPerformance: {} as SystemOverviewPayload['signalPerformance'],
      upcomingEvents: [
        {
          id: 'fomc_1',
          title: 'FOMC Rate Decision',
          currency: 'USD',
          date: '2026-12-17',
          timeUtc: '19:00',
          timestamp: now + 10 * 60_000,
          impact: 'HIGH',
          previous: '4.50%',
          forecast: '4.25%',
          actual: null,
          releaseStatus: 'UPCOMING',
          surprise: 'UNKNOWN',
          lifecycle: 'PRE_RELEASE',
          usdInterpretation: '',
          goldInterpretation: '',
          preReleaseAnalysis: '',
          postReleaseAnalysis: '',
          sourceUrl: 'test',
          retrievedAt: now,
        },
      ],
      macro: { classification: 'NEUTRAL', score: 0, summary: 'Neutral', factors: [] } as unknown as SystemOverviewPayload['macro'],
      sessions: { sessions: [{ name: 'LONDON', isOpen: true }] } as unknown as SystemOverviewPayload['sessions'],
      lastSuccessfulAnalysisAt: now,
      newsRisk: 'HIGH',
    } as SystemOverviewPayload;

    const json = formatInstitutionalJson(mockOverview, now);
    expect(json.symbol).toBe('XAUUSD');
    expect(json.status).toBe('NEWS_HOLD');
    expect(json.order_type).toBe('NONE');
    expect(json.entry).toBeNull();
    expect(json.stop_loss).toBeNull();
    expect(json.take_profit).toBeNull();
    expect(json.news_filter.state).toBe('NEWS_HOLD');
    expect(json.data_quality.missing_data).toContain('D1_CANDLES');
  });
});
