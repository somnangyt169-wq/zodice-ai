import { EventEmitter } from 'node:events';
import type {
  BtcIntelligenceReport,
  BtcOverviewPayload,
  BtcRiskMetrics,
  GoldIntelligenceReport,
  IndicatorSnapshot,
  MacroAssessment,
  MarketDataValidationResult,
  MarketScannerPayload,
  SignalRecord,
  SystemOverviewPayload,
  Timeframe,
  TimeframeAnalysis,
  V3IntelligenceBundle,
  ZodiceDecisionSummary,
} from '../../shared/types.js';
import type { AppDatabase } from '../db/database.js';
import { TradingViewMarketService } from '../data/tradingview/tradingViewService.js';
import { BtcIntelligenceEngine } from '../engines/btc/btcIntelligenceEngine.js';
import { BtcSpecialIntelligenceEngine } from '../engines/btc/btcSpecialEngine.js';
import { BacktestEngine } from '../engines/backtestEngine.js';
import { ChartAnalyzerEngine } from '../engines/chartAnalyzerEngine.js';
import { GoldIntelligenceEngine } from '../engines/gold/goldIntelligenceEngine.js';
import { IndicatorEngine } from '../engines/indicatorEngine.js';
import { LearningEngine } from '../engines/learningEngine.js';
import { LossAnalysisEngine } from '../engines/lossAnalysisEngine.js';
import { PerformanceEngine } from '../engines/performanceEngine.js';
import { ZodiceChatService } from '../engines/zodiceChatService.js';
import { ZodiceIntelligenceEngine } from '../engines/zodiceIntelligence.js';
import { BtcNewsEngine } from '../intelligence/btcNewsEngine.js';
import { buildMarketScannerPayload } from '../intelligence/marketScanner.js';
import { AlertService } from './alertService.js';
import { ApiProviderRegistry } from './apiRegistry.js';
import { ForexFactoryService } from './forexFactoryService.js';
import { MacroService } from './macroService.js';
import { MarketDataVerificationService, type ReferencePriceQuote } from './marketVerificationService.js';
import { MultiSourceNewsService, evaluateNewsBlackout } from './multiSourceNewsService.js';
import { SessionService } from './sessionService.js';
import { TradeJournalService } from './tradeJournalService.js';

export class PlatformOrchestrator extends EventEmitter {
  public readonly xauFeed: TradingViewMarketService;
  public readonly btcFeed: TradingViewMarketService;
  public readonly forexFactory: ForexFactoryService;
  public readonly btcNews: BtcNewsEngine;
  public readonly macroService: MacroService;
  public readonly sessionService: SessionService;
  public readonly alertService: AlertService;
  public readonly tradeJournal: TradeJournalService;
  public readonly indicatorEngine: IndicatorEngine;
  public readonly chartAnalyzer: ChartAnalyzerEngine;
  public readonly zodiceEngine: ZodiceIntelligenceEngine;
  public readonly btcEngine: BtcIntelligenceEngine;
  public readonly zodiceChat: ZodiceChatService;
  public readonly performanceEngine: PerformanceEngine;
  public readonly backtestEngine: BacktestEngine;
  public readonly learningEngine: LearningEngine;
  public readonly apiRegistry: ApiProviderRegistry;
  public readonly marketVerification: MarketDataVerificationService;
  public readonly multiSourceNews: MultiSourceNewsService;
  public readonly goldIntelEngine: GoldIntelligenceEngine;
  public readonly btcSpecialEngine: BtcSpecialIntelligenceEngine;
  private readonly lossReplayEngine: LossAnalysisEngine;

  private lastXauRef: ReferencePriceQuote | null = null;
  private lastBtcRef: ReferencePriceQuote | null = null;
  private lastXauValidation: MarketDataValidationResult | null = null;
  private lastBtcValidation: MarketDataValidationResult | null = null;
  private lastGoldIntel: GoldIntelligenceReport | null = null;
  private lastBtcIntel: BtcIntelligenceReport | null = null;

  private indicators: Record<Timeframe, IndicatorSnapshot | null> = {
    H4: null,
    H1: null,
    M30: null,
    M15: null,
    M5: null,
    M1: null,
  };
  private analysis: Record<Timeframe, TimeframeAnalysis | null> = {
    H4: null,
    H1: null,
    M30: null,
    M15: null,
    M5: null,
    M1: null,
  };
  private tfCacheKey: Partial<Record<Timeframe, string>> = {};
  private latestSignal: SignalRecord | null = null;
  private zodiceSummary: ZodiceDecisionSummary | null = null;
  private macro: MacroAssessment;
  private lastSuccessfulAnalysisAt: number | null = null;
  private analysisTimer: NodeJS.Timeout | null = null;

  // Independent BTCUSDT state
  private btcIndicators: Record<Timeframe, IndicatorSnapshot | null> = {
    H4: null,
    H1: null,
    M30: null,
    M15: null,
    M5: null,
    M1: null,
  };
  private btcAnalysis: Record<Timeframe, TimeframeAnalysis | null> = {
    H4: null,
    H1: null,
    M30: null,
    M15: null,
    M5: null,
    M1: null,
  };
  private btcTfCacheKey: Partial<Record<Timeframe, string>> = {};
  private latestBtcSignal: SignalRecord | null = null;
  private btcSummary: ZodiceDecisionSummary | null = null;
  private latestBtcRisk: BtcRiskMetrics | null = null;
  private lastBtcAnalysisAt: number | null = null;

  constructor(public readonly db: AppDatabase) {
    super();
    const prefs = db.getPreferences();
    this.xauFeed = new TradingViewMarketService(db, {
      symbol: 'XAUUSD',
      tvSymbol: prefs.tradingViewXauSymbol || 'OANDA:XAUUSD',
      staleThresholdMs: 120000,
      defaultSpread: 0.25,
    });
    this.btcFeed = new TradingViewMarketService(db, {
      symbol: 'BTCUSDT',
      tvSymbol: prefs.tradingViewBtcSymbol || 'BINANCE:BTCUSDT',
      staleThresholdMs: 120000,
      defaultSpread: 5.0,
    });
    this.forexFactory = new ForexFactoryService(db);
    this.btcNews = new BtcNewsEngine();
    this.macroService = new MacroService(db);
    this.sessionService = new SessionService();
    this.alertService = new AlertService(db);
    this.tradeJournal = new TradeJournalService(db);
    this.indicatorEngine = new IndicatorEngine();
    this.chartAnalyzer = new ChartAnalyzerEngine();
    this.zodiceEngine = new ZodiceIntelligenceEngine(db);
    this.btcEngine = new BtcIntelligenceEngine(db);
    this.zodiceChat = new ZodiceChatService();
    this.performanceEngine = new PerformanceEngine();
    this.backtestEngine = new BacktestEngine();
    this.learningEngine = new LearningEngine(db);
    this.apiRegistry = new ApiProviderRegistry();
    this.marketVerification = new MarketDataVerificationService(this.apiRegistry);
    this.multiSourceNews = new MultiSourceNewsService(this.apiRegistry);
    this.goldIntelEngine = new GoldIntelligenceEngine();
    this.btcSpecialEngine = new BtcSpecialIntelligenceEngine(this.apiRegistry);
    this.lossReplayEngine = new LossAnalysisEngine();

    this.macro =
      db.getLatestMacroAssessment() || this.macroService.evaluateMacro(this.forexFactory.getEvents());
    const storedSignals = db.getSignals(1, 'XAUUSD');
    this.latestSignal = storedSignals[0] ?? null;
    const storedBtcSignals = db.getSignals(1, 'BTCUSDT');
    this.latestBtcSignal = storedBtcSignals[0] ?? null;

    this.wireEvents();
  }

  public start(): void {
    this.xauFeed.start();
    this.btcFeed.start();
    this.forexFactory.start();
    this.btcNews.start();
    void this.macroService.refreshLiveMacroQuotes().then(() => this.runFullAnalysisCycle());
    void this.refreshV3ExternalIntelligence();
    this.runFullAnalysisCycle();
    this.runBtcAnalysisCycle();

    this.analysisTimer = setInterval(() => {
      void this.macroService.refreshLiveMacroQuotes();
      void this.refreshV3ExternalIntelligence();
      this.runFullAnalysisCycle();
      this.runBtcAnalysisCycle();
    }, 5000);
  }

  public async refreshV3ExternalIntelligence(): Promise<void> {
    try {
      const [xauRef, btcRef] = await Promise.all([
        this.marketVerification.fetchReferenceQuote('XAUUSD'),
        this.marketVerification.fetchReferenceQuote('BTCUSDT'),
        this.btcSpecialEngine.refreshDerivativesSnapshot(),
        this.multiSourceNews.refresh(
          this.forexFactory.getEvents(50),
          this.btcNews.getNews(this.forexFactory.getEvents(50)).items
        ),
      ]);
      this.lastXauRef = xauRef;
      this.lastBtcRef = btcRef;

      const xauStatus = this.xauFeed.getStatus();
      if (xauStatus.feedStatus === 'LIVE') {
        this.apiRegistry.markSuccess('tv_market', 120, 'REALTIME');
      } else {
        this.apiRegistry.markFailure('tv_market', xauStatus.errorMessage || xauStatus.state, 'DEGRADED');
      }
      const ffEvents = this.forexFactory.getEvents(5);
      if (ffEvents.length > 0) {
        this.apiRegistry.markSuccess('forexfactory_calendar', 180, 'REALTIME');
      }
      const quotes = this.macroService.getLiveQuotes();
      if (Object.keys(quotes).length > 0) {
        this.apiRegistry.markSuccess('tv_macro_scanner', 220, 'REALTIME');
      }
    } catch {
      // Failures are recorded inside provider statuses without crashing analysis
    }
  }

  public stop(): void {
    this.xauFeed.stop();
    this.btcFeed.stop();
    this.forexFactory.stop();
    this.btcNews.stop();
    if (this.analysisTimer) {
      clearInterval(this.analysisTimer);
      this.analysisTimer = null;
    }
  }

  private wireEvents(): void {
    this.xauFeed.on('tick', (tick) => {
      this.emit('tick', tick);
      const updated = this.zodiceEngine.updateActiveSignals(tick);
      for (const sig of updated) {
        this.learningEngine.recordFromSignalStatus(sig);
        this.emit('signal_update', sig);
        void this.alertService.trigger(
          sig.status === 'TP1 HIT'
            ? 'TP1'
            : sig.status === 'TP2 HIT'
              ? 'TP2'
              : sig.status === 'TP3 HIT'
                ? 'TP3'
                : sig.status === 'STOP LOSS HIT'
                  ? 'STOP_LOSS'
                  : 'SIGNAL_INVALIDATED',
          sig.status === 'STOP LOSS HIT' ? 'WARNING' : 'INFO',
          `ZODICE ${sig.status}: ${sig.decision} XAUUSD`,
          sig.invalidationReason || sig.explanation
        );
      }

      const prefs = this.db.getPreferences();
      if (tick.spreadPoints > prefs.maxSpreadPoints) {
        void this.alertService.trigger(
          'SPREAD_WARNING',
          'WARNING',
          'High XAUUSD Spread Warning',
          `Current spread is ${tick.spreadPoints} pts (limit: ${prefs.maxSpreadPoints} pts).`,
          undefined,
          900000
        );
      }
    });

    this.xauFeed.on('status', (status) => {
      this.emit('tv_status', status);
      if (status.state === 'DISCONNECTED') {
        void this.alertService.trigger(
          'TV_DISCONNECTED',
          'CRITICAL',
          'TradingView Feed Disconnected',
          status.errorMessage || 'TradingView WebSocket connection lost.'
        );
      } else if (status.state === 'STALE DATA') {
        void this.alertService.trigger(
          'STALE_DATA',
          'WARNING',
          'Market Feed Stale Data Detected',
          status.errorMessage || 'No fresh TradingView market ticks received.',
          undefined,
          900000
        );
      }
    });

    this.xauFeed.on('candles', ({ timeframe }) => {
      this.computeTimeframe(timeframe);
      // Emit updated candles so WebSocket clients can refresh the SMC chart in real-time
      this.emit('candles', { timeframe, candles: this.xauFeed.getCandles(timeframe) });
    });

    this.forexFactory.on('events', (events) => {
      this.macro = this.macroService.evaluateMacro(events);
      this.emit('news_update', { events, macro: this.macro });
    });

    this.alertService.on('alert', (alert) => {
      this.emit('alert', alert);
    });

    // Independent BTCUSDT live event pipeline
    this.btcFeed.on('tick', (tick) => {
      this.emit('btc_tick', tick);
      const updated = this.btcEngine.updateActiveSignals(tick);
      for (const sig of updated) {
        this.emit('btc_signal_update', sig);
        if (sig.status === 'TP1 HIT' || sig.status === 'TP2 HIT' || sig.status === 'TP3 HIT' || sig.status === 'STOP LOSS HIT') {
          void this.alertService.trigger(
            sig.status === 'TP1 HIT' ? 'TP1' : sig.status === 'TP2 HIT' ? 'TP2' : sig.status === 'TP3 HIT' ? 'TP3' : 'STOP_LOSS',
            sig.status === 'STOP LOSS HIT' ? 'WARNING' : 'SUCCESS',
            `BTCUSDT ${sig.status}`,
            `${sig.decision} BTCUSDT @ $${sig.entryPrice} -> ${sig.status}`
          );
        }
      }
    });

    this.btcFeed.on('status', (status) => {
      this.emit('btc_status', status);
    });

    this.btcFeed.on('candles', ({ timeframe }) => {
      for (const tf of ['H4', 'H1', 'M30', 'M15', 'M5', 'M1'] as Timeframe[]) {
        this.computeBtcTimeframe(tf);
      }
      this.emit('btc_candles', {
        H4: this.btcFeed.getCandles('H4'),
        H1: this.btcFeed.getCandles('H1'),
        M30: this.btcFeed.getCandles('M30'),
        M15: this.btcFeed.getCandles('M15'),
        M5: this.btcFeed.getCandles('M5'),
        M1: this.btcFeed.getCandles('M1'),
        updatedTf: timeframe,
      });
    });
  }

  public computeTimeframe(tf: Timeframe, force = false): void {
    const prefs = this.db.getPreferences();
    const candles = this.xauFeed.getCandles(tf);
    if (candles.length === 0) return;

    const last = candles[candles.length - 1];
    const key = `${candles.length}:${last.time}:${last.close}:${JSON.stringify(prefs.indicators)}`;
    if (!force && this.tfCacheKey[tf] === key && this.analysis[tf]) {
      return;
    }
    this.tfCacheKey[tf] = key;

    const ind = this.indicatorEngine.compute(tf, candles, prefs.indicators);
    this.indicators[tf] = ind;
    const ana = this.chartAnalyzer.analyze(tf, candles, ind);
    this.analysis[tf] = ana;
    if (ana) {
      this.db.saveMarketAnalysis(ana);
    }
  }

  public runFullAnalysisCycle(forceSignalSave = false): SystemOverviewPayload {
    // Capture an atomic synchronized 6-TF + Tick snapshot so all 6 engines evaluate the same market state
    const tvStatus = this.xauFeed.getStatus();
    const tick = this.xauFeed.getTick();
    // Reuse cached indicator/analysis for unchanged candles to keep Analyze Now instant (4-TF: 1H, 15M, 5M, 1M)
    for (const tf of ['H1', 'M15', 'M5', 'M1'] as Timeframe[]) {
      this.computeTimeframe(tf, false);
    }
    const syncedAnalyses = { ...this.analysis };
    const syncedIndicators = { ...this.indicators };

    const events = this.forexFactory.getEvents();
    this.macro = this.macroService.evaluateMacro(events);
    const newsRisk = this.forexFactory.getNewsRisk();
    const prefs = this.db.getPreferences();

    const upcomingUsd = this.forexFactory.getUpcomingUsdEvents();
    const sessionsState = this.sessionService.computeSessions(this.xauFeed.getCandles('H1'));
    const xauValidation = this.marketVerification.validateSnapshot({
      symbol: 'XAUUSD',
      tvStatus,
      tick,
      referenceQuote: this.lastXauRef,
      tolerancePct: prefs.marketDiscrepancyTolerancePct ?? 0.5,
    });
    this.lastXauValidation = xauValidation;
    const xauBlackout = evaluateNewsBlackout('XAUUSD', events, prefs);
    const goldIntelligence = this.goldIntelEngine.evaluate({
      spotPrice: tick?.bid ?? null,
      macroService: this.macroService,
      macro: this.macro,
      events,
      sessions: sessionsState,
      analyses: syncedAnalyses,
      preferences: prefs,
    });
    this.lastGoldIntel = goldIntelligence;

    const nextEvent =
      upcomingUsd.find((e) => e.impact === 'HIGH') ??
      upcomingUsd.find((e) => e.impact === 'MEDIUM') ??
      upcomingUsd[0];
    const newsConditions = nextEvent
      ? `${nextEvent.impact} USD: ${nextEvent.title} (${nextEvent.timeUtc} UTC)`
      : 'No immediate USD high-impact events';

    const nowMs = Date.now();
    const activeSignals = this.db.getActiveSignals('XAUUSD');
    const existingActive = activeSignals.find(
      (s) =>
        (s.decision === 'BUY' || s.decision === 'SELL') &&
        (s.status === 'CONFIRMED' || s.status === 'LIVE') &&
        nowMs - s.createdAt < 2 * 3600 * 1000
    );

    // Always refresh live zodiceSummary so 5-TF cards & SMC/ICT state stay up to date on Analyze Now
    const evaluation = this.zodiceEngine.evaluate({
      tvStatus,
      tick,
      symbolSpec: this.xauFeed.getSymbolSpec(),
      analyses: syncedAnalyses,
      indicators: syncedIndicators,
      newsRisk,
      newsConditions,
      macroBias: this.macro.classification,
      preferences: prefs,
      marketValidation: xauValidation,
      newsBlackout: xauBlackout,
      goldIntelligence,
    });
    this.zodiceSummary = evaluation.summary;

    // Lock active BUY/SELL signal while fresh (< 2h) and before TP1 HIT — prevents spam while allowing 5+ setups/day!
    if (existingActive) {
      this.latestSignal = existingActive;
    } else {
      const candidate = evaluation.signal;

      const shouldPersist =
        candidate.decision === 'BUY' ||
        candidate.decision === 'SELL' ||
        !this.latestSignal ||
        this.latestSignal.decision !== candidate.decision;

      if (shouldPersist) {
        this.db.saveSignal(candidate);
        this.latestSignal = candidate;
        this.emit('signal_update', candidate);

        if (candidate.decision === 'BUY' || candidate.decision === 'SELL') {
          void this.alertService.trigger(
            candidate.decision === 'BUY' ? 'NEW_BUY' : 'NEW_SELL',
            'SUCCESS',
            `ZODICE ${candidate.decision} Signal: XAUUSD`,
            candidate.explanation,
            undefined,
            300000
          );
        }
      } else if (candidate.decision === 'WAIT' && this.latestSignal?.decision === 'WAIT') {
        // Keep in-memory WAIT explanation & 4-TF state fresh without spamming the DB
        this.latestSignal = candidate;
      }
    }

    // Always refresh live zodiceSummary so 1H/15M/5M cards, ensemble, and scenarios stay current
    // even while latestSignal holds the active trade plan.
    if (existingActive || !this.zodiceSummary) {
      const evalSummary = this.zodiceEngine.evaluate({
        tvStatus,
        tick,
        symbolSpec: this.xauFeed.getSymbolSpec(),
        analyses: syncedAnalyses,
        indicators: syncedIndicators,
        newsRisk,
        newsConditions,
        macroBias: this.macro.classification,
        preferences: prefs,
      });
      this.zodiceSummary = evalSummary.summary;
    }

    this.lastSuccessfulAnalysisAt = Date.now();
    const overview = this.getOverview();
    this.emit('overview', overview);
    return overview;
  }

  public getOverview(): SystemOverviewPayload {
    const allSignals = this.db.getSignals(500, 'XAUUSD');
    return {
      activeMarket: 'XAUUSD',
      tvStatus: this.xauFeed.getStatus(),
      tick: this.xauFeed.getTick(),
      symbolSpec: this.xauFeed.getSymbolSpec(),
      indicators: { ...this.indicators },
      analysis: { ...this.analysis },
      latestSignal: this.latestSignal,
      zodiceSummary: this.zodiceSummary,
      signalPerformance: this.performanceEngine.computeSignalPerformance(allSignals),
      upcomingEvents: this.forexFactory.getUpcomingUsdEvents(),
      macro: this.macro,
      sessions: this.sessionService.computeSessions(this.xauFeed.getCandles('H1')),
      lastSuccessfulAnalysisAt: this.lastSuccessfulAnalysisAt,
      newsRisk: this.forexFactory.getNewsRisk(),
      marketValidation: this.lastXauValidation,
      goldIntelligence: this.lastGoldIntel,
      multiSourceNews: this.multiSourceNews.getLatestReport(),
      apiProviders: this.apiRegistry.getAllStatuses(),
    };
  }

  public computeBtcTimeframe(tf: Timeframe, force = false): void {
    const prefs = this.db.getPreferences();
    const candles = this.btcFeed.getCandles(tf);
    if (candles.length === 0) return;

    const last = candles[candles.length - 1];
    const key = `btc:${candles.length}:${last.time}:${last.close}:${JSON.stringify(prefs.indicators)}`;
    if (!force && this.btcTfCacheKey[tf] === key && this.btcAnalysis[tf]) {
      return;
    }
    this.btcTfCacheKey[tf] = key;

    const ind = this.indicatorEngine.compute(tf, candles, prefs.indicators);
    this.btcIndicators[tf] = ind;
    const ana = this.chartAnalyzer.analyze(tf, candles, ind);
    this.btcAnalysis[tf] = ana;
  }

  public runBtcAnalysisCycle(forceSignalSave = false, accountBalanceUsd?: number | null): BtcOverviewPayload {
    // Capture an atomic synchronized 6-TF + Tick snapshot for BTCUSDT
    const feedStatus = this.btcFeed.getStatus();
    const tick = this.btcFeed.getTick();
    const candles: Record<Timeframe, ReturnType<TradingViewMarketService['getCandles']>> = {
      H4: this.btcFeed.getCandles('H4'),
      H1: this.btcFeed.getCandles('H1'),
      M30: this.btcFeed.getCandles('M30'),
      M15: this.btcFeed.getCandles('M15'),
      M5: this.btcFeed.getCandles('M5'),
      M1: this.btcFeed.getCandles('M1'),
    };
    for (const tf of ['H1', 'M15', 'M5', 'M1'] as Timeframe[]) {
      this.computeBtcTimeframe(tf, false);
    }
    const syncedBtcAnalyses = { ...this.btcAnalysis };
    const syncedBtcIndicators = { ...this.btcIndicators };

    const prefs = this.db.getPreferences();
    const btcNewsBundle = this.btcNews.getNews(this.forexFactory.getEvents());

    const nowMs = Date.now();
    const activeBtc = this.db.getActiveSignals('BTCUSDT').find(
      (s) =>
        (s.decision === 'BUY' || s.decision === 'SELL') &&
        (s.status === 'CONFIRMED' || s.status === 'LIVE') &&
        nowMs - s.createdAt < 2 * 3600 * 1000
    );

    const events = this.forexFactory.getEvents(50);
    const btcValidation = this.marketVerification.validateSnapshot({
      symbol: 'BTCUSDT',
      tvStatus: feedStatus,
      tick,
      referenceQuote: this.lastBtcRef,
      tolerancePct: prefs.marketDiscrepancyTolerancePct ?? 0.5,
    });
    this.lastBtcValidation = btcValidation;
    const btcBlackout = evaluateNewsBlackout('BTCUSDT', events, prefs);
    const btcIntelligence = this.btcSpecialEngine.evaluate({
      spotPrice: tick?.last ?? tick?.bid ?? null,
      analyses: syncedBtcAnalyses,
      events,
      preferences: prefs,
    });
    this.lastBtcIntel = btcIntelligence;

    const evaluation = this.btcEngine.evaluate({
      feedStatus,
      tick,
      symbolSpec: this.btcFeed.getSymbolSpec(),
      candles,
      analyses: syncedBtcAnalyses,
      indicators: syncedBtcIndicators,
      btcNews: btcNewsBundle.items,
      preferences: prefs,
      accountBalanceUsd,
      marketValidation: btcValidation,
      newsBlackout: btcBlackout,
      btcIntelligence,
    });

    this.btcSummary = evaluation.summary;
    this.latestBtcRisk = evaluation.btcRisk;

    if (activeBtc) {
      this.latestBtcSignal = activeBtc;
    } else {
      const candidate = evaluation.signal;
      const shouldPersist =
        candidate.decision === 'BUY' ||
        candidate.decision === 'SELL' ||
        !this.latestBtcSignal ||
        this.latestBtcSignal.decision !== candidate.decision;

      if (shouldPersist) {
        this.db.saveSignal(candidate);
        this.latestBtcSignal = candidate;
        this.emit('btc_signal_update', candidate);
        if (candidate.decision === 'BUY' || candidate.decision === 'SELL') {
          void this.alertService.trigger(
            candidate.decision === 'BUY' ? 'NEW_BUY' : 'NEW_SELL',
            'SUCCESS',
            `ZODICE ${candidate.tradeDecision}: BTCUSDT`,
            candidate.explanation,
            undefined,
            300000
          );
        }
      } else if (candidate.decision === 'WAIT' && this.latestBtcSignal?.decision === 'WAIT') {
        this.latestBtcSignal = candidate;
      }
    }

    this.lastBtcAnalysisAt = Date.now();
    const payload = this.getBtcOverview();
    this.emit('btc_overview', payload);
    return payload;
  }

  public getBtcOverview(): BtcOverviewPayload {
    const btcSignals = this.db.getSignals(500, 'BTCUSDT');
    const btcNewsBundle = this.btcNews.getNews(this.forexFactory.getEvents());
    return {
      symbol: 'BTCUSDT',
      feedStatus: this.btcFeed.getStatus(),
      tick: this.btcFeed.getTick(),
      symbolSpec: this.btcFeed.getSymbolSpec(),
      indicators: { ...this.btcIndicators },
      analysis: { ...this.btcAnalysis },
      latestSignal: this.latestBtcSignal,
      zodiceSummary: this.btcSummary,
      signalPerformance: this.performanceEngine.computeSignalPerformance(btcSignals),
      btcNews: btcNewsBundle.items,
      btcNewsStatus: btcNewsBundle.status,
      btcRisk: this.latestBtcRisk,
      lastSuccessfulAnalysisAt: this.lastBtcAnalysisAt,
      marketValidation: this.lastBtcValidation,
      btcIntelligence: this.lastBtcIntel,
      multiSourceNews: this.multiSourceNews.getLatestReport(),
      apiProviders: this.apiRegistry.getAllStatuses(),
    };
  }

  public getV3IntelligenceBundle(): V3IntelligenceBundle {
    const xauSignals = this.db.getSignals(200, 'XAUUSD');
    const btcSignals = this.db.getSignals(200, 'BTCUSDT');
    const xauReplay = this.lossReplayEngine.replayRecordedLosses(xauSignals, this.xauFeed.getCandles('M15'), 6);
    const btcReplay = this.lossReplayEngine.replayRecordedLosses(btcSignals, this.btcFeed.getCandles('M15'), 4);
    return {
      updatedAt: Date.now(),
      xauValidation: this.lastXauValidation,
      btcValidation: this.lastBtcValidation,
      goldIntelligence: this.lastGoldIntel,
      btcIntelligence: this.lastBtcIntel,
      multiSourceNews: this.multiSourceNews.getLatestReport(),
      lossReplays: [...xauReplay, ...btcReplay].slice(0, 10),
      providers: this.apiRegistry.getAllStatuses(),
    };
  }

  public getMarketScanner(): MarketScannerPayload {
    return buildMarketScannerPayload(this.getOverview(), this.getBtcOverview());
  }
}
