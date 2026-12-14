import React, { useCallback, useEffect, useState } from 'react';
import { Activity, AlertTriangle, CheckCircle2, KeyRound, Newspaper, RefreshCw, ShieldCheck } from 'lucide-react';
import type { V3IntelligenceBundle } from '../../../shared/types';
import { api } from '../../services/api';
import { useTranslation } from '../../i18n/LanguageContext';

export const ApiManagementWorkspace: React.FC = () => {
  const { language, dict } = useTranslation();
  const [bundle, setBundle] = useState<V3IntelligenceBundle | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setError(null);
      const res = await api.getV3Intelligence();
      setBundle(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : dict.errors.networkError);
    }
  }, [dict.errors.networkError]);

  useEffect(() => {
    void load();
  }, [load]);

  const handleRefresh = async () => {
    setRefreshing(true);
    try {
      setError(null);
      const res = await api.refreshProviders();
      setBundle(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : dict.errors.networkError);
    } finally {
      setRefreshing(false);
    }
  };

  return (
    <div className="space-y-4">
      <div className="zodice-card flex flex-wrap items-center justify-between gap-3 p-4">
        <div className="flex items-center gap-2.5">
          <KeyRound className="h-5 w-5 text-cyan-300" />
          <div>
            <h2 className="text-sm font-bold text-white">{dict.v3.apiManagementTitle}</h2>
            <p className="text-xs text-slate-400">{dict.v3.apiSecurityNotice}</p>
          </div>
        </div>
        <button
          onClick={handleRefresh}
          disabled={refreshing}
          className="zodice-btn-gold px-3.5 py-2 text-xs"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`} />
          {dict.v3.refreshApis}
        </button>
      </div>

      {error && (
        <div className="rounded-xl border border-bear/40 bg-bear/15 p-3 text-xs text-bear-bright">
          {error}
        </div>
      )}

      {/* Multi-Source Market Data Validation */}
      {bundle && (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          {[bundle.xauValidation, bundle.btcValidation].map((v, idx) =>
            v ? (
              <div key={v.symbol} className="zodice-card p-4 space-y-2 text-xs">
                <div className="flex items-center justify-between">
                  <span className="font-bold text-white">
                    {v.symbol} · {dict.v3.dataValidationTitle}
                  </span>
                  <span
                    className={`rounded-full border px-2 py-0.5 text-[10px] font-bold ${
                      v.valid
                        ? 'border-bull/40 bg-bull/15 text-bull-bright'
                        : 'border-bear/40 bg-bear/15 text-bear-bright'
                    }`}
                  >
                    {v.conflictDetected ? 'DATA CONFLICT' : v.valid ? 'VERIFIED' : v.dataFreshness}
                  </span>
                </div>
                <div className="grid grid-cols-2 gap-2 font-mono text-[11px] text-slate-300">
                  <div>Primary: {v.primaryProvider}</div>
                  <div>Ref: {v.referenceProvider ?? dict.common.noData}</div>
                  <div>Price: {v.primaryPrice !== null ? `$${v.primaryPrice}` : '--'}</div>
                  <div>Ref Price: {v.referencePrice !== null ? `$${v.referencePrice}` : '--'}</div>
                  <div>
                    {dict.v3.discrepancy}: {v.discrepancyPct !== null ? `${v.discrepancyPct}% (max ${v.tolerancePct}%)` : '--'}
                  </div>
                  <div>
                    {dict.v3.freshness}: {v.dataFreshness}
                  </div>
                </div>
                <p className="text-[11px] text-slate-400">{v.reason}</p>
              </div>
            ) : (
              <div key={idx} className="zodice-card p-4 text-xs text-slate-500">
                {dict.common.noData}
              </div>
            )
          )}
        </div>
      )}

      {/* Provider Table */}
      <div className="zodice-card p-4 overflow-x-auto">
        <table className="w-full text-left text-xs">
          <thead className="border-b border-borderSubtle text-slate-400">
            <tr>
              <th className="py-2 pr-3">{dict.v3.providerName}</th>
              <th className="py-2 pr-3">{dict.v3.category}</th>
              <th className="py-2 pr-3">{dict.v3.connectionStatus}</th>
              <th className="py-2 pr-3">{dict.v3.freshness}</th>
              <th className="py-2 pr-3">{dict.v3.usage}</th>
              <th className="py-2 pr-3">{dict.v3.keyStatus}</th>
              <th className="py-2">Latency / Notes</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-borderSubtle/50 font-mono text-[11px]">
            {(bundle?.providers ?? []).map((p) => (
              <tr key={p.id} className="hover:bg-panelHover/40">
                <td className="py-2 pr-3 font-sans font-semibold text-white">{p.name}</td>
                <td className="py-2 pr-3 text-slate-400">{p.category}</td>
                <td className="py-2 pr-3">
                  <span
                    className={`rounded px-2 py-0.5 font-bold ${
                      p.status === 'CONNECTED'
                        ? 'bg-bull/15 text-bull-bright'
                        : p.status === 'UNCONFIGURED'
                          ? 'bg-slate-800 text-slate-400'
                          : 'bg-yellow-500/15 text-yellow-300'
                    }`}
                  >
                    {p.status}
                  </span>
                </td>
                <td className="py-2 pr-3 text-slate-300">{p.freshness}</td>
                <td className="py-2 pr-3 text-slate-300">
                  {p.requestCount} / {p.cacheHits}
                </td>
                <td className="py-2 pr-3">
                  {!p.requiresKey ? (
                    <span className="text-cyan-300">{dict.v3.noKeyRequired}</span>
                  ) : p.configured ? (
                    <span className="inline-flex items-center gap-1 text-bull-bright">
                      <CheckCircle2 className="h-3 w-3" /> {dict.v3.configured} ({p.keyEnvVar})
                    </span>
                  ) : (
                    <span className="inline-flex items-center gap-1 text-yellow-300">
                      <AlertTriangle className="h-3 w-3" /> {dict.v3.missingKey}: {p.keyEnvVar}
                    </span>
                  )}
                </td>
                <td className="py-2 text-slate-400">
                  {p.latencyMs !== null ? `${p.latencyMs}ms · ` : ''}
                  {p.lastError ? p.lastError : p.rateLimitNote}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {/* Multi-Source News & Historical Loss Replay */}
      {bundle && (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          <div className="zodice-card p-4 space-y-2.5 text-xs">
            <div className="flex items-center justify-between">
              <span className="inline-flex items-center gap-1.5 font-bold text-gold-bright">
                <Newspaper className="h-4 w-4" /> {dict.v3.multiSourceNewsTitle}
              </span>
              <span className="font-mono text-[10px] text-slate-400">
                Dedup removed: {bundle.multiSourceNews.deduplicatedRemovedCount}
              </span>
            </div>
            {!bundle.multiSourceNews.available ? (
              <div className="text-slate-400">{dict.v3.newsUnavailable}</div>
            ) : (
              <div className="space-y-2 max-h-72 overflow-y-auto pr-1">
                {bundle.multiSourceNews.disagreementWarnings.map((w, i) => (
                  <div key={i} className="rounded-lg border border-yellow-500/40 bg-yellow-500/10 p-2 text-[11px] text-yellow-300">
                    <strong>{dict.v3.disagreementDetected}:</strong> {w}
                  </div>
                ))}
                {[...bundle.multiSourceNews.goldNews, ...bundle.multiSourceNews.btcNews].slice(0, 8).map((art) => (
                  <div key={art.id} className="rounded-lg border border-borderSubtle bg-terminal p-2.5 space-y-1">
                    <div className="flex items-center justify-between gap-2 font-mono text-[10px]">
                      <span className="text-cyan-300">{art.publisher} ({art.reliability})</span>
                      <span className="text-gold">{art.impact}</span>
                    </div>
                    <div className="font-semibold text-white">
                      {language === 'km' && art.headlineKm ? art.headlineKm : art.headline}
                    </div>
                    <div className="text-[11px] text-slate-400">
                      {language === 'km' ? art.summaryKm : art.summaryEn}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="zodice-card p-4 space-y-2.5 text-xs">
            <div className="inline-flex items-center gap-1.5 font-bold text-bear-bright">
              <ShieldCheck className="h-4 w-4" /> {dict.v3.lossReplayTitle}
            </div>
            {bundle.lossReplays.length === 0 ? (
              <div className="text-slate-400">{dict.reports.emptyCompleted}</div>
            ) : (
              <div className="space-y-2 max-h-72 overflow-y-auto pr-1">
                {bundle.lossReplays.map((lr) => (
                  <div key={lr.signalId} className="rounded-lg border border-bear/30 bg-terminal p-2.5 space-y-1">
                    <div className="flex items-center justify-between font-mono text-[11px] font-bold">
                      <span className="text-white">
                        {lr.symbol} {lr.direction} @ ${lr.entryPrice} · SL ${lr.stopLoss}
                      </span>
                      <span className="text-bear-bright">{lr.reconstructedCause}</span>
                    </div>
                    <div className="font-mono text-[10px] text-slate-400">
                      Candles: {lr.candleTrace.m15BarsInspected} | MFE {lr.candleTrace.mfeR ?? '--'}R | MAE {lr.candleTrace.maeR ?? '--'}R
                    </div>
                    <p className="text-[11px] text-cyan-200">
                      {language === 'km' ? lr.recommendationKm : lr.recommendationEn}
                    </p>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
