import { EventEmitter } from 'node:events';
import type {
  AlertRecord,
  GoldIntelligenceReport,
  IndicatorSnapshot,
  MacroAssessment,
  MarketDataValidationResult,
  MarketScannerPayload,
  NewsSignalCard,
  SignalRecord,
  SystemOverviewPayload,
  Timeframe,
  TimeframeAnalysis,
  V3IntelligenceBundle,
  ZodiceDecisionSummary,
} from '../../shared/types.js';
import {
  SIGNAL_DEDUP_WINDOW_MS,
  SignalDeduplicator,
  dedupeAlertsForDisplay,
  extractAlertAssetPair,
  extractAlertSignalId,
  extractSignalTimestamp,
} from '../../shared/signalDeduplication.js';
import type { AppDatabase } from '../db/database.js';
import { TradingViewMarketService } from '../data/tradingview/tradingViewService.js';
import {
  formatDateKeyInTimezone,
  normalizeTvSymbol,
  resolveTvTimezone,
} from '../../shared/tradingViewConfig.js';
import { BacktestEngine } from '../engines/backtestEngine.js';
import { ChartAnalyzerEngine } from '../engines/chartAnalyzerEngine.js';
import { GoldIntelligenceEngine } from '../engines/gold/goldIntelligenceEngine.js';
import { IndicatorEngine } from '../engines/indicatorEngine.js';
import { LearningEngine } from '../engines/learningEngine.js';
import { LossAnalysisEngine } from '../engines/lossAnalysisEngine.js';
import { PerformanceEngine } from '../engines/performanceEngine.js';
import { ZodiceChatService } from '../engines/zodiceChatService.js';
import { ZodiceIntelligenceEngine } from '../engines/zodiceIntelligence.js';
import { buildMarketScannerPayload } from '../intelligence/marketScanner.js';
import { AlertService } from './alertService.js';
import { ApiProviderRegistry } from './apiRegistry.js';
import { ForexFactoryService } from './forexFactoryService.js';
import { MacroService } from './macroService.js';
import { MarketDataVerificationService, type ReferencePriceQuote } from './marketVerificationService.js';
import { MultiSourceNewsService, evaluateNewsBlackout } from './multiSourceNewsService.js';
import { buildNewsSignals } from './newsSignalService.js';
import { SessionService, getXauusdMarketState } from './sessionService.js';
import { TradeJournalService } from './tradeJournalService.js';
import { InstitutionalAiWebhookEngine } from './institutionalAiWebhook.js';
import { CloudflareSignalWebhookService } from './cloudflareSignalWebhook.js';

export class PlatformOrchestrator extends EventEmitter {
  public readonly xauFeed: TradingViewMarketService;
  public readonly forexFactory: ForexFactoryService;
  public readonly macroService: MacroService;
  public readonly sessionService: SessionService;
  public readonly alertService: AlertService;
  public readonly tradeJournal: TradeJournalService;
  public readonly indicatorEngine: IndicatorEngine;
  public readonly chartAnalyzer: ChartAnalyzerEngine;
  public readonly zodiceEngine: ZodiceIntelligenceEngine;
  public readonly zodiceChat: ZodiceChatService;
  public readonly performanceEngine: PerformanceEngine;
  public readonly backtestEngine: BacktestEngine;
  public readonly learningEngine: LearningEngine;
  public readonly apiRegistry: ApiProviderRegistry;
  public readonly marketVerification: MarketDataVerificationService;
  public readonly multiSourceNews: MultiSourceNewsService;
  public readonly goldIntelEngine: GoldIntelligenceEngine;
  public readonly institutionalAi: InstitutionalAiWebhookEngine;
  public readonly cloudflareWebhook: CloudflareSignalWebhookService;
  private readonly lossReplayEngine: LossAnalysisEngine;
  private readonly signalDeduplicator = new SignalDeduplicator(SIGNAL_DEDUP_WINDOW_MS);

  private lastXauRef: ReferencePriceQuote | null = null;
  private lastXauValidation: MarketDataValidationResult | null = null;
  private lastGoldIntel: GoldIntelligenceReport | null = null;
  private filteredWaitCount = 0;

  private indicators: Record<Timeframe, IndicatorSnapshot | null> = {
    D1: null,
    H4: null,
    H1: null,
    M30: null,
    M15: null,
    M5: null,
    M1: null,
  };
  private analysis: Record<Timeframe, TimeframeAnalysis | null> = {
    D1: null,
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
  private externalRefreshTimer: NodeJS.Timeout | null = null;
  private candleAnalysisDebounce: NodeJS.Timeout | null = null;
  private awaitingFreshFeed = false;
  private isStopped = false;
  private lastResetAt: number | null = null;

  constructor(public readonly db: AppDatabase) {
    super();
    const prefs = db.getPreferences();
    this.xauFeed = new TradingViewMarketService(db, {
      symbol: 'XAUUSD',
      tvSymbol: normalizeTvSymbol(prefs.tradingViewXauSymbol),
      tvTimezone: resolveTvTimezone(prefs),
      staleThresholdMs: 120000,
      defaultSpread: 0.25,
    });
    this.apiRegistry = new ApiProviderRegistry();
    this.apiRegistry.hydrateFmpQuota(db.getFmpQuotaState());
    this.apiRegistry.setFmpQuotaListener((state) => {
      try {
        this.db.saveFmpQuotaState(state);
      } catch {
        // Ignore persistence errors during shutdown
      }
    });
    this.forexFactory = new ForexFactoryService(db, this.apiRegistry);
    this.macroService = new MacroService(db, this.apiRegistry);
    this.sessionService = new SessionService();
    this.alertService = new AlertService(db);
    this.tradeJournal = new TradeJournalService(db);
    this.indicatorEngine = new IndicatorEngine();
    this.chartAnalyzer = new ChartAnalyzerEngine();
    this.zodiceEngine = new ZodiceIntelligenceEngine(db);
    this.zodiceChat = new ZodiceChatService();
    this.performanceEngine = new PerformanceEngine();
    this.backtestEngine = new BacktestEngine();
    this.learningEngine = new LearningEngine(db);
    this.marketVerification = new MarketDataVerificationService(this.apiRegistry);
    this.multiSourceNews = new MultiSourceNewsService(this.apiRegistry);
    this.goldIntelEngine = new GoldIntelligenceEngine();
    this.institutionalAi = new InstitutionalAiWebhookEngine();
    this.cloudflareWebhook = new CloudflareSignalWebhookService();
    this.lossReplayEngine = new LossAnalysisEngine();

    const posture = db.getEnginePosture();
    this.awaitingFreshFeed = posture.awaitingFreshFeed;
    this.lastResetAt = posture.resetAt;

    if (this.awaitingFreshFeed) {
      this.macro = this.buildNeutralMacro();
      this.latestSignal = null;
      this.zodiceSummary = null;
      this.xauFeed.resetToZeroState(
        'Zero-state posture — awaiting fresh data feed before generating new signals.'
      );
    } else {
      this.macro =
        db.getLatestMacroAssessment() || this.macroService.evaluateMacro(this.forexFactory.getEvents());
      const storedSignals = db.getSignals(1, 'XAUUSD', true);
      this.latestSignal = storedSignals[0] ?? null;
    }

    this.wireEvents();
  }

  public isAwaitingFreshFeed(): boolean {
    return this.awaitingFreshFeed;
  }

  private buildNeutralMacro(): MacroAssessment {
    return {
      classification: 'UNKNOWN',
      score: 0,
      summary: 'Zero-state posture — awaiting fresh market and macro data feeds.',
      factors: [],
      updatedAt: this.lastResetAt ?? Date.now(),
    };
  }

  public getEnginePosture(): { awaitingFreshFeed: boolean; resetAt: number | null } {
    return { awaitingFreshFeed: this.awaitingFreshFeed, resetAt: this.lastResetAt };
  }

  public markFreshDataReceived(): void {
    if (!this.awaitingFreshFeed) return;
    this.awaitingFreshFeed = false;
    this.db.saveEnginePosture({ awaitingFreshFeed: false, resetAt: this.lastResetAt });
    this.db.log(
      'INFO',
      'SYSTEM',
      'Fresh data feed detected — listening engine resumed from zero-state posture.'
    );
  }

  public resumeListeningEngine(): SystemOverviewPayload {
    this.markFreshDataReceived();
    this.xauFeed.start();
    void this.macroService.refreshLiveMacroQuotes();
    void this.refreshV3ExternalIntelligence();
    const overview = this.getOverview();
    this.emit('overview', overview);
    return overview;
  }

  public resetSystemState(): {
    ok: true;
    resetAt: number;
    awaitingFreshFeed: true;
    purged: ReturnType<AppDatabase['purgeTradingState']>['purged'];
    overview: SystemOverviewPayload;
  } {
    this.awaitingFreshFeed = true;
    this.alertService.resetCache();
    this.cloudflareWebhook.resetCache();
    this.signalDeduplicator.reset();
    const { resetAt, purged } = this.db.purgeTradingState();
    this.lastResetAt = resetAt;

    this.xauFeed.resetToZeroState(
      'Zero-state posture — awaiting fresh data feed before generating new signals.'
    );

    this.indicators = {
      D1: null,
      H4: null,
      H1: null,
      M30: null,
      M15: null,
      M5: null,
      M1: null,
    };
    this.analysis = {
      D1: null,
      H4: null,
      H1: null,
      M30: null,
      M15: null,
      M5: null,
      M1: null,
    };
    this.tfCacheKey = {};
    this.latestSignal = null;
    this.zodiceSummary = null;
    this.filteredWaitCount = 0;
    this.lastXauRef = null;
    this.lastXauValidation = null;
    this.lastGoldIntel = null;
    this.lastSuccessfulAnalysisAt = null;
    this.macro = this.buildNeutralMacro();

    const overview = this.getOverview();
    this.emit('overview', overview);
    return { ok: true, resetAt, awaitingFreshFeed: true, purged, overview };
  }

  public clearSignalsAndHistory(): SystemOverviewPayload {
    this.alertService.resetCache();
    this.cloudflareWebhook.resetCache();
    this.signalDeduplicator.reset();
    this.db.clearSignalsAndHistory();
    this.latestSignal = null;
    this.filteredWaitCount = 0;
    if (this.zodiceSummary?.dailySignalCounter) {
      this.zodiceSummary = {
        ...this.zodiceSummary,
        dailySignalCounter: {
          ...this.zodiceSummary.dailySignalCounter,
          signalsGenerated: 0,
          buySignals: 0,
          sellSignals: 0,
          pendingLimitSignals: 0,
          confirmedEntries: 0,
          executedTrades: 0,
          wins: 0,
          losses: 0,
        },
      };
    }
    const overview = this.getOverview();
    this.emit('overview', overview);
    return overview;
  }

  public syncWebhookSignal(signal: SignalRecord): {
    ok: true;
    synced: boolean;
    skipped?: boolean;
    reason?: string;
    id: string;
    status: SignalRecord['status'];
  } {
    const terminalStatuses = new Set<SignalRecord['status']>([
      'TP1 HIT',
      'TP2 HIT',
      'TP3 HIT',
      'STOP LOSS HIT',
      'EXPIRED',
      'CANCELLED',
    ]);
    const recentSignals = this.db.getSignals(250, 'XAUUSD', false);
    const existing = recentSignals.find((s) => s.id === signal.id);
    if (existing && terminalStatuses.has(existing.status)) {
      return {
        ok: true,
        synced: false,
        skipped: true,
        reason: 'Terminal status preserved',
        id: existing.id,
        status: existing.status,
      };
    }
    const dedupCheck = this.signalDeduplicator.check(signal, recentSignals, {
      allowStatusTransition: true,
    });
    if (dedupCheck.isDuplicate) {
      return {
        ok: true,
        synced: false,
        skipped: true,
        reason: dedupCheck.reason || 'Duplicate signal suppressed within 60-second window',
        id: signal.id,
        status: existing?.status ?? signal.status,
      };
    }
    const now = Date.now();
    const num = (v: unknown, fallback: number): number =>
      typeof v === 'number' && Number.isFinite(v) ? v : fallback;
    const str = (v: unknown, fallback = ''): string => (typeof v === 'string' ? v : fallback);
    const normalized: SignalRecord = {
      ...signal,
      id: signal.id.trim(),
      symbol: 'XAUUSD',
      decision: signal.decision,
      status: signal.status,
      livePrice: num(signal.livePrice, signal.entryPrice),
      createdAt: num(signal.createdAt, now),
      updatedAt: num(signal.updatedAt, now),
      expiresAt: num(signal.expiresAt, now + 3600_000),
      entryType: signal.entryType === 'MARKET' ? 'MARKET' : 'LIMIT',
      entryZoneLow: num(signal.entryZoneLow, signal.entryPrice),
      entryZoneHigh: num(signal.entryZoneHigh, signal.entryPrice),
      entryPrice: signal.entryPrice,
      stopLoss: signal.stopLoss,
      tp1: signal.tp1,
      tp2: num(signal.tp2, signal.tp1),
      tp3: num(signal.tp3, 0),
      riskUnits: num(signal.riskUnits, Math.abs(signal.entryPrice - signal.stopLoss)),
      reward1Units: num(signal.reward1Units, Math.abs(signal.tp1 - signal.entryPrice)),
      reward2Units: num(signal.reward2Units, Math.abs(num(signal.tp2, signal.tp1) - signal.entryPrice)),
      reward3Units: num(signal.reward3Units, 0),
      rr1: num(signal.rr1, 0),
      rr2: num(signal.rr2, 0),
      rr3: num(signal.rr3, 0),
      invalidationLevel: num(signal.invalidationLevel, signal.stopLoss),
      invalidationReason: signal.invalidationReason ?? null,
      confidenceScore: num(signal.confidenceScore, 0),
      evidenceScore: num(signal.evidenceScore, num(signal.confidenceScore, 0)),
      missingConfirmations: Array.isArray(signal.missingConfirmations) ? signal.missingConfirmations : [],
      conflictingFactors: Array.isArray(signal.conflictingFactors) ? signal.conflictingFactors : [],
      dataQuality: signal.dataQuality ?? 'LIVE',
      riskWarnings: Array.isArray(signal.riskWarnings) ? signal.riskWarnings : [],
      h1Summary: str(signal.h1Summary),
      m30Summary: str(signal.m30Summary),
      m15Summary: str(signal.m15Summary),
      m5Summary: str(signal.m5Summary),
      newsConditions: str(signal.newsConditions),
      macroBias: signal.macroBias ?? 'NEUTRAL',
      spreadAtCreation: num(signal.spreadAtCreation, 0),
      spreadValid: Boolean(signal.spreadValid ?? true),
      explanation: str(signal.explanation),
    };
    this.signalDeduplicator.record(normalized, now);
    this.db.saveSignal(normalized);
    if (normalized.status === 'CONFIRMED' || normalized.status === 'LIVE') {
      this.latestSignal = normalized;
    }
    if (normalized.decision === 'BUY' || normalized.decision === 'SELL') {
      void this.alertService.trigger(
        normalized.decision === 'BUY' ? 'NEW_BUY' : 'NEW_SELL',
        normalized.status === 'STOP LOSS HIT' ? 'WARNING' : 'SUCCESS',
        `ZODICE ${normalized.decision} (${normalized.status}): XAUUSD`,
        normalized.explanation || `Entry ${normalized.entryPrice} · SL ${normalized.stopLoss} · TP1 ${normalized.tp1}`,
        {
          signalId: normalized.id,
          symbol: normalized.symbol,
          signalTimestamp: extractSignalTimestamp(normalized, now),
          decision: normalized.decision,
          status: normalized.status,
          entryPrice: normalized.entryPrice,
          stopLoss: normalized.stopLoss,
          tp1: normalized.tp1,
          tp2: normalized.tp2,
          tp3: normalized.tp3,
          rr1: normalized.rr1,
          confidenceScore: normalized.confidenceScore,
        },
        600_000,
        `signal:${normalized.id}:${normalized.status}`,
        `alt_sig_${normalized.id}`
      );
    }
    this.emit('signal_update', normalized);
    this.emit('overview', this.getOverview());
    return {
      ok: true,
      synced: true,
      id: normalized.id,
      status: normalized.status,
    };
  }

  public start(): void {
    this.isStopped = false;
    this.forexFactory.start();
    if (!this.awaitingFreshFeed) {
      this.xauFeed.start();
      void this.refreshV3ExternalIntelligence().then(() => {
        if (!this.awaitingFreshFeed) this.runFullAnalysisCycle();
      });
      this.runFullAnalysisCycle();
    } else {
      this.xauFeed.resetToZeroState(
        'Zero-state posture — awaiting fresh data feed before generating new signals.'
      );
    }

    // Fast local analysis every 5 seconds (cached indicators keep CPU < 1ms)
    if (this.analysisTimer) clearInterval(this.analysisTimer);
    this.analysisTimer = setInterval(() => {
      if (this.awaitingFreshFeed) return;
      try {
        this.runFullAnalysisCycle();
      } catch (err) {
        this.db.log(
          'ERROR',
          'ORCHESTRATOR',
          `Periodic analysis cycle failed: ${err instanceof Error ? err.message : 'Unknown error'}`
        );
      }
    }, 5000);

    // Parallel external provider refresh every 15 seconds (each provider is TTL-cached)
    if (this.externalRefreshTimer) clearInterval(this.externalRefreshTimer);
    this.externalRefreshTimer = setInterval(() => {
      if (this.awaitingFreshFeed) return;
      void this.refreshV3ExternalIntelligence();
    }, 15000);
  }

  public async refreshV3ExternalIntelligence(): Promise<void> {
    try {
      const ffStatus = this.forexFactory.getStatus();
      const ffAge = ffStatus.lastFetchAt ? Date.now() - ffStatus.lastFetchAt : Infinity;
      const needsFfRefresh = ffAge > 600_000 || this.forexFactory.getEvents(1).length === 0;

      const ffTask = needsFfRefresh
        ? this.forexFactory.refresh()
        : this.forexFactory.refreshTradingViewCalendar().then(() => {
            this.apiRegistry.markSuccess(
              'forexfactory_calendar',
              null,
              ffStatus.isStale ? 'DELAYED' : 'REALTIME'
            );
          });

      const marketClosed = getXauusdMarketState().status === 'CLOSED';
      const [xauRef] = await Promise.all([
        marketClosed
          ? Promise.resolve(this.lastXauRef)
          : this.marketVerification.fetchReferenceQuote('XAUUSD'),
        this.macroService.refreshLiveMacroQuotes(),
        ffTask,
        this.multiSourceNews.refresh(this.forexFactory.getEvents(50)),
      ]);
      if (!marketClosed) {
        this.lastXauRef = xauRef;
      }

      const xauStatus = this.xauFeed.getStatus();
      if (xauStatus.feedStatus === 'LIVE') {
        this.apiRegistry.markSuccess('tv_market', null, 'REALTIME');
      } else {
        this.apiRegistry.markFailure('tv_market', xauStatus.errorMessage || xauStatus.state, 'DEGRADED');
      }

      if (!marketClosed) {
        const aiStatus = this.apiRegistry.getAllStatuses().find((p) => p.id === 'ai_reasoning');
        if (aiStatus && aiStatus.configured && aiStatus.status === 'DISCONNECTED' && aiStatus.requestCount === 0 && !aiStatus.lastError) {
          await this.apiRegistry.testProvider('ai_reasoning');
        }
      }
    } catch {
      // Failures are recorded inside provider statuses without crashing analysis
    }
  }

  public stop(): void {
    this.isStopped = true;
    this.xauFeed.stop();
    this.forexFactory.stop();
    if (this.analysisTimer) {
      clearInterval(this.analysisTimer);
      this.analysisTimer = null;
    }
    if (this.externalRefreshTimer) {
      clearInterval(this.externalRefreshTimer);
      this.externalRefreshTimer = null;
    }
    if (this.candleAnalysisDebounce) {
      clearTimeout(this.candleAnalysisDebounce);
      this.candleAnalysisDebounce = null;
    }
  }

  private wireEvents(): void {
    this.xauFeed.on('tick', (tick) => {
      this.emit('tick', tick);
      if (getXauusdMarketState(new Date(tick.time)).status === 'CLOSED') {
        return;
      }
      const updated = this.zodiceEngine.updateActiveSignals(tick);
      for (const sig of updated) {
        if (
          sig.symbol === 'XAUUSD' &&
          sig.status === 'CONFIRMED' &&
          (sig.decision === 'BUY' || sig.decision === 'SELL')
        ) {
          void this.cloudflareWebhook.pushConfirmedSignal(sig);
        }
        if (this.latestSignal?.id === sig.id) {
          this.latestSignal = sig;
        }
        this.learningEngine.recordFromSignalStatus(sig);
        this.emit('signal_update', sig);
        const alertType =
          sig.status === 'LIVE'
            ? 'ENTRY_TRIGGERED'
            : sig.status === 'TP1 HIT'
              ? 'TP1'
              : sig.status === 'TP2 HIT'
                ? 'TP2'
                : sig.status === 'TP3 HIT'
                  ? 'TP3'
                  : sig.status === 'STOP LOSS HIT'
                    ? 'STOP_LOSS'
                    : 'SIGNAL_INVALIDATED';
        const severity =
          sig.status === 'STOP LOSS HIT'
            ? 'WARNING'
            : sig.status === 'LIVE' || sig.status === 'TP1 HIT' || sig.status === 'TP2 HIT' || sig.status === 'TP3 HIT'
              ? 'SUCCESS'
              : 'INFO';
        void this.alertService.trigger(
          alertType,
          severity,
          `ZODICE ${sig.status}: ${sig.decision} ${sig.symbol}`,
          sig.invalidationReason || sig.explanation,
          {
            signalId: sig.id,
            symbol: sig.symbol,
            signalTimestamp: sig.updatedAt || Date.now(),
            decision: sig.decision,
            status: sig.status,
            entryPrice: sig.entryPrice,
            stopLoss: sig.stopLoss,
            tp1: sig.tp1,
            tp2: sig.tp2,
            tp3: sig.tp3,
            rr1: sig.rr1,
            confidenceScore: sig.confidenceScore,
          },
          600_000,
          `signal:${sig.id}:${sig.status}`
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
      if (this.awaitingFreshFeed) return;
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
      // Emit updated candles so WebSocket clients can refresh the SMC chart in real-time
      this.emit('candles', { timeframe, candles: this.xauFeed.getCandles(timeframe) });
      // Skip technical analysis and signal generation when market state is CLOSED
      if (getXauusdMarketState().status === 'CLOSED') {
        return;
      }
      this.computeTimeframe(timeframe);
      // Trigger immediate analysis after candle updates for zero-delay signal alerts
      if (!this.isStopped && !this.awaitingFreshFeed && !this.candleAnalysisDebounce) {
        this.candleAnalysisDebounce = setTimeout(() => {
          this.candleAnalysisDebounce = null;
          if (!this.isStopped && !this.awaitingFreshFeed) {
            try {
              this.runFullAnalysisCycle();
            } catch (err) {
              if (this.isStopped) return;
              try {
                this.db.log(
                  'ERROR',
                  'ORCHESTRATOR',
                  `Candle analysis cycle failed: ${err instanceof Error ? err.message : 'Unknown error'}`
                );
              } catch {
                // Database may already be closed during shutdown or test teardown
              }
            }
          }
        }, 0);
      }
    });

    this.forexFactory.on('events', (events) => {
      if (this.awaitingFreshFeed) return;
      this.macro = this.macroService.evaluateMacro(events);
      this.emit('news_update', { events, macro: this.macro });
    });

    this.alertService.on('alert', (alert) => {
      this.emit('alert', alert);
    });
  }

  public computeTimeframe(tf: Timeframe, force = false): void {
    if (getXauusdMarketState().status === 'CLOSED') {
      return;
    }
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
    if (this.awaitingFreshFeed) {
      const overview = this.getOverview();
      this.emit('overview', overview);
      return overview;
    }
    const nowMs = Date.now();
    const events = this.forexFactory.getEvents();
    this.macro = this.macroService.evaluateMacro(events);

    // Maintain News Radar pre-news warning alerts even when the market is CLOSED
    const newsSignals = this.getNewsSignals(nowMs);
    for (const ns of newsSignals) {
      if (ns.impact === 'HIGH' && (ns.warningLevel === 'CRITICAL' || ns.warningLevel === 'WARNING')) {
        void this.alertService.trigger(
          'HIGH_IMPACT_NEWS',
          ns.warningLevel === 'CRITICAL' ? 'CRITICAL' : 'WARNING',
          ns.warningLevel === 'CRITICAL'
            ? `Pre-News Lean (${ns.leanDirection}): ${ns.title}`
            : `Upcoming High-Impact News: ${ns.title}`,
          ns.warningMessage,
          { eventId: ns.eventId, leanDirection: ns.leanDirection, stage: ns.stage },
          ns.warningLevel === 'CRITICAL' ? 10 * 60_000 : 45 * 60_000
        );
      }
    }

    // If the market state is CLOSED, skip ALL technical analysis and signal generation
    const marketState = getXauusdMarketState(new Date(nowMs));
    if (marketState.status === 'CLOSED') {
      const overview = this.getOverview();
      this.emit('overview', overview);
      return overview;
    }

    // Capture an atomic synchronized 6-TF + Tick snapshot so all 6 engines evaluate the same market state
    const tvStatus = this.xauFeed.getStatus();
    const tick = this.xauFeed.getTick();
    // Reuse cached indicator/analysis for unchanged candles to keep Analyze Now instant (5-TF: 4H, 1H, 30M, 15M, 5M)
    for (const tf of ['H4', 'H1', 'M30', 'M15', 'M5'] as Timeframe[]) {
      this.computeTimeframe(tf, false);
    }
    const syncedAnalyses = { ...this.analysis };
    const syncedIndicators = { ...this.indicators };

    const newsRisk = this.forexFactory.getNewsRisk();
    const engineNewsRisk = newsRisk === 'UNKNOWN' ? 'LOW' : newsRisk;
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

    // Auto-expire any unreached pending signals older than 1 hour even without incoming ticks
    const expiredSignals = this.zodiceEngine.expireUnreachedSignals(nowMs);
    for (const sig of expiredSignals) {
      if (this.latestSignal?.id === sig.id) {
        this.latestSignal = sig;
      }
      this.emit('signal_update', sig);
      void this.alertService.trigger(
        'SIGNAL_INVALIDATED',
        'INFO',
        `ZODICE EXPIRED: ${sig.decision} ${sig.symbol}`,
        sig.invalidationReason || 'Signal expired automatically (unreached within 1 hour).',
        {
          signalId: sig.id,
          symbol: sig.symbol,
          signalTimestamp: sig.updatedAt || nowMs,
          decision: sig.decision,
          status: sig.status,
          entryPrice: sig.entryPrice,
        },
        600_000,
        `signal:${sig.id}:${sig.status}`
      );
    }

    const activeSignals = this.db.getActiveSignals('XAUUSD');
    const existingActive = activeSignals.find((s) => {
      const effectiveExpiry = s.expiresAt > 0 ? Math.min(s.expiresAt, s.createdAt + 3600 * 1000) : s.createdAt + 3600 * 1000;
      return (
        (s.decision === 'BUY' || s.decision === 'SELL') &&
        (s.status === 'CONFIRMED' || s.status === 'LIVE' || s.status === 'TP1 HIT' || s.status === 'TP2 HIT') &&
        nowMs < effectiveExpiry
      );
    });

    // Always refresh live zodiceSummary so 5-TF cards & SMC/ICT state stay up to date on Analyze Now
    const evaluation = this.zodiceEngine.evaluate({
      tvStatus,
      tick,
      symbolSpec: this.xauFeed.getSymbolSpec(),
      analyses: syncedAnalyses,
      indicators: syncedIndicators,
      newsRisk: engineNewsRisk,
      newsConditions,
      macroBias: this.macro.classification,
      preferences: prefs,
      marketValidation: xauValidation,
      newsBlackout: xauBlackout,
      goldIntelligence,
      upcomingEvents: upcomingUsd,
      aiReasoningConfigured: Boolean(
        this.apiRegistry.getApiKey('AI_REASONING_API_KEY') ||
          this.apiRegistry.getApiKey('OPENAI_API_KEY') ||
          this.apiRegistry.getApiKey('GEMINI_API_KEY') ||
          process.env.ANTHROPIC_API_KEY?.trim() ||
          process.env.AI_WEBHOOK_URL?.trim()
      ),
    });
    // Compute Daily Signal Counter (Target: 3+ distinct valid BUY/SELL signals per active day)
    const tvTz = resolveTvTimezone(prefs);
    const todayStr = formatDateKeyInTimezone(nowMs, tvTz);
    const allXauSignals = this.db.getSignals(250, 'XAUUSD');
    const todayValidSignals = allXauSignals.filter((s) => {
      if (s.decision !== 'BUY' && s.decision !== 'SELL') return false;
      if (s.status === 'CANCELLED' || s.status === 'EXPIRED') return false;
      return formatDateKeyInTimezone(s.createdAt, tvTz) === todayStr;
    });
    const buySignals = todayValidSignals.filter((s) => s.decision === 'BUY').length;
    const sellSignals = todayValidSignals.filter((s) => s.decision === 'SELL').length;
    const pendingLimitSignals = todayValidSignals.filter((s) => s.status === 'CONFIRMED' && s.entryType === 'LIMIT').length;
    const executedSignals = todayValidSignals.filter((s) => ['LIVE', 'TP1 HIT', 'TP2 HIT', 'TP3 HIT', 'STOP LOSS HIT'].includes(s.status));
    const wins = executedSignals.filter((s) => s.status === 'TP1 HIT' || s.status === 'TP2 HIT' || s.status === 'TP3 HIT').length;
    const losses = executedSignals.filter((s) => s.status === 'STOP LOSS HIT').length;
    const targetPerDay = 0;
    const targetReached = false;
    evaluation.summary.dailySignalCounter = {
      date: todayStr,
      targetPerDay,
      signalsGenerated: todayValidSignals.length,
      buySignals,
      sellSignals,
      pendingLimitSignals,
      confirmedEntries: executedSignals.length,
      executedTrades: executedSignals.length,
      wins,
      losses,
      targetReached,
      statusNote: `Unlimited scanning (Asian/London/NY · Premium & Discount allowed) — ${todayValidSignals.length} valid LIMIT setups today (SL <= $10 & TP1 $10–$15).`,
    };
    this.zodiceSummary = evaluation.summary;

    const MIN_SMC_DISPATCH_SCORE = 75;
    const isKillZoneActive = Boolean(evaluation.summary.smcIctReport?.ictModule?.killZone?.isActive);
    const isSilverBulletActive = Boolean(
      evaluation.summary.smcIctReport?.ictModule?.setups?.some(
        (s) => s.key === 'SILVER_BULLET' && s.detected
      )
    );
    const isHighFreqWindow = isKillZoneActive || isSilverBulletActive;
    const dedupWindowMs = isHighFreqWindow ? 5 * 60 * 1000 : 60 * 60 * 1000;
    const dedupEntryDist = isHighFreqWindow ? 0.75 : 2.0;

    // Strict State Locking: while an active trade plan is open, holding, or pending
    // (CONFIRMED, LIVE, TP1 HIT, TP2 HIT before expiry), suppress creation and dispatch of ANY new signals.
    if (existingActive) {
      this.latestSignal = existingActive;
      this.ensureAlertForSignal(existingActive);
      if (existingActive.symbol === 'XAUUSD' && existingActive.status === 'CONFIRMED') {
        void this.cloudflareWebhook.pushConfirmedSignal(existingActive);
      }
    } else {
      const candidate = evaluation.signal;
      const candidateScore =
        candidate.confidenceScore ?? evaluation.summary.confidenceBreakdown?.total ?? 0;
      const meetsMinScore = candidateScore >= MIN_SMC_DISPATCH_SCORE;

      const isBuyOrSell = candidate.decision === 'BUY' || candidate.decision === 'SELL';
      const isConfirmedXau =
        candidate.symbol === 'XAUUSD' && candidate.status === 'CONFIRMED' && isBuyOrSell && meetsMinScore;

      const isDuplicateRecent = allXauSignals.some(
        (s) =>
          s.decision === candidate.decision &&
          nowMs - s.createdAt < dedupWindowMs &&
          Math.abs(s.entryPrice - candidate.entryPrice) <= dedupEntryDist
      );
      const strictDedup = this.signalDeduplicator.check(candidate, allXauSignals, {
        now: nowMs,
        allowStatusTransition: false,
      });

      if (!isBuyOrSell || !meetsMinScore) {
        this.filteredWaitCount += 1;
        this.latestSignal = candidate;
      } else if (isDuplicateRecent || strictDedup.isDuplicate) {
        // Strict deduplication: suppress generating, saving, dispatching, or alerting duplicate signals
        const matched = allXauSignals.find(
          (s) =>
            (strictDedup.matchedId && s.id === strictDedup.matchedId) ||
            (s.decision === candidate.decision &&
              nowMs - s.createdAt < dedupWindowMs &&
              Math.abs(s.entryPrice - candidate.entryPrice) <= dedupEntryDist)
        );
        if (matched) {
          this.latestSignal = matched;
        }
      } else if (isConfirmedXau) {
        // Record in 60s deduplicator BEFORE persisting/dispatching to prevent race-condition duplicates
        this.signalDeduplicator.record(candidate, nowMs);
        this.db.saveSignal(candidate);
        this.latestSignal = candidate;
        void this.alertService.trigger(
          candidate.decision === 'BUY' ? 'NEW_BUY' : 'NEW_SELL',
          'SUCCESS',
          `ZODICE ${candidate.decision} Signal: XAUUSD`,
          candidate.explanation || `Entry ${candidate.entryPrice} · SL ${candidate.stopLoss} · TP1 ${candidate.tp1}`,
          {
            signalId: candidate.id,
            symbol: candidate.symbol,
            signalTimestamp: extractSignalTimestamp(candidate, nowMs),
            decision: candidate.decision,
            status: candidate.status,
            entryPrice: candidate.entryPrice,
            stopLoss: candidate.stopLoss,
            tp1: candidate.tp1,
            tp2: candidate.tp2,
            tp3: candidate.tp3,
            rr1: candidate.rr1,
            confidenceScore: candidateScore,
          },
          600_000,
          `signal:${candidate.id}:${candidate.status}`,
          `alt_sig_${candidate.id}`
        );
        this.emit('signal_update', candidate);
        void this.cloudflareWebhook.pushConfirmedSignal(candidate);
      } else {
        // Non-CONFIRMED BUY/SELL meeting >= 75 score with no active trade plan
        this.signalDeduplicator.record(candidate, nowMs);
        this.db.saveSignal(candidate);
        this.latestSignal = candidate;
        void this.alertService.trigger(
          candidate.decision === 'BUY' ? 'NEW_BUY' : 'NEW_SELL',
          'INFO',
          `ZODICE ${candidate.decision} (${candidate.status}): XAUUSD`,
          candidate.explanation || `Entry ${candidate.entryPrice} · SL ${candidate.stopLoss} · TP1 ${candidate.tp1}`,
          {
            signalId: candidate.id,
            symbol: candidate.symbol,
            signalTimestamp: extractSignalTimestamp(candidate, nowMs),
            decision: candidate.decision,
            status: candidate.status,
            entryPrice: candidate.entryPrice,
            stopLoss: candidate.stopLoss,
            tp1: candidate.tp1,
            tp2: candidate.tp2,
            tp3: candidate.tp3,
            rr1: candidate.rr1,
            confidenceScore: candidateScore,
          },
          600_000,
          `signal:${candidate.id}:${candidate.status}`,
          `alt_sig_${candidate.id}`
        );
        this.emit('signal_update', candidate);
      }
    }

    this.lastSuccessfulAnalysisAt = Date.now();
    const overview = this.getOverview();
    this.emit('overview', overview);
    return overview;
  }

  public getFilteredWaitCount(): number {
    return this.filteredWaitCount;
  }

  public getNewsSignals(now = Date.now()): NewsSignalCard[] {
    const quotes = this.macroService.getLiveQuotes();
    return buildNewsSignals({
      events: this.forexFactory.getEvents(100),
      tick: this.xauFeed.getTick(),
      analyses: { ...this.analysis },
      indicators: { ...this.indicators },
      macro: this.macro,
      dxyChangePct: quotes.DXY?.changePct ?? null,
      us10yChangePct: quotes.US10Y?.changePct ?? null,
      now,
    });
  }

  public getOverview(): SystemOverviewPayload {
    const allSignals = this.db.getSignals(500, 'XAUUSD', true);
    const liveTick = this.xauFeed.getTick();
    const liveBid = liveTick?.bid;
    const liveMarketState = getXauusdMarketState();
    const syncedAnalysis: Record<Timeframe, TimeframeAnalysis | null> = { ...this.analysis };
    if (liveMarketState.status === 'OPEN' && typeof liveBid === 'number' && liveBid > 0) {
      for (const tf of ['D1', 'H4', 'H1', 'M30', 'M15', 'M5', 'M1'] as Timeframe[]) {
        const a = syncedAnalysis[tf];
        if (!a?.premiumDiscount) continue;
        const { rangeHigh, rangeLow, equilibrium } = a.premiumDiscount;
        const span = Math.max(0, rangeHigh - rangeLow);
        if (span <= 0) continue;
        const liveZone: 'PREMIUM' | 'DISCOUNT' | 'EQUILIBRIUM' =
          liveBid > equilibrium + span * 0.05
            ? 'PREMIUM'
            : liveBid < equilibrium - span * 0.05
              ? 'DISCOUNT'
              : 'EQUILIBRIUM';
        syncedAnalysis[tf] = {
          ...a,
          premiumDiscount: {
            ...a.premiumDiscount,
            currentZone: liveZone,
          },
        };
      }
    }
    return {
      activeMarket: 'XAUUSD',
      tvStatus: this.xauFeed.getStatus(),
      tick: liveTick,
      symbolSpec: {
        ...this.xauFeed.getSymbolSpec(),
        marketStatus: liveMarketState.status,
      },
      indicators: { ...this.indicators },
      analysis: syncedAnalysis,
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
      newsSignals: this.getNewsSignals(),
      enginePosture: this.getEnginePosture(),
    };
  }

  public getV3IntelligenceBundle(): V3IntelligenceBundle {
    const xauSignals = this.db.getSignals(200, 'XAUUSD');
    const xauReplay = this.lossReplayEngine.replayRecordedLosses(xauSignals, this.xauFeed.getCandles('M15'), 6);
    return {
      updatedAt: Date.now(),
      xauValidation: this.lastXauValidation,
      goldIntelligence: this.lastGoldIntel,
      multiSourceNews: this.multiSourceNews.getLatestReport(),
      lossReplays: xauReplay.slice(0, 10),
      providers: this.apiRegistry.getAllStatuses(),
    };
  }

  public getMarketScanner(): MarketScannerPayload {
    return buildMarketScannerPayload(this.getOverview());
  }

  public ensureAlertForSignal(signal: SignalRecord): AlertRecord | null {
    if (signal.decision !== 'BUY' && signal.decision !== 'SELL') return null;
    const alertId = `alt_sig_${signal.id}`;
    const signalTs = extractSignalTimestamp(signal);
    const existing = this.db.getAlerts(100);
    const found = existing.find((a) => {
      if (a.id === alertId || extractAlertSignalId(a) === signal.id) return true;
      const aPair = extractAlertAssetPair(a);
      return (
        aPair === signal.symbol &&
        (a.type === 'NEW_BUY' || a.type === 'NEW_SELL') &&
        Math.abs((a.timestamp || 0) - signalTs) <= SIGNAL_DEDUP_WINDOW_MS
      );
    });
    if (found) return found;
    const alert: AlertRecord = {
      id: alertId,
      type: signal.decision === 'BUY' ? 'NEW_BUY' : 'NEW_SELL',
      severity:
        signal.status === 'STOP LOSS HIT'
          ? 'WARNING'
          : signal.status === 'CONFIRMED' || signal.status === 'LIVE'
            ? 'SUCCESS'
            : 'INFO',
      title: `ZODICE ${signal.decision} Signal: ${signal.symbol}`,
      message:
        signal.explanation ||
        `Entry ${signal.entryPrice} · SL ${signal.stopLoss} · TP1 ${signal.tp1}`,
      timestamp: signalTs,
      read: false,
      telegramSent: false,
      metadata: {
        signalId: signal.id,
        symbol: signal.symbol,
        signalTimestamp: signalTs,
        decision: signal.decision,
        status: signal.status,
        entryPrice: signal.entryPrice,
      },
    };
    this.db.saveAlert(alert);
    this.emit('alert', alert);
    return alert;
  }

  public ensureSignalAlertsSynced(limit = 100): AlertRecord[] {
    const existing = this.db.getAlerts(limit);
    const coveredSignalIds = new Set(
      existing.map((a) => extractAlertSignalId(a)).filter(Boolean)
    );
    const signals = this.db.getSignals(50, 'XAUUSD', true);
    let backfilled = false;
    for (const s of signals) {
      const sTs = extractSignalTimestamp(s);
      const hasCloseAlert = existing.some(
        (a) =>
          extractAlertAssetPair(a) === s.symbol &&
          (a.type === 'NEW_BUY' || a.type === 'NEW_SELL') &&
          Math.abs((a.timestamp || 0) - sTs) <= SIGNAL_DEDUP_WINDOW_MS
      );
      if ((s.decision === 'BUY' || s.decision === 'SELL') && !coveredSignalIds.has(s.id) && !hasCloseAlert) {
        const alert: AlertRecord = {
          id: `alt_sig_${s.id}`,
          type: s.decision === 'BUY' ? 'NEW_BUY' : 'NEW_SELL',
          severity:
            s.status === 'STOP LOSS HIT'
              ? 'WARNING'
              : s.status === 'CONFIRMED' || s.status === 'LIVE'
                ? 'SUCCESS'
                : 'INFO',
          title: `ZODICE ${s.decision} Signal: ${s.symbol}`,
          message:
            s.explanation ||
            `Entry ${s.entryPrice} · SL ${s.stopLoss} · TP1 ${s.tp1}`,
          timestamp: sTs,
          read: false,
          telegramSent: false,
          metadata: {
            signalId: s.id,
            symbol: s.symbol,
            signalTimestamp: sTs,
            decision: s.decision,
            status: s.status,
            entryPrice: s.entryPrice,
          },
        };
        this.db.saveAlert(alert);
        existing.push(alert);
        coveredSignalIds.add(s.id);
        backfilled = true;
      }
    }
    const source = backfilled ? this.db.getAlerts(limit) : existing;
    return dedupeAlertsForDisplay(source, SIGNAL_DEDUP_WINDOW_MS).slice(0, limit);
  }
}
