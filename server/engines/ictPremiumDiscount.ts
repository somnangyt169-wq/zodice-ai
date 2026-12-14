import type {
  SignalDecision,
  Timeframe,
  TimeframeAnalysis,
} from '../../shared/types.js';

export type PremiumDiscountZone = 'PREMIUM' | 'DISCOUNT' | 'EQUILIBRIUM';

export interface PremiumDiscountGateResult {
  passed: boolean;
  zone: PremiumDiscountZone;
  rangeHigh: number | null;
  rangeLow: number | null;
  equilibrium: number | null;
  rangePct: number | null;
  reason: string | null;
  reasonKm: string | null;
}

/**
 * ICT Premium / Discount & 50% Equilibrium Gate:
 * - Dealing Range High = 100%, Equilibrium = 50%, Low = 0%
 * - BUY only allowed in DISCOUNT (< 47% or M15 currentZone === 'DISCOUNT')
 * - SELL only allowed in PREMIUM (> 53% or M15 currentZone === 'PREMIUM')
 * - Near 50% Equilibrium (47%–53%) -> WAIT (avoid chasing entries)
 */
export function evaluatePremiumDiscountGate(params: {
  decision: SignalDecision;
  entryPrice: number;
  analyses: Record<Timeframe, TimeframeAnalysis | null>;
}): PremiumDiscountGateResult {
  const { decision, entryPrice, analyses } = params;
  const pd = analyses.M15?.premiumDiscount ?? analyses.M30?.premiumDiscount ?? analyses.H1?.premiumDiscount;

  if (!pd || pd.rangeHigh <= pd.rangeLow || entryPrice <= 0) {
    return {
      passed: decision !== 'BUY' && decision !== 'SELL',
      zone: 'EQUILIBRIUM',
      rangeHigh: pd?.rangeHigh ?? null,
      rangeLow: pd?.rangeLow ?? null,
      equilibrium: pd?.equilibrium ?? null,
      rangePct: null,
      reason: decision === 'BUY' || decision === 'SELL'
        ? 'Dealing range unavailable — WAIT for confirmed swing range.'
        : null,
      reasonKm: decision === 'BUY' || decision === 'SELL'
        ? 'មិនមាន Dealing Range ច្បាស់ — រង់ចាំ (WAIT)។'
        : null,
    };
  }

  const span = pd.rangeHigh - pd.rangeLow;
  const rawPct = ((entryPrice - pd.rangeLow) / span) * 100;
  const rangePct = Number(Math.max(0, Math.min(100, rawPct)).toFixed(1));

  // If price is within ±3% of 50% EQ (47%..53%), classify as EQUILIBRIUM unless explicitly outside
  let zone: PremiumDiscountZone = pd.currentZone;
  if (rawPct >= 47 && rawPct <= 53) {
    zone = 'EQUILIBRIUM';
  } else if (rawPct < 47) {
    zone = 'DISCOUNT';
  } else if (rawPct > 53) {
    zone = 'PREMIUM';
  }

  if (decision === 'BUY') {
    if (zone === 'DISCOUNT') {
      return {
        passed: true,
        zone,
        rangeHigh: pd.rangeHigh,
        rangeLow: pd.rangeLow,
        equilibrium: pd.equilibrium,
        rangePct,
        reason: null,
        reasonKm: null,
      };
    }
    const reason =
      zone === 'EQUILIBRIUM'
        ? `BUY blocked near 50% Equilibrium (${rangePct}% · EQ $${pd.equilibrium.toFixed(2)}) — WAIT for Discount pullback.`
        : `BUY blocked in PREMIUM zone (${rangePct}% above EQ $${pd.equilibrium.toFixed(2)}) — BUY Discount only.`;
    const reasonKm =
      zone === 'EQUILIBRIUM'
        ? `ហាម BUY នៅជិត 50% EQ ($${pd.equilibrium.toFixed(2)}) — រង់ចាំចុះ Discount។`
        : `ហាម BUY ក្នុងតំបន់ PREMIUM (${rangePct}%) — BUY តែក្នុង Discount ប៉ុណ្ណោះ។`;
    return {
      passed: false,
      zone,
      rangeHigh: pd.rangeHigh,
      rangeLow: pd.rangeLow,
      equilibrium: pd.equilibrium,
      rangePct,
      reason,
      reasonKm,
    };
  }

  if (decision === 'SELL') {
    if (zone === 'PREMIUM') {
      return {
        passed: true,
        zone,
        rangeHigh: pd.rangeHigh,
        rangeLow: pd.rangeLow,
        equilibrium: pd.equilibrium,
        rangePct,
        reason: null,
        reasonKm: null,
      };
    }
    const reason =
      zone === 'EQUILIBRIUM'
        ? `SELL blocked near 50% Equilibrium (${rangePct}% · EQ $${pd.equilibrium.toFixed(2)}) — WAIT for Premium pullback.`
        : `SELL blocked in DISCOUNT zone (${rangePct}% below EQ $${pd.equilibrium.toFixed(2)}) — SELL Premium only.`;
    const reasonKm =
      zone === 'EQUILIBRIUM'
        ? `ហាម SELL នៅជិត 50% EQ ($${pd.equilibrium.toFixed(2)}) — រង់ចាំឡើង Premium។`
        : `ហាម SELL ក្នុងតំបន់ DISCOUNT (${rangePct}%) — SELL តែក្នុង Premium ប៉ុណ្ណោះ។`;
    return {
      passed: false,
      zone,
      rangeHigh: pd.rangeHigh,
      rangeLow: pd.rangeLow,
      equilibrium: pd.equilibrium,
      rangePct,
      reason,
      reasonKm,
    };
  }

  return {
    passed: true,
    zone,
    rangeHigh: pd.rangeHigh,
    rangeLow: pd.rangeLow,
    equilibrium: pd.equilibrium,
    rangePct,
    reason: null,
    reasonKm: null,
  };
}
