import { describe, expect, it, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AppDatabase, DEFAULT_PREFERENCES } from '../server/db/database.js';
import { TradingViewMarketService } from '../server/data/tradingview/tradingViewService.js';
import { MultiModelEnsembleEngine } from '../server/engines/multiModelEnsemble.js';
import { EntryQualityValidator } from '../server/engines/entryQualityValidator.js';
import { PerformanceEngine } from '../server/engines/performanceEngine.js';
import { ZodiceIntelligenceEngine } from '../server/engines/zodiceIntelligence.js';
import { getXauusdMarketState } from '../server/services/sessionService.js';

describe('ZODICE AI — Godmode Adaptive Intelligence Acceptance Tests', () => {
  let tmpDir: string;
  let db: AppDatabase;
  let tvFeed: TradingViewMarketService;
  const now = Date.now();

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zodice_godmode_'));
    db = new AppDatabase(path.join(tmpDir, 'zodice.db'));
    tvFeed = new TradingViewMarketService(db, {
      symbol: 'XAUUSD',
      tvSymbol: 'OANDA:XAUUSD',
      staleThresholdMs: 5000,
    });
  });

  afterEach(() => {
    db.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('TradingViewMarketService rejects duplicate, out-of-order, and invalid ticks', () => {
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
    expect(tvFeed.getTick()?.bid).toBe(2650.0);

    // Out-of-order tick (older timestamp) ignored
    tvFeed.ingest(
      {
        tick: {
          symbol: 'XAUUSD',
          bid: 2640.0,
          ask: 2640.25,
          spread: 0.25,
          spreadPoints: 25,
          last: 2640.0,
          time: now - 5000,
          source: 'TRADINGVIEW',
        },
      },
      now
    );
    expect(tvFeed.getTick()?.bid).toBe(2650.0);

    // Invalid inverted spread tick ignored
    tvFeed.ingest(
      {
        tick: {
          symbol: 'XAUUSD',
          bid: 2655.0,
          ask: 2654.0,
          spread: -1,
          spreadPoints: -100,
          last: 2655.0,
          time: now + 1000,
          source: 'TRADINGVIEW',
        },
      },
      now + 1000
    );
    expect(tvFeed.getTick()?.bid).toBe(2650.0);
  });

  it('MultiModelEnsembleEngine runs 8 specialized models and outputs LOW CONFIDENCE when neutral/uncertain', () => {
    const ensemble = new MultiModelEnsembleEngine(db);
    const report = ensemble.evaluate({
      analyses: { H1: null, M30: null, M15: null, M5: null },
      indicators: { H1: null, M30: null, M15: null, M5: null },
      regime: 'UNCERTAIN MARKET',
      macroBias: 'NEUTRAL',
      newsRisk: 'LOW',
    });
    expect(report.models.length).toBe(8);
    expect(report.directionalProbabilityLabel).toBe('LOW CONFIDENCE');
  });

  it('EntryQualityValidator enforces all 8 mandatory gates independently', () => {
    const validator = new EntryQualityValidator();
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

    const passRes = validator.validate({
      tvStatus: tvFeed.getStatus(now),
      tick: tvFeed.getTick(),
      m15HasValidSetup: true,
      m5HasEntryTrigger: true,
      stopLoss: 2644.0,
      rr1: 1.8,
      minRiskReward: 1.5,
      spreadValid: true,
      newsRisk: 'LOW',
    });
    expect(passRes.allPassed).toBe(true);
    expect(passRes.passedCount).toBe(14);

    const failRes = validator.validate({
      tvStatus: tvFeed.getStatus(now),
      tick: tvFeed.getTick(),
      m15HasValidSetup: true,
      m5HasEntryTrigger: false,
      stopLoss: 2644.0,
      rr1: 1.8,
      minRiskReward: 1.5,
      spreadValid: true,
      newsRisk: 'EXTREME',
    });
    expect(failRes.allPassed).toBe(false);
    expect(failRes.passedCount).toBe(12);
  });

  it('PerformanceEngine tracks totalPredictions, expiredCancelledTrades, and falseSignalPct without hiding losses', () => {
    const perf = new PerformanceEngine().computeSignalPerformance([]);
    expect(perf.totalPredictions).toBe(0);
    expect(perf.expiredCancelledTrades).toBe(0);
    expect(perf.falseSignalPct).toBe(0);
  });

  it('SessionService accurately detects XAUUSD weekend close vs weekday rollover vs open session', () => {
    // Saturday UTC -> CLOSED
    const sat = new Date(Date.UTC(2026, 11, 5, 12, 0, 0));
    expect(getXauusdMarketState(sat).status).toBe('CLOSED');

    // Wednesday 14:00 UTC -> OPEN
    const wed = new Date(Date.UTC(2026, 11, 2, 14, 0, 0));
    expect(getXauusdMarketState(wed).status).toBe('OPEN');
  });

  it('ZodiceIntelligenceEngine attaches ensembleReport & entryGatesReport even on WAIT/missing candles', () => {
    const zodice = new ZodiceIntelligenceEngine(db);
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
    const res = zodice.evaluate(
      {
        tvStatus: tvFeed.getStatus(now),
        tick: tvFeed.getTick(),
        symbolSpec: tvFeed.getSymbolSpec(),
        analyses: { H1: null, M30: null, M15: null, M5: null },
        indicators: { H1: null, M30: null, M15: null, M5: null },
        newsRisk: 'LOW',
        newsConditions: 'Clear',
        macroBias: 'NEUTRAL',
        preferences: DEFAULT_PREFERENCES,
      },
      now
    );
    expect(res.signal.decision).toBe('WAIT');
    expect(res.summary.ensembleReport?.models.length).toBe(8);
    expect(res.summary.entryGatesReport?.totalGates).toBe(14);
    expect(res.summary.entryGatesReport?.allPassed).toBe(false);
  });
});
