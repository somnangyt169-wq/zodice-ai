import express from 'express';
import cors from 'cors';
import path from 'node:path';
import fs from 'node:fs';
import type { MarketSymbol, Timeframe, TradeSource, UserPreferences } from '../shared/types.js';
import type { PlatformOrchestrator } from './services/orchestrator.js';
import { routeStrategies } from './engines/strategyRouter.js';

export function createApp(orchestrator: PlatformOrchestrator): express.Express {
  const app = express();
  app.use(cors());
  app.use(express.json({ limit: '12mb' }));

  app.get('/api/health', (_req, res) => {
    res.json({
      ok: true,
      product: 'ZODICE AI — SMART TRADING INTELLIGENCE (TRADINGVIEW ONLY)',
      tvState: orchestrator.xauFeed.getStatus().state,
      feedStatus: orchestrator.xauFeed.getStatus().feedStatus,
      btcTvState: orchestrator.btcFeed.getStatus().state,
      zeroApiKeysRequired: true,
      timestamp: Date.now(),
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
      btcStatus: orchestrator.btcFeed.getStatus(),
      btcTick: orchestrator.btcFeed.getTick(),
      intervals: orchestrator.xauFeed.getIntervalMapping(),
    });
  });

  app.get('/api/tv/intervals', (_req, res) => {
    res.json({
      xauusd: orchestrator.xauFeed.getIntervalMapping(),
      btcusdt: orchestrator.btcFeed.getIntervalMapping(),
      xauFreshness: {
        H4: orchestrator.xauFeed.getTimeframeFreshness('H4'),
        H1: orchestrator.xauFeed.getTimeframeFreshness('H1'),
        M30: orchestrator.xauFeed.getTimeframeFreshness('M30'),
        M15: orchestrator.xauFeed.getTimeframeFreshness('M15'),
        M5: orchestrator.xauFeed.getTimeframeFreshness('M5'),
        M1: orchestrator.xauFeed.getTimeframeFreshness('M1'),
      },
      btcFreshness: {
        H4: orchestrator.btcFeed.getTimeframeFreshness('H4'),
        H1: orchestrator.btcFeed.getTimeframeFreshness('H1'),
        M30: orchestrator.btcFeed.getTimeframeFreshness('M30'),
        M15: orchestrator.btcFeed.getTimeframeFreshness('M15'),
        M5: orchestrator.btcFeed.getTimeframeFreshness('M5'),
        M1: orchestrator.btcFeed.getTimeframeFreshness('M1'),
      },
    });
  });

  app.get('/api/tv/candles', (req, res) => {
    const tf = (String(req.query.tf || 'M15').toUpperCase() as Timeframe);
    const symbol = String(req.query.symbol || 'XAUUSD').toUpperCase();
    if (!['H4', 'H1', 'M30', 'M15', 'M5', 'M1'].includes(tf)) {
      res.status(400).json({ error: 'Invalid timeframe. Supported: H4, H1, M30, M15, M5, M1' });
      return;
    }
    if (symbol === 'BTCUSDT' || symbol === 'BTCUSD' || symbol === 'BTC') {
      const btcOv = orchestrator.getBtcOverview();
      res.json({
        timeframe: tf,
        symbol: 'BTCUSDT',
        candles: orchestrator.btcFeed.getCandles(tf),
        indicators: btcOv.indicators[tf],
        analysis: btcOv.analysis[tf],
      });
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
    const symbol = String(req.query.symbol || req.body?.symbol || 'XAUUSD').toUpperCase();
    if (symbol === 'BTCUSDT' || symbol === 'BTCUSD' || symbol === 'BTC') {
      orchestrator.btcFeed.ingest(req.body);
      res.json({ ok: true, status: orchestrator.btcFeed.getStatus() });
      return;
    }
    orchestrator.xauFeed.ingest(req.body);
    res.json({ ok: true, status: orchestrator.xauFeed.getStatus() });
  });

  app.post('/api/tv/webhook', (req, res) => {
    const rawSym = String(req.body?.symbol || req.body?.ticker || 'XAUUSD').toUpperCase();
    if (rawSym.includes('BTC')) {
      orchestrator.btcFeed.ingestWebhook(req.body);
      const btcOverview = orchestrator.runBtcAnalysisCycle();
      res.json({ ok: true, market: 'BTCUSDT', status: orchestrator.btcFeed.getStatus(), overview: btcOverview });
      return;
    }
    orchestrator.xauFeed.ingestWebhook(req.body);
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
    const overview = orchestrator.runFullAnalysisCycle(true);
    res.json({ ok: true, mode: 'HISTORICAL_REPLAY', overview });
  });

  // ==================== SIGNALS & ANALYSIS ====================
  app.get('/api/signals', (req, res) => {
    const limit = Number(req.query.limit || 50);
    const symbolParam = req.query.symbol ? String(req.query.symbol).toUpperCase() : undefined;
    const symbol: MarketSymbol | undefined =
      symbolParam === 'BTCUSDT' ? 'BTCUSDT' : symbolParam === 'XAUUSD' ? 'XAUUSD' : undefined;
    if (symbol === 'BTCUSDT') {
      const btcOverview = orchestrator.getBtcOverview();
      res.json({
        signals: orchestrator.db.getSignals(limit, 'BTCUSDT'),
        zodiceSummary: btcOverview.zodiceSummary,
        signalPerformance: btcOverview.signalPerformance,
      });
      return;
    }
    const overview = orchestrator.getOverview();
    res.json({
      signals: orchestrator.db.getSignals(limit, symbol),
      zodiceSummary: overview.zodiceSummary,
      signalPerformance: overview.signalPerformance,
    });
  });

  app.post('/api/signals/analyze', (req, res) => {
    const startedAt = Date.now();
    const symbolParam = String(req.query.symbol || req.body?.symbol || 'XAUUSD').toUpperCase();
    if (symbolParam === 'BTCUSDT') {
      const bal = req.body?.accountBalanceUsd !== undefined ? Number(req.body.accountBalanceUsd) : null;
      const btcOverview = orchestrator.runBtcAnalysisCycle(true, bal);
      res.json({
        symbol: 'BTCUSDT',
        analyzedAt: Date.now(),
        analysisDurationMs: Date.now() - startedAt,
        signal: btcOverview.latestSignal,
        zodiceSummary: btcOverview.zodiceSummary,
        signalPerformance: btcOverview.signalPerformance,
        btcOverview,
      });
      return;
    }
    const overview = orchestrator.runFullAnalysisCycle(true);
    res.json({
      symbol: 'XAUUSD',
      analyzedAt: Date.now(),
      analysisDurationMs: Date.now() - startedAt,
      signal: overview.latestSignal,
      zodiceSummary: overview.zodiceSummary,
      signalPerformance: overview.signalPerformance,
      overview,
    });
  });

  // ==================== BTCUSDT MULTI-ASSET ENDPOINTS ====================
  app.get('/api/btc/overview', (_req, res) => {
    res.json(orchestrator.getBtcOverview());
  });

  app.get('/api/btc/status', (_req, res) => {
    res.json({
      status: orchestrator.btcFeed.getStatus(),
      tick: orchestrator.btcFeed.getTick(),
      symbolSpec: orchestrator.btcFeed.getSymbolSpec(),
    });
  });

  app.get('/api/btc/candles', (req, res) => {
    const tf = String(req.query.tf || 'M15').toUpperCase() as Timeframe;
    if (!['H4', 'H1', 'M30', 'M15', 'M5', 'M1'].includes(tf)) {
      res.status(400).json({ error: 'Invalid timeframe. Supported: H4, H1, M30, M15, M5, M1' });
      return;
    }
    const btcOverview = orchestrator.getBtcOverview();
    res.json({
      timeframe: tf,
      candles: orchestrator.btcFeed.getCandles(tf),
      indicators: btcOverview.indicators[tf],
      analysis: btcOverview.analysis[tf],
    });
  });

  app.post('/api/btc/ingest', (req, res) => {
    orchestrator.btcFeed.ingest(req.body);
    res.json({ ok: true, status: orchestrator.btcFeed.getStatus() });
  });

  app.get('/api/btc/news', (_req, res) => {
    const bundle = orchestrator.btcNews.getNews(orchestrator.forexFactory.getEvents());
    res.json(bundle);
  });

  app.post('/api/btc/news/refresh', async (_req, res) => {
    await orchestrator.btcNews.refresh();
    res.json(orchestrator.btcNews.getNews(orchestrator.forexFactory.getEvents()));
  });

  app.get('/api/scanner', (_req, res) => {
    res.json(orchestrator.getMarketScanner());
  });

  // ==================== V3 API REGISTRY, GOLD/BTC INTEL & VALIDATION ====================
  app.get('/api/providers', (_req, res) => {
    res.json({
      providers: orchestrator.apiRegistry.getAllStatuses(),
      xauValidation: orchestrator.getOverview().marketValidation ?? null,
      btcValidation: orchestrator.getBtcOverview().marketValidation ?? null,
    });
  });

  app.post('/api/providers/refresh', async (_req, res) => {
    await orchestrator.refreshV3ExternalIntelligence();
    orchestrator.runFullAnalysisCycle();
    orchestrator.runBtcAnalysisCycle();
    res.json(orchestrator.getV3IntelligenceBundle());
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
    const symbolParam = String(req.query.symbol || 'ALL').toUpperCase();
    const symbol = symbolParam === 'XAUUSD' || symbolParam === 'BTCUSDT' ? (symbolParam as MarketSymbol) : 'ALL';
    const dirParam = String(req.query.direction || 'ALL').toUpperCase();
    const direction = dirParam === 'BUY' || dirParam === 'SELL' ? dirParam : 'ALL';
    const date = req.query.date ? String(req.query.date) : undefined;
    const signals = orchestrator.db.getSignals(500);
    res.json(orchestrator.performanceEngine.computeDailyReport(signals, { date, timezone: tz, symbol, direction }));
  });

  app.get('/api/reports/weekly', (req, res) => {
    const prefs = orchestrator.db.getPreferences();
    const tz = (req.query.tz === 'UTC' || req.query.tz === 'GMT+7' ? req.query.tz : prefs.timezone) as 'UTC' | 'GMT+7';
    const symbolParam = String(req.query.symbol || 'ALL').toUpperCase();
    const symbol = symbolParam === 'XAUUSD' || symbolParam === 'BTCUSDT' ? (symbolParam as MarketSymbol) : 'ALL';
    const dirParam = String(req.query.direction || 'ALL').toUpperCase();
    const direction = dirParam === 'BUY' || dirParam === 'SELL' ? dirParam : 'ALL';
    const outParam = String(req.query.outcome || 'ALL').toUpperCase();
    const outcome = outParam === 'WIN' || outParam === 'LOSS' || outParam === 'BREAKEVEN' ? outParam : 'ALL';
    const signals = orchestrator.db.getSignals(500);
    res.json(orchestrator.performanceEngine.computeSevenDayReport(signals, { timezone: tz, symbol, direction, outcome }));
  });

  app.get('/api/review', (req, res) => {
    const symbolParam = String(req.query.symbol || 'ALL').toUpperCase();
    const signals =
      symbolParam === 'XAUUSD' || symbolParam === 'BTCUSDT'
        ? orchestrator.db.getSignals(500, symbolParam as MarketSymbol)
        : orchestrator.db.getSignals(500);
    res.json(orchestrator.performanceEngine.computeTradeReview(signals));
  });

  app.get('/api/performance/timeframes', (req, res) => {
    const symbolParam = String(req.query.symbol || 'ALL').toUpperCase();
    const marketFilter: 'ALL' | MarketSymbol =
      symbolParam === 'XAUUSD' || symbolParam === 'BTCUSDT' ? (symbolParam as MarketSymbol) : 'ALL';
    const signals = orchestrator.db.getSignals(500);
    res.json(orchestrator.performanceEngine.computeTimeframePerformance(signals, marketFilter));
  });

  app.get('/api/strategies', (req, res) => {
    const symbolParam = String(req.query.symbol || 'XAUUSD').toUpperCase();
    const market: MarketSymbol = symbolParam === 'BTCUSDT' ? 'BTCUSDT' : 'XAUUSD';
    const signals = orchestrator.db.getSignals(500, market);
    const strategyPerformance = orchestrator.performanceEngine.computeStrategyPerformance(signals);
    if (market === 'BTCUSDT') {
      const btc = orchestrator.getBtcOverview();
      const router = routeStrategies({
        market: 'BTCUSDT',
        dataQuality: btc.feedStatus.feedStatus,
        newsRisk: 'LOW',
        analyses: btc.analysis,
        indicators: btc.indicators,
        livePrice: btc.tick?.last ?? 0,
      });
      res.json({ market, router, strategyPerformance });
      return;
    }
    const ov = orchestrator.getOverview();
    const router = routeStrategies({
      market: 'XAUUSD',
      dataQuality: ov.tvStatus.feedStatus,
      newsRisk: ov.newsRisk,
      analyses: ov.analysis,
      indicators: ov.indicators,
      livePrice: ov.tick?.bid ?? 0,
    });
    res.json({ market, router, strategyPerformance });
  });

  // ==================== BACKTEST ====================
  app.post('/api/backtest', (req, res) => {
    const symbolParam = String(req.query.symbol || req.body?.symbol || 'XAUUSD').toUpperCase();
    const m5Candles = req.body?.candles?.length
      ? req.body.candles
      : symbolParam === 'BTCUSDT'
        ? orchestrator.btcFeed.getCandles('M5')
        : orchestrator.xauFeed.getCandles('M5');
    if (!m5Candles || m5Candles.length < 250) {
      res.status(400).json({
        error: `At least 250 M5 candles are required to run a genuine 4-timeframe ${symbolParam} backtest.`,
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
    });
  });

  app.post('/api/news/refresh', async (_req, res) => {
    const status = await orchestrator.forexFactory.refresh();
    res.json({
      status,
      events: orchestrator.forexFactory.getEvents(100),
    });
  });

  app.post('/api/news/manual', (req, res) => {
    const ev = orchestrator.forexFactory.addManualEvent(req.body);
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
    const source = req.query.source as TradeSource | undefined;
    const symbolParam = req.query.symbol ? String(req.query.symbol).toUpperCase() : undefined;
    const symbol: MarketSymbol | undefined =
      symbolParam === 'BTCUSDT' ? 'BTCUSDT' : symbolParam === 'XAUUSD' ? 'XAUUSD' : undefined;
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
    const trade = orchestrator.tradeJournal.recordTrade(req.body);
    res.json({ ok: true, trade });
  });

  app.post('/api/trades/:id/close', (req, res) => {
    const closed = orchestrator.tradeJournal.closeTrade(
      req.params.id,
      Number(req.body.exitPrice)
    );
    if (!closed) {
      res.status(404).json({ error: 'Trade not found' });
      return;
    }
    res.json({ ok: true, trade: closed });
  });

  // ==================== ALERTS ====================
  app.get('/api/alerts', (_req, res) => {
    res.json({ alerts: orchestrator.db.getAlerts(100) });
  });

  app.post('/api/alerts/read-all', (_req, res) => {
    orchestrator.db.markAllAlertsRead();
    res.json({ ok: true });
  });

  // ==================== AI CHAT & SCREENSHOT ====================
  app.post('/api/ai/chat', async (req, res) => {
    const question = String(req.body.question || '');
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
        newsRisk: overview.newsRisk,
      },
      prefs
    );
    res.json(reply);
  });

  app.post('/api/ai/screenshot', (req, res) => {
    const { imageBase64, fileName } = req.body as {
      imageBase64?: string;
      fileName?: string;
    };
    if (!imageBase64) {
      res.status(400).json({ error: 'imageBase64 is required' });
      return;
    }
    const result = orchestrator.zodiceChat.analyzeScreenshot(imageBase64, fileName);
    res.json(result);
  });

  // ==================== RESEARCH CENTER ====================
  app.get('/api/research', (_req, res) => {
    res.json({ items: orchestrator.db.getResearchItems(100) });
  });

  app.post('/api/research', (req, res) => {
    const now = Date.now();
    const item = {
      id: `res_${now}_${Math.random().toString(36).slice(2, 6)}`,
      category: req.body.category || 'GOLD_MARKET',
      title: String(req.body.title || 'Research Note'),
      verifiedFact: String(req.body.verifiedFact || ''),
      analyticalInterpretation: String(req.body.analyticalInterpretation || ''),
      source: String(req.body.source || 'User Research'),
      sourceUrl: req.body.sourceUrl ? String(req.body.sourceUrl) : undefined,
      retrievedAt: now,
    };
    orchestrator.db.saveResearchItem(item);
    res.json({ ok: true, item });
  });

  // ==================== SETTINGS & BACKUP ====================
  app.get('/api/settings', (_req, res) => {
    res.json({
      preferences: orchestrator.db.getPreferences(),
      logs: orchestrator.db.getLogs(50),
    });
  });

  app.put('/api/settings', (req, res) => {
    const current = orchestrator.db.getPreferences();
    const incomingLang = req.body?.language;
    const sanitizedLang = incomingLang === 'km' ? 'km' : incomingLang === 'en' ? 'en' : current.language === 'km' ? 'km' : 'en';
    const updated: UserPreferences = {
      ...current,
      ...req.body,
      language: sanitizedLang,
      indicators: {
        ...current.indicators,
        ...(req.body.indicators || {}),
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
        ...(req.body.galaxy || {}),
      },
    };
    orchestrator.db.savePreferences(updated);
    if (updated.tradingViewXauSymbol && updated.tradingViewXauSymbol !== current.tradingViewXauSymbol) {
      orchestrator.xauFeed.setTvSymbol(updated.tradingViewXauSymbol);
    }
    if (updated.tradingViewBtcSymbol && updated.tradingViewBtcSymbol !== current.tradingViewBtcSymbol) {
      orchestrator.btcFeed.setTvSymbol(updated.tradingViewBtcSymbol);
    }
    orchestrator.runFullAnalysisCycle();
    orchestrator.runBtcAnalysisCycle();
    res.json({ ok: true, preferences: updated });
  });

  app.post('/api/risk/acknowledge', (req, res) => {
    const current = orchestrator.db.getPreferences();
    const ackAt = Date.now();
    const note = typeof req.body?.note === 'string' ? req.body.note.slice(0, 200) : 'User confirmed post-loss risk review';
    const updated: UserPreferences = {
      ...current,
      riskReviewAcknowledgedAt: ackAt,
    };
    orchestrator.db.savePreferences(updated);
    orchestrator.db.log('INFO', 'RISK', `Risk review lock acknowledged: ${note}`);
    orchestrator.runFullAnalysisCycle();
    orchestrator.runBtcAnalysisCycle();
    res.json({ ok: true, riskReviewAcknowledgedAt: ackAt, preferences: updated });
  });

  app.post('/api/backup', (_req, res) => {
    const filePath = orchestrator.db.createBackup();
    res.json({ ok: true, filePath });
  });

  app.post('/api/restore', (req, res) => {
    const { filePath } = req.body as { filePath?: string };
    if (!filePath || !fs.existsSync(filePath)) {
      res.status(400).json({ error: 'Valid backup filePath is required' });
      return;
    }
    const counts = orchestrator.db.restoreBackup(filePath);
    res.json({ ok: true, restored: counts });
  });

  // Serve built frontend in production
  const distClient = path.resolve(process.cwd(), 'dist/client');
  if (fs.existsSync(distClient)) {
    app.use(express.static(distClient));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distClient, 'index.html'));
    });
  }

  return app;
}
