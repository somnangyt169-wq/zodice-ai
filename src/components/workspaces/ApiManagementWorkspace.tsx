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
  const [cfgId, setCfgId] = useState('ai_reasoning');
  const [cfgEndpoint, setCfgEndpoint] = useState('');
  const [cfgKey, setCfgKey] = useState('');
  const [cfgEnabled, setCfgEnabled] = useState(true);
  const [cfgStatusMsg, setCfgStatusMsg] = useState<string | null>(null);
  const [savingCfg, setSavingCfg] = useState(false);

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

      {/* XAUUSD Multi-Source Market Data Validation */}
      {bundle && (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          {bundle.xauValidation ? (
              <div className="zodice-card p-4 space-y-2 text-xs">
                <div className="flex items-center justify-between">
                  <span className="font-bold text-white">
                    {bundle.xauValidation.symbol} · {dict.v3.dataValidationTitle}
                  </span>
                  <span
                    className={`rounded-full border px-2 py-0.5 text-[10px] font-bold ${
                      bundle.xauValidation.valid
                        ? 'border-bull/40 bg-bull/15 text-bull-bright'
                        : 'border-bear/40 bg-bear/15 text-bear-bright'
                    }`}
                  >
                    {bundle.xauValidation.conflictDetected ? 'DATA CONFLICT' : bundle.xauValidation.valid ? 'VERIFIED' : bundle.xauValidation.dataFreshness}
                  </span>
                </div>
                <div className="grid grid-cols-2 gap-2 font-mono text-[11px] text-slate-300">
                  <div>Primary: {bundle.xauValidation.primaryProvider}</div>
                  <div>Ref: {bundle.xauValidation.referenceProvider ?? dict.common.noData}</div>
                  <div>Price: {bundle.xauValidation.primaryPrice !== null ? `$${bundle.xauValidation.primaryPrice}` : '--'}</div>
                  <div>Ref Price: {bundle.xauValidation.referencePrice !== null ? `$${bundle.xauValidation.referencePrice}` : '--'}</div>
                  <div>
                    {dict.v3.discrepancy}: {bundle.xauValidation.discrepancyPct !== null ? `${bundle.xauValidation.discrepancyPct}% (max ${bundle.xauValidation.tolerancePct}%)` : '--'}
                  </div>
                  <div>
                    {dict.v3.freshness}: {bundle.xauValidation.dataFreshness}
                  </div>
                </div>
                <p className="text-[11px] text-slate-400">{bundle.xauValidation.reason}</p>
              </div>
          ) : (
            <div className="zodice-card p-4 text-xs text-slate-500">
              {dict.common.noData}
            </div>
          )}

          {/* Configurable External API Provider Form */}
          <div className="zodice-card p-4 space-y-3 text-xs">
            <div className="flex items-center justify-between">
              <span className="font-bold text-cyan-300">Configure &amp; Test External API Provider</span>
              <span className="text-[10px] font-mono text-slate-400">Keys stored backend-only</span>
            </div>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <select
                value={cfgId}
                onChange={(e) => setCfgId(e.target.value)}
                className="rounded border border-borderSubtle bg-terminal px-2.5 py-1.5 text-white"
              >
                <option value="ai_reasoning">AI Reasoning API</option>
                <option value="fmp_gold">Financial Modeling Prep (Gold Quote)</option>
                <option value="finnhub_news">Finnhub Financial News</option>
                <option value="fred_macro">FRED Macro Data</option>
              </select>
              <label className="flex items-center gap-2 rounded border border-borderSubtle bg-terminal px-2.5 py-1.5 text-slate-300">
                <input
                  type="checkbox"
                  checked={cfgEnabled}
                  onChange={(e) => setCfgEnabled(e.target.checked)}
                />
                Enabled
              </label>
              <input
                value={cfgEndpoint}
                onChange={(e) => setCfgEndpoint(e.target.value)}
                placeholder="Optional custom endpoint URL (https://...)"
                className="rounded border border-borderSubtle bg-terminal px-2.5 py-1.5 text-white font-mono"
              />
              <input
                type="password"
                value={cfgKey}
                onChange={(e) => setCfgKey(e.target.value)}
                placeholder="API Key (masked, never echoed back)"
                className="rounded border border-borderSubtle bg-terminal px-2.5 py-1.5 text-white font-mono"
              />
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={savingCfg}
                onClick={async () => {
                  setSavingCfg(true);
                  setCfgStatusMsg(null);
                  try {
                    const res = await api.configureProvider({
                      id: cfgId,
                      endpointUrl: cfgEndpoint,
                      apiKey: cfgKey,
                      enabled: cfgEnabled,
                    });
                    setBundle(res.bundle);
                    setCfgKey('');
                    const testRes = await api.testProvider(cfgId);
                    setBundle(testRes.bundle);
                    setCfgStatusMsg(`${cfgId}: ${testRes.message}`);
                  } catch (err) {
                    setCfgStatusMsg(err instanceof Error ? err.message : 'Configuration failed');
                  } finally {
                    setSavingCfg(false);
                  }
                }}
                className="zodice-btn-gold px-3 py-1.5 text-[11px]"
              >
                {savingCfg ? 'Testing...' : 'Save & Test Connection'}
              </button>
              {cfgStatusMsg && (
                <span className="font-mono text-[11px] text-cyan-300">{cfgStatusMsg}</span>
              )}
            </div>
          </div>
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
                        : p.status === 'RATE_LIMITED'
                          ? 'bg-bear/15 text-bear-bright'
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
                  <div>{p.requestCount} / {p.cacheHits}</div>
                  {p.dailyUsage && (
                    <div className="mt-1 space-y-0.5">
                      <div
                        className={`text-[10px] font-bold ${
                          p.dailyUsage.blocked
                            ? 'text-bear-bright'
                            : p.dailyUsage.used >= Math.floor(p.dailyUsage.limit * 0.8)
                              ? 'text-yellow-300'
                              : 'text-cyan-300'
                        }`}
                      >
                        {p.dailyUsage.used}/{p.dailyUsage.limit} today ({p.dailyUsage.dailyQuota} max)
                      </div>
                      <div className="h-1 w-24 overflow-hidden rounded bg-slate-800">
                        <div
                          className={`h-full transition-all ${
                            p.dailyUsage.blocked
                              ? 'bg-bear'
                              : p.dailyUsage.used >= Math.floor(p.dailyUsage.limit * 0.8)
                                ? 'bg-yellow-400'
                                : 'bg-cyan-400'
                          }`}
                          style={{
                            width: `${Math.min(100, Math.round((p.dailyUsage.used / p.dailyUsage.limit) * 100))}%`,
                          }}
                        />
                      </div>
                      {(p.dailyUsage.blocked || p.dailyUsage.throttled || p.dailyUsage.minIntervalMs) && (
                        <div className="text-[9px] text-slate-400">
                          {p.dailyUsage.blocked
                            ? `Paused until 00:00 UTC reset`
                            : p.dailyUsage.throttled
                              ? `Next slot in ${Math.max(1, Math.ceil((p.dailyUsage.waitMs ?? 0) / 1000))}s`
                              : `Paced: 1 req / ${Math.ceil((p.dailyUsage.minIntervalMs ?? 346988) / 1000)}s`}
                        </div>
                      )}
                    </div>
                  )}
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
                {bundle.multiSourceNews.goldNews.slice(0, 8).map((art) => (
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
