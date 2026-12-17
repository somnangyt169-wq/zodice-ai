import { describe, expect, it } from 'vitest';
import {
  computeAdaptiveNewsPollIntervalMs,
  computeVerifiedSurprise,
  evaluateEventLifecycle,
  evaluateGoldNewsSignal,
  formatUtcTime,
  validateActualValue,
} from '../server/services/newsIntelligenceEngine.js';
import type { EconomicEvent } from '../shared/types.js';

describe('ZODICE AI Unified News Intelligence Engine', () => {
  it('validates actual values and rejects pre-release, unparseable, or unit-mismatched values', () => {
    const now = Date.UTC(2026, 11, 17, 13, 30, 0);
    // Upcoming event -> PENDING
    expect(validateActualValue(null, '0.3%', '0.2%', now + 60 * 60_000, now).status).toBe('PENDING');
    // Past event without actual -> AWAITING_DATA
    expect(validateActualValue(null, '0.3%', '0.2%', now - 5 * 60_000, now).status).toBe('AWAITING_DATA');
    // Unparseable -> ERROR
    expect(validateActualValue('Pending', '0.3%', '0.2%', now - 5 * 60_000, now).status).toBe('ERROR');
    // Unit mismatch -> ERROR
    expect(validateActualValue('200K', '0.3%', '0.2%', now - 5 * 60_000, now).status).toBe('ERROR');
    // Valid match -> VERIFIED
    const ok = validateActualValue('0.4%', '0.3%', '0.2%', now - 5 * 60_000, now);
    expect(ok.valid).toBe(true);
    expect(ok.status).toBe('VERIFIED');
  });

  it('computes verified surprise accurately and handles missing/incompatible forecasts', () => {
    expect(computeVerifiedSurprise('CPI m/m', '0.4%', '0.3%', 'VERIFIED').surprise).toBe('POSITIVE SURPRISE');
    expect(computeVerifiedSurprise('CPI m/m', '0.2%', '0.3%', 'VERIFIED').surprise).toBe('NEGATIVE SURPRISE');
    expect(computeVerifiedSurprise('Unemployment Rate', '4.3%', '4.1%', 'VERIFIED').surprise).toBe('NEGATIVE SURPRISE');
    expect(computeVerifiedSurprise('CPI m/m', '0.3%', '0.3%', 'VERIFIED').surprise).toBe('IN LINE');
    expect(computeVerifiedSurprise('CPI m/m', '0.4%', null, 'VERIFIED').surprise).toBe('NOT CALCULABLE');
  });

  it('converts UTC to GMT+7 accurately across midnight transitions', () => {
    const ts = Date.UTC(2026, 11, 17, 19, 30, 0); // 19:30 UTC -> 02:30 GMT+7 next day
    const fmt = formatUtcTime(ts);
    expect(fmt.timeUtc).toBe('19:30');
    expect(fmt.timeGmt7).toBe('02:30');
  });

  it('transitions event lifecycle automatically from WATCHING -> PRE_RELEASE -> AWAITING_ACTUAL -> LEAN_PUBLISHED', () => {
    const now = Date.UTC(2026, 11, 17, 13, 30, 0);
    expect(evaluateEventLifecycle(now + 90 * 60_000, 'PENDING', 'INSUFFICIENT DATA', now)).toBe('WATCHING');
    expect(evaluateEventLifecycle(now + 20 * 60_000, 'PENDING', 'INSUFFICIENT DATA', now)).toBe('PRE_RELEASE');
    expect(evaluateEventLifecycle(now - 5 * 60_000, 'AWAITING_DATA', 'INSUFFICIENT DATA', now)).toBe('AWAITING_ACTUAL');
    expect(evaluateEventLifecycle(now - 5 * 60_000, 'VERIFIED', 'BEARISH GOLD', now)).toBe('LEAN_PUBLISHED');
  });

  it('computes adaptive polling intervals (20s post-release, 45s pre-release, 15m idle)', () => {
    const now = Date.UTC(2026, 11, 17, 13, 30, 0);
    const makeEv = (offsetMin: number, verified = false): EconomicEvent => ({
      id: `e_${offsetMin}`,
      title: 'US CPI',
      currency: 'USD',
      date: '2026-12-17',
      timeUtc: '13:30',
      timestamp: now + offsetMin * 60_000,
      impact: 'HIGH',
      previous: '0.2%',
      forecast: '0.3%',
      actual: verified ? '0.4%' : null,
      actualStatus: verified ? 'VERIFIED' : 'PENDING',
      releaseStatus: verified ? 'RELEASED' : 'UPCOMING',
      surprise: 'UNKNOWN',
      lifecycle: 'WATCHING',
      usdInterpretation: '',
      goldInterpretation: '',
      preReleaseAnalysis: '',
      postReleaseAnalysis: '',
      sourceUrl: 'test',
      retrievedAt: now,
    });

    expect(computeAdaptiveNewsPollIntervalMs([makeEv(-2, false)], now)).toBe(20_000);
    expect(computeAdaptiveNewsPollIntervalMs([makeEv(10, false)], now)).toBe(45_000);
    expect(computeAdaptiveNewsPollIntervalMs([makeEv(-2, true)], now)).toBe(15 * 60_000);
  });

  it('handles contradictory DXY vs news surprise by lowering confidence and prioritizing price action', () => {
    const res = evaluateGoldNewsSignal({
      title: 'US CPI m/m',
      impact: 'HIGH',
      actual: '0.4%',
      forecast: '0.2%',
      previous: '0.2%',
      actualStatus: 'VERIFIED',
      surprise: 'POSITIVE SURPRISE',
      rawSurprise: 0.2,
      dxyChangePct: -0.45, // DXY falling despite hot CPI
    });
    expect(res.newsLean).toBe('BEARISH GOLD');
    expect(res.confidence).toBeLessThan(70);
    expect(res.goldReactionNote).toContain('Contradictory USD reaction');
  });
});
