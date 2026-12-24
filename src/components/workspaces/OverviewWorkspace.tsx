import React, { useState } from 'react';
import {
  Activity,
  AlertTriangle,
  ArrowDownRight,
  ArrowUpRight,
  Clock,
  Globe,
  Layers,
  Newspaper,
  Radio,
  ShieldCheck,
  Zap,
} from 'lucide-react';
import type { SignalRecord, SystemOverviewPayload, Timeframe, WorkspaceId } from '../../../shared/types';
import { InstitutionalIntelligencePanel } from '../InstitutionalIntelligencePanel';
import { ZodiceSignalCard } from '../ZodiceSignalCard';
import { useTranslation } from '../../i18n/LanguageContext';

interface Props {
  overview: SystemOverviewPayload;
  signals?: SignalRecord[];
  onNavigate: (tab: WorkspaceId) => void;
  onAnalyzeNow: () => void;
  analyzing: boolean;
}

export const OverviewWorkspace: React.FC<Props> = ({
  overview,
  signals = [],
  onNavigate,
  onAnalyzeNow,
  analyzing,
}) => {
  const { language, dict } = useTranslation();
  const { tick, tvStatus, analysis, latestSignal, upcomingEvents, macro, sessions, newsRisk } =
    overview;
  const [selectedTf, setSelectedTf] = useState<Timeframe>('M15');
  const nextEvent = upcomingEvents[0] || null;
  const activeSession = sessions.sessions.find((s) => s.isOpen);

  const badgeColor = (bias?: string) => {
    if (bias === 'BUY' || bias === 'BULLISH' || bias === 'BULLISH GOLD')
      return 'bg-bull/15 text-bull-bright border-bull/30';
    if (bias === 'SELL' || bias === 'BEARISH' || bias === 'BEARISH GOLD')
      return 'bg-bear/15 text-bear-bright border-bear/30';
    return 'bg-yellow-500/10 text-yellow-300 border-yellow-500/30';
  };

  return (
    <div className="space-y-4">
      {/* Main Galaxy Command Center Header */}
      <div className="zodice-card flex flex-wrap items-center justify-between gap-3 px-5 py-3.5">
        <div>
          <div className="text-xs font-black tracking-widest text-transparent bg-clip-text bg-gradient-to-r from-violet-300 via-cyan-200 to-gold-bright uppercase">
            {dict.appTitle} — {dict.appSubtitle}
          </div>
          <div className="text-[11px] text-slate-400">
            4H Swing → 1H Primary → 30M Structure → 15M Setup → 5M Entry
          </div>
        </div>
        <div className="flex items-center gap-2 text-xs font-mono">
          {tvStatus.feedStatus === 'DISCONNECTED' || tvStatus.feedStatus === 'STALE' || !tick ? (
            <span className="rounded-full border border-bear/50 bg-bear/15 px-3 py-1 font-bold text-bear-bright">
              {dict.errors.staleFeed}
            </span>
          ) : (
            <span className="rounded-full border border-bull/40 bg-bull/15 px-3 py-1 font-bold text-bull-bright">
              {dict.common.sourceTradingViewOnly} · {dict.common.live}
            </span>
          )}
        </div>
      </div>

      {/* ZODICE Hybrid Intelligence Engine Status Strip */}
      {overview.zodiceSummary?.hybridEngineStatus && (
        <div className="zodice-fluid-kpi text-[11px] font-mono">
          <div className="rounded-xl border border-gold/25 bg-panel/75 px-3 py-2">
            <div className="text-[10px] text-slate-400">CORE ENGINE</div>
            <div className="font-bold text-gold-bright truncate">{overview.zodiceSummary.hybridEngineStatus.coreEngine}</div>
          </div>
          <div className="rounded-xl border border-borderSubtle bg-panel/75 px-3 py-2">
            <div className="text-[10px] text-slate-400">AI REASONING</div>
            <div
              className={`font-bold ${
                overview.zodiceSummary.hybridEngineStatus.aiReasoning === 'Connected'
                  ? 'text-bull-bright'
                  : overview.zodiceSummary.hybridEngineStatus.aiReasoning === 'Active (Local)'
                    ? 'text-cyan-300'
                    : 'text-slate-400'
              }`}
            >
              {overview.zodiceSummary.hybridEngineStatus.aiReasoning}
            </div>
          </div>
          <div className="rounded-xl border border-borderSubtle bg-panel/75 px-3 py-2">
            <div className="text-[10px] text-slate-400">NEWS INTELLIGENCE</div>
            <div className={`font-bold ${overview.zodiceSummary.hybridEngineStatus.newsIntelligence === 'Connected' ? 'text-cyan-300' : 'text-yellow-300'}`}>
              {overview.zodiceSummary.hybridEngineStatus.newsIntelligence}
            </div>
          </div>
          <div className="rounded-xl border border-borderSubtle bg-panel/75 px-3 py-2">
            <div className="text-[10px] text-slate-400">SIGNAL VALIDATION</div>
            <div className={`font-bold ${
              overview.zodiceSummary.hybridEngineStatus.signalValidation === 'Passed'
                ? 'text-bull-bright'
                : overview.zodiceSummary.hybridEngineStatus.signalValidation === 'Rejected'
                  ? 'text-bear-bright'
                  : 'text-amber-300'
            }`}>
              {overview.zodiceSummary.hybridEngineStatus.signalValidation}
            </div>
          </div>
        </div>
      )}

      {/* XAUUSD Market Cosmic Strip + Today/7-Day Performance */}
      <div className="zodice-fluid-grid-wide">
        <div className="zodice-card-gold p-4 flex flex-col justify-between gap-2">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <span className="rounded-md bg-gold/20 border border-gold/40 px-2 py-0.5 font-black text-gold-bright shrink-0">
              {dict.common.goldMarket}
            </span>
            <span className="font-mono text-[11px] text-slate-300">
              {tvStatus.tvSymbol} · <strong>{tvStatus.feedStatus}</strong>
              {tick?.time ? ` (${new Date(tick.time).toLocaleTimeString()})` : ''} · Dir:{' '}
              <strong className="text-gold-bright">{overview.zodiceSummary?.marketDirection ?? 'NEUTRAL'}</strong>
            </span>
          </div>
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <div className="text-2xl font-black font-mono text-white tabular-nums">
              {tick ? `$${tick.last.toFixed(2)}` : '--.--'}
            </div>
            <span className={`rounded border px-2 py-0.5 text-xs font-bold ${badgeColor(latestSignal?.decision)}`}>
              {latestSignal?.tradeDecision ?? latestSignal?.decision ?? 'WAIT'}
            </span>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono text-slate-400 border-t border-indigo-400/15 pt-2">
            <span>
              Bid/Ask {tick ? `${tick.bid.toFixed(2)} / ${tick.ask.toFixed(2)}` : 'N/A'} · Spread {tick ? `${tick.spreadPoints} pts` : 'N/A'}
            </span>
            {overview.zodiceSummary?.marketDirection && (
              <span className="text-slate-300">
                Direction: {overview.zodiceSummary.marketDirection}
              </span>
            )}
            <button onClick={() => onNavigate('xauusd-intelligence')} className="inline-flex min-h-[48px] lg:min-h-0 items-center text-gold-bright hover:underline whitespace-nowrap shrink-0">
              {dict.nav['xauusd-intelligence']} →
            </button>
          </div>
          {overview.goldIntelligence && (
            <div className="rounded-lg bg-terminal/75 px-2.5 py-1.5 text-[10px] text-slate-300 border border-gold/20">
              {language === 'km' ? overview.goldIntelligence.reasoningKm : overview.goldIntelligence.reasoningEn}
            </div>
          )}
        </div>

        <div className="zodice-card p-4 flex flex-col justify-between gap-2">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <span className="font-black tracking-wider text-violet-200 uppercase">{dict.reports.historyTitle}</span>
            <button onClick={() => onNavigate('weekly-report')} className="inline-flex min-h-[48px] lg:min-h-0 items-center text-[11px] text-cyan-300 hover:underline whitespace-nowrap shrink-0">
              {dict.nav['weekly-report']} →
            </button>
          </div>
          <div className="zodice-fluid-kpi font-mono text-xs">
            <div className="rounded-lg bg-terminal/70 p-2 border border-indigo-400/15">
              <div className="text-[10px] text-slate-500">{dict.reports.dailyTitle}</div>
              <div className="font-bold text-white">
                {overview.signalPerformance.dailyPerformance[0] && overview.signalPerformance.dailyPerformance[0].closed > 0
                  ? `${overview.signalPerformance.dailyPerformance[0].winRate}%`
                  : 'N/A'}
              </div>
            </div>
            <div className="rounded-lg bg-terminal/70 p-2 border border-indigo-400/15">
              <div className="text-[10px] text-slate-500">{dict.reports.winRate} (7D)</div>
              <div className="font-bold text-bull-bright">
                {overview.signalPerformance.last7dCount > 0
                  ? `${overview.signalPerformance.last7dWinRate}% (${overview.signalPerformance.last7dCount} closed)`
                  : 'N/A (0 closed)'}
              </div>
            </div>
            <div className="rounded-lg bg-terminal/70 p-2 border border-indigo-400/15">
              <div className="text-[10px] text-slate-500">{dict.reports.profitFactor}</div>
              <div className="font-bold text-gold-bright">
                {overview.signalPerformance.profitFactor > 0 && overview.signalPerformance.profitFactor < 99
                  ? overview.signalPerformance.profitFactor
                  : 'N/A'}
              </div>
            </div>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono text-slate-400 border-t border-indigo-400/15 pt-2">
            <span>{overview.signalPerformance.resolvedSignals} closed trades · {signals.length} signals</span>
            <button onClick={() => onNavigate('performance-tracker')} className="inline-flex min-h-[48px] lg:min-h-0 items-center text-violet-300 hover:underline whitespace-nowrap shrink-0">
              Timeframe Stats →
            </button>
          </div>
        </div>
      </div>

      {/* Top Hero Price Strip */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-4">
        <div className="zodice-card-interactive p-5 lg:col-span-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <span className="rounded bg-gold/15 px-2 py-0.5 text-xs font-bold text-gold-bright">
                XAUUSD
              </span>
              <span className="text-xs text-slate-400">Spot Gold / US Dollar</span>
              <span
                className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-bold ${sessions.marketOpen
                  ? 'border-bull/40 bg-bull/15 text-bull-bright'
                  : 'border-bear/40 bg-bear/15 text-bear-bright'
                  }`}
                title={`${sessions.marketReason} · ${sessions.marketCountdownLabel}`}
              >
                <span
                  className={`h-1.5 w-1.5 rounded-full ${sessions.marketOpen ? 'bg-bull-bright zodice-live-dot' : 'bg-bear-bright'
                    }`}
                />
                MARKET {sessions.marketStatusLabel}
              </span>
              <span className="text-[11px] font-mono text-slate-400">
                {sessions.marketReason} · {sessions.marketCountdownLabel}
              </span>
            </div>
            <span
              className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11px] font-semibold ${tvStatus.state === 'CONNECTED'
                ? 'border-bull/40 bg-bull/15 text-bull-bright'
                : tvStatus.state === 'STALE DATA' || tvStatus.state === 'RECONNECTING'
                  ? 'border-yellow-500/40 bg-yellow-500/15 text-yellow-300'
                  : 'border-bear/40 bg-bear/15 text-bear-bright'
                }`}
            >
              <Radio className="h-3 w-3" />
              {tvStatus.feedStatus} ({tvStatus.state})
            </span>
          </div>

          <div className="mt-3 flex flex-wrap items-baseline gap-4">
            <div className="text-3xl font-bold tracking-tight text-white font-mono tabular-nums">
              {tick ? tick.last.toFixed(2) : '--.--'}
            </div>
            {tick && tick.dailyChange !== undefined && (
              <div
                className={`flex items-center text-sm font-mono font-semibold ${tick.dailyChange >= 0 ? 'text-bull-bright' : 'text-bear-bright'
                  }`}
              >
                {tick.dailyChange >= 0 ? (
                  <ArrowUpRight className="h-4 w-4" />
                ) : (
                  <ArrowDownRight className="h-4 w-4" />
                )}
                {tick.dailyChange >= 0 ? '+' : ''}
                {tick.dailyChange.toFixed(2)}
                {typeof tick.dailyChangePercent === 'number'
                  ? ` (${tick.dailyChangePercent.toFixed(2)}%)`
                  : ''}
              </div>
            )}
          </div>

          <div className="mt-3 zodice-fluid-kpi border-t border-borderSubtle pt-3 text-xs">
            <div>
              <div className="text-slate-500">BID</div>
              <div className="font-mono font-semibold text-slate-200 tabular-nums">
                {tick ? tick.last.toFixed(2) : 'N/A'}
              </div>
            </div>
            <div>
              <div className="text-slate-500">ASK</div>
              <div className="font-mono font-semibold text-slate-200 tabular-nums">
                {tick ? tick.ask.toFixed(2) : 'N/A'}
              </div>
            </div>
            <div>
              <div className="text-slate-500">SPREAD</div>
              <div className="font-mono font-semibold text-gold-bright tabular-nums">
                {tick ? `${tick.spread.toFixed(2)} (${tick.spreadPoints} pts)` : 'N/A'}
              </div>
            </div>
          </div>
        </div>

        {/* 5-Timeframe Top-Down Pipeline (4H → 1H → 30M → 15M → 5M) */}
        <div className="zodice-card-interactive p-5">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-400">
            <span className="flex items-center gap-1.5 font-semibold text-slate-200">
              <Layers className="h-3.5 w-3.5 text-cyan-300 shrink-0" /> 5-TF Top-Down SMC (4H→5M)
            </span>
            <span>{overview.symbolSpec.marketStatus}</span>
          </div>
          <div className="mt-3 zodice-fluid-grid-compact text-[11px]">
            {(
              [
                ['H4', '4H Swing'],
                ['H1', '1H Primary'],
                ['M30', '30M Struct'],
                ['M15', '15M Setup'],
                ['M5', '5M Entry'],
              ] as const
            ).map(([tf, role]) => {
              const a = analysis[tf];
              const summaryState = overview.zodiceSummary?.timeframeStates?.[tf];
              const unifiedBias = summaryState?.bias ?? a?.bias ?? 'WAIT';
              const pd = a?.premiumDiscount;
              const livePrice = tick?.bid ?? a?.lastCandleClose;
              const span = pd ? Math.max(0, pd.rangeHigh - pd.rangeLow) : 0;
              const pdZone =
                pd && typeof livePrice === 'number' && span > 0
                  ? livePrice > pd.equilibrium + span * 0.05
                    ? 'PREMIUM'
                    : livePrice < pd.equilibrium - span * 0.05
                      ? 'DISCOUNT'
                      : 'EQUILIBRIUM'
                  : pd?.currentZone;
              const pdShort = pdZone === 'DISCOUNT' ? 'DISC' : pdZone === 'PREMIUM' ? 'PREM' : 'EQ';
              const pdClass =
                pdZone === 'DISCOUNT'
                  ? 'border-bull/35 bg-bull/10 text-bull-bright'
                  : pdZone === 'PREMIUM'
                    ? 'border-bear/35 bg-bear/10 text-bear-bright'
                    : 'border-yellow-500/35 bg-yellow-500/10 text-yellow-300';
              const pdTooltip =
                pd && typeof livePrice === 'number'
                  ? `${role} · Live $${livePrice.toFixed(2)} vs EQ $${pd.equilibrium.toFixed(2)} (Range $${pd.rangeLow.toFixed(2)}–$${pd.rangeHigh.toFixed(2)}) · Trend: ${a?.trend ?? 'UNKNOWN'} · Bias: ${unifiedBias}`
                  : `${role} · Bias: ${unifiedBias}`;
              return (
                <div
                  key={tf}
                  title={pdTooltip}
                  className="flex items-center justify-between gap-1 rounded-lg bg-terminal px-2 py-1.5 border border-borderSubtle/70"
                >
                  <span className="font-mono font-semibold text-slate-300">
                    {role}
                  </span>
                  <div className="flex items-center gap-1">
                    {pdZone && (
                      <span className={`rounded border px-1 py-0.5 text-[9px] font-mono font-semibold ${pdClass}`}>
                        {pdShort}
                      </span>
                    )}
                    <span className={`rounded border px-1.5 py-0.5 font-semibold ${badgeColor(unifiedBias)}`}>
                      {unifiedBias}
                    </span>
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        {/* Active Signal & Action */}
        <div className="zodice-card-interactive p-5 flex flex-col justify-between">
          <div>
            <div className="flex items-center justify-between text-xs">
              <span className="flex items-center gap-1.5 font-semibold text-slate-200">
                <Zap className="h-3.5 w-3.5 text-gold" /> Latest Signal
              </span>
              <span className="text-slate-400 font-mono">
                {latestSignal?.status || 'IDLE'}
              </span>
            </div>
            <div className="mt-2 flex items-center gap-2">
              <span
                className={`rounded-lg border px-3 py-1 text-base font-bold ${badgeColor(
                  latestSignal?.decision
                )}`}
              >
                {latestSignal?.decision || 'WAIT'}
              </span>
              {latestSignal && latestSignal.evidenceScore > 0 && (
                <span className="text-xs text-slate-400">
                  Evidence: <strong className="text-gold">{latestSignal.evidenceScore}/100</strong>
                </span>
              )}
            </div>
            <p className="mt-2 line-clamp-2 text-xs text-slate-400">
              {latestSignal?.explanation || 'Run analysis when TradingView feed is connected.'}
            </p>
          </div>
          <div className="mt-3 flex flex-wrap gap-2">
            <button
              onClick={onAnalyzeNow}
              disabled={analyzing}
              className="flex-1 min-h-[48px] lg:min-h-[36px] zodice-btn-gold px-3 py-2 text-xs whitespace-nowrap"
            >
              {analyzing ? 'Analyzing...' : 'Run MTF Analysis'}
            </button>
            <button
              onClick={() => onNavigate('live-signals')}
              className="min-h-[48px] lg:min-h-[36px] zodice-btn-ghost px-3 py-2 text-xs whitespace-nowrap shrink-0"
            >
              Details
            </button>
          </div>
        </div>
      </div>

      {/* Clickable 1H / 15M / 5M ZODICE Signal Card */}
      <ZodiceSignalCard
        overview={overview}
        selectedTf={selectedTf}
        onSelectTf={setSelectedTf}
        onAnalyzeNow={onAnalyzeNow}
        analyzing={analyzing}
      />

      {/* Institutional 3-TF Cards, Main Intelligence, Execution Panel & AI Reasoning */}
      <InstitutionalIntelligencePanel overview={overview} />

      {/* Second Row: Trade Plan, News & Macro, Session & Status */}
      <div className="zodice-fluid-grid">
        <div className="zodice-card-interactive p-5">
          <div className="flex items-center justify-between">
            <span className="flex items-center gap-1.5 text-xs font-semibold text-slate-200">
              <ShieldCheck className="h-4 w-4 text-gold" /> Active Trade Plan
            </span>
            <button
              onClick={() => onNavigate('chart-analyzer')}
              className="text-[11px] text-gold hover:underline"
            >
              Open Chart
            </button>
          </div>
          {latestSignal && (latestSignal.decision === 'BUY' || latestSignal.decision === 'SELL') ? (
            <div className="mt-3 grid grid-cols-2 gap-2 text-xs font-mono">
              <div className="rounded bg-terminal p-2 border border-borderSubtle/60">
                <div className="text-slate-500">ENTRY ({latestSignal.entryType})</div>
                <div className="text-gold-bright font-bold">{latestSignal.entryPrice.toFixed(2)}</div>
              </div>
              <div className="rounded bg-terminal p-2 border border-borderSubtle/60">
                <div className="text-slate-500">STOP LOSS</div>
                <div className="text-bear-bright font-bold">{latestSignal.stopLoss.toFixed(2)}</div>
              </div>
              <div className="rounded bg-terminal p-2 border border-borderSubtle/60">
                <div className="text-slate-500">TP1 ({latestSignal.rr1}R)</div>
                <div className="text-bull-bright font-bold">{latestSignal.tp1.toFixed(2)}</div>
              </div>
              <div className="rounded bg-terminal p-2 border border-borderSubtle/60">
                <div className="text-slate-500">TP2 / TP3</div>
                <div className="text-bull-bright font-bold">
                  {latestSignal.tp2.toFixed(2)} / {latestSignal.tp3.toFixed(2)}
                </div>
              </div>
            </div>
          ) : (
            <div className="mt-3 rounded-lg border border-borderSubtle/70 bg-terminal p-3 text-xs text-slate-400">
              No active BUY/SELL trade plan. Current state:{' '}
              <span className="text-yellow-300 font-semibold">
                {latestSignal?.decision || 'WAIT'}
              </span>
              .
            </div>
          )}
        </div>

        {/* Forex Factory & Macro */}
        <div className="zodice-card-interactive p-5">
          <div className="flex items-center justify-between">
            <span className="flex items-center gap-1.5 text-xs font-semibold text-slate-200">
              <Newspaper className="h-4 w-4 text-gold" /> Forex Factory & Macro
            </span>
            <span
              className={`rounded px-2 py-0.5 text-[10px] font-bold ${newsRisk === 'EXTREME' || newsRisk === 'HIGH'
                ? 'bg-bear/20 text-bear-bright'
                : 'bg-bull/15 text-bull-bright'
                }`}
            >
              NEWS RISK: {newsRisk}
            </span>
          </div>
          <div className="mt-3 space-y-2 text-xs">
            <div className="flex items-center justify-between rounded bg-terminal px-2.5 py-2 border border-borderSubtle/60">
              <span className="text-slate-400">Macro Sentiment</span>
              <span className={`rounded border px-2 py-0.5 font-semibold ${badgeColor(macro.classification)}`}>
                {macro.classification}
              </span>
            </div>
            <div className="rounded bg-terminal p-2.5 border border-borderSubtle/60">
              <div className="text-[11px] text-slate-500">Next USD Event</div>
              {nextEvent ? (
                <div className="mt-0.5 flex items-center justify-between">
                  <span className="font-semibold text-slate-200 truncate pr-2">
                    {nextEvent.title}
                  </span>
                  <span className="font-mono text-gold shrink-0">
                    {nextEvent.timeUtc} UTC
                  </span>
                </div>
              ) : (
                <div className="mt-0.5 text-slate-400">
                  No upcoming USD event cached. Check News Signals.
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Market Session & Diagnostics */}
        <div className="zodice-card-interactive p-5">
          <div className="flex items-center justify-between">
            <span className="flex items-center gap-1.5 text-xs font-semibold text-slate-200">
              <Globe className="h-4 w-4 text-gold" /> Session & System Health
            </span>
            <span className="text-[11px] font-mono text-slate-400">
              {activeSession ? `${activeSession.name} OPEN` : 'TRANSITION'}
            </span>
          </div>
          <div className="mt-3 space-y-2 text-xs">
            <div className="flex items-center justify-between rounded bg-terminal px-2.5 py-1.5 border border-borderSubtle/60">
              <span className="text-slate-400 flex items-center gap-1">
                <Clock className="h-3.5 w-3.5" /> Last Analysis
              </span>
              <span className="font-mono text-slate-200">
                {overview.lastSuccessfulAnalysisAt
                  ? new Date(overview.lastSuccessfulAnalysisAt).toLocaleTimeString()
                  : 'Pending'}
              </span>
            </div>
            <div className="flex items-center justify-between rounded bg-terminal px-2.5 py-1.5 border border-borderSubtle/60">
              <span className="text-slate-400 flex items-center gap-1">
                <Activity className="h-3.5 w-3.5" /> Local AI Engine
              </span>
              <span className="text-bull-bright font-semibold">ACTIVE (0 API Keys)</span>
            </div>
            {tvStatus.state !== 'CONNECTED' && (
              <div className="flex items-start gap-2 rounded border border-yellow-500/30 bg-yellow-500/10 p-2 text-[11px] text-yellow-200">
                <AlertTriangle className="h-4 w-4 shrink-0 text-yellow-400" />
                <span>
                  TradingView feed is {tvStatus.state}. Live signals are safely paused until fresh ticks arrive.
                </span>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
