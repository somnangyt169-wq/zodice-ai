import type {
  ApiFreshnessStatus,
  MarketDataValidationResult,
  MarketSymbol,
  TickData,
  TradingViewStatus,
} from '../../shared/types.js';
import type { ApiProviderRegistry } from './apiRegistry.js';
import { FMP_MIN_REQUEST_INTERVAL_MS, isFmpRateLimitError } from './fmpQuotaGuard.js';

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
 * (Financial Modeling Prep when configured, with TradingView Scanner fallback for XAUUSD).
 * Never averages unrelated prices; returns DATA CONFLICT when discrepancy exceeds tolerance.
 */
interface FmpQuoteItem {
  symbol?: string;
  name?: string;
  price?: number;
  dayLow?: number;
  dayHigh?: number;
  timestamp?: number;
}

export class MarketDataVerificationService {
  constructor(private readonly registry: ApiProviderRegistry) {}

  private async fetchFmpGoldQuote(fmpKey: string): Promise<ReferencePriceQuote> {
    const candidates: Array<{ symbol: string; provider: string; spotVsFuturesNote: string | null }> = [
      {
        symbol: 'XAUUSD',
        provider: 'Financial Modeling Prep (XAU/USD Spot)',
        spotVsFuturesNote: null,
      },
      {
        symbol: 'GCUSD',
        provider: 'Financial Modeling Prep (GCUSD Gold Futures)',
        spotVsFuturesNote: 'GCUSD futures quote may carry a basis spread relative to spot XAU/USD.',
      },
    ];

    let lastError = 'Invalid Financial Modeling Prep response';
    for (const candidate of candidates) {
      this.registry.consumeFmpQuotaOrThrow();
      try {
        const url = `https://financialmodelingprep.com/stable/quote?symbol=${encodeURIComponent(candidate.symbol)}`;
        const json = await this.registry.fetchJson<unknown>(url, {
          headers: { apikey: fmpKey },
        });
        const first: FmpQuoteItem | undefined = Array.isArray(json)
          ? (json[0] as FmpQuoteItem | undefined)
          : undefined;
        const price = typeof first?.price === 'number' && Number.isFinite(first.price) ? first.price : NaN;
        if (price > 0) {
          const rawTs =
            typeof first?.timestamp === 'number' && Number.isFinite(first.timestamp) && first.timestamp > 0
              ? first.timestamp
              : null;
          const timestamp = rawTs === null ? Date.now() : rawTs > 1e12 ? rawTs : rawTs * 1000;
          return {
            provider: candidate.provider,
            price: Number(price.toFixed(2)),
            timestamp,
            spotVsFuturesNote: candidate.spotVsFuturesNote,
          } satisfies ReferencePriceQuote;
        }
        lastError = `FMP returned no valid quote for ${candidate.symbol}`;
      } catch (err) {
        if (isFmpRateLimitError(err)) {
          throw err;
        }
        const msg = err instanceof Error ? err.message : 'FMP request failed';
        lastError = msg;
        if (msg.includes('401') || msg.includes('403') || msg.includes('429')) {
          throw new Error(msg);
        }
      }
    }
    throw new Error(lastError);
  }

  public async fetchReferenceQuote(_symbol: MarketSymbol): Promise<ReferencePriceQuote | null> {
    // XAUUSD: Use Financial Modeling Prep when FINANCIAL_MODELING_PREP_API_KEY is configured,
    // falling back to TradingView CFD Scanner if unconfigured or unavailable.
    const fmpKey = this.registry.getApiKey('FINANCIAL_MODELING_PREP_API_KEY');
    if (fmpKey) {
      const fmpRes = await this.registry.fetchWithCache(
        'fmp_gold',
        'ref:XAUUSD:fmp',
        () => this.fetchFmpGoldQuote(fmpKey),
        FMP_MIN_REQUEST_INTERVAL_MS
      );
      if (fmpRes.ok) return fmpRes.data;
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
    const tolerancePct = params.tolerancePct ?? 0.45;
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
