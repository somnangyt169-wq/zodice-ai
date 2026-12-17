import React, { useEffect, useMemo, useState } from 'react';
import { ChevronDown, ChevronRight, Newspaper, Plus, RefreshCw, Search, ShieldAlert } from 'lucide-react';
import type { EconomicEvent } from '../../../shared/types';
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
  onRefresh: () => void;
}

export const NewsWorkspace: React.FC<Props> = ({
  events,
  status,
  newsRisk,
  onRefresh,
}) => {
  const { dict } = useTranslation();
  const [refreshing, setRefreshing] = useState(false);
  const [showManual, setShowManual] = useState(false);
  const [search, setSearch] = useState('');
  const [impactFilter, setImpactFilter] = useState<'ALL' | 'HIGH' | 'MEDIUM' | 'LOW'>('ALL');
  const [stageFilter, setStageFilter] = useState<'ALL' | 'UPCOMING' | 'RELEASED' | 'AWAITING'>('ALL');
  const [expandedId, setExpandedId] = useState<string | null>(null);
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

  // Live 1-second UI countdown tick (backend event_timestamp_utc remains authoritative)
  useEffect(() => {
    const id = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, []);

  const handleRefresh = async () => {
    setRefreshing(true);
    try {
      await api.refreshNews();
      onRefresh();
    } finally {
      setRefreshing(false);
    }
  };

  const handleManualSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!form.title) return;
    await api.addManualEvent({
      title: form.title,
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

      {nextHigh && (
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
