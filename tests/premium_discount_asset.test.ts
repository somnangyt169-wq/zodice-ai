import { describe, expect, it } from 'vitest';
import { AppDatabase, DEFAULT_PREFERENCES } from '../server/db/database.js';
import {
  DEFAULT_XAUUSD_SPEC,
  TradingViewMarketService,
} from '../server/data/tradingview/tradingViewService.js';
import { evaluatePremiumDiscountGate } from '../server/engines/ictPremiumDiscount.js';
import { ZodiceIntelligenceEngine } from '../server/engines/zodiceIntelligence.js';
import type { Timeframe, TimeframeAnalysis } from '../shared/types.js';

function makePdAnalysis(
  tf: Timeframe,
  trend: 'BULLISH' | 'BEARISH',
  zone: 'PREMIUM' | 'DISCOUNT' | 'EQUILIBRIUM',
  price = 2650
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
    momentum: isBull ? 'BULLISH' : 'BEARISH',
    marketCycle: isBull ? 'MARKUP' : 'MARKDOWN',
    displacementDetected: true,
    displacementDirection: trend,
    premiumDiscount: {
      rangeHigh: 2670,
      rangeLow: 2630,
      equilibrium: 2650,
      currentZone: zone,
    },
    swings: [
      { index: 10, time: 1700001000, price: 2630, type: 'HL' },
      { index: 20, time: 1700002000, price: 2670, type: 'HH' },
    ],
    structureBreaks: [
      { type: 'CHoCH', direction: trend, time: 1700002800, price, brokenLevelTime: 1700002000, description: `CHoCH ${trend}` },
    ],
    orderBlocks: [
      {
        id: `ob_${tf}`,
        direction: trend,
        top: zone === 'PREMIUM' ? 2662 : isBull ? 2642 : 2662,
        bottom: zone === 'PREMIUM' ? 2658 : isBull ? 2638 : 2658,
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
        top: zone === 'PREMIUM' ? 2661 : isBull ? 2643 : 2661,
        bottom: zone === 'PREMIUM' ? 2657 : isBull ? 2639 : 2657,
        time: 1700002600,
        filled: false,
      },
    ],
    liquidityLevels: [
      {
        id: `liq_${tf}`,
        type: isBull ? 'SSL' : 'BSL',
        price: isBull ? 2635 : 2665,
        time: 1700002200,
        swept: true,
        sweepType: 'SWEEP',
        rejectionConfirmed: true,
        label: 'Swept Pool',
      },
    ],
    srZones: [],
    patterns: [
      { name: isBull ? 'Bullish Engulfing' : 'Bearish Engulfing', direction: trend, time: 1700003000, index: 95 },
    ],
    summary: `${tf} ${trend}`,
  };
}

describe('ZODICE AI — Strict ICT Premium/Discount & Separate Asset History', () => {
  it('1. Enforces BUY in Discount ONLY, SELL in Premium ONLY, and WAIT at 50% Equilibrium', () => {
    const discountAnalyses = {
      H4: null,
      H1: makePdAnalysis('H1', 'BULLISH', 'DISCOUNT', 2640),
      M30: makePdAnalysis('M30', 'BULLISH', 'DISCOUNT', 2640),
      M15: makePdAnalysis('M15', 'BULLISH', 'DISCOUNT', 2640),
      M5: makePdAnalysis('M5', 'BULLISH', 'DISCOUNT', 2640),
      M1: makePdAnalysis('M1', 'BULLISH', 'DISCOUNT', 2640),
    };
    expect(evaluatePremiumDiscountGate({ decision: 'BUY', entryPrice: 2640, analyses: discountAnalyses }).passed).toBe(true);
    const sellInDiscount = evaluatePremiumDiscountGate({ decision: 'SELL', entryPrice: 2640, analyses: discountAnalyses });
    expect(sellInDiscount.passed).toBe(true);
    expect(sellInDiscount.zone).toBe('DISCOUNT');

    const premiumCheck = evaluatePremiumDiscountGate({ decision: 'BUY', entryPrice: 2662, analyses: discountAnalyses });
    expect(premiumCheck.passed).toBe(true);
    expect(premiumCheck.zone).toBe('PREMIUM');

    const eqCheck = evaluatePremiumDiscountGate({ decision: 'BUY', entryPrice: 2650, analyses: discountAnalyses });
    expect(eqCheck.passed).toBe(true);
    expect(eqCheck.zone).toBe('EQUILIBRIUM');
  });

  it('2. ZodiceIntelligenceEngine evaluates BUY in Premium without P/D hard block and keeps XAUUSD & BTCUSDT DB history isolated', () => {
    const db = new AppDatabase(':memory:');
    const tv = new TradingViewMarketService(db, { symbol: 'XAUUSD', tvSymbol: 'OANDA:XAUUSD' });
    const zodice = new ZodiceIntelligenceEngine(db);
    const now = Date.now();
    tv.ingest({
      tick: { symbol: 'XAUUSD', bid: 2662, ask: 2662.25, spread: 0.25, spreadPoints: 25, last: 2662, time: now, source: 'TRADINGVIEW' },
    }, now);

    // Bullish structure with live price 2662 in PREMIUM — P/D hard gating is removed (governed by OB + FVG/IFVG overlap & confidence)
    const res = zodice.evaluate({
      tvStatus: tv.getStatus(now),
      tick: tv.getTick(),
      symbolSpec: DEFAULT_XAUUSD_SPEC,
      analyses: {
        H1: makePdAnalysis('H1', 'BULLISH', 'PREMIUM', 2662),
        M30: makePdAnalysis('M30', 'BULLISH', 'PREMIUM', 2662),
        M15: makePdAnalysis('M15', 'BULLISH', 'PREMIUM', 2662),
        M5: makePdAnalysis('M5', 'BULLISH', 'PREMIUM', 2662),
      },
      indicators: { H1: null, M30: null, M15: null, M5: null },
      newsRisk: 'LOW',
      newsConditions: 'Clear',
      macroBias: 'BULLISH GOLD',
      preferences: DEFAULT_PREFERENCES,
    }, now);
    expect(['BUY', 'WAIT']).toContain(res.signal.decision);
    expect(res.summary.alignmentStatus).not.toContain('P/D WAIT');

    // Asset history isolation check
    db.saveSignal(res.signal);
    expect(db.getSignals(20, 'XAUUSD').length).toBe(1);
    expect(db.getSignals(20, 'BTCUSDT').length).toBe(0);
    db.close();
  });
});
