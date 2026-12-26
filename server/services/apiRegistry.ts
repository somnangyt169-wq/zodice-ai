import type {
  ApiConnectionStatus,
  ApiDailyUsage,
  ApiFreshnessStatus,
  ApiProviderCategory,
  ApiProviderStatus,
} from '../../shared/types.js';
import {
  FMP_DAILY_STOP_LIMIT,
  FMP_FREE_DAILY_QUOTA,
  FMP_MIN_REQUEST_INTERVAL_MS,
  FmpQuotaGuard,
  formatFmpWaitDuration,
  isFmpRateLimitError,
  type FmpQuotaState,
} from './fmpQuotaGuard.js';
import {
  computeBackoffDelayMs,
  fetchWithRetry,
  isRetryableNetworkError,
  sleepWithAbort,
} from '../../shared/resilience.js';

interface ProviderSpec {
  id: string;
  name: string;
  category: ApiProviderCategory;
  requiresKey: boolean;
  keyEnvVar: string | null;
  cacheTtlMs: number;
  rateLimitNote: string;
  docsUrl: string;
}

interface CacheEntry<T> {
  value: T;
  expiresAt: number;
  fetchedAt: number;
}

const PROVIDER_SPECS: ProviderSpec[] = [
  {
    id: 'tv_market',
    name: 'TradingView Primary Feed & Scanner',
    category: 'MARKET_DATA',
    requiresKey: false,
    keyEnvVar: null,
    cacheTtlMs: 15000,
    rateLimitNote: 'Public WS & Scanner; throttled polling',
    docsUrl: 'https://www.tradingview.com/',
  },
  {
    id: 'tv_calendar',
    name: 'TradingView Economic Calendar (US Actuals)',
    category: 'ECONOMIC_CALENDAR',
    requiresKey: false,
    keyEnvVar: null,
    cacheTtlMs: 300000,
    rateLimitNote: 'Primary US calendar with verified Actual, Forecast & UTC timestamps',
    docsUrl: 'https://www.tradingview.com/economic-calendar/',
  },
  {
    id: 'forexfactory_calendar',
    name: 'ForexFactory Economic Calendar',
    category: 'ECONOMIC_CALENDAR',
    requiresKey: false,
    keyEnvVar: null,
    cacheTtlMs: 600000,
    rateLimitNote: 'Public calendar feed; cached 10m',
    docsUrl: 'https://www.forexfactory.com/calendar',
  },
  {
    id: 'tv_macro_scanner',
    name: 'TradingView Macro (DXY · US10Y · XAG · SPX)',
    category: 'MACRO_DATA',
    requiresKey: false,
    keyEnvVar: null,
    cacheTtlMs: 120000,
    rateLimitNote: 'Cached 120s per macro cycle',
    docsUrl: 'https://www.tradingview.com/',
  },
  {
    id: 'crypto_rss_multi',
    name: 'Multi-Source Gold & Macro RSS (Google / CNBC / Investing)',
    category: 'FINANCIAL_NEWS',
    requiresKey: false,
    keyEnvVar: null,
    cacheTtlMs: 300000,
    rateLimitNote: 'Public syndicated RSS (Gold, US Economy, Commodities); cached 5m',
    docsUrl: 'https://www.cnbc.com/economy/',
  },
  {
    id: 'fmp_gold',
    name: 'Financial Modeling Prep (Gold Quote)',
    category: 'MARKET_DATA',
    requiresKey: true,
    keyEnvVar: 'FINANCIAL_MODELING_PREP_API_KEY',
    cacheTtlMs: FMP_MIN_REQUEST_INTERVAL_MS,
    rateLimitNote: `24h paced scheduler: ${FMP_DAILY_STOP_LIMIT}/${FMP_FREE_DAILY_QUOTA} req/day (1 req / ${formatFmpWaitDuration(FMP_MIN_REQUEST_INTERVAL_MS)}, UTC reset)`,
    docsUrl: 'https://site.financialmodelingprep.com/developer/docs',
  },
  {
    id: 'finnhub_news',
    name: 'Finnhub Market News API',
    category: 'FINANCIAL_NEWS',
    requiresKey: true,
    keyEnvVar: 'FINNHUB_API_KEY',
    cacheTtlMs: 300000,
    rateLimitNote: '60 req/min free tier; cached 5m when configured',
    docsUrl: 'https://finnhub.io/docs/api',
  },
  {
    id: 'fred_macro',
    name: 'Federal Reserve Economic Data (FRED)',
    category: 'MACRO_DATA',
    requiresKey: true,
    keyEnvVar: 'FRED_API_KEY',
    cacheTtlMs: 3600000,
    rateLimitNote: '120 req/min; cached 1h when configured',
    docsUrl: 'https://fred.stlouisfed.org/docs/api/fred/',
  },
  {
    id: 'ai_reasoning',
    name: 'AI Reasoning Provider (OpenAI / Gemini Compatible)',
    category: 'MACRO_DATA',
    requiresKey: true,
    keyEnvVar: 'AI_REASONING_API_KEY',
    cacheTtlMs: 30000,
    rateLimitNote: 'Structured evidence reasoning only (never fabricates prices)',
    docsUrl: 'https://platform.openai.com/docs/api-reference',
  },
];

/**
 * Central API Provider Registry (Sections 1 & 19).
 * Manages caching, inflight deduplication, timeouts, retries, rate-limit tracking,
 * and backend-only secret key checks (never leaks credentials to frontend).
 */
export class ApiProviderRegistry {
  private readonly cache = new Map<string, CacheEntry<unknown>>();
  private readonly inflight = new Map<string, Promise<unknown>>();
  private readonly states = new Map<string, ApiProviderStatus>();
  private readonly secretKeys = new Map<string, string>();
  private readonly endpoints = new Map<string, string>();
  private readonly nowFn: () => number;
  public readonly fmpQuota: FmpQuotaGuard;

  constructor(options?: { now?: () => number; onFmpQuotaChange?: (state: FmpQuotaState) => void; enforceFmpPacing?: boolean }) {
    this.nowFn = options?.now ?? (() => Date.now());
    this.fmpQuota = new FmpQuotaGuard({
      limit: FMP_DAILY_STOP_LIMIT,
      dailyQuota: FMP_FREE_DAILY_QUOTA,
      minIntervalMs: FMP_MIN_REQUEST_INTERVAL_MS,
      enforcePacing: options?.enforceFmpPacing ?? true,
      now: this.nowFn,
      onChange: options?.onFmpQuotaChange,
    });
    for (const spec of PROVIDER_SPECS) {
      const configured = !spec.requiresKey || Boolean(spec.keyEnvVar && process.env[spec.keyEnvVar]);
      this.states.set(spec.id, {
        id: spec.id,
        name: spec.name,
        category: spec.category,
        requiresKey: spec.requiresKey,
        keyEnvVar: spec.keyEnvVar,
        configured,
        enabled: true,
        status: configured ? 'DISCONNECTED' : 'UNCONFIGURED',
        freshness: 'UNAVAILABLE',
        lastSuccessAt: null,
        lastError: configured ? null : `Missing env var ${spec.keyEnvVar}`,
        latencyMs: null,
        requestCount: 0,
        cacheHits: 0,
        cacheTtlMs: spec.cacheTtlMs,
        rateLimitNote: spec.rateLimitNote,
        docsUrl: spec.docsUrl,
        ...(spec.id === 'fmp_gold' ? { dailyUsage: this.fmpQuota.getStatus() } : {}),
      });
    }
  }

  public getFmpQuotaStatus(): ApiDailyUsage {
    return this.fmpQuota.getStatus();
  }

  public hydrateFmpQuota(state: FmpQuotaState | null | undefined): void {
    this.fmpQuota.hydrate(state);
    this.syncFmpQuotaStatus();
  }

  public setFmpQuotaListener(listener: (state: FmpQuotaState) => void): void {
    this.fmpQuota.setOnChange(listener);
  }

  public consumeFmpQuotaOrThrow(): ApiDailyUsage {
    const result = this.fmpQuota.consume();
    this.syncFmpQuotaStatus();
    if (!result.allowed) {
      this.markFailure('fmp_gold', result.error.message, 'RATE_LIMITED');
      throw result.error;
    }
    return result.status;
  }

  private syncFmpQuotaStatus(): void {
    const cur = this.states.get('fmp_gold');
    if (!cur) return;
    const usage = this.fmpQuota.getStatus();
    const intervalLabel = formatFmpWaitDuration(usage.minIntervalMs ?? FMP_MIN_REQUEST_INTERVAL_MS);
    const rateLimitNote = usage.blocked
      ? `Daily limit reached: ${usage.used}/${usage.limit} (${usage.dailyQuota} max) · paused until 00:00 UTC reset`
      : usage.throttled
        ? `Paced: ${usage.used}/${usage.limit} · next in ${formatFmpWaitDuration(usage.waitMs ?? 0)} (1 req / ${intervalLabel})`
        : `24h paced: ${usage.used}/${usage.limit} (${usage.remaining} left · 1 req / ${intervalLabel})`;
    const wasLimitedByScheduler =
      cur.status === 'RATE_LIMITED' &&
      Boolean(
        cur.lastError?.includes('FMP daily quota limit reached') ||
          cur.lastError?.includes('FMP rate-limit scheduler pacing active')
      );
    const nextStatus: ApiConnectionStatus = usage.blocked
      ? 'RATE_LIMITED'
      : usage.throttled
        ? 'RATE_LIMITED'
        : wasLimitedByScheduler
          ? cur.configured
            ? 'DISCONNECTED'
            : 'UNCONFIGURED'
          : cur.status;
    const nextError = usage.blocked
      ? `FMP daily quota limit reached (${usage.used}/${usage.dailyQuota} requests on ${usage.dateKey}; stop limit ${usage.limit}). Pausing calls until ${usage.resetsAt}.`
      : usage.throttled
        ? `FMP rate-limit scheduler pacing active (${usage.used}/${usage.limit} used on ${usage.dateKey}; 1 req every ${intervalLabel}). Next request allowed in ${formatFmpWaitDuration(usage.waitMs ?? 0)}.`
        : wasLimitedByScheduler
          ? null
          : cur.lastError;
    this.states.set('fmp_gold', {
      ...cur,
      status: nextStatus,
      lastError: nextError,
      rateLimitNote,
      dailyUsage: usage,
    });
  }

  public getApiKey(envVar: string): string | null {
    const runtimeKey = this.secretKeys.get(envVar);
    if (runtimeKey && runtimeKey.trim().length > 0) return runtimeKey.trim();
    const val = process.env[envVar];
    return val && val.trim().length > 0 ? val.trim() : null;
  }

  public configureProvider(params: {
    id: string;
    name?: string;
    category?: ApiProviderCategory;
    endpointUrl?: string;
    apiKey?: string;
    enabled?: boolean;
  }): ApiProviderStatus {
    // Bypass legacy GoldAPI id by routing configuration to Financial Modeling Prep
    const resolvedId = params.id === 'gold_api' ? 'fmp_gold' : params.id;
    const existing = this.states.get(resolvedId);
    const keyName = existing?.keyEnvVar ?? `${resolvedId.toUpperCase()}_API_KEY`;
    if (typeof params.apiKey === 'string') {
      if (params.apiKey.trim().length > 0) {
        this.secretKeys.set(keyName, params.apiKey.trim());
      } else {
        this.secretKeys.delete(keyName);
      }
    }
    if (typeof params.endpointUrl === 'string' && params.endpointUrl.trim().length > 0) {
      const trimmedUrl = params.endpointUrl.trim();
      let parsed: URL;
      try {
        parsed = new URL(trimmedUrl);
      } catch {
        throw new Error('Invalid endpointUrl: must be a valid HTTP(S) URL.');
      }
      if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
        throw new Error('Invalid endpointUrl: only http and https protocols are allowed.');
      }
      const host = parsed.hostname.toLowerCase();
      const isPrivateHost =
        host === 'localhost' ||
        host === '127.0.0.1' ||
        host === '::1' ||
        host === '0.0.0.0' ||
        host === '169.254.169.254' ||
        host.endsWith('.local') ||
        host.endsWith('.internal') ||
        /^10\./.test(host) ||
        /^127\./.test(host) ||
        /^0\./.test(host) ||
        /^169\.254\./.test(host) ||
        /^192\.168\./.test(host) ||
        /^172\.(1[6-9]|2\d|3[0-1])\./.test(host);
      if (isPrivateHost) {
        throw new Error('Invalid endpointUrl: localhost and private network hosts are not allowed.');
      }
      this.endpoints.set(resolvedId, trimmedUrl);
    }
    const configured = existing
      ? !existing.requiresKey || Boolean(this.getApiKey(keyName))
      : Boolean(this.getApiKey(keyName));
    const enabled = params.enabled ?? existing?.enabled ?? true;
    const next: ApiProviderStatus = existing
      ? {
          ...existing,
          name: params.name?.trim() || existing.name,
          category: params.category || existing.category,
          enabled,
          configured,
          status: !enabled ? 'DISCONNECTED' : configured ? 'DISCONNECTED' : 'UNCONFIGURED',
          lastError: configured ? null : `Missing API key (${keyName})`,
        }
      : {
          id: resolvedId,
          name: params.name?.trim() || resolvedId,
          category: params.category || 'MARKET_DATA',
          requiresKey: true,
          keyEnvVar: keyName,
          configured,
          enabled,
          status: !enabled ? 'DISCONNECTED' : configured ? 'DISCONNECTED' : 'UNCONFIGURED',
          freshness: 'UNAVAILABLE',
          lastSuccessAt: null,
          lastError: configured ? null : `Missing API key (${keyName})`,
          latencyMs: null,
          requestCount: 0,
          cacheHits: 0,
          cacheTtlMs: 30000,
          rateLimitNote: this.endpoints.get(resolvedId) || 'Custom configurable provider',
          docsUrl: this.endpoints.get(resolvedId) || 'https://www.tradingview.com/',
        };
    this.states.set(resolvedId, next);
    return next;
  }

  public async testProvider(id: string): Promise<{ ok: boolean; status: ApiProviderStatus; message: string }> {
    // Bypass legacy GoldAPI probe entirely and test Financial Modeling Prep instead
    const resolvedId = id === 'gold_api' ? 'fmp_gold' : id;
    const cur = this.states.get(resolvedId);
    if (!cur) {
      throw new Error(`Unknown provider: ${id}`);
    }
    if (!cur.enabled) {
      this.markFailure(resolvedId, 'Provider is disabled', 'DISCONNECTED');
      return { ok: false, status: this.states.get(resolvedId)!, message: 'Provider is disabled.' };
    }
    if (cur.requiresKey && !this.getProviderKey(resolvedId, cur.keyEnvVar || '')) {
      this.markFailure(resolvedId, `Missing API key (${cur.keyEnvVar})`, 'UNCONFIGURED');
      return { ok: false, status: this.states.get(resolvedId)!, message: `Missing API key (${cur.keyEnvVar}).` };
    }
    const keyVal = cur.keyEnvVar ? this.getProviderKey(resolvedId, cur.keyEnvVar) : null;
    const customEndpoint = this.endpoints.get(resolvedId);
    let probeUrl = customEndpoint;
    const headers: Record<string, string> = {};
    if (!probeUrl && keyVal) {
      if (resolvedId === 'fmp_gold') {
        probeUrl = 'https://financialmodelingprep.com/stable/quote?symbol=GCUSD';
        headers['apikey'] = keyVal;
      } else if (resolvedId === 'finnhub_news') {
        probeUrl = `https://finnhub.io/api/v1/news?category=forex&token=${encodeURIComponent(keyVal)}`;
      } else if (resolvedId === 'fred_macro') {
        probeUrl = `https://api.stlouisfed.org/fred/series/observations?series_id=DGS10&api_key=${encodeURIComponent(keyVal)}&file_type=json&limit=1`;
      } else if (resolvedId === 'ai_reasoning') {
        const openaiKey = this.getApiKey('OPENAI_API_KEY');
        const anthropicKey = this.getApiKey('ANTHROPIC_API_KEY');
        if (openaiKey) {
          probeUrl = 'https://api.openai.com/v1/models';
          headers['Authorization'] = `Bearer ${openaiKey}`;
        } else if (anthropicKey) {
          probeUrl = 'https://api.anthropic.com/v1/models';
          headers['x-api-key'] = anthropicKey;
          headers['anthropic-version'] = '2023-06-01';
        } else if (keyVal && keyVal.startsWith('AIza')) {
          probeUrl = 'https://generativelanguage.googleapis.com/v1beta/models?pageSize=1';
          headers['x-goog-api-key'] = keyVal;
        }
      }
    }
    const start = Date.now();
    if (probeUrl && /^https?:\/\//i.test(probeUrl)) {
      try {
        const probeUrls =
          !customEndpoint && resolvedId === 'fmp_gold'
            ? [
                'https://financialmodelingprep.com/stable/quote?symbol=XAUUSD',
                'https://financialmodelingprep.com/stable/quote?symbol=GCUSD',
              ]
            : [probeUrl];
        let lastStatus = 0;
        for (const candidateUrl of probeUrls) {
          if (resolvedId === 'fmp_gold') {
            const quota = this.fmpQuota.consume();
            this.syncFmpQuotaStatus();
            if (!quota.allowed) {
              this.markFailure(resolvedId, quota.error.message, 'RATE_LIMITED');
              return { ok: false, status: this.states.get(resolvedId)!, message: quota.error.message };
            }
          }
          const res = await fetchWithRetry(
            candidateUrl,
            { method: 'GET', headers },
            {
              timeoutMs: 6000,
              retries: resolvedId === 'fmp_gold' ? 0 : 1,
              baseDelayMs: 250,
              maxDelayMs: 2000,
            }
          );
          if (res.ok) {
            const latency = Date.now() - start;
            cur.requestCount += 1;
            this.markSuccess(resolvedId, latency, 'REALTIME');
            if (resolvedId === 'fmp_gold') this.syncFmpQuotaStatus();
            return { ok: true, status: this.states.get(resolvedId)!, message: `Connected (${latency}ms)` };
          }
          lastStatus = res.status;
          if (res.status === 401 || res.status === 403 || res.status === 429) {
            break;
          }
        }
        const status: ApiConnectionStatus = lastStatus === 429 ? 'RATE_LIMITED' : lastStatus === 401 || lastStatus === 403 ? 'DISCONNECTED' : 'DEGRADED';
        this.markFailure(resolvedId, `HTTP ${lastStatus}`, status);
        if (resolvedId === 'fmp_gold') this.syncFmpQuotaStatus();
        return { ok: false, status: this.states.get(resolvedId)!, message: `Endpoint returned HTTP ${lastStatus}` };
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Connection failed';
        this.markFailure(resolvedId, msg, 'DEGRADED');
        return { ok: false, status: this.states.get(resolvedId)!, message: msg };
      }
    }
    this.markSuccess(resolvedId, 1, 'REALTIME');
    return { ok: true, status: this.states.get(resolvedId)!, message: 'Credentials verified on backend.' };
  }

  private getProviderKey(id: string, primaryEnvVar: string): string | null {
    const primary = this.getApiKey(primaryEnvVar);
    if (primary) return primary;
    if (id === 'ai_reasoning') {
      return (
        this.getApiKey('OPENAI_API_KEY') ||
        this.getApiKey('ANTHROPIC_API_KEY') ||
        this.getApiKey('AI_WEBHOOK_URL')
      );
    }
    return null;
  }

  public markSuccess(providerId: string, latencyMs: number | null = null, freshness: ApiFreshnessStatus = 'REALTIME'): void {
    const cur = this.states.get(providerId);
    if (!cur) return;
    this.states.set(providerId, {
      ...cur,
      configured: true,
      status: 'CONNECTED',
      freshness,
      lastSuccessAt: Date.now(),
      lastError: null,
      latencyMs: latencyMs ?? cur.latencyMs,
    });
  }

  public markFailure(providerId: string, errorMessage: string, status: ApiConnectionStatus = 'DEGRADED'): void {
    const cur = this.states.get(providerId);
    if (!cur) return;
    this.states.set(providerId, {
      ...cur,
      status: cur.configured ? status : 'UNCONFIGURED',
      freshness: 'UNAVAILABLE',
      lastError: errorMessage,
    });
  }

  public getAllStatuses(): ApiProviderStatus[] {
    // Re-evaluate env var presence dynamically (without ever exposing values)
    for (const spec of PROVIDER_SPECS) {
      const cur = this.states.get(spec.id);
      if (!cur || !spec.requiresKey || !spec.keyEnvVar) continue;
      const configured = Boolean(this.getProviderKey(spec.id, spec.keyEnvVar));
      if (configured !== cur.configured) {
        this.states.set(spec.id, {
          ...cur,
          configured,
          status: configured ? 'DISCONNECTED' : 'UNCONFIGURED',
          lastError: configured ? null : `Missing env var ${spec.keyEnvVar}`,
        });
      }
    }
    this.syncFmpQuotaStatus();
    return Array.from(this.states.values());
  }

  public async fetchWithCache<T>(
    providerId: string,
    cacheKey: string,
    fetcher: () => Promise<T>,
    ttlOverrideMs?: number
  ): Promise<{ ok: true; data: T; cached: boolean } | { ok: false; error: string }> {
    const state = this.states.get(providerId);
    const now = this.nowFn();
    const ttl = ttlOverrideMs ?? state?.cacheTtlMs ?? 30000;

    if (state?.requiresKey && !this.getApiKey(state.keyEnvVar || '')) {
      this.markFailure(providerId, `Missing env var ${state.keyEnvVar}`, 'UNCONFIGURED');
      return { ok: false, error: `Missing API key (${state.keyEnvVar})` };
    }

    const hit = this.cache.get(cacheKey);
    if (hit && hit.expiresAt > now) {
      if (state) state.cacheHits += 1;
      return { ok: true, data: hit.value as T, cached: true };
    }

    if (providerId === 'fmp_gold' && !this.fmpQuota.canRequest()) {
      const usage = this.fmpQuota.getStatus();
      const intervalLabel = formatFmpWaitDuration(usage.minIntervalMs ?? FMP_MIN_REQUEST_INTERVAL_MS);
      const msg = usage.blocked
        ? `FMP daily quota limit reached (${usage.used}/${usage.dailyQuota} requests on ${usage.dateKey}; stop limit ${usage.limit}). Pausing calls until ${usage.resetsAt}.`
        : `FMP rate-limit scheduler pacing active (${usage.used}/${usage.limit} used on ${usage.dateKey}; 1 req every ${intervalLabel}). Next request allowed in ${formatFmpWaitDuration(usage.waitMs ?? 0)}.`;
      this.syncFmpQuotaStatus();
      this.markFailure(providerId, msg, 'RATE_LIMITED');
      if (hit) {
        if (state) state.cacheHits += 1;
        return { ok: true, data: hit.value as T, cached: true };
      }
      return { ok: false, error: msg };
    }

    const existingFlight = this.inflight.get(cacheKey);
    if (existingFlight) {
      try {
        const data = (await existingFlight) as T;
        return { ok: true, data, cached: true };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : 'Request failed' };
      }
    }

    const run = async (): Promise<T> => {
      if (state) state.requestCount += 1;
      const start = Date.now();
      const maxAttempts = providerId === 'fmp_gold' ? 1 : 3;
      let lastErr: unknown;
      for (let attempt = 0; attempt < maxAttempts; attempt++) {
        try {
          const data = await fetcher();
          const completedAt = this.nowFn();
          this.cache.set(cacheKey, { value: data, fetchedAt: completedAt, expiresAt: completedAt + ttl });
          this.markSuccess(providerId, Date.now() - start, 'REALTIME');
          if (providerId === 'fmp_gold') this.syncFmpQuotaStatus();
          return data;
        } catch (err) {
          lastErr = err;
          if (isFmpRateLimitError(err)) {
            break;
          }
          const errMsg = err instanceof Error ? err.message : '';
          if (/\b(400|401|403|404|429)\b/.test(errMsg)) {
            break;
          }
          if (attempt + 1 < maxAttempts) {
            const retryable = isRetryableNetworkError(err) || !/\bHTTP\s+4\d\d\b/i.test(errMsg);
            if (!retryable) {
              break;
            }
            const delayMs = computeBackoffDelayMs(attempt, {
              baseDelayMs: 200,
              maxDelayMs: 5000,
              jitterMs: 150,
            });
            await sleepWithAbort(delayMs);
          }
        }
      }
      const msg = lastErr instanceof Error ? lastErr.message : 'Request failed';
      const status: ApiConnectionStatus =
        isFmpRateLimitError(lastErr) || msg.includes('429')
          ? 'RATE_LIMITED'
          : msg.includes('401') || msg.includes('403')
            ? 'DISCONNECTED'
            : 'DEGRADED';
      this.markFailure(providerId, msg, status);
      if (providerId === 'fmp_gold') this.syncFmpQuotaStatus();
      throw lastErr;
    };

    const promise = run();
    this.inflight.set(cacheKey, promise);
    try {
      const data = await promise;
      return { ok: true, data, cached: false };
    } catch (err) {
      if (hit) {
        if (state) state.cacheHits += 1;
        return { ok: true, data: hit.value as T, cached: true };
      }
      return { ok: false, error: err instanceof Error ? err.message : 'Request failed' };
    } finally {
      this.inflight.delete(cacheKey);
    }
  }

  public async fetchJson<T>(
    url: string,
    init?: RequestInit,
    timeoutMs = 5000,
    retries = 2
  ): Promise<T> {
    const res = await fetchWithRetry(url, init, {
      timeoutMs,
      retries,
      baseDelayMs: 200,
      maxDelayMs: 3000,
    });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status} ${res.statusText}`);
    }
    return (await res.json()) as T;
  }
}
