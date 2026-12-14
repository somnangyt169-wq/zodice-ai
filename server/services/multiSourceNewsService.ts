import type {
  BtcNewsItem,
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

function parseRssItems(xml: string, publisher: string): Array<{ title: string; url: string; publishedAt: number }> {
  const items: Array<{ title: string; url: string; publishedAt: number }> = [];
  const matches = xml.match(/<item[\s\S]*?<\/item>/gi) || [];
  for (const block of matches.slice(0, 15)) {
    const rawTitle = block.match(/<title>(?:<!\[CDATA\[)?([\s\S]*?)(?:\]\]>)?<\/title>/i)?.[1] ?? '';
    const link = block.match(/<link>(?:<!\[CDATA\[)?([\s\S]*?)(?:\]\]>)?<\/link>/i)?.[1] ?? '';
    const pubDate = block.match(/<pubDate>(?:<!\[CDATA\[)?([\s\S]*?)(?:\]\]>)?<\/pubDate>/i)?.[1] ?? '';
    const title = rawTitle.replace(/<[^>]+>/g, '').trim();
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
  if (/\b(bitcoin|btc|etf|crypto|binance|coinbase|sec|halving|liquidation)\b/.test(lower)) {
    category = lower.includes('sec') || lower.includes('regulat') ? 'REGULATION' : 'BITCOIN';
    if (!instruments.includes('BTCUSDT')) instruments.push('BTCUSDT');
  }
  if (/\b(fed|fomc|powell|ecb|boj|central bank|interest rate|rate cut|rate hike)\b/.test(lower)) {
    category = 'CENTRAL_BANK';
    if (!instruments.includes('XAUUSD')) instruments.push('XAUUSD');
    if (!instruments.includes('BTCUSDT')) instruments.push('BTCUSDT');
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
 * Evaluates major USD & crypto macro announcements separately for Gold and Bitcoin
 * without blindly blocking every minor calendar item.
 */
export function evaluateNewsBlackout(
  symbol: MarketSymbol,
  events: EconomicEvent[],
  preferences: UserPreferences,
  now = Date.now()
): NewsBlackoutAssessment {
  const beforeMin = preferences.newsBlackoutMinutesBefore ?? (symbol === 'XAUUSD' ? 30 : 20);
  const afterMin = preferences.newsBlackoutMinutesAfter ?? (symbol === 'XAUUSD' ? 30 : 20);

  const highEvents = events.filter((e) => {
    if (e.impact !== 'HIGH') return false;
    if (symbol === 'BTCUSDT') {
      return /\b(fomc|fed|cpi|pce|powell|nfp|interest rate|federal funds)\b/i.test(e.title);
    }
    return e.currency === 'USD';
  });

  for (const ev of highEvents) {
    const diffMin = Math.round((ev.timestamp - now) / 60000);
    if (diffMin >= -afterMin && diffMin <= beforeMin) {
      const timingLabel = diffMin >= 0 ? `in ${diffMin}m` : `${Math.abs(diffMin)}m ago`;
      const timingKm = diffMin >= 0 ? `ក្នុងរយៈពេល ${diffMin} នាទីទៀត` : `កន្លងផុតទៅ ${Math.abs(diffMin)} នាទីមុន`;
      return {
        blackoutActive: true,
        symbol,
        activeEventTitle: ev.title,
        minutesToEvent: diffMin,
        reason: `News Blackout (${symbol}): ${ev.impact} USD event "${ev.title}" (${timingLabel}). Avoid whipsaw spikes.`,
        reasonKm: `ផ្អាកជួញដូរដោយសារព័ត៌មាន (${symbol}): ព្រឹត្តិការណ៍ ${ev.title} (${timingKm}) — ជៀសវាងការប្រែប្រួលខ្លាំង។`,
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
 * Combines ForexFactory Economic Events, BtcNewsEngine articles, public Crypto RSS feeds,
 * and optional Finnhub news when FINNHUB_API_KEY is present in backend env vars.
 */
export class MultiSourceNewsService {
  private lastReport: MultiSourceNewsReport = {
    available: false,
    unavailableReason: 'News scan not yet executed',
    lastUpdatedAt: null,
    goldNews: [],
    btcNews: [],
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
    btcEngineNews: BtcNewsItem[],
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
        instruments: /\b(fed|fomc|cpi|pce|powell|nfp)\b/i.test(ev.title) ? ['XAUUSD', 'BTCUSDT'] : ['XAUUSD'],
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

    // 2. Existing BtcNewsEngine articles
    for (const item of btcEngineNews.slice(0, 15)) {
      rawArticles.push({
        id: `btc_${item.id}`,
        headline: item.title,
        headlineKm: `${item.title} (${item.category})`,
        publisher: item.source,
        publishedAt: item.publishedAt,
        url: item.url,
        category: item.category === 'FED_MACRO' ? 'CENTRAL_BANK' : item.category === 'REGULATION' ? 'REGULATION' : 'BITCOIN',
        reliability: item.verified ? 'VERIFIED_MEDIA' : 'UNCONFIRMED',
        impact: item.impact === 'HIGH' ? 'HIGH IMPACT' : item.impact === 'MEDIUM' ? 'MEDIUM IMPACT' : 'LOW IMPACT',
        sentiment: item.sentiment,
        instruments: item.category === 'FED_MACRO' ? ['BTCUSDT', 'XAUUSD'] : ['BTCUSDT'],
        consensusCount: 1,
        pricedInAssessment: 'Compare headline sentiment against spot/futures volume & M15 reaction.',
        summaryEn: item.summary,
        summaryKm: `${item.source}: ${item.relevanceToBtc}`,
      });
    }
    sourceSummaries.push({
      source: 'BTC News Aggregator',
      ok: btcEngineNews.length > 0,
      count: btcEngineNews.length,
      freshness: btcEngineNews.length > 0 ? 'REALTIME' : 'UNAVAILABLE',
    });

    // 3. Public Multi-Source Crypto & Macro RSS (CoinDesk / Cointelegraph)
    const rssRes = await this.registry.fetchWithCache(
      'crypto_rss_multi',
      'news:crypto_rss_multi',
      async () => {
        const feeds = [
          { publisher: 'CoinDesk', url: 'https://www.coindesk.com/arc/outboundfeeds/rss/' },
          { publisher: 'Cointelegraph', url: 'https://cointelegraph.com/rss' },
        ];
        const collected: NewsIntelligenceArticle[] = [];
        const results = await Promise.allSettled(
          feeds.map(async (f) => {
            const controller = new AbortController();
            const timer = setTimeout(() => controller.abort(), 5000);
            try {
              const res = await fetch(f.url, { signal: controller.signal });
              if (!res.ok) return [];
              const xml = await res.text();
              return parseRssItems(xml, f.publisher).map((r) => ({ ...r, publisher: f.publisher }));
            } finally {
              clearTimeout(timer);
            }
          })
        );
        for (const r of results) {
          if (r.status !== 'fulfilled') continue;
          for (const item of r.value.slice(0, 8)) {
            const scored = scoreHeadline(item.title, now, item.publishedAt);
            collected.push({
              id: `rss_${item.publisher}_${Math.abs(item.title.length * item.publishedAt)}`,
              headline: item.title,
              headlineKm: `${item.title} (${item.publisher})`,
              publisher: item.publisher,
              publishedAt: item.publishedAt,
              url: item.url,
              category: scored.category,
              reliability: 'VERIFIED_MEDIA',
              impact: scored.impact,
              sentiment: scored.sentiment,
              instruments: scored.instruments,
              consensusCount: 1,
              pricedInAssessment: 'Distinguish headline interpretation from verified candle reaction.',
              summaryEn: `${item.publisher}: ${item.title}`,
              summaryKm: `ប្រភព ${item.publisher}: ${item.title} (ត្រូវផ្ទៀងផ្ទាត់ជាមួយចលនាតម្លៃពិត)។`,
            });
          }
        }
        if (collected.length === 0) throw new Error('Public RSS feeds returned 0 articles');
        return collected;
      },
      300000
    );
    if (rssRes.ok) {
      rawArticles.push(...rssRes.data);
      sourceSummaries.push({ source: 'CoinDesk / Cointelegraph RSS', ok: true, count: rssRes.data.length, freshness: 'REALTIME' });
    } else {
      sourceSummaries.push({ source: 'CoinDesk / Cointelegraph RSS', ok: false, count: 0, freshness: 'UNAVAILABLE' });
    }

    // 4. Optional Finnhub News API when FINNHUB_API_KEY is configured in backend env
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
    const goldNews = sorted.filter((a) => a.instruments.includes('XAUUSD') && a.category !== 'BITCOIN').slice(0, 15);
    const btcNews = sorted.filter((a) => a.instruments.includes('BTCUSDT')).slice(0, 15);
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
    checkConflict('BTCUSDT', btcNews);

    const available = sorted.length > 0;
    this.lastReport = {
      available,
      unavailableReason: available ? null : 'NEWS DATA UNAVAILABLE — All configured news feeds returned empty or offline.',
      lastUpdatedAt: available ? now : this.lastReport.lastUpdatedAt,
      goldNews,
      btcNews,
      centralBankNews,
      disagreementWarnings,
      deduplicatedRemovedCount: removed,
      sourceSummaries,
    };
    return this.lastReport;
  }
}
