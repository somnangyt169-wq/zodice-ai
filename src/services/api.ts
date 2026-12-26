import type {
  AlertRecord,
  BacktestReport,
  Candle,
  DailyReportPayload,
  EconomicEvent,
  IndicatorSnapshot,
  MacroAssessment,
  MarketScannerPayload,
  MarketSessionsState,
  MarketSymbol,
  NewsSignalCard,
  ResearchItem,
  ScreenshotAnalysisResult,
  SignalPerformanceStats,
  SignalRecord,
  StrategyPerformanceItem,
  StrategyRouterReport,
  SystemOverviewPayload,
  Timeframe,
  TimeframeAnalysis,
  TimeframePerformanceReport,
  TradeRecord,
  TradeReviewReport,
  TradeSource,
  TradeStats,
  UserPreferences,
  V3IntelligenceBundle,
  ApiProviderStatus,
  MarketDataValidationResult,
  WeeklyReportPayload,
  ZodiceDecisionSummary,
} from '../../shared/types';
import { fetchWithRetry } from '../../shared/resilience';

const WORKER_API_URL = 'https://zodice.zodice.workers.dev';
const API_BASE =
  (import.meta as unknown as { env?: Record<string, string | undefined> }).env?.VITE_API_URL?.replace(/\/+$/, '') ||
  (typeof window !== 'undefined' && window.location.hostname.endsWith('.pages.dev') ? WORKER_API_URL : '');

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const fullUrl = url.startsWith('http') ? url : `${API_BASE}${url}`;
  const headers = new Headers(init?.headers);
  if (init?.body !== undefined && !headers.has('Content-Type') && !(init.body instanceof FormData)) {
    headers.set('Content-Type', 'application/json');
  }
  const method = (init?.method || 'GET').toUpperCase();
  const isIdempotentRead = method === 'GET' || method === 'HEAD';
  const res = await fetchWithRetry(
    fullUrl,
    {
      ...init,
      headers,
    },
    isIdempotentRead
      ? {
          timeoutMs: 10_000,
          retries: 2,
          baseDelayMs: 300,
          maxDelayMs: 3_000,
        }
      : {
          timeoutMs: 15_000,
          retries: 0,
        }
  );
  if (!res.ok) {
    const text = await res.text();
    throw new Error(text || `HTTP ${res.status}`);
  }
  return res.json() as Promise<T>;
}

export const api = {
  getOverview: () => request<SystemOverviewPayload>('/api/overview'),
  getCandles: (tf: Timeframe) =>
    request<{
      timeframe: Timeframe;
      candles: Candle[];
      indicators: IndicatorSnapshot | null;
      analysis: TimeframeAnalysis | null;
    }>(`/api/tv/candles?tf=${tf}`),
  getSignals: (symbol?: MarketSymbol, includeWait = false) =>
    request<{
      signals: SignalRecord[];
      filteredWaitCount?: number;
      zodiceSummary: ZodiceDecisionSummary | null;
      signalPerformance: SignalPerformanceStats;
    }>(`/api/signals?${new URLSearchParams({ ...(symbol ? { symbol } : {}), ...(includeWait ? { includeWait: 'true' } : {}) }).toString()}`),
  analyzeNow: (
    symbol: MarketSymbol = 'XAUUSD',
    accountBalanceUsd?: number | null,
    signal?: AbortSignal
  ) =>
    request<{
      symbol?: MarketSymbol;
      analyzedAt?: number;
      analysisDurationMs?: number;
      skipped?: boolean;
      marketClosed?: boolean;
      skippedReason?: string;
      signal: SignalRecord | null;
      zodiceSummary: ZodiceDecisionSummary | null;
      signalPerformance: SignalPerformanceStats;
      overview?: SystemOverviewPayload;
    }>(`/api/signals/analyze?symbol=${symbol}`, {
      method: 'POST',
      body: JSON.stringify({ symbol, accountBalanceUsd }),
      signal,
    }),
  getMarketScanner: () => request<MarketScannerPayload>('/api/scanner'),
  getDailyReport: (params?: { date?: string; tz?: 'UTC' | 'GMT+7'; symbol?: 'ALL' | MarketSymbol; direction?: 'ALL' | 'BUY' | 'SELL' }) => {
    const q = new URLSearchParams();
    if (params?.date) q.set('date', params.date);
    if (params?.tz) q.set('tz', params.tz);
    if (params?.symbol) q.set('symbol', params.symbol);
    if (params?.direction) q.set('direction', params.direction);
    return request<DailyReportPayload>(`/api/reports/daily?${q.toString()}`);
  },
  getWeeklyReport: (params?: { tz?: 'UTC' | 'GMT+7'; symbol?: 'ALL' | MarketSymbol; direction?: 'ALL' | 'BUY' | 'SELL'; outcome?: 'ALL' | 'WIN' | 'LOSS' | 'BREAKEVEN' }) => {
    const q = new URLSearchParams();
    if (params?.tz) q.set('tz', params.tz);
    if (params?.symbol) q.set('symbol', params.symbol);
    if (params?.direction) q.set('direction', params.direction);
    if (params?.outcome) q.set('outcome', params.outcome);
    return request<WeeklyReportPayload>(`/api/reports/weekly?${q.toString()}`);
  },
  getTradeReview: (symbol: 'ALL' | MarketSymbol = 'ALL') =>
    request<TradeReviewReport>(`/api/review?symbol=${symbol}`),
  getTimeframePerformance: (symbol: 'ALL' | MarketSymbol = 'ALL') =>
    request<TimeframePerformanceReport>(`/api/performance/timeframes?symbol=${symbol}`),
  getTvIntervals: () =>
    request<Record<string, unknown>>('/api/tv/intervals'),
  getStrategies: (symbol: MarketSymbol = 'XAUUSD') =>
    request<{
      market: MarketSymbol;
      router: StrategyRouterReport;
      strategyPerformance: StrategyPerformanceItem[];
    }>(`/api/strategies?symbol=${symbol}`),
  loadHistoricalReplay: () =>
    request<{ ok: boolean; mode: string; overview: SystemOverviewPayload }>('/api/tv/replay', {
      method: 'POST',
    }),
  runBacktest: (body?: {
    symbol?: MarketSymbol;
    candles?: Candle[];
    spreadPrice?: number;
    commissionPerLot?: number;
    slippagePrice?: number;
  }) =>
    request<BacktestReport>('/api/backtest', {
      method: 'POST',
      body: JSON.stringify(body || {}),
    }),
  getLearningStats: () =>
    request<{
      totalRecorded: number;
      rightCount: number;
      wrongCount: number;
      winRate: number;
      buyRight: number;
      buyWrong: number;
      buyWinRate: number;
      sellRight: number;
      sellWrong: number;
      sellWinRate: number;
      adaptiveMinConfidence: number;
      activeLesson: string;
    }>('/api/learning'),
  recordSignalOutcome: (
    signalId: string,
    body: {
      outcome: 'WIN' | 'LOSS';
      direction: 'BUY' | 'SELL';
      confidenceScore?: number;
      rrRealized?: number;
      notes?: string;
    }
  ) =>
    request<{ ok: boolean }>(`/api/signals/${signalId}/outcome`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  getNews: () =>
    request<{
      status: { available: boolean; lastFetchAt: number | null; sourceUsed: string; errorMessage: string | null; isStale: boolean };
      newsRisk: SystemOverviewPayload['newsRisk'];
      events: EconomicEvent[];
      newsSignals?: NewsSignalCard[];
    }>('/api/news'),
  getNewsSignals: () =>
    request<{
      status: { available: boolean; lastFetchAt: number | null; sourceUsed: string; errorMessage: string | null; isStale: boolean };
      newsRisk: SystemOverviewPayload['newsRisk'];
      newsSignals: NewsSignalCard[];
    }>('/api/news/signals'),
  refreshNews: () =>
    request<{ status: unknown; events: EconomicEvent[]; newsSignals?: NewsSignalCard[] }>('/api/news/refresh', {
      method: 'POST',
    }),
  addManualEvent: (body: {
    title: string;
    date: string;
    timeUtc: string;
    impact: string;
    previous?: string;
    forecast?: string;
    actual?: string;
  }) => request<{ ok: boolean; event: EconomicEvent }>('/api/news/manual', {
    method: 'POST',
    body: JSON.stringify(body),
  }),
  getMacro: () => request<MacroAssessment>('/api/macro'),
  getSessions: () => request<MarketSessionsState>('/api/sessions'),
  getTrades: (source?: TradeSource, symbol?: MarketSymbol) => {
    const params = new URLSearchParams();
    if (source) params.set('source', source);
    if (symbol) params.set('symbol', symbol);
    const qs = params.toString();
    return request<{
      trades: TradeRecord[];
      stats: {
        actual: TradeStats;
        manual: TradeStats;
        simulated: TradeStats;
        combinedReal: TradeStats;
      };
    }>(`/api/trades${qs ? `?${qs}` : ''}`);
  },
  createTrade: (body: {
    source: TradeSource;
    symbol?: MarketSymbol;
    direction: 'BUY' | 'SELL';
    entryPrice: number;
    stopLoss: number;
    takeProfit: number;
    lotSize: number;
    timeframe: Timeframe;
    notes?: string;
  }) => request<{ ok: boolean; trade: TradeRecord }>('/api/trades', {
    method: 'POST',
    body: JSON.stringify(body),
  }),
  closeTrade: (id: string, exitPrice: number) =>
    request<{ ok: boolean; trade: TradeRecord }>(`/api/trades/${id}/close`, {
      method: 'POST',
      body: JSON.stringify({ exitPrice }),
    }),
  getAlerts: () =>
    request<{ alerts: AlertRecord[]; storageDegraded?: boolean; source?: string }>('/api/alerts'),
  markAlertsRead: () => request<{ ok: boolean }>('/api/alerts/read-all', { method: 'POST' }),
  sendTestAlert: (payload?: {
    title?: string;
    message?: string;
    severity?: AlertRecord['severity'];
    type?: AlertRecord['type'];
  }) =>
    request<{
      ok: boolean;
      persistedToD1: boolean;
      d1QuotaExceeded?: boolean;
      storage: string;
      alert: AlertRecord;
    }>('/api/alerts/test', {
      method: 'POST',
      body: JSON.stringify(payload ?? {}),
    }),
  chat: (question: string) =>
    request<{ answer: string; engine: string }>('/api/ai/chat', {
      method: 'POST',
      body: JSON.stringify({ question }),
    }),
  analyzeScreenshot: (imageBase64: string, fileName?: string) =>
    request<ScreenshotAnalysisResult>('/api/ai/screenshot', {
      method: 'POST',
      body: JSON.stringify({ imageBase64, fileName }),
    }),
  getInstitutionalAiStatus: () =>
    request<{
      status: {
        configuredProvider: 'WEBHOOK' | 'OPENAI' | 'ANTHROPIC' | 'DETERMINISTIC';
        webhookConfigured: boolean;
        openaiConfigured: boolean;
        anthropicConfigured: boolean;
        lastAnalysisAt: number | null;
        lastWebhookCallbackAt: number | null;
        model: string;
      };
      latestAnalysis: {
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
      } | null;
    }>('/api/ai/institutional/status'),
  runInstitutionalAiAnalysis: () =>
    request<{
      ok: boolean;
      status: {
        configuredProvider: 'WEBHOOK' | 'OPENAI' | 'ANTHROPIC' | 'DETERMINISTIC';
        webhookConfigured: boolean;
        openaiConfigured: boolean;
        anthropicConfigured: boolean;
        lastAnalysisAt: number | null;
        lastWebhookCallbackAt: number | null;
        model: string;
      };
      analysis: {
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
      };
    }>('/api/ai/institutional/analyze', { method: 'POST' }),
  getResearch: () => request<{ items: ResearchItem[] }>('/api/research'),
  addResearch: (body: {
    category: ResearchItem['category'];
    title: string;
    verifiedFact: string;
    analyticalInterpretation: string;
    source: string;
    sourceUrl?: string;
  }) => request<{ ok: boolean; item: ResearchItem }>('/api/research', {
    method: 'POST',
    body: JSON.stringify(body),
  }),
  getSettings: () =>
    request<{
      preferences: UserPreferences;
      logs: { id: number; level: string; service: string; message: string; timestamp: number }[];
    }>('/api/settings'),
  saveSettings: (prefs: Partial<UserPreferences>) =>
    request<{ ok: boolean; preferences: UserPreferences }>('/api/settings', {
      method: 'PUT',
      body: JSON.stringify(prefs),
    }),
  acknowledgeRiskReview: (note?: string) =>
    request<{ ok: boolean; riskReviewAcknowledgedAt: number; preferences: UserPreferences }>('/api/risk/acknowledge', {
      method: 'POST',
      body: JSON.stringify({ note }),
    }),
  getApiProviders: () =>
    request<{
      providers: ApiProviderStatus[];
      xauValidation: MarketDataValidationResult | null;
    }>('/api/providers'),
  refreshProviders: () =>
    request<V3IntelligenceBundle>('/api/providers/refresh', { method: 'POST' }),
  configureProvider: (body: {
    id: string;
    name?: string;
    category?: 'MARKET_DATA' | 'FINANCIAL_NEWS' | 'ECONOMIC_CALENDAR' | 'MACRO_DATA';
    endpointUrl?: string;
    apiKey?: string;
    enabled?: boolean;
  }) =>
    request<{ ok: boolean; provider: ApiProviderStatus; bundle: V3IntelligenceBundle }>('/api/providers/configure', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  testProvider: (id: string) =>
    request<{ ok: boolean; status: ApiProviderStatus; message: string; bundle: V3IntelligenceBundle }>('/api/providers/test', {
      method: 'POST',
      body: JSON.stringify({ id }),
    }),
  getV3Intelligence: () => request<V3IntelligenceBundle>('/api/v3/intelligence'),
  createBackup: () => request<{ ok: boolean; filePath: string }>('/api/backup', { method: 'POST' }),
  clearSignals: () => request<{ ok: boolean; clearedAt: number; overview: SystemOverviewPayload }>('/api/signals/clear', { method: 'POST' }),
};
