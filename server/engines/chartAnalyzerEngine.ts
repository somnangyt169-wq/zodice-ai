import type {
  Candle,
  CandlestickPattern,
  FairValueGap,
  IndicatorSnapshot,
  LiquidityLevel,
  MarketCycle,
  OrderBlock,
  StructureBreak,
  SupportResistanceZone,
  SwingPoint,
  Timeframe,
  TimeframeAnalysis,
} from '../../shared/types.js';
import {
  computeLiquidityIntelligence,
  computeSessionContext,
  computeStructureIntelligence,
  computeSupplyDemandIntelligence,
  computeTrendIntelligence,
  computeVolatilityIntelligence,
  detectChartPatterns,
  detectExtendedCandlestickPatterns,
  detectRsiDivergence,
} from './advancedMarketAnalytics.js';

export class ChartAnalyzerEngine {
  public analyze(
    timeframe: Timeframe,
    rawCandles: Candle[],
    indicators: IndicatorSnapshot | null
  ): TimeframeAnalysis | null {
    // Use completed candles for confirmed structural analysis
    const completed = rawCandles.filter((c) => c.isComplete !== false);
    const candles = completed.length >= 20 ? completed : rawCandles;
    if (candles.length < 15) return null;

    const swings = this.detectSwings(candles, 3);
    const structureBreaks = this.detectStructureBreaks(candles, swings);
    const orderBlocks = this.detectOrderBlocks(candles, structureBreaks);
    const fvgs = this.detectFvgs(candles);
    const liquidityLevels = this.detectLiquidity(candles, swings);
    const srZones = this.detectSupportResistance(candles, swings);
    const rawPatterns = this.detectCandlestickPatterns(candles);
    const patterns = detectExtendedCandlestickPatterns(candles, rawPatterns);

    const lastCandle = candles[candles.length - 1];
    const recentSwings = swings.slice(-6);
    const hhCount = recentSwings.filter((s) => s.type === 'HH').length;
    const hlCount = recentSwings.filter((s) => s.type === 'HL').length;
    const lhCount = recentSwings.filter((s) => s.type === 'LH').length;
    const llCount = recentSwings.filter((s) => s.type === 'LL').length;

    const latestBreak = structureBreaks[structureBreaks.length - 1];
    const e20 = indicators?.ema20;
    const e50 = indicators?.ema50;
    const bullEma = e20 !== null && e20 !== undefined && e50 !== null && e50 !== undefined && e20 > e50 && lastCandle.close >= e50;
    const bearEma = e20 !== null && e20 !== undefined && e50 !== null && e50 !== undefined && e20 < e50 && lastCandle.close <= e50;

    // Momentum & displacement computed before trend so lagging EMAs never override live CHoCH + momentum
    const rsi = indicators?.rsi14 ?? 50;
    const hist = indicators?.macd?.histogram ?? 0;
    let momentum: TimeframeAnalysis['momentum'] = 'NEUTRAL';
    if (rsi >= 58 && hist > 0) momentum = 'STRONG_BULL';
    else if (rsi >= 50 && hist >= 0) momentum = 'BULLISH';
    else if (rsi <= 42 && hist < 0) momentum = 'STRONG_BEAR';
    else if (rsi <= 50 && hist <= 0) momentum = 'BEARISH';

    let trend: TimeframeAnalysis['trend'] = 'RANGING';
    const priceBelowEmas = e20 !== null && e20 !== undefined && lastCandle.close < e20 && (e50 === null || e50 === undefined || lastCandle.close < e50);
    const priceAboveEmas = e20 !== null && e20 !== undefined && lastCandle.close > e20 && (e50 === null || e50 === undefined || lastCandle.close > e50);

    if (
      (latestBreak?.direction === 'BEARISH' &&
        (momentum === 'BEARISH' || momentum === 'STRONG_BEAR' || priceBelowEmas)) ||
      (momentum === 'STRONG_BEAR' && priceBelowEmas)
    ) {
      trend = 'BEARISH';
    } else if (
      (latestBreak?.direction === 'BULLISH' &&
        (momentum === 'BULLISH' || momentum === 'STRONG_BULL' || priceAboveEmas)) ||
      (momentum === 'STRONG_BULL' && priceAboveEmas)
    ) {
      trend = 'BULLISH';
    } else if (
      momentum !== 'STRONG_BEAR' &&
      !priceBelowEmas &&
      ((hhCount + hlCount > lhCount + llCount && latestBreak?.direction === 'BULLISH') ||
        (indicators?.emaAlignment === 'BULLISH' && momentum !== 'BEARISH') ||
        (bullEma && lastCandle.close > (e20 ?? lastCandle.close - 1)))
    ) {
      trend = 'BULLISH';
    } else if (
      momentum !== 'STRONG_BULL' &&
      !priceAboveEmas &&
      ((lhCount + llCount > hhCount + hlCount && latestBreak?.direction === 'BEARISH') ||
        (indicators?.emaAlignment === 'BEARISH' && momentum !== 'BULLISH') ||
        (bearEma && lastCandle.close < (e20 ?? lastCandle.close + 1)))
    ) {
      trend = 'BEARISH';
    }

    // Premium / Discount from major swing range
    const last40 = candles.slice(-40);
    const rangeHigh = Math.max(...last40.map((c) => c.high));
    const rangeLow = Math.min(...last40.map((c) => c.low));
    const equilibrium = Number(((rangeHigh + rangeLow) / 2).toFixed(2));
    const currentZone =
      lastCandle.close > equilibrium + (rangeHigh - rangeLow) * 0.05
        ? 'PREMIUM'
        : lastCandle.close < equilibrium - (rangeHigh - rangeLow) * 0.05
          ? 'DISCOUNT'
          : 'EQUILIBRIUM';

    // Volatility via ATR (scaled per timeframe so normal 30M/1H Gold ranges aren't flagged EXTREME)
    let volatility: TimeframeAnalysis['volatility'] = 'NORMAL';
    if (indicators?.atr !== null && indicators?.atr !== undefined) {
      const atrRatio = indicators.atr / lastCandle.close;
      const extremeByTf: Record<Timeframe, number> = {
        M1: 0.0018,
        M5: 0.0035,
        M15: 0.0055,
        M30: 0.0075,
        H1: 0.0095,
        H4: 0.015,
        D1: 0.024,
      };
      const highByTf: Record<Timeframe, number> = {
        M1: 0.001,
        M5: 0.0018,
        M15: 0.0028,
        M30: 0.0038,
        H1: 0.005,
        H4: 0.0085,
        D1: 0.014,
      };
      const lowByTf: Record<Timeframe, number> = {
        M1: 0.00025,
        M5: 0.0005,
        M15: 0.0007,
        M30: 0.0009,
        H1: 0.0012,
        H4: 0.002,
        D1: 0.0035,
      };
      if (atrRatio > extremeByTf[timeframe]) volatility = 'EXTREME';
      else if (atrRatio > highByTf[timeframe]) volatility = 'HIGH';
      else if (atrRatio < lowByTf[timeframe]) volatility = 'LOW';
    }

    // Bias determination (supports momentum OR clean trend + structure break)
    let bias: TimeframeAnalysis['bias'] = 'WAIT';
    if (
      trend === 'BULLISH' &&
      ((momentum === 'BULLISH' || momentum === 'STRONG_BULL') ||
        (latestBreak?.direction === 'BULLISH' && rsi >= 48))
    ) {
      bias = 'BUY';
    } else if (
      trend === 'BEARISH' &&
      ((momentum === 'BEARISH' || momentum === 'STRONG_BEAR') ||
        (latestBreak?.direction === 'BEARISH' && rsi <= 52))
    ) {
      bias = 'SELL';
    }

    const atr = indicators?.atr ?? Math.max(0.5, (rangeHigh - rangeLow) * 0.08);
    const displacement = this.detectDisplacement(candles, atr);
    const oteZone = this.computeOteZone(trend, rangeHigh, rangeLow, lastCandle.close);
    const marketCycle = this.classifyMarketCycle(trend, volatility, momentum, currentZone, structureBreaks);
    const rsiDivergence = detectRsiDivergence(candles, swings);
    const trendIntelligence = computeTrendIntelligence({
      candles,
      trend,
      momentum,
      indicators,
      structureBreaks,
      divergence: rsiDivergence,
    });
    const structureIntelligence = computeStructureIntelligence({
      candles,
      swings,
      structureBreaks,
      displacementDetected: displacement.detected,
      displacementDirection: displacement.direction,
      trend,
    });
    const liquidityIntelligence = computeLiquidityIntelligence({
      candles,
      liquidityLevels,
      lastClose: lastCandle.close,
    });
    const supplyDemandZones = computeSupplyDemandIntelligence(candles, srZones);
    const volatilityIntelligence = computeVolatilityIntelligence(candles, indicators, volatility);
    const chartPatterns = detectChartPatterns(candles, swings, atr);
    const sessionContext = computeSessionContext(candles);
    const lastRaw = rawCandles[rawCandles.length - 1];
    const dataFreshness = lastRaw?.isComplete === false ? 'FORMING' : 'CONFIRMED';

    const summary = `${timeframe} Trend: ${trend} | Bias: ${bias} | Structure: ${
      latestBreak ? `${latestBreak.type} (${latestBreak.direction})` : 'Consolidating'
    } | Zone: ${currentZone} (EQ ${equilibrium}) | Momentum: ${momentum}${
      displacement.detected ? ` | Displacement: ${displacement.direction}` : ''
    }`;

    return {
      timeframe,
      timestamp: Date.now(),
      candleCount: candles.length,
      lastCandleTime: lastCandle.time,
      lastCandleClose: lastCandle.close,
      trend,
      bias,
      volatility,
      momentum,
      marketCycle,
      displacementDetected: displacement.detected,
      displacementDirection: displacement.direction,
      oteZone,
      premiumDiscount: {
        rangeHigh: Number(rangeHigh.toFixed(2)),
        rangeLow: Number(rangeLow.toFixed(2)),
        equilibrium,
        currentZone,
      },
      swings,
      structureBreaks,
      orderBlocks,
      fvgs,
      liquidityLevels,
      srZones,
      patterns,
      summary,
      trendIntelligence,
      structureIntelligence,
      liquidityIntelligence,
      supplyDemandZones,
      volatilityIntelligence,
      chartPatterns,
      sessionContext,
      rsiDivergence,
      dataFreshness,
    };
  }

  private detectSwings(candles: Candle[], lookback = 3): SwingPoint[] {
    const rawHighs: { index: number; time: number; price: number }[] = [];
    const rawLows: { index: number; time: number; price: number }[] = [];

    for (let i = lookback; i < candles.length - lookback; i++) {
      let isHigh = true;
      let isLow = true;
      for (let j = 1; j <= lookback; j++) {
        if (candles[i].high <= candles[i - j].high || candles[i].high <= candles[i + j].high) {
          isHigh = false;
        }
        if (candles[i].low >= candles[i - j].low || candles[i].low >= candles[i + j].low) {
          isLow = false;
        }
      }
      if (isHigh) {
        rawHighs.push({ index: i, time: candles[i].time, price: candles[i].high });
      }
      if (isLow) {
        rawLows.push({ index: i, time: candles[i].time, price: candles[i].low });
      }
    }

    const points: SwingPoint[] = [];
    for (let i = 0; i < rawHighs.length; i++) {
      const curr = rawHighs[i];
      const prev = rawHighs[i - 1];
      points.push({
        index: curr.index,
        time: curr.time,
        price: curr.price,
        type: prev ? (curr.price > prev.price ? 'HH' : 'LH') : 'HIGH',
      });
    }
    for (let i = 0; i < rawLows.length; i++) {
      const curr = rawLows[i];
      const prev = rawLows[i - 1];
      points.push({
        index: curr.index,
        time: curr.time,
        price: curr.price,
        type: prev ? (curr.price > prev.price ? 'HL' : 'LL') : 'LOW',
      });
    }

    return points.sort((a, b) => a.index - b.index);
  }

  private detectStructureBreaks(candles: Candle[], swings: SwingPoint[]): StructureBreak[] {
    const breaks: StructureBreak[] = [];
    let currentTrend: 'BULLISH' | 'BEARISH' | null = null;
    let lastHigh: SwingPoint | null = null;
    let lastLow: SwingPoint | null = null;

    let swingIdx = 0;
    for (let i = 0; i < candles.length; i++) {
      while (swingIdx < swings.length && swings[swingIdx].index <= i - 1) {
        const s = swings[swingIdx];
        if (s.type === 'HH' || s.type === 'LH' || s.type === 'HIGH') lastHigh = s;
        if (s.type === 'HL' || s.type === 'LL' || s.type === 'LOW') lastLow = s;
        swingIdx++;
      }

      const c = candles[i];
      if (lastHigh && c.close > lastHigh.price) {
        const type: StructureBreak['type'] =
          currentTrend === 'BEARISH' ? 'CHoCH' : 'BOS';
        currentTrend = 'BULLISH';
        breaks.push({
          type,
          direction: 'BULLISH',
          time: c.time,
          price: lastHigh.price,
          brokenLevelTime: lastHigh.time,
          description: `${type} Bullish above ${lastHigh.price.toFixed(2)}`,
        });
        lastHigh = null;
      } else if (lastLow && c.close < lastLow.price) {
        const type: StructureBreak['type'] =
          currentTrend === 'BULLISH' ? 'CHoCH' : 'BOS';
        currentTrend = 'BEARISH';
        breaks.push({
          type,
          direction: 'BEARISH',
          time: c.time,
          price: lastLow.price,
          brokenLevelTime: lastLow.time,
          description: `${type} Bearish below ${lastLow.price.toFixed(2)}`,
        });
        lastLow = null;
      }
    }

    return breaks.slice(-12);
  }

  private detectOrderBlocks(candles: Candle[], breaks: StructureBreak[]): OrderBlock[] {
    const obs: OrderBlock[] = [];
    for (const brk of breaks) {
      const brkIdx = candles.findIndex((c) => c.time === brk.time);
      if (brkIdx < 3) continue;

      for (let i = brkIdx - 1; i >= Math.max(0, brkIdx - 8); i--) {
        const c = candles[i];
        if (brk.direction === 'BULLISH' && c.close < c.open) {
          const future = candles.slice(brkIdx + 1);
          const mitigated = future.some((f) => f.low <= c.high);
          // Breaker block: bullish OB closed decisively below its low -> flips bearish
          const brokenThrough = future.some((f) => f.close < c.low);
          obs.push({
            id: `ob_bull_${c.time}`,
            direction: brokenThrough ? 'BEARISH' : 'BULLISH',
            top: Number(c.high.toFixed(2)),
            bottom: Number(c.low.toFixed(2)),
            startTime: c.time,
            endTime: candles[candles.length - 1].time,
            mitigated,
            blockType: brokenThrough ? 'BREAKER' : mitigated ? 'MITIGATION' : 'ORDER_BLOCK',
          });
          break;
        }
        if (brk.direction === 'BEARISH' && c.close > c.open) {
          const future = candles.slice(brkIdx + 1);
          const mitigated = future.some((f) => f.high >= c.low);
          // Breaker block: bearish OB closed decisively above its high -> flips bullish
          const brokenThrough = future.some((f) => f.close > c.high);
          obs.push({
            id: `ob_bear_${c.time}`,
            direction: brokenThrough ? 'BULLISH' : 'BEARISH',
            top: Number(c.high.toFixed(2)),
            bottom: Number(c.low.toFixed(2)),
            startTime: c.time,
            endTime: candles[candles.length - 1].time,
            mitigated,
            blockType: brokenThrough ? 'BREAKER' : mitigated ? 'MITIGATION' : 'ORDER_BLOCK',
          });
          break;
        }
      }
    }
    return obs.slice(-8);
  }

  private detectFvgs(candles: Candle[]): FairValueGap[] {
    const fvgs: FairValueGap[] = [];
    for (let i = 2; i < candles.length; i++) {
      const c0 = candles[i - 2];
      const c2 = candles[i];

      // Bullish FVG: c2.low > c0.high
      if (c2.low > c0.high) {
        const future = candles.slice(i + 1);
        const filled = future.some((f) => f.low <= c0.high);
        const inverted = future.some((f) => f.close < c0.high);
        fvgs.push({
          id: `fvg_bull_${c2.time}`,
          direction: inverted ? 'BEARISH' : 'BULLISH',
          top: Number(c2.low.toFixed(2)),
          bottom: Number(c0.high.toFixed(2)),
          time: c2.time,
          filled,
          inverse: inverted,
        });
      }
      // Bearish FVG: c2.high < c0.low
      if (c2.high < c0.low) {
        const future = candles.slice(i + 1);
        const filled = future.some((f) => f.high >= c0.low);
        const inverted = future.some((f) => f.close > c0.low);
        fvgs.push({
          id: `fvg_bear_${c2.time}`,
          direction: inverted ? 'BULLISH' : 'BEARISH',
          top: Number(c0.low.toFixed(2)),
          bottom: Number(c2.high.toFixed(2)),
          time: c2.time,
          filled,
          inverse: inverted,
        });
      }
    }
    // Keep unfilled FVGs + recent Inverse FVGs (IFVGs)
    return fvgs.filter((f) => !f.filled || f.inverse).slice(-10);
  }

  private detectLiquidity(candles: Candle[], swings: SwingPoint[]): LiquidityLevel[] {
    const levels: LiquidityLevel[] = [];
    const highs = swings.filter((s) => s.type === 'HH' || s.type === 'LH' || s.type === 'HIGH');
    const lows = swings.filter((s) => s.type === 'HL' || s.type === 'LL' || s.type === 'LOW');

    for (const h of highs.slice(-5)) {
      const future = candles.filter((c) => c.time > h.time);
      const sweepIdx = future.findIndex((c) => c.high > h.price && c.close < h.price);
      const breakoutIdx = future.findIndex((c) => c.close > h.price);
      const sweptCandle = sweepIdx >= 0 ? future[sweepIdx] : undefined;
      const isSweep = sweepIdx >= 0 && (breakoutIdx < 0 || sweepIdx <= breakoutIdx);
      const sweepType: LiquidityLevel['sweepType'] = isSweep
        ? 'SWEEP'
        : breakoutIdx >= 0
          ? 'BREAKOUT'
          : 'NONE';
      levels.push({
        id: `bsl_${h.time}`,
        type: 'BSL',
        price: Number(h.price.toFixed(2)),
        time: h.time,
        swept: isSweep,
        sweptTime: sweptCandle?.time,
        sweepType,
        rejectionConfirmed: isSweep,
        label: `BSL ${h.price.toFixed(2)}${isSweep ? ' (SWEPT)' : sweepType === 'BREAKOUT' ? ' (BROKEN)' : ''}`,
      });
    }

    for (const l of lows.slice(-5)) {
      const future = candles.filter((c) => c.time > l.time);
      const sweepIdx = future.findIndex((c) => c.low < l.price && c.close > l.price);
      const breakoutIdx = future.findIndex((c) => c.close < l.price);
      const sweptCandle = sweepIdx >= 0 ? future[sweepIdx] : undefined;
      const isSweep = sweepIdx >= 0 && (breakoutIdx < 0 || sweepIdx <= breakoutIdx);
      const sweepType: LiquidityLevel['sweepType'] = isSweep
        ? 'SWEEP'
        : breakoutIdx >= 0
          ? 'BREAKOUT'
          : 'NONE';
      levels.push({
        id: `ssl_${l.time}`,
        type: 'SSL',
        price: Number(l.price.toFixed(2)),
        time: l.time,
        swept: isSweep,
        sweptTime: sweptCandle?.time,
        sweepType,
        rejectionConfirmed: isSweep,
        label: `SSL ${l.price.toFixed(2)}${isSweep ? ' (SWEPT)' : sweepType === 'BREAKOUT' ? ' (BROKEN)' : ''}`,
      });
    }

    // Equal Highs / Equal Lows within 0.80 price tolerance
    for (let i = 1; i < highs.length; i++) {
      if (Math.abs(highs[i].price - highs[i - 1].price) <= 0.8) {
        levels.push({
          id: `eqh_${highs[i].time}`,
          type: 'EQH',
          price: Number(((highs[i].price + highs[i - 1].price) / 2).toFixed(2)),
          time: highs[i].time,
          swept: false,
          label: `EQH ${highs[i].price.toFixed(2)}`,
        });
      }
    }
    for (let i = 1; i < lows.length; i++) {
      if (Math.abs(lows[i].price - lows[i - 1].price) <= 0.8) {
        levels.push({
          id: `eql_${lows[i].time}`,
          type: 'EQL',
          price: Number(((lows[i].price + lows[i - 1].price) / 2).toFixed(2)),
          time: lows[i].time,
          swept: false,
          label: `EQL ${lows[i].price.toFixed(2)}`,
        });
      }
    }

    return levels.slice(-14);
  }

  private detectSupportResistance(
    candles: Candle[],
    swings: SwingPoint[]
  ): SupportResistanceZone[] {
    const zones: SupportResistanceZone[] = [];
    const currentClose = candles[candles.length - 1].close;
    const recent = swings.slice(-12);

    for (const s of recent) {
      const existing = zones.find((z) => Math.abs((z.top + z.bottom) / 2 - s.price) <= 2.0);
      if (existing) {
        existing.touches += 1;
        existing.strength = Math.min(100, existing.strength + 20);
        existing.top = Number(Math.max(existing.top, s.price + 0.6).toFixed(2));
        existing.bottom = Number(Math.min(existing.bottom, s.price - 0.6).toFixed(2));
      } else {
        zones.push({
          id: `sr_${s.time}`,
          type: s.price >= currentClose ? 'RESISTANCE' : 'SUPPORT',
          top: Number((s.price + 0.6).toFixed(2)),
          bottom: Number((s.price - 0.6).toFixed(2)),
          strength: 40,
          touches: 1,
        });
      }
    }
    return zones.sort((a, b) => b.strength - a.strength).slice(0, 6);
  }

  private detectCandlestickPatterns(candles: Candle[]): CandlestickPattern[] {
    const patterns: CandlestickPattern[] = [];
    for (let i = Math.max(1, candles.length - 10); i < candles.length; i++) {
      const prev = candles[i - 1];
      const curr = candles[i];
      const body = Math.abs(curr.close - curr.open);
      const range = curr.high - curr.low;
      if (range === 0) continue;

      const upperWick = curr.high - Math.max(curr.open, curr.close);
      const lowerWick = Math.min(curr.open, curr.close) - curr.low;

      if (
        prev.close < prev.open &&
        curr.close > curr.open &&
        curr.close > prev.open &&
        curr.open < prev.close
      ) {
        patterns.push({ name: 'Bullish Engulfing', direction: 'BULLISH', time: curr.time, index: i });
      } else if (
        prev.close > prev.open &&
        curr.close < curr.open &&
        curr.close < prev.open &&
        curr.open > prev.close
      ) {
        patterns.push({ name: 'Bearish Engulfing', direction: 'BEARISH', time: curr.time, index: i });
      } else if (lowerWick > body * 2.2 && upperWick < body * 0.6) {
        patterns.push({ name: 'Bullish Pin Bar', direction: 'BULLISH', time: curr.time, index: i });
      } else if (upperWick > body * 2.2 && lowerWick < body * 0.6) {
        patterns.push({ name: 'Bearish Pin Bar', direction: 'BEARISH', time: curr.time, index: i });
      } else if (curr.high < prev.high && curr.low > prev.low) {
        patterns.push({ name: 'Inside Bar', direction: 'NEUTRAL', time: curr.time, index: i });
      } else if (curr.high > prev.high && curr.low < prev.low && body / range >= 0.5) {
        patterns.push({
          name: 'Outside Bar',
          direction: curr.close > curr.open ? 'BULLISH' : 'BEARISH',
          time: curr.time,
          index: i,
        });
      } else if (lowerWick / range >= 0.55) {
        patterns.push({ name: 'Bullish Wick Rejection', direction: 'BULLISH', time: curr.time, index: i });
      } else if (upperWick / range >= 0.55) {
        patterns.push({ name: 'Bearish Wick Rejection', direction: 'BEARISH', time: curr.time, index: i });
      } else if (body / range < 0.12) {
        patterns.push({ name: 'Doji', direction: 'NEUTRAL', time: curr.time, index: i });
      }
    }

    // Consecutive directional candle exhaustion check (4+ consecutive candles in same direction)
    if (candles.length >= 5) {
      const last4 = candles.slice(-4);
      const last = last4[last4.length - 1];
      if (last4.every((c) => c.close > c.open)) {
        patterns.push({ name: '4-Bar Bullish Momentum', direction: 'BULLISH', time: last.time, index: candles.length - 1 });
      } else if (last4.every((c) => c.close < c.open)) {
        patterns.push({ name: '4-Bar Bearish Momentum', direction: 'BEARISH', time: last.time, index: candles.length - 1 });
      }
    }

    return patterns.slice(-6);
  }

  private detectDisplacement(
    candles: Candle[],
    atr: number
  ): { detected: boolean; direction: 'BULLISH' | 'BEARISH' | 'NONE' } {
    const recent = candles.slice(-6);
    for (let i = recent.length - 1; i >= 0; i--) {
      const c = recent[i];
      const body = Math.abs(c.close - c.open);
      const range = Math.max(0.01, c.high - c.low);
      if (body >= atr * 1.45 && body / range >= 0.65) {
        return {
          detected: true,
          direction: c.close > c.open ? 'BULLISH' : 'BEARISH',
        };
      }
    }
    return { detected: false, direction: 'NONE' };
  }

  private computeOteZone(
    trend: TimeframeAnalysis['trend'],
    rangeHigh: number,
    rangeLow: number,
    lastClose: number
  ): TimeframeAnalysis['oteZone'] {
    const span = rangeHigh - rangeLow;
    if (span <= 0.5 || (trend !== 'BULLISH' && trend !== 'BEARISH')) return null;

    if (trend === 'BULLISH') {
      // Retracement down from rangeHigh into 0.618-0.786 of [rangeLow, rangeHigh]
      const high = Number((rangeHigh - span * 0.618).toFixed(2));
      const low = Number((rangeHigh - span * 0.786).toFixed(2));
      const sweetSpot705 = Number((rangeHigh - span * 0.705).toFixed(2));
      return {
        low,
        high,
        sweetSpot705,
        direction: 'BULLISH',
        inOteZone: lastClose >= low && lastClose <= high,
      };
    }

    // Bearish: retracement up from rangeLow into 0.618-0.786
    const low = Number((rangeLow + span * 0.618).toFixed(2));
    const high = Number((rangeLow + span * 0.786).toFixed(2));
    const sweetSpot705 = Number((rangeLow + span * 0.705).toFixed(2));
    return {
      low,
      high,
      sweetSpot705,
      direction: 'BEARISH',
      inOteZone: lastClose >= low && lastClose <= high,
    };
  }

  private classifyMarketCycle(
    trend: TimeframeAnalysis['trend'],
    volatility: TimeframeAnalysis['volatility'],
    momentum: TimeframeAnalysis['momentum'],
    zone: 'PREMIUM' | 'DISCOUNT' | 'EQUILIBRIUM',
    breaks: StructureBreak[]
  ): MarketCycle {
    const latest = breaks[breaks.length - 1];
    if (trend === 'RANGING') {
      return volatility === 'LOW' ? 'CONSOLIDATION' : 'ACCUMULATION';
    }
    if (trend === 'BULLISH') {
      if (latest?.type === 'CHoCH' && latest.direction === 'BEARISH') return 'DISTRIBUTION';
      if (zone === 'DISCOUNT' && momentum === 'NEUTRAL') return 'ACCUMULATION';
      return 'MARKUP';
    }
    if (trend === 'BEARISH') {
      if (latest?.type === 'CHoCH' && latest.direction === 'BULLISH') return 'ACCUMULATION';
      if (zone === 'PREMIUM' && momentum === 'NEUTRAL') return 'DISTRIBUTION';
      return 'MARKDOWN';
    }
    return 'CONSOLIDATION';
  }
}
