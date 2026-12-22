import React, { useCallback, useEffect, useState } from 'react';
import {
  Brain,
  Calendar,
  CalendarDays,
  CheckCircle2,
  RefreshCw,
  TrendingDown,
  TrendingUp,
  XCircle,
} from 'lucide-react';
import type {
  DailyReportPayload,
  MarketSymbol,
  TradeReviewReport,
  WeeklyDayBucket,
  WeeklyReportPayload,
} from '../../../shared/types';
import { api } from '../../services/api';
import { useTranslation } from '../../i18n/LanguageContext';

interface Props {
  initialMode: 'daily' | 'weekly' | 'review';
  timezone: 'UTC' | 'GMT+7';
}

export const ReportsReviewWorkspace: React.FC<Props> = ({ initialMode, timezone }) => {
  const { dict } = useTranslation();
  const [mode, setMode] = useState<'daily' | 'weekly' | 'review'>(initialMode);
  const [symbolFilter, setSymbolFilter] = useState<'ALL' | MarketSymbol>('ALL');
  const [dirFilter, setDirFilter] = useState<'ALL' | 'BUY' | 'SELL'>('ALL');
  const [outcomeFilter, setOutcomeFilter] = useState<'ALL' | 'WIN' | 'LOSS'>('ALL');
  const [daily, setDaily] = useState<DailyReportPayload | null>(null);
  const [weekly, setWeekly] = useState<WeeklyReportPayload | null>(null);
  const [review, setReview] = useState<TradeReviewReport | null>(null);
  const [selectedDay, setSelectedDay] = useState<WeeklyDayBucket | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  useEffect(() => {
    setMode(initialMode);
  }, [initialMode]);

  const loadReports = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const [d, w, r] = await Promise.all([
        api.getDailyReport({ tz: timezone, symbol: symbolFilter, direction: dirFilter }),
        api.getWeeklyReport({
          tz: timezone,
          symbol: symbolFilter,
          direction: dirFilter,
          outcome: outcomeFilter,
        }),
        api.getTradeReview(symbolFilter),
      ]);
      setDaily(d);
      setWeekly(w);
      setReview(r);
      setSelectedDay((prev) =>
        prev ? w.days.find((day) => day.date === prev.date) ?? w.days[0] : w.days.find((day) => day.totalCompleted > 0) ?? w.days[0]
      );
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : 'Unable to load reports right now.');
    } finally {
      setLoading(false);
    }
  }, [timezone, symbolFilter, dirFilter, outcomeFilter]);

  useEffect(() => {
    void loadReports();
  }, [loadReports]);

  return (
    <div className="space-y-4">
      {loadError && (
        <div className="zodice-card border border-amber-400/35 bg-amber-500/10 px-4 py-3 text-xs text-amber-200">
          {loadError}
        </div>
      )}
      {/* Header & Filters */}
      <div className="zodice-card flex flex-wrap items-center justify-between gap-3 p-4">
        <div className="flex flex-wrap items-center gap-2">
          <button
            onClick={() => setMode('daily')}
            className={`zodice-btn px-3 py-1.5 text-xs ${mode === 'daily' ? 'zodice-btn-gold' : 'zodice-btn-ghost'}`}
          >
            <Calendar className="h-3.5 w-3.5" /> {dict.reports.dailyTitle}
          </button>
          <button
            onClick={() => setMode('weekly')}
            className={`zodice-btn px-3 py-1.5 text-xs ${mode === 'weekly' ? 'zodice-btn-gold' : 'zodice-btn-ghost'}`}
          >
            <CalendarDays className="h-3.5 w-3.5" /> {dict.reports.weeklyTitle}
          </button>
          <button
            onClick={() => setMode('review')}
            className={`zodice-btn px-3 py-1.5 text-xs ${mode === 'review' ? 'zodice-btn-gold' : 'zodice-btn-ghost'}`}
          >
            <Brain className="h-3.5 w-3.5" /> {dict.reports.reviewTitle}
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-2 text-xs">
          <select
            value={symbolFilter}
            onChange={(e) => setSymbolFilter(e.target.value as 'ALL' | MarketSymbol)}
            className="zodice-input py-1.5"
          >
            <option value="ALL">{dict.common.all} (XAUUSD)</option>
            <option value="XAUUSD">{dict.common.goldMarket}</option>
          </select>
          <select
            value={dirFilter}
            onChange={(e) => setDirFilter(e.target.value as 'ALL' | 'BUY' | 'SELL')}
            className="zodice-input py-1.5"
          >
            <option value="ALL">BUY + SELL</option>
            <option value="BUY">{dict.common.buy}</option>
            <option value="SELL">{dict.common.sell}</option>
          </select>
          {mode === 'weekly' && (
            <select
              value={outcomeFilter}
              onChange={(e) => setOutcomeFilter(e.target.value as 'ALL' | 'WIN' | 'LOSS')}
              className="zodice-input py-1.5"
            >
              <option value="ALL">{dict.common.all}</option>
              <option value="WIN">{dict.common.win}</option>
              <option value="LOSS">{dict.common.loss}</option>
            </select>
          )}
          <button onClick={loadReports} disabled={loading} className="zodice-btn-ghost px-2.5 py-1.5">
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
          </button>
        </div>
      </div>

      {/* DAILY REPORT */}
      {mode === 'daily' && daily && (
        <div className="space-y-4">
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 lg:grid-cols-6 text-xs">
            <div className="zodice-card p-3.5">
              <div className="text-[10px] text-slate-400">{dict.reports.date} ({daily.timezone})</div>
              <div className="mt-1 font-mono font-bold text-white">{daily.date}</div>
              <div className="text-[10px] text-slate-500">{daily.openCount} {dict.reports.openTrades}</div>
            </div>
            <div className="zodice-card p-3.5">
              <div className="text-[10px] text-slate-400">{dict.reports.totalCompleted}</div>
              <div className="mt-1 font-mono font-bold text-white">
                {daily.totalCompleted} ({daily.wins}W / {daily.losses}L)
              </div>
              <div className="text-[10px] text-slate-500">
                TP1:{daily.tp1Hits} TP2:{daily.tp2Hits} TP3:{daily.tp3Hits} SL:{daily.slHits}
              </div>
            </div>
            <div className="zodice-card p-3.5">
              <div className="text-[10px] text-slate-400">{dict.reports.winRate}</div>
              <div className="mt-1 font-mono font-bold text-gold-bright">{daily.winRate}%</div>
              <div className="text-[10px] text-slate-500">
                CI {daily.winRateCiLow}–{daily.winRateCiHigh}%
              </div>
            </div>
            <div className="zodice-card p-3.5">
              <div className="text-[10px] text-slate-400">{dict.reports.realizedR}</div>
              <div
                className={`mt-1 font-mono font-bold ${daily.realizedR >= 0 ? 'text-bull-bright' : 'text-bear-bright'}`}
              >
                {daily.realizedR >= 0 ? '+' : ''}
                {daily.realizedR}R
              </div>
              <div className="text-[10px] text-slate-500">PF {daily.profitFactor}</div>
            </div>
            <div className="zodice-card p-3.5">
              <div className="text-[10px] text-slate-400">BUY / SELL</div>
              <div className="mt-1 font-mono font-bold text-white">
                B:{daily.buyWins}/{daily.buyTotal} · S:{daily.sellWins}/{daily.sellTotal}
              </div>
              <div className="text-[10px] text-slate-500">Avg R:R 1:{daily.averageRR}</div>
            </div>
            <div className="zodice-card p-3.5">
              <div className="text-[10px] text-slate-400">XAUUSD</div>
              <div className="mt-1 font-mono font-bold text-white">
                X:{daily.xauusdWins}/{daily.xauusdTotal}
              </div>
              <div className="text-[10px] text-slate-500">Max DD -{daily.maxDrawdownR}R</div>
            </div>
          </div>

          <div className="zodice-card p-4 overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-borderSubtle text-slate-400">
                <tr>
                  <th className="py-2 pr-3">Market</th>
                  <th className="py-2 pr-3">Dir</th>
                  <th className="py-2 pr-3">Entry</th>
                  <th className="py-2 pr-3">SL</th>
                  <th className="py-2 pr-3">TP1</th>
                  <th className="py-2 pr-3">Score</th>
                  <th className="py-2 pr-3">Status</th>
                  <th className="py-2">Realized R</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-borderSubtle/50 font-mono">
                {daily.trades.length === 0 ? (
                  <tr>
                    <td colSpan={8} className="py-6 text-center text-slate-500">
                      {dict.reports.emptyCompleted} ({daily.date}).
                    </td>
                  </tr>
                ) : (
                  daily.trades.map((t) => (
                    <tr key={t.id} className="hover:bg-panelHover">
                      <td className="py-2 pr-3 font-bold text-white">{t.symbol}</td>
                      <td
                        className={`py-2 pr-3 font-bold ${t.direction === 'BUY' ? 'text-bull-bright' : 'text-bear-bright'}`}
                      >
                        {t.direction} ({t.entryType})
                      </td>
                      <td className="py-2 pr-3">${t.entryPrice.toFixed(2)}</td>
                      <td className="py-2 pr-3 text-bear-bright">${t.stopLoss.toFixed(2)}</td>
                      <td className="py-2 pr-3 text-bull-bright">${t.tp1.toFixed(2)}</td>
                      <td className="py-2 pr-3 text-gold-bright">{t.evidenceScore}/100</td>
                      <td className="py-2 pr-3">{t.status}</td>
                      <td
                        className={`py-2 font-bold ${t.realizedR > 0 ? 'text-bull-bright' : t.realizedR < 0 ? 'text-bear-bright' : 'text-slate-400'}`}
                      >
                        {t.realizedR > 0 ? `+${t.realizedR}R` : t.realizedR < 0 ? `${t.realizedR}R` : '0R'}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* 7-DAY REPORT */}
      {mode === 'weekly' && weekly && (
        <div className="space-y-4">
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 lg:grid-cols-6 text-xs">
            <div className="zodice-card p-3.5">
              <div className="text-[10px] text-slate-400">WEEK ({weekly.timezone})</div>
              <div className="mt-1 font-mono font-bold text-white text-[11px]">
                {weekly.weekStartDate} → {weekly.weekEndDate}
              </div>
            </div>
            <div className="zodice-card p-3.5">
              <div className="text-[10px] text-slate-400">COMPLETED (W/L)</div>
              <div className="mt-1 font-mono font-bold text-white">
                {weekly.totalCompleted} ({weekly.wins}W / {weekly.losses}L)
              </div>
            </div>
            <div className="zodice-card p-3.5">
              <div className="text-[10px] text-slate-400">WEEKLY WIN RATE</div>
              <div className="mt-1 font-mono font-bold text-gold-bright">{weekly.winRate}%</div>
              <div className="text-[10px] text-slate-500">
                CI {weekly.winRateCiLow}–{weekly.winRateCiHigh}%
              </div>
            </div>
            <div className="zodice-card p-3.5">
              <div className="text-[10px] text-slate-400">WEEKLY NET R</div>
              <div
                className={`mt-1 font-mono font-bold ${weekly.realizedR >= 0 ? 'text-bull-bright' : 'text-bear-bright'}`}
              >
                {weekly.realizedR >= 0 ? '+' : ''}
                {weekly.realizedR}R
              </div>
              <div className="text-[10px] text-slate-500">PF {weekly.profitFactor} · Exp {weekly.expectancyR}R</div>
            </div>
            <div className="zodice-card p-3.5">
              <div className="text-[10px] text-slate-400">BEST / WORST DAY</div>
              <div className="mt-1 font-mono text-[11px] text-white">
                {weekly.bestDay ? `${weekly.bestDay.dayName} (+${weekly.bestDay.realizedR}R)` : '--'} /{' '}
                {weekly.worstDay ? `${weekly.worstDay.dayName} (${weekly.worstDay.realizedR}R)` : '--'}
              </div>
            </div>
            <div className="zodice-card p-3.5">
              <div className="text-[10px] text-slate-400">MAX WEEKLY DD</div>
              <div className="mt-1 font-mono font-bold text-bear-bright">-{weekly.maxDrawdownR}R</div>
            </div>
          </div>

          {/* Monday–Sunday Cards + Bar Chart */}
          <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-7">
            {weekly.days.map((d) => {
              const isSelected = selectedDay?.date === d.date;
              return (
                <button
                  key={d.date}
                  onClick={() => setSelectedDay(d)}
                  className={`zodice-card p-3 text-left transition ${
                    isSelected ? 'border-gold bg-panelHover/60' : 'hover:border-gold/40'
                  }`}
                >
                  <div className="flex items-center justify-between text-xs font-bold">
                    <span className="text-white">{d.dayName}</span>
                    <span className="text-[10px] font-mono text-slate-500">{d.date.slice(5)}</span>
                  </div>
                  <div
                    className={`mt-1.5 font-mono text-sm font-black ${
                      d.realizedR > 0
                        ? 'text-bull-bright'
                        : d.realizedR < 0
                          ? 'text-bear-bright'
                          : 'text-slate-400'
                    }`}
                  >
                    {d.realizedR > 0 ? `+${d.realizedR}R` : `${d.realizedR}R`}
                  </div>
                  <div className="mt-1 text-[10px] font-mono text-slate-400">
                    {d.wins}W / {d.losses}L · {d.winRate}%
                  </div>
                </button>
              );
            })}
          </div>

          {/* Selected Day Breakdown */}
          {selectedDay && (
            <div className="zodice-card p-4 space-y-2">
              <div className="flex items-center justify-between text-xs">
                <span className="font-bold text-gold">
                  {selectedDay.dayName} ({selectedDay.date}) Trades — {selectedDay.totalCompleted} Completed
                </span>
                <span className="font-mono text-slate-400">
                  BUY {selectedDay.buyWins}W/{selectedDay.buyLosses}L · SELL {selectedDay.sellWins}W/{selectedDay.sellLosses}L
                </span>
              </div>
              {selectedDay.trades.length === 0 ? (
                <div className="py-4 text-center text-xs text-slate-500">No completed trades on {selectedDay.date}.</div>
              ) : (
                <div className="space-y-1.5">
                  {selectedDay.trades.map((t) => (
                    <div
                      key={t.id}
                      className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-terminal px-3 py-2 text-xs font-mono"
                    >
                      <div className="flex items-center gap-2">
                        {t.direction === 'BUY' ? (
                          <TrendingUp className="h-3.5 w-3.5 text-bull-bright" />
                        ) : (
                          <TrendingDown className="h-3.5 w-3.5 text-bear-bright" />
                        )}
                        <span className="font-bold text-white">{t.symbol}</span>
                        <span>{t.direction} @ ${t.entryPrice.toFixed(2)}</span>
                      </div>
                      <div className="flex items-center gap-3">
                        <span className="text-slate-400">{t.status}</span>
                        <span className={t.realizedR >= 0 ? 'text-bull-bright font-bold' : 'text-bear-bright font-bold'}>
                          {t.realizedR >= 0 ? `+${t.realizedR}R` : `${t.realizedR}R`}
                        </span>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* AI LEARNING & TRADE REVIEW */}
      {mode === 'review' && review && (
        <div className="space-y-4">
          <div className="zodice-card p-4 text-xs text-slate-300 flex flex-wrap items-center justify-between gap-2">
            <div>
              <strong className="text-gold">AI Trade Review:</strong> {review.learningNote}
            </div>
            <div className="font-mono text-white">
              {review.totalWins}W / {review.totalLosses}L ({review.winRate}%)
            </div>
          </div>

          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            <div className="zodice-card p-4 space-y-2.5">
              <div className="flex items-center gap-2 text-xs font-bold text-bull-bright">
                <CheckCircle2 className="h-4 w-4" /> Winning Setups Analysis
              </div>
              {review.recentWins.length === 0 ? (
                <div className="text-xs text-slate-500 py-4">No completed wins recorded yet.</div>
              ) : (
                review.recentWins.map((w) => (
                  <div key={w.signalId} className="rounded-xl bg-terminal p-3 text-xs space-y-1">
                    <div className="flex justify-between font-mono font-bold text-bull-bright">
                      <span>{w.symbol} {w.direction} · {w.status}</span>
                      <span>+{w.realizedR}R</span>
                    </div>
                    <p className="text-slate-300">{w.summary}</p>
                  </div>
                ))
              )}
            </div>

            <div className="zodice-card p-4 space-y-2.5">
              <div className="flex items-center gap-2 text-xs font-bold text-bear-bright">
                <XCircle className="h-4 w-4" /> Loss Root-Cause Breakdown ({review.lossAnalysis.topCause ?? 'NONE'})
              </div>
              {review.lossAnalysis.clusterWarnings && review.lossAnalysis.clusterWarnings.length > 0 && (
                <div className="rounded-lg border border-bear/40 bg-bear/10 p-2.5 text-[11px] text-bear-bright">
                  <strong>{dict.reports.lossClusterWarning}:</strong> {review.lossAnalysis.clusterWarnings[0]}
                </div>
              )}
              {review.lossAnalysis.recentDiagnoses.length === 0 ? (
                <div className="text-xs text-slate-500 py-4">{dict.reports.emptyCompleted}</div>
              ) : (
                review.lossAnalysis.recentDiagnoses.map((l) => (
                  <div key={l.signalId} className="rounded-xl bg-terminal p-3 text-xs space-y-1">
                    <div className="flex justify-between font-mono font-bold text-bear-bright">
                      <span>{l.direction} @ ${l.entryPrice.toFixed(2)}</span>
                      <span>{l.cause}</span>
                    </div>
                    <p className="text-slate-300">{l.summary}</p>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
