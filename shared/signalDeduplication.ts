import type { AlertRecord, SignalRecord } from './types.js';

export const SIGNAL_DEDUP_WINDOW_MS = 60_000;
const MAX_TRACKED_ENTRIES = 500;

export interface SignalDedupCandidate {
  id: string;
  symbol: string;
  createdAt?: number;
  updatedAt?: number;
  status?: string;
  decision?: string;
}

export interface SignalDedupEntry {
  id: string;
  symbol: string;
  timestamp: number;
  processedAt: number;
  status?: string;
  decision?: string;
}

export interface SignalDedupCheckResult {
  isDuplicate: boolean;
  reason?: string;
  matchedId?: string;
  matchedSymbol?: string;
  matchedTimestamp?: number;
  ageMs?: number;
}

export function normalizeAssetPair(symbol?: string | null): string {
  const cleaned = typeof symbol === 'string' ? symbol.trim().toUpperCase() : '';
  return cleaned || 'XAUUSD';
}

export function extractSignalTimestamp(
  signal: Pick<SignalDedupCandidate, 'createdAt' | 'updatedAt'>,
  fallbackNow = Date.now()
): number {
  const created = signal.createdAt;
  if (typeof created === 'number' && Number.isFinite(created) && created > 0) {
    return created;
  }
  const updated = signal.updatedAt;
  if (typeof updated === 'number' && Number.isFinite(updated) && updated > 0) {
    return updated;
  }
  return fallbackNow;
}

export function extractAlertSignalId(alert: Partial<AlertRecord>): string {
  const metaId = alert.metadata?.signalId;
  if (typeof metaId === 'string' && metaId.trim()) {
    return metaId.trim();
  }
  if (typeof alert.id === 'string' && alert.id.startsWith('alt_sig_')) {
    return alert.id.slice('alt_sig_'.length).trim();
  }
  return '';
}

export function extractAlertAssetPair(alert: Partial<AlertRecord>): string {
  const meta = alert.metadata;
  if (meta) {
    for (const key of ['symbol', 'pair', 'assetPair'] as const) {
      const value = meta[key];
      if (typeof value === 'string' && value.trim()) {
        return value.trim().toUpperCase();
      }
    }
  }
  const text = `${alert.title ?? ''} ${alert.message ?? ''}`.toUpperCase();
  const match = text.match(/\b(XAUUSD|XAGUSD|EURUSD|GBPUSD|USDJPY|BTCUSD|BTCUSDT)\b/);
  return match ? match[1] : '';
}

function isSameLifecycleTransition(
  existing: Pick<SignalDedupEntry, 'id' | 'symbol' | 'status'>,
  candidate: Pick<SignalDedupCandidate, 'id' | 'symbol' | 'status'>
): boolean {
  if (!existing.status || !candidate.status) return false;
  return (
    existing.id === candidate.id &&
    existing.symbol === candidate.symbol &&
    existing.status !== candidate.status
  );
}

/**
 * Strict 60-second deduplication filter for trading signals.
 * Blocks generation, dispatch, and display of any signal whose unique identifier,
 * asset pair, and timestamp closely match a signal processed within the preceding 60 seconds.
 */
export class SignalDeduplicator {
  private entries: SignalDedupEntry[] = [];
  private readonly windowMs: number;

  constructor(windowMs = SIGNAL_DEDUP_WINDOW_MS) {
    this.windowMs = windowMs;
  }

  public reset(): void {
    this.entries = [];
  }

  private prune(now: number): void {
    const cutoff = now - this.windowMs;
    this.entries = this.entries.filter((e) => e.processedAt >= cutoff);
    if (this.entries.length > MAX_TRACKED_ENTRIES) {
      this.entries = this.entries.slice(this.entries.length - MAX_TRACKED_ENTRIES);
    }
  }

  /**
   * Checks whether `candidate` closely matches any signal processed within the preceding 60s.
   * Matches on:
   *  1) Same unique identifier + same asset pair + timestamp within 60s (unless genuine status transition)
   *  2) Same asset pair + timestamp within 60s (for new signals / same decision spam)
   */
  public check(
    candidate: SignalDedupCandidate,
    existingSignals: SignalDedupCandidate[] = [],
    options: { now?: number; allowStatusTransition?: boolean } = {}
  ): SignalDedupCheckResult {
    const now = options.now ?? Date.now();
    const allowStatusTransition = options.allowStatusTransition ?? false;
    this.prune(now);

    const id = candidate.id.trim();
    const symbol = normalizeAssetPair(candidate.symbol);
    const timestamp = extractSignalTimestamp(candidate, now);
    const normCandidate = { ...candidate, id, symbol };

    const evaluateAgainst = (entry: SignalDedupEntry): SignalDedupCheckResult | null => {
      const processedAge = now - entry.processedAt;
      if (processedAge < -this.windowMs || processedAge > this.windowMs) {
        return null;
      }
      const tsDelta = Math.abs(timestamp - entry.timestamp);
      if (tsDelta > this.windowMs) {
        return null;
      }
      if (allowStatusTransition && isSameLifecycleTransition(entry, normCandidate)) {
        return null;
      }
      if (entry.id === id && entry.symbol === symbol) {
        return {
          isDuplicate: true,
          reason: `Duplicate signal suppressed: id=${id}, pair=${symbol}, timestampDelta=${tsDelta}ms within ${this.windowMs}ms window`,
          matchedId: entry.id,
          matchedSymbol: entry.symbol,
          matchedTimestamp: entry.timestamp,
          ageMs: processedAge,
        };
      }
      if (entry.symbol === symbol && tsDelta <= this.windowMs) {
        return {
          isDuplicate: true,
          reason: `Duplicate signal suppressed: pair=${symbol}, timestampDelta=${tsDelta}ms closely matches ${entry.id} within ${this.windowMs}ms window`,
          matchedId: entry.id,
          matchedSymbol: entry.symbol,
          matchedTimestamp: entry.timestamp,
          ageMs: processedAge,
        };
      }
      return null;
    };

    for (const entry of this.entries) {
      const hit = evaluateAgainst(entry);
      if (hit) return hit;
    }

    for (const existing of existingSignals) {
      const existingTs = extractSignalTimestamp(existing, now);
      const existingEntry: SignalDedupEntry = {
        id: existing.id.trim(),
        symbol: normalizeAssetPair(existing.symbol),
        timestamp: existingTs,
        processedAt:
          typeof existing.updatedAt === 'number' && Number.isFinite(existing.updatedAt) && existing.updatedAt > 0
            ? existing.updatedAt
            : existingTs,
        status: existing.status,
        decision: existing.decision,
      };
      const hit = evaluateAgainst(existingEntry);
      if (hit) return hit;
    }

    return { isDuplicate: false };
  }

  public record(candidate: SignalDedupCandidate, now = Date.now()): void {
    this.prune(now);
    const id = candidate.id.trim();
    const symbol = normalizeAssetPair(candidate.symbol);
    const timestamp = extractSignalTimestamp(candidate, now);

    // Update existing entry in place if same id + symbol (e.g. status transition)
    const idx = this.entries.findIndex((e) => e.id === id && e.symbol === symbol);
    const entry: SignalDedupEntry = {
      id,
      symbol,
      timestamp,
      processedAt: now,
      status: candidate.status,
      decision: candidate.decision,
    };
    if (idx >= 0) {
      this.entries[idx] = entry;
    } else {
      this.entries.push(entry);
    }
    if (this.entries.length > MAX_TRACKED_ENTRIES) {
      this.entries = this.entries.slice(this.entries.length - MAX_TRACKED_ENTRIES);
    }
  }

  /**
   * Atomically checks and records if not duplicate.
   * Returns check result (`isDuplicate: false` means accepted and recorded).
   */
  public checkAndRecord(
    candidate: SignalDedupCandidate,
    existingSignals: SignalDedupCandidate[] = [],
    options: { now?: number; allowStatusTransition?: boolean } = {}
  ): SignalDedupCheckResult {
    const res = this.check(candidate, existingSignals, options);
    if (!res.isDuplicate) {
      this.record(candidate, options.now ?? Date.now());
    }
    return res;
  }
}

/**
 * Pure display-layer filter that collapses duplicate signals whose unique identifier,
 * asset pair, and timestamp closely match within the 60-second window.
 * Preserves the latest status update for identical signal IDs while suppressing duplicate
 * new signal spam on the same asset pair within 60 seconds.
 */
export function dedupeSignalsForDisplay(
  signals: SignalRecord[],
  windowMs = SIGNAL_DEDUP_WINDOW_MS
): SignalRecord[] {
  if (!Array.isArray(signals) || signals.length <= 1) {
    return Array.isArray(signals) ? [...signals] : [];
  }

  // First collapse exact ID duplicates keeping the freshest updatedAt
  const byId = new Map<string, SignalRecord>();
  for (const sig of signals) {
    if (!sig || typeof sig.id !== 'string') continue;
    const id = sig.id.trim();
    const prev = byId.get(id);
    if (!prev || (sig.updatedAt || 0) >= (prev.updatedAt || 0)) {
      byId.set(id, sig);
    }
  }

  // Sort chronologically (newest first for display priority)
  const ordered = Array.from(byId.values()).sort(
    (a, b) => (b.createdAt || b.updatedAt || 0) - (a.createdAt || a.updatedAt || 0) || (b.updatedAt || 0) - (a.updatedAt || 0)
  );

  const accepted: SignalRecord[] = [];
  for (const sig of ordered) {
    const symbol = normalizeAssetPair(sig.symbol);
    const ts = extractSignalTimestamp(sig);
    const isCloseDup = accepted.some((acc) => {
      if (normalizeAssetPair(acc.symbol) !== symbol) return false;
      const accTs = extractSignalTimestamp(acc);
      return Math.abs(accTs - ts) <= windowMs;
    });
    if (!isCloseDup) {
      accepted.push(sig);
    }
  }

  return accepted;
}

/**
 * Pure display-layer filter that removes duplicate alerts matching the same alert ID,
 * signal ID, or (alert type + asset pair + timestamp within 60 seconds).
 */
export function dedupeAlertsForDisplay(
  alerts: AlertRecord[],
  windowMs = SIGNAL_DEDUP_WINDOW_MS
): AlertRecord[] {
  if (!Array.isArray(alerts) || alerts.length <= 1) {
    return Array.isArray(alerts) ? [...alerts] : [];
  }

  const ordered = [...alerts].sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0));
  const seenIds = new Set<string>();
  const accepted: AlertRecord[] = [];

  for (const alert of ordered) {
    if (!alert || typeof alert.id !== 'string') continue;
    if (seenIds.has(alert.id)) continue;

    const sigId = extractAlertSignalId(alert);
    const pair = extractAlertAssetPair(alert);
    const ts = typeof alert.timestamp === 'number' && Number.isFinite(alert.timestamp) ? alert.timestamp : 0;

    const isDup = accepted.some((acc) => {
      const accTs = typeof acc.timestamp === 'number' && Number.isFinite(acc.timestamp) ? acc.timestamp : 0;
      if (Math.abs(accTs - ts) > windowMs) return false;
      const accSigId = extractAlertSignalId(acc);
      const accPair = extractAlertAssetPair(acc);

      // Same signal identifier + same alert type + same asset pair within 60s
      if (
        sigId &&
        accSigId &&
        sigId === accSigId &&
        acc.type === alert.type &&
        (!pair || !accPair || pair === accPair)
      ) {
        return true;
      }
      // Same alert type + same asset pair within 60s (eliminates duplicate new-signal alert spam)
      if (
        acc.type === alert.type &&
        pair &&
        accPair &&
        pair === accPair &&
        (alert.type === 'NEW_BUY' || alert.type === 'NEW_SELL')
      ) {
        return true;
      }
      // Same alert type + identical title within 60s
      if (acc.type === alert.type && acc.title === alert.title) {
        return true;
      }
      return false;
    });

    if (!isDup) {
      seenIds.add(alert.id);
      accepted.push(alert);
    }
  }

  return accepted;
}
