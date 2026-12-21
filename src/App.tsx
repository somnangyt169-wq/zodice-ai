import React, { Suspense, lazy, useCallback, useEffect, useRef, useState } from 'react';
import {
  Activity,
  BarChart3,
  Bell,
  Bitcoin,
  BookOpen,
  Bot,
  Calendar,
  CalendarDays,
  CandlestickChart as ChartIcon,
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
import { api } from './services/api';
import { soundAlerts } from './services/soundAlerts';
import { tNav, TRANSLATIONS, normalizeLanguage } from './i18n/translations';
import { LanguageProvider } from './i18n/LanguageContext';
import { OverviewWorkspace } from './components/workspaces/OverviewWorkspace';
import { GalaxyBackground, DEFAULT_GALAXY_SETTINGS } from './components/galaxy/GalaxyBackground';
import { GalaxyLoader } from './components/galaxy/GalaxyLoader';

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
    setPreferences((prev) => (prev ? { ...prev, language: normalized } : prev));
    void api.saveSettings({ language: normalized }).catch(() => {
      // keep local language active even if offline
    });
  };
  const i18n = TRANSLATIONS[language];
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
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
  const [preferences, setPreferences] = useState<UserPreferences | null>(null);
  const [analyzing, setAnalyzing] = useState(false);
  const [soundMuted, setSoundMuted] = useState<boolean>(() => soundAlerts.isMuted());
  const [lastAnalyzedAt, setLastAnalyzedAt] = useState<number | null>(null);
  const [analyzeError, setAnalyzeError] = useState<string | null>(null);
  const analyzeAbortRef = useRef<AbortController | null>(null);
  const analyzingMarketRef = useRef<MarketSymbol | null>(null);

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
      setCandlesByTf({
        D1: [],
        H4: h4.status === 'fulfilled' ? h4.value.candles : [],
        H1: h1.status === 'fulfilled' ? h1.value.candles : [],
        M30: m30.status === 'fulfilled' ? m30.value.candles : [],
        M15: m15.status === 'fulfilled' ? m15.value.candles : [],
        M5: m5.status === 'fulfilled' ? m5.value.candles : [],
        M1: [],
      });
      if (sigRes.status === 'fulfilled') {
        setSignals(sigRes.value.signals.filter((s) => s.decision === 'BUY' || s.decision === 'SELL'));
      }
      if (newsRes.status === 'fulfilled') {
        setEvents(newsRes.value.events);
        setNewsStatus(newsRes.value.status);
      }
      if (trRes.status === 'fulfilled') {
        setTrades(trRes.value.trades);
        setTradeStats(trRes.value.stats);
      }
      if (altRes.status === 'fulfilled') setAlerts(altRes.value.alerts);
      if (resRes.status === 'fulfilled') setResearchItems(resRes.value.items);
      if (setRes.status === 'fulfilled') {
        setPreferences(setRes.value.preferences);
        if (setRes.value.preferences?.language) {
          const dbLang = normalizeLanguage(setRes.value.preferences.language);
          setLanguage(dbLang);
          if (typeof window !== 'undefined') window.localStorage.setItem('zodice_lang', dbLang);
        }
      }
    } catch (err) {
      console.error('Failed to load initial workspace data:', err);
      window.setTimeout(() => void loadAll(), 5000);
    }
  }, []);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  // Incremental WebSocket updates (never refreshes the whole dashboard)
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

    const connect = () => {
      ws = new WebSocket(wsUrl);
      ws.onmessage = (evt) => {
        try {
          const msg = JSON.parse(evt.data) as { type: string; payload: unknown };
          if (msg.type === 'tick') {
            setOverview((prev) =>
              prev ? { ...prev, tick: msg.payload as SystemOverviewPayload['tick'] } : prev
            );
          } else if (msg.type === 'tv_status') {
            setOverview((prev) =>
              prev
                ? { ...prev, tvStatus: msg.payload as SystemOverviewPayload['tvStatus'] }
                : prev
            );
          } else if (msg.type === 'overview') {
            setOverview(msg.payload as SystemOverviewPayload);
          } else if (msg.type === 'candles') {
            // Live candle update — keep the ZODICE SMC chart in sync with TradingView
            const { timeframe, candles } = msg.payload as { timeframe: Timeframe; candles: Candle[] };
            setCandlesByTf((prev) => ({ ...prev, [timeframe]: candles }));
          } else if (msg.type === 'signal_update') {
            const sig = msg.payload as SignalRecord;
            if (sig.decision === 'BUY' || sig.decision === 'SELL') {
              setSignals((prev) => [sig, ...prev.filter((s) => s.id !== sig.id)].slice(0, 100));
              if (sig.status === 'TP1 HIT' || sig.status === 'TP2 HIT' || sig.status === 'TP3 HIT') {
                soundAlerts.play('TP_HIT');
              } else if (sig.status === 'STOP LOSS HIT') {
                soundAlerts.play('SL_HIT');
              } else if (sig.decision === 'BUY') {
                soundAlerts.play('BUY_SIGNAL');
              } else {
                soundAlerts.play('SELL_SIGNAL');
              }
            }
          } else if (msg.type === 'alert') {
            const alt = msg.payload as AlertRecord;
            setAlerts((prev) => [alt, ...prev.filter((x) => x.id !== alt.id)].slice(0, 100));
            setToastAlert(alt);
            if (alt.type === 'TV_DISCONNECTED' || alt.type === 'STALE_DATA' || alt.type === 'SPREAD_WARNING') {
              soundAlerts.play('FEED_WARNING');
            }
          }
        } catch {
          // Ignore malformed WS frame
        }
      };
      ws.onclose = () => {
        reconnectTimer = window.setTimeout(connect, 3000);
      };
    };

    connect();
    return () => {
      if (reconnectTimer) clearTimeout(reconnectTimer);
      ws?.close();
    };
  }, []);

  useEffect(() => {
    if (!toastAlert) return;
    const t = window.setTimeout(() => setToastAlert(null), 4500);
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
      if (res.signal.decision === 'BUY' || res.signal.decision === 'SELL') {
        setSignals((prev) => [res.signal, ...prev.filter((s) => s.id !== res.signal.id)]);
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
        className={`hidden lg:flex lg:flex-col lg:fixed lg:inset-y-0 z-30 border-r border-indigo-400/20 bg-[#060919]/80 backdrop-blur-md transition-[width] duration-200 ease-out ${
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

        <div className="border-t border-indigo-400/20 p-3 text-[10px] font-mono text-slate-400 space-y-1.5 bg-[#040714]/70">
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
                <span>API KEYS</span>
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

      {/* Mobile Top Bar */}
      <header className="sticky top-0 z-30 flex items-center justify-between border-b border-indigo-400/20 bg-[#060919]/85 backdrop-blur-md px-4 py-3 lg:hidden">
        <div className="flex items-center gap-2.5">
          <img
            src="/zodice-logo.jpg"
            alt="ZODICE AI"
            className="h-8 w-8 rounded-lg object-cover border border-violet-400/50"
          />
          <span className="text-sm font-black tracking-wide text-white">ZODICE AI</span>
        </div>
        <div className="flex items-center gap-2">
          <span className="rounded-md border border-gold/40 bg-gold/15 px-2 py-0.5 text-[10px] font-bold text-gold-bright">
            XAUUSD
          </span>
          <span className="font-mono text-xs font-bold tabular-nums text-gold-bright">
            {overview?.tick ? `$${overview.tick.bid.toFixed(2)}` : '--.--'}
          </span>
          <button
            type="button"
            onClick={handleToggleSound}
            className="zodice-btn-ghost p-1.5"
            aria-label={soundMuted ? 'Enable acoustic alerts' : 'Mute acoustic alerts'}
            title={soundMuted ? 'Enable acoustic alerts' : 'Mute acoustic alerts'}
          >
            {soundMuted ? <VolumeX className="h-4 w-4 text-slate-400" /> : <Volume2 className="h-4 w-4 text-cyan-300" />}
          </button>
          <button
            onClick={() => setMobileMenuOpen((v) => !v)}
            className="zodice-btn-ghost p-1.5"
            aria-label="Toggle Menu"
          >
            {mobileMenuOpen ? <X className="h-5 w-5" /> : <Menu className="h-5 w-5" />}
          </button>
        </div>
      </header>

      {/* Mobile Drawer */}
      {mobileMenuOpen && (
        <div className="fixed inset-0 z-40 bg-[#03050d]/95 backdrop-blur-lg p-4 lg:hidden overflow-y-auto zodice-drawer-enter">
          <div className="flex items-center justify-between mb-4 pb-3 border-b border-indigo-400/20">
            <span className="text-sm font-black tracking-wide text-cyan-300">ZODICE GALAXY COMMAND</span>
            <button
              onClick={() => setMobileMenuOpen(false)}
              className="zodice-btn-ghost p-1.5"
            >
              <X className="h-5 w-5" />
            </button>
          </div>
          <div className="grid grid-cols-2 gap-2.5">
            {NAV_ITEMS.map((item) => {
              const Icon = item.icon;
              return (
                <button
                  key={item.id}
                  onClick={() => {
                    handleSelectNav(item.id);
                    setMobileMenuOpen(false);
                  }}
                  className={`zodice-btn justify-start p-3 text-xs ${
                    activeTab === item.id
                      ? 'border border-cyan-400/50 bg-cyan-500/15 text-cyan-200'
                      : 'border border-indigo-400/20 bg-panel/70 text-slate-300'
                  }`}
                >
                  <Icon className="h-4 w-4" />
                  {tNav(language, item.id, item.label)}
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* Main Content */}
      <main
        className={`relative z-10 flex-1 pb-24 lg:pb-8 transition-[padding] duration-200 ease-out ${
          sidebarCollapsed ? 'lg:pl-[74px]' : 'lg:pl-64'
        }`}
      >
        {/* Desktop Frosted Glass Header */}
        <div className="hidden lg:flex sticky top-0 z-20 items-center justify-between border-b border-white/[0.09] bg-[#060b16]/75 px-6 py-3 text-xs backdrop-blur-xl">
          <div className="flex items-center gap-4">
            <span className="font-bold text-white tracking-tight whitespace-nowrap">
              {tNav(language, activeTab, NAV_ITEMS.find((n) => n.id === activeTab)?.label || 'Overview')}
            </span>
            <span className="text-slate-600" aria-hidden="true">·</span>
            <span className="font-mono text-slate-300 whitespace-nowrap tabular-nums">
              XAUUSD{' '}
              <strong className="text-cyan-300">
                {overview?.tick ? `$${overview.tick.bid.toFixed(2)}` : '--.--'}
              </strong>
            </span>
            <span className="text-slate-600" aria-hidden="true">·</span>
            <span className="text-slate-400 whitespace-nowrap">4H → 1H → 30M → 15M → 5M</span>
          </div>
          <div className="flex items-center gap-3 font-mono text-[11px]">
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
        {toastAlert && (
          <div className="fixed right-4 top-16 z-50 max-w-sm zodice-modal-enter zodice-card p-3.5 shadow-[0_12px_36px_rgba(0,0,0,0.65)]">
            <div className="flex items-center justify-between gap-3">
              <span className="text-xs font-bold text-cyan-300">{toastAlert.title}</span>
              <button
                onClick={() => setToastAlert(null)}
                className="text-slate-400 hover:text-white text-xs"
              >
                ✕
              </button>
            </div>
            <p className="mt-1 text-[11px] text-slate-300 line-clamp-2">{toastAlert.message}</p>
          </div>
        )}

        <div className="p-4 lg:p-6 max-w-[1600px] mx-auto">
          {!overview ? (
            <GalaxyLoader message={i18n.connectingEngine} />
          ) : (
            <LanguageProvider language={language} setLanguage={handleSetLanguage}>
              <div key={activeTab} className="zodice-page-enter">
                <Suspense fallback={<GalaxyLoader compact message={i18n.loadingWorkspace} />}>
                {/* Sub-tabs for consolidated Market Analysis */}
                {(activeTab === 'mtf-analysis' || activeTab === 'chart-analyzer' || activeTab === 'smc-analysis' || activeTab === 'desk-chart' || activeTab === 'indicators' || activeTab === 'ai-workspace') && (
                  <div className="mb-3 flex flex-wrap gap-1.5 border-b border-indigo-400/20 pb-2.5">
                    {([
                      ['mtf-analysis', 'SMC Chart & Top-Down'],
                      ['chart-analyzer', 'Full Chart Analyzer'],
                      ['indicators', 'Structure & Indicators'],
                      ['ai-workspace', 'AI Reasoning'],
                    ] as [WorkspaceId, string][]).map(([id, label]) => (
                      <button
                        key={id}
                        onClick={() => setActiveTab(id)}
                        className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
                          activeTab === id ? 'bg-gold text-obsidian' : 'bg-terminal text-slate-300 hover:text-white'
                        }`}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                )}

                {/* Sub-tabs for consolidated News & Macro */}
                {(activeTab === 'news-signals' || activeTab === 'macro-radar' || activeTab === 'market-sessions' || activeTab === 'market-scanner') && (
                  <div className="mb-3 flex flex-wrap gap-1.5 border-b border-indigo-400/20 pb-2.5">
                    {([
                      ['news-signals', 'News Radar & Calendar'],
                      ['macro-radar', 'Macro Intelligence'],
                      ['market-sessions', 'Sessions'],
                      ['market-scanner', 'Market Intelligence'],
                    ] as [WorkspaceId, string][]).map(([id, label]) => (
                      <button
                        key={id}
                        onClick={() => setActiveTab(id)}
                        className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
                          activeTab === id ? 'bg-gold text-obsidian' : 'bg-terminal text-slate-300 hover:text-white'
                        }`}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                )}

                {/* Sub-tabs for consolidated Performance & History */}
                {(activeTab === 'my-trades' || activeTab === 'daily-report' || activeTab === 'weekly-report' || activeTab === 'performance-tracker') && (
                  <div className="mb-3 flex flex-wrap gap-1.5 border-b border-indigo-400/20 pb-2.5">
                    {([
                      ['my-trades', 'Trading History'],
                      ['daily-report', 'Daily Performance'],
                      ['weekly-report', '7-Day Performance'],
                      ['performance-tracker', 'Strategy Performance'],
                    ] as [WorkspaceId, string][]).map(([id, label]) => (
                      <button
                        key={id}
                        onClick={() => setActiveTab(id)}
                        className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
                          activeTab === id ? 'bg-gold text-obsidian' : 'bg-terminal text-slate-300 hover:text-white'
                        }`}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                )}

                {/* Sub-tabs for consolidated System Diagnostics */}
                {(activeTab === 'api-management' || activeTab === 'terminal') && (
                  <div className="mb-3 flex flex-wrap gap-1.5 border-b border-indigo-400/20 pb-2.5">
                    {([
                      ['api-management', 'API & Validation Status'],
                      ['terminal', 'Feed & WebSocket Terminal'],
                    ] as [WorkspaceId, string][]).map(([id, label]) => (
                      <button
                        key={id}
                        onClick={() => setActiveTab(id)}
                        className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
                          activeTab === id ? 'bg-gold text-obsidian' : 'bg-terminal text-slate-300 hover:text-white'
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
                  <TerminalWorkspace overview={overview} candlesByTf={candlesByTf} />
                )}
                {(activeTab === 'chart-analyzer' || activeTab === 'smc-analysis') && (
                  <ChartAnalyzerWorkspace overview={overview} candlesByTf={candlesByTf} />
                )}
                {(activeTab === 'desk-chart' || activeTab === 'mtf-analysis') && (
                  <ChartAnalyzerWorkspace overview={overview} candlesByTf={candlesByTf} deskMode />
                )}
                {activeTab === 'indicators' && preferences && (
                  <IndicatorsWorkspace
                    overview={overview}
                    config={preferences.indicators}
                    onConfigSaved={(cfg) =>
                      setPreferences((p) => (p ? { ...p, indicators: cfg } : p))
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
                  />
                )}
                {activeTab === 'news-signals' && (
                  <NewsWorkspace
                    events={events}
                    status={newsStatus}
                    newsRisk={overview.newsRisk}
                    onRefresh={loadAll}
                  />
                )}
                {activeTab === 'my-trades' && tradeStats && (
                  <TradesWorkspace trades={trades} stats={tradeStats} onReload={loadAll} />
                )}
                {activeTab === 'alerts' && (
                  <AlertsWorkspace alerts={alerts} onReload={loadAll} />
                )}
                {activeTab === 'macro-radar' && <MacroRadarWorkspace macro={overview.macro} />}
                {activeTab === 'market-sessions' && (
                  <MarketSessionsWorkspace sessions={overview.sessions} />
                )}
                {activeTab === 'research-center' && (
                  <ResearchCenterWorkspace items={researchItems} onReload={loadAll} />
                )}
                {activeTab === 'api-management' && <ApiManagementWorkspace />}
                {activeTab === 'settings' && preferences && (
                  <SettingsWorkspace preferences={preferences} onSaved={setPreferences} />
                )}
                </Suspense>
              </div>
            </LanguageProvider>
          )}
        </div>
      </main>

      {/* Mobile Bottom Navigation (6-Tab Zoqira-Inspired Flow) */}
      <nav className="fixed bottom-0 inset-x-0 z-30 flex items-center justify-around border-t border-borderSubtle/80 bg-terminal/95 py-2 lg:hidden">
        {(
          [
            ['overview', 'OVERVIEW', LayoutDashboard],
            ['chart-analyzer', 'TERMINAL', ChartIcon],
            ['ai-workspace', 'GENERATE', Sparkles],
            ['live-signals', 'SIGNALS', Zap],
            ['my-trades', 'MY TRADES', BookOpen],
          ] as [WorkspaceId, string, React.FC<{ className?: string }>][]
        ).map(([id, label, Icon]) => {
          const active = activeTab === id;
          return (
            <button
              key={id}
              onClick={() => setActiveTab(id)}
              className={`flex flex-col items-center gap-0.5 rounded-xl px-2 py-1 text-[9px] font-bold tracking-wide transition-[color,transform] duration-150 active:scale-95 ${
                active ? 'text-gold-bright' : 'text-slate-400'
              }`}
            >
              <Icon className="h-4 w-4" />
              {label}
            </button>
          );
        })}
        <button
          onClick={() => setMobileMenuOpen((v) => !v)}
          className={`flex flex-col items-center gap-0.5 rounded-xl px-2 py-1 text-[9px] font-bold tracking-wide transition-[color,transform] duration-150 active:scale-95 ${
            mobileMenuOpen ? 'text-cyan-300' : 'text-slate-400'
          }`}
        >
          <Menu className="h-4 w-4" />
          MORE
        </button>
      </nav>
    </div>
  );
}
