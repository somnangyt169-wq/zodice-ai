import type { ApiDailyUsage } from '../../shared/types.js';

export const FMP_FREE_DAILY_QUOTA = 250;
export const FMP_DAILY_STOP_LIMIT = 249;

export interface FmpQuotaState {
  dateKey: string;
  count: number;
}

export interface FmpQuotaGuardOptions {
  limit?: number;
  dailyQuota?: number;
  now?: () => number;
  onChange?: (state: FmpQuotaState) => void;
}

export function getUtcDateKey(timestampMs: number): string {
  return new Date(timestampMs).toISOString().slice(0, 10);
}

export function getNextUtcMidnightIso(timestampMs: number): string {
  const d = new Date(timestampMs);
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1, 0, 0, 0, 0)).toISOString();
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

export function isFmpQuotaError(err: unknown): err is FmpQuotaExceededError {
  return (
    err instanceof FmpQuotaExceededError ||
    (err instanceof Error && err.name === 'FmpQuotaExceededError')
  );
}

/**
 * Monitors and enforces Financial Modeling Prep's free daily quota (250/day).
 * Counts every outbound HTTP request per UTC day and blocks further calls once
 * the count reaches 249 so the 250 daily quota is never exceeded.
 */
export class FmpQuotaGuard {
  private readonly limit: number;
  private readonly dailyQuota: number;
  private readonly now: () => number;
  private onChange?: (state: FmpQuotaState) => void;
  private state: FmpQuotaState;

  constructor(options: FmpQuotaGuardOptions = {}) {
    this.limit = options.limit ?? FMP_DAILY_STOP_LIMIT;
    this.dailyQuota = options.dailyQuota ?? FMP_FREE_DAILY_QUOTA;
    this.now = options.now ?? (() => Date.now());
    this.onChange = options.onChange;
    this.state = { dateKey: getUtcDateKey(this.now()), count: 0 };
  }

  public setOnChange(listener: (state: FmpQuotaState) => void): void {
    this.onChange = listener;
  }

  private rollOverIfNeeded(timestampMs = this.now()): boolean {
    const todayKey = getUtcDateKey(timestampMs);
    if (this.state.dateKey !== todayKey) {
      this.state = { dateKey: todayKey, count: 0 };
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
    this.state = { dateKey: todayKey, count: Math.max(this.state.count, safeCount) };
  }

  public exportState(): FmpQuotaState {
    this.rollOverIfNeeded();
    return { ...this.state };
  }

  public getStatus(): ApiDailyUsage {
    const ts = this.now();
    this.rollOverIfNeeded(ts);
    return {
      dateKey: this.state.dateKey,
      used: this.state.count,
      limit: this.limit,
      dailyQuota: this.dailyQuota,
      remaining: Math.max(0, this.limit - this.state.count),
      blocked: this.state.count >= this.limit,
      resetsAt: getNextUtcMidnightIso(ts),
    };
  }

  public canRequest(): boolean {
    return !this.getStatus().blocked;
  }

  public consume():
    | { allowed: true; status: ApiDailyUsage }
    | { allowed: false; status: ApiDailyUsage; error: FmpQuotaExceededError } {
    const current = this.getStatus();
    if (current.blocked) {
      return {
        allowed: false,
        status: current,
        error: new FmpQuotaExceededError(current),
      };
    }
    this.state = {
      dateKey: current.dateKey,
      count: current.used + 1,
    };
    this.onChange?.({ ...this.state });
    return {
      allowed: true,
      status: this.getStatus(),
    };
  }

  public consumeOrThrow(): ApiDailyUsage {
    const result = this.consume();
    if (!result.allowed) {
      throw result.error;
    }
    return result.status;
  }
}
