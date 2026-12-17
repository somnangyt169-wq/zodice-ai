import React, { useState } from 'react';
import { Newspaper, Plus, RefreshCw } from 'lucide-react';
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
  const [form, setForm] = useState({
    title: 'US CPI m/m',
    date: new Date().toISOString().slice(0, 10),
    timeUtc: '13:30',
    impact: 'HIGH',
    previous: '',
    forecast: '',
    actual: '',
  });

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
    await api.addManualEvent(form);
    setShowManual(false);
    onRefresh();
  };

  const nowMs = Date.now();
  const nextHigh =
    events.find(
      (e) => e.currency === 'USD' && e.impact === 'HIGH' && e.timestamp >= nowMs - 30 * 60_000
    ) ??
    [...events].reverse().find((e) => e.currency === 'USD' && e.impact === 'HIGH');

  return (
    <div className="space-y-4">
      <div className="zodice-card flex flex-wrap items-center justify-between gap-3 p-4">
        <div className="flex items-center gap-2.5">
          <Newspaper className="h-5 w-5 text-gold" />
          <div>
            <h2 className="text-sm font-bold text-white">{dict.nav['news-signals']}</h2>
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
          <div className="flex items-center justify-between">
            <span className="font-bold text-gold">NEXT HIGH-IMPACT USD RELEASE: {nextHigh.title}</span>
            <span className="rounded bg-gold/15 px-2 py-0.5 font-mono text-gold-bright">
              STAGE: {nextHigh.lifecycle}
            </span>
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 font-mono">
            <div>Time: {nextHigh.date} {nextHigh.timeUtc} UTC</div>
            <div>Previous: {nextHigh.previous ?? 'N/A'}</div>
            <div>Forecast: {nextHigh.forecast ?? 'N/A'}</div>
            <div>Actual: {nextHigh.actual ?? 'Pending'}</div>
          </div>
          <div className="text-slate-300">
            <strong>USD:</strong> {nextHigh.usdInterpretation}
          </div>
          <div className="text-slate-300">
            <strong>Gold (XAUUSD):</strong> {nextHigh.goldInterpretation}
          </div>
        </div>
      )}

      {/* Calendar Table */}
      <div className="rounded-xl border border-borderSubtle bg-panel p-4 overflow-x-auto">
        <table className="w-full text-left text-xs">
          <thead className="border-b border-borderSubtle text-slate-500">
            <tr>
              <th className="py-2 pr-3">Date / UTC</th>
              <th className="py-2 pr-3">Countdown</th>
              <th className="py-2 pr-3">Impact</th>
              <th className="py-2 pr-3">Event</th>
              <th className="py-2 pr-3">Stage</th>
              <th className="py-2 pr-3">Prev</th>
              <th className="py-2 pr-3">Forecast</th>
              <th className="py-2 pr-3">Actual</th>
              <th className="py-2">Surprise</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-borderSubtle/50">
            {events.length === 0 ? (
              <tr>
                <td colSpan={9} className="py-6 text-center text-slate-400">
                  No USD economic events stored yet. {status.errorMessage ? `(${status.errorMessage})` : 'Click Refresh Calendar, configure FINNHUB_API_KEY, or add a MANUAL event.'}
                </td>
              </tr>
            ) : (
              [...events]
                .sort((a, b) => a.timestamp - b.timestamp)
                .map((ev) => {
                  const diffMin = Math.round((ev.timestamp - Date.now()) / 60000);
                  const countdown =
                    diffMin > 0
                      ? diffMin >= 60
                        ? `in ${Math.floor(diffMin / 60)}h ${diffMin % 60}m`
                        : `in ${diffMin}m`
                      : diffMin === 0
                        ? 'NOW'
                        : `${Math.abs(diffMin)}m ago`;
                  return (
                <tr key={ev.id} className="hover:bg-panelHover">
                  <td className="py-2 pr-3 font-mono text-slate-400">
                    {ev.date} {ev.timeUtc}
                  </td>
                  <td className="py-2 pr-3 font-mono text-cyan-300">{countdown}</td>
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
                  <td className="py-2 pr-3 font-semibold text-slate-200">
                    {ev.title}
                    {ev.isManualEntry && (
                      <span className="ml-1.5 rounded bg-indigo-500/20 px-1.5 py-0.5 text-[9px] font-bold text-indigo-300">
                        MANUAL
                      </span>
                    )}
                  </td>
                  <td className="py-2 pr-3 font-mono text-gold">{ev.lifecycle}</td>
                  <td className="py-2 pr-3 font-mono">{ev.previous ?? '--'}</td>
                  <td className="py-2 pr-3 font-mono">{ev.forecast ?? '--'}</td>
                  <td
                    className={`py-2 pr-3 font-mono font-bold ${
                      ev.actual
                        ? ev.surprise === 'POSITIVE SURPRISE'
                          ? 'text-bull-bright'
                          : ev.surprise === 'NEGATIVE SURPRISE'
                            ? 'text-bear-bright'
                            : 'text-gold-bright'
                        : 'text-slate-500'
                    }`}
                  >
                    {ev.actual ?? (ev.releaseStatus === 'UPCOMING' ? 'Pending' : '--')}
                  </td>
                  <td className="py-2 font-mono text-slate-300">{ev.surprise}</td>
                </tr>
                  );
                })
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
};
