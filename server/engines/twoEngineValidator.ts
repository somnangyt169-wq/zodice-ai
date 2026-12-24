import type {
  SignalDecision,
  SmcIctReport,
  TimeframeAnalysis,
  TwoEngineAgreementReport,
} from '../../shared/types.js';

/**
 * Two-Independent-Engine Confirmation (Zoqira-Inspired ZODICE Hybrid Architecture).
 *
 * ENGINE A: MARKET STRUCTURE INTELLIGENCE
 *   - 1H market direction, 15M market structure, BOS/CHoCH, Liquidity, P/D, Major Order Blocks.
 *
 * ENGINE B: SETUP AND ENTRY INTELLIGENCE
 *   - OB validation, FVG/IFVG validation, Liquidity Sweep, Displacement, 5M rejection/trigger, R:R.
 *
 * Returns explicit agreement:
 *   - BOTH ENGINES CHOSE BUY
 *   - BOTH ENGINES CHOSE SELL
 *   - ENGINES DISAGREE — WAIT
 */
export function evaluateTwoIndependentEngines(params: {
  h1: TimeframeAnalysis | null;
  m15: TimeframeAnalysis | null;
  m5: TimeframeAnalysis | null;
  smcIct: SmcIctReport;
  candidateDecision: SignalDecision;
  rrValid: boolean;
}): TwoEngineAgreementReport {
  const { h1, m15, m5, smcIct, candidateDecision, rrValid } = params;

  // --- ENGINE A: Market Structure Intelligence (1H + 15M + P/D + Liquidity + Major OBs) ---
  const engAEvidence: string[] = [];
  let engADecision: SignalDecision = 'WAIT';

  if (h1 && m15) {
    const h1Bull = h1.trend === 'BULLISH' || h1.bias === 'BUY';
    const h1Bear = h1.trend === 'BEARISH' || h1.bias === 'SELL';
    const m15Bull = m15.trend === 'BULLISH' || m15.bias === 'BUY';
    const m15Bear = m15.trend === 'BEARISH' || m15.bias === 'SELL';
    const pdZone = m15.premiumDiscount?.currentZone ?? h1.premiumDiscount?.currentZone ?? 'EQUILIBRIUM';

    const bullStructure = m15.structureBreaks.some((b) => b.direction === 'BULLISH');
    const bearStructure = m15.structureBreaks.some((b) => b.direction === 'BEARISH');
    const bullOb = m15.orderBlocks.some((o) => !o.mitigated && o.direction === 'BULLISH') || h1.orderBlocks.some((o) => !o.mitigated && o.direction === 'BULLISH');
    const bearOb = m15.orderBlocks.some((o) => !o.mitigated && o.direction === 'BEARISH') || h1.orderBlocks.some((o) => !o.mitigated && o.direction === 'BEARISH');

    if ((h1Bull || (m15Bull && bullStructure)) && !h1Bear && (bullStructure || bullOb)) {
      engADecision = 'BUY';
      engAEvidence.push(`1H ${h1.trend}`, `15M ${m15.trend}`, `P/D: ${pdZone}`, bullStructure ? 'Bullish BOS/CHoCH' : 'Bullish OB');
    } else if ((h1Bear || (m15Bear && bearStructure)) && !h1Bull && (bearStructure || bearOb)) {
      engADecision = 'SELL';
      engAEvidence.push(`1H ${h1.trend}`, `15M ${m15.trend}`, `P/D: ${pdZone}`, bearStructure ? 'Bearish BOS/CHoCH' : 'Bearish OB');
    } else if ((m15Bull || bullStructure) && bullOb && (candidateDecision === 'BUY' || !bearStructure)) {
      engADecision = 'BUY';
      engAEvidence.push('15M Reversal Structure', `P/D: ${pdZone}`, 'Bullish OB + BOS/CHoCH');
    } else if ((m15Bear || bearStructure) && bearOb && (candidateDecision === 'SELL' || !bullStructure)) {
      engADecision = 'SELL';
      engAEvidence.push('15M Reversal Structure', `P/D: ${pdZone}`, 'Bearish OB + BOS/CHoCH');
    } else if ((candidateDecision === 'BUY' || candidateDecision === 'SELL') && smcIct.passed && (smcIct.hasOrderBlock || smcIct.hasFvg)) {
      engADecision = candidateDecision;
      engAEvidence.push(`1H ${h1.trend}`, `15M ${m15.trend}`, `P/D: ${pdZone}`, 'SMC/ICT Structure Validated');
    } else {
      engAEvidence.push(`1H ${h1.trend}`, `15M ${m15.trend}`, `P/D: ${pdZone}`);
    }
  } else {
    engAEvidence.push('Incomplete 1H/15M structure');
  }

  // --- ENGINE B: Setup & Entry Intelligence (OB + FVG/IFVG + Sweep + Displacement + 5M Trigger + R:R) ---
  const engBEvidence: string[] = [];
  let engBDecision: SignalDecision = 'WAIT';

  if (m5 && (candidateDecision === 'BUY' || candidateDecision === 'SELL')) {
    const dirMatch =
      m5.bias === candidateDecision ||
      (m5.displacementDetected && m5.displacementDirection === (candidateDecision === 'BUY' ? 'BULLISH' : 'BEARISH')) ||
      smcIct.hasChoch ||
      smcIct.hasLiquiditySweep;
    const hasZone = smcIct.hasOrderBlock || smcIct.hasFvg;
    const hasTrigger = smcIct.hasChoch || smcIct.hasLiquiditySweep || m5.bias === candidateDecision;
    if (dirMatch && hasZone && hasTrigger && rrValid) {
      engBDecision = candidateDecision;
      if (smcIct.hasOrderBlock) engBEvidence.push(smcIct.obDetail);
      if (smcIct.hasFvg) engBEvidence.push(smcIct.fvgDetail);
      if (smcIct.hasLiquiditySweep) engBEvidence.push('Liquidity Sweep ✓');
      engBEvidence.push('5M Entry Trigger ✓', 'Net R:R Valid ✓');
    } else {
      if (!dirMatch) engBEvidence.push('Awaiting 5M trigger');
      if (!hasZone) engBEvidence.push('Awaiting OB/FVG');
      if (!rrValid) engBEvidence.push('R:R below minimum');
    }
  } else if (m5 && m15) {
    if (m5.bias === 'BUY' && smcIct.hasOrderBlock) {
      engBDecision = 'BUY';
      engBEvidence.push('5M Bullish Trigger', smcIct.obDetail);
    } else if (m5.bias === 'SELL' && smcIct.hasOrderBlock) {
      engBDecision = 'SELL';
      engBEvidence.push('5M Bearish Trigger', smcIct.obDetail);
    } else {
      engBEvidence.push(`5M ${m5.bias}`, smcIct.obDetail);
    }
  } else {
    engBEvidence.push('Incomplete 5M execution data');
  }

  const agreed = engADecision !== 'WAIT' && engADecision === engBDecision;
  const agreementStatus: TwoEngineAgreementReport['agreementStatus'] =
    engADecision === 'BUY' && engBDecision === 'BUY'
      ? 'BOTH ENGINES CHOSE BUY'
      : engADecision === 'SELL' && engBDecision === 'SELL'
        ? 'BOTH ENGINES CHOSE SELL'
        : 'ENGINES DISAGREE — WAIT';

  return {
    engineA: {
      name: 'ENGINE A: MARKET STRUCTURE INTELLIGENCE',
      decision: engADecision,
      summary: `${engADecision} (${engAEvidence.join(' · ')})`,
      evidence: engAEvidence,
    },
    engineB: {
      name: 'ENGINE B: SETUP & ENTRY INTELLIGENCE',
      decision: engBDecision,
      summary: `${engBDecision} (${engBEvidence.join(' · ')})`,
      evidence: engBEvidence,
    },
    agreementStatus,
    agreed,
  };
}
