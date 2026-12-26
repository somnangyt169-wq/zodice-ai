import type {
  ActualDataStatus,
  EconomicEvent,
  NewsImpact,
  NewsLean,
  NewsLifecycle,
  NewsSurprise,
} from '../../shared/types.js';
import { fetchWithRetry } from '../../shared/resilience.js';

export interface ParsedNumericWithUnit {
  value: number;
  unit: string; // '%', 'K', 'M', 'B', 'T', or ''
}

/**
 * Parse numeric economic values while preserving unit ('%', 'K', 'M', 'B', 'T').
 * Rejects non-numeric placeholders like 'Pending', 'N/A', '--'.
 */
export function parseEconomicValue(raw: string | null | undefined): ParsedNumericWithUnit | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed || /^(pending|n\/a|--|tbd|null)$/i.test(trimmed)) return null;
  const m = trimmed.match(/^([+-]?\d+(?:,\d{3})*(?:\.\d+)?)\s*(%|K|M|B|T)?$/i);
  if (!m) return null;
  const num = Number.parseFloat(m[1].replace(/,/g, ''));
  if (!Number.isFinite(num)) return null;
  const unit = (m[2] || '').toUpperCase();
  return { value: num, unit };
}

export function formatUtcTime(ts: number): { date: string; timeUtc: string; timeGmt7: string } {
  const utcIso = new Date(ts).toISOString();
  const gmt7Iso = new Date(ts + 7 * 3600_000).toISOString();
  return {
    date: utcIso.slice(0, 10),
    timeUtc: utcIso.slice(11, 16),
    timeGmt7: gmt7Iso.slice(11, 16),
  };
}

export function validateActualValue(
  actualRaw: string | null | undefined,
  forecastRaw: string | null | undefined,
  previousRaw: string | null | undefined,
  eventTimestamp: number,
  now = Date.now()
): { valid: boolean; actual: string | null; status: ActualDataStatus; reason?: string } {
  if (!actualRaw || !actualRaw.trim()) {
    return {
      valid: false,
      actual: null,
      status: eventTimestamp > now ? 'PENDING' : 'AWAITING_DATA',
    };
  }
  const clean = actualRaw.trim();
  const parsedAct = parseEconomicValue(clean);
  if (!parsedAct) {
    return {
      valid: false,
      actual: null,
      status: 'ERROR',
      reason: `Unparseable actual value "${clean}"`,
    };
  }
  // Never accept an actual value before scheduled release unless within 2-minute clock tolerance
  if (eventTimestamp - now > 2 * 60_000) {
    return {
      valid: false,
      actual: null,
      status: 'PENDING',
      reason: 'Pre-release actual ignored until release window',
    };
  }
  // Verify unit compatibility against forecast or previous when available
  const refParsed = parseEconomicValue(forecastRaw) ?? parseEconomicValue(previousRaw);
  if (refParsed && refParsed.unit && parsedAct.unit && refParsed.unit !== parsedAct.unit) {
    return {
      valid: false,
      actual: null,
      status: 'ERROR',
      reason: `Unit mismatch: actual (${parsedAct.unit}) vs expected (${refParsed.unit})`,
    };
  }
  return { valid: true, actual: clean, status: 'VERIFIED' };
}

export function computeVerifiedSurprise(
  title: string,
  actual: string | null,
  forecast: string | null,
  actualStatus: ActualDataStatus
): { surprise: NewsSurprise; rawSurprise: number | null } {
  if (actualStatus !== 'VERIFIED' || !actual || !forecast) {
    return { surprise: 'NOT CALCULABLE', rawSurprise: null };
  }
  const act = parseEconomicValue(actual);
  const fc = parseEconomicValue(forecast);
  if (!act || !fc) return { surprise: 'NOT CALCULABLE', rawSurprise: null };
  if (act.unit !== fc.unit) return { surprise: 'NOT CALCULABLE', rawSurprise: null };

  const diff = Number((act.value - fc.value).toFixed(4));
  const threshold = Math.max(Math.abs(fc.value) * 0.015, 0.01);
  if (Math.abs(diff) <= threshold) {
    return { surprise: 'IN LINE', rawSurprise: diff };
  }

  const lower = title.toLowerCase();
  const isInverseUsd =
    lower.includes('unemployment rate') ||
    lower.includes('jobless claims') ||
    lower.includes('unemployment claims');

  if (isInverseUsd) {
    return {
      surprise: diff < 0 ? 'POSITIVE SURPRISE' : 'NEGATIVE SURPRISE',
      rawSurprise: diff,
    };
  }
  return {
    surprise: diff > 0 ? 'POSITIVE SURPRISE' : 'NEGATIVE SURPRISE',
    rawSurprise: diff,
  };
}

export function evaluateEventLifecycle(
  eventTimestamp: number,
  actualStatus: ActualDataStatus,
  newsLean: NewsLean,
  now = Date.now()
): NewsLifecycle {
  const diffMin = (eventTimestamp - now) / 60_000;
  if (diffMin > 60) return 'WATCHING';
  if (diffMin > 0) return 'PRE_RELEASE';
  if (actualStatus === 'VERIFIED') {
    if (newsLean === 'BULLISH GOLD' || newsLean === 'BEARISH GOLD' || newsLean === 'NEUTRAL') {
      return 'LEAN_PUBLISHED';
    }
    return 'ACTUAL_PUBLISHED';
  }
  return 'AWAITING_ACTUAL';
}

export function evaluateGoldNewsSignal(params: {
  title: string;
  impact: NewsImpact;
  actual: string | null;
  forecast: string | null;
  previous: string | null;
  previousRevision?: string | null;
  actualStatus: ActualDataStatus;
  surprise: NewsSurprise;
  rawSurprise: number | null;
  dxyChangePct?: number | null;
  us10yChangePct?: number | null;
  xauReactionNote?: string;
}): {
  newsLean: NewsLean;
  confidence: number;
  usdInterpretation: string;
  goldInterpretation: string;
  goldReactionNote: string;
} {
  const { title, actual, forecast, actualStatus, surprise, dxyChangePct, us10yChangePct } = params;
  if (actualStatus !== 'VERIFIED' || !actual) {
    return {
      newsLean: 'INSUFFICIENT DATA',
      confidence: 0,
      usdInterpretation: `Awaiting verified actual release for ${title}${forecast ? ` (Forecast: ${forecast})` : ''}.`,
      goldInterpretation: `No verified actual yet. Monitor spread and 15M/5M SMC structure; never trade unverified forecasts.`,
      goldReactionNote: params.xauReactionNote || 'Awaiting release reaction',
    };
  }

  if (surprise === 'NOT CALCULABLE' || surprise === 'UNKNOWN') {
    return {
      newsLean: 'INSUFFICIENT DATA',
      confidence: 35,
      usdInterpretation: `${title} printed ${actual} (no compatible forecast for surprise calculation).`,
      goldInterpretation: `Cannot quantify economic surprise without compatible forecast; defer to XAUUSD technical structure.`,
      goldReactionNote: params.xauReactionNote || 'Unquantified print — follow price action',
    };
  }

  if (surprise === 'IN LINE') {
    return {
      newsLean: 'NEUTRAL',
      confidence: 65,
      usdInterpretation: `${title} printed ${actual} vs ${forecast} (IN LINE). Limited rate-repricing impulse.`,
      goldInterpretation: `Neutral fundamental catalyst; XAUUSD expected to follow 1H/15M SMC liquidity and Premium/Discount zones.`,
      goldReactionNote: params.xauReactionNote || 'Muted / technical continuation',
    };
  }

  // POSITIVE SURPRISE = stronger USD / hotter inflation or labor -> headwind for Gold (BEARISH GOLD)
  // NEGATIVE SURPRISE = softer USD / cooler data -> supportive for Gold (BULLISH GOLD)
  let lean: NewsLean = surprise === 'POSITIVE SURPRISE' ? 'BEARISH GOLD' : 'BULLISH GOLD';
  let confidence = params.impact === 'HIGH' ? 78 : 64;

  // Cross-check with live DXY / US10Y reaction when available
  let reactionNote = params.xauReactionNote || 'Monitor 5M displacement & BOS/CHoCH';
  if (typeof dxyChangePct === 'number' && Math.abs(dxyChangePct) >= 0.1) {
    const dxySupportsGold = dxyChangePct < 0;
    const leanSupportsGold = lean === 'BULLISH GOLD';
    if (dxySupportsGold === leanSupportsGold) {
      confidence = Math.min(92, confidence + 10);
      reactionNote = `DXY (${dxyChangePct >= 0 ? '+' : ''}${dxyChangePct.toFixed(2)}%) confirms ${lean}.`;
    } else {
      confidence = Math.max(40, confidence - 18);
      reactionNote = `Contradictory USD reaction: DXY moved ${dxyChangePct >= 0 ? '+' : ''}${dxyChangePct.toFixed(2)}% against ${lean} — prioritize price action.`;
    }
  }
  if (typeof us10yChangePct === 'number' && Math.abs(us10yChangePct) >= 0.3) {
    reactionNote += ` US10Y ${us10yChangePct >= 0 ? '+' : ''}${us10yChangePct.toFixed(2)}%.`;
  }

  const usdInterpretation =
    surprise === 'POSITIVE SURPRISE'
      ? `${title} beat forecast (${actual} vs ${forecast}) — supportive for USD & yields.`
      : `${title} missed forecast (${actual} vs ${forecast}) — softer USD & rate pressure.`;

  const goldInterpretation =
    lean === 'BEARISH GOLD'
      ? `News Lean: BEARISH GOLD (fundamental USD strength). Requires 15M/5M bearish SMC confirmation before any LIMIT SELL.`
      : `News Lean: BULLISH GOLD (softer USD impulse). Requires 15M/5M bullish SMC confirmation in Discount before any LIMIT BUY.`;

  return {
    newsLean: lean,
    confidence,
    usdInterpretation,
    goldInterpretation,
    goldReactionNote: reactionNote,
  };
}

/**
 * Adaptive server-side polling interval (Section 4):
 * - >60m before release: 15 min
 * - 15-60m before release: 5 min
 * - 0-15m before release: 45s
 * - 0-5m after release without verified actual: 20s
 * - >5m after release awaiting actual: 2 min
 */
export function computeAdaptiveNewsPollIntervalMs(events: EconomicEvent[], now = Date.now()): number {
  let minInterval = 15 * 60_000;
  for (const ev of events) {
    if (ev.currency !== 'USD' || ev.impact === 'LOW' || ev.impact === 'HOLIDAY') continue;
    if (ev.actualStatus === 'VERIFIED' || ev.actual) continue;
    const diffMin = (ev.timestamp - now) / 60_000;
    if (diffMin >= -5 && diffMin <= 0) {
      return 20_000;
    }
    if (diffMin > 0 && diffMin <= 15) {
      minInterval = Math.min(minInterval, 45_000);
    } else if (diffMin < -5 && diffMin >= -180) {
      minInterval = Math.min(minInterval, 2 * 60_000);
    } else if (diffMin > 15 && diffMin <= 60) {
      minInterval = Math.min(minInterval, 5 * 60_000);
    }
  }
  return minInterval;
}

/**
 * Primary Worker-compatible US Economic Calendar Adapter (TradingView Economic Calendar API).
 * Returns real UTC timestamps, impact, previous, forecast, actual, and units.
 */
export async function fetchTradingViewCalendarEvents(
  now = Date.now(),
  dxyChangePct?: number | null,
  us10yChangePct?: number | null
): Promise<{ events: EconomicEvent[]; error: string | null }> {
  try {
    const fromIso = new Date(now - 3 * 86400_000).toISOString();
    const toIso = new Date(now + 5 * 86400_000).toISOString();
    const url = `https://economic-calendar.tradingview.com/events?from=${encodeURIComponent(fromIso)}&to=${encodeURIComponent(toIso)}&countries=US`;
    const res = await fetchWithRetry(
      url,
      {
        headers: {
          Accept: 'application/json',
          Origin: 'https://www.tradingview.com',
          Referer: 'https://www.tradingview.com/',
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120.0.0.0 Safari/537.36',
        },
      },
      {
        timeoutMs: 6000,
        retries: 2,
        baseDelayMs: 300,
        maxDelayMs: 3000,
      }
    );
    if (!res.ok) {
      return { events: [], error: `TradingView Calendar HTTP ${res.status}` };
    }
    const data = (await res.json()) as {
      result?: Array<{
        id?: string;
        title?: string;
        date?: string;
        importance?: number;
        actual?: number | null;
        forecast?: number | null;
        previous?: number | null;
        unit?: string;
        currency?: string;
        source_url?: string;
      }>;
    };
    const rows = data.result ?? [];
    const fmtVal = (v: number | null | undefined, unit?: string): string | null => {
      if (v === null || v === undefined || Number.isNaN(v)) return null;
      return `${v}${unit ? unit : ''}`;
    };

    const dedup = new Map<string, EconomicEvent>();
    for (const item of rows) {
      if (!item.title || !item.date) continue;
      const ts = Date.parse(item.date);
      if (!Number.isFinite(ts)) continue;
      const slug = item.title.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');
      const id = `usd_${ts}_${slug}`;
      const impact: NewsImpact =
        item.importance === 1 ? 'HIGH' : item.importance === 0 ? 'MEDIUM' : 'LOW';
      const rawActual = fmtVal(item.actual, item.unit);
      const forecast = fmtVal(item.forecast, item.unit);
      const previous = fmtVal(item.previous, item.unit);
      const validation = validateActualValue(rawActual, forecast, previous, ts, now);
      const { surprise, rawSurprise } = computeVerifiedSurprise(
        item.title,
        validation.actual,
        forecast,
        validation.status
      );
      const ai = evaluateGoldNewsSignal({
        title: item.title,
        impact,
        actual: validation.actual,
        forecast,
        previous,
        actualStatus: validation.status,
        surprise,
        rawSurprise,
        dxyChangePct,
        us10yChangePct,
      });
      const times = formatUtcTime(ts);
      const lifecycle = evaluateEventLifecycle(ts, validation.status, ai.newsLean, now);

      dedup.set(id, {
        id,
        providerEventId: item.id ? `tv_${item.id}` : id,
        title: item.title,
        currency: item.currency || 'USD',
        date: times.date,
        timeUtc: times.timeUtc,
        timeGmt7: times.timeGmt7,
        timestamp: ts,
        minutesToEvent: Math.round((ts - now) / 60_000),
        sourceTimezone: 'UTC',
        impact,
        previous,
        previousRevision: null,
        forecast,
        actual: validation.actual,
        unit: item.unit || '',
        rawSurprise,
        releaseStatus:
          validation.status === 'VERIFIED'
            ? 'RELEASED'
            : ts < now - 900_000
              ? 'DELAYED'
              : 'UPCOMING',
        actualStatus: validation.status,
        surprise,
        lifecycle,
        newsLean: ai.newsLean,
        newsConfidence: ai.confidence,
        usdInterpretation: ai.usdInterpretation,
        goldInterpretation: ai.goldInterpretation,
        goldReactionNote: ai.goldReactionNote,
        technicalConfirmationNote: 'Requires 15M/5M SMC confirmation for LIMIT order',
        preReleaseAnalysis: `Monitoring ${impact} USD release: ${item.title}.`,
        postReleaseAnalysis:
          validation.status === 'VERIFIED'
            ? `Verified Actual ${validation.actual} vs Forecast ${forecast ?? 'N/A'} (${surprise}).`
            : ts < now
              ? 'Release time passed — awaiting verified actual.'
              : 'Awaiting official release.',
        sourceUrl: item.source_url || 'https://www.tradingview.com/economic-calendar/',
        providerSource: 'TradingView Economic Calendar',
        sourcePublishedAt: ts,
        retrievedAt: now,
        lastAttemptedAt: now,
        errorStatus: validation.reason ?? null,
        dataFreshness: 'LIVE',
      });
    }

    return {
      events: Array.from(dedup.values()).sort((a, b) => a.timestamp - b.timestamp),
      error: null,
    };
  } catch (err) {
    return {
      events: [],
      error: err instanceof Error ? err.message : 'TradingView Calendar fetch failed',
    };
  }
}

/**
 * Recompute live UTC countdown, lifecycle stage, and surprise for cached events without mutating verified actuals.
 */
export function refreshEventStateAtClock(ev: EconomicEvent, now = Date.now()): EconomicEvent {
  const times = formatUtcTime(ev.timestamp);
  const validation = validateActualValue(ev.actual, ev.forecast, ev.previous, ev.timestamp, now);
  const { surprise, rawSurprise } = computeVerifiedSurprise(
    ev.title,
    validation.actual,
    ev.forecast,
    validation.status
  );
  const newsLean: NewsLean = ev.newsLean || 'INSUFFICIENT DATA';
  const lifecycle = evaluateEventLifecycle(ev.timestamp, validation.status, newsLean, now);
  return {
    ...ev,
    date: times.date,
    timeUtc: times.timeUtc,
    timeGmt7: times.timeGmt7,
    minutesToEvent: Math.round((ev.timestamp - now) / 60_000),
    actualStatus: ev.actualStatus === 'ERROR' && !ev.actual ? 'ERROR' : validation.status,
    surprise,
    rawSurprise,
    lifecycle,
    releaseStatus:
      validation.status === 'VERIFIED'
        ? 'RELEASED'
        : ev.timestamp < now - 900_000
          ? 'DELAYED'
          : 'UPCOMING',
  };
}
