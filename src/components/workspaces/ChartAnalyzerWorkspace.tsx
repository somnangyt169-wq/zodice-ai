import React, { useState } from 'react';
import { Camera, Eye, EyeOff, Layers, Maximize2, Minimize2 } from 'lucide-react';
import type {
  Candle,
  ScreenshotAnalysisResult,
  SystemOverviewPayload,
  Timeframe,
} from '../../../shared/types';
import { api } from '../../services/api';
import { CandlestickChart, type ChartOverlaysState } from '../CandlestickChart';
import { TradingViewChart } from '../TradingViewChart';
import { ZodiceSignalCard } from '../ZodiceSignalCard';

interface Props {
  overview: SystemOverviewPayload;
  candlesByTf: Record<Timeframe, Candle[]>;
  deskMode?: boolean;
}

export const ChartAnalyzerWorkspace: React.FC<Props> = ({
  overview,
  candlesByTf,
  deskMode = false,
}) => {
  const [tf, setTf] = useState<Timeframe>('M15');
  const [expanded, setExpanded] = useState(false);
  const [showAdvancedOverlays, setShowAdvancedOverlays] = useState(false);
  const [chartMode, setChartMode] = useState<'ZODICE_SMC' | 'TRADINGVIEW'>(
    'ZODICE_SMC'
  );
  const [overlays, setOverlays] = useState<ChartOverlaysState>({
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
  });
  const [screenshotRes, setScreenshotRes] = useState<ScreenshotAnalysisResult | null>(null);

  const toggleOverlay = (key: keyof ChartOverlaysState) => {
    setOverlays((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  const handleScreenshotUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = async () => {
      const base64 = String(reader.result || '');
      const res = await api.analyzeScreenshot(base64, file.name);
      setScreenshotRes(res);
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
          onAnalyzeNow={() => void api.analyzeNow()}
        />
      )}

      {/* Toolbar */}
      <div className="zodice-card flex flex-wrap items-center justify-between gap-3 p-3.5">
        <div className="flex items-center gap-2">
          <span className="text-xs font-bold text-gold">
            {deskMode ? 'ZODICE DESK CHART — XAUUSD' : 'ZODICE CHART ANALYZER — XAUUSD'}
          </span>
          <div className="ml-2 flex gap-1">
            {(['H4', 'H1', 'M30', 'M15', 'M5'] as Timeframe[]).map((t) => (
              <button
                key={t}
                onClick={() => setTf(t)}
                className={`rounded-lg px-3 py-1 text-xs font-semibold transition-colors ${
                  tf === t
                    ? 'bg-cyan-400/25 text-cyan-100 border border-cyan-300/40'
                    : 'bg-white/[0.04] text-slate-400 border border-white/[0.06] hover:text-white'
                }`}
              >
                {t}
              </button>
            ))}
          </div>
          <div className="ml-2 flex gap-1 border-l border-borderSubtle pl-2">
            <button
              onClick={() => setChartMode('ZODICE_SMC')}
              className={`rounded-lg px-2.5 py-1 text-xs font-bold transition ${
                chartMode === 'ZODICE_SMC'
                  ? 'bg-gold/20 text-gold-bright border border-gold/40'
                  : 'bg-terminal text-slate-400 hover:text-white'
              }`}
            >
              ZODICE SMC
            </button>
            <button
              onClick={() => setChartMode('TRADINGVIEW')}
              className={`rounded-lg px-2.5 py-1 text-xs font-bold transition ${
                chartMode === 'TRADINGVIEW'
                  ? 'bg-gold/20 text-gold-bright border border-gold/40'
                  : 'bg-terminal text-slate-400 hover:text-white'
              }`}
            >
              TradingView Live
            </button>
            <button
              onClick={() => setExpanded((v) => !v)}
              title={expanded ? 'Exit Expanded Chart' : 'Expand Chart View'}
              className="ml-1 inline-flex items-center gap-1 rounded-lg border border-indigo-400/25 bg-terminal px-2.5 py-1 text-xs font-semibold text-cyan-300 hover:border-cyan-400/50 transition"
            >
              {expanded ? <Minimize2 className="h-3.5 w-3.5" /> : <Maximize2 className="h-3.5 w-3.5" />}
              {expanded ? 'Minimize' : 'Expand'}
            </button>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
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
              onClick={() => toggleOverlay(key)}
              className={`inline-flex items-center gap-1 rounded px-2 py-1 text-[11px] font-semibold border transition ${
                overlays[key]
                  ? 'border-gold/50 bg-gold/15 text-gold-bright'
                  : 'border-borderSubtle bg-terminal text-slate-500'
              }`}
            >
              {overlays[key] ? <Eye className="h-3 w-3" /> : <EyeOff className="h-3 w-3" />}
              {label}
            </button>
          ))}
          <button
            onClick={() => setShowAdvancedOverlays((v) => !v)}
            className="inline-flex items-center gap-1 rounded border border-borderSubtle bg-terminal px-2 py-1 text-[11px] font-semibold text-slate-300 hover:text-white transition"
          >
            <Layers className="h-3 w-3" />
            {showAdvancedOverlays ? 'Hide Advanced' : 'Advanced Overlays'}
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
                onClick={() => toggleOverlay(key)}
                className={`inline-flex items-center gap-1 rounded px-2 py-1 text-[11px] font-semibold border transition ${
                  overlays[key]
                    ? 'border-gold/50 bg-gold/15 text-gold-bright'
                    : 'border-borderSubtle bg-terminal text-slate-500'
                }`}
              >
                {overlays[key] ? <Eye className="h-3 w-3" /> : <EyeOff className="h-3 w-3" />}
                {label}
              </button>
            ))}
        </div>
      </div>

      {/* Main Chart */}
      <div className={expanded ? 'fixed inset-4 z-50 zodice-card p-4 overflow-auto' : 'zodice-card p-3'}>
        {chartMode === 'TRADINGVIEW' ? (
          <TradingViewChart
            timeframe={tf}
            symbol="OANDA:XAUUSD"
            height={expanded ? 440 : deskMode ? 300 : 280}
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
            height={expanded ? 440 : deskMode ? 300 : 280}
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
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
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
