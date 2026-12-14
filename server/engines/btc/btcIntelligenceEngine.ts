import type {
  BtcFeedStatus,
  BtcIntelligenceReport,
  BtcNewsItem,
  BtcRiskMetrics,
  Candle,
  IndicatorSnapshot,
  MarketDataValidationResult,
  MarketRegimeClass,
  NewsBlackoutAssessment,
  SignalDecision,
  SignalRecord,
  SmcIctReport,
  SymbolSpec,
  TickData,
  Timeframe,
  TimeframeAnalysis,
  TradeDecision,
  UserPreferences,
  ZodiceDecisionSummary,
} from '../../../shared/types.js';
import { ACTIVE_FIVE_TIMEFRAMES } from '../../../shared/types.js';
import { evaluateSmcIctConfluence } from '../smcIctGate.js';
import { evaluatePremiumDiscountGate } from '../ictPremiumDiscount.js';
import { computeThreeMetricQuality, scanTwelveSetupModels } from '../setupScanner.js';
import type { AppDatabase } from '../../db/database.js';
import { analyzeBtc4HMacro } from './h4MacroEngine.js';
import { analyzeBtc1HTrend } from './trendEngine.js';
import { analyzeBtc30MStructure } from './structureEngine.js';
import { analyzeBtc15MSetup } from './setupEngine.js';
import { analyzeBtc5MEntry } from './entryEngine.js';
import { analyzeBtc1MPrecision } from './m1PrecisionEngine.js';
import { evaluateBtcRisk } from './riskEngine.js';
import { EntryQualityValidator } from '../entryQualityValidator.js';
import { attachLocalizedExplanation } from '../../services/i18nService.js';
import { routeStrategies } from '../strategyRouter.js';
import { buildSixTfSyncMatrix } from '../timeframeModules.js';

export interface BtcEvaluationInput {
  feedStatus: BtcFeedStatus;
  tick: TickData | null;
  symbolSpec: SymbolSpec;
  candles: Record<Timeframe, Candle[]>;
  analyses: Record<Timeframe, TimeframeAnalysis | null>;
  indicators: Record<Timeframe, IndicatorSnapshot | null>;
  btcNews: BtcNewsItem[];
  preferences: UserPreferences;
  accountBalanceUsd?: number | null;
  marketValidation?: MarketDataValidationResult | null;
  newsBlackout?: NewsBlackoutAssessment | null;
  btcIntelligence?: BtcIntelligenceReport | null;
}

export interface BtcEvaluationResult {
  signal: SignalRecord;
  summary: ZodiceDecisionSummary;
  btcRisk: BtcRiskMetrics | null;
}

/**
 * Independent BTCUSDT Multi-Timeframe Intelligence Engine.
 * Orchestrates 1H Trend -> 30M Structure -> 15M Setup -> 5M Entry + Dynamic Risk.
 * Never mixes XAUUSD data/indicators, never uses stale/disconnected data, never trades on news alone.
 */
export class BtcIntelligenceEngine {
  constructor(private readonly db: AppDatabase) {}

  public evaluate(input: BtcEvaluationInput, now = Date.now()): BtcEvaluationResult {
    const { feedStatus, tick, candles, analyses, indicators, btcNews, preferences } = input;
    const h4Mod = analyzeBtc4HMacro(analyses.H4, indicators.H4, candles.H4 ?? []);
    const h1Mod = analyzeBtc1HTrend(analyses.H1, indicators.H1, candles.H1);
    const m30Mod = analyzeBtc30MStructure(analyses.M30, indicators.M30, h1Mod);
    const m15Mod = analyzeBtc15MSetup(analyses.M15, indicators.M15, candles.M15, h1Mod);
    const livePrice = tick?.last ?? tick?.bid ?? 0;
    const m5Mod = analyzeBtc5MEntry(analyses.M5, indicators.M5, candles.M5, livePrice, m15Mod);
    const m1Mod = analyzeBtc1MPrecision(
      analyses.M1,
      indicators.M1,
      candles.M1 ?? [],
      livePrice,
      tick?.spread ?? 2,
      m5Mod
    );
    const strategyRouterReport = routeStrategies({
      market: 'BTCUSDT',
      dataQuality: feedStatus.feedStatus,
      newsRisk: 'LOW',
      analyses,
      indicators,
      livePrice,
    });

    const timeframeModules = {
      H4: h4Mod.moduleOutput,
      H1: h1Mod.moduleOutput,
      M30: m30Mod.moduleOutput,
      M15: m15Mod.moduleOutput,
      M5: m5Mod.moduleOutput,
      M1: m1Mod.moduleOutput,
    };

    const syncMatrix = buildSixTfSyncMatrix({
      modules: timeframeModules,
      routerReport: strategyRouterReport,
    });

    const timeframeStates: ZodiceDecisionSummary['timeframeStates'] = {
      H4: {
        role: 'BTC 4H Macro Trend',
        trend: analyses.H4?.trend ?? 'UNKNOWN',
        bias: h4Mod.bias,
        timeframeState: h4Mod.moduleOutput.timeframeState,
        summary: analyses.H4?.summary ?? 'Waiting for BTC 4H macro context',
      },
      H1: {
        role: 'BTC 1H Primary Direction',
        trend: analyses.H1?.trend ?? 'UNKNOWN',
        bias: h1Mod.bias,
        timeframeState: h1Mod.moduleOutput.timeframeState,
        summary: analyses.H1?.summary ?? 'Waiting for BTC 1H data',
      },
      M30: {
        role: 'BTC 30M Structure Confirmation',
        trend: analyses.M30?.trend ?? 'UNKNOWN',
        bias: m30Mod.bias,
        timeframeState: m30Mod.moduleOutput.timeframeState,
        summary: analyses.M30?.summary ?? 'Waiting for BTC 30M data',
      },
      M15: {
        role: 'BTC 15M Setup Detection',
        trend: analyses.M15?.trend ?? 'UNKNOWN',
        bias: m15Mod.bias,
        timeframeState: m15Mod.moduleOutput.timeframeState,
        summary: analyses.M15?.summary ?? 'Waiting for BTC 15M data',
      },
      M5: {
        role: 'BTC 5M Entry Confirmation',
        trend: analyses.M5?.trend ?? 'UNKNOWN',
        bias: m5Mod.bias,
        timeframeState: m5Mod.moduleOutput.timeframeState,
        summary: analyses.M5?.summary ?? 'Waiting for BTC 5M data',
      },
      M1: {
        role: 'BTC 1M Precision Entry',
        trend: analyses.M1?.trend ?? 'UNKNOWN',
        bias: m1Mod.bias,
        timeframeState: m1Mod.moduleOutput.timeframeState,
        summary: analyses.M1?.summary ?? 'Waiting for BTC 1M (1-minute) data',
      },
    };

    const missingConfirmations: string[] = [];
    const conflictingFactors: string[] = [];
    const rejectionReasons: string[] = [];
    const riskWarnings: string[] = [];

    // 1. Strict Live Data & Staleness Gate
    if (!tick || feedStatus.feedStatus !== 'LIVE' || feedStatus.isStale) {
      const reason =
        feedStatus.feedStatus === 'DISCONNECTED'
          ? 'DATA DISCONNECTED — BTCUSDT exchange feed is offline.'
          : `STALE DATA — BTCUSDT feed is ${feedStatus.feedStatus} (${feedStatus.dataAgeMs ?? 'N/A'}ms old).`;
      rejectionReasons.push(reason);
      return this.buildWaitResult({
        input,
        timeframeModules,
        timeframeStates,
        rejectionReasons,
        missingConfirmations: ['Verified LIVE BTCUSDT feed'],
        conflictingFactors: [reason],
        riskWarnings,
        btcRisk: null,
        explanation: `WAIT: ${reason}`,
        now,
      });
    }

    if (input.marketValidation?.conflictDetected) {
      rejectionReasons.push(input.marketValidation.reason);
      conflictingFactors.push(input.marketValidation.reason);
      return this.buildWaitResult({
        input,
        timeframeModules,
        timeframeStates,
        syncMatrix,
        strategyRouterReport,
        rejectionReasons,
        missingConfirmations: ['Cross-exchange BTCUSDT price alignment within tolerance'],
        conflictingFactors,
        riskWarnings,
        btcRisk: null,
        explanation: input.marketValidation.reason,
        now,
      });
    }

    if (input.newsBlackout?.blackoutActive) {
      const reason = input.newsBlackout.reason || 'High-impact macro event blackout active for BTCUSDT.';
      rejectionReasons.push(reason);
      riskWarnings.push(reason);
      return this.buildWaitResult({
        input,
        timeframeModules,
        timeframeStates,
        syncMatrix,
        strategyRouterReport,
        rejectionReasons,
        missingConfirmations: ['Post-event liquidity stabilization'],
        conflictingFactors,
        riskWarnings,
        btcRisk: null,
        explanation: `WAIT: ${reason}`,
        now,
      });
    }

    // Collect module blockers across all 4 active timeframes (1H, 15M, 5M, 1M)
    for (const mod of [
      h1Mod.moduleOutput,
      m15Mod.moduleOutput,
      m5Mod.moduleOutput,
      m1Mod.moduleOutput,
    ]) {
      for (const b of mod.blockers ?? []) {
        if (b.toLowerCase().includes('conflict')) conflictingFactors.push(b);
        else missingConfirmations.push(b);
      }
    }

    const highNews = btcNews.filter((n) => n.impact === 'HIGH').slice(0, 3);
    const newsSummary =
      highNews.length > 0
        ? `BTC News: ${highNews[0].title} (${highNews[0].sentiment})`
        : 'Normal crypto news flow';

    // 2. Allow 15M or 5M Entry when SMC/ICT (OB + BOS/CHoCH + FVG/iFVG) aligns without opposing 15M/5M conflict
    const entry15Or5Buy =
      ((m15Mod.bias === 'BUY' && m5Mod.bias !== 'SELL') ||
        (m5Mod.bias === 'BUY' && m15Mod.bias !== 'SELL')) &&
      (h1Mod.bias !== 'SELL' || (m15Mod.bias === 'BUY' && m5Mod.bias === 'BUY'));
    const entry15Or5Sell =
      ((m15Mod.bias === 'SELL' && m5Mod.bias !== 'BUY') ||
        (m5Mod.bias === 'SELL' && m15Mod.bias !== 'BUY')) &&
      (h1Mod.bias !== 'BUY' || (m15Mod.bias === 'SELL' && m5Mod.bias === 'SELL'));

    const candidateDir = entry15Or5Buy ? 'BUY' : entry15Or5Sell ? 'SELL' : 'WAIT';
    const h4Opposes =
      analyses.H4 &&
      ((candidateDir === 'BUY' && h4Mod.bias === 'SELL') ||
        (candidateDir === 'SELL' && h4Mod.bias === 'BUY'));

    if (!entry15Or5Buy && !entry15Or5Sell) {
      const reason = `4-TF BTC alignment incomplete (1H:${h1Mod.bias}, 15M:${m15Mod.bias}, 5M:${m5Mod.bias}, 1M:${m1Mod.bias}).`;
      rejectionReasons.push(reason);
      return this.buildWaitResult({
        input,
        timeframeModules,
        timeframeStates,
        syncMatrix,
        strategyRouterReport,
        rejectionReasons,
        missingConfirmations,
        conflictingFactors,
        riskWarnings,
        btcRisk: null,
        newsConditions: newsSummary,
        explanation: `WAIT: ${reason}`,
        now,
      });
    }

    if (h4Opposes) {
      riskWarnings.push(`Advisory: 4H BTC context is ${h4Mod.label} while 1H–1M align ${candidateDir}.`);
    }

    // Mandatory SMC + ICT Confluence Gate (OB + CHoCH + FVG required before BUY/SELL)
    const smcIctReport = evaluateSmcIctConfluence(candidateDir, analyses);
    if (!smcIctReport.passed) {
      missingConfirmations.push(...smcIctReport.missing);
      rejectionReasons.push(smcIctReport.summaryEn);
      return this.buildWaitResult({
        input,
        timeframeModules,
        timeframeStates,
        syncMatrix,
        strategyRouterReport,
        smcIctReport,
        rejectionReasons,
        missingConfirmations: smcIctReport.missing,
        conflictingFactors,
        riskWarnings,
        btcRisk: null,
        newsConditions: newsSummary,
        explanation: smcIctReport.summaryEn,
        now,
      });
    }
    if (m1Mod.executionRisk === 'HIGH') {
      riskWarnings.push('1M BTC execution risk HIGH — monitor slippage closely.');
    }

    const decision: SignalDecision = entry15Or5Buy ? 'BUY' : 'SELL';
    const isBuy = decision === 'BUY';
    const entryPrice = isBuy ? tick.ask : tick.bid;
    const m15AtrBtc = indicators.M15?.atr ?? Math.max(entryPrice * 0.004, 150);
    const m15AdxBtc = indicators.M15?.adx?.adx ?? indicators.H1?.adx?.adx ?? 20;
    const m5LatestBreak = analyses.M5?.structureBreaks[analyses.M5.structureBreaks.length - 1];
    const m5OpposingChoch =
      m5LatestBreak?.type === 'CHoCH' &&
      ((isBuy && m5LatestBreak.direction === 'BEARISH') || (!isBuy && m5LatestBreak.direction === 'BULLISH'));
    if (m5OpposingChoch) {
      const reason = `5M BTCUSDT printed opposing ${m5LatestBreak?.direction} CHoCH — entry invalidated.`;
      conflictingFactors.push(reason);
      rejectionReasons.push(reason);
      return this.buildWaitResult({
        input,
        timeframeModules,
        timeframeStates,
        syncMatrix,
        strategyRouterReport,
        rejectionReasons,
        missingConfirmations: [`Fresh 5M ${decision} shift`],
        conflictingFactors,
        riskWarnings,
        btcRisk: null,
        newsConditions: newsSummary,
        explanation: `WAIT: ${reason}`,
        now,
      });
    }

    // Strict ICT Premium / Discount & 50% Equilibrium Gate (BUY Discount ONLY, SELL Premium ONLY, WAIT near EQ)
    const pdGate = evaluatePremiumDiscountGate({
      decision,
      entryPrice,
      analyses,
    });
    if (!pdGate.passed) {
      const reason = pdGate.reason ?? `BTCUSDT ${decision} rejected by Premium/Discount rule (${pdGate.zone}).`;
      conflictingFactors.push(reason);
      rejectionReasons.push(reason);
      return this.buildWaitResult({
        input,
        timeframeModules,
        timeframeStates,
        syncMatrix,
        strategyRouterReport,
        smcIctReport,
        rejectionReasons,
        missingConfirmations: [isBuy ? 'Discount pullback below 50% EQ' : 'Premium rally above 50% EQ'],
        conflictingFactors,
        riskWarnings,
        btcRisk: null,
        newsConditions: newsSummary,
        explanation: `WAIT: ${reason}`,
        now,
      });
    }

    // 3. Duplicate active signal check (BTCUSDT only)
    const activeBtc = this.db
      .getActiveSignals('BTCUSDT')
      .find((s) => s.decision === decision && (s.status === 'CONFIRMED' || s.status === 'LIVE'));
    if (activeBtc) {
      rejectionReasons.push(`Active BTCUSDT ${decision} setup already open — duplicate entry blocked.`);
      return this.buildWaitResult({
        input,
        timeframeModules,
        timeframeStates,
        syncMatrix,
        strategyRouterReport,
        rejectionReasons,
        missingConfirmations: ['Existing active setup resolution'],
        conflictingFactors,
        riskWarnings,
        btcRisk: null,
        newsConditions: newsSummary,
        explanation: `WAIT: Active BTCUSDT ${decision} setup already open.`,
        now,
      });
    }

    // 4. Dynamic BTC Risk Management & Structural SL/TP
    const btcRisk = evaluateBtcRisk({
      isBuy,
      entryPrice,
      spread: tick.spread,
      invalidationPrice: m15Mod.invalidationPrice,
      analyses,
      indicators,
      trendStrength: h1Mod.trendStrength,
      riskPercent: preferences.defaultRiskPercent ?? 0.5,
      accountBalanceUsd: input.accountBalanceUsd ?? null,
      minRiskReward: preferences.minRiskReward,
    });
    riskWarnings.push(...btcRisk.warnings);

    if (!btcRisk.approved) {
      rejectionReasons.push(...btcRisk.blockReasons);
      return this.buildWaitResult({
        input,
        timeframeModules,
        timeframeStates,
        syncMatrix,
        strategyRouterReport,
        rejectionReasons,
        missingConfirmations: ['Risk & R:R validation'],
        conflictingFactors,
        riskWarnings,
        btcRisk,
        newsConditions: newsSummary,
        explanation: `WAIT: ${btcRisk.blockReasons.join(' ')}`,
        now,
      });
    }

    // 5. Evidence Score (strength of evidence, NOT win probability)
    let rawEvidence = Math.round(
      ((h1Mod.moduleOutput.confidence ?? 60) +
        (m30Mod.moduleOutput.confidence ?? 60) +
        (m15Mod.moduleOutput.confidence ?? 60) +
        (m5Mod.moduleOutput.confidence ?? 60)) /
        4
    );
    if (m1Mod.bias === decision) rawEvidence += 2;
    const evidenceScore = Math.max(40, Math.min(98, rawEvidence));

    if (evidenceScore < 72) {
      const reason = `BTCUSDT Confidence (${evidenceScore}/100) below minimum 72% threshold — WAIT.`;
      rejectionReasons.push(reason);
      return this.buildWaitResult({
        input,
        timeframeModules,
        timeframeStates,
        syncMatrix,
        strategyRouterReport,
        smcIctReport,
        rejectionReasons,
        missingConfirmations: ['Confidence >= 72% on 15M/5M SMC+ICT setup'],
        conflictingFactors,
        riskWarnings,
        btcRisk,
        newsConditions: newsSummary,
        explanation: `WAIT: ${reason}`,
        now,
      });
    }

    const supportingTimeframes: Timeframe[] = ACTIVE_FIVE_TIMEFRAMES.filter(
      (tf) => timeframeModules[tf]?.direction === decision
    );
    const alignmentScorePct = Math.round((supportingTimeframes.length / ACTIVE_FIVE_TIMEFRAMES.length) * 100);

    const isStrong =
      evidenceScore >= 82 && h1Mod.trendStrength === 'STRONG' && m15Mod.setupQuality === 'HIGH';
    const tradeDecision: TradeDecision = isBuy
      ? isStrong
        ? 'STRONG BUY'
        : 'BUY'
      : isStrong
        ? 'STRONG SELL'
        : 'SELL';

    const regimeClass: MarketRegimeClass = isBuy ? 'STRONG BULLISH TREND' : 'STRONG BEARISH TREND';
    const qualityGrade =
      evidenceScore >= 85
        ? 'EXCEPTIONAL'
        : evidenceScore >= 75
          ? 'VERY HIGH QUALITY'
          : evidenceScore >= 65
            ? 'HIGH QUALITY'
            : 'GOOD';

    const btcValidator = new EntryQualityValidator();
    const entryGatesReport = btcValidator.validate({
      tvStatus: feedStatus,
      tick,
      h1Dir: h1Mod.bias,
      h4Dir: h4Mod.bias,
      m30SupportsH1: m30Mod.bias === decision,
      m15HasValidSetup: m15Mod.setupQuality !== 'WEAK',
      m5HasEntryTrigger: m5Mod.bias === decision,
      m1HasPrecisionTrigger: m1Mod.bias === decision,
      m1ExecutionRisk: m1Mod.executionRisk,
      regimeOk: m15AdxBtc >= 14 || Boolean(analyses.M15?.displacementDetected),
      regimeLabel: strategyRouterReport.regime,
      premiumDiscountOk: pdGate.passed,
      momentumOk: !m5OpposingChoch,
      stopLoss: btcRisk.stopLoss,
      tpValid: btcRisk.tpMethod !== undefined,
      rr1: btcRisk.riskReward1,
      netRr1: btcRisk.netRiskReward1 ?? btcRisk.riskReward1,
      minRiskReward: preferences.minRiskReward,
      spreadValid: btcRisk.blockReasons.every((r) => !r.toLowerCase().includes('spread')),
      newsRisk: highNews.length > 0 ? 'MEDIUM' : 'LOW',
    });

    if (!entryGatesReport.allPassed) {
      const failedGates = entryGatesReport.gates.filter((g) => !g.passed).map((g) => `Gate ${g.gate}: ${g.name}`);
      rejectionReasons.push(...failedGates);
      return this.buildWaitResult({
        input,
        timeframeModules,
        timeframeStates,
        syncMatrix,
        strategyRouterReport,
        rejectionReasons,
        missingConfirmations: failedGates,
        conflictingFactors,
        riskWarnings,
        btcRisk,
        newsConditions: newsSummary,
        explanation: `WAIT (BTC Gate Failed): ${failedGates.join(', ')}.`,
        now,
      });
    }

    const explanation = `ZODICE BTCUSDT ${tradeDecision} @ $${entryPrice.toFixed(2)} | Source: ${feedStatus.sourceName} | SL $${btcRisk.stopLoss.toFixed(2)} | TP1 $${btcRisk.tp1.toFixed(2)} (${btcRisk.riskReward1}R / Net ${btcRisk.netRiskReward1 ?? btcRisk.riskReward1}R) | TP2 $${btcRisk.tp2.toFixed(2)} (${btcRisk.riskReward2}R) | TP3 $${btcRisk.tp3.toFixed(2)} (${btcRisk.riskReward3}R) · Evidence ${evidenceScore}/100.`;

    const signal: SignalRecord = {
      id: `btc_${now}_${Math.random().toString(36).slice(2, 7)}`,
      symbol: 'BTCUSDT',
      decision,
      status: 'CONFIRMED',
      livePrice: entryPrice,
      createdAt: now,
      updatedAt: now,
      expiresAt: now + (preferences.signalExpirationMinutes || 120) * 60 * 1000,
      entryType: m5Mod.entryType,
      entryZoneLow: m5Mod.entryZoneLow,
      entryZoneHigh: m5Mod.entryZoneHigh,
      entryPrice,
      stopLoss: btcRisk.stopLoss,
      tp1: btcRisk.tp1,
      tp2: btcRisk.tp2,
      tp3: btcRisk.tp3,
      riskUnits: btcRisk.stopDistanceUsd,
      reward1Units: Number(Math.abs(btcRisk.tp1 - entryPrice).toFixed(2)),
      reward2Units: Number(Math.abs(btcRisk.tp2 - entryPrice).toFixed(2)),
      reward3Units: Number(Math.abs(btcRisk.tp3 - entryPrice).toFixed(2)),
      rr1: btcRisk.riskReward1,
      netRr1: btcRisk.netRiskReward1,
      executionCostUnits: btcRisk.executionCostUsd,
      slMethod: btcRisk.slMethod,
      tpMethod: btcRisk.tpMethod,
      marketValidation: input.marketValidation ?? null,
      newsBlackoutActive: Boolean(input.newsBlackout?.blackoutActive),
      btcIntelligence: input.btcIntelligence ?? null,
      entryGatesReport,
      rr2: btcRisk.riskReward2,
      rr3: btcRisk.riskReward3,
      invalidationLevel: btcRisk.stopLoss,
      invalidationReason: null,
      confidenceScore: evidenceScore,
      evidenceScore,
      confidenceBreakdown: {
        timeframeAgreement: 25,
        structureQuality: 20,
        trendStrength: h1Mod.trendStrength === 'STRONG' ? 15 : 10,
        entryConfirmation: Math.min(20, m5Mod.confirmations.length * 5),
        liquidityConditions: m30Mod.sweepDetected ? 10 : 6,
        volatility: 5,
        riskReward: btcRisk.riskReward1 >= 2 ? 10 : 7,
        dataQuality: 5,
        total: evidenceScore,
        qualityGrade,
      },
      fourTfConfirmation: {
        H4: h4Mod.bias,
        H1: h1Mod.bias,
        M30: m30Mod.bias,
        M15: m15Mod.bias,
        M5: m5Mod.bias,
        M1: m1Mod.bias,
      },
      sixTfConfirmation: {
        H4: h4Mod.bias,
        H1: h1Mod.bias,
        M30: m30Mod.bias,
        M15: m15Mod.bias,
        M5: m5Mod.bias,
        M1: m1Mod.bias,
      },
      supportingTimeframes,
      entryQualityPassed: true,
      rejectionReasons: [],
      missingConfirmations: [],
      conflictingFactors: [],
      dataQuality: feedStatus.feedStatus,
      riskWarnings,
      h4Summary: timeframeStates.H4.summary,
      h1Summary: timeframeStates.H1.summary,
      m30Summary: timeframeStates.M30.summary,
      m15Summary: timeframeStates.M15.summary,
      m5Summary: timeframeStates.M5.summary,
      m1Summary: timeframeStates.M1.summary,
      newsConditions: newsSummary,
      macroBias: 'NEUTRAL',
      spreadAtCreation: tick.spread,
      spreadValid: true,
      explanation,
      tradeDecision,
      marketRegimeClass: regimeClass,
      qualityGrade,
      alignmentStatus: `${supportingTimeframes.length}/4 TF BTC SYNCHRONIZED`,
      slJustification: `SL @ $${btcRisk.stopLoss.toFixed(2)} ($${btcRisk.stopDistanceUsd.toFixed(2)} / ${btcRisk.stopDistancePct}%) based on 15M structural invalidation & $${btcRisk.atrDistance.toFixed(2)} ATR.`,
      tpJustification: `TP1 $${btcRisk.tp1.toFixed(2)} (${btcRisk.riskReward1}R), TP2 $${btcRisk.tp2.toFixed(2)} (${btcRisk.riskReward2}R), TP3 $${btcRisk.tp3.toFixed(2)} (${btcRisk.riskReward3}R) from nearby BTC liquidity/structure.`,
      whyThisTrade: `BTCUSDT 4-TF SMC/ICT synchronized ${tradeDecision} (1H:${h1Mod.label}, 15M:${m15Mod.setupQuality}, 5M:${m5Mod.confirmations.length} conf, 1M:${m1Mod.bias}).`,
      whyThisEntry: `${m5Mod.entryType} @ $${entryPrice.toFixed(2)} confirmed by ${m5Mod.confirmations.join(', ')}.`,
      finalDecision: 'TRADE',
      v2EvidenceBreakdown: {
        trendAlignment: Math.min(20, Math.round((h1Mod.moduleOutput.confidence ?? 60) * 0.2)),
        marketStructure: Math.min(20, Math.round((m30Mod.moduleOutput.confidence ?? 60) * 0.2)),
        liquidityConfirmation: m30Mod.sweepDetected ? 14 : 10,
        entryConfirmation: Math.min(15, m5Mod.confirmations.length * 4 + 3),
        momentum: m15Mod.volumeConfirmed ? 9 : 7,
        riskReward: btcRisk.riskReward1 >= 2 ? 10 : 8,
        newsAndVolatility: 9,
        total: evidenceScore,
      },
      selectedStrategies: strategyRouterReport.selectedStrategies.map((s) => s.strategyId),
      strategyRouterReport,
      syncMatrix,
      smcIctReport,
      premiumDiscountZone: pdGate.zone,
      dealingRange: pdGate.rangeHigh !== null && pdGate.rangeLow !== null && pdGate.equilibrium !== null
        ? { high: pdGate.rangeHigh, low: pdGate.rangeLow, equilibrium: pdGate.equilibrium, rangePct: pdGate.rangePct }
        : null,
      bestAvailableSetup: `BTC ${m15Mod.setupQuality} (${m15Mod.bias})`,
      nextRequiredConfirmation: m1Mod.bias === decision ? 'All 5 BTC timeframes (1H–1M) synchronized' : 'Monitor 1M precision trigger',
    };

    const btcHistory = this.db.getSignals(200, 'BTCUSDT');
    const setupScanner = scanTwelveSetupModels({
      symbol: 'BTCUSDT',
      profile: preferences.activityProfile ?? 'HIGH_ACTIVITY',
      livePrice: tick.last ?? tick.bid,
      analyses,
      historicalSignals: btcHistory,
      newsRisk: highNews.length > 0 ? 'MEDIUM' : 'LOW',
      now,
    });
    const threeMetricQuality = computeThreeMetricQuality({
      confluenceScore: evidenceScore,
      historicalSignals: btcHistory,
      spreadValid: true,
      netRr1: btcRisk.netRiskReward1 ?? btcRisk.riskReward1,
      pdZone: pdGate.zone,
      decision,
    });

    const summary: ZodiceDecisionSummary = {
      timestamp: now,
      decision,
      tradeDecision,
      marketRegime: 'FULL_ALIGNMENT',
      marketRegimeClass: regimeClass,
      alignmentStatus: `${supportingTimeframes.length}/5 TF BTC SYNCHRONIZED`,
      alignmentScorePct,
      qualityGrade,
      timeframeStates,
      timeframeModules,
      syncMatrix,
      bestAvailableSetup: signal.bestAvailableSetup,
      nextRequiredConfirmation: signal.nextRequiredConfirmation,
      entryQualityPassed: true,
      rejectionReasons: [],
      confidenceBreakdown: signal.confidenceBreakdown!,
      newsRisk: 'LOW',
      dataFeedStatus: feedStatus.feedStatus,
      explanation,
      strategyRouterReport,
      smcIctReport,
      premiumDiscountZone: pdGate.zone,
      dealingRange: pdGate.rangeHigh !== null && pdGate.rangeLow !== null && pdGate.equilibrium !== null
        ? { high: pdGate.rangeHigh, low: pdGate.rangeLow, equilibrium: pdGate.equilibrium, rangePct: pdGate.rangePct }
        : null,
      setupScanner,
      threeMetricQuality,
    };

    return { signal: attachLocalizedExplanation(signal, preferences.language), summary, btcRisk };
  }

  public updateActiveSignals(tick: TickData, now = Date.now()): SignalRecord[] {
    const active = this.db.getActiveSignals('BTCUSDT');
    const updated: SignalRecord[] = [];

    for (const sig of active) {
      if (sig.decision !== 'BUY' && sig.decision !== 'SELL') continue;
      const isBuy = sig.decision === 'BUY';
      const price = isBuy ? tick.bid : tick.ask;

      if (sig.status === 'CONFIRMED' && now >= sig.expiresAt) {
        this.db.updateSignalStatus(sig.id, 'EXPIRED', 'Pending BTC entry expired before fill.');
        updated.push({ ...sig, status: 'EXPIRED', invalidationReason: 'Pending BTC entry expired before fill.' });
        continue;
      }

      if (sig.status === 'CONFIRMED') {
        if ((isBuy && price >= sig.tp1) || (!isBuy && price <= sig.tp1)) {
          const reason = 'TP1 reached before pending BTC entry filled; plan cancelled.';
          this.db.updateSignalStatus(sig.id, 'CANCELLED', reason);
          updated.push({ ...sig, status: 'CANCELLED', invalidationReason: reason });
          continue;
        }
        if (sig.entryType === 'MARKET' || (price >= sig.entryZoneLow && price <= sig.entryZoneHigh)) {
          this.db.updateSignalStatus(sig.id, 'LIVE');
          updated.push({ ...sig, status: 'LIVE' });
        }
        continue;
      }

      if (isBuy) {
        if (price <= sig.stopLoss) {
          this.db.updateSignalStatus(sig.id, 'STOP LOSS HIT', 'BTC price hit Stop Loss.');
          updated.push({ ...sig, status: 'STOP LOSS HIT' });
        } else if (sig.tp3 > 0 && price >= sig.tp3 && sig.status !== 'TP3 HIT') {
          this.db.updateSignalStatus(sig.id, 'TP3 HIT');
          updated.push({ ...sig, status: 'TP3 HIT' });
        } else if (price >= sig.tp2 && sig.status !== 'TP2 HIT' && sig.status !== 'TP3 HIT') {
          this.db.updateSignalStatus(sig.id, 'TP2 HIT');
          updated.push({ ...sig, status: 'TP2 HIT' });
        } else if (price >= sig.tp1 && sig.status === 'LIVE') {
          this.db.updateSignalStatus(sig.id, 'TP1 HIT');
          updated.push({ ...sig, status: 'TP1 HIT' });
        }
      } else {
        if (price >= sig.stopLoss) {
          this.db.updateSignalStatus(sig.id, 'STOP LOSS HIT', 'BTC price hit Stop Loss.');
          updated.push({ ...sig, status: 'STOP LOSS HIT' });
        } else if (sig.tp3 > 0 && price <= sig.tp3 && sig.status !== 'TP3 HIT') {
          this.db.updateSignalStatus(sig.id, 'TP3 HIT');
          updated.push({ ...sig, status: 'TP3 HIT' });
        } else if (price <= sig.tp2 && sig.status !== 'TP2 HIT' && sig.status !== 'TP3 HIT') {
          this.db.updateSignalStatus(sig.id, 'TP2 HIT');
          updated.push({ ...sig, status: 'TP2 HIT' });
        } else if (price <= sig.tp1 && sig.status === 'LIVE') {
          this.db.updateSignalStatus(sig.id, 'TP1 HIT');
          updated.push({ ...sig, status: 'TP1 HIT' });
        }
      }
    }

    return updated;
  }

  private buildWaitResult(params: {
    input: BtcEvaluationInput;
    timeframeModules: ZodiceDecisionSummary['timeframeModules'];
    timeframeStates: ZodiceDecisionSummary['timeframeStates'];
    syncMatrix?: ReturnType<typeof buildSixTfSyncMatrix>;
    strategyRouterReport?: ReturnType<typeof routeStrategies>;
    smcIctReport?: SmcIctReport;
    rejectionReasons: string[];
    missingConfirmations: string[];
    conflictingFactors: string[];
    riskWarnings: string[];
    btcRisk: BtcRiskMetrics | null;
    newsConditions?: string;
    explanation: string;
    now: number;
  }): BtcEvaluationResult {
    const { input, timeframeModules, timeframeStates, rejectionReasons, missingConfirmations, conflictingFactors, riskWarnings, explanation, now } = params;
    const livePrice = input.tick?.last ?? input.tick?.bid ?? 0;
    const syncMatrix =
      params.syncMatrix ??
      (timeframeModules
        ? buildSixTfSyncMatrix({ modules: timeframeModules, routerReport: params.strategyRouterReport })
        : []);
    const alignCount = syncMatrix.filter((r) => r.confirmationStatus === 'CONFIRMED').length;
    const alignmentScorePct = Math.round((alignCount / ACTIVE_FIVE_TIMEFRAMES.length) * 100);
    const smcIctReport =
      params.smcIctReport ??
      evaluateSmcIctConfluence(
        timeframeStates.H1.bias !== 'WAIT'
          ? timeframeStates.H1.bias
          : timeframeStates.M15.bias !== 'WAIT'
            ? timeframeStates.M15.bias
            : 'WAIT',
        input.analyses
      );
    const bestAvailableSetup = `15M: ${timeframeStates.M15.bias} (1H: ${timeframeStates.H1.bias})`;
    const nextRequiredConfirmation =
      !smcIctReport.passed && smcIctReport.missing.length > 0
        ? `Awaiting SMC/ICT: ${smcIctReport.missing.join(' + ')}`
        : missingConfirmations[0] || 'Awaiting 5-TF (1H–1M) BTC SMC+ICT alignment';
    const currentWaitReason = rejectionReasons[0] || explanation;

    const signal: SignalRecord = {
      id: `btc_wait_${now}_${Math.random().toString(36).slice(2, 6)}`,
      symbol: 'BTCUSDT',
      decision: 'WAIT',
      status: 'WATCHING',
      livePrice,
      createdAt: now,
      updatedAt: now,
      expiresAt: now + 3600 * 1000,
      entryType: 'MARKET',
      entryZoneLow: 0,
      entryZoneHigh: 0,
      entryPrice: 0,
      stopLoss: 0,
      tp1: 0,
      tp2: 0,
      tp3: 0,
      riskUnits: 0,
      reward1Units: 0,
      reward2Units: 0,
      reward3Units: 0,
      rr1: 0,
      rr2: 0,
      rr3: 0,
      invalidationLevel: 0,
      invalidationReason: rejectionReasons[0] ?? null,
      confidenceScore: 35,
      evidenceScore: 35,
      fourTfConfirmation: {
        H4: timeframeStates.H4.bias,
        H1: timeframeStates.H1.bias,
        M30: timeframeStates.M30.bias,
        M15: timeframeStates.M15.bias,
        M5: timeframeStates.M5.bias,
        M1: timeframeStates.M1.bias,
      },
      sixTfConfirmation: {
        H4: timeframeStates.H4.bias,
        H1: timeframeStates.H1.bias,
        M30: timeframeStates.M30.bias,
        M15: timeframeStates.M15.bias,
        M5: timeframeStates.M5.bias,
        M1: timeframeStates.M1.bias,
      },
      entryQualityPassed: false,
      rejectionReasons,
      missingConfirmations,
      conflictingFactors,
      dataQuality: input.feedStatus.feedStatus,
      riskWarnings,
      h4Summary: timeframeStates.H4.summary,
      h1Summary: timeframeStates.H1.summary,
      m30Summary: timeframeStates.M30.summary,
      m15Summary: timeframeStates.M15.summary,
      m5Summary: timeframeStates.M5.summary,
      m1Summary: timeframeStates.M1.summary,
      newsConditions: params.newsConditions ?? 'Monitoring BTC news',
      macroBias: 'NEUTRAL',
      spreadAtCreation: input.tick?.spread ?? 0,
      spreadValid: true,
      explanation,
      tradeDecision: 'WAIT',
      marketRegimeClass: 'UNCERTAIN MARKET',
      qualityGrade: 'NO TRADE',
      alignmentStatus: conflictingFactors.length > 0 ? 'CONFLICTING' : 'WAITING CONFIRMATION',
      syncMatrix,
      bestAvailableSetup,
      nextRequiredConfirmation,
      currentWaitReason,
      strategyRouterReport: params.strategyRouterReport,
      smcIctReport,
    };

    const waitHistory = this.db.getSignals(200, 'BTCUSDT');
    const waitPd = evaluatePremiumDiscountGate({
      decision: 'WAIT',
      entryPrice: livePrice,
      analyses: input.analyses,
    });
    const waitScanner = scanTwelveSetupModels({
      symbol: 'BTCUSDT',
      profile: input.preferences.activityProfile ?? 'HIGH_ACTIVITY',
      livePrice,
      analyses: input.analyses,
      historicalSignals: waitHistory,
      newsRisk: 'LOW',
      now,
    });
    const waitThreeMetric = computeThreeMetricQuality({
      confluenceScore: 35,
      historicalSignals: waitHistory,
      spreadValid: true,
      netRr1: 0,
      pdZone: waitPd.zone,
      decision: 'WAIT',
    });

    const summary: ZodiceDecisionSummary = {
      timestamp: now,
      decision: 'WAIT',
      tradeDecision: 'WAIT',
      marketRegime: conflictingFactors.length > 0 ? 'CONFLICTING' : 'WEAK_OR_UNSAFE',
      marketRegimeClass: 'UNCERTAIN MARKET',
      alignmentStatus: signal.alignmentStatus,
      alignmentScorePct,
      qualityGrade: 'NO TRADE',
      timeframeStates,
      timeframeModules,
      syncMatrix,
      bestAvailableSetup,
      nextRequiredConfirmation,
      currentWaitReason,
      entryQualityPassed: false,
      rejectionReasons,
      confidenceBreakdown: {
        timeframeAgreement: 0,
        structureQuality: 0,
        trendStrength: 0,
        entryConfirmation: 0,
        liquidityConditions: 0,
        volatility: 0,
        riskReward: 0,
        dataQuality: input.feedStatus.feedStatus === 'LIVE' ? 5 : 0,
        total: 35,
        qualityGrade: 'NO TRADE',
      },
      newsRisk: 'LOW',
      dataFeedStatus: input.feedStatus.feedStatus,
      explanation,
      strategyRouterReport: params.strategyRouterReport,
      smcIctReport,
      premiumDiscountZone: waitPd.zone,
      dealingRange: waitPd.rangeHigh !== null && waitPd.rangeLow !== null && waitPd.equilibrium !== null
        ? { high: waitPd.rangeHigh, low: waitPd.rangeLow, equilibrium: waitPd.equilibrium, rangePct: waitPd.rangePct }
        : null,
      setupScanner: waitScanner,
      threeMetricQuality: waitThreeMetric,
    };

    return { signal: attachLocalizedExplanation(signal, input.preferences.language), summary, btcRisk: params.btcRisk };
  }
}
