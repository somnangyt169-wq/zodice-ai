import React, { useEffect, useRef } from 'react';
import type { Timeframe } from '../../shared/types';

interface TradingViewChartProps {
  timeframe: Timeframe;
  symbol?: string;
  height?: number;
}

const TF_TO_TV: Record<Timeframe, string> = {
  D1: 'D',
  H4: '240',
  H1: '60',
  M30: '30',
  M15: '15',
  M5: '5',
  M1: '1', // 1-minute resolution
};

export const TradingViewChart: React.FC<TradingViewChartProps> = ({
  timeframe,
  symbol = 'OANDA:XAUUSD',
  height = 300,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    // Use actual container width for a pixel-perfect fit
    const w = container.clientWidth || window.innerWidth;

    container.innerHTML = '';

    // Outer wrapper — must be sized BEFORE the script runs
    container.style.height = `${height}px`;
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
    // autosize MUST be false — pass explicit pixel dimensions so the widget fills the container
    script.innerHTML = JSON.stringify({
      autosize: false,
      width: w,
      height,
      symbol,
      interval: TF_TO_TV[timeframe],
      timezone: 'Asia/Bangkok',
      theme: 'dark',
      style: '1',
      locale: 'en',
      backgroundColor: '#07090f',
      gridColor: 'rgba(30, 36, 51, 0.45)',
      allow_symbol_change: false,
      calendar: false,
      hide_top_toolbar: false,
      hide_legend: false,
      hide_side_toolbar: false,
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
  }, [timeframe, symbol, height]);

  return (
    <div
      className="w-full overflow-hidden rounded-lg border border-borderSubtle bg-[#07090f]"
      style={{ height: `${height}px` }}
    >
      <div
        ref={containerRef}
        className="tradingview-widget-container"
        style={{ height: `${height}px`, width: '100%' }}
      />
    </div>
  );
};
