import type {
  Candle,
  IndicatorConfig,
  IndicatorSnapshot,
  Timeframe,
} from '../../shared/types.js';
import { BASE_DEFAULT_PREFERENCES } from '../../shared/defaults.js';

export function calculateEmaSeries(values: number[], period: number): (number | null)[] {
  const result: (number | null)[] = new Array(values.length).fill(null);
  if (values.length < period || period <= 0) return result;

  let sum = 0;
  for (let i = 0; i < period; i++) {
    sum += values[i];
  }
  let prevEma = sum / period;
  result[period - 1] = Number(prevEma.toFixed(4));

  const k = 2 / (period + 1);
  for (let i = period; i < values.length; i++) {
    prevEma = values[i] * k + prevEma * (1 - k);
    result[i] = Number(prevEma.toFixed(4));
  }
  return result;
}

export function calculateRsiSeries(closes: number[], period = 14): (number | null)[] {
  const result: (number | null)[] = new Array(closes.length).fill(null);
  if (closes.length <= period) return result;

  let gainSum = 0;
  let lossSum = 0;
  for (let i = 1; i <= period; i++) {
    const diff = closes[i] - closes[i - 1];
    if (diff >= 0) gainSum += diff;
    else lossSum += Math.abs(diff);
  }

  let avgGain = gainSum / period;
  let avgLoss = lossSum / period;
  result[period] =
    avgLoss === 0 ? 100 : Number((100 - 100 / (1 + avgGain / avgLoss)).toFixed(2));

  for (let i = period + 1; i < closes.length; i++) {
    const diff = closes[i] - closes[i - 1];
    const gain = diff > 0 ? diff : 0;
    const loss = diff < 0 ? Math.abs(diff) : 0;
    avgGain = (avgGain * (period - 1) + gain) / period;
    avgLoss = (avgLoss * (period - 1) + loss) / period;
    result[i] =
      avgLoss === 0 ? 100 : Number((100 - 100 / (1 + avgGain / avgLoss)).toFixed(2));
  }

  return result;
}

export function calculateMacd(
  closes: number[],
  fast = 12,
  slow = 26,
  signalPeriod = 9
): { macd: number; signal: number; histogram: number } | null {
  if (closes.length < slow + signalPeriod) return null;
  const emaFast = calculateEmaSeries(closes, fast);
  const emaSlow = calculateEmaSeries(closes, slow);

  const macdLine: number[] = [];
  for (let i = 0; i < closes.length; i++) {
    const f = emaFast[i];
    const s = emaSlow[i];
    if (f !== null && s !== null) {
      macdLine.push(f - s);
    }
  }

  if (macdLine.length < signalPeriod) return null;
  const signalSeries = calculateEmaSeries(macdLine, signalPeriod);
  const lastMacd = macdLine[macdLine.length - 1];
  const lastSignal = signalSeries[signalSeries.length - 1];
  if (lastSignal === null) return null;

  return {
    macd: Number(lastMacd.toFixed(4)),
    signal: Number(lastSignal.toFixed(4)),
    histogram: Number((lastMacd - lastSignal).toFixed(4)),
  };
}

export function calculateAtrSeries(candles: Candle[], period = 14): (number | null)[] {
  const result: (number | null)[] = new Array(candles.length).fill(null);
  if (candles.length <= period) return result;

  const trs: number[] = [candles[0].high - candles[0].low];
  for (let i = 1; i < candles.length; i++) {
    const c = candles[i];
    const prevClose = candles[i - 1].close;
    const tr = Math.max(
      c.high - c.low,
      Math.abs(c.high - prevClose),
      Math.abs(c.low - prevClose)
    );
    trs.push(tr);
  }

  let atr = trs.slice(1, period + 1).reduce((a, b) => a + b, 0) / period;
  result[period] = Number(atr.toFixed(4));

  for (let i = period + 1; i < candles.length; i++) {
    atr = (atr * (period - 1) + trs[i]) / period;
    result[i] = Number(atr.toFixed(4));
  }
  return result;
}

export function calculateAdx(
  candles: Candle[],
  period = 14
): { adx: number; plusDi: number; minusDi: number } | null {
  if (candles.length < period * 2 + 1) return null;

  const plusDm: number[] = [];
  const minusDm: number[] = [];
  const tr: number[] = [];

  for (let i = 1; i < candles.length; i++) {
    const upMove = candles[i].high - candles[i - 1].high;
    const downMove = candles[i - 1].low - candles[i].low;
    plusDm.push(upMove > downMove && upMove > 0 ? upMove : 0);
    minusDm.push(downMove > upMove && downMove > 0 ? downMove : 0);
    tr.push(
      Math.max(
        candles[i].high - candles[i].low,
        Math.abs(candles[i].high - candles[i - 1].close),
        Math.abs(candles[i].low - candles[i - 1].close)
      )
    );
  }

  let smoothTr = tr.slice(0, period).reduce((a, b) => a + b, 0);
  let smoothPlus = plusDm.slice(0, period).reduce((a, b) => a + b, 0);
  let smoothMinus = minusDm.slice(0, period).reduce((a, b) => a + b, 0);

  const dxList: number[] = [];
  let lastPlusDi = 0;
  let lastMinusDi = 0;

  for (let i = period; i < tr.length; i++) {
    smoothTr = smoothTr - smoothTr / period + tr[i];
    smoothPlus = smoothPlus - smoothPlus / period + plusDm[i];
    smoothMinus = smoothMinus - smoothMinus / period + minusDm[i];

    lastPlusDi = smoothTr > 0 ? (smoothPlus / smoothTr) * 100 : 0;
    lastMinusDi = smoothTr > 0 ? (smoothMinus / smoothTr) * 100 : 0;
    const sumDi = lastPlusDi + lastMinusDi;
    const dx = sumDi > 0 ? (Math.abs(lastPlusDi - lastMinusDi) / sumDi) * 100 : 0;
    dxList.push(dx);
  }

  if (dxList.length < period) return null;
  let adx = dxList.slice(0, period).reduce((a, b) => a + b, 0) / period;
  for (let i = period; i < dxList.length; i++) {
    adx = (adx * (period - 1) + dxList[i]) / period;
  }

  return {
    adx: Number(adx.toFixed(2)),
    plusDi: Number(lastPlusDi.toFixed(2)),
    minusDi: Number(lastMinusDi.toFixed(2)),
  };
}

export function calculateBollingerSeries(
  closes: number[],
  period = 20,
  stdDev = 2
): {
  upper: (number | null)[];
  middle: (number | null)[];
  lower: (number | null)[];
} {
  const upper: (number | null)[] = new Array(closes.length).fill(null);
  const middle: (number | null)[] = new Array(closes.length).fill(null);
  const lower: (number | null)[] = new Array(closes.length).fill(null);

  if (closes.length < period) return { upper, middle, lower };

  for (let i = period - 1; i < closes.length; i++) {
    const slice = closes.slice(i - period + 1, i + 1);
    const mean = slice.reduce((a, b) => a + b, 0) / period;
    const variance =
      slice.reduce((sum, val) => sum + (val - mean) ** 2, 0) / period;
    const sd = Math.sqrt(variance);
    middle[i] = Number(mean.toFixed(2));
    upper[i] = Number((mean + stdDev * sd).toFixed(2));
    lower[i] = Number((mean - stdDev * sd).toFixed(2));
  }

  return { upper, middle, lower };
}

export function calculateVwapSeries(candles: Candle[]): (number | null)[] {
  const result: (number | null)[] = new Array(candles.length).fill(null);
  let cumPv = 0;
  let cumVol = 0;
  let currentDay = -1;

  for (let i = 0; i < candles.length; i++) {
    const c = candles[i];
    const day = Math.floor(c.time / 86400);
    if (day !== currentDay) {
      currentDay = day;
      cumPv = 0;
      cumVol = 0;
    }
    const vol = c.volume > 0 ? c.volume : 0;
    if (vol > 0) {
      const tp = (c.high + c.low + c.close) / 3;
      cumPv += tp * vol;
      cumVol += vol;
      result[i] = Number((cumPv / cumVol).toFixed(2));
    }
  }

  return result;
}

export class IndicatorEngine {
  private cache = new Map<string, { key: string; snapshot: IndicatorSnapshot }>();

  public compute(
    timeframe: Timeframe,
    candles: Candle[],
    config: IndicatorConfig = BASE_DEFAULT_PREFERENCES.indicators
  ): IndicatorSnapshot | null {
    if (candles.length === 0) return null;

    const last = candles[candles.length - 1];
    const cacheKey = `${candles.length}:${last.time}:${last.close}:${JSON.stringify(config)}`;
    const cached = this.cache.get(timeframe);
    if (cached && cached.key === cacheKey) {
      return cached.snapshot;
    }

    const closes = candles.map((c) => c.close);
    const lastIdx = candles.length - 1;

    const ema20Series = config.ema20.enabled
      ? calculateEmaSeries(closes, config.ema20.period)
      : new Array(candles.length).fill(null);
    const ema50Series = config.ema50.enabled
      ? calculateEmaSeries(closes, config.ema50.period)
      : new Array(candles.length).fill(null);
    const ema100Series = config.ema100.enabled
      ? calculateEmaSeries(closes, config.ema100.period)
      : new Array(candles.length).fill(null);
    const ema200Series = config.ema200.enabled
      ? calculateEmaSeries(closes, config.ema200.period)
      : new Array(candles.length).fill(null);

    const rsiSeries = config.rsi14.enabled
      ? calculateRsiSeries(closes, config.rsi14.period)
      : new Array(candles.length).fill(null);
    const macd = config.macd.enabled
      ? calculateMacd(closes, config.macd.fast, config.macd.slow, config.macd.signal)
      : null;
    const adx = config.adx.enabled ? calculateAdx(candles, config.adx.period) : null;
    const atrSeries = config.atr.enabled
      ? calculateAtrSeries(candles, config.atr.period)
      : new Array(candles.length).fill(null);
    const bb = config.bollinger.enabled
      ? calculateBollingerSeries(closes, config.bollinger.period, config.bollinger.stdDev)
      : {
          upper: new Array(candles.length).fill(null),
          middle: new Array(candles.length).fill(null),
          lower: new Array(candles.length).fill(null),
        };
    const vwapSeries = config.vwap.enabled
      ? calculateVwapSeries(candles)
      : new Array(candles.length).fill(null);

    const e20 = ema20Series[lastIdx];
    const e50 = ema50Series[lastIdx];
    const e100 = ema100Series[lastIdx];
    const e200 = ema200Series[lastIdx];

    const lastClose = candles[lastIdx].close;
    const prevE20 = lastIdx > 0 ? ema20Series[lastIdx - 1] : null;
    let emaAlignment: IndicatorSnapshot['emaAlignment'] = 'NEUTRAL';
    if (e20 !== null && e50 !== null) {
      if (e20 > e50 && lastClose >= e50 && (e100 === null || e50 > e100 || lastClose > e20)) {
        emaAlignment = 'BULLISH';
      } else if (e20 < e50 && lastClose <= e50 && (e100 === null || e50 < e100 || lastClose < e20)) {
        emaAlignment = 'BEARISH';
      } else if (lastClose < e20 && lastClose < e50 && prevE20 !== null && e20 < prevE20) {
        emaAlignment = 'BEARISH';
      } else if (lastClose > e20 && lastClose > e50 && prevE20 !== null && e20 > prevE20) {
        emaAlignment = 'BULLISH';
      } else {
        emaAlignment = 'MIXED';
      }
    }

    const bbUpper = bb.upper[lastIdx];
    const bbMid = bb.middle[lastIdx];
    const bbLower = bb.lower[lastIdx];

    const snapshot: IndicatorSnapshot = {
      timeframe,
      timestamp: Date.now(),
      ema20: e20 !== null ? Number(e20.toFixed(2)) : null,
      ema50: e50 !== null ? Number(e50.toFixed(2)) : null,
      ema100: e100 !== null ? Number(e100.toFixed(2)) : null,
      ema200: e200 !== null ? Number(e200.toFixed(2)) : null,
      rsi14: rsiSeries[lastIdx],
      macd,
      adx,
      atr: atrSeries[lastIdx] !== null ? Number(atrSeries[lastIdx]!.toFixed(2)) : null,
      bollinger:
        bbUpper !== null && bbMid !== null && bbLower !== null
          ? { upper: bbUpper, middle: bbMid, lower: bbLower }
          : null,
      vwap: vwapSeries[lastIdx],
      emaAlignment,
      series: {
        ema20: ema20Series,
        ema50: ema50Series,
        ema100: ema100Series,
        ema200: ema200Series,
        bollingerUpper: bb.upper,
        bollingerLower: bb.lower,
        vwap: vwapSeries,
      },
    };
    this.cache.set(timeframe, { key: cacheKey, snapshot });
    return snapshot;
  }
}
