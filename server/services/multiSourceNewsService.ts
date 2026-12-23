import type {
  EconomicEvent,
  MarketSymbol,
  MultiSourceNewsReport,
  NewsBlackoutAssessment,
  NewsIntelligenceArticle,
  UserPreferences,
} from '../../shared/types.js';
import type { ApiProviderRegistry } from './apiRegistry.js';

function normalizeHeadline(title: string): string {
  return title
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\b(the|a|an|in|on|for|to|of|and|with|as|at|by|after|before)\b/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function isNearDuplicate(a: string, b: string): boolean {
  const na = normalizeHeadline(a);
  const nb = normalizeHeadline(b);
  if (!na || !nb) return false;
  if (na === nb || na.includes(nb) || nb.includes(na)) return true;
  const wordsA = new Set(na.split(' '));
  const wordsB = new Set(nb.split(' '));
  let inter = 0;
  for (const w of wordsA) if (wordsB.has(w)) inter++;
  const union = wordsA.size + wordsB.size - inter;
  return union > 0 && inter / union >= 0.65;
}

function decodeXmlEntities(text: string): string {
  return text
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&#x([0-9a-f]+);/gi, (_m, hex) => String.fromCharCode(Number.parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_m, num) => String.fromCharCode(Number.parseInt(num, 10)));
}

function parseRssItems(xml: string, publisher: string): Array<{ title: string; url: string; publishedAt: number }> {
  const items: Array<{ title: string; url: string; publishedAt: number }> = [];
  const matches = xml.match(/<item[\s\S]*?<\/item>/gi) || [];
  for (const block of matches.slice(0, 12)) {
    const rawTitle = block.match(/<title>(?:<!\[CDATA\[)?([\s\S]*?)(?:\]\]>)?<\/title>/i)?.[1] ?? '';
    const link = block.match(/<link>(?:<!\[CDATA\[)?([\s\S]*?)(?:\]\]>)?<\/link>/i)?.[1] ?? '';
    const pubDate = block.match(/<pubDate>(?:<!\[CDATA\[)?([\s\S]*?)(?:\]\]>)?<\/pubDate>/i)?.[1] ?? '';
    const title = decodeXmlEntities(rawTitle.replace(/<[^>]+>/g, '')).trim();
    if (!title) continue;
    const ts = pubDate ? Date.parse(pubDate) : Date.now();
    items.push({
      title,
      url: link.trim() || `https://www.google.com/search?q=${encodeURIComponent(publisher + ' ' + title)}`,
      publishedAt: Number.isFinite(ts) ? ts : Date.now(),
    });
  }
  return items;
}

function scoreHeadline(title: string, now: number, publishedAt: number): {
  category: NewsIntelligenceArticle['category'];
  impact: NewsIntelligenceArticle['impact'];
  sentiment: NewsIntelligenceArticle['sentiment'];
  instruments: MarketSymbol[];
} {
  const lower = title.toLowerCase();
  const isOutdated = now - publishedAt > 48 * 3600 * 1000;

  let category: NewsIntelligenceArticle['category'] = 'MACRO';
  const instruments: MarketSymbol[] = [];

  if (/\b(gold|xau|bullion|precious metal|central bank gold)\b/.test(lower)) {
    category = 'GOLD';
    instruments.push('XAUUSD');
  }
  if (/\b(fed|fomc|powell|ecb|boj|central bank|interest rate|rate cut|rate hike)\b/.test(lower)) {
    category = 'CENTRAL_BANK';
    if (!instruments.includes('XAUUSD')) instruments.push('XAUUSD');
  }
  if (/\b(cpi|pce|nfp|payroll|unemployment|gdp|treasury|yield|dxy|dollar|inflation)\b/.test(lower)) {
    if (!instruments.includes('XAUUSD')) instruments.push('XAUUSD');
  }
  if (instruments.length === 0) instruments.push('XAUUSD');

  const bullScore = (lower.match(/\b(surge|rally|inflow|cut|dovish|bullish|approval|adopt|breakout)\b/g) || []).length;
  const bearScore = (lower.match(/\b(drop|dump|outflow|hike|hawkish|bearish|crackdown|ban|lawsuit|hack)\b/g) || []).length;
  const sentiment: NewsIntelligenceArticle['sentiment'] =
    bullScore > bearScore ? 'BULLISH' : bearScore > bullScore ? 'BEARISH' : 'NEUTRAL';

  const impact: NewsIntelligenceArticle['impact'] = isOutdated
    ? 'OUTDATED'
    : /\b(fomc|cpi|nfp|pce|powell|etf|hack|rate cut|rate hike|sec)\b/.test(lower)
      ? 'HIGH IMPACT'
      : bullScore + bearScore > 0
        ? 'MEDIUM IMPACT'
        : 'LOW IMPACT';

  return { category, impact, sentiment, instruments };
}

/**
 * Configurable event blackout detector (Section 11).
 * Evaluates major USD macro announcements for XAUUSD
 * without blindly blocking every minor calendar item.
 */
export function evaluateNewsBlackout(
  symbol: MarketSymbol,
  events: EconomicEvent[],
  preferences: UserPreferences,
  now = Date.now()
): NewsBlackoutAssessment {
  const beforeMin = preferences.newsBlackoutMinutesBefore ?? 30;

  const highEvents = events.filter((e) => {
    if (e.impact !== 'HIGH') return false;
    return e.currency === 'USD';
  });

  for (const ev of highEvents) {
    const diffMin = Math.round((ev.timestamp - now) / 60000);
    // Past event: if Actual is present it is RELEASED; if missing and >15m past it is STALE_PENDING (never block on stale past events)
    if (diffMin < 0) {
      if (!ev.actual && diffMin >= -15) {
        return {
          blackoutActive: true,
          symbol,
          activeEventTitle: ev.title,
          minutesToEvent: diffMin,
          reason: `News Hold (${symbol}): ${ev.impact} USD event "${ev.title}" released ${Math.abs(diffMin)}m ago — awaiting volatility stabilization.`,
          reasonKm: `ផ្អាកជួញដូរ (${symbol}): ព្រឹត្តិការណ៍ ${ev.title} (${Math.abs(diffMin)} នាទីមុន) — រង់ចាំទីផ្សារស្ងប់ស្ងាត់។`,
        };
      }
      continue;
    }
    if (diffMin <= beforeMin) {
      return {
        blackoutActive: true,
        symbol,
        activeEventTitle: ev.title,
        minutesToEvent: diffMin,
        reason: `News Hold (${symbol}): ${ev.impact} USD event "${ev.title}" in ${diffMin}m (30m pre-release blackout).`,
        reasonKm: `ផ្អាកជួញដូរ (${symbol}): ព្រឹត្តិការណ៍ ${ev.title} ក្នុងរយៈពេល ${diffMin} នាទីទៀត។`,
      };
    }
  }

  return {
    blackoutActive: false,
    symbol,
    activeEventTitle: null,
    minutesToEvent: null,
    reason: null,
    reasonKm: null,
  };
}

/**
 * Multi-Source News Research & Deduplication Engine (Section 5).
 * Combines ForexFactory Economic Events and optional Finnhub forex news
 * when FINNHUB_API_KEY is present in backend env vars.
 */
export class MultiSourceNewsService {
  private lastReport: MultiSourceNewsReport = {
    available: false,
    unavailableReason: 'News scan not yet executed',
    lastUpdatedAt: null,
    goldNews: [],
    centralBankNews: [],
    disagreementWarnings: [],
    deduplicatedRemovedCount: 0,
    sourceSummaries: [],
  };

  constructor(private readonly registry: ApiProviderRegistry) {}

  public getLatestReport(): MultiSourceNewsReport {
    return this.lastReport;
  }

  public async refresh(
    economicEvents: EconomicEvent[],
    now = Date.now()
  ): Promise<MultiSourceNewsReport> {
    const rawArticles: NewsIntelligenceArticle[] = [];
    const sourceSummaries: MultiSourceNewsReport['sourceSummaries'] = [];

    // 1. Economic Calendar events -> Gold & Central Bank items
    let ffCount = 0;
    for (const ev of economicEvents.slice(0, 25)) {
      if (ev.impact !== 'HIGH' && ev.impact !== 'MEDIUM') continue;
      ffCount++;
      const scored = scoreHeadline(ev.title, now, ev.timestamp);
      const sentiment: NewsIntelligenceArticle['sentiment'] =
        ev.surprise === 'POSITIVE SURPRISE'
          ? 'BEARISH'
          : ev.surprise === 'NEGATIVE SURPRISE'
            ? 'BULLISH'
            : 'NEUTRAL';
      rawArticles.push({
        id: `ff_${ev.id}`,
        headline: `${ev.title} (${ev.currency} ${ev.impact})${ev.actual ? ` · Actual ${ev.actual} vs Fcst ${ev.forecast ?? '-'}` : ''}`,
        headlineKm: `${ev.title} (${ev.currency} ${ev.impact})${ev.actual ? ` · លទ្ធផលពិត ${ev.actual} ធៀបព្យាករណ៍ ${ev.forecast ?? '-'}` : ''}`,
        publisher: 'ForexFactory Economic Calendar',
        publishedAt: ev.retrievedAt || now,
        eventTime: ev.timestamp,
        url: ev.sourceUrl || 'https://www.forexfactory.com/calendar',
        category: /\b(fed|fomc|powell)\b/i.test(ev.title) ? 'CENTRAL_BANK' : 'MACRO',
        reliability: 'PRIMARY',
        impact: ev.impact === 'HIGH' ? 'HIGH IMPACT' : 'MEDIUM IMPACT',
        sentiment,
        instruments: ['XAUUSD'],
        consensusCount: 1,
        pricedInAssessment: ev.actual
          ? `Surprise: ${ev.surprise}. Verify actual M15/M5 reaction before trading.`
          : 'Upcoming scheduled release — priced-in status pending actual print.',
        summaryEn: ev.postReleaseAnalysis || ev.goldInterpretation || ev.usdInterpretation,
        summaryKm: ev.actual
          ? `${ev.title}: លទ្ធផល ${ev.actual} (${ev.surprise}) — ត្រូវផ្ទៀងផ្ទាត់ប្រតិកម្មតម្លៃ M15/M5 មុនពេលចូលទីផ្សារ។`
          : `${ev.title}: កំពុងរង់ចាំការប្រកាសផ្លូវការ — អាចបង្កការប្រែប្រួលតម្លៃខ្លាំង។`,
      });
    }
    sourceSummaries.push({
      source: 'ForexFactory Economic Calendar',
      ok: economicEvents.length > 0,
      count: ffCount,
      freshness: economicEvents.length > 0 ? 'REALTIME' : 'UNAVAILABLE',
    });


    // 2. Public Multi-Source Gold & Macro RSS feeds (Google News Gold, CNBC Economy, Investing Commodities)
    const rssFeeds = [
      {
        publisher: 'Google News Gold & Fed',
        url: 'https://news.google.com/rss/search?q=XAUUSD+OR+gold+price+Fed&hl=en-US&gl=US&ceid=US:en',
      },
      {
        publisher: 'CNBC Economy',
        url: 'https://www.cnbc.com/id/20910258/device/rss/rss.html',
      },
      {
        publisher: 'Investing.com Commodities',
        url: 'https://www.investing.com/rss/news_11.rss',
      },
    ];
    const rssRes = await this.registry.fetchWithCache(
      'crypto_rss_multi',
      'news:rss:gold_macro_multi',
      async () => {
        const fetched: NewsIntelligenceArticle[] = [];
        const perSource: MultiSourceNewsReport['sourceSummaries'] = [];
        await Promise.allSettled(
          rssFeeds.map(async (feed) => {
            const controller = new AbortController();
            const timer = setTimeout(() => controller.abort(), 2500);
            try {
              const res = await fetch(feed.url, {
                signal: controller.signal,
                headers: {
                  'User-Agent': 'Mozilla/5.0 (compatible; ZodiceAI/2.0)',
                  Accept: 'application/rss+xml, application/xml, text/xml;q=0.9, */*;q=0.8',
                },
              });
              if (!res.ok) {
                perSource.push({ source: feed.publisher, ok: false, count: 0, freshness: 'UNAVAILABLE' });
                return;
              }
              const xml = await res.text();
              const parsed = parseRssItems(xml, feed.publisher);
              perSource.push({
                source: feed.publisher,
                ok: parsed.length > 0,
                count: parsed.length,
                freshness: parsed.length > 0 ? 'REALTIME' : 'UNAVAILABLE',
              });
              for (let i = 0; i < parsed.length; i++) {
                const item = parsed[i];
                const scored = scoreHeadline(item.title, now, item.publishedAt);
                fetched.push({
                  id: `rss_${feed.publisher.toLowerCase().replace(/[^a-z0-9]/g, '_')}_${item.publishedAt}_${i}`,
                  headline: item.title,
                  headlineKm: item.title,
                  publisher: feed.publisher,
                  publishedAt: item.publishedAt,
                  url: item.url,
                  category: scored.category,
                  reliability: 'VERIFIED_MEDIA',
                  impact: scored.impact,
                  sentiment: scored.sentiment,
                  instruments: scored.instruments,
                  consensusCount: 1,
                  pricedInAssessment: 'Headlines provide macro context — confirm price action on H1/M15/M5 before entering.',
                  summaryEn: `${feed.publisher}: ${item.title}`,
                  summaryKm: `${feed.publisher}: ${item.title}`,
                });
              }
            } finally {
              clearTimeout(timer);
            }
          })
        );
        if (fetched.length === 0) {
          throw new Error('All public RSS feeds returned empty or unreachable');
        }
        return { fetched, perSource };
      },
      300000
    );
    if (rssRes.ok) {
      rawArticles.push(...rssRes.data.fetched);
      sourceSummaries.push(...rssRes.data.perSource);
    } else {
      sourceSummaries.push({
        source: 'Public Gold & Macro RSS',
        ok: false,
        count: 0,
        freshness: 'UNAVAILABLE',
      });
    }

    // 3. Optional Finnhub News API when FINNHUB_API_KEY is configured in backend env
    const finnhubKey = this.registry.getApiKey('FINNHUB_API_KEY');
    if (finnhubKey) {
      const fhRes = await this.registry.fetchWithCache(
        'finnhub_news',
        'news:finnhub:general_forex',
        async () => {
          const json = await this.registry.fetchJson<Array<{
            id: number;
            headline: string;
            source: string;
            url: string;
            datetime: number;
            summary: string;
          }>>(`https://finnhub.io/api/v1/news?category=forex&token=${encodeURIComponent(finnhubKey)}`);
          return json.slice(0, 12).map((a) => {
            const pubMs = a.datetime * 1000;
            const scored = scoreHeadline(`${a.headline} ${a.summary}`, now, pubMs);
            return {
              id: `fh_${a.id}`,
              headline: a.headline,
              headlineKm: `${a.headline} (${a.source})`,
              publisher: a.source || 'Finnhub',
              publishedAt: pubMs,
              url: a.url,
              category: scored.category,
              reliability: 'VERIFIED_MEDIA' as const,
              impact: scored.impact,
              sentiment: scored.sentiment,
              instruments: scored.instruments,
              consensusCount: 1,
              pricedInAssessment: 'Verify macro/USD reaction on XAUUSD before acting.',
              summaryEn: a.summary || a.headline,
              summaryKm: `ប្រភព ${a.source}: ${a.headline}`,
            } satisfies NewsIntelligenceArticle;
          });
        },
        300000
      );
      if (fhRes.ok) {
        rawArticles.push(...fhRes.data);
        sourceSummaries.push({ source: 'Finnhub News API', ok: true, count: fhRes.data.length, freshness: 'REALTIME' });
      }
    }

    // Deduplicate syndicated articles & track multi-source consensus without inflating counts
    const unique: NewsIntelligenceArticle[] = [];
    let removed = 0;
    for (const candidate of rawArticles) {
      const match = unique.find((u) => isNearDuplicate(u.headline, candidate.headline));
      if (match) {
        removed += 1;
        if (match.publisher !== candidate.publisher) {
          match.consensusCount += 1;
        }
      } else {
        unique.push({ ...candidate });
      }
    }

    const sorted = unique.sort((a, b) => b.publishedAt - a.publishedAt);
    const goldNews = sorted.filter((a) => a.instruments.includes('XAUUSD')).slice(0, 15);
    const centralBankNews = sorted.filter((a) => a.category === 'CENTRAL_BANK' || a.category === 'MACRO').slice(0, 12);

    // Detect contradicting directional claims across recent high/medium sources
    const disagreementWarnings: string[] = [];
    const checkConflict = (label: string, subset: NewsIntelligenceArticle[]) => {
      const recent = subset.filter((a) => a.impact === 'HIGH IMPACT' || a.impact === 'MEDIUM IMPACT');
      const bulls = recent.filter((a) => a.sentiment === 'BULLISH').length;
      const bears = recent.filter((a) => a.sentiment === 'BEARISH').length;
      if (bulls > 0 && bears > 0) {
        disagreementWarnings.push(`${label} news sources show mixed signals (${bulls} bullish vs ${bears} bearish headlines) — rely on price-action confirmation.`);
      }
    };
    checkConflict('XAUUSD', goldNews);

    const available = sorted.length > 0;
    this.lastReport = {
      available,
      unavailableReason: available ? null : 'NEWS DATA UNAVAILABLE — All configured news feeds returned empty or offline.',
      lastUpdatedAt: available ? now : this.lastReport.lastUpdatedAt,
      goldNews,
      centralBankNews,
      disagreementWarnings,
      deduplicatedRemovedCount: removed,
      sourceSummaries,
    };
    return this.lastReport;
  }
}
