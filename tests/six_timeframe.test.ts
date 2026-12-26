import { describe, expect, it, vi } from 'vitest';
import { AppDatabase, DEFAULT_PREFERENCES } from '../server/db/database.js';
import {
  DEFAULT_XAUUSD_SPEC,
  TradingViewMarketService,
} from '../server/data/tradingview/tradingViewService.js';
import { IndicatorEngine } from '../server/engines/indicatorEngine.js';
import { ChartAnalyzerEngine } from '../server/engines/chartAnalyzerEngine.js';
import { TimeframeModulesEngine } from '../server/engines/timeframeModules.js';
import { ZodiceIntelligenceEngine } from '../server/engines/zodiceIntelligence.js';
import { PerformanceEngine } from '../server/engines/performanceEngine.js';
import { routeStrategies } from '../server/engines/strategyRouter.js';
import { PlatformOrchestrator } from '../server/services/orchestrator.js';
import type { Candle, SignalRecord, Timeframe, TimeframeAnalysis } from '../shared/types.js';
import { ALL_TIMEFRAMES, TV_RESOLUTION_BY_TF } from '../shared/types.js';

function makeCandles(
  count: number,
  startPrice: number,
  step: number,
  intervalSec: number,
  amplitude = 3.5
): Candle[] {
  const baseTime = Math.floor(Date.now() / 1000) - count * intervalSec;
  const out: Candle[] = [];
  for (let i = 0; i < count; i++) {
    const prev = startPrice + (i - 1) * step + Math.sin((i - 1) / 3) * amplitude;
    const close = startPrice + i * step + Math.sin(i / 3) * amplitude;
    const open = i === 0 ? startPrice : prev;
    const wick = Math.max(0.4, Math.abs(step) * 0.8 + amplitude * 0.2);
    out.push({
      time: baseTime + i * intervalSec,
      open: Number(open.toFixed(2)),
      high: Number((Math.max(open, close) + wick).toFixed(2)),
      low: Number((Math.min(open, close) - wick).toFixed(2)),
      close: Number(close.toFixed(2)),
      volume: 150 + (i % 15) * 18,
      isComplete: true,
    });
  }
  return out;
}

function makeMockTfAnalysis(
  tf: Timeframe,
  trend: 'BULLISH' | 'BEARISH' | 'RANGING',
  bias: 'BUY' | 'SELL' | 'WAIT',
  price = 2650,
  opts?: Partial<TimeframeAnalysis>
): TimeframeAnalysis {
  const dir = bias === 'BUY' ? 'BULLISH' : bias === 'SELL' ? 'BEARISH' : 'BULLISH';
  return {
    timeframe: tf,
    timestamp: Date.now(),
    candleCount: 100,
    lastCandleTime: Math.floor(Date.now() / 1000) - 60,
    lastCandleClose: price,
    trend,
    bias,
    volatility: 'NORMAL',
    momentum: bias === 'BUY' ? 'BULLISH' : bias === 'SELL' ? 'BEARISH' : 'NEUTRAL',
    marketCycle: bias === 'BUY' ? 'MARKUP' : bias === 'SELL' ? 'MARKDOWN' : 'CONSOLIDATION',
    displacementDetected: bias !== 'WAIT',
    displacementDirection: bias === 'BUY' ? 'BULLISH' : bias === 'SELL' ? 'BEARISH' : 'NONE',
    premiumDiscount: {
      rangeHigh: bias === 'BUY' ? price + 25 : price + 5,
      rangeLow: bias === 'BUY' ? price - 5 : price - 25,
      equilibrium: bias === 'BUY' ? price + 10 : price - 10,
      currentZone: bias === 'BUY' ? 'DISCOUNT' : bias === 'SELL' ? 'PREMIUM' : 'EQUILIBRIUM',
    },
    swings: [
      { index: 10, time: 1700001000, price: price - 12, type: 'HL' },
      { index: 20, time: 1700002000, price: price + 12, type: 'HH' },
    ],
    structureBreaks: [
      { type: 'CHoCH', direction: dir, time: 1700002800, price: price - 1, description: `CHoCH ${dir}` },
      { type: 'BOS', direction: dir, time: 1700003000, price, description: `BOS ${dir}` },
    ],
    orderBlocks: [
      {
        id: `ob_${tf}`,
        direction: dir,
        top: price + 1,
        bottom: price - 2,
        time: 1700002500,
        mitigated: false,
        strength: 80,
      },
    ],
    fvgs: [
      {
        id: `fvg_${tf}`,
        direction: dir,
        top: price + 2,
        bottom: price - 1,
        time: 1700002600,
        filled: false,
      },
    ],
    liquidityLevels: [
      {
        type: bias === 'BUY' ? 'SSL' : 'BSL',
        price: bias === 'BUY' ? price - 5 : price + 5,
        time: 1700002700,
        swept: true,
        sweepType: 'SWEEP',
        rejectionConfirmed: true,
        label: 'Liquidity Pool',
      },
    ],
    srZones: [
      { id: `sup_${tf}`, type: 'SUPPORT', top: price - 18, bottom: price - 22, strength: 75, touches: 2 },
      { id: `res_${tf}`, type: 'RESISTANCE', top: price + 38, bottom: price + 32, strength: 75, touches: 2 },
    ],
    patterns: [
      { name: bias === 'BUY' ? 'Bullish Engulfing' : 'Bearish Engulfing', direction: dir, time: 1700003100, index: 95 },
    ],
    summary: `${tf} ${trend} / ${bias}`,
    dataFreshness: 'CONFIRMED',
    ...opts,
  };
}

describe('ZODICE AI — Six-Timeframe Upgrade Verification Suite (4H/1H/30M/15M/5M/1M)', () => {
  it('1. TradingView interval mapping tracks freshness across active 1H/15M/5M intervals', () => {
    expect(ALL_TIMEFRAMES).toEqual(['H4', 'H1', 'M30', 'M15', 'M5']);
    expect(TV_RESOLUTION_BY_TF.D1).toBe('1D');
    expect(TV_RESOLUTION_BY_TF.H4).toBe('240');
    expect(TV_RESOLUTION_BY_TF.H1).toBe('60');
    expect(TV_RESOLUTION_BY_TF.M30).toBe('30');
    expect(TV_RESOLUTION_BY_TF.M15).toBe('15');
    expect(TV_RESOLUTION_BY_TF.M5).toBe('5');
    expect(TV_RESOLUTION_BY_TF.M1).toBe('1'); // Explicit 1-minute

    const db = new AppDatabase(':memory:');
    const tv = new TradingViewMarketService(db, {
      symbol: 'XAUUSD',
      tvSymbol: 'OANDA:XAUUSD',
      staleThresholdMs: 5000,
    });
    const mapping = tv.getIntervalMapping();
    expect(mapping.M1.seconds).toBe(60);
    expect(mapping.M1.tvResolution).toBe('1');
    expect(mapping.H4.seconds).toBe(14400);
    expect(mapping.H4.tvResolution).toBe('240');

    const now = Date.now();
    // Webhook '5' parses to M5 (5-min) while M15 remains UNAVAILABLE until ingested
    expect(tv.ingestWebhook({ symbol: 'OANDA:XAUUSD', timeframe: '5', open: 2650, high: 2652, low: 2649, close: 2651 }, now).ok).toBe(true);
    expect(tv.getCandles('M5').length).toBe(1);
    expect(tv.getTimeframeFreshness('M5', now)).toBe('CONFIRMED');
    expect(tv.getTimeframeFreshness('M15', now)).toBe('UNAVAILABLE');

    // Forming bar vs confirmed bar freshness
    tv.ingest({
      tick: { symbol: 'XAUUSD', bid: 2651, ask: 2651.25, spread: 0.25, spreadPoints: 25, last: 2651, time: now + 500, source: 'TRADINGVIEW' },
      candles: { H1: [{ time: Math.floor(now / 1000), open: 2640, high: 2655, low: 2638, close: 2651, volume: 400, isComplete: false }] },
    }, now + 500);
    expect(tv.getTimeframeFreshness('H1', now + 500)).toBe('FORMING');

    // Reconnection / staleness recovery
    tv.disconnect('Dropped');
    expect(tv.getTimeframeFreshness('M5', now + 1000)).toBe('DELAYED');
    tv.ingest({ tick: { symbol: 'XAUUSD', bid: 2652, ask: 2652.25, spread: 0.25, spreadPoints: 25, last: 2652, time: now + 2000, source: 'TRADINGVIEW' } }, now + 2000);
    expect(tv.getStatus(now + 2000).feedStatus).toBe('LIVE');
    db.close();
  });

  it('2. Section 4 Extended Analytics computes Trend, Structure, Liquidity, Supply/Demand, Divergence, Volatility, Chart Patterns & Session context', () => {
    const indEngine = new IndicatorEngine();
    const chartEngine = new ChartAnalyzerEngine();
    const m15 = makeCandles(80, 2610, 0.35, 900, 4);
    const ind = indEngine.compute('M15', m15, DEFAULT_PREFERENCES.indicators);
    const ana = chartEngine.analyze('M15', m15, ind);

    expect(ana).not.toBeNull();
    expect(ana!.trendIntelligence).toBeDefined();
    expect(ana!.structureIntelligence).toBeDefined();
    expect(ana!.liquidityIntelligence).toBeDefined();
    expect(ana!.supplyDemandZones).toBeDefined();
    expect(ana!.volatilityIntelligence?.slBuffer).toBeGreaterThan(0);
    expect(ana!.chartPatterns).toBeDefined();
    expect(ana!.sessionContext?.session).toBeTruthy();
    expect(['BULLISH', 'BEARISH', 'NONE']).toContain(ana!.rsiDivergence);
  });

  it('3. Six independent TF modules enforce 1M noise filter (1M alone NEVER creates a signal or overrides HTFs)', () => {
    const modulesEngine = new TimeframeModulesEngine();
    const db = new AppDatabase(':memory:');
    const zodice = new ZodiceIntelligenceEngine(db);
    const tv = new TradingViewMarketService(db, { symbol: 'XAUUSD', tvSymbol: 'OANDA:XAUUSD' });
    const now = Date.now();
    tv.ingest({
      tick: { symbol: 'XAUUSD', bid: 2650, ask: 2650.25, spread: 0.25, spreadPoints: 25, last: 2650, time: now, source: 'TRADINGVIEW' },
    }, now);

    // 1M shows BUY trigger, but 4H/1H/30M/15M/5M are RANGING/WAIT
    const waitTfs = {
      H4: makeMockTfAnalysis('H4', 'RANGING', 'WAIT', 2650),
      H1: makeMockTfAnalysis('H1', 'RANGING', 'WAIT', 2650),
      M30: makeMockTfAnalysis('M30', 'RANGING', 'WAIT', 2650),
      M15: makeMockTfAnalysis('M15', 'RANGING', 'WAIT', 2650, { orderBlocks: [], fvgs: [], structureBreaks: [], displacementDetected: false }),
      M5: makeMockTfAnalysis('M5', 'RANGING', 'WAIT', 2650),
      M1: makeMockTfAnalysis('M1', 'BULLISH', 'BUY', 2650),
    };
    const mods = modulesEngine.evaluate(waitTfs, { H4: null, H1: null, M30: null, M15: null, M5: null, M1: null }, 2650);
    expect(mods.modules.M1.direction).toBe('WAIT');
    expect(mods.m1HasPrecisionTrigger).toBe(false);

    const evalRes = zodice.evaluate({
      tvStatus: tv.getStatus(now),
      tick: tv.getTick(),
      symbolSpec: DEFAULT_XAUUSD_SPEC,
      analyses: waitTfs,
      indicators: { H4: null, H1: null, M30: null, M15: null, M5: null, M1: null },
      newsRisk: 'LOW',
      newsConditions: 'Clear',
      macroBias: 'NEUTRAL',
      preferences: DEFAULT_PREFERENCES,
    }, now);
    expect(evalRes.signal.decision).toBe('WAIT');
    expect(evalRes.summary.syncMatrix?.length).toBe(5);
    expect(evalRes.summary.syncMatrix?.map((r) => r.timeframe)).toEqual(['H4', 'H1', 'M30', 'M15', 'M5']);
    db.close();
  });

  it('4. Missing OB/CHoCH/FVG forces SMC+ICT WAIT, whereas 5-TF (1H/30M/15M/5M/1M) aligned with OB+CHoCH+FVG passes cleanly', () => {
    const db = new AppDatabase(':memory:');
    const tv = new TradingViewMarketService(db, { symbol: 'XAUUSD', tvSymbol: 'OANDA:XAUUSD' });
    const zodice = new ZodiceIntelligenceEngine(db);
    const now = Date.now();
    tv.ingest({
      tick: { symbol: 'XAUUSD', bid: 2650, ask: 2650.25, spread: 0.25, spreadPoints: 25, last: 2650, time: now, source: 'TRADINGVIEW' },
    }, now);

    // Aligned 1H..1M candles, but missing FVG on 15M/30M/5M -> forced WAIT by SMC+ICT Gate
    const missingFvgRes = zodice.evaluate({
      tvStatus: tv.getStatus(now),
      tick: tv.getTick(),
      symbolSpec: DEFAULT_XAUUSD_SPEC,
      analyses: {
        H4: makeMockTfAnalysis('H4', 'BEARISH', 'SELL', 2650),
        H1: makeMockTfAnalysis('H1', 'BULLISH', 'BUY', 2650),
        M30: makeMockTfAnalysis('M30', 'BULLISH', 'BUY', 2650, { fvgs: [] }),
        M15: makeMockTfAnalysis('M15', 'BULLISH', 'BUY', 2650, { fvgs: [] }),
        M5: makeMockTfAnalysis('M5', 'BULLISH', 'BUY', 2650, { fvgs: [] }),
        M1: makeMockTfAnalysis('M1', 'BULLISH', 'BUY', 2650, { fvgs: [] }),
      },
      indicators: { H4: null, H1: null, M30: null, M15: null, M5: null, M1: null },
      newsRisk: 'LOW',
      newsConditions: 'Clear',
      macroBias: 'BULLISH GOLD',
      preferences: { ...DEFAULT_PREFERENCES, ultraPrecisionMode: false, signalFrequencyMode: 'CONSERVATIVE' },
    }, now);
    expect(missingFvgRes.signal.decision).toBe('WAIT');
    expect(missingFvgRes.summary.smcIctReport?.passed).toBe(false);
    expect(missingFvgRes.summary.smcIctReport?.missing).toContain('FVG');

    // Full 5-TF aligned BUY with OB + CHoCH + FVG
    const alignedRes = zodice.evaluate({
      tvStatus: tv.getStatus(now),
      tick: tv.getTick(),
      symbolSpec: DEFAULT_XAUUSD_SPEC,
      analyses: {
        D1: makeMockTfAnalysis('D1', 'BULLISH', 'BUY', 2650, {
          liquidityLevels: [{ id: 'bsl_d1', type: 'BSL', price: 2700, time: 1700003000, swept: false, label: 'BSL 2700' }],
          swings: [{ index: 10, time: 1700001000, price: 2620, type: 'HL' }, { index: 20, time: 1700002000, price: 2700, type: 'HH' }],
        }),
        H4: makeMockTfAnalysis('H4', 'BULLISH', 'BUY', 2650, {
          liquidityLevels: [{ id: 'bsl_h4', type: 'BSL', price: 2690, time: 1700003000, swept: false, label: 'BSL 2690' }],
          swings: [{ index: 10, time: 1700001000, price: 2630, type: 'HL' }, { index: 20, time: 1700002000, price: 2690, type: 'HH' }],
        }),
        H1: makeMockTfAnalysis('H1', 'BULLISH', 'BUY', 2650, {
          liquidityLevels: [{ id: 'bsl_h1', type: 'BSL', price: 2685, time: 1700003000, swept: false, label: 'BSL 2685' }],
          swings: [{ index: 10, time: 1700001000, price: 2638, type: 'HL' }, { index: 20, time: 1700002000, price: 2685, type: 'HH' }],
        }),
        M30: makeMockTfAnalysis('M30', 'BULLISH', 'BUY', 2650, {
          liquidityLevels: [{ id: 'bsl_m30', type: 'BSL', price: 2680, time: 1700003000, swept: false, label: 'BSL 2680' }],
          swings: [{ index: 10, time: 1700001000, price: 2642, type: 'HL' }, { index: 20, time: 1700002000, price: 2680, type: 'HH' }],
        }),
        M15: makeMockTfAnalysis('M15', 'BULLISH', 'BUY', 2650, {
          liquidityLevels: [{ id: 'bsl_m15', type: 'BSL', price: 2678, time: 1700003000, swept: false, label: 'BSL 2678' }],
          swings: [{ index: 10, time: 1700001000, price: 2644, type: 'HL' }, { index: 20, time: 1700002000, price: 2678, type: 'HH' }],
        }),
        M5: makeMockTfAnalysis('M5', 'BULLISH', 'BUY', 2650, {
          liquidityLevels: [{ id: 'bsl_m5', type: 'BSL', price: 2675, time: 1700003000, swept: false, label: 'BSL 2675' }],
          swings: [{ index: 10, time: 1700001000, price: 2646, type: 'HL' }, { index: 20, time: 1700002000, price: 2675, type: 'HH' }],
        }),
        M1: makeMockTfAnalysis('M1', 'BULLISH', 'BUY', 2650),
      },
      indicators: { D1: null, H4: null, H1: null, M30: null, M15: null, M5: null, M1: null },
      newsRisk: 'LOW',
      newsConditions: 'Clear',
      macroBias: 'BULLISH GOLD',
      preferences: { ...DEFAULT_PREFERENCES, ultraPrecisionMode: false, signalFrequencyMode: 'CONSERVATIVE' },
    }, now);
    expect(alignedRes.signal.decision).toBe('BUY');
    expect(alignedRes.signal.smcIctReport?.passed).toBe(true);
    expect(alignedRes.signal.supportingTimeframes).toEqual(['H4', 'H1', 'M30', 'M15', 'M5']);
    expect(alignedRes.summary.alignmentScorePct).toBe(100);
    expect(alignedRes.summary.syncMatrix?.length).toBe(5);

    // Strategy Router selects SMC_STRUCTURE (OB+CHoCH+FVG) cleanly
    const router = routeStrategies({
      market: 'XAUUSD',
      dataQuality: 'LIVE',
      newsRisk: 'LOW',
      analyses: {
        D1: makeMockTfAnalysis('D1', 'BULLISH', 'BUY', 2650),
        H4: makeMockTfAnalysis('H4', 'BULLISH', 'BUY', 2650),
        H1: makeMockTfAnalysis('H1', 'BULLISH', 'BUY', 2650),
        M15: makeMockTfAnalysis('M15', 'BULLISH', 'BUY', 2650),
        M5: makeMockTfAnalysis('M5', 'BULLISH', 'BUY', 2650),
      },
      indicators: { D1: null, H4: null, H1: null, M15: null, M5: null },
      livePrice: 2650,
    });
    expect(router.selectedStrategies.some((s) => s.strategyId === 'SMC_STRUCTURE')).toBe(true);

    // Persist & hydrate from DB without losing 5-TF metadata
    db.saveSignal(alignedRes.signal);
    const hydrated = db.getSignals(5, 'XAUUSD')[0];
    expect(hydrated.sixTfConfirmation?.H1).toBe('BUY');
    expect(hydrated.sixTfConfirmation?.M5).toBe('BUY');
    expect(hydrated.supportingTimeframes).toEqual(['H4', 'H1', 'M30', 'M15', 'M5']);

    // Orchestrator 5-TF candle pipeline for XAUUSD (during OPEN market window)
    vi.useFakeTimers();
    const openMs = Date.UTC(2026, 11, 23, 14, 0, 0);
    vi.setSystemTime(openMs);
    try {
      const orch = new PlatformOrchestrator(db);
      orch.xauFeed.ingest({
        tick: { symbol: 'XAUUSD', bid: 2650, ask: 2650.25, spread: 0.25, spreadPoints: 25, last: 2650.1, time: openMs, source: 'TRADINGVIEW' },
        candles: {
          D1: makeCandles(40, 2520, 3.0, 86400, 8),
          H4: makeCandles(50, 2560, 1.8, 14400, 5),
          H1: makeCandles(60, 2600, 0.8, 3600, 3),
          M15: makeCandles(60, 2630, 0.4, 900, 2),
          M5: makeCandles(60, 2642, 0.2, 300, 1.2),
        },
      }, openMs);
      const xauOv = orch.runFullAnalysisCycle();
      expect(xauOv.zodiceSummary?.syncMatrix?.length).toBe(5);
      expect(xauOv.zodiceSummary?.timeframeModules?.H1.role).toBe('PRIMARY DIRECTION');
      expect(xauOv.zodiceSummary?.timeframeModules?.M5.role).toBe('ENTRY CONFIRMATION');
    } finally {
      vi.useRealTimers();
      db.close();
    }
  });

  it('5. Timeframe Performance History computes stats across 4H/1H/30M/15M/5M/1M without inflating unique trade count', () => {
    const perf = new PerformanceEngine();
    const baseTime = Date.UTC(2026, 11, 8, 12, 0, 0);

    const sig1: SignalRecord = {
      id: 'tf_win_1',
      symbol: 'XAUUSD',
      decision: 'BUY',
      status: 'TP1 HIT',
      livePrice: 2650,
      createdAt: baseTime,
      updatedAt: baseTime + 1800_000,
      expiresAt: baseTime + 7200_000,
      entryType: 'MARKET',
      entryZoneLow: 2649,
      entryZoneHigh: 2651,
      entryPrice: 2650,
      stopLoss: 2640,
      tp1: 2665,
      tp2: 2675,
      tp3: 2690,
      riskUnits: 10,
      reward1Units: 15,
      reward2Units: 25,
      reward3Units: 40,
      rr1: 1.5,
      rr2: 2.5,
      rr3: 4.0,
      invalidationLevel: 2640,
      invalidationReason: null,
      confidenceScore: 90,
      evidenceScore: 90,
      supportingTimeframes: ['H4', 'H1', 'M30', 'M15', 'M5', 'M1'],
      selectedStrategies: ['SMC_STRUCTURE', 'MACRO_TREND_4H'],
      missingConfirmations: [],
      conflictingFactors: [],
      dataQuality: 'LIVE',
      riskWarnings: [],
      h1Summary: 'H1 BULL',
      m30Summary: 'M30 BULL',
      m15Summary: 'M15 BULL',
      m5Summary: 'M5 BULL',
      newsConditions: 'Clear',
      macroBias: 'BULLISH GOLD',
      spreadAtCreation: 0.25,
      spreadValid: true,
      explanation: '6-TF win',
    };

    const sig2: SignalRecord = {
      ...sig1,
      id: 'tf_loss_2',
      symbol: 'XAUUSD',
      status: 'STOP LOSS HIT',
      supportingTimeframes: ['H1', 'M15', 'M5'],
      selectedStrategies: ['SMC_STRUCTURE'],
    };

    const report = perf.computeTimeframePerformance([sig1, sig2], 'ALL');
    expect(report.totalUniqueClosedTrades).toBe(2);
    expect(report.items.length).toBe(5);

    const h1Row = report.items.find((i) => i.timeframe === 'H1')!;
    const m15Row = report.items.find((i) => i.timeframe === 'M15')!;
    expect(h1Row.closedSignals).toBe(2);
    expect(h1Row.winRate).toBe(50);
    expect(h1Row.xauusd.closed).toBe(2);
    expect(m15Row.closedSignals).toBe(2);
    expect(report.bestCombinations.length).toBe(2);
  });
});
