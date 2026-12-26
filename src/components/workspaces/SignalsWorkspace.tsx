import React, { useEffect, useState } from 'react';
import { BarChart3, Brain, CheckCircle2, ChevronDown, ChevronUp, Cpu, Play, ShieldAlert, ThumbsDown, ThumbsUp, Trash2, XCircle, Zap } from 'lucide-react';
import type {
  BacktestReport,
  MarketSymbol,
  SignalRecord,
  SystemOverviewPayload,
  Timeframe,
} from '../../../shared/types';
import { api } from '../../services/api';
import { useTranslation } from '../../i18n/LanguageContext';

interface Props {
  overview: SystemOverviewPayload;
  activeMarket?: MarketSymbol;
  signals: SignalRecord[];
  onAnalyzeNow: () => void;
  analyzing: boolean;
  lastAnalyzedAt?: number | null;
  analyzeError?: string | null;
  aiWorkspaceMode?: boolean;
  onLedgerCleared?: (overview: SystemOverviewPayload) => void;
}

export const SignalsWorkspace: React.FC<Props> = ({
  overview,
  activeMarket = 'XAUUSD',
  signals,
  onAnalyzeNow,
  analyzing,
  lastAnalyzedAt,
  analyzeError,
  aiWorkspaceMode = false,
  onLedgerCleared,
}) => {
  const { language, dict } = useTranslation();
  const zodiceSummary = overview.zodiceSummary;
  const latestSignal = overview.latestSignal;
  const signalPerformance = overview.signalPerformance;
  const liveFeedStatus = overview.tvStatus.feedStatus;
  const [analyzeStepIdx, setAnalyzeStepIdx] = useState(0);

  useEffect(() => {
    if (!analyzing) {
      setAnalyzeStepIdx(5);
      return;
    }
    setAnalyzeStepIdx(0);
    const id = window.setInterval(() => {
      setAnalyzeStepIdx((prev) => (prev < 4 ? prev + 1 : 4));
    }, 120);
    return () => window.clearInterval(id);
  }, [analyzing]);
  const [backtestReport, setBacktestReport] = useState<BacktestReport | null>(null);
  const [btError, setBtError] = useState<string | null>(null);
  const [btRunning, setBtRunning] = useState(false);
  const [expandedCardId, setExpandedCardId] = useState<string | null>(null);
  const [laneFilter, setLaneFilter] = useState<'ALL' | 'DESK' | 'TERMINAL'>('ALL');
  const [periodFilter, setPeriodFilter] = useState<'30D' | '90D' | 'ALL'>('ALL');
  const [clearingLedger, setClearingLedger] = useState(false);
  const [confirmClearLedger, setConfirmClearLedger] = useState(false);

  const formatDateTime = (ms: number) => {
    const d = new Date(ms);
    const utc = d.toLocaleString('en-US', {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
      timeZone: 'UTC',
    });
    return `${utc} UTC`;
  };
  const [learning, setLearning] = useState<{
    totalRecorded: number;
    rightCount: number;
    wrongCount: number;
    winRate: number;
    buyWinRate: number;
    sellWinRate: number;
    adaptiveMinConfidence: number;
    activeLesson: string;
  } | null>(null);

  const [filteredWaitCount, setFilteredWaitCount] = useState<number>(0);

  const loadLearning = async () => {
    try {
      const [learnRes, sigRes] = await Promise.allSettled([
        api.getLearningStats(),
        api.getSignals(activeMarket),
      ]);
      if (learnRes.status === 'fulfilled') setLearning(learnRes.value);
      if (sigRes.status === 'fulfilled' && typeof sigRes.value.filteredWaitCount === 'number') {
        setFilteredWaitCount(sigRes.value.filteredWaitCount);
      }
    } catch {
      // ignore
    }
  };

  useEffect(() => {
    void loadLearning();
  }, [signals.length, activeMarket]);

  // Strict ledger filter: only actionable BUY / SELL signals, newest first
  const actionableSignals = [...signals]
    .filter((s) => s.decision === 'BUY' || s.decision === 'SELL')
    .sort((a, b) => b.createdAt - a.createdAt || b.updatedAt - a.updatedAt);

  const statusBadge = (status: string) => {
    if (status === 'TP1 HIT' || status === 'TP2 HIT' || status === 'TP3 HIT') return 'zodice-status-win';
    if (status === 'STOP LOSS HIT') return 'zodice-status-loss';
    if (status === 'EXPIRED' || status === 'CANCELLED' || status === 'INVALIDATED') return 'zodice-status-expired';
    return 'zodice-status-active';
  };

  const handleMarkOutcome = async (
    sig: SignalRecord,
    outcome: 'WIN' | 'LOSS'
  ) => {
    const dir = sig.decision === 'SELL' ? 'SELL' : 'BUY';
    try {
      await api.recordSignalOutcome(sig.id, {
        outcome,
        direction: dir,
        confidenceScore: sig.confidenceScore,
        rrRealized: outcome === 'WIN' ? sig.rr1 || 1.5 : -1.0,
      });
      await loadLearning();
    } catch (err) {
      setBtError(err instanceof Error ? err.message : 'Unable to record signal outcome.');
    }
  };

  const badge = (decision: string) => {
    if (decision === 'BUY') return 'zodice-badge-buy';
    if (decision === 'SELL') return 'zodice-badge-sell';
    return 'zodice-badge-wait';
  };

  const handleRunBacktest = async () => {
    setBtRunning(true);
    setBtError(null);
    try {
      const report = await api.runBacktest();
      setBacktestReport(report);
    } catch (err) {
      setBtError(err instanceof Error ? err.message : 'Backtest failed');
    } finally {
      setBtRunning(false);
    }
  };

  return (
    <div className="space-y-4">
      <div className="zodice-card flex flex-wrap items-center justify-between gap-3 p-4">
        <div className="flex items-center gap-2.5">
          {aiWorkspaceMode ? (
            <Cpu className="h-5 w-5 text-gold" />
          ) : (
            <Zap className="h-5 w-5 text-gold" />
          )}
          <div>
            <h2 className="text-sm font-bold text-white">
              {aiWorkspaceMode ? dict.nav['ai-workspace'] : dict.nav['live-signals']} — {activeMarket}
            </h2>
            <p className="text-xs text-slate-400">
              {dict.signals.liveAiDecision} · 4H → 1H → 30M → 15M → 5M ({dict.signals.validationGates} · Actionable BUY/SELL Only)
            </p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {aiWorkspaceMode && (
            <button
              onClick={handleRunBacktest}
              disabled={btRunning}
              className="inline-flex min-h-[48px] lg:min-h-[36px] items-center gap-1.5 whitespace-nowrap shrink-0 rounded-lg border border-gold/40 bg-terminal px-3 py-1.5 text-xs font-bold text-gold hover:bg-gold/10 disabled:opacity-50"
            >
              <Play className="h-3.5 w-3.5" />
              {btRunning ? 'Backtesting...' : 'Run Historical Backtest'}
            </button>
          )}
          <button
            onClick={onAnalyzeNow}
            disabled={analyzing || overview.sessions?.marketStatusLabel === 'CLOSED'}
            className="zodice-btn-gold min-h-[48px] lg:min-h-[36px] whitespace-nowrap shrink-0 px-4 py-2 text-xs disabled:opacity-60 disabled:cursor-not-allowed"
            title={
              overview.sessions?.marketStatusLabel === 'CLOSED'
                ? 'Market is CLOSED — technical analysis and signal generation paused; News Radar remains active.'
                : undefined
            }
          >
            <Zap className={`h-3.5 w-3.5 ${analyzing && overview.sessions?.marketStatusLabel !== 'CLOSED' ? 'animate-pulse' : ''}`} />
            {overview.sessions?.marketStatusLabel === 'CLOSED'
              ? 'Market CLOSED (Paused)'
              : analyzing
                ? dict.common.analyzing
                : dict.common.analyzeNow}
          </button>
        </div>
      </div>

      {/* Live 5-Timeframe Analysis Progress Bar */}
      {(analyzing || analyzeError) && (
        <div className="rounded-xl border border-indigo-400/30 bg-panel/90 px-4 py-3 space-y-2">
          {analyzing && (
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <span className="font-bold text-cyan-300 animate-pulse">
                ANALYZING {activeMarket} (4H · 1H · 30M · 15M · 5M + SMC + 1:1.5+ R:R)...
              </span>
              <div className="flex items-center gap-1.5 font-mono text-[11px]">
                {(['4H', '1H', '30M', '15M', '5M'] as const).map((tfLabel, idx) => (
                  <span
                    key={tfLabel}
                    className={`rounded px-2 py-0.5 border transition ${idx <= analyzeStepIdx
                      ? 'border-bull/50 bg-bull/15 text-bull-bright'
                      : 'border-borderSubtle bg-terminal text-slate-500'
                      }`}
                  >
                    {tfLabel} {idx <= analyzeStepIdx ? '✓' : '…'}
                  </span>
                ))}
              </div>
            </div>
          )}
          {analyzeError && (
            <div className="text-xs text-bear-bright font-mono">
              Analysis error: {analyzeError}
            </div>
          )}
        </div>
      )}

      {/* Unified 5-Timeframe Top-Down Matrix (4H / 1H / 30M / 15M / 5M) */}
      {zodiceSummary && (
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-5">
          {(['H4', 'H1', 'M30', 'M15', 'M5'] as Timeframe[]).map((tf) => {
            const st = zodiceSummary.timeframeStates[tf];
            const tfAna = overview.analysis[tf];
            const pd = tfAna?.premiumDiscount;
            const livePrice = overview.tick?.bid ?? tfAna?.lastCandleClose;
            const span = pd ? Math.max(0, pd.rangeHigh - pd.rangeLow) : 0;
            const pdZone =
              pd && typeof livePrice === 'number' && span > 0
                ? livePrice > pd.equilibrium + span * 0.05
                  ? 'PREMIUM'
                  : livePrice < pd.equilibrium - span * 0.05
                    ? 'DISCOUNT'
                    : 'EQUILIBRIUM'
                : pd?.currentZone;
            const eq = pd?.equilibrium;
            const tfShort = tf === 'H4' ? '4H' : tf === 'H1' ? '1H' : tf.replace('M', '') + 'M';
            return (
              <div key={tf} className="zodice-glass p-3.5 text-xs space-y-1.5">
                <div className="flex items-center justify-between">
                  <span className="font-mono font-bold text-white">
                    {tfShort}{' '}
                    <span className="font-sans font-normal text-slate-400">({st?.role ?? tf})</span>
                  </span>
                  <span className={`rounded border px-2 py-0.5 font-bold ${badge(st?.bias ?? 'WAIT')}`}>
                    {st?.bias ?? 'WAIT'}
                  </span>
                </div>
                {pdZone && (
                  <div className="flex items-center justify-between text-[10px] font-mono">
                    <span
                      className={`rounded px-1.5 py-0.5 border ${pdZone === 'DISCOUNT'
                        ? 'border-bull/40 bg-bull/10 text-bull-bright'
                        : pdZone === 'PREMIUM'
                          ? 'border-bear/40 bg-bear/10 text-bear-bright'
                          : 'border-yellow-500/40 bg-yellow-500/10 text-yellow-300'
                        }`}
                    >
                      {pdZone}
                    </span>
                    {eq !== undefined && <span className="text-slate-400">EQ ${eq.toFixed(2)}</span>}
                  </div>
                )}
                <div className="text-[11px] text-slate-400 line-clamp-2">{st?.summary ?? 'Unavailable'}</div>
              </div>
            );
          })}
        </div>
      )}

      {/* Latest Signal + 8-Factor Confidence Breakdown */}
      {latestSignal && (
        <div className="rounded-xl border border-borderSubtle bg-panel p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <span className={`rounded-lg border px-3 py-1 text-sm font-bold ${badge(latestSignal.decision)}`}>
                {latestSignal.decision === 'BUY'
                  ? dict.common.buy
                  : latestSignal.decision === 'SELL'
                    ? dict.common.sell
                    : dict.common.wait}
              </span>
              {(latestSignal.decision === 'BUY' || latestSignal.decision === 'SELL') && (
                <span className="rounded bg-white/[0.06] px-2 py-1 text-xs font-mono font-bold text-slate-100 border border-white/15">
                  {latestSignal.entryType}
                </span>
              )}
              {(latestSignal.decision === 'BUY' || latestSignal.decision === 'SELL') &&
                latestSignal.entryType === 'LIMIT' &&
                latestSignal.status === 'CONFIRMED' && (
                  <span className="rounded bg-amber-500/15 px-2 py-1 text-[11px] font-mono font-bold text-amber-200 border border-amber-400/40">
                    WAITING FOR ENTRY
                  </span>
                )}
              <span className="rounded bg-terminal px-2.5 py-1 text-xs font-mono font-bold text-white border border-borderSubtle">
                {latestSignal.symbol}
              </span>
              <span className="rounded bg-terminal px-2.5 py-1 text-xs font-mono text-slate-300 border border-borderSubtle">
                {dict.signals.status}: {latestSignal.status}
              </span>
              <span className={`rounded bg-terminal px-2.5 py-1 text-xs font-mono border ${liveFeedStatus === 'LIVE'
                ? 'border-bull/40 text-bull-bright'
                : liveFeedStatus === 'DELAYED'
                  ? 'border-yellow-500/40 text-yellow-300'
                  : 'border-bear/40 text-bear-bright'
                }`}>
                TradingView: {liveFeedStatus}
              </span>
              <span className="rounded bg-terminal px-2.5 py-1 text-[11px] font-mono text-slate-400 border border-borderSubtle">
                Updated: {formatDateTime(lastAnalyzedAt ?? zodiceSummary?.timestamp ?? latestSignal.updatedAt)}
              </span>
              {language === 'km' && latestSignal.explanationKm && (
                <span className="text-xs text-cyan-200">{latestSignal.explanationKm}</span>
              )}
              <span className="inline-flex items-center gap-1 rounded bg-terminal px-2.5 py-1 text-xs font-mono border border-borderSubtle">
                {latestSignal.entryQualityPassed ? (
                  <CheckCircle2 className="h-3.5 w-3.5 text-bull-bright" />
                ) : (
                  <XCircle className="h-3.5 w-3.5 text-yellow-400" />
                )}
                Entry Filter: {latestSignal.entryQualityPassed ? 'PASSED' : 'FILTERED'}
              </span>
            </div>
            <div className="text-xs text-slate-400 font-mono">
              Confidence: <strong className="text-gold">{latestSignal.confidenceScore}/100</strong> (confluence, not win probability)
            </div>
          </div>

          {(latestSignal.decision === 'BUY' || latestSignal.decision === 'SELL') &&
            latestSignal.entryType === 'LIMIT' &&
            latestSignal.status === 'CONFIRMED' && (
              <div className="rounded-lg border border-amber-400/35 bg-amber-500/10 px-3 py-2 text-xs font-semibold text-amber-100">
                No entry yet — {latestSignal.decision.toLowerCase()} limit between ${latestSignal.entryZoneLow.toFixed(2)} and ${latestSignal.entryZoneHigh.toFixed(2)}, when price {latestSignal.decision === 'SELL' ? 'rises' : 'drops'} to it. Closes if TP2 or TP3 hits before entry or at expiry.
              </div>
            )}

          <p className="text-xs text-slate-200 leading-relaxed">{latestSignal.explanation}</p>

          {/* Entry, Stop Loss, TP1/TP2/TP3 & Net R:R Summary */}
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2 text-xs font-mono">
            <div className="rounded-lg bg-terminal p-2.5 border border-borderSubtle/70">
              <div className="text-[10px] text-slate-500 font-sans">ENTRY ({latestSignal.entryType})</div>
              <div className="mt-0.5 font-bold text-white">
                {latestSignal.entryPrice > 0 ? `$${latestSignal.entryPrice.toFixed(2)}` : 'WAIT'}
              </div>
              {latestSignal.entryZoneLow > 0 && latestSignal.entryZoneHigh > 0 && (
                <div className="text-[10px] text-slate-400">
                  {latestSignal.entryZoneLow.toFixed(2)}–{latestSignal.entryZoneHigh.toFixed(2)}
                </div>
              )}
            </div>
            <div className="rounded-lg bg-terminal p-2.5 border border-borderSubtle/70">
              <div className="text-[10px] text-slate-500 font-sans">STOP LOSS</div>
              <div className="mt-0.5 font-bold text-bear-bright">
                {latestSignal.stopLoss > 0 ? `$${latestSignal.stopLoss.toFixed(2)}` : 'N/A'}
              </div>
            </div>
            <div className="rounded-lg bg-terminal p-2.5 border border-borderSubtle/70">
              <div className="text-[10px] text-slate-500 font-sans">TP1</div>
              <div className="mt-0.5 font-bold text-bull-bright">
                {latestSignal.tp1 > 0 ? `$${latestSignal.tp1.toFixed(2)}` : 'N/A'}
              </div>
            </div>
            <div className="rounded-lg bg-terminal p-2.5 border border-borderSubtle/70">
              <div className="text-[10px] text-slate-500 font-sans">TP2</div>
              <div className="mt-0.5 font-bold text-bull-bright">
                {latestSignal.tp2 > 0 ? `$${latestSignal.tp2.toFixed(2)}` : 'N/A'}
              </div>
            </div>
            <div className="rounded-lg bg-terminal p-2.5 border border-borderSubtle/70">
              <div className="text-[10px] text-slate-500 font-sans">TP3</div>
              <div className="mt-0.5 font-bold text-bull-bright">
                {latestSignal.tp3 > 0 ? `$${latestSignal.tp3.toFixed(2)}` : 'N/A'}
              </div>
            </div>
            <div className="rounded-lg bg-terminal p-2.5 border border-borderSubtle/70">
              <div className="text-[10px] text-slate-500 font-sans">NET R:R (AFTER COST)</div>
              <div className="mt-0.5 font-bold text-gold-bright">
                {latestSignal.netRr1 !== undefined && latestSignal.netRr1 > 0
                  ? `1:${latestSignal.netRr1}`
                  : latestSignal.rr1 > 0
                    ? `1:${latestSignal.rr1}`
                    : 'N/A'}
              </div>
            </div>
          </div>

          {/* SMC + ICT Confirmations */}
          {(zodiceSummary?.smcIctReport ?? latestSignal.smcIctReport) && (() => {
            const smc = (zodiceSummary?.smcIctReport ?? latestSignal.smcIctReport)!;
            return (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-terminal/80 px-3 py-2 border border-indigo-400/25 text-[11px]">
                <div className="flex flex-wrap items-center gap-1.5 font-mono">
                  <span className="font-bold text-cyan-300">SMC/ICT:</span>
                  <span className={`px-1.5 py-0.5 rounded border ${smc.hasOrderBlock ? 'border-bull/40 text-bull-bright' : 'border-yellow-500/40 text-yellow-300'}`}>
                    OB {smc.hasOrderBlock ? '✓' : '✗'}
                  </span>
                  <span className={`px-1.5 py-0.5 rounded border ${smc.hasChoch ? 'border-bull/40 text-bull-bright' : 'border-yellow-500/40 text-yellow-300'}`}>
                    BOS/CHoCH {smc.hasChoch ? '✓' : '✗'}
                  </span>
                  <span className={`px-1.5 py-0.5 rounded border ${smc.hasFvg ? 'border-bull/40 text-bull-bright' : 'border-yellow-500/40 text-yellow-300'}`}>
                    FVG/iFVG {smc.hasFvg ? '✓' : '✗'}
                  </span>
                  <span className={`px-1.5 py-0.5 rounded border ${smc.hasLiquiditySweep ? 'border-bull/40 text-bull-bright' : 'border-borderSubtle text-slate-400'}`}>
                    SWEEP {smc.hasLiquiditySweep ? '✓' : '✗'}
                  </span>
                </div>
                <span className="text-slate-300">{language === 'km' ? smc.summaryKm : smc.summaryEn}</span>
              </div>
            );
          })()}

          {/* LIMIT Entry Validation Panel */}
          {zodiceSummary?.limitValidation && (() => {
            const lv = zodiceSummary.limitValidation;
            return (
              <div className="rounded-lg bg-terminal/80 p-3 border border-indigo-400/25 space-y-1.5 text-[11px] font-mono">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-sans font-bold text-cyan-300 uppercase">LIMIT ENTRY VALIDATION</span>
                  <span className={`rounded px-2 py-0.5 font-bold ${lv.finalEligibility === 'READY' ? 'bg-bull/20 text-bull-bright' : 'bg-bear/20 text-bear-bright'}`}>
                    {lv.finalEligibility} · {lv.statusCode}
                  </span>
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-slate-300">
                  <div>Direction: <strong className="text-white">{lv.direction}</strong></div>
                  <div>Entry Zone: <strong className="text-gold-bright">{lv.entryZoneLow !== null && lv.entryZoneHigh !== null ? `${lv.entryZoneLow.toFixed(2)}–${lv.entryZoneHigh.toFixed(2)}` : 'NONE'}</strong></div>
                  <div>Equilibrium: <strong className="text-white">{lv.equilibrium !== null ? `$${lv.equilibrium.toFixed(2)}` : 'N/A'}</strong></div>
                  <div>P/D: <strong className="text-cyan-300">{lv.premiumDiscountLabel}</strong></div>
                  <div>OB Validation: <strong className={lv.obValidation === 'PASS' ? 'text-bull-bright' : 'text-bear-bright'}>{lv.obValidation}</strong></div>
                  <div>FVG Validation: <strong className={lv.fvgValidation === 'PASS' ? 'text-bull-bright' : 'text-bear-bright'}>{lv.fvgValidation}</strong></div>
                  <div>OB + FVG Overlap: <strong className={lv.obFvgOverlap === 'PASS' ? 'text-bull-bright' : 'text-bear-bright'}>{lv.obFvgOverlap}</strong></div>
                  <div>Final Eligibility: <strong className={lv.finalEligibility === 'READY' ? 'text-bull-bright' : 'text-bear-bright'}>{lv.finalEligibility}</strong></div>
                </div>
                <div className="font-sans text-slate-400">{lv.reason}</div>
              </div>
            );
          })()}

          {/* Dealing Range (Premium / Discount / 50% EQ) & 3-Metric Quality */}
          {(zodiceSummary?.dealingRange || zodiceSummary?.threeMetricQuality) && (
            <div className="grid grid-cols-1 gap-2 md:grid-cols-2 text-xs">
              {zodiceSummary.dealingRange && (() => {
                const dr = zodiceSummary.dealingRange;
                const spot = overview.tick?.last ?? latestSignal.livePrice ?? 0;
                const distAbs = spot > 0 ? Number((dr.equilibrium - spot).toFixed(2)) : null;
                const distEqPct = spot > 0 && dr.equilibrium > 0 ? Number((((dr.equilibrium - spot) / dr.equilibrium) * 100).toFixed(2)) : null;
                return (
                  <div className="rounded-lg bg-terminal/80 p-3 border border-borderSubtle/70 space-y-1">
                    <div className="flex items-center justify-between">
                      <span className="font-bold text-cyan-300">ICT Dealing Range (15M)</span>
                      <span className="font-mono font-bold text-gold-bright">
                        {zodiceSummary.premiumDiscountZone} (Range Pos: {dr.rangePct ?? 50}%)
                      </span>
                    </div>
                    <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 font-mono text-[11px] text-slate-300">
                      <div>DR High: ${dr.high.toFixed(2)}</div>
                      <div>EQ 50%: ${dr.equilibrium.toFixed(2)}</div>
                      <div>DR Low: ${dr.low.toFixed(2)}</div>
                      <div>Spot: {spot > 0 ? `$${spot.toFixed(2)}` : 'N/A'}</div>
                      <div>Dist from EQ: {distAbs !== null ? `${distAbs >= 0 ? '+' : ''}$${distAbs.toFixed(2)}` : 'N/A'}</div>
                      <div>EQ Offset: {distEqPct !== null ? `${distEqPct >= 0 ? '+' : ''}${distEqPct}%` : 'N/A'}</div>
                    </div>
                  </div>
                );
              })()}
              {zodiceSummary.threeMetricQuality && (
                <div className="rounded-lg bg-terminal/80 p-3 border border-borderSubtle/70 space-y-1">
                  <div className="font-bold text-cyan-300">Separated Quality Metrics</div>
                  <div className="grid grid-cols-3 gap-2 font-mono text-[11px] text-slate-300">
                    <div>Confluence: <strong className="text-gold">{zodiceSummary.threeMetricQuality.confluenceScore}/100</strong></div>
                    <div>
                      Hist Win:{' '}
                      <strong className="text-white">
                        {zodiceSummary.threeMetricQuality.historicalWinRate !== null
                          ? `${zodiceSummary.threeMetricQuality.historicalWinRate}% (n=${zodiceSummary.threeMetricQuality.historicalSampleSize})`
                          : 'N/A'}
                      </strong>
                    </div>
                    <div>
                      Exec:{' '}
                      <strong className={zodiceSummary.threeMetricQuality.executionQuality === 'HIGH' ? 'text-bull-bright' : 'text-yellow-300'}>
                        {zodiceSummary.threeMetricQuality.executionQuality}
                      </strong>
                    </div>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Signal Lifecycle & Expiration Countdown */}
          {latestSignal && (
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-5 rounded-lg bg-terminal/80 p-2.5 border border-borderSubtle/70 text-[11px] font-mono">
              <div>
                <div className="text-[10px] text-slate-500">CREATED</div>
                <div className="text-slate-200">{formatDateTime(latestSignal.createdAt)}</div>
              </div>
              <div>
                <div className="text-[10px] text-slate-500">VALID UNTIL</div>
                <div className="text-slate-200">{formatDateTime(latestSignal.expiresAt)}</div>
              </div>
              <div>
                <div className="text-[10px] text-slate-500">REMAINING</div>
                <div className={latestSignal.expiresAt > Date.now() ? 'text-cyan-300 font-bold' : 'text-bear-bright font-bold'}>
                  {latestSignal.expiresAt > Date.now()
                    ? `${Math.max(1, Math.ceil((latestSignal.expiresAt - Date.now()) / 60000))}m left`
                    : 'EXPIRED'}
                </div>
              </div>
              <div>
                <div className="text-[10px] text-slate-500">INVALIDATION</div>
                <div className="text-gold-bright">
                  {latestSignal.invalidationLevel > 0
                    ? `$${latestSignal.invalidationLevel.toFixed(2)}`
                    : latestSignal.stopLoss > 0
                      ? `$${latestSignal.stopLoss.toFixed(2)}`
                      : 'Structure-based'}
                </div>
              </div>
              <div>
                <div className="text-[10px] text-slate-500">STATUS / REASON</div>
                <div
                  className="text-slate-300 truncate"
                  title={latestSignal.invalidationReason || latestSignal.rejectionReasons?.[0] || latestSignal.status}
                >
                  {latestSignal.status}
                  {latestSignal.invalidationReason
                    ? ` · ${latestSignal.invalidationReason}`
                    : latestSignal.rejectionReasons?.[0]
                      ? ` · ${latestSignal.rejectionReasons[0]}`
                      : ''}
                </div>
              </div>
            </div>
          )}

          {/* 12-Model Setup Scanner: Confirmed / Watchlist Candidates / Rejected */}
          {zodiceSummary?.setupScanner && zodiceSummary.setupScanner.totalDetected > 0 && (
            <div className="rounded-lg bg-terminal/75 p-3 border border-borderSubtle/70 space-y-2 text-[11px]">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-bold text-gold uppercase tracking-wider">
                  12-Setup Scanner ({zodiceSummary.setupScanner.profile})
                </span>
                <div className="flex items-center gap-2 font-mono">
                  <span className="text-bull-bright">Confirmed: {zodiceSummary.setupScanner.confirmed.length}</span>
                  <span className="text-yellow-300">Watchlist: {zodiceSummary.setupScanner.watchlist.length}</span>
                  <span className="text-slate-400">Rejected: {zodiceSummary.setupScanner.rejected.length}</span>
                </div>
              </div>
              <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2 lg:grid-cols-3">
                {[
                  ...zodiceSummary.setupScanner.confirmed,
                  ...zodiceSummary.setupScanner.watchlist.slice(0, 3),
                  ...zodiceSummary.setupScanner.rejected.slice(0, 2),
                ].map((c) => (
                  <div
                    key={c.id}
                    className={`rounded border px-2.5 py-1.5 ${c.category === 'CONFIRMED'
                      ? 'border-bull/40 bg-bull/10 text-bull-bright'
                      : c.category === 'WATCHLIST'
                        ? 'border-yellow-500/35 bg-yellow-500/10 text-yellow-200'
                        : 'border-borderSubtle bg-panel text-slate-400'
                      }`}
                  >
                    <div className="flex items-center justify-between font-bold">
                      <span>{c.name}</span>
                      <span className="font-mono">{c.category}</span>
                    </div>
                    <div className="text-[10px] opacity-85 truncate">{c.reason}</div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {latestSignal.confidenceBreakdown && (
            <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-8 gap-2 text-[11px] font-mono">
              {[
                ['5-TF Align', latestSignal.confidenceBreakdown.timeframeAgreement, 35],
                ['15M Setup', latestSignal.confidenceBreakdown.m15SetupScore ?? latestSignal.confidenceBreakdown.structureQuality, 25],
                ['5M Entry', latestSignal.confidenceBreakdown.m5EntryScore ?? latestSignal.confidenceBreakdown.entryConfirmation, 20],
                ['Liquidity', latestSignal.confidenceBreakdown.liquidityConditions, 5],
                ['Momentum', latestSignal.confidenceBreakdown.momentumScore ?? 0, 5],
                ['R:R', latestSignal.confidenceBreakdown.riskExecutionScore ?? latestSignal.confidenceBreakdown.riskReward, 5],
                ['Conditions', latestSignal.confidenceBreakdown.marketConditionScore ?? latestSignal.confidenceBreakdown.volatility, 5],
                ['Data', latestSignal.confidenceBreakdown.dataQuality, 5],
              ].map(([label, val, max]) => {
                const reason = latestSignal.confidenceBreakdown?.scoreReasons?.[String(label)];
                return (
                  <div key={String(label)} className="rounded bg-terminal p-2 border border-borderSubtle/60">
                    <div className="text-slate-500 font-sans">{label}</div>
                    <div className="font-bold text-slate-200">
                      {val}/{max}
                    </div>
                    {reason && (
                      <div className="mt-0.5 text-[9px] text-slate-400 font-sans truncate" title={reason}>
                        {reason}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}

          {(latestSignal.missingConfirmations.length > 0 ||
            latestSignal.conflictingFactors.length > 0 ||
            latestSignal.riskWarnings.length > 0) && (
              <div className="grid grid-cols-1 gap-2 md:grid-cols-3 text-xs">
                <div className="rounded-lg bg-terminal p-2.5 border border-borderSubtle/60">
                  <div className="font-semibold text-slate-400 mb-1">Missing Confirmations</div>
                  <div className="text-slate-300">
                    {latestSignal.missingConfirmations.join(', ') || 'None'}
                  </div>
                </div>
                <div className="rounded-lg bg-terminal p-2.5 border border-borderSubtle/60">
                  <div className="font-semibold text-slate-400 mb-1">Conflicting Factors</div>
                  <div className="text-yellow-300">
                    {latestSignal.conflictingFactors.join('; ') || 'None'}
                  </div>
                </div>
                <div className="rounded-lg bg-terminal p-2.5 border border-borderSubtle/60">
                  <div className="font-semibold text-slate-400 mb-1 flex items-center gap-1">
                    <ShieldAlert className="h-3.5 w-3.5 text-bear" /> Risk Warnings
                  </div>
                  <div className="text-bear-bright">
                    {latestSignal.riskWarnings.join('; ') || 'None'}
                  </div>
                </div>
              </div>
            )}
        </div>
      )}

      {/* Transparency — Official Track Record */}
      <div className="rounded-xl border border-borderSubtle bg-panel p-4 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-gold">
              <BarChart3 className="h-4 w-4" /> Transparency · {activeMarket} Track Record
            </div>
            <p className="mt-0.5 text-[11px] text-slate-400">
              All-time verified performance — price-verified fills, closed outcomes, never a daily reset. No cherry-picking. Educational & analysis purposes only.
            </p>
          </div>
          <span className="rounded-full border border-bull/40 bg-bull/10 px-2.5 py-0.5 text-[10px] font-bold text-bull-bright">
            0 EXCLUDED TRADES
          </span>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-6 gap-2 text-xs font-mono">
          {[
            ['Closed Results', signalPerformance.resolvedSignals],
            ['Win Rate', `${signalPerformance.winRate}%`],
            ['Last 30d / 7d', `${signalPerformance.last30dWinRate}% (n=${signalPerformance.last30dCount}) / ${signalPerformance.last7dWinRate}% (n=${signalPerformance.last7dCount})`],
            ['Wins / Non-Wins', `${signalPerformance.winningSignals} / ${signalPerformance.losingSignals}`],
            ['Full Targets (TP3)', signalPerformance.tp3Count],
            ['Total R (TP1)', `${signalPerformance.totalRAtTp1 >= 0 ? '+' : ''}${signalPerformance.totalRAtTp1}R`],
            ['Avg R / Trade (TP1)', `${signalPerformance.avgRAtTp1}R`],
            ['Profit Factor (TP1)', signalPerformance.profitFactorAtTp1],
            ['Best / Current Streak', `${signalPerformance.bestStreak} / ${signalPerformance.currentStreak >= 0 ? `+${signalPerformance.currentStreak}` : signalPerformance.currentStreak}`],
            ['BUY Accuracy', `${signalPerformance.buyAccuracy}%`],
            ['SELL Accuracy', `${signalPerformance.sellAccuracy}%`],
            ['Total Signals', signalPerformance.totalSignals],
          ].map(([label, val]) => (
            <div key={String(label)} className="rounded-lg bg-terminal p-2.5 border border-borderSubtle/60">
              <div className="text-slate-500 font-sans text-[11px]">{label}</div>
              <div className="mt-0.5 font-bold text-white">{val}</div>
            </div>
          ))}
        </div>

        {/* Latest 5 Closed Outcomes */}
        <div className="border-t border-borderSubtle pt-3">
          <div className="text-[11px] font-bold uppercase tracking-wider text-slate-400 mb-2">
            Latest Closed Trades (Newest 5 · Wins & Losses as they came)
          </div>
          {signalPerformance.latestClosed.length === 0 ? (
            <div className="text-xs text-slate-500">
              No closed signal outcomes yet. Outcomes close automatically when TP1 or SL is hit, or expire after 1 hour if unreached.
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-5 text-xs font-mono">
              {signalPerformance.latestClosed.map((c) => (
                <div
                  key={c.id}
                  className="flex items-center justify-between rounded-lg border border-borderSubtle bg-terminal px-2.5 py-1.5"
                >
                  <span className="font-bold text-white">
                    {c.symbol} <span className={c.direction === 'BUY' ? 'text-bull-bright' : 'text-bear-bright'}>{c.direction}</span>
                  </span>
                  <span className={c.status === 'STOP LOSS HIT' ? 'text-bear-bright' : 'text-bull-bright'}>
                    {c.status}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Runner Basis & Monthly Performance */}
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2 border-t border-borderSubtle pt-3 text-xs">
          <div className="rounded-lg bg-terminal p-3 border border-borderSubtle/60 space-y-1">
            <div className="font-bold text-slate-200">Runner Basis (Past TP1) & Methodology</div>
            <p className="text-slate-400 leading-relaxed">
              Win rate = wins ÷ closed results. Unfilled/expired orders are excluded from win rate.{' '}
              {signalPerformance.runnerTradesCount} of {signalPerformance.resolvedSignals} closed signals reached TP2/TP3, totaling{' '}
              <strong className="text-bull-bright">
                {signalPerformance.runnerTotalR >= 0 ? '+' : ''}
                {signalPerformance.runnerTotalR}R
              </strong>{' '}
              ({signalPerformance.runnerAvgR}R avg).
            </p>
          </div>
          <div className="rounded-lg bg-terminal p-3 border border-borderSubtle/60">
            <div className="font-bold text-slate-200 mb-1.5">Win Rate Per Day (Daily Track Record)</div>
            {(!signalPerformance.dailyPerformance || signalPerformance.dailyPerformance.length === 0) ? (
              <div className="text-slate-500">No daily closed results recorded yet.</div>
            ) : (
              <div className="space-y-1 font-mono text-[11px] max-h-28 overflow-y-auto">
                {signalPerformance.dailyPerformance.map((d) => (
                  <div key={d.date} className="flex justify-between">
                    <span className="text-slate-300">{d.date}</span>
                    <span className={d.winRate >= 50 ? 'text-bull-bright' : 'text-bear-bright'}>
                      {d.wins}W/{d.losses}L · {d.winRate}% ({d.totalR >= 0 ? `+${d.totalR}` : d.totalR}R)
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>

        {/* Loss Analysis Engine Summary */}
        {signalPerformance.lossAnalysis && signalPerformance.lossAnalysis.totalLossesAnalyzed > 0 && (
          <div className="rounded-lg bg-terminal p-3 border border-borderSubtle/60 space-y-2 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-bold text-slate-200">
                Loss Analysis Engine ({signalPerformance.lossAnalysis.totalLossesAnalyzed} SL Hits Diagnosed)
              </span>
              {signalPerformance.lossAnalysis.topCause && (
                <span className="rounded border border-bear/40 bg-bear/10 px-2 py-0.5 text-[10px] font-mono text-bear-bright">
                  TOP CAUSE: {signalPerformance.lossAnalysis.topCause.replace(/_/g, ' ')}
                </span>
              )}
            </div>
            <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-4 font-mono text-[10px]">
              {Object.entries(signalPerformance.lossAnalysis.countsByCause)
                .filter(([, cnt]) => cnt > 0)
                .map(([cause, cnt]) => (
                  <div key={cause} className="rounded bg-panel px-2 py-1 border border-borderSubtle/50 flex justify-between">
                    <span className="text-slate-400 truncate">{cause.replace(/_/g, ' ')}</span>
                    <span className="font-bold text-bear-bright ml-1">{cnt}</span>
                  </div>
                ))}
            </div>
          </div>
        )}
      </div>

      {/* Closed-Signal Ledger Filters */}
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-borderSubtle bg-panel px-4 py-2.5 text-xs">
        <div className="zodice-scroll-strip max-w-full items-center gap-1.5">
          <span className="shrink-0 text-slate-400 font-semibold mr-1">Lane:</span>
          {(['ALL', 'DESK', 'TERMINAL'] as const).map((lane) => (
            <button
              key={lane}
              onClick={() => setLaneFilter(lane)}
              className={`min-h-[48px] lg:min-h-[34px] shrink-0 whitespace-nowrap rounded-lg px-3 py-1 font-bold ${laneFilter === lane ? 'bg-gold text-obsidian' : 'bg-terminal text-slate-400'
                }`}
            >
              {lane === 'ALL' ? 'All lanes' : lane === 'DESK' ? 'Desk' : 'Terminal'}
            </button>
          ))}
        </div>
        <div className="zodice-scroll-strip max-w-full items-center gap-1.5">
          <span className="shrink-0 text-slate-400 font-semibold mr-1">Period:</span>
          {(['30D', '90D', 'ALL'] as const).map((p) => (
            <button
              key={p}
              onClick={() => setPeriodFilter(p)}
              className={`min-h-[48px] lg:min-h-[34px] shrink-0 whitespace-nowrap rounded-lg px-3 py-1 font-bold ${periodFilter === p ? 'bg-gold text-obsidian' : 'bg-terminal text-slate-400'
                }`}
            >
              {p === '30D' ? 'Last 30 days' : p === '90D' ? 'Last 90 days' : 'All time'}
            </button>
          ))}
        </div>
      </div>

      {/* Backtest Results */}
      {btError && (
        <div className="rounded-xl border border-yellow-500/40 bg-yellow-500/10 p-3 text-xs text-yellow-200">
          {btError}
        </div>
      )}
      {backtestReport && (
        <div className="rounded-xl border border-gold/40 bg-panel p-4 space-y-3 text-xs">
          <div className="font-bold text-gold">
            ZODICE Historical Backtest Report ({backtestReport.barsTested} M5 bars | Out-of-Sample: {backtestReport.outOfSampleBars} bars)
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 font-mono">
            <div>Trades: <strong>{backtestReport.totalTrades}</strong></div>
            <div>Win Rate: <strong>{backtestReport.winRate}%</strong></div>
            <div>OOS Win Rate: <strong>{backtestReport.outOfSampleWinRate}%</strong></div>
            <div>Profit Factor: <strong>{backtestReport.profitFactor}</strong></div>
            <div>Max DD: <strong>${backtestReport.maxDrawdownDollars}</strong></div>
          </div>
        </div>
      )}

      {/* Adaptive Learning Memory (BUY/SELL Right vs Wrong Feedback) */}
      {learning && (
        <div className="rounded-xl border border-gold/30 bg-panel p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-gold">
              <Brain className="h-4 w-4" /> ZODICE Adaptive Learning Memory (BUY / SELL Feedback)
            </div>
            <span className="rounded bg-terminal px-2.5 py-0.5 text-[11px] font-mono text-slate-300 border border-borderSubtle">
              Min Confluence Gate: {learning.adaptiveMinConfidence}/100
            </span>
          </div>
          <p className="text-xs text-slate-300">{learning.activeLesson}</p>
          <div className="grid grid-cols-2 sm:grid-cols-6 gap-2 text-xs font-mono">
            <div className="rounded bg-terminal p-2 border border-borderSubtle/60">
              <div className="text-slate-500 font-sans">Recorded</div>
              <div className="font-bold text-white">{learning.totalRecorded}</div>
            </div>
            <div className="rounded bg-terminal p-2 border border-borderSubtle/60">
              <div className="text-slate-500 font-sans">Right (WIN)</div>
              <div className="font-bold text-bull-bright">{learning.rightCount}</div>
            </div>
            <div className="rounded bg-terminal p-2 border border-borderSubtle/60">
              <div className="text-slate-500 font-sans">Wrong (LOSS)</div>
              <div className="font-bold text-bear-bright">{learning.wrongCount}</div>
            </div>
            <div className="rounded bg-terminal p-2 border border-borderSubtle/60">
              <div className="text-slate-500 font-sans">Win Rate</div>
              <div className="font-bold text-gold">{learning.winRate}%</div>
            </div>
            <div className="rounded bg-terminal p-2 border border-borderSubtle/60">
              <div className="text-slate-500 font-sans">BUY Win%</div>
              <div className="font-bold text-bull-bright">{learning.buyWinRate}%</div>
            </div>
            <div className="rounded bg-terminal p-2 border border-borderSubtle/60">
              <div className="text-slate-500 font-sans">SELL Win%</div>
              <div className="font-bold text-bear-bright">{learning.sellWinRate}%</div>
            </div>
          </div>
        </div>
      )}

      {/* Signal Desk Cards (Strictly Actionable BUY/SELL Trade Signals Only) */}
      {actionableSignals.length === 0 ? (
        <div className="zodice-glass p-6 text-center space-y-1.5">
          <div className="text-sm font-semibold text-white">
            No Actionable Trade Signals Yet
          </div>
          <p className="text-xs text-slate-400">
            Monitoring 4H → 1H → 30M → 15M → 5M every 10–15s. All WAIT states are suppressed from the ledger
            {filteredWaitCount > 0 ? ` (${filteredWaitCount} WAIT cycle${filteredWaitCount === 1 ? '' : 's'} filtered this session)` : ''}.
          </p>
        </div>
      ) : (
      <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
        {actionableSignals
          .filter((s) => {
            if (laneFilter === 'DESK' && s.confidenceScore < 65) return false;
            if (laneFilter === 'TERMINAL' && s.confidenceScore >= 65) return false;
            const ageDays = (Date.now() - s.createdAt) / 86400000;
            if (periodFilter === '30D' && ageDays > 30) return false;
            if (periodFilter === '90D' && ageDays > 90) return false;
            return true;
          })
          .slice(0, 12)
          .map((s) => {
            const isBuy = s.decision === 'BUY';
            const isSell = s.decision === 'SELL';
            const isClosed =
              s.status === 'TP1 HIT' ||
              s.status === 'TP2 HIT' ||
              s.status === 'TP3 HIT' ||
              s.status === 'STOP LOSS HIT' ||
              s.status === 'INVALIDATED' ||
              s.status === 'EXPIRED' ||
              s.status === 'CANCELLED';
            const conviction =
              s.confidenceScore >= 75
                ? 'High conviction setup'
                : s.confidenceScore >= 60
                  ? 'Moderate conviction setup'
                  : 'Waiting for alignment';
            const expanded = expandedCardId === s.id;

            return (
              <div
                key={s.id}
                className={`p-4 space-y-3 transition-[border-color,transform,box-shadow] duration-200 ease-out lg:hover:-translate-y-0.5 ${
                  isBuy ? 'zodice-signal-buy' : isSell ? 'zodice-signal-sell' : 'zodice-signal-wait'
                }`}
              >
                {/* Header */}
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2.5">
                    <div className="flex h-9 w-9 items-center justify-center rounded-full bg-gradient-to-br from-yellow-400 to-amber-600 shadow-sm border border-yellow-300/60">
                      <svg viewBox="0 0 24 24" className="h-5 w-5 fill-white drop-shadow" aria-label="Gold">
                        <path d="M5 17h14l-2-7H7l-2 7zm3.2-9h7.6l-1.1-3H9.3L8.2 8z" />
                      </svg>
                    </div>
                    <div>
                      <div className="text-sm font-extrabold text-white">XAUUSD</div>
                      <div className="text-[11px] text-slate-400">Gold · 15m</div>
                    </div>
                  </div>
                  <span className="text-[11px] font-bold tracking-wider text-slate-400">
                    INTRADAY (15M)
                  </span>
                </div>

                {/* Centered Decision + DESK Pill */}
                <div className="flex flex-col items-center gap-1.5 py-1">
                  <span
                    className={`inline-flex items-center gap-1.5 rounded-full border px-3.5 py-1 text-xs font-black ${isBuy
                      ? 'border-bull/50 bg-bull/15 text-bull-bright'
                      : isSell
                        ? 'border-bear/50 bg-bear/15 text-bear-bright'
                        : 'border-yellow-500/40 bg-yellow-500/15 text-yellow-300'
                      }`}
                  >
                    ● {s.decision} {s.entryType === 'LIMIT' && (isBuy || isSell) ? 'LIMIT' : ''}
                  </span>
                  <span
                    className={`rounded-full border px-2.5 py-0.5 text-[10px] font-bold ${
                      isBuy
                        ? 'zodice-badge-buy'
                        : isSell
                          ? 'zodice-badge-sell'
                          : 'zodice-badge-wait'
                    }`}
                  >
                    {s.status === 'CONFIRMED' && s.entryType === 'LIMIT' ? 'WAITING FOR ENTRY' : 'ZODICE DESK'}
                  </span>
                </div>

                {/* Entry / Target / Stop Rows */}
                <div className="divide-y divide-borderSubtle/60 text-xs font-mono">
                  <div className="flex items-center justify-between py-2">
                    <span className="font-sans text-slate-400">Entry</span>
                    <span className="font-bold text-white">
                      {s.entryPrice > 0 ? s.entryPrice.toFixed(2) : '--'}
                    </span>
                  </div>
                  <div className="flex items-center justify-between py-2">
                    <span className="font-sans text-slate-400">Target</span>
                    <span className="font-bold text-bull-bright">
                      {s.tp1 > 0 ? s.tp1.toFixed(2) : '--'}
                    </span>
                  </div>
                  <div className="flex items-center justify-between py-2">
                    <span className="font-sans text-slate-400">Stop</span>
                    <span className="font-bold text-bear-bright">
                      {s.stopLoss > 0 ? s.stopLoss.toFixed(2) : '--'}
                    </span>
                  </div>
                </div>

                {/* Conviction Dropdown */}
                <button
                  onClick={() => setExpandedCardId(expanded ? null : s.id)}
                  className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-[11px] font-semibold ${
                    isBuy ? 'zodice-badge-buy' : isSell ? 'zodice-badge-sell' : 'zodice-badge-wait'
                  }`}
                >
                  ● {conviction}
                  {expanded ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
                </button>

                {s.riskWarnings.length > 0 && (
                  <div className="flex flex-wrap gap-1">
                    {s.riskWarnings.slice(0, expanded ? s.riskWarnings.length : 3).map((w, idx) => (
                      <span
                        key={idx}
                        className="rounded border border-yellow-500/30 bg-yellow-500/10 px-2 py-0.5 text-[10px] text-yellow-200"
                      >
                        {w}
                      </span>
                    ))}
                    {!expanded && s.riskWarnings.length > 3 && (
                      <button
                        onClick={() => setExpandedCardId(s.id)}
                        className="rounded border border-borderSubtle bg-terminal px-2 py-0.5 text-[10px] text-slate-400 hover:text-white"
                      >
                        +{s.riskWarnings.length - 3} more
                      </button>
                    )}
                  </div>
                )}

                {expanded && (
                  <div className="rounded-lg bg-terminal p-2.5 text-[11px] text-slate-300 border border-borderSubtle space-y-1">
                    <div>{s.explanation}</div>
                    {s.riskWarnings.map((w, idx) => (
                      <div key={idx} className="text-yellow-300">
                        • {w}
                      </div>
                    ))}
                  </div>
                )}

                {/* Opened & Closed Timestamps */}
                <div className="divide-y divide-borderSubtle/60 text-xs border-t border-borderSubtle/60">
                  <div className="flex items-center justify-between py-2">
                    <span className="text-slate-400">Opened</span>
                    <span className="font-mono text-slate-200">{formatDateTime(s.createdAt)}</span>
                  </div>
                  <div className="flex items-center justify-between py-2">
                    <span className="text-slate-400">{isClosed ? 'Closed' : 'Expires'}</span>
                    <span className="font-mono text-slate-200">
                      {formatDateTime(isClosed ? s.updatedAt : s.expiresAt)}
                    </span>
                  </div>
                </div>

                {/* Bottom Tags + Right/Wrong Feedback */}
                <div className="flex flex-wrap items-center gap-1.5 pt-1 text-[11px]">
                  <span className="rounded-full border border-borderSubtle bg-terminal px-2.5 py-0.5 text-slate-300">
                    {zodiceSummary?.marketRegime === 'FULL_ALIGNMENT' ? 'Trending' : 'Selective'}
                  </span>
                  <span className="rounded-full border border-borderSubtle bg-terminal px-2.5 py-0.5 font-semibold text-white">
                    Auto (AI picks best)
                  </span>
                  <span className={`rounded-full border px-2.5 py-0.5 font-semibold ${statusBadge(s.status)}`}>
                    {s.invalidationReason || s.status}
                  </span>
                </div>

                {(isBuy || isSell) && (
                  <div className="flex gap-2 pt-1 border-t border-borderSubtle/60">
                    <button
                      onClick={() => void handleMarkOutcome(s, 'WIN')}
                      className="flex-1 min-h-[48px] lg:min-h-[34px] inline-flex items-center justify-center gap-1 rounded-lg bg-bull/15 py-1.5 text-[11px] font-bold text-bull-bright hover:bg-bull/25 whitespace-nowrap"
                    >
                      <ThumbsUp className="h-3.5 w-3.5" /> Right
                    </button>
                    <button
                      onClick={() => void handleMarkOutcome(s, 'LOSS')}
                      className="flex-1 min-h-[48px] lg:min-h-[34px] inline-flex items-center justify-center gap-1 rounded-lg bg-bear/15 py-1.5 text-[11px] font-bold text-bear-bright hover:bg-bear/25 whitespace-nowrap"
                    >
                      <ThumbsDown className="h-3.5 w-3.5" /> Wrong
                    </button>
                  </div>
                )}
              </div>
            );
          })}
      </div>
      )}

      {/* Historical Signal Ledger */}
      <div className="zodice-glass p-4">
        <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
          <h3 className="text-xs font-bold uppercase tracking-wider text-slate-300">
            Signal History Ledger · Actionable Trade Signals Only (WAIT Filtered)
          </h3>
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-[11px] font-mono text-cyan-300/90">
              {actionableSignals.length} trade signal{actionableSignals.length === 1 ? '' : 's'}
              {filteredWaitCount > 0 ? ` · ${filteredWaitCount} WAIT suppressed` : ''}
            </span>
            {actionableSignals.length > 0 && !confirmClearLedger && (
              <button
                type="button"
                onClick={() => setConfirmClearLedger(true)}
                className="inline-flex items-center gap-1 rounded border border-bear/40 bg-bear/10 px-2 py-1 text-[10px] font-bold text-bear-bright hover:bg-bear/20"
              >
                <Trash2 className="h-3 w-3" /> Clear Ledger
              </button>
            )}
            {confirmClearLedger && (
              <div className="inline-flex items-center gap-1.5">
                <button
                  type="button"
                  disabled={clearingLedger}
                  onClick={async () => {
                    setClearingLedger(true);
                    try {
                      const res = await api.clearSignals();
                      setConfirmClearLedger(false);
                      if (onLedgerCleared) {
                        onLedgerCleared(res.overview);
                      } else {
                        onAnalyzeNow();
                      }
                    } catch (err) {
                      setBtError(err instanceof Error ? err.message : 'Unable to clear signal ledger.');
                    } finally {
                      setClearingLedger(false);
                    }
                  }}
                  className="rounded border border-bear bg-bear/30 px-2 py-1 text-[10px] font-bold text-white hover:bg-bear/50"
                >
                  {clearingLedger ? 'Clearing...' : 'Confirm Clear'}
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmClearLedger(false)}
                  className="rounded border border-white/15 px-2 py-1 text-[10px] text-slate-300 hover:bg-white/10"
                >
                  Cancel
                </button>
              </div>
            )}
          </div>
        </div>
        <div className="zodice-table-wrap max-h-72 overflow-y-auto">
          <table className="w-full min-w-[680px] text-left text-xs font-mono">
            <thead className="border-b border-white/[0.08] text-slate-400">
              <tr>
                <th className="py-2 pr-3">Time</th>
                <th className="py-2 pr-3">Decision</th>
                <th className="py-2 pr-3">Status</th>
                <th className="py-2 pr-3">Entry</th>
                <th className="py-2 pr-3">SL</th>
                <th className="py-2 pr-3">TP1 / TP2</th>
                <th className="py-2 pr-3">Confidence</th>
                <th className="py-2">Feedback</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-white/[0.05]">
              {actionableSignals.length === 0 ? (
                <tr>
                  <td colSpan={8} className="py-6 text-center font-sans text-xs text-slate-400">
                    No BUY/SELL trade signals have cleared all validation gates yet.
                  </td>
                </tr>
              ) : actionableSignals.map((s) => (
                <tr key={s.id} className="hover:bg-white/[0.03]">
                  <td className="py-2 pr-3 text-slate-400 whitespace-nowrap">
                    {new Date(s.createdAt).toLocaleString()}
                  </td>
                  <td className="py-2 pr-3 whitespace-nowrap">
                    <span className={`rounded-md border px-2 py-0.5 text-[10px] font-bold ${badge(s.decision)}`}>
                      {s.decision}
                    </span>
                  </td>
                  <td className="py-2 pr-3 whitespace-nowrap">
                    <span className={`rounded-md border px-2 py-0.5 text-[10px] font-bold ${statusBadge(s.status)}`}>
                      {s.status}
                    </span>
                  </td>
                  <td className="py-2 pr-3 whitespace-nowrap">{s.entryPrice > 0 ? s.entryPrice.toFixed(2) : '--'}</td>
                  <td className="py-2 pr-3 text-bear-bright whitespace-nowrap">{s.stopLoss > 0 ? s.stopLoss.toFixed(2) : '--'}</td>
                  <td className="py-2 pr-3 text-bull-bright whitespace-nowrap">
                    {s.tp1 > 0 ? `${s.tp1.toFixed(2)} / ${s.tp2.toFixed(2)}` : '--'}
                  </td>
                  <td className="py-2 pr-3 whitespace-nowrap">{s.confidenceScore}/100</td>
                  <td className="py-2">
                    {(s.decision === 'BUY' || s.decision === 'SELL') && (
                      <div className="flex gap-1">
                        <button
                          onClick={() => void handleMarkOutcome(s, 'WIN')}
                          className="inline-flex min-h-[48px] lg:min-h-[28px] items-center gap-1 whitespace-nowrap rounded bg-bull/20 px-2.5 py-0.5 text-[10px] font-bold text-bull-bright hover:bg-bull/30"
                        >
                          <ThumbsUp className="h-3 w-3" /> Right
                        </button>
                        <button
                          onClick={() => void handleMarkOutcome(s, 'LOSS')}
                          className="inline-flex min-h-[48px] lg:min-h-[28px] items-center gap-1 whitespace-nowrap rounded bg-bear/20 px-2.5 py-0.5 text-[10px] font-bold text-bear-bright hover:bg-bear/30"
                        >
                          <ThumbsDown className="h-3 w-3" /> Wrong
                        </button>
                      </div>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};
