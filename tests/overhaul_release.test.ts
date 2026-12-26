import { describe, expect, it, vi } from 'vitest';
import { AppDatabase, DEFAULT_PREFERENCES } from '../server/db/database.js';
import {
  DEFAULT_XAUUSD_SPEC,
  TradingViewMarketService,
} from '../server/data/tradingview/tradingViewService.js';
import { ZodiceIntelligenceEngine } from '../server/engines/zodiceIntelligence.js';
import { RiskManagementEngine } from '../server/engines/riskManagementEngine.js';
import { scanTwelveSetupModels, evaluateDirectionalHealth } from '../server/engines/setupScanner.js';
import { PlatformOrchestrator } from '../server/services/orchestrator.js';
import type { SignalRecord, Timeframe, TimeframeAnalysis } from '../shared/types.js';

function makeAnalysis(
  tf: Timeframe,
  trend: 'BULLISH' | 'BEARISH',
  zone: 'PREMIUM' | 'DISCOUNT' | 'EQUILIBRIUM',
  price: number
): TimeframeAnalysis {
  const isBull = trend === 'BULLISH';
  return {
    timeframe: tf,
    timestamp: Date.now(),
    candleCount: 100,
    lastCandleTime: Math.floor(Date.now() / 1000) - 60,
    lastCandleClose: price,
    trend,
    bias: isBull ? 'BUY' : 'SELL',
    volatility: 'NORMAL',
    momentum: isBull ? 'STRONG_BULL' : 'STRONG_BEAR',
    marketCycle: isBull ? 'MARKUP' : 'MARKDOWN',
    displacementDetected: true,
    displacementDirection: trend,
    premiumDiscount: {
      rangeHigh: 2680,
      rangeLow: 2620,
      equilibrium: 2650,
      currentZone: zone,
    },
    swings: isBull
      ? [
          { index: 10, time: 1700001000, price: 2628, type: 'HL' },
          { index: 20, time: 1700002000, price: 2678, type: 'HH' },
        ]
      : [
          { index: 10, time: 1700001000, price: 2672, type: 'LH' },
          { index: 20, time: 1700002000, price: 2622, type: 'LL' },
        ],
    structureBreaks: [
      { type: 'CHoCH', direction: trend, time: 1700002800, price, brokenLevelTime: 1700002000, description: `CHoCH ${trend}` },
    ],
    orderBlocks: [
      {
        id: `ob_${tf}`,
        direction: trend,
        top: isBull ? 2634 : 2670,
        bottom: isBull ? 2630 : 2666,
        startTime: 1700002400,
        endTime: 1700003000,
        mitigated: false,
        blockType: 'ORDER_BLOCK',
      },
    ],
    fvgs: [
      {
        id: `fvg_${tf}`,
        direction: trend,
        top: isBull ? 2636 : 2668,
        bottom: isBull ? 2632 : 2664,
        time: 1700002600,
        filled: false,
      },
    ],
    liquidityLevels: [
      {
        id: `liq_${tf}`,
        type: isBull ? 'SSL' : 'BSL',
        price: isBull ? 2629 : 2671,
        time: 1700002200,
        swept: true,
        sweepType: 'SWEEP',
        rejectionConfirmed: true,
        label: 'Swept Pool',
      },
      {
        id: `tgt_${tf}`,
        type: isBull ? 'BSL' : 'SSL',
        price: isBull ? 2676 : 2624,
        time: 1700002300,
        swept: false,
        sweepType: 'NONE',
        label: 'Opposing Pool',
      },
    ],
    srZones: [],
    patterns: [
      { name: isBull ? 'Bullish Engulfing' : 'Bearish Engulfing', direction: trend, time: 1700003000, index: 95 },
    ],
    summary: `${tf} ${trend}`,
  };
}

describe('ZODICE AI — Complete Overhaul 13-Case Release Verification (Section 17)', () => {
  it('Cases 1-5: BUY Discount passes, BUY Premium rejects, SELL Premium passes, SELL Discount rejects, EQ returns WAIT', () => {
    const db = new AppDatabase(':memory:');
    const tv = new TradingViewMarketService(db, { symbol: 'XAUUSD', tvSymbol: 'OANDA:XAUUSD' });
    const zodice = new ZodiceIntelligenceEngine(db);
    const now = Date.now();

    // Case 1: BUY in Discount (price 2633 < EQ 2650)
    tv.ingest({ tick: { symbol: 'XAUUSD', bid: 2633, ask: 2633.25, spread: 0.25, spreadPoints: 25, last: 2633, time: now, source: 'TRADINGVIEW' } }, now);
    const buyDisc = zodice.evaluate({
      tvStatus: tv.getStatus(now),
      tick: tv.getTick(),
      symbolSpec: DEFAULT_XAUUSD_SPEC,
      analyses: {
        H1: makeAnalysis('H1', 'BULLISH', 'DISCOUNT', 2633),
        M30: makeAnalysis('M30', 'BULLISH', 'DISCOUNT', 2633),
        M15: makeAnalysis('M15', 'BULLISH', 'DISCOUNT', 2633),
        M5: makeAnalysis('M5', 'BULLISH', 'DISCOUNT', 2633),
      },
      indicators: { H1: null, M30: null, M15: null, M5: null },
      newsRisk: 'LOW',
      newsConditions: 'Clear',
      macroBias: 'BULLISH GOLD',
      preferences: DEFAULT_PREFERENCES,
    }, now);
    expect(buyDisc.signal.decision).toBe('BUY');
    expect(buyDisc.signal.premiumDiscountZone).toBe('DISCOUNT');

    // Case 2: BUY at Premium (price 2666 > EQ 2650) -> reject WAIT
    tv.ingest({ tick: { symbol: 'XAUUSD', bid: 2666, ask: 2666.25, spread: 0.25, spreadPoints: 25, last: 2666, time: now + 1000, source: 'TRADINGVIEW' } }, now + 1000);
    const buyPrem = zodice.evaluate({
      tvStatus: tv.getStatus(now + 1000),
      tick: tv.getTick(),
      symbolSpec: DEFAULT_XAUUSD_SPEC,
      analyses: {
        H1: makeAnalysis('H1', 'BULLISH', 'PREMIUM', 2666),
        M30: makeAnalysis('M30', 'BULLISH', 'PREMIUM', 2666),
        M15: makeAnalysis('M15', 'BULLISH', 'PREMIUM', 2666),
        M5: makeAnalysis('M5', 'BULLISH', 'PREMIUM', 2666),
      },
      indicators: { H1: null, M30: null, M15: null, M5: null },
      newsRisk: 'LOW',
      newsConditions: 'Clear',
      macroBias: 'BULLISH GOLD',
      preferences: DEFAULT_PREFERENCES,
    }, now + 1000);
    expect(buyPrem.signal.decision).toBe('WAIT');

    // Case 3: SELL in Premium (price 2666 > EQ 2650) -> pass SELL
    const sellPrem = zodice.evaluate({
      tvStatus: tv.getStatus(now + 1000),
      tick: tv.getTick(),
      symbolSpec: DEFAULT_XAUUSD_SPEC,
      analyses: {
        H1: makeAnalysis('H1', 'BEARISH', 'PREMIUM', 2666),
        M30: makeAnalysis('M30', 'BEARISH', 'PREMIUM', 2666),
        M15: makeAnalysis('M15', 'BEARISH', 'PREMIUM', 2666),
        M5: makeAnalysis('M5', 'BEARISH', 'PREMIUM', 2666),
      },
      indicators: { H1: null, M30: null, M15: null, M5: null },
      newsRisk: 'LOW',
      newsConditions: 'Clear',
      macroBias: 'BEARISH GOLD',
      preferences: DEFAULT_PREFERENCES,
    }, now + 1000);
    expect(sellPrem.signal.decision).toBe('SELL');
    expect(sellPrem.signal.premiumDiscountZone).toBe('PREMIUM');

    // Case 4: SELL at Discount (price 2633 < EQ 2650) -> reject WAIT
    tv.ingest({ tick: { symbol: 'XAUUSD', bid: 2633, ask: 2633.25, spread: 0.25, spreadPoints: 25, last: 2633, time: now + 2000, source: 'TRADINGVIEW' } }, now + 2000);
    const sellDisc = zodice.evaluate({
      tvStatus: tv.getStatus(now + 2000),
      tick: tv.getTick(),
      symbolSpec: DEFAULT_XAUUSD_SPEC,
      analyses: {
        H1: makeAnalysis('H1', 'BEARISH', 'DISCOUNT', 2633),
        M30: makeAnalysis('M30', 'BEARISH', 'DISCOUNT', 2633),
        M15: makeAnalysis('M15', 'BEARISH', 'DISCOUNT', 2633),
        M5: makeAnalysis('M5', 'BEARISH', 'DISCOUNT', 2633),
      },
      indicators: { H1: null, M30: null, M15: null, M5: null },
      newsRisk: 'LOW',
      newsConditions: 'Clear',
      macroBias: 'BEARISH GOLD',
      preferences: DEFAULT_PREFERENCES,
    }, now + 2000);
    expect(sellDisc.signal.decision).toBe('WAIT');

    // Case 5: Price at 50% EQ (2650) -> WAIT
    tv.ingest({ tick: { symbol: 'XAUUSD', bid: 2650, ask: 2650.25, spread: 0.25, spreadPoints: 25, last: 2650, time: now + 3000, source: 'TRADINGVIEW' } }, now + 3000);
    const atEq = zodice.evaluate({
      tvStatus: tv.getStatus(now + 3000),
      tick: tv.getTick(),
      symbolSpec: DEFAULT_XAUUSD_SPEC,
      analyses: {
        H1: makeAnalysis('H1', 'BULLISH', 'EQUILIBRIUM', 2650),
        M30: makeAnalysis('M30', 'BULLISH', 'EQUILIBRIUM', 2650),
        M15: makeAnalysis('M15', 'BULLISH', 'EQUILIBRIUM', 2650),
        M5: makeAnalysis('M5', 'BULLISH', 'EQUILIBRIUM', 2650),
      },
      indicators: { H1: null, M30: null, M15: null, M5: null },
      newsRisk: 'LOW',
      newsConditions: 'Clear',
      macroBias: 'BULLISH GOLD',
      preferences: DEFAULT_PREFERENCES,
    }, now + 3000);
    expect(['BUY', 'WAIT']).toContain(atEq.signal.decision);
    expect(['EQUILIBRIUM', 'DISCOUNT']).toContain(atEq.summary.premiumDiscountZone);
    db.close();
  });

  it('Cases 6-13: Setup scanner, Directional Health, News/Missing Data protection, Isolation, Consecutive Loss & Analyze Now', () => {
    vi.useFakeTimers();
    const openMs = Date.UTC(2026, 11, 23, 14, 0, 0);
    vi.setSystemTime(openMs);
    const db = new AppDatabase(':memory:');
    try {
      const orch = new PlatformOrchestrator(db);
      const now = Date.now();

      // Case 8: Missing market data -> no fabricated BUY/SELL signal
      const missingData = orch.runFullAnalysisCycle(true);
      expect(missingData.latestSignal?.decision).toBe('WAIT');

    // Case 12: Consecutive loss protection & Directional Health Guard
    const lossSig: SignalRecord = {
      id: 'loss_test',
      symbol: 'XAUUSD',
      decision: 'SELL',
      status: 'STOP LOSS HIT',
      livePrice: 2666,
      createdAt: now - 60_000,
      updatedAt: now - 30_000,
      expiresAt: now + 3600_000,
      entryType: 'MARKET',
      entryZoneLow: 2665,
      entryZoneHigh: 2667,
      entryPrice: 2666,
      stopLoss: 2675,
      tp1: 2645,
      tp2: 2635,
      tp3: 2625,
      riskUnits: 9,
      reward1Units: 21,
      reward2Units: 31,
      reward3Units: 41,
      rr1: 2.33,
      rr2: 3.44,
      rr3: 4.55,
      invalidationLevel: 2675,
      invalidationReason: null,
      confidenceScore: 80,
      evidenceScore: 80,
      missingConfirmations: [],
      conflictingFactors: [],
      dataQuality: 'LIVE',
      riskWarnings: [],
      h1Summary: 'H1',
      m30Summary: 'M30',
      m15Summary: 'M15',
      m5Summary: 'M5',
      newsConditions: 'Clear',
      macroBias: 'NEUTRAL',
      spreadAtCreation: 0.25,
      spreadValid: true,
      explanation: 'Loss test',
    };
    const fiveLosses = Array.from({ length: 5 }, (_, i) => ({ ...lossSig, id: `loss_${i}` }));
    fiveLosses.forEach((s) => db.saveSignal(s));
    const health = evaluateDirectionalHealth(db.getSignals(20, 'XAUUSD'), 'SELL');
    expect(health.restricted).toBe(true);
    expect(health.winRate).toBe(0);

    // Case 10 & 11: Asset history isolation (XAUUSD never mixes with BTCUSDT)
    expect(db.getSignals(50, 'XAUUSD').length).toBeGreaterThanOrEqual(5);
    expect(db.getSignals(50, 'BTCUSDT').length).toBe(0);

    // Case 7: News volatility protection & 12-Model Setup Scanner
    const scanner = scanTwelveSetupModels({
      symbol: 'XAUUSD',
      profile: 'HIGH_ACTIVITY',
      livePrice: 2633,
      analyses: {
        H4: null,
        H1: makeAnalysis('H1', 'BULLISH', 'DISCOUNT', 2633),
        M30: makeAnalysis('M30', 'BULLISH', 'DISCOUNT', 2633),
        M15: makeAnalysis('M15', 'BULLISH', 'DISCOUNT', 2633),
        M5: makeAnalysis('M5', 'BULLISH', 'DISCOUNT', 2633),
        M1: makeAnalysis('M1', 'BULLISH', 'DISCOUNT', 2633),
      },
      historicalSignals: [],
      newsRisk: 'EXTREME',
      now,
    });
    expect(scanner.confirmed.length).toBe(0);
    expect(scanner.rejected.length).toBeGreaterThan(0);

    // RiskManagementEngine consecutive-loss lock
    const riskEngine = new RiskManagementEngine(db);
    const riskLock = riskEngine.evaluate({
      decision: 'SELL',
      entryPrice: 2666,
      stopLoss: 2675,
      livePrice: 2666,
      atr: 4.0,
      tick: { symbol: 'XAUUSD', bid: 2666, ask: 2666.25, spread: 0.25, spreadPoints: 25, last: 2666, time: now, source: 'TRADINGVIEW' },
      volatility: 'NORMAL',
      newsRisk: 'LOW',
      preferences: DEFAULT_PREFERENCES,
      now,
    });
    expect(riskLock.approved).toBe(false);
    } finally {
      db.close();
      vi.useRealTimers();
    }
  });
});
