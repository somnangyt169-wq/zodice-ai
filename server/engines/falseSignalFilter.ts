import type {
  ConflictReport,
  FalseSignalReport,
  IndicatorSnapshot,
  SignalDecision,
  TickData,
  TimeframeAnalysis,
  UserPreferences,
} from '../../shared/types.js';

export interface FalseSignalInput {
  decision: SignalDecision;
  entryPrice: number;
  livePrice: number;
  rr1: number;
  atr: number;
  tick: TickData;
  h1: TimeframeAnalysis;
  m15: TimeframeAnalysis;
  m5: TimeframeAnalysis;
  m15Ind: IndicatorSnapshot | null;
  m5Ind: IndicatorSnapshot | null;
  conflict: ConflictReport;
  newsRisk: 'LOW' | 'MEDIUM' | 'HIGH' | 'EXTREME';
  preferences: UserPreferences;
}

/**
 * Extreme False-Signal Protection Engine.
 * Guards against fake breakouts, liquidity traps, weak BOS/CHoCH,
 * overextended late entries, weak momentum, poor R:R, wide spreads, and news spikes.
 */
export class FalseSignalFilter {
  public inspect(input: FalseSignalInput): FalseSignalReport {
    const triggers: string[] = [];
    const warnings: string[] = [];
    const isBuy = input.decision === 'BUY';

    // 1. Conflicting timeframes
    if (input.conflict.hasConflict) {
      triggers.push(`Timeframe conflict (${input.conflict.classification}): ${input.conflict.reason}`);
    }

    // 2. Abnormal spreads
    if (input.tick.spreadPoints > input.preferences.maxSpreadPoints) {
      triggers.push(`Abnormal spread: ${input.tick.spreadPoints} pts > ${input.preferences.maxSpreadPoints} pts.`);
    }

    // 3. News volatility
    if (input.newsRisk === 'EXTREME') {
      triggers.push('Extreme USD news window active.');
    } else if (input.newsRisk === 'HIGH') {
      warnings.push('High-impact USD news approaching — monitor for whipsaw.');
    }

    // 4. Poor R:R
    if (input.rr1 > 0 && input.rr1 < input.preferences.minRiskReward) {
      triggers.push(`Poor R:R (1:${input.rr1} < minimum 1:${input.preferences.minRiskReward}).`);
    }

    // 5. Overextended price / Late entry (> 2.0x ATR beyond 5M EMA20 — block chasing!)
    //    AND Falling-knife / counter-momentum guard (do not MARKET BUY below 5M EMA20 or against 5M momentum)
    const ema20 = input.m5Ind?.ema20;
    if (ema20 !== null && ema20 !== undefined && input.atr > 0) {
      const ext = isBuy ? input.entryPrice - ema20 : ema20 - input.entryPrice;
      if (ext > input.atr * 2.0) {
        triggers.push(`Chasing extended move (${ext.toFixed(2)} > 2.0x ATR from 5M EMA20) — wait for pullback.`);
      }
      if (ext < -input.atr * 0.25) {
        triggers.push(
          `Counter-trend 5M price (${input.entryPrice.toFixed(2)} vs 5M EMA20 ${ema20.toFixed(2)}) — wait for 5M reclaim.`
        );
      }
    }
    if (
      (isBuy && (input.m5.momentum === 'BEARISH' || input.m5.momentum === 'STRONG_BEAR')) ||
      (!isBuy && (input.m5.momentum === 'BULLISH' || input.m5.momentum === 'STRONG_BULL'))
    ) {
      triggers.push(`Opposing 5M momentum (${input.m5.momentum}) against ${input.decision} — wait for 5M turn.`);
    }

    // 6. Fake breakout / Liquidity trap check (< 0.45x ATR into unswept BSL/SSL)
    const targetLiqType = isBuy ? 'BSL' : 'SSL';
    const nearbyTarget = input.m15.liquidityLevels.find(
      (l) =>
        !l.swept &&
        l.type === targetLiqType &&
        (isBuy ? l.price > input.livePrice && l.price - input.livePrice < input.atr * 0.45 : l.price < input.livePrice && input.livePrice - l.price < input.atr * 0.45)
    );
    if (nearbyTarget) {
      triggers.push(`Liquidity trap blocked: ${nearbyTarget.label} is < 0.45x ATR ahead.`);
    }

    // 6b. Premium / Discount extreme chasing guard (block buying tops >80% or selling bottoms <20% unless ADX >= 28)
    const m15Adx = input.m15Ind?.adx?.adx ?? 20;
    const pd = input.m15.premiumDiscount;
    if (pd && pd.rangeHigh > pd.rangeLow) {
      const rangePos = (input.livePrice - pd.rangeLow) / (pd.rangeHigh - pd.rangeLow);
      if (m15Adx < 28 && isBuy && rangePos > 0.8) {
        triggers.push(`Chasing BUY in deep 15M PREMIUM (>80% of range, EQ ${pd.equilibrium}) — wait for pullback.`);
      } else if (m15Adx < 28 && !isBuy && rangePos < 0.2) {
        triggers.push(`Chasing SELL in deep 15M DISCOUNT (<20% of range, EQ ${pd.equilibrium}) — wait for pullback.`);
      } else if (isBuy && pd.currentZone === 'PREMIUM' && m15Adx < 26) {
        warnings.push(`BUY in 15M PREMIUM zone (EQ ${pd.equilibrium}) — monitor pullback risk.`);
      } else if (!isBuy && pd.currentZone === 'DISCOUNT' && m15Adx < 26) {
        warnings.push(`SELL in 15M DISCOUNT zone (EQ ${pd.equilibrium}) — monitor pullback risk.`);
      }
    }

    // 6c. Opposing unmitigated Order Block wall directly blocking the path to TP1
    const opposingObs = [...input.m15.orderBlocks, ...input.h1.orderBlocks].filter(
      (ob) => !ob.mitigated && ob.direction === (isBuy ? 'BEARISH' : 'BULLISH')
    );
    const blockingOb = opposingObs.find((ob) =>
      isBuy
        ? ob.bottom > input.livePrice && ob.bottom - input.livePrice < input.atr * 1.1
        : ob.top < input.livePrice && input.livePrice - ob.top < input.atr * 1.1
    );
    if (blockingOb) {
      triggers.push(
        `Opposing ${blockingOb.direction} OB (${blockingOb.bottom}–${blockingOb.top}) directly ahead — wait for breakout or mitigation.`
      );
    }

    // 7. Opposing 15M BOS in low-ADX chop & Weak BOS
    const m15Latest = input.m15.structureBreaks[input.m15.structureBreaks.length - 1];
    if (
      m15Latest &&
      m15Latest.type === 'BOS' &&
      ((isBuy && m15Latest.direction === 'BEARISH') || (!isBuy && m15Latest.direction === 'BULLISH')) &&
      m15Adx < 22
    ) {
      triggers.push(
        `Opposing 15M BOS (${m15Latest.direction}) in low-ADX chop (${m15Adx.toFixed(1)}) — wait for 15M structure reclaim.`
      );
    }
    if (m15Latest && !input.m15.displacementDetected && m15Adx < 16) {
      warnings.push(`Weak ${m15Latest.type} without displacement (ADX < 16).`);
    }

    // 8. Weak momentum / ranging chop
    if (
      m15Adx < 16 &&
      input.m15.momentum === 'NEUTRAL' &&
      !input.m5.displacementDetected
    ) {
      triggers.push(`Weak momentum: 15M ADX ${m15Adx.toFixed(1)} (< 16) with neutral momentum and no 5M displacement.`);
    }

    // 9. Intraday session trend & 15M EMA50 guard (prevent buying into a -0.45%+ intraday selloff below 15M EMA50)
    const dayPct = input.tick.dailyChangePercent ?? 0;
    const m15Ema50 = input.m15Ind?.ema50;
    if (m15Ema50 !== null && m15Ema50 !== undefined) {
      if (
        isBuy &&
        dayPct <= -0.45 &&
        input.livePrice < m15Ema50 &&
        (m15Latest?.direction !== 'BULLISH' || m15Adx < 24)
      ) {
        triggers.push(
          `Counter-session BUY blocked: Gold is ${dayPct.toFixed(2)}% today below 15M EMA50 (${m15Ema50.toFixed(2)}).`
        );
      } else if (
        !isBuy &&
        dayPct >= 0.45 &&
        input.livePrice > m15Ema50 &&
        (m15Latest?.direction !== 'BEARISH' || m15Adx < 24)
      ) {
        triggers.push(
          `Counter-session SELL blocked: Gold is +${dayPct.toFixed(2)}% today above 15M EMA50 (${m15Ema50.toFixed(2)}).`
        );
      }
    }

    // 10. 15M EMA20/EMA50 trend stack alignment & 5M RSI exhaustion guard
    const m15Ema20 = input.m15Ind?.ema20;
    if (
      m15Ema20 !== null &&
      m15Ema20 !== undefined &&
      m15Ema50 !== null &&
      m15Ema50 !== undefined
    ) {
      const hasStrongChoch =
        m15Latest?.type === 'CHoCH' &&
        input.m15.displacementDetected &&
        m15Adx >= 22 &&
        m15Latest.direction === (isBuy ? 'BULLISH' : 'BEARISH');
      if (isBuy && m15Ema20 < m15Ema50 && !hasStrongChoch) {
        triggers.push(
          `15M EMA stack bearish (EMA20 ${m15Ema20.toFixed(2)} < EMA50 ${m15Ema50.toFixed(2)}) — wait for bullish cross.`
        );
      } else if (!isBuy && m15Ema20 > m15Ema50 && !hasStrongChoch) {
        triggers.push(
          `15M EMA stack bullish (EMA20 ${m15Ema20.toFixed(2)} > EMA50 ${m15Ema50.toFixed(2)}) — wait for bearish cross.`
        );
      }
    }

    const m5Rsi = input.m5Ind?.rsi14;
    if (m5Rsi !== null && m5Rsi !== undefined) {
      if (isBuy && m5Rsi > 72) {
        triggers.push(`5M RSI overbought (${m5Rsi.toFixed(1)} > 72) — avoid buying exhaustion.`);
      } else if (!isBuy && m5Rsi < 28) {
        triggers.push(`5M RSI oversold (${m5Rsi.toFixed(1)} < 28) — avoid selling exhaustion.`);
      }
    }

    return {
      blocked: triggers.length > 0,
      triggers,
      warnings,
    };
  }
}
