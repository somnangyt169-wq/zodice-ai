import React, { Suspense, lazy, useCallback, useEffect, useRef, useState } from 'react';
import { getAlertTheme } from './utils/alertTheme';
import { computeWsReconnectDelayMs } from '../shared/resilience';
import {
  Activity,
  BarChart3,
  Bell,
  BookOpen,
  Bot,
  Calendar,
  CalendarDays,
  CandlestickChart as ChartIcon,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Coins,
  Cpu,
  KeyRound,
  Layers,
  LayoutDashboard,
  Menu,
  Newspaper,
  Radar,
  Radio,
  Settings,
  Sparkles,
  Terminal,
  Volume2,
  VolumeX,
  X,
  Zap,
} from 'lucide-react';
import type {
  AlertRecord,
  AppLanguage,
  Candle,
  EconomicEvent,
  MarketScannerPayload,
  MarketSymbol,
  ResearchItem,
  SignalRecord,
  SystemOverviewPayload,
  Timeframe,
  TradeRecord,
  TradeStats,
  UserPreferences,
  WorkspaceId,
} from '../shared/types';
import {
  SIGNAL_DEDUP_WINDOW_MS,
  SignalDeduplicator,
  dedupeAlertsForDisplay,
  dedupeSignalsForDisplay,
  extractAlertAssetPair,
  extractAlertSignalId,
} from '../shared/signalDeduplication';
import { api } from './services/api';
import { soundAlerts } from './services/soundAlerts';
import { tNav, TRANSLATIONS, normalizeLanguage } from './i18n/translations';
import { LanguageProvider } from './i18n/LanguageContext';
import { OverviewWorkspace } from './components/workspaces/OverviewWorkspace';
import { GalaxyBackground, DEFAULT_GALAXY_SETTINGS } from './components/galaxy/GalaxyBackground';
import { GalaxyLoader } from './components/galaxy/GalaxyLoader';
import {
  DEFAULT_TV_SYMBOL,
  DEFAULT_TV_TIMEZONE,
  resolveTvTimezone,
} from '../shared/tradingViewConfig';

const FALLBACK_PREFERENCES: UserPreferences = {
  timezone: 'GMT+7',
  tradingViewTimezone: DEFAULT_TV_TIMEZONE,
  language: 'en',
  tradingViewXauSymbol: DEFAULT_TV_SYMBOL,
  maxSpreadPoints: 55,
  minRiskReward: 1.5,
  signalExpirationMinutes: 60,
  telegramEnabled: false,
  telegramBotToken: '',
  telegramChatId: '',
  localLlmUrl: '',
  localLlmModel: '',
  autoExecutionEnabled: false,
  defaultRiskPercent: 0.5,
  activityProfile: 'HIGH_ACTIVITY',
  signalFrequencyMode: 'ACTIVE_SCANNING',
  galaxy: DEFAULT_GALAXY_SETTINGS,
  indicators: {
    ema20: { enabled: true, period: 20 },
    ema50: { enabled: true, period: 50 },
    ema100: { enabled: true, period: 100 },
    ema200: { enabled: true, period: 200 },
    rsi14: { enabled: true, period: 14 },
    macd: { enabled: true, fast: 12, slow: 26, signal: 9 },
    adx: { enabled: true, period: 14 },
    atr: { enabled: true, period: 14 },
    bollinger: { enabled: true, period: 20, stdDev: 2 },
    vwap: { enabled: true },
  },
};

const STORAGE_PREFS_KEY = 'zodice_user_preferences_v1';

function mergePreferences(
  base: UserPreferences,
  patch?: Partial<UserPreferences> | null
): UserPreferences {
  if (!patch) return base;
  return {
    ...base,
    ...patch,
    galaxy: {
      ...(base.galaxy ?? DEFAULT_GALAXY_SETTINGS),
      ...(patch.galaxy ?? {}),
    },
    indicators: {
      ...base.indicators,
      ...(patch.indicators ?? {}),
    },
  };
}

function loadStoredPreferences(): UserPreferences | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(STORAGE_PREFS_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<UserPreferences>;
    return mergePreferences(FALLBACK_PREFERENCES, parsed);
  } catch {
    return null;
  }
}

function saveStoredPreferences(prefs: UserPreferences): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(STORAGE_PREFS_KEY, JSON.stringify(prefs));
    if (prefs.language) {
      window.localStorage.setItem('zodice_lang', normalizeLanguage(prefs.language));
    }
  } catch {
    // ignore storage quota errors
  }
}

const MarketScannerWorkspace = lazy(() =>
  import('./components/workspaces/MarketScannerWorkspace').then((m) => ({
    default: m.MarketScannerWorkspace,
  }))
);
const PerformanceRiskWorkspace = lazy(() =>
  import('./components/workspaces/PerformanceRiskWorkspace').then((m) => ({
    default: m.PerformanceRiskWorkspace,
  }))
);
const ReportsReviewWorkspace = lazy(() =>
  import('./components/workspaces/ReportsReviewWorkspace').then((m) => ({
    default: m.ReportsReviewWorkspace,
  }))
);
const StrategyCenterWorkspace = lazy(() =>
  import('./components/workspaces/StrategyCenterWorkspace').then((m) => ({
    default: m.StrategyCenterWorkspace,
  }))
);

const TerminalWorkspace = lazy(() =>
  import('./components/workspaces/TerminalWorkspace').then((m) => ({ default: m.TerminalWorkspace }))
);
const ChartAnalyzerWorkspace = lazy(() =>
  import('./components/workspaces/ChartAnalyzerWorkspace').then((m) => ({
    default: m.ChartAnalyzerWorkspace,
  }))
);
const IndicatorsWorkspace = lazy(() =>
  import('./components/workspaces/IndicatorsWorkspace').then((m) => ({
    default: m.IndicatorsWorkspace,
  }))
);
const SignalsWorkspace = lazy(() =>
  import('./components/workspaces/SignalsWorkspace').then((m) => ({ default: m.SignalsWorkspace }))
);
const NewsWorkspace = lazy(() =>
  import('./components/workspaces/NewsWorkspace').then((m) => ({ default: m.NewsWorkspace }))
);
const TradesWorkspace = lazy(() =>
  import('./components/workspaces/TradesWorkspace').then((m) => ({ default: m.TradesWorkspace }))
);
const AlertsWorkspace = lazy(() =>
  import('./components/workspaces/AlertsWorkspace').then((m) => ({ default: m.AlertsWorkspace }))
);
const MacroRadarWorkspace = lazy(() =>
  import('./components/workspaces/MacroSessionsResearchSettings').then((m) => ({
    default: m.MacroRadarWorkspace,
  }))
);
const MarketSessionsWorkspace = lazy(() =>
  import('./components/workspaces/MacroSessionsResearchSettings').then((m) => ({
    default: m.MarketSessionsWorkspace,
  }))
);
const ResearchCenterWorkspace = lazy(() =>
  import('./components/workspaces/MacroSessionsResearchSettings').then((m) => ({
    default: m.ResearchCenterWorkspace,
  }))
);
const SettingsWorkspace = lazy(() =>
  import('./components/workspaces/MacroSessionsResearchSettings').then((m) => ({
    default: m.SettingsWorkspace,
  }))
);
const ApiManagementWorkspace = lazy(() =>
  import('./components/workspaces/ApiManagementWorkspace').then((m) => ({
    default: m.ApiManagementWorkspace,
  }))
);

const NAV_ITEMS: { id: WorkspaceId; label: string; icon: React.FC<{ className?: string }> }[] = [
  { id: 'overview', label: 'Overview', icon: LayoutDashboard },
  { id: 'mtf-analysis', label: 'Market Analysis', icon: ChartIcon },
  { id: 'live-signals', label: 'Live Signals', icon: Zap },
  { id: 'news-signals', label: 'News & Macro', icon: Newspaper },
  { id: 'my-trades', label: 'Performance & History', icon: BookOpen },
  { id: 'strategy-center', label: 'Strategy Center', icon: Cpu },
  { id: 'alerts', label: 'Alerts', icon: Bell },
  { id: 'api-management', label: 'System Diagnostics', icon: KeyRound },
  { id: 'settings', label: 'Settings', icon: Settings },
];

const MOBILE_NAV_GROUPS: {
  id: string;
  label: string;
  items: { id: WorkspaceId; label: string; icon: React.FC<{ className?: string }> }[];
}[] = [
  {
    id: 'command',
    label: 'Command & Overview',
    items: [
      { id: 'overview', label: 'Overview', icon: LayoutDashboard },
      { id: 'live-signals', label: 'Live Signals', icon: Zap },
      { id: 'alerts', label: 'Alerts', icon: Bell },
    ],
  },
  {
    id: 'analysis',
    label: 'Analysis & Charts',
    items: [
      { id: 'mtf-analysis', label: 'Market Analysis', icon: ChartIcon },
      { id: 'chart-analyzer', label: 'Chart Analyzer', icon: Layers },
      { id: 'indicators', label: 'Indicators', icon: Sparkles },
    ],
  },
  {
    id: 'macro',
    label: 'News & Macro',
    items: [
      { id: 'news-signals', label: 'News & Macro', icon: Newspaper },
      { id: 'market-scanner', label: 'Market Scanner', icon: Radar },
      { id: 'macro-radar', label: 'Macro Radar', icon: Calendar },
      { id: 'market-sessions', label: 'Market Sessions', icon: Activity },
    ],
  },
  {
    id: 'performance',
    label: 'Performance & History',
    items: [
      { id: 'my-trades', label: 'Performance & History', icon: BookOpen },
      { id: 'weekly-report', label: 'Reports & Review', icon: CalendarDays },
      { id: 'performance-tracker', label: 'Risk & Analytics', icon: BarChart3 },
    ],
  },
  {
    id: 'system',
    label: 'System & Settings',
    items: [
      { id: 'strategy-center', label: 'Strategy Center', icon: Cpu },
      { id: 'api-management', label: 'System Diagnostics', icon: KeyRound },
      { id: 'terminal', label: 'Terminal', icon: Terminal },
      { id: 'settings', label: 'Settings', icon: Settings },
    ],
  },
];

const WorkspaceLoader: React.FC = () => (
  <GalaxyLoader compact message="Loading cosmic workspace..." />
);

export default function App() {
  const [language, setLanguage] = useState<AppLanguage>(() => {
    const saved = typeof window !== 'undefined' ? window.localStorage.getItem('zodice_lang') : null;
    return saved === 'km' ? 'km' : 'en';
  });
  const [activeMarket, setActiveMarket] = useState<MarketSymbol>('XAUUSD');
  const [activeTab, setActiveTab] = useState<WorkspaceId>('overview');

  useEffect(() => {
    if (typeof document !== 'undefined') {
      document.documentElement.lang = language;
    }
  }, [language]);

  const handleSetLanguage = (lang: AppLanguage) => {
    const normalized = normalizeLanguage(lang);
    setLanguage(normalized);
    if (typeof window !== 'undefined') window.localStorage.setItem('zodice_lang', normalized);
    setPreferences((prev) => {
      const next = mergePreferences(prev ?? FALLBACK_PREFERENCES, { language: normalized });
      saveStoredPreferences(next);
      return next;
    });
    void api.saveSettings({ language: normalized }).catch(() => {
      // keep local language active even if offline
    });
  };
  const i18n = TRANSLATIONS[language];
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [openMobileGroups, setOpenMobileGroups] = useState<Record<string, boolean>>({
    command: true,
    analysis: true,
    macro: false,
    performance: false,
    system: false,
  });
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);

  const toggleMobileGroup = (groupId: string) => {
    setOpenMobileGroups((prev) => ({ ...prev, [groupId]: !prev[groupId] }));
  };

  useEffect(() => {
    if (!mobileMenuOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMobileMenuOpen(false);
    };
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [mobileMenuOpen]);
  const [overview, setOverview] = useState<SystemOverviewPayload | null>(null);
  const [scanner, setScanner] = useState<MarketScannerPayload | null>(null);
  const [candlesByTf, setCandlesByTf] = useState<Record<Timeframe, Candle[]>>({
    D1: [],
    H4: [],
    H1: [],
    M30: [],
    M15: [],
    M5: [],
    M1: [],
  });
  const [signals, setSignals] = useState<SignalRecord[]>([]);
  const [events, setEvents] = useState<EconomicEvent[]>([]);
  const [newsStatus, setNewsStatus] = useState({
    available: false,
    lastFetchAt: null as number | null,
    sourceUsed: 'https://www.forexfactory.com/calendar',
    errorMessage: null as string | null,
    isStale: true,
  });
  const [trades, setTrades] = useState<TradeRecord[]>([]);
  const [tradeStats, setTradeStats] = useState<{
    actual: TradeStats;
    manual: TradeStats;
    simulated: TradeStats;
    combinedReal: TradeStats;
  } | null>(null);
  const [alerts, setAlerts] = useState<AlertRecord[]>([]);
  const [toastAlert, setToastAlert] = useState<AlertRecord | null>(null);
  const [researchItems, setResearchItems] = useState<ResearchItem[]>([]);
  const [preferences, setPreferences] = useState<UserPreferences | null>(() =>
    loadStoredPreferences()
  );
  const persistPreferences = useCallback((next: UserPreferences) => {
    const merged = mergePreferences(FALLBACK_PREFERENCES, next);
    setPreferences(merged);
    saveStoredPreferences(merged);
    if (merged.language) {
      setLanguage(normalizeLanguage(merged.language));
    }
  }, []);
  const [analyzing, setAnalyzing] = useState(false);
  const [soundMuted, setSoundMuted] = useState<boolean>(() => soundAlerts.isMuted());
  const [lastAnalyzedAt, setLastAnalyzedAt] = useState<number | null>(null);
  const [analyzeError, setAnalyzeError] = useState<string | null>(null);
  const analyzeAbortRef = useRef<AbortController | null>(null);
  const analyzingMarketRef = useRef<MarketSymbol | null>(null);
  const loadRetryTimerRef = useRef<number | null>(null);
  const isMountedRef = useRef<boolean>(true);
  const signalDedupRef = useRef<SignalDeduplicator>(new SignalDeduplicator(SIGNAL_DEDUP_WINDOW_MS));
  const recentDisplayedAlertsRef = useRef<
    Array<{ id: string; signalId: string; pair: string; type: AlertRecord['type']; title: string; timestamp: number; processedAt: number }>
  >([]);

  const handleToggleSound = () => {
    const nextMuted = !soundMuted;
    setSoundMuted(nextMuted);
    soundAlerts.setMuted(nextMuted);
    if (!nextMuted) {
      soundAlerts.play('BUY_SIGNAL', true);
    }
  };

  const loadAll = useCallback(async () => {
    try {
      const ov = await api.getOverview();
      setOverview(ov);

      const [
        scanRes,
        h4,
        h1,
        m30,
        m15,
        m5,
        sigRes,
        newsRes,
        trRes,
        altRes,
        resRes,
        setRes,
      ] = await Promise.allSettled([
        api.getMarketScanner(),
        api.getCandles('H4'),
        api.getCandles('H1'),
        api.getCandles('M30'),
        api.getCandles('M15'),
        api.getCandles('M5'),
        api.getSignals('XAUUSD'),
        api.getNews(),
        api.getTrades(),
        api.getAlerts(),
        api.getResearch(),
        api.getSettings(),
      ]);

      if (scanRes.status === 'fulfilled') setScanner(scanRes.value);
      setCandlesByTf((prev) => ({
        ...prev,
        H4: h4.status === 'fulfilled' && Array.isArray(h4.value.candles) ? h4.value.candles : prev.H4,
        H1: h1.status === 'fulfilled' && Array.isArray(h1.value.candles) ? h1.value.candles : prev.H1,
        M30: m30.status === 'fulfilled' && Array.isArray(m30.value.candles) ? m30.value.candles : prev.M30,
        M15: m15.status === 'fulfilled' && Array.isArray(m15.value.candles) ? m15.value.candles : prev.M15,
        M5: m5.status === 'fulfilled' && Array.isArray(m5.value.candles) ? m5.value.candles : prev.M5,
      }));
      if (sigRes.status === 'fulfilled') {
        const filtered = dedupeSignalsForDisplay(
          sigRes.value.signals.filter((s) => s.decision === 'BUY' || s.decision === 'SELL'),
          SIGNAL_DEDUP_WINDOW_MS
        );
        for (const s of filtered.slice(0, 20)) {
          signalDedupRef.current.record(s);
        }
        setSignals(filtered);
      }
      if (newsRes.status === 'fulfilled') {
        setEvents(newsRes.value.events);
        setNewsStatus(newsRes.value.status);
      }
      if (trRes.status === 'fulfilled') {
        setTrades(trRes.value.trades);
        setTradeStats(trRes.value.stats);
      }
      if (altRes.status === 'fulfilled') {
        setAlerts(dedupeAlertsForDisplay(altRes.value.alerts, SIGNAL_DEDUP_WINDOW_MS).slice(0, 100));
      }
      if (resRes.status === 'fulfilled') setResearchItems(resRes.value.items);
      if (setRes.status === 'fulfilled') {
        const localSaved = loadStoredPreferences();
        const serverPrefs = setRes.value.preferences;
        const serverDegraded = Boolean(
          (setRes.value as { storageDegraded?: boolean }).storageDegraded
        );
        if (serverDegraded && localSaved) {
          setPreferences(localSaved);
          setLanguage(normalizeLanguage(localSaved.language));
        } else if (serverPrefs) {
          const merged = mergePreferences(FALLBACK_PREFERENCES, serverPrefs);
          persistPreferences(merged);
        }
      }
    } catch (err) {
      console.error('Failed to load initial workspace data:', err);
      if (isMountedRef.current && loadRetryTimerRef.current === null) {
        loadRetryTimerRef.current = window.setTimeout(() => {
          loadRetryTimerRef.current = null;
          if (isMountedRef.current) {
            void loadAll();
          }
        }, 5000);
      }
    }
  }, [persistPreferences]);

  useEffect(() => {
    isMountedRef.current = true;
    void loadAll();
    soundAlerts.bindUnlock();
    return () => {
      isMountedRef.current = false;
      if (loadRetryTimerRef.current !== null) {
        window.clearTimeout(loadRetryTimerRef.current);
        loadRetryTimerRef.current = null;
      }
    };
  }, [loadAll]);

  // Incremental WebSocket updates with exponential backoff retry, heartbeat watchdog & hibernation resync
  useEffect(() => {
    const envWs = (import.meta as unknown as { env?: Record<string, string | undefined> }).env?.VITE_WS_URL;
    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const wsUrl =
      envWs ||
      (window.location.hostname.endsWith('.pages.dev')
        ? 'wss://zodice.zodice.workers.dev/ws'
        : `${proto}//${window.location.host}/ws`);
    let ws: WebSocket | null = null;
    let reconnectTimer: number | null = null;
    let pingTimer: number | null = null;
    let watchdogTimer: number | null = null;
    let retryAttempt = 0;
    let hasConnectedOnce = false;
    let isDisposed = false;
    let lastMessageAt = Date.now();
    let lastSeq = 0;
    let pendingTick: SystemOverviewPayload['tick'] | null = null;
    let pendingOverview: SystemOverviewPayload | null = null;
    let tickFlushTimer: number | null = null;
    let pollTimer: number | null = null;
    let pollInFlight = false;
    let lastTickAt = 0;
    const isCoarseMobile =
      (typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches) ||
      window.innerWidth < 1024;
    const tickIntervalMs = isCoarseMobile ? 500 : 250;

    const flushPending = () => {
      if (tickFlushTimer !== null) {
        clearTimeout(tickFlushTimer);
        tickFlushTimer = null;
      }
      if (pendingOverview) {
        const nextOv = pendingOverview;
        pendingOverview = null;
        pendingTick = null;
        setOverview(nextOv);
        return;
      }
      if (pendingTick) {
        const nextTick = pendingTick;
        pendingTick = null;
        setOverview((prev) => (prev ? { ...prev, tick: nextTick } : prev));
      }
    };

    const scheduleTickFlush = () => {
      if (tickFlushTimer !== null || document.hidden) return;
      tickFlushTimer = window.setTimeout(flushPending, tickIntervalMs);
    };

    const clearTimers = () => {
      if (reconnectTimer !== null) {
        clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
      if (pingTimer !== null) {
        clearInterval(pingTimer);
        pingTimer = null;
      }
      if (watchdogTimer !== null) {
        clearInterval(watchdogTimer);
        watchdogTimer = null;
      }
      if (tickFlushTimer !== null) {
        clearTimeout(tickFlushTimer);
        tickFlushTimer = null;
      }
    };

    const scheduleReconnect = () => {
      if (isDisposed || reconnectTimer !== null) return;
      const delayMs = computeWsReconnectDelayMs(retryAttempt, {
        baseDelayMs: 1_000,
        maxDelayMs: 30_000,
        jitterMs: 500,
      });
      retryAttempt = Math.min(retryAttempt + 1, 6);
      reconnectTimer = window.setTimeout(() => {
        reconnectTimer = null;
        connect();
      }, delayMs);
    };

    const sendJson = (payload: Record<string, unknown>) => {
      if (ws && ws.readyState === WebSocket.OPEN) {
        try {
          ws.send(JSON.stringify(payload));
        } catch {
          // ignore send error; watchdog/onclose will reconnect
        }
      }
    };

    const connect = () => {
      if (isDisposed) return;
      if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) {
        return;
      }
      clearTimers();
      try {
        ws = new WebSocket(wsUrl);
      } catch {
        scheduleReconnect();
        return;
      }

      ws.onopen = () => {
        if (isDisposed) {
          ws?.close(1000, 'client_unmount');
          return;
        }
        retryAttempt = 0;
        lastMessageAt = Date.now();
        if (hasConnectedOnce) {
          // Request fresh D1/DO snapshot after every reconnect
          sendJson({ type: 'sync', ts: Date.now() });
        }
        hasConnectedOnce = true;

        pingTimer = window.setInterval(() => {
          sendJson({ type: 'ping', ts: Date.now() });
        }, 25_000);

        watchdogTimer = window.setInterval(() => {
          if (document.hidden) return;
          if (Date.now() - lastMessageAt > 55_000) {
            try {
              ws?.close(4000, 'heartbeat_timeout');
            } catch {
              // ignore
            }
          }
        }, 15_000);
      };

      ws.onmessage = (evt) => {
        lastMessageAt = Date.now();
        try {
          const msg = JSON.parse(evt.data) as { type: string; payload: unknown; seq?: number };
          if (msg.type === 'pong') return;
          if (typeof msg.seq === 'number') {
            if (lastSeq > 0 && msg.seq > lastSeq + 1) {
              // Sequence gap detected after hibernation/drop — resync full snapshot
              sendJson({ type: 'sync', ts: Date.now() });
            }
            lastSeq = Math.max(lastSeq, msg.seq);
          }
          if (msg.type === 'tick') {
            lastTickAt = Date.now();
            pendingTick = msg.payload as SystemOverviewPayload['tick'];
            if (!document.hidden) {
              scheduleTickFlush();
            }
          } else if (msg.type === 'tv_status') {
            if (document.hidden) return;
            setOverview((prev) =>
              prev
                ? { ...prev, tvStatus: msg.payload as SystemOverviewPayload['tvStatus'] }
                : prev
            );
          } else if (msg.type === 'overview') {
            if (document.hidden) {
              pendingOverview = msg.payload as SystemOverviewPayload;
            } else {
              pendingOverview = null;
              pendingTick = null;
              setOverview(msg.payload as SystemOverviewPayload);
            }
          } else if (msg.type === 'candles') {
            // Live candle update — keep the ZODICE VIEW chart in sync with TradingView
            const { timeframe, candles } = (msg.payload || {}) as { timeframe?: Timeframe; candles?: Candle[] };
            if (timeframe && Array.isArray(candles)) {
              setCandlesByTf((prev) => ({ ...prev, [timeframe]: candles }));
            }
          } else if (msg.type === 'signal_update') {
            const sig = msg.payload as SignalRecord;
            if (sig.decision === 'BUY' || sig.decision === 'SELL') {
              const now = Date.now();
              const dedupCheck = signalDedupRef.current.check(sig, [], {
                now,
                allowStatusTransition: true,
              });
              if (dedupCheck.isDuplicate) {
                return;
              }
              signalDedupRef.current.record(sig, now);

              // Trigger audio + instant alert row + toast notification only for non-duplicate signals
              if (sig.status === 'TP1 HIT' || sig.status === 'TP2 HIT' || sig.status === 'TP3 HIT') {
                soundAlerts.play('TP_HIT');
              } else if (sig.status === 'STOP LOSS HIT') {
                soundAlerts.play('SL_HIT');
              } else if (sig.status === 'CONFIRMED' || sig.status === 'LIVE') {
                soundAlerts.play(sig.decision === 'BUY' ? 'BUY_SIGNAL' : 'SELL_SIGNAL');
              }
              setSignals((prev) =>
                dedupeSignalsForDisplay([sig, ...prev.filter((s) => s.id !== sig.id)], SIGNAL_DEDUP_WINDOW_MS).slice(0, 100)
              );
              setOverview((prev) =>
                prev && prev.latestSignal?.id === sig.id
                  ? { ...prev, latestSignal: sig }
                  : prev
              );
              const alertTs = sig.createdAt || sig.updatedAt || now;
              const instantAlert: AlertRecord = {
                id:
                  sig.status === 'CONFIRMED' || sig.status === 'WATCHING' || sig.status === 'ANALYZING'
                    ? `alt_sig_${sig.id}`
                    : `alt_lc_${sig.id}_${sig.status.replace(/\s+/g, '_')}`,
                type:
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
                            : sig.status === 'EXPIRED' || sig.status === 'CANCELLED'
                              ? 'SIGNAL_INVALIDATED'
                              : sig.decision === 'BUY'
                                ? 'NEW_BUY'
                                : 'NEW_SELL',
                severity:
                  sig.status === 'STOP LOSS HIT'
                    ? 'WARNING'
                    : sig.status === 'EXPIRED' || sig.status === 'CANCELLED'
                      ? 'INFO'
                      : 'SUCCESS',
                title: `ZODICE ${sig.decision} (${sig.status}): ${sig.symbol}`,
                message:
                  sig.explanation ||
                  `Entry ${sig.entryPrice} · SL ${sig.stopLoss} · TP1 ${sig.tp1}`,
                timestamp: alertTs,
                read: false,
                telegramSent: false,
                metadata: {
                  signalId: sig.id,
                  symbol: sig.symbol,
                  signalTimestamp: alertTs,
                  decision: sig.decision,
                  status: sig.status,
                  entryPrice: sig.entryPrice,
                },
              };
              recentDisplayedAlertsRef.current = [
                ...recentDisplayedAlertsRef.current.filter((x) => now - x.processedAt <= SIGNAL_DEDUP_WINDOW_MS),
                {
                  id: instantAlert.id,
                  signalId: sig.id,
                  pair: sig.symbol,
                  type: instantAlert.type,
                  title: instantAlert.title,
                  timestamp: alertTs,
                  processedAt: now,
                },
              ].slice(-200);
              setAlerts((prev) =>
                dedupeAlertsForDisplay([instantAlert, ...prev.filter((x) => x.id !== instantAlert.id)], SIGNAL_DEDUP_WINDOW_MS).slice(0, 100)
              );
              setToastAlert(instantAlert);
            }
          } else if (msg.type === 'alerts') {
            const incoming = Array.isArray(msg.payload) ? (msg.payload as AlertRecord[]) : [];
            setAlerts(dedupeAlertsForDisplay(incoming, SIGNAL_DEDUP_WINDOW_MS).slice(0, 100));
          } else if (msg.type === 'alert') {
            const alt = msg.payload as AlertRecord;
            const now = Date.now();
            const sigId = extractAlertSignalId(alt);
            const pair = extractAlertAssetPair(alt);
            const altTs = typeof alt.metadata?.signalTimestamp === 'number'
              ? alt.metadata.signalTimestamp
              : alt.timestamp || now;
            const recent = recentDisplayedAlertsRef.current.filter(
              (x) => now - x.processedAt <= SIGNAL_DEDUP_WINDOW_MS
            );
            const isDupAlert = recent.some((x) => {
              if (Math.abs(x.timestamp - altTs) > SIGNAL_DEDUP_WINDOW_MS) return false;
              if (x.id === alt.id && x.type === alt.type) return true;
              if (
                sigId &&
                x.signalId === sigId &&
                x.type === alt.type &&
                (!pair || !x.pair || x.pair === pair)
              ) {
                return true;
              }
              if ((alt.type === 'NEW_BUY' || alt.type === 'NEW_SELL') && x.type === alt.type && pair && x.pair === pair) {
                return true;
              }
              if (x.type === alt.type && x.title === alt.title) return true;
              return false;
            });
            recentDisplayedAlertsRef.current = recent;
            if (isDupAlert) {
              return;
            }
            recentDisplayedAlertsRef.current.push({
              id: alt.id,
              signalId: sigId,
              pair,
              type: alt.type,
              title: alt.title,
              timestamp: altTs,
              processedAt: now,
            });
            setAlerts((prev) =>
              dedupeAlertsForDisplay([alt, ...prev.filter((x) => x.id !== alt.id)], SIGNAL_DEDUP_WINDOW_MS).slice(0, 100)
            );
            setToastAlert(alt);
            if (alt.type === 'NEW_BUY' || alt.type === 'NEW_SELL') {
              soundAlerts.play(alt.type === 'NEW_BUY' ? 'BUY_SIGNAL' : 'SELL_SIGNAL');
            } else if (alt.type === 'TP1' || alt.type === 'TP2' || alt.type === 'TP3') {
              soundAlerts.play('TP_HIT');
            } else if (alt.type === 'STOP_LOSS') {
              soundAlerts.play('SL_HIT');
            } else if (alt.type === 'TV_DISCONNECTED' || alt.type === 'STALE_DATA' || alt.type === 'SPREAD_WARNING') {
              soundAlerts.play('FEED_WARNING');
            }
          }
        } catch {
          // Ignore malformed WS frame
        }
      };

      ws.onerror = () => {
        try {
          ws?.close(4001, 'socket_error');
        } catch {
          // ignore
        }
      };

      ws.onclose = () => {
        if (pingTimer !== null) {
          clearInterval(pingTimer);
          pingTimer = null;
        }
        if (watchdogTimer !== null) {
          clearInterval(watchdogTimer);
          watchdogTimer = null;
        }
        ws = null;
        scheduleReconnect();
      };
    };

    const handleResume = () => {
      if (isDisposed || document.visibilityState === 'hidden') return;
      flushPending();
      if (!ws || ws.readyState === WebSocket.CLOSED || ws.readyState === WebSocket.CLOSING) {
        retryAttempt = 0;
        connect();
      } else if (ws.readyState === WebSocket.OPEN) {
        sendJson({ type: 'ping', ts: Date.now() });
        if (Date.now() - lastMessageAt > 30_000) {
          sendJson({ type: 'sync', ts: Date.now() });
        }
      }
    };

    window.addEventListener('online', handleResume);
    document.addEventListener('visibilitychange', handleResume);

    // 1s live price refresh fallback when WebSocket ticks are delayed or disconnected
    pollTimer = window.setInterval(() => {
      if (isDisposed || document.hidden || pollInFlight) return;
      if (Date.now() - lastTickAt < 1200) return;
      pollInFlight = true;
      void api
        .getOverview()
        .then((ov) => {
          if (!isDisposed && !document.hidden) {
            if (ov.tick) lastTickAt = Date.now();
            setOverview(ov);
          }
        })
        .catch(() => {
          // ignore transient poll errors; WS reconnect / next 1s tick will retry
        })
        .finally(() => {
          pollInFlight = false;
        });
    }, 1000);

    connect();
    return () => {
      isDisposed = true;
      if (pollTimer !== null) {
        clearInterval(pollTimer);
        pollTimer = null;
      }
      window.removeEventListener('online', handleResume);
      document.removeEventListener('visibilitychange', handleResume);
      clearTimers();
      if (ws) {
        try {
          ws.close(1000, 'client_unmount');
        } catch {
          // ignore
        }
      }
    };
  }, []);

  useEffect(() => {
    if (!toastAlert) return;
    const t = window.setTimeout(() => setToastAlert(null), 8000);
    return () => clearTimeout(t);
  }, [toastAlert]);

  const handleAnalyzeNow = useCallback(async (overrideMarket?: MarketSymbol) => {
    const targetMarket = overrideMarket ?? activeMarket;
    if (analyzingMarketRef.current === targetMarket) {
      return; // Prevent duplicate clicks for the same market while in-flight
    }
    analyzeAbortRef.current?.abort();
    const controller = new AbortController();
    analyzeAbortRef.current = controller;
    analyzingMarketRef.current = targetMarket;
    setAnalyzing(true);
    setAnalyzeError(null);
    try {
      const res = await api.analyzeNow('XAUUSD', null, controller.signal);
      if (controller.signal.aborted) return;
      setLastAnalyzedAt(res.analyzedAt ?? Date.now());
      const sig = res.signal;
      if (sig && (sig.decision === 'BUY' || sig.decision === 'SELL')) {
        const dedupCheck = signalDedupRef.current.check(sig, [], {
          allowStatusTransition: true,
        });
        if (!dedupCheck.isDuplicate) {
          signalDedupRef.current.record(sig);
          setSignals((prev) =>
            dedupeSignalsForDisplay([sig, ...prev.filter((s) => s.id !== sig.id)], SIGNAL_DEDUP_WINDOW_MS).slice(0, 100)
          );
        }
      }
      if (res.overview) {
        setOverview(res.overview);
      } else {
        const ov = await api.getOverview();
        setOverview(ov);
      }
    } catch (err) {
      if ((err as Error)?.name !== 'AbortError') {
        setAnalyzeError(err instanceof Error ? err.message : 'Live analysis request failed');
      }
    } finally {
      if (analyzeAbortRef.current === controller) {
        analyzingMarketRef.current = null;
        setAnalyzing(false);
      }
    }
  }, [activeMarket]);

  const handleSelectNav = (id: WorkspaceId) => {
    setActiveMarket('XAUUSD');
    setActiveTab(id);
  };

  const unreadAlerts = alerts.filter((a) => !a.read).length;
  const galaxyCfg = preferences?.galaxy ?? DEFAULT_GALAXY_SETTINGS;

  return (
    <div className="relative min-h-screen text-slate-100 flex flex-col lg:flex-row">
      {/* Shared 4-Layer Deep-Space Animated Galaxy Background */}
      <GalaxyBackground settings={galaxyCfg} />

      {/* Desktop Glassmorphism Collapsible Sidebar */}
      <aside
        className={`hidden lg:flex lg:flex-col lg:fixed lg:inset-y-0 z-30 border-r border-white/[0.14] bg-[#0b1022]/90 shadow-[8px_0_24px_rgba(0,0,0,0.42)] transition-[width] duration-150 ease-out ${
          sidebarCollapsed ? 'lg:w-[74px]' : 'lg:w-64'
        }`}
      >
        <div className="flex items-center justify-between gap-2 px-3.5 py-4 border-b border-indigo-400/20">
          <div className="flex items-center gap-2.5 min-w-0">
            <img
              src="/zodice-logo.jpg"
              alt="ZODICE AI"
              className="h-9 w-9 shrink-0 rounded-xl object-cover border border-violet-400/50 shadow-[0_0_16px_rgba(139,92,246,0.35)]"
            />
            {!sidebarCollapsed && (
              <div className="min-w-0">
                <div className="text-sm font-black tracking-wider text-transparent bg-clip-text bg-gradient-to-r from-white via-cyan-100 to-violet-200 truncate">
                  ZODICE AI
                </div>
                <div className="text-[9px] font-mono tracking-wider text-cyan-300/90 truncate">
                  {i18n.appSubtitle}
                </div>
              </div>
            )}
          </div>
          <button
            onClick={() => setSidebarCollapsed((v) => !v)}
            title={sidebarCollapsed ? 'Expand Sidebar' : 'Collapse Sidebar'}
            className="rounded-lg border border-indigo-400/20 bg-terminal/60 p-1 text-slate-400 hover:text-cyan-300 hover:border-cyan-400/40 transition"
          >
            {sidebarCollapsed ? <ChevronRight className="h-3.5 w-3.5" /> : <ChevronLeft className="h-3.5 w-3.5" />}
          </button>
        </div>

        <nav className="flex-1 overflow-y-auto p-2.5 space-y-1">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const active = activeTab === item.id;
            return (
              <button
                key={item.id}
                title={tNav(language, item.id, item.label)}
                onClick={() => handleSelectNav(item.id)}
                className={`group relative w-full flex items-center ${
                  sidebarCollapsed ? 'justify-center px-2' : 'justify-between px-3'
                } rounded-xl py-2 text-xs font-semibold transition-[background-color,color,border-color,transform,box-shadow] duration-150 ease-out active:scale-[0.98] ${
                  active
                    ? 'bg-gradient-to-r from-violet-500/25 via-indigo-500/15 to-cyan-500/10 text-cyan-200 border border-cyan-400/40 shadow-[0_0_18px_rgba(34,211,238,0.16)]'
                    : 'text-slate-400 border border-transparent hover:bg-indigo-950/45 hover:text-slate-100 hover:border-indigo-400/20 hover:translate-x-0.5'
                }`}
              >
                <span className="flex items-center gap-2.5 min-w-0">
                  <Icon
                    className={`h-4 w-4 shrink-0 transition-colors duration-150 ${
                      active ? 'text-cyan-300' : 'text-slate-500 group-hover:text-violet-300'
                    }`}
                  />
                  {!sidebarCollapsed && (
                    <span className="truncate">{tNav(language, item.id, item.label)}</span>
                  )}
                </span>
                {item.id === 'alerts' && unreadAlerts > 0 && (
                  <span className="rounded-full bg-bear px-1.5 py-0.5 text-[10px] font-bold text-white shadow">
                    {unreadAlerts}
                  </span>
                )}
              </button>
            );
          })}
        </nav>

        <div className="border-t border-white/[0.12] p-3 text-[10px] font-mono text-slate-300 space-y-1.5 bg-[#070b18]/50">
          {!sidebarCollapsed ? (
            <>
              <div className="flex items-center justify-between">
                <span>TRADINGVIEW</span>
                <span
                  className={`inline-flex items-center gap-1.5 font-semibold ${
                    overview?.tvStatus.state === 'CONNECTED' ? 'text-bull-bright' : 'text-yellow-400'
                  }`}
                >
                  <span
                    className={`h-1.5 w-1.5 rounded-full ${
                      overview?.tvStatus.state === 'CONNECTED'
                        ? 'bg-bull-bright zodice-live-dot'
                        : 'bg-yellow-400'
                    }`}
                  />
                  {overview?.tvStatus.feedStatus || 'CONNECTING'}
                </span>
              </div>
              <div className="flex items-center justify-between">
                <span>DEVELOPER</span>
                <span className="text-cyan-300 font-semibold">{i18n.apiKeysZero}</span>
              </div>
            </>
          ) : (
            <div className="flex justify-center" title={`TradingView: ${overview?.tvStatus.feedStatus || 'CONNECTING'}`}>
              <span
                className={`h-2 w-2 rounded-full ${
                  overview?.tvStatus.state === 'CONNECTED' ? 'bg-bull-bright zodice-live-dot' : 'bg-yellow-400'
                }`}
              />
            </div>
          )}
        </div>
      </aside>

      {/* Mobile Top Bar (compact <=56px sticky header, 48x48px touch targets) */}
      <header className="sticky top-0 z-30 flex min-h-[56px] items-center justify-between gap-2 border-b border-white/[0.14] bg-[#0b1022]/95 shadow-[0_6px_18px_rgba(0,0,0,0.4)] px-3 py-1 zodice-safe-top lg:hidden">
        <button
          type="button"
          onClick={() => handleSelectNav('overview')}
          className="flex min-h-[48px] items-center gap-2 text-left min-w-0"
        >
          <img
            src="/zodice-logo.jpg"
            alt="ZODICE AI"
            className="h-8 w-8 shrink-0 rounded-lg object-cover border border-cyan-400/40"
          />
          <div className="min-w-0 leading-tight">
            <div className="text-sm font-bold tracking-tight text-white truncate">ZODICE AI</div>
            <div className="font-mono text-[11px] font-semibold tabular-nums text-cyan-300 truncate">
              XAU {overview?.tick ? `$${overview.tick.last.toFixed(2)}` : '--.--'}
            </div>
          </div>
        </button>
        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            onClick={() => handleSelectNav('alerts')}
            className={`relative zodice-btn-ghost zodice-touch-target rounded-xl p-0 ${activeTab === 'alerts' ? 'border-cyan-400/50 bg-cyan-400/15' : ''}`}
            aria-label="Open Alerts"
            title="Alerts"
          >
            <Bell className={`h-5 w-5 ${activeTab === 'alerts' ? 'text-cyan-200' : 'text-gold'}`} />
            {unreadAlerts > 0 && (
              <span className="absolute right-2 top-2 h-2.5 w-2.5 rounded-full bg-bear ring-2 ring-[#0d1326]" />
            )}
          </button>
          <button
            type="button"
            onClick={handleToggleSound}
            className="zodice-btn-ghost zodice-touch-target rounded-xl p-0"
            aria-label={soundMuted ? 'Enable acoustic alerts' : 'Mute acoustic alerts'}
            title={soundMuted ? 'Enable acoustic alerts' : 'Mute acoustic alerts'}
          >
            {soundMuted ? <VolumeX className="h-5 w-5 text-slate-400" /> : <Volume2 className="h-5 w-5 text-cyan-300" />}
          </button>
          <button
            type="button"
            onClick={() => setMobileMenuOpen((v) => !v)}
            className="zodice-btn-ghost zodice-touch-target rounded-xl p-0"
            aria-label="Toggle Navigation Menu"
            aria-expanded={mobileMenuOpen}
          >
            {mobileMenuOpen ? <X className="h-5 w-5" /> : <Menu className="h-5 w-5" />}
          </button>
        </div>
      </header>

      {/* Collapsible Mobile Navigation Drawer (Grouped Accordions · 48x48px Touch Targets) */}
      {mobileMenuOpen && (
        <div
          className="fixed inset-0 z-50 flex lg:hidden"
          role="dialog"
          aria-modal="true"
          aria-label="Navigation Menu"
        >
          <div
            className="fixed inset-0 bg-black/75"
            onClick={() => setMobileMenuOpen(false)}
          />
          <aside className="relative ml-auto flex h-full w-full max-w-[340px] flex-col border-l border-white/[0.14] bg-[#0b1022]/95 shadow-2xl zodice-drawer-enter">
            <div className="flex min-h-[56px] items-center justify-between gap-2 border-b border-white/[0.1] px-4 py-2 zodice-safe-top">
              <div className="min-w-0">
                <div className="text-sm font-bold tracking-tight text-white truncate">Menu</div>
                <div className="text-[11px] font-mono text-slate-400 truncate">
                  {overview?.tvStatus.feedStatus || 'CONNECTING'} · 4H → 5M
                </div>
              </div>
              <button
                type="button"
                onClick={() => setMobileMenuOpen(false)}
                className="zodice-btn-ghost zodice-touch-target rounded-xl p-0"
                aria-label="Close Menu"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto overscroll-y-contain px-3 py-3 space-y-2">
              {/* Quick Language Switch (48px targets) */}
              <div className="grid grid-cols-2 gap-1.5 rounded-xl border border-white/[0.08] bg-white/[0.03] p-1">
                {(['en', 'km'] as AppLanguage[]).map((lang) => (
                  <button
                    key={lang}
                    type="button"
                    onClick={() => handleSetLanguage(lang)}
                    className={`min-h-[48px] rounded-lg text-xs font-semibold transition-colors ${
                      language === lang
                        ? 'bg-cyan-400/20 text-cyan-100 border border-cyan-300/35'
                        : 'text-slate-400 border border-transparent hover:text-white'
                    }`}
                  >
                    {lang === 'en' ? 'English' : 'ភាសាខ្មែរ'}
                  </button>
                ))}
              </div>

              {/* Collapsible Accordion Groups */}
              {MOBILE_NAV_GROUPS.map((group) => {
                const isOpen = Boolean(openMobileGroups[group.id]);
                const hasActiveChild = group.items.some((i) => i.id === activeTab);
                return (
                  <section
                    key={group.id}
                    className="rounded-xl border border-white/[0.08] bg-white/[0.025] overflow-hidden"
                  >
                    <button
                      type="button"
                      onClick={() => toggleMobileGroup(group.id)}
                      aria-expanded={isOpen}
                      className={`flex min-h-[48px] w-full items-center justify-between gap-2 px-3.5 text-left text-xs font-semibold transition-colors ${
                        hasActiveChild ? 'text-cyan-200' : 'text-slate-200'
                      }`}
                    >
                      <span className="truncate">{group.label}</span>
                      <ChevronDown
                        className={`h-4 w-4 shrink-0 text-slate-400 transition-transform duration-150 ${
                          isOpen ? 'rotate-180 text-cyan-300' : ''
                        }`}
                      />
                    </button>
                    {isOpen && (
                      <div className="border-t border-white/[0.06] divide-y divide-white/[0.04]">
                        {group.items.map((item) => {
                          const Icon = item.icon;
                          const isActive = activeTab === item.id;
                          return (
                            <button
                              key={item.id}
                              type="button"
                              onClick={() => {
                                handleSelectNav(item.id);
                                setMobileMenuOpen(false);
                              }}
                              className={`flex min-h-[48px] w-full items-center justify-between gap-3 px-4 text-left text-sm font-medium transition-colors ${
                                isActive
                                  ? 'bg-cyan-400/15 text-cyan-100'
                                  : 'text-slate-300 hover:bg-white/[0.04] hover:text-white'
                              }`}
                            >
                              <span className="flex items-center gap-3 min-w-0">
                                <Icon className={`h-4 w-4 shrink-0 ${isActive ? 'text-cyan-300' : 'text-slate-400'}`} />
                                <span className="truncate">{tNav(language, item.id, item.label)}</span>
                              </span>
                              {item.id === 'alerts' && unreadAlerts > 0 && (
                                <span className="rounded-full bg-bear px-2 py-0.5 text-[11px] font-bold text-white">
                                  {unreadAlerts}
                                </span>
                              )}
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </section>
                );
              })}
            </div>
            <div className="zodice-safe-bottom border-t border-white/[0.08] px-4 py-2 text-[11px] font-mono text-slate-400 flex items-center justify-between gap-2">
              <span>News Risk: <strong className="text-slate-200">{overview?.newsRisk || 'UNKNOWN'}</strong></span>
              <span>DEVELOPER: <strong className="text-cyan-300">{i18n.apiKeysZero}</strong></span>
            </div>
          </aside>
        </div>
      )}

      {/* Main Content */}
      <main
        className={`relative z-10 flex-1 min-w-0 max-w-full pb-[calc(var(--mobile-nav-h)+var(--safe-bottom)+1rem)] lg:pb-8 transition-[padding] duration-200 ease-out ${
          sidebarCollapsed ? 'lg:pl-[74px]' : 'lg:pl-64'
        }`}
      >
        {/* Desktop Frosted Glass Header */}
        <div className="hidden lg:flex sticky top-0 z-20 items-center justify-between border-b border-white/[0.14] bg-[#0b1022]/90 px-6 py-3 text-xs shadow-[0_6px_18px_rgba(0,0,0,0.34)]">
          <div className="flex items-center gap-4">
            <span className="font-bold text-white tracking-tight whitespace-nowrap">
              {tNav(language, activeTab, NAV_ITEMS.find((n) => n.id === activeTab)?.label || 'Overview')}
            </span>
            <span className="text-slate-600" aria-hidden="true">·</span>
            <span className="font-mono text-slate-300 whitespace-nowrap tabular-nums">
              XAUUSD{' '}
              <strong className="text-cyan-300">
                {overview?.tick ? `$${overview.tick.last.toFixed(2)}` : '--.--'}
              </strong>
            </span>
            <span className="text-slate-600" aria-hidden="true">·</span>
            <span className="text-slate-400 whitespace-nowrap">4H → 1H → 30M → 15M → 5M</span>
          </div>
          <div className="flex items-center gap-3 font-mono text-[11px]">
            <button
              type="button"
              onClick={() => handleSelectNav('alerts')}
              title="Open Alerts"
              className={`zodice-btn-ghost px-2.5 py-1 text-[11px] ${activeTab === 'alerts' ? 'border-cyan-400/50 bg-cyan-400/15 text-cyan-100' : 'text-gold border-gold/30'}`}
            >
              <Bell className="h-3.5 w-3.5" />
              <span>{tNav(language, 'alerts', 'Alerts')}</span>
              {unreadAlerts > 0 && (
                <span className="rounded-full bg-bear px-1.5 py-0.2 text-[10px] font-bold text-white leading-tight">
                  {unreadAlerts}
                </span>
              )}
            </button>
            <button
              type="button"
              onClick={handleToggleSound}
              title={soundMuted ? 'Enable acoustic alerts' : 'Mute acoustic alerts'}
              className={`zodice-btn-ghost px-2.5 py-1 text-[11px] ${soundMuted ? 'text-slate-400' : 'text-cyan-300 border-cyan-400/30'}`}
            >
              {soundMuted ? <VolumeX className="h-3.5 w-3.5" /> : <Volume2 className="h-3.5 w-3.5" />}
              {soundMuted ? 'Sound Off' : 'Sound On'}
            </button>
            <div className="flex items-center rounded-lg border border-white/[0.1] bg-white/[0.04] p-0.5 text-[10px]">
              {(['en', 'km'] as AppLanguage[]).map((lang) => (
                <button
                  key={lang}
                  onClick={() => handleSetLanguage(lang)}
                  className={`rounded-md px-2 py-0.5 font-semibold transition-colors ${
                    language === lang ? 'bg-cyan-400/20 text-cyan-200' : 'text-slate-400 hover:text-white'
                  }`}
                >
                  {lang === 'en' ? 'EN' : 'ខ្មែរ'}
                </button>
              ))}
            </div>
            <span className="flex items-center gap-1.5 text-slate-400 whitespace-nowrap">
              <Activity className="h-3.5 w-3.5 text-sky-300" />
              {i18n.newsRiskLabel}:{' '}
              <strong
                className={
                  overview?.newsRisk === 'EXTREME' || overview?.newsRisk === 'HIGH'
                    ? 'text-bear-bright'
                    : overview?.newsRisk === 'UNKNOWN' || !overview?.newsRisk
                      ? 'text-slate-400'
                      : 'text-bull-bright'
                }
              >
                {overview?.newsRisk || 'UNKNOWN'}
              </strong>
            </span>
            <span className="flex items-center gap-1.5 text-slate-300 whitespace-nowrap">
              <Radio
                className={`h-3.5 w-3.5 ${
                  overview?.tvStatus.feedStatus === 'LIVE' ? 'text-bull-bright' : 'text-amber-300'
                }`}
              />
              {overview?.tvStatus.feedStatus || 'CONNECTING'}
            </span>
          </div>
        </div>

        {/* Live Alert Toast */}
        {toastAlert && (() => {
          const toastTheme = getAlertTheme(toastAlert.type, toastAlert.severity);
          return (
            <div
              onClick={() => {
                setActiveTab('alerts');
                setToastAlert(null);
              }}
              role="status"
              className={`fixed inset-x-3 sm:inset-x-auto sm:right-4 top-[calc(3.75rem+var(--safe-top))] z-50 sm:max-w-sm cursor-pointer zodice-modal-enter zodice-card border p-3.5 shadow-[0_12px_36px_rgba(0,0,0,0.65)] ${toastTheme.toastClass}`}
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                  <span className={`shrink-0 rounded px-1.5 py-0.5 text-[10px] font-bold ${toastTheme.badgeClass}`}>
                    {toastAlert.type}
                  </span>
                  <span className={`text-xs font-bold truncate ${toastTheme.toastTitleClass}`}>
                    {toastAlert.title}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    setToastAlert(null);
                  }}
                  aria-label="Dismiss Alert"
                  className="zodice-touch-target lg:min-h-[28px] lg:min-w-[28px] -mr-2 rounded-lg text-slate-400 hover:text-white text-sm"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
              <p className="mt-0.5 text-[11px] text-slate-200 line-clamp-2">{toastAlert.message}</p>
            </div>
          );
        })()}

        <div className="zodice-shell-pad max-w-[1600px] mx-auto w-full min-w-0">
          {!overview ? (
            <GalaxyLoader message={i18n.connectingEngine} />
          ) : (
            <LanguageProvider language={language} setLanguage={handleSetLanguage}>
              <div key={activeTab} className="zodice-page-enter">
                <Suspense fallback={<GalaxyLoader compact message={i18n.loadingWorkspace} />}>
                {/* Sub-tabs for consolidated Market Analysis */}
                {(activeTab === 'mtf-analysis' || activeTab === 'chart-analyzer' || activeTab === 'smc-analysis' || activeTab === 'desk-chart' || activeTab === 'indicators' || activeTab === 'ai-workspace') && (
                  <div className="zodice-scroll-strip mb-3 border-b border-white/[0.1] pb-2.5">
                    {([
                      ['mtf-analysis', 'SMC Chart & Top-Down'],
                      ['chart-analyzer', 'Full Chart Analyzer'],
                      ['indicators', 'Structure & Indicators'],
                      ['ai-workspace', 'AI Reasoning'],
                    ] as [WorkspaceId, string][]).map(([id, label]) => (
                      <button
                        key={id}
                        type="button"
                        onClick={() => setActiveTab(id)}
                        className={`zodice-btn min-h-[48px] lg:min-h-[36px] rounded-xl px-4 lg:px-3 py-1.5 text-xs font-semibold ${
                          activeTab === id
                            ? 'bg-cyan-400/20 text-cyan-100 border border-cyan-300/40'
                            : 'bg-white/[0.04] text-slate-300 border border-white/[0.06] hover:text-white'
                        }`}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                )}

                {/* Sub-tabs for consolidated News & Macro */}
                {(activeTab === 'news-signals' || activeTab === 'macro-radar' || activeTab === 'market-sessions' || activeTab === 'market-scanner') && (
                  <div className="zodice-scroll-strip mb-3 border-b border-white/[0.1] pb-2.5">
                    {([
                      ['news-signals', 'News Radar & Calendar'],
                      ['macro-radar', 'Macro Intelligence'],
                      ['market-sessions', 'Sessions'],
                      ['market-scanner', 'Market Intelligence'],
                    ] as [WorkspaceId, string][]).map(([id, label]) => (
                      <button
                        key={id}
                        type="button"
                        onClick={() => setActiveTab(id)}
                        className={`zodice-btn min-h-[48px] lg:min-h-[36px] rounded-xl px-4 lg:px-3 py-1.5 text-xs font-semibold ${
                          activeTab === id
                            ? 'bg-cyan-400/20 text-cyan-100 border border-cyan-300/40'
                            : 'bg-white/[0.04] text-slate-300 border border-white/[0.06] hover:text-white'
                        }`}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                )}

                {/* Sub-tabs for consolidated Performance & History */}
                {(activeTab === 'my-trades' || activeTab === 'daily-report' || activeTab === 'weekly-report' || activeTab === 'performance-tracker') && (
                  <div className="zodice-scroll-strip mb-3 border-b border-white/[0.1] pb-2.5">
                    {([
                      ['my-trades', 'Trading History'],
                      ['daily-report', 'Daily Performance'],
                      ['weekly-report', '7-Day Performance'],
                      ['performance-tracker', 'Strategy Performance'],
                    ] as [WorkspaceId, string][]).map(([id, label]) => (
                      <button
                        key={id}
                        type="button"
                        onClick={() => setActiveTab(id)}
                        className={`zodice-btn min-h-[48px] lg:min-h-[36px] rounded-xl px-4 lg:px-3 py-1.5 text-xs font-semibold ${
                          activeTab === id
                            ? 'bg-cyan-400/20 text-cyan-100 border border-cyan-300/40'
                            : 'bg-white/[0.04] text-slate-300 border border-white/[0.06] hover:text-white'
                        }`}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                )}

                {/* Sub-tabs for consolidated System Diagnostics */}
                {(activeTab === 'api-management' || activeTab === 'terminal') && (
                  <div className="zodice-scroll-strip mb-3 border-b border-white/[0.1] pb-2.5">
                    {([
                      ['api-management', 'API & Validation Status'],
                      ['terminal', 'Feed & WebSocket Terminal'],
                    ] as [WorkspaceId, string][]).map(([id, label]) => (
                      <button
                        key={id}
                        type="button"
                        onClick={() => setActiveTab(id)}
                        className={`zodice-btn min-h-[48px] lg:min-h-[36px] rounded-xl px-4 lg:px-3 py-1.5 text-xs font-semibold ${
                          activeTab === id
                            ? 'bg-cyan-400/20 text-cyan-100 border border-cyan-300/40'
                            : 'bg-white/[0.04] text-slate-300 border border-white/[0.06] hover:text-white'
                        }`}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                )}
                {(activeTab === 'overview' || activeTab === 'xauusd-intelligence') && (
                  <OverviewWorkspace
                    overview={overview}
                    signals={signals}
                    onNavigate={setActiveTab}
                    onAnalyzeNow={handleAnalyzeNow}
                    analyzing={analyzing}
                  />
                )}
                {activeTab === 'market-scanner' && (
                  <MarketScannerWorkspace
                    scanner={scanner}
                    activeMarket="XAUUSD"
                    onSelectMarket={() => {
                      setActiveMarket('XAUUSD');
                      setActiveTab('xauusd-intelligence');
                    }}
                  />
                )}
                {(activeTab === 'risk-management' ||
                  activeTab === 'performance-tracker' ||
                  activeTab === 'backtesting') && (
                  <PerformanceRiskWorkspace
                    activeMarket="XAUUSD"
                    signalPerf={overview.signalPerformance}
                    tradeStats={tradeStats}
                    livePrice={overview.tick?.bid ?? null}
                  />
                )}
                {(activeTab === 'daily-report' ||
                  activeTab === 'weekly-report' ||
                  activeTab === 'ai-learning' ||
                  activeTab === 'signal-review') && (
                  <ReportsReviewWorkspace
                    initialMode={
                      activeTab === 'daily-report'
                        ? 'daily'
                        : activeTab === 'weekly-report'
                          ? 'weekly'
                          : 'review'
                    }
                    timezone={preferences?.timezone ?? 'GMT+7'}
                  />
                )}
                {activeTab === 'strategy-center' && (
                  <StrategyCenterWorkspace activeMarket={activeMarket} />
                )}
                {activeTab === 'terminal' && (
                  <TerminalWorkspace
                    overview={overview}
                    candlesByTf={candlesByTf}
                    preferences={preferences ?? FALLBACK_PREFERENCES}
                    onPreferencesUpdated={persistPreferences}
                  />
                )}
                {(activeTab === 'chart-analyzer' || activeTab === 'smc-analysis') && (
                  <ChartAnalyzerWorkspace
                    overview={overview}
                    candlesByTf={candlesByTf}
                    timezone={resolveTvTimezone(preferences ?? FALLBACK_PREFERENCES)}
                    preferences={preferences ?? FALLBACK_PREFERENCES}
                    onPreferencesUpdated={persistPreferences}
                  />
                )}
                {(activeTab === 'desk-chart' || activeTab === 'mtf-analysis') && (
                  <ChartAnalyzerWorkspace
                    overview={overview}
                    candlesByTf={candlesByTf}
                    deskMode
                    timezone={resolveTvTimezone(preferences ?? FALLBACK_PREFERENCES)}
                    preferences={preferences ?? FALLBACK_PREFERENCES}
                    onPreferencesUpdated={persistPreferences}
                  />
                )}
                {activeTab === 'indicators' && (
                  <IndicatorsWorkspace
                    overview={overview}
                    config={(preferences ?? FALLBACK_PREFERENCES).indicators}
                    onConfigSaved={(cfg) =>
                      persistPreferences(
                        mergePreferences(preferences ?? FALLBACK_PREFERENCES, { indicators: cfg })
                      )
                    }
                  />
                )}
                {activeTab === 'live-signals' && (
                  <SignalsWorkspace
                    overview={overview}
                    signals={signals}
                    onAnalyzeNow={() => void handleAnalyzeNow('XAUUSD')}
                    analyzing={analyzing}
                    lastAnalyzedAt={lastAnalyzedAt}
                    analyzeError={analyzeError}
                    onLedgerCleared={(ov) => {
                      signalDedupRef.current.reset();
                      recentDisplayedAlertsRef.current = [];
                      setSignals([]);
                      setTrades([]);
                      setAlerts([]);
                      setOverview(ov);
                    }}
                  />
                )}
                {activeTab === 'ai-workspace' && (
                  <SignalsWorkspace
                    overview={overview}
                    signals={signals}
                    onAnalyzeNow={() => void handleAnalyzeNow('XAUUSD')}
                    analyzing={analyzing}
                    lastAnalyzedAt={lastAnalyzedAt}
                    analyzeError={analyzeError}
                    aiWorkspaceMode
                    onLedgerCleared={(ov) => {
                      signalDedupRef.current.reset();
                      recentDisplayedAlertsRef.current = [];
                      setSignals([]);
                      setTrades([]);
                      setAlerts([]);
                      setOverview(ov);
                    }}
                  />
                )}
                {activeTab === 'news-signals' && (
                  <NewsWorkspace
                    events={events}
                    status={newsStatus}
                    newsRisk={overview.newsRisk}
                    newsSignals={overview.newsSignals}
                    onRefresh={loadAll}
                  />
                )}
                {activeTab === 'my-trades' &&
                  (tradeStats ? (
                    <TradesWorkspace trades={trades} stats={tradeStats} onReload={loadAll} />
                  ) : (
                    <GalaxyLoader compact message="Loading trading history..." />
                  ))}
                {activeTab === 'alerts' && (
                  <AlertsWorkspace
                    alerts={alerts}
                    onReload={() => {
                      void api.getAlerts().then((r) => {
                        if (Array.isArray(r.alerts)) {
                          setAlerts(dedupeAlertsForDisplay(r.alerts, SIGNAL_DEDUP_WINDOW_MS).slice(0, 100));
                        }
                      }).catch(() => {});
                    }}
                    onAlertCreated={(alert) =>
                      setAlerts((prev) =>
                        dedupeAlertsForDisplay([alert, ...prev.filter((x) => x.id !== alert.id)], SIGNAL_DEDUP_WINDOW_MS).slice(0, 100)
                      )
                    }
                    soundMuted={soundMuted}
                    onToggleSound={handleToggleSound}
                  />
                )}
                {activeTab === 'macro-radar' && <MacroRadarWorkspace macro={overview.macro} />}
                {activeTab === 'market-sessions' && (
                  <MarketSessionsWorkspace sessions={overview.sessions} />
                )}
                {activeTab === 'research-center' && (
                  <ResearchCenterWorkspace items={researchItems} onReload={loadAll} />
                )}
                {activeTab === 'api-management' && <ApiManagementWorkspace />}
                {activeTab === 'settings' && (
                  <SettingsWorkspace
                    preferences={preferences ?? FALLBACK_PREFERENCES}
                    onSaved={persistPreferences}
                  />
                )}
                </Suspense>
              </div>
            </LanguageProvider>
          )}
        </div>
      </main>

      {/* Mobile Bottom Navigation (5-Tab Thumb-Zone Grid · 48x48px min hit targets) */}
      <nav
        aria-label="Primary Mobile Navigation"
        className="fixed bottom-0 inset-x-0 z-30 grid grid-cols-5 items-stretch border-t border-white/[0.14] bg-[#0b1022]/95 shadow-[0_-6px_20px_rgba(0,0,0,0.45)] zodice-safe-bottom lg:hidden"
      >
        {(
          [
            ['overview', 'Home', LayoutDashboard],
            ['chart-analyzer', 'Chart', ChartIcon],
            ['live-signals', 'Signals', Zap],
            ['my-trades', 'Trades', BookOpen],
          ] as [WorkspaceId, string, React.FC<{ className?: string }>][]
        ).map(([id, label, Icon]) => {
          const active = activeTab === id;
          return (
            <button
              key={id}
              type="button"
              onClick={() => setActiveTab(id)}
              className={`flex min-h-[52px] min-w-[48px] flex-col items-center justify-center gap-0.5 px-1 text-[10px] font-semibold tracking-tight transition-[color,transform] duration-150 active:scale-95 ${
                active ? 'text-cyan-300' : 'text-slate-400'
              }`}
            >
              <Icon className="h-5 w-5" />
              <span className="truncate max-w-full">{label}</span>
            </button>
          );
        })}
        <button
          type="button"
          onClick={() => setMobileMenuOpen((v) => !v)}
          className={`flex min-h-[52px] min-w-[48px] flex-col items-center justify-center gap-0.5 px-1 text-[10px] font-semibold tracking-tight transition-[color,transform] duration-150 active:scale-95 ${
            mobileMenuOpen ? 'text-cyan-300' : 'text-slate-400'
          }`}
          aria-expanded={mobileMenuOpen}
        >
          <Menu className="h-5 w-5" />
          <span>Menu</span>
        </button>
      </nav>
    </div>
  );
}
