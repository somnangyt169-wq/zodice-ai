import React, { useState } from 'react';
import { Clock, Compass, Database, FileSearch, Settings } from 'lucide-react';
import type {
  MacroAssessment,
  MarketSessionsState,
  ResearchItem,
  UserPreferences,
} from '../../../shared/types';
import { api } from '../../services/api';
import { useTranslation } from '../../i18n/LanguageContext';
import {
  BROKER_FEED_PRESETS,
  DEFAULT_TV_SYMBOL,
  TV_TIMEZONE_PRESETS,
  legacyTimezoneFromIana,
  normalizeTvSymbol,
  resolveTvTimezone,
} from '../../../shared/tradingViewConfig';

// ==================== MACRO RADAR ====================
export const MacroRadarWorkspace: React.FC<{ macro: MacroAssessment }> = ({ macro }) => {
  const { dict } = useTranslation();
  return (
  <div className="space-y-4">
    <div className="zodice-card p-4 flex flex-wrap items-center justify-between gap-3">
      <div className="flex items-center gap-2">
        <Compass className="h-5 w-5 text-gold" />
        <div>
          <h2 className="text-sm font-bold text-white">{dict.nav['macro-radar']} — {dict.v3.goldIntelTitle}</h2>
          <p className="text-xs text-slate-400">{macro.summary}</p>
        </div>
      </div>
      <span className="rounded-lg border border-gold/40 bg-gold/15 px-3 py-1 text-xs font-bold text-gold-bright">
        {macro.classification}
      </span>
    </div>

    <div className="grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-3">
      {macro.factors.map((f) => (
        <div key={f.id} className="zodice-card-interactive p-4 text-xs space-y-2">
          <div className="flex items-center justify-between">
            <span className="font-bold text-white">{f.title}</span>
            <span
              className={`rounded px-2 py-0.5 text-[10px] font-bold ${
                f.bias === 'BULLISH GOLD'
                  ? 'bg-bull/20 text-bull-bright'
                  : f.bias === 'BEARISH GOLD'
                    ? 'bg-bear/20 text-bear-bright'
                    : 'bg-slate-800 text-slate-300'
              }`}
            >
              {f.bias}
            </span>
          </div>
          <div className="font-mono text-gold">{f.value}</div>
          <div className="text-slate-300">{f.evidence}</div>
          <div className="text-slate-400">{f.xauusdImplication}</div>
          <div className="pt-1 border-t border-borderSubtle/60 flex justify-between text-[10px] text-slate-500">
            <span>Source: {f.source}</span>
            <span>{f.isConnectedSource ? 'Connected' : 'Unconnected'}</span>
          </div>
        </div>
      ))}
    </div>
  </div>
  );
};

// ==================== MARKET SESSIONS ====================
export const MarketSessionsWorkspace: React.FC<{ sessions: MarketSessionsState }> = ({
  sessions,
}) => {
  const { dict } = useTranslation();
  return (
  <div className="space-y-4">
    <div className="rounded-xl border border-borderSubtle bg-panel p-4 flex flex-wrap items-center justify-between gap-3">
      <div className="flex items-center gap-2">
        <Clock className="h-5 w-5 text-gold" />
        <div>
          <h2 className="text-sm font-bold text-white">{dict.nav['market-sessions']} — UTC &amp; GMT+7</h2>
          <p className="text-xs font-mono text-slate-400">
            {sessions.currentTimeUtc} | {sessions.currentTimeGmt7} | DST:{' '}
            {sessions.isDstActive ? 'ACTIVE' : 'STANDARD'}
          </p>
        </div>
      </div>
    </div>

    <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
      {sessions.sessions.map((s) => (
        <div key={s.name} className="zodice-card-interactive p-4 text-xs space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-sm font-bold text-white">{s.name} SESSION</span>
            <span
              className={`rounded px-2 py-0.5 text-[10px] font-bold ${
                s.isOpen ? 'bg-bull/20 text-bull-bright' : 'bg-slate-800 text-slate-400'
              }`}
            >
              {s.isOpen ? 'OPEN' : 'CLOSED'}
            </span>
          </div>
          <div className="font-mono text-gold">{s.countdownLabel}</div>
          <div className="text-slate-400">
            UTC: {s.openTimeUtc} – {s.closeTimeUtc}
          </div>
          <div className="text-slate-400">
            GMT+7: {s.openTimeGmt7} – {s.closeTimeGmt7}
          </div>
          <div className="grid grid-cols-2 gap-2 pt-2 border-t border-borderSubtle/60 font-mono">
            <div>
              <div className="text-slate-500">High</div>
              <div className="text-bull-bright font-bold">{s.high?.toFixed(2) ?? '--'}</div>
            </div>
            <div>
              <div className="text-slate-500">Low</div>
              <div className="text-bear-bright font-bold">{s.low?.toFixed(2) ?? '--'}</div>
            </div>
          </div>
        </div>
      ))}
    </div>

    <div className="grid grid-cols-2 gap-3 sm:grid-cols-5 text-xs font-mono">
      {[
        ['Prev Day High (PDH)', sessions.previousDayHigh],
        ['Prev Day Low (PDL)', sessions.previousDayLow],
        ['Daily Open', sessions.dailyOpen],
        ['Weekly High', sessions.weeklyHigh],
        ['Weekly Low', sessions.weeklyLow],
      ].map(([label, val]) => (
        <div key={String(label)} className="rounded-xl border border-borderSubtle bg-panel p-3">
          <div className="text-slate-500 font-sans">{label}</div>
          <div className="mt-1 text-sm font-bold text-white">
            {typeof val === 'number' ? val.toFixed(2) : '--'}
          </div>
        </div>
      ))}
    </div>
  </div>
  );
};
export const ResearchCenterWorkspace: React.FC<{
  items: ResearchItem[];
  onReload: () => void;
}> = ({ items, onReload }) => {
  const { dict } = useTranslation();
  const [form, setForm] = useState({
    category: 'GOLD_MARKET' as ResearchItem['category'],
    title: '',
    verifiedFact: '',
    analyticalInterpretation: '',
    source: '',
  });
  const [formError, setFormError] = useState<string | null>(null);

  const handleAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);
    if (!form.title.trim()) {
      setFormError('Title is required.');
      return;
    }
    try {
      await api.addResearch({ ...form, title: form.title.trim() });
      setForm({
        category: 'GOLD_MARKET',
        title: '',
        verifiedFact: '',
        analyticalInterpretation: '',
        source: '',
      });
      onReload();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Unable to save research note.');
    }
  };

  return (
    <div className="space-y-4">
      <div className="rounded-xl border border-borderSubtle bg-panel p-4 flex items-center gap-2">
        <FileSearch className="h-5 w-5 text-gold" />
        <div>
          <h2 className="text-sm font-bold text-white">{dict.nav['research-center']}</h2>
          <p className="text-xs text-slate-400">
            Verified facts strictly separated from analytical interpretation, with source & timestamp
          </p>
        </div>
      </div>

      {formError && (
        <div className="rounded-xl border border-bear/40 bg-bear/15 px-3 py-2 text-xs text-bear-bright">
          {formError}
        </div>
      )}

      <form
        onSubmit={handleAdd}
        className="grid grid-cols-1 gap-2 rounded-xl border border-borderSubtle bg-panel p-4 sm:grid-cols-2 text-xs"
      >
        <select
          value={form.category}
          onChange={(e) => setForm({ ...form, category: e.target.value as ResearchItem['category'] })}
          className="rounded border border-borderSubtle bg-terminal px-2.5 py-1.5 text-white"
        >
          <option value="ECONOMIC_NEWS">Economic News Research</option>
          <option value="GOLD_MARKET">Gold Market Research</option>
          <option value="USD_RESEARCH">USD Research</option>
          <option value="MACRO_REPORT">Macro Report</option>
          <option value="SETUP_RESEARCH">Trading Setup Research</option>
        </select>
        <input
          value={form.title}
          onChange={(e) => setForm({ ...form, title: e.target.value })}
          placeholder="Title"
          className="rounded border border-borderSubtle bg-terminal px-2.5 py-1.5 text-white"
          required
        />
        <input
          value={form.verifiedFact}
          onChange={(e) => setForm({ ...form, verifiedFact: e.target.value })}
          placeholder="Verified Fact (Data/Quote)"
          className="rounded border border-borderSubtle bg-terminal px-2.5 py-1.5 text-white"
          required
        />
        <input
          value={form.analyticalInterpretation}
          onChange={(e) => setForm({ ...form, analyticalInterpretation: e.target.value })}
          placeholder="Analytical Interpretation"
          className="rounded border border-borderSubtle bg-terminal px-2.5 py-1.5 text-white"
          required
        />
        <input
          value={form.source}
          onChange={(e) => setForm({ ...form, source: e.target.value })}
          placeholder="Source (e.g., Forex Factory, Federal Reserve)"
          className="rounded border border-borderSubtle bg-terminal px-2.5 py-1.5 text-white"
          required
        />
        <button
          type="submit"
          className="rounded bg-gold px-3 py-1.5 font-bold text-obsidian hover:bg-gold-bright"
        >
          Save Research Note
        </button>
      </form>

      <div className="space-y-2">
        {items.map((item) => (
          <div key={item.id} className="rounded-xl border border-borderSubtle bg-panel p-4 text-xs space-y-1.5">
            <div className="flex items-center justify-between">
              <span className="font-bold text-white">{item.title}</span>
              <span className="rounded bg-terminal px-2 py-0.5 font-mono text-[10px] text-gold">
                {item.category}
              </span>
            </div>
            <div className="text-slate-200">
              <strong className="text-bull-bright">Verified Fact:</strong> {item.verifiedFact}
            </div>
            <div className="text-slate-300">
              <strong className="text-yellow-300">Interpretation:</strong>{' '}
              {item.analyticalInterpretation}
            </div>
            <div className="text-[11px] text-slate-500 font-mono">
              Source: {item.source} | Retrieved: {new Date(item.retrievedAt).toLocaleString()}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
};

// ==================== SETTINGS ====================
export const SettingsWorkspace: React.FC<{
  preferences: UserPreferences;
  onSaved: (p: UserPreferences) => void;
}> = ({ preferences, onSaved }) => {
  const { language, setLanguage, dict } = useTranslation();
  const [form, setForm] = useState<UserPreferences>(preferences);
  const [backupMsg, setBackupMsg] = useState<string | null>(null);
  const [savedMsg, setSavedMsg] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  React.useEffect(() => {
    setForm(preferences);
  }, [preferences]);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setSavedMsg(null);
    const finiteOr = (val: number | undefined, fallback: number) =>
      typeof val === 'number' && Number.isFinite(val) ? val : fallback;
    const nextTvTz = resolveTvTimezone(form);
    const pending: UserPreferences = {
      ...form,
      tradingViewXauSymbol: normalizeTvSymbol(form.tradingViewXauSymbol),
      tradingViewTimezone: nextTvTz,
      timezone: legacyTimezoneFromIana(nextTvTz, form.timezone),
      language,
      maxSpreadPoints: Math.max(1, finiteOr(form.maxSpreadPoints, preferences.maxSpreadPoints)),
      minRiskReward: Math.max(0.5, finiteOr(form.minRiskReward, preferences.minRiskReward)),
      accountEquityUsd: Math.max(1, finiteOr(form.accountEquityUsd, preferences.accountEquityUsd ?? 10000)),
      defaultRiskPercent: Math.min(10, Math.max(0.1, finiteOr(form.defaultRiskPercent, preferences.defaultRiskPercent ?? 0.5))),
      maxDailyLossPct: Math.max(0.1, finiteOr(form.maxDailyLossPct, preferences.maxDailyLossPct ?? 1.5)),
      maxWeeklyLossPct: Math.max(0.1, finiteOr(form.maxWeeklyLossPct, preferences.maxWeeklyLossPct ?? 3.0)),
      maxConsecutiveLosses: Math.max(1, Math.floor(finiteOr(form.maxConsecutiveLosses, preferences.maxConsecutiveLosses ?? 2))),
      commissionPerLot: Math.max(0, finiteOr(form.commissionPerLot, preferences.commissionPerLot ?? 7)),
      expectedSlippage: Math.max(0, finiteOr(form.expectedSlippage, preferences.expectedSlippage ?? 0.25)),
    };
    // Save immediately in app state + localStorage so refresh keeps user's choice
    onSaved(pending);
    try {
      const res = await api.saveSettings(pending);
      onSaved(res.preferences ?? pending);
      setSavedMsg(dict.settings.savedNotice);
    } catch {
      setSavedMsg(`${dict.settings.savedNotice} (saved on this device)`);
    } finally {
      setSaving(false);
    }
  };

  const handleAcknowledgeLock = async () => {
    try {
      const res = await api.acknowledgeRiskReview('Confirmed via Settings Risk Controls');
      onSaved(res.preferences);
      setSavedMsg(dict.risk.reviewAcknowledged);
    } catch (err) {
      setSavedMsg(err instanceof Error ? err.message : 'Unable to acknowledge risk review right now.');
    }
  };

  const handleBackup = async () => {
    try {
      const res = await api.createBackup();
      setBackupMsg(`Backup created: ${res.filePath}`);
    } catch (err) {
      setBackupMsg(err instanceof Error ? err.message : 'Unable to create backup right now.');
    }
  };

  return (
    <div className="space-y-4">
      <div className="zodice-card p-4 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Settings className="h-5 w-5 text-cyan-300" />
          <div>
            <h2 className="text-sm font-bold text-white">{dict.settings.title}</h2>
            <p className="text-xs text-slate-400">
              {dict.settings.languageHelp}
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <div className="flex items-center rounded-lg border border-indigo-400/25 bg-[#040714] p-0.5 text-xs">
            <button
              type="button"
              onClick={() => {
                setLanguage('en');
                setForm({ ...form, language: 'en' });
              }}
              className={`rounded px-2.5 py-1 font-bold ${language === 'en' ? 'bg-violet-500 text-white' : 'text-slate-400'}`}
            >
              {dict.common.english}
            </button>
            <button
              type="button"
              onClick={() => {
                setLanguage('km');
                setForm({ ...form, language: 'km' });
              }}
              className={`rounded px-2.5 py-1 font-bold ${language === 'km' ? 'bg-violet-500 text-white' : 'text-slate-400'}`}
            >
              {dict.common.khmer}
            </button>
          </div>
          <button
            type="button"
            onClick={handleBackup}
            className="zodice-btn-ghost px-3 py-1.5 text-xs"
          >
            <Database className="h-3.5 w-3.5 text-cyan-300" /> {dict.settings.backupNow}
          </button>
        </div>
      </div>

      {savedMsg && (
        <div className="rounded-lg border border-bull/40 bg-bull/15 p-3 text-xs font-mono text-bull-bright">
          {savedMsg}
        </div>
      )}

      {backupMsg && (
        <div className="rounded-lg border border-bull/40 bg-bull/15 p-3 text-xs font-mono text-bull-bright">
          {backupMsg}
        </div>
      )}

      <form
        onSubmit={handleSave}
        className="space-y-4 text-xs"
      >
        <div className="zodice-card grid grid-cols-1 gap-4 p-4 sm:grid-cols-2">
          <div className="sm:col-span-2 text-xs font-black tracking-wider text-cyan-300 uppercase">
            Galaxy Appearance &amp; Motion Controls
          </div>
          <div className="flex flex-wrap gap-3 sm:col-span-2">
            {(
              [
                ['galaxyEnabled', 'Galaxy Background'],
                ['starAnimation', 'Star Twinkle & Drift'],
                ['particleAnimation', 'Cosmic Particles'],
                ['nebulaAnimation', 'Nebula Cloud Drift'],
                ['reducedMotion', 'Reduced Motion'],
              ] as const
            ).map(([key, label]) => {
              const g = form.galaxy ?? {
                galaxyEnabled: true,
                starAnimation: true,
                particleAnimation: true,
                nebulaAnimation: true,
                animationIntensity: 'MEDIUM',
                brightness: 1.0,
                glowIntensity: 1.0,
                reducedMotion: false,
                layoutDensity: 'COMFORTABLE',
              };
              const active = Boolean(g[key]);
              return (
                <button
                  type="button"
                  key={key}
                  onClick={() => setForm({ ...form, galaxy: { ...g, [key]: !active } })}
                  className={`rounded-xl border px-3 py-1.5 font-semibold transition ${
                    active
                      ? 'border-cyan-400/50 bg-cyan-500/15 text-cyan-200'
                      : 'border-indigo-400/20 bg-terminal text-slate-400'
                  }`}
                >
                  {label}: {active ? 'ON' : 'OFF'}
                </button>
              );
            })}
          </div>
          <div>
            <label className="block text-slate-400 mb-1">Animation Intensity</label>
            <select
              value={form.galaxy?.animationIntensity ?? 'MEDIUM'}
              onChange={(e) =>
                setForm({
                  ...form,
                  galaxy: {
                    ...(form.galaxy ?? {
                      galaxyEnabled: true,
                      starAnimation: true,
                      particleAnimation: true,
                      nebulaAnimation: true,
                      animationIntensity: 'MEDIUM',
                      brightness: 1.0,
                      glowIntensity: 1.0,
                      reducedMotion: false,
                      layoutDensity: 'COMFORTABLE',
                    }),
                    animationIntensity: e.target.value as 'LOW' | 'MEDIUM' | 'HIGH',
                  },
                })
              }
              className="zodice-input w-full"
            >
              <option value="LOW">LOW (Power Saver)</option>
              <option value="MEDIUM">MEDIUM (Balanced 60fps)</option>
              <option value="HIGH">HIGH (Rich Starfield)</option>
            </select>
          </div>
          <div>
            <label className="block text-slate-400 mb-1">Layout Density</label>
            <select
              value={form.galaxy?.layoutDensity ?? 'COMFORTABLE'}
              onChange={(e) =>
                setForm({
                  ...form,
                  galaxy: {
                    ...(form.galaxy ?? {
                      galaxyEnabled: true,
                      starAnimation: true,
                      particleAnimation: true,
                      nebulaAnimation: true,
                      animationIntensity: 'MEDIUM',
                      brightness: 1.0,
                      glowIntensity: 1.0,
                      reducedMotion: false,
                      layoutDensity: 'COMFORTABLE',
                    }),
                    layoutDensity: e.target.value as 'COMFORTABLE' | 'COMPACT',
                  },
                })
              }
              className="zodice-input w-full"
            >
              <option value="COMFORTABLE">Comfortable Command Center</option>
              <option value="COMPACT">Compact Terminal</option>
            </select>
          </div>
          <div>
            <label className="block text-slate-400 mb-1">
              Background Brightness ({Math.round((form.galaxy?.brightness ?? 1) * 100)}%)
            </label>
            <input
              type="range"
              min="0.4"
              max="1.4"
              step="0.1"
              value={form.galaxy?.brightness ?? 1.0}
              onChange={(e) =>
                setForm({
                  ...form,
                  galaxy: {
                    ...(form.galaxy ?? {
                      galaxyEnabled: true,
                      starAnimation: true,
                      particleAnimation: true,
                      nebulaAnimation: true,
                      animationIntensity: 'MEDIUM',
                      brightness: 1.0,
                      glowIntensity: 1.0,
                      reducedMotion: false,
                      layoutDensity: 'COMFORTABLE',
                    }),
                    brightness: Number(e.target.value),
                  },
                })
              }
              className="w-full accent-cyan-400"
            />
          </div>
          <div>
            <label className="block text-slate-400 mb-1">
              UI Glow Intensity ({Math.round((form.galaxy?.glowIntensity ?? 1) * 100)}%)
            </label>
            <input
              type="range"
              min="0"
              max="1.5"
              step="0.1"
              value={form.galaxy?.glowIntensity ?? 1.0}
              onChange={(e) =>
                setForm({
                  ...form,
                  galaxy: {
                    ...(form.galaxy ?? {
                      galaxyEnabled: true,
                      starAnimation: true,
                      particleAnimation: true,
                      nebulaAnimation: true,
                      animationIntensity: 'MEDIUM',
                      brightness: 1.0,
                      glowIntensity: 1.0,
                      reducedMotion: false,
                      layoutDensity: 'COMFORTABLE',
                    }),
                    glowIntensity: Number(e.target.value),
                  },
                })
              }
              className="w-full accent-violet-400"
            />
          </div>
        </div>

        <div className="zodice-card grid grid-cols-1 gap-4 p-4 sm:grid-cols-2">
          <div className="sm:col-span-2 text-xs font-black tracking-wider text-gold uppercase">
            TradingView Symbols, Risk &amp; Local LLM
          </div>
        <div>
          <label className="block text-slate-400 mb-1">TradingView Broker Feed (XAUUSD)</label>
          <select
            value={
              BROKER_FEED_PRESETS.some((p) => p.symbol === normalizeTvSymbol(form.tradingViewXauSymbol))
                ? normalizeTvSymbol(form.tradingViewXauSymbol)
                : 'CUSTOM'
            }
            onChange={(e) => {
              if (e.target.value !== 'CUSTOM') {
                setForm({ ...form, tradingViewXauSymbol: e.target.value });
              }
            }}
            className="w-full rounded border border-borderSubtle bg-terminal px-3 py-2 text-white mb-2"
          >
            {BROKER_FEED_PRESETS.map((p) => (
              <option key={p.symbol} value={p.symbol}>
                {p.label}
              </option>
            ))}
            <option value="CUSTOM">Custom Broker Symbol</option>
          </select>
          <input
            value={form.tradingViewXauSymbol || DEFAULT_TV_SYMBOL}
            onChange={(e) => setForm({ ...form, tradingViewXauSymbol: e.target.value.toUpperCase() })}
            placeholder="OANDA:XAUUSD"
            className="w-full rounded border border-borderSubtle bg-terminal px-3 py-2 text-white font-mono"
          />
          <p className="mt-1 text-[10px] text-slate-400">
            Match the exact broker shown on your TradingView chart (e.g. OANDA:XAUUSD or FX:XAUUSD for FXCM). Switching brokers clears stale cached candles automatically.
          </p>
        </div>
        <div>
          <label className="block text-slate-400 mb-1">Signal Frequency Mode (Daily Target)</label>
          <select
            value={form.signalFrequencyMode || 'ACTIVE_SCANNING'}
            onChange={(e) =>
              setForm({
                ...form,
                signalFrequencyMode: e.target.value as 'CONSERVATIVE' | 'BALANCED' | 'ACTIVE_SCANNING',
              })
            }
            className="w-full rounded border border-borderSubtle bg-terminal px-3 py-2 text-white"
          >
            <option value="ACTIVE_SCANNING">ACTIVE SCANNING — Default (Target 3+ Valid Signals/Day)</option>
            <option value="BALANCED">BALANCED (OB or FVG/iFVG + 5M Trigger)</option>
            <option value="CONSERVATIVE">CONSERVATIVE (Strict OB + CHoCH + FVG Triple Confluence)</option>
          </select>
        </div>
        <div>
          <label className="block text-slate-400 mb-1">TradingView Timezone / UTC Offset</label>
          <select
            value={resolveTvTimezone(form)}
            onChange={(e) => {
              const nextIana = e.target.value;
              setForm({
                ...form,
                tradingViewTimezone: nextIana,
                timezone: legacyTimezoneFromIana(nextIana, form.timezone),
              });
            }}
            className="w-full rounded border border-borderSubtle bg-terminal px-3 py-2 text-white"
          >
            {TV_TIMEZONE_PRESETS.map((tz) => (
              <option key={tz.id} value={tz.id}>
                {tz.label}
              </option>
            ))}
          </select>
          <p className="mt-1 text-[10px] text-slate-400">
            Synchronizes both ZODICE VIEW and TradingView Live candlestick timestamps with the same UTC offset.
          </p>
        </div>
        <div>
          <label className="block text-slate-400 mb-1">Max Allowed Spread (Points)</label>
          <input
            type="number"
            value={form.maxSpreadPoints}
            onChange={(e) => setForm({ ...form, maxSpreadPoints: Number(e.target.value) })}
            className="w-full rounded border border-borderSubtle bg-terminal px-3 py-2 text-white font-mono"
          />
        </div>
        <div>
          <label className="block text-slate-400 mb-1">{dict.risk.minRiskReward}</label>
          <input
            type="number"
            step="0.1"
            value={form.minRiskReward}
            onChange={(e) => setForm({ ...form, minRiskReward: Number(e.target.value) })}
            className="w-full rounded border border-borderSubtle bg-terminal px-3 py-2 text-white font-mono"
          />
        </div>
        <div>
          <label className="block text-slate-400 mb-1">{dict.risk.accountBalance}</label>
          <input
            type="number"
            step="100"
            value={form.accountEquityUsd ?? 10000}
            onChange={(e) => setForm({ ...form, accountEquityUsd: Number(e.target.value) })}
            className="w-full rounded border border-borderSubtle bg-terminal px-3 py-2 text-white font-mono"
          />
        </div>
        <div>
          <label className="block text-slate-400 mb-1">{dict.risk.riskPerTrade}</label>
          <input
            type="number"
            step="0.05"
            min="0.25"
            max="1"
            value={form.defaultRiskPercent ?? 0.5}
            onChange={(e) => setForm({ ...form, defaultRiskPercent: Number(e.target.value) })}
            className="w-full rounded border border-borderSubtle bg-terminal px-3 py-2 text-white font-mono"
          />
        </div>
        <div>
          <label className="block text-slate-400 mb-1">{dict.risk.maxDailyLoss}</label>
          <input
            type="number"
            step="0.1"
            value={form.maxDailyLossPct ?? 1.5}
            onChange={(e) => setForm({ ...form, maxDailyLossPct: Number(e.target.value) })}
            className="w-full rounded border border-borderSubtle bg-terminal px-3 py-2 text-white font-mono"
          />
        </div>
        <div>
          <label className="block text-slate-400 mb-1">{dict.risk.maxWeeklyLoss}</label>
          <input
            type="number"
            step="0.1"
            value={form.maxWeeklyLossPct ?? 3.0}
            onChange={(e) => setForm({ ...form, maxWeeklyLossPct: Number(e.target.value) })}
            className="w-full rounded border border-borderSubtle bg-terminal px-3 py-2 text-white font-mono"
          />
        </div>
        <div>
          <label className="block text-slate-400 mb-1">{dict.risk.maxConsecutiveLosses}</label>
          <input
            type="number"
            min="1"
            max="5"
            value={form.maxConsecutiveLosses ?? 2}
            onChange={(e) => setForm({ ...form, maxConsecutiveLosses: Number(e.target.value) })}
            className="w-full rounded border border-borderSubtle bg-terminal px-3 py-2 text-white font-mono"
          />
        </div>
        <div>
          <label className="block text-slate-400 mb-1">{dict.risk.commissionPerLot}</label>
          <input
            type="number"
            step="0.5"
            value={form.commissionPerLot ?? 7}
            onChange={(e) => setForm({ ...form, commissionPerLot: Number(e.target.value) })}
            className="w-full rounded border border-borderSubtle bg-terminal px-3 py-2 text-white font-mono"
          />
        </div>
        <div>
          <label className="block text-slate-400 mb-1">{dict.risk.expectedSlippage}</label>
          <input
            type="number"
            step="0.05"
            value={form.expectedSlippage ?? 0.25}
            onChange={(e) => setForm({ ...form, expectedSlippage: Number(e.target.value) })}
            className="w-full rounded border border-borderSubtle bg-terminal px-3 py-2 text-white font-mono"
          />
        </div>
        <div>
          <label className="block text-slate-400 mb-1">Optional Local LLM URL (e.g. Ollama)</label>
          <input
            value={form.localLlmUrl}
            onChange={(e) => setForm({ ...form, localLlmUrl: e.target.value })}
            placeholder="http://127.0.0.1:11434"
            className="w-full rounded border border-borderSubtle bg-terminal px-3 py-2 text-white font-mono"
          />
        </div>
        <div>
          <label className="block text-slate-400 mb-1">Optional Local LLM Model</label>
          <input
            value={form.localLlmModel}
            onChange={(e) => setForm({ ...form, localLlmModel: e.target.value })}
            placeholder="llama3.1"
            className="w-full rounded border border-borderSubtle bg-terminal px-3 py-2 text-white font-mono"
          />
        </div>
        <div className="sm:col-span-2 flex flex-wrap items-center justify-between gap-2">
          <button
            type="button"
            onClick={handleAcknowledgeLock}
            className="zodice-btn-ghost px-4 py-2 text-xs text-cyan-200"
          >
            {dict.risk.acknowledgeReview}
          </button>
          <button
            type="submit"
            disabled={saving}
            className="zodice-btn-cosmic px-5 py-2 text-xs"
          >
            {saving ? dict.common.saving : dict.settings.saveSettings}
          </button>
        </div>
        </div>
      </form>
    </div>
  );
};
