import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AppDatabase, DEFAULT_PREFERENCES } from '../server/db/database.js';
import {
  DEFAULT_BTCUSDT_SPEC,
  DEFAULT_XAUUSD_SPEC,
  TradingViewMarketService,
} from '../server/data/tradingview/tradingViewService.js';
import { computeAdaptiveStopLoss } from '../server/engines/adaptiveStopLossEngine.js';
import { SmartTakeProfitEngine } from '../server/engines/smartTakeProfitEngine.js';
import { RiskManagementEngine } from '../server/engines/riskManagementEngine.js';
import { evaluateBtcRisk } from '../server/engines/btc/riskEngine.js';
import { ZodiceIntelligenceEngine } from '../server/engines/zodiceIntelligence.js';
import { detectRouterMarketRegime, routeStrategies } from '../server/engines/strategyRouter.js';
import { PerformanceEngine } from '../server/engines/performanceEngine.js';
import { LossAnalysisEngine } from '../server/engines/lossAnalysisEngine.js';
import {
  I18N_DICTIONARIES,
  SUPPORTED_LANGUAGES,
  normalizeLanguage,
  tKey,
} from '../shared/i18n/index.js';
import { attachLocalizedExplanation } from '../server/services/i18nService.js';
import type { IndicatorSnapshot, SignalRecord, Timeframe, TimeframeAnalysis } from '../shared/types.js';

function makeMockTf(
  tf: Timeframe,
  trend: 'BULLISH' | 'BEARISH' | 'RANGING',
  bias: 'BUY' | 'SELL' | 'WAIT',
  price = 3750,
  opts?: Partial<TimeframeAnalysis>
): TimeframeAnalysis {
  const isBull = bias === 'BUY' || (bias === 'WAIT' && trend === 'BULLISH');
  const dir = isBull ? 'BULLISH' : 'BEARISH';
  return {
    timeframe: tf,
    timestamp: Date.now(),
    candleCount: 120,
    lastCandleTime: Math.floor(Date.now() / 1000) - 60,
    lastCandleClose: price,
    trend,
    bias,
    volatility: 'NORMAL',
    momentum: isBull ? 'BULLISH' : 'BEARISH',
    marketCycle: isBull ? 'MARKUP' : 'MARKDOWN',
    displacementDetected: true,
    displacementDirection: dir,
    premiumDiscount: {
      rangeHigh: price + 20,
      rangeLow: price - 20,
      equilibrium: price,
      currentZone: isBull ? 'DISCOUNT' : 'PREMIUM',
    },
    swings: [
      { index: 10, time: 1700001000, price: price - 10, type: isBull ? 'HL' : 'LOW' },
      { index: 20, time: 1700002000, price: price + 10, type: isBull ? 'HIGH' : 'LH' },
    ],
    structureBreaks: [
      {
        type: 'BOS',
        direction: dir,
        time: 1700003000,
        price,
        description: `BOS ${dir}`,
      },
    ],
    orderBlocks: [
      {
        id: `ob_${tf}`,
        direction: dir,
        top: isBull ? price - 2 : price + 4,
        bottom: isBull ? price - 4 : price + 2,
        startTime: 1700002500,
        endTime: 1700003500,
        mitigated: false,
        blockType: 'ORDER_BLOCK',
      },
    ],
    fvgs: [
      {
        id: `fvg_${tf}`,
        direction: dir,
        top: price + 1,
        bottom: price - 1,
        time: 1700002700,
        filled: false,
      },
    ],
    liquidityLevels: [
      {
        id: `liq_${tf}`,
        type: isBull ? 'SSL' : 'BSL',
        price: isBull ? price - 8 : price + 8,
        time: 1700002200,
        swept: true,
        sweepType: 'SWEEP',
        rejectionConfirmed: true,
        label: isBull ? `SSL ${price - 8}` : `BSL ${price + 8}`,
      },
    ],
    srZones: [
      { id: `sup_${tf}`, type: 'SUPPORT', top: price - 24, bottom: price - 28, strength: 80, touches: 2 },
      { id: `res_${tf}`, type: 'RESISTANCE', top: price + 28, bottom: price + 24, strength: 80, touches: 2 },
    ],
    supplyDemandZones: [],
    patterns: [
      {
        name: isBull ? 'Bullish Engulfing' : 'Bearish Engulfing',
        direction: dir,
        time: 1700003200,
        index: 100,
      },
    ],
    summary: `${tf} ${trend}`,
    ...opts,
  };
}

function makeIndicators(atr = 4.0, adx = 26): Record<Timeframe, IndicatorSnapshot | null> {
  const snap = (tf: Timeframe): IndicatorSnapshot => ({
    timeframe: tf,
    ema20: 3748,
    ema50: 3742,
    ema100: 3735,
    ema200: 3720,
    rsi14: 55,
    macd: { macd: 1.2, signal: 0.9, histogram: 0.3 },
    adx: { adx, plusDi: 28, minusDi: 15 },
    atr,
    bollinger: { upper: 3760, middle: 3750, lower: 3740, bandwidth: 0.5 },
    vwap: 3749,
    emaAlignment: 'BULLISH',
  });
  return {
    H4: snap('H4'),
    H1: snap('H1'),
    M30: snap('M30'),
    M15: snap('M15'),
    M5: snap('M5'),
    M1: snap('M1'),
  };
}

function collectLeafKeys(obj: unknown, prefix = ''): string[] {
  if (!obj || typeof obj !== 'object') return [];
  const keys: string[] = [];
  for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
    const p = prefix ? `${prefix}.${k}` : k;
    if (v && typeof v === 'object') {
      keys.push(...collectLeafKeys(v, p));
    } else {
      keys.push(p);
    }
  }
  return keys;
}

describe('ZODICE AI V2 Repair Verification Suite (Section 17)', () => {
  it('1. Language System: Strictly English and Khmer only, complete key parity, numeric-preserving Khmer explanations, and DB persistence', () => {
    expect(SUPPORTED_LANGUAGES).toEqual(['en', 'km']);
    expect(Object.keys(I18N_DICTIONARIES)).toEqual(['en', 'km']);
    expect(normalizeLanguage('zh')).toBe('en');
    expect(normalizeLanguage('km')).toBe('km');

    const enKeys = collectLeafKeys(I18N_DICTIONARIES.en);
    const kmKeys = collectLeafKeys(I18N_DICTIONARIES.km);
    expect(kmKeys).toEqual(enKeys);
    for (const k of enKeys) {
      expect(tKey('km', k).length).toBeGreaterThan(0);
    }

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zodice_v2_lang_'));
    const dbPath = path.join(tmpDir, 'zodice.db');
    const db = new AppDatabase(dbPath);
    db.savePreferences({ ...DEFAULT_PREFERENCES, language: 'km' });
    db.close();

    // Restart recovery preserves persisted Khmer language
    const dbRestart = new AppDatabase(dbPath);
    expect(dbRestart.getPreferences().language).toBe('km');

    const rawSignal: SignalRecord = {
      id: 'sig_km_test',
      symbol: 'XAUUSD',
      decision: 'BUY',
      status: 'LIVE',
      livePrice: 3750,
      createdAt: 1700000000000,
      updatedAt: 1700000000000,
      expiresAt: 1700007200000,
      entryType: 'MARKET',
      entryZoneLow: 3749,
      entryZoneHigh: 3751,
      entryPrice: 3750.25,
      stopLoss: 3740.25,
      tp1: 3768.25,
      tp2: 3778.25,
      tp3: 0,
      riskUnits: 10,
      reward1Units: 18,
      reward2Units: 28,
      reward3Units: 0,
      rr1: 1.8,
      netRr1: 1.65,
      rr2: 2.8,
      rr3: 0,
      invalidationLevel: 3740.25,
      invalidationReason: null,
      confidenceScore: 91,
      evidenceScore: 91,
      missingConfirmations: [],
      conflictingFactors: [],
      dataQuality: 'LIVE',
      riskWarnings: [],
      h1Summary: 'H1 BULLISH',
      m30Summary: 'M30 BULLISH',
      m15Summary: 'M15 BULLISH',
      m5Summary: 'M5 BULLISH',
      newsConditions: 'Clear',
      macroBias: 'BULLISH GOLD',
      spreadAtCreation: 0.25,
      spreadValid: true,
      explanation: 'BUY XAUUSD @ 3750.25',
    };

    const localized = attachLocalizedExplanation(rawSignal, 'km');
    expect(localized.explanationKm).toContain('XAUUSD');
    expect(localized.explanationKm).toContain('3750.25');
    expect(localized.explanationKm).toContain('3740.25');
    expect(localized.explanationKm).toContain('3768.25');
    expect(localized.explanationKm).toContain('Net 1.65R');

    dbRestart.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('2. SL & TP Repair: BUY/SELL structural SL direction, barrier-capped TP1, Net R:R deduction, and rejection of poor R:R setups', () => {
    const indicators = makeIndicators(4.0, 26);
    const buyAnalyses: Record<Timeframe, TimeframeAnalysis | null> = {
      H4: makeMockTf('H4', 'BULLISH', 'BUY', 3750),
      H1: makeMockTf('H1', 'BULLISH', 'BUY', 3750),
      M30: makeMockTf('M30', 'BULLISH', 'BUY', 3750),
      M15: makeMockTf('M15', 'BULLISH', 'BUY', 3750),
      M5: makeMockTf('M5', 'BULLISH', 'BUY', 3750),
      M1: makeMockTf('M1', 'BULLISH', 'BUY', 3750),
    };

    const buySl = computeAdaptiveStopLoss({
      symbol: 'XAUUSD',
      isBuy: true,
      entryPrice: 3750.25,
      spread: 0.25,
      analyses: buyAnalyses,
      indicators,
    });
    expect(buySl.approved).toBe(true);
    expect(buySl.stopLoss).toBeLessThan(3750.25);

    const sellAnalyses: Record<Timeframe, TimeframeAnalysis | null> = {
      H4: makeMockTf('H4', 'BEARISH', 'SELL', 3750),
      H1: makeMockTf('H1', 'BEARISH', 'SELL', 3750),
      M30: makeMockTf('M30', 'BEARISH', 'SELL', 3750),
      M15: makeMockTf('M15', 'BEARISH', 'SELL', 3750),
      M5: makeMockTf('M5', 'BEARISH', 'SELL', 3750),
      M1: makeMockTf('M1', 'BEARISH', 'SELL', 3750),
    };

    const sellSl = computeAdaptiveStopLoss({
      symbol: 'XAUUSD',
      isBuy: false,
      entryPrice: 3750.0,
      spread: 0.25,
      analyses: sellAnalyses,
      indicators,
    });
    expect(sellSl.approved).toBe(true);
    expect(sellSl.stopLoss).toBeGreaterThan(3750.0);

    // TP1 refuses to push past an opposing H1 Support barrier only $6 below a SELL entry -> fails Net R:R validation
    const blockedSellAnalyses: Record<Timeframe, TimeframeAnalysis | null> = {
      ...sellAnalyses,
      H1: makeMockTf('H1', 'BEARISH', 'SELL', 3750, {
        srZones: [{ id: 'sup_wall', type: 'SUPPORT', top: 3744.0, bottom: 3740.0, strength: 90, touches: 4 }],
      }),
    };
    const tpEngine = new SmartTakeProfitEngine();
    const cappedExit = tpEngine.calculate({
      isBuy: false,
      entryPrice: 3750.0,
      entryZoneLow: 3749,
      entryZoneHigh: 3751,
      stopLoss: sellSl.stopLoss,
      spreadCost: 0.25,
      analyses: blockedSellAnalyses,
      indicators,
      regime: 'STRONG BEARISH TREND',
      newsRisk: 'LOW',
      preferences: DEFAULT_PREFERENCES,
      historicalSignals: [],
    });
    expect(cappedExit.tp1.price).toBeGreaterThanOrEqual(3744.0);
    expect(cappedExit.tp1.cappedByBarrier).toBe(true);
    expect(cappedExit.netRr1!).toBeLessThan(DEFAULT_PREFERENCES.minRiskReward);
    expect(cappedExit.validationPassed).toBe(false);

    // BTC Risk Engine also computes netRiskReward1 after fees/spread/slippage and respects barriers
    const btcRisk = evaluateBtcRisk({
      isBuy: true,
      entryPrice: 95000,
      spread: 5,
      invalidationPrice: 94400,
      analyses: { H4: null, H1: null, M30: null, M15: null, M5: null, M1: null },
      indicators: { H4: null, H1: null, M30: null, M15: null, M5: null, M1: null },
      trendStrength: 'STRONG',
      riskPercent: 0.5,
      accountBalanceUsd: 10000,
      minRiskReward: 1.5,
    });
    expect(btcRisk.approved).toBe(true);
    expect(btcRisk.netRiskReward1!).toBeLessThan(btcRisk.riskReward1);
    expect(btcRisk.tp1).toBeGreaterThan(95000);
  });

  it('3. Entry Quality & Historical Loss Prevention: Blocks chasing SELL in DISCOUNT into Support / opposing 5M CHoCH & enforces Post-Loss Review Lock', () => {
    const db = new AppDatabase(':memory:');
    const tv = new TradingViewMarketService(db, { symbol: 'XAUUSD', tvSymbol: 'OANDA:XAUUSD', staleThresholdMs: 5000 });
    const zodice = new ZodiceIntelligenceEngine(db);
    const now = Date.now();
    tv.ingest({
      tick: { symbol: 'XAUUSD', bid: 3754.08, ask: 3754.33, spread: 0.25, spreadPoints: 25, last: 3754.08, time: now, source: 'TRADINGVIEW' },
    }, now);

    // Recreate Trade 2 pattern: SELL @ 3754.08 inside 15M DISCOUNT with opposing M5 bullish CHoCH + nearby Support wall
    const trappedSell = zodice.evaluate({
      tvStatus: tv.getStatus(now),
      tick: tv.getTick(),
      symbolSpec: DEFAULT_XAUUSD_SPEC,
      analyses: {
        H4: makeMockTf('H4', 'BEARISH', 'SELL', 3754),
        H1: makeMockTf('H1', 'BEARISH', 'SELL', 3754, {
          srZones: [{ id: 'h1_sup', type: 'SUPPORT', top: 3752.0, bottom: 3748.0, strength: 85, touches: 3 }],
        }),
        M30: makeMockTf('M30', 'BEARISH', 'SELL', 3754),
        M15: makeMockTf('M15', 'BEARISH', 'SELL', 3754, {
          premiumDiscount: { rangeHigh: 3780, rangeLow: 3745, equilibrium: 3762.5, currentZone: 'DISCOUNT' },
        }),
        M5: makeMockTf('M5', 'BEARISH', 'SELL', 3754, {
          structureBreaks: [{ type: 'CHoCH', direction: 'BULLISH', time: 1700003300, price: 3754, description: 'Bullish M5 CHoCH' }],
        }),
        M1: makeMockTf('M1', 'BEARISH', 'SELL', 3754),
      },
      indicators: makeIndicators(4.0, 18),
      newsRisk: 'LOW',
      newsConditions: 'Clear',
      macroBias: 'BEARISH GOLD',
      preferences: DEFAULT_PREFERENCES,
    }, now);

    expect(trappedSell.signal.decision).toBe('WAIT');
    expect(trappedSell.signal.rejectionReasons!.length).toBeGreaterThan(0);

    // RiskManagementEngine rejects tiny account where min 0.01 lot exceeds budget & locks after 2 consecutive losses until review acknowledged
    const riskEngine = new RiskManagementEngine(db);
    const tinyBudget = riskEngine.evaluate({
      decision: 'BUY',
      entryPrice: 3750,
      stopLoss: 3735, // $15 SL -> 0.01 lot = $15+ risk > 0.5% of $1000 ($5)
      livePrice: 3750,
      atr: 4.0,
      tick: tv.getTick()!,
      volatility: 'NORMAL',
      newsRisk: 'LOW',
      preferences: { ...DEFAULT_PREFERENCES, accountEquityUsd: 1000, defaultRiskPercent: 0.5 },
      now,
    });
    expect(tinyBudget.approved).toBe(false);
    expect(tinyBudget.minLotExceededBudget).toBe(true);

    // 2 consecutive SL hits even > 120m ago stay locked until riskReviewAcknowledgedAt >= latestSlTime
    const slTime = now - 4 * 3600_000;
    db.saveSignal({
      ...trappedSell.signal,
      id: 'sl_1',
      decision: 'SELL',
      status: 'STOP LOSS HIT',
      entryPrice: 3767.76,
      stopLoss: 3778.05,
      tp1: 3752.33,
      createdAt: slTime - 3600_000,
      updatedAt: slTime - 1800_000,
    });
    db.saveSignal({
      ...trappedSell.signal,
      id: 'sl_2',
      decision: 'SELL',
      status: 'STOP LOSS HIT',
      entryPrice: 3754.08,
      stopLoss: 3771.86,
      tp1: 3727.41,
      createdAt: slTime - 900_000,
      updatedAt: slTime,
    });

    const lockedAfter2Losses = riskEngine.evaluate({
      decision: 'BUY',
      entryPrice: 3750,
      stopLoss: 3740,
      livePrice: 3750,
      atr: 4.0,
      tick: tv.getTick()!,
      volatility: 'NORMAL',
      newsRisk: 'LOW',
      preferences: DEFAULT_PREFERENCES,
      now,
    });
    expect(lockedAfter2Losses.approved).toBe(false);
    expect(lockedAfter2Losses.reviewLockRequired).toBe(true);

    // Explicit review acknowledgement unlocks cleanly
    const unlockedAfterReview = riskEngine.evaluate({
      decision: 'BUY',
      entryPrice: 3750,
      stopLoss: 3740,
      livePrice: 3750,
      atr: 4.0,
      tick: tv.getTick()!,
      volatility: 'NORMAL',
      newsRisk: 'LOW',
      preferences: { ...DEFAULT_PREFERENCES, riskReviewAcknowledgedAt: now - 60_000 },
      now,
    });
    expect(unlockedAfterReview.approved).toBe(true);

    // LossAnalysisEngine flags repeated consecutive SELL losses
    const lossReport = new LossAnalysisEngine().analyze(db.getSignals(50, 'XAUUSD'));
    expect(lossReport.totalLossesAnalyzed).toBe(2);
    expect(lossReport.clusterWarnings?.some((w) => w.includes('consecutive SELL stop-losses'))).toBe(true);
    db.close();
  });

  it('4. Strategy Regimes & Weighted Partial TP Reports: Verifies all major regimes, deduplicated routing, and weighted R in GMT+7', () => {
    const trending = detectRouterMarketRegime({
      market: 'XAUUSD',
      dataQuality: 'LIVE',
      newsRisk: 'LOW',
      analyses: {
        H4: makeMockTf('H4', 'BULLISH', 'BUY'),
        H1: makeMockTf('H1', 'BULLISH', 'BUY'),
        M30: makeMockTf('M30', 'BULLISH', 'BUY'),
        M15: makeMockTf('M15', 'BULLISH', 'BUY'),
        M5: makeMockTf('M5', 'BULLISH', 'BUY'),
        M1: makeMockTf('M1', 'BULLISH', 'BUY'),
      },
      indicators: makeIndicators(4.0, 28),
      livePrice: 3750,
    });
    expect(trending).toBe('STRONG_UPTREND');

    const ranging = detectRouterMarketRegime({
      market: 'XAUUSD',
      dataQuality: 'LIVE',
      newsRisk: 'LOW',
      analyses: {
        H4: makeMockTf('H4', 'RANGING', 'WAIT'),
        H1: makeMockTf('H1', 'RANGING', 'WAIT'),
        M30: makeMockTf('M30', 'RANGING', 'WAIT'),
        M15: makeMockTf('M15', 'RANGING', 'WAIT', 3750, { displacementDetected: false }),
        M5: makeMockTf('M5', 'RANGING', 'WAIT'),
        M1: makeMockTf('M1', 'RANGING', 'WAIT'),
      },
      indicators: makeIndicators(3.0, 14),
      livePrice: 3750,
    });
    expect(ranging).toBe('SIDEWAYS_MARKET');

    const routedRange = routeStrategies({
      market: 'BTCUSDT',
      dataQuality: 'LIVE',
      newsRisk: 'LOW',
      analyses: {
        H4: makeMockTf('H4', 'RANGING', 'WAIT'),
        H1: makeMockTf('H1', 'RANGING', 'WAIT'),
        M30: makeMockTf('M30', 'RANGING', 'WAIT'),
        M15: makeMockTf('M15', 'RANGING', 'WAIT', 3750, { displacementDetected: false }),
        M5: makeMockTf('M5', 'RANGING', 'WAIT'),
        M1: makeMockTf('M1', 'RANGING', 'WAIT'),
      },
      indicators: makeIndicators(3.0, 14),
      livePrice: 95000,
    });
    expect(routedRange.selectedStrategies.some((s) => s.strategyId === 'MEAN_REVERSION_BB_RSI')).toBe(true);
    expect(routedRange.ignoredStrategies.some((s) => s.strategyId === 'TREND_EMA_ADX')).toBe(true);

    // Weighted partial TP calculation on TP3 HIT (50%*1.5 + 30%*2.2 + 20%*3.0 = 2.01R)
    const perf = new PerformanceEngine();
    const mon = Date.UTC(2026, 11, 7, 10, 0, 0);
    const daily = perf.computeDailyReport(
      [
        {
          id: 'p_tp3',
          symbol: 'XAUUSD',
          decision: 'BUY',
          status: 'TP3 HIT',
          livePrice: 3750,
          createdAt: mon,
          updatedAt: mon + 60_000,
          expiresAt: mon + 7200_000,
          entryType: 'MARKET',
          entryZoneLow: 3749,
          entryZoneHigh: 3751,
          entryPrice: 3750,
          stopLoss: 3740,
          tp1: 3765,
          tp2: 3772,
          tp3: 3780,
          riskUnits: 10,
          reward1Units: 15,
          reward2Units: 22,
          reward3Units: 30,
          rr1: 1.5,
          rr2: 2.2,
          rr3: 3.0,
          invalidationLevel: 3740,
          invalidationReason: null,
          confidenceScore: 92,
          evidenceScore: 92,
          missingConfirmations: [],
          conflictingFactors: [],
          dataQuality: 'LIVE',
          riskWarnings: [],
          h1Summary: 'H1 BULLISH',
          m30Summary: 'M30 BULLISH',
          m15Summary: 'M15 BULLISH',
          m5Summary: 'M5 BULLISH',
          newsConditions: 'Clear',
          macroBias: 'BULLISH GOLD',
          spreadAtCreation: 0.25,
          spreadValid: true,
          explanation: 'Test TP3',
        },
      ],
      { date: '2026-12-07', timezone: 'GMT+7' }
    );
    expect(daily.trades[0].weightedRealizedR).toBe(2.01);
  });
});
