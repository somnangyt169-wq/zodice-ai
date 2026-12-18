import type {
  ActivityProfile,
  MarketSessionsState,
  MarketSymbol,
  SetupCandidate,
  SetupModelId,
  SetupScannerReport,
  SignalRecord,
  Timeframe,
  TimeframeAnalysis,
} from '../../shared/types.js';
import { evaluatePremiumDiscountGate } from './ictPremiumDiscount.js';

function histStatsForModel(
  signals: SignalRecord[],
  modelId: SetupModelId
): { winRate: number | null; count: number } {
  const closed = signals.filter(
    (s) =>
      (s.decision === 'BUY' || s.decision === 'SELL') &&
      (s.status === 'TP1 HIT' ||
        s.status === 'TP2 HIT' ||
        s.status === 'TP3 HIT' ||
        s.status === 'STOP LOSS HIT') &&
      (s.selectedStrategies?.includes(modelId) ||
        (s.explanation ?? '').toUpperCase().includes(modelId))
  );
  if (closed.length === 0) return { winRate: null, count: 0 };
  const wins = closed.filter((s) => s.status !== 'STOP LOSS HIT').length;
  return {
    winRate: Number(((wins / closed.length) * 100).toFixed(1)),
    count: closed.length,
  };
}

/**
 * 12-Model SMC + ICT Setup Scanner (XAUUSD & BTCUSDT).
 * Evaluates independent setup models and separates:
 * - CONFIRMED (passes structure + P/D + confirmation)
 * - WATCHLIST (forming, awaiting final trigger or P/D pullback)
 * - REJECTED (violates Premium/Discount, opposing HTF, or news risk)
 */
export function scanTwelveSetupModels(params: {
  symbol: MarketSymbol;
  profile: ActivityProfile;
  livePrice: number;
  analyses: Record<Timeframe, TimeframeAnalysis | null>;
  sessions?: MarketSessionsState;
  historicalSignals: SignalRecord[];
  newsRisk: 'LOW' | 'MEDIUM' | 'HIGH' | 'EXTREME';
  now?: number;
}): SetupScannerReport {
  const { profile, livePrice, analyses, sessions, historicalSignals, newsRisk, now = Date.now() } = params;
  const m15 = analyses.M15;
  const m30 = analyses.M30;
  const m5 = analyses.M5;
  const h1 = analyses.H1;

  const candidates: SetupCandidate[] = [];
  const primaryPd = m15?.premiumDiscount?.currentZone ?? m30?.premiumDiscount?.currentZone ?? 'EQUILIBRIUM';

  const pushModel = (
    id: SetupModelId,
    name: string,
    detected: boolean,
    dir: 'BUY' | 'SELL' | 'NEUTRAL',
    tf: Timeframe,
    entryZone: { low: number; high: number } | null,
    stopLossHint: number | null,
    tpHint: number | null,
    baseScore: number,
    readyConfirm: boolean,
    reasonText: string
  ) => {
    if (!detected) return;
    const stats = histStatsForModel(historicalSignals, id);
    const checkPrice = entryZone ? Number(((entryZone.low + entryZone.high) / 2).toFixed(2)) : livePrice;
    const pdCheck =
      dir === 'BUY' || dir === 'SELL'
        ? evaluatePremiumDiscountGate({ decision: dir, entryPrice: checkPrice, analyses })
        : { passed: false, zone: primaryPd, reason: 'Neutral bias' };

    let category: SetupCandidate['category'] = 'WATCHLIST';
    let reason = reasonText;

    if (newsRisk === 'EXTREME') {
      category = 'REJECTED';
      reason = `Rejected: Extreme news volatility active (${reasonText})`;
    } else if (dir !== 'NEUTRAL' && !pdCheck.passed) {
      category = 'REJECTED';
      reason = pdCheck.reason ?? `Rejected: ${dir} outside valid P/D zone (${pdCheck.zone})`;
    } else if (readyConfirm && (dir === 'BUY' || dir === 'SELL')) {
      category = 'CONFIRMED';
    }

    candidates.push({
      id,
      name,
      direction: dir,
      category,
      timeframe: tf,
      entryZone,
      stopLossHint,
      tpHint,
      premiumDiscountZone: pdCheck.zone,
      score: Math.min(98, baseScore),
      reason,
      historicalWinRate: stats.winRate,
      historicalCount: stats.count,
    });
  };

  const m15Dir = m15?.bias === 'BUY' || m15?.bias === 'SELL' ? m15.bias : m5?.bias === 'BUY' || m5?.bias === 'SELL' ? m5.bias : 'NEUTRAL';
  const expectedDir = m15Dir === 'BUY' ? 'BULLISH' : m15Dir === 'SELL' ? 'BEARISH' : null;

  // 1. Liquidity Sweep Reversal — isolated counter-trend sweep is secondary context unless full reversal confirmation exists
  const swept = m15?.liquidityLevels.filter((l) => l.swept && l.sweepType === 'SWEEP').slice(-1)[0]
    ?? m5?.liquidityLevels.filter((l) => l.swept && l.sweepType === 'SWEEP').slice(-1)[0];
  const sweepDir: 'BUY' | 'SELL' | 'NEUTRAL' = swept ? (swept.type === 'SSL' || swept.type === 'EQL' ? 'BUY' : 'SELL') : 'NEUTRAL';
  const htfEstablishedDir = h1?.bias === 'BUY' || h1?.bias === 'SELL' ? h1.bias : m15Dir;
  const isCounterTrendSweep = Boolean(
    swept &&
      htfEstablishedDir !== 'NEUTRAL' &&
      sweepDir !== 'NEUTRAL' &&
      sweepDir !== htfEstablishedDir
  );
  const sweepExpDir = sweepDir === 'BUY' ? 'BULLISH' : sweepDir === 'SELL' ? 'BEARISH' : null;
  const hasFullReversalConfirm = Boolean(
    sweepExpDir &&
      m15?.structureBreaks.some((b) => b.type === 'CHoCH' && b.direction === sweepExpDir) &&
      m15?.displacementDetected &&
      m15?.displacementDirection === sweepExpDir &&
      m15?.orderBlocks.some((o) => !o.mitigated && o.direction === sweepExpDir) &&
      m5?.bias === sweepDir
  );
  pushModel(
    'LIQUIDITY_SWEEP_REVERSAL',
    isCounterTrendSweep && !hasFullReversalConfirm ? 'Minor Liquidity Sweep (Secondary Context)' : 'Liquidity Sweep Reversal',
    Boolean(swept),
    sweepDir,
    'M15',
    swept ? { low: swept.price - 2, high: swept.price + 2 } : null,
    swept ? (sweepDir === 'BUY' ? swept.price - 4 : swept.price + 4) : null,
    null,
    isCounterTrendSweep && !hasFullReversalConfirm ? 55 : 84,
    isCounterTrendSweep ? hasFullReversalConfirm : Boolean(swept?.rejectionConfirmed && m5?.bias === sweepDir),
    isCounterTrendSweep && !hasFullReversalConfirm
      ? `Secondary context: isolated ${swept!.label} sweep against ${htfEstablishedDir} bias (possible pullback, not a reversal)`
      : swept
        ? `Swept ${swept.label} with rejection`
        : ''
  );

  // 2. BOS Retest Continuation
  const bos = m15?.structureBreaks.filter((b) => b.type === 'BOS').slice(-1)[0]
    ?? m30?.structureBreaks.filter((b) => b.type === 'BOS').slice(-1)[0];
  const bosDir = bos?.direction === 'BULLISH' ? 'BUY' : bos?.direction === 'BEARISH' ? 'SELL' : 'NEUTRAL';
  pushModel(
    'BOS_RETEST_CONTINUATION',
    'BOS Retest Continuation',
    Boolean(bos),
    bosDir,
    'M15',
    bos ? { low: bos.price - 1.5, high: bos.price + 1.5 } : null,
    null,
    null,
    80,
    Boolean(bos && m5?.bias === bosDir),
    bos ? bos.description : ''
  );

  // 3. CHoCH Reversal
  const choch = m15?.structureBreaks.filter((b) => b.type === 'CHoCH').slice(-1)[0]
    ?? m30?.structureBreaks.filter((b) => b.type === 'CHoCH').slice(-1)[0]
    ?? m5?.structureBreaks.filter((b) => b.type === 'CHoCH').slice(-1)[0];
  const chochDir = choch?.direction === 'BULLISH' ? 'BUY' : choch?.direction === 'BEARISH' ? 'SELL' : 'NEUTRAL';
  pushModel(
    'CHOCH_REVERSAL',
    'CHoCH Structure Reversal',
    Boolean(choch),
    chochDir,
    'M15',
    choch ? { low: choch.price - 1.5, high: choch.price + 1.5 } : null,
    null,
    null,
    86,
    Boolean(choch && m5?.bias === chochDir),
    choch ? choch.description : ''
  );

  // 4. Order Block Mitigation
  const ob = [...(m5?.orderBlocks ?? []), ...(m15?.orderBlocks ?? [])]
    .filter((o) => !o.mitigated && (!expectedDir || o.direction === expectedDir))
    .slice(-1)[0];
  const obDir = ob?.direction === 'BULLISH' ? 'BUY' : ob?.direction === 'BEARISH' ? 'SELL' : 'NEUTRAL';
  pushModel(
    'ORDER_BLOCK_MITIGATION',
    'Order Block Mitigation',
    Boolean(ob),
    obDir,
    'M15',
    ob ? { low: ob.bottom, high: ob.top } : null,
    ob ? (obDir === 'BUY' ? ob.bottom - 2 : ob.top + 2) : null,
    null,
    85,
    Boolean(ob && livePrice >= ob.bottom - 5 && livePrice <= ob.top + 5 && m5?.bias === obDir),
    ob ? `${ob.direction} OB ($${ob.bottom.toFixed(2)}–$${ob.top.toFixed(2)})` : ''
  );

  // 5. FVG Retracement
  const fvg = [...(m5?.fvgs ?? []), ...(m15?.fvgs ?? [])]
    .filter((f) => (!f.filled || f.inverse) && (!expectedDir || f.direction === expectedDir))
    .slice(-1)[0];
  const fvgDir = fvg?.direction === 'BULLISH' ? 'BUY' : fvg?.direction === 'BEARISH' ? 'SELL' : 'NEUTRAL';
  pushModel(
    'FVG_RETRACEMENT',
    fvg?.inverse ? 'Inverse FVG (iFVG) Retracement' : 'FVG Retracement',
    Boolean(fvg),
    fvgDir,
    'M15',
    fvg ? { low: fvg.bottom, high: fvg.top } : null,
    null,
    null,
    83,
    Boolean(fvg && m5?.bias === fvgDir),
    fvg ? `${fvg.direction} ${fvg.inverse ? 'iFVG' : 'FVG'} ($${fvg.bottom.toFixed(2)}–$${fvg.top.toFixed(2)})` : ''
  );

  // 6. Displacement Continuation
  const dispDir = m15?.displacementDetected && m15.displacementDirection && m15.displacementDirection !== 'NONE'
    ? (m15.displacementDirection === 'BULLISH' ? 'BUY' : 'SELL')
    : 'NEUTRAL';
  pushModel(
    'DISPLACEMENT_CONTINUATION',
    'Displacement Continuation',
    Boolean(m15?.displacementDetected && dispDir !== 'NEUTRAL'),
    dispDir,
    'M15',
    null,
    null,
    null,
    80,
    Boolean(dispDir !== 'NEUTRAL' && m5?.bias === dispDir),
    `15M ${m15?.displacementDirection} displacement impulse`
  );

  // 7. PDH / PDL Sweep
  const pdh = sessions?.previousDayHigh ?? h1?.liquidityIntelligence?.previousDayHigh ?? null;
  const pdl = sessions?.previousDayLow ?? h1?.liquidityIntelligence?.previousDayLow ?? null;
  const pdhSwept = Boolean(pdh && livePrice > 0 && Math.abs(livePrice - pdh) < 12 && m15?.bias === 'SELL');
  const pdlSwept = Boolean(pdl && livePrice > 0 && Math.abs(livePrice - pdl) < 12 && m15?.bias === 'BUY');
  pushModel(
    'PDH_PDL_SWEEP',
    'Previous Day High/Low Sweep',
    pdhSwept || pdlSwept,
    pdhSwept ? 'SELL' : pdlSwept ? 'BUY' : 'NEUTRAL',
    'H1',
    pdhSwept && pdh ? { low: pdh - 2, high: pdh + 2 } : pdlSwept && pdl ? { low: pdl - 2, high: pdl + 2 } : null,
    null,
    null,
    85,
    Boolean((pdhSwept && m5?.bias === 'SELL') || (pdlSwept && m5?.bias === 'BUY')),
    pdhSwept ? `Near/Swept PDH $${pdh?.toFixed(2)}` : `Near/Swept PDL $${pdl?.toFixed(2)}`
  );

  // 8. Asian Range Sweep
  const asian = sessions?.sessions.find((s) => s.name === 'ASIAN');
  const asianSweepBull = Boolean(asian?.low && livePrice > 0 && livePrice >= asian.low - 3 && livePrice <= asian.low + 8 && m15?.bias === 'BUY');
  const asianSweepBear = Boolean(asian?.high && livePrice > 0 && livePrice <= asian.high + 3 && livePrice >= asian.high - 8 && m15?.bias === 'SELL');
  pushModel(
    'ASIAN_RANGE_SWEEP',
    'Asian Session Range Sweep',
    asianSweepBull || asianSweepBear,
    asianSweepBull ? 'BUY' : asianSweepBear ? 'SELL' : 'NEUTRAL',
    'M15',
    asianSweepBull && asian?.low ? { low: asian.low - 2, high: asian.low + 3 } : asianSweepBear && asian?.high ? { low: asian.high - 3, high: asian.high + 2 } : null,
    null,
    null,
    84,
    Boolean((asianSweepBull && m5?.bias === 'BUY') || (asianSweepBear && m5?.bias === 'SELL')),
    asianSweepBull ? `Asian Low sweep ($${asian?.low?.toFixed(2)})` : `Asian High sweep ($${asian?.high?.toFixed(2)})`
  );

  // 9. London Session Setup & 10. New York Session Setup
  const londonOpen = Boolean(sessions?.sessions.find((s) => s.name === 'LONDON')?.isOpen);
  const nyOpen = Boolean(sessions?.sessions.find((s) => s.name === 'NEW YORK')?.isOpen);
  pushModel(
    'LONDON_SESSION_SETUP',
    'London Session Setup',
    londonOpen && m15Dir !== 'NEUTRAL',
    m15Dir,
    'M15',
    null,
    null,
    null,
    82,
    Boolean(londonOpen && m15Dir !== 'NEUTRAL' && m5?.bias === m15Dir),
    `London Session ${m15Dir} structure`
  );
  pushModel(
    'NY_SESSION_SETUP',
    'New York Session Setup',
    nyOpen && m15Dir !== 'NEUTRAL',
    m15Dir,
    'M15',
    null,
    null,
    null,
    82,
    Boolean(nyOpen && m15Dir !== 'NEUTRAL' && m5?.bias === m15Dir),
    `New York Session ${m15Dir} structure`
  );

  // 11. EQH / EQL Sweep
  const eq = m15?.liquidityLevels.find((l) => (l.type === 'EQH' || l.type === 'EQL') && l.swept);
  const eqDir = eq ? (eq.type === 'EQL' ? 'BUY' : 'SELL') : 'NEUTRAL';
  pushModel(
    'EQH_EQL_SWEEP',
    'Equal High / Equal Low Sweep',
    Boolean(eq),
    eqDir,
    'M15',
    eq ? { low: eq.price - 1.5, high: eq.price + 1.5 } : null,
    null,
    null,
    83,
    Boolean(eq && m5?.bias === eqDir),
    eq ? `Swept ${eq.label}` : ''
  );

  // 12. Breakout and Retest
  const brkRetest = Boolean(bos && ob && m5?.bias === bosDir);
  pushModel(
    'BREAKOUT_RETEST',
    'Breakout & OB/FVG Retest',
    brkRetest,
    bosDir,
    'M5',
    ob ? { low: ob.bottom, high: ob.top } : null,
    null,
    null,
    81,
    brkRetest,
    bos ? `${bos.description} + retest` : ''
  );

  return {
    profile,
    confirmed: candidates.filter((c) => c.category === 'CONFIRMED'),
    watchlist: candidates.filter((c) => c.category === 'WATCHLIST'),
    rejected: candidates.filter((c) => c.category === 'REJECTED'),
    totalDetected: candidates.length,
    scannedAt: now,
  };
}

export function evaluateDirectionalHealth(
  signals: SignalRecord[],
  direction: 'BUY' | 'SELL'
): { restricted: boolean; winRate: number | null; sampleSize: number; warning: string | null } {
  const closed = signals
    .filter(
      (s) =>
        s.decision === direction &&
        (s.status === 'TP1 HIT' ||
          s.status === 'TP2 HIT' ||
          s.status === 'TP3 HIT' ||
          s.status === 'STOP LOSS HIT')
    )
    .slice(0, 12);

  if (closed.length < 5) {
    return { restricted: false, winRate: null, sampleSize: closed.length, warning: null };
  }
  const wins = closed.filter((s) => s.status !== 'STOP LOSS HIT').length;
  const winRate = Number(((wins / closed.length) * 100).toFixed(1));
  if (winRate < 25) {
    return {
      restricted: true,
      winRate,
      sampleSize: closed.length,
      warning: `Directional Health Guard: recent ${direction} win rate is ${winRate}% (${wins}/${closed.length}) — extra confirmation (+6 score & strict P/D) applied.`,
    };
  }
  return { restricted: false, winRate, sampleSize: closed.length, warning: null };
}

export function computeThreeMetricQuality(params: {
  confluenceScore: number;
  historicalSignals: SignalRecord[];
  spreadValid: boolean;
  netRr1: number;
  pdZone: 'PREMIUM' | 'DISCOUNT' | 'EQUILIBRIUM';
  decision: 'BUY' | 'SELL' | 'WAIT';
}) {
  const closed = params.historicalSignals.filter(
    (s) =>
      (s.decision === 'BUY' || s.decision === 'SELL') &&
      (s.status === 'TP1 HIT' ||
        s.status === 'TP2 HIT' ||
        s.status === 'TP3 HIT' ||
        s.status === 'STOP LOSS HIT')
  );
  const wins = closed.filter((s) => s.status !== 'STOP LOSS HIT').length;
  const historicalWinRate = closed.length > 0 ? Number(((wins / closed.length) * 100).toFixed(1)) : null;

  const notes: string[] = [];
  let execScore = 0;
  if (params.spreadValid) {
    execScore += 1;
    notes.push('Spread OK');
  } else {
    notes.push('Spread wide');
  }
  if (params.netRr1 >= 1.5) {
    execScore += 1;
    notes.push(`Net R:R 1:${params.netRr1}`);
  } else {
    notes.push('Net R:R < 1.5');
  }
  const pdGood =
    (params.decision === 'BUY' && params.pdZone === 'DISCOUNT') ||
    (params.decision === 'SELL' && params.pdZone === 'PREMIUM');
  if (pdGood) {
    execScore += 1;
    notes.push(`P/D ${params.pdZone}`);
  } else {
    notes.push(`P/D ${params.pdZone}`);
  }

  return {
    confluenceScore: params.confluenceScore,
    historicalWinRate,
    historicalSampleSize: closed.length,
    executionQuality: (execScore >= 3 ? 'HIGH' : execScore === 2 ? 'MODERATE' : 'POOR') as 'HIGH' | 'MODERATE' | 'POOR',
    executionNotes: notes,
  };
}
