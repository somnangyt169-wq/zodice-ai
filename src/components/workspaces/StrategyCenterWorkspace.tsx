import React, { useCallback, useEffect, useState } from 'react';
import { Cpu, Layers, RefreshCw } from 'lucide-react';
import type {
  MarketSymbol,
  StrategyPerformanceItem,
  StrategyRouterReport,
} from '../../../shared/types';
import { api } from '../../services/api';
import { useTranslation } from '../../i18n/LanguageContext';

interface Props {
  activeMarket: MarketSymbol;
}

export const StrategyCenterWorkspace: React.FC<Props> = ({ activeMarket }) => {
  const { dict } = useTranslation();
  const [market, setMarket] = useState<MarketSymbol>(activeMarket);
  const [router, setRouter] = useState<StrategyRouterReport | null>(null);
  const [perf, setPerf] = useState<StrategyPerformanceItem[]>([]);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    setMarket(activeMarket);
  }, [activeMarket]);

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.getStrategies(market);
      setRouter(res.router);
      setPerf(res.strategyPerformance);
    } finally {
      setLoading(false);
    }
  }, [market]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const allEvaluations = router
    ? [
        ...router.selectedStrategies,
        ...router.ignoredStrategies,
        ...router.disabledStrategies,
      ]
    : [];

  return (
    <div className="space-y-4">
      <div className="zodice-card flex flex-wrap items-center justify-between gap-3 p-4">
        <div className="flex items-center gap-2.5">
          <Cpu className="h-5 w-5 text-gold" />
          <div>
            <h2 className="text-sm font-bold text-white">
              {dict.nav['strategy-center']} ({market})
            </h2>
            <p className="text-xs text-slate-400">
              {router?.routingSummary ?? 'Detecting market regime and routing independent strategies...'}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <div className="flex rounded-lg border border-borderSubtle bg-terminal p-0.5 text-xs font-bold">
            <button
              onClick={() => setMarket('XAUUSD')}
              className={`rounded-md px-2.5 py-1 ${market === 'XAUUSD' ? 'bg-gold text-obsidian' : 'text-slate-400'}`}
            >
              XAUUSD
            </button>
            <button
              onClick={() => setMarket('BTCUSDT')}
              className={`rounded-md px-2.5 py-1 ${market === 'BTCUSDT' ? 'bg-gold text-obsidian' : 'text-slate-400'}`}
            >
              BTCUSDT
            </button>
          </div>
          <button onClick={loadData} disabled={loading} className="zodice-btn-ghost px-2.5 py-1.5 text-xs">
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
          </button>
        </div>
      </div>

      {/* Router Summary Badges */}
      {router && (
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 text-xs">
          <div className="zodice-card p-3.5">
            <div className="text-[10px] text-slate-400">{dict.signals.marketRegime}</div>
            <div className="mt-1 font-mono font-bold text-gold-bright">
              {router.regime.replace(/_/g, ' ')}
            </div>
          </div>
          <div className="zodice-card p-3.5">
            <div className="text-[10px] text-slate-400">ROUTER CONSENSUS</div>
            <div
              className={`mt-1 font-mono font-bold ${
                router.consensusDirection === 'BULLISH'
                  ? 'text-bull-bright'
                  : router.consensusDirection === 'BEARISH'
                    ? 'text-bear-bright'
                    : 'text-slate-300'
              }`}
            >
              {router.consensusDirection} ({router.disagreementCount} disagreements)
            </div>
          </div>
          <div className="zodice-card p-3.5">
            <div className="text-[10px] text-slate-400">SELECTED STRATEGIES</div>
            <div className="mt-1 font-mono font-bold text-bull-bright">
              {router.selectedStrategies.length} / {allEvaluations.length}
            </div>
          </div>
          <div className="zodice-card p-3.5">
            <div className="text-[10px] text-slate-400">IGNORED / DISABLED</div>
            <div className="mt-1 font-mono font-bold text-slate-300">
              {router.ignoredStrategies.length} ignored · {router.disabledStrategies.length} disabled
            </div>
          </div>
        </div>
      )}

      {/* 11-Family Strategy Evaluation Cards */}
      <div className="grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-3">
        {allEvaluations.map((st) => (
          <div key={st.strategyId} className="zodice-card p-4 space-y-2 text-xs">
            <div className="flex items-start justify-between gap-2">
              <div>
                <div className="font-bold text-white">{st.strategyName}</div>
                <div className="text-[10px] font-mono text-slate-500">
                  {st.family} · {st.timeframe} · Relevance {st.entryRelevance}
                </div>
              </div>
              <span
                className={`rounded px-2 py-0.5 text-[10px] font-black shrink-0 ${
                  st.status === 'SELECTED'
                    ? 'bg-bull/20 text-bull-bright'
                    : st.status === 'IGNORED'
                      ? 'bg-yellow-500/20 text-yellow-300'
                      : 'bg-slate-800 text-slate-400'
                }`}
              >
                {st.status}
              </span>
            </div>
            <div className="flex items-center justify-between font-mono text-[11px]">
              <span
                className={
                  st.bias === 'BULLISH'
                    ? 'text-bull-bright font-bold'
                    : st.bias === 'BEARISH'
                      ? 'text-bear-bright font-bold'
                      : 'text-slate-400'
                }
              >
                Bias: {st.bias}
              </span>
              <span className="text-slate-500">{st.dataQuality}</span>
            </div>
            <p className="text-[11px] text-slate-300">{st.reason}</p>
            <div className="flex flex-wrap gap-1">
              {st.detectedConditions.map((c, idx) => (
                <span key={idx} className="rounded bg-terminal px-1.5 py-0.5 font-mono text-[10px] text-slate-400">
                  {c}
                </span>
              ))}
            </div>
          </div>
        ))}
      </div>

      {/* Strategy Performance Table */}
      <div className="zodice-card p-4 space-y-3 overflow-x-auto">
        <div className="flex items-center gap-2 text-xs font-bold text-white">
          <Layers className="h-4 w-4 text-gold" />
          Strategy-Level Closed Performance ({market})
        </div>
        <table className="w-full text-left text-xs">
          <thead className="border-b border-borderSubtle text-slate-400">
            <tr>
              <th className="py-2 pr-3">Strategy</th>
              <th className="py-2 pr-3">Closed (W/L)</th>
              <th className="py-2 pr-3">Win Rate</th>
              <th className="py-2 pr-3">Avg Win / Loss</th>
              <th className="py-2 pr-3">Expectancy</th>
              <th className="py-2 pr-3">Profit Factor</th>
              <th className="py-2">Status</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-borderSubtle/50 font-mono">
            {perf.length === 0 ? (
              <tr>
                <td colSpan={7} className="py-6 text-center text-slate-500">
                  No closed trades recorded for {market} yet.
                </td>
              </tr>
            ) : (
              perf.map((p) => (
                <tr key={p.strategyId} className="hover:bg-panelHover">
                  <td className="py-2 pr-3 font-bold text-white">{p.strategyName}</td>
                  <td className="py-2 pr-3">
                    {p.closedTrades} ({p.wins}W / {p.losses}L)
                  </td>
                  <td className="py-2 pr-3 text-gold-bright">{p.winRate}%</td>
                  <td className="py-2 pr-3">
                    +{p.avgWinR}R / -{p.avgLossR}R
                  </td>
                  <td
                    className={`py-2 pr-3 font-bold ${p.expectancyR >= 0 ? 'text-bull-bright' : 'text-bear-bright'}`}
                  >
                    {p.expectancyR >= 0 ? '+' : ''}
                    {p.expectancyR}R
                  </td>
                  <td className="py-2 pr-3">{p.profitFactor}</td>
                  <td className="py-2 text-[10px] text-slate-400">{p.status}</td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
};
