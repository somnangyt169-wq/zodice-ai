import React, { useState } from 'react';
import { Camera, Eye, EyeOff, Layers, Maximize2, Minimize2 } from 'lucide-react';
import type {
  Candle,
  ScreenshotAnalysisResult,
  SystemOverviewPayload,
  Timeframe,
  UserPreferences,
} from '../../../shared/types';
import { api } from '../../services/api';
import { CandlestickChart, type ChartOverlaysState } from '../CandlestickChart';
import { TradingViewChart } from '../TradingViewChart';
import { ZodiceSignalCard } from '../ZodiceSignalCard';
import {
  BROKER_FEED_PRESETS,
  DEFAULT_TV_SYMBOL,
  DEFAULT_TV_TIMEZONE,
  TV_TIMEZONE_PRESETS,
  getTimezoneOffsetLabel,
  legacyTimezoneFromIana,
  normalizeTvSymbol,
  resolveBrokerLabel,
  resolveTvTimezone,
} from '../../../shared/tradingViewConfig';

interface Props {
  overview: SystemOverviewPayload;
  candlesByTf: Record<Timeframe, Candle[]>;
  deskMode?: boolean;
  timezone?: string;
  preferences?: UserPreferences;
  onPreferencesUpdated?: (prefs: UserPreferences) => void;
}

const STORAGE_CHART_OVERLAYS_KEY = 'zodice_chart_overlays_v1';
const STORAGE_ADVANCED_OVERLAYS_KEY = 'zodice_chart_show_advanced_overlays_v1';

const DEFAULT_OVERLAYS: ChartOverlaysState = {
  ema20: true,
  ema50: true,
  ema100: false,
  ema200: true,
  bollinger: false,
  vwap: false,
  orderBlocks: true,
  fvg: true,
  liquidity: true,
  srZones: true,
  structureLabels: true,
  swings: true,
  tradePlan: true,
  sessionLevels: true,
};

function loadStoredOverlays(): ChartOverlaysState {
  if (typeof window === 'undefined') return DEFAULT_OVERLAYS;
  try {
    const raw = window.localStorage.getItem(STORAGE_CHART_OVERLAYS_KEY);
    if (!raw) return DEFAULT_OVERLAYS;
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return DEFAULT_OVERLAYS;
    const merged: ChartOverlaysState = { ...DEFAULT_OVERLAYS };
    for (const key of Object.keys(DEFAULT_OVERLAYS) as (keyof ChartOverlaysState)[]) {
      if (typeof parsed[key] === 'boolean') {
        merged[key] = parsed[key];
      }
    }
    return merged;
  } catch {
    return DEFAULT_OVERLAYS;
  }
}

function loadStoredShowAdvancedOverlays(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    const raw = window.localStorage.getItem(STORAGE_ADVANCED_OVERLAYS_KEY);
    return raw === 'true';
  } catch {
    return false;
  }
}

function saveToStorage(key: string, value: string): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // ignore storage quota errors
  }
}

export const ChartAnalyzerWorkspace: React.FC<Props> = ({
  overview,
  candlesByTf,
  deskMode = false,
  timezone = DEFAULT_TV_TIMEZONE,
  preferences,
  onPreferencesUpdated,
}) => {
  const [tf, setTf] = useState<Timeframe>('M15');
  const [expanded, setExpanded] = useState(false);
  const [showAdvancedOverlays, setShowAdvancedOverlays] = useState<boolean>(
    loadStoredShowAdvancedOverlays
  );
  const [chartMode, setChartMode] = useState<'ZODICE_VIEW' | 'TRADINGVIEW'>(
    'ZODICE_VIEW'
  );
  const [overlays, setOverlays] = useState<ChartOverlaysState>(loadStoredOverlays);
  const [screenshotRes, setScreenshotRes] = useState<ScreenshotAnalysisResult | null>(null);
  const [syncingFeed, setSyncingFeed] = useState(false);

  const activeTvSymbol = normalizeTvSymbol(
    preferences?.tradingViewXauSymbol || overview.tvStatus.tvSymbol || DEFAULT_TV_SYMBOL
  );
  const activeTvTimezone = resolveTvTimezone(
    preferences || {
      tradingViewTimezone: overview.tvStatus.tvTimezone || timezone,
    }
  );
  const activeDigits = overview.symbolSpec?.digits ?? 2;

  const handleSyncFeedChange = async (nextSymbol: string, nextTimezone: string) => {
    const cleanSymbol = normalizeTvSymbol(nextSymbol);
    const cleanTz = nextTimezone || DEFAULT_TV_TIMEZONE;
    const legacyTz = legacyTimezoneFromIana(cleanTz, preferences?.timezone || 'GMT+7');
    setSyncingFeed(true);
    try {
      const saved = await api.saveSettings({
        tradingViewXauSymbol: cleanSymbol,
        tradingViewTimezone: cleanTz,
        timezone: legacyTz,
      });
      if (saved?.preferences && onPreferencesUpdated) {
        onPreferencesUpdated(saved.preferences);
      } else if (preferences && onPreferencesUpdated) {
        onPreferencesUpdated({
          ...preferences,
          tradingViewXauSymbol: cleanSymbol,
          tradingViewTimezone: cleanTz,
          timezone: legacyTz,
        });
      }
    } catch (err) {
      console.warn('Feed/timezone sync failed:', err instanceof Error ? err.message : err);
    } finally {
      setSyncingFeed(false);
    }
  };

  const toggleOverlay = (key: keyof ChartOverlaysState) => {
    setOverlays((prev) => {
      const next = { ...prev, [key]: !prev[key] };
      saveToStorage(STORAGE_CHART_OVERLAYS_KEY, JSON.stringify(next));
      return next;
    });
  };

  const toggleAdvancedOverlays = () => {
    setShowAdvancedOverlays((prev) => {
      const next = !prev;
      saveToStorage(STORAGE_ADVANCED_OVERLAYS_KEY, String(next));
      return next;
    });
  };

  const handleScreenshotUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = async () => {
      try {
        const base64 = String(reader.result || '');
        const res = await api.analyzeScreenshot(base64, file.name);
        setScreenshotRes(res);
      } catch (err) {
        console.warn('Screenshot analysis failed:', err instanceof Error ? err.message : err);
      }
    };
    reader.readAsDataURL(file);
  };

  const activeAnalysis = overview.analysis[tf];
  const activeIndicators = overview.indicators[tf];

  return (
    <div className="space-y-4">
      {!deskMode && (
        <ZodiceSignalCard
          overview={overview}
          selectedTf={tf}
          onSelectTf={setTf}
          onAnalyzeNow={() => {
            void api.analyzeNow().catch((err) => {
              console.warn('Live analysis failed:', err instanceof Error ? err.message : err);
            });
          }}
        />
      )}

      {/* Mobile-First Fluid Chart Toolbar */}
      <div className="zodice-glass flex flex-col gap-2.5 p-3 sm:p-3.5">
        <div className="flex flex-col gap-2 lg:flex-row lg:items-center lg:justify-between">
          <div className="flex items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2 min-w-0">
              <span className="text-xs font-bold text-cyan-200 truncate">
                {deskMode ? 'ZODICE Desk Chart — XAUUSD' : 'ZODICE Chart Analyzer — XAUUSD'}
              </span>
              {onPreferencesUpdated ? (
                <div className="flex flex-wrap items-center gap-1.5">
                  <select
                    aria-label="TradingView Broker Data Feed"
                    disabled={syncingFeed}
                    value={activeTvSymbol}
                    onChange={(e) => void handleSyncFeedChange(e.target.value, activeTvTimezone)}
                    className="rounded-md border border-cyan-400/25 bg-[#070d1c]/90 px-2 py-0.5 text-[10px] font-mono font-semibold text-cyan-200 focus:border-cyan-300 focus:outline-none disabled:opacity-60"
                  >
                    {!BROKER_FEED_PRESETS.some((p) => p.symbol === activeTvSymbol) && (
                      <option value={activeTvSymbol}>
                        {resolveBrokerLabel(activeTvSymbol)} ({activeTvSymbol})
                      </option>
                    )}
                    {BROKER_FEED_PRESETS.map((preset) => (
                      <option key={preset.symbol} value={preset.symbol}>
                        {preset.label}
                      </option>
                    ))}
                  </select>
                  <select
                    aria-label="TradingView Timezone UTC Offset"
                    disabled={syncingFeed}
                    value={activeTvTimezone}
                    onChange={(e) => void handleSyncFeedChange(activeTvSymbol, e.target.value)}
                    className="rounded-md border border-cyan-400/25 bg-[#070d1c]/90 px-2 py-0.5 text-[10px] font-mono font-semibold text-cyan-200 focus:border-cyan-300 focus:outline-none disabled:opacity-60"
                  >
                    {!TV_TIMEZONE_PRESETS.some((p) => p.id === activeTvTimezone) && (
                      <option value={activeTvTimezone}>
                        {getTimezoneOffsetLabel(activeTvTimezone)} — {activeTvTimezone}
                      </option>
                    )}
                    {TV_TIMEZONE_PRESETS.map((tz) => (
                      <option key={tz.id} value={tz.id}>
                        {tz.label}
                      </option>
                    ))}
                  </select>
                </div>
              ) : (
                <span className="hidden sm:inline-flex items-center rounded-md border border-cyan-400/25 bg-cyan-500/10 px-2 py-0.5 text-[10px] font-mono font-semibold text-cyan-200 whitespace-nowrap">
                  {resolveBrokerLabel(activeTvSymbol)} · {activeTvSymbol} · {getTimezoneOffsetLabel(activeTvTimezone)}
                </span>
              )}
            </div>
            <button
              type="button"
              onClick={() => setExpanded((v) => !v)}
              title={expanded ? 'Exit Expanded Chart' : 'Expand Chart View'}
              className="zodice-btn-ghost min-h-[48px] lg:min-h-[34px] px-3 text-xs text-cyan-300"
            >
              {expanded ? <Minimize2 className="h-4 w-4 lg:h-3.5 lg:w-3.5" /> : <Maximize2 className="h-4 w-4 lg:h-3.5 lg:w-3.5" />}
              <span>{expanded ? 'Minimize' : 'Expand'}</span>
            </button>
          </div>

          <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
            <div className="zodice-scroll-strip">
              {(['H4', 'H1', 'M30', 'M15', 'M5'] as Timeframe[]).map((t) => (
                <button
                  key={t}
                  type="button"
                  onClick={() => setTf(t)}
                  className={`zodice-btn min-h-[48px] min-w-[48px] lg:min-h-[34px] lg:min-w-[42px] rounded-xl px-3 text-xs font-semibold ${
                    tf === t
                      ? 'bg-cyan-400/25 text-cyan-100 border border-cyan-300/40'
                      : 'bg-white/[0.04] text-slate-400 border border-white/[0.06] hover:text-white'
                  }`}
                >
                  {t}
                </button>
              ))}
            </div>

            <div className="zodice-scroll-strip sm:border-l sm:border-white/[0.1] sm:pl-2">
              <button
                type="button"
                onClick={() => setChartMode('ZODICE_VIEW')}
                className={`zodice-btn min-h-[48px] lg:min-h-[34px] rounded-xl px-3 text-xs font-bold ${
                  chartMode === 'ZODICE_VIEW'
                    ? 'bg-cyan-400/20 text-cyan-100 border border-cyan-300/40'
                    : 'bg-white/[0.04] text-slate-400 border border-white/[0.06] hover:text-white'
                }`}
              >
                ZODICE VIEW
              </button>
              <button
                type="button"
                onClick={() => setChartMode('TRADINGVIEW')}
                className={`zodice-btn min-h-[48px] lg:min-h-[34px] rounded-xl px-3 text-xs font-bold ${
                  chartMode === 'TRADINGVIEW'
                    ? 'bg-cyan-400/20 text-cyan-100 border border-cyan-300/40'
                    : 'bg-white/[0.04] text-slate-400 border border-white/[0.06] hover:text-white'
                }`}
              >
                TradingView Live
              </button>
            </div>
          </div>
        </div>

        <div className="zodice-scroll-strip pt-1 border-t border-white/[0.07]">
          {(
            [
              ['orderBlocks', 'OBs'],
              ['fvg', 'FVG / IFVG'],
              ['liquidity', 'Liquidity'],
              ['structureLabels', 'BOS/CHoCH'],
              ['swings', 'Swing H/L'],
              ['tradePlan', 'Trade Plan'],
            ] as [keyof ChartOverlaysState, string][]
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              onClick={() => toggleOverlay(key)}
              className={`zodice-btn min-h-[48px] lg:min-h-[32px] rounded-lg px-3 text-[11px] font-semibold border ${
                overlays[key]
                  ? 'border-cyan-300/45 bg-cyan-400/15 text-cyan-100'
                  : 'border-white/[0.08] bg-white/[0.03] text-slate-400'
              }`}
            >
              {overlays[key] ? <Eye className="h-3.5 w-3.5" /> : <EyeOff className="h-3.5 w-3.5" />}
              {label}
            </button>
          ))}
          <button
            type="button"
            onClick={toggleAdvancedOverlays}
            className="zodice-btn min-h-[48px] lg:min-h-[32px] rounded-lg border border-white/[0.1] bg-white/[0.04] px-3 text-[11px] font-semibold text-slate-200 hover:text-white"
          >
            <Layers className="h-3.5 w-3.5" />
            {showAdvancedOverlays ? 'Hide Advanced' : 'Advanced'}
          </button>
          {showAdvancedOverlays &&
            (
              [
                ['srZones', 'S/R'],
                ['sessionLevels', 'Sessions'],
                ['ema20', 'EMA20'],
                ['ema50', 'EMA50'],
                ['ema200', 'EMA200'],
                ['bollinger', 'BB'],
                ['vwap', 'VWAP'],
              ] as [keyof ChartOverlaysState, string][]
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => toggleOverlay(key)}
                className={`zodice-btn min-h-[48px] lg:min-h-[32px] rounded-lg px-3 text-[11px] font-semibold border ${
                  overlays[key]
                    ? 'border-cyan-300/45 bg-cyan-400/15 text-cyan-100'
                    : 'border-white/[0.08] bg-white/[0.03] text-slate-400'
                }`}
              >
                {overlays[key] ? <Eye className="h-3.5 w-3.5" /> : <EyeOff className="h-3.5 w-3.5" />}
                {label}
              </button>
            ))}
        </div>
      </div>

      {/* Main Fluid Chart Container */}
      <div
        className={
          expanded
            ? 'fixed inset-2 sm:inset-4 z-50 zodice-glass p-3 sm:p-4 overflow-auto zodice-safe-top zodice-safe-bottom'
            : 'relative zodice-glass p-2.5 sm:p-3.5 w-full min-w-0'
        }
      >
        {chartMode === 'TRADINGVIEW' ? (
          <TradingViewChart
            timeframe={tf}
            symbol={activeTvSymbol}
            timezone={activeTvTimezone}
            height={expanded ? 640 : deskMode ? 500 : 460}
          />
        ) : (
          <CandlestickChart
            candles={candlesByTf[tf] || []}
            timeframe={tf}
            indicators={activeIndicators}
            analysis={activeAnalysis}
            signal={overview.latestSignal}
            sessions={overview.sessions}
            overlays={overlays}
            timezone={activeTvTimezone}
            tvSymbol={activeTvSymbol}
            digits={activeDigits}
            height={expanded ? 640 : deskMode ? 500 : 460}
          />
        )}
      </div>

      {/* Structural Breakdown + Optional Screenshot Analysis */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        <div className="rounded-xl border border-borderSubtle bg-panel p-4 lg:col-span-2">
          <div className="flex items-center gap-2 text-xs font-bold text-slate-200">
            <Layers className="h-4 w-4 text-gold" />
            {tf} Smart Money Concepts & Structure
          </div>
          {activeAnalysis ? (
            <div className="mt-3 space-y-3 text-xs">
              <div className="rounded-lg bg-terminal p-2.5 font-mono text-slate-300 border border-borderSubtle/60">
                {activeAnalysis.summary}
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-terminal p-2.5 border border-borderSubtle/60 text-[11px] font-mono">
                <span className="text-slate-400 font-semibold">Swing Structure (HH / HL / LH / LL):</span>
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="rounded bg-bull/15 px-2 py-0.5 text-bull-bright">
                    HH: {activeAnalysis.swings.filter((s) => s.type === 'HH').length}
                  </span>
                  <span className="rounded bg-bull/15 px-2 py-0.5 text-bull-bright">
                    HL: {activeAnalysis.swings.filter((s) => s.type === 'HL').length}
                  </span>
                  <span className="rounded bg-bear/15 px-2 py-0.5 text-bear-bright">
                    LH: {activeAnalysis.swings.filter((s) => s.type === 'LH').length}
                  </span>
                  <span className="rounded bg-bear/15 px-2 py-0.5 text-bear-bright">
                    LL: {activeAnalysis.swings.filter((s) => s.type === 'LL').length}
                  </span>
                  <span className="text-slate-400">
                    Latest: {activeAnalysis.swings.slice(-5).map((s) => s.type).join(' → ') || 'None'}
                  </span>
                </div>
              </div>
              <div className="zodice-fluid-kpi">
                <div className="rounded bg-terminal p-2 border border-borderSubtle/60">
                  <div className="text-slate-500">Order Blocks</div>
                  <div className="font-bold text-white">{activeAnalysis.orderBlocks.length}</div>
                </div>
                <div className="rounded bg-terminal p-2 border border-borderSubtle/60">
                  <div className="text-slate-500">Open FVGs</div>
                  <div className="font-bold text-white">{activeAnalysis.fvgs.length}</div>
                </div>
                <div className="rounded bg-terminal p-2 border border-borderSubtle/60">
                  <div className="text-slate-500">Liquidity Levels</div>
                  <div className="font-bold text-white">
                    {activeAnalysis.liquidityLevels.length}
                  </div>
                </div>
                <div className="rounded bg-terminal p-2 border border-borderSubtle/60">
                  <div className="text-slate-500">Patterns</div>
                  <div className="font-bold text-white">
                    {activeAnalysis.patterns.map((p) => p.name).join(', ') || 'None'}
                  </div>
                </div>
                <div className="rounded bg-terminal p-2 border border-borderSubtle/60">
                  <div className="text-slate-500">EMA Alignment</div>
                  <div className="font-bold text-gold">{activeIndicators?.emaAlignment ?? 'N/A'}</div>
                </div>
                <div className="rounded bg-terminal p-2 border border-borderSubtle/60">
                  <div className="text-slate-500">RSI(14) / ADX(14)</div>
                  <div className="font-bold text-white font-mono">
                    {activeIndicators?.rsi14?.toFixed(1) ?? '--'} / {activeIndicators?.adx?.adx ?? '--'}
                  </div>
                </div>
                <div className="rounded bg-terminal p-2 border border-borderSubtle/60">
                  <div className="text-slate-500">MACD Hist / ATR</div>
                  <div className="font-bold text-white font-mono">
                    {activeIndicators?.macd?.histogram?.toFixed(2) ?? '--'} / {activeIndicators?.atr?.toFixed(2) ?? '--'}
                  </div>
                </div>
                <div className="rounded bg-terminal p-2 border border-borderSubtle/60">
                  <div className="text-slate-500">Signal Win Rate</div>
                  <div className="font-bold text-bull-bright font-mono">
                    {overview.signalPerformance.winRate}% ({overview.signalPerformance.resolvedSignals})
                  </div>
                </div>
              </div>
            </div>
          ) : (
            <div className="mt-3 text-xs text-slate-400">
              No {tf} analysis available until TradingView candles are loaded.
            </div>
          )}
        </div>

        {/* Optional Chart Screenshot Analyzer */}
        <div className="rounded-xl border border-borderSubtle bg-panel p-4">
          <div className="flex items-center justify-between">
            <span className="flex items-center gap-1.5 text-xs font-bold text-slate-200">
              <Camera className="h-4 w-4 text-gold" /> Chart Screenshot Reader
            </span>
          </div>
          <p className="mt-1 text-[11px] text-slate-400">
            Optional visual inspection. Clearly separated from verified TradingView prices.
          </p>
          <label className="mt-3 flex cursor-pointer items-center justify-center rounded-lg border border-dashed border-borderSubtle bg-terminal px-3 py-3 text-xs font-semibold text-slate-300 hover:border-gold">
            Upload Chart Screenshot (PNG/JPG)
            <input
              type="file"
              accept="image/png,image/jpeg"
              onChange={handleScreenshotUpload}
              className="hidden"
            />
          </label>
          {screenshotRes && (
            <div className="mt-3 space-y-1.5 rounded-lg bg-terminal p-2.5 text-[11px] border border-borderSubtle">
              <div className="font-bold text-yellow-300">{screenshotRes.disclaimer}</div>
              <div>Symbol: {screenshotRes.detectedSymbol || 'Not detected'}</div>
              <div>Timeframe: {screenshotRes.detectedTimeframe || 'Not detected'}</div>
              <div>
                Dimensions: {screenshotRes.imageDimensions.width}x
                {screenshotRes.imageDimensions.height}px
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
