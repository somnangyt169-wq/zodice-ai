import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Maximize2, RotateCcw, ZoomIn, ZoomOut } from 'lucide-react';
import type {
  Candle,
  IndicatorSnapshot,
  MarketSessionsState,
  SignalRecord,
  Timeframe,
  TimeframeAnalysis,
} from '../../shared/types';
import {
  DEFAULT_TV_TIMEZONE,
  formatCandleAxisLabel,
  formatCandleTooltipLabel,
  getTimezoneOffsetLabel,
} from '../../shared/tradingViewConfig';

export interface ChartOverlaysState {
  ema20: boolean;
  ema50: boolean;
  ema100: boolean;
  ema200: boolean;
  bollinger: boolean;
  vwap: boolean;
  orderBlocks: boolean;
  fvg: boolean;
  liquidity: boolean;
  srZones: boolean;
  structureLabels: boolean;
  swings?: boolean;
  tradePlan: boolean;
  sessionLevels: boolean;
}

interface CandlestickChartProps {
  candles: Candle[];
  timeframe: Timeframe;
  indicators: IndicatorSnapshot | null;
  analysis: TimeframeAnalysis | null;
  signal: SignalRecord | null;
  sessions: MarketSessionsState | null;
  overlays: ChartOverlaysState;
  timezone?: string;
  tvSymbol?: string;
  digits?: number;
  height?: number;
}

const DEFAULT_VISIBLE = 76;
const MIN_VISIBLE = 16;

export const CandlestickChart: React.FC<CandlestickChartProps> = ({
  candles,
  timeframe,
  indicators,
  analysis,
  signal,
  sessions,
  overlays,
  timezone = DEFAULT_TV_TIMEZONE,
  tvSymbol,
  digits = 2,
  height = 500,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const rafRef = useRef<number | null>(null);

  // Smooth zoom, pan & vertical price scale refs (preserved across live updates)
  const viewRef = useRef<{
    visibleCount: number;
    offsetFromEnd: number;
    priceScaleMult: number;
    pricePanOffset: number;
  }>({
    visibleCount: DEFAULT_VISIBLE,
    offsetFromEnd: 0,
    priceScaleMult: 1,
    pricePanOffset: 0,
  });

  const dragRef = useRef<{
    mode: 'none' | 'pan' | 'priceScale';
    startX: number;
    startY: number;
    startOffset: number;
    startScaleMult: number;
    startPricePan: number;
    velocityX: number;
    lastX: number;
    lastTime: number;
  }>({
    mode: 'none',
    startX: 0,
    startY: 0,
    startOffset: 0,
    startScaleMult: 1,
    startPricePan: 0,
    velocityX: 0,
    lastX: 0,
    lastTime: 0,
  });

  const pinchRef = useRef<{ active: boolean; startDist: number; startVisible: number }>({
    active: false,
    startDist: 0,
    startVisible: DEFAULT_VISIBLE,
  });

  const [renderTick, setRenderTick] = useState(0);
  const [zoomPct, setZoomPct] = useState(100);
  const [hoverInfo, setHoverInfo] = useState<{
    candle: Candle | null;
    price: number | null;
    x: number;
    y: number;
    cursorPrice: number | null;
  }>({ candle: null, price: null, x: 0, y: 0, cursorPrice: null });

  const requestRedraw = useCallback(() => {
    if (rafRef.current !== null) return;
    rafRef.current = window.requestAnimationFrame(() => {
      rafRef.current = null;
      setRenderTick((t) => t + 1);
    });
  }, []);

  useEffect(() => {
    return () => {
      if (rafRef.current !== null) window.cancelAnimationFrame(rafRef.current);
    };
  }, []);

  useEffect(() => {
    setHoverInfo({ candle: null, price: null, x: 0, y: 0, cursorPrice: null });
  }, [tvSymbol, timeframe]);

  const updateZoomPct = useCallback((visibleCount: number) => {
    const pct = Math.round((DEFAULT_VISIBLE / Math.max(MIN_VISIBLE, visibleCount)) * 100);
    setZoomPct(pct);
  }, []);

  const resetView = useCallback(() => {
    viewRef.current = {
      visibleCount: Math.min(Math.max(MIN_VISIBLE, candles.length || DEFAULT_VISIBLE), DEFAULT_VISIBLE),
      offsetFromEnd: 0,
      priceScaleMult: 1,
      pricePanOffset: 0,
    };
    updateZoomPct(viewRef.current.visibleCount);
    requestRedraw();
  }, [candles.length, requestRedraw, updateZoomPct]);

  const fitAll = useCallback(() => {
    viewRef.current = {
      visibleCount: Math.max(MIN_VISIBLE, candles.length || DEFAULT_VISIBLE),
      offsetFromEnd: 0,
      priceScaleMult: 1,
      pricePanOffset: 0,
    };
    updateZoomPct(viewRef.current.visibleCount);
    requestRedraw();
  }, [candles.length, requestRedraw, updateZoomPct]);

  const zoomByFactor = useCallback(
    (factor: number, anchorRatio = 0.85) => {
      const total = Math.max(MIN_VISIBLE, candles.length);
      const v = viewRef.current;
      const oldVisible = Math.max(MIN_VISIBLE, Math.min(total, v.visibleCount));
      const newVisible = Math.max(MIN_VISIBLE, Math.min(total, Math.round(oldVisible * factor)));
      if (newVisible === oldVisible) return;

      // Anchor zoom around cursor position (TradingView behavior)
      const rightWeight = 1 - Math.max(0, Math.min(1, anchorRatio));
      const deltaBars = newVisible - oldVisible;
      const nextOffset = Math.max(0, Math.min(Math.max(0, total - newVisible), v.offsetFromEnd - deltaBars * rightWeight));
      v.visibleCount = newVisible;
      v.offsetFromEnd = nextOffset;
      updateZoomPct(newVisible);
      requestRedraw();
    },
    [candles.length, requestRedraw, updateZoomPct]
  );

  // Resize observer so canvas stays razor-sharp when sidebar toggles or window resizes
  useEffect(() => {
    const el = containerRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => requestRedraw());
    ro.observe(el);
    return () => ro.disconnect();
  }, [requestRedraw]);

  // Main Canvas draw pass
  useEffect(() => {
    const canvas = canvasRef.current;
    const container = containerRef.current;
    if (!canvas || !container) return;

    const dpr = window.devicePixelRatio || 1;
    const width = Math.max(240, container.clientWidth);
    const drawHeight =
      width < 480
        ? Math.max(300, Math.min(height, 400))
        : width < 768
          ? Math.max(340, Math.min(height, 460))
          : height;
    canvas.width = width * dpr;
    canvas.height = drawHeight * dpr;
    canvas.style.width = `${width}px`;
    canvas.style.height = `${drawHeight}px`;

    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.scale(dpr, dpr);

    // Translucent Cosmic glass canvas backdrop (high contrast for candles & SMC overlays)
    ctx.clearRect(0, 0, width, drawHeight);
    const bgGrad = ctx.createLinearGradient(0, 0, 0, drawHeight);
    bgGrad.addColorStop(0, 'rgba(13, 19, 38, 0.58)');
    bgGrad.addColorStop(1, 'rgba(5, 8, 22, 0.74)');
    ctx.fillStyle = bgGrad;
    ctx.fillRect(0, 0, width, drawHeight);

    if (candles.length === 0) {
      ctx.fillStyle = '#94a3b8';
      ctx.font = '13px "Plus Jakarta Sans", sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(
        `Waiting for ${timeframe} XAUUSD candles...`,
        width / 2,
        drawHeight / 2
      );
      return;
    }

    const padRight = width < 480 ? (digits >= 3 ? 64 : 58) : digits >= 3 ? 84 : 78;
    const padTop = width < 480 ? 36 : 24;
    const padBottom = 28;
    const chartW = width - padRight;
    const chartH = drawHeight - padTop - padBottom;

    const total = candles.length;
    const visibleCount = Math.max(MIN_VISIBLE, Math.min(total, viewRef.current.visibleCount));
    const maxOffset = Math.max(0, total - visibleCount);
    const offset = Math.max(0, Math.min(maxOffset, Math.round(viewRef.current.offsetFromEnd)));
    viewRef.current.offsetFromEnd = offset;

    const endIdx = total - offset;
    const startIdx = Math.max(0, endIdx - visibleCount);
    const visible = candles.slice(startIdx, endIdx);
    if (visible.length === 0) return;

    let minP = Math.min(...visible.map((c) => c.low));
    let maxP = Math.max(...visible.map((c) => c.high));

    if (overlays.tradePlan && signal && (signal.decision === 'BUY' || signal.decision === 'SELL')) {
      const levels = [signal.entryPrice, signal.stopLoss, signal.tp1, signal.tp2].filter((v) => v > 0);
      if (levels.length > 0) {
        minP = Math.min(minP, ...levels);
        maxP = Math.max(maxP, ...levels);
      }
    }

    const baseRange = Math.max(0.5, maxP - minP);
    const midP = (maxP + minP) / 2 + viewRef.current.pricePanOffset;
    const scaledHalfRange = (baseRange * 0.54) * Math.max(0.25, Math.min(5, viewRef.current.priceScaleMult));
    minP = midP - scaledHalfRange;
    maxP = midP + scaledHalfRange;

    const priceToY = (p: number) => padTop + ((maxP - p) / (maxP - minP)) * chartH;
    const yToPrice = (y: number) => maxP - ((y - padTop) / chartH) * (maxP - minP);
    const slotCount = Math.max(MIN_VISIBLE, visible.length);
    const idxToX = (localIdx: number) => ((localIdx + 0.5) / slotCount) * chartW;

    // Subtle glass gridlines (horizontal price)
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.08)';
    ctx.lineWidth = 1;
    const gridSteps = 6;
    ctx.font = '10.5px "JetBrains Mono", monospace';
    ctx.fillStyle = '#94a3b8';
    ctx.textAlign = 'left';
    for (let i = 0; i <= gridSteps; i++) {
      const p = minP + ((maxP - minP) * i) / gridSteps;
      const y = priceToY(p);
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(chartW, y);
      ctx.stroke();
      ctx.fillText(p.toFixed(digits), chartW + 8, y + 3.5);
    }

    // Subtle vertical time grid + axis labels
    const timeStep = Math.max(1, Math.floor(visible.length / 6));
    ctx.textAlign = 'center';
    for (let i = 0; i < visible.length; i += timeStep) {
      const x = idxToX(i);
      const bar = visible[i];
      ctx.strokeStyle = 'rgba(148, 163, 184, 0.05)';
      ctx.beginPath();
      ctx.moveTo(x, padTop);
      ctx.lineTo(x, padTop + chartH);
      ctx.stroke();

      const label = formatCandleAxisLabel(bar.time, timeframe, timezone);
      ctx.fillStyle = '#64748b';
      ctx.fillText(label, x, drawHeight - 9);
    }
    ctx.textAlign = 'left';

    // Clip chart area for overlays/candles
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, padTop, chartW, chartH);
    ctx.clip();

    // Support & Resistance Zones
    if (overlays.srZones && analysis?.srZones) {
      for (const z of analysis.srZones) {
        const yTop = priceToY(z.top);
        const yBot = priceToY(z.bottom);
        ctx.fillStyle = z.type === 'RESISTANCE' ? 'rgba(244, 63, 94, 0.07)' : 'rgba(16, 185, 129, 0.07)';
        ctx.fillRect(0, yTop, chartW, Math.max(2, yBot - yTop));
      }
    }

    // Order Blocks
    if (overlays.orderBlocks && analysis?.orderBlocks) {
      for (const ob of analysis.orderBlocks) {
        const yTop = priceToY(ob.top);
        const yBot = priceToY(ob.bottom);
        ctx.fillStyle = ob.direction === 'BULLISH' ? 'rgba(16, 185, 129, 0.14)' : 'rgba(244, 63, 94, 0.14)';
        ctx.strokeStyle = ob.direction === 'BULLISH' ? 'rgba(52, 211, 153, 0.4)' : 'rgba(251, 113, 133, 0.4)';
        ctx.fillRect(0, yTop, chartW, Math.max(2, yBot - yTop));
        ctx.strokeRect(0, yTop, chartW, Math.max(2, yBot - yTop));
        ctx.fillStyle = ob.direction === 'BULLISH' ? '#34d399' : '#fb7185';
        ctx.font = '10px "JetBrains Mono", monospace';
        ctx.fillText(`${ob.direction === 'BULLISH' ? 'Bull' : 'Bear'} OB`, 8, yTop + 11);
      }
    }

    // Fair Value Gaps
    if (overlays.fvg && analysis?.fvgs) {
      for (const fvg of analysis.fvgs) {
        const yTop = priceToY(fvg.top);
        const yBot = priceToY(fvg.bottom);
        ctx.fillStyle = fvg.direction === 'BULLISH' ? 'rgba(56, 189, 248, 0.10)' : 'rgba(168, 85, 247, 0.10)';
        ctx.fillRect(0, yTop, chartW, Math.max(2, yBot - yTop));
      }
    }

    // Liquidity Levels
    if (overlays.liquidity && analysis?.liquidityLevels) {
      for (const liq of analysis.liquidityLevels) {
        const y = priceToY(liq.price);
        if (y < padTop || y > padTop + chartH) continue;
        ctx.setLineDash([4, 4]);
        ctx.strokeStyle = liq.type === 'BSL' || liq.type === 'EQH' ? 'rgba(251, 191, 36, 0.7)' : 'rgba(56, 189, 248, 0.7)';
        ctx.beginPath();
        ctx.moveTo(0, y);
        ctx.lineTo(chartW, y);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.fillStyle = liq.type === 'BSL' || liq.type === 'EQH' ? '#fbbf24' : '#38bdf8';
        ctx.font = '10px "JetBrains Mono", monospace';
        ctx.fillText(liq.label, 8, y - 4);
      }
    }

    // Session Levels (PDH, PDL, Daily Open)
    if (overlays.sessionLevels && sessions) {
      const drawSessionLine = (price: number | null, label: string, color: string) => {
        if (price === null) return;
        const y = priceToY(price);
        if (y < padTop || y > padTop + chartH) return;
        ctx.setLineDash([2, 3]);
        ctx.strokeStyle = color;
        ctx.beginPath();
        ctx.moveTo(0, y);
        ctx.lineTo(chartW, y);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.fillStyle = color;
        ctx.font = '10px "JetBrains Mono", monospace';
        ctx.fillText(`${label} ${price.toFixed(digits)}`, chartW - 122, y - 3);
      };
      drawSessionLine(sessions.previousDayHigh, 'PDH', '#fb7185');
      drawSessionLine(sessions.previousDayLow, 'PDL', '#34d399');
      drawSessionLine(sessions.dailyOpen, 'DO', '#fbbf24');
    }

    // Volume histogram
    const maxVol = Math.max(1, ...visible.map((c) => c.volume || 0));
    const volMaxH = chartH * 0.13;
    const candleW = Math.min(22, Math.max(2.2, (chartW / slotCount) * 0.72));
    visible.forEach((c, i) => {
      if (c.volume <= 0) return;
      const x = idxToX(i);
      const isBull = c.close >= c.open;
      const vh = (c.volume / maxVol) * volMaxH;
      ctx.fillStyle = isBull ? 'rgba(16, 185, 129, 0.2)' : 'rgba(244, 63, 94, 0.2)';
      ctx.fillRect(x - candleW / 2, padTop + chartH - vh, candleW, vh);
    });

    // Candlesticks
    visible.forEach((c, i) => {
      const x = idxToX(i);
      const isBull = c.close >= c.open;
      const color = isBull ? '#10b981' : '#f43f5e';
      ctx.strokeStyle = color;
      ctx.lineWidth = Math.max(1, Math.min(1.8, candleW * 0.2));
      ctx.beginPath();
      ctx.moveTo(x, priceToY(c.high));
      ctx.lineTo(x, priceToY(c.low));
      ctx.stroke();

      const bodyTop = priceToY(Math.max(c.open, c.close));
      const bodyBot = priceToY(Math.min(c.open, c.close));
      ctx.fillStyle = color;
      ctx.fillRect(x - candleW / 2, bodyTop, candleW, Math.max(1.4, bodyBot - bodyTop));
    });

    // Indicator Lines
    const drawSeries = (series: (number | null)[] | undefined, color: string, lineWidth = 1.4) => {
      if (!series) return;
      ctx.strokeStyle = color;
      ctx.lineWidth = lineWidth;
      ctx.beginPath();
      let started = false;
      for (let i = startIdx; i < endIdx; i++) {
        const val = series[i];
        if (val === null || val === undefined) continue;
        const x = idxToX(i - startIdx);
        const y = priceToY(val);
        if (!started) {
          ctx.moveTo(x, y);
          started = true;
        } else {
          ctx.lineTo(x, y);
        }
      }
      ctx.stroke();
    };

    if (indicators) {
      if (overlays.ema20) drawSeries(indicators.series.ema20, '#38bdf8', 1.4);
      if (overlays.ema50) drawSeries(indicators.series.ema50, '#fbbf24', 1.4);
      if (overlays.ema100) drawSeries(indicators.series.ema100, '#a78bfa', 1.4);
      if (overlays.ema200) drawSeries(indicators.series.ema200, '#fb923c', 1.8);
      if (overlays.bollinger) {
        drawSeries(indicators.series.bollingerUpper, 'rgba(148, 163, 184, 0.45)', 1);
        drawSeries(indicators.series.bollingerLower, 'rgba(148, 163, 184, 0.45)', 1);
      }
      if (overlays.vwap) drawSeries(indicators.series.vwap, '#f472b6', 1.4);
    }

    // Swing Points (HH / HL / LH / LL)
    if (overlays.swings !== false && analysis?.swings && analysis.swings.length > 0) {
      const visibleSwings: { x: number; y: number; type: string }[] = [];
      for (const sw of analysis.swings) {
        const idx = visible.findIndex((c) => c.time === sw.time);
        if (idx === -1) continue;
        visibleSwings.push({ x: idxToX(idx), y: priceToY(sw.price), type: sw.type });
      }
      if (visibleSwings.length >= 2) {
        ctx.strokeStyle = 'rgba(56, 189, 248, 0.3)';
        ctx.lineWidth = 1.1;
        ctx.setLineDash([3, 3]);
        ctx.beginPath();
        visibleSwings.forEach((p, idx) => (idx === 0 ? ctx.moveTo(p.x, p.y) : ctx.lineTo(p.x, p.y)));
        ctx.stroke();
        ctx.setLineDash([]);
      }
      for (const p of visibleSwings) {
        const isBull = p.type === 'HH' || p.type === 'HL';
        const isBear = p.type === 'LH' || p.type === 'LL';
        const isHigh = p.type === 'HH' || p.type === 'LH' || p.type === 'HIGH';
        const fg = isBull ? '#34d399' : isBear ? '#fb7185' : '#cbd5e1';
        const labelY = isHigh ? Math.max(padTop + 12, p.y - 10) : Math.min(padTop + chartH - 8, p.y + 14);
        ctx.fillStyle = fg;
        ctx.font = 'bold 9.5px "JetBrains Mono", monospace';
        ctx.textAlign = 'center';
        ctx.fillText(p.type, p.x, labelY);
      }
      ctx.textAlign = 'left';
    }

    // BOS / CHoCH Labels
    if (overlays.structureLabels && analysis?.structureBreaks) {
      for (const brk of analysis.structureBreaks) {
        const idx = visible.findIndex((c) => c.time === brk.time);
        if (idx === -1) continue;
        const x = idxToX(idx);
        const y = priceToY(brk.price);
        ctx.fillStyle = brk.direction === 'BULLISH' ? '#34d399' : '#fb7185';
        ctx.font = 'bold 10px "JetBrains Mono", monospace';
        ctx.fillText(brk.type, x - 12, y - 6);
      }
    }

    // Trade Plan Lines inside clipped region
    if (overlays.tradePlan && signal && (signal.decision === 'BUY' || signal.decision === 'SELL')) {
      const drawLevelLine = (p: number, color: string) => {
        if (!p) return;
        const y = priceToY(p);
        ctx.strokeStyle = color;
        ctx.lineWidth = 1.4;
        ctx.beginPath();
        ctx.moveTo(0, y);
        ctx.lineTo(chartW, y);
        ctx.stroke();
      };
      drawLevelLine(signal.entryPrice, '#38bdf8');
      drawLevelLine(signal.stopLoss, '#f43f5e');
      drawLevelLine(signal.tp1, '#10b981');
      drawLevelLine(signal.tp2, '#34d399');
    }

    // Crosshair lines
    if (hoverInfo.x > 0 && hoverInfo.x < chartW && hoverInfo.y > padTop && hoverInfo.y < padTop + chartH) {
      ctx.setLineDash([3, 3]);
      ctx.strokeStyle = 'rgba(148, 163, 184, 0.45)';
      ctx.beginPath();
      ctx.moveTo(hoverInfo.x, padTop);
      ctx.lineTo(hoverInfo.x, padTop + chartH);
      ctx.moveTo(0, hoverInfo.y);
      ctx.lineTo(chartW, hoverInfo.y);
      ctx.stroke();
      ctx.setLineDash([]);
    }

    ctx.restore();

    // Right price axis separator line
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.14)';
    ctx.beginPath();
    ctx.moveTo(chartW, padTop);
    ctx.lineTo(chartW, drawHeight - padBottom);
    ctx.stroke();

    // Right-axis tags for Trade Plan
    if (overlays.tradePlan && signal && (signal.decision === 'BUY' || signal.decision === 'SELL')) {
      const drawTag = (p: number, label: string, color: string) => {
        if (!p) return;
        const y = priceToY(p);
        if (y < padTop || y > padTop + chartH) return;
        ctx.fillStyle = color;
        ctx.fillRect(chartW + 2, y - 8, padRight - 6, 16);
        ctx.fillStyle = '#04070e';
        ctx.font = 'bold 9.5px "JetBrains Mono", monospace';
        ctx.fillText(`${label} ${p.toFixed(1)}`, chartW + 5, y + 3);
      };
      drawTag(signal.entryPrice, 'ENT', '#38bdf8');
      drawTag(signal.stopLoss, 'SL', '#f43f5e');
      drawTag(signal.tp1, 'TP1', '#10b981');
      drawTag(signal.tp2, 'TP2', '#34d399');
    }

    // Live Price Line + Axis Tag
    const lastBar = visible[visible.length - 1];
    if (lastBar) {
      const ly = priceToY(lastBar.close);
      if (ly >= padTop && ly <= padTop + chartH) {
        const tagColor = lastBar.close >= lastBar.open ? '#10b981' : '#f43f5e';
        ctx.setLineDash([2, 2]);
        ctx.strokeStyle = tagColor;
        ctx.beginPath();
        ctx.moveTo(0, ly);
        ctx.lineTo(chartW, ly);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.fillStyle = tagColor;
        ctx.fillRect(chartW + 2, ly - 9, padRight - 6, 18);
        ctx.fillStyle = '#04070e';
        ctx.font = 'bold 10.5px "JetBrains Mono", monospace';
        ctx.fillText(lastBar.close.toFixed(digits), chartW + 6, ly + 3.5);
      }
    }

    // Crosshair price & time axis pill tags
    if (hoverInfo.x > 0 && hoverInfo.x < chartW && hoverInfo.y > padTop && hoverInfo.y < padTop + chartH) {
      const cp = yToPrice(hoverInfo.y);
      ctx.fillStyle = '#1e293b';
      ctx.fillRect(chartW + 2, hoverInfo.y - 9, padRight - 6, 18);
      ctx.strokeStyle = 'rgba(56, 189, 248, 0.5)';
      ctx.strokeRect(chartW + 2, hoverInfo.y - 9, padRight - 6, 18);
      ctx.fillStyle = '#e2e8f0';
      ctx.font = '10px "JetBrains Mono", monospace';
      ctx.fillText(cp.toFixed(digits), chartW + 6, hoverInfo.y + 3.5);

      if (hoverInfo.candle) {
        const tLabel = formatCandleTooltipLabel(hoverInfo.candle.time, timezone);
        ctx.font = '10px "JetBrains Mono", monospace';
        const tw = Math.max(108, Math.ceil(ctx.measureText(tLabel).width) + 14);
        const tx = Math.max(4, Math.min(chartW - tw - 4, hoverInfo.x - tw / 2));
        ctx.fillStyle = '#1e293b';
        ctx.fillRect(tx, drawHeight - 22, tw, 18);
        ctx.fillStyle = '#e2e8f0';
        ctx.textAlign = 'center';
        ctx.fillText(tLabel, tx + tw / 2, drawHeight - 9.5);
        ctx.textAlign = 'left';
      }
    }
  }, [candles, timeframe, indicators, analysis, signal, sessions, overlays, height, hoverInfo, renderTick, timezone, tvSymbol, digits]);

  const getAxisWidth = (rectWidth: number) =>
    rectWidth < 480 ? (digits >= 3 ? 64 : 58) : digits >= 3 ? 84 : 78;

  const handleWheel = (e: React.WheelEvent) => {
    e.preventDefault();
    const rect = canvasRef.current?.getBoundingClientRect();
    if (!rect) return;
    const x = e.clientX - rect.left;
    const chartW = Math.max(1, rect.width - getAxisWidth(rect.width));

    // Wheel over right price axis scales price vertically
    if (x >= chartW) {
      const mult = e.deltaY > 0 ? 1.1 : 0.9;
      viewRef.current.priceScaleMult = Math.max(0.25, Math.min(5, viewRef.current.priceScaleMult * mult));
      requestRedraw();
      return;
    }

    const factor = e.deltaY > 0 ? 1.12 : 0.89;
    zoomByFactor(factor, x / chartW);
  };

  const handleMouseDown = (e: React.MouseEvent) => {
    const rect = canvasRef.current?.getBoundingClientRect();
    if (!rect) return;
    const x = e.clientX - rect.left;
    const chartW = rect.width - getAxisWidth(rect.width);
    dragRef.current = {
      mode: x >= chartW ? 'priceScale' : 'pan',
      startX: e.clientX,
      startY: e.clientY,
      startOffset: viewRef.current.offsetFromEnd,
      startScaleMult: viewRef.current.priceScaleMult,
      startPricePan: viewRef.current.pricePanOffset,
      velocityX: 0,
      lastX: e.clientX,
      lastTime: performance.now(),
    };
  };

  const handleMouseMove = (e: React.MouseEvent) => {
    const rect = canvasRef.current?.getBoundingClientRect();
    if (!rect) return;
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    const chartW = Math.max(1, rect.width - getAxisWidth(rect.width));

    if (dragRef.current.mode === 'pan') {
      const dx = e.clientX - dragRef.current.startX;
      const now = performance.now();
      const dt = Math.max(1, now - dragRef.current.lastTime);
      dragRef.current.velocityX = (e.clientX - dragRef.current.lastX) / dt;
      dragRef.current.lastX = e.clientX;
      dragRef.current.lastTime = now;

      const candlesPerPx = viewRef.current.visibleCount / chartW;
      const maxOffset = Math.max(0, candles.length - viewRef.current.visibleCount);
      viewRef.current.offsetFromEnd = Math.max(
        0,
        Math.min(maxOffset, dragRef.current.startOffset + dx * candlesPerPx)
      );
      requestRedraw();
    } else if (dragRef.current.mode === 'priceScale') {
      const dy = e.clientY - dragRef.current.startY;
      const factor = Math.pow(1.006, dy);
      viewRef.current.priceScaleMult = Math.max(0.25, Math.min(5, dragRef.current.startScaleMult * factor));
      requestRedraw();
    }

    const total = candles.length;
    const visibleCount = Math.max(MIN_VISIBLE, Math.min(total, viewRef.current.visibleCount));
    const endIdx = total - Math.round(viewRef.current.offsetFromEnd);
    const startIdx = Math.max(0, endIdx - visibleCount);
    const visible = candles.slice(startIdx, endIdx);
    const idx = Math.floor((x / chartW) * visible.length);
    const candle = visible[idx] || null;
    setHoverInfo({ candle, price: candle?.close ?? null, x, y, cursorPrice: candle?.close ?? null });
  };

  const handleMouseUp = () => {
    const mode = dragRef.current.mode;
    const vx = dragRef.current.velocityX;
    dragRef.current.mode = 'none';

    // Gentle inertial glide when releasing a fast pan
    if (mode === 'pan' && Math.abs(vx) > 0.25) {
      let currentV = vx;
      const glide = () => {
        if (Math.abs(currentV) < 0.04 || dragRef.current.mode !== 'none') return;
        const rect = canvasRef.current?.getBoundingClientRect();
        const rw = rect?.width ?? 600;
        const chartW = Math.max(1, rw - getAxisWidth(rw));
        const candlesPerPx = viewRef.current.visibleCount / chartW;
        const maxOffset = Math.max(0, candles.length - viewRef.current.visibleCount);
        viewRef.current.offsetFromEnd = Math.max(
          0,
          Math.min(maxOffset, viewRef.current.offsetFromEnd + currentV * 14 * candlesPerPx)
        );
        currentV *= 0.88;
        requestRedraw();
        window.requestAnimationFrame(glide);
      };
      window.requestAnimationFrame(glide);
    }
  };

  const handleTouchStart = (e: React.TouchEvent) => {
    if (e.touches.length === 2) {
      const dx = e.touches[0].clientX - e.touches[1].clientX;
      const dy = e.touches[0].clientY - e.touches[1].clientY;
      pinchRef.current = {
        active: true,
        startDist: Math.hypot(dx, dy),
        startVisible: viewRef.current.visibleCount,
      };
    } else if (e.touches.length === 1) {
      dragRef.current = {
        ...dragRef.current,
        mode: 'pan',
        startX: e.touches[0].clientX,
        startY: e.touches[0].clientY,
        startOffset: viewRef.current.offsetFromEnd,
      };
    }
  };

  const handleTouchMove = (e: React.TouchEvent) => {
    const rect = canvasRef.current?.getBoundingClientRect();
    if (!rect) return;
    const chartW = Math.max(1, rect.width - getAxisWidth(rect.width));

    if (e.touches.length === 2 && pinchRef.current.active) {
      const dx = e.touches[0].clientX - e.touches[1].clientX;
      const dy = e.touches[0].clientY - e.touches[1].clientY;
      const dist = Math.max(10, Math.hypot(dx, dy));
      const scale = pinchRef.current.startDist / dist;
      const next = Math.max(MIN_VISIBLE, Math.min(Math.max(MIN_VISIBLE, candles.length), Math.round(pinchRef.current.startVisible * scale)));
      viewRef.current.visibleCount = next;
      updateZoomPct(next);
      requestRedraw();
    } else if (e.touches.length === 1 && dragRef.current.mode === 'pan') {
      const dx = e.touches[0].clientX - dragRef.current.startX;
      const candlesPerPx = viewRef.current.visibleCount / chartW;
      const maxOffset = Math.max(0, candles.length - viewRef.current.visibleCount);
      viewRef.current.offsetFromEnd = Math.max(0, Math.min(maxOffset, dragRef.current.startOffset + dx * candlesPerPx));
      requestRedraw();
    }
  };

  const handleTouchEnd = () => {
    pinchRef.current.active = false;
    dragRef.current.mode = 'none';
  };

  return (
    <div ref={containerRef} className="relative w-full min-w-0 select-none touch-none overflow-hidden rounded-2xl">
      {/* Glassmorphic OHLC & Indicator HUD */}
      <div className="pointer-events-none absolute left-2 top-2 sm:left-3 sm:top-2.5 z-10 flex max-w-[calc(100%-16px)] flex-wrap items-center gap-x-2 gap-y-0.5 rounded-xl bg-[#070d1c]/90 px-2.5 py-1 text-[10px] sm:text-[11px] font-mono border border-white/[0.1] shadow-lg">
        <span className="text-cyan-300 font-semibold whitespace-nowrap">
          {tvSymbol || 'XAUUSD'} · {timeframe} · {getTimezoneOffsetLabel(timezone)}
        </span>
        {hoverInfo.candle ? (
          <>
            <span className="text-slate-400">O <strong className="text-slate-100 tabular-nums">{hoverInfo.candle.open.toFixed(digits)}</strong></span>
            <span className="text-slate-400">H <strong className="text-bull-bright tabular-nums">{hoverInfo.candle.high.toFixed(digits)}</strong></span>
            <span className="text-slate-400">L <strong className="text-bear-bright tabular-nums">{hoverInfo.candle.low.toFixed(digits)}</strong></span>
            <span className="text-slate-400">C <strong className="text-white tabular-nums">{hoverInfo.candle.close.toFixed(digits)}</strong></span>
          </>
        ) : (
          indicators && (
            <>
              {indicators.ema20 && <span className="text-sky-300 tabular-nums hidden sm:inline">EMA20 {indicators.ema20.toFixed(1)}</span>}
              {indicators.ema50 && <span className="text-amber-300 tabular-nums hidden md:inline">EMA50 {indicators.ema50.toFixed(1)}</span>}
              {indicators.rsi14 && <span className="text-violet-300 tabular-nums">RSI {indicators.rsi14.toFixed(1)}</span>}
              {indicators.atr && <span className="text-slate-300 tabular-nums">ATR {indicators.atr.toFixed(digits)}</span>}
            </>
          )
        )}
      </div>

      <canvas
        ref={canvasRef}
        onWheel={handleWheel}
        onMouseDown={handleMouseDown}
        onMouseMove={handleMouseMove}
        onMouseUp={handleMouseUp}
        onDoubleClick={resetView}
        onMouseLeave={() => {
          dragRef.current.mode = 'none';
          setHoverInfo({ candle: null, price: null, x: 0, y: 0, cursorPrice: null });
        }}
        onTouchStart={handleTouchStart}
        onTouchMove={handleTouchMove}
        onTouchEnd={handleTouchEnd}
        className="block w-full cursor-crosshair rounded-2xl border border-white/[0.1]"
      />

      {/* Responsive Floating Chart Controls (below canvas on mobile/tablet, bottom-right overlay on desktop) */}
      <div className="mt-2 flex items-center justify-end gap-1 lg:mt-0 lg:absolute lg:right-[86px] lg:bottom-9 z-10 rounded-xl bg-[#070d1c]/90 p-1 border border-white/[0.1] shadow-lg w-fit ml-auto">
        <button
          type="button"
          onClick={() => zoomByFactor(0.8)}
          title="Zoom In"
          aria-label="Zoom In"
          className="zodice-icon-btn inline-flex items-center justify-center rounded-lg p-1.5 lg:min-h-[34px] lg:min-w-[34px] text-slate-300 hover:bg-white/[0.08] hover:text-white transition-colors"
        >
          <ZoomIn className="h-4 w-4 lg:h-3.5 lg:w-3.5" />
        </button>
        <button
          type="button"
          onClick={() => zoomByFactor(1.25)}
          title="Zoom Out"
          aria-label="Zoom Out"
          className="zodice-icon-btn inline-flex items-center justify-center rounded-lg p-1.5 lg:min-h-[34px] lg:min-w-[34px] text-slate-300 hover:bg-white/[0.08] hover:text-white transition-colors"
        >
          <ZoomOut className="h-4 w-4 lg:h-3.5 lg:w-3.5" />
        </button>
        <span className="px-1.5 text-[11px] font-mono text-slate-400 tabular-nums whitespace-nowrap">{zoomPct}%</span>
        <button
          type="button"
          onClick={fitAll}
          title="Fit All Candles"
          aria-label="Fit All Candles"
          className="zodice-icon-btn inline-flex items-center justify-center rounded-lg p-1.5 lg:min-h-[34px] lg:min-w-[34px] text-slate-300 hover:bg-white/[0.08] hover:text-white transition-colors"
        >
          <Maximize2 className="h-4 w-4 lg:h-3.5 lg:w-3.5" />
        </button>
        <button
          type="button"
          onClick={resetView}
          title="Reset View & Price Scale"
          aria-label="Reset View"
          className="zodice-icon-btn inline-flex items-center justify-center rounded-lg p-1.5 lg:min-h-[34px] lg:min-w-[34px] text-cyan-300 hover:bg-white/[0.08] hover:text-cyan-200 transition-colors"
        >
          <RotateCcw className="h-4 w-4 lg:h-3.5 lg:w-3.5" />
        </button>
      </div>
    </div>
  );
};
