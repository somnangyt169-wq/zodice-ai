import type {
  ApiFreshnessStatus,
  MarketDataValidationResult,
  MarketSymbol,
  TickData,
  TradingViewStatus,
} from '../../shared/types.js';
import type { ApiProviderRegistry } from './apiRegistry.js';

export interface ReferencePriceQuote {
  provider: string;
  price: number;
  bid?: number;
  ask?: number;
  timestamp: number;
  spotVsFuturesNote?: string | null;
}

/**
 * Market Data Verification Engine (Section 2).
 * Cross-checks primary TradingView data against authorized public reference APIs
 * (Binance Spot / Futures for BTCUSDT; TradingView Scanner / GoldAPI when configured for XAUUSD).
 * Never averages unrelated prices; returns DATA CONFLICT when discrepancy exceeds tolerance.
 */
export class MarketDataVerificationService {
  constructor(private readonly registry: ApiProviderRegistry) {}

  public async fetchReferenceQuote(symbol: MarketSymbol): Promise<ReferencePriceQuote | null> {
    if (symbol === 'BTCUSDT') {
      const res = await this.registry.fetchWithCache(
        'binance_spot',
        'ref:BTCUSDT:binance_spot',
        async () => {
          const json = await this.registry.fetchJson<{
            symbol: string;
            bidPrice: string;
            askPrice: string;
          }>('https://api.binance.com/api/v3/ticker/bookTicker?symbol=BTCUSDT');
          const bid = Number.parseFloat(json.bidPrice);
          const ask = Number.parseFloat(json.askPrice);
          if (!Number.isFinite(bid) || !Number.isFinite(ask) || bid <= 0) {
            throw new Error('Invalid Binance Spot BookTicker payload');
          }
          return {
            provider: 'Binance Spot API (BTCUSDT)',
            price: Number(((bid + ask) / 2).toFixed(2)),
            bid,
            ask,
            timestamp: Date.now(),
            spotVsFuturesNote: 'Verified Spot BookTicker benchmark (distinct from Perpetual Futures)',
          } satisfies ReferencePriceQuote;
        },
        15000
      );
      return res.ok ? res.data : null;
    }

    // XAUUSD: Use GoldAPI when GOLD_API_KEY is configured, otherwise cross-check TradingView CFD Scanner
    const goldKey = this.registry.getApiKey('GOLD_API_KEY');
    if (goldKey) {
      const goldRes = await this.registry.fetchWithCache(
        'gold_api',
        'ref:XAUUSD:goldapi',
        async () => {
          const json = await this.registry.fetchJson<{ price?: number; bid?: number; ask?: number; timestamp?: number }>(
            'https://www.goldapi.io/api/XAU/USD',
            { headers: { 'x-access-token': goldKey } }
          );
          if (!json.price || json.price <= 0) throw new Error('Invalid GoldAPI response');
          return {
            provider: 'GoldAPI Spot Reference (XAU/USD)',
            price: Number(json.price.toFixed(2)),
            bid: json.bid,
            ask: json.ask,
            timestamp: (json.timestamp ? json.timestamp * 1000 : Date.now()),
          } satisfies ReferencePriceQuote;
        },
        60000
      );
      if (goldRes.ok) return goldRes.data;
    }

    const tvRef = await this.registry.fetchWithCache(
      'tv_market',
      'ref:XAUUSD:tv_cfd',
      async () => {
        const json = await this.registry.fetchJson<{ data?: Array<{ d?: number[] }> }>(
          'https://scanner.tradingview.com/cfd/scan',
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              symbols: { tickers: ['FOREXCOM:XAUUSD'] },
              columns: ['close', 'bid', 'ask'],
            }),
          }
        );
        const row = json.data?.[0]?.d;
        if (!row || !row[0]) throw new Error('TradingView CFD reference unavailable');
        return {
          provider: 'TradingView Reference (FOREXCOM:XAUUSD)',
          price: Number(row[0].toFixed(2)),
          bid: row[1] ? Number(row[1].toFixed(2)) : undefined,
          ask: row[2] ? Number(row[2].toFixed(2)) : undefined,
          timestamp: Date.now(),
        } satisfies ReferencePriceQuote;
      },
      15000
    );
    return tvRef.ok ? tvRef.data : null;
  }

  public validateSnapshot(params: {
    symbol: MarketSymbol;
    tvStatus: TradingViewStatus;
    tick: TickData | null;
    referenceQuote: ReferencePriceQuote | null;
    tolerancePct?: number;
    now?: number;
  }): MarketDataValidationResult {
    const now = params.now ?? Date.now();
    const tolerancePct = params.tolerancePct ?? (params.symbol === 'BTCUSDT' ? 0.5 : 0.45);
    const { symbol, tvStatus, tick, referenceQuote } = params;

    const dataFreshness: ApiFreshnessStatus =
      !tick || tvStatus.feedStatus === 'DISCONNECTED'
        ? 'UNAVAILABLE'
        : tvStatus.isStale || tvStatus.feedStatus === 'STALE' || tvStatus.feedStatus === 'DELAYED'
          ? 'DELAYED'
          : 'REALTIME';

    if (!tick || dataFreshness === 'UNAVAILABLE') {
      return {
        valid: false,
        conflictDetected: false,
        symbol,
        primaryProvider: tvStatus.sourceName || 'TradingView',
        referenceProvider: referenceQuote?.provider ?? null,
        primaryPrice: null,
        referencePrice: referenceQuote?.price ?? null,
        discrepancyAbs: null,
        discrepancyPct: null,
        tolerancePct,
        bidAskConsistent: false,
        dataFreshness,
        timestampDiscrepancyMs: null,
        spotVsFuturesNote: referenceQuote?.spotVsFuturesNote ?? null,
        reason: `Primary ${symbol} market feed unavailable (${tvStatus.feedStatus}).`,
        validatedAt: now,
      };
    }

    const bidAskConsistent = tick.bid > 0 && tick.ask >= tick.bid && tick.spread >= 0;
    if (!bidAskConsistent) {
      return {
        valid: false,
        conflictDetected: true,
        symbol,
        primaryProvider: tvStatus.sourceName,
        referenceProvider: referenceQuote?.provider ?? null,
        primaryPrice: tick.last || tick.bid,
        referencePrice: referenceQuote?.price ?? null,
        discrepancyAbs: null,
        discrepancyPct: null,
        tolerancePct,
        bidAskConsistent: false,
        dataFreshness,
        timestampDiscrepancyMs: null,
        reason: `DATA CONFLICT — Inverted or invalid bid/ask quote (${tick.bid} / ${tick.ask}).`,
        validatedAt: now,
      };
    }

    const primaryPrice = tick.last || tick.bid;
    let discrepancyAbs: number | null = null;
    let discrepancyPct: number | null = null;
    let timestampDiscrepancyMs: number | null = null;
    let conflictDetected = false;

    if (referenceQuote && referenceQuote.price > 0) {
      discrepancyAbs = Number(Math.abs(primaryPrice - referenceQuote.price).toFixed(2));
      discrepancyPct = Number(((discrepancyAbs / referenceQuote.price) * 100).toFixed(3));
      timestampDiscrepancyMs = Math.abs(tick.time - referenceQuote.timestamp);
      if (discrepancyPct > tolerancePct) {
        conflictDetected = true;
      }
    }

    if (dataFreshness === 'DELAYED') {
      return {
        valid: false,
        conflictDetected: false,
        symbol,
        primaryProvider: tvStatus.sourceName,
        referenceProvider: referenceQuote?.provider ?? null,
        primaryPrice,
        referencePrice: referenceQuote?.price ?? null,
        discrepancyAbs,
        discrepancyPct,
        tolerancePct,
        bidAskConsistent,
        dataFreshness,
        timestampDiscrepancyMs,
        spotVsFuturesNote: referenceQuote?.spotVsFuturesNote ?? null,
        reason: `DELAYED FEED — ${symbol} age ${tvStatus.dataAgeMs ?? 'N/A'}ms exceeds freshness gate.`,
        validatedAt: now,
      };
    }

    if (conflictDetected && referenceQuote) {
      return {
        valid: false,
        conflictDetected: true,
        symbol,
        primaryProvider: tvStatus.sourceName,
        referenceProvider: referenceQuote.provider,
        primaryPrice,
        referencePrice: referenceQuote.price,
        discrepancyAbs,
        discrepancyPct,
        tolerancePct,
        bidAskConsistent,
        dataFreshness,
        timestampDiscrepancyMs,
        spotVsFuturesNote: referenceQuote.spotVsFuturesNote ?? null,
        reason: `DATA CONFLICT — WAIT: ${tvStatus.sourceName} ($${primaryPrice}) differs ${discrepancyPct}% from ${referenceQuote.provider} ($${referenceQuote.price}) > tolerance ${tolerancePct}%.`,
        validatedAt: now,
      };
    }

    return {
      valid: true,
      conflictDetected: false,
      symbol,
      primaryProvider: tvStatus.sourceName,
      referenceProvider: referenceQuote?.provider ?? null,
      primaryPrice,
      referencePrice: referenceQuote?.price ?? null,
      discrepancyAbs,
      discrepancyPct,
      tolerancePct,
      bidAskConsistent,
      dataFreshness,
      timestampDiscrepancyMs,
      spotVsFuturesNote: referenceQuote?.spotVsFuturesNote ?? null,
      reason: referenceQuote
        ? `Verified: ${tvStatus.sourceName} aligned with ${referenceQuote.provider} (${discrepancyPct}% diff).`
        : `Primary ${tvStatus.sourceName} fresh and internally consistent (secondary reference unavailable).`,
      validatedAt: now,
    };
  }
}
