import React, { useEffect, useRef, useState } from 'react';
import type {
  Candle,
  IndicatorSnapshot,
  MarketSessionsState,
  SignalRecord,
  Timeframe,
  TimeframeAnalysis,
} from '../../shared/types';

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
  height?: number;
}

export const CandlestickChart: React.FC<CandlestickChartProps> = ({
  candles,
  timeframe,
  indicators,
  analysis,
  signal,
  sessions,
  overlays,
  height = 480,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);

  // Preserve zoom & pan across live updates
  const viewRef = useRef<{ visibleCount: number; offsetFromEnd: number }>({
    visibleCount: 80,
    offsetFromEnd: 0,
  });
  const dragRef = useRef<{ dragging: boolean; startX: number; startOffset: number }>({
    dragging: false,
    startX: 0,
    startOffset: 0,
  });
  const [hoverInfo, setHoverInfo] = useState<{
    candle: Candle | null;
    price: number | null;
    x: number;
    y: number;
  }>({ candle: null, price: null, x: 0, y: 0 });

  useEffect(() => {
    const canvas = canvasRef.current;
    const container = containerRef.current;
    if (!canvas || !container) return;

    const dpr = window.devicePixelRatio || 1;
    const width = container.clientWidth;
    canvas.width = width * dpr;
    canvas.height = height * dpr;
    canvas.style.width = `${width}px`;
    canvas.style.height = `${height}px`;

    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.scale(dpr, dpr);

    // Clear background
    ctx.fillStyle = '#07090f';
    ctx.fillRect(0, 0, width, height);

    if (candles.length === 0) {
      ctx.fillStyle = '#64748b';
      ctx.font = '14px Inter, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(
        `No ${timeframe} XAUUSD candles loaded yet — waiting for live market data feed.`,
        width / 2,
        height / 2
      );
      return;
    }

    const padRight = 76;
    const padTop = 18;
    const padBottom = 26;
    const chartW = width - padRight;
    const chartH = height - padTop - padBottom;

    const total = candles.length;
    const visibleCount = Math.max(20, Math.min(total, viewRef.current.visibleCount));
    const maxOffset = Math.max(0, total - visibleCount);
    const offset = Math.max(0, Math.min(maxOffset, viewRef.current.offsetFromEnd));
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

    const range = Math.max(0.5, maxP - minP);
    minP -= range * 0.08;
    maxP += range * 0.08;

    const priceToY = (p: number) =>
      padTop + ((maxP - p) / (maxP - minP)) * chartH;
    const slotCount = Math.max(40, visible.length);
    const idxToX = (localIdx: number) =>
      ((localIdx + 0.5) / slotCount) * chartW;

    // Grid lines
    ctx.strokeStyle = '#151926';
    ctx.lineWidth = 1;
    const gridSteps = 6;
    ctx.font = '11px JetBrains Mono, monospace';
    ctx.fillStyle = '#64748b';
    ctx.textAlign = 'left';
    for (let i = 0; i <= gridSteps; i++) {
      const p = minP + ((maxP - minP) * i) / gridSteps;
      const y = priceToY(p);
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(chartW, y);
      ctx.stroke();
      ctx.fillText(p.toFixed(2), chartW + 6, y + 4);
    }

    // Support & Resistance Zones
    if (overlays.srZones && analysis?.srZones) {
      for (const z of analysis.srZones) {
        const yTop = priceToY(z.top);
        const yBot = priceToY(z.bottom);
        ctx.fillStyle =
          z.type === 'RESISTANCE'
            ? 'rgba(239, 68, 68, 0.08)'
            : 'rgba(16, 185, 129, 0.08)';
        ctx.fillRect(0, yTop, chartW, Math.max(2, yBot - yTop));
      }
    }

    // Order Blocks
    if (overlays.orderBlocks && analysis?.orderBlocks) {
      for (const ob of analysis.orderBlocks) {
        const yTop = priceToY(ob.top);
        const yBot = priceToY(ob.bottom);
        ctx.fillStyle =
          ob.direction === 'BULLISH'
            ? 'rgba(16, 185, 129, 0.14)'
            : 'rgba(239, 68, 68, 0.14)';
        ctx.strokeStyle =
          ob.direction === 'BULLISH'
            ? 'rgba(16, 185, 129, 0.45)'
            : 'rgba(239, 68, 68, 0.45)';
        ctx.fillRect(0, yTop, chartW, Math.max(2, yBot - yTop));
        ctx.strokeRect(0, yTop, chartW, Math.max(2, yBot - yTop));
        ctx.fillStyle = ob.direction === 'BULLISH' ? '#34d399' : '#f87171';
        ctx.font = '10px Inter, sans-serif';
        ctx.fillText(`${ob.direction === 'BULLISH' ? 'Bull' : 'Bear'} OB`, 6, yTop + 10);
      }
    }

    // Fair Value Gaps
    if (overlays.fvg && analysis?.fvgs) {
      for (const fvg of analysis.fvgs) {
        const yTop = priceToY(fvg.top);
        const yBot = priceToY(fvg.bottom);
        ctx.fillStyle =
          fvg.direction === 'BULLISH'
            ? 'rgba(234, 179, 8, 0.11)'
            : 'rgba(168, 85, 247, 0.11)';
        ctx.fillRect(0, yTop, chartW, Math.max(2, yBot - yTop));
      }
    }

    // Liquidity Levels
    if (overlays.liquidity && analysis?.liquidityLevels) {
      for (const liq of analysis.liquidityLevels) {
        const y = priceToY(liq.price);
        if (y < padTop || y > padTop + chartH) continue;
        ctx.setLineDash([4, 4]);
        ctx.strokeStyle = liq.type === 'BSL' || liq.type === 'EQH' ? '#f59e0b' : '#38bdf8';
        ctx.beginPath();
        ctx.moveTo(0, y);
        ctx.lineTo(chartW, y);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.fillStyle = liq.type === 'BSL' || liq.type === 'EQH' ? '#fbbf24' : '#38bdf8';
        ctx.font = '10px JetBrains Mono, monospace';
        ctx.fillText(liq.label, 8, y - 3);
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
        ctx.font = '10px JetBrains Mono, monospace';
        ctx.fillText(`${label} ${price.toFixed(2)}`, chartW - 120, y - 3);
      };
      drawSessionLine(sessions.previousDayHigh, 'PDH', '#f43f5e');
      drawSessionLine(sessions.previousDayLow, 'PDL', '#22c55e');
      drawSessionLine(sessions.dailyOpen, 'DO', '#eab308');
    }

    // Volume histogram at bottom (TradingView style)
    const maxVol = Math.max(1, ...visible.map((c) => c.volume || 0));
    const volMaxH = chartH * 0.14;
    const candleW = Math.min(14, Math.max(2, (chartW / slotCount) * 0.65));
    visible.forEach((c, i) => {
      const x = idxToX(i);
      const isBull = c.close >= c.open;
      if (c.volume > 0) {
        const vh = (c.volume / maxVol) * volMaxH;
        ctx.fillStyle = isBull ? 'rgba(16, 185, 129, 0.22)' : 'rgba(239, 68, 68, 0.22)';
        ctx.fillRect(x - candleW / 2, padTop + chartH - vh, candleW, vh);
      }
    });

    // Candlesticks
    visible.forEach((c, i) => {
      const x = idxToX(i);
      const isBull = c.close >= c.open;
      const color = isBull ? '#10b981' : '#ef4444';

      ctx.strokeStyle = color;
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.moveTo(x, priceToY(c.high));
      ctx.lineTo(x, priceToY(c.low));
      ctx.stroke();

      const bodyTop = priceToY(Math.max(c.open, c.close));
      const bodyBot = priceToY(Math.min(c.open, c.close));
      const bodyH = Math.max(1.5, bodyBot - bodyTop);
      ctx.fillStyle = color;
      ctx.fillRect(x - candleW / 2, bodyTop, candleW, bodyH);
    });

    // Live Current Price Line + Right-Axis Tag (TradingView style)
    const lastBar = visible[visible.length - 1];
    if (lastBar) {
      const ly = priceToY(lastBar.close);
      const isUp = lastBar.close >= lastBar.open;
      const tagColor = isUp ? '#10b981' : '#ef4444';
      ctx.setLineDash([2, 2]);
      ctx.strokeStyle = tagColor;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(0, ly);
      ctx.lineTo(chartW, ly);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = tagColor;
      ctx.fillRect(chartW + 2, ly - 9, padRight - 4, 18);
      ctx.fillStyle = '#06070a';
      ctx.font = 'bold 11px JetBrains Mono, monospace';
      ctx.fillText(lastBar.close.toFixed(2), chartW + 6, ly + 4);
    }

    // Indicator Line helper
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
      if (overlays.ema20) drawSeries(indicators.series.ema20, '#38bdf8');
      if (overlays.ema50) drawSeries(indicators.series.ema50, '#eab308');
      if (overlays.ema100) drawSeries(indicators.series.ema100, '#a855f7');
      if (overlays.ema200) drawSeries(indicators.series.ema200, '#f97316', 1.8);
      if (overlays.bollinger) {
        drawSeries(indicators.series.bollingerUpper, 'rgba(148, 163, 184, 0.5)', 1);
        drawSeries(indicators.series.bollingerLower, 'rgba(148, 163, 184, 0.5)', 1);
      }
      if (overlays.vwap) drawSeries(indicators.series.vwap, '#ec4899', 1.4);
    }

    // Swing Points (HH / HL / LH / LL) + ZigZag Structure Line
    if (overlays.swings !== false && analysis?.swings && analysis.swings.length > 0) {
      const visibleSwings: { x: number; y: number; type: string }[] = [];
      for (const sw of analysis.swings) {
        const idx = visible.findIndex((c) => c.time === sw.time);
        if (idx === -1) continue;
        visibleSwings.push({ x: idxToX(idx), y: priceToY(sw.price), type: sw.type });
      }
      if (visibleSwings.length >= 2) {
        ctx.strokeStyle = 'rgba(212, 175, 55, 0.35)';
        ctx.lineWidth = 1.1;
        ctx.setLineDash([3, 3]);
        ctx.beginPath();
        visibleSwings.forEach((p, idx) => {
          if (idx === 0) ctx.moveTo(p.x, p.y);
          else ctx.lineTo(p.x, p.y);
        });
        ctx.stroke();
        ctx.setLineDash([]);
      }
      for (const p of visibleSwings) {
        const isBullSwing = p.type === 'HH' || p.type === 'HL';
        const isBearSwing = p.type === 'LH' || p.type === 'LL';
        const isHigh = p.type === 'HH' || p.type === 'LH' || p.type === 'HIGH';
        const bg = isBullSwing
          ? 'rgba(16, 185, 129, 0.22)'
          : isBearSwing
            ? 'rgba(239, 68, 68, 0.22)'
            : 'rgba(148, 163, 184, 0.2)';
        const fg = isBullSwing ? '#34d399' : isBearSwing ? '#f87171' : '#cbd5e1';
        const labelY = isHigh ? Math.max(padTop + 12, p.y - 10) : Math.min(padTop + chartH - 8, p.y + 14);
        ctx.fillStyle = bg;
        ctx.fillRect(p.x - 12, labelY - 9, 24, 13);
        ctx.fillStyle = fg;
        ctx.font = 'bold 9px JetBrains Mono, monospace';
        ctx.textAlign = 'center';
        ctx.fillText(p.type, p.x, labelY + 1);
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
        ctx.fillStyle = brk.direction === 'BULLISH' ? '#34d399' : '#f87171';
        ctx.font = 'bold 10px Inter, sans-serif';
        ctx.fillText(brk.type, x - 12, y - 6);
      }
    }

    // Active Signal Trade Plan Overlay
    if (overlays.tradePlan && signal && (signal.decision === 'BUY' || signal.decision === 'SELL')) {
      const drawLevel = (p: number, label: string, color: string) => {
        if (!p) return;
        const y = priceToY(p);
        if (y < padTop || y > padTop + chartH) return;
        ctx.strokeStyle = color;
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.moveTo(0, y);
        ctx.lineTo(chartW, y);
        ctx.stroke();
        ctx.fillStyle = color;
        ctx.fillRect(chartW + 2, y - 8, padRight - 4, 16);
        ctx.fillStyle = '#06070a';
        ctx.font = 'bold 10px JetBrains Mono, monospace';
        ctx.fillText(`${label} ${p.toFixed(1)}`, chartW + 5, y + 3);
      };
      drawLevel(signal.entryPrice, 'ENT', '#eab308');
      drawLevel(signal.stopLoss, 'SL', '#ef4444');
      drawLevel(signal.tp1, 'TP1', '#10b981');
      drawLevel(signal.tp2, 'TP2', '#34d399');
    }

    // Crosshair
    if (hoverInfo.price !== null && hoverInfo.x > 0 && hoverInfo.x < chartW) {
      ctx.setLineDash([3, 3]);
      ctx.strokeStyle = 'rgba(234, 179, 8, 0.45)';
      ctx.beginPath();
      ctx.moveTo(hoverInfo.x, padTop);
      ctx.lineTo(hoverInfo.x, padTop + chartH);
      ctx.moveTo(0, hoverInfo.y);
      ctx.lineTo(chartW, hoverInfo.y);
      ctx.stroke();
      ctx.setLineDash([]);
    }
  }, [candles, timeframe, indicators, analysis, signal, sessions, overlays, height, hoverInfo]);

  const handleWheel = (e: React.WheelEvent) => {
    e.preventDefault();
    const delta = e.deltaY > 0 ? 8 : -8;
    viewRef.current.visibleCount = Math.max(
      20,
      Math.min(Math.max(20, candles.length), viewRef.current.visibleCount + delta)
    );
    setHoverInfo((prev) => ({ ...prev }));
  };

  const handleMouseDown = (e: React.MouseEvent) => {
    dragRef.current = {
      dragging: true,
      startX: e.clientX,
      startOffset: viewRef.current.offsetFromEnd,
    };
  };

  const handleMouseMove = (e: React.MouseEvent) => {
    const rect = canvasRef.current?.getBoundingClientRect();
    if (!rect) return;
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;

    if (dragRef.current.dragging) {
      const dx = e.clientX - dragRef.current.startX;
      const candlesPerPx = viewRef.current.visibleCount / Math.max(1, rect.width - 76);
      const shift = Math.round(dx * candlesPerPx);
      viewRef.current.offsetFromEnd = Math.max(
        0,
        Math.min(
          Math.max(0, candles.length - viewRef.current.visibleCount),
          dragRef.current.startOffset + shift
        )
      );
    }

    const total = candles.length;
    const visibleCount = Math.max(20, Math.min(total, viewRef.current.visibleCount));
    const endIdx = total - viewRef.current.offsetFromEnd;
    const startIdx = Math.max(0, endIdx - visibleCount);
    const visible = candles.slice(startIdx, endIdx);
    const chartW = rect.width - 76;
    const idx = Math.floor((x / Math.max(1, chartW)) * visible.length);
    const candle = visible[idx] || null;
    setHoverInfo({ candle, price: candle?.close ?? null, x, y });
  };

  const handleMouseUp = () => {
    dragRef.current.dragging = false;
  };

  return (
    <div ref={containerRef} className="relative w-full select-none">
      {/* Live TradingView-style Indicator & OHLC HUD */}
      <div className="pointer-events-none absolute left-3 top-2 z-10 flex flex-wrap items-center gap-2.5 rounded bg-obsidian/90 px-2.5 py-1 text-[11px] font-mono border border-borderSubtle">
        <span className="text-gold font-bold">ZODICE · XAUUSD · {timeframe}</span>
        {hoverInfo.candle ? (
          <>
            <span className="text-slate-300">O {hoverInfo.candle.open.toFixed(2)}</span>
            <span className="text-bull-bright">H {hoverInfo.candle.high.toFixed(2)}</span>
            <span className="text-bear-bright">L {hoverInfo.candle.low.toFixed(2)}</span>
            <span className="text-white font-bold">C {hoverInfo.candle.close.toFixed(2)}</span>
          </>
        ) : (
          indicators && (
            <>
              {indicators.ema20 && <span className="text-sky-400">EMA20 {indicators.ema20.toFixed(1)}</span>}
              {indicators.ema50 && <span className="text-yellow-400">EMA50 {indicators.ema50.toFixed(1)}</span>}
              {indicators.rsi14 && <span className="text-purple-300">RSI {indicators.rsi14.toFixed(1)}</span>}
              {indicators.adx && <span className="text-emerald-300">ADX {indicators.adx.adx}</span>}
              {indicators.atr && <span className="text-slate-300">ATR {indicators.atr.toFixed(2)}</span>}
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
        onMouseLeave={() => {
          dragRef.current.dragging = false;
          setHoverInfo({ candle: null, price: null, x: 0, y: 0 });
        }}
        className="w-full cursor-crosshair rounded-lg border border-borderSubtle"
      />
    </div>
  );
};
