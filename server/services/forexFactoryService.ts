import { EventEmitter } from 'node:events';
import type {
  EconomicEvent,
  NewsImpact,
  NewsLifecycle,
  NewsSurprise,
} from '../../shared/types.js';
import type { AppDatabase } from '../db/database.js';
import type { ApiProviderRegistry } from './apiRegistry.js';

const TRACKED_USD_KEYWORDS = [
  'cpi',
  'core cpi',
  'pce',
  'core pce',
  'non-farm',
  'nfp',
  'unemployment',
  'federal funds rate',
  'fomc',
  'powell',
  'gdp',
  'retail sales',
  'ppi',
  'jobless claims',
  'ism manufacturing',
  'ism services',
];

function parseNumericValue(raw: string | null | undefined): number | null {
  if (!raw) return null;
  const cleaned = raw.replace(/[,%$KMBT\s]/gi, '');
  const val = Number.parseFloat(cleaned);
  return Number.isFinite(val) ? val : null;
}

export function classifySurprise(
  title: string,
  actual: string | null,
  forecast: string | null
): NewsSurprise {
  const act = parseNumericValue(actual);
  const fc = parseNumericValue(forecast);
  if (act === null || fc === null) return 'UNKNOWN';

  const diff = act - fc;
  const threshold = Math.max(Math.abs(fc) * 0.015, 0.01);
  if (Math.abs(diff) <= threshold) return 'IN LINE';

  // For Unemployment / Jobless Claims, higher actual is negative for USD
  const lowerTitle = title.toLowerCase();
  const isInverseUsd =
    lowerTitle.includes('unemployment') || lowerTitle.includes('jobless claims');

  if (Math.abs(diff) >= Math.max(Math.abs(fc) * 0.5, 0.15)) {
    return 'UNEXPECTED';
  }

  if (isInverseUsd) {
    return diff < 0 ? 'POSITIVE SURPRISE' : 'NEGATIVE SURPRISE';
  }
  return diff > 0 ? 'POSITIVE SURPRISE' : 'NEGATIVE SURPRISE';
}

export function buildInterpretations(
  title: string,
  surprise: NewsSurprise,
  actual: string | null,
  forecast: string | null
): { usd: string; gold: string } {
  if (surprise === 'UNKNOWN' || !actual) {
    return {
      usd: `Awaiting verified actual release for ${title}${forecast ? ` (Forecast: ${forecast})` : ''}.`,
      gold: `Pre-release: Gold (XAUUSD) may experience heightened volatility and spread widening around ${title}. No directional guarantee.`,
    };
  }
  if (surprise === 'POSITIVE SURPRISE') {
    return {
      usd: `${title} beat forecast (${actual} vs ${forecast}), which historically tends to support USD strength and hawkish rate expectations.`,
      gold: `Stronger USD data can create headwinds for XAUUSD, though technical structure and market positioning must confirm before any trade.`,
    };
  }
  if (surprise === 'NEGATIVE SURPRISE') {
    return {
      usd: `${title} missed forecast (${actual} vs ${forecast}), which may weigh on USD and yields.`,
      gold: `Softer USD data can be supportive for XAUUSD, subject to liquidity sweeps and H1/M15/M5 technical confirmation.`,
    };
  }
  if (surprise === 'IN LINE') {
    return {
      usd: `${title} printed in line with consensus (${actual} vs ${forecast}), limiting fundamental surprise.`,
      gold: `Neutral fundamental catalyst; XAUUSD is likely to respect prevailing technical structure and session liquidity.`,
    };
  }
  return {
    usd: `${title} showed an unexpected deviation (${actual} vs ${forecast}); expect rapid repricing in USD pairs.`,
    gold: `High-volatility event risk on XAUUSD. Wait for spreads to normalize and M5/M15 structure to settle.`,
  };
}

export function determineLifecycle(
  eventTimestamp: number,
  actual: string | null,
  now = Date.now()
): NewsLifecycle {
  const diffMin = (eventTimestamp - now) / 60000;
  if (actual && actual.trim() !== '') {
    if (diffMin < -30) return 'RESULT';
    return 'DECISION';
  }
  if (diffMin <= 0 && diffMin >= -15) return 'RELEASE';
  if (diffMin > 0 && diffMin <= 60) return 'LEAN PUBLISHED';
  if (diffMin > 60 && diffMin <= 240) return 'ANALYZING';
  return 'WATCHING';
}

export interface ForexFactoryStatus {
  available: boolean;
  lastFetchAt: number | null;
  sourceUsed: string;
  errorMessage: string | null;
  isStale: boolean;
}

export class ForexFactoryService extends EventEmitter {
  private status: ForexFactoryStatus = {
    available: false,
    lastFetchAt: null,
    sourceUsed: 'https://www.forexfactory.com/calendar',
    errorMessage: null,
    isStale: true,
  };
  private timer: NodeJS.Timeout | null = null;
  private rateLimitedUntil = 0;

  constructor(
    private readonly db: AppDatabase,
    private readonly apiRegistry?: ApiProviderRegistry
  ) {
    super();
    const cached = this.db.getEconomicEvents(10);
    if (cached.length > 0) {
      const latestRetrieved = Math.max(...cached.map((c) => c.retrievedAt));
      this.status.lastFetchAt = latestRetrieved;
      this.status.available = true;
      this.status.isStale = Date.now() - latestRetrieved > 3600 * 1000;
    }
  }

  public start(intervalMs = Number(process.env.FOREX_FACTORY_REFRESH_MS || 900000)): void {
    if (this.timer) return;
    // Skip immediate fetch if we already have fresh events (< 15 min old) to avoid HTTP 429 on restarts
    const age = this.status.lastFetchAt ? Date.now() - this.status.lastFetchAt : Infinity;
    if (age > 900000) {
      void this.refresh();
    }
    this.timer = setInterval(() => {
      void this.refresh();
    }, intervalMs);
  }

  public stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  public getStatus(now = Date.now()): ForexFactoryStatus {
    const isStale =
      this.status.lastFetchAt === null || now - this.status.lastFetchAt > 3600 * 1000;
    return { ...this.status, isStale };
  }

  public getEvents(limit = 100, now = Date.now()): EconomicEvent[] {
    const all = this.db.getEconomicEvents(limit).map((ev) => ({
      ...ev,
      lifecycle: determineLifecycle(ev.timestamp, ev.actual, now),
    }));
    const recentCutoff = now - 3 * 86400 * 1000;
    const recent = all.filter((ev) => ev.timestamp >= recentCutoff);
    return recent.length > 0 ? recent : all;
  }

  public getUpcomingUsdEvents(now = Date.now()): EconomicEvent[] {
    return this.db
      .getEconomicEvents(200)
      .filter((e) => e.currency === 'USD' && e.timestamp >= now - 3600 * 1000);
  }

  public getNewsRisk(now = Date.now()): 'LOW' | 'MEDIUM' | 'HIGH' | 'EXTREME' | 'UNKNOWN' {
    const status = this.getStatus(now);
    const allEvents = this.db.getEconomicEvents(100);
    if (!status.available || status.isStale || allEvents.length === 0) {
      return 'UNKNOWN';
    }
    const events = this.getUpcomingUsdEvents(now);
    for (const ev of events) {
      const minsUntil = (ev.timestamp - now) / 60000;
      if (ev.impact === 'HIGH' && minsUntil >= -15 && minsUntil <= 30) {
        return 'EXTREME';
      }
      if (ev.impact === 'HIGH' && minsUntil > 30 && minsUntil <= 120) {
        return 'HIGH';
      }
      if (ev.impact === 'MEDIUM' && minsUntil >= -10 && minsUntil <= 30) {
        return 'MEDIUM';
      }
    }
    return 'LOW';
  }

  public addManualEvent(input: {
    title: string;
    date: string;
    timeUtc: string;
    impact: NewsImpact;
    previous?: string | null;
    forecast?: string | null;
    actual?: string | null;
  }): EconomicEvent {
    const ts = Date.parse(`${input.date}T${input.timeUtc}:00Z`) || Date.now();
    const actual = input.actual ?? null;
    const forecast = input.forecast ?? null;
    const surprise = classifySurprise(input.title, actual, forecast);
    const interp = buildInterpretations(input.title, surprise, actual, forecast);
    const id = this.normalizeEventId(input.title, ts);

    const ev: EconomicEvent = {
      id,
      title: input.title,
      currency: 'USD',
      date: input.date,
      timeUtc: input.timeUtc,
      timestamp: ts,
      impact: input.impact,
      previous: input.previous ?? null,
      forecast,
      actual,
      releaseStatus: actual ? 'RELEASED' : 'UPCOMING',
      surprise,
      lifecycle: determineLifecycle(ts, actual),
      usdInterpretation: interp.usd,
      goldInterpretation: interp.gold,
      preReleaseAnalysis: `Manual entry tracked for ${input.title}.`,
      postReleaseAnalysis: actual ? `Verified manual actual: ${actual}.` : 'Pending release.',
      sourceUrl: 'manual://user-entry',
      retrievedAt: Date.now(),
      isManualEntry: true,
    };

    this.db.upsertEconomicEvents([ev]);
    this.emit('events', this.getEvents());
    return ev;
  }

  public normalizeEventId(title: string, timestamp: number): string {
    const slug = title
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_|_$/g, '');
    const dayBucket = Math.floor(timestamp / 3600000);
    return `ff_usd_${slug}_${dayBucket}`;
  }

  public parseFeedJson(
    items: Array<{
      title?: string;
      country?: string;
      date?: string;
      impact?: string;
      forecast?: string;
      previous?: string;
      actual?: string;
    }>,
    sourceUrl: string,
    now = Date.now()
  ): EconomicEvent[] {
    const dedup = new Map<string, EconomicEvent>();

    for (const raw of items) {
      const currency = (raw.country || '').toUpperCase();
      if (currency !== 'USD') continue;
      const title = (raw.title || '').trim();
      if (!title) continue;

      const lowerTitle = title.toLowerCase();
      const impactRaw = (raw.impact || 'LOW').toUpperCase();
      const impact: NewsImpact =
        impactRaw === 'HIGH'
          ? 'HIGH'
          : impactRaw === 'MEDIUM'
            ? 'MEDIUM'
            : impactRaw === 'HOLIDAY'
              ? 'HOLIDAY'
              : 'LOW';

      const isTrackedKeyword = TRACKED_USD_KEYWORDS.some((kw) => lowerTitle.includes(kw));
      if (!isTrackedKeyword && impact !== 'HIGH' && impact !== 'MEDIUM') continue;

      const parsedTs = raw.date ? Date.parse(raw.date) : now;
      const timestamp = Number.isFinite(parsedTs) ? parsedTs : now;
      const iso = new Date(timestamp).toISOString();
      const date = iso.slice(0, 10);
      const timeUtc = iso.slice(11, 16);

      const actual = raw.actual?.trim() ? raw.actual.trim() : null;
      const forecast = raw.forecast?.trim() ? raw.forecast.trim() : null;
      const previous = raw.previous?.trim() ? raw.previous.trim() : null;
      const surprise = classifySurprise(title, actual, forecast);
      const interp = buildInterpretations(title, surprise, actual, forecast);
      const id = this.normalizeEventId(title, timestamp);

      dedup.set(id, {
        id,
        title,
        currency: 'USD',
        date,
        timeUtc,
        timestamp,
        impact,
        previous,
        forecast,
        actual,
        releaseStatus: actual ? 'RELEASED' : timestamp < now - 900000 ? 'DELAYED' : 'UPCOMING',
        surprise,
        lifecycle: determineLifecycle(timestamp, actual, now),
        usdInterpretation: interp.usd,
        goldInterpretation: interp.gold,
        preReleaseAnalysis: `Monitoring ${impact} impact USD release: ${title}.`,
        postReleaseAnalysis: actual
          ? `Actual ${actual} vs Forecast ${forecast ?? 'N/A'} (${surprise}).`
          : 'Awaiting official release.',
        sourceUrl,
        retrievedAt: now,
      });
    }

    return Array.from(dedup.values());
  }

  public async refresh(): Promise<ForexFactoryStatus> {
    const primaryUrl =
      process.env.FOREX_FACTORY_URL || 'https://www.forexfactory.com/calendar';
    const publicJsonUrl = 'https://nfs.faireconomy.media/ff_calendar_thisweek.json';
    const now = Date.now();

    // Always try fetching TradingView US economic calendar for verified Actual values
    const tvEvents = await this.fetchTradingViewUsCalendar(now);

    if (now < this.rateLimitedUntil) {
      if (tvEvents.length > 0) {
        const merged = this.mergeActuals(this.db.getEconomicEvents(100), tvEvents, now);
        if (merged.length > 0) {
          this.db.upsertEconomicEvents(merged);
          this.emit('events', this.getEvents());
        }
      }
      return this.getStatus(now);
    }

    try {
      // First check public Forex Factory calendar JSON feed (sanctioned public feed)
      const fetchFf = async () => {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 8000);
        try {
          const res = await fetch(publicJsonUrl, {
            signal: controller.signal,
            headers: { 'User-Agent': 'AI_SMART_XAUUSD/2.0' },
          });
          if (res.status === 429) {
            this.rateLimitedUntil = now + 15 * 60 * 1000;
            throw new Error('HTTP 429 from Forex Factory public feed');
          }
          if (!res.ok) {
            throw new Error(`HTTP ${res.status} from Forex Factory public feed`);
          }
          return (await res.json()) as Array<{
            title?: string;
            country?: string;
            date?: string;
            impact?: string;
            forecast?: string;
            previous?: string;
            actual?: string;
          }>;
        } finally {
          clearTimeout(timer);
        }
      };

      let json: Array<{
        title?: string;
        country?: string;
        date?: string;
        impact?: string;
        forecast?: string;
        previous?: string;
        actual?: string;
      }>;

      if (this.apiRegistry) {
        const ffRes = await this.apiRegistry.fetchWithCache(
          'forexfactory_calendar',
          'calendar:forexfactory_json',
          fetchFf,
          600000
        );
        if (!ffRes.ok) {
          if (ffRes.error.includes('429')) {
            const cached = this.db.getEconomicEvents(100);
            if (cached.length > 0 || tvEvents.length > 0) {
              const base = cached.length > 0 ? cached : tvEvents;
              const merged = cached.length > 0 ? this.mergeActuals(base, tvEvents, now) : tvEvents;
              if (merged.length > 0) {
                this.db.upsertEconomicEvents(merged);
                this.emit('events', this.getEvents());
              }
              this.status = {
                available: true,
                lastFetchAt: now,
                sourceUsed: tvEvents.length > 0 ? 'TradingView Economic Calendar + FF Cache' : primaryUrl,
                errorMessage: null,
                isStale: false,
              };
              return this.status;
            }
          }
          throw new Error(ffRes.error);
        }
        json = ffRes.data;
      } else {
        try {
          json = await fetchFf();
        } catch (ffErr) {
          const msg = ffErr instanceof Error ? ffErr.message : '';
          if (msg.includes('429')) {
            const cached = this.db.getEconomicEvents(100);
            if (cached.length > 0 || tvEvents.length > 0) {
              const base = cached.length > 0 ? cached : tvEvents;
              const merged = cached.length > 0 ? this.mergeActuals(base, tvEvents, now) : tvEvents;
              if (merged.length > 0) {
                this.db.upsertEconomicEvents(merged);
                this.emit('events', this.getEvents());
              }
              this.status = {
                available: true,
                lastFetchAt: now,
                sourceUsed: tvEvents.length > 0 ? 'TradingView Economic Calendar + FF Cache' : primaryUrl,
                errorMessage: null,
                isStale: false,
              };
              return this.status;
            }
          }
          throw ffErr;
        }
      }

      let parsed = this.parseFeedJson(json, primaryUrl, now);
      if (tvEvents.length > 0) {
        parsed = parsed.length > 0 ? this.mergeActuals(parsed, tvEvents, now) : tvEvents;
      }
      if (parsed.length > 0) {
        this.db.upsertEconomicEvents(parsed);
      }

      this.status = {
        available: true,
        lastFetchAt: now,
        sourceUsed: tvEvents.length > 0 ? `${primaryUrl} + TradingView Actuals` : primaryUrl,
        errorMessage: null,
        isStale: false,
      };
      this.emit('events', this.getEvents());
      return this.status;
    } catch (err) {
      if (tvEvents.length > 0) {
        const cached = this.db.getEconomicEvents(100);
        const merged = cached.length > 0 ? this.mergeActuals(cached, tvEvents, now) : tvEvents;
        this.db.upsertEconomicEvents(merged);
        this.status = {
          available: true,
          lastFetchAt: now,
          sourceUsed: 'https://economic-calendar.tradingview.com',
          errorMessage: null,
          isStale: false,
        };
        this.emit('events', this.getEvents());
        return this.status;
      }
      const msg = err instanceof Error ? err.message : 'Forex Factory unavailable';
      this.status = {
        available: false,
        lastFetchAt: this.status.lastFetchAt,
        sourceUsed: primaryUrl,
        errorMessage: `Forex Factory access unavailable (${msg}). Use manual event entry or retry later.`,
        isStale: true,
      };
      this.db.log('WARN', 'ForexFactoryService', this.status.errorMessage ?? 'Forex Factory unavailable');
      return this.status;
    }
  }

  public async refreshTradingViewCalendar(now = Date.now()): Promise<EconomicEvent[]> {
    const tvEvents = await this.fetchTradingViewUsCalendar(now);
    if (tvEvents.length > 0) {
      const cached = this.db.getEconomicEvents(100);
      const merged = cached.length > 0 ? this.mergeActuals(cached, tvEvents, now) : tvEvents;
      if (merged.length > 0) {
        this.db.upsertEconomicEvents(merged);
        this.emit('events', this.getEvents());
      }
    }
    return tvEvents;
  }

  private async fetchTradingViewUsCalendar(now: number): Promise<EconomicEvent[]> {
    const fetchRaw = async (): Promise<EconomicEvent[]> => {
      const fromIso = new Date(now - 3 * 86400000).toISOString();
      const toIso = new Date(now + 5 * 86400000).toISOString();
      const url = `https://economic-calendar.tradingview.com/events?from=${encodeURIComponent(fromIso)}&to=${encodeURIComponent(toIso)}&countries=US`;
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 8000);
      try {
        const res = await fetch(url, {
          signal: controller.signal,
          headers: {
            Origin: 'https://www.tradingview.com',
            Referer: 'https://www.tradingview.com/',
            'User-Agent': 'Mozilla/5.0',
          },
        });
        if (!res.ok) {
          throw new Error(`HTTP ${res.status} from TradingView Economic Calendar`);
        }
        const data = (await res.json()) as {
          result?: Array<{
            id?: string;
            title?: string;
            indicator?: string;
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
        const items = data.result ?? [];
        const fmtVal = (v: number | null | undefined, unit?: string): string | null => {
          if (v === null || v === undefined || Number.isNaN(v)) return null;
          return `${v}${unit ? unit : ''}`;
        };
        const out: EconomicEvent[] = [];
        for (const item of items) {
          if (!item.title || !item.date) continue;
          const ts = Date.parse(item.date);
          if (Number.isNaN(ts)) continue;
          const iso = new Date(ts).toISOString();
          const impact: NewsImpact =
            item.importance === 1 ? 'HIGH' : item.importance === 0 ? 'MEDIUM' : 'LOW';
          const actual = fmtVal(item.actual, item.unit);
          const forecast = fmtVal(item.forecast, item.unit);
          const previous = fmtVal(item.previous, item.unit);
          const surprise = classifySurprise(item.title, actual, forecast);
          const interp = buildInterpretations(item.title, surprise, actual, forecast);
          out.push({
            id: this.normalizeEventId(item.title, ts),
            title: item.title,
            currency: item.currency || 'USD',
            date: iso.slice(0, 10),
            timeUtc: iso.slice(11, 16),
            timestamp: ts,
            impact,
            previous,
            forecast,
            actual,
            releaseStatus: actual ? 'RELEASED' : ts < now - 900000 ? 'DELAYED' : 'UPCOMING',
            surprise,
            lifecycle: determineLifecycle(ts, actual, now),
            usdInterpretation: interp.usd,
            goldInterpretation: interp.gold,
            preReleaseAnalysis: `Monitoring ${impact} impact USD release: ${item.title}.`,
            postReleaseAnalysis: actual
              ? `Actual ${actual} vs Forecast ${forecast ?? 'N/A'} (${surprise}).`
              : 'Awaiting official release.',
            sourceUrl: item.source_url || 'https://www.tradingview.com/economic-calendar/',
            retrievedAt: now,
          });
        }
        return out;
      } finally {
        clearTimeout(timer);
      }
    };

    if (this.apiRegistry) {
      const res = await this.apiRegistry.fetchWithCache(
        'tv_calendar',
        'calendar:tv_us',
        fetchRaw,
        300000
      );
      return res.ok ? res.data : [];
    }
    try {
      return await fetchRaw();
    } catch {
      return [];
    }
  }

  private mergeActuals(
    base: EconomicEvent[],
    tvEvents: EconomicEvent[],
    now: number
  ): EconomicEvent[] {
    if (tvEvents.length === 0) return base;
    const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, ' ').trim().split(/\s+/);

    return base.map((ev) => {
      if (ev.actual) return ev;
      const evWords = norm(ev.title);
      // Match TV event within +-45 minutes with highest title word overlap
      let bestMatch: EconomicEvent | null = null;
      let bestScore = 0;
      for (const tv of tvEvents) {
        if (!tv.actual) continue;
        if (Math.abs(tv.timestamp - ev.timestamp) > 45 * 60 * 1000) continue;
        const tvWords = norm(tv.title);
        const overlap = evWords.filter((w) => w.length >= 3 && tvWords.includes(w)).length;
        if (overlap > bestScore) {
          bestScore = overlap;
          bestMatch = tv;
        }
      }
      if (!bestMatch || bestScore === 0) return ev;
      const actual = bestMatch.actual;
      const forecast = ev.forecast ?? bestMatch.forecast;
      const previous = ev.previous ?? bestMatch.previous;
      const surprise = classifySurprise(ev.title, actual, forecast);
      const interp = buildInterpretations(ev.title, surprise, actual, forecast);
      return {
        ...ev,
        actual,
        forecast,
        previous,
        releaseStatus: 'RELEASED',
        surprise,
        lifecycle: determineLifecycle(ev.timestamp, actual, now),
        usdInterpretation: interp.usd,
        goldInterpretation: interp.gold,
        postReleaseAnalysis: `Actual ${actual} vs Forecast ${forecast ?? 'N/A'} (${surprise}).`,
        retrievedAt: now,
      };
    });
  }
}
