import React, { useEffect, useState } from 'react';
import { Radio, RefreshCw, Server, Terminal as TerminalIcon } from 'lucide-react';
import type { Candle, SystemOverviewPayload, Timeframe, UserPreferences } from '../../../shared/types';
import {
  BROKER_FEED_PRESETS,
  DEFAULT_TV_SYMBOL,
  TV_TIMEZONE_PRESETS,
  getTimezoneOffsetLabel,
  legacyTimezoneFromIana,
  normalizeTvSymbol,
  resolveBrokerLabel,
  resolveTvTimezone,
} from '../../../shared/tradingViewConfig';
import { api } from '../../services/api';
import { useTranslation } from '../../i18n/LanguageContext';

interface Props {
  overview: SystemOverviewPayload;
  candlesByTf: Record<Timeframe, Candle[]>;
  preferences?: UserPreferences;
  onPreferencesUpdated?: (prefs: UserPreferences) => void;
}

export const TerminalWorkspace: React.FC<Props> = ({
  overview,
  candlesByTf,
  preferences,
  onPreferencesUpdated,
}) => {
  const { dict } = useTranslation();
  const { tvStatus, tick, symbolSpec } = overview;
  const [tf, setTf] = useState<Timeframe>('M15');
  const [tvSymbol, setTvSymbol] = useState(normalizeTvSymbol(tvStatus.tvSymbol));
  const [tvTimezone, setTvTimezone] = useState(
    tvStatus.tvTimezone || resolveTvTimezone(preferences)
  );
  const [saving, setSaving] = useState(false);
  const [replaying, setReplaying] = useState(false);

  useEffect(() => {
    if (tvStatus.tvSymbol) {
      setTvSymbol(normalizeTvSymbol(tvStatus.tvSymbol));
    }
  }, [tvStatus.tvSymbol]);

  useEffect(() => {
    if (tvStatus.tvTimezone) {
      setTvTimezone(tvStatus.tvTimezone);
    } else if (preferences) {
      setTvTimezone(resolveTvTimezone(preferences));
    }
  }, [tvStatus.tvTimezone, preferences]);

  const handleUpdateTvSymbol = async () => {
    setSaving(true);
    const nextSymbol = normalizeTvSymbol(tvSymbol);
    const nextTz = tvTimezone || resolveTvTimezone(preferences);
    try {
      const res = await api.saveSettings({
        tradingViewXauSymbol: nextSymbol,
        tradingViewTimezone: nextTz,
        timezone: legacyTimezoneFromIana(nextTz, preferences?.timezone ?? 'GMT+7'),
      });
      if (res.preferences && onPreferencesUpdated) {
        onPreferencesUpdated(res.preferences);
      }
    } catch (err) {
      console.warn('Update TradingView feed failed:', err instanceof Error ? err.message : err);
    } finally {
      setSaving(false);
    }
  };

  const handleLoadReplay = async () => {
    setReplaying(true);
    try {
      await api.loadHistoricalReplay();
      window.location.reload();
    } catch (err) {
      console.warn('Load replay failed:', err instanceof Error ? err.message : err);
    } finally {
      setReplaying(false);
    }
  };

  const candles = candlesByTf[tf] || [];

  return (
    <div className="space-y-4">
      {/* Connection Banner */}
      <div className="zodice-card p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-gold/15 text-gold">
              <TerminalIcon className="h-5 w-5" />
            </div>
            <div>
              <h2 className="text-sm font-bold text-white">
                {dict.nav.terminal} ({tvStatus.tvSymbol})
              </h2>
              <p className="text-xs text-slate-400">
                Real-time TradingView WebSocket stream · Scanner sync · Webhook ingestion
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <span
              className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-bold ${
                tvStatus.state === 'CONNECTED'
                  ? 'border-bull/40 bg-bull/15 text-bull-bright'
                  : tvStatus.state === 'STALE DATA' || tvStatus.state === 'RECONNECTING'
                    ? 'border-yellow-500/40 bg-yellow-500/15 text-yellow-300'
                    : 'border-bear/40 bg-bear/15 text-bear-bright'
              }`}
            >
              <Radio className="h-3.5 w-3.5" />
              {tvStatus.state}
            </span>
          </div>
        </div>

        <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-borderSubtle pt-3">
          <span className="rounded-lg px-3 py-1.5 text-xs font-bold border border-gold bg-gold/15 text-gold-bright">
            TradingView ONLY · {resolveBrokerLabel(tvStatus.tvSymbol)} · {getTimezoneOffsetLabel(tvStatus.tvTimezone || tvTimezone)}
          </span>
          <Server className="h-4 w-4 text-slate-400 ml-1" />
          <select
            value={
              BROKER_FEED_PRESETS.some((p) => p.symbol === normalizeTvSymbol(tvSymbol))
                ? normalizeTvSymbol(tvSymbol)
                : 'CUSTOM'
            }
            onChange={(e) => {
              if (e.target.value !== 'CUSTOM') setTvSymbol(e.target.value);
            }}
            className="rounded-lg border border-borderSubtle bg-terminal px-2.5 py-1.5 text-xs text-slate-200 focus:border-gold focus:outline-none"
          >
            {BROKER_FEED_PRESETS.map((p) => (
              <option key={p.symbol} value={p.symbol}>
                {p.label}
              </option>
            ))}
            <option value="CUSTOM">Custom Broker</option>
          </select>
          <input
            value={tvSymbol}
            onChange={(e) => setTvSymbol(e.target.value.toUpperCase())}
            className="w-[170px] rounded-lg border border-borderSubtle bg-terminal px-3 py-1.5 text-xs font-mono text-slate-200 focus:border-gold focus:outline-none"
            placeholder={DEFAULT_TV_SYMBOL}
          />
          <select
            value={tvTimezone}
            onChange={(e) => setTvTimezone(e.target.value)}
            className="flex-1 min-w-[200px] rounded-lg border border-borderSubtle bg-terminal px-2.5 py-1.5 text-xs text-slate-200 focus:border-gold focus:outline-none"
          >
            {TV_TIMEZONE_PRESETS.map((tz) => (
              <option key={tz.id} value={tz.id}>
                {tz.label}
              </option>
            ))}
          </select>
          <button
            onClick={handleUpdateTvSymbol}
            disabled={saving}
            className="inline-flex items-center gap-1.5 rounded-lg bg-gold px-3 py-1.5 text-xs font-bold text-obsidian hover:bg-gold-bright"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${saving ? 'animate-spin' : ''}`} />
            Apply Feed &amp; TZ
          </button>
        </div>
        {tvStatus.errorMessage && (
          <div className="mt-2 text-xs text-yellow-300 font-mono">
            Status: {tvStatus.errorMessage}
          </div>
        )}
        <div className="mt-3 rounded-lg border border-borderSubtle bg-terminal p-3 text-xs text-slate-300 space-y-1.5">
          <div className="font-bold text-gold">TradingView Data &amp; Webhook Integration:</div>
          <div>
            1. Primary live feed streams directly from <code className="text-gold-bright">{tvStatus.tvSymbol}</code> ({resolveBrokerLabel(tvStatus.tvSymbol)}) aligned to <code className="text-gold-bright">{tvStatus.tvTimezone || tvTimezone}</code> ({getTimezoneOffsetLabel(tvStatus.tvTimezone || tvTimezone)}).
          </div>
          <div>2. Optional Pine Script Alert Webhook: <code className="text-gold-bright">POST /api/tv/webhook</code></div>
          {tvStatus.state !== 'CONNECTED' && (
            <div className="pt-2 flex items-center gap-2">
              <button
                onClick={handleLoadReplay}
                disabled={replaying}
                className="rounded-lg border border-gold/50 bg-gold/15 px-3 py-1.5 text-xs font-bold text-gold-bright hover:bg-gold/25 disabled:opacity-50"
              >
                {replaying ? 'Loading Historical Replay...' : 'Load Historical XAUUSD Replay (Inspection)'}
              </button>
              <span className="text-[11px] text-slate-300">
                Populates 4H / 1H / 30M / 15M / 5M historical candles so you can inspect charts &amp; run backtests offline.
              </span>
            </div>
          )}
        </div>
      </div>

      {/* Live Tick + Symbol Specs */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <div className="zodice-glass p-4">
          <h3 className="text-xs font-bold uppercase tracking-wider text-slate-400">
            Live XAUUSD Quote
          </h3>
          <div className="mt-3 grid grid-cols-2 gap-3 font-mono text-sm">
            <div className="rounded-lg bg-terminal p-3 border border-borderSubtle/60">
              <div className="text-xs text-slate-500">BID</div>
              <div className="text-xl font-bold text-bull-bright tabular-nums">
                {tick ? tick.bid.toFixed(2) : '--.--'}
              </div>
            </div>
            <div className="rounded-lg bg-terminal p-3 border border-borderSubtle/60">
              <div className="text-xs text-slate-500">ASK</div>
              <div className="text-xl font-bold text-bear-bright tabular-nums">
                {tick ? tick.ask.toFixed(2) : '--.--'}
              </div>
            </div>
            <div className="rounded-lg bg-terminal p-3 border border-borderSubtle/60">
              <div className="text-xs text-slate-500">SPREAD</div>
              <div className="text-base font-bold text-gold-bright tabular-nums">
                {tick ? `${tick.spread.toFixed(2)} (${tick.spreadPoints} pts)` : 'N/A'}
              </div>
            </div>
            <div className="rounded-lg bg-terminal p-3 border border-borderSubtle/60">
              <div className="text-xs text-slate-500">DATA AGE</div>
              <div className="text-base font-bold text-slate-200 tabular-nums">
                {tvStatus.dataAgeMs !== null ? `${Math.round(tvStatus.dataAgeMs / 1000)}s` : 'N/A'}
              </div>
            </div>
          </div>
        </div>

        <div className="zodice-glass p-4">
          <h3 className="text-xs font-bold uppercase tracking-wider text-slate-400">
            XAUUSD Contract Specifications
          </h3>
          <div className="mt-3 grid grid-cols-2 sm:grid-cols-3 gap-2.5 text-xs font-mono">
            {[
              ['Tick Size', symbolSpec.tickSize],
              ['Tick Value', `$${symbolSpec.tickValue}`],
              ['Min Lot', symbolSpec.minLot],
              ['Contract Size', `${symbolSpec.contractSize} oz`],
              ['Digits', symbolSpec.digits],
              ['Market Status', symbolSpec.marketStatus],
            ].map(([label, val]) => (
              <div key={String(label)} className="rounded-lg bg-terminal p-2.5 border border-borderSubtle/60">
                <div className="text-slate-500 font-sans">{label}</div>
                <div className="mt-0.5 font-bold text-slate-200">{val}</div>
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* Recent Candles Table */}
      <div className="zodice-glass p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-xs font-bold uppercase tracking-wider text-slate-300">
            OHLC Candle Feed ({candles.length} cached)
          </h3>
          <div className="zodice-scroll-strip">
            {(['H4', 'H1', 'M30', 'M15', 'M5'] as Timeframe[]).map((t) => (
              <button
                key={t}
                onClick={() => setTf(t)}
                className={`min-h-[48px] lg:min-h-[30px] rounded-lg px-2.5 py-1 text-xs font-bold transition-colors ${
                  tf === t
                    ? 'bg-cyan-400/25 text-cyan-100 border border-cyan-300/40'
                    : 'bg-[#070b18]/65 text-slate-300 border border-white/[0.1] hover:text-white'
                }`}
              >
                {t}
              </button>
            ))}
          </div>
        </div>

        <div className="mt-3 max-h-64 zodice-table-wrap">
          <table className="w-full min-w-[540px] text-left text-xs font-mono">
            <thead className="sticky top-0 bg-[#0d1326]/95 text-slate-300 border-b border-white/[0.12]">
              <tr>
                <th className="py-2 pr-3">Time (UTC)</th>
                <th className="py-2 pr-3">Open</th>
                <th className="py-2 pr-3">High</th>
                <th className="py-2 pr-3">Low</th>
                <th className="py-2 pr-3">Close</th>
                <th className="py-2">Volume</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-borderSubtle/50">
              {candles.length === 0 ? (
                <tr>
                  <td colSpan={6} className="py-6 text-center text-slate-500 font-sans">
                    No {tf} candles received from TradingView yet.
                  </td>
                </tr>
              ) : (
                candles
                  .slice(-20)
                  .reverse()
                  .map((c) => (
                    <tr key={c.time} className="hover:bg-panelHover">
                      <td className="py-1.5 pr-3 text-slate-400">
                        {new Date(c.time * 1000).toISOString().replace('T', ' ').slice(0, 16)}
                      </td>
                      <td className="py-1.5 pr-3">{c.open.toFixed(2)}</td>
                      <td className="py-1.5 pr-3 text-bull-bright">{c.high.toFixed(2)}</td>
                      <td className="py-1.5 pr-3 text-bear-bright">{c.low.toFixed(2)}</td>
                      <td className="py-1.5 pr-3 font-bold text-white">{c.close.toFixed(2)}</td>
                      <td className="py-1.5 text-slate-400">{c.volume}</td>
                    </tr>
                  ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};
