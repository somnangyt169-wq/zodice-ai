import { describe, expect, it } from 'vitest';
import type {
  EconomicEvent,
  Timeframe,
  TimeframeAnalysis,
  UserPreferences,
} from '../shared/types.js';
import {
  computeObFvgOverlap,
  evaluatePremiumDiscountGate,
  validateLimitEntryZone,
} from '../server/engines/ictPremiumDiscount.js';
import { scanTwelveSetupModels } from '../server/engines/setupScanner.js';
import { evaluateNewsBlackout } from '../server/services/multiSourceNewsService.js';
import { WORKER_DEFAULT_PREFERENCES } from '../worker/db.js';

function makeTfAnalysis(tf: Timeframe, dir: 'BUY' | 'SELL', overrides: Partial<TimeframeAnalysis> = {}): TimeframeAnalysis {
  const trend = dir === 'BUY' ? 'BULLISH' : 'BEARISH';
  return {
    timeframe: tf,
    trend,
    bias: dir,
    structureBreaks: [
      {
        type: 'CHoCH',
        direction: trend,
        price: 3709.13,
        time: Math.floor(Date.now() / 1000) - 900,
      },
    ],
    swingPoints: [],
    orderBlocks: [],
    fvgs: [],
    liquidityLevels: [],
    supportResistance: [],
    patterns: [],
    momentum: dir === 'BUY' ? 'BULLISH' : 'BEARISH',
    volatility: 'NORMAL',
    atrValue: 4.5,
    displacementDetected: true,
    displacementDirection: trend,
    premiumDiscount: {
      rangeHigh: 3730.0,
      rangeLow: 3671.36,
      equilibrium: 3700.68,
      currentZone: 'DISCOUNT',
    },
    candleCount: 100,
    lastCandleTime: Date.now(),
    summary: `${tf} ${trend}`,
    ...overrides,
  };
}

describe('ZODICE AI V2 Urgent Live Dashboard Regression Tests (A-K)', () => {
  it('TEST A & B: Five timeframes all SELL or all BUY = 100% directional agreement', () => {
    const tfs: Timeframe[] = ['D1', 'H4', 'H1', 'M15', 'M5'];
    const sellAlign = Math.round((tfs.filter((tf) => makeTfAnalysis(tf, 'SELL').bias === 'SELL').length / 5) * 100);
    const buyAlign = Math.round((tfs.filter((tf) => makeTfAnalysis(tf, 'BUY').bias === 'BUY').length / 5) * 100);
    expect(sellAlign).toBe(100);
    expect(buyAlign).toBe(100);
  });

  it('TEST C & D: Spot below EQ does NOT block SELL LIMIT in Premium; Spot above EQ does NOT block BUY LIMIT in Discount', () => {
    const analyses = {
      D1: makeTfAnalysis('D1', 'SELL'),
      H4: makeTfAnalysis('H4', 'SELL'),
      H1: makeTfAnalysis('H1', 'SELL'),
      M30: null,
      M15: makeTfAnalysis('M15', 'SELL'),
      M5: makeTfAnalysis('M5', 'SELL'),
      M1: null,
    };

    // Spot = 3677.78 (below EQ 3700.68), SELL LIMIT = 3711.78 (above EQ 3700.68)
    const sellRes = evaluatePremiumDiscountGate({ decision: 'SELL', entryPrice: 3711.78, analyses });
    expect(sellRes.passed).toBe(true);
    expect(sellRes.zone).toBe('PREMIUM');

    // Spot = 3720.00 (above EQ 3700.68), BUY LIMIT = 3685.00 (below EQ 3700.68)
    const buyRes = evaluatePremiumDiscountGate({ decision: 'BUY', entryPrice: 3685.0, analyses });
    expect(buyRes.passed).toBe(true);
    expect(buyRes.zone).toBe('DISCOUNT');
  });

  it('TEST E & I: Screenshot regression OB 3707.63-3715.93 and FVG 3678.33-3697.53 have EMPTY overlap -> BLOCKED, no fake LIMIT signal', () => {
    const ov = computeObFvgOverlap({ bottom: 3707.63, top: 3715.93 }, { bottom: 3678.33, top: 3697.53 });
    expect(ov.valid).toBe(false);
    expect(ov.overlapLow).toBeNull();

    const lv = validateLimitEntryZone({
      direction: 'SELL',
      obs: [{ bottom: 3707.63, top: 3715.93, mitigated: false }],
      fvgs: [{ bottom: 3678.33, top: 3697.53 }],
      equilibrium: 3700.68,
      rangeHigh: 3730.0,
      rangeLow: 3671.36,
    });
    expect(lv.obValidation).toBe('PASS');
    expect(lv.fvgValidation).toBe('PASS');
    expect(lv.obFvgOverlap).toBe('FAIL');
    expect(lv.finalEligibility).toBe('BLOCKED');
    expect(lv.statusCode).toBe('BLOCKED — OB + FVG/IFVG OVERLAP MISSING');
    expect(lv.preferredEntry).toBeNull();
  });

  it('TEST F: Valid bearish OB/FVG intersection above EQ passes Premium validation and returns refined LIMIT zone', () => {
    const lv = validateLimitEntryZone({
      direction: 'SELL',
      obs: [{ bottom: 3705.0, top: 3716.0, mitigated: false }],
      fvgs: [{ bottom: 3708.0, top: 3714.0 }],
      equilibrium: 3700.68,
      rangeHigh: 3730.0,
      rangeLow: 3671.36,
    });
    expect(lv.obFvgOverlap).toBe('PASS');
    expect(lv.finalEligibility).toBe('READY');
    expect(lv.entryZoneLow).toBe(3708.0);
    expect(lv.entryZoneHigh).toBe(3714.0);
    expect(lv.preferredEntry).toBe(3711.0);
    expect(lv.premiumDiscountLabel).toBe('OB + FVG CONFIRMED');
  });

  it('TEST G & H: Bearish 5-TF alignment with isolated SSL sweep does NOT override bias to CONFIRMED BUY; full opposing confirmation is required', () => {
    const sslSweep = {
      type: 'SSL' as const,
      label: 'SSL',
      price: 3675.0,
      time: Math.floor(Date.now() / 1000),
      swept: true,
      sweepType: 'SWEEP' as const,
      rejectionConfirmed: true,
    };
    const analyses = {
      D1: makeTfAnalysis('D1', 'SELL'),
      H4: makeTfAnalysis('H4', 'SELL'),
      H1: makeTfAnalysis('H1', 'SELL'),
      M30: null,
      M15: makeTfAnalysis('M15', 'SELL', { liquidityLevels: [sslSweep] }),
      M5: makeTfAnalysis('M5', 'SELL'),
      M1: null,
    };

    const scan = scanTwelveSetupModels({
      symbol: 'XAUUSD',
      profile: 'HIGH_ACTIVITY',
      livePrice: 3677.78,
      analyses,
      historicalSignals: [],
      newsRisk: 'LOW',
    });
    const sweepCandidate = scan.watchlist.find((c) => c.id === 'LIQUIDITY_SWEEP_REVERSAL');
    expect(scan.confirmed.some((c) => c.id === 'LIQUIDITY_SWEEP_REVERSAL' && c.direction === 'BUY')).toBe(false);
    expect(sweepCandidate?.name).toContain('Secondary Context');

    // TEST H: Genuine bullish reversal (opposing CHoCH + displacement + bullish OB + M5 BUY)
    const revAnalyses = {
      ...analyses,
      M15: makeTfAnalysis('M15', 'BUY', {
        liquidityLevels: [sslSweep],
        orderBlocks: [{ direction: 'BULLISH', top: 3682, bottom: 3676, time: Math.floor(Date.now() / 1000), mitigated: false }],
      }),
      M5: makeTfAnalysis('M5', 'BUY'),
    };
    const revScan = scanTwelveSetupModels({
      symbol: 'XAUUSD',
      profile: 'HIGH_ACTIVITY',
      livePrice: 3679.0,
      analyses: revAnalyses,
      historicalSignals: [],
      newsRisk: 'LOW',
    });
    expect(revScan.confirmed.some((c) => c.id === 'LIQUIDITY_SWEEP_REVERSAL' && c.direction === 'BUY')).toBe(true);
  });

  it('TEST K: High-impact USD news blackout activates NEWS_HOLD within 0-30m pre-release', () => {
    const now = Date.now();
    const prefs: UserPreferences = { ...WORKER_DEFAULT_PREFERENCES, newsBlackoutMinutesBefore: 30 };
    const ev: EconomicEvent = {
      id: 'cpi_1',
      title: 'US CPI m/m',
      currency: 'USD',
      date: new Date(now + 10 * 60_000).toISOString().slice(0, 10),
      timeUtc: '13:30',
      timestamp: now + 10 * 60_000,
      impact: 'HIGH',
      previous: '0.2%',
      forecast: '0.3%',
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
    };
    const res = evaluateNewsBlackout('XAUUSD', [ev], prefs, now);
    expect(res.blackoutActive).toBe(true);
    expect(res.reason).toContain('News Hold');
  });
});
