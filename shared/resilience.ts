/**
 * Shared HTTP & WebSocket resilience utilities (Node.js, Cloudflare Workers, Browser).
 * Provides capped exponential backoff with jitter, Retry-After parsing,
 * transient error classification, abort-safe sleeps, and retryable fetch.
 */

export interface BackoffOptions {
  baseDelayMs?: number;
  maxDelayMs?: number;
  jitterMs?: number;
  retryAfterMs?: number | null;
  random?: () => number;
}

export interface RetryInfo {
  attempt: number;
  delayMs: number;
  reason: string;
  status?: number;
}

export interface FetchWithRetryOptions {
  timeoutMs?: number;
  retries?: number;
  baseDelayMs?: number;
  maxDelayMs?: number;
  jitterMs?: number;
  retryOnStatuses?: readonly number[];
  shouldRetryResponse?: (res: Response, attempt: number) => boolean;
  shouldRetryError?: (err: unknown, attempt: number) => boolean;
  onRetry?: (info: RetryInfo) => void;
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  random?: () => number;
}

export const RETRYABLE_HTTP_STATUSES = new Set<number>([
  408, // Request Timeout
  425, // Too Early
  429, // Too Many Requests
  500, // Internal Server Error
  502, // Bad Gateway
  503, // Service Unavailable
  504, // Gateway Timeout
]);

export function parseRetryAfterMs(
  headerValue: string | null | undefined,
  maxMs = 60_000,
  now = Date.now()
): number | null {
  if (!headerValue) return null;
  const trimmed = headerValue.trim();
  if (!trimmed) return null;

  if (/^\d+(\.\d+)?$/.test(trimmed)) {
    const seconds = Number(trimmed);
    if (!Number.isFinite(seconds) || seconds < 0) return null;
    return Math.min(maxMs, Math.round(seconds * 1000));
  }

  const parsedDate = Date.parse(trimmed);
  if (!Number.isFinite(parsedDate)) return null;
  return Math.min(maxMs, Math.max(0, parsedDate - now));
}

export function computeBackoffDelayMs(attempt: number, options: BackoffOptions = {}): number {
  const baseDelayMs = Math.max(0, options.baseDelayMs ?? 250);
  const maxDelayMs = Math.max(baseDelayMs, options.maxDelayMs ?? 10_000);
  const rand = options.random ?? Math.random;
  const exp = Math.min(maxDelayMs, baseDelayMs * Math.pow(2, Math.max(0, attempt)));
  const maxJitter = options.jitterMs ?? Math.min(250, Math.round(exp * 0.25));
  const jitter = maxJitter > 0 ? Math.floor(rand() * maxJitter) : 0;

  if (options.retryAfterMs !== undefined && options.retryAfterMs !== null && Number.isFinite(options.retryAfterMs) && options.retryAfterMs >= 0) {
    return Math.min(maxDelayMs, Math.max(options.retryAfterMs, exp));
  }
  return Math.min(maxDelayMs, exp + jitter);
}

export function computeWsReconnectDelayMs(
  attempt: number,
  options: Omit<BackoffOptions, 'retryAfterMs'> = {}
): number {
  return computeBackoffDelayMs(attempt, {
    baseDelayMs: options.baseDelayMs ?? 1_000,
    maxDelayMs: options.maxDelayMs ?? 30_000,
    jitterMs: options.jitterMs ?? 500,
    random: options.random,
  });
}

export function isRetryableHttpStatus(status: number, customStatuses?: readonly number[]): boolean {
  if (customStatuses) {
    return customStatuses.includes(status);
  }
  return RETRYABLE_HTTP_STATUSES.has(status);
}

function getErrorCode(err: unknown): string {
  if (!err || typeof err !== 'object') return '';
  const rec = err as { code?: unknown; cause?: { code?: unknown } };
  const direct = typeof rec.code === 'string' ? rec.code : '';
  const cause = typeof rec.cause?.code === 'string' ? rec.cause.code : '';
  return (direct || cause).toUpperCase();
}

export function isAbortError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const name = (err as { name?: unknown }).name;
  return name === 'AbortError';
}

export function isRetryableNetworkError(err: unknown): boolean {
  if (!err) return false;
  const name = typeof err === 'object' ? String((err as { name?: unknown }).name ?? '') : '';
  if (name === 'TimeoutError') return true;

  const code = getErrorCode(err);
  if (
    code === 'ECONNRESET' ||
    code === 'ECONNREFUSED' ||
    code === 'ETIMEDOUT' ||
    code === 'EAI_AGAIN' ||
    code === 'ENOTFOUND' ||
    code === 'EPIPE' ||
    code === 'EHOSTUNREACH' ||
    code === 'ENETUNREACH' ||
    code.startsWith('UND_ERR_')
  ) {
    return true;
  }

  const msg = (err instanceof Error ? err.message : String(err)).toLowerCase();
  if (!msg) return false;

  // Explicitly skip non-retryable client HTTP errors encoded in messages
  if (/\bhttp\s+(400|401|403|404|405|422)\b/.test(msg)) {
    return false;
  }

  return (
    msg.includes('fetch failed') ||
    msg.includes('network') ||
    msg.includes('timeout') ||
    msg.includes('timed out') ||
    msg.includes('econnreset') ||
    msg.includes('econnrefused') ||
    msg.includes('etimedout') ||
    msg.includes('eai_again') ||
    msg.includes('socket hang up') ||
    msg.includes('connection reset') ||
    msg.includes('terminated') ||
    msg.includes('und_err_') ||
    /\bhttp\s+(408|425|429|500|502|503|504)\b/.test(msg)
  );
}

export function sleepWithAbort(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) {
    if (signal?.aborted) {
      return Promise.reject(signal.reason ?? createAbortError('Request aborted'));
    }
    return Promise.resolve();
  }
  return new Promise<void>((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason ?? createAbortError('Request aborted'));
      return;
    }
    const timer = setTimeout(() => {
      cleanup();
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      cleanup();
      reject(signal?.reason ?? createAbortError('Request aborted'));
    };
    const cleanup = () => {
      signal?.removeEventListener('abort', onAbort);
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function createAbortError(message: string): Error {
  const err = new Error(message);
  err.name = 'AbortError';
  return err;
}

export async function fetchWithRetry(
  url: string | URL,
  init: RequestInit = {},
  options: FetchWithRetryOptions = {}
): Promise<Response> {
  const timeoutMs = options.timeoutMs ?? 6_000;
  const retries = Math.max(0, options.retries ?? 2);
  const baseDelayMs = options.baseDelayMs ?? 250;
  const maxDelayMs = options.maxDelayMs ?? 10_000;
  const jitterMs = options.jitterMs;
  const sleep = options.sleep ?? sleepWithAbort;
  const callerSignal = init.signal ?? undefined;

  let lastErr: unknown = null;

  for (let attempt = 0; attempt <= retries; attempt++) {
    if (callerSignal?.aborted) {
      throw callerSignal.reason ?? createAbortError('Request aborted');
    }

    const controller = new AbortController();
    let timedOut = false;

    const onCallerAbort = () => {
      controller.abort(callerSignal?.reason ?? createAbortError('Request aborted'));
    };
    callerSignal?.addEventListener('abort', onCallerAbort, { once: true });

    const timer =
      timeoutMs > 0
        ? setTimeout(() => {
            timedOut = true;
            controller.abort(createAbortError(`Request timed out after ${timeoutMs}ms`));
          }, timeoutMs)
        : null;

    let res: Response;
    try {
      res = await fetch(url, {
        ...init,
        signal: controller.signal,
      });
    } catch (err) {
      lastErr = err;
      // Never retry if caller explicitly aborted
      if (callerSignal?.aborted) {
        throw err;
      }
      const retryable = options.shouldRetryError
        ? options.shouldRetryError(err, attempt)
        : timedOut || isRetryableNetworkError(err);
      if (!retryable || attempt === retries) {
        throw err;
      }
      const delayMs = computeBackoffDelayMs(attempt, {
        baseDelayMs,
        maxDelayMs,
        jitterMs,
        random: options.random,
      });
      options.onRetry?.({
        attempt: attempt + 1,
        delayMs,
        reason: timedOut ? `timeout_${timeoutMs}ms` : err instanceof Error ? err.message : String(err),
      });
      await sleep(delayMs, callerSignal);
      continue;
    } finally {
      if (timer !== null) clearTimeout(timer);
      callerSignal?.removeEventListener('abort', onCallerAbort);
    }

    if (res.ok || attempt === retries) {
      return res;
    }

    const shouldRetry = options.shouldRetryResponse
      ? options.shouldRetryResponse(res, attempt)
      : isRetryableHttpStatus(res.status, options.retryOnStatuses);

    if (!shouldRetry) {
      return res;
    }

    const retryAfterMs = parseRetryAfterMs(res.headers.get('retry-after'), maxDelayMs);
    const delayMs = computeBackoffDelayMs(attempt, {
      baseDelayMs,
      maxDelayMs,
      jitterMs,
      retryAfterMs,
      random: options.random,
    });

    // Release connection resources before retrying
    try {
      await res.body?.cancel();
    } catch {
      // ignore body cancel errors
    }

    options.onRetry?.({
      attempt: attempt + 1,
      delayMs,
      reason: `HTTP ${res.status}`,
      status: res.status,
    });

    await sleep(delayMs, callerSignal);
  }

  throw lastErr instanceof Error ? lastErr : new Error('Fetch failed after retries');
}
