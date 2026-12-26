import type { ApiDailyUsage } from '../../shared/types.js';

export const FMP_FREE_DAILY_QUOTA = 250;
export const FMP_DAILY_STOP_LIMIT = 249;
export const FMP_MS_PER_DAY = 24 * 60 * 60 * 1000;
/**
 * Minimum spacing between outbound FMP requests to distribute 249 calls evenly
 * across a 24-hour UTC window: ceil(86,400,000 / 249) = 346,988 ms (~5m 47s).
 */
export const FMP_MIN_REQUEST_INTERVAL_MS = Math.ceil(FMP_MS_PER_DAY / FMP_DAILY_STOP_LIMIT);

export interface FmpQuotaState {
  dateKey: string;
  count: number;
  lastRequestAt?: number | null;
}

export interface FmpQuotaGuardOptions {
  limit?: number;
  dailyQuota?: number;
  minIntervalMs?: number;
  /** When true, enforces even 24-hour pacing between outbound requests in addition to the daily cap. */
  enforcePacing?: boolean;
  now?: () => number;
  onChange?: (state: FmpQuotaState) => void;
}

export function getUtcDateKey(timestampMs: number): string {
  return new Date(timestampMs).toISOString().slice(0, 10);
}

export function getUtcDayStartMs(timestampMs: number): number {
  const d = new Date(timestampMs);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), 0, 0, 0, 0);
}

export function getNextUtcMidnightMs(timestampMs: number): number {
  const d = new Date(timestampMs);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1, 0, 0, 0, 0);
}

export function getNextUtcMidnightIso(timestampMs: number): string {
  return new Date(getNextUtcMidnightMs(timestampMs)).toISOString();
}

export function formatFmpWaitDuration(waitMs: number): string {
  const totalSec = Math.max(1, Math.ceil(waitMs / 1000));
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  if (h > 0) return `${h}h ${m}m`;
  if (m > 0) return s > 0 ? `${m}m ${s}s` : `${m}m`;
  return `${s}s`;
}

export class FmpQuotaExceededError extends Error {
  public readonly status: ApiDailyUsage;

  constructor(status: ApiDailyUsage) {
    super(
      `FMP daily quota limit reached (${status.used}/${status.dailyQuota} requests on ${status.dateKey}; stop limit ${status.limit}). Pausing calls until ${status.resetsAt}.`
    );
    this.name = 'FmpQuotaExceededError';
    this.status = status;
  }
}

export class FmpRatePacedError extends Error {
  public readonly status: ApiDailyUsage;

  constructor(status: ApiDailyUsage) {
    const waitLabel = formatFmpWaitDuration(status.waitMs ?? status.minIntervalMs ?? FMP_MIN_REQUEST_INTERVAL_MS);
    const nextIso = status.nextAllowedAt ? new Date(status.nextAllowedAt).toISOString() : status.resetsAt;
    super(
      `FMP rate-limit scheduler pacing active (${status.used}/${status.limit} used on ${status.dateKey}; 1 req every ${formatFmpWaitDuration(status.minIntervalMs ?? FMP_MIN_REQUEST_INTERVAL_MS)}). Next request allowed in ${waitLabel} (${nextIso}).`
    );
    this.name = 'FmpRatePacedError';
    this.status = status;
  }
}

export function isFmpQuotaError(err: unknown): err is FmpQuotaExceededError {
  return (
    err instanceof FmpQuotaExceededError ||
    (err instanceof Error && err.name === 'FmpQuotaExceededError')
  );
}

export function isFmpRatePacedError(err: unknown): err is FmpRatePacedError {
  return (
    err instanceof FmpRatePacedError ||
    (err instanceof Error && err.name === 'FmpRatePacedError')
  );
}

export function isFmpRateLimitError(err: unknown): err is FmpQuotaExceededError | FmpRatePacedError {
  return isFmpQuotaError(err) || isFmpRatePacedError(err);
}

/**
 * Institutional Rate-Limiting Scheduler & Daily Quota Guard for Financial Modeling Prep.
 *
 * - Distributes the maximum daily quota of 249 requests evenly across a 24-hour UTC day
 *   (minimum interval: ceil(86,400,000 / 249) = 346,988 ms, ~5m 47s between requests).
 * - Counts every outbound HTTP request per UTC day and hard-stops further requests once
 *   the count reaches 249 until the next 00:00 UTC reset, preserving headroom below the
 *   250 free-tier limit.
 */
export class FmpQuotaGuard {
  private readonly limit: number;
  private readonly dailyQuota: number;
  private readonly minIntervalMs: number;
  private readonly enforcePacing: boolean;
  private readonly now: () => number;
  private onChange?: (state: FmpQuotaState) => void;
  private state: FmpQuotaState;

  constructor(options: FmpQuotaGuardOptions = {}) {
    this.limit = Math.max(1, options.limit ?? FMP_DAILY_STOP_LIMIT);
    this.dailyQuota = Math.max(this.limit, options.dailyQuota ?? FMP_FREE_DAILY_QUOTA);
    this.minIntervalMs =
      options.minIntervalMs !== undefined
        ? Math.max(0, Math.floor(options.minIntervalMs))
        : Math.ceil(FMP_MS_PER_DAY / this.limit);
    this.enforcePacing = options.enforcePacing ?? false;
    this.now = options.now ?? (() => Date.now());
    this.onChange = options.onChange;
    this.state = { dateKey: getUtcDateKey(this.now()), count: 0, lastRequestAt: null };
  }

  public setOnChange(listener: (state: FmpQuotaState) => void): void {
    this.onChange = listener;
  }

  public getMinIntervalMs(): number {
    return this.minIntervalMs;
  }

  public isPacingEnforced(): boolean {
    return this.enforcePacing;
  }

  private rollOverIfNeeded(timestampMs = this.now()): boolean {
    const todayKey = getUtcDateKey(timestampMs);
    if (this.state.dateKey !== todayKey) {
      this.state = { dateKey: todayKey, count: 0, lastRequestAt: null };
      this.onChange?.({ ...this.state });
      return true;
    }
    return false;
  }

  public hydrate(saved: FmpQuotaState | null | undefined): void {
    if (!saved || typeof saved.dateKey !== 'string' || typeof saved.count !== 'number' || !Number.isFinite(saved.count)) {
      return;
    }
    const todayKey = getUtcDateKey(this.now());
    if (saved.dateKey !== todayKey) {
      return;
    }
    const safeCount = Math.max(0, Math.floor(saved.count));
    const savedLastReq =
      typeof saved.lastRequestAt === 'number' && Number.isFinite(saved.lastRequestAt) && saved.lastRequestAt > 0
        ? saved.lastRequestAt
        : null;
    const currentLastReq =
      typeof this.state.lastRequestAt === 'number' && this.state.lastRequestAt > 0
        ? this.state.lastRequestAt
        : null;
    const mergedLastReq =
      savedLastReq !== null && currentLastReq !== null
        ? Math.max(savedLastReq, currentLastReq)
        : savedLastReq ?? currentLastReq;
    this.state = {
      dateKey: todayKey,
      count: Math.max(this.state.count, safeCount),
      lastRequestAt: mergedLastReq,
    };
  }

  public exportState(): FmpQuotaState {
    this.rollOverIfNeeded();
    return { ...this.state };
  }

  public getStatus(): ApiDailyUsage {
    const ts = this.now();
    this.rollOverIfNeeded(ts);
    const resetMs = getNextUtcMidnightMs(ts);
    const dayStartMs = getUtcDayStartMs(ts);
    const elapsedMs = Math.max(0, ts - dayStartMs);
    const blocked = this.state.count >= this.limit;
    const lastRequestAt =
      typeof this.state.lastRequestAt === 'number' && this.state.lastRequestAt > 0
        ? this.state.lastRequestAt
        : null;
    const paceNextMs =
      lastRequestAt !== null && this.minIntervalMs > 0 ? lastRequestAt + this.minIntervalMs : null;
    const throttled = !blocked && this.enforcePacing && paceNextMs !== null && ts < paceNextMs;
    const nextAllowedAt = blocked
      ? resetMs
      : paceNextMs !== null && ts < paceNextMs
        ? paceNextMs
        : ts;
    const waitMs = blocked ? Math.max(0, resetMs - ts) : throttled && paceNextMs !== null ? Math.max(0, paceNextMs - ts) : 0;
    const pauseReason: ApiDailyUsage['pauseReason'] = blocked
      ? 'DAILY_LIMIT_REACHED'
      : throttled
        ? 'RATE_PACED'
        : null;
    const dailyTargetAtNow = Math.min(
      this.limit,
      Math.floor((elapsedMs / FMP_MS_PER_DAY) * this.limit) + 1
    );

    return {
      dateKey: this.state.dateKey,
      used: this.state.count,
      limit: this.limit,
      dailyQuota: this.dailyQuota,
      remaining: Math.max(0, this.limit - this.state.count),
      blocked,
      resetsAt: new Date(resetMs).toISOString(),
      minIntervalMs: this.minIntervalMs,
      lastRequestAt,
      nextAllowedAt,
      waitMs,
      throttled,
      pauseReason,
      dailyTargetAtNow,
    };
  }

  public canRequest(opts?: { respectPacing?: boolean }): boolean {
    const status = this.getStatus();
    if (status.blocked) return false;
    const respectPacing = opts?.respectPacing ?? this.enforcePacing;
    if (respectPacing && (status.waitMs ?? 0) > 0) return false;
    return true;
  }

  public getNextWaitMs(opts?: { respectPacing?: boolean }): number {
    const status = this.getStatus();
    if (status.blocked) return status.waitMs ?? 0;
    const respectPacing = opts?.respectPacing ?? this.enforcePacing;
    if (!respectPacing) return 0;
    if (status.lastRequestAt && this.minIntervalMs > 0) {
      return Math.max(0, status.lastRequestAt + this.minIntervalMs - this.now());
    }
    return 0;
  }

  public consume(opts?: { respectPacing?: boolean }):
    | { allowed: true; status: ApiDailyUsage }
    | { allowed: false; status: ApiDailyUsage; error: FmpQuotaExceededError | FmpRatePacedError } {
    const ts = this.now();
    const current = this.getStatus();
    if (current.blocked) {
      return {
        allowed: false,
        status: current,
        error: new FmpQuotaExceededError(current),
      };
    }

    const respectPacing = opts?.respectPacing ?? this.enforcePacing;
    const paceNextMs =
      current.lastRequestAt && this.minIntervalMs > 0
        ? current.lastRequestAt + this.minIntervalMs
        : null;
    if (respectPacing && paceNextMs !== null && ts < paceNextMs) {
      const pacedStatus: ApiDailyUsage = {
        ...current,
        throttled: true,
        nextAllowedAt: paceNextMs,
        waitMs: Math.max(0, paceNextMs - ts),
        pauseReason: 'RATE_PACED',
      };
      return {
        allowed: false,
        status: pacedStatus,
        error: new FmpRatePacedError(pacedStatus),
      };
    }

    this.state = {
      dateKey: current.dateKey,
      count: current.used + 1,
      lastRequestAt: ts,
    };
    this.onChange?.({ ...this.state });
    return {
      allowed: true,
      status: this.getStatus(),
    };
  }

  public consumeOrThrow(opts?: { respectPacing?: boolean }): ApiDailyUsage {
    const result = this.consume(opts);
    if (!result.allowed) {
      throw result.error;
    }
    return result.status;
  }
}
