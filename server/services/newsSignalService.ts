import type {
  EconomicEvent,
  IndicatorSnapshot,
  MacroAssessment,
  NewsSignalCard,
  NewsSignalFactor,
  NewsSignalReferenceLevels,
  NewsSignalStage,
  NewsSignalStageId,
  TickData,
  Timeframe,
  TimeframeAnalysis,
} from '../../shared/types.js';

export interface BuildNewsSignalsInput {
  events: EconomicEvent[];
  tick: TickData | null;
  analyses: Record<Timeframe, TimeframeAnalysis | null>;
  indicators: Record<Timeframe, IndicatorSnapshot | null>;
  macro: MacroAssessment;
  dxyChangePct?: number | null;
  us10yChangePct?: number | null;
  now?: number;
}

const HOUR_MS = 60 * 60 * 1000;
const MIN_MS = 60 * 1000;

function parseNumericValue(raw: string | null | undefined): number | null {
  if (!raw) return null;
  const cleaned = raw.replace(/[,$\s]/g, '');
  const match = cleaned.match(/-?\d+(\.\d+)?/);
  if (!match) return null;
  const val = Number(match[0]);
  return Number.isFinite(val) ? val : null;
}

/**
 * Determines whether a higher reading for the given USD economic event tends to be
 * hawkish/bullish for USD (bearish for Gold) or dovish/bearish for USD (bullish for Gold).
 */
function higherIsUsdBullish(title: string): boolean {
  const t = title.toLowerCase();
  if (
    t.includes('unemployment') ||
    t.includes('jobless claims') ||
    t.includes('initial claims') ||
    t.includes('continuing claims')
  ) {
    return false;
  }
  return true;
}

function formatGmt7Time(ts: number): string {
  return new Date(ts + 7 * HOUR_MS).toISOString().slice(11, 16);
}

function computeStage(eventTs: number, hasActual: boolean, now: number): NewsSignalStageId {
  const diffMs = eventTs - now;
  if (hasActual || diffMs <= -MIN_MS) return 'DECISION';
  if (diffMs <= 0) return 'RELEASE';
  if (diffMs <= 10 * MIN_MS) return 'LEAN_PUBLISHED';
  if (diffMs <= 60 * MIN_MS) return 'ANALYZING';
  return 'WATCHING';
}

function buildStages(eventTs: number, activeStage: NewsSignalStageId): NewsSignalStage[] {
  const defs: Array<{ id: NewsSignalStageId; label: string; timestamp: number }> = [
    { id: 'WATCHING', label: 'Watching', timestamp: eventTs - 24 * HOUR_MS },
    { id: 'ANALYZING', label: 'Analyzing', timestamp: eventTs - 60 * MIN_MS },
    { id: 'LEAN_PUBLISHED', label: 'Lean published', timestamp: eventTs - 10 * MIN_MS },
    { id: 'RELEASE', label: 'Release', timestamp: eventTs },
    { id: 'DECISION', label: 'Decision', timestamp: eventTs + MIN_MS },
  ];
  const activeIdx = defs.findIndex((d) => d.id === activeStage);
  return defs.map((d, idx) => ({
    ...d,
    status: idx < activeIdx ? 'COMPLETED' : idx === activeIdx ? 'ACTIVE' : 'UPCOMING',
  }));
}

function computeReferenceLevels(params: {
  direction: 'BUY' | 'SELL' | 'WAIT';
  tick: TickData | null;
  analyses: Record<Timeframe, TimeframeAnalysis | null>;
  indicators: Record<Timeframe, IndicatorSnapshot | null>;
}): NewsSignalReferenceLevels | null {
  const { direction, tick, analyses, indicators } = params;
  if (!tick || tick.bid <= 0) return null;

  const spot = Number(tick.bid.toFixed(2));
  const m15Atr = indicators.M15?.atr ?? indicators.M5?.atr ?? indicators.H1?.atr ?? 4.5;
  const atr = Math.max(2.5, Math.min(18, m15Atr));
  const effectiveDir: 'BUY' | 'SELL' =
    direction === 'BUY' || direction === 'SELL'
      ? direction
      : analyses.H1?.trend === 'BEARISH' || analyses.M15?.trend === 'BEARISH'
        ? 'SELL'
        : 'BUY';
  const isBuy = effectiveDir === 'BUY';

  // Prefer nearest unmitigated OB/FVG on M15/M5 within a reasonable news-pullback window
  const targetDir = isBuy ? 'BULLISH' : 'BEARISH';
  const m15 = analyses.M15;
  const m5 = analyses.M5;
  const nearOb = [...(m15?.orderBlocks ?? []), ...(m5?.orderBlocks ?? [])]
    .filter((ob) => !ob.mitigated && ob.direction === targetDir)
    .filter((ob) => Math.abs((ob.bottom + ob.top) / 2 - spot) <= atr * 3)
    .sort(
      (a, b) =>
        Math.abs((a.bottom + a.top) / 2 - spot) - Math.abs((b.bottom + b.top) / 2 - spot)
    )[0];

  const halfBand = Number(Math.max(1.2, Math.min(3.5, atr * 0.35)).toFixed(2));
  let entryZoneLow: number;
  let entryZoneHigh: number;

  if (nearOb && nearOb.top > nearOb.bottom) {
    entryZoneLow = Number(nearOb.bottom.toFixed(2));
    entryZoneHigh = Number(nearOb.top.toFixed(2));
  } else if (isBuy) {
    const center = spot - atr * 0.55;
    entryZoneLow = Number((center - halfBand).toFixed(2));
    entryZoneHigh = Number((center + halfBand).toFixed(2));
  } else {
    const center = spot + atr * 0.55;
    entryZoneLow = Number((center - halfBand).toFixed(2));
    entryZoneHigh = Number((center + halfBand).toFixed(2));
  }

  const entryMid = Number(((entryZoneLow + entryZoneHigh) / 2).toFixed(2));
  const risk = Number(Math.max(5.5, Math.min(12, atr * 1.9)).toFixed(2));
  const invDist = Number((risk * 0.55).toFixed(2));
  const tp1Dist = Number(risk.toFixed(2));
  const tp2Dist = Number((risk * 2.0).toFixed(2));

  if (isBuy) {
    return {
      entryZoneLow,
      entryZoneHigh,
      stopLoss: Number((entryMid - risk).toFixed(2)),
      invalidationLevel: Number((entryMid - invDist).toFixed(2)),
      tp1: Number((entryMid + tp1Dist).toFixed(2)),
      rr1: 1,
      tp2: Number((entryMid + tp2Dist).toFixed(2)),
      rr2: 2,
      expiresMinutes: 60,
      spotPriceAtCreation: spot,
    };
  }

  return {
    entryZoneLow,
    entryZoneHigh,
    stopLoss: Number((entryMid + risk).toFixed(2)),
    invalidationLevel: Number((entryMid + invDist).toFixed(2)),
    tp1: Number((entryMid - tp1Dist).toFixed(2)),
    rr1: 1,
    tp2: Number((entryMid - tp2Dist).toFixed(2)),
    rr2: 2,
    expiresMinutes: 60,
    spotPriceAtCreation: spot,
  };
}

/**
 * Generates pre-news warning signals and directional leans strictly from real economic calendar
 * events (Forex Factory / TradingView Economic Calendar) combined with live XAUUSD structure.
 */
export function buildNewsSignals(input: BuildNewsSignalsInput): NewsSignalCard[] {
  const { events, tick, analyses, indicators, macro, dxyChangePct, us10yChangePct } = input;
  const now = input.now ?? Date.now();

  const usdEvents = events.filter(
    (e) => e.currency === 'USD' && (e.impact === 'HIGH' || e.impact === 'MEDIUM')
  );

  // Select upcoming HIGH events first, then recently released HIGH (within 24h), then upcoming MEDIUM (within 7d)
  const upcomingHigh = usdEvents
    .filter((e) => e.impact === 'HIGH' && e.timestamp >= now - 15 * MIN_MS && e.timestamp <= now + 7 * 24 * HOUR_MS)
    .sort((a, b) => a.timestamp - b.timestamp);
  const recentHigh = usdEvents
    .filter((e) => e.impact === 'HIGH' && e.timestamp < now - 15 * MIN_MS && e.timestamp >= now - 24 * HOUR_MS)
    .sort((a, b) => b.timestamp - a.timestamp);
  const upcomingMed = usdEvents
    .filter((e) => e.impact === 'MEDIUM' && e.timestamp >= now - 15 * MIN_MS && e.timestamp <= now + 7 * 24 * HOUR_MS)
    .sort((a, b) => a.timestamp - b.timestamp);

  const selected: EconomicEvent[] = [];
  const seen = new Set<string>();
  for (const ev of [...upcomingHigh, ...upcomingMed.slice(0, 3), ...recentHigh.slice(0, 3)]) {
    if (seen.has(ev.id)) continue;
    seen.add(ev.id);
    selected.push(ev);
    if (selected.length >= 6) break;
  }

  // Fallback during quiet/holiday sessions: show most recent real HIGH/MEDIUM USD releases (last 7 days)
  // so News Radar continues displaying post-release analysis instead of going blank.
  if (selected.length === 0) {
    const recentWeek = usdEvents
      .filter((e) => e.timestamp < now && e.timestamp >= now - 7 * 24 * HOUR_MS)
      .sort((a, b) => {
        if (a.impact !== b.impact) return a.impact === 'HIGH' ? -1 : 1;
        return b.timestamp - a.timestamp;
      });
    for (const ev of recentWeek) {
      if (seen.has(ev.id)) continue;
      seen.add(ev.id);
      selected.push(ev);
      if (selected.length >= 4) break;
    }
  }

  const h1Trend = analyses.H1?.trend ?? 'UNKNOWN';
  const m15Trend = analyses.M15?.trend ?? 'UNKNOWN';
  const m15 = analyses.M15;
  const m5 = analyses.M5;
  const atr = indicators.M15?.atr ?? indicators.M5?.atr ?? null;

  return selected.map((ev) => {
    const hasActual = Boolean(ev.actual && ev.actual.trim().length > 0);
    const stage = computeStage(ev.timestamp, hasActual, now);
    const stages = buildStages(ev.timestamp, stage);
    const diffMs = ev.timestamp - now;
    const diffMin = Math.round(diffMs / MIN_MS);
    const bullishIfHigher = !higherIsUsdBullish(ev.title);

    // Factor 1: Calendar data (Actual vs Forecast post-release, else Forecast vs Previous)
    const actualNum = parseNumericValue(ev.actual);
    const forecastNum = parseNumericValue(ev.forecast);
    const prevNum = parseNumericValue(ev.previous);
    let f1Dir: 'BUY' | 'SELL' | 'NEUTRAL' = 'NEUTRAL';
    let f1Detail = 'Awaiting forecast/previous comparison';

    if (actualNum !== null && forecastNum !== null && actualNum !== forecastNum) {
      const higher = actualNum > forecastNum;
      f1Dir = higher === bullishIfHigher ? 'BUY' : 'SELL';
      f1Detail = `Actual (${ev.actual}) ${higher ? '>' : '<'} Forecast (${ev.forecast}) → ${f1Dir === 'BUY' ? 'gold bullish' : 'USD bullish / gold bearish'}`;
    } else if (forecastNum !== null && prevNum !== null && forecastNum !== prevNum) {
      const higher = forecastNum > prevNum;
      f1Dir = higher === bullishIfHigher ? 'BUY' : 'SELL';
      f1Detail = `Forecast (${ev.forecast}) ${higher ? '>' : '<'} Previous (${ev.previous}) → ${f1Dir === 'BUY' ? 'softer USD lean' : 'firmer USD lean'}`;
    } else if (ev.newsLean === 'BULLISH GOLD') {
      f1Dir = 'BUY';
      f1Detail = 'Calendar lean favors gold upside';
    } else if (ev.newsLean === 'BEARISH GOLD') {
      f1Dir = 'SELL';
      f1Detail = 'Calendar lean favors USD upside';
    }

    // Factor 2: H1 / M15 technical trend bias
    let f2Dir: 'BUY' | 'SELL' | 'NEUTRAL' = 'NEUTRAL';
    if (h1Trend === 'BULLISH' && m15Trend !== 'BEARISH') f2Dir = 'BUY';
    else if (h1Trend === 'BEARISH' && m15Trend !== 'BULLISH') f2Dir = 'SELL';
    else if (m15Trend === 'BULLISH') f2Dir = 'BUY';
    else if (m15Trend === 'BEARISH') f2Dir = 'SELL';
    const f2Detail = `1H ${h1Trend} · 15M ${m15Trend}`;

    // Factor 3: Macro & DXY / US10Y live pressure
    let f3Dir: 'BUY' | 'SELL' | 'NEUTRAL' = 'NEUTRAL';
    if (typeof dxyChangePct === 'number' && Math.abs(dxyChangePct) >= 0.05) {
      f3Dir = dxyChangePct < 0 ? 'BUY' : 'SELL';
    } else if (typeof us10yChangePct === 'number' && Math.abs(us10yChangePct) >= 0.2) {
      f3Dir = us10yChangePct < 0 ? 'BUY' : 'SELL';
    } else if (macro.classification === 'BULLISH GOLD') {
      f3Dir = 'BUY';
    } else if (macro.classification === 'BEARISH GOLD') {
      f3Dir = 'SELL';
    }
    const macroParts: string[] = [`Macro: ${macro.classification}`];
    if (typeof dxyChangePct === 'number') macroParts.push(`DXY ${dxyChangePct >= 0 ? '+' : ''}${dxyChangePct.toFixed(2)}%`);
    if (typeof us10yChangePct === 'number') macroParts.push(`US10Y ${us10yChangePct >= 0 ? '+' : ''}${us10yChangePct.toFixed(2)}%`);
    const f3Detail = macroParts.join(' · ');

    // Factor 4: SMC Order Blocks / FVGs / Liquidity Sweep
    const bullOb = (m15?.orderBlocks ?? []).filter((o) => !o.mitigated && o.direction === 'BULLISH').length;
    const bearOb = (m15?.orderBlocks ?? []).filter((o) => !o.mitigated && o.direction === 'BEARISH').length;
    const bullFvg = (m15?.fvgs ?? []).filter((f) => !f.filled && f.direction === 'BULLISH').length;
    const bearFvg = (m15?.fvgs ?? []).filter((f) => !f.filled && f.direction === 'BEARISH').length;
    const swept = Boolean(m15?.liquidityLevels.some((l) => l.swept) || m5?.liquidityLevels.some((l) => l.swept));
    let f4Dir: 'BUY' | 'SELL' | 'NEUTRAL' = 'NEUTRAL';
    if (bullOb + bullFvg > bearOb + bearFvg) f4Dir = 'BUY';
    else if (bearOb + bearFvg > bullOb + bullFvg) f4Dir = 'SELL';
    const f4Detail = `15M OB ${bullOb}B/${bearOb}S · FVG ${bullFvg}B/${bearFvg}S${swept ? ' · Liq Sweep ✓' : ''}`;

    // Factor 5: Volatility / Event Readiness
    const f5Passed = ev.impact === 'HIGH' && (atr === null || atr >= 2.0);
    const f5Detail = atr !== null
      ? `${ev.impact} USD release · 15M ATR $${atr.toFixed(2)}`
      : `${ev.impact} USD release · Live calendar feed`;

    const buyVotes = [f1Dir, f2Dir, f3Dir, f4Dir].filter((d) => d === 'BUY').length;
    const sellVotes = [f1Dir, f2Dir, f3Dir, f4Dir].filter((d) => d === 'SELL').length;

    let leanDirection: 'BUY' | 'SELL' | 'WAIT' = 'WAIT';
    if (buyVotes >= 2 && buyVotes > sellVotes) leanDirection = 'BUY';
    else if (sellVotes >= 2 && sellVotes > buyVotes) leanDirection = 'SELL';

    const factors: NewsSignalFactor[] = [
      {
        id: 'calendar',
        label: hasActual ? 'Actual vs Forecast' : 'Forecast vs Previous',
        passed: leanDirection !== 'WAIT' ? f1Dir === leanDirection : f1Dir !== 'NEUTRAL',
        direction: f1Dir,
        detail: f1Detail,
      },
      {
        id: 'structure',
        label: '1H / 15M Price Structure',
        passed: leanDirection !== 'WAIT' ? f2Dir === leanDirection : f2Dir !== 'NEUTRAL',
        direction: f2Dir,
        detail: f2Detail,
      },
      {
        id: 'macro',
        label: 'Macro & DXY Pressure',
        passed: leanDirection !== 'WAIT' ? f3Dir === leanDirection : f3Dir !== 'NEUTRAL',
        direction: f3Dir,
        detail: f3Detail,
      },
      {
        id: 'smc',
        label: 'SMC Zones & Liquidity',
        passed: leanDirection !== 'WAIT' ? f4Dir === leanDirection : f4Dir !== 'NEUTRAL',
        direction: f4Dir,
        detail: f4Detail,
      },
      {
        id: 'volatility',
        label: 'Event Impact & Volatility',
        passed: f5Passed,
        direction: 'NEUTRAL',
        detail: f5Detail,
      },
    ];

    const factorsPassed = factors.filter((f) => f.passed).length;

    let warningLevel: NewsSignalCard['warningLevel'] = 'WATCH';
    let warningMessage = `High-impact ${ev.title} upcoming at ${ev.timeGmt7 || formatGmt7Time(ev.timestamp)} GMT+7. Plan risk before the release.`;
    if (hasActual || diffMin < -1) {
      warningLevel = 'POST_RELEASE';
      warningMessage = ev.actual
        ? `Released (${ev.actual} vs forecast ${ev.forecast ?? '--'}). Confirm first 1–5m candle close before entry.`
        : `Release time passed — awaiting verified actual data before confirming direction.`;
    } else if (diffMin <= 10) {
      warningLevel = 'CRITICAL';
      warningMessage = `Imminent ${ev.impact}-impact USD release in ${Math.max(0, diffMin)}m — widen caution, avoid market orders, and enter only after release confirms.`;
    } else if (diffMin <= 60) {
      warningLevel = 'WARNING';
      warningMessage = `Pre-news warning: ${ev.title} releases in ${diffMin}m. Prepare levels now and wait for the print.`;
    }

    const timeGmt7 = ev.timeGmt7 || formatGmt7Time(ev.timestamp);
    const leanHeadline =
      stage === 'DECISION' && ev.actual
        ? `POST-RELEASE · ${timeGmt7} GMT+7`
        : stage === 'LEAN_PUBLISHED'
          ? `LEAN · ${timeGmt7} GMT+7`
          : stage === 'RELEASE'
            ? `RELEASE · ${timeGmt7} GMT+7`
            : stage === 'ANALYZING'
              ? `PRE-NEWS WARNING · ${timeGmt7} GMT+7`
              : `WATCHING · ${timeGmt7} GMT+7`;

    const instruction =
      stage === 'DECISION' && ev.actual
        ? 'Actual print verified. Confirm Gold breaks and holds in the lean direction on the 1M/5M structure before entering.'
        : 'Enter only after the release confirms. Reference levels before the release: the plan is set from the first 1-minute candle after the print.';

    const referenceLevels = computeReferenceLevels({
      direction: leanDirection,
      tick,
      analyses,
      indicators,
    });

    return {
      id: `nsig_${ev.id}`,
      eventId: ev.id,
      title: ev.title,
      currency: ev.currency,
      impact: ev.impact,
      timestamp: ev.timestamp,
      date: ev.date,
      timeUtc: ev.timeUtc,
      timeGmt7,
      previous: ev.previous,
      forecast: ev.forecast,
      actual: ev.actual,
      surprise: ev.surprise,
      warningLevel,
      warningMessage,
      stage,
      stages,
      leanDirection,
      leanHeadline,
      instruction,
      factorsPassed,
      factorsTotal: factors.length,
      factors,
      referenceLevels,
      generatedAt: now,
      source: ev.providerSource || ev.sourceUrl || 'Forex Factory / TradingView Calendar',
    };
  });
}
