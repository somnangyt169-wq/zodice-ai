import { describe, expect, it } from 'vitest';
import { AppDatabase, DEFAULT_PREFERENCES } from '../server/db/database.js';
import {
  DEFAULT_XAUUSD_SPEC,
  TradingViewMarketService,
} from '../server/data/tradingview/tradingViewService.js';
import { ApiProviderRegistry } from '../server/services/apiRegistry.js';
import { MarketDataVerificationService } from '../server/services/marketVerificationService.js';
import {
  MultiSourceNewsService,
  evaluateNewsBlackout,
} from '../server/services/multiSourceNewsService.js';
import { GoldIntelligenceEngine } from '../server/engines/gold/goldIntelligenceEngine.js';
import { BtcSpecialIntelligenceEngine } from '../server/engines/btc/btcSpecialEngine.js';
import { MacroService } from '../server/services/macroService.js';
import { SessionService } from '../server/services/sessionService.js';
import { LossAnalysisEngine } from '../server/engines/lossAnalysisEngine.js';
import { ZodiceIntelligenceEngine } from '../server/engines/zodiceIntelligence.js';
import { I18N_DICTIONARIES } from '../shared/i18n/index.js';
import type { Candle, EconomicEvent, SignalRecord, Timeframe, TimeframeAnalysis } from '../shared/types.js';

function makeTfAnalysis(tf: Timeframe, trend: 'BULLISH' | 'BEARISH' | 'RANGING', price = 3750): TimeframeAnalysis {
  const dir = trend === 'BULLISH' ? 'BULLISH' : 'BEARISH';
  return {
    timeframe: tf,
    timestamp: Date.now(),
    candleCount: 100,
    lastCandleTime: Math.floor(Date.now() / 1000) - 60,
    lastCandleClose: price,
    trend,
    bias: trend === 'BULLISH' ? 'BUY' : trend === 'BEARISH' ? 'SELL' : 'WAIT',
    volatility: 'NORMAL',
    momentum: trend === 'BULLISH' ? 'BULLISH' : trend === 'BEARISH' ? 'BEARISH' : 'NEUTRAL',
    marketCycle: trend === 'BULLISH' ? 'MARKUP' : 'MARKDOWN',
    displacementDetected: true,
    displacementDirection: dir,
    premiumDiscount: { rangeHigh: price + 20, rangeLow: price - 20, equilibrium: price, currentZone: 'EQUILIBRIUM' },
    swings: [{ index: 10, time: 1700001000, price: price - 10, type: 'HL' }],
    structureBreaks: [{ type: 'BOS', direction: dir, time: 1700003000, price, description: `BOS ${dir}` }],
    orderBlocks: [],
    fvgs: [],
    liquidityLevels: [{ id: 'l1', type: 'BSL', price: price + 8, time: 1700002000, swept: true, sweepType: 'SWEEP', label: 'BSL Sweep' }],
    srZones: [],
    supplyDemandZones: [],
    patterns: [],
    summary: `${tf} ${trend}`,
  };
}

describe('ZODICE AI V3 — API, Verification, News, Gold/BTC Intel & Replay Suite (Section 20)', () => {
  it('1. API Registry: Caching, retry recovery, rate-limit tracking & strict secret key hiding', async () => {
    process.env.GOLD_API_KEY = 'super-secret-value-never-expose';
    const registry = new ApiProviderRegistry();
    const statuses = registry.getAllStatuses();
    const serialized = JSON.stringify(statuses);
    expect(serialized).not.toContain('super-secret-value-never-expose');
    expect(statuses.find((s) => s.id === 'gold_api')?.configured).toBe(true);

    // Caching avoids repeated network fetches
    let calls = 0;
    const first = await registry.fetchWithCache('binance_spot', 'test_cache_key', async () => {
      calls += 1;
      return { price: 95000 };
    }, 5000);
    const second = await registry.fetchWithCache('binance_spot', 'test_cache_key', async () => {
      calls += 1;
      return { price: 95100 };
    }, 5000);
    expect(first.ok && first.data.price).toBe(95000);
    expect(second.ok && second.cached).toBe(true);
    expect(calls).toBe(1);

    // Unconfigured key-gated provider short-circuits safely without making external calls
    const missingKey = await registry.fetchWithCache('finnhub_news', 'test_unconf', async () => ({ ok: true }));
    expect(missingKey.ok).toBe(false);
    expect(registry.getAllStatuses().find((s) => s.id === 'finnhub_news')?.status).toBe('UNCONFIGURED');

    // Public provider rate-limit 429 error classification and recovery
    const rateLimited = await registry.fetchWithCache('binance_futures', 'test_429', async () => {
      throw new Error('HTTP 429 Too Many Requests');
    });
    expect(rateLimited.ok).toBe(false);
    expect(registry.getAllStatuses().find((s) => s.id === 'binance_futures')?.status).toBe('RATE_LIMITED');

    const recovered = await registry.fetchWithCache('binance_futures', 'test_recover', async () => ({ ok: true }));
    expect(recovered.ok).toBe(true);
    expect(registry.getAllStatuses().find((s) => s.id === 'binance_futures')?.status).toBe('CONNECTED');

    delete process.env.GOLD_API_KEY;
  });

  it('2. Market Verification & Conflict Gate: Detects price discrepancy & blocks signals with DATA CONFLICT — WAIT', () => {
    const db = new AppDatabase(':memory:');
    const registry = new ApiProviderRegistry();
    const verifier = new MarketDataVerificationService(registry);
    const tv = new TradingViewMarketService(db, { symbol: 'XAUUSD', tvSymbol: 'OANDA:XAUUSD', staleThresholdMs: 60000 });
    const now = Date.now();

    tv.ingest({
      tick: { symbol: 'XAUUSD', bid: 3750.0, ask: 3750.25, spread: 0.25, spreadPoints: 25, last: 3750.0, time: now, source: 'TRADINGVIEW' },
    }, now);

    // Discrepancy > 0.5% triggers conflict
    const conflict = verifier.validateSnapshot({
      symbol: 'XAUUSD',
      tvStatus: tv.getStatus(now),
      tick: tv.getTick(),
      referenceQuote: { provider: 'GoldAPI Spot Reference', price: 3795.0, timestamp: now },
      tolerancePct: 0.5,
      now,
    });
    expect(conflict.valid).toBe(false);
    expect(conflict.conflictDetected).toBe(true);
    expect(conflict.reason).toContain('DATA CONFLICT');

    const zodice = new ZodiceIntelligenceEngine(db);
    const res = zodice.evaluate({
      tvStatus: tv.getStatus(now),
      tick: tv.getTick(),
      symbolSpec: DEFAULT_XAUUSD_SPEC,
      analyses: {
        H4: makeTfAnalysis('H4', 'BULLISH'),
        H1: makeTfAnalysis('H1', 'BULLISH'),
        M30: makeTfAnalysis('M30', 'BULLISH'),
        M15: makeTfAnalysis('M15', 'BULLISH'),
        M5: makeTfAnalysis('M5', 'BULLISH'),
        M1: makeTfAnalysis('M1', 'BULLISH'),
      },
      indicators: { H4: null, H1: null, M30: null, M15: null, M5: null, M1: null },
      newsRisk: 'LOW',
      newsConditions: 'Clear',
      macroBias: 'BULLISH GOLD',
      preferences: DEFAULT_PREFERENCES,
      marketValidation: conflict,
    }, now);

    expect(res.signal.decision).toBe('WAIT');
    expect(res.summary.alignmentStatus).toBe('DATA CONFLICT — WAIT');
    db.close();
  });

  it('3. Multi-Source News, Deduplication, Disagreement & Event Blackout Gate (CPI/FOMC/NFP)', async () => {
    const registry = new ApiProviderRegistry();
    const newsSvc = new MultiSourceNewsService(registry);
    const now = Date.now();

    const events: EconomicEvent[] = [
      {
        id: 'ev_cpi',
        title: 'US Core CPI m/m',
        currency: 'USD',
        date: '2026-12-09',
        timeUtc: '13:30',
        timestamp: now + 10 * 60_000, // 10m ahead -> inside 30m blackout
        impact: 'HIGH',
        previous: '0.3%',
        forecast: '0.3%',
        actual: null,
        releaseStatus: 'UPCOMING',
        surprise: 'UNKNOWN',
        lifecycle: 'LEAN PUBLISHED',
        usdInterpretation: 'Pending',
        goldInterpretation: 'Volatile',
        preReleaseAnalysis: 'Pending',
        postReleaseAnalysis: '',
        sourceUrl: 'https://www.forexfactory.com/calendar',
        retrievedAt: now,
      },
    ];

    const report = await newsSvc.refresh(
      events,
      [
        {
          id: 'b1',
          title: 'BlackRock Bitcoin ETF inflows surge on Federal Reserve dovish tone',
          publishedAt: now - 60_000,
          source: 'CoinDesk',
          url: 'https://coindesk.com/1',
          category: 'ETF',
          impact: 'HIGH',
          sentiment: 'BULLISH',
          verified: true,
          relevanceToBtc: 'ETF flow',
          summary: 'Bullish ETF',
        },
        {
          id: 'b2',
          title: 'BlackRock Bitcoin ETF inflows surge on Federal Reserve dovish tone',
          publishedAt: now - 50_000,
          source: 'Cointelegraph',
          url: 'https://cointelegraph.com/1',
          category: 'ETF',
          impact: 'HIGH',
          sentiment: 'BULLISH',
          verified: true,
          relevanceToBtc: 'ETF flow',
          summary: 'Duplicate headline',
        },
        {
          id: 'b3',
          title: 'Bitcoin faces SEC crackdown & heavy liquidation risk',
          publishedAt: now - 40_000,
          source: 'Reuters',
          url: 'https://reuters.com/1',
          category: 'REGULATION',
          impact: 'HIGH',
          sentiment: 'BEARISH',
          verified: true,
          relevanceToBtc: 'SEC risk',
          summary: 'Bearish risk',
        },
      ],
      now
    );

    expect(report.available).toBe(true);
    expect(report.deduplicatedRemovedCount).toBeGreaterThanOrEqual(1);
    expect(report.disagreementWarnings.some((w) => w.includes('BTCUSDT'))).toBe(true);

    const blackout = evaluateNewsBlackout('XAUUSD', events, DEFAULT_PREFERENCES, now);
    expect(blackout.blackoutActive).toBe(true);
    expect(blackout.reasonKm).toContain('XAUUSD');
  });

  it('4. Gold Intelligence, BTC Special Intelligence, Candle Loss Replay & V3 EN/KM Key Parity', () => {
    const db = new AppDatabase(':memory:');
    const macroSvc = new MacroService(db);
    const sessions = new SessionService().computeSessions([]);
    const goldEngine = new GoldIntelligenceEngine();
    const goldReport = goldEngine.evaluate({
      spotPrice: 3750,
      macroService: macroSvc,
      macro: { classification: 'NEUTRAL', score: 0, summary: 'Neutral', factors: [], updatedAt: Date.now() },
      events: [],
      sessions,
      analyses: { H4: makeTfAnalysis('H4', 'BULLISH'), H1: makeTfAnalysis('H1', 'BULLISH'), M30: null, M15: null, M5: null, M1: null },
      preferences: DEFAULT_PREFERENCES,
    });
    expect(['BULLISH', 'BEARISH', 'NEUTRAL', 'HIGH RISK', 'WAIT']).toContain(goldReport.bias);
    expect(goldReport.reasoningKm.length).toBeGreaterThan(10);

    const btcSpecial = new BtcSpecialIntelligenceEngine(new ApiProviderRegistry());
    const satUtc = Date.UTC(2026, 11, 5, 14, 0, 0);
    const btcReport = btcSpecial.evaluate({
      spotPrice: 95000,
      analyses: { H4: null, H1: makeTfAnalysis('H1', 'BEARISH', 95000), M30: null, M15: null, M5: null, M1: null },
      events: [],
      preferences: DEFAULT_PREFERENCES,
      now: satUtc,
    });
    expect(btcReport.weekendCondition).toBe(true);
    expect(btcReport.liquidationRisk).toBe('UNAVAILABLE'); // Honest unavailable when offline/not fetched

    // Replay Trade 1 (SELL @ 3767.76, SL 3778.05) against real rising candles
    const createdAt = Date.UTC(2026, 11, 8, 22, 0, 0);
    const candles: Candle[] = [
      { time: Math.floor(createdAt / 1000), open: 3767, high: 3769, low: 3764, close: 3768, volume: 100, isComplete: true },
      { time: Math.floor((createdAt + 900_000) / 1000), open: 3768, high: 3779, low: 3767, close: 3777, volume: 120, isComplete: true },
    ];
    const slSig: SignalRecord = {
      id: 'zod_replay_test',
      symbol: 'XAUUSD',
      decision: 'SELL',
      status: 'STOP LOSS HIT',
      livePrice: 3767.76,
      createdAt,
      updatedAt: createdAt + 900_000,
      expiresAt: createdAt + 7200_000,
      entryType: 'MARKET',
      entryZoneLow: 3767,
      entryZoneHigh: 3768,
      entryPrice: 3767.76,
      stopLoss: 3778.05,
      tp1: 3752.33,
      tp2: 3743.88,
      tp3: 0,
      riskUnits: 10.29,
      reward1Units: 15.43,
      reward2Units: 23.88,
      reward3Units: 0,
      rr1: 1.5,
      rr2: 2.32,
      rr3: 0,
      invalidationLevel: 3778.05,
      invalidationReason: null,
      confidenceScore: 88,
      evidenceScore: 88,
      missingConfirmations: [],
      conflictingFactors: [],
      dataQuality: 'LIVE',
      riskWarnings: ['SELL in 15M DISCOUNT zone'],
      h1Summary: 'H1 Trend: RANGING',
      m30Summary: 'M30',
      m15Summary: 'M15',
      m5Summary: 'M5',
      newsConditions: 'Clear',
      macroBias: 'NEUTRAL',
      spreadAtCreation: 0.25,
      spreadValid: true,
      explanation: 'SELL test',
    };
    const replays = new LossAnalysisEngine().replayRecordedLosses([slSig], candles);
    expect(replays.length).toBe(1);
    expect(replays[0].candleTrace.slHitObservedInCandles).toBe(true);
    expect(replays[0].candleTrace.maeR!).toBeLessThan(-1);
    expect(Object.keys(I18N_DICTIONARIES.km.v3)).toEqual(Object.keys(I18N_DICTIONARIES.en.v3));
    db.close();
  });

  it('5. SMC + ICT Confluence Gate enforces OB + CHoCH + FVG before BUY/SELL across 1H·30M·15M·5M·1M', async () => {
    const { evaluateSmcIctConfluence } = await import('../server/engines/smcIctGate.js');
    const fullBull = {
      H4: null,
      H1: makeTfAnalysis('H1', 'BULLISH', 3750),
      M30: makeTfAnalysis('M30', 'BULLISH', 3750),
      M15: makeTfAnalysis('M15', 'BULLISH', 3750),
      M5: makeTfAnalysis('M5', 'BULLISH', 3750),
      M1: makeTfAnalysis('M1', 'BULLISH', 3750),
    };
    // makeTfAnalysis initially has BOS only (missing OB & FVG/iFVG) -> must WAIT and list OB, FVG
    const missingAll = evaluateSmcIctConfluence('BUY', fullBull);
    expect(missingAll.passed).toBe(false);
    expect(missingAll.missing).toEqual(['OB', 'FVG']);

    // Add OB + CHoCH + FVG on 15M/30M -> passes SMC + ICT gate
    fullBull.M15.orderBlocks = [
      { id: 'ob1', direction: 'BULLISH', top: 3748, bottom: 3744, startTime: 1700001000, mitigated: false, blockType: 'ORDER_BLOCK' },
    ];
    fullBull.M15.fvgs = [
      { id: 'fvg1', direction: 'BULLISH', top: 3750, bottom: 3746, time: 1700001500, filled: false },
    ];
    fullBull.M30.structureBreaks = [
      { type: 'CHoCH', direction: 'BULLISH', time: 1700002000, price: 3749, brokenLevelTime: 1700001000, description: 'Bullish CHoCH' },
    ];
    const ready = evaluateSmcIctConfluence('BUY', fullBull);
    expect(ready.passed).toBe(true);
    expect(ready.missing).toEqual([]);
    expect(ready.hasOrderBlock).toBe(true);
    expect(ready.hasChoch).toBe(true);
    expect(ready.hasFvg).toBe(true);
  });
});
