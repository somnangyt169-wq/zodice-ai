import React from 'react';
import { Activity, ArrowRight, Radar } from 'lucide-react';
import type { MarketScannerPayload, MarketSymbol } from '../../../shared/types';
import { useTranslation } from '../../i18n/LanguageContext';

interface Props {
  scanner: MarketScannerPayload | null;
  activeMarket: MarketSymbol;
  onSelectMarket: (symbol: MarketSymbol) => void;
}

export const MarketScannerWorkspace: React.FC<Props> = ({
  scanner,
  activeMarket,
  onSelectMarket,
}) => {
  const { dict } = useTranslation();
  const markets = scanner?.markets ?? [];

  return (
    <div className="space-y-4">
      <div className="zodice-card flex flex-wrap items-center justify-between gap-3 p-4">
        <div className="flex items-center gap-2.5">
          <Radar className="h-5 w-5 text-gold" />
          <div>
            <h2 className="text-sm font-bold text-white">
              {dict.nav['market-scanner']} — {dict.common.goldMarket} &amp; {dict.common.btcMarket}
            </h2>
            <p className="text-xs text-slate-400">
              Independent 6-timeframe TradingView scan across Gold (OANDA:XAUUSD) and Bitcoin (BINANCE:BTCUSDT).
            </p>
          </div>
        </div>
        <span className="text-xs font-mono text-slate-400">
          {scanner ? `Updated ${new Date(scanner.timestamp).toLocaleTimeString()}` : 'Syncing...'}
        </span>
      </div>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        {markets.map((m) => (
          <div
            key={m.symbol}
            className={`zodice-card p-5 space-y-4 ${
              activeMarket === m.symbol ? 'border-gold/50' : ''
            }`}
          >
            <div className="flex items-center justify-between">
              <div>
                <div className="flex items-center gap-2">
                  <span className="text-lg font-black text-white">{m.symbol}</span>
                  <span
                    className={`rounded-full border px-2 py-0.5 text-[10px] font-bold ${
                      m.feedStatus === 'LIVE'
                        ? 'border-bull/40 bg-bull/15 text-bull-bright'
                        : 'border-bear/40 bg-bear/15 text-bear-bright'
                    }`}
                  >
                    {m.feedStatus}
                  </span>
                </div>
                <div className="text-xs text-slate-400">
                  {m.name} · {m.sessionLabel}
                </div>
              </div>
              <div className="text-right font-mono">
                <div className="text-xl font-black text-white">
                  {m.price !== null ? `$${m.price.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}` : '--.--'}
                </div>
                <div
                  className={`text-xs ${
                    (m.dailyChangePercent ?? 0) >= 0 ? 'text-bull-bright' : 'text-bear-bright'
                  }`}
                >
                  {m.dailyChangePercent !== null
                    ? `${m.dailyChangePercent >= 0 ? '+' : ''}${m.dailyChangePercent.toFixed(2)}%`
                    : '--'}
                </div>
              </div>
            </div>

            <div className="grid grid-cols-3 sm:grid-cols-6 gap-2 text-center text-xs">
              {[
                { label: '4H', val: m.h4Bias ?? 'WAIT' },
                { label: '1H', val: m.h1Bias },
                { label: '30M', val: m.m30Bias },
                { label: '15M', val: m.m15Bias },
                { label: '5M', val: m.m5Bias },
                { label: '1M', val: m.m1Bias ?? 'WAIT' },
              ].map((tf) => (
                <div key={tf.label} className="rounded-lg bg-terminal p-2">
                  <div className="text-[10px] text-slate-500">{tf.label}</div>
                  <div
                    className={`mt-0.5 font-bold ${
                      tf.val === 'BUY'
                        ? 'text-bull-bright'
                        : tf.val === 'SELL'
                          ? 'text-bear-bright'
                          : 'text-slate-300'
                    }`}
                  >
                    {tf.val}
                  </div>
                </div>
              ))}
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-terminal px-3.5 py-2.5 text-xs">
              <div className="flex items-center gap-2">
                <Activity className="h-3.5 w-3.5 text-gold" />
                <span className="font-bold text-white">{m.decision}</span>
                <span className="font-mono text-slate-400">Evidence {m.confidenceScore}/100</span>
              </div>
              <div className="font-mono text-slate-300">
                {m.entryPrice ? `Entry $${m.entryPrice.toFixed(2)} · TP1 $${m.tp1?.toFixed(2)}` : 'Standby'}
              </div>
            </div>

            <button
              onClick={() => onSelectMarket(m.symbol)}
              className="w-full zodice-btn-gold py-2 text-xs uppercase tracking-wider"
            >
              Open {m.symbol} Intelligence <ArrowRight className="h-3.5 w-3.5" />
            </button>
          </div>
        ))}
      </div>
    </div>
  );
};
