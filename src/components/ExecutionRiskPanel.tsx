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
      latestSignal && (latestSignal.decision === 'BUY' || latestSignal.decision === 'SELL') && latestSignal.entryPrice > 0;

    // Derive real-time structural invalidation from active signal OR live 15M/5M swing extremes
    const m15Swings = analysis.M15?.swings ?? [];
    const m5Swings = analysis.M5?.swings ?? [];
    const lastSwingLow = [...m15Swings, ...m5Swings].reverse().find((s) => s.type === 'HL' || s.type === 'LL' || s.type === 'LOW')?.price ?? null;
    const lastSwingHigh = [...m15Swings, ...m5Swings].reverse().find((s) => s.type === 'HH' || s.type === 'LH' || s.type === 'HIGH')?.price ?? null;
    const atr = indicators.M15?.atr ?? indicators.M5?.atr ?? 3.5;

    const entryPrice = hasActionable ? latestSignal.entryPrice : liveBid;
    const fallbackDirection: 'BUY' | 'SELL' =
      analysis.H1?.trend === 'BEARISH' ? 'SELL' : 'BUY';
    const direction: 'BUY' | 'SELL' = hasActionable ? latestSignal.decision as 'BUY' | 'SELL' : fallbackDirection;

    const structuralInvalidation = hasActionable && latestSignal.invalidationLevel > 0
      ? latestSignal.invalidationLevel
      : direction === 'BUY'
        ? (lastSwingLow ?? (entryPrice > 0 ? entryPrice - atr * 1.5 : 0))
        : (lastSwingHigh ?? (entryPrice > 0 ? entryPrice + atr * 1.5 : 0));

    const stopLoss = hasActionable && latestSignal.stopLoss > 0
      ? latestSignal.stopLoss
      : structuralInvalidation;

    const stopDistance = entryPrice > 0 && stopLoss > 0 ? Math.abs(entryPrice - stopLoss) : Math.max(atr * 1.5, 1.5);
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

    const tp1 = hasActionable && latestSignal.tp1 > 0
      ? latestSignal.tp1
      : entryPrice > 0
        ? direction === 'BUY'
          ? entryPrice + stopDistance * 1.5
          : entryPrice - stopDistance * 1.5
        : 0;
    const tp2 = hasActionable && latestSignal.tp2 > 0
      ? latestSignal.tp2
      : entryPrice > 0
        ? direction === 'BUY'
          ? entryPrice + stopDistance * 2.5
          : entryPrice - stopDistance * 2.5
        : 0;
    const tp3 = hasActionable && latestSignal.tp3 > 0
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
    const budgetOk = rawLot >= 0.01 || actualRiskUsd <= riskBudgetUsd * 1.25;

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
      budgetOk,
      minLotWarning: rawLot < 0.01 && actualRiskUsd > riskBudgetUsd * 1.2,
    };
  }, [accountEquity, riskPercent, commissionPerLot, latestSignal, tick, analysis, indicators, newsRisk, tvStatus]);

  return (
    <div className="zodice-glass p-5 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Target className="h-4 w-4 text-cyan-300" />
          <h3 className="text-sm font-semibold text-white tracking-tight">
            Execution &amp; Risk Parameters
          </h3>
        </div>
        <div className="flex items-center gap-2 text-[11px] font-mono text-slate-400">
          <span className={calc.hasActionable ? 'text-bull-bright font-semibold' : 'text-amber-300'}>
            {calc.hasActionable ? `Active ${calc.direction}` : `Preview (${calc.direction})`}
          </span>
          <span aria-hidden="true">·</span>
          <span className="tabular-nums">XAUUSD 100 oz/lot</span>
        </div>
      </div>

      {/* Interactive Equity & Risk Controls */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        <label className="space-y-1 text-xs">
          <span className="text-slate-400 font-medium">Account Equity (USD)</span>
          <input
            type="number"
            min={100}
            step={100}
            value={accountEquity}
            onChange={(e) => handleEquityChange(e.target.value)}
            className="w-full zodice-input font-mono tabular-nums"
          />
        </label>

        <div className="space-y-1 text-xs">
          <div className="flex items-center justify-between">
            <span className="text-slate-400 font-medium">Risk Per Trade</span>
            <span className="font-mono font-semibold text-cyan-300 tabular-nums">{riskPercent.toFixed(2)}%</span>
          </div>
          <div className="flex items-center gap-1 pt-0.5">
            {[0.25, 0.5, 1.0, 1.5].map((pct) => (
              <button
                key={pct}
                type="button"
                onClick={() => handleRiskPctChange(pct)}
                className={`flex-1 rounded-lg py-1.5 text-[11px] font-mono font-semibold transition-colors whitespace-nowrap ${
                  Math.abs(riskPercent - pct) < 0.01
                    ? 'bg-cyan-500/25 text-cyan-200 border border-cyan-400/50'
                    : 'bg-white/[0.04] text-slate-400 border border-white/[0.08] hover:text-white'
                }`}
              >
                {pct}%
              </button>
            ))}
          </div>
        </div>

        <label className="space-y-1 text-xs">
          <span className="text-slate-400 font-medium">Commission / Lot (USD)</span>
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

      {/* Live Computed Position Sizing & Structural Invalidation */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 pt-2 border-t border-white/[0.08] font-mono text-xs">
        <div>
          <div className="text-[11px] font-sans text-slate-400">Position Size</div>
          <div className="mt-0.5 text-lg font-bold text-white tabular-nums">
            {calc.lotSize.toFixed(2)} <span className="text-xs font-normal text-slate-400">lots</span>
          </div>
          <div className="text-[11px] text-slate-400 tabular-nums">
            Est. Margin (1:100) ${calc.estMargin100x.toFixed(0)}
          </div>
        </div>

        <div>
          <div className="text-[11px] font-sans text-slate-400">Dollar Risk</div>
          <div className="mt-0.5 text-lg font-bold text-cyan-300 tabular-nums">
            ${calc.actualRiskUsd.toFixed(2)}
          </div>
          <div className="text-[11px] text-slate-400 tabular-nums">
            {calc.actualRiskPct.toFixed(2)}% (Budget ${calc.riskBudgetUsd.toFixed(0)})
          </div>
        </div>

        <div>
          <div className="text-[11px] font-sans text-slate-400">Structural Invalidation</div>
          <div className="mt-0.5 text-lg font-bold text-bear-bright tabular-nums">
            {calc.structuralInvalidation > 0 ? `$${calc.structuralInvalidation.toFixed(2)}` : '--'}
          </div>
          <div className="text-[11px] text-slate-400 tabular-nums">
            SL Dist ${calc.stopDistance.toFixed(2)} ({calc.stopPoints} pts)
          </div>
        </div>

        <div>
          <div className="text-[11px] font-sans text-slate-400">Execution Costs</div>
          <div className="mt-0.5 text-lg font-bold text-slate-100 tabular-nums">
            ${(calc.spreadCostUsd + calc.commissionUsd).toFixed(2)}
          </div>
          <div className="text-[11px] text-slate-400 tabular-nums">
            Spread ${calc.spreadCostUsd.toFixed(2)} · Comm ${calc.commissionUsd.toFixed(2)}
          </div>
        </div>
      </div>

      {/* Projected Take-Profit Targets */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 pt-2 border-t border-white/[0.08] text-xs font-mono">
        {[
          { label: 'TP1 Target (40%)', price: calc.tp1, metric: calc.r1 },
          { label: 'TP2 Target (40%)', price: calc.tp2, metric: calc.r2 },
          { label: 'TP3 Runner (20%)', price: calc.tp3, metric: calc.r3 },
        ].map((t) => (
          <div key={t.label} className="flex items-center justify-between py-1.5 px-3 rounded-xl bg-white/[0.03] border border-white/[0.06]">
            <div>
              <div className="text-[10px] font-sans text-slate-400">{t.label}</div>
              <div className="font-bold text-bull-bright tabular-nums">
                {t.price > 0 ? `$${t.price.toFixed(2)}` : '--'}
              </div>
            </div>
            <div className="text-right tabular-nums">
              <div className="text-[11px] font-semibold text-white">1:{t.metric.rr.toFixed(2)}</div>
              <div className="text-[10px] text-bull-bright">+${Math.max(0, t.metric.usd).toFixed(0)}</div>
            </div>
          </div>
        ))}
      </div>

      {/* Risk Preservation Guards */}
      <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-white/[0.08] text-[11px]">
        <div className="flex flex-wrap items-center gap-3 text-slate-300">
          <span className="inline-flex items-center gap-1">
            <ShieldCheck className={`h-3.5 w-3.5 ${calc.feedOk ? 'text-bull-bright' : 'text-amber-300'}`} />
            Feed: {calc.feedOk ? 'Live' : tvStatus.feedStatus}
          </span>
          <span className="inline-flex items-center gap-1">
            <Calculator className={`h-3.5 w-3.5 ${calc.spreadOk ? 'text-bull-bright' : 'text-bear-bright'}`} />
            Spread: {calc.spreadOk ? 'OK' : 'High'}
          </span>
          <span className="inline-flex items-center gap-1">
            <ShieldCheck className={`h-3.5 w-3.5 ${calc.newsOk ? 'text-bull-bright' : 'text-bear-bright'}`} />
            News: {calc.newsOk ? newsRisk : 'Blackout'}
          </span>
        </div>
        {calc.minLotWarning && (
          <span className="inline-flex items-center gap-1 text-amber-300">
            <AlertTriangle className="h-3.5 w-3.5" />
            Min 0.01 lot exceeds {riskPercent.toFixed(2)}% budget
          </span>
        )}
      </div>
    </div>
  );
};
