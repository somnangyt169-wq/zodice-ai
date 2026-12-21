import React, { useEffect, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  Brain,
  Check,
  Copy,
  Layers,
  Loader2,
  ShieldCheck,
  Sparkles,
  Target,
  Webhook,
} from 'lucide-react';
import type { SystemOverviewPayload, Timeframe } from '../../shared/types';
import { api } from '../services/api';
import { ExecutionRiskPanel } from './ExecutionRiskPanel';

interface Props {
  overview: SystemOverviewPayload;
}

type InstitutionalAiStatus = Awaited<ReturnType<typeof api.getInstitutionalAiStatus>>['status'];
type InstitutionalAiReport = NonNullable<
  Awaited<ReturnType<typeof api.getInstitutionalAiStatus>>['latestAnalysis']
>;

const TF_CARD_META: { tf: Timeframe; title: string; subtitle: string }[] = [
  { tf: 'H4', title: '4H — SWING STRUCTURE', subtitle: 'Higher-TF Bias, Dealing Range & BSL/SSL' },
  { tf: 'H1', title: '1H — PRIMARY SMC ANALYSIS', subtitle: 'BOS/CHoCH, OB & FVG/IFVG' },
  { tf: 'M30', title: '30M — STRUCTURE CONFIRMATION', subtitle: 'Intermediate Order Flow & Equilibrium' },
  { tf: 'M15', title: '15M — SETUP INTELLIGENCE', subtitle: '8 Setup Models & Invalidation' },
  { tf: 'M5', title: '5M — PRECISION ENTRY', subtitle: 'Entry Trigger & SL/TP Validation' },
];

export const InstitutionalIntelligencePanel: React.FC<Props> = ({ overview }) => {
  const { zodiceSummary, latestSignal, tvStatus, tick, analysis, newsRisk } = overview;
  const [copied, setCopied] = useState(false);
  const [showRawReport, setShowRawReport] = useState(false);
  const [aiStatus, setAiStatus] = useState<InstitutionalAiStatus | null>(null);
  const [aiReport, setAiReport] = useState<InstitutionalAiReport | null>(null);
  const [aiLoading, setAiLoading] = useState(false);
  const [aiError, setAiError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    void api
      .getInstitutionalAiStatus()
      .then((res) => {
        if (!active) return;
        setAiStatus(res.status);
        setAiReport(res.latestAnalysis);
      })
      .catch(() => {
        // Keep panel usable even if status request is temporarily unavailable
      });
    return () => {
      active = false;
    };
  }, []);

  const handleRunInstitutionalAi = async () => {
    setAiLoading(true);
    setAiError(null);
    try {
      const res = await api.runInstitutionalAiAnalysis();
      setAiStatus(res.status);
      setAiReport(res.analysis);
    } catch (err) {
      setAiError(err instanceof Error ? err.message : 'Institutional AI analysis failed');
    } finally {
      setAiLoading(false);
    }
  };

  const report = zodiceSummary?.structuredReport ?? latestSignal?.structuredReport;
  const modules = zodiceSummary?.timeframeModules;
  const conflict = zodiceSummary?.conflictReport ?? latestSignal?.conflictReport;
  const risk = zodiceSummary?.riskManagement ?? latestSignal?.riskManagement;
  const scenarios = zodiceSummary?.scenarios ?? latestSignal?.scenarios;
  const falseFilter = zodiceSummary?.falseSignalReport ?? latestSignal?.falseSignalReport;
  const ensemble = zodiceSummary?.ensembleReport ?? latestSignal?.ensembleReport;
  const entryGates = zodiceSummary?.entryGatesReport ?? latestSignal?.entryGatesReport;
  const smartExit = zodiceSummary?.smartExitReport ?? latestSignal?.smartExitReport;
  const conf = zodiceSummary?.confidenceBreakdown ?? latestSignal?.confidenceBreakdown;
  const qualityScore = conf?.total ?? latestSignal?.confidenceScore ?? 0;
  const qualityGrade = conf?.qualityGrade ?? zodiceSummary?.qualityGrade ?? 'NO TRADE';
  const tradeDecision = zodiceSummary?.tradeDecision ?? latestSignal?.tradeDecision ?? latestSignal?.decision ?? 'WAIT';

  const latestBos = analysis.M15?.structureBreaks[analysis.M15.structureBreaks.length - 1];
  const latestOb = analysis.M15?.orderBlocks.filter((o) => !o.mitigated).slice(-1)[0];
  const latestFvg = analysis.M15?.fvgs.filter((f) => !f.filled).slice(-1)[0];

  const isDisconnected =
    tvStatus.feedStatus === 'DISCONNECTED' ||
    tvStatus.feedStatus === 'STALE' ||
    !tick;

  const badgeTone = (label: string) => {
    const up = label.toUpperCase();
    if (up.includes('BUY') || up.includes('BULLISH')) {
      return 'border-bull/40 bg-bull/15 text-bull-bright';
    }
    if (up.includes('SELL') || up.includes('BEARISH')) {
      return 'border-bear/40 bg-bear/15 text-bear-bright';
    }
    if (up.includes('CONFLICT') || up.includes('REVERSAL') || up.includes('NO TRADE')) {
      return 'border-bear/30 bg-bear/10 text-bear-bright';
    }
    return 'border-yellow-500/35 bg-yellow-500/10 text-yellow-300';
  };

  const handleCopyReport = () => {
    if (!report?.formattedText) return;
    void navigator.clipboard?.writeText(report.formattedText);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 2000);
  };

  return (
    <div className="space-y-4">
      {/* Connected 6-Timeframe Hierarchy Flow & Synchronization Summary */}
      <div className="zodice-card p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Layers className="h-4 w-4 text-cyan-300" />
            <span className="text-xs font-bold tracking-wider text-cyan-200 uppercase">
              Five-Timeframe Top-Down SMC Hierarchy (4H → 1H → 30M → 15M → 5M)
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-2 text-[11px] font-mono">
            <span className="rounded-full border border-gold/40 bg-gold/10 px-2.5 py-0.5 text-gold-bright font-bold">
              Directional Agreement: {zodiceSummary?.alignmentScorePct ?? 0}% (NOT win probability)
            </span>
            <span className="rounded-full border border-borderSubtle bg-terminal px-2.5 py-0.5 text-slate-300">
              {zodiceSummary?.alignmentStatus ?? 'EVALUATING'}
            </span>
          </div>
        </div>

        {/* Connected Pipeline Flow */}
        <div className="zodice-scroll-strip items-center gap-1.5 text-[11px] font-mono">
          {TF_CARD_META.map(({ tf }, idx) => {
            const mod = modules?.[tf];
            const dir = mod?.direction ?? 'WAIT';
            return (
              <React.Fragment key={tf}>
                <div
                  className={`flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border px-2.5 py-1.5 ${
                    dir === 'BUY'
                      ? 'border-bull/40 bg-bull/10 text-bull-bright'
                      : dir === 'SELL'
                        ? 'border-bear/40 bg-bear/10 text-bear-bright'
                        : 'border-borderSubtle bg-terminal text-slate-400'
                  }`}
                >
                  <span className="font-bold text-white">{tf === 'H4' ? '4H' : tf === 'H1' ? '1H' : tf.replace('M', '') + 'M'}</span>
                  <span>{mod?.outputLabel ?? 'WAIT'}</span>
                </div>
                {idx < TF_CARD_META.length - 1 && <span className="shrink-0 text-slate-500">→</span>}
              </React.Fragment>
            );
          })}
        </div>

        {/* Best Setup, Next Required Confirmation, Wait Reason & Conflict Warning */}
        <div className="grid grid-cols-1 gap-2 md:grid-cols-3 text-[11px]">
          <div className="rounded-lg bg-terminal p-2.5 border border-borderSubtle/70">
            <div className="text-slate-500 uppercase">Best Available Setup</div>
            <div className="mt-0.5 font-semibold text-slate-200">
              {zodiceSummary?.bestAvailableSetup ?? latestSignal?.bestAvailableSetup ?? 'Scanning 15M/1H setups...'}
            </div>
          </div>
          <div className="rounded-lg bg-terminal p-2.5 border border-borderSubtle/70">
            <div className="text-slate-500 uppercase">Next Required Confirmation</div>
            <div className="mt-0.5 font-semibold text-gold-bright">
              {zodiceSummary?.nextRequiredConfirmation ?? latestSignal?.nextRequiredConfirmation ?? '4H/1H/30M/15M/5M sync'}
            </div>
          </div>
          <div className="rounded-lg bg-terminal p-2.5 border border-borderSubtle/70">
            <div className="text-slate-500 uppercase">Current Status / WAIT Reason</div>
            <div className="mt-0.5 font-semibold text-slate-300 truncate">
              {zodiceSummary?.currentWaitReason ?? (conflict?.hasConflict ? conflict.reason : tradeDecision)}
            </div>
          </div>
        </div>

        {conflict?.hasConflict && (
          <div className="flex items-center gap-2 rounded-lg border border-yellow-500/40 bg-yellow-500/10 px-3 py-2 text-xs text-yellow-200">
            <AlertTriangle className="h-4 w-4 shrink-0 text-yellow-400" />
            <span>
              <strong>Conflict Warning ({conflict.classification}):</strong> {conflict.reason}
            </span>
          </div>
        )}
      </div>

      {/* 4H · 1H · 30M · 15M · 5M Individual Cards */}
      <div className="zodice-fluid-grid-compact">
        {TF_CARD_META.map(({ tf, title, subtitle }) => {
          const mod = modules?.[tf];
          const ana = analysis[tf];
          const syncRow = zodiceSummary?.syncMatrix?.find((r) => r.timeframe === tf);
          const outputLabel = mod?.outputLabel ?? (ana ? `${ana.trend} / ${ana.bias}` : 'NO DATA');
          const lastCandleTs = mod?.lastCandleUpdate ?? ana?.lastCandleTime ?? tvStatus.lastCandleTime[tf];

          return (
            <div key={tf} className="zodice-card-interactive p-4 space-y-2.5">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <div className="text-xs font-black tracking-wider text-gold">{title}</div>
                  <div className="text-[11px] text-slate-400">
                    {subtitle} · {mod?.timeframeState ?? 'WAIT'}
                  </div>
                </div>
                <span className={`rounded-md border px-2 py-0.5 text-[11px] font-bold ${badgeTone(outputLabel)}`}>
                  {outputLabel}
                </span>
              </div>

              <div className="grid grid-cols-2 gap-2 border-t border-borderSubtle/70 pt-2 text-[11px]">
                <div>
                  <div className="text-slate-500">Trend Status</div>
                  <div className="font-mono font-semibold text-slate-200 truncate">
                    {mod?.trendStrength ?? ana?.momentum ?? 'N/A'}
                  </div>
                </div>
                <div>
                  <div className="text-slate-500">Confidence / Sync</div>
                  <div className="font-mono font-semibold text-slate-200">
                    {mod?.confidence ?? 0}/100 ({mod?.confirmationStatus ?? 'PENDING'})
                  </div>
                </div>
                <div className="col-span-2">
                  <div className="text-slate-500">Market Structure</div>
                  <div className="font-mono text-slate-300 truncate">
                    {mod?.marketStructure ?? (ana?.structureBreaks[ana.structureBreaks.length - 1]?.description || 'Consolidating')}
                  </div>
                </div>
                <div className="col-span-2">
                  <div className="text-slate-500">Important Levels &amp; Evidence</div>
                  <div className="font-mono text-[10px] text-slate-300 truncate">
                    {mod?.supportLevel || mod?.resistanceLevel
                      ? `S: ${mod?.supportLevel?.toFixed(2) ?? '--'} | R: ${mod?.resistanceLevel?.toFixed(2) ?? '--'}`
                      : syncRow?.selectedStrategies?.join(', ') || mod?.evidence?.[0] || mod?.details}
                  </div>
                </div>
                <div>
                  <div className="text-slate-500">Current Price</div>
                  <div className="font-mono font-semibold text-white tabular-nums">
                    {(mod?.currentPrice || tick?.bid || 0) > 0
                      ? `$${(mod?.currentPrice || tick?.bid || 0).toFixed(2)}`
                      : 'N/A'}
                  </div>
                </div>
                <div>
                  <div className="text-slate-500">Freshness · Updated</div>
                  <div className="font-mono text-slate-400">
                    {mod?.dataFreshness ?? 'UNAVAILABLE'} ·{' '}
                    {lastCandleTs
                      ? new Date(lastCandleTs > 1e12 ? lastCandleTs : lastCandleTs * 1000).toLocaleTimeString([], {
                          hour: '2-digit',
                          minute: '2-digit',
                        })
                      : '--:--'}
                  </div>
                </div>
              </div>
            </div>
          );
        })}
      </div>

      {/* Main Intelligence Grid + Execution Panel */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        {/* MAIN INTELLIGENCE */}
        <div className="zodice-card p-4 lg:col-span-2 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-gold">
              <Layers className="h-4 w-4" /> Supreme 5-TF SMC Intelligence
            </span>
            <div className="flex items-center gap-2">
              <span className="rounded-full border border-borderSubtle bg-terminal px-2.5 py-0.5 text-[10px] font-mono text-slate-300">
                NEWS: {newsRisk}
              </span>
              <span className={`rounded-full border px-2.5 py-0.5 text-[11px] font-bold ${badgeTone(tradeDecision)}`}>
                TRADE STATUS: {isDisconnected ? 'DATA UNAVAILABLE' : tradeDecision}
              </span>
            </div>
          </div>

          <div className="zodice-fluid-grid-compact text-[11px]">
            <div className="rounded-lg bg-terminal p-2.5 border border-borderSubtle/70">
              <div className="text-slate-500">OVERALL BIAS</div>
              <div className="mt-0.5 font-bold text-slate-100">{report?.overallBias ?? modules?.H1.outputLabel ?? 'WAIT'}</div>
            </div>
            {zodiceSummary?.smcIctReport?.ictModule && (
              <>
                <div className="rounded-lg bg-terminal p-2.5 border border-borderSubtle/70">
                  <div className="text-slate-500">ICT KILL ZONE</div>
                  <div className="mt-0.5 font-bold text-cyan-300 truncate">
                    {zodiceSummary.smcIctReport.ictModule.killZone.label}
                  </div>
                </div>
                <div className="rounded-lg bg-terminal p-2.5 border border-borderSubtle/70">
                  <div className="text-slate-500">DEALING RANGE / CE</div>
                  <div className="mt-0.5 font-mono font-bold text-slate-100 truncate">
                    {zodiceSummary.smcIctReport.ictModule.dealingRange?.zone ?? 'N/A'}
                    {zodiceSummary.smcIctReport.ictModule.consequentEncroachment
                      ? ` · CE $${zodiceSummary.smcIctReport.ictModule.consequentEncroachment.toFixed(2)}`
                      : ''}
                  </div>
                </div>
              </>
            )}
            <div className="rounded-lg bg-terminal p-2.5 border border-borderSubtle/70">
              <div className="text-slate-500">MARKET REGIME</div>
              <div className="mt-0.5 font-bold text-gold-bright truncate">
                {zodiceSummary?.marketRegimeClass ?? report?.marketRegime ?? 'UNCERTAIN'}
              </div>
            </div>
            <div className="rounded-lg bg-terminal p-2.5 border border-borderSubtle/70">
              <div className="text-slate-500">5-TF ALIGNMENT</div>
              <div className="mt-0.5 font-bold text-slate-100 truncate">
                {zodiceSummary?.alignmentStatus ?? zodiceSummary?.marketRegime ?? 'PENDING'}
              </div>
            </div>
            <div className="rounded-lg bg-terminal p-2.5 border border-borderSubtle/70">
              <div className="text-slate-500">INTELLIGENCE SCORE</div>
              <div className="mt-0.5 font-mono font-bold text-gold-bright">
                {qualityScore}/100 ({qualityGrade})
              </div>
            </div>
            <div className="rounded-lg bg-terminal p-2.5 border border-borderSubtle/70">
              <div className="text-slate-500">LIQUIDITY</div>
              <div className="mt-0.5 font-semibold text-slate-200 truncate">
                {report?.liquidity ?? 'Scanning'}
              </div>
            </div>
            <div className="rounded-lg bg-terminal p-2.5 border border-borderSubtle/70">
              <div className="text-slate-500">MOMENTUM</div>
              <div className="mt-0.5 font-semibold text-slate-200">
                {report?.momentum ?? analysis.M15?.momentum ?? 'NEUTRAL'}
              </div>
            </div>
            <div className="rounded-lg bg-terminal p-2.5 border border-borderSubtle/70">
              <div className="text-slate-500">VOLATILITY</div>
              <div className="mt-0.5 font-semibold text-slate-200">
                {report?.volatility ?? analysis.M15?.volatility ?? 'NORMAL'}
              </div>
            </div>
            <div className="rounded-lg bg-terminal p-2.5 border border-borderSubtle/70">
              <div className="text-slate-500">BOS / CHoCH</div>
              <div className="mt-0.5 font-semibold text-slate-200 truncate">
                {latestBos ? `${latestBos.type} ${latestBos.direction}` : 'Consolidating'}
              </div>
            </div>
            <div className="rounded-lg bg-terminal p-2.5 border border-borderSubtle/70">
              <div className="text-slate-500">ORDER BLOCK</div>
              <div className="mt-0.5 font-mono text-[11px] text-slate-200 truncate">
                {latestOb ? `${latestOb.direction} ${latestOb.bottom}–${latestOb.top}` : 'None active'}
              </div>
            </div>
            <div className="rounded-lg bg-terminal p-2.5 border border-borderSubtle/70">
              <div className="text-slate-500">FAIR VALUE GAP</div>
              <div className="mt-0.5 font-mono text-[11px] text-slate-200 truncate">
                {latestFvg ? `${latestFvg.direction} ${latestFvg.bottom}–${latestFvg.top}` : 'None open'}
              </div>
            </div>
            <div className="rounded-lg bg-terminal p-2.5 border border-borderSubtle/70">
              <div className="text-slate-500">8-FACTOR SCORE</div>
              <div className="mt-0.5 font-mono text-[10px] text-slate-300">
                {conf?.h4DirectionScore ?? 0}/{conf?.h1StructureScore ?? 0}/{conf?.m15SetupScore ?? 0}/{conf?.m5EntryScore ?? 0}/{conf?.liquidityConditions ?? 0}/{conf?.momentumScore ?? 0}/{conf?.riskExecutionScore ?? 0}/{conf?.marketConditionScore ?? 0}
              </div>
            </div>
            <div className="rounded-lg bg-terminal p-2.5 border border-borderSubtle/70">
              <div className="text-slate-500">MODEL PROBABILITY</div>
              <div className="mt-0.5 font-mono text-[11px] font-bold text-gold-bright truncate">
                {ensemble?.directionalProbabilityLabel ?? 'LOW CONFIDENCE'}
              </div>
            </div>
            <div className="rounded-lg bg-terminal p-2.5 border border-borderSubtle/70">
              <div className="text-slate-500">DATA QUALITY</div>
              <div className={`mt-0.5 font-bold ${isDisconnected ? 'text-bear-bright' : 'text-bull-bright'}`}>
                {isDisconnected ? 'DATA UNAVAILABLE' : `${tvStatus.feedStatus} (${tvStatus.state})`}
              </div>
            </div>
            <div className="rounded-lg bg-terminal p-2.5 border border-borderSubtle/70">
              <div className="text-slate-500">FALSE-SIGNAL FILTER</div>
              <div className={`mt-0.5 font-bold ${falseFilter?.blocked ? 'text-bear-bright' : 'text-bull-bright'}`}>
                {falseFilter?.blocked ? 'BLOCKED' : 'CLEAR'}
              </div>
            </div>
            <div className="rounded-lg bg-terminal p-2.5 border border-borderSubtle/70">
              <div className="text-slate-500">8-GATE VALIDATOR</div>
              <div className={`mt-0.5 font-mono font-bold ${entryGates?.allPassed ? 'text-bull-bright' : 'text-yellow-300'}`}>
                {entryGates ? `${entryGates.passedCount}/${entryGates.totalGates} PASSED` : '0/8 PASSED'}
              </div>
            </div>
          </div>

          {conflict?.hasConflict && (
            <div className="flex items-start gap-2 rounded-lg border border-bear/40 bg-bear/10 p-2.5 text-xs text-bear-bright">
              <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
              <div>
                <span className="font-bold">Conflict Detected ({conflict.classification}): </span>
                <span className="text-slate-200">{conflict.reason}</span>
                <div className="text-[11px] text-slate-300 mt-0.5">
                  Confirmation required: {conflict.confirmationRequired}
                </div>
              </div>
            </div>
          )}
        </div>

        {/* INSTITUTIONAL AI ENGINE (GPT-4o / Claude 3.5 Sonnet / Webhook) */}
        <div className="zodice-glass p-4 space-y-3 flex flex-col">
          <div className="flex items-start justify-between gap-2">
            <div>
              <span className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-cyan-300">
                <Webhook className="h-4 w-4" /> Institutional AI Engine
              </span>
              <p className="mt-0.5 text-[11px] text-slate-400">
                {aiStatus
                  ? `${aiStatus.configuredProvider} · ${aiStatus.model}`
                  : 'Checking server AI provider...'}
              </p>
            </div>
            <button
              type="button"
              onClick={() => void handleRunInstitutionalAi()}
              disabled={aiLoading}
              className="zodice-btn-gold min-h-[48px] lg:min-h-[36px] px-3 py-1.5 text-[11px] whitespace-nowrap shrink-0 disabled:opacity-60"
            >
              {aiLoading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Sparkles className="h-3.5 w-3.5" />}
              {aiLoading ? 'Analyzing...' : 'Deep Brief'}
            </button>
          </div>

          {aiError && (
            <div className="rounded-lg border border-bear/40 bg-bear/10 px-2.5 py-2 text-[11px] text-bear-bright">
              {aiError}
            </div>
          )}

          {aiReport ? (
            <div className="space-y-2.5 text-xs flex-1">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className={`rounded-md border px-2 py-0.5 text-[10px] font-bold font-mono ${badgeTone(aiReport.verdict)}`}>
                  {aiReport.verdict} · {aiReport.conviction}
                </span>
                <span className="text-[10px] font-mono text-slate-400">
                  {aiReport.provider}
                  {aiReport.webhookForwarded ? ' · Webhook Sent' : ''}
                </span>
              </div>
              <div className="font-semibold text-white leading-snug">{aiReport.headline}</div>
              <p className="text-[11px] text-slate-300 leading-relaxed">{aiReport.executiveThesis}</p>
              <div className="space-y-1.5 border-t border-white/[0.08] pt-2 text-[11px]">
                <div>
                  <span className="text-slate-400">Liquidity: </span>
                  <span className="text-slate-200">{aiReport.liquidityThesis}</span>
                </div>
                <div>
                  <span className="text-slate-400">Invalidation: </span>
                  <span className="text-bear-bright font-mono">{aiReport.structuralInvalidation}</span>
                </div>
                <div>
                  <span className="text-slate-400">Guidance: </span>
                  <span className="text-cyan-200">{aiReport.executionGuidance}</span>
                </div>
              </div>
              {aiReport.riskWarnings.length > 0 && (
                <div className="text-[10px] text-amber-300/90 border-t border-white/[0.08] pt-2">
                  {aiReport.riskWarnings.slice(0, 2).join(' · ')}
                </div>
              )}
            </div>
          ) : (
            <div className="flex-1 flex flex-col justify-center rounded-xl border border-white/[0.06] bg-white/[0.02] p-3.5 text-[11px] text-slate-400 space-y-1">
              <div className="font-medium text-slate-200">On-Demand Institutional Synthesis</div>
              <p>
                Dispatches the live 4H → 5M SMC snapshot to your configured GPT-4o, Claude 3.5 Sonnet, or signed Webhook endpoint (with deterministic fallback when unconfigured).
              </p>
            </div>
          )}

          <div className="flex items-center justify-between text-[10px] font-mono text-slate-400 pt-1 border-t border-white/[0.06]">
            <span className="inline-flex items-center gap-1">
              <ShieldCheck className="h-3 w-3 text-bull-bright" />
              {risk ? `${risk.riskPercent}% risk profile` : 'Server-side keys only'}
            </span>
            <span className="inline-flex items-center gap-1">
              <Target className="h-3 w-3 text-cyan-300" />
              {aiReport
                ? new Date(aiReport.generatedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
                : 'Ready'}
            </span>
          </div>
        </div>
      </div>

      {/* Real-Time Interactive Execution & Risk Panel */}
      <ExecutionRiskPanel overview={overview} />

      {/* ZODICE AI — SMART EXIT INTELLIGENCE */}
      {smartExit && (
        <div className="zodice-card p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs font-bold uppercase tracking-wider text-gold">
              ZODICE AI — SMART EXIT INTELLIGENCE
            </span>
            <span
              className={`rounded-full border px-2.5 py-0.5 text-[10px] font-bold ${
                smartExit.validationPassed
                  ? 'border-bull/40 bg-bull/10 text-bull-bright'
                  : 'border-bear/40 bg-bear/10 text-bear-bright'
              }`}
            >
              TP VALIDATION: {smartExit.validationPassed ? 'PASSED' : 'REJECTED'} · Zone R:R 1:{smartExit.rrRangeMin}–1:{smartExit.rrRangeMax}
            </span>
          </div>

          <div className="grid grid-cols-1 gap-3 md:grid-cols-3 text-xs">
            {[
              { label: 'TP1 — NEAREST REALISTIC TARGET', target: smartExit.tp1 },
              { label: 'TP2 — SECONDARY TARGET', target: smartExit.tp2 },
              { label: 'TP3 — EXTENDED TARGET', target: smartExit.tp3 },
            ].map(({ label, target }) => (
              <div key={label} className="rounded-xl border border-borderSubtle bg-terminal p-3 space-y-1">
                <div className="flex items-center justify-between">
                  <span className="text-[10px] font-bold text-slate-400">{label}</span>
                  {target && (
                    <span className="rounded bg-gold/10 px-1.5 py-0.5 text-[10px] font-mono text-gold">
                      Close {target.partialClosePct}%
                    </span>
                  )}
                </div>
                {target ? (
                  <>
                    <div className="text-base font-black font-mono text-bull-bright">
                      ${target.price.toFixed(2)}{' '}
                      <span className="text-xs font-semibold text-slate-300">(1:{target.rr} R:R)</span>
                    </div>
                    <div className="text-[11px] text-slate-300">Level: {target.marketLevel}</div>
                    <div className="text-[10px] text-slate-400">
                      Hit-Rate History:{' '}
                      {target.hitRateHistory.ratePct !== null
                        ? `${target.hitRateHistory.ratePct}% (n=${target.hitRateHistory.sampleSize})`
                        : target.hitRateHistory.note}
                    </div>
                  </>
                ) : (
                  <div className="text-xs font-semibold text-slate-400 pt-1">
                    Unavailable (momentum/structure does not justify extended runner)
                  </div>
                )}
              </div>
            ))}
          </div>

          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 text-[11px] font-mono">
            <div className="rounded-lg bg-terminal p-2 border border-borderSubtle/70">
              <div className="text-[10px] text-slate-500">ATR ANALYSIS</div>
              <div className="text-slate-200">
                5M:{smartExit.atrSummary.m5Atr} · 15M:{smartExit.atrSummary.m15Atr} · 1H:{smartExit.atrSummary.h1Atr}
              </div>
            </div>
            <div className="rounded-lg bg-terminal p-2 border border-borderSubtle/70">
              <div className="text-[10px] text-slate-500">NEAREST RESISTANCE</div>
              <div className="text-slate-200">
                {smartExit.nearestResistance ? `$${smartExit.nearestResistance.toFixed(2)}` : 'N/A'}
              </div>
            </div>
            <div className="rounded-lg bg-terminal p-2 border border-borderSubtle/70">
              <div className="text-[10px] text-slate-500">NEAREST SUPPORT</div>
              <div className="text-slate-200">
                {smartExit.nearestSupport ? `$${smartExit.nearestSupport.toFixed(2)}` : 'N/A'}
              </div>
            </div>
            <div className="rounded-lg bg-terminal p-2 border border-borderSubtle/70">
              <div className="text-[10px] text-slate-500">BREAKEVEN RULE</div>
              <div className="text-slate-300 truncate" title={smartExit.breakevenRule}>
                {smartExit.breakevenRule}
              </div>
            </div>
          </div>

          {smartExit.warnings.length > 0 && (
            <div className="rounded-lg border border-yellow-500/30 bg-yellow-500/5 px-3 py-2 text-[11px] text-yellow-200">
              <strong>Target Distance Warnings:</strong> {smartExit.warnings.join(' · ')}
            </div>
          )}

          <div className="space-y-1 text-[11px] text-slate-300">
            <div className="font-bold text-slate-400">AI EXIT REASONING</div>
            {smartExit.exitReasoning.map((line, i) => (
              <div key={i} className="rounded bg-terminal/70 px-2.5 py-1 border border-borderSubtle/50">
                {line}
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Predictive 3-Scenario Intelligence Panel */}
      {scenarios && (
        <div className="zodice-card p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs font-bold uppercase tracking-wider text-gold">
              Predictive Market Scenarios (100% Calibrated Split)
            </span>
            <span className="text-[11px] text-slate-400">{scenarios.calibrationNote}</span>
          </div>
          <div className="grid grid-cols-1 gap-3 md:grid-cols-3 text-xs">
            {[scenarios.primary, scenarios.alternative, scenarios.invalidation].map((sc) => (
              <div
                key={sc.label}
                className="rounded-xl border border-borderSubtle/80 bg-terminal p-3 space-y-1.5"
              >
                <div className="flex items-center justify-between">
                  <span className="text-[10px] font-black tracking-wider text-gold">
                    {sc.label} SCENARIO
                  </span>
                  <span className={`rounded border px-2 py-0.5 text-[10px] font-mono font-bold ${badgeTone(sc.direction)}`}>
                    {sc.probabilityPct}% · {sc.direction}
                  </span>
                </div>
                <div className="font-semibold text-slate-100">{sc.title}</div>
                <div className="font-mono text-[11px] text-gold-bright">{sc.targetOrTrigger}</div>
                <p className="text-[11px] text-slate-400">{sc.rationale}</p>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* 8-Model Coordinated Ensemble & 8-Gate Validator */}
      {(ensemble || entryGates) && (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          {ensemble && (
            <div className="zodice-card p-4 space-y-2.5">
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold uppercase tracking-wider text-gold">
                  8-Model Analytical Ensemble
                </span>
                <span className="text-[11px] font-mono text-slate-300">
                  {ensemble.directionalProbabilityLabel}
                </span>
              </div>
              <div className="grid grid-cols-2 gap-1.5 text-[11px]">
                {ensemble.models.map((m) => (
                  <div
                    key={m.modelId}
                    className="flex items-center justify-between rounded border border-borderSubtle/70 bg-terminal px-2.5 py-1.5"
                    title={m.evidence}
                  >
                    <span className="truncate text-slate-300 pr-2">{m.name}</span>
                    <span className={`shrink-0 rounded border px-1.5 py-0.5 text-[10px] font-bold ${badgeTone(m.direction)}`}>
                      {m.direction}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}

          {entryGates && (
            <div className="zodice-card p-4 space-y-2.5">
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold uppercase tracking-wider text-gold">
                  8-Gate Entry Quality Validator
                </span>
                <span className={`text-[11px] font-mono font-bold ${entryGates.allPassed ? 'text-bull-bright' : 'text-yellow-300'}`}>
                  {entryGates.passedCount}/{entryGates.totalGates} GATES PASSED
                </span>
              </div>
              <div className="grid grid-cols-2 gap-1.5 text-[11px]">
                {entryGates.gates.map((g) => (
                  <div
                    key={g.gate}
                    className="flex items-center justify-between rounded border border-borderSubtle/70 bg-terminal px-2.5 py-1.5"
                    title={g.detail}
                  >
                    <span className="truncate text-slate-300 pr-2">
                      G{g.gate}: {g.name}
                    </span>
                    <span className={`shrink-0 text-[10px] font-bold ${g.passed ? 'text-bull-bright' : 'text-bear-bright'}`}>
                      {g.passed ? 'PASS' : 'HOLD'}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      {/* AI REASONING & REQUIRED FORMAT REPORT PANEL */}
      <div className="zodice-card p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-gold">
            <Brain className="h-4 w-4" /> AI Reasoning &amp; Institutional Analysis Report
          </span>
          <div className="flex flex-wrap items-center gap-2">
            <button
              onClick={() => setShowRawReport((v) => !v)}
              className="zodice-btn-ghost min-h-[48px] lg:min-h-[36px] px-3 py-1.5 text-[11px] whitespace-nowrap shrink-0"
            >
              <Activity className="h-3.5 w-3.5" />
              {showRawReport ? 'Structured View' : 'Full Terminal Report'}
            </button>
            {report?.formattedText && (
              <button
                onClick={handleCopyReport}
                className="zodice-btn-ghost min-h-[48px] lg:min-h-[36px] px-3 py-1.5 text-[11px] whitespace-nowrap shrink-0"
              >
                {copied ? <Check className="h-3.5 w-3.5 text-bull-bright" /> : <Copy className="h-3.5 w-3.5" />}
                {copied ? 'Copied' : 'Copy Report'}
              </button>
            )}
          </div>
        </div>

        {showRawReport && report?.formattedText ? (
          <pre className="max-h-80 overflow-y-auto rounded-lg border border-borderSubtle bg-terminal p-3 font-mono text-[11px] leading-relaxed text-slate-200 whitespace-pre-wrap">
            {report.formattedText}
          </pre>
        ) : (
          <div className="grid grid-cols-1 gap-1.5 md:grid-cols-2 text-xs">
            {(report?.aiReasoning ?? [
              `1. Decision: ${tradeDecision}`,
              `2. H4 Swing Structure: ${analysis.H4?.summary ?? 'Pending'}`,
              `3. H1 Primary SMC: ${analysis.H1?.summary ?? 'Pending'}`,
              `4. M30 Confirmation: ${analysis.M30?.summary ?? 'Pending'}`,
              `5. M15 Setup: ${analysis.M15?.summary ?? 'Pending'}`,
              `6. M5 Entry: ${analysis.M5?.summary ?? 'Pending'}`,
            ]).map((line, i) => (
              <div
                key={i}
                className="rounded-lg border border-borderSubtle/60 bg-terminal px-3 py-2 text-slate-300"
              >
                {line}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
};
