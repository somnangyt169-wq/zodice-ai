import React, { useEffect, useRef, useState } from 'react';
import type { Timeframe } from '../../shared/types';

interface TradingViewChartProps {
  timeframe: Timeframe;
  symbol?: string;
  timezone?: string;
  height?: number;
}

const TF_TO_TV: Record<Timeframe, string> = {
  D1: 'D',
  H4: '240',
  H1: '60',
  M30: '30',
  M15: '15',
  M5: '5',
  M1: '1',
};

export const TradingViewChart: React.FC<TradingViewChartProps> = ({
  timeframe,
  symbol = 'OANDA:XAUUSD',
  timezone = 'Asia/Bangkok',
  height = 380,
}) => {
  const outerRef = useRef<HTMLDivElement | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [size, setSize] = useState<{ w: number; h: number }>({ w: 0, h: height });

  useEffect(() => {
    const el = outerRef.current;
    if (!el) return;

    const measure = () => {
      const w = Math.max(240, Math.round(el.clientWidth || window.innerWidth));
      const h =
        w < 480
          ? Math.max(280, Math.min(height, 360))
          : w < 768
            ? Math.max(320, Math.min(height, 420))
            : height;
      setSize((prev) => (Math.abs(prev.w - w) > 8 || prev.h !== h ? { w, h } : prev));
    };

    measure();
    if (typeof ResizeObserver === 'undefined') {
      window.addEventListener('resize', measure);
      return () => window.removeEventListener('resize', measure);
    }
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [height]);

  useEffect(() => {
    const container = containerRef.current;
    if (!container || size.w <= 0) return;

    container.innerHTML = '';
    container.style.height = `${size.h}px`;
    container.style.width = '100%';

    const widgetDiv = document.createElement('div');
    widgetDiv.className = 'tradingview-widget-container__widget';
    widgetDiv.style.height = '100%';
    widgetDiv.style.width = '100%';
    container.appendChild(widgetDiv);

    const script = document.createElement('script');
    script.src =
      'https://s3.tradingview.com/external-embedding/embed-widget-advanced-chart.js';
    script.type = 'text/javascript';
    script.async = true;
    script.innerHTML = JSON.stringify({
      autosize: false,
      width: size.w,
      height: size.h,
      symbol,
      interval: TF_TO_TV[timeframe],
      timezone,
      theme: 'dark',
      style: '1',
      locale: 'en',
      backgroundColor: '#07090f',
      gridColor: 'rgba(30, 36, 51, 0.45)',
      allow_symbol_change: false,
      calendar: false,
      hide_top_toolbar: size.w < 480,
      hide_legend: false,
      hide_side_toolbar: size.w < 640,
      withdateranges: true,
      save_image: true,
      details: false,
      hotlist: false,
      watchlist: false,
      support_host: 'https://www.tradingview.com',
      studies: [
        { id: 'MASimple@tv-basicstudies', inputs: { length: 20 } },
        { id: 'MASimple@tv-basicstudies', inputs: { length: 50 } },
        { id: 'MASimple@tv-basicstudies', inputs: { length: 200 } },
        { id: 'VWAP@tv-basicstudies' },
        { id: 'Volume@tv-basicstudies' },
      ],
    });

    container.appendChild(script);

    return () => {
      container.innerHTML = '';
      container.style.height = '';
    };
  }, [timeframe, symbol, timezone, size.w, size.h]);

  return (
    <div
      ref={outerRef}
      className="w-full min-w-0 overflow-hidden rounded-xl border border-white/[0.1] bg-[#07090f]"
      style={{ height: `${size.h}px` }}
    >
      <div
        ref={containerRef}
        className="tradingview-widget-container"
        style={{ height: `${size.h}px`, width: '100%' }}
      />
    </div>
  );
};
