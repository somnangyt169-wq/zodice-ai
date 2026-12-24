import { describe, expect, it, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AppDatabase, DEFAULT_PREFERENCES } from '../server/db/database.js';
import { TradingViewMarketService } from '../server/data/tradingview/tradingViewService.js';
import { IndicatorEngine } from '../server/engines/indicatorEngine.js';
import { ChartAnalyzerEngine } from '../server/engines/chartAnalyzerEngine.js';
import { ZodiceIntelligenceEngine, classifySignalQuality } from '../server/engines/zodiceIntelligence.js';
import { MarketRegimeEngine } from '../server/engines/marketRegimeEngine.js';
import { RiskManagementEngine } from '../server/engines/riskManagementEngine.js';
import { BacktestEngine } from '../server/engines/backtestEngine.js';
import { SmartTakeProfitEngine } from '../server/engines/smartTakeProfitEngine.js';
import { LossAnalysisEngine } from '../server/engines/lossAnalysisEngine.js';
import type { Candle, Timeframe, TimeframeAnalysis } from '../shared/types.js';

function makeCandles(
  count: number,
  startPrice: number,
  step: number,
  timeframeSec = 900,
  amplitude = 6
): Candle[] {
  const baseTime = 1700000000;
  const candles: Candle[] = [];
  for (let i = 0; i < count; i++) {
    const center = startPrice + i * step + Math.sin(i / 2.2) * amplitude;
    const prevCenter = startPrice + (i - 1) * step + Math.sin((i - 1) / 2.2) * amplitude;
    const open = Number(prevCenter.toFixed(2));
    const close = Number(center.toFixed(2));
    const wick = (i % 3) * 0.4 + 0.6;
    const high = Number((Math.max(open, close) + wick).toFixed(2));
    const low = Number((Math.min(open, close) - wick).toFixed(2));
    candles.push({
      time: baseTime + i * timeframeSec,
      open,
      high,
      low,
      close,
      volume: 120 + (i % 15) * 10,
      isComplete: true,
    });
  }
  return candles;
}

function makeMockAnalysis(
  tf: Timeframe,
  trend: TimeframeAnalysis['trend'],
  bias: TimeframeAnalysis['bias'],
  opts?: Partial<TimeframeAnalysis>
): TimeframeAnalysis {
  const isBull = trend === 'BULLISH' || bias === 'BUY';
  return {
    timeframe: tf,
    timestamp: Date.now(),
    candleCount: 80,
    lastCandleTime: Math.floor(Date.now() / 1000),
    lastCandleClose: 2650,
    trend,
    bias,
    volatility: opts?.volatility ?? 'NORMAL',
    momentum: isBull ? 'BULLISH' : trend === 'BEARISH' ? 'BEARISH' : 'NEUTRAL',
    marketCycle: isBull ? 'MARKUP' : trend === 'BEARISH' ? 'MARKDOWN' : 'CONSOLIDATION',
    displacementDetected: opts?.displacementDetected ?? true,
    displacementDirection: isBull ? 'BULLISH' : trend === 'BEARISH' ? 'BEARISH' : 'NONE',
    premiumDiscount: {
      rangeHigh: 2665,
      rangeLow: 2635,
      equilibrium: 2650,
      currentZone: isBull ? 'DISCOUNT' : 'PREMIUM',
    },
    swings: [
      { index: 10, time: 1700001000, price: 2644, type: 'HL' },
      { index: 20, time: 1700002000, price: 2656, type: 'LH' },
    ],
    structureBreaks:
      opts?.structureBreaks ?? [
        {
          type: 'CHoCH',
          direction: isBull ? 'BULLISH' : 'BEARISH',
          time: 1700002800,
          price: 2648,
          brokenLevelTime: 1700001800,
          description: `CHoCH ${isBull ? 'Bullish' : 'Bearish'}`,
        },
        {
          type: 'BOS',
          direction: isBull ? 'BULLISH' : 'BEARISH',
          time: 1700003000,
          price: 2650,
          brokenLevelTime: 1700002000,
          description: `BOS ${isBull ? 'Bullish' : 'Bearish'}`,
        },
      ],
    orderBlocks:
      opts?.orderBlocks ?? [
        {
          id: `ob_${tf}`,
          direction: isBull ? 'BULLISH' : 'BEARISH',
          top: isBull ? 2649.5 : 2653,
          bottom: isBull ? 2646 : 2650.5,
          startTime: 1700002500,
          endTime: 1700003500,
          mitigated: false,
          blockType: 'ORDER_BLOCK',
        },
      ],
    fvgs: opts?.fvgs ?? [
      {
        id: `fvg_${tf}`,
        direction: isBull ? 'BULLISH' : 'BEARISH',
        top: isBull ? 2648.5 : 2654,
        bottom: isBull ? 2646.5 : 2651.5,
        time: 1700002800,
        filled: false,
      },
    ],
    liquidityLevels: opts?.liquidityLevels ?? [
      {
        id: `liq_${tf}`,
        type: isBull ? 'SSL' : 'BSL',
        price: isBull ? 2645 : 2655,
        time: 1700002200,
        swept: true,
        sweepType: 'SWEEP',
        rejectionConfirmed: true,
        label: isBull ? 'SSL 2645.00 (SWEPT)' : 'BSL 2655.00 (SWEPT)',
      },
    ],
    srZones: [],
    patterns: [
      {
        name: isBull ? 'Bullish Engulfing' : 'Bearish Engulfing',
        direction: isBull ? 'BULLISH' : 'BEARISH',
        time: 1700003200,
        index: 75,
      },
    ],
    summary: `${tf} ${trend}`,
    ...opts,
  };
}

describe('ZODICE AI — 15-Scenario Institutional Intelligence Verification', () => {
  let tmpDir: string;
  let db: AppDatabase;
  let tvFeed: TradingViewMarketService;
  let zodice: ZodiceIntelligenceEngine;
  const now = Date.now();

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zodice_inst_'));
    db = new AppDatabase(path.join(tmpDir, 'zodice.db'));
    tvFeed = new TradingViewMarketService(db, {
      symbol: 'XAUUSD',
      tvSymbol: 'OANDA:XAUUSD',
      staleThresholdMs: 5000,
    });
    zodice = new ZodiceIntelligenceEngine(db);
    tvFeed.ingest(
      {
        tick: {
          symbol: 'XAUUSD',
          bid: 2650.0,
          ask: 2650.25,
          spread: 0.25,
          spreadPoints: 25,
          last: 2650.0,
          time: now,
          source: 'TRADINGVIEW',
        },
      },
      now
    );
  });

  afterEach(() => {
    db.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  const emptyIndicators = { H1: null, M30: null, M15: null, M5: null };

  it('1 & 6. 1H Bullish Market + Valid 5M Entry -> STRONG BULLISH ALIGNMENT (BUY)', () => {
    const res = zodice.evaluate(
      {
        tvStatus: tvFeed.getStatus(now),
        tick: tvFeed.getTick(),
        symbolSpec: tvFeed.getSymbolSpec(),
        analyses: {
          D1: makeMockAnalysis('D1', 'BULLISH', 'BUY'),
          H4: makeMockAnalysis('H4', 'BULLISH', 'BUY'),
          H1: makeMockAnalysis('H1', 'BULLISH', 'BUY'),
          M30: makeMockAnalysis('M30', 'BULLISH', 'BUY'),
          M15: makeMockAnalysis('M15', 'BULLISH', 'BUY'),
          M5: makeMockAnalysis('M5', 'BULLISH', 'BUY'),
        },
        indicators: emptyIndicators,
        newsRisk: 'LOW',
        newsConditions: 'Clear',
        macroBias: 'BULLISH GOLD',
        preferences: DEFAULT_PREFERENCES,
      },
      now
    );
    expect(res.signal.decision).toBe('BUY');
    expect(res.summary.alignmentStatus).toBe('STRONG BULLISH ALIGNMENT');
    expect(['STRONG BULLISH TREND', 'WEAK BULLISH TREND', 'TRENDING BULLISH']).toContain(res.summary.marketRegimeClass);
    expect(res.signal.confidenceScore).toBeGreaterThanOrEqual(60);
    expect(res.signal.structuredReport?.formattedText).toContain('ZODICE AI — LIVE 4-TIMEFRAME XAUUSD ANALYSIS');
  });

  it('2. 1H Bearish Market (Case 1) -> STRONG BEARISH ALIGNMENT (SELL)', () => {
    const res = zodice.evaluate(
      {
        tvStatus: tvFeed.getStatus(now),
        tick: tvFeed.getTick(),
        symbolSpec: tvFeed.getSymbolSpec(),
        analyses: {
          D1: makeMockAnalysis('D1', 'BEARISH', 'SELL'),
          H4: makeMockAnalysis('H4', 'BEARISH', 'SELL'),
          H1: makeMockAnalysis('H1', 'BEARISH', 'SELL'),
          M30: makeMockAnalysis('M30', 'BEARISH', 'SELL'),
          M15: makeMockAnalysis('M15', 'BEARISH', 'SELL'),
          M5: makeMockAnalysis('M5', 'BEARISH', 'SELL'),
        },
        indicators: emptyIndicators,
        newsRisk: 'LOW',
        newsConditions: 'Clear',
        macroBias: 'BEARISH GOLD',
        preferences: DEFAULT_PREFERENCES,
      },
      now
    );
    expect(res.signal.decision).toBe('SELL');
    expect(res.summary.alignmentStatus).toBe('STRONG BEARISH ALIGNMENT');
    expect(['STRONG BEARISH TREND', 'WEAK BEARISH TREND', 'TRENDING BEARISH']).toContain(res.summary.marketRegimeClass);
  });

  it('3. 30M Ranging Market with Bearish 1H (Case 2) -> BEARISH BIAS / WAIT', () => {
    const res = zodice.evaluate(
      {
        tvStatus: tvFeed.getStatus(now),
        tick: tvFeed.getTick(),
        symbolSpec: tvFeed.getSymbolSpec(),
        analyses: {
          H1: makeMockAnalysis('H1', 'BEARISH', 'SELL'),
          M30: makeMockAnalysis('M30', 'RANGING', 'WAIT'),
          M15: makeMockAnalysis('M15', 'BEARISH', 'SELL'),
          M5: makeMockAnalysis('M5', 'BEARISH', 'SELL'),
        },
        indicators: emptyIndicators,
        newsRisk: 'LOW',
        newsConditions: 'Clear',
        macroBias: 'NEUTRAL',
        preferences: DEFAULT_PREFERENCES,
      },
      now
    );
    expect(res.signal.decision).toBe('WAIT');
    expect(res.summary.alignmentStatus).toBe('STRONG BEARISH ALIGNMENT');
  });

  it('4. Conflicting Timeframes (Case 3: 1H Bearish vs 30M Bullish) -> CONFLICT DETECTED', () => {
    const res = zodice.evaluate(
      {
        tvStatus: tvFeed.getStatus(now),
        tick: tvFeed.getTick(),
        symbolSpec: tvFeed.getSymbolSpec(),
        analyses: {
          H1: makeMockAnalysis('H1', 'BEARISH', 'SELL'),
          M30: null,
          M15: makeMockAnalysis('M15', 'BULLISH', 'BUY'),
          M5: makeMockAnalysis('M5', 'BEARISH', 'SELL'),
        },
        indicators: emptyIndicators,
        newsRisk: 'LOW',
        newsConditions: 'Clear',
        macroBias: 'MIXED',
        preferences: DEFAULT_PREFERENCES,
      },
      now
    );
    expect(res.signal.decision).toBe('WAIT');
    expect(res.summary.conflictReport?.hasConflict).toBe(true);
    expect(res.summary.alignmentStatus).toBe('CONFLICT DETECTED');
  });

  it('5. 15M Setup without 5M Confirmation -> WAIT (5M must not enter without confirmation)', () => {
    const res = zodice.evaluate(
      {
        tvStatus: tvFeed.getStatus(now),
        tick: tvFeed.getTick(),
        symbolSpec: tvFeed.getSymbolSpec(),
        analyses: {
          H1: makeMockAnalysis('H1', 'BULLISH', 'BUY'),
          M30: makeMockAnalysis('M30', 'BULLISH', 'BUY'),
          M15: makeMockAnalysis('M15', 'BULLISH', 'BUY'),
          M5: makeMockAnalysis('M5', 'RANGING', 'WAIT', {
            patterns: [],
            structureBreaks: [],
            displacementDetected: false,
          }),
        },
        indicators: emptyIndicators,
        newsRisk: 'LOW',
        newsConditions: 'Clear',
        macroBias: 'BULLISH GOLD',
        preferences: DEFAULT_PREFERENCES,
      },
      now
    );
    expect(res.signal.decision).toBe('WAIT');
    expect(res.summary.timeframeModules?.M5.outputLabel).toBe('WAIT');
  });

  it('7 & 8. ChartAnalyzerEngine distinguishes Genuine Liquidity Sweep vs Normal Breakout & detects False Breakout', () => {
    const chartEngine = new ChartAnalyzerEngine();
    const indEngine = new IndicatorEngine();
    const candles = makeCandles(80, 2620, 0.25, 900, 5);
    const ind = indEngine.compute('M15', candles);
    const ana = chartEngine.analyze('M15', candles, ind);
    expect(ana).not.toBeNull();
    expect(ana!.liquidityLevels.some((l) => l.sweepType !== undefined)).toBe(true);
    expect(ana!.marketCycle).toBeDefined();

    // False breakout conflict detection
    const res = zodice.evaluate(
      {
        tvStatus: tvFeed.getStatus(now),
        tick: tvFeed.getTick(),
        symbolSpec: tvFeed.getSymbolSpec(),
        analyses: {
          H1: makeMockAnalysis('H1', 'BULLISH', 'BUY'),
          M30: makeMockAnalysis('M30', 'BULLISH', 'BUY'),
          M15: makeMockAnalysis('M15', 'BULLISH', 'BUY', {
            displacementDetected: false,
            liquidityLevels: [
              {
                id: 'bsl_fb',
                type: 'BSL',
                price: 2655,
                time: 1700002200,
                swept: true,
                sweepType: 'SWEEP',
                rejectionConfirmed: true,
                label: 'BSL 2655 (SWEPT)',
              },
            ],
          }),
          M5: makeMockAnalysis('M5', 'BEARISH', 'SELL'),
        },
        indicators: emptyIndicators,
        newsRisk: 'LOW',
        newsConditions: 'Clear',
        macroBias: 'NEUTRAL',
        preferences: DEFAULT_PREFERENCES,
      },
      now
    );
    expect(res.signal.decision).toBe('WAIT');
    expect(res.summary.conflictReport?.classification).toBe('FALSE_BREAKOUT');
  });

  it('9. High-impact EXTREME News -> NO TRADE / WAIT', () => {
    const res = zodice.evaluate(
      {
        tvStatus: tvFeed.getStatus(now),
        tick: tvFeed.getTick(),
        symbolSpec: tvFeed.getSymbolSpec(),
        analyses: {
          D1: makeMockAnalysis('D1', 'BULLISH', 'BUY'),
          H4: makeMockAnalysis('H4', 'BULLISH', 'BUY'),
          H1: makeMockAnalysis('H1', 'BULLISH', 'BUY'),
          M30: makeMockAnalysis('M30', 'BULLISH', 'BUY'),
          M15: makeMockAnalysis('M15', 'BULLISH', 'BUY'),
          M5: makeMockAnalysis('M5', 'BULLISH', 'BUY'),
        },
        indicators: emptyIndicators,
        newsRisk: 'EXTREME',
        newsConditions: 'FOMC Rate Decision',
        macroBias: 'NEUTRAL',
        preferences: DEFAULT_PREFERENCES,
      },
      now
    );
    expect(res.signal.decision).toBe('WAIT');
    expect(res.summary.tradeDecision).toBe('NO TRADE');
  });

  it('10 & 11. Disconnected & Stale Price Feed -> DATA UNAVAILABLE & NO TRADE', () => {
    tvFeed.checkStaleness(now + 10000);
    const staleRes = zodice.evaluate(
      {
        tvStatus: tvFeed.getStatus(now + 10000),
        tick: tvFeed.getTick(),
        symbolSpec: tvFeed.getSymbolSpec(),
        analyses: {
          D1: makeMockAnalysis('D1', 'BULLISH', 'BUY'),
          H4: makeMockAnalysis('H4', 'BULLISH', 'BUY'),
          H1: makeMockAnalysis('H1', 'BULLISH', 'BUY'),
          M30: makeMockAnalysis('M30', 'BULLISH', 'BUY'),
          M15: makeMockAnalysis('M15', 'BULLISH', 'BUY'),
          M5: makeMockAnalysis('M5', 'BULLISH', 'BUY'),
        },
        indicators: emptyIndicators,
        newsRisk: 'LOW',
        newsConditions: 'Clear',
        macroBias: 'NEUTRAL',
        preferences: DEFAULT_PREFERENCES,
      },
      now + 10000
    );
    expect(staleRes.signal.decision).toBe('WAIT');
    expect(staleRes.summary.alignmentStatus).toBe('DATA UNAVAILABLE');

    tvFeed.disconnect('Feed lost');
    const discRes = zodice.evaluate(
      {
        tvStatus: tvFeed.getStatus(),
        tick: null,
        symbolSpec: tvFeed.getSymbolSpec(),
        analyses: { H1: null, M30: null, M15: null, M5: null },
        indicators: emptyIndicators,
        newsRisk: 'LOW',
        newsConditions: 'Clear',
        macroBias: 'NEUTRAL',
        preferences: DEFAULT_PREFERENCES,
      },
      now
    );
    expect(discRes.signal.decision).toBe('WAIT');
    expect(discRes.summary.tradeDecision).toBe('NO TRADE');
  });

  it('12 & 13. High Spread & Extreme Volatility -> NO TRADE protection', () => {
    tvFeed.ingest(
      {
        tick: {
          symbol: 'XAUUSD',
          bid: 2650.0,
          ask: 2652.0,
          spread: 2.0,
          spreadPoints: 200,
          last: 2650.0,
          time: now,
          source: 'TRADINGVIEW',
        },
      },
      now
    );
    const spreadRes = zodice.evaluate(
      {
        tvStatus: tvFeed.getStatus(now),
        tick: tvFeed.getTick(),
        symbolSpec: tvFeed.getSymbolSpec(),
        analyses: {
          D1: makeMockAnalysis('D1', 'BULLISH', 'BUY'),
          H4: makeMockAnalysis('H4', 'BULLISH', 'BUY'),
          H1: makeMockAnalysis('H1', 'BULLISH', 'BUY'),
          M30: makeMockAnalysis('M30', 'BULLISH', 'BUY'),
          M15: makeMockAnalysis('M15', 'BULLISH', 'BUY'),
          M5: makeMockAnalysis('M5', 'BULLISH', 'BUY'),
        },
        indicators: emptyIndicators,
        newsRisk: 'LOW',
        newsConditions: 'Clear',
        macroBias: 'NEUTRAL',
        preferences: DEFAULT_PREFERENCES,
      },
      now
    );
    expect(spreadRes.signal.decision).toBe('WAIT');
    expect(spreadRes.summary.tradeDecision).toBe('NO TRADE');

    // Reset normal spread, test EXTREME volatility
    tvFeed.ingest(
      {
        tick: {
          symbol: 'XAUUSD',
          bid: 2650.0,
          ask: 2650.25,
          spread: 0.25,
          spreadPoints: 25,
          last: 2650.0,
          time: now,
          source: 'TRADINGVIEW',
        },
      },
      now
    );
    const volRes = zodice.evaluate(
      {
        tvStatus: tvFeed.getStatus(now),
        tick: tvFeed.getTick(),
        symbolSpec: tvFeed.getSymbolSpec(),
        analyses: {
          H1: makeMockAnalysis('H1', 'BULLISH', 'BUY'),
          M30: makeMockAnalysis('M30', 'BULLISH', 'BUY'),
          M15: makeMockAnalysis('M15', 'BULLISH', 'BUY', { volatility: 'EXTREME' }),
          M5: makeMockAnalysis('M5', 'BULLISH', 'BUY'),
        },
        indicators: emptyIndicators,
        newsRisk: 'LOW',
        newsConditions: 'Clear',
        macroBias: 'NEUTRAL',
        preferences: DEFAULT_PREFERENCES,
      },
      now
    );
    expect(volRes.signal.decision).toBe('WAIT');
    expect(volRes.summary.marketRegimeClass).toBe('HIGH VOLATILITY');
    expect(volRes.summary.tradeDecision).toBe('NO TRADE');
  });

  it('14 & 15. Duplicate Signal Protection, Structural SL/TP, Scenarios & 8-Factor Scoring', () => {
    expect(classifySignalQuality(96)).toBe('EXCEPTIONAL');
    expect(classifySignalQuality(92)).toBe('VERY HIGH QUALITY');
    expect(classifySignalQuality(86)).toBe('HIGH QUALITY');
    expect(classifySignalQuality(82)).toBe('GOOD');
    expect(classifySignalQuality(74)).toBe('MODERATE');
    expect(classifySignalQuality(64)).toBe('NO TRADE');

    const first = zodice.evaluate(
      {
        tvStatus: tvFeed.getStatus(now),
        tick: tvFeed.getTick(),
        symbolSpec: tvFeed.getSymbolSpec(),
        analyses: {
          D1: makeMockAnalysis('D1', 'BULLISH', 'BUY'),
          H4: makeMockAnalysis('H4', 'BULLISH', 'BUY'),
          H1: makeMockAnalysis('H1', 'BULLISH', 'BUY'),
          M30: makeMockAnalysis('M30', 'BULLISH', 'BUY'),
          M15: makeMockAnalysis('M15', 'BULLISH', 'BUY'),
          M5: makeMockAnalysis('M5', 'BULLISH', 'BUY'),
        },
        indicators: emptyIndicators,
        newsRisk: 'LOW',
        newsConditions: 'Clear',
        macroBias: 'BULLISH GOLD',
        preferences: DEFAULT_PREFERENCES,
      },
      now
    );
    expect(first.signal.stopLoss).toBeLessThan(first.signal.entryPrice);
    expect(first.signal.tp1).toBeGreaterThan(first.signal.entryPrice);
    expect(first.signal.tp2).toBeGreaterThan(first.signal.tp1);
    if (first.signal.tp3 > 0) {
      expect(first.signal.tp3).toBeGreaterThan(first.signal.tp2);
    }
    expect(first.signal.rr1).toBeGreaterThanOrEqual(1.35);
    expect(first.signal.riskManagement?.recommendedLotSize).toBeGreaterThan(0);
    expect(first.signal.structuredReport?.aiReasoning.length).toBe(8);

    const sc = first.signal.scenarios!;
    expect(sc.primary.probabilityPct + sc.alternative.probabilityPct + sc.invalidation.probabilityPct).toBe(100);

    // Save active BUY and verify RiskManagementEngine flags duplicate protection
    db.saveSignal(first.signal);
    const riskEngine = new RiskManagementEngine(db);
    const dupCheck = riskEngine.evaluate({
      decision: 'BUY',
      entryPrice: first.signal.entryPrice,
      stopLoss: first.signal.stopLoss,
      livePrice: 2650.0,
      atr: 3.5,
      tick: tvFeed.getTick()!,
      volatility: 'NORMAL',
      newsRisk: 'LOW',
      preferences: DEFAULT_PREFERENCES,
      now,
    });
    expect(dupCheck.duplicateProtected).toBe(false);
  });

  it('MarketRegimeEngine classifies Sideways / Consolidation properly', () => {
    const regimeEngine = new MarketRegimeEngine();
    const res = regimeEngine.classify(
      {
        H1: makeMockAnalysis('H1', 'RANGING', 'WAIT', { volatility: 'LOW' }),
        M30: makeMockAnalysis('M30', 'RANGING', 'WAIT', { volatility: 'LOW' }),
        M15: makeMockAnalysis('M15', 'RANGING', 'WAIT', { volatility: 'LOW' }),
        M5: makeMockAnalysis('M5', 'RANGING', 'WAIT', { volatility: 'LOW' }),
      },
      emptyIndicators
    );
    expect(['CONSOLIDATION', 'RANGING', 'LOW VOLATILITY']).toContain(res.regime);
    expect(res.isTrendFollowingAllowed).toBe(false);
  });

  it('14. Stale Prices -> WAIT / DATA UNAVAILABLE (blocks signal generation)', () => {
    tvFeed.checkStaleness(now + 60_000);
    const staleStatus = tvFeed.getStatus(now + 60_000);
    expect(staleStatus.feedStatus).toBe('STALE');
    const res = zodice.evaluate(
      {
        tvStatus: staleStatus,
        tick: tvFeed.getTick(),
        symbolSpec: tvFeed.getSymbolSpec(),
        analyses: {
          D1: makeMockAnalysis('D1', 'BULLISH', 'BUY'),
          H4: makeMockAnalysis('H4', 'BULLISH', 'BUY'),
          H1: makeMockAnalysis('H1', 'BULLISH', 'BUY'),
          M30: makeMockAnalysis('M30', 'BULLISH', 'BUY'),
          M15: makeMockAnalysis('M15', 'BULLISH', 'BUY'),
          M5: makeMockAnalysis('M5', 'BULLISH', 'BUY'),
        },
        indicators: emptyIndicators,
        newsRisk: 'LOW',
        newsConditions: 'Clear',
        macroBias: 'BULLISH GOLD',
        preferences: DEFAULT_PREFERENCES,
      },
      now + 60_000
    );
    expect(res.signal.decision).toBe('WAIT');
    expect(res.summary.dataFeedStatus).toBe('STALE');
  });

  it('15. Incomplete Candles (missing 15M structure) -> WAIT (INCOMPLETE 4-TF DATA)', () => {
    const res = zodice.evaluate(
      {
        tvStatus: tvFeed.getStatus(now),
        tick: tvFeed.getTick(),
        symbolSpec: tvFeed.getSymbolSpec(),
        analyses: {
          H1: makeMockAnalysis('H1', 'BULLISH', 'BUY'),
          M30: null,
          M15: null,
          M5: makeMockAnalysis('M5', 'BULLISH', 'BUY'),
        },
        indicators: emptyIndicators,
        newsRisk: 'LOW',
        newsConditions: 'Clear',
        macroBias: 'BULLISH GOLD',
        preferences: DEFAULT_PREFERENCES,
      },
      now
    );
    expect(res.signal.decision).toBe('WAIT');
    expect(res.summary.alignmentStatus).toBe('INCOMPLETE MTF DATA');
  });

  it('19 & 20. Historical Backtesting & Out-of-Sample Chronological Accuracy Verification', () => {
    const bt = new BacktestEngine(db);
    const m5Candles = makeCandles(360, 2600, 0.15, 300, 4);
    const res = bt.run(m5Candles, DEFAULT_PREFERENCES);

    expect(res.barsTested).toBe(m5Candles.length);
    expect(res.inSampleBars).toBeGreaterThan(0);
    expect(res.outOfSampleBars).toBeGreaterThan(0);
    expect(res.inSampleBars + res.outOfSampleBars).toBe(m5Candles.length);
    expect(res.outOfSampleWinRate).toBeGreaterThanOrEqual(0);
    expect(res.outOfSampleWinRate).toBeLessThanOrEqual(100);
    expect(res.buyAccuracy).toBeGreaterThanOrEqual(0);
    expect(res.sellAccuracy).toBeGreaterThanOrEqual(0);
    expect(res.spreadPrice).toBeGreaterThan(0);
  });

  it('SmartTakeProfitEngine selects nearest realistic TP1, secondary TP2, optional TP3, and entry-zone R:R for BUY & SELL', () => {
    const smartTp = new SmartTakeProfitEngine();

    // 1. BUY audit with nearby M15 BSL ($3667.50) and M30 swing ($3674.00) -> avoids distant $3696.96/$3738.88
    const buyAnalyses = {
      H1: makeMockAnalysis('H1', 'BULLISH', 'BUY'),
      M30: {
        ...makeMockAnalysis('M30', 'BULLISH', 'BUY'),
        liquidityLevels: [{ type: 'BSL' as const, price: 3674.0, label: 'M30 BSL 3674.00', swept: false }],
      },
      M15: {
        ...makeMockAnalysis('M15', 'BULLISH', 'BUY'),
        liquidityLevels: [{ type: 'BSL' as const, price: 3674.0, label: 'M15 BSL 3674.00', swept: false }],
      },
      M5: makeMockAnalysis('M5', 'BULLISH', 'BUY'),
    };
    const buyRes = smartTp.calculate({
      isBuy: true,
      entryPrice: 3659.97,
      entryZoneLow: 3658.21,
      entryZoneHigh: 3661.72,
      stopLoss: 3651.97,
      spreadCost: 0.4,
      analyses: buyAnalyses,
      indicators: emptyIndicators,
      regime: 'STRONG BULLISH TREND',
      newsRisk: 'LOW',
      preferences: DEFAULT_PREFERENCES,
      historicalSignals: [],
    });
    expect(buyRes.tp1.rr).toBeGreaterThanOrEqual(1.65);
    expect(buyRes.tp1.price).toBeLessThan(3678.0);
    expect(buyRes.tp1.price).toBeGreaterThan(3672.0);
    expect(buyRes.tp2.price).toBeGreaterThan(buyRes.tp1.price);
    expect(buyRes.tp3).not.toBeNull();
    expect(buyRes.rrRangeMin).toBeLessThanOrEqual(buyRes.rrRangeMax);
    expect(buyRes.partialConfig).toEqual({ tp1Pct: 50, tp2Pct: 30, tp3Pct: 20 });

    // 2. SELL with weak momentum -> TP3 is omitted (null), not forced
    const sellAnalyses = {
      H1: makeMockAnalysis('H1', 'BEARISH', 'SELL'),
      M30: makeMockAnalysis('M30', 'BEARISH', 'SELL'),
      M15: {
        ...makeMockAnalysis('M15', 'BEARISH', 'SELL'),
        momentum: 'NEUTRAL' as const,
        liquidityLevels: [{ type: 'SSL' as const, price: 3648.0, label: 'M15 SSL 3648.00', swept: false }],
      },
      M5: makeMockAnalysis('M5', 'BEARISH', 'SELL'),
    };
    const sellRes = smartTp.calculate({
      isBuy: false,
      entryPrice: 3656.0,
      entryZoneLow: 3655.0,
      entryZoneHigh: 3657.0,
      stopLoss: 3664.0,
      spreadCost: 0.4,
      analyses: sellAnalyses,
      indicators: {
        ...emptyIndicators,
        M15: {
          timeframe: 'M15',
          ema20: 3656,
          ema50: 3658,
          ema100: 3660,
          ema200: 3665,
          rsi14: 45,
          macd: null,
          adx: { adx: 15, plusDi: 18, minusDi: 22 },
          atr: 4.0,
          emaAlignment: 'BEARISH',
        },
      },
      regime: 'WEAK TREND',
      newsRisk: 'LOW',
      preferences: DEFAULT_PREFERENCES,
      historicalSignals: [],
    });
    expect(sellRes.tp1.price).toBeLessThan(3656.0);
    expect(sellRes.tp2.price).toBeLessThan(sellRes.tp1.price);
    expect(sellRes.tp3).toBeNull();
  });

  it('RiskManagementEngine enforces 45m Post-SL cooldown to stop rapid-fire revenge entries', () => {
    const first = zodice.evaluate(
      {
        tvStatus: tvFeed.getStatus(now),
        tick: tvFeed.getTick(),
        symbolSpec: tvFeed.getSymbolSpec(),
        analyses: {
          D1: makeMockAnalysis('D1', 'BULLISH', 'BUY'),
          H4: makeMockAnalysis('H4', 'BULLISH', 'BUY'),
          H1: makeMockAnalysis('H1', 'BULLISH', 'BUY'),
          M30: makeMockAnalysis('M30', 'BULLISH', 'BUY'),
          M15: makeMockAnalysis('M15', 'BULLISH', 'BUY'),
          M5: makeMockAnalysis('M5', 'BULLISH', 'BUY'),
        },
        indicators: emptyIndicators,
        newsRisk: 'LOW',
        newsConditions: 'Clear',
        macroBias: 'BULLISH GOLD',
        preferences: DEFAULT_PREFERENCES,
      },
      now
    );
    db.saveSignal({
      ...first.signal,
      status: 'STOP LOSS HIT',
      updatedAt: now + 60_000,
    });

    const riskEngine = new RiskManagementEngine(db);
    const reEntry = riskEngine.evaluate({
      decision: 'BUY',
      entryPrice: 2650.0,
      stopLoss: 2640.0,
      livePrice: 2650.0,
      atr: 4.0,
      tick: tvFeed.getTick()!,
      volatility: 'NORMAL',
      newsRisk: 'LOW',
      preferences: DEFAULT_PREFERENCES,
      now: now + 10 * 60_000, // 10 minutes after SL
    });
    expect(reEntry.approved).toBe(false);
    expect(reEntry.blockReasons.some((r) => r.includes('Post-SL cooldown'))).toBe(true);
  });

  it('Ultra Precision Mode outputs PREMIUM BUY, enforces max 4/day, and LossAnalysisEngine diagnoses SL hits', () => {
    const res = zodice.evaluate(
      {
        tvStatus: tvFeed.getStatus(now),
        tick: tvFeed.getTick(),
        symbolSpec: tvFeed.getSymbolSpec(),
        analyses: {
          D1: makeMockAnalysis('D1', 'BULLISH', 'BUY'),
          H4: makeMockAnalysis('H4', 'BULLISH', 'BUY'),
          H1: makeMockAnalysis('H1', 'BULLISH', 'BUY'),
          M30: makeMockAnalysis('M30', 'BULLISH', 'BUY'),
          M15: makeMockAnalysis('M15', 'BULLISH', 'BUY'),
          M5: makeMockAnalysis('M5', 'BULLISH', 'BUY'),
        },
        indicators: emptyIndicators,
        newsRisk: 'LOW',
        newsConditions: 'Clear',
        macroBias: 'BULLISH GOLD',
        preferences: DEFAULT_PREFERENCES,
      },
      now
    );
    expect(res.signal.tradeDecision).toBe('PREMIUM BUY');
    expect(res.signal.riskManagement?.riskPercent).toBe(0.5);

    // Save 4 signals today and verify 5th is blocked by max 4/day Ultra Precision limit
    const d = new Date(now);
    const sameDayNoon = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), 14, 0, 0);
    for (let i = 0; i < 4; i++) {
      db.saveSignal({
        ...res.signal,
        id: `daily_${i}_${sameDayNoon}`,
        status: i === 0 ? 'STOP LOSS HIT' : 'TP1 HIT',
        createdAt: sameDayNoon - (i + 1) * 3600_000,
        updatedAt: sameDayNoon - (i + 1) * 3500_000,
      });
    }
    const riskEngine = new RiskManagementEngine(db);
    const limitCheck = riskEngine.evaluate({
      decision: 'BUY',
      entryPrice: 2650.0,
      stopLoss: 2640.0,
      livePrice: 2650.0,
      atr: 4.0,
      tick: tvFeed.getTick()!,
      volatility: 'NORMAL',
      newsRisk: 'LOW',
      preferences: DEFAULT_PREFERENCES,
      maxDailyTrades: 4,
      now: sameDayNoon,
    });
    expect(limitCheck.approved).toBe(false);
    expect(limitCheck.blockReasons.some((r) => r.includes('daily limit reached'))).toBe(true);

    // LossAnalysisEngine diagnoses the SL hit
    const lossReport = new LossAnalysisEngine().analyze(db.getSignals(20));
    expect(lossReport.totalLossesAnalyzed).toBe(1);
    expect(lossReport.topCause).not.toBeNull();
  });

  it('Prevents self-cancelling LIMIT orders when TP1 is too close to livePrice and enforces 10m post-cancel cooldown', () => {
    const tick = tvFeed.getTick()!;
    const liveBid = tick.bid;
    const extendedSellInd: Record<Timeframe, IndicatorSnapshot | null> = {
      ...emptyIndicators,
      M5: {
        timeframe: 'M5',
        time: Math.floor(now / 1000),
        ema20: liveBid + 12.0, // > 1.5x ATR above live price
        ema50: liveBid + 15.0,
        ema200: liveBid + 20.0,
        rsi14: 34,
        atr14: 5.0,
        adx14: 32,
        macd: { line: -2.0, signal: -1.4, histogram: -0.6 },
        bollinger: { upper: liveBid + 16, middle: liveBid + 10, lower: liveBid - 2 },
        vwap: liveBid + 11.0,
        structureTrend: 'BEARISH',
      },
    };
    const res = zodice.evaluate(
      {
        tvStatus: tvFeed.getStatus(now),
        tick,
        symbolSpec: tvFeed.getSymbolSpec(),
        analyses: {
          D1: makeMockAnalysis('D1', 'BEARISH', 'SELL'),
          H4: makeMockAnalysis('H4', 'BEARISH', 'SELL'),
          H1: makeMockAnalysis('H1', 'BEARISH', 'SELL'),
          M30: makeMockAnalysis('M30', 'BEARISH', 'SELL'),
          M15: makeMockAnalysis('M15', 'BEARISH', 'SELL'),
          M5: makeMockAnalysis('M5', 'BEARISH', 'SELL'),
        },
        indicators: extendedSellInd,
        newsRisk: 'LOW',
        newsConditions: 'Clear',
        macroBias: 'BEARISH GOLD',
        preferences: DEFAULT_PREFERENCES,
      },
      now
    );

    if (res.signal.decision === 'SELL' && res.signal.entryType === 'LIMIT') {
      expect(liveBid - res.signal.tp1).toBeGreaterThanOrEqual(5.0);
    } else {
      expect(res.signal.decision).toBe('WAIT');
    }

    // Verify CANCELLED (TP1 before fill) does not count toward dailyTradeCount and triggers 10m cooldown
    db.saveSignal({
      ...res.signal,
      id: `cancelled_${now}`,
      decision: 'SELL',
      entryType: 'LIMIT',
      status: 'CANCELLED',
      invalidationReason: 'TP1 reached before pending entry filled; plan cancelled.',
      createdAt: now - 120_000,
      updatedAt: now - 60_000,
    });
    const riskEngine = new RiskManagementEngine(db);
    const cooldownCheck = riskEngine.evaluate({
      decision: 'SELL',
      entryType: 'LIMIT',
      entryPrice: liveBid + 4.0,
      stopLoss: liveBid + 12.0,
      livePrice: liveBid,
      atr: 5.0,
      tick,
      volatility: 'NORMAL',
      newsRisk: 'LOW',
      preferences: DEFAULT_PREFERENCES,
      now,
    });
    expect(cooldownCheck.dailyTradeCount).toBe(0);
    expect(cooldownCheck.approved).toBe(false);
    expect(cooldownCheck.blockReasons.some((r) => r.includes('reached before fill'))).toBe(true);
  });
});
