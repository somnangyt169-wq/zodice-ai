import type {
  EntryType,
  RiskManagementReport,
  SignalDecision,
  SignalRecord,
  TickData,
  UserPreferences,
} from '../../shared/types.js';
import type { AppDatabase } from '../db/database.js';

export interface RiskEvaluationInput {
  decision: SignalDecision;
  entryType?: EntryType;
  entryPrice: number;
  stopLoss: number;
  livePrice: number;
  atr: number;
  tick: TickData;
  volatility: 'LOW' | 'NORMAL' | 'HIGH' | 'EXTREME';
  newsRisk: 'LOW' | 'MEDIUM' | 'HIGH' | 'EXTREME';
  preferences: UserPreferences;
  accountBalanceUsd?: number;
  riskPercent?: number;
  maxDailyLossPct?: number;
  maxConsecutiveLosses?: number;
  maxDailyTrades?: number;
  now?: number;
}

/**
 * Smart Institutional Risk Management Engine.
 * Enforces capital preservation: 0.5%-1.0% risk, XAUUSD lot sizing,
 * daily loss limits, consecutive loss limits, spread/volatility/news/duplicate guards.
 */
export class RiskManagementEngine {
  constructor(private readonly db: AppDatabase) {}

  public evaluate(input: RiskEvaluationInput): RiskManagementReport {
    const now = input.now ?? Date.now();
    const accountBalanceUsd = input.accountBalanceUsd ?? input.preferences.accountEquityUsd ?? 10000;
    // Ultra Precision default risk: 0.25%-0.5% per trade (clamped 0.25%-1.0%, never increase after losses!)
    const riskPercent = Math.min(
      1.0,
      Math.max(0.25, input.riskPercent ?? input.preferences.defaultRiskPercent ?? 0.5)
    );
    const maxDailyLossPct = input.maxDailyLossPct ?? input.preferences.maxDailyLossPct ?? 1.5;
    const maxConsecutiveLosses = input.maxConsecutiveLosses ?? input.preferences.maxConsecutiveLosses ?? 2;
    const maxDailyTrades = input.maxDailyTrades ?? input.preferences.maxDailySignals ?? 50;
    const maxWeeklyLossPct = input.preferences.maxWeeklyLossPct ?? Math.max(maxDailyLossPct * 2, 3.0);
    const maxSimultaneousExposure = input.preferences.maxSimultaneousExposure ?? 2;

    const warnings: string[] = [];
    const blockReasons: string[] = [];

    const stopDistance = Math.abs(input.entryPrice - input.stopLoss);
    const spreadPrice = Math.max(0, (input.tick.ask - input.tick.bid) || (input.tick.spreadPoints * 0.01));
    const slippagePrice = Math.max(0, input.preferences.expectedSlippage ?? Math.max(spreadPrice * 0.25, 0.25));
    const commissionPerLot = Math.max(0, input.preferences.commissionPerLot ?? 7);
    const riskAmountUsd = Number(((accountBalanceUsd * riskPercent) / 100).toFixed(2));
    // XAUUSD standard contract size: 1.00 lot = 100 oz -> $1 move = $100/lot; include slippage + commission per lot
    const perLotRiskUsd = stopDistance > 0.1 ? (stopDistance + slippagePrice) * 100 + commissionPerLot : 100;
    const rawLot = stopDistance > 0.1 ? riskAmountUsd / Math.max(1, perLotRiskUsd) : 0.01;
    const recommendedLotSize = Number(Math.max(0.01, Math.min(5.0, Math.floor(rawLot * 100) / 100)).toFixed(2));
    const actualRiskAmountUsd = Number((recommendedLotSize * perLotRiskUsd).toFixed(2));
    const actualRiskPercent = accountBalanceUsd > 0 ? Number(((actualRiskAmountUsd / accountBalanceUsd) * 100).toFixed(2)) : riskPercent;
    const spreadCostUsd = Number((recommendedLotSize * spreadPrice * 100).toFixed(2));
    const slippageUsd = Number((recommendedLotSize * slippagePrice * 100).toFixed(2));
    const commissionUsd = Number((recommendedLotSize * commissionPerLot).toFixed(2));
    const totalExecutionCostUsd = Number((spreadCostUsd + slippageUsd + commissionUsd).toFixed(2));
    const minLotExceededBudget = rawLot < 0.01 && actualRiskAmountUsd > riskAmountUsd * 1.15;
    if (minLotExceededBudget) {
      blockReasons.push(
        `Minimum lot size (0.01 lot) risks $${actualRiskAmountUsd.toFixed(2)} (${actualRiskPercent}%), exceeding budget $${riskAmountUsd.toFixed(2)} (${riskPercent}%) — rejecting excessive SL/account mismatch.`
      );
    }

    // Check recent closed signals for daily loss & consecutive losses (XAUUSD only)
    const allSignals = this.db.getSignals(200, 'XAUUSD');
    const dayStart = new Date(now);
    dayStart.setUTCHours(0, 0, 0, 0);
    const dayStartMs = dayStart.getTime();

    const todaysTrades = allSignals.filter(
      (s) =>
        s.createdAt >= dayStartMs &&
        (s.decision === 'BUY' || s.decision === 'SELL') &&
        s.status !== 'CANCELLED' &&
        s.status !== 'EXPIRED'
    );
    const dailyTradeCount = todaysTrades.length;

    const closedSignals = allSignals.filter(
      (s) =>
        (s.decision === 'BUY' || s.decision === 'SELL') &&
        (s.status === 'STOP LOSS HIT' ||
          s.status === 'TP1 HIT' ||
          s.status === 'TP2 HIT' ||
          s.status === 'TP3 HIT')
    );

    let consecutiveLosses = 0;
    for (const s of closedSignals) {
      if (s.status === 'STOP LOSS HIT') consecutiveLosses++;
      else break;
    }

    const todayClosed = closedSignals.filter((s) => s.updatedAt >= dayStartMs);
    const todayR = todayClosed.reduce((sum, s) => {
      if (s.status === 'STOP LOSS HIT') return sum - 1;
      if (s.status === 'TP3 HIT') return sum + (s.rr3 || 3);
      if (s.status === 'TP2 HIT') return sum + (s.rr2 || 2);
      return sum + (s.rr1 || 1.5);
    }, 0);
    const dailyLossPct = todayR < 0 ? Number((Math.abs(todayR) * riskPercent).toFixed(2)) : 0;

    // Weekly drawdown protection (7-day rolling window, default 3.0% max weekly drawdown)
    const weekAgoMs = now - 7 * 86400 * 1000;
    const weekClosed = closedSignals.filter((s) => s.updatedAt >= weekAgoMs);
    const weekR = weekClosed.reduce((sum, s) => {
      if (s.status === 'STOP LOSS HIT') return sum - 1;
      if (s.status === 'TP3 HIT') return sum + (s.rr3 || 3);
      if (s.status === 'TP2 HIT') return sum + (s.rr2 || 2);
      return sum + (s.rr1 || 1.5);
    }, 0);
    const weeklyLossPct = weekR < 0 ? Number((Math.abs(weekR) * riskPercent).toFixed(2)) : 0;

    // 1. Spread protection
    const spreadOk = input.tick.spreadPoints <= input.preferences.maxSpreadPoints;
    if (!spreadOk) {
      blockReasons.push(
        `Spread (${input.tick.spreadPoints} pts) exceeds max allowed (${input.preferences.maxSpreadPoints} pts).`
      );
    }

    // 2. Volatility protection
    const volatilityOk = input.volatility !== 'EXTREME';
    if (!volatilityOk) {
      blockReasons.push('EXTREME market volatility detected — standing aside for capital preservation.');
    }

    // 3. News protection
    const newsOk = input.newsRisk !== 'EXTREME';
    if (!newsOk) {
      blockReasons.push('EXTREME USD news event window active — trading restricted.');
    } else if (input.newsRisk === 'HIGH') {
      warnings.push('HIGH USD news risk within 2 hours — tighten risk management.');
    }

    // 4. Daily & Weekly drawdown + consecutive loss protection
    if (dailyLossPct >= maxDailyLossPct) {
      blockReasons.push(
        `Daily loss limit reached (${dailyLossPct}% >= ${maxDailyLossPct}%). Trading paused.`
      );
    }
    if (weeklyLossPct >= maxWeeklyLossPct) {
      blockReasons.push(
        `Weekly drawdown limit reached (${weeklyLossPct}% >= ${maxWeeklyLossPct}%). Trading paused for review.`
      );
    }
    let reviewLockRequired = false;
    if (consecutiveLosses >= maxConsecutiveLosses) {
      const latestSlTime = closedSignals[0]?.updatedAt ?? 0;
      const cooldownMs = 120 * 60 * 1000; // 120-minute capital preservation cooldown after consecutive losses
      const reviewAckAt = input.preferences.riskReviewAcknowledgedAt ?? 0;
      if (now - latestSlTime < cooldownMs) {
        reviewLockRequired = true;
        const minsLeft = Math.ceil((cooldownMs - (now - latestSlTime)) / 60000);
        blockReasons.push(
          `${consecutiveLosses} consecutive losses recorded — 120m capital preservation lock active (${minsLeft}m remaining) + post-loss review required.`
        );
      } else if (reviewAckAt < latestSlTime) {
        reviewLockRequired = true;
        blockReasons.push(
          `${consecutiveLosses} consecutive losses recorded — trading paused until risk review is acknowledged or a fresh session reset is confirmed.`
        );
      } else {
        warnings.push(
          `${consecutiveLosses} consecutive losses recorded (review acknowledged) — trade with strict A+ discipline.`
        );
      }
    }

    // Post-SL same-direction revenge-trade cooldown (45 minutes after a STOP LOSS HIT in same direction)
    const lastSameDirSl = closedSignals.find(
      (s) => s.decision === input.decision && s.status === 'STOP LOSS HIT'
    );
    if (lastSameDirSl) {
      const slCooldownMs = 45 * 60 * 1000;
      if (now - lastSameDirSl.updatedAt < slCooldownMs) {
        const minsLeft = Math.ceil((slCooldownMs - (now - lastSameDirSl.updatedAt)) / 60000);
        blockReasons.push(
          `Post-SL cooldown: ${input.decision} hit Stop Loss recently — wait ${minsLeft}m for fresh structure before re-entering.`
        );
      }
    }

    // Post-cancellation cooldown: prevent rapid re-issuing of LIMIT plans after Full-TP3-before-fill cancellation
    const recentSameDirCancel = allSignals.find(
      (s) =>
        s.decision === input.decision &&
        s.status === 'CANCELLED' &&
        (s.invalidationReason ?? '').includes('before pending entry filled')
    );
    if (recentSameDirCancel) {
      const cancelCooldownMs = 10 * 60 * 1000;
      if (now - recentSameDirCancel.updatedAt < cancelCooldownMs) {
        const minsLeft = Math.ceil((cancelCooldownMs - (now - recentSameDirCancel.updatedAt)) / 60000);
        blockReasons.push(
          `Pending ${input.decision} plan recently cancelled (Full TP3 reached before fill) — waiting ${minsLeft}m for fresh structure.`
        );
      }
    }
    if (dailyTradeCount >= maxDailyTrades) {
      blockReasons.push(
        `Ultra Precision daily limit reached (${dailyTradeCount}/${maxDailyTrades} signals today) — WAIT until next session.`
      );
    }

    // 5. Duplicate setup & cross-market simultaneous exposure protection
    const activeSameDir = allSignals.some(
      (s) =>
        s.decision === input.decision &&
        (s.status === 'CONFIRMED' || s.status === 'LIVE')
    );
    const duplicateProtected = !activeSameDir;
    if (activeSameDir) {
      blockReasons.push(`Active ${input.decision} setup already open — duplicate entry blocked.`);
    }

    const totalOpenPlatform = this.db
      .getActiveSignals()
      .filter(
        (s) =>
          (s.decision === 'BUY' || s.decision === 'SELL') &&
          (s.status === 'CONFIRMED' || s.status === 'LIVE') &&
          now - s.createdAt < 12 * 3600 * 1000
      ).length;
    if (totalOpenPlatform >= maxSimultaneousExposure) {
      blockReasons.push(
        `Maximum simultaneous platform exposure reached (${totalOpenPlatform}/${maxSimultaneousExposure} active pre-TP1 XAUUSD positions).`
      );
    }

    // 6. Late entry protection (strict for MARKET entries; generous for pending LIMIT pullback orders)
    const entryDist = Math.abs(input.livePrice - input.entryPrice);
    const maxEntryDist =
      input.entryType === 'LIMIT'
        ? Math.max(35.0, input.atr * 12.0)
        : input.atr * 1.8;
    const lateEntryBlocked =
      input.entryPrice > 0 && input.atr > 0 && entryDist > maxEntryDist;
    if (lateEntryBlocked) {
      blockReasons.push(
        input.entryType === 'LIMIT'
          ? `LIMIT entry too far from live price (${entryDist.toFixed(2)} > ${maxEntryDist.toFixed(2)}).`
          : `Late entry blocked: price moved ${entryDist.toFixed(2)} (> 1.8x ATR) from planned entry.`
      );
    }

    const approved = blockReasons.length === 0;

    return {
      approved,
      riskPercent,
      accountBalanceUsd,
      recommendedLotSize,
      riskAmountUsd,
      actualRiskAmountUsd,
      actualRiskPercent,
      minLotExceededBudget,
      spreadCostUsd,
      commissionUsd,
      slippageUsd,
      totalExecutionCostUsd,
      dailyLossPct,
      weeklyLossPct,
      consecutiveLosses,
      reviewLockRequired,
      dailyTradeCount,
      simultaneousExposureCount: totalOpenPlatform,
      spreadOk,
      volatilityOk,
      newsOk,
      duplicateProtected,
      lateEntryBlocked,
      warnings,
      blockReasons,
    };
  }
}
