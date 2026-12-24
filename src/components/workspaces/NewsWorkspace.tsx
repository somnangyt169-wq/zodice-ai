import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  Newspaper,
  Plus,
  RefreshCw,
  Search,
  ShieldAlert,
} from 'lucide-react';
import type { EconomicEvent, NewsSignalCard } from '../../../shared/types';
import { api } from '../../services/api';
import { useTranslation } from '../../i18n/LanguageContext';

interface Props {
  events: EconomicEvent[];
  status: {
    available: boolean;
    lastFetchAt: number | null;
    sourceUsed: string;
    errorMessage: string | null;
    isStale: boolean;
  };
  newsRisk: string;
  newsSignals?: NewsSignalCard[];
  onRefresh: () => void;
}

export const NewsWorkspace: React.FC<Props> = ({
  events,
  status,
  newsRisk,
  newsSignals: propNewsSignals,
  onRefresh,
}) => {
  const { dict } = useTranslation();
  const [fetchedSignals, setFetchedSignals] = useState<NewsSignalCard[]>([]);
  const [selectedNewsSignalId, setSelectedNewsSignalId] = useState<string | null>(null);
  const [showFactors, setShowFactors] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [showManual, setShowManual] = useState(false);
  const [search, setSearch] = useState('');
  const [impactFilter, setImpactFilter] = useState<'ALL' | 'HIGH' | 'MEDIUM' | 'LOW'>('ALL');
  const [stageFilter, setStageFilter] = useState<'ALL' | 'UPCOMING' | 'RELEASED' | 'AWAITING'>('ALL');
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [manualError, setManualError] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [form, setForm] = useState({
    title: '',
    date: new Date().toISOString().slice(0, 10),
    timeUtc: '13:30',
    impact: 'HIGH',
    previous: '',
    forecast: '',
    actual: '',
  });

  // Live 1-second UI countdown tick (pauses when tab/app is hidden to save battery)
  useEffect(() => {
    const id = window.setInterval(() => {
      if (!document.hidden) setNowMs(Date.now());
    }, 1000);
    return () => window.clearInterval(id);
  }, []);

  useEffect(() => {
    if (propNewsSignals && propNewsSignals.length > 0) return;
    let active = true;
    api
      .getNewsSignals()
      .then((res) => {
        if (active && Array.isArray(res.newsSignals)) {
          setFetchedSignals(res.newsSignals);
        }
      })
      .catch(() => {
        // Keep graceful fallback without crashing UI
      });
    return () => {
      active = false;
    };
  }, [propNewsSignals, events.length]);

  const activeNewsSignals =
    propNewsSignals && propNewsSignals.length > 0 ? propNewsSignals : fetchedSignals;

  const featuredSignal = useMemo(() => {
    if (activeNewsSignals.length === 0) return null;
    if (selectedNewsSignalId) {
      const match = activeNewsSignals.find((s) => s.id === selectedNewsSignalId);
      if (match) return match;
    }
    return activeNewsSignals[0];
  }, [activeNewsSignals, selectedNewsSignalId]);

  const handleRefresh = async () => {
    setRefreshing(true);
    try {
      const res = await api.refreshNews();
      if (Array.isArray(res.newsSignals)) {
        setFetchedSignals(res.newsSignals);
      }
      onRefresh();
    } catch (err) {
      console.warn('Refresh news failed:', err instanceof Error ? err.message : err);
    } finally {
      setRefreshing(false);
    }
  };

  const handleManualSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setManualError(null);
    if (!form.title.trim()) {
      setManualError('Event title is required.');
      return;
    }
    try {
      await api.addManualEvent({
        title: form.title.trim(),
        date: form.date,
        timeUtc: form.timeUtc,
        impact: form.impact,
        previous: form.previous || undefined,
        forecast: form.forecast || undefined,
        actual: form.actual || undefined,
      });
      setShowManual(false);
      setForm({ ...form, title: '', previous: '', forecast: '', actual: '' });
      onRefresh();
    } catch (err) {
      setManualError(err instanceof Error ? err.message : 'Unable to save manual event.');
    }
  };

  const formatCountdown = (ts: number) => {
    const diffSec = Math.round((ts - nowMs) / 1000);
    if (Math.abs(diffSec) <= 30) return 'RELEASE TIME';
    const absMin = Math.floor(Math.abs(diffSec) / 60);
    const hrs = Math.floor(absMin / 60);
    const mins = absMin % 60;
    const label = hrs > 0 ? `${hrs}h ${mins}m` : `${absMin}m`;
    return diffSec > 0 ? `in ${label}` : `${label} ago`;
  };

  const formatExactCountdown = (ts: number) => {
    const diffSec = Math.round((ts - nowMs) / 1000);
    if (diffSec <= 0 && diffSec >= -60) return 'Live now';
    if (diffSec < -60) {
      const agoMin = Math.floor(Math.abs(diffSec) / 60);
      const agoHrs = Math.floor(agoMin / 60);
      return agoHrs > 0 ? `${agoHrs}h ${agoMin % 60}m ago` : `${agoMin}m ago`;
    }
    const hrs = Math.floor(diffSec / 3600);
    const mins = Math.floor((diffSec % 3600) / 60);
    const secs = diffSec % 60;
    if (hrs >= 24) {
      const days = Math.floor(hrs / 24);
      return `${days}d ${hrs % 24}h`;
    }
    if (hrs > 0) return `${String(hrs).padStart(2, '0')}h ${String(mins).padStart(2, '0')}m`;
    return `${String(mins).padStart(2, '0')}m ${String(secs).padStart(2, '0')}s`;
  };

  const formatStageDateGmt7 = (ts: number) => {
    const d = new Date(ts + 7 * 3600_000);
    const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    const day = String(d.getUTCDate()).padStart(2, '0');
    const mon = months[d.getUTCMonth()];
    const time = d.toISOString().slice(11, 16);
    return `${day} ${mon}, ${time}`;
  };

  const nextHigh = useMemo(
    () =>
      events.find((e) => e.currency === 'USD' && e.impact === 'HIGH' && e.timestamp >= nowMs - 30 * 60_000) ??
      [...events].reverse().find((e) => e.currency === 'USD' && e.impact === 'HIGH'),
    [events, nowMs]
  );

  const filteredEvents = useMemo(() => {
    const q = search.trim().toLowerCase();
    return [...events]
      .filter((ev) => {
        if (impactFilter !== 'ALL' && ev.impact !== impactFilter) return false;
        if (stageFilter === 'UPCOMING' && ev.timestamp <= nowMs) return false;
        if (stageFilter === 'RELEASED' && ev.actualStatus !== 'VERIFIED' && !ev.actual) return false;
        if (stageFilter === 'AWAITING' && (ev.timestamp > nowMs || ev.actualStatus === 'VERIFIED' || Boolean(ev.actual))) return false;
        if (q && !ev.title.toLowerCase().includes(q) && !ev.currency.toLowerCase().includes(q)) return false;
        return true;
      })
      .sort((a, b) => a.timestamp - b.timestamp);
  }, [events, impactFilter, stageFilter, search, nowMs]);

  const analyzedNewsSignals = useMemo(
    () =>
      [...events]
        .filter((ev) => ev.currency === 'USD' && (ev.impact === 'HIGH' || ev.impact === 'MEDIUM') && (ev.actual || ev.timestamp <= nowMs + 60 * 60_000))
        .sort((a, b) => b.timestamp - a.timestamp)
        .slice(0, 12),
    [events, nowMs]
  );

  return (
    <div className="space-y-4">
      {/* Header + Provider Health */}
      <div className="zodice-card flex flex-wrap items-center justify-between gap-3 p-4">
        <div className="flex items-center gap-2.5">
          <Newspaper className="h-5 w-5 text-gold" />
          <div>
            <h2 className="text-sm font-bold text-white">{dict.nav['news-signals']} — Unified USD &amp; XAUUSD Engine</h2>
            <p className="text-xs text-slate-400">
              {status.sourceUsed} | {dict.newsRiskLabel}:{' '}
              <strong
                className={
                  newsRisk === 'EXTREME' || newsRisk === 'HIGH'
                    ? 'text-bear-bright'
                    : newsRisk === 'UNKNOWN'
                      ? 'text-slate-400'
                      : 'text-gold'
                }
              >
                {newsRisk}
              </strong>{' '}
              · {status.available ? dict.common.live : dict.v3.newsUnavailable}
              {status.lastFetchAt ? ` · Updated ${new Date(status.lastFetchAt).toLocaleTimeString()}` : ''}
              {' · Auto-Polling Active'}
            </p>
          </div>
        </div>
        <div className="flex gap-2">
          <button
            onClick={() => setShowManual((v) => !v)}
            className="zodice-btn-ghost px-3 py-1.5 text-xs"
          >
            <Plus className="h-3.5 w-3.5" /> Manual Entry
          </button>
          <button
            onClick={handleRefresh}
            disabled={refreshing}
            className="zodice-btn-gold px-3 py-1.5 text-xs"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`} />
            Refresh Calendar
          </button>
        </div>
      </div>

      {!status.available && status.errorMessage && (
        <div className="rounded-xl border border-yellow-500/30 bg-yellow-500/10 p-3 text-xs text-yellow-200">
          {status.errorMessage}
        </div>
      )}

      {manualError && (
        <div className="rounded-xl border border-bear/40 bg-bear/15 p-3 text-xs text-bear-bright">
          {manualError}
        </div>
      )}

      {showManual && (
        <form
          onSubmit={handleManualSubmit}
          className="grid grid-cols-1 gap-2 rounded-xl border border-borderSubtle bg-panel p-4 sm:grid-cols-4 text-xs"
        >
          <input
            value={form.title}
            onChange={(e) => setForm({ ...form, title: e.target.value })}
            placeholder="Event Title (e.g. NFP)"
            className="rounded border border-borderSubtle bg-terminal px-2.5 py-1.5 text-white"
            required
          />
          <input
            type="date"
            value={form.date}
            onChange={(e) => setForm({ ...form, date: e.target.value })}
            className="rounded border border-borderSubtle bg-terminal px-2.5 py-1.5 text-white"
            required
          />
          <input
            value={form.timeUtc}
            onChange={(e) => setForm({ ...form, timeUtc: e.target.value })}
            placeholder="UTC HH:MM"
            className="rounded border border-borderSubtle bg-terminal px-2.5 py-1.5 text-white"
            required
          />
          <select
            value={form.impact}
            onChange={(e) => setForm({ ...form, impact: e.target.value })}
            className="rounded border border-borderSubtle bg-terminal px-2.5 py-1.5 text-white"
          >
            <option value="HIGH">HIGH</option>
            <option value="MEDIUM">MEDIUM</option>
            <option value="LOW">LOW</option>
          </select>
          <input
            value={form.previous}
            onChange={(e) => setForm({ ...form, previous: e.target.value })}
            placeholder="Previous"
            className="rounded border border-borderSubtle bg-terminal px-2.5 py-1.5 text-white"
          />
          <input
            value={form.forecast}
            onChange={(e) => setForm({ ...form, forecast: e.target.value })}
            placeholder="Forecast"
            className="rounded border border-borderSubtle bg-terminal px-2.5 py-1.5 text-white"
          />
          <input
            value={form.actual}
            onChange={(e) => setForm({ ...form, actual: e.target.value })}
            placeholder="Actual (if released)"
            className="rounded border border-borderSubtle bg-terminal px-2.5 py-1.5 text-white"
          />
          <button
            type="submit"
            className="rounded bg-gold px-3 py-1.5 font-bold text-obsidian hover:bg-gold-bright"
          >
            Save Event
          </button>
        </form>
      )}

      {/* Featured Pre-News Signal / Warning Card (5-stage timeline + LEAN + Reference Levels) */}
      {featuredSignal ? (
        <div className="space-y-3">
          {/* Event switcher strip when multiple major releases exist */}
          {activeNewsSignals.length > 1 && (
            <div className="zodice-scroll-strip items-center gap-2 pb-1">
              {activeNewsSignals.map((ns) => {
                const isSelected = ns.id === featuredSignal.id;
                const badgeCls =
                  ns.warningLevel === 'CRITICAL'
                    ? 'border-bear/50 bg-bear/15 text-bear-bright'
                    : ns.warningLevel === 'WARNING'
                      ? 'border-amber-400/50 bg-amber-500/15 text-amber-200'
                      : ns.warningLevel === 'POST_RELEASE'
                        ? 'border-cyan-400/40 bg-cyan-500/15 text-cyan-200'
                        : 'border-white/10 bg-white/[0.04] text-slate-300';
                return (
                  <button
                    key={ns.id}
                    type="button"
                    onClick={() => setSelectedNewsSignalId(ns.id)}
                    className={`shrink-0 rounded-xl border px-3 py-2 text-left text-[11px] transition-colors ${
                      isSelected
                        ? 'border-gold/70 bg-gold/10 text-white'
                        : 'border-borderSubtle bg-panel text-slate-400 hover:border-white/25 hover:text-slate-200'
                    }`}
                  >
                    <div className="flex items-center gap-2">
                      <span className="font-bold whitespace-nowrap">{ns.title}</span>
                      <span className={`rounded border px-1.5 py-0.5 text-[9px] font-mono font-bold ${badgeCls}`}>
                        {ns.leanDirection}
                      </span>
                    </div>
                    <div className="mt-0.5 font-mono text-[10px] text-slate-400">
                      {ns.timeGmt7} GMT+7 · {formatExactCountdown(ns.timestamp)}
                    </div>
                  </button>
                );
              })}
            </div>
          )}

          <div className="zodice-card p-4 sm:p-5 space-y-4 border border-white/10">
            {/* Title & Warning Banner */}
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div className="space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span
                    className={`rounded border px-2 py-0.5 text-[10px] font-mono font-bold ${
                      featuredSignal.impact === 'HIGH'
                        ? 'border-bear/50 bg-bear/20 text-bear-bright'
                        : 'border-yellow-500/40 bg-yellow-500/15 text-yellow-200'
                    }`}
                  >
                    {featuredSignal.impact} · {featuredSignal.currency}
                  </span>
                  <h3 className="text-base sm:text-lg font-extrabold text-white tracking-tight">
                    {featuredSignal.title}
                  </h3>
                </div>
                <p className="text-xs text-slate-400 font-mono">
                  {featuredSignal.date} · {featuredSignal.timeGmt7} GMT+7 ({featuredSignal.timeUtc} UTC) · Source: {featuredSignal.source}
                </p>
              </div>
              <span
                className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-[10px] font-mono font-bold ${
                  featuredSignal.warningLevel === 'CRITICAL'
                    ? 'border-bear/60 bg-bear/20 text-bear-bright'
                    : featuredSignal.warningLevel === 'WARNING'
                      ? 'border-amber-400/60 bg-amber-500/20 text-amber-200'
                      : featuredSignal.warningLevel === 'POST_RELEASE'
                        ? 'border-cyan-400/45 bg-cyan-500/15 text-cyan-200'
                        : 'border-gold/40 bg-gold/10 text-gold-bright'
                }`}
              >
                <AlertTriangle className="h-3 w-3" />
                {featuredSignal.warningLevel.replace('_', ' ')}
              </span>
            </div>

            {/* Countdown / Forecast / Previous 3-tile row */}
            <div className="grid grid-cols-3 gap-2.5">
              <div className="rounded-xl border border-white/10 bg-terminal/90 px-3 py-2.5">
                <div className="text-[11px] text-slate-400">
                  {featuredSignal.timestamp > nowMs ? 'Starts in' : 'Elapsed'}
                </div>
                <div className="mt-0.5 text-base sm:text-xl font-black font-mono text-white tabular-nums">
                  {formatExactCountdown(featuredSignal.timestamp)}
                </div>
              </div>
              <div className="rounded-xl border border-white/10 bg-terminal/90 px-3 py-2.5">
                <div className="text-[11px] text-slate-400">Forecast</div>
                <div className="mt-0.5 text-base sm:text-xl font-black font-mono text-white tabular-nums">
                  {featuredSignal.forecast ?? '--'}
                </div>
              </div>
              <div className="rounded-xl border border-white/10 bg-terminal/90 px-3 py-2.5">
                <div className="text-[11px] text-slate-400">
                  {featuredSignal.actual ? 'Actual' : 'Previous'}
                </div>
                <div
                  className={`mt-0.5 text-base sm:text-xl font-black font-mono tabular-nums ${
                    featuredSignal.actual ? 'text-cyan-300' : 'text-white'
                  }`}
                >
                  {featuredSignal.actual ?? featuredSignal.previous ?? '--'}
                </div>
              </div>
            </div>

            {/* 5-Stage Timeline: Watching -> Analyzing -> Lean published -> Release -> Decision */}
            <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
              {featuredSignal.stages.map((st) => {
                const isActive = st.status === 'ACTIVE';
                const isDone = st.status === 'COMPLETED';
                return (
                  <div
                    key={st.id}
                    className={`rounded-xl border px-3 py-2.5 text-xs transition-colors ${
                      isActive
                        ? 'border-gold/70 bg-gold/[0.10] text-gold-bright'
                        : isDone
                          ? 'border-white/15 bg-white/[0.04] text-slate-200'
                          : 'border-white/[0.07] bg-terminal/60 text-slate-400'
                    }`}
                  >
                    <div className={`font-bold truncate ${isActive ? 'text-gold-bright' : isDone ? 'text-white' : 'text-slate-300'}`}>
                      {st.label}
                    </div>
                    <div className="mt-1 font-mono text-[10px] opacity-85">
                      {formatStageDateGmt7(st.timestamp)}
                    </div>
                  </div>
                );
              })}
            </div>

            {/* Pre-News Warning Banner */}
            <div
              className={`flex items-start gap-2 rounded-xl border px-3 py-2 text-xs ${
                featuredSignal.warningLevel === 'CRITICAL'
                  ? 'border-bear/45 bg-bear/10 text-bear-bright'
                  : featuredSignal.warningLevel === 'WARNING'
                    ? 'border-amber-400/40 bg-amber-500/10 text-amber-200'
                    : 'border-cyan-400/30 bg-cyan-500/10 text-cyan-200'
              }`}
            >
              <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
              <span>{featuredSignal.warningMessage}</span>
            </div>

            {/* Main Lean + Factor Bar + Reference Levels Grid */}
            <div className="rounded-2xl border border-white/10 bg-[#0b0f19]/90 p-4 sm:p-5 space-y-4">
              <div className="space-y-1.5">
                <div className="text-[11px] font-mono font-bold uppercase tracking-wider text-slate-400">
                  {featuredSignal.leanHeadline}
                </div>
                <div
                  className={`text-4xl sm:text-5xl font-black tracking-tight ${
                    featuredSignal.leanDirection === 'BUY'
                      ? 'text-emerald-400'
                      : featuredSignal.leanDirection === 'SELL'
                        ? 'text-rose-400'
                        : 'text-amber-300'
                  }`}
                >
                  {featuredSignal.leanDirection}
                </div>
                <p className="text-sm text-slate-200 leading-relaxed max-w-2xl">
                  {featuredSignal.instruction}
                </p>
              </div>

              {/* Factor Progress Bar */}
              <div className="space-y-2">
                <button
                  type="button"
                  onClick={() => setShowFactors((v) => !v)}
                  className="flex w-full items-center justify-between text-xs font-bold text-white hover:text-gold transition-colors"
                >
                  <span>
                    Lean · {featuredSignal.factorsPassed} of {featuredSignal.factorsTotal} factors
                  </span>
                  <span className="inline-flex items-center gap-1 text-[11px] font-normal text-slate-400">
                    {showFactors ? 'Hide factors' : 'View factors'}
                    {showFactors ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
                  </span>
                </button>
                <div className="h-2 w-full overflow-hidden rounded-full bg-white/10">
                  <div
                    className={`h-full rounded-full transition-all duration-300 ${
                      featuredSignal.leanDirection === 'BUY'
                        ? 'bg-emerald-500'
                        : featuredSignal.leanDirection === 'SELL'
                          ? 'bg-rose-500'
                          : 'bg-amber-400'
                    }`}
                    style={{
                      width: `${Math.round((featuredSignal.factorsPassed / Math.max(1, featuredSignal.factorsTotal)) * 100)}%`,
                    }}
                  />
                </div>
                {showFactors && (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-1">
                    {featuredSignal.factors.map((f) => (
                      <div
                        key={f.id}
                        className="rounded-lg border border-white/10 bg-terminal/80 px-3 py-2 text-xs"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-semibold text-white">{f.label}</span>
                          <span
                            className={`rounded px-1.5 py-0.5 text-[10px] font-mono font-bold ${
                              f.passed
                                ? f.direction === 'SELL'
                                  ? 'bg-rose-500/20 text-rose-300'
                                  : f.direction === 'BUY'
                                    ? 'bg-emerald-500/20 text-emerald-300'
                                    : 'bg-cyan-500/20 text-cyan-200'
                                : 'bg-white/5 text-slate-400'
                            }`}
                          >
                            {f.passed ? (f.direction === 'NEUTRAL' ? 'READY' : f.direction) : 'NEUTRAL'}
                          </span>
                        </div>
                        <div className="mt-1 text-[11px] text-slate-400">{f.detail}</div>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* REFERENCE LEVELS 2x3 Grid */}
              <div className="space-y-2.5 pt-2 border-t border-white/10">
                <div className="text-[11px] font-mono font-bold uppercase tracking-wider text-slate-400">
                  Reference Levels
                </div>
                {featuredSignal.referenceLevels ? (
                  <>
                    <div className="grid grid-cols-2 gap-2.5">
                      <div className="rounded-xl border border-white/10 bg-terminal/90 p-3">
                        <div className="text-[11px] text-slate-400">Entry zone</div>
                        <div className="mt-0.5 text-sm sm:text-base font-black font-mono text-white tabular-nums">
                          {featuredSignal.referenceLevels.entryZoneLow.toFixed(2)} – {featuredSignal.referenceLevels.entryZoneHigh.toFixed(2)}
                        </div>
                      </div>
                      <div className="rounded-xl border border-white/10 bg-terminal/90 p-3">
                        <div className="text-[11px] text-slate-400">Stop loss</div>
                        <div className="mt-0.5 text-sm sm:text-base font-black font-mono text-white tabular-nums">
                          {featuredSignal.referenceLevels.stopLoss.toFixed(2)}
                        </div>
                      </div>
                      <div className="rounded-xl border border-white/10 bg-terminal/90 p-3">
                        <div className="text-[11px] text-slate-400">Invalidation</div>
                        <div className="mt-0.5 text-sm sm:text-base font-black font-mono text-white tabular-nums">
                          {featuredSignal.referenceLevels.invalidationLevel.toFixed(2)}
                        </div>
                      </div>
                      <div className="rounded-xl border border-white/10 bg-terminal/90 p-3">
                        <div className="text-[11px] text-slate-400">TP1</div>
                        <div className="mt-0.5 text-sm sm:text-base font-black font-mono text-white tabular-nums">
                          {featuredSignal.referenceLevels.tp1.toFixed(2)}
                        </div>
                        <div className="mt-0.5 text-[11px] font-mono text-gold">
                          R:R 1:{featuredSignal.referenceLevels.rr1}
                        </div>
                      </div>
                      <div className="rounded-xl border border-white/10 bg-terminal/90 p-3">
                        <div className="text-[11px] text-slate-400">TP2</div>
                        <div className="mt-0.5 text-sm sm:text-base font-black font-mono text-white tabular-nums">
                          {featuredSignal.referenceLevels.tp2.toFixed(2)}
                        </div>
                        <div className="mt-0.5 text-[11px] font-mono text-gold">
                          R:R 1:{featuredSignal.referenceLevels.rr2}
                        </div>
                      </div>
                      <div className="rounded-xl border border-white/10 bg-terminal/90 p-3">
                        <div className="text-[11px] text-slate-400">Expires</div>
                        <div className="mt-0.5 text-sm sm:text-base font-black font-mono text-white">
                          {featuredSignal.referenceLevels.expiresMinutes} min after the plan
                        </div>
                      </div>
                    </div>
                    <div className="space-y-1 text-xs text-slate-400 leading-relaxed pt-1">
                      <p>
                        Wrong if price reaches the stop at {featuredSignal.referenceLevels.stopLoss.toFixed(2)}. Valid for {featuredSignal.referenceLevels.expiresMinutes} minutes after the plan is set.
                      </p>
                      <p>
                        Reference levels from gold at {featuredSignal.referenceLevels.spotPriceAtCreation.toFixed(2)}, the price when the lean was made at {formatStageDateGmt7(featuredSignal.generatedAt).split(', ')[1]} GMT+7.
                      </p>
                    </div>
                  </>
                ) : (
                  <div className="rounded-xl border border-white/10 bg-terminal/80 p-3 text-xs text-slate-400">
                    Waiting for live XAUUSD spot quote to compute pre-news reference levels.
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>
      ) : nextHigh ? (
        <div className="rounded-xl border border-gold/30 bg-panel p-4 text-xs space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-bold text-gold">
              HIGH-IMPACT USD WATCH: {nextHigh.title} ({formatCountdown(nextHigh.timestamp)})
            </span>
            <span className="rounded bg-gold/15 px-2 py-0.5 font-mono text-gold-bright">
              STAGE: {nextHigh.lifecycle} · ACTUAL: {nextHigh.actualStatus ?? (nextHigh.actual ? 'VERIFIED' : 'PENDING')}
            </span>
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 font-mono">
            <div>
              {nextHigh.date} {nextHigh.timeUtc} UTC ({nextHigh.timeGmt7 ?? '--'} GMT+7)
            </div>
            <div>Previous: {nextHigh.previous ?? 'N/A'}</div>
            <div>Forecast: {nextHigh.forecast ?? 'N/A'}</div>
            <div>Actual: {nextHigh.actual ?? (nextHigh.timestamp <= nowMs ? 'Awaiting Data' : 'Pending')}</div>
          </div>
          <div className="text-slate-300">
            <strong>USD:</strong> {nextHigh.usdInterpretation}
          </div>
          <div className="text-slate-300">
            <strong>Gold (XAUUSD):</strong> {nextHigh.goldInterpretation}
          </div>
        </div>
      ) : (
        <div className="rounded-xl border border-white/10 bg-panel p-4 text-xs text-slate-300">
          No upcoming high- or medium-impact USD releases are currently scheduled in the calendar feed. Click <strong>Refresh Calendar</strong> or add a <strong>Manual Entry</strong> to generate a News Signal card.
        </div>
      )}

      {/* Section A: Economic Calendar with Search & Filters */}
      <div className="rounded-xl border border-borderSubtle bg-panel p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-xs font-bold text-cyan-300 uppercase tracking-wider">
            A. Economic Calendar ({filteredEvents.length} USD Events)
          </span>
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <div className="relative">
              <Search className="h-3.5 w-3.5 text-slate-500 absolute left-2.5 top-2" />
              <input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search event..."
                className="rounded border border-borderSubtle bg-terminal pl-7 pr-2.5 py-1 text-xs text-white"
              />
            </div>
            {(['ALL', 'HIGH', 'MEDIUM', 'LOW'] as const).map((imp) => (
              <button
                key={imp}
                onClick={() => setImpactFilter(imp)}
                className={`rounded px-2 py-1 text-[11px] font-bold ${
                  impactFilter === imp ? 'bg-gold text-obsidian' : 'bg-terminal text-slate-400'
                }`}
              >
                {imp}
              </button>
            ))}
            {(['ALL', 'UPCOMING', 'RELEASED', 'AWAITING'] as const).map((st) => (
              <button
                key={st}
                onClick={() => setStageFilter(st)}
                className={`rounded px-2 py-1 text-[11px] font-bold ${
                  stageFilter === st ? 'bg-cyan-400/20 text-cyan-200 border border-cyan-400/40' : 'bg-terminal text-slate-400'
                }`}
              >
                {st}
              </button>
            ))}
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-borderSubtle text-slate-500">
              <tr>
                <th className="py-2 pr-2"></th>
                <th className="py-2 pr-3">Date / UTC (GMT+7)</th>
                <th className="py-2 pr-3">Countdown</th>
                <th className="py-2 pr-3">Impact</th>
                <th className="py-2 pr-3">CCY</th>
                <th className="py-2 pr-3">Event</th>
                <th className="py-2 pr-3">Stage</th>
                <th className="py-2 pr-3">Prev</th>
                <th className="py-2 pr-3">Forecast</th>
                <th className="py-2 pr-3">Actual</th>
                <th className="py-2">Surprise</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-borderSubtle/50">
              {filteredEvents.length === 0 ? (
                <tr>
                  <td colSpan={11} className="py-6 text-center text-slate-400">
                    No matching USD economic events. {status.errorMessage ? `(${status.errorMessage})` : 'Click Refresh Calendar to fetch live schedules.'}
                  </td>
                </tr>
              ) : (
                filteredEvents.map((ev) => {
                  const isOpen = expandedId === ev.id;
                  return (
                    <React.Fragment key={ev.id}>
                      <tr
                        onClick={() => setExpandedId(isOpen ? null : ev.id)}
                        className="hover:bg-panelHover cursor-pointer"
                      >
                        <td className="py-2 pr-2 text-slate-500">
                          {isOpen ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
                        </td>
                        <td className="py-2 pr-3 font-mono text-slate-300 whitespace-nowrap">
                          {ev.date} {ev.timeUtc} UTC
                          {ev.timeGmt7 && <span className="text-slate-500"> ({ev.timeGmt7})</span>}
                        </td>
                        <td className="py-2 pr-3 font-mono text-cyan-300 whitespace-nowrap">
                          {formatCountdown(ev.timestamp)}
                        </td>
                        <td className="py-2 pr-3">
                          <span
                            className={`rounded px-1.5 py-0.5 text-[10px] font-bold ${
                              ev.impact === 'HIGH'
                                ? 'bg-bear/20 text-bear-bright'
                                : ev.impact === 'MEDIUM'
                                  ? 'bg-yellow-500/20 text-yellow-300'
                                  : 'bg-slate-800 text-slate-400'
                            }`}
                          >
                            {ev.impact}
                          </span>
                        </td>
                        <td className="py-2 pr-3 font-mono text-slate-400">{ev.currency}</td>
                        <td className="py-2 pr-3 font-semibold text-slate-200">
                          {ev.title}
                          {ev.isManualEntry && (
                            <span className="ml-1.5 rounded bg-indigo-500/20 px-1.5 py-0.5 text-[9px] font-bold text-indigo-300">
                              MANUAL
                            </span>
                          )}
                        </td>
                        <td className="py-2 pr-3 font-mono text-gold whitespace-nowrap">{ev.lifecycle}</td>
                        <td className="py-2 pr-3 font-mono">{ev.previous ?? '--'}</td>
                        <td className="py-2 pr-3 font-mono">{ev.forecast ?? '--'}</td>
                        <td
                          className={`py-2 pr-3 font-mono font-bold whitespace-nowrap ${
                            ev.actual
                              ? ev.surprise === 'POSITIVE SURPRISE'
                                ? 'text-bull-bright'
                                : ev.surprise === 'NEGATIVE SURPRISE'
                                  ? 'text-bear-bright'
                                  : 'text-gold-bright'
                              : 'text-slate-500'
                          }`}
                        >
                          {ev.actual ?? (ev.timestamp <= nowMs ? 'Awaiting Data' : 'Pending')}
                        </td>
                        <td className="py-2 font-mono text-slate-300">{ev.surprise}</td>
                      </tr>
                      {isOpen && (
                        <tr className="bg-terminal/80">
                          <td colSpan={11} className="p-3 text-xs space-y-1.5 text-slate-300">
                            <div className="flex flex-wrap gap-4 font-mono text-[11px] text-slate-400">
                              <span>Source: {ev.providerSource || ev.sourceUrl}</span>
                              <span>Actual Status: <strong className="text-white">{ev.actualStatus || (ev.actual ? 'VERIFIED' : 'PENDING')}</strong></span>
                              {ev.previousRevision && <span>Prev Revision: {ev.previousRevision}</span>}
                              <span>Updated: {new Date(ev.retrievedAt).toLocaleString()}</span>
                            </div>
                            <div><strong>USD Impact:</strong> {ev.usdInterpretation}</div>
                            <div><strong>Gold (XAUUSD) Analysis:</strong> {ev.goldInterpretation}</div>
                          </td>
                        </tr>
                      )}
                    </React.Fragment>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Section B: News Signals (Strictly Informational Lean — NOT Executable Trade) */}
      <div className="rounded-xl border border-borderSubtle bg-panel p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-xs font-bold text-gold uppercase tracking-wider">
            B. News Signals &amp; Gold Impact Intelligence
          </span>
          <span className="inline-flex items-center gap-1 rounded border border-yellow-500/30 bg-yellow-500/10 px-2 py-0.5 text-[10px] font-mono text-yellow-200">
            <ShieldAlert className="h-3 w-3" /> News Lean ≠ Trade Signal (Requires 15M/5M SMC+ICT Confirmation)
          </span>
        </div>
        {analyzedNewsSignals.length === 0 ? (
          <div className="py-4 text-center text-xs text-slate-500">
            No high/medium USD releases analyzed yet.
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-2.5 md:grid-cols-2 lg:grid-cols-3">
            {analyzedNewsSignals.map((ev) => {
              const lean = ev.newsLean || 'INSUFFICIENT DATA';
              return (
                <div key={ev.id} className="rounded-lg border border-borderSubtle/70 bg-terminal p-3 text-xs space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-bold text-white truncate">{ev.title}</span>
                    <span
                      className={`rounded px-1.5 py-0.5 text-[10px] font-bold shrink-0 ${
                        lean === 'BULLISH GOLD'
                          ? 'bg-bull/20 text-bull-bright'
                          : lean === 'BEARISH GOLD'
                            ? 'bg-bear/20 text-bear-bright'
                            : 'bg-slate-800 text-slate-300'
                      }`}
                    >
                      {lean}
                    </span>
                  </div>
                  <div className="flex flex-wrap gap-2 font-mono text-[11px] text-slate-400">
                    <span>Impact: {ev.impact}</span>
                    <span>Act: <strong className="text-white">{ev.actual ?? 'Awaiting'}</strong></span>
                    <span>Fcst: {ev.forecast ?? '--'}</span>
                    <span>{ev.surprise}</span>
                  </div>
                  <p className="text-[11px] text-slate-300 line-clamp-2">{ev.goldInterpretation}</p>
                  {ev.goldReactionNote && (
                    <div className="text-[10px] font-mono text-cyan-300">{ev.goldReactionNote}</div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
};
