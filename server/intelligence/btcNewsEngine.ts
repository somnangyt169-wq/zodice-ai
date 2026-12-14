import { EventEmitter } from 'node:events';
import type {
  BtcNewsCategory,
  BtcNewsItem,
  BtcNewsSentiment,
  BtcNewsStatus,
  EconomicEvent,
} from '../../shared/types.js';

const VERIFIED_CRYPTO_SOURCES = [
  'coindesk',
  'cointelegraph',
  'theblock',
  'the block',
  'decrypt',
  'bloomberg',
  'reuters',
  'wsj',
  'financial times',
  'bitcoin magazine',
  'binance',
  'coinbase',
  'sec',
  'federal reserve',
  'forexfactory',
];

const BULLISH_TERMS = [
  'etf inflow',
  'inflows',
  'approval',
  'approved',
  'institutional',
  'accumulation',
  'adopt',
  'rate cut',
  'dovish',
  'bullish',
  'rally',
  'surge',
  'breakout',
  'all-time high',
  'treasury buys',
];

const BEARISH_TERMS = [
  'etf outflow',
  'outflows',
  'hack',
  'exploit',
  'lawsuit',
  'sec sues',
  'crackdown',
  'ban',
  'insolvency',
  'bankruptcy',
  'rate hike',
  'hawkish',
  'sell-off',
  'liquidation',
  'bearish',
  'dump',
  'tariff',
];

function classifyBtcNews(
  title: string,
  body: string,
  source: string
): {
  category: BtcNewsCategory;
  impact: 'HIGH' | 'MEDIUM' | 'LOW';
  sentiment: BtcNewsSentiment;
  verified: boolean;
  relevanceToBtc: string;
} {
  const text = `${title} ${body}`.toLowerCase();
  const srcLower = source.toLowerCase();

  let category: BtcNewsCategory = 'BTC';
  if (text.includes('etf') || text.includes('blackrock') || text.includes('fidelity') || text.includes('institutional')) {
    category = 'ETF';
  } else if (text.includes('fed') || text.includes('fomc') || text.includes('cpi') || text.includes('inflation') || text.includes('nfp') || text.includes('payroll') || text.includes('powell')) {
    category = 'FED_MACRO';
  } else if (text.includes('sec') || text.includes('cftc') || text.includes('regulat') || text.includes('congress') || text.includes('bill')) {
    category = 'REGULATION';
  } else if (text.includes('binance') || text.includes('coinbase') || text.includes('exchange') || text.includes('bybit') || text.includes('okx')) {
    category = 'EXCHANGE';
  } else if (text.includes('halving') || text.includes('mining') || text.includes('hashrate') || text.includes('lightning') || text.includes('taproot')) {
    category = 'BLOCKCHAIN';
  }

  let bullHits = 0;
  let bearHits = 0;
  for (const t of BULLISH_TERMS) if (text.includes(t)) bullHits++;
  for (const t of BEARISH_TERMS) if (text.includes(t)) bearHits++;

  const sentiment: BtcNewsSentiment =
    bullHits > bearHits ? 'BULLISH' : bearHits > bullHits ? 'BEARISH' : 'NEUTRAL';

  const impact: 'HIGH' | 'MEDIUM' | 'LOW' =
    category === 'ETF' || category === 'FED_MACRO' || bullHits + bearHits >= 2
      ? 'HIGH'
      : category === 'REGULATION' || category === 'EXCHANGE'
        ? 'MEDIUM'
        : 'LOW';

  const verified = VERIFIED_CRYPTO_SOURCES.some((s) => srcLower.includes(s));

  const relevanceToBtc =
    category === 'ETF'
      ? 'Spot ETF & institutional capital flow catalyst for BTCUSDT.'
      : category === 'FED_MACRO'
        ? 'US liquidity & Fed rate expectation driver impacting BTCUSDT risk appetite.'
        : category === 'REGULATION'
          ? 'Regulatory clarity/enforcement risk affecting US & global BTC participation.'
          : category === 'EXCHANGE'
            ? 'Exchange liquidity, custody, or market-structure development.'
            : 'Direct Bitcoin network/market sentiment update (confirm with technicals).';

  return { category, impact, sentiment, verified, relevanceToBtc };
}

/**
 * Dedicated BTCUSDT News & Macro Intelligence Engine.
 * Zero paid API keys required. Distinguishes verified vs unconfirmed reports.
 * Never generates trading signals from news sentiment alone.
 */
export class BtcNewsEngine extends EventEmitter {
  private items: BtcNewsItem[] = [];
  private status: BtcNewsStatus = {
    available: false,
    lastFetchAt: null,
    sourceUsed: 'CryptoCompare Public News + Fed Macro',
    errorMessage: null,
    isStale: true,
    overallSentiment: 'NEUTRAL',
    highImpactCount: 0,
  };
  private timer: NodeJS.Timeout | null = null;

  public start(intervalMs = 600000): void {
    if (this.timer) return;
    void this.refresh();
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

  public getNews(macroEvents: EconomicEvent[] = []): {
    items: BtcNewsItem[];
    status: BtcNewsStatus;
  } {
    const macroMapped: BtcNewsItem[] = macroEvents
      .filter((e) => e.currency === 'USD' && e.impact === 'HIGH')
      .slice(-6)
      .map((e) => {
        const sentiment: BtcNewsSentiment =
          e.surprise === 'NEGATIVE SURPRISE'
            ? 'BULLISH' // softer USD data often supports BTC liquidity
            : e.surprise === 'POSITIVE SURPRISE'
              ? 'BEARISH'
              : 'NEUTRAL';
        return {
          id: `btc_macro_${e.id}`,
          title: `US Macro: ${e.title} (${e.date} ${e.timeUtc} UTC)`,
          publishedAt: e.timestamp,
          source: 'ForexFactory / US Macro',
          url: e.sourceUrl,
          category: 'FED_MACRO',
          impact: 'HIGH',
          sentiment,
          verified: true,
          relevanceToBtc: 'High-impact US macro release affecting DXY, yields, and BTCUSDT volatility.',
          summary: e.actual
            ? `Actual ${e.actual} vs Forecast ${e.forecast ?? 'N/A'} (${e.surprise}).`
            : `Upcoming release (Forecast: ${e.forecast ?? 'Pending'}). Expect volatility spikes.`,
        };
      });

    const combined = [...this.items, ...macroMapped]
      .sort((a, b) => b.publishedAt - a.publishedAt)
      .slice(0, 40);

    const bullCount = combined.filter((i) => i.sentiment === 'BULLISH').length;
    const bearCount = combined.filter((i) => i.sentiment === 'BEARISH').length;
    const overallSentiment: BtcNewsSentiment =
      bullCount > bearCount + 1 ? 'BULLISH' : bearCount > bullCount + 1 ? 'BEARISH' : 'NEUTRAL';
    const highImpactCount = combined.filter((i) => i.impact === 'HIGH').length;

    const isStale =
      this.status.lastFetchAt === null || Date.now() - this.status.lastFetchAt > 3600 * 1000;

    return {
      items: combined,
      status: {
        ...this.status,
        isStale,
        overallSentiment,
        highImpactCount,
      },
    };
  }

  public async refresh(): Promise<BtcNewsStatus> {
    const now = Date.now();
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 8000);
      const res = await fetch(
        'https://min-api.cryptocompare.com/data/v2/news/?categories=BTC,Regulation,Macroeconomics&lang=EN',
        { signal: controller.signal }
      );
      clearTimeout(timer);

      if (!res.ok) {
        throw new Error(`HTTP ${res.status} from CryptoCompare News API`);
      }

      const json = (await res.json()) as {
        Data?: Array<{
          id?: string;
          title?: string;
          body?: string;
          published_on?: number;
          url?: string;
          source_info?: { name?: string };
          source?: string;
        }>;
      };

      const raw = json.Data ?? [];
      this.items = raw.slice(0, 30).map((item, idx) => {
        const title = (item.title || 'Bitcoin Market Update').trim();
        const body = (item.body || '').trim();
        const source = item.source_info?.name || item.source || 'Crypto News';
        const classified = classifyBtcNews(title, body, source);
        return {
          id: `btc_news_${item.id || idx}_${item.published_on || now}`,
          title,
          publishedAt: (item.published_on ? item.published_on * 1000 : now),
          source,
          url: item.url || 'https://www.cryptocompare.com/news/',
          category: classified.category,
          impact: classified.impact,
          sentiment: classified.sentiment,
          verified: classified.verified,
          relevanceToBtc: classified.relevanceToBtc,
          summary: body.length > 220 ? `${body.slice(0, 217)}...` : body,
        };
      });

      this.status = {
        available: true,
        lastFetchAt: now,
        sourceUsed: 'CryptoCompare Public News + US Macro',
        errorMessage: null,
        isStale: false,
        overallSentiment: 'NEUTRAL',
        highImpactCount: this.items.filter((i) => i.impact === 'HIGH').length,
      };
      this.emit('news', this.getNews());
      return this.status;
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'BTC news feed unavailable';
      this.status = {
        ...this.status,
        available: this.items.length > 0,
        errorMessage: `BTC news fetch warning: ${msg}`,
        isStale: true,
      };
      return this.status;
    }
  }
}
