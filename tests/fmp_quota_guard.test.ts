import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  FMP_DAILY_STOP_LIMIT,
  FMP_FREE_DAILY_QUOTA,
  FmpQuotaGuard,
  isFmpQuotaError,
} from '../server/services/fmpQuotaGuard.js';
import { ApiProviderRegistry } from '../server/services/apiRegistry.js';
import { MarketDataVerificationService } from '../server/services/marketVerificationService.js';

describe('Financial Modeling Prep (FMP) Daily Quota Guard', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    delete process.env.FINANCIAL_MODELING_PREP_API_KEY;
  });

  it('allows up to 249 requests/day and strictly blocks request #250', () => {
    let clock = Date.parse('2026-12-25T10:00:00.000Z');
    const saved: Array<{ dateKey: string; count: number }> = [];
    const guard = new FmpQuotaGuard({
      now: () => clock,
      onChange: (state) => saved.push(state),
    });

    expect(FMP_DAILY_STOP_LIMIT).toBe(249);
    expect(FMP_FREE_DAILY_QUOTA).toBe(250);

    for (let i = 1; i <= 249; i++) {
      const res = guard.consume();
      expect(res.allowed).toBe(true);
      expect(res.status.used).toBe(i);
      expect(res.status.remaining).toBe(249 - i);
    }

    expect(guard.canRequest()).toBe(false);
    const blocked = guard.consume();
    expect(blocked.allowed).toBe(false);
    if (!blocked.allowed) {
      expect(isFmpQuotaError(blocked.error)).toBe(true);
      expect(blocked.status.used).toBe(249);
      expect(blocked.status.blocked).toBe(true);
      expect(blocked.error.message).toContain('249/250');
    }
    expect(saved.at(-1)).toEqual({ dateKey: '2026-12-25', count: 249 });

    // Resets automatically on the next UTC day
    clock = Date.parse('2026-12-26T00:00:01.000Z');
    const afterReset = guard.getStatus();
    expect(afterReset.dateKey).toBe('2026-12-26');
    expect(afterReset.used).toBe(0);
    expect(afterReset.remaining).toBe(249);
    expect(afterReset.blocked).toBe(false);
    expect(guard.consume().allowed).toBe(true);
  });

  it('hydrates same-day state and ignores stale previous-day state', () => {
    const now = Date.parse('2026-12-25T15:00:00.000Z');
    const guard = new FmpQuotaGuard({ now: () => now });

    guard.hydrate({ dateKey: '2026-12-24', count: 249 });
    expect(guard.getStatus().used).toBe(0);

    guard.hydrate({ dateKey: '2026-12-25', count: 248 });
    expect(guard.getStatus().used).toBe(248);
    expect(guard.getStatus().remaining).toBe(1);
    expect(guard.consume().allowed).toBe(true);
    expect(guard.consume().allowed).toBe(false);
  });

  it('stops FMP candidate loop at 249 and falls back to TradingView without extra FMP calls', async () => {
    const now = Date.parse('2026-12-25T12:00:00.000Z');
    const registry = new ApiProviderRegistry({ now: () => now });
    registry.configureProvider({ id: 'fmp_gold', apiKey: 'test-fmp-key', enabled: true });
    registry.hydrateFmpQuota({ dateKey: '2026-12-25', count: 248 });

    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (url.includes('financialmodelingprep.com')) {
        // Return empty array so MarketDataVerificationService would normally try GCUSD next
        return new Response(JSON.stringify([]), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.includes('scanner.tradingview.com')) {
        return new Response(
          JSON.stringify({ data: [{ d: [3755.5, 3755.25, 3755.75] }] }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      throw new Error(`Unexpected fetch URL: ${url}`);
    });

    const verifier = new MarketDataVerificationService(registry);
    const quote = await verifier.fetchReferenceQuote('XAUUSD');

    const fmpCalls = fetchSpy.mock.calls.filter(([input]) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      return url.includes('financialmodelingprep.com');
    });

    // Only 1 FMP request allowed (248 -> 249); GCUSD fallback must be blocked
    expect(fmpCalls).toHaveLength(1);
    expect(registry.getFmpQuotaStatus().used).toBe(249);
    expect(registry.getFmpQuotaStatus().blocked).toBe(true);
    expect(registry.getAllStatuses().find((p) => p.id === 'fmp_gold')?.status).toBe('RATE_LIMITED');

    // Graceful fallback to TradingView reference quote
    expect(quote?.provider).toContain('TradingView Reference');
    expect(quote?.price).toBe(3755.5);

    // Subsequent call must make ZERO additional FMP requests
    await verifier.fetchReferenceQuote('XAUUSD');
    const fmpCallsAfter = fetchSpy.mock.calls.filter(([input]) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      return url.includes('financialmodelingprep.com');
    });
    expect(fmpCallsAfter).toHaveLength(1);
  });

  it('blocks ApiProviderRegistry.testProvider("fmp_gold") when daily count reaches 249', async () => {
    const now = Date.parse('2026-12-25T12:00:00.000Z');
    const registry = new ApiProviderRegistry({ now: () => now });
    registry.configureProvider({ id: 'fmp_gold', apiKey: 'test-fmp-key', enabled: true });
    registry.hydrateFmpQuota({ dateKey: '2026-12-25', count: 249 });

    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const result = await registry.testProvider('fmp_gold');

    expect(result.ok).toBe(false);
    expect(result.status.status).toBe('RATE_LIMITED');
    expect(result.status.dailyUsage?.used).toBe(249);
    expect(result.status.dailyUsage?.blocked).toBe(true);
    expect(result.message).toContain('249/250');
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('does not consume FMP quota on cache hits', async () => {
    const now = Date.parse('2026-12-25T12:00:00.000Z');
    const registry = new ApiProviderRegistry({ now: () => now });
    registry.configureProvider({ id: 'fmp_gold', apiKey: 'test-fmp-key', enabled: true });

    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify([{ symbol: 'XAUUSD', price: 3760.25, timestamp: Math.floor(now / 1000) }]), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    );

    const verifier = new MarketDataVerificationService(registry);
    const first = await verifier.fetchReferenceQuote('XAUUSD');
    const second = await verifier.fetchReferenceQuote('XAUUSD');

    expect(first?.price).toBe(3760.25);
    expect(second?.price).toBe(3760.25);
    expect(registry.getFmpQuotaStatus().used).toBe(1);
    expect(registry.getAllStatuses().find((p) => p.id === 'fmp_gold')?.cacheHits).toBe(1);
  });
});
