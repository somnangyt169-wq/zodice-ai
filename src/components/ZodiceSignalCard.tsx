import React, { useEffect, useRef, useState } from 'react';
import { AlertTriangle, CheckCircle2, Clock, Radio, Zap } from 'lucide-react';
import type { SystemOverviewPayload, Timeframe } from '../../shared/types';
import { useTranslation } from '../i18n/LanguageContext';
import { api } from '../services/api';

interface Props {
  overview: SystemOverviewPayload;
  selectedTf: Timeframe;
  onSelectTf: (tf: Timeframe) => void;
  onAnalyzeNow?: () => void;
  analyzing?: boolean;
}

const AUTO_ANALYZE_DEFAULT_SEC = 12;
const AUTO_ANALYZE_OPTIONS = [10, 12, 15] as const;

const TF_LABELS: Record<Timeframe, string> = {
  D1: '1D',
  H4: '4H',
  H1: '1H',
  M30: '30M',
  M15: '15M',
  M5: '5M',
  M1: '1M',
};

const TF_ROLES: Record<Timeframe, string> = {
  D1: 'DAILY MACRO · 1D',
  H4: 'SWING STRUCTURE · 4H',
  H1: 'PRIMARY SMC · 1H',
  M30: 'STRUCTURE CONFIRM · 30M',
  M15: 'SETUP TRIGGER · 15M',
  M5: 'ENTRY CONFIRMATION · 5M',
  M1: 'PRECISION ENTRY · LTF 1M',
};

export const ZodiceSignalCard: React.FC<Props> = ({
  overview,
  selectedTf,
  onSelectTf,
  onAnalyzeNow,
  analyzing = false,
}) => {
  const { language, dict } = useTranslation();
  const [autoAnalyze, setAutoAnalyze] = useState(true);
  const [autoIntervalSec, setAutoIntervalSec] = useState<number>(AUTO_ANALYZE_DEFAULT_SEC);
  const [unlockingRisk, setUnlockingRisk] = useState(false);
  const [autoCountdown, setAutoCountdown] = useState(AUTO_ANALYZE_DEFAULT_SEC);
  const [nowMs, setNowMs] = useState(Date.now());
  const onAnalyzeNowRef = useRef(onAnalyzeNow);
  const countdownRef = useRef(AUTO_ANALYZE_DEFAULT_SEC);
  const intervalRef = useRef(AUTO_ANALYZE_DEFAULT_SEC);

  useEffect(() => {
    onAnalyzeNowRef.current = onAnalyzeNow;
  }, [onAnalyzeNow]);

  useEffect(() => {
    intervalRef.current = autoIntervalSec;
    countdownRef.current = autoIntervalSec;
    setAutoCountdown(autoIntervalSec);
  }, [autoIntervalSec]);

  const { tick, tvStatus, latestSignal, analysis, indicators, zodiceSummary, signalPerformance, sessions } = overview;
  const isMarketClosed = sessions?.marketStatusLabel === 'CLOSED';
  const activeAna = analysis[selectedTf];
  const activeInd = indicators[selectedTf];

  const hasActiveDispatchedSignal = Boolean(
    latestSignal &&
      (latestSignal.decision === 'BUY' || latestSignal.decision === 'SELL') &&
      (latestSignal.status === 'CONFIRMED' ||
        latestSignal.status === 'LIVE' ||
        latestSignal.status === 'TP1 HIT' ||
        latestSignal.status === 'TP2 HIT')
  );
  const activeSignalTimestamp = hasActiveDispatchedSignal && latestSignal ? latestSignal.createdAt : null;

  // Sync elapsed timer immediately when a new active signal is dispatched
  useEffect(() => {
    if (activeSignalTimestamp !== null) {
      setNowMs(Date.now());
    }
  }, [activeSignalTimestamp, latestSignal?.id]);

  // 1s live clock (only when a signal is actively dispatched) + Auto-Analyze 10-15s countdown
  // Uses ref so live ticks never reset/delay the timer and onAnalyzeNow is never invoked inside a React updater
  useEffect(() => {
    const needsAutoTimer = autoAnalyze && !isMarketClosed && Boolean(onAnalyzeNowRef.current);
    if (!hasActiveDispatchedSignal && !needsAutoTimer) {
      return;
    }
    const id = window.setInterval(() => {
      if (document.hidden) return;
      if (hasActiveDispatchedSignal) {
        setNowMs(Date.now());
      }
      if (autoAnalyze && !isMarketClosed && onAnalyzeNowRef.current) {
        countdownRef.current -= 1;
        if (countdownRef.current <= 0) {
          countdownRef.current = intervalRef.current;
          setAutoCountdown(intervalRef.current);
          onAnalyzeNowRef.current();
        } else {
          setAutoCountdown(countdownRef.current);
        }
      }
    }, 1000);
    return () => clearInterval(id);
  }, [autoAnalyze, hasActiveDispatchedSignal, isMarketClosed]);

  const handleManualAnalyze = () => {
    if (isMarketClosed) return;
    countdownRef.current = intervalRef.current;
    setAutoCountdown(intervalRef.current);
    onAnalyzeNow?.();
  };

  const formatAgo = (diffMs: number) => {
    const s = Math.max(0, Math.floor(diffMs / 1000));
    if (s < 60) return `${s}s ago`;
    const m = Math.floor(s / 60);
    if (m < 60) return `${m}m ${s % 60}s ago`;
    const h = Math.floor(m / 60);
    return `${h}h ${m % 60}m ago`;
  };

  const decision = latestSignal?.decision ?? 'WAIT';
  const decisionStyle =
    decision === 'BUY'
      ? 'bg-bull/20 text-bull-bright border-bull/50'
      : decision === 'SELL'
        ? 'bg-bear/20 text-bear-bright border-bear/50'
        : 'bg-yellow-500/15 text-yellow-300 border-yellow-500/40';

  const signalAgoLabel =
    activeSignalTimestamp !== null ? formatAgo(nowMs - activeSignalTimestamp) : null;

  const buildNarrative = () => {
    if (!activeAna) {
      return `No completed ${TF_LABELS[selectedTf]} candles available yet.`;
    }
    const emaText =
      activeInd?.emaAlignment === 'BULLISH'
        ? 'bullish stacked EMAs'
        : activeInd?.emaAlignment === 'BEARISH'
          ? 'bearish stacked EMAs'
          : 'mixed EMA alignment';
    const macdText =
      activeInd?.macd && activeInd.macd.histogram > 0
        ? 'rising MACD momentum'
        : activeInd?.macd && activeInd.macd.histogram < 0
          ? 'falling MACD momentum'
          : 'neutral MACD';
    const rsiText =
      activeInd?.rsi14 !== null && activeInd?.rsi14 !== undefined
        ? `RSI at ${Math.round(activeInd.rsi14)}`
        : 'RSI pending';
    const adxText =
      activeInd?.adx !== null && activeInd?.adx !== undefined
        ? `ADX at ${Math.round(activeInd.adx.adx)}`
        : '';
    const latestBreak = activeAna.structureBreaks[activeAna.structureBreaks.length - 1];
    const structText = latestBreak
      ? `${latestBreak.type} (${latestBreak.direction.toLowerCase()}) at ${latestBreak.price.toFixed(2)}`
      : 'consolidating structure';

    const lead =
      activeAna.trend === 'BULLISH'
        ? 'Bullish'
        : activeAna.trend === 'BEARISH'
          ? 'Bearish'
          : 'Ranging';

    return `${lead} — The ${TF_LABELS[selectedTf]} tape shows ${activeAna.trend.toLowerCase()} price action with ${emaText}, ${macdText}, ${rsiText}${adxText ? `, and ${adxText}` : ''}, confirming ${structText}.`;
  };

  const hasPlan =
    latestSignal && (latestSignal.decision === 'BUY' || latestSignal.decision === 'SELL');

  const isPendingLimit = Boolean(
    hasPlan &&
      latestSignal &&
      latestSignal.entryType === 'LIMIT' &&
      latestSignal.status === 'CONFIRMED'
  );
  const priceInsideZone = Boolean(
    hasPlan &&
      latestSignal &&
      tick &&
      tick.bid >= latestSignal.entryZoneLow &&
      tick.bid <= latestSignal.entryZoneHigh
  );
  const isWaitingForEntry = isPendingLimit && !priceInsideZone;

  const formatGmt7Full = (ms: number) => {
    const t = new Date(ms + 7 * 3600 * 1000).toISOString().slice(11, 19);
    return `${t} GMT+7`;
  };

  const formatExpiry = (ms: number) => {
    const gmt7 = new Date(ms + 7 * 3600 * 1000).toISOString().slice(11, 16);
    const utc = new Date(ms).toISOString().slice(11, 16);
    return `${gmt7} GMT+7 (${utc} UTC)`;
  };

  const upcomingNewsInValidity =
    hasPlan && latestSignal
      ? (overview.upcomingEvents ?? []).filter(
          (ev) =>
            ev.currency === 'USD' &&
            ev.impact === 'HIGH' &&
            ev.timestamp >= latestSignal.createdAt - 60_000 &&
            ev.timestamp <= latestSignal.expiresAt
        )
      : [];
  const riskNewsWarning =
    hasPlan && latestSignal
      ? latestSignal.riskWarnings.find((w) => w.toLowerCase().includes('high-impact usd news'))
      : undefined;

  const formatDateTimeFull = (ms: number) => {
    const d = new Date(ms);
    return (
      d.toLocaleString('en-US', {
        month: 'short',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hour12: false,
      })
    );
  };

  const livePnlUnits =
    hasPlan && latestSignal && tick
      ? latestSignal.decision === 'BUY'
        ? tick.bid - latestSignal.entryPrice
        : latestSignal.entryPrice - tick.ask
      : 0;
  const liveR =
    hasPlan && latestSignal && latestSignal.riskUnits > 0
      ? livePnlUnits / latestSignal.riskUnits
      : 0;

  const atr = activeInd?.atr ?? 3.5;
  const entryDist =
    hasPlan && latestSignal && tick
      ? Math.abs(latestSignal.entryPrice - tick.bid)
      : 0;
  const atrMult = atr > 0 ? (entryDist / atr).toFixed(2) : '0.00';

  const localizedDecision =
    decision === 'BUY' ? dict.common.buy : decision === 'SELL' ? dict.common.sell : dict.common.wait;
  const activeExplanation =
    language === 'km' && latestSignal?.explanationKm
      ? latestSignal.explanationKm
      : latestSignal?.whyThisTrade || latestSignal?.explanation || '';

  return (
    <div className="space-y-3">
      {/* Full-width Auto-Analyze Bar (10–15s continuous monitoring) */}
      {onAnalyzeNow && (
        <div className="space-y-2">
          <button
            onClick={handleManualAnalyze}
            disabled={analyzing || isMarketClosed}
            className="w-full min-h-[48px] zodice-btn-gold py-3 px-4 text-xs tracking-wide disabled:opacity-60 disabled:cursor-not-allowed"
          >
            <Zap className={`h-4 w-4 shrink-0 ${analyzing && !isMarketClosed ? 'animate-pulse' : ''}`} />
            <span className="truncate">
              {isMarketClosed
                ? `Market CLOSED — Analysis & Signals Paused (${sessions?.marketReason || 'Closed'})`
                : `${analyzing ? dict.common.analyzing : dict.common.analyzeNow} (4H · 1H · 30M · 15M · 5M)`}
            </span>
          </button>
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-white/[0.09] bg-[#0b1022]/75 px-3.5 py-2 text-[11px]">
            <span className="text-slate-400">
              {isMarketClosed ? (
                <>
                  <strong className="text-amber-300">Market CLOSED</strong> · Technical analysis &amp; signal generation paused · <strong className="text-cyan-300">News Radar active</strong>
                </>
              ) : (
                <>
                  <strong className="text-cyan-300">5-TF SMC Engine</strong> · Top-down 4H → 1H → 30M → 15M → 5M · WAIT logs filtered
                </>
              )}
            </span>
            <div className="flex flex-wrap items-center gap-2">
              <div className="zodice-scroll-strip items-center gap-0.5 rounded-lg bg-slate-950/60 p-0.5 border border-white/[0.08]">
                {AUTO_ANALYZE_OPTIONS.map((sec) => (
                  <button
                    key={sec}
                    type="button"
                    onClick={() => setAutoIntervalSec(sec)}
                    className={`min-h-[48px] min-w-[48px] lg:min-h-[28px] lg:min-w-[36px] shrink-0 whitespace-nowrap rounded-md px-2 py-0.5 text-[10px] font-mono font-semibold transition-colors ${
                      autoIntervalSec === sec
                        ? 'bg-cyan-400/20 text-cyan-200'
                        : 'text-slate-400 hover:text-white'
                    }`}
                  >
                    {sec}s
                  </button>
                ))}
              </div>
              <button
                onClick={() => setAutoAnalyze((v) => !v)}
                disabled={isMarketClosed}
                className={`zodice-btn min-h-[48px] lg:min-h-[30px] whitespace-nowrap shrink-0 rounded-lg px-3 py-1 text-[11px] border disabled:opacity-60 disabled:cursor-not-allowed ${
                  isMarketClosed
                    ? 'border-amber-400/35 bg-amber-500/10 text-amber-200'
                    : autoAnalyze
                      ? 'border-emerald-400/40 bg-emerald-500/15 text-bull-bright'
                      : 'border-white/[0.1] bg-white/[0.04] text-slate-400 hover:text-white'
                }`}
              >
                Auto: {isMarketClosed ? 'Paused' : autoAnalyze ? `${autoCountdown}s` : 'Off'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Main Signal Card with Semantic Galaxy Glow (BUY emerald / SELL red / WAIT amber) */}
      <div
        className={`p-5 space-y-4 ${
          decision === 'BUY'
            ? 'zodice-signal-buy'
            : decision === 'SELL'
              ? 'zodice-signal-sell'
              : 'zodice-signal-wait'
        }`}
      >
        {/* Top Row: Decision + Symbol + Clickable 4H/1H/30M/15M/5M + Live Price */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2.5">
            <span className={`rounded-lg border px-3 py-1 text-sm font-black tracking-wide ${decisionStyle}`}>
              {localizedDecision}
            </span>
            {hasPlan && latestSignal && (
              <span className="rounded-lg border border-white/15 bg-white/[0.06] px-2.5 py-1 text-xs font-mono font-bold text-slate-100 tracking-wide">
                {latestSignal.entryType}
              </span>
            )}
            {isWaitingForEntry && (
              <span className="rounded-lg border border-amber-400/45 bg-amber-500/15 px-2.5 py-1 text-[10px] font-mono font-bold text-amber-200 tracking-wide">
                WAITING FOR ENTRY
              </span>
            )}
            {hasPlan && latestSignal ? (
              <span
                className={`rounded-lg border px-2 py-0.5 text-[10px] font-mono font-bold ${
                  latestSignal.status === 'TP3 HIT'
                    ? 'border-bull/50 bg-bull/20 text-bull-bright'
                    : latestSignal.status === 'TP1 HIT' || latestSignal.status === 'TP2 HIT' || latestSignal.status === 'LIVE'
                      ? 'border-cyan-400/45 bg-cyan-500/15 text-cyan-200'
                      : 'border-bull/40 bg-bull/15 text-bull-bright'
                }`}
              >
                {latestSignal.status === 'TP3 HIT'
                  ? 'STAGE 3 · FULL TP3 COMPLETED'
                  : latestSignal.status === 'TP2 HIT'
                    ? 'STAGE 3 · TP2 HIT (TRACKING TP3)'
                    : latestSignal.status === 'TP1 HIT'
                      ? 'STAGE 3 · TP1 HIT (TRACKING TP3)'
                      : latestSignal.status === 'LIVE'
                        ? 'STAGE 3 · LIVE IN TRADE'
                        : 'STAGE 3 · TRADE CONFIRMED'}
              </span>
            ) : zodiceSummary?.signalStage ? (
              <span
                className={`rounded-lg border px-2 py-0.5 text-[10px] font-mono font-bold ${
                  zodiceSummary.signalStage === 'TRADE_CONFIRMED'
                    ? 'border-bull/40 bg-bull/15 text-bull-bright'
                    : zodiceSummary.signalStage === 'SETUP_CONFIRMED'
                      ? 'border-cyan-400/40 bg-cyan-500/15 text-cyan-200'
                      : 'border-amber-400/40 bg-amber-500/15 text-amber-200'
                }`}
              >
                {zodiceSummary.signalStage === 'TRADE_CONFIRMED'
                  ? 'STAGE 3 · TRADE CONFIRMED'
                  : zodiceSummary.signalStage === 'SETUP_CONFIRMED'
                    ? 'STAGE 2 · SETUP CONFIRMED'
                    : 'STAGE 1 · EARLY SETUP (WATCHLIST)'}
              </span>
            ) : null}
            <span className="text-base font-extrabold text-white tracking-wide">XAUUSD</span>
            <div className="zodice-scroll-strip max-w-full items-center gap-1 rounded-lg bg-slate-950/60 p-1 border border-white/[0.08]">
              {(['H4', 'H1', 'M30', 'M15', 'M5'] as Timeframe[]).map((tf) => {
                const active = selectedTf === tf;
                return (
                  <button
                    key={tf}
                    onClick={() => onSelectTf(tf)}
                    className={`min-h-[48px] min-w-[48px] lg:min-h-[34px] lg:min-w-[40px] shrink-0 whitespace-nowrap rounded-md px-2.5 py-0.5 text-xs font-semibold transition-colors ${
                      active
                        ? 'bg-cyan-400/25 text-cyan-100 border border-cyan-300/40'
                        : 'text-slate-400 hover:text-white border border-transparent'
                    }`}
                  >
                    {TF_LABELS[tf]}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="flex items-center gap-2.5">
            {hasPlan && latestSignal && (
              <span
                className={`rounded-lg border px-2.5 py-1 text-xs font-mono font-bold ${
                  (latestSignal.status === 'LIVE' ||
                    latestSignal.status === 'TP1 HIT' ||
                    latestSignal.status === 'TP2 HIT') &&
                  tick
                    ? livePnlUnits >= 0
                      ? 'border-bull/40 bg-bull/15 text-bull-bright'
                      : 'border-bear/40 bg-bear/15 text-bear-bright'
                    : latestSignal.status === 'CONFIRMED' || latestSignal.status === 'TP3 HIT'
                      ? 'border-bull/40 bg-bull/15 text-bull-bright'
                      : 'border-white/15 bg-white/[0.06] text-slate-200'
                }`}
              >
                {(latestSignal.status === 'LIVE' ||
                  latestSignal.status === 'TP1 HIT' ||
                  latestSignal.status === 'TP2 HIT') &&
                tick
                  ? `${latestSignal.status} · ${livePnlUnits >= 0 ? '+' : ''}${livePnlUnits.toFixed(2)} (${liveR >= 0 ? '+' : ''}${liveR.toFixed(2)}R)`
                  : latestSignal.status}
              </span>
            )}
            <span className="text-xl font-black font-mono text-white tabular-nums">
              {tick ? `$${tick.last.toFixed(2)}` : '--.--'}
            </span>
          </div>
        </div>

        {/* Status Pills */}
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
          <div className="flex items-center gap-2">
            <span
              className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 font-semibold ${
                tvStatus.feedStatus === 'LIVE'
                  ? 'border-bull/40 bg-bull/15 text-bull-bright'
                  : 'border-yellow-500/40 bg-yellow-500/15 text-yellow-300'
              }`}
            >
              <Radio className="h-3 w-3" />
              {tvStatus.feedStatus === 'LIVE'
                ? hasActiveDispatchedSignal && latestSignal && signalAgoLabel && activeSignalTimestamp !== null
                  ? `Live · ${signalAgoLabel} · ${latestSignal.decision} Dropped ${new Date(
                      activeSignalTimestamp
                    ).toLocaleTimeString([], {
                      hour: '2-digit',
                      minute: '2-digit',
                      second: '2-digit',
                    })}`
                  : 'LIVE'
                : `${tvStatus.feedStatus}`}
            </span>
            <span className="inline-flex items-center gap-1 text-slate-400">
              <CheckCircle2 className="h-3.5 w-3.5 text-bull-bright" />
              {zodiceSummary?.hybridEngineStatus
                ? `HYBRID CORE: ${zodiceSummary.hybridEngineStatus.aiReasoning === 'Connected' ? 'AI-ENHANCED' : 'ACTIVE'}`
                : 'ZODICE HYBRID ENGINE'} · {TF_LABELS[selectedTf]}
            </span>
            {(() => {
              const cardTwoEngine = hasPlan && latestSignal
                ? latestSignal.twoEngineReport ?? null
                : zodiceSummary?.twoEngineReport ?? null;
              if (!cardTwoEngine) return null;
              if (hasPlan && latestSignal) {
                const expectedAgreement =
                  latestSignal.decision === 'BUY'
                    ? 'BOTH ENGINES CHOSE BUY'
                    : 'BOTH ENGINES CHOSE SELL';
                if (cardTwoEngine.agreementStatus !== expectedAgreement) {
                  return null;
                }
              }
              return (
                <span
                  className={`rounded-full border px-2.5 py-0.5 font-mono text-[10px] font-bold ${
                    cardTwoEngine.agreementStatus === 'BOTH ENGINES CHOSE BUY'
                      ? 'border-bull/40 bg-bull/15 text-bull-bright'
                      : cardTwoEngine.agreementStatus === 'BOTH ENGINES CHOSE SELL'
                        ? 'border-bear/40 bg-bear/15 text-bear-bright'
                        : 'border-amber-400/40 bg-amber-500/15 text-amber-200'
                  }`}
                >
                  {cardTwoEngine.agreementStatus}
                </span>
              );
            })()}
          </div>

          {(() => {
            const isActiveDuplicateLock =
              hasPlan &&
              latestSignal &&
              (latestSignal.status === 'LIVE' || latestSignal.status === 'CONFIRMED') &&
              zodiceSummary?.rejectionReasons?.some((r) => r.includes('already open'));
            const isReviewLock = Boolean(zodiceSummary?.riskManagement?.reviewLockRequired);
            const displayRegime = isActiveDuplicateLock
              ? `ACTIVE ${latestSignal.decision} · ${latestSignal.status}`
              : isReviewLock
                ? dict.risk.reviewLockActive
                : zodiceSummary?.marketRegime === 'WEAK_OR_UNSAFE'
                  ? zodiceSummary.alignmentStatus || 'CAPITAL PROTECTION WAIT'
                  : zodiceSummary?.alignmentStatus || zodiceSummary?.marketRegime?.replace(/_/g, ' ') || 'SYNCED';
            const regimeBadgeClass = isActiveDuplicateLock
              ? 'border-bull/40 bg-bull/10 text-bull-bright'
              : isReviewLock
                ? 'border-bear/40 bg-bear/10 text-bear-bright'
                : zodiceSummary?.marketRegime === 'WEAK_OR_UNSAFE'
                  ? 'border-yellow-500/40 bg-yellow-500/10 text-yellow-300'
                  : zodiceSummary?.marketRegime === 'CONFLICTING' ||
                      zodiceSummary?.marketRegime === 'REVERSAL_DEVELOPING'
                    ? 'border-yellow-500/40 bg-yellow-500/10 text-yellow-300'
                    : zodiceSummary?.marketRegime === 'PARTIAL_ALIGNMENT'
                      ? 'border-gold/40 bg-gold/10 text-gold-bright'
                      : 'border-bull/40 bg-bull/10 text-bull-bright';
            return (
              <span className={`rounded-full border px-2.5 py-0.5 font-semibold ${regimeBadgeClass}`}>
                4H·1H·30M·15M·5M · {displayRegime}
              </span>
            );
          })()}
        </div>

        {/* SMC + ICT Mandatory Checklist (OB + CHoCH + FVG) */}
        {(() => {
          const smc =
            hasPlan && latestSignal
              ? latestSignal.smcIctReport ??
                (zodiceSummary?.smcIctReport?.direction === latestSignal.decision
                  ? zodiceSummary.smcIctReport
                  : null)
              : zodiceSummary?.smcIctReport ?? null;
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
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-indigo-400/25 bg-terminal/75 px-3 py-2 text-[11px]">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="font-bold text-cyan-300 mr-1">SMC + ICT:</span>
                {pill('OB', smc.hasOrderBlock)}
                {pill('CHoCH', smc.hasChoch)}
                {pill('FVG', smc.hasFvg)}
                {pill('SWEEP', smc.hasLiquiditySweep)}
                {smc.hasOteZone && pill('OTE', true)}
                {smc.ictModule?.killZone && (
                  <span
                    className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[10px] font-mono font-bold ${
                      smc.ictModule.killZone.isActive
                        ? 'border-cyan-400/50 bg-cyan-500/15 text-cyan-200'
                        : 'border-borderSubtle bg-panel text-slate-400'
                    }`}
                  >
                    {smc.ictModule.killZone.activeKillZone.replace(/_/g, ' ')}
                  </span>
                )}
                {(() => {
                  const sb = smc.ictModule?.setups?.find((s) => s.key === 'SILVER_BULLET');
                  if (!sb) return null;
                  if (sb.detected) {
                    const match = sb.name.match(/—\s*([^)]+\))/);
                    return (
                      <span
                        title={sb.detail}
                        className="inline-flex items-center gap-1 rounded-md border border-violet-400/50 bg-violet-500/15 px-2 py-0.5 text-[10px] font-mono font-bold text-violet-200"
                      >
                        SB {match ? match[1] : 'ACTIVE · GMT+7'}
                      </span>
                    );
                  }
                  const isWindowActive = sb.detail?.startsWith('Active ');
                  return (
                    <span
                      title={sb.detail}
                      className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[10px] font-mono font-semibold ${
                        isWindowActive
                          ? 'border-violet-400/40 bg-violet-500/10 text-violet-300'
                          : 'border-borderSubtle bg-panel text-slate-400'
                      }`}
                    >
                      {isWindowActive ? sb.detail.split(' — ')[0].replace('Active ', 'SB ') : 'SB GMT+7'}
                    </span>
                  );
                })()}
              </div>
              <span className="text-[11px] text-slate-300">
                {language === 'km' ? smc.summaryKm : smc.summaryEn}
              </span>
            </div>
          );
        })()}

        {/* Selected Timeframe Narrative */}
        <div className="space-y-1.5 border-t border-borderSubtle pt-3">
          <div className="text-[11px] font-bold uppercase tracking-wider text-gold">
            — {TF_LABELS[selectedTf]} ({dict.timeframes[selectedTf].role}) · {tvStatus.feedStatus}
          </div>
          <p className="text-sm text-slate-200 leading-relaxed">{buildNarrative()}</p>
        </div>

        {/* Entry Trigger & Targets */}
        <div className="space-y-2.5 border-t border-borderSubtle pt-3">
          <div className="text-[11px] font-bold uppercase tracking-wider text-gold">
            — {dict.signals.entryPrice} · {TF_LABELS[selectedTf]}
          </div>

          {hasPlan && latestSignal ? (
            <div className="space-y-2.5">
              {/* Price when card was made + Clear Limit Entry Trigger Headline */}
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-400/25 bg-amber-500/[0.08] px-3 py-2 text-[11px] font-mono">
                <span className="text-amber-200">
                  ● Price when the card was made · ${latestSignal.livePrice.toFixed(2)} · {formatGmt7Full(latestSignal.createdAt)}
                </span>
                {latestSignal.twoEngineReport?.agreementStatus &&
                  latestSignal.twoEngineReport.agreementStatus !== 'ENGINES DISAGREE — WAIT' && (
                    <span className="rounded-full border border-white/15 bg-slate-950/60 px-2.5 py-0.5 text-[10px] font-semibold text-slate-200">
                      {latestSignal.twoEngineReport.agreementStatus}
                    </span>
                  )}
              </div>

              {isPendingLimit && (
                <div className="text-sm sm:text-[15px] font-bold text-white leading-snug">
                  {priceInsideZone
                    ? `Price is inside the ${latestSignal.decision.toLowerCase()} limit zone ($${latestSignal.entryZoneLow.toFixed(2)}–$${latestSignal.entryZoneHigh.toFixed(2)}) — monitoring entry fill.`
                    : `No entry yet — ${latestSignal.decision.toLowerCase()} limit between $${latestSignal.entryZoneLow.toFixed(2)} and $${latestSignal.entryZoneHigh.toFixed(2)}, when price ${latestSignal.decision === 'SELL' ? 'rises' : 'drops'} to it.`}
                </div>
              )}

              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                <div className="rounded-xl border border-borderSubtle bg-terminal p-3.5">
                  <div className="text-[11px] font-semibold text-slate-400">{dict.signals.entryZone}</div>
                  <div
                    className={`mt-0.5 text-lg font-black font-mono tabular-nums ${
                      latestSignal.decision === 'BUY' ? 'text-bull-bright' : 'text-bear-bright'
                    }`}
                  >
                    ${latestSignal.entryZoneLow.toFixed(2)} – ${latestSignal.entryZoneHigh.toFixed(2)}
                  </div>
                  <div className="mt-0.5 text-[11px] font-mono text-slate-400">
                    {latestSignal.entryType} · {latestSignal.decision} · {isWaitingForEntry ? 'WAIT FOR FILL · ' : ''}
                    {dict.signals.evidenceScore} {latestSignal.confidenceScore}/100
                  </div>
                </div>

                <div className="rounded-xl border border-borderSubtle bg-terminal p-3.5">
                  <div className="text-[11px] font-semibold text-slate-400">{dict.signals.stopLoss}</div>
                  <div className="mt-0.5 text-lg font-black font-mono text-bear-bright tabular-nums">
                    ${latestSignal.stopLoss.toFixed(2)}
                  </div>
                  <div className="mt-0.5 text-[11px] font-mono text-slate-400">
                    {latestSignal.netRr1 !== undefined
                      ? `${dict.signals.netRr} 1:${latestSignal.netRr1} (${dict.signals.grossRr} 1:${latestSignal.rr1})`
                      : latestSignal.smartExitReport
                        ? `R:R 1:${latestSignal.smartExitReport.rrRangeMin}–1:${latestSignal.smartExitReport.rrRangeMax} (est. 1:${latestSignal.rr1})`
                        : `R:R 1:${latestSignal.rr1}`}
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                <div className="rounded-xl border border-borderSubtle bg-terminal p-3.5">
                  <div className="text-[11px] font-semibold text-slate-400">{dict.signals.takeProfit1}</div>
                  <div className="mt-0.5 text-lg font-black font-mono text-bull-bright tabular-nums">
                    ${latestSignal.tp1.toFixed(2)}
                  </div>
                  <div className="mt-0.5 text-[10px] font-mono text-slate-400">
                    R:R 1:{latestSignal.rr1} · SL disabled · Tracks to TP3
                  </div>
                </div>
                <div className="rounded-xl border border-borderSubtle bg-terminal p-3.5">
                  <div className="text-[11px] font-semibold text-slate-400">{dict.signals.takeProfit2}</div>
                  <div className="mt-0.5 text-lg font-black font-mono text-bull-bright tabular-nums">
                    ${latestSignal.tp2.toFixed(2)}
                  </div>
                  <div className="mt-0.5 text-[10px] font-mono text-slate-400">
                    R:R 1:{latestSignal.rr2} · Tracks to Full TP3
                  </div>
                </div>
                <div className="rounded-xl border border-borderSubtle bg-terminal p-3.5">
                  <div className="text-[11px] font-semibold text-slate-400">{dict.signals.takeProfit3}</div>
                  <div className="mt-0.5 text-lg font-black font-mono text-bull-bright tabular-nums">
                    {latestSignal.tp3 > 0 ? `$${latestSignal.tp3.toFixed(2)}` : dict.common.noData}
                  </div>
                  {latestSignal.tp3 > 0 && (
                    <div className="mt-0.5 text-[10px] font-mono text-slate-400">
                      {latestSignal.rr3 > 0 ? `R:R 1:${latestSignal.rr3} · ` : ''}Full TP · Closes trade
                    </div>
                  )}
                </div>
              </div>

              {(riskNewsWarning || upcomingNewsInValidity.length > 0) && (
                <div className="flex items-start gap-2 rounded-xl border border-amber-400/40 bg-amber-500/10 px-3 py-2.5 text-xs text-amber-200">
                  <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5 text-amber-300" />
                  <span>
                    {riskNewsWarning ||
                      `High-impact USD news inside this read's validity: ${upcomingNewsInValidity[0].title} at ${upcomingNewsInValidity[0].timeGmt7 || formatExpiry(upcomingNewsInValidity[0].timestamp)}${upcomingNewsInValidity.length > 1 ? ` and ${upcomingNewsInValidity.length - 1} more` : ''}`}
                  </span>
                </div>
              )}

              <div className="space-y-1 pt-1 text-xs text-slate-400 font-mono">
                <div className="flex items-start gap-1.5">
                  <Clock className="h-3.5 w-3.5 shrink-0 mt-0.5 text-slate-500" />
                  <span>
                    Opened: {formatDateTimeFull(latestSignal.createdAt)} · Valid until {formatExpiry(latestSignal.expiresAt)}
                    {isPendingLimit ? ' · cancelled if price reaches TP2 or TP3 before the entry fills.' : ''}
                  </span>
                </div>
                <div>
                  Entry distance: ${entryDist.toFixed(2)} ({atrMult} ATR) · Invalidation: ${latestSignal.invalidationLevel.toFixed(2)}
                </div>
              </div>

              {/* Live Latest Closed Results & Daily Win Rate Strip */}
              <div className="border-t border-borderSubtle pt-3 space-y-2 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-[11px] font-bold uppercase tracking-wider text-gold">
                    — LIVE TRACK RECORD &amp; RESULT TIMES
                  </span>
                  <span className="font-mono text-[11px] text-slate-300">
                    Closed: <strong>{signalPerformance.resolvedSignals}</strong> · Win Rate:{' '}
                    <strong className="text-bull-bright">{signalPerformance.winRate}%</strong> · Total R:{' '}
                    <strong className="text-gold">
                      {signalPerformance.totalRAtTp1 >= 0 ? '+' : ''}
                      {signalPerformance.totalRAtTp1}R
                    </strong>
                  </span>
                </div>
                {signalPerformance.latestClosed.length > 0 ? (
                  <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-5 font-mono text-[11px]">
                    {signalPerformance.latestClosed.map((c) => {
                      const isLoss = c.status === 'STOP LOSS HIT';
                      return (
                        <div
                          key={c.id}
                          className={`flex items-center justify-between rounded-lg border px-2.5 py-1.5 ${
                            isLoss
                              ? 'border-bear/40 bg-bear/10'
                              : 'border-bull/40 bg-bull/10'
                          }`}
                        >
                          <span className={isLoss ? 'text-bear-bright font-bold' : 'text-bull-bright font-bold'}>
                            {c.direction} · {c.status}
                          </span>
                          <span className="text-slate-400 text-[10px]">
                            {new Date(c.closedAt).toLocaleString('en-US', {
                              month: 'short',
                              day: 'numeric',
                              hour: '2-digit',
                              minute: '2-digit',
                            })}
                          </span>
                        </div>
                      );
                    })}
                  </div>
                ) : (
                  <div className="text-[11px] text-slate-500">
                    Monitoring live ticks until Full TP3 or expiry (SL disabled after TP1). Pending entries close if TP2 or TP3 hits before entry.
                  </div>
                )}
              </div>

              {/* WHY THIS PLAN (V2 Signal Brief) */}
              <div className="space-y-1.5 border-t border-borderSubtle pt-3 text-xs">
                <div className="flex items-center justify-between">
                  <span className="text-[11px] font-bold uppercase tracking-wider text-gold">
                    — {dict.signals.whyThisTrade} · {latestSignal.finalDecision ?? 'TRADE'}
                  </span>
                  {latestSignal.v2EvidenceBreakdown && (
                    <span className="font-mono text-[10px] text-slate-400">
                      {dict.signals.evidenceScore} {latestSignal.v2EvidenceBreakdown.total}/100 (Trend {latestSignal.v2EvidenceBreakdown.trendAlignment}/20 · Struct {latestSignal.v2EvidenceBreakdown.marketStructure}/20 · Liq {latestSignal.v2EvidenceBreakdown.liquidityConfirmation}/15 · Entry {latestSignal.v2EvidenceBreakdown.entryConfirmation}/15)
                    </span>
                  )}
                </div>
                <p className="text-slate-300 leading-relaxed">
                  {activeExplanation}
                </p>
                {latestSignal.whyThisEntry && (
                  <p className="text-slate-400">
                    <strong className="text-slate-200">{dict.signals.entryPrice}:</strong> {latestSignal.whyThisEntry}
                  </p>
                )}
                {latestSignal.slJustification && (
                  <p className="text-slate-400">
                    <strong className="text-slate-200">{dict.signals.stopLoss}:</strong> {latestSignal.slJustification}
                  </p>
                )}
                {/* Two-Engine & Trade Management / Invalidation / News Strip */}
                {(() => {
                  const expectedAgreement =
                    latestSignal.decision === 'BUY'
                      ? 'BOTH ENGINES CHOSE BUY'
                      : 'BOTH ENGINES CHOSE SELL';
                  const planTwoEngine = latestSignal.twoEngineReport;
                  if (!planTwoEngine || planTwoEngine.agreementStatus !== expectedAgreement) {
                    return null;
                  }
                  return (
                    <div className="grid grid-cols-1 gap-2 pt-2 sm:grid-cols-2 text-[11px] font-mono">
                      <div className="rounded-lg border border-borderSubtle bg-terminal/80 px-3 py-2">
                        <div className="text-[10px] text-slate-400">{planTwoEngine.engineA.name}</div>
                        <div className="mt-0.5 font-bold text-slate-200">{planTwoEngine.engineA.summary}</div>
                      </div>
                      <div className="rounded-lg border border-borderSubtle bg-terminal/80 px-3 py-2">
                        <div className="text-[10px] text-slate-400">{planTwoEngine.engineB.name}</div>
                        <div className="mt-0.5 font-bold text-slate-200">{planTwoEngine.engineB.summary}</div>
                      </div>
                    </div>
                  );
                })()}
                <div className="grid grid-cols-1 gap-2 pt-2 sm:grid-cols-3 text-[11px] font-mono">
                  <div className="rounded-lg border border-borderSubtle bg-terminal/70 p-2.5">
                    <div className="text-[10px] text-gold font-bold">TRADE MANAGEMENT</div>
                    <div className="mt-1 text-slate-300">
                      Holds on card until Full TP3 or expiry · SL disabled after TP1 · Closes if TP2 or TP3 hits before entry
                    </div>
                  </div>
                  <div className="rounded-lg border border-bear/30 bg-bear/5 p-2.5">
                    <div className="text-[10px] text-bear-bright font-bold">INVALIDATION &amp; EXPIRY</div>
                    <div className="mt-1 text-slate-300">
                      Invalidate @ ${latestSignal.invalidationLevel.toFixed(2)} · Exp {new Date(latestSignal.expiresAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                    </div>
                  </div>
                  <div className="rounded-lg border border-cyan-400/25 bg-cyan-500/5 p-2.5">
                    <div className="text-[10px] text-cyan-300 font-bold">USD NEWS &amp; FEED</div>
                    <div className="mt-1 text-slate-300">
                      {latestSignal.newsConditions}
                    </div>
                  </div>
                </div>
                {activeAna?.liquidityLevels[0] && (
                  <p className="text-slate-400">
                    Key {TF_LABELS[selectedTf]} liquidity: {activeAna.liquidityLevels[activeAna.liquidityLevels.length - 1].label}
                    {activeAna.orderBlocks.length > 0
                      ? ` · Active ${activeAna.orderBlocks[activeAna.orderBlocks.length - 1].direction} OB (${activeAna.orderBlocks[activeAna.orderBlocks.length - 1].bottom}–${activeAna.orderBlocks[activeAna.orderBlocks.length - 1].top})`
                      : ''}
                  </p>
                )}
              </div>
            </div>
          ) : (
            <div className="rounded-xl border border-borderSubtle bg-terminal p-3.5 text-xs text-slate-300 space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="font-bold text-yellow-300">
                  {dict.common.wait} · {zodiceSummary?.alignmentStatus ?? '5-TF SMC+ICT SYNC'}
                </div>
                {zodiceSummary?.riskManagement?.reviewLockRequired && (
                  <button
                    type="button"
                    disabled={unlockingRisk}
                    onClick={async () => {
                      setUnlockingRisk(true);
                      try {
                        await api.acknowledgeRiskReview('Confirmed risk review from ZODICE Signal Card');
                        onAnalyzeNow?.();
                      } catch (err) {
                        console.warn('Risk review acknowledgement failed:', err instanceof Error ? err.message : err);
                      } finally {
                        setUnlockingRisk(false);
                      }
                    }}
                    className="min-h-[48px] lg:min-h-[34px] rounded-lg border border-cyan-400/40 bg-cyan-500/15 px-3 py-1 text-[11px] font-bold text-cyan-200 hover:bg-cyan-500/25 disabled:opacity-50 whitespace-nowrap shrink-0"
                  >
                    {unlockingRisk ? dict.common.saving : dict.risk.acknowledgeReview}
                  </button>
                )}
              </div>
              <p className="text-slate-400">
                {(language === 'km' && latestSignal?.explanationKm
                  ? latestSignal.explanationKm
                  : zodiceSummary?.explanation || latestSignal?.explanation) ||
                  'ZODICE is waiting for synchronized 4H → 1H → 30M → 15M → 5M alignment and SMC+ICT OB + BOS/CHoCH + FVG/iFVG confluence.'}
              </p>
              {zodiceSummary?.developingSetup && (
                <div className="rounded-lg border border-cyan-400/25 bg-panel/70 p-2.5 text-[11px] font-mono space-y-1">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-bold text-cyan-300">
                      {zodiceSummary.developingSetup.stage === 'SETUP_CONFIRMED'
                        ? 'STAGE 2 · SETUP CONFIRMED'
                        : 'STAGE 1 · EARLY SETUP (WATCHLIST)'}{' '}
                      — {zodiceSummary.developingSetup.direction} ({zodiceSummary.developingSetup.setupType})
                    </span>
                    <span className="text-gold-bright">
                      Zone ${zodiceSummary.developingSetup.zoneLow.toFixed(2)} – ${zodiceSummary.developingSetup.zoneHigh.toFixed(2)}
                    </span>
                  </div>
                  <div className="text-slate-300">{zodiceSummary.developingSetup.reason}</div>
                  <div className="text-amber-300">
                    Awaiting: {zodiceSummary.developingSetup.remainingConfirmation}
                  </div>
                </div>
              )}
              {zodiceSummary?.rejectionReasons && zodiceSummary.rejectionReasons.length > 0 && (
                <div className="text-[11px] font-mono text-slate-400">
                  <strong className="text-slate-200">{dict.signals.rejectionReasons}:</strong>{' '}
                  {zodiceSummary.rejectionReasons.slice(0, 2).join(' · ')}
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
