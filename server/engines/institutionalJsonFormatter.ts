import type { SystemOverviewPayload, TimeframeAnalysis } from '../../shared/types.js';

function formatUtc(ts: number | null | undefined): string | null {
  if (!ts || !Number.isFinite(ts)) return null;
  return new Date(ts).toISOString().replace('T', ' ').slice(0, 19);
}

function tfLiquidityDraw(ana: TimeframeAnalysis | null): 'BSL' | 'SSL' | null {
  if (!ana) return null;
  if (ana.trend === 'BULLISH') return 'BSL';
  if (ana.trend === 'BEARISH') return 'SSL';
  return null;
}

export interface InstitutionalSignalJson {
  symbol: 'XAUUSD';
  timestamp_utc: string;
  status: 'SIGNAL' | 'NO_TRADE' | 'NEWS_HOLD';
  order_type: 'LIMIT BUY' | 'LIMIT SELL' | 'NONE';
  confidence: number;
  data_quality: {
    status: 'VALID' | 'STALE' | 'UNAVAILABLE';
    source: string;
    last_updated_utc: string | null;
    missing_data: string[];
  };
  timeframe_analysis: {
    '1D': { bias: string | null; structure: string | null; liquidity_draw: 'BSL' | 'SSL' | null };
    '4H': { bias: string | null; structure: string | null; liquidity_draw: 'BSL' | 'SSL' | null };
    '1H': { bias: string | null; structure: string | null; dealing_range_valid: boolean };
    '15M': { setup: string | null; liquidity_sweep: string | null; poi: string | null };
    '5M': { confirmation: string | null; entry_valid: boolean };
  };
  dealing_range: {
    high: number | null;
    low: number | null;
    equilibrium_50: number | null;
    zone: string | null;
    ote_level: number | null;
  };
  entry: {
    zone_low: number;
    zone_high: number;
    preferred_price: number;
    type: 'LIMIT BUY' | 'LIMIT SELL';
    poi_type: string;
    status: string;
  } | null;
  stop_loss: number | null;
  take_profit: {
    tp1: number | null;
    rr_tp1: number | null;
    tp2: number | null;
    rr_tp2: number | null;
    tp3: number | null;
    rr_tp3: number | null;
  } | null;
  session: string;
  smc_ict_confluence: string[];
  confidence_breakdown: {
    htf_alignment: number;
    liquidity_sweep: number;
    structure_shift: number;
    poi_quality: number;
    timing_news: number;
    liquidity_rr: number;
    total: number;
  };
  news_filter: {
    state: 'CLEAR' | 'CAUTION' | 'NEWS_HOLD' | 'UNKNOWN';
    next_relevant_event: string;
    minutes_to_event: number | null;
    note: string;
  };
  invalidation: string | null;
  expiration_utc: string | null;
  summary: string;
}

export function formatInstitutionalJson(overview: SystemOverviewPayload, now = Date.now()): InstitutionalSignalJson {
  const sig = overview.latestSignal;
  const summary = overview.zodiceSummary;
  const d1 = overview.analysis.D1;
  const h4 = overview.analysis.H4;
  const h1 = overview.analysis.H1;
  const m15 = overview.analysis.M15;
  const m5 = overview.analysis.M5;

  const missingData: string[] = [];
  if (!overview.tick) missingData.push('LIVE_TICK');
  for (const tf of ['D1', 'H4', 'H1', 'M15', 'M5'] as const) {
    if (!overview.analysis[tf]) missingData.push(`${tf}_CANDLES`);
  }

  const upcomingUsd = (overview.upcomingEvents || []).filter(
    (e) => e.currency === 'USD' && e.timestamp >= now - 15 * 60_000
  );
  const nextEvent = upcomingUsd[0] ?? null;
  const minutesToEvent = nextEvent ? Math.round((nextEvent.timestamp - now) / 60_000) : null;
  const isNewsHold =
    overview.newsRisk === 'EXTREME' ||
    Boolean(
      nextEvent &&
        nextEvent.impact === 'HIGH' &&
        minutesToEvent !== null &&
        minutesToEvent >= -15 &&
        minutesToEvent <= 30
    );

  const hasConfirmedObFvg =
    sig?.limitValidation?.obValidation === 'PASS' &&
    sig?.limitValidation?.fvgValidation === 'PASS' &&
    sig?.limitValidation?.obFvgOverlap === 'PASS';

  const isExecutable =
    !isNewsHold &&
    sig &&
    (sig.decision === 'BUY' || sig.decision === 'SELL') &&
    sig.confidenceScore >= 75 &&
    hasConfirmedObFvg &&
    sig.rr1 >= 1.0;

  const status: InstitutionalSignalJson['status'] = isNewsHold
    ? 'NEWS_HOLD'
    : isExecutable
      ? 'SIGNAL'
      : 'NO_TRADE';

  const orderType: InstitutionalSignalJson['order_type'] =
    status === 'SIGNAL' && sig
      ? sig.decision === 'BUY'
        ? 'LIMIT BUY'
        : 'LIMIT SELL'
      : 'NONE';

  const cb = sig?.confidenceBreakdown;
  const htfAlignment = cb ? Math.min(20, Math.round((cb.timeframeAgreement / 35) * 20)) : 0;
  const liquiditySweep = cb ? Math.min(20, cb.liquidityConditions * 4) : 0;
  const structureShift = cb
    ? Math.min(20, Math.round((((cb.m5EntryScore ?? cb.entryConfirmation) || 0) / 20) * 20))
    : 0;
  const poiQuality = cb
    ? Math.min(20, Math.round((((cb.m15SetupScore ?? cb.structureQuality) || 0) / 25) * 20))
    : 0;
  const timingNews = cb ? Math.min(10, (cb.marketConditionScore ?? cb.volatility) + cb.dataQuality) : 0;
  const liquidityRr = cb ? Math.min(10, (cb.riskExecutionScore ?? cb.riskReward) * 2) : 0;
  const confidence = sig?.confidenceScore ?? cb?.total ?? 0;

  const drRaw = summary?.dealingRange;
  const pdRaw = h1?.premiumDiscount;
  const dr = drRaw
    ? { high: drRaw.high, low: drRaw.low, equilibrium: drRaw.equilibrium, zone: summary?.premiumDiscountZone ?? null }
    : pdRaw
      ? { high: pdRaw.rangeHigh, low: pdRaw.rangeLow, equilibrium: pdRaw.equilibrium, zone: pdRaw.currentZone }
      : null;
  const oteLevel =
    dr && h1
      ? Number(
          (h1.trend === 'BEARISH'
            ? dr.low + (dr.high - dr.low) * 0.705
            : dr.high - (dr.high - dr.low) * 0.705
          ).toFixed(2)
        )
      : null;

  const confluence: string[] = [];
  if (m15?.orderBlocks.some((o) => !o.mitigated)) confluence.push('15M Order Block');
  if (m15?.fvgs.length) confluence.push('15M Fair Value Gap');
  if (m15?.liquidityLevels.some((l) => l.swept)) confluence.push('15M Liquidity Sweep');
  if (m5?.structureBreaks.length) confluence.push(`5M ${m5.structureBreaks[m5.structureBreaks.length - 1].type}`);

  const activeSession = overview.sessions?.sessions?.find((s) => s.isOpen)?.name ?? 'OFF_SESSION';

  return {
    symbol: 'XAUUSD',
    timestamp_utc: formatUtc(now)!,
    status,
    order_type: orderType,
    confidence,
    data_quality: {
      status:
        missingData.length === 0 && overview.tvStatus.feedStatus === 'LIVE'
          ? 'VALID'
          : overview.tvStatus.feedStatus === 'STALE'
            ? 'STALE'
            : 'UNAVAILABLE',
      source: overview.tvStatus.sourceName || 'TradingView',
      last_updated_utc: formatUtc(overview.tvStatus.lastTickTime),
      missing_data: missingData,
    },
    timeframe_analysis: {
      '1D': {
        bias: d1?.bias ?? null,
        structure: d1 ? (d1.structureBreaks[d1.structureBreaks.length - 1]?.type ?? d1.trend) : null,
        liquidity_draw: tfLiquidityDraw(d1),
      },
      '4H': {
        bias: h4?.bias ?? null,
        structure: h4 ? (h4.structureBreaks[h4.structureBreaks.length - 1]?.type ?? h4.trend) : null,
        liquidity_draw: tfLiquidityDraw(h4),
      },
      '1H': {
        bias: h1?.bias ?? null,
        structure: h1?.trend ?? null,
        dealing_range_valid: Boolean(dr && dr.high > dr.low),
      },
      '15M': {
        setup: m15 ? (m15.structureBreaks[m15.structureBreaks.length - 1]?.type ?? m15.bias) : null,
        liquidity_sweep: m15?.liquidityLevels.some((l) => l.swept) ? 'SWEPT' : null,
        poi: m15?.orderBlocks.length ? 'OB + FVG' : m15?.fvgs.length ? 'FVG' : null,
      },
      '5M': {
        confirmation: m5?.displacementDetected ? `${m5.displacementDirection} DISPLACEMENT` : m5?.bias ?? null,
        entry_valid: status === 'SIGNAL',
      },
    },
    dealing_range: {
      high: dr ? Number(dr.high.toFixed(2)) : null,
      low: dr ? Number(dr.low.toFixed(2)) : null,
      equilibrium_50: dr ? Number(dr.equilibrium.toFixed(2)) : null,
      zone: dr?.zone ?? null,
      ote_level: oteLevel,
    },
    entry:
      status === 'SIGNAL' && sig
        ? {
            zone_low: sig.entryZoneLow,
            zone_high: sig.entryZoneHigh,
            preferred_price: sig.entryPrice,
            type: sig.decision === 'BUY' ? 'LIMIT BUY' : 'LIMIT SELL',
            poi_type: confluence.join(' + ') || 'SMC POI',
            status: 'PENDING',
          }
        : null,
    stop_loss: status === 'SIGNAL' && sig ? sig.stopLoss : null,
    take_profit:
      status === 'SIGNAL' && sig
        ? {
            tp1: sig.tp1,
            rr_tp1: sig.rr1,
            tp2: sig.rr2 >= 2.0 ? sig.tp2 : null,
            rr_tp2: sig.rr2 >= 2.0 ? sig.rr2 : null,
            tp3: sig.tp3 > 0 ? sig.tp3 : null,
            rr_tp3: sig.rr3 > 0 ? sig.rr3 : null,
          }
        : null,
    session: activeSession,
    smc_ict_confluence: confluence,
    confidence_breakdown: {
      htf_alignment: htfAlignment,
      liquidity_sweep: liquiditySweep,
      structure_shift: structureShift,
      poi_quality: poiQuality,
      timing_news: timingNews,
      liquidity_rr: liquidityRr,
      total: confidence,
    },
    news_filter: {
      state: isNewsHold
        ? 'NEWS_HOLD'
        : overview.newsRisk === 'MEDIUM'
          ? 'CAUTION'
          : overview.newsRisk === 'UNKNOWN'
            ? 'UNKNOWN'
            : 'CLEAR',
      next_relevant_event: nextEvent ? nextEvent.title : 'None',
      minutes_to_event: minutesToEvent,
      note: isNewsHold
        ? `High-impact USD blackout active (${nextEvent?.title ?? 'USD News'}).`
        : overview.newsRisk === 'UNKNOWN'
          ? 'Economic calendar unavailable — verify USD news risk before execution.'
          : 'No imminent high-impact event.',
    },
    invalidation:
      status === 'SIGNAL' && sig
        ? `Price closing beyond $${sig.stopLoss.toFixed(2)}`
        : sig?.rejectionReasons?.[0] ?? null,
    expiration_utc: sig ? formatUtc(sig.expiresAt) : null,
    summary:
      sig?.explanation ??
      (isNewsHold
        ? `NEWS_HOLD: ${nextEvent?.title ?? 'High-impact USD release'} blackout active.`
        : 'NO_TRADE: Waiting for >=75 confidence LIMIT setup with confirmed OB + (FVG or IFVG) overlap.'),
  };
}
