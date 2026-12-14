import React, { useState } from 'react';
import {
  Activity,
  AlertTriangle,
  Bitcoin,
  CheckCircle2,
  Newspaper,
  RefreshCw,
  ShieldAlert,
  TrendingDown,
  TrendingUp,
  Zap,
} from 'lucide-react';
import type {
  BtcOverviewPayload,
  Candle,
  SignalRecord,
  Timeframe,
} from '../../../shared/types';
import { CandlestickChart } from '../CandlestickChart';
import { api } from '../../services/api';
import { useTranslation } from '../../i18n/LanguageContext';

interface Props {
  btcOverview: BtcOverviewPayload | null;
  candlesByTf: Record<Timeframe, Candle[]>;
  btcSignals: SignalRecord[];
  onRefresh: () => void;
}

const TF_LIST: { id: Timeframe; label: string; title: string }[] = [
  { id: 'H1', label: '1H', title: 'BTC 1H Primary Direction' },
  { id: 'M15', label: '15M', title: 'BTC 15M Setup' },
  { id: 'M5', label: '5M', title: 'BTC 5M Confirmation' },
  { id: 'M1', label: '1M', title: 'BTC 1M Precision Entry' },
];

export const BtcIntelligenceWorkspace: React.FC<Props> = ({
  btcOverview,
  candlesByTf,
  btcSignals,
  onRefresh,
}) => {
  const { language, dict } = useTranslation();
  const [selectedTf, setSelectedTf] = useState<Timeframe>('M15');
  const [analyzing, setAnalyzing] = useState(false);
  const [refreshingNews, setRefreshingNews] = useState(false);

  const feed = btcOverview?.feedStatus;
  const tick = btcOverview?.tick;
  const sig = btcOverview?.latestSignal;
  const summary = btcOverview?.zodiceSummary;
  const perf = btcOverview?.signalPerformance;
  const news = btcOverview?.btcNews ?? [];
  const risk = btcOverview?.btcRisk;

  const isLive = feed?.feedStatus === 'LIVE';
  const price = tick?.last ?? tick?.bid ?? null;
  const chgPct = tick?.dailyChangePercent ?? null;

  const handleAnalyze = async () => {
    setAnalyzing(true);
    try {
      await api.analyzeNow('BTCUSDT');
      onRefresh();
    } finally {
      setAnalyzing(false);
    }
  };

  const handleRefreshNews = async () => {
    setRefreshingNews(true);
    try {
      await api.refreshBtcNews();
      onRefresh();
    } finally {
      setRefreshingNews(false);
    }
  };

  return (
    <div className="space-y-4">
      {/* Top BTCUSDT Header */}
      <div className="zodice-card p-5">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <div className="flex h-11 w-11 items-center justify-center rounded-xl border border-sky-500/40 bg-sky-500/15 text-sky-300">
              <Bitcoin className="h-6 w-6" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h2 className="text-lg font-black tracking-wide text-white">{dict.common.btcMarket}</h2>
                <span
                  className={`rounded-full border px-2.5 py-0.5 text-[10px] font-bold uppercase ${
                    isLive
                      ? 'border-bull/40 bg-bull/15 text-bull-bright'
                      : 'border-bear/40 bg-bear/15 text-bear-bright'
                  }`}
                >
                  {isLive ? dict.common.live : feed?.feedStatus ?? dict.common.disconnected}
                </span>
                <span className="rounded-full border border-borderSubtle bg-terminal px-2 py-0.5 text-[10px] text-slate-400">
                  24/7 CRYPTO
                </span>
              </div>
              <p className="text-xs text-slate-400">
                Source: {feed?.sourceName ?? 'TradingView (BINANCE:BTCUSDT)'} · 24h Vol:{' '}
                {feed?.volume24h ? `${feed.volume24h.toLocaleString(undefined, { maximumFractionDigits: 1 })} BTC` : '--'}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-4">
            <div className="text-right">
              <div className="text-2xl font-black font-mono text-white tabular-nums">
                {price !== null ? `$${price.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}` : 'DATA DISCONNECTED'}
              </div>
              <div className="flex items-center justify-end gap-2 text-xs font-mono">
                {chgPct !== null && (
                  <span className={chgPct >= 0 ? 'text-bull-bright' : 'text-bear-bright'}>
                    {chgPct >= 0 ? '+' : ''}
                    {chgPct.toFixed(2)}% (24h)
                  </span>
                )}
                {tick && <span className="text-slate-500">Spread ${tick.spread.toFixed(2)}</span>}
              </div>
            </div>

            <button
              onClick={handleAnalyze}
              disabled={analyzing}
              className="zodice-btn-gold px-4 py-2.5 text-xs uppercase tracking-wider"
            >
              <Zap className={`h-4 w-4 ${analyzing ? 'animate-pulse' : ''}`} />
              {analyzing ? dict.common.analyzing : `${dict.common.analyzeNow} (BTCUSDT)`}
            </button>
          </div>
        </div>

        {!isLive && (
          <div className="mt-3 flex items-center gap-2 rounded-xl border border-bear/40 bg-bear/10 px-3.5 py-2.5 text-xs text-bear-bright">
            <ShieldAlert className="h-4 w-4 shrink-0" />
            <span>
              <strong>DATA {feed?.feedStatus ?? 'DISCONNECTED'}:</strong>{' '}
              {feed?.errorMessage ?? 'Live BTCUSDT feed unavailable — actionable signals are disabled until live data recovers.'}
            </span>
          </div>
        )}
      </div>

      {/* Signal Plan + 4-TF Independent Modules */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
        {/* Active BTC Signal Card */}
        <div className="lg:col-span-5 zodice-card p-5 space-y-4">
          <div className="flex items-center justify-between">
            <span className="text-xs font-bold uppercase tracking-wider text-slate-400">
              BTCUSDT Signal Output
            </span>
            <span
              className={`rounded-lg border px-2.5 py-1 text-xs font-black ${
                sig?.decision === 'BUY'
                  ? 'border-bull/40 bg-bull/15 text-bull-bright'
                  : sig?.decision === 'SELL'
                    ? 'border-bear/40 bg-bear/15 text-bear-bright'
                    : 'border-gold/40 bg-gold/15 text-gold-bright'
              }`}
            >
              {sig?.tradeDecision ?? sig?.decision ?? 'WAIT'}
            </span>
          </div>

          <p className="text-xs text-slate-300 leading-relaxed">
            {(language === 'km' && sig?.explanationKm
              ? sig.explanationKm
              : sig?.explanation ?? summary?.explanation) ?? dict.common.wait}
          </p>

          {/* SMC + ICT Mandatory Confluence Pills (OB + CHoCH + FVG) */}
          {(() => {
            const smc = summary?.smcIctReport ?? sig?.smcIctReport;
            if (!smc) return null;
            const pill = (label: string, ok: boolean) => (
              <span
                className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[10px] font-mono font-bold ${
                  ok
                    ? 'border-bull/45 bg-bull/15 text-bull-bright'
                    : 'border-yellow-500/40 bg-yellow-500/10 text-yellow-300'
                }`}
              >
                {label} {ok ? '✓' : '✗'}
              </span>
            );
            return (
              <div className="rounded-xl border border-indigo-400/25 bg-terminal/80 p-2.5 text-[11px] space-y-1">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="font-bold text-cyan-300 mr-1">SMC + ICT:</span>
                  {pill('OB', smc.hasOrderBlock)}
                  {pill('CHoCH', smc.hasChoch)}
                  {pill('FVG', smc.hasFvg)}
                  {pill('SWEEP', smc.hasLiquiditySweep)}
                </div>
                <div className="text-slate-300">
                  {language === 'km' ? smc.summaryKm : smc.summaryEn}
                </div>
              </div>
            );
          })()}

          <div className="grid grid-cols-2 gap-2.5 text-xs font-mono">
            <div className="rounded-xl border border-borderSubtle bg-terminal p-3">
              <div className="text-[10px] text-slate-500">{dict.signals.entryZone}</div>
              <div className="mt-1 font-bold text-white">
                {sig && (sig.decision === 'BUY' || sig.decision === 'SELL')
                  ? `$${sig.entryZoneLow.toFixed(2)} – $${sig.entryZoneHigh.toFixed(2)}`
                  : 'WAIT'}
              </div>
            </div>
            <div className="rounded-xl border border-borderSubtle bg-terminal p-3">
              <div className="text-[10px] text-slate-500">STOP LOSS</div>
              <div className="mt-1 font-bold text-bear-bright">
                {sig && sig.stopLoss > 0 ? `$${sig.stopLoss.toFixed(2)}` : 'N/A'}
              </div>
            </div>
            <div className="rounded-xl border border-borderSubtle bg-terminal p-3">
              <div className="text-[10px] text-slate-500">TP1 / TP2 / TP3</div>
              <div className="mt-1 font-bold text-bull-bright">
                {sig && sig.tp1 > 0
                  ? `$${sig.tp1.toFixed(0)} / $${sig.tp2.toFixed(0)} / $${sig.tp3.toFixed(0)}`
                  : 'N/A'}
              </div>
            </div>
            <div className="rounded-xl border border-borderSubtle bg-terminal p-3">
              <div className="text-[10px] text-slate-500">EVIDENCE · R:R</div>
              <div className="mt-1 font-bold text-gold-bright">
                {sig?.evidenceScore ?? 0}/100 · {sig && sig.rr1 > 0 ? `1:${sig.rr1}` : 'N/A'}
              </div>
            </div>
          </div>

          {risk && (
            <div className="rounded-xl border border-borderSubtle bg-terminal/80 p-3 text-[11px] text-slate-400 space-y-1">
              <div className="flex justify-between">
                <span>SL Distance / ATR</span>
                <span className="font-mono text-white">
                  ${risk.stopDistanceUsd.toFixed(2)} ({risk.stopDistancePct}%) · ATR ${risk.atrDistance.toFixed(2)}
                </span>
              </div>
              <div className="flex justify-between">
                <span>Est. Exchange Fee + Slippage</span>
                <span className="font-mono text-white">{risk.estimatedFeeAndSlippagePct}%</span>
              </div>
              {risk.netRiskReward1 !== undefined && (
                <div className="flex justify-between">
                  <span>{dict.signals.netRr}</span>
                  <span className="font-mono text-cyan-300">1:{risk.netRiskReward1}</span>
                </div>
              )}
            </div>
          )}

          {btcOverview?.btcIntelligence && (
            <div className="rounded-xl border border-sky-400/30 bg-sky-950/20 p-3 text-[11px] space-y-1.5">
              <div className="flex items-center justify-between font-bold text-cyan-300">
                <span>{dict.v3.btcIntelTitle}</span>
                <span>{btcOverview.btcIntelligence.bias} ({btcOverview.btcIntelligence.score}/100)</span>
              </div>
              <div className="grid grid-cols-2 gap-1.5 font-mono text-[10px] text-slate-300">
                <div>{dict.v3.fundingRate}: {btcOverview.btcIntelligence.fundingRatePct !== null ? `${btcOverview.btcIntelligence.fundingRatePct}%` : '--'}</div>
                <div>{dict.v3.openInterest}: {btcOverview.btcIntelligence.openInterestBtc !== null ? `${btcOverview.btcIntelligence.openInterestBtc.toLocaleString()} BTC` : '--'}</div>
                <div>{dict.v3.spotFuturesBasis}: {btcOverview.btcIntelligence.spotFuturesBasisPct !== null ? `${btcOverview.btcIntelligence.spotFuturesBasisPct}%` : '--'}</div>
                <div>{dict.v3.orderbookImbalance}: {btcOverview.btcIntelligence.orderBookImbalancePct !== null ? `${btcOverview.btcIntelligence.orderBookImbalancePct}%` : '--'}</div>
              </div>
              <p className="text-slate-300">
                {language === 'km' ? btcOverview.btcIntelligence.reasoningKm : btcOverview.btcIntelligence.reasoningEn}
              </p>
            </div>
          )}

          {sig?.rejectionReasons && sig.rejectionReasons.length > 0 && (
            <div className="rounded-xl border border-yellow-500/30 bg-yellow-500/10 p-3 text-xs text-yellow-200 space-y-1">
              <div className="font-bold flex items-center gap-1.5">
                <AlertTriangle className="h-3.5 w-3.5" /> Invalidation / Wait Reasons
              </div>
              {sig.rejectionReasons.map((r, i) => (
                <div key={i}>• {r}</div>
              ))}
            </div>
          )}
        </div>

        {/* 6 Independent BTC Timeframe Panels */}
        <div className="lg:col-span-7 grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3">
          {TF_LIST.map((tf) => {
            const mod = summary?.timeframeModules?.[tf.id];
            const state = summary?.timeframeStates?.[tf.id];
            const dir = mod?.direction ?? state?.bias ?? 'WAIT';
            return (
              <div
                key={tf.id}
                onClick={() => setSelectedTf(tf.id)}
                className={`zodice-card p-3.5 cursor-pointer transition ${
                  selectedTf === tf.id ? 'border-sky-500/70 bg-panelHover/40' : ''
                }`}
              >
                <div className="flex items-center justify-between">
                  <span className="text-xs font-bold text-white">{tf.title}</span>
                  <span
                    className={`rounded px-2 py-0.5 text-[10px] font-black ${
                      dir === 'BUY'
                        ? 'bg-bull/20 text-bull-bright'
                        : dir === 'SELL'
                          ? 'bg-bear/20 text-bear-bright'
                          : 'bg-slate-800 text-slate-300'
                    }`}
                  >
                    {mod?.outputLabel ?? dir}
                  </span>
                </div>
                <div className="mt-1 text-[10px] font-mono text-sky-300/80">
                  {mod?.timeframeState ?? 'WAIT'} · {mod?.dataFreshness ?? 'UNAVAILABLE'} · Conf {mod?.confidence ?? 0}%
                </div>
                <div className="mt-2 space-y-1 text-[11px] text-slate-300">
                  {(mod?.evidence ?? [state?.summary ?? 'Analyzing...']).slice(0, 2).map((e, idx) => (
                    <div key={idx} className="flex items-start gap-1.5">
                      <CheckCircle2 className="h-3 w-3 mt-0.5 shrink-0 text-gold" />
                      <span>{e}</span>
                    </div>
                  ))}
                  {mod?.blockers && mod.blockers.length > 0 && (
                    <div className="text-yellow-300/90 text-[10px] mt-1">
                      Blocker: {mod.blockers[0]}
                    </div>
                  )}
                </div>
                {mod?.keyLevels && mod.keyLevels.length > 0 && (
                  <div className="mt-2 flex flex-wrap gap-1">
                    {mod.keyLevels.slice(0, 2).map((lvl, idx) => (
                      <span
                        key={idx}
                        className="rounded bg-terminal px-1.5 py-0.5 font-mono text-[10px] text-slate-400"
                      >
                        {lvl}
                      </span>
                    ))}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>

      {/* Live BTCUSDT Chart */}
      <div className="zodice-card p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-xs font-bold text-white">
            <Activity className="h-4 w-4 text-gold" />
            BTCUSDT Live Structure Chart ({selectedTf})
          </div>
          <div className="flex gap-1">
            {TF_LIST.map((tf) => (
              <button
                key={tf.id}
                onClick={() => setSelectedTf(tf.id)}
                className={`rounded-lg px-2.5 py-1 text-xs font-bold ${
                  selectedTf === tf.id
                    ? 'bg-gold text-obsidian'
                    : 'bg-terminal text-slate-400 hover:text-white'
                }`}
              >
                {tf.label}
              </button>
            ))}
          </div>
        </div>
        <CandlestickChart
          candles={candlesByTf[selectedTf] ?? []}
          timeframe={selectedTf}
          indicators={btcOverview?.indicators[selectedTf] ?? null}
          analysis={btcOverview?.analysis[selectedTf] ?? null}
          signal={sig ?? null}
          sessions={null}
          overlays={{
            ema20: true,
            ema50: true,
            ema100: false,
            ema200: true,
            bollinger: false,
            vwap: true,
            orderBlocks: true,
            fvg: true,
            liquidity: true,
            srZones: true,
            structureLabels: true,
            tradePlan: true,
            sessionLevels: false,
          }}
          height={400}
        />
      </div>

      {/* BTC Performance + BTC News Split */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
        <div className="lg:col-span-5 zodice-card p-4 space-y-3">
          <div className="flex items-center justify-between">
            <h3 className="text-xs font-bold uppercase tracking-wider text-white">
              BTCUSDT Signal Performance (Closed Only)
            </h3>
            <span className="text-[11px] font-mono text-gold">
              {perf?.resolvedSignals ?? 0} closed / {perf?.totalSignals ?? 0} total
            </span>
          </div>
          <div className="grid grid-cols-3 gap-2 text-center text-xs">
            <div className="rounded-xl bg-terminal p-2.5">
              <div className="text-[10px] text-slate-500">WIN RATE</div>
              <div className="mt-1 font-mono font-bold text-white">{perf?.winRate ?? 0}%</div>
            </div>
            <div className="rounded-xl bg-terminal p-2.5">
              <div className="text-[10px] text-slate-500">NET R</div>
              <div
                className={`mt-1 font-mono font-bold ${(perf?.totalRAtTp1 ?? 0) >= 0 ? 'text-bull-bright' : 'text-bear-bright'}`}
              >
                {(perf?.totalRAtTp1 ?? 0) >= 0 ? '+' : ''}
                {perf?.totalRAtTp1 ?? 0}R
              </div>
            </div>
            <div className="rounded-xl bg-terminal p-2.5">
              <div className="text-[10px] text-slate-500">PROFIT FACTOR</div>
              <div className="mt-1 font-mono font-bold text-gold-bright">
                {perf?.profitFactor ?? 0}
              </div>
            </div>
          </div>
          <div className="space-y-1.5 max-h-52 overflow-y-auto">
            {btcSignals.slice(0, 6).map((s) => (
              <div
                key={s.id}
                className="flex items-center justify-between rounded-lg bg-terminal px-3 py-2 text-[11px]"
              >
                <div className="flex items-center gap-2">
                  {s.decision === 'BUY' ? (
                    <TrendingUp className="h-3.5 w-3.5 text-bull-bright" />
                  ) : s.decision === 'SELL' ? (
                    <TrendingDown className="h-3.5 w-3.5 text-bear-bright" />
                  ) : (
                    <Activity className="h-3.5 w-3.5 text-slate-400" />
                  )}
                  <span className="font-bold text-white">{s.tradeDecision ?? s.decision}</span>
                  {s.entryPrice > 0 && (
                    <span className="font-mono text-slate-400">@ ${s.entryPrice.toFixed(2)}</span>
                  )}
                </div>
                <span className="font-mono text-slate-400">{s.status}</span>
              </div>
            ))}
          </div>
        </div>

        <div className="lg:col-span-7 zodice-card p-4 space-y-3">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <Newspaper className="h-4 w-4 text-gold" />
              <h3 className="text-xs font-bold uppercase tracking-wider text-white">
                BTC &amp; Macro News Intelligence
              </h3>
            </div>
            <button
              onClick={handleRefreshNews}
              disabled={refreshingNews}
              className="zodice-btn-ghost px-2.5 py-1 text-[11px]"
            >
              <RefreshCw className={`h-3 w-3 ${refreshingNews ? 'animate-spin' : ''}`} />
              Refresh
            </button>
          </div>
          <div className="space-y-2 max-h-64 overflow-y-auto">
            {news.length === 0 ? (
              <div className="py-6 text-center text-xs text-slate-500">
                Fetching verified BTC &amp; US macro news...
              </div>
            ) : (
              news.slice(0, 10).map((item) => (
                <div key={item.id} className="rounded-xl border border-borderSubtle bg-terminal p-3 text-xs space-y-1">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-semibold text-white">{item.title}</span>
                    <div className="flex items-center gap-1.5">
                      <span
                        className={`rounded px-1.5 py-0.5 text-[10px] font-bold ${
                          item.sentiment === 'BULLISH'
                            ? 'bg-bull/20 text-bull-bright'
                            : item.sentiment === 'BEARISH'
                              ? 'bg-bear/20 text-bear-bright'
                              : 'bg-slate-800 text-slate-400'
                        }`}
                      >
                        {item.sentiment}
                      </span>
                      <span className="rounded bg-panel px-1.5 py-0.5 text-[10px] text-slate-300">
                        {item.verified ? 'VERIFIED' : 'UNCONFIRMED'}
                      </span>
                    </div>
                  </div>
                  <div className="text-[11px] text-slate-400">
                    {item.source} · {item.category} · {item.relevanceToBtc}
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
