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
 * Informational Dealing Range metadata (Premium / Discount / Equilibrium).
 * Discount/Premium gating has been removed — entries are governed by
 * OB + (FVG or IFVG) confluence and >= 75% confidence.
 */
export function evaluatePremiumDiscountGate(params: {
  decision: SignalDecision;
  entryPrice: number;
  analyses: Record<Timeframe, TimeframeAnalysis | null>;
}): PremiumDiscountGateResult {
  const { entryPrice, analyses } = params;
  const pd = analyses.M15?.premiumDiscount ?? analyses.M30?.premiumDiscount ?? analyses.H1?.premiumDiscount;

  if (!pd || pd.rangeHigh <= pd.rangeLow || entryPrice <= 0) {
    return {
      passed: true,
      zone: 'EQUILIBRIUM',
      rangeHigh: pd?.rangeHigh ?? null,
      rangeLow: pd?.rangeLow ?? null,
      equilibrium: pd?.equilibrium ?? null,
      rangePct: null,
      reason: null,
      reasonKm: null,
    };
  }

  const span = pd.rangeHigh - pd.rangeLow;
  const rawPct = ((entryPrice - pd.rangeLow) / span) * 100;
  const rangePct = Number(Math.max(0, Math.min(100, rawPct)).toFixed(1));

  let zone: PremiumDiscountZone = pd.currentZone;
  if (rawPct >= 47 && rawPct <= 53) {
    zone = 'EQUILIBRIUM';
  } else if (rawPct < 47) {
    zone = 'DISCOUNT';
  } else if (rawPct > 53) {
    zone = 'PREMIUM';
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
  gapKind: 'FVG' | 'IFVG' | null;
  reason: string;
}

/**
 * Computes exact intersection between an Order Block [ob.bottom, ob.top]
 * and a Fair Value Gap (FVG) or Inverse Fair Value Gap (IFVG) [fvg.bottom, fvg.top].
 * Never fabricates an overlap when overlapLow > overlapHigh.
 */
export function computeObFvgOverlap(
  ob: { bottom: number; top: number } | null | undefined,
  fvg: { bottom: number; top: number; inverse?: boolean } | null | undefined
): ObFvgOverlapResult {
  const gapKind: 'FVG' | 'IFVG' | null = fvg ? (fvg.inverse ? 'IFVG' : 'FVG') : null;
  if (!ob || !fvg) {
    return {
      valid: false,
      overlapLow: null,
      overlapHigh: null,
      obRange: ob ? { low: ob.bottom, high: ob.top } : null,
      fvgRange: fvg ? { low: fvg.bottom, high: fvg.top } : null,
      gapKind,
      reason: !ob ? 'Unmitigated Order Block missing' : 'FVG/IFVG missing',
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
      gapKind,
      reason: `OB (${ob.bottom.toFixed(2)}–${ob.top.toFixed(2)}) and ${gapKind} (${fvg.bottom.toFixed(2)}–${fvg.top.toFixed(2)}) do not intersect.`,
    };
  }
  return {
    valid: true,
    overlapLow,
    overlapHigh,
    obRange: { low: ob.bottom, high: ob.top },
    fvgRange: { low: fvg.bottom, high: fvg.top },
    gapKind,
    reason: `Valid OB + ${gapKind} intersection: ${overlapLow.toFixed(2)}–${overlapHigh.toFixed(2)}`,
  };
}

/**
 * Searches all candidate unmitigated OBs and FVGs/IFVGs for a genuine intersecting zone.
 * Discount/Premium filtering is disabled — any valid OB + (FVG or IFVG) overlap passes.
 */
export function validateLimitEntryZone(params: {
  direction: 'BUY' | 'SELL' | 'WAIT';
  obs: Array<{ bottom: number; top: number; mitigated?: boolean }>;
  fvgs: Array<{ bottom: number; top: number; inverse?: boolean }>;
  equilibrium: number | null;
  rangeHigh: number | null;
  rangeLow: number | null;
  sourceTimeframe?: string;
}): import('../../shared/types.js').LimitEntryValidationReport {
  const { direction, obs, fvgs, equilibrium, rangeHigh, rangeLow, sourceTimeframe } = params;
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
      reason: 'Awaiting directional alignment and valid OB + FVG/IFVG overlap.',
    };
  }

  let matchedOverlap: ObFvgOverlapResult | null = null;
  let validZoneLow: number | null = null;
  let validZoneHigh: number | null = null;

  for (let i = unmitigatedObs.length - 1; i >= 0; i--) {
    const ob = unmitigatedObs[i];
    for (let j = fvgs.length - 1; j >= 0; j--) {
      const fvg = fvgs[j];
      const ov = computeObFvgOverlap(ob, fvg);
      if (!ov.valid || ov.overlapLow === null || ov.overlapHigh === null) continue;
      matchedOverlap = ov;
      validZoneLow = Number(ov.overlapLow.toFixed(2));
      validZoneHigh = Number(ov.overlapHigh.toFixed(2));
      break;
    }
    if (matchedOverlap) break;
  }

  const refOb = matchedOverlap?.obRange ?? (latestOb ? { low: latestOb.bottom, high: latestOb.top } : null);
  const refFvg = matchedOverlap?.fvgRange ?? (latestFvg ? { low: latestFvg.bottom, high: latestFvg.top } : null);
  const obPass = Boolean(refOb);
  const fvgPass = Boolean(refFvg);
  const overlapPass = Boolean(matchedOverlap && validZoneLow !== null && validZoneHigh !== null);

  if (!overlapPass || validZoneLow === null || validZoneHigh === null) {
    const gapLabel = latestFvg?.inverse ? 'IFVG' : 'FVG';
    const overlapFailReason =
      refOb && refFvg
        ? `OB (${refOb.low.toFixed(2)}–${refOb.high.toFixed(2)}) and ${gapLabel} (${refFvg.low.toFixed(2)}–${refFvg.high.toFixed(2)}) have empty intersection.`
        : !refOb
          ? 'No unmitigated Order Block available.'
          : 'No valid FVG or IFVG available for OB confluence.';
    return {
      direction,
      entryZoneLow: null,
      entryZoneHigh: null,
      preferredEntry: null,
      equilibrium,
      rangeHigh,
      rangeLow,
      premiumDiscountLabel: 'NO OB + FVG/IFVG OVERLAP',
      obRange: refOb,
      fvgRange: refFvg,
      obValidation: obPass ? 'PASS' : 'FAIL',
      fvgValidation: fvgPass ? 'PASS' : 'FAIL',
      obFvgOverlap: 'FAIL',
      finalEligibility: 'BLOCKED',
      statusCode: 'BLOCKED — OB + FVG/IFVG OVERLAP MISSING',
      reason: overlapFailReason,
    };
  }

  const preferredEntry = Number(((validZoneLow + validZoneHigh) / 2).toFixed(2));
  const gapKind = matchedOverlap?.gapKind ?? 'FVG';
  const tfPrefix = sourceTimeframe ? `${sourceTimeframe} ` : '';
  const confirmLabel = `${tfPrefix}OB + ${gapKind} CONFIRMED`;

  return {
    direction,
    entryZoneLow: validZoneLow,
    entryZoneHigh: validZoneHigh,
    preferredEntry,
    equilibrium,
    rangeHigh,
    rangeLow,
    premiumDiscountLabel: confirmLabel,
    obRange: refOb,
    fvgRange: refFvg,
    obValidation: 'PASS',
    fvgValidation: 'PASS',
    obFvgOverlap: 'PASS',
    finalEligibility: 'READY',
    statusCode: 'LIMIT ZONE VALID',
    reason: `Valid ${direction} LIMIT zone ${validZoneLow.toFixed(2)}–${validZoneHigh.toFixed(2)} (${confirmLabel}).`,
  };
}
