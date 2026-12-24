import type {
  ConflictReport,
  IndicatorSnapshot,
  MarketRegimeClass,
  PredictiveScenarios,
  SignalDecision,
  Timeframe,
  TimeframeAnalysis,
} from '../../shared/types.js';

export interface ScenarioInput {
  livePrice: number;
  h1: TimeframeAnalysis | null;
  m30: TimeframeAnalysis | null;
  m15: TimeframeAnalysis | null;
  m5: TimeframeAnalysis | null;
  indicators: Record<Timeframe, IndicatorSnapshot | null>;
  regime: MarketRegimeClass;
  conflict: ConflictReport;
  decision: SignalDecision;
  invalidationPrice?: number;
}

/**
 * Predictive Market Scenario Engine.
 * Produces 3 mutually exclusive scenarios (PRIMARY, ALTERNATIVE, INVALIDATION)
 * whose probabilities always total exactly 100%, never claiming guarantees.
 */
export class PredictiveScenarioEngine {
  public generate(input: ScenarioInput): PredictiveScenarios {
    const { livePrice, h1, m30, m15, regime, conflict, decision, invalidationPrice } = input;
    const atr = input.indicators.M15?.atr ?? input.indicators.M30?.atr ?? input.indicators.H1?.atr ?? 3.5;

    const bslTargets = (m15?.liquidityLevels ?? [])
      .filter((l) => (l.type === 'BSL' || l.type === 'EQH') && l.price > livePrice)
      .sort((a, b) => a.price - b.price);
    const sslTargets = (m15?.liquidityLevels ?? [])
      .filter((l) => (l.type === 'SSL' || l.type === 'EQL') && l.price < livePrice)
      .sort((a, b) => b.price - a.price);

    const nextUpside = bslTargets[0]?.price ?? Number((livePrice + atr * 2.2).toFixed(2));
    const nextDownside = sslTargets[0]?.price ?? Number((livePrice - atr * 2.2).toFixed(2));

    const dominant: 'BULLISH' | 'BEARISH' | 'NEUTRAL' =
      decision === 'BUY'
        ? 'BULLISH'
        : decision === 'SELL'
          ? 'BEARISH'
          : conflict.dominantDirection !== 'NEUTRAL'
            ? conflict.dominantDirection
            : h1?.trend === 'BULLISH'
              ? 'BULLISH'
              : h1?.trend === 'BEARISH'
                ? 'BEARISH'
                : 'NEUTRAL';

    // Calibrate mutually exclusive probabilities dynamically from ADX, RSI stretch, and conflict state (always sums to 100%)
    const m15Adx = input.indicators.M15?.adx?.adx ?? 18;
    const m15Rsi = input.indicators.M15?.rsi14 ?? 50;
    const rsiStretched =
      (dominant === 'BULLISH' && m15Rsi >= 68) ||
      (dominant === 'BEARISH' && m15Rsi <= 32);
    const adxBoost = m15Adx >= 28 ? 6 : m15Adx >= 22 ? 3 : m15Adx < 16 ? -4 : 0;

    let primaryPct = 40;
    let altPct = 35;
    let invPct = 25;

    if (decision === 'BUY' || decision === 'SELL') {
      primaryPct = conflict.hasConflict ? 48 : 56 + adxBoost;
      altPct = rsiStretched ? 28 : 24;
    } else if (regime === 'RANGING' || regime === 'CONSOLIDATION') {
      primaryPct = 42;
      altPct = 36;
    } else if (conflict.hasConflict) {
      primaryPct = 42;
      altPct = 35;
    } else {
      primaryPct = 44 + adxBoost - (rsiStretched ? 4 : 0);
      altPct = rsiStretched ? 38 : 32;
    }

    primaryPct = Math.max(30, Math.min(68, Math.round(primaryPct)));
    altPct = Math.max(18, Math.min(48, Math.round(altPct)));
    invPct = 100 - primaryPct - altPct;
    if (invPct < 12) {
      const deficit = 12 - invPct;
      primaryPct = Math.max(30, primaryPct - deficit);
      invPct = 100 - primaryPct - altPct;
    }

    const invPrice =
      invalidationPrice && invalidationPrice > 0
        ? invalidationPrice
        : dominant === 'BULLISH'
          ? Number((livePrice - atr * 1.6).toFixed(2))
          : Number((livePrice + atr * 1.6).toFixed(2));

    if (dominant === 'BULLISH') {
      return {
        primary: {
          label: 'PRIMARY',
          title: 'Bullish Continuation Toward BSL Liquidity',
          direction: 'BULLISH',
          probabilityPct: primaryPct,
          targetOrTrigger: `Target $${nextUpside.toFixed(2)}`,
          rationale: `1H/30M bullish bias targeting buy-side liquidity at $${nextUpside.toFixed(2)} (${regime}).`,
        },
        alternative: {
          label: 'ALTERNATIVE',
          title: 'Pullback Into Discount / OTE Before Expansion',
          direction: 'NEUTRAL',
          probabilityPct: altPct,
          targetOrTrigger: `Retrace $${(m15?.oteZone?.sweetSpot705 ?? livePrice - atr).toFixed(2)}`,
          rationale: 'Temporary liquidity sweep below local SSL/FVG before resuming higher.',
        },
        invalidation: {
          label: 'INVALIDATION',
          title: 'Bearish Structural Break Below Support',
          direction: 'BEARISH',
          probabilityPct: invPct,
          targetOrTrigger: `Break below $${invPrice.toFixed(2)}`,
          rationale: `Full-body close below $${invPrice.toFixed(2)} invalidates bullish structure and shifts bias bearish.`,
        },
        calibrationNote: 'Scenario weights reflect structural alignment and regime context, not a guarantee.',
      };
    }

    if (dominant === 'BEARISH') {
      return {
        primary: {
          label: 'PRIMARY',
          title: 'Bearish Continuation Toward SSL Liquidity',
          direction: 'BEARISH',
          probabilityPct: primaryPct,
          targetOrTrigger: `Target $${nextDownside.toFixed(2)}`,
          rationale: `1H/30M bearish bias targeting sell-side liquidity at $${nextDownside.toFixed(2)} (${regime}).`,
        },
        alternative: {
          label: 'ALTERNATIVE',
          title: 'Pullback Into Premium / OTE Supply',
          direction: 'NEUTRAL',
          probabilityPct: altPct,
          targetOrTrigger: `Retrace $${(m15?.oteZone?.sweetSpot705 ?? livePrice + atr).toFixed(2)}`,
          rationale: 'Temporary squeeze into premium FVG/Order Block before continuing lower.',
        },
        invalidation: {
          label: 'INVALIDATION',
          title: 'Bullish Structural Break Above Resistance',
          direction: 'BULLISH',
          probabilityPct: invPct,
          targetOrTrigger: `Break above $${invPrice.toFixed(2)}`,
          rationale: `Full-body close above $${invPrice.toFixed(2)} invalidates bearish structure and shifts bias bullish.`,
        },
        calibrationNote: 'Scenario weights reflect structural alignment and regime context, not a guarantee.',
      };
    }

    return {
      primary: {
        label: 'PRIMARY',
        title: 'Range-Bound Equilibrium Rotation',
        direction: 'NEUTRAL',
        probabilityPct: primaryPct,
        targetOrTrigger: `$${nextDownside.toFixed(2)} – $${nextUpside.toFixed(2)}`,
        rationale: `${m30?.trend ?? h1?.trend ?? 'RANGING'} consolidation between SSL $${nextDownside.toFixed(2)} and BSL $${nextUpside.toFixed(2)}.`,
      },
      alternative: {
        label: 'ALTERNATIVE',
        title: 'Upside Liquidity Sweep & Displacement Breakout',
        direction: 'BULLISH',
        probabilityPct: altPct,
        targetOrTrigger: `Close > $${nextUpside.toFixed(2)}`,
        rationale: '1H/15M displacement close above BSL triggers bullish expansion.',
      },
      invalidation: {
        label: 'INVALIDATION',
        title: 'Downside Breakdown Below Range Low',
        direction: 'BEARISH',
        probabilityPct: invPct,
        targetOrTrigger: `Close < $${nextDownside.toFixed(2)}`,
        rationale: '1H/15M displacement close below SSL confirms bearish breakdown.',
      },
      calibrationNote: 'Scenario weights reflect structural alignment and regime context, not a guarantee.',
    };
  }
}
