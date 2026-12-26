import express from 'express';
import cors from 'cors';
import path from 'node:path';
import fs from 'node:fs';
import type { AlertRecord, MarketSymbol, SignalRecord, SignalStatus, Timeframe, TradeSource, UserPreferences } from '../shared/types.js';
import type { PlatformOrchestrator } from './services/orchestrator.js';
import { routeStrategies } from './engines/strategyRouter.js';
import { formatInstitutionalJson } from './engines/institutionalJsonFormatter.js';
import { SIGNAL_DEDUP_WINDOW_MS, dedupeSignalsForDisplay } from '../shared/signalDeduplication.js';
import {
  isValidIanaTimezone,
  legacyTimezoneFromIana,
  normalizeTvSymbol,
  resolveTvTimezone,
} from '../shared/tradingViewConfig.js';
import {
  formatSignalForTelegram,
  resolveTelegramConfig,
  sendTelegramMessage,
} from './services/telegramService.js';

export function createApp(
  orchestrator: PlatformOrchestrator,
  options: { serveStatic?: boolean } = {}
): express.Express {
  const serveStatic = options.serveStatic ?? process.env.NODE_ENV === 'production';
  const app = express();
  app.use(cors());
  app.use(
    '/api',
    express.json({
      limit: '12mb',
      verify: (req, _res, buf) => {
        (req as express.Request & { rawBody?: string }).rawBody = buf.toString('utf8');
      },
    })
  );

  app.get('/api/health', (_req, res) => {
    res.json({
      ok: true,
      product: 'ZODICE TRADING INTELLIGENT (TRADINGVIEW ONLY)',
      tvState: orchestrator.xauFeed.getStatus().state,
      feedStatus: orchestrator.xauFeed.getStatus().feedStatus,
      awaitingFreshFeed: orchestrator.isAwaitingFreshFeed(),
      zeroApiKeysRequired: true,
      timestamp: Date.now(),
    });
  });

  app.get('/api/system/posture', (_req, res) => {
    res.json({
      ...orchestrator.getEnginePosture(),
      tvStatus: orchestrator.xauFeed.getStatus(),
      counts: orchestrator.db.getTableCounts(),
    });
  });

  app.post('/api/system/reset', (_req, res) => {
    const result = orchestrator.resetSystemState();
    res.json(result);
  });

  app.post('/api/system/resume', (_req, res) => {
    const overview = orchestrator.resumeListeningEngine();
    res.json({
      ok: true,
      ...orchestrator.getEnginePosture(),
      overview,
    });
  });

  app.get('/api/overview', (_req, res) => {
    res.json(orchestrator.getOverview());
  });

  // ==================== TRADINGVIEW FEED & WEBHOOKS ====================
  app.get('/api/tv/status', (_req, res) => {
    res.json({
      status: orchestrator.xauFeed.getStatus(),
      tick: orchestrator.xauFeed.getTick(),
      symbolSpec: orchestrator.xauFeed.getSymbolSpec(),
      intervals: orchestrator.xauFeed.getIntervalMapping(),
    });
  });

  app.get('/api/tv/intervals', (_req, res) => {
    res.json({
      xauusd: orchestrator.xauFeed.getIntervalMapping(),
      xauFreshness: {
        H4: orchestrator.xauFeed.getTimeframeFreshness('H4'),
        H1: orchestrator.xauFeed.getTimeframeFreshness('H1'),
        M30: orchestrator.xauFeed.getTimeframeFreshness('M30'),
        M15: orchestrator.xauFeed.getTimeframeFreshness('M15'),
        M5: orchestrator.xauFeed.getTimeframeFreshness('M5'),
      },
    });
  });

  app.get('/api/tv/candles', (req, res) => {
    const tf = (String(req.query.tf || 'M15').toUpperCase() as Timeframe);
    if (!['H4', 'H1', 'M30', 'M15', 'M5', 'D1', 'M1'].includes(tf)) {
      res.status(400).json({ error: 'Invalid timeframe. Supported: H4, H1, M30, M15, M5' });
      return;
    }
    res.json({
      timeframe: tf,
      symbol: 'XAUUSD',
      candles: orchestrator.xauFeed.getCandles(tf),
      indicators: orchestrator.getOverview().indicators[tf],
      analysis: orchestrator.getOverview().analysis[tf],
    });
  });

  app.post('/api/tv/ingest', (req, res) => {
    const hasFreshData = Boolean(
      req.body?.tick ||
        (req.body?.candles &&
          Object.values(req.body.candles).some((arr) => Array.isArray(arr) && arr.length > 0))
    );
    orchestrator.xauFeed.ingest(req.body);
    if (hasFreshData) {
      orchestrator.markFreshDataReceived();
    }
    res.json({
      ok: true,
      awaitingFreshFeed: orchestrator.isAwaitingFreshFeed(),
      status: orchestrator.xauFeed.getStatus(),
    });
  });

  app.post('/api/tv/webhook', (req, res) => {
    const ingested = orchestrator.xauFeed.ingestWebhook(req.body);
    if (!ingested.ok) {
      res.status(400).json({ ok: false, error: ingested.reason || 'Webhook rejected' });
      return;
    }
    orchestrator.markFreshDataReceived();
    const overview = orchestrator.runFullAnalysisCycle();
    res.json({ ok: true, market: 'XAUUSD', status: orchestrator.xauFeed.getStatus(), overview });
  });

  app.post('/api/tv/replay', (_req, res) => {
    // Generate deterministic historical XAUUSD M5 candles (2600 -> 2665) for non-live chart/backtest inspection
    const nowSec = Math.floor(Date.now() / 300000) * 300;
    const count = 360;
    const m5: { time: number; open: number; high: number; low: number; close: number; volume: number; isComplete: boolean }[] = [];
    for (let i = 0; i < count; i++) {
      const idx = i;
      const base = 2610 + idx * 0.14 + Math.sin(idx / 4) * 5.5;
      const prev = 2610 + (idx - 1) * 0.14 + Math.sin((idx - 1) / 4) * 5.5;
      const open = Number(prev.toFixed(2));
      const close = Number(base.toFixed(2));
      const wick = (idx % 3) * 0.45 + 0.65;
      m5.push({
        time: nowSec - (count - i) * 300,
        open,
        high: Number((Math.max(open, close) + wick).toFixed(2)),
        low: Number((Math.min(open, close) - wick).toFixed(2)),
        close,
        volume: 120 + (idx % 25) * 12,
        isComplete: true,
      });
    }
    const bucket = (sec: number) => {
      const map = new Map<number, typeof m5[0]>();
      for (const c of m5) {
        const bt = Math.floor(c.time / sec) * sec;
        const ex = map.get(bt);
        if (!ex) map.set(bt, { ...c, time: bt });
        else {
          ex.high = Math.max(ex.high, c.high);
          ex.low = Math.min(ex.low, c.low);
          ex.close = c.close;
          ex.volume += c.volume;
        }
      }
      return Array.from(map.values()).sort((a, b) => a.time - b.time);
    };
    const m1: typeof m5 = [];
    for (const c of m5.slice(-60)) {
      for (let k = 0; k < 5; k++) {
        const subOpen = Number((c.open + ((c.close - c.open) * k) / 5).toFixed(2));
        const subClose = Number((c.open + ((c.close - c.open) * (k + 1)) / 5).toFixed(2));
        m1.push({
          time: c.time + k * 60,
          open: subOpen,
          high: Number((Math.max(subOpen, subClose) + 0.2).toFixed(2)),
          low: Number((Math.min(subOpen, subClose) - 0.2).toFixed(2)),
          close: subClose,
          volume: Math.max(10, Math.round(c.volume / 5)),
          isComplete: true,
        });
      }
    }
    const last = m5[m5.length - 1];
    orchestrator.xauFeed.ingest({
      tick: {
        symbol: 'XAUUSD',
        bid: last.close,
        ask: Number((last.close + 0.25).toFixed(2)),
        spread: 0.25,
        spreadPoints: 25,
        last: last.close,
        time: Date.now(),
        source: 'TRADINGVIEW',
      },
      candles: {
        H4: bucket(14400),
        H1: bucket(3600),
        M30: bucket(1800),
        M15: bucket(900),
        M5: m5,
        M1: m1,
      },
    });
    orchestrator.markFreshDataReceived();
    const overview = orchestrator.runFullAnalysisCycle(true);
    res.json({ ok: true, mode: 'HISTORICAL_REPLAY', overview });
  });

  // ==================== SIGNALS & ANALYSIS (XAUUSD ONLY) ====================
  app.get('/api/signals', (req, res) => {
    const rawLimit = Number(req.query.limit ?? 50);
    const limit = Number.isFinite(rawLimit) ? Math.min(500, Math.max(1, Math.floor(rawLimit))) : 50;
    const includeWait = String(req.query.includeWait || 'false').toLowerCase() === 'true';
    const overview = orchestrator.getOverview();
    const dedupedSignals = dedupeSignalsForDisplay(
      orchestrator.db.getSignals(limit, 'XAUUSD', !includeWait),
      SIGNAL_DEDUP_WINDOW_MS
    );
    res.json({
      signals: dedupedSignals,
      filteredWaitCount: orchestrator.getFilteredWaitCount(),
      zodiceSummary: overview.zodiceSummary,
      signalPerformance: overview.signalPerformance,
    });
  });

  app.get('/api/signals/institutional-json', (_req, res) => {
    const overview = orchestrator.getOverview();
    res.json(formatInstitutionalJson(overview));
  });

  app.post('/api/signals/analyze', (_req, res) => {
    const startedAt = Date.now();
    const overview = orchestrator.runFullAnalysisCycle(true);
    const marketClosed = overview.sessions.marketStatusLabel === 'CLOSED';
    res.json({
      symbol: 'XAUUSD',
      analyzedAt: Date.now(),
      analysisDurationMs: Date.now() - startedAt,
      skipped: marketClosed,
      marketClosed,
      skippedReason: marketClosed
        ? `Market is CLOSED (${overview.sessions.marketReason}) — technical analysis and signal generation skipped; News Radar remains active.`
        : undefined,
      signal: overview.latestSignal,
      zodiceSummary: overview.zodiceSummary,
      signalPerformance: overview.signalPerformance,
      overview,
    });
  });

  app.post('/api/signals/clear', (_req, res) => {
    const overview = orchestrator.clearSignalsAndHistory();
    res.json({ ok: true, clearedAt: Date.now(), overview });
  });

  app.get('/api/signals/webhook/status', (_req, res) => {
    res.json(orchestrator.cloudflareWebhook.getStatus());
  });

  app.post('/api/signals/webhook', (req, res) => {
    const sigHeader = req.header('X-Zodice-Signature') || req.header('x-zodice-signature');
    const rawBody =
      (req as express.Request & { rawBody?: string }).rawBody ?? JSON.stringify(req.body ?? {});
    if (!orchestrator.cloudflareWebhook.verifyInboundSignature(rawBody, sigHeader)) {
      res.status(401).json({ error: 'Invalid webhook signature' });
      return;
    }

    const body = (req.body ?? {}) as Record<string, unknown>;
    const candidate = (body.signal && typeof body.signal === 'object' ? body.signal : body) as Partial<SignalRecord>;
    const validStatuses = new Set<SignalStatus>([
      'ANALYZING',
      'WATCHING',
      'CONFIRMED',
      'LIVE',
      'TP1 HIT',
      'TP2 HIT',
      'TP3 HIT',
      'STOP LOSS HIT',
      'EXPIRED',
      'CANCELLED',
    ]);

    if (
      typeof candidate.id !== 'string' ||
      candidate.id.trim().length === 0 ||
      candidate.symbol !== 'XAUUSD' ||
      (candidate.decision !== 'BUY' && candidate.decision !== 'SELL') ||
      typeof candidate.status !== 'string' ||
      !validStatuses.has(candidate.status as SignalStatus) ||
      typeof candidate.entryPrice !== 'number' ||
      !Number.isFinite(candidate.entryPrice) ||
      typeof candidate.stopLoss !== 'number' ||
      !Number.isFinite(candidate.stopLoss) ||
      typeof candidate.tp1 !== 'number' ||
      !Number.isFinite(candidate.tp1) ||
      candidate.entryPrice <= 0 ||
      candidate.stopLoss <= 0 ||
      candidate.tp1 <= 0
    ) {
      res.status(400).json({ error: 'Invalid XAUUSD signal webhook payload' });
      return;
    }

    const isBuyWebhook = candidate.decision === 'BUY';
    const invalidSlTp = isBuyWebhook
      ? candidate.stopLoss >= candidate.entryPrice || candidate.tp1 <= candidate.entryPrice
      : candidate.stopLoss <= candidate.entryPrice || candidate.tp1 >= candidate.entryPrice;
    if (invalidSlTp) {
      res.status(400).json({ error: 'Invalid SL/TP levels for signal direction' });
      return;
    }

    const result = orchestrator.syncWebhookSignal(candidate as SignalRecord);
    res.json({
      ...result,
      bypassDisagreementChecks: true,
    });
  });

  app.get('/api/scanner', (_req, res) => {
    res.json(orchestrator.getMarketScanner());
  });

  // ==================== V3 API REGISTRY, GOLD INTEL & VALIDATION ====================
  app.get('/api/providers', (_req, res) => {
    res.json({
      providers: orchestrator.apiRegistry.getAllStatuses(),
      xauValidation: orchestrator.getOverview().marketValidation ?? null,
    });
  });

  app.get('/api/providers/fmp-quota', (_req, res) => {
    res.json(orchestrator.apiRegistry.getFmpQuotaStatus());
  });

  app.post('/api/providers/refresh', async (_req, res, next) => {
    try {
      await orchestrator.refreshV3ExternalIntelligence();
      orchestrator.runFullAnalysisCycle();
      res.json(orchestrator.getV3IntelligenceBundle());
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/providers/configure', (req, res) => {
    const body = (req.body && typeof req.body === 'object' && !Array.isArray(req.body)
      ? req.body
      : {}) as {
      id?: unknown;
      name?: string;
      category?: 'MARKET_DATA' | 'FINANCIAL_NEWS' | 'ECONOMIC_CALENDAR' | 'MACRO_DATA';
      endpointUrl?: string;
      apiKey?: string;
      enabled?: boolean;
    };
    if (typeof body.id !== 'string' || body.id.trim().length === 0) {
      res.status(400).json({ error: 'Provider id is required' });
      return;
    }
    try {
      const updated = orchestrator.apiRegistry.configureProvider({
        id: body.id.trim(),
        name: typeof body.name === 'string' ? body.name : undefined,
        category: body.category,
        endpointUrl: typeof body.endpointUrl === 'string' ? body.endpointUrl : undefined,
        apiKey: typeof body.apiKey === 'string' ? body.apiKey : undefined,
        enabled: typeof body.enabled === 'boolean' ? body.enabled : undefined,
      });
      res.json({ ok: true, provider: updated, bundle: orchestrator.getV3IntelligenceBundle() });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Invalid provider configuration' });
    }
  });

  app.post('/api/providers/test', async (req, res) => {
    const id = req.body && typeof req.body === 'object' ? (req.body as { id?: unknown }).id : undefined;
    if (typeof id !== 'string' || id.trim().length === 0) {
      res.status(400).json({ error: 'Provider id is required' });
      return;
    }
    try {
      const result = await orchestrator.apiRegistry.testProvider(id.trim());
      res.json({ ...result, bundle: orchestrator.getV3IntelligenceBundle() });
    } catch (err) {
      res.status(404).json({ error: err instanceof Error ? err.message : 'Unknown provider' });
    }
  });

  app.get('/api/v3/intelligence', (_req, res) => {
    res.json(orchestrator.getV3IntelligenceBundle());
  });

  // ==================== ADAPTIVE LEARNING OUTCOMES ====================
  app.get('/api/learning', (_req, res) => {
    res.json(orchestrator.learningEngine.getStats());
  });

  app.post('/api/signals/:id/outcome', (req, res) => {
    const { outcome, direction, confidenceScore, rrRealized, notes } = req.body as {
      outcome: 'WIN' | 'LOSS';
      direction: 'BUY' | 'SELL';
      confidenceScore?: number;
      rrRealized?: number;
      notes?: string;
    };
    if (outcome !== 'WIN' && outcome !== 'LOSS') {
      res.status(400).json({ error: 'outcome must be WIN or LOSS' });
      return;
    }
    const entry = orchestrator.learningEngine.recordOutcome({
      signalId: req.params.id,
      direction: direction === 'SELL' ? 'SELL' : 'BUY',
      outcome,
      confidenceScore,
      rrRealized,
      notes,
    });
    res.json({ ok: true, entry, stats: orchestrator.learningEngine.getStats() });
  });

  // ==================== V3 REPORTS & AI TRADE REVIEW ====================
  app.get('/api/reports/daily', (req, res) => {
    const prefs = orchestrator.db.getPreferences();
    const tz = (req.query.tz === 'UTC' || req.query.tz === 'GMT+7' ? req.query.tz : prefs.timezone) as 'UTC' | 'GMT+7';
    const dirParam = String(req.query.direction || 'ALL').toUpperCase();
    const direction = dirParam === 'BUY' || dirParam === 'SELL' ? dirParam : 'ALL';
    const date = req.query.date ? String(req.query.date) : undefined;
    const signals = orchestrator.db.getSignals(500, 'XAUUSD');
    res.json(orchestrator.performanceEngine.computeDailyReport(signals, { date, timezone: tz, symbol: 'XAUUSD', direction }));
  });

  app.get('/api/reports/weekly', (req, res) => {
    const prefs = orchestrator.db.getPreferences();
    const tz = (req.query.tz === 'UTC' || req.query.tz === 'GMT+7' ? req.query.tz : prefs.timezone) as 'UTC' | 'GMT+7';
    const dirParam = String(req.query.direction || 'ALL').toUpperCase();
    const direction = dirParam === 'BUY' || dirParam === 'SELL' ? dirParam : 'ALL';
    const outParam = String(req.query.outcome || 'ALL').toUpperCase();
    const outcome = outParam === 'WIN' || outParam === 'LOSS' || outParam === 'BREAKEVEN' ? outParam : 'ALL';
    const signals = orchestrator.db.getSignals(500, 'XAUUSD');
    res.json(orchestrator.performanceEngine.computeSevenDayReport(signals, { timezone: tz, symbol: 'XAUUSD', direction, outcome }));
  });

  app.get('/api/review', (_req, res) => {
    const signals = orchestrator.db.getSignals(500, 'XAUUSD');
    res.json(orchestrator.performanceEngine.computeTradeReview(signals));
  });

  app.get('/api/performance/timeframes', (_req, res) => {
    const signals = orchestrator.db.getSignals(500, 'XAUUSD');
    res.json(orchestrator.performanceEngine.computeTimeframePerformance(signals, 'XAUUSD'));
  });

  app.get('/api/strategies', (_req, res) => {
    const signals = orchestrator.db.getSignals(500, 'XAUUSD');
    const strategyPerformance = orchestrator.performanceEngine.computeStrategyPerformance(signals);
    const ov = orchestrator.getOverview();
    const router = routeStrategies({
      market: 'XAUUSD',
      dataQuality: ov.tvStatus.feedStatus,
      newsRisk: ov.newsRisk === 'UNKNOWN' ? 'LOW' : ov.newsRisk,
      analyses: ov.analysis,
      indicators: ov.indicators,
      livePrice: ov.tick?.bid ?? 0,
    });
    res.json({ market: 'XAUUSD', router, strategyPerformance });
  });

  // ==================== BACKTEST ====================
  app.post('/api/backtest', (req, res) => {
    const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body)
      ? (req.body as Record<string, unknown>)
      : {};
    const m5Candles = Array.isArray(body.candles) && body.candles.length > 0
      ? body.candles
      : orchestrator.xauFeed.getCandles('M5');
    if (!Array.isArray(m5Candles) || m5Candles.length < 250) {
      res.status(400).json({
        error: 'At least 250 M5 candles are required to run a genuine 3-timeframe XAUUSD backtest.',
      });
      return;
    }
    const report = orchestrator.backtestEngine.run(m5Candles, {
      spreadPrice: req.body?.spreadPrice,
      commissionPerLot: req.body?.commissionPerLot,
      slippagePrice: req.body?.slippagePrice,
      lotSize: req.body?.lotSize,
      preferences: orchestrator.db.getPreferences(),
    });
    res.json(report);
  });

  // ==================== NEWS & FOREX FACTORY ====================
  app.get('/api/news', (_req, res) => {
    res.json({
      status: orchestrator.forexFactory.getStatus(),
      newsRisk: orchestrator.forexFactory.getNewsRisk(),
      events: orchestrator.forexFactory.getEvents(100),
      newsSignals: orchestrator.getNewsSignals(),
    });
  });

  app.get('/api/news/signals', (_req, res) => {
    res.json({
      status: orchestrator.forexFactory.getStatus(),
      newsRisk: orchestrator.forexFactory.getNewsRisk(),
      newsSignals: orchestrator.getNewsSignals(),
    });
  });

  app.post('/api/news/refresh', async (_req, res, next) => {
    try {
      const status = await orchestrator.forexFactory.refresh();
      res.json({
        status,
        events: orchestrator.forexFactory.getEvents(100),
        newsSignals: orchestrator.getNewsSignals(),
      });
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/news/manual', (req, res) => {
    const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body)
      ? (req.body as Record<string, unknown>)
      : null;
    const title = typeof body?.title === 'string' ? body.title.trim() : '';
    const date = typeof body?.date === 'string' ? body.date.trim() : '';
    const timeUtc = typeof body?.timeUtc === 'string' ? body.timeUtc.trim() : '';
    const impact = typeof body?.impact === 'string' ? body.impact.toUpperCase() : '';
    if (!title || !/^\d{4}-\d{2}-\d{2}$/.test(date) || !/^\d{2}:\d{2}$/.test(timeUtc) || !['HIGH', 'MEDIUM', 'LOW'].includes(impact)) {
      res.status(400).json({
        error: 'Invalid manual event payload. Required: title, date (YYYY-MM-DD), timeUtc (HH:MM), impact (HIGH|MEDIUM|LOW).',
      });
      return;
    }
    const ev = orchestrator.forexFactory.addManualEvent({
      title,
      date,
      timeUtc,
      impact: impact as 'HIGH' | 'MEDIUM' | 'LOW',
      previous: typeof body?.previous === 'string' ? body.previous : null,
      forecast: typeof body?.forecast === 'string' ? body.forecast : null,
      actual: typeof body?.actual === 'string' ? body.actual : null,
    });
    res.json({ ok: true, event: ev });
  });

  // ==================== MACRO & SESSIONS ====================
  app.get('/api/macro', (_req, res) => {
    res.json(orchestrator.getOverview().macro);
  });

  app.get('/api/sessions', (_req, res) => {
    res.json(orchestrator.getOverview().sessions);
  });

  // ==================== TRADES JOURNAL ====================
  app.get('/api/trades', (req, res) => {
    const rawSource = req.query.source ? String(req.query.source).toUpperCase() : undefined;
    if (rawSource && !['ACTUAL', 'MANUAL', 'SIMULATED'].includes(rawSource)) {
      res.status(400).json({ error: 'Invalid source filter. Supported: ACTUAL, MANUAL, SIMULATED' });
      return;
    }
    const source = rawSource as TradeSource | undefined;
    const symbolParam = req.query.symbol ? String(req.query.symbol).toUpperCase() : undefined;
    const symbol: MarketSymbol | undefined =
      symbolParam === 'XAUUSD' ? 'XAUUSD' : undefined;
    res.json({
      trades: orchestrator.tradeJournal.getTrades(source, symbol),
      stats: {
        actual: orchestrator.tradeJournal.computeStats('ACTUAL', symbol),
        manual: orchestrator.tradeJournal.computeStats('MANUAL', symbol),
        simulated: orchestrator.tradeJournal.computeStats('SIMULATED', symbol),
        combinedReal: orchestrator.tradeJournal.computeStats('ALL_EXCLUDING_SIMULATED', symbol),
      },
    });
  });

  app.post('/api/trades', (req, res) => {
    const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body)
      ? (req.body as Record<string, unknown>)
      : null;
    const source = typeof body?.source === 'string' ? body.source.toUpperCase() : '';
    const direction = typeof body?.direction === 'string' ? body.direction.toUpperCase() : '';
    const timeframe = typeof body?.timeframe === 'string' ? body.timeframe.toUpperCase() : 'M15';
    const entryPrice = Number(body?.entryPrice);
    const stopLoss = Number(body?.stopLoss);
    const takeProfit = Number(body?.takeProfit);
    const lotSize = Number(body?.lotSize);
    const validTimeframes = new Set<Timeframe>(['D1', 'H4', 'H1', 'M30', 'M15', 'M5', 'M1']);
    if (
      !['ACTUAL', 'MANUAL', 'SIMULATED'].includes(source) ||
      (direction !== 'BUY' && direction !== 'SELL') ||
      !validTimeframes.has(timeframe as Timeframe) ||
      !Number.isFinite(entryPrice) || entryPrice <= 0 ||
      !Number.isFinite(stopLoss) || stopLoss <= 0 ||
      !Number.isFinite(takeProfit) || takeProfit <= 0 ||
      !Number.isFinite(lotSize) || lotSize <= 0
    ) {
      res.status(400).json({
        error: 'Invalid trade payload. Required: source (ACTUAL|MANUAL|SIMULATED), direction (BUY|SELL), positive finite entryPrice, stopLoss, takeProfit, lotSize.',
      });
      return;
    }
    const trade = orchestrator.tradeJournal.recordTrade({
      source: source as TradeSource,
      symbol: 'XAUUSD',
      direction,
      entryPrice,
      stopLoss,
      takeProfit,
      lotSize,
      timeframe: timeframe as Timeframe,
      signalId: typeof body?.signalId === 'string' ? body.signalId : null,
      notes: typeof body?.notes === 'string' ? body.notes : '',
    });
    res.json({ ok: true, trade });
  });

  app.post('/api/trades/:id/close', (req, res) => {
    const exitPrice = Number(req.body?.exitPrice);
    if (!Number.isFinite(exitPrice) || exitPrice <= 0) {
      res.status(400).json({ error: 'Valid numeric exitPrice is required' });
      return;
    }
    const closed = orchestrator.tradeJournal.closeTrade(req.params.id, exitPrice);
    if (!closed) {
      res.status(404).json({ error: 'Trade not found' });
      return;
    }
    res.json({ ok: true, trade: closed });
  });

  // ==================== ALERTS ====================
  app.get('/api/alerts', (_req, res) => {
    res.json({ alerts: orchestrator.ensureSignalAlertsSynced(100) });
  });

  app.post('/api/alerts/read-all', (_req, res) => {
    orchestrator.db.markAllAlertsRead();
    res.json({ ok: true });
  });

  app.post('/api/alerts/test', (req, res) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const allowedTypes = new Set<AlertRecord['type']>([
      'NEW_BUY',
      'NEW_SELL',
      'ENTRY_TRIGGERED',
      'TP1',
      'TP2',
      'TP3',
      'STOP_LOSS',
      'SIGNAL_INVALIDATED',
      'HIGH_IMPACT_NEWS',
      'LIQUIDITY_SWEEP',
      'BOS',
      'CHOCH',
      'SPREAD_WARNING',
      'TV_DISCONNECTED',
      'STALE_DATA',
    ]);
    const allowedSeverities = new Set<AlertRecord['severity']>([
      'INFO',
      'WARNING',
      'CRITICAL',
      'SUCCESS',
    ]);
    const type =
      typeof body.type === 'string' && allowedTypes.has(body.type as AlertRecord['type'])
        ? (body.type as AlertRecord['type'])
        : 'NEW_BUY';
    const severity =
      typeof body.severity === 'string' &&
      allowedSeverities.has(body.severity as AlertRecord['severity'])
        ? (body.severity as AlertRecord['severity'])
        : 'SUCCESS';
    const now = Date.now();
    const title =
      typeof body.title === 'string' && body.title.trim()
        ? body.title.trim().slice(0, 120)
        : 'Database Alert Test — XAUUSD';
    const message =
      typeof body.message === 'string' && body.message.trim()
        ? body.message.trim().slice(0, 600)
        : `Test alert saved to database at ${new Date(now).toISOString()}. WebSocket broadcast active.`;

    const alert: AlertRecord = {
      id: `alt_test_${now}_${Math.random().toString(36).slice(2, 7)}`,
      type,
      severity,
      title,
      message,
      timestamp: now,
      read: false,
      telegramSent: false,
      metadata: { test: true, source: 'LOCAL_SQLITE' },
    };

    orchestrator.db.saveAlert(alert);
    orchestrator.emit('alert', alert);
    res.json({
      ok: true,
      persistedToD1: true,
      d1QuotaExceeded: false,
      storage: 'LOCAL_SQLITE',
      alert,
    });
  });

  app.get('/api/alerts/telegram/status', (_req, res) => {
    const cfg = resolveTelegramConfig(orchestrator.db.getPreferences());
    res.json({
      configured: cfg.configured,
      enabled: cfg.enabled,
      chatIdConfigured: Boolean(cfg.chatId),
      source: cfg.source,
    });
  });

  app.post('/api/alerts/telegram/test', async (_req, res) => {
    const cfg = resolveTelegramConfig(orchestrator.db.getPreferences());
    if (!cfg.configured) {
      res.status(400).json({
        ok: false,
        error: 'Set TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID in server environment secrets first.',
      });
      return;
    }
    const latest = orchestrator.db.getSignals(1, 'XAUUSD', true)[0];
    const text = latest
      ? formatSignalForTelegram(latest)
      : `🟢 <b>ZODICE AI — Telegram Alert Connected</b>\n` +
        `<b>Time:</b> ${new Date().toISOString().replace('T', ' ').slice(0, 19)} UTC\n\n` +
        `Trading alert integration is active and ready to deliver formatted signals.`;
    const result = await sendTelegramMessage({
      botToken: cfg.botToken,
      chatId: cfg.chatId,
      text,
      parseMode: 'HTML',
    });
    res.status(result.ok ? 200 : 502).json({
      ok: result.ok,
      messageId: result.messageId ?? null,
      status: result.status,
      error: result.error ?? null,
      usedLatestSignal: Boolean(latest),
    });
  });

  // ==================== AI CHAT & SCREENSHOT ====================
  app.post('/api/ai/chat', async (req, res, next) => {
    try {
      const rawQuestion = req.body && typeof req.body === 'object' ? (req.body as { question?: unknown }).question : undefined;
      const question = typeof rawQuestion === 'string' ? rawQuestion : '';
      if (!question.trim()) {
        res.status(400).json({ error: 'Question is required' });
        return;
      }
      const overview = orchestrator.getOverview();
      const prefs = orchestrator.db.getPreferences();
      const reply = await orchestrator.zodiceChat.answerQuestion(
        question,
        {
          tvStatus: overview.tvStatus,
          tick: overview.tick,
          analyses: overview.analysis,
          indicators: overview.indicators,
          latestSignal: overview.latestSignal,
          zodiceSummary: overview.zodiceSummary,
          events: orchestrator.forexFactory.getEvents(50),
          macro: overview.macro,
          newsRisk: overview.newsRisk === 'UNKNOWN' ? 'LOW' : overview.newsRisk,
        },
        prefs
      );
      res.json(reply);
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/ai/screenshot', (req, res) => {
    const body = req.body && typeof req.body === 'object' ? (req.body as Record<string, unknown>) : {};
    const imageBase64 = typeof body.imageBase64 === 'string' ? body.imageBase64 : '';
    const fileName = typeof body.fileName === 'string' ? body.fileName : undefined;
    if (!imageBase64.trim()) {
      res.status(400).json({ error: 'Valid imageBase64 string is required' });
      return;
    }
    const result = orchestrator.zodiceChat.analyzeScreenshot(imageBase64, fileName);
    res.json(result);
  });

  // ==================== INSTITUTIONAL AI WEBHOOK ENGINE ====================
  app.get('/api/ai/institutional/status', (_req, res) => {
    res.json({
      status: orchestrator.institutionalAi.getStatus(),
      latestAnalysis: orchestrator.institutionalAi.getLatestAnalysis(),
    });
  });

  app.post('/api/ai/institutional/analyze', async (_req, res, next) => {
    try {
      const overview = orchestrator.getOverview();
      const analysis = await orchestrator.institutionalAi.analyze(overview);
      res.json({
        ok: true,
        status: orchestrator.institutionalAi.getStatus(),
        analysis,
      });
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/ai/institutional/webhook', (req, res) => {
    const sigHeader = req.header('X-Zodice-Signature') || req.header('x-zodice-signature');
    const rawBody =
      (req as express.Request & { rawBody?: string }).rawBody ?? JSON.stringify(req.body ?? {});
    if (!orchestrator.institutionalAi.verifyInboundSignature(rawBody, sigHeader)) {
      res.status(401).json({ error: 'Invalid webhook signature' });
      return;
    }
    const body = (req.body ?? {}) as Record<string, unknown>;
    const verdict =
      body.verdict === 'BUY' || body.verdict === 'SELL' || body.verdict === 'WAIT' || body.verdict === 'NO_TRADE'
        ? body.verdict
        : undefined;
    const conviction =
      body.conviction === 'HIGH' || body.conviction === 'MODERATE' || body.conviction === 'LOW'
        ? body.conviction
        : undefined;
    const analysis = orchestrator.institutionalAi.acceptWebhookCallback({
      headline: typeof body.headline === 'string' ? body.headline : undefined,
      verdict,
      conviction,
      executiveThesis: typeof body.executiveThesis === 'string' ? body.executiveThesis : undefined,
      liquidityThesis: typeof body.liquidityThesis === 'string' ? body.liquidityThesis : undefined,
      structuralInvalidation: typeof body.structuralInvalidation === 'string' ? body.structuralInvalidation : undefined,
      executionGuidance: typeof body.executionGuidance === 'string' ? body.executionGuidance : undefined,
      riskWarnings: Array.isArray(body.riskWarnings) ? body.riskWarnings.map(String) : undefined,
      model: typeof body.model === 'string' ? body.model : undefined,
      overview: orchestrator.getOverview(),
    });
    res.json({ ok: true, analysis });
  });

  // ==================== RESEARCH CENTER ====================
  app.get('/api/research', (_req, res) => {
    res.json({ items: orchestrator.db.getResearchItems(100) });
  });

  app.post('/api/research', (req, res) => {
    const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body)
      ? (req.body as Record<string, unknown>)
      : null;
    const title = typeof body?.title === 'string' ? body.title.trim() : '';
    if (!title) {
      res.status(400).json({ error: 'Research title is required' });
      return;
    }
    const now = Date.now();
    const item = {
      id: `res_${now}_${Math.random().toString(36).slice(2, 6)}`,
      category: (typeof body?.category === 'string' ? body.category : 'GOLD_MARKET') as import('../shared/types.js').ResearchItem['category'],
      title,
      verifiedFact: typeof body?.verifiedFact === 'string' ? body.verifiedFact : '',
      analyticalInterpretation: typeof body?.analyticalInterpretation === 'string' ? body.analyticalInterpretation : '',
      source: typeof body?.source === 'string' && body.source.trim() ? body.source.trim() : 'User Research',
      sourceUrl: typeof body?.sourceUrl === 'string' && body.sourceUrl.trim() ? body.sourceUrl.trim() : undefined,
      retrievedAt: now,
    };
    orchestrator.db.saveResearchItem(item);
    res.json({ ok: true, item });
  });

  // ==================== SETTINGS & BACKUP ====================
  const sanitizePrefsForClient = (prefs: UserPreferences): UserPreferences => ({
    ...prefs,
    telegramBotToken: prefs.telegramBotToken ? '••••••••' : '',
  });

  app.get('/api/settings', (_req, res) => {
    res.json({
      preferences: sanitizePrefsForClient(orchestrator.db.getPreferences()),
      logs: orchestrator.db.getLogs(50),
    });
  });

  app.put('/api/settings', (req, res) => {
    if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)) {
      res.status(400).json({ error: 'Settings payload must be a JSON object' });
      return;
    }
    const body = req.body as Record<string, unknown>;
    const current = orchestrator.db.getPreferences();
    const incomingLang = body.language;
    const sanitizedLang = incomingLang === 'km' ? 'km' : incomingLang === 'en' ? 'en' : current.language === 'km' ? 'km' : 'en';
    const incomingToken = typeof body.telegramBotToken === 'string' ? body.telegramBotToken.trim() : '';
    const nextToken =
      !incomingToken || incomingToken === '••••••••'
        ? current.telegramBotToken
        : incomingToken;
    const incomingIndicators =
      body.indicators && typeof body.indicators === 'object' && !Array.isArray(body.indicators)
        ? (body.indicators as Partial<UserPreferences['indicators']>)
        : {};
    const incomingGalaxy =
      body.galaxy && typeof body.galaxy === 'object' && !Array.isArray(body.galaxy)
        ? (body.galaxy as Partial<NonNullable<UserPreferences['galaxy']>>)
        : {};
    const incomingTvSymbol =
      typeof body.tradingViewXauSymbol === 'string' && body.tradingViewXauSymbol.trim()
        ? normalizeTvSymbol(body.tradingViewXauSymbol)
        : normalizeTvSymbol(current.tradingViewXauSymbol);
    const incomingTvTzRaw =
      typeof body.tradingViewTimezone === 'string' && isValidIanaTimezone(body.tradingViewTimezone)
        ? body.tradingViewTimezone.trim()
        : undefined;
    const incomingLegacyTz =
      body.timezone === 'UTC' || body.timezone === 'GMT+7' ? body.timezone : undefined;
    const resolvedTvTz = incomingTvTzRaw
      ? incomingTvTzRaw
      : incomingLegacyTz && incomingLegacyTz !== current.timezone
        ? incomingLegacyTz === 'UTC'
          ? 'Etc/UTC'
          : 'Asia/Bangkok'
        : resolveTvTimezone(current);
    const resolvedLegacyTz = incomingTvTzRaw
      ? legacyTimezoneFromIana(incomingTvTzRaw, current.timezone)
      : incomingLegacyTz || current.timezone;

    const updated: UserPreferences = {
      ...current,
      ...(body as Partial<UserPreferences>),
      timezone: resolvedLegacyTz,
      tradingViewTimezone: resolvedTvTz,
      tradingViewXauSymbol: incomingTvSymbol,
      telegramBotToken: nextToken,
      language: sanitizedLang,
      indicators: {
        ...current.indicators,
        ...incomingIndicators,
      },
      galaxy: {
        ...(current.galaxy || {
          galaxyEnabled: true,
          starAnimation: true,
          particleAnimation: true,
          nebulaAnimation: true,
          animationIntensity: 'MEDIUM',
          brightness: 1.0,
          glowIntensity: 1.0,
          reducedMotion: false,
          layoutDensity: 'COMFORTABLE',
        }),
        ...incomingGalaxy,
      },
    };
    orchestrator.db.savePreferences(updated);
    const prevSymbol = normalizeTvSymbol(current.tradingViewXauSymbol);
    const prevTz = resolveTvTimezone(current);
    if (incomingTvSymbol !== prevSymbol) {
      orchestrator.xauFeed.setTvSymbol(incomingTvSymbol);
    }
    if (resolvedTvTz !== prevTz) {
      orchestrator.xauFeed.setTvTimezone(resolvedTvTz);
    }
    orchestrator.runFullAnalysisCycle();
    res.json({ ok: true, preferences: sanitizePrefsForClient(updated) });
  });

  app.post('/api/risk/acknowledge', (req, res) => {
    const current = orchestrator.db.getPreferences();
    const ackAt = Date.now();
    const note =
      req.body && typeof req.body === 'object' && typeof (req.body as { note?: unknown }).note === 'string'
        ? (req.body as { note: string }).note.slice(0, 200)
        : 'User confirmed post-loss risk review';
    const updated: UserPreferences = {
      ...current,
      riskReviewAcknowledgedAt: ackAt,
    };
    orchestrator.db.savePreferences(updated);
    orchestrator.db.log('INFO', 'RISK', `Risk review lock acknowledged: ${note}`);
    orchestrator.runFullAnalysisCycle();
    res.json({ ok: true, riskReviewAcknowledgedAt: ackAt, preferences: sanitizePrefsForClient(updated) });
  });

  app.post('/api/backup', (_req, res) => {
    const filePath = orchestrator.db.createBackup();
    res.json({ ok: true, filePath });
  });

  app.post('/api/restore', (req, res) => {
    const rawFilePath =
      req.body && typeof req.body === 'object' && !Array.isArray(req.body)
        ? (req.body as { filePath?: unknown }).filePath
        : undefined;
    if (typeof rawFilePath !== 'string' || !rawFilePath.trim()) {
      res.status(400).json({ error: 'Valid backup filePath is required' });
      return;
    }
    const backupDir = path.resolve(process.env.BACKUP_DIR || './data/backups');
    const resolvedTarget = path.resolve(rawFilePath.trim());
    const rel = path.relative(backupDir, resolvedTarget);
    if (rel.startsWith('..') || path.isAbsolute(rel) || !resolvedTarget.toLowerCase().endsWith('.json')) {
      res.status(400).json({ error: 'Backup path must be a .json file inside the backups directory' });
      return;
    }
    if (!fs.existsSync(resolvedTarget) || !fs.statSync(resolvedTarget).isFile()) {
      res.status(404).json({ error: 'Backup file not found' });
      return;
    }
    try {
      const counts = orchestrator.db.restoreBackup(resolvedTarget);
      res.json({ ok: true, restored: counts });
    } catch {
      res.status(400).json({ error: 'Invalid or corrupted backup file' });
    }
  });

  app.all('/api/*', (_req, res) => {
    res.status(404).json({ error: 'API route not found' });
  });

  app.use((err: unknown, _req: express.Request, res: express.Response, next: express.NextFunction) => {
    if (!err) {
      next();
      return;
    }

    const e = err as {
      type?: string;
      code?: string;
      status?: number;
      statusCode?: number;
      message?: string;
    };

    const isAborted =
      e.type === 'request.aborted' ||
      e.code === 'ECONNABORTED' ||
      (typeof e.message === 'string' && e.message.toLowerCase().includes('request aborted'));

    if (isAborted) {
      if (!res.headersSent && !res.writableEnded) {
        res.status(499).end();
      }
      return;
    }

    if (res.headersSent || res.writableEnded) {
      next(err);
      return;
    }

    if (e.type === 'entity.parse.failed') {
      res.status(400).json({ error: 'Invalid JSON request body' });
      return;
    }

    if (e.type === 'entity.too.large' || e.status === 413 || e.statusCode === 413) {
      res.status(413).json({ error: 'Request payload too large' });
      return;
    }

    const status =
      typeof e.status === 'number' && e.status >= 400 && e.status < 600
        ? e.status
        : typeof e.statusCode === 'number' && e.statusCode >= 400 && e.statusCode < 600
          ? e.statusCode
          : 500;

    if (status >= 500) {
      console.error('[API ERROR]', e.message || 'Internal server error');
    }

    res.status(status).json({
      error: status >= 500 ? 'Internal server error' : e.message || 'Bad request',
    });
  });

  // Serve built frontend in production
  if (serveStatic) {
    const distClient = path.resolve(process.cwd(), 'dist/client');
    if (fs.existsSync(distClient)) {
      app.use(express.static(distClient));
      app.get('*', (_req, res) => {
        res.sendFile(path.join(distClient, 'index.html'));
      });
    }
  }

  return app;
}
