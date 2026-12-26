import React, { useState } from 'react';
import { Sliders } from 'lucide-react';
import type { IndicatorConfig, SystemOverviewPayload, Timeframe } from '../../../shared/types';
import { api } from '../../services/api';
import { useTranslation } from '../../i18n/LanguageContext';

interface Props {
  overview: SystemOverviewPayload;
  config: IndicatorConfig;
  onConfigSaved: (cfg: IndicatorConfig) => void;
}

const STORAGE_INDICATOR_TOGGLES_KEY = 'zodice_indicator_toggles_v1';

function withStoredEnabled<T extends { enabled: boolean }>(
  entry: T,
  stored: unknown
): T {
  return typeof stored === 'boolean' ? { ...entry, enabled: stored } : entry;
}

function mergeStoredIndicatorToggles(base: IndicatorConfig): IndicatorConfig {
  if (typeof window === 'undefined') return base;
  try {
    const raw = window.localStorage.getItem(STORAGE_INDICATOR_TOGGLES_KEY);
    if (!raw) return base;
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return base;
    return {
      ema20: withStoredEnabled(base.ema20, parsed.ema20),
      ema50: withStoredEnabled(base.ema50, parsed.ema50),
      ema100: withStoredEnabled(base.ema100, parsed.ema100),
      ema200: withStoredEnabled(base.ema200, parsed.ema200),
      rsi14: withStoredEnabled(base.rsi14, parsed.rsi14),
      macd: withStoredEnabled(base.macd, parsed.macd),
      adx: withStoredEnabled(base.adx, parsed.adx),
      atr: withStoredEnabled(base.atr, parsed.atr),
      bollinger: withStoredEnabled(base.bollinger, parsed.bollinger),
      vwap: withStoredEnabled(base.vwap, parsed.vwap),
    };
  } catch {
    return base;
  }
}

function saveIndicatorToggles(cfg: IndicatorConfig): void {
  if (typeof window === 'undefined') return;
  try {
    const enabledMap: Record<string, boolean> = {};
    for (const key of Object.keys(cfg) as (keyof IndicatorConfig)[]) {
      enabledMap[key] = Boolean(cfg[key].enabled);
    }
    window.localStorage.setItem(STORAGE_INDICATOR_TOGGLES_KEY, JSON.stringify(enabledMap));
  } catch {
    // ignore storage quota errors
  }
}

export const IndicatorsWorkspace: React.FC<Props> = ({
  overview,
  config,
  onConfigSaved,
}) => {
  const { dict } = useTranslation();
  const [localCfg, setLocalCfg] = useState<IndicatorConfig>(() =>
    mergeStoredIndicatorToggles(config)
  );
  const [saving, setSaving] = useState(false);

  const toggle = (key: keyof IndicatorConfig) => {
    setLocalCfg((prev) => {
      const next: IndicatorConfig = {
        ...prev,
        [key]: { ...prev[key], enabled: !prev[key].enabled },
      };
      saveIndicatorToggles(next);
      return next;
    });
  };

  const handleSave = async () => {
    setSaving(true);
    saveIndicatorToggles(localCfg);
    try {
      const res = await api.saveSettings({ indicators: localCfg });
      saveIndicatorToggles(res.preferences.indicators);
      onConfigSaved(res.preferences.indicators);
    } catch (err) {
      console.warn('Save indicator settings failed:', err instanceof Error ? err.message : err);
    } finally {
      setSaving(false);
    }
  };

  const tfs: Timeframe[] = ['H4', 'H1', 'M30', 'M15', 'M5'];

  return (
    <div className="space-y-4">
      <div className="zodice-card flex flex-wrap items-center justify-between gap-3 p-4">
        <div className="flex items-center gap-2">
          <Sliders className="h-5 w-5 text-gold" />
          <div>
            <h2 className="text-sm font-bold text-white">{dict.nav.indicators}</h2>
            <p className="text-xs text-slate-400">
              Multi-timeframe indicator confirmation supporting price-action & SMC analysis
            </p>
          </div>
        </div>
        <button
          onClick={handleSave}
          disabled={saving}
          className="rounded-lg bg-gold px-4 py-1.5 text-xs font-bold text-obsidian hover:bg-gold-bright"
        >
          {saving ? dict.common.saving : dict.common.save}
        </button>
      </div>

      {/* 4H / 1H / 30M / 15M / 5M Live Matrix */}
      <div className="zodice-glass p-4 zodice-table-wrap">
        <table className="w-full min-w-[620px] text-left text-xs font-mono">
          <thead className="border-b border-white/[0.12] text-slate-300">
            <tr>
              <th className="py-2 pr-4 font-sans">Indicator</th>
              <th className="py-2 pr-4 font-sans">Status</th>
              <th className="py-2 pr-4">4H</th>
              <th className="py-2 pr-4">1H</th>
              <th className="py-2 pr-4">30M</th>
              <th className="py-2 pr-4">15M</th>
              <th className="py-2">5M</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-borderSubtle/50">
            {(
              [
                ['ema20', `EMA ${localCfg.ema20.period}`, (tf: Timeframe) => overview.indicators[tf]?.ema20?.toFixed(2) ?? 'N/A'],
                ['ema50', `EMA ${localCfg.ema50.period}`, (tf: Timeframe) => overview.indicators[tf]?.ema50?.toFixed(2) ?? 'N/A'],
                ['ema100', `EMA ${localCfg.ema100.period}`, (tf: Timeframe) => overview.indicators[tf]?.ema100?.toFixed(2) ?? 'N/A'],
                ['ema200', `EMA ${localCfg.ema200.period}`, (tf: Timeframe) => overview.indicators[tf]?.ema200?.toFixed(2) ?? 'N/A'],
                ['rsi14', `RSI (${localCfg.rsi14.period})`, (tf: Timeframe) => overview.indicators[tf]?.rsi14?.toFixed(2) ?? 'N/A'],
                [
                  'macd',
                  'MACD (12,26,9)',
                  (tf: Timeframe) => {
                    const m = overview.indicators[tf]?.macd;
                    return m ? `${m.macd.toFixed(2)} / H:${m.histogram.toFixed(2)}` : 'N/A';
                  },
                ],
                [
                  'adx',
                  `ADX (${localCfg.adx.period})`,
                  (tf: Timeframe) => {
                    const a = overview.indicators[tf]?.adx;
                    return a ? `${a.adx} (+${a.plusDi}/-${a.minusDi})` : 'N/A';
                  },
                ],
                ['atr', `ATR (${localCfg.atr.period})`, (tf: Timeframe) => overview.indicators[tf]?.atr?.toFixed(2) ?? 'N/A'],
                [
                  'bollinger',
                  'Bollinger Bands',
                  (tf: Timeframe) => {
                    const b = overview.indicators[tf]?.bollinger;
                    return b ? `${b.lower.toFixed(1)} - ${b.upper.toFixed(1)}` : 'N/A';
                  },
                ],
                ['vwap', 'VWAP (Session)', (tf: Timeframe) => overview.indicators[tf]?.vwap?.toFixed(2) ?? 'N/A'],
              ] as [keyof IndicatorConfig, string, (tf: Timeframe) => string][]
            ).map(([key, label, getter]) => (
              <tr key={key} className="hover:bg-panelHover">
                <td className="py-2.5 pr-4 font-sans font-semibold text-slate-200">{label}</td>
                <td className="py-2.5 pr-4 font-sans">
                  <button
                    onClick={() => toggle(key)}
                    className={`rounded px-2 py-0.5 text-[11px] font-bold ${
                      localCfg[key].enabled
                        ? 'bg-bull/20 text-bull-bright'
                        : 'bg-slate-800 text-slate-500'
                    }`}
                  >
                    {localCfg[key].enabled ? 'ENABLED' : 'DISABLED'}
                  </button>
                </td>
                {tfs.map((tf) => (
                  <td key={tf} className="py-2.5 pr-4 text-slate-200 tabular-nums">
                    {getter(tf)}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
};
