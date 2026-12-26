import { DurableObject } from 'cloudflare:workers';
import type { DurableObjectState } from '@cloudflare/workers-types';
import { fetchWithRetry as sharedFetchWithRetry, isRetryableHttpStatus } from '../shared/resilience.js';
import type {
  AlertRecord,
  Candle,
  EconomicEvent,
  GoldIntelligenceReport,
  IndicatorSnapshot,
  MacroAssessment,
  MarketDataValidationResult,
  MarketScannerPayload,
  MarketSessionsState,
  MarketSymbol,
  NewsBlackoutAssessment,
  NewsSignalCard,
  ResearchItem,
  SignalRecord,
  SymbolSpec,
  TickData,
  Timeframe,
  TimeframeAnalysis,
  TradeRecord,
  TradeSource,
  TradeStats,
  TradingViewStatus,
  UserPreferences,
  V3IntelligenceBundle,
  ZodiceDecisionSummary,
} from '../shared/types.js';
import {
  SIGNAL_DEDUP_WINDOW_MS,
  SignalDeduplicator,
  dedupeAlertsForDisplay,
  extractAlertAssetPair,
  extractAlertSignalId,
  extractSignalTimestamp,
} from '../shared/signalDeduplication.js';
import {
  DEFAULT_TV_SYMBOL,
  DEFAULT_TV_TIMEZONE,
  formatDateKeyInTimezone,
  isValidIanaTimezone,
  legacyTimezoneFromIana,
  normalizeTvSymbol,
  pricescaleToDigits,
  resolveBrokerLabel,
  resolveTvTimezone,
  roundToDigits,
} from '../shared/tradingViewConfig.js';
import type { AppDatabase } from '../server/db/database.js';
import { IndicatorEngine } from '../server/engines/indicatorEngine.js';
import { ChartAnalyzerEngine } from '../server/engines/chartAnalyzerEngine.js';
import { PerformanceEngine } from '../server/engines/performanceEngine.js';
import { BacktestEngine } from '../server/engines/backtestEngine.js';
import { ZodiceIntelligenceEngine } from '../server/engines/zodiceIntelligence.js';
import { formatInstitutionalJson } from '../server/engines/institutionalJsonFormatter.js';
import { GoldIntelligenceEngine } from '../server/engines/gold/goldIntelligenceEngine.js';
import { routeStrategies } from '../server/engines/strategyRouter.js';
import { buildMarketScannerPayload } from '../server/intelligence/marketScanner.js';
import { SessionService, getXauusdMarketState } from '../server/services/sessionService.js';
import { ApiProviderRegistry } from '../server/services/apiRegistry.js';
import type { FmpQuotaState } from '../server/services/fmpQuotaGuard.js';
import { ForexFactoryService, type ForexFactoryStatus } from '../server/services/forexFactoryService.js';
import {
  computeAdaptiveNewsPollIntervalMs,
  fetchTradingViewCalendarEvents,
  refreshEventStateAtClock,
} from '../server/services/newsIntelligenceEngine.js';
import { buildNewsSignals } from '../server/services/newsSignalService.js';
import {
  MultiSourceNewsService,
  evaluateNewsBlackout,
} from '../server/services/multiSourceNewsService.js';
import { MarketDataVerificationService } from '../server/services/marketVerificationService.js';
import {
  TelegramSignalDispatcher,
  formatAlertForTelegram,
  formatSignalForTelegram,
  resolveTelegramConfig,
  sendTelegramMessage,
} from '../server/services/telegramService.js';
import {
  isD1QuotaCooldownActive,
  WORKER_DEFAULT_PREFERENCES,
  WorkerD1Database,
  type LearningOutcomeRow,
} from './db.js';
import type { Env } from './types.js';

const ACTIVE_FIVE_TFS: Timeframe[] = ['H4', 'H1', 'M30', 'M15', 'M5'];
const TF_SECONDS: Record<Timeframe, number> = {
  D1: 86400,
  H4: 14400,
  H1: 3600,
  M30: 1800,
  M15: 900,
  M5: 300,
  M1: 60,
};

const DEFAULT_XAUUSD_SPEC: SymbolSpec = {
  symbol: 'XAUUSD',
  tickSize: 0.01,
  tickValue: 1.0,
  minLot: 0.01,
  maxLot: 100.0,
  lotStep: 0.01,
  contractSize: 100,
  digits: 2,
  marketStatus: 'UNKNOWN',
  tradingSessions: ['ASIAN', 'LONDON', 'NEW YORK'],
};

/**
 * Synchronous in-memory AppDatabase adapter so pure ZODICE engines run inside
 * Cloudflare Durable Objects while persisting asynchronously to D1.
 */
function createSyncDbShim(state: {
  signals: SignalRecord[];
  events: EconomicEvent[];
  learning: LearningOutcomeRow[];
  preferences: UserPreferences;
  onSaveSignal: (s: SignalRecord) => void;
  onSaveEvents: (events: EconomicEvent[]) => void;
  onLog: (level: string, service: string, msg: string) => void;
}): AppDatabase {
  return {
    getSignals: (limit = 50, symbol?: MarketSymbol) =>
      state.signals.filter((s) => !symbol || s.symbol === symbol).slice(0, limit),
    getActiveSignals: (symbol?: MarketSymbol) =>
      state.signals.filter(
        (s) =>
          (!symbol || s.symbol === symbol) &&
          (s.status === 'WATCHING' || s.status === 'CONFIRMED' || s.status === 'LIVE')
      ),
    saveSignal: (sig: SignalRecord) => {
      state.signals = [sig, ...state.signals.filter((s) => s.id !== sig.id)].slice(0, 250);
      state.onSaveSignal(sig);
    },
    getEconomicEvents: (limit = 100) => state.events.slice(0, limit),
    saveEconomicEvents: (events: EconomicEvent[]) => {
      state.events = events;
      state.onSaveEvents(events);
    },
    getPreferences: () => state.preferences,
    log: (level: string, service: string, msg: string) => state.onLog(level, service, msg),
    getLearningOutcomes: (limit = 100) => state.learning.slice(0, limit),
    recordLearningOutcome: (entry: LearningOutcomeRow) => {
      state.learning = [entry, ...state.learning].slice(0, 100);
    },
  } as unknown as AppDatabase;
}

export class ZodiceEngine extends DurableObject<Env> {
  private readonly d1: WorkerD1Database;
  private readonly indicatorEngine = new IndicatorEngine();
  private readonly chartAnalyzer = new ChartAnalyzerEngine();
  private readonly performanceEngine = new PerformanceEngine();
  private readonly backtestEngine = new BacktestEngine();
  private readonly sessionService = new SessionService();
  private readonly goldIntelEngine = new GoldIntelligenceEngine();
  private readonly apiRegistry = new ApiProviderRegistry();
  private readonly marketVerification: MarketDataVerificationService;
  private readonly multiNewsService: MultiSourceNewsService;
  private lastXauValidation: MarketDataValidationResult | null = null;
  private fredQuotes: { dgs10?: { price: number; prevClose: number; changePct: number; date: string }; dfii10?: { price: number; prevClose: number; changePct: number; date: string } } = {};
  private newsStatus: ForexFactoryStatus = {
    available: false,
    lastFetchAt: null,
    sourceUsed: 'https://nfs.faireconomy.media/ff_calendar_thisweek.json',
    errorMessage: null,
    isStale: true,
  };
  private lastNewsFetchAt = 0;
  private lastNews429At = 0;
  private newsRefreshPromise: Promise<ForexFactoryStatus> | null = null;
  private lastCandleHydrateAt = 0;
  private lastEventsFingerprint = '';
  private lastMacroFetchAt = 0;
  private lastAnalysisAt = 0;
  private lastSuccessfulAnalysisAt: number | null = null;
  private filteredWaitCount = 0;
  private lastAiAnalysisAt: number | null = null;
  private lastWebhookCallbackAt: number | null = null;
  private readonly pushedSignalWebhookIds = new Set<string>();
  private readonly signalDeduplicator = new SignalDeduplicator(SIGNAL_DEDUP_WINDOW_MS);
  private readonly telegramDispatcher = new TelegramSignalDispatcher();
  private signalWebhookPushCount = 0;
  private lastSignalWebhookPushAt: number | null = null;
  private lastSignalWebhookId: string | null = null;
  private lastSignalWebhookHttpStatus: number | null = null;
  private lastSignalWebhookError: string | null = null;
  private alertWebhookPushCount = 0;
  private lastAlertWebhookPushAt: number | null = null;
  private lastAlertWebhookId: string | null = null;
  private lastAlertWebhookHttpStatus: number | null = null;
  private lastAlertWebhookError: string | null = null;
  private broadcastSeq = 0;
  private wsMetrics = {
    totalConnections: 0,
    messagesReceived: 0,
    pingsHandled: 0,
    syncRequests: 0,
    socketErrors: 0,
    sendFailures: 0,
    lastDisconnectCode: null as number | null,
    lastDisconnectAt: null as number | null,
    lastAlarmAt: null as number | null,
    lastAlarmError: null as string | null,
    alarmRuns: 0,
  };
  private awaitingFreshFeed = false;
  private lastResetAt: number | null = null;
  private latestAiAnalysis: {
    provider: 'WEBHOOK' | 'OPENAI' | 'ANTHROPIC' | 'DETERMINISTIC';
    model: string;
    generatedAt: number;
    headline: string;
    verdict: 'BUY' | 'SELL' | 'WAIT' | 'NO_TRADE';
    conviction: 'HIGH' | 'MODERATE' | 'LOW';
    executiveThesis: string;
    timeframeAlignment: Array<{ timeframe: Timeframe; label: string; bias: string; note: string }>;
    liquidityThesis: string;
    structuralInvalidation: string;
    executionGuidance: string;
    riskWarnings: string[];
    webhookForwarded: boolean;
  } | null = null;

  private initialized = false;
  private preferences: UserPreferences = WORKER_DEFAULT_PREFERENCES;
  private signals: SignalRecord[] = [];
  private events: EconomicEvent[] = [];
  private trades: TradeRecord[] = [];
  private alerts: AlertRecord[] = [];
  private researchItems: ResearchItem[] = [];
  private learning: LearningOutcomeRow[] = [];
  private logs: { id: number; level: string; service: string; message: string; timestamp: number }[] = [];

  private tick: TickData | null = null;
  private symbolSpec: SymbolSpec = { ...DEFAULT_XAUUSD_SPEC };
  private tvStatus: TradingViewStatus = {
    symbol: 'XAUUSD',
    state: 'CONNECTING',
    feedStatus: 'DISCONNECTED',
    sourceName: `TradingView Live (${DEFAULT_TV_SYMBOL})`,
    tvSymbol: DEFAULT_TV_SYMBOL,
    broker: resolveBrokerLabel(DEFAULT_TV_SYMBOL),
    tvTimezone: DEFAULT_TV_TIMEZONE,
    lastTickTime: null,
    lastCandleTime: { D1: null, H4: null, H1: null, M30: null, M15: null, M5: null, M1: null },
    missingCandles: { D1: 0, H4: 0, H1: 0, M30: 0, M15: 0, M5: 0, M1: 0 },
    dataAgeMs: null,
    isStale: true,
    reconnectAttempts: 0,
    errorMessage: 'Connecting to live XAUUSD market feed...',
  };
  private candles: Record<Timeframe, Candle[]> = { D1: [], H4: [], H1: [], M30: [], M15: [], M5: [], M1: [] };
  private indicators: Record<Timeframe, IndicatorSnapshot | null> = { D1: null, H4: null, H1: null, M30: null, M15: null, M5: null, M1: null };
  private analysis: Record<Timeframe, TimeframeAnalysis | null> = { D1: null, H4: null, H1: null, M30: null, M15: null, M5: null, M1: null };
  private zodiceSummary: ZodiceDecisionSummary | null = null;
  private latestSignal: SignalRecord | null = null;
  private lastGoldIntel: GoldIntelligenceReport | null = null;
  private macro: MacroAssessment = {
    classification: 'NEUTRAL',
    score: 0,
    summary: 'Live macro assessment initializing...',
    factors: [],
    updatedAt: Date.now(),
  };

  private readonly zodiceEngine: ZodiceIntelligenceEngine;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx as never, env);
    this.d1 = new WorkerD1Database(env.DB);
    this.marketVerification = new MarketDataVerificationService(this.apiRegistry);
    this.multiNewsService = new MultiSourceNewsService(this.apiRegistry);
    this.apiRegistry.setFmpQuotaListener((state) => {
      this.ctx.waitUntil(this.ctx.storage.put('fmpDailyQuota', state));
    });

    // Hydrate Worker Secrets into apiRegistry env-safe lookup
    if (env.FINANCIAL_MODELING_PREP_API_KEY) {
      this.apiRegistry.configureProvider({
        id: 'fmp_gold',
        apiKey: env.FINANCIAL_MODELING_PREP_API_KEY,
        enabled: true,
      });
    }
    if (env.FINNHUB_API_KEY) this.apiRegistry.configureProvider({ id: 'finnhub_news', apiKey: env.FINNHUB_API_KEY, enabled: true });
    if (env.FRED_API_KEY) this.apiRegistry.configureProvider({ id: 'fred_macro', apiKey: env.FRED_API_KEY, enabled: true });
    if (env.AI_REASONING_API_KEY) this.apiRegistry.configureProvider({ id: 'ai_reasoning', apiKey: env.AI_REASONING_API_KEY, enabled: true });

    const shim = createSyncDbShim({
      signals: this.signals,
      events: this.events,
      learning: this.learning,
      preferences: this.preferences,
      onSaveSignal: (s) => {
        this.signals = [s, ...this.signals.filter((x) => x.id !== s.id)].slice(0, 250);
        this.ctx.waitUntil(this.d1.saveSignal(s));
      },
      onSaveEvents: (events) => {
        this.events = events;
        if (!isD1QuotaCooldownActive()) {
          const capped = events.slice(0, 60);
          const fp = this.computeEventsFingerprint(capped);
          if (fp !== this.lastEventsFingerprint) {
            this.lastEventsFingerprint = fp;
            this.ctx.waitUntil(this.d1.saveEconomicEvents(capped));
          }
        }
      },
      onLog: (level, service, msg) => {
        this.ctx.waitUntil(this.d1.log(level, service, msg));
      },
    });
    this.zodiceEngine = new ZodiceIntelligenceEngine(shim);
  }

  private initPromise: Promise<void> | null = null;

  private async ensureInitialized(): Promise<void> {
    if (this.initialized) return;
    if (this.initPromise) return this.initPromise;
    this.initPromise = (async () => {
      try {
        // Ensure D1 schema tables/indexes exist before reading or batching
        await this.d1.ensureSchema(false);
        const [storedPrefs, storedAlerts, storedFmpQuota, prefs, sigs, evs, trs, alts, resItems, learn, logs, h4c, h1c, m30c, m15c, m5c, latestMacro] =
        await Promise.all([
          this.ctx.storage.get<UserPreferences>('preferences'),
          this.ctx.storage.get<AlertRecord[]>('alerts'),
          this.ctx.storage.get<FmpQuotaState>('fmpDailyQuota'),
          this.d1.getPreferences(),
          this.d1.getSignals(100, 'XAUUSD', true),
          this.d1.getEconomicEvents(100),
          this.d1.getTrades(undefined, 'XAUUSD'),
          this.d1.getAlerts(100),
          this.d1.getResearchItems(100),
          this.d1.getLearningOutcomes(100),
          this.d1.getLogs(50),
          this.d1.getCachedCandles('H4', 150),
          this.d1.getCachedCandles('H1', 150),
          this.d1.getCachedCandles('M30', 150),
          this.d1.getCachedCandles('M15', 150),
          this.d1.getCachedCandles('M5', 150),
          this.d1.getLatestMacro(),
        ]);

      const mergedPrefs: UserPreferences = {
        ...prefs,
        ...(storedPrefs ?? {}),
        tradingViewXauSymbol: normalizeTvSymbol(
          storedPrefs?.tradingViewXauSymbol ?? prefs.tradingViewXauSymbol
        ),
        tradingViewTimezone: resolveTvTimezone(storedPrefs ?? prefs),
        galaxy: {
          ...WORKER_DEFAULT_PREFERENCES.galaxy!,
          ...(prefs.galaxy ?? {}),
          ...(storedPrefs?.galaxy ?? {}),
        },
        indicators: {
          ...prefs.indicators,
          ...(storedPrefs?.indicators ?? {}),
        },
      };
      const resolvedSymbol = normalizeTvSymbol(mergedPrefs.tradingViewXauSymbol);
      const resolvedTz = resolveTvTimezone(mergedPrefs);
      const cacheMeta = await this.ctx.storage.get<{
        tvSymbol?: string;
        tvTimezone?: string;
        source?: string;
      }>('candlesCacheMeta');
      const cacheValid =
        cacheMeta?.source === 'TRADINGVIEW_WS' &&
        cacheMeta?.tvSymbol === resolvedSymbol;

      const alertMap = new Map<string, AlertRecord>();
      for (const a of alts) alertMap.set(a.id, a);
      for (const a of storedAlerts ?? []) {
        const prev = alertMap.get(a.id);
        alertMap.set(a.id, prev ? { ...prev, ...a, read: prev.read || a.read } : a);
      }
      const mergedAlerts = Array.from(alertMap.values())
        .sort((a, b) => b.timestamp - a.timestamp)
        .slice(0, 100);
      this.preferences = mergedPrefs;
      this.signals = sigs;
      this.latestSignal = sigs[0] ?? null;
      this.events = evs;
      this.lastEventsFingerprint = this.computeEventsFingerprint(evs.slice(0, 60));
      this.trades = trs;
      this.alerts = mergedAlerts;
      this.researchItems = resItems;
      this.learning = learn;
      this.logs = logs;
      this.apiRegistry.hydrateFmpQuota(storedFmpQuota);
      if (cacheValid) {
        this.candles.H4 = h4c;
        this.candles.H1 = h1c;
        this.candles.M30 = m30c;
        this.candles.M15 = m15c;
        this.candles.M5 = m5c;
      } else {
        // Purge legacy GC=F shifted candles or candles from a different broker feed
        this.candles.H4 = [];
        this.candles.H1 = [];
        this.candles.M30 = [];
        this.candles.M15 = [];
        this.candles.M5 = [];
        await this.d1.clearCandlesCache();
      }
      if (latestMacro) this.macro = latestMacro;
      this.tvStatus.tvSymbol = resolvedSymbol;
      this.tvStatus.broker = resolveBrokerLabel(resolvedSymbol);
      this.tvStatus.tvTimezone = resolvedTz;
      this.tvStatus.sourceName = `TradingView Live (${resolvedSymbol})`;

        this.initialized = true;
        // Schedule background alarm if none active
        const currentAlarm = await this.ctx.storage.getAlarm();
        if (!currentAlarm) {
          await this.ctx.storage.setAlarm(Date.now() + 3000);
        }
        // Run immediate initial market poll, exact TradingView WebSocket candle hydration, news & macro providers
        await this.pollMarketData();
        await this.hydrateHistoricalCandles(!cacheValid);
        await this.refreshNews();
        await this.refreshMacroAndProviders(true);
        this.runAnalysisCycle(false);
      } catch (err) {
        console.error('ZodiceEngine D1 init error:', err);
        this.wsMetrics.lastAlarmError = err instanceof Error ? err.message : String(err);
        // Ensure alarm still fires so transient cold-start failures self-heal
        try {
          await this.ctx.storage.setAlarm(Date.now() + 5000);
        } catch {
          // ignore storage error
        }
      } finally {
        this.initPromise = null;
      }
    })();
    return this.initPromise;
  }

  private isValidCloseCode(code?: number): number {
    if (typeof code !== 'number' || !Number.isInteger(code)) return 1000;
    if (code === 1000) return 1000;
    if (code >= 3000 && code <= 4999) return code;
    return 1000;
  }

  private closeWebSocketSafe(ws: WebSocket, code = 1000, reason = 'normal'): void {
    try {
      if (ws.readyState === 0 || ws.readyState === 1) {
        ws.close(this.isValidCloseCode(code), reason.slice(0, 120));
      }
    } catch {
      // socket already closed/terminated
    }
  }

  private sendToSocket(ws: WebSocket, msg: string): boolean {
    try {
      if (ws.readyState !== 1) return false;
      ws.send(msg);
      return true;
    } catch {
      this.wsMetrics.sendFailures += 1;
      this.closeWebSocketSafe(ws, 1011, 'send_failed');
      return false;
    }
  }

  private sendSnapshotToSocket(ws: WebSocket): void {
    const now = Date.now();
    this.sendToSocket(
      ws,
      JSON.stringify({ type: 'overview', payload: this.buildOverview(), ts: now, seq: this.broadcastSeq })
    );
    for (const tf of ACTIVE_FIVE_TFS) {
      if (this.candles[tf].length > 0) {
        this.sendToSocket(
          ws,
          JSON.stringify({
            type: 'candles',
            payload: { timeframe: tf, candles: this.candles[tf] },
            ts: now,
            seq: this.broadcastSeq,
          })
        );
      }
    }
  }

  private broadcast(type: string, payload: unknown): void {
    this.broadcastSeq += 1;
    const msg = JSON.stringify({ type, payload, ts: Date.now(), seq: this.broadcastSeq });
    for (const ws of this.ctx.getWebSockets()) {
      this.sendToSocket(ws, msg);
    }
  }

  private async fetchWithRetry(
    url: string,
    init: RequestInit = {},
    opts: { timeoutMs?: number; retries?: number; baseDelayMs?: number; maxDelayMs?: number; shouldRetryResponse?: (res: Response, attempt: number) => boolean } = {}
  ): Promise<Response> {
    return sharedFetchWithRetry(url, init, {
      timeoutMs: opts.timeoutMs ?? 6000,
      retries: opts.retries ?? 2,
      baseDelayMs: opts.baseDelayMs ?? 250,
      maxDelayMs: opts.maxDelayMs ?? 4000,
      shouldRetryResponse: opts.shouldRetryResponse,
    });
  }

  private getWebSocketHealth() {
    const sockets = this.ctx.getWebSockets();
    let oldestConnectedAt: number | null = null;
    for (const ws of sockets) {
      try {
        const att = ws.deserializeAttachment() as { connectedAt?: number } | null;
        if (att?.connectedAt && (oldestConnectedAt === null || att.connectedAt < oldestConnectedAt)) {
          oldestConnectedAt = att.connectedAt;
        }
      } catch {
        // ignore detached socket
      }
    }
    return {
      activeConnections: sockets.length,
      broadcastSeq: this.broadcastSeq,
      oldestConnectedAt,
      ...this.wsMetrics,
    };
  }

  private ingestTick(tick: TickData): void {
    this.tick = tick;
    const now = Date.now();
    this.tvStatus = {
      ...this.tvStatus,
      state: 'CONNECTED',
      feedStatus: 'LIVE',
      lastTickTime: now,
      dataAgeMs: 0,
      isStale: false,
      reconnectAttempts: 0,
      errorMessage: null,
    };

    // Only update the active forming candle from scanner ticks when the market is open.
    // Never fabricate phantom flat doji candles during holidays/weekends or across multi-bar gaps.
    const marketOpen = getXauusdMarketState(new Date(tick.time)).status === 'OPEN';
    if (!marketOpen) {
      return;
    }

    const digits = this.symbolSpec.digits || 2;
    const minStep = this.symbolSpec.tickSize || Math.pow(10, -digits);
    const secNow = Math.floor(tick.time / 1000);
    for (const tf of ACTIVE_FIVE_TFS) {
      const tfSec = TF_SECONDS[tf];
      const barTime = Math.floor(secNow / tfSec) * tfSec;
      const list = this.candles[tf];
      const last = list[list.length - 1];
      if (!last) continue;
      if (last.time === barTime) {
        last.high = roundToDigits(Math.max(last.high, tick.last), digits);
        last.low = roundToDigits(Math.min(last.low, tick.last), digits);
        last.close = roundToDigits(tick.last, digits);
        last.volume += 1;
        this.tvStatus.lastCandleTime[tf] = barTime * 1000;
      } else if (
        last.time < barTime &&
        barTime - last.time === tfSec &&
        Math.abs(tick.last - last.close) >= minStep
      ) {
        last.isComplete = true;
        list.push({
          time: barTime,
          open: roundToDigits(last.close, digits),
          high: roundToDigits(Math.max(last.close, tick.last), digits),
          low: roundToDigits(Math.min(last.close, tick.last), digits),
          close: roundToDigits(tick.last, digits),
          volume: 1,
          isComplete: false,
        });
        if (list.length > 300) list.shift();
        this.tvStatus.lastCandleTime[tf] = barTime * 1000;
      }
    }
  }

  private async fetchYahooCandles(
    symbol: string,
    interval: string,
    range: string,
    host: 'query1.finance.yahoo.com' | 'query2.finance.yahoo.com' = 'query1.finance.yahoo.com'
  ): Promise<Candle[]> {
    const url = `https://${host}/v8/finance/chart/${encodeURIComponent(symbol)}?interval=${encodeURIComponent(interval)}&range=${encodeURIComponent(range)}`;
    const res = await this.fetchWithRetry(
      url,
      { headers: { 'User-Agent': 'Mozilla/5.0 (compatible; ZodiceAI/2.0)' } },
      { timeoutMs: 6000, retries: 1 }
    );
    if (!res.ok) return [];
    const json = (await res.json()) as {
      chart?: {
        result?: Array<{
          timestamp?: number[];
          indicators?: {
            quote?: Array<{
              open?: Array<number | null>;
              high?: Array<number | null>;
              low?: Array<number | null>;
              close?: Array<number | null>;
              volume?: Array<number | null>;
            }>;
          };
        }>;
      };
    };
    const r = json.chart?.result?.[0];
    const ts = r?.timestamp || [];
    const q = r?.indicators?.quote?.[0];
    if (!q || ts.length === 0) return [];
    const out: Candle[] = [];
    for (let i = 0; i < ts.length; i++) {
      const o = q.open?.[i];
      const h = q.high?.[i];
      const l = q.low?.[i];
      const c = q.close?.[i];
      if (o == null || h == null || l == null || c == null) continue;
      if (!Number.isFinite(o) || !Number.isFinite(h) || !Number.isFinite(l) || !Number.isFinite(c)) continue;
      out.push({
        time: ts[i],
        open: Number(o.toFixed(2)),
        high: Number(h.toFixed(2)),
        low: Number(l.toFixed(2)),
        close: Number(c.toFixed(2)),
        volume: Math.max(1, Math.round(q.volume?.[i] ?? 100)),
        isComplete: i < ts.length - 1,
      });
    }
    return out;
  }

  private bucketCandles(source: Candle[], tfSec: number): Candle[] {
    const map = new Map<number, Candle>();
    for (const c of source) {
      const t = Math.floor(c.time / tfSec) * tfSec;
      const ex = map.get(t);
      if (!ex) {
        map.set(t, { ...c, time: t });
      } else {
        ex.high = Number(Math.max(ex.high, c.high).toFixed(2));
        ex.low = Number(Math.min(ex.low, c.low).toFixed(2));
        ex.close = c.close;
        ex.volume += c.volume;
        ex.isComplete = ex.isComplete && c.isComplete;
      }
    }
    return Array.from(map.values()).sort((a, b) => a.time - b.time);
  }

  private alignCandlesToSpot(bars: Candle[]): Candle[] {
    if (!this.tick || bars.length === 0) return bars;
    const lastClose = bars[bars.length - 1].close;
    const offset = this.tick.last - lastClose;
    if (!Number.isFinite(offset) || Math.abs(offset) < 0.05 || Math.abs(offset) > 150) return bars;
    return bars.map((c) => ({
      ...c,
      open: Number((c.open + offset).toFixed(2)),
      high: Number((c.high + offset).toFixed(2)),
      low: Number((c.low + offset).toFixed(2)),
      close: Number((c.close + offset).toFixed(2)),
    }));
  }

  private async fetchTradingViewCandlesWs(
    tvSymbol: string,
    tvTimezone: string,
    timeframes: Timeframe[],
    barCount = 250
  ): Promise<Partial<Record<Timeframe, Candle[]>>> {
    const tvResByTf: Record<Timeframe, string> = {
      D1: '1D',
      H4: '240',
      H1: '60',
      M30: '30',
      M15: '15',
      M5: '5',
      M1: '1',
    };
    const pack = (msg: string) => `~m~${msg.length}~m~${msg}`;
    const result: Partial<Record<Timeframe, Candle[]>> = {};
    const received = new Set<Timeframe>();
    const sessionToTf: Record<string, Timeframe> = {};

    const res = await this.fetchWithRetry(
      'https://data.tradingview.com/socket.io/websocket',
      {
        headers: {
          Upgrade: 'websocket',
          Origin: 'https://www.tradingview.com',
        },
      },
      {
        timeoutMs: 6000,
        retries: 1,
        baseDelayMs: 250,
        maxDelayMs: 2000,
        shouldRetryResponse: (r) => r.status !== 101 && isRetryableHttpStatus(r.status),
      }
    );
    const ws = res.webSocket;
    if (!ws) {
      throw new Error('TradingView WebSocket upgrade unavailable in Worker runtime');
    }
    ws.accept();

    await new Promise<void>((resolve) => {
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        try {
          ws.close(1000, 'hydrated');
        } catch {
          // ignore close errors
        }
        resolve();
      };
      const timeout = setTimeout(done, 8000);

      ws.addEventListener('message', (event: MessageEvent) => {
        const text =
          typeof event.data === 'string'
            ? event.data
            : event.data instanceof ArrayBuffer
              ? new TextDecoder().decode(event.data)
              : '';
        if (!text) return;
        const frames = text.split(/~m~\d+~m~/).filter(Boolean);
        for (const frame of frames) {
          if (frame.startsWith('~h~')) {
            try {
              ws.send(pack(frame));
            } catch {
              // ignore heartbeat errors
            }
            continue;
          }
          try {
            const parsed = JSON.parse(frame) as { m?: string; p?: unknown[] };
            if (parsed.m === 'symbol_resolved' && Array.isArray(parsed.p)) {
              const meta = parsed.p[2] as
                | { pricescale?: number; minmov?: number; minmove2?: number }
                | undefined;
              if (meta && typeof meta.pricescale === 'number' && meta.pricescale > 0) {
                const digits = pricescaleToDigits(meta.pricescale, this.symbolSpec.digits);
                const tickSize =
                  typeof meta.minmov === 'number' && meta.minmov > 0
                    ? meta.minmov / meta.pricescale
                    : Math.pow(10, -digits);
                this.symbolSpec = {
                  ...this.symbolSpec,
                  digits,
                  tickSize,
                };
              }
              continue;
            }
            if ((parsed.m === 'timescale_update' || parsed.m === 'du') && Array.isArray(parsed.p)) {
              const sessionId = String(parsed.p[0] || '');
              const tf = sessionToTf[sessionId];
              const seriesObj = parsed.p[1] as { sds_1?: { s?: Array<{ v?: number[] }> } } | undefined;
              const bars = seriesObj?.sds_1?.s;
              if (!tf || !Array.isArray(bars) || bars.length === 0) continue;

              const digits = this.symbolSpec.digits || 2;
              const dedupMap = new Map<number, Candle>();
              for (const existingBar of result[tf] ?? []) {
                dedupMap.set(existingBar.time, existingBar);
              }
              for (const b of bars) {
                const v = b.v;
                if (!v || v.length < 5) continue;
                const time = Math.floor(v[0]);
                const open = roundToDigits(v[1], digits);
                const high = roundToDigits(v[2], digits);
                const low = roundToDigits(v[3], digits);
                const close = roundToDigits(v[4], digits);
                const volume = Number(v[5] ?? 0);
                if (
                  !Number.isFinite(time) ||
                  !Number.isFinite(open) ||
                  !Number.isFinite(high) ||
                  !Number.isFinite(low) ||
                  !Number.isFinite(close)
                ) {
                  continue;
                }
                dedupMap.set(time, { time, open, high, low, close, volume, isComplete: true });
              }
              const sorted = Array.from(dedupMap.values())
                .sort((a, b) => a.time - b.time)
                .slice(-300);
              for (let i = 0; i < sorted.length - 1; i++) {
                sorted[i].isComplete = true;
              }
              if (sorted.length > 0) {
                sorted[sorted.length - 1].isComplete = false;
                result[tf] = sorted;
                if (sorted.length >= 25) {
                  received.add(tf);
                }
              }
              if (received.size >= timeframes.length) {
                done();
                return;
              }
            }
          } catch {
            // ignore non-JSON frame
          }
        }
      });

      ws.addEventListener('error', done);
      ws.addEventListener('close', done);

      try {
        ws.send(pack(JSON.stringify({ m: 'set_auth_token', p: ['unauthorized_user_token'] })));
        for (const tf of timeframes) {
          const sessionId = `cs_w_${tf.toLowerCase()}`;
          sessionToTf[sessionId] = tf;
          ws.send(pack(JSON.stringify({ m: 'chart_create_session', p: [sessionId, ''] })));
          ws.send(pack(JSON.stringify({ m: 'switch_timezone', p: [sessionId, tvTimezone] })));
          ws.send(
            pack(
              JSON.stringify({
                m: 'resolve_symbol',
                p: [
                  sessionId,
                  'sds_sym_1',
                  '=' + JSON.stringify({ symbol: tvSymbol, adjustment: 'splits' }),
                ],
              })
            )
          );
          ws.send(
            pack(
              JSON.stringify({
                m: 'create_series',
                p: [sessionId, 'sds_1', 's1', 'sds_sym_1', tvResByTf[tf], barCount, ''],
              })
            )
          );
        }
      } catch {
        done();
      }
    });

    return result;
  }

  public async hydrateHistoricalCandles(force = false): Promise<boolean> {
    const now = Date.now();
    const hasClients = this.ctx.getWebSockets().length > 0;
    const minIntervalMs = hasClients ? 60_000 : 3 * 60_000;
    const needsAny = ACTIVE_FIVE_TFS.some((tf) => this.candles[tf].length < 40);
    if (!force && !needsAny && now - this.lastCandleHydrateAt < minIntervalMs) {
      return false;
    }
    this.lastCandleHydrateAt = now;
    const tvSymbol = normalizeTvSymbol(this.preferences.tradingViewXauSymbol);
    const tvTimezone = resolveTvTimezone(this.preferences);
    const t0 = Date.now();
    try {
      // Primary: Direct live TradingView WebSocket stream matching exact broker & timezone
      const tvSeries = await this.fetchTradingViewCandlesWs(
        tvSymbol,
        tvTimezone,
        ACTIVE_FIVE_TFS,
        250
      ).catch((err) => {
        console.warn('TradingView WS candle hydration warning:', err instanceof Error ? err.message : err);
        return {} as Partial<Record<Timeframe, Candle[]>>;
      });

      let updated = false;
      for (const tf of ACTIVE_FIVE_TFS) {
        const bars = tvSeries[tf];
        if (bars && bars.length >= 25) {
          this.candles[tf] = bars.slice(-300);
          this.tvStatus.lastCandleTime[tf] = bars[bars.length - 1].time * 1000;
          this.broadcast('candles', { timeframe: tf, candles: this.candles[tf] });
          updated = true;
        }
      }

      if (updated) {
        this.tvStatus.tvSymbol = tvSymbol;
        this.tvStatus.broker = resolveBrokerLabel(tvSymbol);
        this.tvStatus.tvTimezone = tvTimezone;
        this.tvStatus.sourceName = `TradingView Live (${tvSymbol})`;
        await this.ctx.storage.put('candlesCacheMeta', {
          tvSymbol,
          tvTimezone,
          source: 'TRADINGVIEW_WS',
          updatedAt: now,
        });
        this.apiRegistry.markSuccess('tv_market', Math.max(1, Date.now() - t0), 'REALTIME');
        this.broadcast('tv_status', this.tvStatus);
        return true;
      }

      // Never inject shifted COMEX GC=F futures candles into a spot TradingView broker chart.
      // Preserve any existing verified TradingView bars and retry on the next alarm cycle.
      return false;
    } catch (err) {
      console.error('hydrateHistoricalCandles error:', err);
      return false;
    }
  }

  public async refreshNews(force = false): Promise<ForexFactoryStatus> {
    if (this.newsRefreshPromise) return this.newsRefreshPromise;
    const now = Date.now();
    const adaptiveMs = computeAdaptiveNewsPollIntervalMs(this.events, now);
    if (!force && this.events.length > 0 && now - this.lastNewsFetchAt < adaptiveMs) {
      this.events = this.events.map((e) => refreshEventStateAtClock(e, now));
      return this.getNewsStatus(now);
    }

    const run = async (): Promise<ForexFactoryStatus> => {
      this.lastNewsFetchAt = now;
      const mergedMap = new Map<string, EconomicEvent>();
      for (const existing of this.events) {
        mergedMap.set(existing.id, refreshEventStateAtClock(existing, now));
      }

      // 1 & 2. Fetch TradingView US Calendar and ForexFactory public JSON in parallel
      const ffUrl = 'https://nfs.faireconomy.media/ff_calendar_thisweek.json';
      const ffStart = Date.now();
      const ffAllowed = now - this.lastNews429At >= 30 * 60_000;
      const [tvRes, ffResult] = await Promise.all([
        fetchTradingViewCalendarEvents(now),
        ffAllowed
          ? this.fetchWithRetry(
              ffUrl,
              {
                headers: {
                  'User-Agent': 'Mozilla/5.0 (compatible; ZodiceAI/2.0)',
                  Accept: 'application/json',
                },
              },
              { timeoutMs: 4500, retries: 0 }
            ).catch(() => null)
          : Promise.resolve(null),
      ]);
      let gotFresh = false;
      let sourceUsed = this.newsStatus.sourceUsed;
      let providerErr: string | null = tvRes.error;

      if (tvRes.events.length > 0) {
        gotFresh = true;
        sourceUsed = 'TradingView Economic Calendar (US)';
        providerErr = null;
        this.apiRegistry.markSuccess('tv_calendar', Date.now() - ffStart, 'REALTIME');
        // Replace legacy ff_usd_* non-manual rows with canonical TradingView US events
        for (const [k, v] of Array.from(mergedMap.entries())) {
          if (!v.isManualEntry && k.startsWith('ff_usd_')) {
            mergedMap.delete(k);
          }
        }
        for (const incoming of tvRes.events) {
          const prev = mergedMap.get(incoming.id);
          if (prev) {
            const prevChanged = prev.previous && incoming.previous && prev.previous !== incoming.previous;
            mergedMap.set(incoming.id, {
              ...incoming,
              previousRevision: prevChanged ? prev.previous : prev.previousRevision ?? null,
              actual: incoming.actual ?? (prev.actualStatus === 'VERIFIED' ? prev.actual : null),
              actualStatus:
                incoming.actualStatus === 'VERIFIED'
                  ? 'VERIFIED'
                  : prev.actualStatus === 'VERIFIED'
                    ? 'VERIFIED'
                    : incoming.actualStatus,
            });
          } else {
            mergedMap.set(incoming.id, incoming);
          }
        }
      } else if (tvRes.error) {
        this.apiRegistry.markFailure('tv_calendar', tvRes.error, 'DEGRADED');
      }

      let ffOk = false;
      if (ffResult) {
        if (ffResult.status === 429) {
          this.lastNews429At = now;
          if (!gotFresh) providerErr = 'ForexFactory HTTP 429';
        } else if (ffResult.ok) {
          try {
            const items = (await ffResult.json()) as Array<{
              title?: string;
              country?: string;
              date?: string;
              impact?: string;
              forecast?: string;
              previous?: string;
              actual?: string;
            }>;
            if (Array.isArray(items)) {
              const ffShim = new ForexFactoryService({
                getEconomicEvents: () => this.events,
                saveEconomicEvents: () => {},
              } as unknown as AppDatabase);
              const parsed = ffShim.parseFeedJson(items, ffUrl, now);
              if (parsed.length > 0) {
                gotFresh = true;
                ffOk = true;
                sourceUsed = tvRes.events.length > 0 ? 'TradingView + ForexFactory' : ffUrl;
                for (const ev of parsed) {
                  if (!mergedMap.has(ev.id)) {
                    mergedMap.set(ev.id, refreshEventStateAtClock(ev, now));
                  }
                }
                this.apiRegistry.markSuccess('forexfactory_calendar', Date.now() - ffStart, 'REALTIME');
              }
            }
          } catch {
            // keep TradingView result if available
          }
        }
      }
      if (!ffOk && (tvRes.events.length > 0 || this.events.length > 0)) {
        // Seamless failover status so ForexFactory does not appear stuck disconnected
        this.apiRegistry.markSuccess(
          'forexfactory_calendar',
          Date.now() - ffStart,
          tvRes.events.length > 0 ? 'REALTIME' : 'DELAYED'
        );
      }

      // 3. Optional Finnhub Economic Calendar if configured and still no fresh feed
      if (!gotFresh && this.env.FINNHUB_API_KEY) {
        try {
          const from = new Date(now - 24 * 3600_000).toISOString().slice(0, 10);
          const to = new Date(now + 7 * 24 * 3600_000).toISOString().slice(0, 10);
          const fhRes = await this.fetchWithRetry(
            `https://finnhub.io/api/v1/calendar/economic?from=${from}&to=${to}&token=${encodeURIComponent(this.env.FINNHUB_API_KEY)}`,
            {},
            { timeoutMs: 5000, retries: 1 }
          );
          if (fhRes.ok) {
            const fhJson = (await fhRes.json()) as {
              economicCalendar?: Array<{
                event?: string;
                country?: string;
                time?: string;
                impact?: string;
                estimate?: number | string | null;
                prev?: number | string | null;
                actual?: number | string | null;
              }>;
            };
            const mapped = (fhJson.economicCalendar || [])
              .filter((e) => (e.country || '').toUpperCase() === 'US' && e.event)
              .map((e) => ({
                title: e.event,
                country: 'USD',
                date: e.time ? new Date(e.time.replace(' ', 'T') + 'Z').toISOString() : new Date(now).toISOString(),
                impact: String(e.impact || 'LOW').toUpperCase(),
                forecast: e.estimate != null ? String(e.estimate) : '',
                previous: e.prev != null ? String(e.prev) : '',
                actual: e.actual != null ? String(e.actual) : '',
              }));
            if (mapped.length > 0) {
              const ffShim = new ForexFactoryService({
                getEconomicEvents: () => this.events,
                saveEconomicEvents: () => {},
              } as unknown as AppDatabase);
              const parsed = ffShim.parseFeedJson(mapped, 'https://finnhub.io/api/v1/calendar/economic', now);
              if (parsed.length > 0) {
                gotFresh = true;
                sourceUsed = 'Finnhub Economic Calendar (USD)';
                providerErr = null;
                for (const ev of parsed) {
                  mergedMap.set(ev.id, refreshEventStateAtClock(ev, now));
                }
                this.apiRegistry.markSuccess('finnhub_news', 150, 'REALTIME');
              }
            }
          }
        } catch {
          // fall through
        }
      }

      const finalEvents = Array.from(mergedMap.values()).sort((a, b) => a.timestamp - b.timestamp);
      this.events = finalEvents;
      if (gotFresh && finalEvents.length > 0) {
        const cappedEvents = finalEvents.slice(0, 60);
        const fingerprint = this.computeEventsFingerprint(cappedEvents);
        if (fingerprint !== this.lastEventsFingerprint && !isD1QuotaCooldownActive()) {
          this.lastEventsFingerprint = fingerprint;
          this.ctx.waitUntil(
            this.d1.saveEconomicEvents(cappedEvents).catch((dbErr) => {
              console.error('saveEconomicEvents D1 error:', dbErr);
            })
          );
        }
        this.newsStatus = {
          available: true,
          lastFetchAt: now,
          sourceUsed,
          errorMessage: null,
          isStale: false,
        };
      } else {
        this.newsStatus = {
          available: this.events.length > 0,
          lastFetchAt: this.newsStatus.lastFetchAt,
          sourceUsed,
          errorMessage: providerErr || 'News providers temporarily unavailable',
          isStale: true,
        };
        this.apiRegistry.markFailure('forexfactory_calendar', this.newsStatus.errorMessage || 'Unavailable', 'DEGRADED');
      }
      return this.getNewsStatus(now);
    };

    this.newsRefreshPromise = run().finally(() => {
      this.newsRefreshPromise = null;
    });
    return this.newsRefreshPromise;
  }

  private computeEventsFingerprint(events: EconomicEvent[]): string {
    return events
      .map((e) => `${e.id}:${e.actual ?? ''}:${e.forecast ?? ''}:${e.previous ?? ''}:${e.impact}`)
      .join('|');
  }

  public getNewsStatus(now = Date.now()): ForexFactoryStatus {
    const stale = !this.newsStatus.lastFetchAt || now - this.newsStatus.lastFetchAt > 45 * 60_000;
    return {
      ...this.newsStatus,
      available: this.events.length > 0 && !stale ? true : this.newsStatus.available,
      isStale: stale || this.newsStatus.isStale,
    };
  }

  public getNewsRisk(now = Date.now()): 'LOW' | 'MEDIUM' | 'HIGH' | 'EXTREME' | 'UNKNOWN' {
    const status = this.getNewsStatus(now);
    if (!status.available || this.events.length === 0) return 'UNKNOWN';
    const upcomingUsd = this.events.filter(
      (e) => e.currency === 'USD' && e.timestamp >= now - 30 * 60_000 && e.timestamp <= now + 4 * 3600_000
    );
    if (upcomingUsd.some((e) => e.impact === 'HIGH' && Math.abs(e.timestamp - now) <= 15 * 60_000)) {
      return 'EXTREME';
    }
    if (upcomingUsd.some((e) => e.impact === 'HIGH' && Math.abs(e.timestamp - now) <= 45 * 60_000)) {
      return 'HIGH';
    }
    if (upcomingUsd.some((e) => e.impact === 'HIGH' || (e.impact === 'MEDIUM' && Math.abs(e.timestamp - now) <= 30 * 60_000))) {
      return 'MEDIUM';
    }
    return 'LOW';
  }

  public async refreshMacroAndProviders(force = false): Promise<void> {
    const now = Date.now();
    const hasUnpolledConfigured = this.apiRegistry
      .getAllStatuses()
      .some((p) => p.enabled && p.configured && p.status === 'DISCONNECTED' && p.requestCount === 0);
    if (!force && !hasUnpolledConfigured && this.lastMacroFetchAt > 0 && now - this.lastMacroFetchAt < 120_000) {
      return;
    }
    this.lastMacroFetchAt = now;
    const tvTask = (async () => {
      const tvRes = await this.apiRegistry.fetchWithCache(
        'tv_macro_scanner',
        'macro:tv_quotes',
        async () => {
          const [cfdRes, globalRes, americaRes] = await Promise.all([
            this.fetchWithRetry(
              'https://scanner.tradingview.com/cfd/scan',
              {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                  symbols: { tickers: ['TVC:DXY', 'OANDA:XAGUSD'] },
                  columns: ['close', 'open', 'change'],
                }),
              },
              { timeoutMs: 4500, retries: 1 }
            ),
            this.fetchWithRetry(
              'https://scanner.tradingview.com/global/scan',
              {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                  symbols: { tickers: ['TVC:US10Y'] },
                  columns: ['close', 'open', 'change'],
                }),
              },
              { timeoutMs: 4500, retries: 1 }
            ),
            this.fetchWithRetry(
              'https://scanner.tradingview.com/america/scan',
              {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                  symbols: { tickers: ['SP:SPX'] },
                  columns: ['close', 'open', 'change'],
                }),
              },
              { timeoutMs: 4500, retries: 1 }
            ),
          ]);
          const cfdJson = cfdRes.ok ? ((await cfdRes.json()) as { data?: Array<{ s?: string; d?: number[] }> }) : { data: [] };
          const globalJson = globalRes.ok ? ((await globalRes.json()) as { data?: Array<{ s?: string; d?: number[] }> }) : { data: [] };
          const americaJson = americaRes.ok ? ((await americaRes.json()) as { data?: Array<{ s?: string; d?: number[] }> }) : { data: [] };
          const rows = [...(cfdJson.data ?? []), ...(globalJson.data ?? []), ...(americaJson.data ?? [])];
          if (rows.length === 0) {
            throw new Error(
              cfdRes.ok || globalRes.ok || americaRes.ok
                ? 'TradingView macro quotes returned empty'
                : `HTTP ${cfdRes.status || globalRes.status || americaRes.status}`
            );
          }
          return rows;
        },
        120_000
      );

      if (tvRes.ok && tvRes.data.length > 0) {
        const rows = tvRes.data;
        const dxy = rows.find((r) => r.s === 'TVC:DXY')?.d;
        const us10y = rows.find((r) => r.s === 'TVC:US10Y')?.d;
        const silver = rows.find((r) => r.s === 'OANDA:XAGUSD')?.d;
        const spx = rows.find((r) => r.s === 'SP:SPX')?.d;
        const factors = this.macro.factors.map((f) => {
          if (f.category === 'DXY' && dxy && dxy[0]) {
            const chg = Number((dxy[2] ?? 0).toFixed(2));
            return {
              ...f,
              value: `${dxy[0].toFixed(3)} (${chg >= 0 ? '+' : ''}${chg}%)`,
              bias: (chg <= -0.15 ? 'BULLISH GOLD' : chg >= 0.15 ? 'BEARISH GOLD' : 'NEUTRAL') as MacroAssessment['classification'],
              source: 'TradingView (TVC:DXY)',
              updatedAt: now,
              isConnectedSource: true,
            };
          }
          if (f.category === 'TREASURY_YIELDS' && us10y && us10y[0]) {
            const chg = Number((us10y[2] ?? 0).toFixed(2));
            const realSuffix = this.fredQuotes.dfii10 ? ` · Real ${this.fredQuotes.dfii10.price}%` : '';
            return {
              ...f,
              value: `${us10y[0].toFixed(3)}% (${chg >= 0 ? '+' : ''}${chg}%)${realSuffix}`,
              bias: (chg <= -0.4 ? 'BULLISH GOLD' : chg >= 0.4 ? 'BEARISH GOLD' : 'NEUTRAL') as MacroAssessment['classification'],
              source: this.fredQuotes.dfii10 ? 'TradingView + FRED (DGS10 / DFII10)' : 'TradingView (TVC:US10Y)',
              updatedAt: now,
              isConnectedSource: true,
            };
          }
          if (f.category === 'GOLD_DEMAND' && silver && silver[0]) {
            const silverChg = Number((silver[2] ?? 0).toFixed(2));
            const spxPart = spx && spx[0] ? ` | SPX: ${spx[0].toFixed(1)} (${Number((spx[2] ?? 0).toFixed(2))}%)` : '';
            return {
              ...f,
              value: `Silver: ${silver[0].toFixed(2)} (${silverChg}%)${spxPart}`,
              bias: (silverChg > 0.25 ? 'BULLISH GOLD' : silverChg < -0.25 ? 'BEARISH GOLD' : 'NEUTRAL') as MacroAssessment['classification'],
              source: spx && spx[0] ? 'TradingView (OANDA:XAGUSD, SP:SPX)' : 'TradingView (OANDA:XAGUSD)',
              updatedAt: now,
              isConnectedSource: true,
            };
          }
          return f;
        });
        this.macro = { ...this.macro, factors, updatedAt: now };
      }
    })();

    const fredKey = this.apiRegistry.getApiKey('FRED_API_KEY');
    const fredTask = fredKey
      ? this.apiRegistry
          .fetchWithCache(
            'fred_macro',
            'macro:fred_yields',
            async () => {
              const fetchSeries = async (seriesId: string) => {
                const url = `https://api.stlouisfed.org/fred/series/observations?series_id=${seriesId}&api_key=${encodeURIComponent(fredKey)}&file_type=json&sort_order=desc&limit=5`;
                const json = await this.apiRegistry.fetchJson<{
                  observations?: Array<{ date: string; value: string }>;
                }>(url);
                const valid = (json.observations || []).filter(
                  (o) => o.value && o.value !== '.' && Number.isFinite(Number.parseFloat(o.value))
                );
                if (valid.length === 0) return null;
                const latest = Number.parseFloat(valid[0].value);
                const prev = valid.length > 1 ? Number.parseFloat(valid[1].value) : latest;
                const changePct = prev !== 0 ? ((latest - prev) / Math.abs(prev)) * 100 : 0;
                return {
                  price: Number(latest.toFixed(3)),
                  prevClose: Number(prev.toFixed(3)),
                  changePct: Number(changePct.toFixed(2)),
                  date: valid[0].date,
                };
              };
              const [dgs10, dfii10] = await Promise.all([
                fetchSeries('DGS10'),
                fetchSeries('DFII10'),
              ]);
              if (!dgs10 && !dfii10) throw new Error('FRED returned no observations');
              return { dgs10, dfii10 };
            },
            3600000
          )
          .then((res) => {
            if (res.ok) {
              this.fredQuotes = {
                dgs10: res.data.dgs10 ?? undefined,
                dfii10: res.data.dfii10 ?? undefined,
              };
            }
          })
      : Promise.resolve();

    const refTask = this.marketVerification
      .fetchReferenceQuote('XAUUSD')
      .then((refQuote) => {
        this.lastXauValidation = this.marketVerification.validateSnapshot({
          symbol: 'XAUUSD',
          tvStatus: this.tvStatus,
          tick: this.tick,
          referenceQuote: refQuote,
          tolerancePct: this.preferences.marketDiscrepancyTolerancePct ?? 0.5,
        });
      })
      .catch(() => undefined);

    await Promise.all([
      tvTask,
      fredTask,
      refTask,
      this.multiNewsService.refresh(this.events, now),
    ]);
  }

  public async pollMarketData(): Promise<boolean> {
    const tvSymbol = normalizeTvSymbol(this.preferences.tradingViewXauSymbol);
    const tvTimezone = resolveTvTimezone(this.preferences);
    // 1. Primary: TradingView Scanner CFD endpoint
    try {
      const t0 = Date.now();
      const res = await this.fetchWithRetry(
        'https://scanner.tradingview.com/cfd/scan',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            symbols: { tickers: [tvSymbol] },
            columns: ['close', 'open', 'change', 'bid', 'ask'],
          }),
        },
        { timeoutMs: 5000, retries: 1 }
      );
      if (res.ok) {
        const json = (await res.json()) as { data?: Array<{ d?: number[] }> };
        const row = json.data?.[0]?.d;
        if (row && row[0]) {
          const close = row[0];
          const open = row[1] || close;
          const changePct = row[2] ?? (open > 0 ? ((close - open) / open) * 100 : 0);
          const rawBid = row[3];
          const rawAsk = row[4];
          const digits = this.symbolSpec.digits || 2;
          const bidValid = typeof rawBid === 'number' && rawBid > 0 && Math.abs(rawBid - close) <= 1.0;
          const bid = bidValid ? roundToDigits(rawBid, digits) : roundToDigits(close, digits);
          const askValid = typeof rawAsk === 'number' && rawAsk >= bid && Math.abs(rawAsk - bid) <= 1.2;
          const ask = askValid ? roundToDigits(rawAsk, digits) : roundToDigits(bid + 0.30, digits);
          // Match TradingView Live chart candle close directly rather than substituting bid
          const last = roundToDigits(close, digits);
          this.tvStatus.tvSymbol = tvSymbol;
          this.tvStatus.broker = resolveBrokerLabel(tvSymbol);
          this.tvStatus.tvTimezone = tvTimezone;
          this.tvStatus.sourceName = `TradingView Live (${tvSymbol})`;
          const spreadVal = Math.max(this.symbolSpec.tickSize || 0.01, ask - bid);
          const tick: TickData = {
            symbol: 'XAUUSD',
            bid,
            ask,
            spread: roundToDigits(spreadVal, digits),
            spreadPoints: Math.round(spreadVal * Math.pow(10, digits)),
            last,
            dailyOpen: roundToDigits(open, digits),
            dailyChange: roundToDigits(close - open, digits),
            dailyChangePercent: Number(changePct.toFixed(2)),
            time: Date.now(),
            source: 'TRADINGVIEW',
          };
          this.ingestTick(tick);
          this.apiRegistry.markSuccess('tv_market', Math.max(1, Date.now() - t0), 'REALTIME');
          this.broadcast('tick', tick);
          this.broadcast('tv_status', this.tvStatus);
          return true;
        }
      }
    } catch (err) {
      this.apiRegistry.markFailure('tv_market', err instanceof Error ? err.message : 'TV Scanner failed', 'DEGRADED');
    }

    // 2. Optional TwelveData fallback if user set TWELVEDATA_API_KEY secret
    if (this.env.TWELVEDATA_API_KEY) {
      try {
        const tdRes = await this.fetchWithRetry(
          `https://api.twelvedata.com/price?symbol=XAU/USD&apikey=${encodeURIComponent(this.env.TWELVEDATA_API_KEY)}`,
          {},
          { timeoutMs: 5000, retries: 1 }
        );
        if (tdRes.ok) {
          const tdJson = (await tdRes.json()) as { price?: string };
          const p = tdJson.price ? Number.parseFloat(tdJson.price) : NaN;
          if (Number.isFinite(p) && p > 0) {
            const digits = this.symbolSpec.digits || 2;
            const tick: TickData = {
              symbol: 'XAUUSD',
              bid: roundToDigits(p, digits),
              ask: roundToDigits(p + 0.35, digits),
              spread: 0.35,
              spreadPoints: Math.round(0.35 * Math.pow(10, digits)),
              last: roundToDigits(p, digits),
              time: Date.now(),
              source: 'TRADINGVIEW',
            };
            this.ingestTick(tick);
            this.broadcast('tick', tick);
            this.broadcast('tv_status', this.tvStatus);
            return true;
          }
        }
      } catch {
        // fallback failed
      }
    }

    // Mark stale if older than 20s
    if (this.tvStatus.lastTickTime && Date.now() - this.tvStatus.lastTickTime > 20_000) {
      this.tvStatus = {
        ...this.tvStatus,
        state: 'STALE DATA',
        feedStatus: 'STALE',
        isStale: true,
        dataAgeMs: Date.now() - this.tvStatus.lastTickTime,
      };
      this.broadcast('tv_status', this.tvStatus);
    }
    return false;
  }

  public runAnalysisCycle(forceSignalSave = false): SystemOverviewPayloadLike {
    const nowMs = Date.now();
    const marketState = getXauusdMarketState(new Date(nowMs));
    const sessions: MarketSessionsState = this.sessionService.computeSessions(
      this.candles.H1,
      new Date(nowMs)
    );
    const upcomingUsd = this.events.filter(
      (e) => e.currency === 'USD' && e.timestamp >= nowMs - 30 * 60_000 && e.timestamp <= nowMs + 4 * 3600_000
    );
    const newsRiskFull = this.getNewsRisk(nowMs);

    // If the market state is CLOSED, skip ALL technical analysis and signal generation
    // while keeping the News Radar data and overview active.
    if (marketState.status === 'CLOSED') {
      const overview = this.buildOverview(sessions, newsRiskFull, upcomingUsd);
      this.broadcast('overview', overview);
      return overview;
    }

    for (const tf of ACTIVE_FIVE_TFS) {
      const list = this.candles[tf];
      if (list.length >= 25) {
        const ind = this.indicatorEngine.compute(tf, list, this.preferences.indicators);
        this.indicators[tf] = ind;
        this.analysis[tf] = this.chartAnalyzer.analyze(tf, list, ind);
      }
    }

    const nextEvent =
      upcomingUsd.find((e) => e.impact === 'HIGH') ??
      upcomingUsd.find((e) => e.impact === 'MEDIUM') ??
      upcomingUsd[0];
    const newsConditions = nextEvent
      ? `${nextEvent.impact} USD: ${nextEvent.title} (${nextEvent.timeUtc} UTC)`
      : 'No immediate USD high-impact events';
    const newsRisk: 'LOW' | 'MEDIUM' | 'HIGH' | 'EXTREME' =
      newsRiskFull === 'UNKNOWN' ? 'LOW' : newsRiskFull;
    const bypassGating = this.isValidationGatingBypassed();
    const xauBlackout: NewsBlackoutAssessment | undefined = bypassGating
      ? undefined
      : evaluateNewsBlackout('XAUUSD', this.events, this.preferences, nowMs);

    const evaluation = this.zodiceEngine.evaluate({
      tvStatus: this.tvStatus,
      tick: this.tick,
      symbolSpec: { ...this.symbolSpec, marketStatus: getXauusdMarketState().status },
      analyses: this.analysis,
      indicators: this.indicators,
      newsRisk,
      newsConditions,
      macroBias: this.macro.classification,
      preferences: this.preferences,
      marketValidation: bypassGating ? undefined : this.lastXauValidation ?? undefined,
      newsBlackout: xauBlackout,
      goldIntelligence: bypassGating ? null : this.lastGoldIntel,
      upcomingEvents: upcomingUsd,
      aiReasoningConfigured: bypassGating ? false : Boolean(this.apiRegistry.getApiKey('AI_REASONING_API_KEY')),
    });

    // Daily Signal Counter
    const tvTz = resolveTvTimezone(this.preferences);
    const todayStr = formatDateKeyInTimezone(nowMs, tvTz);
    const todayValid = this.signals.filter(
      (s) =>
        (s.decision === 'BUY' || s.decision === 'SELL') &&
        s.status !== 'CANCELLED' &&
        s.status !== 'EXPIRED' &&
        formatDateKeyInTimezone(s.createdAt, tvTz) === todayStr
    );
    evaluation.summary.dailySignalCounter = {
      date: todayStr,
      targetPerDay: 0,
      signalsGenerated: todayValid.length,
      buySignals: todayValid.filter((s) => s.decision === 'BUY').length,
      sellSignals: todayValid.filter((s) => s.decision === 'SELL').length,
      pendingLimitSignals: todayValid.filter((s) => s.status === 'CONFIRMED' && s.entryType === 'LIMIT').length,
      confirmedEntries: todayValid.filter((s) => ['LIVE', 'TP1 HIT', 'TP2 HIT', 'TP3 HIT', 'STOP LOSS HIT'].includes(s.status)).length,
      executedTrades: todayValid.filter((s) => ['LIVE', 'TP1 HIT', 'TP2 HIT', 'TP3 HIT', 'STOP LOSS HIT'].includes(s.status)).length,
      wins: todayValid.filter((s) => s.status === 'TP1 HIT' || s.status === 'TP2 HIT' || s.status === 'TP3 HIT').length,
      losses: todayValid.filter((s) => s.status === 'STOP LOSS HIT').length,
      targetReached: false,
      statusNote: `Unlimited institutional scanning (Asian/London/NY) — ${todayValid.length} valid LIMIT setups today (>= 80 score & >= 1:1.5R).`,
    };

    this.zodiceSummary = evaluation.summary;
    this.lastSuccessfulAnalysisAt = Date.now();

    // Enforce 1-hour expiry, LIMIT fill, close-if-TP2-or-TP3-before-fill, and TP1-win/Full-TP3 tracking across ALL active signals
    const updatedSignals: SignalRecord[] = [];
    let anyChanged = false;
    for (const sig of this.signals) {
      if (sig.decision !== 'BUY' && sig.decision !== 'SELL') {
        updatedSignals.push(sig);
        continue;
      }
      if (sig.status === 'TP3 HIT' || sig.status === 'STOP LOSS HIT' || sig.status === 'EXPIRED' || sig.status === 'CANCELLED') {
        updatedSignals.push(sig);
        continue;
      }
      const isBuy = sig.decision === 'BUY';
      const oneHourLimit = sig.createdAt + 3600_000;
      const effectiveExpiry = sig.expiresAt > 0 ? Math.min(sig.expiresAt, oneHourLimit) : oneHourLimit;
      let nextSig: SignalRecord | null = null;

      if ((sig.status === 'CONFIRMED' || sig.status === 'WATCHING' || sig.status === 'ANALYZING') && nowMs >= effectiveExpiry) {
        nextSig = {
          ...sig,
          status: 'EXPIRED',
          updatedAt: nowMs,
          invalidationReason: 'Signal expired automatically (unreached within 1 hour).',
        };
      } else if (this.tick && (sig.status === 'CONFIRMED' || sig.status === 'LIVE' || sig.status === 'TP1 HIT' || sig.status === 'TP2 HIT')) {
        const price = isBuy ? this.tick.bid : this.tick.ask;
        if (sig.status === 'CONFIRMED') {
          const hitTp3BeforeFill =
            sig.tp3 > 0 && ((isBuy && price >= sig.tp3) || (!isBuy && price <= sig.tp3));
          const hitTp2BeforeFill =
            sig.tp2 > 0 && ((isBuy && price >= sig.tp2) || (!isBuy && price <= sig.tp2));
          const hitOnlyTp1BeforeFill =
            sig.tp2 <= 0 &&
            sig.tp3 <= 0 &&
            sig.tp1 > 0 &&
            ((isBuy && price >= sig.tp1) || (!isBuy && price <= sig.tp1));
          if (hitTp3BeforeFill || hitTp2BeforeFill || hitOnlyTp1BeforeFill) {
            const hitLabel = hitTp3BeforeFill ? 'TP3' : hitTp2BeforeFill ? 'TP2' : 'TP1';
            nextSig = { ...sig, status: 'CANCELLED', updatedAt: nowMs, invalidationReason: `${hitLabel} reached before pending entry filled; plan closed.` };
          } else {
            const zoneLow = Math.min(sig.entryZoneLow, sig.entryZoneHigh);
            const zoneHigh = Math.max(sig.entryZoneLow, sig.entryZoneHigh);
            if (price >= zoneLow && price <= zoneHigh) {
              nextSig = { ...sig, status: 'LIVE', updatedAt: nowMs };
            }
          }
        } else if (sig.status === 'TP1 HIT' || sig.status === 'TP2 HIT') {
          if (nowMs < effectiveExpiry) {
            if (sig.tp3 > 0 && ((isBuy && price >= sig.tp3) || (!isBuy && price <= sig.tp3))) {
              nextSig = { ...sig, status: 'TP3 HIT', updatedAt: nowMs, invalidationReason: 'Full TP3 reached — trade completed successfully.' };
            } else if (sig.status === 'TP1 HIT' && sig.tp2 > 0 && ((isBuy && price >= sig.tp2) || (!isBuy && price <= sig.tp2))) {
              nextSig = { ...sig, status: 'TP2 HIT', updatedAt: nowMs, invalidationReason: 'TP2 reached — holding for Full TP3 (SL disabled).' };
            }
          }
        } else if (sig.status === 'LIVE') {
          if (sig.tp3 > 0 && ((isBuy && price >= sig.tp3) || (!isBuy && price <= sig.tp3))) {
            nextSig = { ...sig, status: 'TP3 HIT', updatedAt: nowMs, invalidationReason: 'Full TP3 reached — trade completed successfully.' };
          } else if (sig.tp2 > 0 && ((isBuy && price >= sig.tp2) || (!isBuy && price <= sig.tp2))) {
            nextSig = { ...sig, status: 'TP2 HIT', updatedAt: nowMs, invalidationReason: 'TP2 reached — holding for Full TP3 (SL disabled).' };
          } else if (sig.tp1 > 0 && ((isBuy && price >= sig.tp1) || (!isBuy && price <= sig.tp1))) {
            nextSig = { ...sig, status: 'TP1 HIT', updatedAt: nowMs, invalidationReason: 'TP1 reached — SL disabled, holding for Full TP3.' };
          } else if (sig.stopLoss > 0 && ((isBuy && price <= sig.stopLoss) || (!isBuy && price >= sig.stopLoss))) {
            nextSig = { ...sig, status: 'STOP LOSS HIT', updatedAt: nowMs, invalidationReason: 'Price hit Stop Loss.' };
          }
        }
      }

      if (nextSig) {
        anyChanged = true;
        updatedSignals.push(nextSig);
        this.ctx.waitUntil(this.d1.saveSignal(nextSig));
        if (this.latestSignal?.id === sig.id) {
          this.latestSignal = nextSig;
        }
        this.broadcast('signal_update', nextSig);
        const lcAlertType: AlertRecord['type'] =
          nextSig.status === 'LIVE'
            ? 'ENTRY_TRIGGERED'
            : nextSig.status === 'TP1 HIT'
              ? 'TP1'
              : nextSig.status === 'TP2 HIT'
                ? 'TP2'
                : nextSig.status === 'TP3 HIT'
                  ? 'TP3'
                  : nextSig.status === 'STOP LOSS HIT'
                    ? 'STOP_LOSS'
                    : 'SIGNAL_INVALIDATED';
        const lcSeverity: AlertRecord['severity'] =
          nextSig.status === 'STOP LOSS HIT'
            ? 'WARNING'
            : nextSig.status === 'LIVE' || nextSig.status === 'TP1 HIT' || nextSig.status === 'TP2 HIT' || nextSig.status === 'TP3 HIT'
              ? 'SUCCESS'
              : 'INFO';
        const lcAlert: AlertRecord = {
          id: `alt_lc_${nextSig.id}_${nextSig.status.replace(/\s+/g, '_')}`,
          type: lcAlertType,
          severity: lcSeverity,
          title: `ZODICE ${nextSig.status}: ${nextSig.decision} ${nextSig.symbol}`,
          message: nextSig.invalidationReason || nextSig.explanation,
          timestamp: nowMs,
          read: false,
          telegramSent: false,
          metadata: {
            signalId: nextSig.id,
            symbol: nextSig.symbol,
            signalTimestamp: nextSig.updatedAt || nowMs,
            decision: nextSig.decision,
            status: nextSig.status,
            entryPrice: nextSig.entryPrice,
            stopLoss: nextSig.stopLoss,
            tp1: nextSig.tp1,
            tp2: nextSig.tp2,
            tp3: nextSig.tp3,
            rr1: nextSig.rr1,
            confidenceScore: nextSig.confidenceScore,
          },
        };
        this.alerts = dedupeAlertsForDisplay(
          [lcAlert, ...this.alerts.filter((a) => a.id !== lcAlert.id)],
          SIGNAL_DEDUP_WINDOW_MS
        ).slice(0, 100);
        this.ctx.waitUntil(this.ctx.storage.put('alerts', this.alerts));
        this.ctx.waitUntil(this.d1.saveAlert(lcAlert));
        this.ctx.waitUntil(this.emitAlertWebhook(lcAlert));
        this.ctx.waitUntil(this.deliverAlertToTelegram(lcAlert, nextSig));
        this.broadcast('alert', lcAlert);
      } else {
        updatedSignals.push(sig);
      }
    }
    if (anyChanged) {
      this.signals = updatedSignals.slice(0, 250);
    }

    // Check active trade plan across persisted signals — keep pinned until Expiry, Full TP3 (TP3 HIT), SL, or Full-TP3-before-Entry cancel
    const activeTradePlan = this.signals.find((s) => {
      if (s.decision !== 'BUY' && s.decision !== 'SELL') return false;
      if (s.status !== 'CONFIRMED' && s.status !== 'LIVE' && s.status !== 'TP1 HIT' && s.status !== 'TP2 HIT') return false;
      const effExp = s.expiresAt > 0 ? Math.min(s.expiresAt, s.createdAt + 3600_000) : s.createdAt + 3600_000;
      return nowMs < effExp;
    });
    const hasActiveTradePlan = Boolean(activeTradePlan);
    if (activeTradePlan && this.latestSignal?.id !== activeTradePlan.id) {
      this.latestSignal = activeTradePlan;
    }

    const MIN_SMC_DISPATCH_SCORE = 75;
    const isKillZoneActive = Boolean(evaluation.summary.smcIctReport?.ictModule?.killZone?.isActive);
    const isSilverBulletActive = Boolean(
      evaluation.summary.smcIctReport?.ictModule?.setups?.some(
        (s) => s.key === 'SILVER_BULLET' && s.detected
      )
    );
    const isHighFreqWindow = isKillZoneActive || isSilverBulletActive;
    const dedupWindowMs = isHighFreqWindow ? 5 * 60_000 : 3600_000;
    const dedupEntryDist = isHighFreqWindow ? 0.75 : 2.0;

    const candidate = evaluation.signal;
    const candidateScore =
      candidate.confidenceScore ?? evaluation.summary.confidenceBreakdown?.total ?? 0;
    const meetsMinScore = candidateScore >= MIN_SMC_DISPATCH_SCORE;
    const isBuyOrSell = candidate.decision === 'BUY' || candidate.decision === 'SELL';
    const isConfirmedXau =
      candidate.symbol === 'XAUUSD' && candidate.status === 'CONFIRMED' && isBuyOrSell && meetsMinScore;

    // Strict State Locking: while an active trade plan is open, holding, or pending
    // (CONFIRMED, LIVE, TP1 HIT, TP2 HIT before expiry), suppress creation and dispatch of ANY new signals.
    if (hasActiveTradePlan && activeTradePlan) {
      this.latestSignal = activeTradePlan;
    } else if (isBuyOrSell && meetsMinScore) {
      const isDuplicateRecent = this.signals.some(
        (s) =>
          s.decision === candidate.decision &&
          nowMs - s.createdAt < dedupWindowMs &&
          Math.abs(s.entryPrice - candidate.entryPrice) <= dedupEntryDist
      );
      const strictDedup = this.signalDeduplicator.check(candidate, this.signals, {
        now: nowMs,
        allowStatusTransition: false,
      });
      const isSuppressedDuplicate = isDuplicateRecent || strictDedup.isDuplicate;
      const shouldDispatch = bypassGating
        ? !isSuppressedDuplicate
        : (isConfirmedXau && !isSuppressedDuplicate);
      if (isSuppressedDuplicate) {
        const matched = this.signals.find(
          (s) =>
            (strictDedup.matchedId && s.id === strictDedup.matchedId) ||
            (s.decision === candidate.decision &&
              nowMs - s.createdAt < dedupWindowMs &&
              Math.abs(s.entryPrice - candidate.entryPrice) <= dedupEntryDist)
        );
        if (matched) this.latestSignal = matched;
      } else if (shouldDispatch) {
        this.signalDeduplicator.record(candidate, nowMs);
        this.signals = [candidate, ...this.signals.filter((s) => s.id !== candidate.id)].slice(0, 250);
        this.latestSignal = candidate;
        this.ctx.waitUntil(this.d1.saveSignal(candidate));
        this.ctx.waitUntil(this.forwardConfirmedSignalIfExternal(candidate));
        const alert: AlertRecord = {
          id: `alt_sig_${candidate.id}`,
          type: candidate.decision === 'BUY' ? 'NEW_BUY' : 'NEW_SELL',
          severity: 'SUCCESS',
          title: `ZODICE ${candidate.decision} ${candidate.symbol}`,
          message: candidate.explanation || `Entry ${candidate.entryPrice} | SL ${candidate.stopLoss} | TP1 ${candidate.tp1}`,
          timestamp: nowMs,
          read: false,
          telegramSent: false,
          metadata: {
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
            bypassValidationGating: bypassGating,
          },
        };
        this.alerts = dedupeAlertsForDisplay(
          [alert, ...this.alerts.filter((a) => a.id !== alert.id)],
          SIGNAL_DEDUP_WINDOW_MS
        ).slice(0, 100);
        this.ctx.waitUntil(this.ctx.storage.put('alerts', this.alerts));
        this.ctx.waitUntil(this.d1.saveAlert(alert));
        this.ctx.waitUntil(this.emitAlertWebhook(alert));
        this.ctx.waitUntil(this.deliverAlertToTelegram(alert, candidate));
        this.broadcast('alert', alert);
        this.broadcast('signal_update', candidate);
      } else {
        this.signalDeduplicator.record(candidate, nowMs);
        this.signals = [candidate, ...this.signals.filter((s) => s.id !== candidate.id)].slice(0, 250);
        this.latestSignal = candidate;
        this.ctx.waitUntil(this.d1.saveSignal(candidate));
        const alert: AlertRecord = {
          id: `alt_sig_${candidate.id}`,
          type: candidate.decision === 'BUY' ? 'NEW_BUY' : 'NEW_SELL',
          severity: 'INFO',
          title: `ZODICE ${candidate.decision} (${candidate.status}): ${candidate.symbol}`,
          message: candidate.explanation || `Entry ${candidate.entryPrice} | SL ${candidate.stopLoss} | TP1 ${candidate.tp1}`,
          timestamp: nowMs,
          read: false,
          telegramSent: false,
          metadata: {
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
        };
        this.alerts = dedupeAlertsForDisplay(
          [alert, ...this.alerts.filter((a) => a.id !== alert.id)],
          SIGNAL_DEDUP_WINDOW_MS
        ).slice(0, 100);
        this.ctx.waitUntil(this.ctx.storage.put('alerts', this.alerts));
        this.ctx.waitUntil(this.d1.saveAlert(alert));
        this.ctx.waitUntil(this.emitAlertWebhook(alert));
        this.ctx.waitUntil(this.deliverAlertToTelegram(alert, candidate));
        this.broadcast('alert', alert);
        this.broadcast('signal_update', candidate);
      }
      if (forceSignalSave && activeTradePlan) {
        this.latestSignal = activeTradePlan;
      }
    } else {
      // Strictly keep WAIT / sub-75 score states out of D1 & Signal History Ledger
      this.filteredWaitCount += 1;
      this.latestSignal = candidate;
    }

    const overview = this.buildOverview(sessions, newsRiskFull, upcomingUsd);
    this.broadcast('overview', overview);
    return overview;
  }

  private buildOverview(
    sessions = this.sessionService.computeSessions(this.candles.H1),
    newsRisk: 'LOW' | 'MEDIUM' | 'HIGH' | 'EXTREME' | 'UNKNOWN' = this.getNewsRisk(),
    upcomingEvents: EconomicEvent[] = this.events
      .map((e) => refreshEventStateAtClock(e, Date.now()))
      .filter((e) => e.currency === 'USD' && e.timestamp >= Date.now() - 3600_000)
      .slice(0, 20)
  ) {
    const signalPerformance = this.performanceEngine.computeSignalPerformance(this.signals);
    const liveBid = this.tick?.bid;
    const syncedAnalysis: Record<Timeframe, TimeframeAnalysis | null> = { ...this.analysis };
    if (typeof liveBid === 'number' && liveBid > 0) {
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
      timestamp: Date.now(),
      tvStatus: this.tvStatus,
      tick: this.tick,
      symbolSpec: { ...this.symbolSpec, marketStatus: getXauusdMarketState().status },
      analysis: syncedAnalysis,
      indicators: this.indicators,
      latestSignal: this.latestSignal,
      zodiceSummary: this.zodiceSummary,
      signalPerformance,
      macro: this.macro,
      sessions,
      lastSuccessfulAnalysisAt: this.lastSuccessfulAnalysisAt,
      newsRisk,
      upcomingEvents,
      goldIntelligence: this.lastGoldIntel,
      newsSignals: this.getNewsSignals(),
    };
  }

  private getNewsSignals(now = Date.now()): NewsSignalCard[] {
    const liveEvents = this.events.map((e) => refreshEventStateAtClock(e, now));
    return buildNewsSignals({
      events: liveEvents,
      tick: this.tick,
      analyses: { ...this.analysis },
      indicators: { ...this.indicators },
      macro: this.macro,
      now,
    });
  }

  public async alarm(): Promise<void> {
    let nextDelayMs = 12_000;
    try {
      this.wsMetrics.alarmRuns += 1;
      this.wsMetrics.lastAlarmAt = Date.now();
      await this.ensureInitialized();
      if (!this.awaitingFreshFeed) {
        const now = Date.now();
        const marketClosed = getXauusdMarketState(new Date(now)).status === 'CLOSED';
        if (!marketClosed) {
          await this.pollMarketData();
        }
        if (now - this.lastAnalysisAt >= 12_000) {
          this.lastAnalysisAt = now;
          if (!marketClosed) {
            await this.hydrateHistoricalCandles(false);
          }
          await this.refreshNews(false);
          await this.refreshMacroAndProviders(false);
          this.runAnalysisCycle(false);
        }
      }
      this.wsMetrics.lastAlarmError = null;
      // 1s live price refresh while clients are connected and market is open; 12s idle or closed-market poll for News Radar
      const hasClients = this.ctx.getWebSockets().length > 0;
      const isClosedNow = getXauusdMarketState().status === 'CLOSED';
      nextDelayMs = hasClients && !isClosedNow ? 1_000 : 12_000;
    } catch (err) {
      this.wsMetrics.lastAlarmError = err instanceof Error ? err.message : String(err);
      console.error('ZodiceEngine alarm error (rescheduling):', this.wsMetrics.lastAlarmError);
      nextDelayMs = 5_000;
    } finally {
      try {
        await this.ctx.storage.setAlarm(Date.now() + nextDelayMs);
      } catch (alarmErr) {
        console.error('ZodiceEngine setAlarm failed:', alarmErr);
      }
    }
  }

  public async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    await this.ensureInitialized();
    const now = Date.now();
    this.wsMetrics.messagesReceived += 1;

    try {
      const prev = (ws.deserializeAttachment() as {
        clientId?: string;
        connectedAt?: number;
        lastPingAt?: number;
        lastMessageAt?: number;
      } | null) ?? { clientId: 'ws_client', connectedAt: now, lastPingAt: now, lastMessageAt: now };
      ws.serializeAttachment({
        ...prev,
        lastMessageAt: now,
      });
    } catch {
      // ignore attachment serialization issues on closing socket
    }

    const raw = typeof message === 'string' ? message : new TextDecoder().decode(message);
    if (!raw || raw.length > 4096) return;

    if (raw === 'ping') {
      this.wsMetrics.pingsHandled += 1;
      this.sendToSocket(ws, JSON.stringify({ type: 'pong', ts: now, seq: this.broadcastSeq }));
      return;
    }

    try {
      const parsed = JSON.parse(raw) as { type?: string };
      if (parsed?.type === 'ping') {
        this.wsMetrics.pingsHandled += 1;
        try {
          const prev = (ws.deserializeAttachment() as Record<string, unknown> | null) ?? {};
          ws.serializeAttachment({ ...prev, lastPingAt: now, lastMessageAt: now });
        } catch {
          // ignore
        }
        this.sendToSocket(ws, JSON.stringify({ type: 'pong', ts: now, seq: this.broadcastSeq }));
      } else if (parsed?.type === 'sync') {
        this.wsMetrics.syncRequests += 1;
        this.sendSnapshotToSocket(ws);
      }
    } catch {
      // ignore malformed keepalive frame
    }
  }

  public async webSocketClose(ws: WebSocket, code: number, reason: string): Promise<void> {
    this.wsMetrics.lastDisconnectCode = code;
    this.wsMetrics.lastDisconnectAt = Date.now();
    this.closeWebSocketSafe(ws, code, reason || 'closed');
  }

  public async webSocketError(ws: WebSocket, error: unknown): Promise<void> {
    this.wsMetrics.socketErrors += 1;
    this.wsMetrics.lastDisconnectCode = 1011;
    this.wsMetrics.lastDisconnectAt = Date.now();
    console.warn('ZodiceEngine WebSocket error:', error instanceof Error ? error.message : String(error));
    this.closeWebSocketSafe(ws, 1011, 'socket_error');
  }

  public async fetch(request: Request): Promise<Response> {
    await this.ensureInitialized();
    const url = new URL(request.url);

    // WebSocket Upgrade (/ws) using WebSocket Hibernation with persistent attachment state
    if (url.pathname === '/ws' && (request.headers.get('Upgrade') || '').toLowerCase() === 'websocket') {
      const pair = new WebSocketPair();
      const [client, server] = Object.values(pair);
      const now = Date.now();
      const clientId = `ws_${now}_${Math.random().toString(36).slice(2, 7)}`;
      this.ctx.acceptWebSocket(server);
      try {
        server.serializeAttachment({
          clientId,
          connectedAt: now,
          lastPingAt: now,
          lastMessageAt: now,
        });
      } catch {
        // ignore if unsupported in mock env
      }
      this.wsMetrics.totalConnections += 1;
      await this.ctx.storage.setAlarm(Date.now() + 1_000);

      // Immediately send full snapshot so reconnecting clients resync with D1 state
      this.sendSnapshotToSocket(server);
      return new Response(null, { status: 101, webSocket: client });
    }

    // Internal RPC routes called by worker/index.ts
    if (url.pathname === '/internal/system/posture' && request.method === 'GET') {
      const dbHealth = await this.d1.getSchemaHealth();
      return Response.json({
        awaitingFreshFeed: this.awaitingFreshFeed,
        resetAt: this.lastResetAt,
        tvStatus: this.tvStatus,
        counts: dbHealth.tableCounts,
        ws: this.getWebSocketHealth(),
      });
    }
    if (url.pathname === '/internal/system/reset' && request.method === 'POST') {
      this.awaitingFreshFeed = true;
      this.lastResetAt = Date.now();
      await this.d1.clearSignalsAndHistory();
      await this.ctx.storage.delete('alerts');
      this.signals = [];
      this.trades = [];
      this.alerts = [];
      this.learning = [];
      this.logs = [];
      this.latestSignal = null;
      this.filteredWaitCount = 0;
      this.pushedSignalWebhookIds.clear();
      const overview = this.buildOverview();
      this.broadcast('overview', overview);
      return Response.json({
        ok: true,
        resetAt: this.lastResetAt,
        awaitingFreshFeed: true,
        overview,
      });
    }
    if (url.pathname === '/internal/system/resume' && request.method === 'POST') {
      this.awaitingFreshFeed = false;
      await this.pollMarketData();
      await this.hydrateHistoricalCandles(false);
      await this.refreshNews(false);
      await this.refreshMacroAndProviders(false);
      const overview = this.runAnalysisCycle(false);
      await this.ctx.storage.setAlarm(Date.now() + 1_000);
      return Response.json({
        ok: true,
        awaitingFreshFeed: false,
        resetAt: this.lastResetAt,
        overview,
      });
    }
    if (url.pathname === '/internal/db/health' && request.method === 'GET') {
      const dbHealth = await this.d1.getSchemaHealth();
      return Response.json({ ...dbHealth, ws: this.getWebSocketHealth() });
    }
    if (url.pathname === '/internal/db/repair' && request.method === 'POST') {
      const dbHealth = await this.d1.repairSchema();
      return Response.json({ ...dbHealth, repaired: dbHealth.schemaReady, ws: this.getWebSocketHealth() });
    }
    if (url.pathname === '/internal/ws/health' && request.method === 'GET') {
      return Response.json(this.getWebSocketHealth());
    }
    if (url.pathname === '/internal/alerts' && request.method === 'GET') {
      const degraded = isD1QuotaCooldownActive();
      const existingSignalIds = new Set(
        this.alerts.map((a) => extractAlertSignalId(a)).filter(Boolean)
      );
      let backfilled = false;
      for (const s of this.signals.slice(0, 50)) {
        const sTs = extractSignalTimestamp(s);
        const hasCloseAlert = this.alerts.some(
          (a) =>
            extractAlertAssetPair(a) === s.symbol &&
            (a.type === 'NEW_BUY' || a.type === 'NEW_SELL') &&
            Math.abs((a.timestamp || 0) - sTs) <= SIGNAL_DEDUP_WINDOW_MS
        );
        if ((s.decision === 'BUY' || s.decision === 'SELL') && !existingSignalIds.has(s.id) && !hasCloseAlert) {
          const alert: AlertRecord = {
            id: `alt_sig_${s.id}`,
            type: s.decision === 'BUY' ? 'NEW_BUY' : 'NEW_SELL',
            severity: s.status === 'STOP LOSS HIT' ? 'WARNING' : 'SUCCESS',
            title: `ZODICE ${s.decision} Signal: ${s.symbol}`,
            message: s.explanation || `Entry ${s.entryPrice} · SL ${s.stopLoss} · TP1 ${s.tp1}`,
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
          this.alerts.push(alert);
          existingSignalIds.add(s.id);
          backfilled = true;
        }
      }
      this.alerts = dedupeAlertsForDisplay(this.alerts, SIGNAL_DEDUP_WINDOW_MS).slice(0, 100);
      if (backfilled) {
        this.ctx.waitUntil(this.ctx.storage.put('alerts', this.alerts));
      }
      return Response.json({
        alerts: this.alerts,
        storageDegraded: degraded,
        source: degraded ? 'DURABLE_OBJECT_FALLBACK' : 'CLOUDFLARE_D1',
      });
    }
    if (url.pathname === '/internal/alerts/read-all' && request.method === 'POST') {
      this.alerts = this.alerts.map((a) => ({ ...a, read: true }));
      await this.ctx.storage.put('alerts', this.alerts);
      if (!isD1QuotaCooldownActive()) {
        this.ctx.waitUntil(this.d1.markAllAlertsRead());
      }
      return Response.json({ ok: true, alerts: this.alerts });
    }
    if (url.pathname === '/internal/alerts/test' && request.method === 'POST') {
      let body: Record<string, unknown> = {};
      try {
        body = (await request.json()) as Record<string, unknown>;
      } catch {
        body = {};
      }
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
          : 'Cloudflare D1 Alert Test — XAUUSD';
      const message =
        typeof body.message === 'string' && body.message.trim()
          ? body.message.trim().slice(0, 600)
          : `Test alert saved to database at ${new Date(now).toISOString()}. WebSocket sync active.`;

      const alert: AlertRecord = {
        id: `alt_test_${now}_${Math.random().toString(36).slice(2, 7)}`,
        type,
        severity,
        title,
        message,
        timestamp: now,
        read: false,
        telegramSent: false,
        metadata: { test: true, source: 'CLOUDFLARE_D1' },
      };

      const persistedToD1 = await this.d1.saveAlert(alert);
      const storage = persistedToD1 ? 'CLOUDFLARE_D1' : 'DURABLE_OBJECT_FALLBACK';
      const d1QuotaExceeded = isD1QuotaCooldownActive();
      const storedAlert: AlertRecord = {
        ...alert,
        metadata: { test: true, source: storage },
      };
      this.alerts = [storedAlert, ...this.alerts.filter((a) => a.id !== storedAlert.id)].slice(0, 100);
      await this.ctx.storage.put('alerts', this.alerts);
      this.broadcast('alert', storedAlert);
      const webhook = await this.emitAlertWebhook(storedAlert);
      return Response.json({
        ok: true,
        persistedToD1,
        d1QuotaExceeded,
        storage,
        bypassValidationGating: this.isValidationGatingBypassed(),
        webhook,
        alert: storedAlert,
      });
    }
    if (url.pathname === '/internal/alerts/telegram/status' && request.method === 'GET') {
      const cfg = resolveTelegramConfig(this.preferences, this.env);
      return Response.json({
        configured: cfg.configured,
        enabled: cfg.enabled,
        chatIdConfigured: Boolean(cfg.chatId),
        source: cfg.source,
      });
    }
    if (url.pathname === '/internal/alerts/telegram/test' && request.method === 'POST') {
      const cfg = resolveTelegramConfig(this.preferences, this.env);
      if (!cfg.configured) {
        return Response.json(
          {
            ok: false,
            error: 'Set TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID as Cloudflare Worker secrets first.',
          },
          { status: 400 }
        );
      }
      const latest = this.signals.find((s) => s.decision === 'BUY' || s.decision === 'SELL');
      const text = latest
        ? formatSignalForTelegram(latest)
        : `🟢 <b>ZODICE AI — Worker Telegram Alert Connected</b>\n` +
          `<b>Time:</b> ${new Date().toISOString().replace('T', ' ').slice(0, 19)} UTC\n\n` +
          `Cloudflare Worker alert delivery is active and ready to send formatted trading signals.`;
      const result = await sendTelegramMessage({
        botToken: cfg.botToken,
        chatId: cfg.chatId,
        text,
        parseMode: 'HTML',
      });
      return Response.json(
        {
          ok: result.ok,
          messageId: result.messageId ?? null,
          status: result.status,
          error: result.error ?? null,
          usedLatestSignal: Boolean(latest),
        },
        { status: result.ok ? 200 : 502 }
      );
    }
    if (url.pathname === '/internal/alerts/webhook/status' && request.method === 'GET') {
      return Response.json(this.getAlertWebhookStatus());
    }
    if (url.pathname === '/internal/alerts/webhook' && request.method === 'POST') {
      const rawBody = await request.text();
      const signature = request.headers.get('x-zodice-signature') || '';
      const valid = await this.verifySignalWebhookHmac(rawBody, signature);
      if (!valid) {
        return Response.json({ error: 'Invalid webhook signature' }, { status: 401 });
      }
      let body: Record<string, unknown> = {};
      try {
        body = rawBody ? (JSON.parse(rawBody) as Record<string, unknown>) : {};
      } catch {
        return Response.json({ error: 'Invalid JSON payload' }, { status: 400 });
      }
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
          : 'INFO';
      const now = Date.now();
      const title =
        typeof body.title === 'string' && body.title.trim()
          ? body.title.trim().slice(0, 120)
          : 'Direct Webhook Alert Notification';
      const message =
        typeof body.message === 'string' && body.message.trim()
          ? body.message.trim().slice(0, 600)
          : `Alert emitted directly at ${new Date(now).toISOString()} with validation gating bypassed.`;
      const safeMeta =
        body.metadata && typeof body.metadata === 'object' && !Array.isArray(body.metadata)
          ? { ...(body.metadata as Record<string, unknown>), bypassValidationGating: true }
          : { bypassValidationGating: true };
      const alert: AlertRecord = {
        id: `alt_wh_${now}_${Math.random().toString(36).slice(2, 7)}`,
        type,
        severity,
        title,
        message,
        timestamp: now,
        read: false,
        telegramSent: false,
        metadata: safeMeta,
      };
      this.alerts = [alert, ...this.alerts.filter((a) => a.id !== alert.id)].slice(0, 100);
      await this.ctx.storage.put('alerts', this.alerts);
      this.ctx.waitUntil(this.d1.saveAlert(alert));
      this.broadcast('alert', alert);
      const webhook = await this.emitAlertWebhook(alert);
      this.ctx.waitUntil(this.deliverAlertToTelegram(alert));
      return Response.json({
        ok: true,
        bypassValidationGating: true,
        webhook,
        alert,
      });
    }
    if (url.pathname === '/internal/overview') {
      return Response.json(this.buildOverview());
    }
    if (url.pathname === '/internal/institutional-json') {
      const ov = this.buildOverview();
      return Response.json(formatInstitutionalJson(ov as never));
    }
    if (url.pathname === '/internal/candles') {
      const tf = (url.searchParams.get('tf') || 'M15').toUpperCase() as Timeframe;
      return Response.json({
        timeframe: tf,
        symbol: 'XAUUSD',
        candles: this.candles[tf] || [],
        indicators: this.indicators[tf] ?? null,
        analysis: this.analysis[tf] ?? null,
      });
    }
    if (url.pathname === '/internal/news' && request.method === 'GET') {
      const now = Date.now();
      const liveEvents = this.events.map((e) => refreshEventStateAtClock(e, now));
      return Response.json({
        status: this.getNewsStatus(now),
        newsRisk: this.getNewsRisk(now),
        events: liveEvents,
        newsSignals: this.getNewsSignals(now),
        nextAutoPollMs: computeAdaptiveNewsPollIntervalMs(liveEvents, now),
      });
    }
    if (url.pathname === '/internal/news/signals' && request.method === 'GET') {
      const now = Date.now();
      return Response.json({
        status: this.getNewsStatus(now),
        newsRisk: this.getNewsRisk(now),
        newsSignals: this.getNewsSignals(now),
      });
    }
    if (url.pathname === '/internal/news/refresh' && request.method === 'POST') {
      const now = Date.now();
      const status = await this.refreshNews(true);
      return Response.json({
        status,
        newsRisk: this.getNewsRisk(now),
        events: this.events,
        newsSignals: this.getNewsSignals(now),
        nextAutoPollMs: computeAdaptiveNewsPollIntervalMs(this.events, now),
      });
    }
    if (url.pathname === '/internal/analyze' && request.method === 'POST') {
      const started = Date.now();
      const marketState = getXauusdMarketState(new Date(started));
      const marketClosed = marketState.status === 'CLOSED';
      if (!marketClosed) {
        await this.pollMarketData();
        await this.hydrateHistoricalCandles(false);
      }
      await this.refreshNews(false);
      const overview = this.runAnalysisCycle(true);
      return Response.json({
        symbol: 'XAUUSD',
        analyzedAt: Date.now(),
        analysisDurationMs: Date.now() - started,
        skipped: marketClosed,
        marketClosed,
        skippedReason: marketClosed
          ? `Market is CLOSED (${marketState.reason}) — technical analysis and signal generation skipped; News Radar remains active.`
          : undefined,
        signal: overview.latestSignal,
        zodiceSummary: overview.zodiceSummary,
        signalPerformance: overview.signalPerformance,
        overview,
      });
    }
    if (url.pathname === '/internal/ingest' && request.method === 'POST') {
      const body = (await request.json()) as {
        tick?: TickData;
        candles?: Partial<Record<Timeframe, Candle[]>>;
      };
      if (body.candles) {
        for (const tf of ACTIVE_FIVE_TFS) {
          const arr = body.candles[tf];
          if (arr && arr.length > 0) {
            const dedup = new Map<number, Candle>();
            for (const c of arr) dedup.set(Math.floor(c.time), c);
            this.candles[tf] = Array.from(dedup.values())
              .sort((a, b) => a.time - b.time)
              .slice(-300);
            await this.d1.saveCandles(tf, this.candles[tf]);
            this.broadcast('candles', { timeframe: tf, candles: this.candles[tf] });
          }
        }
      }
      if (body.tick) {
        this.ingestTick(body.tick);
        this.broadcast('tick', body.tick);
      }
      const overview = this.runAnalysisCycle(false);
      return Response.json({ ok: true, status: this.tvStatus, overview });
    }
    if (url.pathname === '/internal/replay' && request.method === 'POST') {
      const nowSec = Math.floor(Date.now() / 300000) * 300;
      const m5: Candle[] = [];
      for (let i = 0; i < 360; i++) {
        const base = 2610 + i * 0.14 + Math.sin(i / 4) * 5.5;
        const prev = 2610 + (i - 1) * 0.14 + Math.sin((i - 1) / 4) * 5.5;
        const open = Number(prev.toFixed(2));
        const close = Number(base.toFixed(2));
        const wick = (i % 3) * 0.45 + 0.65;
        m5.push({
          time: nowSec - (360 - i) * 300,
          open,
          high: Number((Math.max(open, close) + wick).toFixed(2)),
          low: Number((Math.min(open, close) - wick).toFixed(2)),
          close,
          volume: 120 + (i % 25) * 12,
          isComplete: true,
        });
      }
      const bucket = (sec: number) => {
        const map = new Map<number, Candle>();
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
      this.candles.H4 = bucket(14400);
      this.candles.H1 = bucket(3600);
      this.candles.M30 = bucket(1800);
      this.candles.M15 = bucket(900);
      this.candles.M5 = m5;
      const last = m5[m5.length - 1];
      this.ingestTick({
        symbol: 'XAUUSD',
        bid: last.close,
        ask: Number((last.close + 0.25).toFixed(2)),
        spread: 0.25,
        spreadPoints: 25,
        last: last.close,
        time: Date.now(),
        source: 'TRADINGVIEW',
      });
      const overview = this.runAnalysisCycle(true);
      return Response.json({ ok: true, mode: 'HISTORICAL_REPLAY', overview });
    }
    if (url.pathname === '/internal/scanner') {
      return Response.json(buildMarketScannerPayload(this.buildOverview() as never));
    }
    if (url.pathname === '/internal/strategies') {
      const ov = this.buildOverview();
      const strategyPerformance = this.performanceEngine.computeStrategyPerformance(this.signals);
      const router = routeStrategies({
        market: 'XAUUSD',
        dataQuality: ov.tvStatus.feedStatus,
        newsRisk: ov.newsRisk === 'UNKNOWN' ? 'LOW' : ov.newsRisk,
        analyses: ov.analysis,
        indicators: ov.indicators,
        livePrice: ov.tick?.bid ?? 0,
      });
      return Response.json({ market: 'XAUUSD', router, strategyPerformance });
    }
    if (url.pathname === '/internal/providers/configure' && request.method === 'POST') {
      const body = (await request.json()) as {
        id: string;
        name?: string;
        category?: 'MARKET_DATA' | 'FINANCIAL_NEWS' | 'ECONOMIC_CALENDAR' | 'MACRO_DATA';
        endpointUrl?: string;
        apiKey?: string;
        enabled?: boolean;
      };
      const provider = this.apiRegistry.configureProvider(body);
      return Response.json({ ok: true, provider, bundle: this.getV3Bundle() });
    }
    if (url.pathname === '/internal/providers/test' && request.method === 'POST') {
      const { id } = (await request.json()) as { id: string };
      const res = await this.apiRegistry.testProvider(id);
      return Response.json({ ...res, bundle: this.getV3Bundle() });
    }
    if (url.pathname === '/internal/providers/fmp-quota' && request.method === 'GET') {
      return Response.json(this.apiRegistry.getFmpQuotaStatus());
    }
    if (url.pathname === '/internal/providers') {
      return Response.json({
        providers: this.apiRegistry.getAllStatuses(),
        xauValidation: this.lastXauValidation,
      });
    }
    if (url.pathname === '/internal/v3') {
      const force = url.searchParams.get('force') === '1';
      if (force) {
        await Promise.all([this.refreshNews(true), this.refreshMacroAndProviders(true)]);
      } else {
        await this.refreshMacroAndProviders(false);
      }
      return Response.json(this.getV3Bundle());
    }
    if (url.pathname === '/internal/settings' && request.method === 'GET') {
      return Response.json({ ok: true, preferences: this.preferences });
    }
    if (url.pathname === '/internal/settings' && request.method === 'PUT') {
      const body = (await request.json()) as Partial<UserPreferences>;
      const prevSymbol = normalizeTvSymbol(this.preferences.tradingViewXauSymbol);
      const prevTz = resolveTvTimezone(this.preferences);
      const nextSymbol =
        typeof body.tradingViewXauSymbol === 'string' && body.tradingViewXauSymbol.trim()
          ? normalizeTvSymbol(body.tradingViewXauSymbol)
          : prevSymbol;
      const incomingTvTz =
        typeof body.tradingViewTimezone === 'string' && isValidIanaTimezone(body.tradingViewTimezone)
          ? body.tradingViewTimezone.trim()
          : undefined;
      const incomingLegacyTz =
        body.timezone === 'UTC' || body.timezone === 'GMT+7' ? body.timezone : undefined;
      const nextTz = incomingTvTz
        ? incomingTvTz
        : incomingLegacyTz && incomingLegacyTz !== this.preferences.timezone
          ? incomingLegacyTz === 'UTC'
            ? 'Etc/UTC'
            : 'Asia/Bangkok'
          : prevTz;
      const nextLegacyTz = incomingTvTz
        ? legacyTimezoneFromIana(incomingTvTz, this.preferences.timezone)
        : incomingLegacyTz || this.preferences.timezone;

      this.preferences = {
        ...this.preferences,
        ...body,
        tradingViewXauSymbol: nextSymbol,
        tradingViewTimezone: nextTz,
        timezone: nextLegacyTz,
        galaxy: {
          ...WORKER_DEFAULT_PREFERENCES.galaxy!,
          ...(this.preferences.galaxy ?? {}),
          ...(body.galaxy ?? {}),
        },
        indicators: {
          ...this.preferences.indicators,
          ...(body.indicators ?? {}),
        },
      };
      await this.ctx.storage.put('preferences', this.preferences);
      await this.d1.savePreferences(this.preferences);

      this.tvStatus.tvSymbol = nextSymbol;
      this.tvStatus.broker = resolveBrokerLabel(nextSymbol);
      this.tvStatus.tvTimezone = nextTz;
      this.tvStatus.sourceName = `TradingView Live (${nextSymbol})`;

      if (nextSymbol !== prevSymbol) {
        this.tick = null;
        this.symbolSpec = { ...DEFAULT_XAUUSD_SPEC };
        for (const tf of ACTIVE_FIVE_TFS) {
          this.candles[tf] = [];
          this.tvStatus.lastCandleTime[tf] = null;
          this.broadcast('candles', { timeframe: tf, candles: [] });
        }
        await this.d1.clearCandlesCache();
        await this.ctx.storage.delete('candlesCacheMeta');
        this.broadcast('tv_status', this.tvStatus);
        await this.pollMarketData();
        await this.hydrateHistoricalCandles(true);
      } else if (nextTz !== prevTz) {
        this.broadcast('tv_status', this.tvStatus);
        await this.hydrateHistoricalCandles(true);
      }

      this.runAnalysisCycle(false);
      return Response.json({ ok: true, preferences: this.preferences });
    }
    if (url.pathname === '/internal/backtest' && request.method === 'POST') {
      const body = (await request.json()) as {
        candles?: Candle[];
        spreadPrice?: number;
        commissionPerLot?: number;
        slippagePrice?: number;
        lotSize?: number;
      };
      const m5Candles = body?.candles?.length ? body.candles : this.candles.M5;
      if (!m5Candles || m5Candles.length < 250) {
        return Response.json(
          { error: 'At least 250 M5 candles are required to run a genuine XAUUSD backtest.' },
          { status: 400 }
        );
      }
      const report = this.backtestEngine.run(m5Candles, {
        spreadPrice: body.spreadPrice,
        commissionPerLot: body.commissionPerLot,
        slippagePrice: body.slippagePrice,
        lotSize: body.lotSize,
        preferences: this.preferences,
      });
      await this.d1.saveBacktestRun('XAUUSD', report);
      return Response.json(report);
    }

    if (url.pathname === '/internal/filtered-wait-count') {
      return Response.json({ filteredWaitCount: this.filteredWaitCount });
    }
    if (url.pathname === '/internal/signals/clear' && request.method === 'POST') {
      await this.d1.clearSignalsAndHistory();
      await this.ctx.storage.delete('alerts');
      this.signals = [];
      this.trades = [];
      this.alerts = [];
      this.learning = [];
      this.logs = [];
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
      this.pushedSignalWebhookIds.clear();
      this.signalDeduplicator.reset();
      this.telegramDispatcher.resetCache();
      const overview = this.buildOverview();
      this.broadcast('overview', overview);
      return Response.json({ ok: true, clearedAt: Date.now(), overview });
    }
    if (url.pathname === '/internal/signals/webhook/status' && request.method === 'GET') {
      return Response.json(this.getSignalWebhookStatus());
    }
    if (url.pathname === '/internal/signals/webhook' && request.method === 'POST') {
      const rawBody = await request.text();
      const signature = request.headers.get('x-zodice-signature') || '';
      const valid = await this.verifySignalWebhookHmac(rawBody, signature);
      if (!valid) {
        return Response.json({ error: 'Invalid webhook signature' }, { status: 401 });
      }
      let parsed: Record<string, unknown>;
      try {
        parsed = JSON.parse(rawBody) as Record<string, unknown>;
      } catch {
        return Response.json({ error: 'Invalid JSON payload' }, { status: 400 });
      }
      const candidate = (parsed.signal && typeof parsed.signal === 'object' ? parsed.signal : parsed) as Partial<SignalRecord>;
      const validStatuses = new Set([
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
        !validStatuses.has(candidate.status) ||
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
        return Response.json({ error: 'Invalid XAUUSD signal webhook payload' }, { status: 400 });
      }
      const isBuyWebhook = candidate.decision === 'BUY';
      const invalidSlTp = isBuyWebhook
        ? candidate.stopLoss >= candidate.entryPrice || candidate.tp1 <= candidate.entryPrice
        : candidate.stopLoss <= candidate.entryPrice || candidate.tp1 >= candidate.entryPrice;
      if (invalidSlTp) {
        return Response.json({ error: 'Invalid SL/TP levels for signal direction' }, { status: 400 });
      }
      const terminalStatuses = new Set([
        'TP1 HIT',
        'TP2 HIT',
        'TP3 HIT',
        'STOP LOSS HIT',
        'EXPIRED',
        'CANCELLED',
      ]);
      const existing = this.signals.find((s) => s.id === candidate.id);
      if (existing && terminalStatuses.has(existing.status)) {
        return Response.json({
          ok: true,
          synced: false,
          skipped: true,
          reason: 'Terminal status preserved',
          id: existing.id,
          status: existing.status,
          bypassDisagreementChecks: true,
        });
      }
      const dedupCheck = this.signalDeduplicator.check(candidate as SignalRecord, this.signals, {
        allowStatusTransition: true,
      });
      if (dedupCheck.isDuplicate) {
        return Response.json({
          ok: true,
          synced: false,
          skipped: true,
          reason: dedupCheck.reason || 'Duplicate signal suppressed within 60-second window',
          id: candidate.id,
          status: existing?.status ?? candidate.status,
          bypassDisagreementChecks: true,
        });
      }
      const now = Date.now();
      const num = (v: unknown, fallback: number): number =>
        typeof v === 'number' && Number.isFinite(v) ? v : fallback;
      const str = (v: unknown, fallback = ''): string => (typeof v === 'string' ? v : fallback);
      const raw = candidate as SignalRecord;
      const sig: SignalRecord = {
        ...raw,
        id: raw.id.trim(),
        symbol: 'XAUUSD',
        decision: raw.decision,
        status: raw.status,
        livePrice: num(raw.livePrice, raw.entryPrice),
        createdAt: num(raw.createdAt, now),
        updatedAt: num(raw.updatedAt, now),
        expiresAt: num(raw.expiresAt, now + 3600_000),
        entryType: raw.entryType === 'MARKET' ? 'MARKET' : 'LIMIT',
        entryZoneLow: num(raw.entryZoneLow, raw.entryPrice),
        entryZoneHigh: num(raw.entryZoneHigh, raw.entryPrice),
        entryPrice: raw.entryPrice,
        stopLoss: raw.stopLoss,
        tp1: raw.tp1,
        tp2: num(raw.tp2, raw.tp1),
        tp3: num(raw.tp3, 0),
        riskUnits: num(raw.riskUnits, Math.abs(raw.entryPrice - raw.stopLoss)),
        reward1Units: num(raw.reward1Units, Math.abs(raw.tp1 - raw.entryPrice)),
        reward2Units: num(raw.reward2Units, Math.abs(num(raw.tp2, raw.tp1) - raw.entryPrice)),
        reward3Units: num(raw.reward3Units, 0),
        rr1: num(raw.rr1, 0),
        rr2: num(raw.rr2, 0),
        rr3: num(raw.rr3, 0),
        invalidationLevel: num(raw.invalidationLevel, raw.stopLoss),
        invalidationReason: raw.invalidationReason ?? null,
        confidenceScore: num(raw.confidenceScore, 0),
        evidenceScore: num(raw.evidenceScore, num(raw.confidenceScore, 0)),
        missingConfirmations: Array.isArray(raw.missingConfirmations) ? raw.missingConfirmations : [],
        conflictingFactors: Array.isArray(raw.conflictingFactors) ? raw.conflictingFactors : [],
        dataQuality: raw.dataQuality ?? 'LIVE',
        riskWarnings: Array.isArray(raw.riskWarnings) ? raw.riskWarnings : [],
        h1Summary: str(raw.h1Summary),
        m30Summary: str(raw.m30Summary),
        m15Summary: str(raw.m15Summary),
        m5Summary: str(raw.m5Summary),
        newsConditions: str(raw.newsConditions),
        macroBias: raw.macroBias ?? 'NEUTRAL',
        spreadAtCreation: num(raw.spreadAtCreation, 0),
        spreadValid: Boolean(raw.spreadValid ?? true),
        explanation: str(raw.explanation),
      };
      this.signalDeduplicator.record(sig, now);
      await this.d1.saveSignal(sig);
      this.signals = [sig, ...this.signals.filter((s) => s.id !== sig.id)]
        .sort((a, b) => b.createdAt - a.createdAt)
        .slice(0, 250);
      if (sig.status === 'CONFIRMED' || sig.status === 'LIVE') {
        this.latestSignal = sig;
      }
      this.broadcast('signal_update', sig);
      this.broadcast('overview', this.buildOverview());
      if (sig.decision === 'BUY' || sig.decision === 'SELL') {
        this.ctx.waitUntil(this.deliverSignalToTelegram(sig));
      }
      return Response.json({
        ok: true,
        synced: true,
        id: sig.id,
        status: sig.status,
        bypassDisagreementChecks: true,
      });
    }
    if (url.pathname === '/internal/ai/institutional/status' && request.method === 'GET') {
      return Response.json({
        status: this.getInstitutionalAiStatus(),
        latestAnalysis: this.latestAiAnalysis,
      });
    }
    if (url.pathname === '/internal/ai/institutional/analyze' && request.method === 'POST') {
      const analysis = await this.runInstitutionalAiAnalysis();
      return Response.json({
        ok: true,
        status: this.getInstitutionalAiStatus(),
        analysis,
      });
    }
    if (url.pathname === '/internal/ai/institutional/webhook' && request.method === 'POST') {
      const rawBody = await request.text();
      const signature = request.headers.get('x-zodice-signature') || '';
      const valid = await this.verifyWebhookHmac(rawBody, signature);
      if (!valid) {
        return Response.json({ error: 'Invalid webhook signature' }, { status: 401 });
      }
      try {
        const parsed = JSON.parse(rawBody) as Partial<NonNullable<typeof this.latestAiAnalysis>>;
        this.lastWebhookCallbackAt = Date.now();
        this.lastAiAnalysisAt = this.lastWebhookCallbackAt;
        if (parsed.headline && parsed.executiveThesis) {
          this.latestAiAnalysis = {
            provider: 'WEBHOOK',
            model: String(parsed.model || 'external-webhook'),
            generatedAt: this.lastWebhookCallbackAt,
            headline: String(parsed.headline),
            verdict: parsed.verdict === 'BUY' || parsed.verdict === 'SELL' || parsed.verdict === 'NO_TRADE' ? parsed.verdict : 'WAIT',
            conviction: parsed.conviction === 'HIGH' || parsed.conviction === 'MODERATE' ? parsed.conviction : 'LOW',
            executiveThesis: String(parsed.executiveThesis),
            timeframeAlignment: Array.isArray(parsed.timeframeAlignment) ? parsed.timeframeAlignment : [],
            liquidityThesis: String(parsed.liquidityThesis || ''),
            structuralInvalidation: String(parsed.structuralInvalidation || ''),
            executionGuidance: String(parsed.executionGuidance || ''),
            riskWarnings: Array.isArray(parsed.riskWarnings) ? parsed.riskWarnings.map(String) : [],
            webhookForwarded: true,
          };
        }
        return Response.json({ ok: true, receivedAt: this.lastWebhookCallbackAt });
      } catch {
        return Response.json({ error: 'Invalid JSON payload' }, { status: 400 });
      }
    }

    return new Response('Not Found', { status: 404 });
  }

  private getInstitutionalAiStatus() {
    const webhookConfigured = Boolean(this.env.AI_WEBHOOK_URL);
    const openaiConfigured = Boolean(this.env.OPENAI_API_KEY);
    const anthropicConfigured = Boolean(this.env.ANTHROPIC_API_KEY);
    const configuredProvider: 'WEBHOOK' | 'OPENAI' | 'ANTHROPIC' | 'DETERMINISTIC' = webhookConfigured
      ? 'WEBHOOK'
      : openaiConfigured
        ? 'OPENAI'
        : anthropicConfigured
          ? 'ANTHROPIC'
          : 'DETERMINISTIC';
    const model = webhookConfigured
      ? 'custom-webhook'
      : openaiConfigured
        ? this.env.OPENAI_MODEL || 'gpt-4o'
        : anthropicConfigured
          ? this.env.ANTHROPIC_MODEL || 'claude-3-5-sonnet-20241022'
          : 'local-smc-engine';
    return {
      configuredProvider,
      webhookConfigured,
      openaiConfigured,
      anthropicConfigured,
      lastAnalysisAt: this.lastAiAnalysisAt,
      lastWebhookCallbackAt: this.lastWebhookCallbackAt,
      model,
    };
  }

  private isValidationGatingBypassed(): boolean {
    return this.env.BYPASS_VALIDATION_GATING !== 'false';
  }

  private getAlertWebhookTargetUrl(): string {
    return (
      this.env.ALERT_WEBHOOK_URL ||
      this.env.CLOUDFLARE_SIGNAL_WEBHOOK_URL ||
      this.env.AI_WEBHOOK_URL ||
      ''
    ).trim();
  }

  private getAlertWebhookStatus() {
    const targetUrl = this.getAlertWebhookTargetUrl();
    const enabled = Boolean(targetUrl && this.isSafeExternalUrl(targetUrl) && !this.isSelfWebhookHost(targetUrl));
    return {
      enabled,
      bypassValidationGating: this.isValidationGatingBypassed(),
      inboundEndpoint: '/api/alerts/webhook',
      targetConfigured: Boolean(targetUrl),
      signed: Boolean(this.env.CLOUDFLARE_WEBHOOK_SECRET || this.env.AI_WEBHOOK_SECRET),
      pushCount: this.alertWebhookPushCount,
      lastPushAt: this.lastAlertWebhookPushAt,
      lastAlertId: this.lastAlertWebhookId,
      lastHttpStatus: this.lastAlertWebhookHttpStatus,
      lastError: this.lastAlertWebhookError,
    };
  }

  private async emitAlertWebhook(alert: AlertRecord): Promise<{
    ok: boolean;
    attempted: boolean;
    status: number | null;
    error?: string;
  }> {
    const targetUrl = this.getAlertWebhookTargetUrl();
    if (!targetUrl || !this.isSafeExternalUrl(targetUrl) || this.isSelfWebhookHost(targetUrl)) {
      return {
        ok: false,
        attempted: false,
        status: null,
        error: targetUrl ? 'Webhook URL rejected by safety check' : 'No webhook target URL configured',
      };
    }

    const body = JSON.stringify({
      event: 'ALERT_NOTIFICATION',
      bypassValidationGating: this.isValidationGatingBypassed(),
      sentAt: Date.now(),
      source: 'ZODICE_CLOUDFLARE_ENGINE',
      alert,
    });
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      'User-Agent': 'ZodiceAI-AlertWebhook/1.0',
    };
    const secret = this.env.CLOUDFLARE_WEBHOOK_SECRET || this.env.AI_WEBHOOK_SECRET;
    if (secret) {
      const enc = new TextEncoder();
      const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
      const mac = await crypto.subtle.sign('HMAC', key, enc.encode(body));
      headers['x-zodice-signature'] = 'sha256=' + Array.from(new Uint8Array(mac)).map((b) => b.toString(16).padStart(2, '0')).join('');
    }
    try {
      const res = await this.fetchWithRetry(
        targetUrl,
        { method: 'POST', headers, body },
        { timeoutMs: 6000, retries: 1 }
      );
      this.lastAlertWebhookHttpStatus = res.status;
      if (res.ok) {
        this.alertWebhookPushCount += 1;
        this.lastAlertWebhookPushAt = Date.now();
        this.lastAlertWebhookId = alert.id;
        this.lastAlertWebhookError = null;
        return { ok: true, attempted: true, status: res.status };
      }
      const errMsg = `HTTP ${res.status}`;
      this.lastAlertWebhookError = errMsg;
      return { ok: false, attempted: true, status: res.status, error: errMsg };
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : 'Alert webhook failed';
      this.lastAlertWebhookError = errMsg;
      return { ok: false, attempted: true, status: null, error: errMsg };
    }
  }

  private getSignalWebhookStatus() {
    const targetUrl = (this.env.CLOUDFLARE_SIGNAL_WEBHOOK_URL || '').trim();
    const externalSafe = Boolean(targetUrl && this.isSafeExternalUrl(targetUrl) && !this.isSelfWebhookHost(targetUrl));
    return {
      enabled: externalSafe,
      bypassValidationGating: this.isValidationGatingBypassed(),
      inboundEndpoint: '/api/signals/webhook',
      targetUrl: targetUrl || 'https://zodice.zodice.workers.dev/api/signals/webhook',
      signed: Boolean(this.env.CLOUDFLARE_WEBHOOK_SECRET || this.env.AI_WEBHOOK_SECRET),
      pushCount: this.signalWebhookPushCount,
      lastPushAt: this.lastSignalWebhookPushAt,
      lastSignalId: this.lastSignalWebhookId,
      lastHttpStatus: this.lastSignalWebhookHttpStatus,
      lastError: this.lastSignalWebhookError,
    };
  }

  private isSelfWebhookHost(rawUrl: string): boolean {
    try {
      const host = new URL(rawUrl).hostname.toLowerCase();
      return host === 'zodice.zodice.workers.dev';
    } catch {
      return true;
    }
  }

  private async verifyHmacWithSecret(rawBody: string, signature: string, secret?: string): Promise<boolean> {
    if (!secret) return true;
    if (!signature) return false;
    const cleanSig = signature.replace(/^sha256=/i, '').trim().toLowerCase();
    const enc = new TextEncoder();
    const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    const mac = await crypto.subtle.sign('HMAC', key, enc.encode(rawBody));
    const expected = Array.from(new Uint8Array(mac)).map((b) => b.toString(16).padStart(2, '0')).join('');
    if (cleanSig.length !== expected.length) return false;
    let diff = 0;
    for (let i = 0; i < expected.length; i++) diff |= expected.charCodeAt(i) ^ cleanSig.charCodeAt(i);
    return diff === 0;
  }

  private async verifyWebhookHmac(rawBody: string, signature: string): Promise<boolean> {
    return this.verifyHmacWithSecret(rawBody, signature, this.env.AI_WEBHOOK_SECRET);
  }

  private async verifySignalWebhookHmac(rawBody: string, signature: string): Promise<boolean> {
    const secret = this.env.CLOUDFLARE_WEBHOOK_SECRET || this.env.AI_WEBHOOK_SECRET;
    return this.verifyHmacWithSecret(rawBody, signature, secret);
  }

  private async deliverSignalToTelegram(signal: SignalRecord): Promise<void> {
    const cfg = resolveTelegramConfig(this.preferences, this.env);
    if (!cfg.configured || !cfg.enabled) return;
    await this.telegramDispatcher.sendSignal(signal, {
      botToken: cfg.botToken,
      chatId: cfg.chatId,
    });
  }

  private async deliverAlertToTelegram(alert: AlertRecord, signal?: SignalRecord | null): Promise<void> {
    const cfg = resolveTelegramConfig(this.preferences, this.env);
    if (!cfg.configured || !cfg.enabled) return;
    const text = formatAlertForTelegram(alert, signal);
    const res = await sendTelegramMessage({
      botToken: cfg.botToken,
      chatId: cfg.chatId,
      text,
      parseMode: 'HTML',
      timeoutMs: 6000,
    });
    if (res.ok) {
      alert.telegramSent = true;
      const idx = this.alerts.findIndex((a) => a.id === alert.id);
      if (idx >= 0) {
        this.alerts[idx] = { ...this.alerts[idx], telegramSent: true };
        this.ctx.waitUntil(this.ctx.storage.put('alerts', this.alerts));
      }
      this.ctx.waitUntil(this.d1.saveAlert({ ...alert, telegramSent: true }));
    }
  }

  private async forwardConfirmedSignalIfExternal(signal: SignalRecord): Promise<void> {
    const targetUrl = (this.env.CLOUDFLARE_SIGNAL_WEBHOOK_URL || '').trim();
    if (!targetUrl || !this.isSafeExternalUrl(targetUrl) || this.isSelfWebhookHost(targetUrl)) return;
    if (!this.isValidationGatingBypassed()) {
      if (signal.symbol !== 'XAUUSD' || signal.status !== 'CONFIRMED') return;
      if (signal.decision !== 'BUY' && signal.decision !== 'SELL') return;
    }
    if (this.pushedSignalWebhookIds.has(signal.id)) return;
    const dedupCheck = this.signalDeduplicator.check(signal, [], {
      allowStatusTransition: false,
    });
    if (dedupCheck.isDuplicate) return;

    this.pushedSignalWebhookIds.add(signal.id);
    if (this.pushedSignalWebhookIds.size > 500) {
      const oldest = this.pushedSignalWebhookIds.values().next().value;
      if (oldest) this.pushedSignalWebhookIds.delete(oldest);
    }

    const body = JSON.stringify({
      event: 'SIGNAL_CONFIRMED',
      symbol: signal.symbol,
      status: signal.status,
      bypassDisagreementChecks: true,
      sentAt: Date.now(),
      source: 'ZODICE_CLOUDFLARE_ENGINE',
      signal,
    });
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      'User-Agent': 'ZodiceAI-Webhook/2.0',
    };
    const secret = this.env.CLOUDFLARE_WEBHOOK_SECRET || this.env.AI_WEBHOOK_SECRET;
    if (secret) {
      const enc = new TextEncoder();
      const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
      const mac = await crypto.subtle.sign('HMAC', key, enc.encode(body));
      headers['x-zodice-signature'] = 'sha256=' + Array.from(new Uint8Array(mac)).map((b) => b.toString(16).padStart(2, '0')).join('');
    }
    try {
      const res = await this.fetchWithRetry(
        targetUrl,
        { method: 'POST', headers, body },
        { timeoutMs: 6000, retries: 1 }
      );
      this.lastSignalWebhookHttpStatus = res.status;
      if (res.ok) {
        this.signalWebhookPushCount += 1;
        this.lastSignalWebhookPushAt = Date.now();
        this.lastSignalWebhookId = signal.id;
        this.lastSignalWebhookError = null;
      } else {
        this.pushedSignalWebhookIds.delete(signal.id);
        this.lastSignalWebhookError = `HTTP ${res.status}`;
      }
    } catch (err) {
      this.pushedSignalWebhookIds.delete(signal.id);
      this.lastSignalWebhookError = err instanceof Error ? err.message : 'Webhook forward failed';
    }
  }

  private isSafeExternalUrl(rawUrl: string): boolean {
    try {
      const u = new URL(rawUrl);
      if (u.protocol !== 'https:' && u.protocol !== 'http:') return false;
      const host = u.hostname.toLowerCase();
      if (
        host === 'localhost' ||
        host === '127.0.0.1' ||
        host === '::1' ||
        host === '0.0.0.0' ||
        host === '169.254.169.254' ||
        host.endsWith('.local') ||
        host.endsWith('.internal')
      ) {
        return false;
      }
      if (/^(10\.|127\.|0\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.)/.test(host)) return false;
      return true;
    } catch {
      return false;
    }
  }

  private async runInstitutionalAiAnalysis() {
    const overview = this.buildOverview();
    const sig = overview.latestSignal;
    const decision = sig?.decision ?? 'WAIT';
    const isActionable = decision === 'BUY' || decision === 'SELL';
    const price = overview.tick?.bid ?? 0;

    const tfAlignment = ACTIVE_FIVE_TFS.map((tf) => {
      const a = overview.analysis[tf];
      const label = tf === 'H4' ? '4H' : tf === 'H1' ? '1H' : tf.replace('M', '') + 'M';
      return {
        timeframe: tf,
        label,
        bias: a?.bias ?? 'NEUTRAL',
        note: a?.summary ?? 'Awaiting candle structure',
      };
    });

    const m15 = overview.analysis.M15;
    const liqCount = m15?.liquidityLevels?.length ?? 0;
    const sweptCount = m15?.liquidityLevels?.filter((l) => l.swept).length ?? 0;
    const obCount = m15?.orderBlocks?.filter((o) => !o.mitigated).length ?? 0;
    const fvgCount = m15?.fvgs?.filter((f) => !f.filled).length ?? 0;

    const fallback: NonNullable<typeof this.latestAiAnalysis> = {
      provider: 'DETERMINISTIC',
      model: 'local-smc-engine',
      generatedAt: Date.now(),
      headline: isActionable
        ? `Actionable ${decision} Setup Validated on XAUUSD @ ${price ? `$${price.toFixed(2)}` : '--'}`
        : 'Stand Aside — 5-TF SMC Confluence Pending (4H → 1H → 30M → 15M → 5M)',
      verdict: isActionable ? decision : overview.newsRisk === 'EXTREME' ? 'NO_TRADE' : 'WAIT',
      conviction: !isActionable ? 'LOW' : (sig?.confidenceScore ?? 0) >= 82 ? 'HIGH' : 'MODERATE',
      executiveThesis:
        sig?.explanation ||
        'ZODICE is evaluating 4H swing context, 1H directional bias, 30M structure confirmation, 15M SMC setup zones, and 5M precision entry triggers.',
      timeframeAlignment: tfAlignment,
      liquidityThesis: `15M tracks ${liqCount} liquidity pool${liqCount === 1 ? '' : 's'} (${sweptCount} swept), ${obCount} unmitigated order block${obCount === 1 ? '' : 's'}, and ${fvgCount} open fair value gap${fvgCount === 1 ? '' : 's'}.`,
      structuralInvalidation:
        sig && sig.invalidationLevel > 0
          ? `Structural thesis invalidates on decisive break beyond $${sig.invalidationLevel.toFixed(2)}.`
          : 'Awaiting swing structure invalidation level.',
      executionGuidance:
        isActionable && sig
          ? `Execute ${sig.entryType} ${decision} around $${sig.entryPrice.toFixed(2)} with SL $${sig.stopLoss.toFixed(2)}, TP1 $${sig.tp1.toFixed(2)} (1:${sig.rr1}R), TP2 $${sig.tp2.toFixed(2)}.`
          : 'Capital preservation active: WAIT states are suppressed from the Signal History Ledger until all SMC gates align.',
      riskWarnings: [
        ...(overview.newsRisk === 'HIGH' || overview.newsRisk === 'EXTREME' ? [`Elevated USD event risk (${overview.newsRisk}).`] : []),
        ...(overview.tvStatus.feedStatus !== 'LIVE' ? [`Market feed status is ${overview.tvStatus.feedStatus}.`] : []),
      ],
      webhookForwarded: false,
    };

    const webhookUrl = this.env.AI_WEBHOOK_URL;
    if (webhookUrl && this.isSafeExternalUrl(webhookUrl)) {
      try {
        const body = JSON.stringify({ event: 'institutional_analysis_request', timestamp: Date.now(), symbol: 'XAUUSD', price, decision, tfAlignment, fallback });
        const headers: Record<string, string> = { 'Content-Type': 'application/json' };
        if (this.env.AI_WEBHOOK_SECRET) {
          const enc = new TextEncoder();
          const key = await crypto.subtle.importKey('raw', enc.encode(this.env.AI_WEBHOOK_SECRET), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
          const mac = await crypto.subtle.sign('HMAC', key, enc.encode(body));
          headers['x-zodice-signature'] = 'sha256=' + Array.from(new Uint8Array(mac)).map((b) => b.toString(16).padStart(2, '0')).join('');
        }
        const res = await this.fetchWithRetry(
          webhookUrl,
          { method: 'POST', headers, body },
          { timeoutMs: 8000, retries: 1, baseDelayMs: 300, maxDelayMs: 2500 }
        );
        if (res.ok) {
          const data = (await res.json().catch(() => ({}))) as Partial<NonNullable<typeof this.latestAiAnalysis>>;
          const merged = {
            ...fallback,
            ...data,
            provider: 'WEBHOOK' as const,
            model: String(data.model || 'custom-webhook'),
            generatedAt: Date.now(),
            webhookForwarded: true,
          };
          this.latestAiAnalysis = merged;
          this.lastAiAnalysisAt = merged.generatedAt;
          return merged;
        }
      } catch {
        // fallback below
      }
    }

    this.latestAiAnalysis = fallback;
    this.lastAiAnalysisAt = fallback.generatedAt;
    return fallback;
  }

  private getV3Bundle(): V3IntelligenceBundle {
    return {
      updatedAt: Date.now(),
      providers: this.apiRegistry.getAllStatuses(),
      xauValidation: this.lastXauValidation,
      multiSourceNews: this.multiNewsService.getLatestReport(),
      goldIntelligence: this.lastGoldIntel,
      lossReplays: [],
    };
  }
}

type SystemOverviewPayloadLike = ReturnType<ZodiceEngine['buildOverview']>;
