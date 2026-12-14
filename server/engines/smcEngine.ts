import type {
  SmcDetectionItem,
  SmcModuleReport,
  Timeframe,
  TimeframeAnalysis,
} from '../../shared/types.js';

const ACTIVE_TFS: Timeframe[] = ['H1', 'M30', 'M15', 'M5', 'M1'];

function makeItem(params: SmcDetectionItem): SmcDetectionItem {
  return params;
}

/**
 * Complete Smart Money Concepts (SMC) Detection Module (1H · 30M · 15M · 5M · 1M).
 * Evaluates all 21 SMC structural, liquidity, zone, and price-delivery primitives
 * with consistent non-repainting status, invalidation, and evidence strength.
 */
export function analyzeSmcModule(
  analyses: Record<Timeframe, TimeframeAnalysis | null>,
  now = Date.now()
): SmcModuleReport {
  const h1 = analyses.H1;
  const m30 = analyses.M30;
  const m15 = analyses.M15;
  const m5 = analyses.M5;

  const primary = m15 ?? m30 ?? h1;
  const ts = primary?.lastCandleTime ? primary.lastCandleTime * 1000 : now;
  const items: SmcDetectionItem[] = [];

  // 1. BOS
  const bos = m15?.structureBreaks.filter((b) => b.type === 'BOS').slice(-1)[0]
    ?? m30?.structureBreaks.filter((b) => b.type === 'BOS').slice(-1)[0];
  items.push(makeItem({
    key: 'BOS',
    name: 'Break of Structure (BOS)',
    detected: Boolean(bos),
    direction: bos?.direction ?? 'NEUTRAL',
    priceRange: bos ? { low: bos.price, high: bos.price } : null,
    timeframe: m15?.structureBreaks.some((b) => b.type === 'BOS') ? 'M15' : 'M30',
    confirmationStatus: bos ? 'CONFIRMED' : 'UNAVAILABLE',
    invalidationCondition: bos ? `Close back past ${bos.price.toFixed(2)}` : 'Awaiting structure break',
    timestamp: bos ? bos.time * 1000 : ts,
    evidenceStrength: bos ? 82 : 0,
    detail: bos ? bos.description : 'No active BOS',
  }));

  // 2. CHoCH
  const chochEntry = (['M30', 'M15', 'M5', 'H1'] as Timeframe[])
    .map((tf) => ({ tf, brk: analyses[tf]?.structureBreaks.filter((b) => b.type === 'CHoCH').slice(-1)[0] }))
    .find((x) => Boolean(x.brk));
  items.push(makeItem({
    key: 'CHoCH',
    name: 'Change of Character (CHoCH)',
    detected: Boolean(chochEntry?.brk),
    direction: chochEntry?.brk?.direction ?? 'NEUTRAL',
    priceRange: chochEntry?.brk ? { low: chochEntry.brk.price, high: chochEntry.brk.price } : null,
    timeframe: chochEntry?.tf ?? 'M15',
    confirmationStatus: chochEntry?.brk ? 'CONFIRMED' : 'UNAVAILABLE',
    invalidationCondition: chochEntry?.brk ? `Break beyond origin past ${chochEntry.brk.price.toFixed(2)}` : 'Awaiting CHoCH shift',
    timestamp: chochEntry?.brk ? chochEntry.brk.time * 1000 : ts,
    evidenceStrength: chochEntry?.brk ? 88 : 0,
    detail: chochEntry?.brk ? chochEntry.brk.description : 'No CHoCH shift detected',
  }));

  // 3. Internal Structure & 4. External Structure
  const si = m15?.structureIntelligence ?? m30?.structureIntelligence;
  items.push(makeItem({
    key: 'INTERNAL_STRUCTURE',
    name: 'Internal Structure',
    detected: Boolean(si && si.internalStructure !== 'RANGING'),
    direction: si?.internalStructure === 'BULLISH' ? 'BULLISH' : si?.internalStructure === 'BEARISH' ? 'BEARISH' : 'NEUTRAL',
    priceRange: null,
    timeframe: 'M15',
    confirmationStatus: si ? 'CONFIRMED' : 'UNAVAILABLE',
    invalidationCondition: si?.invalidationLevel ? `Cross ${si.invalidationLevel.toFixed(2)}` : 'Internal swing shift',
    timestamp: ts,
    evidenceStrength: si && si.internalStructure !== 'RANGING' ? 76 : 35,
    detail: si ? `Internal: ${si.internalStructure}` : 'Unavailable',
  }));
  items.push(makeItem({
    key: 'EXTERNAL_STRUCTURE',
    name: 'External Structure',
    detected: Boolean(h1 && h1.trend !== 'RANGING' && h1.trend !== 'UNKNOWN'),
    direction: h1?.trend === 'BULLISH' ? 'BULLISH' : h1?.trend === 'BEARISH' ? 'BEARISH' : 'NEUTRAL',
    priceRange: null,
    timeframe: 'H1',
    confirmationStatus: h1 ? 'CONFIRMED' : 'UNAVAILABLE',
    invalidationCondition: h1?.structureIntelligence?.invalidationLevel ? `Break ${h1.structureIntelligence.invalidationLevel.toFixed(2)}` : '1H major swing break',
    timestamp: h1?.lastCandleTime ? h1.lastCandleTime * 1000 : ts,
    evidenceStrength: h1 && h1.trend !== 'RANGING' ? 85 : 30,
    detail: h1 ? `1H External: ${h1.trend}` : '1H unavailable',
  }));

  // 5. Swing Highs / Lows
  const swings = primary?.swings ?? [];
  const lastSwing = swings[swings.length - 1];
  items.push(makeItem({
    key: 'SWING_POINTS',
    name: 'Swing Highs & Lows',
    detected: swings.length >= 2,
    direction: lastSwing?.type === 'HH' || lastSwing?.type === 'HL' ? 'BULLISH' : lastSwing?.type === 'LH' || lastSwing?.type === 'LL' ? 'BEARISH' : 'NEUTRAL',
    priceRange: swings.length >= 2 ? {
      low: Math.min(...swings.slice(-4).map((s) => s.price)),
      high: Math.max(...swings.slice(-4).map((s) => s.price)),
    } : null,
    timeframe: primary?.timeframe ?? 'M15',
    confirmationStatus: swings.length >= 2 ? 'CONFIRMED' : 'PROVISIONAL',
    invalidationCondition: 'Confirmed 3-bar pivot invalidated on close beyond swing',
    timestamp: lastSwing ? lastSwing.time * 1000 : ts,
    evidenceStrength: swings.length >= 4 ? 80 : 40,
    detail: swings.slice(-3).map((s) => `${s.type}@${s.price.toFixed(2)}`).join(' → ') || 'No swings',
  }));

  // 6. Equal Highs / Lows (EQH / EQL)
  const eq = primary?.liquidityLevels.filter((l) => l.type === 'EQH' || l.type === 'EQL').slice(-1)[0];
  items.push(makeItem({
    key: 'EQUAL_HIGHS_LOWS',
    name: 'Equal Highs & Equal Lows (EQH/EQL)',
    detected: Boolean(eq),
    direction: eq?.type === 'EQH' ? 'BEARISH' : eq?.type === 'EQL' ? 'BULLISH' : 'NEUTRAL',
    priceRange: eq ? { low: eq.price, high: eq.price } : null,
    timeframe: primary?.timeframe ?? 'M15',
    confirmationStatus: eq?.swept ? 'MITIGATED' : eq ? 'CONFIRMED' : 'UNAVAILABLE',
    invalidationCondition: eq ? `Clean breakout beyond ${eq.price.toFixed(2)}` : 'No equal highs/lows',
    timestamp: eq ? eq.time * 1000 : ts,
    evidenceStrength: eq ? 75 : 0,
    detail: eq ? eq.label : 'No EQH/EQL pool detected',
  }));

  // 7. BSL & 8. SSL
  const bsl = primary?.liquidityLevels.filter((l) => l.type === 'BSL').slice(-1)[0];
  const ssl = primary?.liquidityLevels.filter((l) => l.type === 'SSL').slice(-1)[0];
  items.push(makeItem({
    key: 'BSL',
    name: 'Buy-Side Liquidity (BSL)',
    detected: Boolean(bsl),
    direction: 'BULLISH',
    priceRange: bsl ? { low: bsl.price, high: bsl.price } : null,
    timeframe: primary?.timeframe ?? 'M15',
    confirmationStatus: bsl?.swept ? 'MITIGATED' : bsl ? 'CONFIRMED' : 'UNAVAILABLE',
    invalidationCondition: bsl ? `Full body close above ${bsl.price.toFixed(2)}` : 'None',
    timestamp: bsl ? bsl.time * 1000 : ts,
    evidenceStrength: bsl ? 78 : 0,
    detail: bsl ? bsl.label : 'No BSL resting',
  }));
  items.push(makeItem({
    key: 'SSL',
    name: 'Sell-Side Liquidity (SSL)',
    detected: Boolean(ssl),
    direction: 'BEARISH',
    priceRange: ssl ? { low: ssl.price, high: ssl.price } : null,
    timeframe: primary?.timeframe ?? 'M15',
    confirmationStatus: ssl?.swept ? 'MITIGATED' : ssl ? 'CONFIRMED' : 'UNAVAILABLE',
    invalidationCondition: ssl ? `Full body close below ${ssl.price.toFixed(2)}` : 'None',
    timestamp: ssl ? ssl.time * 1000 : ts,
    evidenceStrength: ssl ? 78 : 0,
    detail: ssl ? ssl.label : 'No SSL resting',
  }));

  // 9. Liquidity Sweeps & 10. Inducement (IDM)
  const sweptLiq = ACTIVE_TFS
    .map((tf) => ({ tf, liq: analyses[tf]?.liquidityLevels.filter((l) => l.swept && l.sweepType === 'SWEEP').slice(-1)[0] }))
    .find((x) => Boolean(x.liq));
  items.push(makeItem({
    key: 'LIQUIDITY_SWEEPS',
    name: 'Liquidity Sweep & Rejection',
    detected: Boolean(sweptLiq?.liq),
    direction: sweptLiq?.liq?.type === 'SSL' || sweptLiq?.liq?.type === 'EQL' ? 'BULLISH' : sweptLiq?.liq ? 'BEARISH' : 'NEUTRAL',
    priceRange: sweptLiq?.liq ? { low: sweptLiq.liq.price, high: sweptLiq.liq.price } : null,
    timeframe: sweptLiq?.tf ?? 'M15',
    confirmationStatus: sweptLiq?.liq?.rejectionConfirmed ? 'CONFIRMED' : sweptLiq?.liq ? 'PROVISIONAL' : 'UNAVAILABLE',
    invalidationCondition: 'Continuation close beyond sweep wick',
    timestamp: sweptLiq?.liq?.sweptTime ? sweptLiq.liq.sweptTime * 1000 : ts,
    evidenceStrength: sweptLiq?.liq?.rejectionConfirmed ? 88 : sweptLiq?.liq ? 65 : 0,
    detail: sweptLiq?.liq ? `${sweptLiq.tf} ${sweptLiq.liq.label}` : 'No recent sweep',
  }));

  // Inducement: internal swing/liquidity swept before impulse into HTF OB/FVG
  const inducementDetected = Boolean(
    (m15?.liquidityLevels.some((l) => l.swept) && m15.orderBlocks.some((o) => !o.mitigated)) ||
    (m5?.liquidityLevels.some((l) => l.swept) && m15?.fvgs.some((f) => !f.filled))
  );
  items.push(makeItem({
    key: 'INDUCEMENT',
    name: 'Inducement (IDM)',
    detected: inducementDetected,
    direction: m15?.bias === 'BUY' ? 'BULLISH' : m15?.bias === 'SELL' ? 'BEARISH' : 'NEUTRAL',
    priceRange: sweptLiq?.liq ? { low: sweptLiq.liq.price, high: sweptLiq.liq.price } : null,
    timeframe: 'M15',
    confirmationStatus: inducementDetected ? 'CONFIRMED' : 'UNAVAILABLE',
    invalidationCondition: 'OB/FVG beneath inducement fails on close',
    timestamp: ts,
    evidenceStrength: inducementDetected ? 80 : 0,
    detail: inducementDetected ? 'Internal liquidity swept ahead of POI' : 'No verified inducement',
  }));

  // 11. Order Blocks, 12. Breaker Blocks, 13. Mitigation Blocks
  const allObs = (['M15', 'M30', 'M5'] as Timeframe[]).flatMap((tf) =>
    (analyses[tf]?.orderBlocks ?? []).map((ob) => ({ tf, ob }))
  );
  const activeOb = allObs.filter((x) => !x.ob.mitigated && x.ob.blockType !== 'BREAKER').slice(-1)[0];
  const breakers = allObs.filter((x) => x.ob.blockType === 'BREAKER');
  const mitigations = allObs.filter((x) => x.ob.blockType === 'MITIGATION' || x.ob.mitigated);

  items.push(makeItem({
    key: 'ORDER_BLOCKS',
    name: 'Order Blocks (OB)',
    detected: Boolean(activeOb),
    direction: activeOb?.ob.direction ?? 'NEUTRAL',
    priceRange: activeOb ? { low: activeOb.ob.bottom, high: activeOb.ob.top } : null,
    timeframe: activeOb?.tf ?? 'M15',
    confirmationStatus: activeOb ? 'CONFIRMED' : 'UNAVAILABLE',
    invalidationCondition: activeOb
      ? activeOb.ob.direction === 'BULLISH'
        ? `Close below $${activeOb.ob.bottom.toFixed(2)}`
        : `Close above $${activeOb.ob.top.toFixed(2)}`
      : 'Awaiting unmitigated OB',
    timestamp: activeOb ? activeOb.ob.startTime * 1000 : ts,
    evidenceStrength: activeOb ? 86 : 0,
    detail: activeOb ? `${activeOb.tf} ${activeOb.ob.direction} OB ($${activeOb.ob.bottom.toFixed(2)}–$${activeOb.ob.top.toFixed(2)})` : 'No unmitigated OB',
  }));

  const latestBreaker = breakers.slice(-1)[0];
  items.push(makeItem({
    key: 'BREAKER_BLOCKS',
    name: 'Breaker Blocks',
    detected: breakers.length > 0,
    direction: latestBreaker?.ob.direction ?? 'NEUTRAL',
    priceRange: latestBreaker ? { low: latestBreaker.ob.bottom, high: latestBreaker.ob.top } : null,
    timeframe: latestBreaker?.tf ?? 'M15',
    confirmationStatus: latestBreaker ? 'CONFIRMED' : 'UNAVAILABLE',
    invalidationCondition: 'Close back through failed OB',
    timestamp: latestBreaker ? latestBreaker.ob.startTime * 1000 : ts,
    evidenceStrength: latestBreaker ? 82 : 0,
    detail: latestBreaker ? `${latestBreaker.tf} ${latestBreaker.ob.direction} Breaker ($${latestBreaker.ob.bottom.toFixed(2)}–$${latestBreaker.ob.top.toFixed(2)})` : 'None active',
  }));

  const latestMit = mitigations.slice(-1)[0];
  items.push(makeItem({
    key: 'MITIGATION_BLOCKS',
    name: 'Mitigation Blocks',
    detected: mitigations.length > 0,
    direction: latestMit?.ob.direction ?? 'NEUTRAL',
    priceRange: latestMit ? { low: latestMit.ob.bottom, high: latestMit.ob.top } : null,
    timeframe: latestMit?.tf ?? 'M15',
    confirmationStatus: latestMit ? 'MITIGATED' : 'UNAVAILABLE',
    invalidationCondition: 'Close beyond mitigation block',
    timestamp: latestMit ? latestMit.ob.startTime * 1000 : ts,
    evidenceStrength: latestMit ? 65 : 0,
    detail: latestMit ? `${mitigations.length} mitigated block(s)` : 'None detected',
  }));

  // 14. FVG, 15. Inverse FVG (iFVG), 19. Imbalances
  const allFvgs = (['M15', 'M30', 'M5'] as Timeframe[]).flatMap((tf) =>
    (analyses[tf]?.fvgs ?? []).map((fvg) => ({ tf, fvg }))
  );
  const activeFvg = allFvgs.filter((x) => !x.fvg.filled && !x.fvg.inverse).slice(-1)[0];
  const inverseFvgs = allFvgs.filter((x) => x.fvg.inverse);
  const latestIfvg = inverseFvgs.slice(-1)[0];

  items.push(makeItem({
    key: 'FVG',
    name: 'Fair Value Gap (FVG)',
    detected: Boolean(activeFvg),
    direction: activeFvg?.fvg.direction ?? 'NEUTRAL',
    priceRange: activeFvg ? { low: activeFvg.fvg.bottom, high: activeFvg.fvg.top } : null,
    timeframe: activeFvg?.tf ?? 'M15',
    confirmationStatus: activeFvg ? 'CONFIRMED' : 'UNAVAILABLE',
    invalidationCondition: activeFvg ? `Full fill & close beyond $${activeFvg.fvg.bottom.toFixed(2)}–$${activeFvg.fvg.top.toFixed(2)}` : 'Awaiting FVG',
    timestamp: activeFvg ? activeFvg.fvg.time * 1000 : ts,
    evidenceStrength: activeFvg ? 85 : 0,
    detail: activeFvg ? `${activeFvg.tf} ${activeFvg.fvg.direction} FVG ($${activeFvg.fvg.bottom.toFixed(2)}–$${activeFvg.fvg.top.toFixed(2)})` : 'No unfilled FVG',
  }));

  items.push(makeItem({
    key: 'INVERSE_FVG',
    name: 'Inverse Fair Value Gap (iFVG)',
    detected: inverseFvgs.length > 0,
    direction: latestIfvg?.fvg.direction ?? 'NEUTRAL',
    priceRange: latestIfvg ? { low: latestIfvg.fvg.bottom, high: latestIfvg.fvg.top } : null,
    timeframe: latestIfvg?.tf ?? 'M15',
    confirmationStatus: latestIfvg ? 'CONFIRMED' : 'UNAVAILABLE',
    invalidationCondition: 'Close back inside original gap',
    timestamp: latestIfvg ? latestIfvg.fvg.time * 1000 : ts,
    evidenceStrength: latestIfvg ? 80 : 0,
    detail: latestIfvg ? `${latestIfvg.tf} ${latestIfvg.fvg.direction} iFVG ($${latestIfvg.fvg.bottom.toFixed(2)}–$${latestIfvg.fvg.top.toFixed(2)})` : 'No iFVG detected',
  }));

  // 16. Premium/Discount & 17. Equilibrium
  const pd = m15?.premiumDiscount ?? m30?.premiumDiscount;
  items.push(makeItem({
    key: 'PREMIUM_DISCOUNT',
    name: 'Premium & Discount Zones',
    detected: Boolean(pd),
    direction: pd?.currentZone === 'DISCOUNT' ? 'BULLISH' : pd?.currentZone === 'PREMIUM' ? 'BEARISH' : 'NEUTRAL',
    priceRange: pd ? { low: pd.rangeLow, high: pd.rangeHigh } : null,
    timeframe: 'M15',
    confirmationStatus: pd ? 'CONFIRMED' : 'UNAVAILABLE',
    invalidationCondition: 'Dealing range high/low broken',
    timestamp: ts,
    evidenceStrength: pd ? 75 : 0,
    detail: pd ? `${pd.currentZone} (EQ $${pd.equilibrium.toFixed(2)})` : 'Unavailable',
  }));
  items.push(makeItem({
    key: 'EQUILIBRIUM',
    name: 'Equilibrium (50%)',
    detected: Boolean(pd),
    direction: 'NEUTRAL',
    priceRange: pd ? { low: pd.equilibrium, high: pd.equilibrium } : null,
    timeframe: 'M15',
    confirmationStatus: pd ? 'CONFIRMED' : 'UNAVAILABLE',
    invalidationCondition: 'Range shift',
    timestamp: ts,
    evidenceStrength: pd ? 70 : 0,
    detail: pd ? `50% Equilibrium @ $${pd.equilibrium.toFixed(2)}` : 'Unavailable',
  }));

  // 18. Displacement
  const dispTf = (['M15', 'M5', 'M30'] as Timeframe[]).find((tf) => analyses[tf]?.displacementDetected);
  const dispAna = dispTf ? analyses[dispTf] : null;
  items.push(makeItem({
    key: 'DISPLACEMENT',
    name: 'Displacement & Market Delivery',
    detected: Boolean(dispAna?.displacementDetected),
    direction: dispAna?.displacementDirection && dispAna.displacementDirection !== 'NONE' ? dispAna.displacementDirection : 'NEUTRAL',
    priceRange: null,
    timeframe: dispTf ?? 'M15',
    confirmationStatus: dispAna?.displacementDetected ? 'CONFIRMED' : 'UNAVAILABLE',
    invalidationCondition: 'Displacement candle origin breached',
    timestamp: ts,
    evidenceStrength: dispAna?.displacementDetected ? 84 : 0,
    detail: dispAna?.displacementDetected ? `${dispTf} ${dispAna.displacementDirection} displacement impulse` : 'No institutional displacement',
  }));

  // 19. Imbalances
  const imbCount = allFvgs.filter((x) => !x.fvg.filled).length;
  items.push(makeItem({
    key: 'IMBALANCES',
    name: 'Unfilled Imbalances',
    detected: imbCount > 0,
    direction: activeFvg?.fvg.direction ?? 'NEUTRAL',
    priceRange: activeFvg ? { low: activeFvg.fvg.bottom, high: activeFvg.fvg.top } : null,
    timeframe: activeFvg?.tf ?? 'M15',
    confirmationStatus: imbCount > 0 ? 'CONFIRMED' : 'UNAVAILABLE',
    invalidationCondition: 'All active imbalances filled',
    timestamp: ts,
    evidenceStrength: imbCount > 0 ? 78 : 0,
    detail: `${imbCount} unfilled imbalance(s) across M30/M15/M5`,
  }));

  // 20. Support & Resistance
  const sr = primary?.srZones?.[0];
  items.push(makeItem({
    key: 'SUPPORT_RESISTANCE',
    name: 'Institutional Support & Resistance',
    detected: Boolean(sr),
    direction: sr?.type === 'SUPPORT' || sr?.type === 'DEMAND' ? 'BULLISH' : sr ? 'BEARISH' : 'NEUTRAL',
    priceRange: sr ? { low: sr.bottom, high: sr.top } : null,
    timeframe: primary?.timeframe ?? 'M15',
    confirmationStatus: sr ? 'CONFIRMED' : 'UNAVAILABLE',
    invalidationCondition: 'Strong close through S/R zone',
    timestamp: ts,
    evidenceStrength: sr ? sr.strength : 0,
    detail: sr ? `${sr.type} $${sr.bottom.toFixed(2)}–$${sr.top.toFixed(2)} (${sr.touches} touches)` : 'No major S/R',
  }));

  // 21. Previous Highs / Lows (PDH/PDL/PWH/PWL)
  const liqIntel = h1?.liquidityIntelligence ?? m15?.liquidityIntelligence;
  const hasPrevLevels = Boolean(liqIntel?.previousDayHigh || liqIntel?.previousDayLow || liqIntel?.previousWeekHigh || liqIntel?.previousWeekLow);
  items.push(makeItem({
    key: 'PREVIOUS_HIGHS_LOWS',
    name: 'Previous Day & Week Highs/Lows',
    detected: hasPrevLevels,
    direction: 'NEUTRAL',
    priceRange: liqIntel?.previousDayLow && liqIntel?.previousDayHigh
      ? { low: liqIntel.previousDayLow, high: liqIntel.previousDayHigh }
      : null,
    timeframe: 'H1',
    confirmationStatus: hasPrevLevels ? 'CONFIRMED' : 'UNAVAILABLE',
    invalidationCondition: 'Daily/weekly sweep & close beyond',
    timestamp: ts,
    evidenceStrength: hasPrevLevels ? 80 : 0,
    detail: hasPrevLevels
      ? `PDH ${liqIntel?.previousDayHigh?.toFixed(2) ?? '--'} · PDL ${liqIntel?.previousDayLow?.toFixed(2) ?? '--'}`
      : 'Insufficient multi-day history',
  }));

  const bullScore = items.filter((i) => i.detected && i.direction === 'BULLISH').length;
  const bearScore = items.filter((i) => i.detected && i.direction === 'BEARISH').length;
  const bias: SmcModuleReport['bias'] =
    bullScore > bearScore + 1 ? 'BULLISH' : bearScore > bullScore + 1 ? 'BEARISH' : 'NEUTRAL';
  const detectedItems = items.filter((i) => i.detected);
  const score = detectedItems.length > 0
    ? Math.min(100, Math.round(detectedItems.reduce((s, i) => s + i.evidenceStrength, 0) / Math.max(8, detectedItems.length)))
    : 0;

  return {
    items,
    inducementDetected,
    breakerCount: breakers.length,
    mitigationCount: mitigations.length,
    inverseFvgCount: inverseFvgs.length,
    bias,
    score,
  };
}
