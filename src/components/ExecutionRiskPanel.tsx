import React, { useMemo, useState } from 'react';
import { AlertTriangle, Calculator, ShieldCheck, Target } from 'lucide-react';
import type { SystemOverviewPayload } from '../../shared/types';

interface Props {
  overview: SystemOverviewPayload;
}

const DEFAULT_EQUITY = 10000;
const DEFAULT_RISK_PCT = 0.5;
const CONTRACT_OZ_PER_LOT = 100; // XAUUSD standard lot = 100 oz ($1 move = $100/lot)

export const ExecutionRiskPanel: React.FC<Props> = ({ overview }) => {
  const { latestSignal, tick, zodiceSummary, analysis, indicators, newsRisk, tvStatus } = overview;
  const [accountEquity, setAccountEquity] = useState<number>(() => {
    if (typeof window !== 'undefined') {
      const saved = Number(window.localStorage.getItem('zodice_risk_equity'));
      if (Number.isFinite(saved) && saved >= 100) return saved;
    }
    return zodiceSummary?.riskManagement?.accountBalanceUsd ?? DEFAULT_EQUITY;
  });
  const [riskPercent, setRiskPercent] = useState<number>(() => {
    if (typeof window !== 'undefined') {
      const saved = Number(window.localStorage.getItem('zodice_risk_pct'));
      if (Number.isFinite(saved) && saved >= 0.1 && saved <= 5) return saved;
    }
    return zodiceSummary?.riskManagement?.riskPercent ?? DEFAULT_RISK_PCT;
  });
  const [commissionPerLot, setCommissionPerLot] = useState<number>(7);

  const handleEquityChange = (val: string) => {
    const n = Number(val);
    if (!Number.isFinite(n) || n < 0) return;
    setAccountEquity(n);
    if (typeof window !== 'undefined' && n >= 100) {
      window.localStorage.setItem('zodice_risk_equity', String(n));
    }
  };

  const handleRiskPctChange = (n: number) => {
    const clamped = Math.max(0.25, Math.min(2.0, n));
    setRiskPercent(clamped);
    if (typeof window !== 'undefined') {
      window.localStorage.setItem('zodice_risk_pct', String(clamped));
    }
  };

  const calc = useMemo(() => {
    const liveBid = tick?.bid ?? 0;
    const spreadPrice = tick ? Math.max(0, tick.ask - tick.bid) : 0.25;
    const slippagePrice = Math.max(spreadPrice * 0.25, 0.2);
    const hasActionable =
      latestSignal &&
      (latestSignal.decision === 'BUY' || latestSignal.decision === 'SELL') &&
      latestSignal.entryPrice > 0;

    // Derive real-time structural invalidation from active signal OR live 15M/5M swing extremes
    const m15Swings = analysis.M15?.swings ?? [];
    const m5Swings = analysis.M5?.swings ?? [];
    const lastSwingLow =
      [...m15Swings, ...m5Swings]
        .reverse()
        .find((s) => s.type === 'HL' || s.type === 'LL' || s.type === 'LOW')?.price ?? null;
    const lastSwingHigh =
      [...m15Swings, ...m5Swings]
        .reverse()
        .find((s) => s.type === 'HH' || s.type === 'LH' || s.type === 'HIGH')?.price ?? null;
    const atr = indicators.M15?.atr ?? indicators.M5?.atr ?? 3.5;

    const entryPrice = hasActionable ? latestSignal.entryPrice : liveBid;
    const fallbackDirection: 'BUY' | 'SELL' =
      analysis.H4?.trend === 'BEARISH' || analysis.H1?.trend === 'BEARISH' ? 'SELL' : 'BUY';
    const direction: 'BUY' | 'SELL' = hasActionable
      ? (latestSignal.decision as 'BUY' | 'SELL')
      : fallbackDirection;

    const structuralInvalidation =
      hasActionable && latestSignal.invalidationLevel > 0
        ? latestSignal.invalidationLevel
        : direction === 'BUY'
          ? (lastSwingLow ?? (entryPrice > 0 ? entryPrice - atr * 1.5 : 0))
          : (lastSwingHigh ?? (entryPrice > 0 ? entryPrice + atr * 1.5 : 0));

    const stopLoss =
      hasActionable && latestSignal.stopLoss > 0 ? latestSignal.stopLoss : structuralInvalidation;

    const stopDistance =
      entryPrice > 0 && stopLoss > 0 ? Math.abs(entryPrice - stopLoss) : Math.max(atr * 1.5, 1.5);
    const stopPoints = Math.round(stopDistance * 100);

    const riskBudgetUsd = (accountEquity * riskPercent) / 100;
    const perLotRiskUsd = (stopDistance + slippagePrice) * CONTRACT_OZ_PER_LOT + commissionPerLot;
    const rawLot = perLotRiskUsd > 0 ? riskBudgetUsd / perLotRiskUsd : 0;
    const lotSize = Math.max(0.01, Math.min(10, Math.floor(rawLot * 100) / 100));
    const actualRiskUsd = lotSize * perLotRiskUsd;
    const actualRiskPct = accountEquity > 0 ? (actualRiskUsd / accountEquity) * 100 : 0;
    const spreadCostUsd = lotSize * spreadPrice * CONTRACT_OZ_PER_LOT;
    const commissionUsd = lotSize * commissionPerLot;
    const estMargin100x = entryPrice > 0 ? (lotSize * CONTRACT_OZ_PER_LOT * entryPrice) / 100 : 0;

    const tp1 =
      hasActionable && latestSignal.tp1 > 0
        ? latestSignal.tp1
        : entryPrice > 0
          ? direction === 'BUY'
            ? entryPrice + stopDistance * 1.5
            : entryPrice - stopDistance * 1.5
          : 0;
    const tp2 =
      hasActionable && latestSignal.tp2 > 0
        ? latestSignal.tp2
        : entryPrice > 0
          ? direction === 'BUY'
            ? entryPrice + stopDistance * 2.5
            : entryPrice - stopDistance * 2.5
          : 0;
    const tp3 =
      hasActionable && latestSignal.tp3 > 0
        ? latestSignal.tp3
        : entryPrice > 0
          ? direction === 'BUY'
            ? entryPrice + stopDistance * 3.5
            : entryPrice - stopDistance * 3.5
          : 0;

    const calcReward = (tp: number) => {
      if (entryPrice <= 0 || tp <= 0) return { rr: 0, usd: 0 };
      const dist = Math.abs(tp - entryPrice);
      const grossUsd = dist * lotSize * CONTRACT_OZ_PER_LOT;
      const netUsd = grossUsd - spreadCostUsd - commissionUsd;
      const rr = stopDistance > 0 ? dist / stopDistance : 0;
      return { rr, usd: netUsd };
    };

    const r1 = calcReward(tp1);
    const r2 = calcReward(tp2);
    const r3 = calcReward(tp3);

    const spreadOk = !tick || tick.spreadPoints <= 55;
    const newsOk = newsRisk !== 'EXTREME';
    const feedOk = tvStatus.feedStatus === 'LIVE';

    return {
      hasActionable,
      direction,
      entryPrice,
      stopLoss,
      structuralInvalidation,
      stopDistance,
      stopPoints,
      atr,
      riskBudgetUsd,
      lotSize,
      actualRiskUsd,
      actualRiskPct,
      spreadCostUsd,
      commissionUsd,
      estMargin100x,
      tp1,
      tp2,
      tp3,
      r1,
      r2,
      r3,
      spreadOk,
      newsOk,
      feedOk,
      minLotWarning: rawLot < 0.01 && actualRiskUsd > riskBudgetUsd * 1.2,
    };
  }, [
    accountEquity,
    riskPercent,
    commissionPerLot,
    latestSignal,
    tick,
    analysis,
    indicators,
    newsRisk,
    tvStatus,
  ]);

  return (
    <section
      aria-label="Execution and Risk Parameters"
      className="zodice-glass w-full max-w-full overflow-hidden p-4 sm:p-5 space-y-4"
    >
      {/* Header Row — Fluid Wrap, Zero Overflow */}
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-b border-white/[0.1] pb-3">
        <div className="flex items-center gap-2 min-w-0">
          <Target className="h-4 w-4 shrink-0 text-cyan-300" />
          <h3 className="text-[clamp(0.875rem,1.2vw,1rem)] font-bold text-slate-50 tracking-tight break-words">
            Execution &amp; Risk Parameters
          </h3>
        </div>
        <div className="flex flex-wrap items-center gap-2 text-[11px] font-mono">
          <span
            className={`rounded-lg border px-2.5 py-0.5 font-semibold whitespace-nowrap ${
              calc.hasActionable
                ? calc.direction === 'BUY'
                  ? 'border-emerald-400/40 bg-emerald-500/15 text-bull-bright'
                  : 'border-rose-400/40 bg-rose-500/15 text-bear-bright'
                : 'border-amber-400/35 bg-amber-500/10 text-amber-200'
            }`}
          >
            {calc.hasActionable ? `Active ${calc.direction}` : `Preview · ${calc.direction}`}
          </span>
          <span className="text-slate-300 tabular-nums whitespace-nowrap">
            XAUUSD · 100 oz/lot
          </span>
        </div>
      </div>

      {/* Controls Row — Auto-Fit Fluid Grid */}
      <div
        className="grid gap-3"
        style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 200px), 1fr))' }}
      >
        <label className="flex flex-col gap-1.5 text-xs min-w-0">
          <span className="text-slate-300 font-medium leading-tight">Account Equity (USD)</span>
          <input
            type="number"
            min={100}
            step={100}
            value={accountEquity}
            onChange={(e) => handleEquityChange(e.target.value)}
            className="w-full zodice-input font-mono tabular-nums"
          />
        </label>

        <div className="flex flex-col gap-1.5 text-xs min-w-0">
          <div className="flex items-center justify-between gap-2 leading-tight">
            <span className="text-slate-300 font-medium">Risk Per Trade</span>
            <span className="font-mono font-semibold text-cyan-300 tabular-nums shrink-0">
              {riskPercent.toFixed(2)}%
            </span>
          </div>
          <div className="grid grid-cols-4 gap-1.5">
            {[0.25, 0.5, 1.0, 1.5].map((pct) => (
              <button
                key={pct}
                type="button"
                onClick={() => handleRiskPctChange(pct)}
                className={`zodice-tap flex items-center justify-center rounded-xl py-2 lg:py-1.5 text-xs lg:text-[11px] font-mono font-semibold transition-colors whitespace-nowrap ${
                  Math.abs(riskPercent - pct) < 0.01
                    ? 'bg-cyan-400/25 text-cyan-100 border border-cyan-300/50 shadow-[0_0_12px_rgba(34,211,238,0.2)]'
                    : 'bg-[#070b18]/65 text-slate-300 border border-white/[0.12] hover:border-cyan-300/35 hover:text-white'
                }`}
              >
                {pct}%
              </button>
            ))}
          </div>
        </div>

        <label className="flex flex-col gap-1.5 text-xs min-w-0">
          <span className="text-slate-300 font-medium leading-tight">Commission / Lot (USD)</span>
          <input
            type="number"
            min={0}
            step={0.5}
            value={commissionPerLot}
            onChange={(e) => setCommissionPerLot(Math.max(0, Number(e.target.value) || 0))}
            className="w-full zodice-input font-mono tabular-nums"
          />
        </label>
      </div>

      {/* Primary Metrics Grid — Perfectly Aligned Cards, Zero Clipping or Overflow */}
      <div
        className="grid gap-2.5 pt-1"
        style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 168px), 1fr))' }}
      >
        <div className="flex flex-col justify-between gap-1 rounded-xl border border-white/[0.1] bg-[#070b18]/55 p-3 min-w-0">
          <span className="text-[11px] font-medium uppercase tracking-wide text-slate-400 leading-tight">
            Position Size
          </span>
          <div className="text-[clamp(1.05rem,1.8vw,1.25rem)] font-bold font-mono text-white tabular-nums leading-snug break-words">
            {calc.lotSize.toFixed(2)}{' '}
            <span className="text-xs font-medium text-slate-400">lots</span>
          </div>
          <span className="text-[11px] font-mono text-slate-300 tabular-nums leading-snug break-words">
            Margin (1:100): ${calc.estMargin100x.toFixed(0)}
          </span>
        </div>

        <div className="flex flex-col justify-between gap-1 rounded-xl border border-white/[0.1] bg-[#070b18]/55 p-3 min-w-0">
          <span className="text-[11px] font-medium uppercase tracking-wide text-slate-400 leading-tight">
            Dollar Risk
          </span>
          <div className="text-[clamp(1.05rem,1.8vw,1.25rem)] font-bold font-mono text-cyan-300 tabular-nums leading-snug break-words">
            ${calc.actualRiskUsd.toFixed(2)}
          </div>
          <span className="text-[11px] font-mono text-slate-300 tabular-nums leading-snug break-words">
            {calc.actualRiskPct.toFixed(2)}% of equity · Budget ${calc.riskBudgetUsd.toFixed(0)}
          </span>
        </div>

        <div className="flex flex-col justify-between gap-1 rounded-xl border border-rose-400/25 bg-rose-950/20 p-3 min-w-0">
          <span className="text-[11px] font-medium uppercase tracking-wide text-rose-200/80 leading-tight">
            Invalidation / SL
          </span>
          <div className="text-[clamp(1.05rem,1.8vw,1.25rem)] font-bold font-mono text-bear-bright tabular-nums leading-snug break-words">
            {calc.structuralInvalidation > 0 ? `$${calc.structuralInvalidation.toFixed(2)}` : '--'}
          </div>
          <span className="text-[11px] font-mono text-slate-300 tabular-nums leading-snug break-words">
            Dist ${calc.stopDistance.toFixed(2)} ({calc.stopPoints} pts)
          </span>
        </div>

        <div className="flex flex-col justify-between gap-1 rounded-xl border border-white/[0.1] bg-[#070b18]/55 p-3 min-w-0">
          <span className="text-[11px] font-medium uppercase tracking-wide text-slate-400 leading-tight">
            Execution Costs
          </span>
          <div className="text-[clamp(1.05rem,1.8vw,1.25rem)] font-bold font-mono text-slate-50 tabular-nums leading-snug break-words">
            ${(calc.spreadCostUsd + calc.commissionUsd).toFixed(2)}
          </div>
          <span className="text-[11px] font-mono text-slate-300 tabular-nums leading-snug break-words">
            Spread ${calc.spreadCostUsd.toFixed(2)} · Comm ${calc.commissionUsd.toFixed(2)}
          </span>
        </div>
      </div>

      {/* Projected Take-Profit Targets — Fluid Balanced Cards */}
      <div
        className="grid gap-2.5 pt-2 border-t border-white/[0.1]"
        style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 190px), 1fr))' }}
      >
        {[
          { label: 'TP1 Target (40%)', price: calc.tp1, metric: calc.r1 },
          { label: 'TP2 Target (40%)', price: calc.tp2, metric: calc.r2 },
          { label: 'TP3 Runner (20%)', price: calc.tp3, metric: calc.r3 },
        ].map((t) => (
          <div
            key={t.label}
            className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5 rounded-xl border border-emerald-400/20 bg-emerald-950/15 px-3.5 py-2.5 min-w-0"
          >
            <div className="min-w-0">
              <div className="text-[11px] font-sans font-medium text-slate-300 leading-tight">
                {t.label}
              </div>
              <div className="mt-0.5 text-sm font-bold font-mono text-bull-bright tabular-nums leading-snug">
                {t.price > 0 ? `$${t.price.toFixed(2)}` : '--'}
              </div>
            </div>
            <div className="text-left sm:text-right font-mono tabular-nums shrink-0">
              <div className="text-xs font-semibold text-white leading-tight">
                1:{t.metric.rr.toFixed(2)} R:R
              </div>
              <div className="mt-0.5 text-[11px] font-semibold text-bull-bright leading-snug">
                +${Math.max(0, t.metric.usd).toFixed(0)} net
              </div>
            </div>
          </div>
        ))}
      </div>

      {/* Risk Preservation Guards */}
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 pt-2 border-t border-white/[0.1] text-xs">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-slate-200">
          <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
            <ShieldCheck
              className={`h-3.5 w-3.5 shrink-0 ${calc.feedOk ? 'text-bull-bright' : 'text-amber-300'}`}
            />
            Feed: <strong className={calc.feedOk ? 'text-bull-bright' : 'text-amber-200'}>{calc.feedOk ? 'Live' : tvStatus.feedStatus}</strong>
          </span>
          <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
            <Calculator
              className={`h-3.5 w-3.5 shrink-0 ${calc.spreadOk ? 'text-bull-bright' : 'text-bear-bright'}`}
            />
            Spread: <strong className={calc.spreadOk ? 'text-bull-bright' : 'text-bear-bright'}>{calc.spreadOk ? 'OK' : 'High'}</strong>
          </span>
          <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
            <ShieldCheck
              className={`h-3.5 w-3.5 shrink-0 ${calc.newsOk ? 'text-bull-bright' : 'text-bear-bright'}`}
            />
            News: <strong className={calc.newsOk ? 'text-slate-100' : 'text-bear-bright'}>{calc.newsOk ? newsRisk : 'Blackout'}</strong>
          </span>
        </div>
        {calc.minLotWarning && (
          <span className="inline-flex items-center gap-1.5 text-[11px] font-medium text-amber-200 leading-snug">
            <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-amber-300" />
            Min 0.01 lot exceeds {riskPercent.toFixed(2)}% budget
          </span>
        )}
      </div>
    </section>
  );
};
