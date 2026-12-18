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

export interface ObFvgOverlapResult {
  valid: boolean;
  overlapLow: number | null;
  overlapHigh: number | null;
  obRange: { low: number; high: number } | null;
  fvgRange: { low: number; high: number } | null;
  reason: string;
}

/**
 * Computes exact intersection between an Order Block [ob.bottom, ob.top] and FVG [fvg.bottom, fvg.top].
 * Never fabricates an overlap when overlapLow > overlapHigh.
 */
export function computeObFvgOverlap(
  ob: { bottom: number; top: number } | null | undefined,
  fvg: { bottom: number; top: number } | null | undefined
): ObFvgOverlapResult {
  if (!ob || !fvg) {
    return {
      valid: false,
      overlapLow: null,
      overlapHigh: null,
      obRange: ob ? { low: ob.bottom, high: ob.top } : null,
      fvgRange: fvg ? { low: fvg.bottom, high: fvg.top } : null,
      reason: !ob ? 'Unmitigated Order Block missing' : 'Fair Value Gap missing',
    };
  }
  const overlapLow = Number(Math.max(ob.bottom, fvg.bottom).toFixed(2));
  const overlapHigh = Number(Math.min(ob.top, fvg.top).toFixed(2));
  if (overlapLow > overlapHigh) {
    return {
      valid: false,
      overlapLow: null,
      overlapHigh: null,
      obRange: { low: ob.bottom, high: ob.top },
      fvgRange: { low: fvg.bottom, high: fvg.top },
      reason: `OB (${ob.bottom.toFixed(2)}–${ob.top.toFixed(2)}) and FVG (${fvg.bottom.toFixed(2)}–${fvg.top.toFixed(2)}) do not intersect (overlapLow ${overlapLow.toFixed(2)} > overlapHigh ${overlapHigh.toFixed(2)}).`,
    };
  }
  return {
    valid: true,
    overlapLow,
    overlapHigh,
    obRange: { low: ob.bottom, high: ob.top },
    fvgRange: { low: fvg.bottom, high: fvg.top },
    reason: `Valid OB+FVG intersection: ${overlapLow.toFixed(2)}–${overlapHigh.toFixed(2)}`,
  };
}

/**
 * Searches all candidate unmitigated OBs and FVGs for a genuine intersecting zone,
 * optionally constrained to Premium (>= EQ for SELL) or Discount (<= EQ for BUY).
 */
export function validateLimitEntryZone(params: {
  direction: 'BUY' | 'SELL' | 'WAIT';
  obs: Array<{ bottom: number; top: number; mitigated?: boolean }>;
  fvgs: Array<{ bottom: number; top: number }>;
  equilibrium: number | null;
  rangeHigh: number | null;
  rangeLow: number | null;
}): import('../../shared/types.js').LimitEntryValidationReport {
  const { direction, obs, fvgs, equilibrium, rangeHigh, rangeLow } = params;
  const unmitigatedObs = obs.filter((o) => !o.mitigated);
  const latestOb = unmitigatedObs[unmitigatedObs.length - 1] ?? null;
  const latestFvg = fvgs[fvgs.length - 1] ?? null;

  if (direction === 'WAIT') {
    return {
      direction: 'WAIT',
      entryZoneLow: null,
      entryZoneHigh: null,
      preferredEntry: null,
      equilibrium,
      rangeHigh,
      rangeLow,
      premiumDiscountLabel: 'NEUTRAL / WAIT',
      obRange: latestOb ? { low: latestOb.bottom, high: latestOb.top } : null,
      fvgRange: latestFvg ? { low: latestFvg.bottom, high: latestFvg.top } : null,
      obValidation: latestOb ? 'PASS' : 'FAIL',
      fvgValidation: latestFvg ? 'PASS' : 'FAIL',
      obFvgOverlap: 'FAIL',
      finalEligibility: 'BLOCKED',
      statusCode: 'ANALYZING',
      reason: 'Awaiting directional alignment and valid LIMIT POI.',
    };
  }

  const obValidPd = (ob: { bottom: number; top: number }) => {
    if (equilibrium === null) return true;
    return direction === 'SELL' ? ob.top >= equilibrium : ob.bottom <= equilibrium;
  };

  let matchedOverlap: ObFvgOverlapResult | null = null;
  let validZoneLow: number | null = null;
  let validZoneHigh: number | null = null;

  for (let i = unmitigatedObs.length - 1; i >= 0; i--) {
    const ob = unmitigatedObs[i];
    if (!obValidPd(ob)) continue;
    for (let j = fvgs.length - 1; j >= 0; j--) {
      const fvg = fvgs[j];
      const ov = computeObFvgOverlap(ob, fvg);
      if (!ov.valid || ov.overlapLow === null || ov.overlapHigh === null) continue;
      let zLow = ov.overlapLow;
      let zHigh = ov.overlapHigh;
      if (equilibrium !== null) {
        if (direction === 'SELL') {
          zLow = Math.max(zLow, equilibrium);
        } else {
          zHigh = Math.min(zHigh, equilibrium);
        }
      }
      if (zLow <= zHigh) {
        matchedOverlap = ov;
        validZoneLow = Number(zLow.toFixed(2));
        validZoneHigh = Number(zHigh.toFixed(2));
        break;
      }
    }
    if (matchedOverlap) break;
  }

  const refOb = matchedOverlap?.obRange ?? (latestOb ? { low: latestOb.bottom, high: latestOb.top } : null);
  const refFvg = matchedOverlap?.fvgRange ?? (latestFvg ? { low: latestFvg.bottom, high: latestFvg.top } : null);
  const obPass = Boolean(refOb && (equilibrium === null || (direction === 'SELL' ? refOb.high >= equilibrium : refOb.low <= equilibrium)));
  const fvgPass = Boolean(refFvg);
  const overlapPass = Boolean(matchedOverlap && validZoneLow !== null && validZoneHigh !== null);

  if (!overlapPass || validZoneLow === null || validZoneHigh === null) {
    const overlapFailReason =
      refOb && refFvg
        ? `OB (${refOb.low.toFixed(2)}–${refOb.high.toFixed(2)}) and FVG (${refFvg.low.toFixed(2)}–${refFvg.high.toFixed(2)}) have empty intersection.`
        : !refOb
          ? `No valid ${direction === 'SELL' ? 'Premium' : 'Discount'} Order Block available.`
          : 'No valid Fair Value Gap available for OB+FVG confluence.';
    return {
      direction,
      entryZoneLow: null,
      entryZoneHigh: null,
      preferredEntry: null,
      equilibrium,
      rangeHigh,
      rangeLow,
      premiumDiscountLabel:
        obPass && equilibrium !== null
          ? direction === 'SELL'
            ? 'OB IN PREMIUM (NO FVG OVERLAP)'
            : 'OB IN DISCOUNT (NO FVG OVERLAP)'
          : 'INVALID / NO OVERLAP',
      obRange: refOb,
      fvgRange: refFvg,
      obValidation: obPass ? 'PASS' : 'FAIL',
      fvgValidation: fvgPass ? 'PASS' : 'FAIL',
      obFvgOverlap: 'FAIL',
      finalEligibility: 'BLOCKED',
      statusCode: 'BLOCKED — OB/FVG OVERLAP MISSING',
      reason: overlapFailReason,
    };
  }

  const preferredEntry = Number(((validZoneLow + validZoneHigh) / 2).toFixed(2));
  const pdLabel =
    equilibrium === null
      ? 'DEALING RANGE N/A'
      : direction === 'SELL'
        ? validZoneLow >= equilibrium
          ? 'ENTRY ZONE IN PREMIUM'
          : 'PARTIAL PREMIUM PORTION'
        : validZoneHigh <= equilibrium
          ? 'ENTRY ZONE IN DISCOUNT'
          : 'PARTIAL DISCOUNT PORTION';

  return {
    direction,
    entryZoneLow: validZoneLow,
    entryZoneHigh: validZoneHigh,
    preferredEntry,
    equilibrium,
    rangeHigh,
    rangeLow,
    premiumDiscountLabel: pdLabel,
    obRange: refOb,
    fvgRange: refFvg,
    obValidation: 'PASS',
    fvgValidation: 'PASS',
    obFvgOverlap: 'PASS',
    finalEligibility: 'READY',
    statusCode: 'LIMIT ZONE VALID',
    reason: `Valid ${direction} LIMIT zone ${validZoneLow.toFixed(2)}–${validZoneHigh.toFixed(2)} (${pdLabel}).`,
  };
}
