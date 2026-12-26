import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  computeBackoffDelayMs,
  computeWsReconnectDelayMs,
  fetchWithRetry,
  isRetryableHttpStatus,
  isRetryableNetworkError,
  parseRetryAfterMs,
} from '../shared/resilience.js';
import { ApiProviderRegistry } from '../server/services/apiRegistry.js';
import { FmpQuotaExceededError, FmpRatePacedError } from '../server/services/fmpQuotaGuard.js';

describe('shared/resilience', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('computes capped exponential backoff with bounded jitter', () => {
    expect(computeBackoffDelayMs(0, { baseDelayMs: 200, maxDelayMs: 1000, jitterMs: 50, random: () => 0 })).toBe(200);
    expect(computeBackoffDelayMs(1, { baseDelayMs: 200, maxDelayMs: 1000, jitterMs: 50, random: () => 0 })).toBe(400);
    expect(computeBackoffDelayMs(2, { baseDelayMs: 200, maxDelayMs: 1000, jitterMs: 50, random: () => 0.5 })).toBe(825);
    expect(computeBackoffDelayMs(10, { baseDelayMs: 200, maxDelayMs: 1000, jitterMs: 50, random: () => 0.99 })).toBe(1000);
  });

  it('computes WebSocket reconnect delays with 1s base and 30s cap', () => {
    expect(computeWsReconnectDelayMs(0, { random: () => 0 })).toBe(1000);
    expect(computeWsReconnectDelayMs(1, { random: () => 0 })).toBe(2000);
    expect(computeWsReconnectDelayMs(2, { random: () => 0 })).toBe(4000);
    expect(computeWsReconnectDelayMs(6, { random: () => 0.9 })).toBe(30_000);
  });

  it('parses Retry-After headers in seconds and HTTP-date formats', () => {
    const now = Date.UTC(2026, 11, 26, 12, 0, 0);
    expect(parseRetryAfterMs('3', 60_000, now)).toBe(3000);
    expect(parseRetryAfterMs('120', 60_000, now)).toBe(60_000);
    expect(parseRetryAfterMs(new Date(now + 5000).toUTCString(), 60_000, now)).toBe(5000);
    expect(parseRetryAfterMs('invalid', 60_000, now)).toBeNull();
    expect(parseRetryAfterMs(null, 60_000, now)).toBeNull();
  });

  it('classifies retryable HTTP statuses and transient network errors', () => {
    expect(isRetryableHttpStatus(408)).toBe(true);
    expect(isRetryableHttpStatus(429)).toBe(true);
    expect(isRetryableHttpStatus(500)).toBe(true);
    expect(isRetryableHttpStatus(502)).toBe(true);
    expect(isRetryableHttpStatus(503)).toBe(true);
    expect(isRetryableHttpStatus(504)).toBe(true);
    expect(isRetryableHttpStatus(400)).toBe(false);
    expect(isRetryableHttpStatus(401)).toBe(false);
    expect(isRetryableHttpStatus(403)).toBe(false);
    expect(isRetryableHttpStatus(404)).toBe(false);

    expect(isRetryableNetworkError(new TypeError('fetch failed'))).toBe(true);
    expect(isRetryableNetworkError(Object.assign(new Error('reset'), { cause: { code: 'ECONNRESET' } }))).toBe(true);
    expect(isRetryableNetworkError(new Error('HTTP 503 Service Unavailable'))).toBe(true);
    expect(isRetryableNetworkError(new Error('HTTP 401 Unauthorized'))).toBe(false);
    expect(isRetryableNetworkError(new Error('HTTP 404 Not Found'))).toBe(false);
  });

  it('retries transient 503 responses with exponential backoff and succeeds', async () => {
    const delays: number[] = [];
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(new Response('unavailable', { status: 503 }))
      .mockResolvedValueOnce(new Response('bad gateway', { status: 502 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ ok: true }), { status: 200 }));

    const res = await fetchWithRetry(
      'https://example.com/feed',
      {},
      {
        retries: 2,
        baseDelayMs: 100,
        maxDelayMs: 1000,
        jitterMs: 0,
        sleep: async (ms) => {
          delays.push(ms);
        },
        random: () => 0,
      }
    );

    expect(res.ok).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(delays).toEqual([100, 200]);
  });

  it('respects Retry-After header up to maxDelayMs', async () => {
    const delays: number[] = [];
    vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(new Response('rate limited', { status: 429, headers: { 'Retry-After': '2' } }))
      .mockResolvedValueOnce(new Response('ok', { status: 200 }));

    const res = await fetchWithRetry(
      'https://example.com/api',
      {},
      {
        retries: 1,
        baseDelayMs: 100,
        maxDelayMs: 5000,
        jitterMs: 0,
        sleep: async (ms) => {
          delays.push(ms);
        },
      }
    );

    expect(res.ok).toBe(true);
    expect(delays).toEqual([2000]);
  });

  it('retries transient network failures and stops on non-retryable 401/404', async () => {
    const delays: number[] = [];
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockRejectedValueOnce(new TypeError('fetch failed'))
      .mockResolvedValueOnce(new Response('ok', { status: 200 }));

    const okRes = await fetchWithRetry(
      'https://example.com/net',
      {},
      {
        retries: 2,
        baseDelayMs: 50,
        jitterMs: 0,
        sleep: async (ms) => {
          delays.push(ms);
        },
      }
    );
    expect(okRes.ok).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(delays).toEqual([50]);

    fetchMock.mockReset();
    fetchMock.mockResolvedValueOnce(new Response('unauthorized', { status: 401 }));
    const unauthRes = await fetchWithRetry(
      'https://example.com/private',
      {},
      {
        retries: 2,
        sleep: async () => {
          throw new Error('should not sleep on 401');
        },
      }
    );
    expect(unauthRes.status).toBe(401);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('never retries when the caller AbortSignal is aborted', async () => {
    const controller = new AbortController();
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => {
      controller.abort();
      const err = new Error('Aborted');
      err.name = 'AbortError';
      if (init?.signal?.aborted) throw err;
      throw err;
    });

    await expect(
      fetchWithRetry(
        'https://example.com/cancel',
        { signal: controller.signal },
        {
          retries: 3,
          sleep: async () => {
            throw new Error('should not retry aborted request');
          },
        }
      )
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('honors custom shouldRetryResponse to skip 101 WS upgrades or 429 cooldown feeds', async () => {
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(new Response('too many', { status: 429 }));

    const res = await fetchWithRetry(
      'https://example.com/ff',
      {},
      {
        retries: 2,
        shouldRetryResponse: (r) => r.status !== 429 && isRetryableHttpStatus(r.status),
      }
    );
    expect(res.status).toBe(429);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe('ApiProviderRegistry retry & quota safety', () => {
  it('retries transient failures up to 3 attempts for non-FMP providers', async () => {
    const registry = new ApiProviderRegistry();
    let calls = 0;
    const outcome = await registry.fetchWithCache('tv_macro_scanner', 'test:retry', async () => {
      calls += 1;
      if (calls < 3) {
        throw new Error('HTTP 503 Service Unavailable');
      }
      return { price: 2650.5 };
    });

    expect(outcome.ok).toBe(true);
    if (outcome.ok) {
      expect(outcome.data.price).toBe(2650.5);
    }
    expect(calls).toBe(3);
  });

  it('does not retry 401/429 or FMP quota/pacing errors', async () => {
    const registry = new ApiProviderRegistry();
    registry.configureProvider({ id: 'fmp_gold', apiKey: 'test-key' });

    let authCalls = 0;
    const authRes = await registry.fetchWithCache('tv_macro_scanner', 'test:401', async () => {
      authCalls += 1;
      throw new Error('HTTP 401 Unauthorized');
    });
    expect(authRes.ok).toBe(false);
    expect(authCalls).toBe(1);

    let fmpCalls = 0;
    const fmpRes = await registry.fetchWithCache('fmp_gold', 'test:fmp_transient', async () => {
      fmpCalls += 1;
      throw new Error('HTTP 503 Service Unavailable');
    });
    expect(fmpRes.ok).toBe(false);
    expect(fmpCalls).toBe(1);

    let quotaCalls = 0;
    const quotaErr = new FmpQuotaExceededError('2026-12-26', 249, 249, 250, '2026-12-27T00:00:00.000Z');
    const quotaRes = await registry.fetchWithCache('fmp_gold', 'test:fmp_quota', async () => {
      quotaCalls += 1;
      throw quotaErr;
    });
    expect(quotaRes.ok).toBe(false);
    expect(quotaCalls).toBe(1);

    let pacedCalls = 0;
    const pacedErr = new FmpRatePacedError('2026-12-26', 1, 249, 250, 346_988, 120_000, Date.now() + 120_000, '2026-12-27T00:00:00.000Z');
    const pacedRes = await registry.fetchWithCache('fmp_gold', 'test:fmp_paced', async () => {
      pacedCalls += 1;
      throw pacedErr;
    });
    expect(pacedRes.ok).toBe(false);
    expect(pacedCalls).toBe(1);
  });
});
