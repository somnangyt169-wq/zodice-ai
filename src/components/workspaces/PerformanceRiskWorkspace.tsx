import React, { useEffect, useState } from 'react';
import { BarChart3, Calculator, Layers, ShieldCheck } from 'lucide-react';
import type {
  BacktestReport,
  MarketSymbol,
  SignalPerformanceStats,
  TimeframePerformanceReport,
  TradeStats,
} from '../../../shared/types';
import { api } from '../../services/api';
import { useTranslation } from '../../i18n/LanguageContext';

interface Props {
  activeMarket: MarketSymbol;
  signalPerf: SignalPerformanceStats | null;
  tradeStats: {
    actual: TradeStats;
    manual: TradeStats;
    simulated: TradeStats;
    combinedReal: TradeStats;
  } | null;
  livePrice: number | null;
}

export const PerformanceRiskWorkspace: React.FC<Props> = ({
  activeMarket,
  signalPerf,
  tradeStats,
  livePrice,
}) => {
  const { dict } = useTranslation();
  const [accountBalance, setAccountBalance] = useState<string>('');
  const [riskPct, setRiskPct] = useState<string>('0.5');
  const [stopDist, setStopDist] = useState<string>(activeMarket === 'BTCUSDT' ? '450' : '10');
  const [backtest, setBacktest] = useState<BacktestReport | null>(null);
  const [runningBt, setRunningBt] = useState(false);
  const [tfPerf, setTfPerf] = useState<TimeframePerformanceReport | null>(null);
  const [tfFilter, setTfFilter] = useState<'ALL' | MarketSymbol>('ALL');

  useEffect(() => {
    void api.getTimeframePerformance(tfFilter).then(setTfPerf).catch(() => {});
  }, [tfFilter, signalPerf?.resolvedSignals]);

  const balNum = Number.parseFloat(accountBalance);
  const riskNum = Number.parseFloat(riskPct);
  const stopNum = Number.parseFloat(stopDist);
  const hasBalance = Number.isFinite(balNum) && balNum > 0 && Number.isFinite(riskNum) && riskNum > 0;
  const riskUsd = hasBalance ? (balNum * riskNum) / 100 : null;
  const posSize =
    riskUsd !== null && Number.isFinite(stopNum) && stopNum > 0
      ? activeMarket === 'BTCUSDT'
        ? riskUsd / stopNum
        : riskUsd / (stopNum * 100)
      : null;

  const handleRunBacktest = async () => {
    setRunningBt(true);
    try {
      const res = await api.runBacktest({ symbol: activeMarket });
      setBacktest(res);
    } finally {
      setRunningBt(false);
    }
  };

  return (
    <div className="space-y-4">
      {/* Dynamic Risk Calculator */}
      <div className="zodice-card p-5 space-y-4">
        <div className="flex items-center gap-2">
          <Calculator className="h-5 w-5 text-gold" />
          <div>
            <h2 className="text-sm font-bold text-white">
              {dict.risk.title} — {activeMarket}
            </h2>
            <p className="text-xs text-slate-400">
              Never assumes account balance or leverage. Enter your verified balance to compute exact position sizing.
            </p>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-4 text-xs">
          <div>
            <label className="block text-[10px] text-slate-400 mb-1">{dict.risk.accountBalance}</label>
            <input
              type="number"
              value={accountBalance}
              onChange={(e) => setAccountBalance(e.target.value)}
              placeholder="10000"
              className="w-full rounded-lg border border-borderSubtle bg-terminal px-3 py-2 text-white font-mono"
            />
          </div>
          <div>
            <label className="block text-[10px] text-slate-400 mb-1">{dict.risk.riskPerTrade}</label>
            <input
              type="number"
              step="0.1"
              value={riskPct}
              onChange={(e) => setRiskPct(e.target.value)}
              className="w-full rounded-lg border border-borderSubtle bg-terminal px-3 py-2 text-white font-mono"
            />
          </div>
          <div>
            <label className="block text-[10px] text-slate-400 mb-1">
              SL Distance ({activeMarket === 'BTCUSDT' ? 'USD' : 'Price $'})
            </label>
            <input
              type="number"
              value={stopDist}
              onChange={(e) => setStopDist(e.target.value)}
              className="w-full rounded-lg border border-borderSubtle bg-terminal px-3 py-2 text-white font-mono"
            />
          </div>
          <div className="rounded-xl border border-gold/30 bg-terminal p-3">
            <div className="text-[10px] text-slate-400">CALCULATED SIZE</div>
            <div className="mt-1 font-mono text-sm font-bold text-gold-bright">
              {posSize !== null
                ? activeMarket === 'BTCUSDT'
                  ? `${posSize.toFixed(4)} BTC`
                  : `${posSize.toFixed(2)} Lots`
                : 'Enter Balance'}
            </div>
            <div className="text-[10px] text-slate-500">
              {riskUsd !== null
                ? `Risk $${riskUsd.toFixed(2)}${livePrice && activeMarket === 'BTCUSDT' && posSize ? ` · Notional $${(posSize * livePrice).toFixed(0)}` : ''}`
                : 'No assumed balance'}
            </div>
          </div>
        </div>
      </div>

      {/* Separated Performance Tracker: Live / Paper / Backtest */}
      <div className="zodice-card p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <BarChart3 className="h-5 w-5 text-gold" />
            <h2 className="text-sm font-bold text-white">
              {dict.reports.historyTitle} — {activeMarket}
            </h2>
          </div>
          <button
            onClick={handleRunBacktest}
            disabled={runningBt}
            className="zodice-btn-gold px-3 py-1.5 text-xs"
          >
            {runningBt ? 'Running Backtest...' : `Run ${activeMarket} Historical Backtest`}
          </button>
        </div>

        <div className="grid grid-cols-1 gap-4 md:grid-cols-3 text-xs">
          {/* Live Signal & Actual Performance */}
          <div className="rounded-xl border border-borderSubtle bg-terminal p-4 space-y-2">
            <div className="flex items-center justify-between font-bold text-bull-bright">
              <span>LIVE TRACKED SIGNALS</span>
              <ShieldCheck className="h-4 w-4" />
            </div>
            <div className="space-y-1 font-mono text-slate-300">
              <div className="flex justify-between">
                <span>Closed / Total:</span>
                <span>{signalPerf?.resolvedSignals ?? 0} / {signalPerf?.totalSignals ?? 0}</span>
              </div>
              <div className="flex justify-between">
                <span>Win Rate (95% CI):</span>
                <span>
                  {signalPerf?.winRate ?? 0}%
                  {signalPerf?.winRateCiLow !== undefined
                    ? ` (${signalPerf.winRateCiLow}–${signalPerf.winRateCiHigh}%)`
                    : ''}
                </span>
              </div>
              <div className="flex justify-between">
                <span>Net R:</span>
                <span>{signalPerf?.totalRAtTp1 ?? 0}R</span>
              </div>
              <div className="flex justify-between">
                <span>Profit Factor:</span>
                <span>{signalPerf?.profitFactor ?? 0}</span>
              </div>
            </div>
          </div>

          {/* Paper / Simulated Performance */}
          <div className="rounded-xl border border-borderSubtle bg-terminal p-4 space-y-2">
            <div className="font-bold text-gold-bright">PAPER / SIMULATED TRADES</div>
            <div className="space-y-1 font-mono text-slate-300">
              <div className="flex justify-between">
                <span>Total Trades:</span>
                <span>{tradeStats?.simulated.totalTrades ?? 0}</span>
              </div>
              <div className="flex justify-between">
                <span>Win Rate:</span>
                <span>{tradeStats?.simulated.winRate ?? 0}%</span>
              </div>
              <div className="flex justify-between">
                <span>Total PnL:</span>
                <span>${tradeStats?.simulated.totalPnl ?? 0}</span>
              </div>
              <div className="flex justify-between">
                <span>Profit Factor:</span>
                <span>{tradeStats?.simulated.profitFactor ?? 0}</span>
              </div>
            </div>
          </div>

          {/* Backtested Performance */}
          <div className="rounded-xl border border-borderSubtle bg-terminal p-4 space-y-2">
            <div className="font-bold text-sky-300">HISTORICAL BACKTEST</div>
            {backtest ? (
              <div className="space-y-1 font-mono text-slate-300">
                <div className="flex justify-between">
                  <span>Trades:</span>
                  <span>{backtest.totalTrades}</span>
                </div>
                <div className="flex justify-between">
                  <span>Win Rate (95% CI):</span>
                  <span>
                    {backtest.winRate}%
                    {backtest.winRateCiLow !== undefined
                      ? ` (${backtest.winRateCiLow}–${backtest.winRateCiHigh}%)`
                      : ''}
                  </span>
                </div>
                {backtest.sampleSizeNote && (
                  <div className="text-[10px] text-slate-400 pt-1">{backtest.sampleSizeNote}</div>
                )}
                <div className="flex justify-between">
                  <span>Expectancy / Max DD:</span>
                  <span>${backtest.expectancyDollars} / ${backtest.maxDrawdownDollars}</span>
                </div>
                <div className="flex justify-between">
                  <span>Profit Factor:</span>
                  <span>{backtest.profitFactor}</span>
                </div>
              </div>
            ) : (
              <div className="text-slate-500">Click "Run Historical Backtest" to evaluate {activeMarket} M5 history.</div>
            )}
          </div>
        </div>
      </div>

      {/* Six-Timeframe Performance History */}
      <div className="zodice-card p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Layers className="h-5 w-5 text-gold" />
            <div>
              <h2 className="text-sm font-bold text-white">
                Six-Timeframe Performance History (4H · 1H · 30M · 15M · 5M · 1M)
              </h2>
              <p className="text-xs text-slate-400">
                {tfPerf?.note || 'Independent performance attribution per timeframe without counting 6 TFs as 6 separate trades.'}
              </p>
            </div>
          </div>
          <div className="flex items-center gap-1 rounded-lg bg-terminal p-1 border border-borderSubtle text-xs">
            {(['ALL', 'XAUUSD', 'BTCUSDT'] as const).map((m) => (
              <button
                key={m}
                onClick={() => setTfFilter(m)}
                className={`rounded-md px-2.5 py-1 font-bold transition ${
                  tfFilter === m ? 'bg-gold text-obsidian' : 'text-slate-400 hover:text-white'
                }`}
              >
                {m}
              </button>
            ))}
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs font-mono">
            <thead className="border-b border-borderSubtle text-[11px] text-slate-400">
              <tr>
                <th className="py-2 pr-3">Timeframe</th>
                <th className="py-2 pr-3">Generated</th>
                <th className="py-2 pr-3">Closed (W/L)</th>
                <th className="py-2 pr-3">Win Rate</th>
                <th className="py-2 pr-3">Expectancy</th>
                <th className="py-2 pr-3">Profit Factor</th>
                <th className="py-2 pr-3">Max DD</th>
                <th className="py-2 pr-3">XAU / BTC WR</th>
                <th className="py-2">Top Strategy</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-borderSubtle/50">
              {(tfPerf?.items ?? []).map((item) => (
                <tr key={item.timeframe} className="hover:bg-panelHover/40">
                  <td className="py-2 pr-3 font-bold text-gold-bright">{item.label}</td>
                  <td className="py-2 pr-3 text-slate-300">{item.signalsGenerated}</td>
                  <td className="py-2 pr-3 text-slate-200">
                    {item.closedSignals} ({item.wins}W/{item.losses}L)
                  </td>
                  <td className="py-2 pr-3 font-bold text-white">{item.winRate}%</td>
                  <td className={`py-2 pr-3 ${item.expectancyR >= 0 ? 'text-bull-bright' : 'text-bear-bright'}`}>
                    {item.expectancyR >= 0 ? '+' : ''}
                    {item.expectancyR}R
                  </td>
                  <td className="py-2 pr-3 text-slate-200">{item.profitFactor}</td>
                  <td className="py-2 pr-3 text-bear-bright">{item.maxDrawdownR}R</td>
                  <td className="py-2 pr-3 text-slate-300">
                    {item.xauusd.winRate}% / {item.btcusdt.winRate}%
                  </td>
                  <td className="py-2 text-[11px] text-slate-400">
                    {item.topStrategies[0]
                      ? `${item.topStrategies[0].strategyId} (${item.topStrategies[0].winRate}%)`
                      : '--'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {tfPerf && tfPerf.bestCombinations.length > 0 && (
          <div className="space-y-2 border-t border-borderSubtle pt-3">
            <div className="text-[11px] font-bold uppercase tracking-wider text-slate-400">
              Best Performing Timeframe Combinations (Unique Trades: {tfPerf.totalUniqueClosedTrades})
            </div>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-3 text-xs font-mono">
              {tfPerf.bestCombinations.slice(0, 3).map((c) => (
                <div key={c.combo} className="rounded-lg bg-terminal p-2.5 border border-borderSubtle/70 flex items-center justify-between">
                  <span className="font-bold text-slate-200 truncate pr-2">{c.combo}</span>
                  <span className="text-gold-bright shrink-0">
                    {c.winRate}% · {c.expectancyR >= 0 ? '+' : ''}
                    {c.expectancyR}R ({c.closedSignals})
                  </span>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
