import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  FMP_DAILY_STOP_LIMIT,
  FMP_FREE_DAILY_QUOTA,
  FMP_MIN_REQUEST_INTERVAL_MS,
  FMP_MS_PER_DAY,
  FmpQuotaGuard,
  isFmpQuotaError,
  isFmpRatePacedError,
} from '../server/services/fmpQuotaGuard.js';
import { ApiProviderRegistry } from '../server/services/apiRegistry.js';
import { MarketDataVerificationService } from '../server/services/marketVerificationService.js';
import { AppDatabase } from '../server/db/database.js';
import { PlatformOrchestrator } from '../server/services/orchestrator.js';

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
    expect(saved.at(-1)).toMatchObject({ dateKey: '2026-12-25', count: 249 });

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

  it('distributes 249 requests evenly across 24 hours and blocks back-to-back calls when pacing is enforced', () => {
    let clock = Date.parse('2026-12-26T00:00:00.000Z');
    const guard = new FmpQuotaGuard({
      enforcePacing: true,
      now: () => clock,
    });

    expect(FMP_MIN_REQUEST_INTERVAL_MS).toBe(Math.ceil(FMP_MS_PER_DAY / 249));
    expect(FMP_MIN_REQUEST_INTERVAL_MS).toBe(346_988);

    // First request at 00:00:00 UTC is allowed immediately
    const first = guard.consume();
    expect(first.allowed).toBe(true);
    expect(first.status.used).toBe(1);
    expect(first.status.throttled).toBe(true);
    expect(first.status.pauseReason).toBe('RATE_PACED');
    expect(first.status.waitMs).toBe(FMP_MIN_REQUEST_INTERVAL_MS);

    // Back-to-back request 1 second before interval ends must be blocked by pacing
    clock += FMP_MIN_REQUEST_INTERVAL_MS - 1000;
    const tooSoon = guard.consume();
    expect(tooSoon.allowed).toBe(false);
    if (!tooSoon.allowed) {
      expect(isFmpRatePacedError(tooSoon.error)).toBe(true);
      expect(tooSoon.status.pauseReason).toBe('RATE_PACED');
      expect(tooSoon.status.waitMs).toBe(1000);
    }

    // Advance remaining 1 second -> request #2 allowed; continue evenly across all 249 slots
    clock += 1000;
    for (let i = 2; i <= 249; i++) {
      const res = guard.consume();
      expect(res.allowed).toBe(true);
      expect(res.status.used).toBe(i);
      if (i < 249) {
        clock += FMP_MIN_REQUEST_INTERVAL_MS;
      }
    }

    // Request #250 on the same UTC day is strictly blocked until 00:00 UTC reset
    clock += 60_000;
    const overLimit = guard.consume();
    expect(overLimit.allowed).toBe(false);
    if (!overLimit.allowed) {
      expect(isFmpQuotaError(overLimit.error)).toBe(true);
      expect(overLimit.status.pauseReason).toBe('DAILY_LIMIT_REACHED');
      expect(overLimit.status.used).toBe(249);
    }

    // Roll into next UTC day -> resets count AND lastRequestAt so slot #1 is immediately ready
    clock = Date.parse('2026-12-27T00:00:00.000Z');
    const resetStatus = guard.getStatus();
    expect(resetStatus.used).toBe(0);
    expect(resetStatus.lastRequestAt).toBeNull();
    expect(resetStatus.blocked).toBe(false);
    expect(resetStatus.throttled).toBe(false);
    expect(guard.consume().allowed).toBe(true);
  });

  it('paces live FMP requests in ApiProviderRegistry and falls back to TradingView without failing other functions', async () => {
    let clock = Date.parse('2026-12-26T08:00:00.000Z');
    const registry = new ApiProviderRegistry({ now: () => clock });
    registry.configureProvider({ id: 'fmp_gold', apiKey: 'test-fmp-key', enabled: true });

    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (url.includes('financialmodelingprep.com')) {
        return new Response(JSON.stringify([]), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.includes('scanner.tradingview.com')) {
        return new Response(
          JSON.stringify({ data: [{ d: [3770.5, 3770.25, 3770.75] }] }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      throw new Error(`Unexpected URL: ${url}`);
    });

    const verifier = new MarketDataVerificationService(registry);
    // XAUUSD consumes slot #1 and returns []; GCUSD is immediately paced instead of bursting
    const quote = await verifier.fetchReferenceQuote('XAUUSD');
    const fmpCalls1 = fetchSpy.mock.calls.filter(([input]) =>
      String(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url).includes('financialmodelingprep.com')
    );
    expect(fmpCalls1).toHaveLength(1);
    expect(registry.getFmpQuotaStatus().used).toBe(1);
    expect(registry.getFmpQuotaStatus().throttled).toBe(true);
    expect(quote?.provider).toContain('TradingView Reference');

    // testProvider is also paced until the slot interval elapses
    clock += 60_000;
    const pacedProbe = await registry.testProvider('fmp_gold');
    expect(pacedProbe.ok).toBe(false);
    expect(pacedProbe.status.status).toBe('RATE_LIMITED');
    expect(pacedProbe.message).toContain('pacing active');

    // After full interval elapses, next request is allowed again
    clock += FMP_MIN_REQUEST_INTERVAL_MS;
    expect(registry.fmpQuota.canRequest()).toBe(true);
  });

  it('persists and rehydrates FMP quota and lastRequestAt in SQLite across orchestrator restarts', () => {
    const db = new AppDatabase(':memory:');
    const orch1 = new PlatformOrchestrator(db);
    orch1.apiRegistry.consumeFmpQuotaOrThrow();
    const persisted = db.getFmpQuotaState();
    expect(persisted?.count).toBe(1);
    expect(typeof persisted?.lastRequestAt).toBe('number');

    const orch2 = new PlatformOrchestrator(db);
    const status2 = orch2.apiRegistry.getFmpQuotaStatus();
    expect(status2.used).toBe(1);
    expect(status2.lastRequestAt).toBe(persisted?.lastRequestAt);
    expect(status2.throttled).toBe(true);
    db.close();
  });
});
