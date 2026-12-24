import React, { useState } from 'react';
import { BookOpen, Plus } from 'lucide-react';
import type { Timeframe, TradeRecord, TradeSource, TradeStats } from '../../../shared/types';
import { api } from '../../services/api';
import { useTranslation } from '../../i18n/LanguageContext';

interface Props {
  trades: TradeRecord[];
  stats: {
    actual: TradeStats;
    manual: TradeStats;
    simulated: TradeStats;
    combinedReal: TradeStats;
  };
  onReload: () => void;
}

export const TradesWorkspace: React.FC<Props> = ({ trades, stats, onReload }) => {
  const { dict } = useTranslation();
  const [filter, setFilter] = useState<'ALL_REAL' | TradeSource>('ALL_REAL');
  const [form, setForm] = useState({
    source: 'MANUAL' as TradeSource,
    direction: 'BUY' as 'BUY' | 'SELL',
    entryPrice: '2650.00',
    stopLoss: '2645.00',
    takeProfit: '2660.00',
    lotSize: '0.10',
    timeframe: 'M15' as Timeframe,
    notes: '',
  });
  const [closingId, setClosingId] = useState<string | null>(null);
  const [exitPrice, setExitPrice] = useState('');
  const [formError, setFormError] = useState<string | null>(null);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);
    const entryPrice = Number(form.entryPrice);
    const stopLoss = Number(form.stopLoss);
    const takeProfit = Number(form.takeProfit);
    const lotSize = Number(form.lotSize);
    if (
      !Number.isFinite(entryPrice) || entryPrice <= 0 ||
      !Number.isFinite(stopLoss) || stopLoss <= 0 ||
      !Number.isFinite(takeProfit) || takeProfit <= 0 ||
      !Number.isFinite(lotSize) || lotSize <= 0
    ) {
      setFormError('Entry, SL, TP, and Lot Size must all be positive numbers.');
      return;
    }
    try {
      await api.createTrade({
        source: form.source,
        direction: form.direction,
        entryPrice,
        stopLoss,
        takeProfit,
        lotSize,
        timeframe: form.timeframe,
        notes: form.notes,
      });
      setForm((prev) => ({ ...prev, notes: '' }));
      onReload();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Unable to record trade.');
    }
  };

  const handleClose = async (id: string) => {
    setFormError(null);
    const parsedExit = Number(exitPrice);
    if (!Number.isFinite(parsedExit) || parsedExit <= 0) {
      setFormError('Enter a valid positive exit price.');
      return;
    }
    try {
      await api.closeTrade(id, parsedExit);
      setClosingId(null);
      setExitPrice('');
      onReload();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Unable to close trade.');
    }
  };

  const activeStats =
    filter === 'SIMULATED'
      ? stats.simulated
      : filter === 'ACTUAL'
        ? stats.actual
        : filter === 'MANUAL'
          ? stats.manual
          : stats.combinedReal;

  const visibleTrades =
    filter === 'ALL_REAL'
      ? trades.filter((t) => t.source !== 'SIMULATED')
      : trades.filter((t) => t.source === filter);

  return (
    <div className="space-y-4">
      <div className="zodice-card flex flex-wrap items-center justify-between gap-3 p-4">
        <div className="flex items-center gap-2">
          <BookOpen className="h-5 w-5 text-gold" />
          <div>
            <h2 className="text-sm font-bold text-white">{dict.reports.historyTitle}</h2>
            <p className="text-xs text-slate-400">
              Simulated trades are strictly isolated from Actual Broker & Manual trade statistics
            </p>
          </div>
        </div>
        <div className="flex gap-1 text-xs">
          {(
            [
              ['ALL_REAL', 'Real + Manual'],
              ['ACTUAL', 'Actual Broker'],
              ['MANUAL', 'Manual'],
              ['SIMULATED', 'Simulated (Isolated)'],
            ] as const
          ).map(([key, label]) => (
            <button
              key={key}
              onClick={() => setFilter(key)}
              className={`rounded-lg px-3 py-1 font-semibold ${
                filter === key
                  ? 'bg-gold text-obsidian'
                  : 'bg-terminal text-slate-400 hover:text-white'
              }`}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      {/* Stats Grid */}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-5 text-xs font-mono">
        {[
          ['Total Closed', activeStats.totalTrades],
          ['Win Rate', `${activeStats.winRate}%`],
          ['Profit Factor', activeStats.profitFactor],
          ['Avg R:R', `${activeStats.averageRR}R`],
          ['Total PnL', `$${activeStats.totalPnl.toFixed(2)}`],
          ['Winning', activeStats.winningTrades],
          ['Losing', activeStats.losingTrades],
          ['Avg Profit', `$${activeStats.averageProfit.toFixed(2)}`],
          ['Avg Loss', `$${activeStats.averageLoss.toFixed(2)}`],
          ['Max Drawdown', `$${activeStats.maxDrawdown.toFixed(2)}`],
        ].map(([label, val]) => (
          <div key={String(label)} className="rounded-xl border border-borderSubtle bg-panel p-3">
            <div className="text-slate-500 font-sans">{label}</div>
            <div className="mt-1 text-sm font-bold text-white">{val}</div>
          </div>
        ))}
      </div>

      {formError && (
        <div className="rounded-xl border border-bear/40 bg-bear/15 px-3 py-2 text-xs text-bear-bright">
          {formError}
        </div>
      )}

      {/* Log New Trade */}
      <form
        onSubmit={handleCreate}
        className="grid grid-cols-2 gap-2 rounded-xl border border-borderSubtle bg-panel p-4 sm:grid-cols-8 text-xs"
      >
        <select
          value={form.source}
          onChange={(e) => setForm({ ...form, source: e.target.value as TradeSource })}
          className="rounded border border-borderSubtle bg-terminal px-2 py-1.5 text-white"
        >
          <option value="MANUAL">MANUAL</option>
          <option value="ACTUAL">ACTUAL</option>
          <option value="SIMULATED">SIMULATED</option>
        </select>
        <select
          value={form.direction}
          onChange={(e) => setForm({ ...form, direction: e.target.value as 'BUY' | 'SELL' })}
          className="rounded border border-borderSubtle bg-terminal px-2 py-1.5 text-white"
        >
          <option value="BUY">BUY</option>
          <option value="SELL">SELL</option>
        </select>
        <input
          value={form.entryPrice}
          onChange={(e) => setForm({ ...form, entryPrice: e.target.value })}
          placeholder="Entry"
          className="rounded border border-borderSubtle bg-terminal px-2 py-1.5 text-white font-mono"
        />
        <input
          value={form.stopLoss}
          onChange={(e) => setForm({ ...form, stopLoss: e.target.value })}
          placeholder="SL"
          className="rounded border border-borderSubtle bg-terminal px-2 py-1.5 text-white font-mono"
        />
        <input
          value={form.takeProfit}
          onChange={(e) => setForm({ ...form, takeProfit: e.target.value })}
          placeholder="TP"
          className="rounded border border-borderSubtle bg-terminal px-2 py-1.5 text-white font-mono"
        />
        <input
          value={form.lotSize}
          onChange={(e) => setForm({ ...form, lotSize: e.target.value })}
          placeholder="Lot"
          className="rounded border border-borderSubtle bg-terminal px-2 py-1.5 text-white font-mono"
        />
        <input
          value={form.notes}
          onChange={(e) => setForm({ ...form, notes: e.target.value })}
          placeholder="Notes"
          className="rounded border border-borderSubtle bg-terminal px-2 py-1.5 text-white"
        />
        <button
          type="submit"
          className="zodice-btn-gold px-3 py-1.5"
        >
          <Plus className="h-3.5 w-3.5" /> Record
        </button>
      </form>

      {/* Trades Table */}
      <div className="rounded-xl border border-borderSubtle bg-panel p-4 overflow-x-auto">
        <table className="w-full text-left text-xs font-mono">
          <thead className="border-b border-borderSubtle text-slate-500">
            <tr>
              <th className="py-2 pr-3">Source</th>
              <th className="py-2 pr-3">Dir</th>
              <th className="py-2 pr-3">Entry</th>
              <th className="py-2 pr-3">SL / TP</th>
              <th className="py-2 pr-3">Exit</th>
              <th className="py-2 pr-3">PnL</th>
              <th className="py-2 pr-3">Opened</th>
              <th className="py-2 pr-3">Closed</th>
              <th className="py-2 pr-3">Status</th>
              <th className="py-2">Action</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-borderSubtle/50">
            {visibleTrades.map((t) => (
              <tr key={t.id} className="hover:bg-panelHover">
                <td className="py-2 pr-3 text-gold">{t.source}</td>
                <td className={`py-2 pr-3 font-bold ${t.direction === 'BUY' ? 'text-bull-bright' : 'text-bear-bright'}`}>
                  {t.direction}
                </td>
                <td className="py-2 pr-3">{t.entryPrice.toFixed(2)}</td>
                <td className="py-2 pr-3 text-slate-400">
                  {t.stopLoss.toFixed(2)} / {t.takeProfit.toFixed(2)}
                </td>
                <td className="py-2 pr-3">{t.exitPrice !== null ? t.exitPrice.toFixed(2) : '--'}</td>
                <td
                  className={`py-2 pr-3 font-bold ${
                    (t.pnl ?? 0) >= 0 ? 'text-bull-bright' : 'text-bear-bright'
                  }`}
                >
                  {t.pnl !== null ? `$${t.pnl.toFixed(2)}` : '--'}
                </td>
                <td className="py-2 pr-3 text-slate-400">
                  {new Date(t.openedAt).toLocaleString()}
                </td>
                <td className="py-2 pr-3 text-slate-400">
                  {t.closedAt ? new Date(t.closedAt).toLocaleString() : 'Open'}
                </td>
                <td className="py-2 pr-3">{t.status}</td>
                <td className="py-2">
                  {t.status === 'OPEN' && (
                    closingId === t.id ? (
                      <div className="flex gap-1">
                        <input
                          value={exitPrice}
                          onChange={(e) => setExitPrice(e.target.value)}
                          placeholder="Exit price"
                          className="w-20 rounded border border-borderSubtle bg-terminal px-1.5 py-0.5 text-white"
                        />
                        <button
                          onClick={() => handleClose(t.id)}
                          className="rounded bg-bull px-2 py-0.5 text-obsidian font-bold"
                        >
                          Save
                        </button>
                      </div>
                    ) : (
                      <button
                        onClick={() => setClosingId(t.id)}
                        className="rounded border border-borderSubtle px-2 py-0.5 text-slate-300 hover:border-gold"
                      >
                        Close
                      </button>
                    )
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
};
