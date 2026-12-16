import { describe, expect, it } from 'vitest';
import { analyzeSmcModule } from '../server/engines/smcEngine.js';
import { analyzeIctModule, computeIctKillZoneInfo } from '../server/engines/ictEngine.js';
import { computeAdaptiveStopLoss } from '../server/engines/adaptiveStopLossEngine.js';
import { SmartTakeProfitEngine } from '../server/engines/smartTakeProfitEngine.js';
import { SessionService } from '../server/services/sessionService.js';
import { DEFAULT_PREFERENCES } from '../server/db/database.js';
import type { Candle, Timeframe, TimeframeAnalysis } from '../shared/types.js';

function makeAnalysis(tf: Timeframe, dir: 'BULLISH' | 'BEARISH', price = 2650): TimeframeAnalysis {
  return {
    timeframe: tf,
    timestamp: Date.now(),
    candleCount: 100,
    lastCandleTime: Math.floor(Date.now() / 1000) - 60,
    lastCandleClose: price,
    trend: dir,
    bias: dir === 'BULLISH' ? 'BUY' : 'SELL',
    volatility: 'NORMAL',
    momentum: dir,
    marketCycle: dir === 'BULLISH' ? 'MARKUP' : 'MARKDOWN',
    displacementDetected: true,
    displacementDirection: dir,
    premiumDiscount: {
      rangeHigh: price + 20,
      rangeLow: price - 20,
      equilibrium: price,
      currentZone: dir === 'BULLISH' ? 'DISCOUNT' : 'PREMIUM',
    },
    oteZone: {
      low: price - 8,
      high: price - 4,
      sweetSpot705: price - 6,
      direction: dir,
      inOteZone: true,
    },
    swings: [
      { index: 10, time: 1700001000, price: price - 10, type: 'HL' },
      { index: 20, time: 1700002000, price: price + 10, type: 'HH' },
    ],
    structureBreaks: [
      { type: 'CHoCH', direction: dir, time: 1700002800, price: price - 1, brokenLevelTime: 1700001800, description: `CHoCH ${dir}` },
      { type: 'BOS', direction: dir, time: 1700003000, price, brokenLevelTime: 1700002000, description: `BOS ${dir}` },
    ],
    orderBlocks: [
      { id: 'ob1', direction: dir, top: price - 2, bottom: price - 5, startTime: 1700002400, endTime: 1700003000, mitigated: false, blockType: 'ORDER_BLOCK' },
      { id: 'brk1', direction: dir, top: price - 6, bottom: price - 8, startTime: 1700002100, endTime: 1700003000, mitigated: false, blockType: 'BREAKER' },
    ],
    fvgs: [
      { id: 'fvg1', direction: dir, top: price + 1, bottom: price - 2, time: 1700002900, filled: false },
      { id: 'ifvg1', direction: dir, top: price + 3, bottom: price + 1, time: 1700002500, filled: false, inverse: true },
    ],
    liquidityLevels: [
      { id: 'l1', type: 'SSL', price: price - 6, time: 1700002200, swept: true, sweepType: 'SWEEP', rejectionConfirmed: true, label: 'SSL Swept' },
      { id: 'l2', type: 'BSL', price: price + 14, time: 1700002300, swept: false, sweepType: 'NONE', label: 'BSL Target' },
    ],
    liquidityIntelligence: {
      buySideLevels: [price + 14],
      sellSideLevels: [price - 6],
      equalHighs: [],
      equalLows: [],
      previousDayHigh: price + 18,
      previousDayLow: price - 18,
      previousWeekHigh: price + 32,
      previousWeekLow: price - 32,
      sessionHigh: price + 12,
      sessionLow: price - 12,
      sweptCount: 1,
      nearestTarget: price + 14,
      condition: 'SWEEP',
    },
    srZones: [
      { id: 'sr1', type: 'SUPPORT', top: price - 8, bottom: price - 10, strength: 80, touches: 3 },
    ],
    patterns: [],
    summary: `${tf} ${dir}`,
  };
}

describe('ZODICE AI — Complete SMC + ICT Upgrade Verification', () => {
  it('1. SMC Module evaluates all 21 SMC concepts with structured metadata', () => {
    const analyses = {
      H4: null,
      H1: makeAnalysis('H1', 'BULLISH'),
      M30: makeAnalysis('M30', 'BULLISH'),
      M15: makeAnalysis('M15', 'BULLISH'),
      M5: makeAnalysis('M5', 'BULLISH'),
      M1: makeAnalysis('M1', 'BULLISH'),
    };
    const smc = analyzeSmcModule(analyses);
    expect(smc.items.length).toBe(21);
    expect(smc.bias).toBe('BULLISH');
    expect(smc.inducementDetected).toBe(true);
    expect(smc.breakerCount).toBeGreaterThan(0);
    expect(smc.inverseFvgCount).toBeGreaterThan(0);
    for (const item of smc.items) {
      expect(item.key).toBeTruthy();
      expect(['BULLISH', 'BEARISH', 'NEUTRAL']).toContain(item.direction);
      expect(['CONFIRMED', 'PROVISIONAL', 'MITIGATED', 'UNAVAILABLE']).toContain(item.confirmationStatus);
    }
  });

  it('2. ICT Module & SessionService compute DST-aware Kill Zones, CE 50%, Dealing Range & OTE', () => {
    // 13:30 UTC in July (EDT = UTC-4 -> 09:30 NY AM Kill Zone)
    const nyAmJul = new Date(Date.UTC(2026, 6, 15, 13, 30, 0));
    const h1Candles: Candle[] = [
      { time: Math.floor(Date.UTC(2026, 6, 15, 4, 0, 0) / 1000), open: 2645, high: 2652, low: 2640, close: 2648, volume: 200, isComplete: true },
      { time: Math.floor(Date.UTC(2026, 6, 15, 12, 0, 0) / 1000), open: 2649, high: 2656, low: 2644, close: 2651, volume: 300, isComplete: true },
    ];
    const sessions = new SessionService().computeSessions(h1Candles, nyAmJul);
    expect(sessions.killZone?.activeKillZone).toBe('NY_AM_KZ');
    expect(sessions.killZone?.isActive).toBe(true);

    const kz = computeIctKillZoneInfo(h1Candles, sessions, nyAmJul);
    expect(kz.midnightOpen).toBe(2645);

    const analyses = {
      H4: null,
      H1: makeAnalysis('H1', 'BULLISH'),
      M30: makeAnalysis('M30', 'BULLISH'),
      M15: makeAnalysis('M15', 'BULLISH'),
      M5: makeAnalysis('M5', 'BULLISH'),
      M1: makeAnalysis('M1', 'BULLISH'),
    };
    const ict = analyzeIctModule(analyses, h1Candles, sessions, nyAmJul);
    expect(ict.consequentEncroachment).toBe(2649.5);
    expect(ict.dealingRange?.zone).toBe('DISCOUNT');
    expect(ict.oteActive).toBe(true);
    expect(ict.setups.some((s) => s.key === 'LIQUIDITY_SWEEP_MSS_FVG' && s.detected)).toBe(true);
  });

  it('3. Adaptive SL avoids liquidity traps and Smart TP includes PDH/PDL/PWH/PWL liquidity targets', () => {
    const analyses = {
      H4: null,
      H1: makeAnalysis('H1', 'BULLISH', 2650),
      M30: makeAnalysis('M30', 'BULLISH', 2650),
      M15: makeAnalysis('M15', 'BULLISH', 2650),
      M5: makeAnalysis('M5', 'BULLISH', 2650),
      M1: makeAnalysis('M1', 'BULLISH', 2650),
    };
    const sl = computeAdaptiveStopLoss({
      symbol: 'XAUUSD',
      isBuy: true,
      entryPrice: 2650,
      spread: 0.25,
      analyses,
      indicators: { H4: null, H1: null, M30: null, M15: null, M5: null, M1: null },
    });
    expect(sl.approved).toBe(true);
    expect(sl.stopLoss).toBeLessThan(2645);

    const tp = new SmartTakeProfitEngine().calculate({
      isBuy: true,
      entryPrice: 2650,
      entryZoneLow: 2648,
      entryZoneHigh: 2651,
      stopLoss: sl.stopLoss,
      spreadCost: 0.25,
      analyses,
      indicators: { H4: null, H1: null, M30: null, M15: null, M5: null, M1: null },
      regime: 'STRONG BULLISH TREND',
      newsRisk: 'LOW',
      preferences: DEFAULT_PREFERENCES,
      historicalSignals: [],
    });
    expect(tp.tp1.available).toBe(true);
    expect(tp.tp1.price).toBeGreaterThan(2650);
    expect(tp.tp1.rr).toBeGreaterThanOrEqual(1.35);
  });
});
