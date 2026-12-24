import { describe, expect, it } from 'vitest';
import {
  SIGNAL_DEDUP_WINDOW_MS,
  SignalDeduplicator,
  dedupeAlertsForDisplay,
  dedupeSignalsForDisplay,
} from '../shared/signalDeduplication.js';
import { AppDatabase } from '../server/db/database.js';
import { AlertService } from '../server/services/alertService.js';
import type { AlertRecord, SignalRecord } from '../shared/types.js';

function makeSignal(overrides: Partial<SignalRecord> = {}): SignalRecord {
  const now = overrides.createdAt ?? 1_700_000_000_000;
  return {
    id: 'sig_test_1',
    symbol: 'XAUUSD',
    decision: 'BUY',
    status: 'CONFIRMED',
    livePrice: 2650,
    createdAt: now,
    updatedAt: now,
    expiresAt: now + 3_600_000,
    entryType: 'LIMIT',
    entryZoneLow: 2648,
    entryZoneHigh: 2650,
    entryPrice: 2649,
    stopLoss: 2642,
    tp1: 2662,
    tp2: 2670,
    tp3: 2680,
    riskUnits: 7,
    reward1Units: 13,
    reward2Units: 21,
    reward3Units: 31,
    rr1: 1.86,
    rr2: 3,
    rr3: 4.43,
    invalidationLevel: 2642,
    invalidationReason: null,
    confidenceScore: 84,
    evidenceScore: 84,
    missingConfirmations: [],
    conflictingFactors: [],
    dataQuality: 'LIVE',
    riskWarnings: [],
    h1Summary: 'BULLISH',
    m30Summary: 'BULLISH',
    m15Summary: 'BULLISH',
    m5Summary: 'BULLISH',
    newsConditions: 'Clear',
    macroBias: 'BULLISH',
    spreadAtCreation: 0.25,
    spreadValid: true,
    explanation: 'Test signal',
    ...overrides,
  };
}

describe('Strict 60-second signal & alert deduplication', () => {
  it('suppresses exact duplicate signal (same id, asset pair, timestamp within 60s)', () => {
    const dedup = new SignalDeduplicator(SIGNAL_DEDUP_WINDOW_MS);
    const t0 = 1_700_000_000_000;
    const first = makeSignal({ id: 'sig_1', symbol: 'XAUUSD', createdAt: t0, updatedAt: t0 });

    expect(dedup.checkAndRecord(first, [], { now: t0 }).isDuplicate).toBe(false);
    // Exact duplicate 5s later
    expect(
      dedup.checkAndRecord(
        makeSignal({ id: 'sig_1', symbol: 'XAUUSD', createdAt: t0, updatedAt: t0 + 5_000 }),
        [],
        { now: t0 + 5_000 }
      ).isDuplicate
    ).toBe(true);
    // Close timestamp (30s later) even with a new generated ID on the same asset pair
    expect(
      dedup.checkAndRecord(
        makeSignal({ id: 'sig_2', symbol: 'XAUUSD', createdAt: t0 + 30_000, updatedAt: t0 + 30_000 }),
        [],
        { now: t0 + 30_000 }
      ).isDuplicate
    ).toBe(true);
    // Exactly at 60s boundary is still suppressed
    expect(
      dedup.checkAndRecord(
        makeSignal({ id: 'sig_3', symbol: 'XAUUSD', createdAt: t0 + 60_000, updatedAt: t0 + 60_000 }),
        [],
        { now: t0 + 60_000 }
      ).isDuplicate
    ).toBe(true);
  });

  it('allows new signals after 60 seconds have elapsed', () => {
    const dedup = new SignalDeduplicator(SIGNAL_DEDUP_WINDOW_MS);
    const t0 = 1_700_000_000_000;
    expect(
      dedup.checkAndRecord(makeSignal({ id: 'sig_1', createdAt: t0, updatedAt: t0 }), [], { now: t0 }).isDuplicate
    ).toBe(false);

    const later = t0 + 61_000;
    expect(
      dedup.checkAndRecord(
        makeSignal({ id: 'sig_2', createdAt: later, updatedAt: later }),
        [],
        { now: later }
      ).isDuplicate
    ).toBe(false);
  });

  it('allows legitimate status transition on the same signal ID when enabled', () => {
    const dedup = new SignalDeduplicator(SIGNAL_DEDUP_WINDOW_MS);
    const t0 = 1_700_000_000_000;
    expect(
      dedup.checkAndRecord(
        makeSignal({ id: 'sig_1', status: 'CONFIRMED', createdAt: t0, updatedAt: t0 }),
        [],
        { now: t0, allowStatusTransition: true }
      ).isDuplicate
    ).toBe(false);

    // Same status repeated within 60s is still suppressed
    expect(
      dedup.checkAndRecord(
        makeSignal({ id: 'sig_1', status: 'CONFIRMED', createdAt: t0, updatedAt: t0 + 5_000 }),
        [],
        { now: t0 + 5_000, allowStatusTransition: true }
      ).isDuplicate
    ).toBe(true);

    // Genuine status transition (CONFIRMED -> TP1 HIT) is allowed
    expect(
      dedup.checkAndRecord(
        makeSignal({ id: 'sig_1', status: 'TP1 HIT', createdAt: t0, updatedAt: t0 + 10_000 }),
        [],
        { now: t0 + 10_000, allowStatusTransition: true }
      ).isDuplicate
    ).toBe(false);
  });

  it('collapses duplicate signals and alerts for display within 60 seconds', () => {
    const t0 = 1_700_000_000_000;
    const signals = [
      makeSignal({ id: 'sig_a', symbol: 'XAUUSD', createdAt: t0, updatedAt: t0 }),
      makeSignal({ id: 'sig_b', symbol: 'XAUUSD', createdAt: t0 + 15_000, updatedAt: t0 + 15_000 }),
      makeSignal({ id: 'sig_c', symbol: 'XAUUSD', createdAt: t0 + 90_000, updatedAt: t0 + 90_000 }),
    ];
    const dedupedSignals = dedupeSignalsForDisplay(signals, SIGNAL_DEDUP_WINDOW_MS);
    expect(dedupedSignals).toHaveLength(2);
    expect(dedupedSignals.map((s) => s.id)).toEqual(['sig_c', 'sig_b']);

    const alerts: AlertRecord[] = [
      {
        id: 'alt_sig_sig_a',
        type: 'NEW_BUY',
        severity: 'SUCCESS',
        title: 'ZODICE BUY Signal: XAUUSD',
        message: 'A',
        timestamp: t0,
        read: false,
        telegramSent: false,
        metadata: { signalId: 'sig_a', symbol: 'XAUUSD', signalTimestamp: t0 },
      },
      {
        id: 'alt_sig_sig_b',
        type: 'NEW_BUY',
        severity: 'SUCCESS',
        title: 'ZODICE BUY (CONFIRMED): XAUUSD',
        message: 'B',
        timestamp: t0 + 10_000,
        read: false,
        telegramSent: false,
        metadata: { signalId: 'sig_a', symbol: 'XAUUSD', signalTimestamp: t0 + 10_000 },
      },
      {
        id: 'alt_sig_sig_c',
        type: 'NEW_BUY',
        severity: 'SUCCESS',
        title: 'ZODICE BUY Signal: XAUUSD',
        message: 'C',
        timestamp: t0 + 120_000,
        read: false,
        telegramSent: false,
        metadata: { signalId: 'sig_c', symbol: 'XAUUSD', signalTimestamp: t0 + 120_000 },
      },
    ];
    const dedupedAlerts = dedupeAlertsForDisplay(alerts, SIGNAL_DEDUP_WINDOW_MS);
    expect(dedupedAlerts).toHaveLength(2);
    expect(dedupedAlerts.map((a) => a.id)).toEqual(['alt_sig_sig_c', 'alt_sig_sig_b']);
  });

  it('suppresses duplicate alerts in AlertService even with different alert keys within 60s', async () => {
    const db = new AppDatabase(':memory:');
    try {
      const alertService = new AlertService(db);
      const emitted: AlertRecord[] = [];
      alertService.on('alert', (a: AlertRecord) => emitted.push(a));

      const now = Date.now();
      const first = await alertService.trigger(
        'NEW_BUY',
        'SUCCESS',
        'ZODICE BUY Signal: XAUUSD',
        'First signal',
        { signalId: 'sig_100', symbol: 'XAUUSD', signalTimestamp: now },
        60_000,
        'key_1',
        'alt_1'
      );
      const second = await alertService.trigger(
        'NEW_BUY',
        'INFO',
        'ZODICE BUY (CONFIRMED): XAUUSD',
        'Duplicate signal with different key',
        { signalId: 'sig_100', symbol: 'XAUUSD', signalTimestamp: now + 2_000 },
        60_000,
        'key_2',
        'alt_2'
      );
      const entryFill = await alertService.trigger(
        'ENTRY_TRIGGERED',
        'SUCCESS',
        'ZODICE LIVE: BUY XAUUSD',
        'Entry filled',
        { signalId: 'sig_100', symbol: 'XAUUSD', signalTimestamp: now + 5_000 },
        60_000,
        'key_3',
        'alt_3'
      );

      expect(first).not.toBeNull();
      expect(second).toBeNull();
      expect(entryFill).not.toBeNull();
      expect(emitted).toHaveLength(2);
    } finally {
      db.close();
    }
  });
});
