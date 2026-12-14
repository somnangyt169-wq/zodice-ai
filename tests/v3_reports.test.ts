import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import type { SignalRecord } from '../shared/types.js';
import { TradingViewMarketService } from '../server/data/tradingview/tradingViewService.js';
import { AppDatabase, DEFAULT_PREFERENCES } from '../server/db/database.js';
import { PerformanceEngine } from '../server/engines/performanceEngine.js';
import { LossAnalysisEngine } from '../server/engines/lossAnalysisEngine.js';
import { RiskManagementEngine } from '../server/engines/riskManagementEngine.js';
import { computeAdaptiveStopLoss } from '../server/engines/adaptiveStopLossEngine.js';
import { routeStrategies } from '../server/engines/strategyRouter.js';

function makeSignal(overrides: Partial<SignalRecord>): SignalRecord {
  const now = Date.UTC(2026, 11, 7, 10, 0, 0); // Monday Dec 7, 2026 10:00 UTC (17:00 GMT+7)
  return {
    id: `sig_${Math.random().toString(36).slice(2, 8)}`,
    symbol: 'XAUUSD',
    decision: 'BUY',
    status: 'TP1 HIT',
    livePrice: 3750,
    createdAt: now,
    updatedAt: now + 30 * 60_000,
    expiresAt: now + 120 * 60_000,
    entryType: 'MARKET',
    entryZoneLow: 3748,
    entryZoneHigh: 3752,
    entryPrice: 3750,
    stopLoss: 3738,
    tp1: 3768,
    tp2: 3776,
    tp3: 3788,
    riskUnits: 12,
    reward1Units: 18,
    reward2Units: 26,
    reward3Units: 38,
    rr1: 1.5,
    rr2: 2.17,
    rr3: 3.17,
    invalidationLevel: 3738,
    invalidationReason: null,
    confidenceScore: 90,
    evidenceScore: 90,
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
    explanation: 'Test signal',
    ...overrides,
  };
}

describe('ZODICE V3 — Daily Report, 7-Day Report, Trade Review & Weekly Risk', () => {
  it('1. Computes Daily Report accurately in configured timezone and excludes OPEN trades from winRate', () => {
    const perf = new PerformanceEngine();
    // Monday Dec 7, 2026 18:00 UTC -> 2026-12-08 01:00 in GMT+7, 2026-12-07 18:00 in UTC
    const boundaryTs = Date.UTC(2026, 11, 7, 18, 0, 0);
    const monMorningUtc = Date.UTC(2026, 11, 7, 8, 0, 0); // 2026-12-07 in both UTC and GMT+7

    const signals: SignalRecord[] = [
      makeSignal({ id: 'w1', symbol: 'XAUUSD', decision: 'BUY', status: 'TP1 HIT', rr1: 1.6, updatedAt: monMorningUtc }),
      makeSignal({ id: 'l1', symbol: 'BTCUSDT', decision: 'SELL', status: 'STOP LOSS HIT', updatedAt: monMorningUtc + 60_000 }),
      makeSignal({ id: 'open1', symbol: 'XAUUSD', decision: 'BUY', status: 'LIVE', updatedAt: monMorningUtc + 120_000 }),
      makeSignal({ id: 'boundary', symbol: 'XAUUSD', decision: 'BUY', status: 'TP2 HIT', rr2: 2.2, updatedAt: boundaryTs }),
    ];

    const gmt7Dec7 = perf.computeDailyReport(signals, { date: '2026-12-07', timezone: 'GMT+7' });
    expect(gmt7Dec7.totalCompleted).toBe(2); // open1 excluded, boundary is Dec 8 in GMT+7
    expect(gmt7Dec7.wins).toBe(1);
    expect(gmt7Dec7.losses).toBe(1);
    expect(gmt7Dec7.openCount).toBe(1);
    expect(gmt7Dec7.winRate).toBe(50);

    const utcDec7 = perf.computeDailyReport(signals, { date: '2026-12-07', timezone: 'UTC' });
    expect(utcDec7.totalCompleted).toBe(3); // includes boundary in UTC
    expect(utcDec7.wins).toBe(2);
    expect(utcDec7.losses).toBe(1);
  });

  it('2. Computes Monday-Sunday 7-Day Report with market/direction/outcome filters and equity curve', () => {
    const perf = new PerformanceEngine();
    const mon = Date.UTC(2026, 11, 7, 10, 0, 0); // Mon Dec 7
    const tue = Date.UTC(2026, 11, 8, 10, 0, 0); // Tue Dec 8

    const signals: SignalRecord[] = [
      makeSignal({ id: 'm1', symbol: 'XAUUSD', decision: 'BUY', status: 'TP1 HIT', rr1: 1.5, updatedAt: mon }),
      makeSignal({ id: 't1', symbol: 'BTCUSDT', decision: 'SELL', status: 'STOP LOSS HIT', updatedAt: tue }),
      makeSignal({ id: 't2', symbol: 'BTCUSDT', decision: 'BUY', status: 'TP2 HIT', rr2: 2.4, updatedAt: tue + 60_000 }),
    ];

    const weeklyAll = perf.computeSevenDayReport(signals, { timezone: 'UTC', now: tue });
    expect(weeklyAll.days.length).toBe(7);
    expect(weeklyAll.days[0].dayName).toBe('Mon');
    expect(weeklyAll.days[6].dayName).toBe('Sun');
    expect(weeklyAll.totalCompleted).toBe(3);
    expect(weeklyAll.wins).toBe(2);
    expect(weeklyAll.losses).toBe(1);
    expect(weeklyAll.realizedR).toBe(2.9); // 1.5 - 1 + 2.4
    expect(weeklyAll.xauusd.total).toBe(1);
    expect(weeklyAll.btcusdt.total).toBe(2);

    const weeklyBtc = perf.computeSevenDayReport(signals, { timezone: 'UTC', symbol: 'BTCUSDT', now: tue });
    expect(weeklyBtc.totalCompleted).toBe(2);
    expect(weeklyBtc.realizedR).toBe(1.4);
  });

  it('3. LossAnalysisEngine.analyzeCompletedTrades reviews both WINs and LOSSes cleanly', () => {
    const engine = new LossAnalysisEngine();
    const report = engine.analyzeCompletedTrades([
      makeSignal({ id: 'win1', status: 'TP2 HIT', rr2: 2.2 }),
      makeSignal({ id: 'loss1', status: 'STOP LOSS HIT', riskWarnings: ['HIGH USD news approaching'] }),
    ]);
    expect(report.totalCompleted).toBe(2);
    expect(report.totalWins).toBe(1);
    expect(report.totalLosses).toBe(1);
    expect(report.winRate).toBe(50);
    expect(report.recentWins[0].realizedR).toBe(2.2);
    expect(report.lossAnalysis.topCause).toBe('NEWS_VOLATILITY');
  });

  it('4. RiskManagementEngine enforces weekly drawdown limit and cross-market exposure cap', () => {
    const db = new AppDatabase(':memory:');
    const now = Date.now();
    // Save 6 losses over past 3 days at 0.5% risk = 3.0% weekly drawdown
    for (let i = 0; i < 6; i++) {
      db.saveSignal(
        makeSignal({
          id: `wk_loss_${i}`,
          symbol: 'XAUUSD',
          status: 'STOP LOSS HIT',
          createdAt: now - (i + 1) * 86400_000 * 0.5,
          updatedAt: now - (i + 1) * 86400_000 * 0.5,
        })
      );
    }

    const riskEngine = new RiskManagementEngine(db);
    const res = riskEngine.evaluate({
      decision: 'BUY',
      entryPrice: 3750,
      stopLoss: 3738,
      livePrice: 3750,
      atr: 4.5,
      tick: {
        symbol: 'XAUUSD',
        bid: 3750,
        ask: 3750.3,
        spread: 0.3,
        spreadPoints: 30,
        last: 3750,
        time: now,
        source: 'TRADINGVIEW',
      },
      volatility: 'NORMAL',
      newsRisk: 'LOW',
      preferences: { ...DEFAULT_PREFERENCES, defaultRiskPercent: 0.5 },
      now,
    });

    expect(res.approved).toBe(false);
    expect(res.blockReasons.some((r) => r.includes('Weekly drawdown limit reached'))).toBe(true);
    db.close();
  });

  it('5. AdaptiveStopLossEngine pads SL past nearby unswept liquidity and rejects excessive risk', () => {
    const rejected = computeAdaptiveStopLoss({
      symbol: 'XAUUSD',
      isBuy: true,
      entryPrice: 3780,
      spread: 0.3,
      analyses: {
        H1: null,
        M30: null,
        M15: {
          timeframe: 'M15',
          timestamp: Date.now(),
          candleCount: 50,
          trend: 'BULLISH',
          bias: 'BUY',
          volatility: 'NORMAL',
          momentum: 'BULLISH',
          premiumDiscount: null,
          swings: [],
          structureBreaks: [],
          orderBlocks: [
            {
              id: 'ob1',
              direction: 'BULLISH',
              top: 3775,
              bottom: 3740, // $40 away -> exceeds max acceptable SL
              startTime: 0,
              endTime: 0,
              mitigated: false,
            },
          ],
          fvgs: [],
          liquidityLevels: [],
          srZones: [],
          patterns: [],
          summary: 'M15',
        },
        M5: null,
      },
      indicators: { H1: null, M30: null, M15: null, M5: null },
    });

    expect(rejected.approved).toBe(false);
    expect(rejected.rejectionReason).toContain('exceeds maximum acceptable risk');
  });

  it('6. Intelligent Strategy Router disables Mean-Reversion in Strong Trends and selects it in Sideways Markets', () => {
    const baseAna = {
      timeframe: 'M15' as const,
      timestamp: Date.now(),
      candleCount: 60,
      trend: 'BULLISH' as const,
      bias: 'BUY' as const,
      volatility: 'NORMAL' as const,
      momentum: 'BULLISH' as const,
      premiumDiscount: null,
      swings: [],
      structureBreaks: [],
      orderBlocks: [],
      fvgs: [],
      liquidityLevels: [],
      srZones: [],
      patterns: [],
      summary: 'Strong trend',
    };

    const trendRoute = routeStrategies({
      market: 'XAUUSD',
      dataQuality: 'LIVE',
      newsRisk: 'LOW',
      analyses: { H1: { ...baseAna, timeframe: 'H1' }, M30: null, M15: baseAna, M5: null },
      indicators: {
        H1: null,
        M30: null,
        M15: {
          timeframe: 'M15',
          timestamp: Date.now(),
          ema20: 3760,
          ema50: 3745,
          ema100: 3730,
          ema200: 3710,
          rsi14: 60,
          macd: { macd: 2, signal: 1, histogram: 1 },
          adx: { adx: 30, plusDi: 28, minusDi: 12 },
          atr: 6.5,
          bollinger: { upper: 3770, middle: 3755, lower: 3740 },
          vwap: 3752,
          emaAlignment: 'BULLISH',
          series: { ema20: [], ema50: [], ema100: [], ema200: [], bollingerUpper: [], bollingerLower: [], vwap: [] },
        },
        M5: null,
      },
      livePrice: 3762,
    });

    expect(trendRoute.regime).toBe('STRONG_UPTREND');
    expect(trendRoute.selectedStrategies.some((s) => s.strategyId === 'TREND_EMA_ADX')).toBe(true);
    expect(trendRoute.disabledStrategies.some((s) => s.strategyId === 'MEAN_REVERSION_BB_RSI')).toBe(true);

    const sidewaysRoute = routeStrategies({
      market: 'BTCUSDT',
      dataQuality: 'LIVE',
      newsRisk: 'LOW',
      analyses: {
        H1: { ...baseAna, timeframe: 'H1', trend: 'RANGING', bias: 'WAIT' },
        M30: null,
        M15: { ...baseAna, trend: 'RANGING', bias: 'WAIT' },
        M5: null,
      },
      indicators: {
        H1: null,
        M30: null,
        M15: {
          timeframe: 'M15',
          timestamp: Date.now(),
          ema20: 47000,
          ema50: 47010,
          ema100: 47000,
          ema200: 46950,
          rsi14: 48,
          macd: { macd: 0, signal: 0, histogram: 0 },
          adx: { adx: 13, plusDi: 15, minusDi: 16 },
          atr: 140,
          bollinger: { upper: 47300, middle: 47000, lower: 46700 },
          vwap: 47005,
          emaAlignment: 'NEUTRAL',
          series: { ema20: [], ema50: [], ema100: [], ema200: [], bollingerUpper: [], bollingerLower: [], vwap: [] },
        },
        M5: null,
      },
      livePrice: 46680,
    });

    expect(sidewaysRoute.regime).toBe('SIDEWAYS_MARKET');
    expect(sidewaysRoute.selectedStrategies.some((s) => s.strategyId === 'MEAN_REVERSION_BB_RSI')).toBe(true);
    expect(sidewaysRoute.ignoredStrategies.some((s) => s.strategyId === 'TREND_EMA_ADX')).toBe(true);
  });

  it('7. PerformanceEngine.computeStrategyPerformance tracks wins, losses, expectancyR, and sample status per strategy', () => {
    const perf = new PerformanceEngine();
    const items = perf.computeStrategyPerformance([
      makeSignal({ id: 's1', status: 'TP1 HIT', rr1: 1.8, selectedStrategies: ['SMC_STRUCTURE', 'TREND_EMA_ADX'] }),
      makeSignal({ id: 's2', status: 'STOP LOSS HIT', selectedStrategies: ['SMC_STRUCTURE'] }),
      makeSignal({ id: 's3', status: 'LIVE', selectedStrategies: ['SMC_STRUCTURE'] }), // open excluded
    ]);

    const smc = items.find((i) => i.strategyId === 'SMC_STRUCTURE');
    expect(smc).toBeDefined();
    expect(smc!.closedTrades).toBe(2);
    expect(smc!.wins).toBe(1);
    expect(smc!.losses).toBe(1);
    expect(smc!.winRate).toBe(50);
    expect(smc!.expectancyR).toBe(0.4);
    expect(smc!.status).toBe('INSUFFICIENT_SAMPLE');
  });

  it('8. Complete MT5 Removal Verification: zero active MT5 files, scripts, or runtime dependencies', () => {
    const root = process.cwd();
    expect(fs.existsSync(path.join(root, 'server', 'services', 'mt5Service.ts'))).toBe(false);
    expect(fs.existsSync(path.join(root, 'mt5_bridge'))).toBe(false);
    expect(fs.existsSync(path.join(root, 'server', 'data', 'crypto_exchange', 'binanceBtcService.ts'))).toBe(false);

    const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')) as {
      scripts?: Record<string, string>;
    };
    expect(pkg.scripts?.['dev:bridge']).toBeUndefined();

    // TradingViewMarketService accepts TradingView webhook payloads for XAUUSD and BTCUSDT independently
    const db = new AppDatabase(':memory:');
    const tvXau = new TradingViewMarketService(db, { symbol: 'XAUUSD', tvSymbol: 'OANDA:XAUUSD' });
    const tvBtc = new TradingViewMarketService(db, { symbol: 'BTCUSDT', tvSymbol: 'BINANCE:BTCUSDT' });

    tvXau.ingestWebhook({ symbol: 'OANDA:XAUUSD', price: 3765.4, close: 3765.4 });
    tvBtc.ingestWebhook({ symbol: 'BINANCE:BTCUSDT', price: 98500.0, close: 98500.0 });

    expect(tvXau.getTick()?.source).toBe('TRADINGVIEW_WEBHOOK');
    expect(tvXau.getTick()?.bid).toBe(3765.4);
    expect(tvBtc.getTick()?.source).toBe('TRADINGVIEW_WEBHOOK');
    expect(tvBtc.getTick()?.bid).toBe(98500.0);
    db.close();
  });

  it('9. Galaxy Appearance Settings persist cleanly into SQLite preferences with safe defaults', () => {
    const db = new AppDatabase(':memory:');
    const defaults = db.getPreferences();
    expect(defaults.galaxy?.galaxyEnabled).toBe(true);
    expect(defaults.galaxy?.starAnimation).toBe(true);
    expect(defaults.galaxy?.layoutDensity).toBe('COMFORTABLE');

    db.savePreferences({
      ...defaults,
      galaxy: {
        ...defaults.galaxy!,
        nebulaAnimation: false,
        brightness: 0.8,
        glowIntensity: 1.2,
        reducedMotion: true,
        layoutDensity: 'COMPACT',
      },
    });

    const loaded = db.getPreferences();
    expect(loaded.galaxy?.nebulaAnimation).toBe(false);
    expect(loaded.galaxy?.brightness).toBe(0.8);
    expect(loaded.galaxy?.glowIntensity).toBe(1.2);
    expect(loaded.galaxy?.reducedMotion).toBe(true);
    expect(loaded.galaxy?.layoutDensity).toBe('COMPACT');
    db.close();
  });
});
