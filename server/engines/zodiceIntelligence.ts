import type {
  ConfidenceBreakdown,
  ConflictReport,
  EconomicEvent,
  EntryQualityGatesReport,
  EntryType,
  FalseSignalReport,
  GoldIntelligenceReport,
  IndicatorSnapshot,
  MacroClassification,
  MarketDataValidationResult,
  MarketRegimeClass,
  MultiModelEnsembleReport,
  NewsBlackoutAssessment,
  PredictiveScenarios,
  RiskManagementReport,
  SignalDecision,
  SignalQualityGrade,
  SignalRecord,
  SignalStatus,
  SmcIctReport,
  StructuredAnalysisReport,
  SymbolSpec,
  TickData,
  Timeframe,
  TimeframeAnalysis,
  TimeframeModuleOutput,
  TradeDecision,
  TradingViewStatus,
  UserPreferences,
  ZodiceDecisionSummary,
} from '../../shared/types.js';
import { ACTIVE_FIVE_TIMEFRAMES } from '../../shared/types.js';
import { evaluateSmcIctConfluence } from './smcIctGate.js';
import { evaluatePremiumDiscountGate, validateLimitEntryZone } from './ictPremiumDiscount.js';
import {
  computeThreeMetricQuality,
  evaluateDirectionalHealth,
  scanTwelveSetupModels,
} from './setupScanner.js';
import type { AppDatabase } from '../db/database.js';
import { ConflictIntelligenceEngine } from './conflictIntelligence.js';
import { EntryQualityValidator } from './entryQualityValidator.js';
import { FalseSignalFilter } from './falseSignalFilter.js';
import { LearningEngine } from './learningEngine.js';
import { MarketRegimeEngine } from './marketRegimeEngine.js';
import { MultiModelEnsembleEngine } from './multiModelEnsemble.js';
import { PredictiveScenarioEngine } from './predictiveScenarioEngine.js';
import { RiskManagementEngine } from './riskManagementEngine.js';
import { SmartTakeProfitEngine } from './smartTakeProfitEngine.js';
import { buildSixTfSyncMatrix, TimeframeModulesEngine } from './timeframeModules.js';
import { computeAdaptiveStopLoss } from './adaptiveStopLossEngine.js';
import { routeStrategies } from './strategyRouter.js';
import { attachLocalizedExplanation } from '../services/i18nService.js';
import { evaluateTwoIndependentEngines } from './twoEngineValidator.js';

export interface ZodiceEvaluationInput {
  tvStatus: TradingViewStatus;
  tick: TickData | null;
  symbolSpec: SymbolSpec;
  analyses: Record<Timeframe, TimeframeAnalysis | null>;
  indicators: Record<Timeframe, IndicatorSnapshot | null>;
  newsRisk: 'LOW' | 'MEDIUM' | 'HIGH' | 'EXTREME';
  newsConditions: string;
  macroBias: MacroClassification;
  preferences: UserPreferences;
  marketValidation?: MarketDataValidationResult | null;
  newsBlackout?: NewsBlackoutAssessment | null;
  goldIntelligence?: GoldIntelligenceReport | null;
  upcomingEvents?: EconomicEvent[];
  aiReasoningConfigured?: boolean;
}

export interface ZodiceEvaluationResult {
  signal: SignalRecord;
  summary: ZodiceDecisionSummary;
}

export function classifySignalQuality(score: number): SignalQualityGrade {
  if (score >= 95) return 'EXCEPTIONAL';
  if (score >= 90) return 'VERY HIGH QUALITY';
  if (score >= 85) return 'HIGH QUALITY';
  if (score >= 75) return 'GOOD';
  if (score >= 65) return 'MODERATE';
  return 'NO TRADE';
}

/**
 * ZODICE — Supreme 4-Timeframe Institutional Intelligence Engine.
 * 1H = DIRECTION | 30M = STRUCTURE | 15M = SETUP | 5M = EXECUTION.
 */
export class ZodiceIntelligenceEngine {
  private readonly learning: LearningEngine;
  private readonly tfModules = new TimeframeModulesEngine();
  private readonly regimeEngine = new MarketRegimeEngine();
  private readonly conflictEngine = new ConflictIntelligenceEngine();
  private readonly riskEngine: RiskManagementEngine;
  private readonly scenarioEngine = new PredictiveScenarioEngine();
  private readonly falseSignalFilter = new FalseSignalFilter();
  private readonly smartTpEngine = new SmartTakeProfitEngine();
  private readonly ensembleEngine: MultiModelEnsembleEngine;
  private readonly entryValidator = new EntryQualityValidator();

  constructor(private readonly db: AppDatabase) {
    this.learning = new LearningEngine(db);
    this.riskEngine = new RiskManagementEngine(db);
    this.ensembleEngine = new MultiModelEnsembleEngine(db);
  }

  public evaluate(input: ZodiceEvaluationInput, now = Date.now()): ZodiceEvaluationResult {
    const { tvStatus, tick, analyses, indicators, newsRisk, newsConditions, macroBias, preferences } =
      input;
    const h4 = analyses.H4;
    const h1 = analyses.H1;
    const m30 = analyses.M30;
    const m15 = analyses.M15;
    const m5 = analyses.M5;
    const m1 = analyses.M1;

    const missingConfirmations: string[] = [];
    const conflictingFactors: string[] = [];
    const riskWarnings: string[] = [];
    const rejectionReasons: string[] = [];

    const dataFeedStatus = tvStatus.feedStatus;
    const regimeAssessment = this.regimeEngine.classify(analyses, indicators);
    const strategyRouterReport = routeStrategies({
      market: 'XAUUSD',
      dataQuality: dataFeedStatus,
      newsRisk,
      analyses,
      indicators,
      livePrice: tick?.bid ?? 0,
    });
    const evaluatedTfs = this.tfModules.evaluate(
      analyses,
      indicators,
      tick?.bid ?? 0,
      tick?.spreadPoints ?? 25,
      preferences.maxSpreadPoints
    );
    const ensembleReport = this.ensembleEngine.evaluate({
      analyses,
      indicators,
      regime: regimeAssessment.regime,
      macroBias,
      newsRisk,
    });

    // Gate 1: Genuine live market data required
    if (
      !tick ||
      tvStatus.state === 'DISCONNECTED' ||
      tvStatus.state === 'RECONNECTING' ||
      tvStatus.isStale ||
      dataFeedStatus === 'DISCONNECTED' ||
      dataFeedStatus === 'STALE'
    ) {
      rejectionReasons.push(`DATA UNAVAILABLE: Market feed is ${dataFeedStatus} (${tvStatus.state}).`);
      riskWarnings.push(`Data freshness gate active: ${tvStatus.state}`);
      return this.buildWaitResult({
        input,
        tradeDecision: 'NO TRADE',
        marketRegime: 'WEAK_OR_UNSAFE',
        marketRegimeClass: regimeAssessment.regime,
        alignmentStatus: 'DATA UNAVAILABLE',
        modules: evaluatedTfs.modules,
        missingConfirmations: ['Live fresh XAUUSD tick & 1H/30M/15M/5M candles'],
        conflictingFactors,
        riskWarnings,
        rejectionReasons,
        explanation: `WAIT (DATA UNAVAILABLE): Market data is ${dataFeedStatus} (${tvStatus.state}). ZODICE disables new entry signals when live data is unavailable or stale.`,
        now,
      });
    }

    // Gate 1b: Multi-source Market Data Discrepancy Validation
    if (input.marketValidation?.conflictDetected) {
      rejectionReasons.push(input.marketValidation.reason);
      conflictingFactors.push(input.marketValidation.reason);
      return this.buildWaitResult({
        input,
        tradeDecision: 'WAIT',
        marketRegime: 'CONFLICTING',
        marketRegimeClass: regimeAssessment.regime,
        alignmentStatus: 'DATA CONFLICT — WAIT',
        modules: evaluatedTfs.modules,
        missingConfirmations: ['Cross-provider price agreement within tolerance'],
        conflictingFactors,
        riskWarnings,
        rejectionReasons,
        explanation: input.marketValidation.reason,
        now,
      });
    }

    // Gate 2: Spread validation
    const spreadValid = tick.spreadPoints <= preferences.maxSpreadPoints;
    if (!spreadValid) {
      rejectionReasons.push(
        `Spread (${tick.spreadPoints} pts) exceeds max limit (${preferences.maxSpreadPoints} pts).`
      );
      riskWarnings.push(rejectionReasons[rejectionReasons.length - 1]);
    }

    // Gate 3: Dangerous economic news gate (EXTREME or Active Event Blackout)
    if (newsRisk === 'EXTREME' || input.newsBlackout?.blackoutActive) {
      const reason =
        input.newsBlackout?.reason ??
        `Extreme USD economic news window (${newsConditions}).`;
      rejectionReasons.push(reason);
      riskWarnings.push('High-impact USD release blackout: avoiding pre/post-release whipsaw.');
      return this.buildWaitResult({
        input,
        tradeDecision: 'NO TRADE',
        marketRegime: 'WEAK_OR_UNSAFE',
        marketRegimeClass: regimeAssessment.regime,
        alignmentStatus: input.newsBlackout?.blackoutActive ? 'NEWS BLACKOUT — WAIT' : 'NEWS RESTRICTION',
        modules: evaluatedTfs.modules,
        missingConfirmations: ['Post-news spread and structure stabilization'],
        conflictingFactors: ['High-impact USD event volatility'],
        riskWarnings,
        rejectionReasons,
        explanation: `NO TRADE: ${reason}`,
        now,
      });
    }

    // Gate 4: Core 4-TF structure (1H / 15M / 5M) must have valid completed structure; 1M enriches precision
    if (!h1 || !m15 || !m5) {
      for (const tf of ['H1', 'M15', 'M5', 'M1'] as Timeframe[]) {
        if (!analyses[tf]) missingConfirmations.push(`${tf} completed candle structure`);
      }
      rejectionReasons.push('Incomplete multi-timeframe candle history.');
      return this.buildWaitResult({
        input,
        tradeDecision: 'WAIT',
        marketRegime: 'WEAK_OR_UNSAFE',
        marketRegimeClass: regimeAssessment.regime,
        alignmentStatus: 'INCOMPLETE MTF DATA',
        modules: evaluatedTfs.modules,
        strategyRouterReport,
        missingConfirmations,
        conflictingFactors,
        riskWarnings,
        rejectionReasons,
        explanation: `WAIT: Missing completed candles for ${missingConfirmations.join(', ')}.`,
        now,
      });
    }

    // Step 1: 6-TF Module outputs & Conflict Intelligence
    const {
      h4Dir,
      h1Dir,
      m30Dir,
      m15Dir,
      m5Dir,
      m1Dir,
      m30SupportsH1,
      m15HasValidSetup,
      m15InvalidationLevel,
      m5HasEntryTrigger,
      m1HasPrecisionTrigger,
      m1ExecutionRisk,
      modules,
    } = evaluatedTfs;

    const conflictReport = this.conflictEngine.analyze({
      h1,
      m30,
      m15,
      m5,
      h1Dir,
      m30Dir,
      m15Dir,
      m5Dir,
      indicators,
      livePrice: tick.bid,
    });

    if (conflictReport.hasConflict) {
      conflictingFactors.push(conflictReport.reason);
    }

    if (h1Dir === 'WAIT') missingConfirmations.push('1H primary direction');
    if (!m15HasValidSetup) missingConfirmations.push('15M valid setup (OB/FVG/BOS/Sweep)');
    if (!m5HasEntryTrigger) missingConfirmations.push('5M entry confirmation trigger');
    if (m1 && !m1HasPrecisionTrigger) missingConfirmations.push('1M precision entry trigger');

    // Step 2: 4-TF Synchronization Engine (1H · 15M · 5M · 1M)
    let marketRegime: ZodiceDecisionSummary['marketRegime'] = 'CONFLICTING';
    let alignmentStatus = 'CONFLICT DETECTED';
    let candidateDecision: SignalDecision = 'WAIT';
    let tradeDecision: TradeDecision = 'WAIT';

    const m15AdxPre = indicators.M15?.adx?.adx ?? indicators.H1?.adx?.adx ?? 20;
    const h1LatestBreak = h1.structureBreaks[h1.structureBreaks.length - 1];
    const h1OpposingChochBull = h1LatestBreak?.type === 'CHoCH' && h1LatestBreak.direction === 'BULLISH';
    const h1OpposingChochBear = h1LatestBreak?.type === 'CHoCH' && h1LatestBreak.direction === 'BEARISH';

    const allBearish =
      h1Dir === 'SELL' && m15Dir === 'SELL' && m5Dir === 'SELL' && m15HasValidSetup && m5HasEntryTrigger;
    const allBullish =
      h1Dir === 'BUY' && m15Dir === 'BUY' && m5Dir === 'BUY' && m15HasValidSetup && m5HasEntryTrigger;
    const intradayBullish =
      h1Dir === 'WAIT' &&
      h1.trend !== 'BEARISH' &&
      !h1OpposingChochBear &&
      m15Dir === 'BUY' &&
      m5Dir === 'BUY' &&
      m15HasValidSetup &&
      m5HasEntryTrigger &&
      (m15AdxPre >= 16 || Boolean(m15.displacementDetected));
    const intradayBearish =
      h1Dir === 'WAIT' &&
      h1.trend !== 'BULLISH' &&
      !h1OpposingChochBull &&
      m15Dir === 'SELL' &&
      m5Dir === 'SELL' &&
      m15HasValidSetup &&
      m5HasEntryTrigger &&
      (m15AdxPre >= 16 || Boolean(m15.displacementDetected));
    const breakoutScalpBullish =
      h1.trend === 'RANGING' &&
      !h1OpposingChochBear &&
      m15Dir === 'BUY' &&
      m5Dir === 'BUY' &&
      m15HasValidSetup &&
      m5HasEntryTrigger &&
      m15AdxPre >= 16 &&
      Boolean(m15.displacementDetected) &&
      m15.bias === 'BUY';
    const breakoutScalpBearish =
      h1.trend === 'RANGING' &&
      !h1OpposingChochBull &&
      m15Dir === 'SELL' &&
      m5Dir === 'SELL' &&
      m15HasValidSetup &&
      m5HasEntryTrigger &&
      m15AdxPre >= 16 &&
      Boolean(m15.displacementDetected) &&
      m15.bias === 'SELL';

    const m15OrM5Bullish =
      ((m15Dir === 'BUY' && m15HasValidSetup && m5Dir !== 'SELL') ||
        (m5Dir === 'BUY' && m5HasEntryTrigger && m15Dir !== 'SELL')) &&
      (h1Dir !== 'SELL' || (m15Dir === 'BUY' && m5Dir === 'BUY'));
    const m15OrM5Bearish =
      ((m15Dir === 'SELL' && m15HasValidSetup && m5Dir !== 'BUY') ||
        (m5Dir === 'SELL' && m5HasEntryTrigger && m15Dir !== 'BUY')) &&
      (h1Dir !== 'BUY' || (m15Dir === 'SELL' && m5Dir === 'SELL'));

    const reversalBuyEvidence =
      m15Dir === 'BUY' &&
      m5Dir === 'BUY' &&
      m15HasValidSetup &&
      m5HasEntryTrigger &&
      Boolean(m15.structureBreaks.some((b) => (b.type === 'CHoCH' || b.type === 'MSS') && b.direction === 'BULLISH')) &&
      Boolean(m15.liquidityLevels.some((l) => l.swept) || m5.liquidityLevels.some((l) => l.swept));
    const reversalSellEvidence =
      m15Dir === 'SELL' &&
      m5Dir === 'SELL' &&
      m15HasValidSetup &&
      m5HasEntryTrigger &&
      Boolean(m15.structureBreaks.some((b) => (b.type === 'CHoCH' || b.type === 'MSS') && b.direction === 'BEARISH')) &&
      Boolean(m15.liquidityLevels.some((l) => l.swept) || m5.liquidityLevels.some((l) => l.swept));

    if (h1.trend === 'RANGING' && !breakoutScalpBullish && !breakoutScalpBearish && !m15OrM5Bullish && !m15OrM5Bearish) {
      marketRegime = 'CONFLICTING';
      alignmentStatus = 'SIDEWAYS MARKET — WAIT';
      tradeDecision = 'WAIT';
      rejectionReasons.push('1H and 15M are consolidating — avoiding chop entries.');
    } else if (conflictReport.hasConflict && (reversalBuyEvidence || reversalSellEvidence)) {
      candidateDecision = reversalBuyEvidence ? 'BUY' : 'SELL';
      tradeDecision = candidateDecision;
      marketRegime = 'REVERSAL_DEVELOPING';
      alignmentStatus = `VALIDATED ${candidateDecision} REVERSAL (SWEEP + CHoCH + OB/FVG)`;
      riskWarnings.push('Counter-1H reversal setup validated by liquidity sweep + CHoCH/MSS on 15M/5M.');
    } else if (conflictReport.hasConflict) {
      marketRegime = 'REVERSAL_DEVELOPING';
      alignmentStatus = 'CONFLICT DETECTED';
      tradeDecision = 'WAIT';
      rejectionReasons.push(conflictReport.reason);
    } else if (allBearish) {
      candidateDecision = 'SELL';
      tradeDecision = 'SELL';
      marketRegime = 'FULL_ALIGNMENT';
      alignmentStatus = 'STRONG BEARISH ALIGNMENT';
    } else if (allBullish) {
      candidateDecision = 'BUY';
      tradeDecision = 'BUY';
      marketRegime = 'FULL_ALIGNMENT';
      alignmentStatus = 'STRONG BULLISH ALIGNMENT';
    } else if (intradayBullish || intradayBearish) {
      candidateDecision = intradayBullish ? 'BUY' : 'SELL';
      tradeDecision = candidateDecision;
      marketRegime = 'PARTIAL_ALIGNMENT';
      alignmentStatus = `SMC 15M+5M ${intradayBullish ? 'BULLISH' : 'BEARISH'} ALIGNMENT`;
      riskWarnings.push('1H is neutral/WAIT — intraday 15M+5M SMC alignment.');
    } else if (breakoutScalpBullish || breakoutScalpBearish) {
      candidateDecision = breakoutScalpBullish ? 'BUY' : 'SELL';
      tradeDecision = candidateDecision;
      marketRegime = 'PARTIAL_ALIGNMENT';
      alignmentStatus = `SMC 15M+5M ${breakoutScalpBullish ? 'BULLISH' : 'BEARISH'} BREAKOUT`;
      riskWarnings.push('1H ranging — intraday 15M+5M displacement breakout setup.');
    } else if (m15OrM5Bullish || m15OrM5Bearish) {
      candidateDecision = m15OrM5Bullish ? 'BUY' : 'SELL';
      tradeDecision = candidateDecision;
      marketRegime = 'PARTIAL_ALIGNMENT';
      alignmentStatus = `SMC 15M/5M ${m15OrM5Bullish ? 'BULLISH' : 'BEARISH'} ENTRY`;
    } else if (
      h1Dir !== 'WAIT' &&
      (m15Dir === h1Dir || m5Dir === h1Dir || m15HasValidSetup) &&
      (preferences.signalFrequencyMode ?? 'ACTIVE_SCANNING') !== 'CONSERVATIVE'
    ) {
      candidateDecision = h1Dir;
      tradeDecision = h1Dir;
      marketRegime = 'PARTIAL_ALIGNMENT';
      alignmentStatus = `PENDING ${h1Dir} LIMIT (1H CONFIRMED)`;
      riskWarnings.push(
        `Pending ${h1Dir} LIMIT placed immediately while waiting for price to return to the entry zone.`
      );
    } else if (h1Dir !== 'WAIT') {
      marketRegime = 'PARTIAL_ALIGNMENT';
      alignmentStatus = `${h1Dir === 'BUY' ? 'BULLISH' : 'BEARISH'} BIAS / AWAITING ${!m15HasValidSetup ? '15M SETUP' : '5M ENTRY'}`;
      tradeDecision = 'WAIT';
      rejectionReasons.push(
        !m15HasValidSetup
          ? '1H aligned, waiting for valid 15M institutional setup.'
          : '1H + 15M aligned, waiting for 5M entry confirmation.'
      );
    } else {
      marketRegime = 'CONFLICTING';
      alignmentStatus = 'CONFLICT DETECTED';
      tradeDecision = 'WAIT';
      rejectionReasons.push(conflictReport.reason);
    }

    if (candidateDecision === 'WAIT' || !spreadValid || regimeAssessment.isHighRiskVolatility) {
      if (!spreadValid) {
        tradeDecision = 'NO TRADE';
        rejectionReasons.push('Spread protection triggered.');
      }
      if (regimeAssessment.isHighRiskVolatility) {
        tradeDecision = 'NO TRADE';
        rejectionReasons.push('EXTREME volatility protection triggered.');
      }
      return this.buildWaitResult({
        input,
        tradeDecision,
        marketRegime,
        marketRegimeClass: regimeAssessment.regime,
        alignmentStatus,
        modules,
        strategyRouterReport,
        conflictReport,
        missingConfirmations,
        conflictingFactors,
        riskWarnings,
        rejectionReasons,
        explanation: `${tradeDecision} (${alignmentStatus}): 1H=${modules.H1.outputLabel}, 15M=${modules.M15.outputLabel}, 5M=${modules.M5.outputLabel}, 1M=${modules.M1.outputLabel}. ${
          rejectionReasons[0] || conflictReport.confirmationRequired
        }`,
        now,
      });
    }

    // 4H is advisory background context; active decision stack is 1H · 30M · 15M · 5M · 1M
    const h4OpposesCandidate =
      h4 &&
      ((candidateDecision === 'BUY' && h4Dir === 'SELL') ||
        (candidateDecision === 'SELL' && h4Dir === 'BUY'));
    if (h4OpposesCandidate) {
      riskWarnings.push(`Advisory: 4H context is ${modules.H4.outputLabel} while 1H–1M align ${candidateDecision}.`);
    }

    // SMC + ICT Confluence Gate (OB + FVG/iFVG + BOS/CHoCH, tuned by SignalFrequencyMode & active Kill Zone)
    const frequencyMode = preferences.signalFrequencyMode ?? 'BALANCED';
    const smcIctReport = evaluateSmcIctConfluence(candidateDecision, analyses, { frequencyMode, now });
    const isKillZoneActive = Boolean(smcIctReport.ictModule?.killZone?.isActive);
    const isSilverBulletActive = Boolean(
      smcIctReport.ictModule?.setups?.some((s) => s.key === 'SILVER_BULLET' && s.detected)
    );
    const isHighFreqWindow = isKillZoneActive || isSilverBulletActive;
    if (!smcIctReport.passed) {
      missingConfirmations.push(...smcIctReport.missing);
      rejectionReasons.push(smcIctReport.summaryEn);
      return this.buildWaitResult({
        input,
        tradeDecision: 'WAIT',
        marketRegime: 'PARTIAL_ALIGNMENT',
        marketRegimeClass: regimeAssessment.regime,
        alignmentStatus: `SMC + ICT WAIT — MISSING ${smcIctReport.missing.join('/')}`,
        modules,
        strategyRouterReport,
        conflictReport,
        smcIctReport,
        missingConfirmations: smcIctReport.missing,
        conflictingFactors,
        riskWarnings,
        rejectionReasons,
        explanation: smcIctReport.summaryEn,
        now,
      });
    }
    if (m1 && m1ExecutionRisk === 'HIGH') {
      riskWarnings.push(`1M execution risk HIGH (micro noise / wide spread ${tick.spreadPoints} pts).`);
    }

    // Step 3: Entry Zone, Structural SL, TP1, TP2, TP3 Calculation (Section 8)
    const isBuy = candidateDecision === 'BUY';
    const liveEntry = isBuy ? tick.ask : tick.bid;
    const m5Ind = indicators.M5;
    const m15Ind = indicators.M15;
    const h1Ind = indicators.H1;
    const atr = m5Ind?.atr ?? m15Ind?.atr ?? 3.5;
    const m15Atr = m15Ind?.atr ?? atr;

    // Prevent the historical SELL@3767.76 / SELL@3754.08 failure patterns:
    // 1) Block entries against an opposing latest M5 CHoCH
    const m5LatestBreak = m5.structureBreaks[m5.structureBreaks.length - 1];
    const m5OpposingChoch =
      m5LatestBreak?.type === 'CHoCH' &&
      ((isBuy && m5LatestBreak.direction === 'BEARISH') || (!isBuy && m5LatestBreak.direction === 'BULLISH'));

    const m15Adx = m15Ind?.adx?.adx ?? h1Ind?.adx?.adx;
    if (m5OpposingChoch) {
      const reason = `5M microstructure printed opposing ${m5LatestBreak?.direction} CHoCH — entry invalidated.`;
      conflictingFactors.push(reason);
      rejectionReasons.push(reason);
      return this.buildWaitResult({
        input,
        tradeDecision: 'WAIT',
        marketRegime: 'REVERSAL_DEVELOPING',
        marketRegimeClass: regimeAssessment.regime,
        alignmentStatus: `5M OPPOSING CHoCH`,
        modules,
        strategyRouterReport,
        conflictReport,
        missingConfirmations: [`Fresh 5M ${candidateDecision} structural shift confirmation`],
        conflictingFactors,
        riskWarnings,
        rejectionReasons,
        explanation: `WAIT: ${reason}`,
        now,
      });
    }

    // Context Warnings
    if (m15Adx !== undefined && m15Adx < 16) {
      riskWarnings.push(`Low trend strength (15M ADX ${Math.round(m15Adx)} < 16): choppy market.`);
    }

    const targetDir = isBuy ? 'BULLISH' : 'BEARISH';
    const drInfo = m15.premiumDiscount ?? analyses.H1?.premiumDiscount ?? analyses.H4?.premiumDiscount ?? null;
    const candidateTfs: Array<{ label: string; analysis: TimeframeAnalysis | null | undefined }> = [
      { label: '15M', analysis: m15 },
      { label: '30M', analysis: m30 },
      { label: '5M', analysis: m5 },
    ];

    let limitValidation = validateLimitEntryZone({
      direction: candidateDecision,
      obs: m15.orderBlocks.filter((ob) => !ob.mitigated && ob.direction === targetDir),
      fvgs: m15.fvgs.filter((f) => f.direction === targetDir),
      equilibrium: drInfo?.equilibrium ?? null,
      rangeHigh: drInfo?.rangeHigh ?? null,
      rangeLow: drInfo?.rangeLow ?? null,
      sourceTimeframe: '15M',
    });

    if (limitValidation.finalEligibility === 'BLOCKED') {
      for (const item of candidateTfs.slice(1)) {
        if (!item.analysis) continue;
        const obs = item.analysis.orderBlocks.filter((ob) => !ob.mitigated && ob.direction === targetDir);
        const fvgs = item.analysis.fvgs.filter((f) => f.direction === targetDir);
        if (obs.length === 0 || fvgs.length === 0) continue;
        const nextCheck = validateLimitEntryZone({
          direction: candidateDecision,
          obs,
          fvgs,
          equilibrium: drInfo?.equilibrium ?? null,
          rangeHigh: drInfo?.rangeHigh ?? null,
          rangeLow: drInfo?.rangeLow ?? null,
          sourceTimeframe: item.label,
        });
        if (
          nextCheck.finalEligibility !== 'BLOCKED' &&
          nextCheck.obValidation === 'PASS' &&
          nextCheck.fvgValidation === 'PASS' &&
          nextCheck.obFvgOverlap === 'PASS'
        ) {
          limitValidation = nextCheck;
          break;
        }
      }
    }

    // Fallback for immediate pending BUY LIMIT / SELL LIMIT generation when clear directional
    // confirmation exists even if OB+FVG don't strictly intersect or live price hasn't reached the zone.
    if (
      limitValidation.finalEligibility === 'BLOCKED' ||
      limitValidation.preferredEntry === null ||
      limitValidation.entryZoneLow === null ||
      limitValidation.entryZoneHigh === null
    ) {
      const freqModeNow = preferences.signalFrequencyMode ?? 'ACTIVE_SCANNING';
      if (freqModeNow !== 'CONSERVATIVE') {
        let fallbackLow: number | null = null;
        let fallbackHigh: number | null = null;
        let fallbackLabel = '';

        for (const item of candidateTfs) {
          if (!item.analysis) continue;
          const dirObs = item.analysis.orderBlocks
            .filter((ob) => !ob.mitigated && ob.direction === targetDir && ob.top > ob.bottom)
            .sort((a, b) => Math.abs((a.bottom + a.top) / 2 - liveEntry) - Math.abs((b.bottom + b.top) / 2 - liveEntry));
          // Prefer a pullback OB on the pending-limit side of live price
          const sideOb = dirObs.find((ob) => {
            const mid = (ob.bottom + ob.top) / 2;
            return isBuy ? mid <= liveEntry + atr * 0.15 : mid >= liveEntry - atr * 0.15;
          }) ?? dirObs[0];

          if (sideOb) {
            fallbackLow = Number(sideOb.bottom.toFixed(2));
            fallbackHigh = Number(sideOb.top.toFixed(2));
            fallbackLabel = `${item.label} OB LIMIT`;
            break;
          }

          const dirFvgs = item.analysis.fvgs
            .filter((f) => (!f.filled || f.inverse) && f.direction === targetDir && f.top > f.bottom)
            .sort((a, b) => Math.abs((a.bottom + a.top) / 2 - liveEntry) - Math.abs((b.bottom + b.top) / 2 - liveEntry));
          const sideFvg = dirFvgs.find((f) => {
            const mid = (f.bottom + f.top) / 2;
            return isBuy ? mid <= liveEntry + atr * 0.15 : mid >= liveEntry - atr * 0.15;
          }) ?? dirFvgs[0];

          if (sideFvg) {
            fallbackLow = Number(sideFvg.bottom.toFixed(2));
            fallbackHigh = Number(sideFvg.top.toFixed(2));
            fallbackLabel = `${item.label} ${sideFvg.inverse ? 'IFVG' : 'FVG'} LIMIT`;
            break;
          }
        }

        // Last resort when structure + trend confirm direction clearly: clean pullback zone from live price
        if (fallbackLow === null || fallbackHigh === null) {
          const offset = Math.max(2.0, Math.min(8.0, atr * 0.85));
          const halfZone = Math.max(1.0, Math.min(2.2, atr * 0.3));
          const center = isBuy ? liveEntry - offset : liveEntry + offset;
          fallbackLow = Number((center - halfZone).toFixed(2));
          fallbackHigh = Number((center + halfZone).toFixed(2));
          fallbackLabel = `PULLBACK ${candidateDecision} LIMIT`;
        }

        const fallbackMid = Number(((fallbackLow + fallbackHigh) / 2).toFixed(2));
        limitValidation = {
          ...limitValidation,
          direction: candidateDecision,
          entryZoneLow: fallbackLow,
          entryZoneHigh: fallbackHigh,
          preferredEntry: fallbackMid,
          premiumDiscountLabel: `${fallbackLabel} (WAITING)`,
          finalEligibility: 'READY',
          statusCode: `${candidateDecision} LIMIT PENDING — WAITING FOR ENTRY`,
          reason: `Confirmed ${candidateDecision} bias: pending LIMIT zone $${fallbackLow.toFixed(2)}–$${fallbackHigh.toFixed(2)} (${fallbackLabel}). Waiting for price to ${isBuy ? 'drop' : 'rise'} into the zone.`,
        };
        riskWarnings.push(
          `Limit zone set via ${fallbackLabel} — no fill yet until price ${isBuy ? 'drops' : 'rises'} into $${fallbackLow.toFixed(2)}–$${fallbackHigh.toFixed(2)}.`
        );
      } else {
        rejectionReasons.push(limitValidation.reason);
        return this.buildWaitResult({
          input,
          tradeDecision: 'NO TRADE',
          marketRegime: 'PARTIAL_ALIGNMENT',
          marketRegimeClass: regimeAssessment.regime,
          alignmentStatus: limitValidation.statusCode,
          modules,
          strategyRouterReport,
          conflictReport,
          smcIctReport,
          missingConfirmations: ['Valid unmitigated OB + (FVG or IFVG) overlap'],
          conflictingFactors,
          riskWarnings,
          rejectionReasons,
          explanation: `${limitValidation.statusCode}: ${limitValidation.reason}`,
          now,
        });
      }
    }

    const entryType: EntryType = 'LIMIT';
    const entryPrice = limitValidation.preferredEntry!;
    const entryZoneLow = limitValidation.entryZoneLow!;
    const entryZoneHigh = limitValidation.entryZoneHigh!;

    // Informational dealing range metadata only (Discount/Premium blocking disabled)
    const pdGate = evaluatePremiumDiscountGate({
      decision: candidateDecision,
      entryPrice,
      analyses,
    });

    // Adaptive Stop Loss Engine (swings, OB invalidation, ATR, liquidity pools, spread)
    const adaptiveSl = computeAdaptiveStopLoss({
      symbol: 'XAUUSD',
      isBuy,
      entryPrice,
      spread: tick.spread,
      analyses,
      indicators,
    });
    if (!adaptiveSl.approved) {
      rejectionReasons.push(adaptiveSl.rejectionReason ?? 'Adaptive SL rejected excessive risk.');
      return this.buildWaitResult({
        input,
        tradeDecision: 'NO TRADE',
        marketRegime: 'WEAK_OR_UNSAFE',
        marketRegimeClass: regimeAssessment.regime,
        alignmentStatus,
        modules,
        conflictReport,
        missingConfirmations: ['Acceptable structural Stop-Loss distance'],
        conflictingFactors,
        riskWarnings,
        rejectionReasons,
        explanation: `NO TRADE: ${adaptiveSl.rejectionReason}`,
        now,
      });
    }

    const slBuffer = adaptiveSl.riskUnits;
    let finalStopLoss = adaptiveSl.stopLoss;
    let finalRiskUnits = adaptiveSl.riskUnits;
    const slJustification = adaptiveSl.slJustification;

    const historicalSignals = this.db.getSignals(200, 'XAUUSD');
    let smartExitReport = this.smartTpEngine.calculate({
      isBuy,
      entryPrice,
      entryZoneLow,
      entryZoneHigh,
      stopLoss: finalStopLoss,
      livePrice: liveEntry,
      spreadCost: tick.spread,
      tickSize: input.symbolSpec.tickSize,
      analyses,
      indicators,
      regime: regimeAssessment.regime,
      newsRisk,
      preferences,
      historicalSignals,
    });

    let tp1 = smartExitReport.tp1.price;
    const tp2 = smartExitReport.tp2.price;
    const tp3 = smartExitReport.tp3 ? smartExitReport.tp3.price : 0;
    const fullTpCheckPrice = tp3 > 0 ? tp3 : tp2 > 0 ? tp2 : tp1;

    // Safety check: only block a pending LIMIT order if live price has already reached/passed Full TP3
    // otherwise keep it active waiting for price to return to the entry zone.
    const fullTpRoomFromLive = isBuy ? fullTpCheckPrice - liveEntry : liveEntry - fullTpCheckPrice;
    // Enforce LIMIT orders ONLY (Section 6: never generate MARKET orders)
    if (entryType === 'LIMIT' && fullTpRoomFromLive <= 0.25) {
      const targetLabel = tp3 > 0 ? 'TP3' : tp2 > 0 ? 'TP2' : 'TP1';
      const reason = `Live price (${liveEntry.toFixed(2)}) is already at/beyond ${targetLabel} (${fullTpCheckPrice.toFixed(2)}) for a pullback LIMIT entry @ ${entryPrice.toFixed(2)} — waiting for pullback or fresh structure.`;
      rejectionReasons.push(reason);
      return this.buildWaitResult({
        input,
        tradeDecision: 'WAIT',
        marketRegime: 'WEAK_OR_UNSAFE',
        marketRegimeClass: regimeAssessment.regime,
        alignmentStatus,
        modules,
        conflictReport,
        missingConfirmations: [`Fresh OB + (FVG or IFVG) entry with clear room to ${targetLabel}`],
        conflictingFactors,
        riskWarnings,
        rejectionReasons,
        explanation: `WAIT: ${reason}`,
        now,
      });
    }

    const reward1Units = Number(Math.abs(tp1 - entryPrice).toFixed(2));
    const reward2Units = Number(Math.abs(tp2 - entryPrice).toFixed(2));
    const reward3Units = tp3 > 0 ? Number(Math.abs(tp3 - entryPrice).toFixed(2)) : 0;
    const rr1 = smartExitReport.tp1.rr;
    const netRr1 = smartExitReport.netRr1 ?? rr1;
    const rr2 = smartExitReport.tp2.rr;
    const rr3 = smartExitReport.tp3 ? smartExitReport.tp3.rr : 0;
    riskWarnings.push(...smartExitReport.warnings);

    // Step 4: Smart Risk Management Evaluation (Section 9)
    const riskReport = this.riskEngine.evaluate({
      decision: candidateDecision,
      entryType,
      entryPrice,
      stopLoss: finalStopLoss,
      livePrice: tick.bid,
      atr,
      tick,
      volatility: m15.volatility,
      newsRisk,
      preferences,
      now,
    });
    riskReport.netRr1 = netRr1;
    riskWarnings.push(...riskReport.warnings);

    const slRiskDist = Math.abs(entryPrice - finalStopLoss);
    const tp1DistCheck = Math.abs(tp1 - entryPrice);
    const fitsUserBounds = slRiskDist <= 10.0 && tp1DistCheck >= 10.0 && tp1DistCheck <= 15.0;
    const effectiveMinRr = fitsUserBounds ? 0.9 : Math.max(1.0, preferences.minRiskReward || 1.0);
    if (!riskReport.approved || !smartExitReport.validationPassed || netRr1 < effectiveMinRr) {
      if (!smartExitReport.validationPassed || netRr1 < effectiveMinRr) {
        rejectionReasons.push(
          `SL ($${slRiskDist.toFixed(2)}, max $10) / TP1 ($${tp1DistCheck.toFixed(2)}, target $10–$15) / Net R:R (${netRr1}R, gross ${rr1}R) failed minimum (${effectiveMinRr}R).`
        );
      }
      rejectionReasons.push(...riskReport.blockReasons);
      const riskAlignmentLabel = riskReport.reviewLockRequired
        ? 'RISK LOCK — REVIEW REQUIRED'
        : !riskReport.approved
          ? 'RISK RULE BLOCKED'
          : 'NET R:R BELOW MINIMUM';
      return this.buildWaitResult({
        input,
        tradeDecision: 'NO TRADE',
        marketRegime: 'WEAK_OR_UNSAFE',
        marketRegimeClass: regimeAssessment.regime,
        alignmentStatus: riskAlignmentLabel,
        modules,
        strategyRouterReport,
        conflictReport,
        riskManagement: riskReport,
        missingConfirmations: [riskReport.reviewLockRequired ? 'Post-loss risk review acknowledgement' : 'Net R:R & risk validation clearance'],
        conflictingFactors,
        riskWarnings,
        rejectionReasons,
        explanation: `NO TRADE: ${rejectionReasons.join(' ')}`,
        now,
      });
    }

    // Step 4b: Extreme False-Signal Protection (Section 7)
    const falseSignalReport = this.falseSignalFilter.inspect({
      decision: candidateDecision,
      entryType,
      allowConflictOverride:
        marketRegime === 'REVERSAL_DEVELOPING' || marketRegime === 'PARTIAL_ALIGNMENT',
      entryPrice,
      livePrice: tick.bid,
      rr1,
      atr,
      tick,
      h1,
      m15,
      m5,
      m15Ind,
      m5Ind,
      conflict: conflictReport,
      newsRisk,
      preferences,
    });
    riskWarnings.push(...falseSignalReport.warnings);

    if (falseSignalReport.blocked) {
      rejectionReasons.push(...falseSignalReport.triggers);
      return this.buildWaitResult({
        input,
        tradeDecision: 'NO TRADE',
        marketRegime: 'WEAK_OR_UNSAFE',
        marketRegimeClass: regimeAssessment.regime,
        alignmentStatus,
        modules,
        conflictReport,
        riskManagement: riskReport,
        falseSignalReport,
        missingConfirmations: ['False-signal filter clearance'],
        conflictingFactors,
        riskWarnings,
        rejectionReasons,
        explanation: `NO TRADE (False-Signal Filter): ${falseSignalReport.triggers[0]}`,
        now,
      });
    }

    // Step 4c: Independent 14-Gate Entry Quality Validation
    const entryGatesReport = this.entryValidator.validate({
      tvStatus,
      tick,
      h1Dir,
      h4Dir,
      m30SupportsH1,
      m15HasValidSetup,
      m5HasEntryTrigger,
      m1HasPrecisionTrigger,
      m1ExecutionRisk,
      regimeOk: !regimeAssessment.isHighRiskVolatility && (m15Adx === undefined || m15Adx >= 14 || Boolean(m15.displacementDetected)),
      regimeLabel: regimeAssessment.regime,
      liquidityClear: !falseSignalReport.triggers.some((t) => t.toLowerCase().includes('liquidity')),
      premiumDiscountOk: true,
      momentumOk: !m5OpposingChoch && !falseSignalReport.triggers.some((t) => t.toLowerCase().includes('momentum')),
      stopLoss: finalStopLoss,
      tpValid: smartExitReport.validationPassed,
      tpDetail: smartExitReport.tp1.marketLevel,
      rr1,
      netRr1,
      minRiskReward: effectiveMinRr,
      spreadValid,
      newsRisk,
      riskReport,
    });

    if (!entryGatesReport.allPassed) {
      const failedGates = entryGatesReport.gates.filter((g) => !g.passed).map((g) => `Gate ${g.gate}: ${g.name}`);
      rejectionReasons.push(...failedGates);
      return this.buildWaitResult({
        input,
        tradeDecision: 'NO TRADE',
        marketRegime: 'WEAK_OR_UNSAFE',
        marketRegimeClass: regimeAssessment.regime,
        alignmentStatus,
        modules,
        conflictReport,
        riskManagement: riskReport,
        falseSignalReport,
        ensembleReport,
        entryGatesReport,
        missingConfirmations: failedGates,
        conflictingFactors,
        riskWarnings,
        rejectionReasons,
        explanation: `NO TRADE (Entry Gate Failed): ${failedGates.join(', ')}.`,
        now,
      });
    }

    // Step 5: 8-Factor Intelligence Score (5-TF Align + 15M + 5M + Liq + Mom + R:R + Cond + Data)
    const confidenceBreakdown = this.computeInstitutionalConfidence({
      d1: analyses.D1,
      h4: analyses.H4,
      h1,
      m15,
      m5,
      h1Ind,
      m15Ind,
      m5Ind,
      rr1,
      spreadValid,
      dataFeedStatus,
      isBuy,
      macroBias,
      hasConflict: conflictReport.hasConflict,
      riskReport,
    });

    const adaptive = this.learning.getAdaptiveAdjustment(candidateDecision, now);
    if (adaptive.note) riskWarnings.push(adaptive.note);

    const xauHistory = this.db.getSignals(200, 'XAUUSD');
    const dirHealth = evaluateDirectionalHealth(xauHistory, candidateDecision);
    if (dirHealth.warning) riskWarnings.push(dirHealth.warning);

    const qualityGrade = confidenceBreakdown.qualityGrade ?? classifySignalQuality(confidenceBreakdown.total);

    // Apply 10-point penalty for MEDIUM USD news within 30m (Section 9)
    if (newsRisk === 'MEDIUM' && confidenceBreakdown.total >= 10) {
      confidenceBreakdown.total = Math.max(0, confidenceBreakdown.total - 10);
      riskWarnings.push('MEDIUM USD news within 30m — 10-point confidence penalty applied.');
    }

    const STRICT_MIN_SMC_SCORE = 75;
    const freqMode = preferences.signalFrequencyMode ?? 'ACTIVE_SCANNING';
    const profile =
      freqMode === 'CONSERVATIVE'
        ? 'STRICT'
        : freqMode === 'ACTIVE_SCANNING'
          ? 'HIGH_ACTIVITY'
          : preferences.activityProfile ?? 'HIGH_ACTIVITY';
    const baseThreshold = STRICT_MIN_SMC_SCORE;
    const newsAdjustedThreshold = newsRisk === 'HIGH' ? Math.max(baseThreshold, STRICT_MIN_SMC_SCORE) : baseThreshold;
    const healthBoost = freqMode === 'CONSERVATIVE' && !isHighFreqWindow && dirHealth.restricted ? 5 : 0;
    const adaptiveReq = freqMode === 'CONSERVATIVE' && !isHighFreqWindow ? (adaptive.requiredConfidence ?? 0) : 0;
    const minScoreThreshold = Math.max(STRICT_MIN_SMC_SCORE, baseThreshold, newsAdjustedThreshold, adaptiveReq) + healthBoost;

    // Enforce strict minimum 5-TF SMC Intelligence Score >= 75 (below threshold = NO TRADE)
    if (confidenceBreakdown.total < minScoreThreshold) {
      rejectionReasons.push(
        `5-TF SMC Intelligence Score (${confidenceBreakdown.total}/100 — ${qualityGrade}) below strict minimum ${minScoreThreshold} threshold.`
      );
      return this.buildWaitResult({
        input,
        tradeDecision: 'NO TRADE',
        marketRegime: 'WEAK_OR_UNSAFE',
        marketRegimeClass: regimeAssessment.regime,
        alignmentStatus,
        modules,
        conflictReport,
        riskManagement: riskReport,
        falseSignalReport,
        missingConfirmations: [`5-TF SMC Intelligence Score >= ${minScoreThreshold}/100`],
        conflictingFactors,
        riskWarnings,
        rejectionReasons,
        explanation: `NO TRADE: 5-TF SMC Intelligence Score ${confidenceBreakdown.total}/100 (${qualityGrade}) — requires >= ${minScoreThreshold}.`,
        now,
      });
    }

    if (newsRisk === 'HIGH') {
      riskWarnings.push('Upcoming High-Impact USD release within 2 hours.');
    }

    // Keep confidenceBreakdown.total strictly equal to the component sum

    // Ultra Precision classification: PREMIUM BUY / PREMIUM SELL for >= 85 score
    const ultraPrecision = preferences.ultraPrecisionMode !== false;
    if (ultraPrecision && confidenceBreakdown.total >= 85) {
      tradeDecision = candidateDecision === 'BUY' ? 'PREMIUM BUY' : 'PREMIUM SELL';
    } else if (confidenceBreakdown.total >= 90 || (h1Dir === candidateDecision && m1HasPrecisionTrigger)) {
      tradeDecision = candidateDecision === 'BUY' ? 'STRONG BUY' : 'STRONG SELL';
    }

    const syncMatrix = buildSixTfSyncMatrix({
      modules,
      routerReport: strategyRouterReport,
    });
    const twoEngineReport = evaluateTwoIndependentEngines({
      h1,
      m15,
      m5,
      smcIct: smcIctReport,
      candidateDecision,
      rrValid: netRr1 >= effectiveMinRr,
    });

    const supportingTimeframes: Timeframe[] = ACTIVE_FIVE_TIMEFRAMES.filter(
      (tf) => modules[tf]?.direction === candidateDecision
    );
    const alignmentScorePct = Math.round((supportingTimeframes.length / ACTIVE_FIVE_TIMEFRAMES.length) * 100);

    const scenarios = this.scenarioEngine.generate({
      livePrice: tick.bid,
      h1,
      m30,
      m15,
      m5,
      indicators,
      regime: regimeAssessment.regime,
      conflict: conflictReport,
      decision: candidateDecision,
      invalidationPrice: finalStopLoss,
    });

    const structuredReport = this.buildStructuredReport({
      tick,
      tvStatus,
      modules,
      marketRegimeClass: regimeAssessment.regime,
      alignmentStatus,
      confidenceBreakdown,
      m30,
      m15,
      newsRisk,
      tradeDecision,
      entryType,
      entryPrice,
      finalStopLoss,
      tp1,
      tp2,
      tp3,
      rr1,
      rr2,
      rr3,
      confirmationRequired: '3-TF SMC/ICT hierarchy validated (1H -> 15M -> 5M; OB + FVG/iFVG + BOS/CHoCH)',
      invalidationLevel: `${finalStopLoss.toFixed(2)} (15M structural invalidation ${m15InvalidationLevel.toFixed(2)})`,
      riskReport,
      conflictReport,
      scenarios,
      falseSignalReport,
      now,
    });

    const analysisMode =
      tvStatus.feedStatus === 'DISCONNECTED' || tvStatus.feedStatus === 'STALE' || !tick
        ? 'DATA UNAVAILABLE'
        : input.aiReasoningConfigured
          ? 'AI-ENHANCED ANALYSIS'
          : 'LOCAL ANALYSIS';

    const signalExpiresAt = now + Math.min(preferences.signalExpirationMinutes || 60, 60) * 60 * 1000;
    const priceInEntryZone = tick.bid >= entryZoneLow && tick.bid <= entryZoneHigh;

    // Warn when high-impact USD news falls inside this signal's 1-hour validity window
    const newsInsideWindow = (input.upcomingEvents ?? []).filter(
      (ev) => ev.currency === 'USD' && ev.impact === 'HIGH' && ev.timestamp >= now - 60_000 && ev.timestamp <= signalExpiresAt
    );
    if (newsInsideWindow.length > 0) {
      const firstEv = newsInsideWindow[0];
      const gmt7 = new Date(firstEv.timestamp + 7 * 3600_000).toISOString().slice(11, 16);
      const utc = new Date(firstEv.timestamp).toISOString().slice(11, 16);
      const extra = newsInsideWindow.length > 1 ? ` and ${newsInsideWindow.length - 1} more` : '';
      riskWarnings.push(
        `High-impact USD news inside this read's validity: ${firstEv.title} at ${gmt7} GMT+7 (${utc} UTC)${extra}`
      );
    }

    const zoqiraState =
      entryType === 'LIMIT' && !priceInEntryZone
        ? 'WAITING FOR ENTRY'
        : candidateDecision === 'BUY'
          ? 'BUY CONFIRMED'
          : candidateDecision === 'SELL'
            ? 'SELL CONFIRMED'
            : 'WATCHLIST';

    const signal: SignalRecord = {
      id: `zod_${now}_${Math.random().toString(36).slice(2, 7)}`,
      symbol: 'XAUUSD',
      decision: candidateDecision,
      status: 'CONFIRMED',
      livePrice: tick.bid,
      createdAt: now,
      updatedAt: now,
      expiresAt: signalExpiresAt,
      entryType,
      entryZoneLow,
      entryZoneHigh,
      entryPrice,
      stopLoss: finalStopLoss,
      tp1,
      tp2,
      tp3,
      riskUnits: finalRiskUnits,
      reward1Units,
      reward2Units,
      reward3Units,
      rr1,
      rr2,
      rr3,
      invalidationLevel: finalStopLoss,
      invalidationReason: null,
      confidenceScore: confidenceBreakdown.total,
      evidenceScore: confidenceBreakdown.total,
      confidenceBreakdown,
      fourTfConfirmation: { D1: evaluatedTfs.d1Dir, H4: h4Dir, H1: h1Dir, M30: m30Dir, M15: m15Dir, M5: m5Dir, M1: m1Dir },
      sixTfConfirmation: { D1: evaluatedTfs.d1Dir, H4: h4Dir, H1: h1Dir, M30: m30Dir, M15: m15Dir, M5: m5Dir, M1: m1Dir },
      supportingTimeframes,
      entryQualityPassed: true,
      rejectionReasons: [],
      missingConfirmations,
      conflictingFactors,
      dataQuality: dataFeedStatus,
      riskWarnings,
      h4Summary: h4?.summary ?? '4H unavailable',
      h1Summary: h1.summary,
      m30Summary: m30?.summary ?? '30M removed (4-TF)',
      m15Summary: m15.summary,
      m5Summary: m5.summary,
      m1Summary: m1?.summary ?? '1M unavailable',
      newsConditions,
      macroBias,
      spreadAtCreation: tick.spread,
      spreadValid: true,
      explanation: `ZODICE ${candidateDecision} (${entryType}) XAUUSD @ ${entryPrice} | SL ${finalStopLoss} | TP1 ${tp1} (${rr1}R / Net ${netRr1}R) | TP2 ${tp2} (${rr2}R)${tp3 > 0 ? ` | TP3 ${tp3} (${rr3}R)` : ''}. ${alignmentStatus} · Quality ${confidenceBreakdown.total}/100 (${qualityGrade}).`,
      netRr1,
      executionCostUnits: smartExitReport.totalExecutionCostUnits,
      slMethod: adaptiveSl.slMethod,
      tpMethod: smartExitReport.tpMethod,
      marketValidation: input.marketValidation ?? null,
      newsBlackoutActive: Boolean(input.newsBlackout?.blackoutActive),
      goldIntelligence: input.goldIntelligence ?? null,
      tradeDecision,
      marketRegimeClass: regimeAssessment.regime,
      qualityGrade,
      alignmentStatus,
      conflictReport,
      riskManagement: riskReport,
      scenarios,
      falseSignalReport,
      ensembleReport,
      entryGatesReport,
      structuredReport,
      smartExitReport,
      slJustification,
      tpJustification: smartExitReport.exitReasoning.join(' '),
      whyThisTrade: `${alignmentStatus} (${regimeAssessment.regime}) with ${h1Dir} 1H direction, ${m15Dir} 15M setup, and ${m5Dir} 5M confirmation.`,
      whyThisEntry: `${entryType} entry @ $${entryPrice.toFixed(2)} confirmed by 5M execution trigger and ${tick.spreadPoints} pts spread.`,
      finalDecision: 'TRADE',
      v2EvidenceBreakdown: {
        trendAlignment: Math.min(20, confidenceBreakdown.h4DirectionScore ?? 15),
        marketStructure: Math.min(20, confidenceBreakdown.h1StructureScore ?? 15),
        liquidityConfirmation: Math.min(15, confidenceBreakdown.liquidityConditions + 5),
        entryConfirmation: Math.min(15, confidenceBreakdown.entryConfirmation),
        momentum: Math.min(10, (confidenceBreakdown.momentumScore ?? 5) + 5),
        riskReward: Math.min(10, confidenceBreakdown.riskReward),
        newsAndVolatility: Math.min(10, confidenceBreakdown.volatility + 5),
        total: confidenceBreakdown.total,
      },
      selectedStrategies: strategyRouterReport.selectedStrategies.map((s) => s.strategyId),
      strategyRouterReport,
      syncMatrix,
      smcIctReport,
      analysisMode,
      zoqiraState,
      twoEngineReport,
      signalStage: 'TRADE_CONFIRMED',
      developingSetup: null,
      premiumDiscountZone: pdGate.zone,
      dealingRange: pdGate.rangeHigh !== null && pdGate.rangeLow !== null && pdGate.equilibrium !== null
        ? { high: pdGate.rangeHigh, low: pdGate.rangeLow, equilibrium: pdGate.equilibrium, rangePct: pdGate.rangePct }
        : null,
      limitValidation,
      bestAvailableSetup: `${modules.M15.outputLabel} (${m15.marketCycle ?? 'SETUP'})`,
      nextRequiredConfirmation: 'All 3-TF (1H · 15M · 5M) SMC/ICT conditions aligned',
    };

    const setupScanner = scanTwelveSetupModels({
      symbol: 'XAUUSD',
      profile,
      livePrice: tick.bid,
      analyses,
      historicalSignals: xauHistory,
      newsRisk,
      now,
    });
    const threeMetricQuality = computeThreeMetricQuality({
      confluenceScore: confidenceBreakdown.total,
      historicalSignals: xauHistory,
      spreadValid,
      netRr1,
      pdZone: pdGate.zone,
      decision: candidateDecision,
    });

    const summary: ZodiceDecisionSummary = {
      timestamp: now,
      decision: candidateDecision,
      tradeDecision,
      marketDirection: candidateDecision === 'BUY' ? 'BULLISH' : candidateDecision === 'SELL' ? 'BEARISH' : 'NEUTRAL',
      hybridEngineStatus: {
        coreEngine: 'ACTIVE (4H → 1H → 30M → 15M → 5M SMC)',
        aiReasoning: input.aiReasoningConfigured
          ? 'Connected'
          : analysisMode === 'DATA UNAVAILABLE'
            ? 'Disabled'
            : 'Active (Local)',
        newsIntelligence: input.newsConditions.includes('unavailable') ? 'Delayed' : 'Connected',
        signalValidation: 'Passed',
      },
      marketRegime,
      marketRegimeClass: regimeAssessment.regime,
      alignmentStatus,
      alignmentScorePct,
      qualityGrade,
      timeframeStates: {
        D1: { role: 'Unused (5-TF 4H→5M)', trend: analyses.D1?.trend ?? 'UNKNOWN', bias: evaluatedTfs.d1Dir, timeframeState: modules.D1.timeframeState, summary: analyses.D1?.summary ?? 'Unused' },
        H4: { role: 'Swing Structure', trend: h4?.trend ?? 'UNKNOWN', bias: h4Dir, timeframeState: modules.H4.timeframeState, summary: h4?.summary ?? '4H Unavailable' },
        H1: { role: 'Primary Direction', trend: h1.trend, bias: h1Dir, timeframeState: modules.H1.timeframeState, summary: h1.summary },
        M30: { role: 'Structure Confirmation', trend: m30?.trend ?? 'UNKNOWN', bias: m30Dir, timeframeState: modules.M30.timeframeState, summary: m30?.summary ?? '30M Structure Confirmation' },
        M15: { role: 'Setup Detection', trend: m15.trend, bias: m15Dir, timeframeState: modules.M15.timeframeState, summary: m15.summary },
        M5: { role: 'Entry Confirmation', trend: m5.trend, bias: m5Dir, timeframeState: modules.M5.timeframeState, summary: m5.summary },
        M1: { role: 'Precision Entry', trend: m1?.trend ?? 'UNKNOWN', bias: m1Dir, timeframeState: modules.M1.timeframeState, summary: m1?.summary ?? '1M Unavailable' },
      },
      timeframeModules: modules,
      syncMatrix,
      bestAvailableSetup: signal.bestAvailableSetup,
      nextRequiredConfirmation: signal.nextRequiredConfirmation,
      conflictReport,
      riskManagement: riskReport,
      scenarios,
      falseSignalReport,
      ensembleReport,
      entryGatesReport,
      structuredReport,
      smartExitReport,
      entryQualityPassed: true,
      rejectionReasons: [],
      confidenceBreakdown,
      newsRisk,
      dataFeedStatus,
      explanation: signal.explanation,
      strategyRouterReport,
      smcIctReport,
      analysisMode,
      zoqiraState,
      twoEngineReport,
      signalStage: 'TRADE_CONFIRMED',
      developingSetup: null,
      premiumDiscountZone: pdGate.zone,
      dealingRange: pdGate.rangeHigh !== null && pdGate.rangeLow !== null && pdGate.equilibrium !== null
        ? { high: pdGate.rangeHigh, low: pdGate.rangeLow, equilibrium: pdGate.equilibrium, rangePct: pdGate.rangePct }
        : null,
      limitValidation,
      setupScanner,
      threeMetricQuality,
    };

    return { signal: attachLocalizedExplanation(signal, preferences.language), summary };
  }

  private static readonly MAX_SIGNAL_LIFETIME_MS = 60 * 60 * 1000;

  public expireUnreachedSignals(now = Date.now()): SignalRecord[] {
    const active = this.db.getActiveSignals('XAUUSD');
    const expired: SignalRecord[] = [];

    for (const sig of active) {
      if (sig.decision !== 'BUY' && sig.decision !== 'SELL') continue;
      if (sig.status !== 'CONFIRMED' && sig.status !== 'WATCHING' && sig.status !== 'ANALYZING') continue;

      const oneHourLimit = sig.createdAt + ZodiceIntelligenceEngine.MAX_SIGNAL_LIFETIME_MS;
      const effectiveExpiry = sig.expiresAt > 0 ? Math.min(sig.expiresAt, oneHourLimit) : oneHourLimit;

      if (now >= effectiveExpiry) {
        const reason = 'Signal expired automatically (unreached within 1 hour).';
        this.db.updateSignalStatus(sig.id, 'EXPIRED', reason);
        expired.push({ ...sig, status: 'EXPIRED', updatedAt: now, invalidationReason: reason });
      }
    }

    return expired;
  }

  public updateActiveSignals(tick: TickData, now = Date.now()): SignalRecord[] {
    const active = this.db.getActiveSignals('XAUUSD');
    const updated: SignalRecord[] = [];

    for (const sig of active) {
      if (sig.decision !== 'BUY' && sig.decision !== 'SELL') continue;

      // Once Full TP3 is reached, the trade is completely closed.
      if (sig.status === 'TP3 HIT') {
        continue;
      }

      const isBuy = sig.decision === 'BUY';
      const price = isBuy ? tick.bid : tick.ask;
      const oneHourLimit = sig.createdAt + ZodiceIntelligenceEngine.MAX_SIGNAL_LIFETIME_MS;
      const effectiveExpiry = sig.expiresAt > 0 ? Math.min(sig.expiresAt, oneHourLimit) : oneHourLimit;

      if (
        (sig.status === 'CONFIRMED' || sig.status === 'WATCHING' || sig.status === 'ANALYZING') &&
        now >= effectiveExpiry
      ) {
        const reason = 'Signal expired automatically (unreached within 1 hour).';
        this.db.updateSignalStatus(sig.id, 'EXPIRED', reason);
        updated.push({ ...sig, status: 'EXPIRED', updatedAt: now, invalidationReason: reason });
        continue;
      }

      if (sig.status === 'CONFIRMED') {
        // Early Target Execution: close immediately if price reaches TP2 or TP3 before entry fills
        const hitTp3BeforeFill =
          sig.tp3 > 0 && ((isBuy && price >= sig.tp3) || (!isBuy && price <= sig.tp3));
        const hitTp2BeforeFill =
          sig.tp2 > 0 && ((isBuy && price >= sig.tp2) || (!isBuy && price <= sig.tp2));
        const hitOnlyTp1BeforeFill =
          sig.tp2 <= 0 &&
          sig.tp3 <= 0 &&
          sig.tp1 > 0 &&
          ((isBuy && price >= sig.tp1) || (!isBuy && price <= sig.tp1));
        if (hitTp3BeforeFill || hitTp2BeforeFill || hitOnlyTp1BeforeFill) {
          const hitLabel = hitTp3BeforeFill ? 'TP3' : hitTp2BeforeFill ? 'TP2' : 'TP1';
          const reason = `${hitLabel} reached before pending entry filled; plan closed.`;
          this.db.updateSignalStatus(sig.id, 'CANCELLED', reason);
          updated.push({ ...sig, status: 'CANCELLED', updatedAt: now, invalidationReason: reason });
          continue;
        }
        const zoneLow = Math.min(sig.entryZoneLow, sig.entryZoneHigh);
        const zoneHigh = Math.max(sig.entryZoneLow, sig.entryZoneHigh);
        if (price >= zoneLow && price <= zoneHigh) {
          this.db.updateSignalStatus(sig.id, 'LIVE');
          updated.push({ ...sig, status: 'LIVE', updatedAt: now });
        }
        continue;
      }

      // After TP1 HIT or TP2 HIT: SL is disabled, keep tracking to Full TP3 (do not overwrite win status on expiry)
      if (sig.status === 'TP1 HIT' || sig.status === 'TP2 HIT') {
        if (now >= effectiveExpiry) continue;
        if (sig.tp3 > 0 && ((isBuy && price >= sig.tp3) || (!isBuy && price <= sig.tp3))) {
          const reason = 'Full TP3 reached — trade completed successfully.';
          this.db.updateSignalStatus(sig.id, 'TP3 HIT', reason);
          updated.push({ ...sig, status: 'TP3 HIT', updatedAt: now, invalidationReason: reason });
        } else if (
          sig.status === 'TP1 HIT' &&
          sig.tp2 > 0 &&
          ((isBuy && price >= sig.tp2) || (!isBuy && price <= sig.tp2))
        ) {
          const reason = 'TP2 reached — holding for Full TP3 (SL disabled).';
          this.db.updateSignalStatus(sig.id, 'TP2 HIT', reason);
          updated.push({ ...sig, status: 'TP2 HIT', updatedAt: now, invalidationReason: reason });
        }
        continue;
      }

      if (sig.status !== 'LIVE') continue;

      const hitTp3 = sig.tp3 > 0 && ((isBuy && price >= sig.tp3) || (!isBuy && price <= sig.tp3));
      const hitTp2 = sig.tp2 > 0 && ((isBuy && price >= sig.tp2) || (!isBuy && price <= sig.tp2));
      const hitTp1 = sig.tp1 > 0 && ((isBuy && price >= sig.tp1) || (!isBuy && price <= sig.tp1));
      const hitSl =
        sig.stopLoss > 0 && (isBuy ? price <= sig.stopLoss : price >= sig.stopLoss);

      if (hitTp3) {
        const reason = 'Full TP3 reached — trade completed successfully.';
        this.db.updateSignalStatus(sig.id, 'TP3 HIT', reason);
        updated.push({ ...sig, status: 'TP3 HIT', updatedAt: now, invalidationReason: reason });
      } else if (hitTp2) {
        const reason = 'TP2 reached — holding for Full TP3 (SL disabled).';
        this.db.updateSignalStatus(sig.id, 'TP2 HIT', reason);
        updated.push({ ...sig, status: 'TP2 HIT', updatedAt: now, invalidationReason: reason });
      } else if (hitTp1) {
        const reason = 'TP1 reached — SL disabled, holding for Full TP3.';
        this.db.updateSignalStatus(sig.id, 'TP1 HIT', reason);
        updated.push({ ...sig, status: 'TP1 HIT', updatedAt: now, invalidationReason: reason });
      } else if (hitSl) {
        const reason = 'Price hit Stop Loss.';
        this.db.updateSignalStatus(sig.id, 'STOP LOSS HIT', reason);
        updated.push({ ...sig, status: 'STOP LOSS HIT', updatedAt: now, invalidationReason: reason });
      }
    }

    return updated;
  }

  private computeInstitutionalConfidence(params: {
    d1?: TimeframeAnalysis | null;
    h4?: TimeframeAnalysis | null;
    h1: TimeframeAnalysis;
    m15: TimeframeAnalysis;
    m5: TimeframeAnalysis;
    h1Ind: IndicatorSnapshot | null;
    m15Ind: IndicatorSnapshot | null;
    m5Ind: IndicatorSnapshot | null;
    rr1: number;
    spreadValid: boolean;
    dataFeedStatus: TradingViewStatus['feedStatus'];
    isBuy: boolean;
    macroBias: MacroClassification;
    hasConflict: boolean;
    riskReport: RiskManagementReport;
  }): ConfidenceBreakdown {
    const dir = params.isBuy ? 'BULLISH' : 'BEARISH';

    // 1. 5-TF Alignment (D1, H4, H1, M15, M5) = up to 35 pts (7 pts per aligned TF, 3 pts if neutral)
    const tfList: Array<[string, TimeframeAnalysis | null | undefined]> = [
      ['D1', params.d1],
      ['H4', params.h4],
      ['H1', params.h1],
      ['M15', params.m15],
      ['M5', params.m5],
    ];
    let timeframeAgreement = 0;
    const tfLost: string[] = [];
    for (const [label, ana] of tfList) {
      if (!ana) {
        tfLost.push(`${label} missing`);
      } else if (ana.trend === dir) {
        timeframeAgreement += 7;
      } else if (ana.trend === 'RANGING') {
        timeframeAgreement += 3;
        tfLost.push(`${label} ranging`);
      } else {
        tfLost.push(`${label} opposing`);
      }
    }
    timeframeAgreement = Math.min(35, timeframeAgreement);
    const h4DirectionScore = Math.round(timeframeAgreement * 0.43);
    const h1StructureScore = timeframeAgreement - h4DirectionScore;

    // 2. 15M Setup = up to 25 pts
    let m15SetupScore = 10;
    const m15Lost: string[] = [];
    if (params.m15.orderBlocks.some((ob) => !ob.mitigated && ob.direction === dir)) m15SetupScore += 6;
    else m15Lost.push('no fresh OB');
    if (params.m15.fvgs.some((f) => f.direction === dir)) m15SetupScore += 5;
    else m15Lost.push('no FVG');
    if (params.m15.displacementDetected && params.m15.displacementDirection === dir) m15SetupScore += 4;
    else m15Lost.push('no displacement');
    m15SetupScore = Math.min(25, m15SetupScore);

    // 3. 5M Entry = up to 20 pts
    let m5EntryScore = 8;
    const m5Lost: string[] = [];
    if (params.m5.structureBreaks.some((b) => b.direction === dir)) m5EntryScore += 5;
    else m5Lost.push('no 5M BOS/CHoCH');
    if (params.m5.patterns.some((p) => p.direction === dir)) m5EntryScore += 4;
    else m5Lost.push('no 5M pattern');
    if (params.m5.displacementDetected || params.m5Ind?.emaAlignment === dir) m5EntryScore += 3;
    else m5Lost.push('no 5M momentum');
    m5EntryScore = Math.min(20, m5EntryScore);

    // 4. Liquidity Evidence = up to 5 pts
    let liquidityConditions = 1;
    if (params.m15.liquidityLevels.some((l) => l.swept)) liquidityConditions += 2;
    if (params.h1.liquidityLevels.some((l) => l.swept)) liquidityConditions += 2;
    liquidityConditions = Math.min(5, liquidityConditions);

    // 5. Momentum Confirmation = up to 5 pts
    let momentumScore = 1;
    const m15MomMatch =
      (params.isBuy && (params.m15.momentum === 'BULLISH' || params.m15.momentum === 'STRONG_BULL')) ||
      (!params.isBuy && (params.m15.momentum === 'BEARISH' || params.m15.momentum === 'STRONG_BEAR'));
    if (m15MomMatch) momentumScore += 2;
    if ((params.m15Ind?.adx?.adx ?? 18) >= 18) momentumScore += 2;
    momentumScore = Math.min(5, momentumScore);

    // 6. Risk/Reward = up to 5 pts
    let riskExecutionScore = 1;
    if (params.rr1 >= 2.0) riskExecutionScore = 5;
    else if (params.rr1 >= 1.6) riskExecutionScore = 4;
    else if (params.rr1 >= 1.5) riskExecutionScore = 3;

    // 7. Market Conditions = up to 5 pts
    let marketConditionScore = 1;
    if (params.spreadValid) marketConditionScore += 2;
    if (params.riskReport.approved && (params.m15.volatility === 'NORMAL' || params.m15.volatility === 'HIGH')) {
      marketConditionScore += 2;
    }
    marketConditionScore = Math.min(5, marketConditionScore);

    // 8. Data Quality = up to 5 pts
    const dataQuality = params.dataFeedStatus === 'LIVE' ? 5 : params.dataFeedStatus === 'STALE' ? 2 : 0;

    // Strict sum of earned component points (clamped 0..100)
    const total = Math.min(
      100,
      timeframeAgreement +
        m15SetupScore +
        m5EntryScore +
        liquidityConditions +
        momentumScore +
        riskExecutionScore +
        marketConditionScore +
        dataQuality
    );

    const scoreReasons: Record<string, string> = {
      '5-TF Align': tfLost.length > 0 ? tfLost.join(', ') : 'All 5 TFs aligned',
      '15M Setup': m15Lost.length > 0 ? m15Lost.join(', ') : 'OB + FVG + displacement',
      '5M Entry': m5Lost.length > 0 ? m5Lost.join(', ') : '5M trigger confirmed',
      Liquidity: liquidityConditions >= 5 ? 'H1 + M15 sweeps' : 'Partial sweep evidence',
      Momentum: momentumScore >= 5 ? 'Momentum + ADX aligned' : 'Moderate momentum',
      'R:R': params.rr1 >= 1.5 ? `Net 1:${params.rr1.toFixed(2)}` : 'Below 1:1.5R',
      Conditions: params.spreadValid ? 'Spread & volatility OK' : 'Spread/volatility caution',
      Data: dataQuality === 5 ? 'Live 5-TF feed' : `Feed ${params.dataFeedStatus}`,
    };

    const qualityGrade = classifySignalQuality(total);

    return {
      timeframeAgreement,
      structureQuality: m15SetupScore,
      trendStrength: h4DirectionScore,
      entryConfirmation: m5EntryScore,
      liquidityConditions,
      volatility: marketConditionScore,
      riskReward: riskExecutionScore,
      dataQuality,
      total,
      h4DirectionScore,
      h1StructureScore,
      m15SetupScore,
      m5EntryScore,
      riskExecutionScore,
      momentumScore,
      marketConditionScore,
      qualityGrade,
      scoreReasons,
    };
  }

  private buildStructuredReport(params: {
    tick: TickData | null;
    tvStatus: TradingViewStatus;
    modules: Record<Timeframe, TimeframeModuleOutput>;
    marketRegimeClass: MarketRegimeClass;
    alignmentStatus: string;
    confidenceBreakdown: ConfidenceBreakdown;
    m30: TimeframeAnalysis | null;
    m15: TimeframeAnalysis | null;
    newsRisk: 'LOW' | 'MEDIUM' | 'HIGH' | 'EXTREME';
    tradeDecision: TradeDecision;
    entryType?: EntryType;
    entryPrice?: number;
    finalStopLoss?: number;
    tp1?: number;
    tp2?: number;
    tp3?: number;
    rr1?: number;
    rr2?: number;
    rr3?: number;
    confirmationRequired: string;
    invalidationLevel: string;
    riskReport?: RiskManagementReport;
    conflictReport?: ConflictReport;
    scenarios?: PredictiveScenarios;
    falseSignalReport?: FalseSignalReport;
    now: number;
  }): StructuredAnalysisReport {
    const marketPrice = params.tick ? `$${params.tick.bid.toFixed(2)} (Ask $${params.tick.ask.toFixed(2)} · Spread ${params.tick.spreadPoints} pts)` : 'DATA UNAVAILABLE';
    const dataStatus = `${params.tvStatus.feedStatus} (${params.tvStatus.state})`;
    const lastUpdate = new Date(params.now).toISOString();
    const qGrade = params.confidenceBreakdown.qualityGrade ?? classifySignalQuality(params.confidenceBreakdown.total);
    const sweptCount = params.m15?.liquidityLevels.filter((l) => l.swept).length ?? 0;
    const liquidityStr = params.m15
      ? `${params.m15.liquidityLevels.length} zones (${sweptCount} swept)`
      : 'Unavailable';

    const strongestConf =
      params.modules.H1.confirmationStatus === 'CONFIRMED' && params.modules.M15.confirmationStatus === 'CONFIRMED'
        ? `1H + 15M synchronized ${params.modules.H1.outputLabel} with ${params.modules.M15.outputLabel}`
        : params.modules.M15.details;
    const biggestRisk =
      params.falseSignalReport?.triggers[0] ||
      params.falseSignalReport?.warnings[0] ||
      params.conflictReport?.reason ||
      (params.newsRisk !== 'LOW' ? `USD News Risk (${params.newsRisk})` : 'Standard intraday XAUUSD spread/volatility fluctuation');

    const aiReasoning: string[] = [
      `1. Market Context: ${params.marketRegimeClass} — ${params.alignmentStatus}.`,
      `2. 1H Direction (${params.modules.H1.outputLabel}): ${params.modules.H1.details}.`,
      `3. 15M Setup (${params.modules.M15.outputLabel}): ${params.modules.M15.details}.`,
      `4. 5M Entry (${params.modules.M5.outputLabel}): ${params.modules.M5.details}.`,
      `5. 1M Precision (${params.modules.M1.outputLabel}): ${params.modules.M1.details}.`,
      `6. Liquidity Map: ${liquidityStr} — ${params.m15?.liquidityLevels.slice(-2).map((l) => l.label).join(', ') || 'Scanning'}.`,
      `7. Strongest Confirmation: ${strongestConf} | Biggest Risk: ${biggestRisk}.`,
      `8. Why ${params.tradeDecision}: Intelligence Score ${params.confidenceBreakdown.total}/100 (${qGrade}). Invalidation: ${params.invalidationLevel}.`,
    ];

    const entryStr =
      params.entryPrice && params.entryPrice > 0
        ? `${params.entryPrice.toFixed(2)} (${params.entryType ?? 'MARKET'})`
        : 'N/A (Waiting)';
    const slStr = params.finalStopLoss && params.finalStopLoss > 0 ? params.finalStopLoss.toFixed(2) : 'N/A';
    const tp1Str = params.tp1 && params.tp1 > 0 ? `${params.tp1.toFixed(2)} (${params.rr1 ?? 0}R)` : 'N/A';
    const tp2Str = params.tp2 && params.tp2 > 0 ? `${params.tp2.toFixed(2)} (${params.rr2 ?? 0}R)` : 'N/A';
    const tp3Str = params.tp3 && params.tp3 > 0 ? `${params.tp3.toFixed(2)} (${params.rr3 ?? 0}R)` : 'N/A';
    const rrStr =
      params.rr1 && params.rr1 > 0
        ? `1:${params.rr1} (TP2 1:${params.rr2 ?? 0} / TP3 1:${params.rr3 ?? 0})${
            params.riskReport ? ` · Lot ${params.riskReport.recommendedLotSize} (${params.riskReport.riskPercent}% risk)` : ''
          }`
        : 'N/A';

    const overallBias = params.modules.H1.outputLabel;
    const marketStructure = params.m15?.structureBreaks[params.m15.structureBreaks.length - 1]?.description ?? params.modules.M15.marketStructure;
    const momentum = params.m15?.momentum ?? 'NEUTRAL';
    const volatility = params.m15?.volatility ?? 'NORMAL';

    const formattedText = [
      'ZODICE AI — LIVE 4-TIMEFRAME XAUUSD ANALYSIS',
      `MARKET PRICE: ${marketPrice}`,
      `DATA STATUS: ${dataStatus}`,
      `LAST UPDATE: ${lastUpdate}`,
      '',
      `1H DIRECTION: ${params.modules.H1.outputLabel}`,
      `15M SETUP: ${params.modules.M15.outputLabel}`,
      `5M ENTRY: ${params.modules.M5.outputLabel}`,
      `1M PRECISION: ${params.modules.M1.outputLabel}`,
      '',
      `OVERALL BIAS: ${overallBias}`,
      `MARKET REGIME: ${params.marketRegimeClass}`,
      `4-TF ALIGNMENT: ${params.alignmentStatus}`,
      `SIGNAL QUALITY: ${params.confidenceBreakdown.total}/100 (${qGrade})`,
      '',
      `MARKET STRUCTURE: ${marketStructure}`,
      `LIQUIDITY: ${liquidityStr}`,
      `MOMENTUM: ${momentum}`,
      `VOLATILITY: ${volatility}`,
      `NEWS RISK: ${params.newsRisk}`,
      '',
      `TRADE DECISION: ${params.tradeDecision}`,
      `ENTRY PRICE: ${entryStr}`,
      `STOP LOSS: ${slStr}`,
      `TAKE PROFIT 1: ${tp1Str}`,
      `TAKE PROFIT 2: ${tp2Str}`,
      `TAKE PROFIT 3: ${tp3Str}`,
      `RISK/REWARD: ${rrStr}`,
      '',
      ...(params.scenarios
        ? [
            `PRIMARY SCENARIO (${params.scenarios.primary.probabilityPct}%): ${params.scenarios.primary.title} — ${params.scenarios.primary.targetOrTrigger}`,
            `ALTERNATIVE SCENARIO (${params.scenarios.alternative.probabilityPct}%): ${params.scenarios.alternative.title} — ${params.scenarios.alternative.targetOrTrigger}`,
            `INVALIDATION SCENARIO (${params.scenarios.invalidation.probabilityPct}%): ${params.scenarios.invalidation.title} — ${params.scenarios.invalidation.targetOrTrigger}`,
            '',
          ]
        : []),
      `CONFIRMATION REQUIRED: ${params.confirmationRequired}`,
      `INVALIDATION LEVEL: ${params.invalidationLevel}`,
      '',
      'AI REASONING:',
      ...aiReasoning,
    ].join('\n');

    return {
      marketPrice,
      dataStatus,
      lastUpdate,
      h4Direction: params.modules.H4.outputLabel,
      h1Structure: params.modules.H1.outputLabel,
      m30Structure: params.modules.M30.outputLabel,
      m15Setup: params.modules.M15.outputLabel,
      m5Entry: params.modules.M5.outputLabel,
      m1Precision: params.modules.M1.outputLabel,
      overallBias,
      marketRegime: params.marketRegimeClass,
      fourTfAlignment: params.alignmentStatus,
      signalQuality: `${params.confidenceBreakdown.total}/100 (${qGrade})`,
      marketStructure,
      liquidity: liquidityStr,
      momentum,
      volatility,
      newsRisk: params.newsRisk,
      tradeDecision: params.tradeDecision,
      entryPrice: entryStr,
      stopLoss: slStr,
      takeProfit1: tp1Str,
      takeProfit2: tp2Str,
      takeProfit3: tp3Str,
      riskReward: rrStr,
      confirmationRequired: params.confirmationRequired,
      invalidationLevel: params.invalidationLevel,
      aiReasoning,
      formattedText,
    };
  }

  private buildWaitResult(params: {
    input: ZodiceEvaluationInput;
    tradeDecision: TradeDecision;
    marketRegime: ZodiceDecisionSummary['marketRegime'];
    marketRegimeClass: MarketRegimeClass;
    alignmentStatus: string;
    modules: Record<Timeframe, TimeframeModuleOutput>;
    strategyRouterReport?: ReturnType<typeof routeStrategies>;
    conflictReport?: ConflictReport;
    smcIctReport?: SmcIctReport;
    riskManagement?: RiskManagementReport;
    falseSignalReport?: FalseSignalReport;
    ensembleReport?: MultiModelEnsembleReport;
    entryGatesReport?: EntryQualityGatesReport;
    missingConfirmations: string[];
    conflictingFactors: string[];
    riskWarnings: string[];
    rejectionReasons: string[];
    explanation: string;
    now: number;
  }): ZodiceEvaluationResult {
    const { tvStatus, tick, analyses, newsRisk, newsConditions, macroBias, preferences } =
      params.input;
    const m15Mod = params.modules.M15;
    const m5Mod = params.modules.M5;

    // Evaluate all 5 canonical timeframes (D1, H4, H1, M15, M5) independently — never gate on deleted M30
    const tfEntries: Array<[Timeframe, TimeframeAnalysis | null]> = [
      ['D1', analyses.D1],
      ['H4', analyses.H4],
      ['H1', analyses.H1],
      ['M15', analyses.M15],
      ['M5', analyses.M5],
    ];
    const bullCount = tfEntries.filter(([, a]) => a?.trend === 'BULLISH').length;
    const bearCount = tfEntries.filter(([, a]) => a?.trend === 'BEARISH').length;
    const dominantDir: 'BULLISH' | 'BEARISH' = bullCount >= bearCount ? 'BULLISH' : 'BEARISH';

    let timeframeAgreement = 0;
    const tfLost: string[] = [];
    for (const [tf, ana] of tfEntries) {
      if (!ana) {
        tfLost.push(`${tf} missing`);
      } else if (ana.trend === dominantDir) {
        timeframeAgreement += 7;
      } else if (ana.trend === 'RANGING') {
        timeframeAgreement += 3;
        tfLost.push(`${tf} ranging`);
      } else {
        tfLost.push(`${tf} opposing`);
      }
    }
    timeframeAgreement = Math.min(35, timeframeAgreement);
    const h4DirectionScore = Math.round(timeframeAgreement * 0.43);
    const h1StructureScore = timeframeAgreement - h4DirectionScore;

    const m15SetupScore = analyses.M15
      ? m15Mod.outputLabel !== 'NO SETUP'
        ? 16
        : analyses.M15.orderBlocks.length > 0 || analyses.M15.fvgs.length > 0
          ? 8
          : 4
      : 0;
    const m5EntryScore = analyses.M5
      ? m5Mod.outputLabel === 'BUY ENTRY' || m5Mod.outputLabel === 'SELL ENTRY'
        ? 14
        : analyses.M5.structureBreaks.length > 0
          ? 6
          : 3
      : 0;
    const liquidityConditions = analyses.M15?.liquidityLevels.some((l) => l.swept)
      ? 5
      : analyses.M15?.liquidityLevels.length
        ? 2
        : 0;
    const momentumScore =
      analyses.M15 && analyses.M15.momentum !== 'NEUTRAL'
        ? 4
        : analyses.M15
          ? 1
          : 0;
    const riskExecutionScore = 0; // WAIT / no active R:R trade plan yet
    const marketConditionScore = tick
      ? tick.spreadPoints <= preferences.maxSpreadPoints
        ? 4
        : 1
      : 0;
    const hasCoreTfs = Boolean(analyses.H1 && analyses.M15 && analyses.M5);
    const dataQuality =
      hasCoreTfs && tvStatus.feedStatus === 'LIVE'
        ? 5
        : hasCoreTfs && tvStatus.feedStatus === 'STALE'
          ? 2
          : 0;

    // Confidence MUST equal the exact sum of earned component points (0..100)
    const partialTotal = Math.min(
      100,
      timeframeAgreement +
        m15SetupScore +
        m5EntryScore +
        liquidityConditions +
        momentumScore +
        riskExecutionScore +
        marketConditionScore +
        dataQuality
    );

    const scoreReasons: Record<string, string> = {
      '5-TF Align': tfLost.length > 0 ? tfLost.join(', ') : 'All 5 TFs aligned',
      '15M Setup': !analyses.M15 ? 'M15 missing' : m15SetupScore >= 16 ? 'Setup zone detected' : 'Waiting for setup',
      '5M Entry': !analyses.M5 ? 'M5 missing' : m5EntryScore >= 14 ? '5M trigger ready' : 'Waiting for 5M entry',
      Liquidity: liquidityConditions >= 5 ? 'Sweep confirmed' : liquidityConditions > 0 ? 'Levels mapped, no sweep' : 'No data',
      Momentum: momentumScore >= 4 ? 'Directional momentum' : 'Neutral momentum',
      'R:R': 'No executable trade plan (WAIT)',
      Conditions: !tick ? 'No live tick' : tick.spreadPoints <= preferences.maxSpreadPoints ? 'Spread OK' : 'Spread elevated',
      Data: dataQuality === 5 ? 'Live 5-TF feed' : dataQuality === 2 ? 'Stale feed' : 'Missing H1/M15/M5 data',
    };

    const emptyConf: ConfidenceBreakdown = {
      timeframeAgreement,
      structureQuality: m15SetupScore,
      trendStrength: h4DirectionScore,
      entryConfirmation: m5EntryScore,
      liquidityConditions,
      volatility: marketConditionScore,
      riskReward: riskExecutionScore,
      dataQuality,
      total: partialTotal,
      h4DirectionScore,
      h1StructureScore,
      m15SetupScore,
      m5EntryScore,
      riskExecutionScore,
      momentumScore,
      marketConditionScore,
      qualityGrade: 'NO TRADE',
      scoreReasons,
    };

    const scenarios =
      tick && analyses.H1 && analyses.M30 && analyses.M15
        ? this.scenarioEngine.generate({
            livePrice: tick.bid,
            h1: analyses.H1,
            m30: analyses.M30,
            m15: analyses.M15,
            m5: analyses.M5,
            indicators: params.input.indicators,
            regime: params.marketRegimeClass,
            conflict: params.conflictReport ?? {
              hasConflict: false,
              dominantDirection: 'NEUTRAL',
              conflictingTimeframes: [],
              classification: 'ALIGNED',
              reason: '',
              confirmationRequired: '',
              invalidationConditions: '',
            },
            decision: 'WAIT',
          })
        : undefined;

    const structuredReport = this.buildStructuredReport({
      tick,
      tvStatus,
      modules: params.modules,
      marketRegimeClass: params.marketRegimeClass,
      alignmentStatus: params.alignmentStatus,
      confidenceBreakdown: emptyConf,
      m30: analyses.M30,
      m15: analyses.M15,
      newsRisk,
      tradeDecision: params.tradeDecision,
      confirmationRequired:
        params.conflictReport?.confirmationRequired ||
        params.missingConfirmations.join(', ') ||
        '4-TF Alignment & Risk Clearance',
      invalidationLevel: params.conflictReport?.invalidationConditions || 'N/A',
      riskReport: params.riskManagement,
      conflictReport: params.conflictReport,
      scenarios,
      falseSignalReport: params.falseSignalReport,
      now: params.now,
    });

    const waitRouter =
      params.strategyRouterReport ??
      routeStrategies({
        market: 'XAUUSD',
        dataQuality: tvStatus.feedStatus,
        newsRisk,
        analyses,
        indicators: params.input.indicators,
        livePrice: tick?.bid ?? 0,
      });

    const primaryWaitDir =
      params.modules.H1.direction !== 'WAIT'
        ? params.modules.H1.direction
        : params.modules.M15.direction !== 'WAIT'
          ? params.modules.M15.direction
          : 'WAIT';
    const syncMatrix = buildSixTfSyncMatrix({ modules: params.modules, routerReport: waitRouter });
    const alignCount =
      primaryWaitDir === 'WAIT'
        ? 0
        : ACTIVE_FIVE_TIMEFRAMES.filter((tf) => params.modules[tf]?.direction === primaryWaitDir).length;
    const alignmentScorePct = Math.round((alignCount / ACTIVE_FIVE_TIMEFRAMES.length) * 100);
    const waitDr = analyses.M15?.premiumDiscount ?? analyses.H1?.premiumDiscount ?? analyses.H4?.premiumDiscount ?? null;
    const waitObs = (analyses.M15?.orderBlocks ?? []).filter(
      (ob) => !ob.mitigated && (primaryWaitDir === 'WAIT' || ob.direction === (primaryWaitDir === 'BUY' ? 'BULLISH' : 'BEARISH'))
    );
    const waitFvgs = (analyses.M15?.fvgs ?? []).filter(
      (f) => primaryWaitDir === 'WAIT' || f.direction === (primaryWaitDir === 'BUY' ? 'BULLISH' : 'BEARISH')
    );
    const waitLimitValidation = validateLimitEntryZone({
      direction: primaryWaitDir,
      obs: waitObs,
      fvgs: waitFvgs,
      equilibrium: waitDr?.equilibrium ?? null,
      rangeHigh: waitDr?.rangeHigh ?? null,
      rangeLow: waitDr?.rangeLow ?? null,
    });
    const smcIctReport =
      params.smcIctReport ??
      evaluateSmcIctConfluence(
        primaryWaitDir,
        analyses
      );
    const bestAvailableSetup = `${params.modules.M15.outputLabel} (1H: ${params.modules.H1.outputLabel})`;
    const nextRequiredConfirmation =
      waitLimitValidation.finalEligibility === 'BLOCKED'
        ? `${waitLimitValidation.statusCode}: ${waitLimitValidation.reason}`
        : !smcIctReport.passed && smcIctReport.missing.length > 0
          ? `Awaiting SMC/ICT: ${smcIctReport.missing.join(' + ')}`
          : params.missingConfirmations[0] ||
            'WAIT — ENTRY CONFIRMATION (5M trigger & 1:1.5+ R:R)';
    const currentWaitReason = params.rejectionReasons[0] || params.explanation;

    const signal: SignalRecord = {
      id: `zod_${params.now}_${Math.random().toString(36).slice(2, 7)}`,
      symbol: 'XAUUSD',
      decision: 'WAIT',
      status: 'WATCHING',
      livePrice: tick?.bid ?? 0,
      createdAt: params.now,
      updatedAt: params.now,
      expiresAt: params.now + Math.min(preferences.signalExpirationMinutes || 60, 60) * 60 * 1000,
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
      invalidationReason: params.rejectionReasons.join('; ') || null,
      confidenceScore: emptyConf.total,
      evidenceScore: emptyConf.total,
      confidenceBreakdown: emptyConf,
      fourTfConfirmation: {
        D1: params.modules.D1.direction,
        H4: params.modules.H4.direction,
        H1: params.modules.H1.direction,
        M30: params.modules.M30.direction,
        M15: params.modules.M15.direction,
        M5: params.modules.M5.direction,
        M1: params.modules.M1.direction,
      },
      sixTfConfirmation: {
        D1: params.modules.D1.direction,
        H4: params.modules.H4.direction,
        H1: params.modules.H1.direction,
        M30: params.modules.M30.direction,
        M15: params.modules.M15.direction,
        M5: params.modules.M5.direction,
        M1: params.modules.M1.direction,
      },
      entryQualityPassed: false,
      rejectionReasons: params.rejectionReasons,
      missingConfirmations: params.missingConfirmations,
      conflictingFactors: params.conflictingFactors,
      dataQuality: tvStatus.feedStatus,
      riskWarnings: params.riskWarnings,
      h4Summary: analyses.H4?.summary ?? '4H unavailable',
      h1Summary: analyses.H1?.summary ?? '1H unavailable',
      m30Summary: analyses.M30?.summary ?? '30M unavailable',
      m15Summary: analyses.M15?.summary ?? '15M unavailable',
      m5Summary: analyses.M5?.summary ?? '5M unavailable',
      m1Summary: analyses.M1?.summary ?? '1M unavailable',
      newsConditions,
      macroBias,
      spreadAtCreation: tick?.spread ?? 0,
      spreadValid: tick ? tick.spreadPoints <= preferences.maxSpreadPoints : false,
      explanation: params.explanation,
      tradeDecision: params.tradeDecision,
      marketRegimeClass: params.marketRegimeClass,
      qualityGrade: 'NO TRADE',
      alignmentStatus: params.alignmentStatus,
      conflictReport: params.conflictReport,
      riskManagement: params.riskManagement,
      scenarios,
      falseSignalReport: params.falseSignalReport,
      ensembleReport:
        params.ensembleReport ??
        this.ensembleEngine.evaluate({
          analyses,
          indicators: params.input.indicators,
          regime: params.marketRegimeClass,
          macroBias,
          newsRisk,
        }),
      entryGatesReport:
        params.entryGatesReport ??
        this.entryValidator.validate({
          tvStatus,
          tick,
          m15HasValidSetup: params.modules.M15.outputLabel !== 'NO SETUP',
          m5HasEntryTrigger:
            params.modules.M5.outputLabel === 'BUY ENTRY' || params.modules.M5.outputLabel === 'SELL ENTRY',
          stopLoss: 0,
          rr1: 0,
          minRiskReward: preferences.minRiskReward,
          spreadValid: tick ? tick.spreadPoints <= preferences.maxSpreadPoints : false,
          newsRisk,
          riskReport: params.riskManagement,
        }),
      structuredReport,
      syncMatrix,
      bestAvailableSetup,
      nextRequiredConfirmation,
      currentWaitReason,
      strategyRouterReport: waitRouter,
      smcIctReport,
    };

    const waitHistory = this.db.getSignals(200, 'XAUUSD');
    const waitPd = evaluatePremiumDiscountGate({
      decision: 'WAIT',
      entryPrice: tick?.bid ?? 0,
      analyses,
    });
    const waitScanner = scanTwelveSetupModels({
      symbol: 'XAUUSD',
      profile: preferences.activityProfile ?? 'HIGH_ACTIVITY',
      livePrice: tick?.bid ?? 0,
      analyses,
      historicalSignals: waitHistory,
      newsRisk,
      now: params.now,
    });
    const waitThreeMetric = computeThreeMetricQuality({
      confluenceScore: emptyConf.total,
      historicalSignals: waitHistory,
      spreadValid: tick ? tick.spreadPoints <= preferences.maxSpreadPoints : false,
      netRr1: 0,
      pdZone: waitPd.zone,
      decision: 'WAIT',
    });

    const topConfirmed = waitLimitValidation.finalEligibility === 'READY' ? (waitScanner.confirmed[0] ?? null) : null;
    const topWatch = waitScanner.watchlist[0] ?? null;
    const activeCand = topConfirmed ?? topWatch;
    const waitStage =
      waitLimitValidation.finalEligibility === 'READY' && topConfirmed
        ? 'SETUP_CONFIRMED'
        : 'EARLY_SETUP';
    const developingSetup =
      activeCand && activeCand.direction !== 'NEUTRAL' && activeCand.entryZone
        ? {
            stage: waitStage as 'EARLY_SETUP' | 'SETUP_CONFIRMED',
            direction: activeCand.direction,
            setupType: activeCand.name,
            zoneLow: activeCand.entryZone.low,
            zoneHigh: activeCand.entryZone.high,
            obFvgConfluence: smcIctReport.hasOrderBlock && smcIctReport.hasFvg,
            reason: activeCand.reason,
            remainingConfirmation: nextRequiredConfirmation,
          }
        : null;

    const waitAnalysisMode =
      tvStatus.feedStatus === 'DISCONNECTED' || tvStatus.feedStatus === 'STALE' || !tick
        ? 'DATA UNAVAILABLE'
        : params.input.aiReasoningConfigured
          ? 'AI-ENHANCED ANALYSIS'
          : 'LOCAL ANALYSIS';
    const waitTwoEngine = evaluateTwoIndependentEngines({
      h1: analyses.H1,
      m15: analyses.M15,
      m5: analyses.M5,
      smcIct: smcIctReport,
      candidateDecision: 'WAIT',
      rrValid: false,
    });
    const waitZoqiraState =
      waitLimitValidation.finalEligibility === 'BLOCKED' && primaryWaitDir !== 'WAIT'
        ? ('WAITING FOR ENTRY' as const)
        : waitStage === 'SETUP_CONFIRMED'
          ? ('SETUP CONFIRMED' as const)
          : developingSetup
            ? ('WAITING FOR ENTRY' as const)
            : ('WATCHLIST' as const);

    const waitDirection: ZodiceDecisionSummary['marketDirection'] =
      analyses.H1?.trend === 'RANGING'
        ? 'RANGING'
        : params.modules.H1.direction === 'BUY' || analyses.H1?.trend === 'BULLISH'
          ? 'BULLISH'
          : params.modules.H1.direction === 'SELL' || analyses.H1?.trend === 'BEARISH'
            ? 'BEARISH'
            : 'NEUTRAL';

    const summary: ZodiceDecisionSummary = {
      timestamp: params.now,
      decision: 'WAIT',
      tradeDecision: params.tradeDecision,
      marketDirection: waitDirection,
      hybridEngineStatus: {
        coreEngine:
          waitAnalysisMode === 'DATA UNAVAILABLE'
            ? 'PAUSED (DATA UNAVAILABLE)'
            : 'ACTIVE (4H → 1H → 30M → 15M → 5M SMC)',
        aiReasoning: params.input.aiReasoningConfigured
          ? 'Connected'
          : waitAnalysisMode === 'DATA UNAVAILABLE'
            ? 'Disabled'
            : 'Active (Local)',
        newsIntelligence: params.input.newsConditions.includes('unavailable') ? 'Delayed' : 'Connected',
        signalValidation: params.tradeDecision === 'NO TRADE' ? 'Rejected' : 'Waiting',
      },
      analysisMode: waitAnalysisMode,
      zoqiraState: waitZoqiraState,
      twoEngineReport: waitTwoEngine,
      signalStage: waitStage,
      developingSetup,
      marketRegime: params.marketRegime,
      marketRegimeClass: params.marketRegimeClass,
      alignmentStatus: params.alignmentStatus,
      alignmentScorePct,
      qualityGrade: 'NO TRADE',
      timeframeStates: {
        D1: {
          role: 'Unused (5-TF 4H→5M)',
          trend: analyses.D1?.trend ?? 'UNKNOWN',
          bias: params.modules.D1.direction,
          timeframeState: params.modules.D1.timeframeState,
          summary: analyses.D1?.summary ?? 'Unused',
        },
        H4: {
          role: 'Swing Structure',
          trend: analyses.H4?.trend ?? 'UNKNOWN',
          bias: params.modules.H4.direction,
          timeframeState: params.modules.H4.timeframeState,
          summary: analyses.H4?.summary ?? 'Unavailable',
        },
        H1: {
          role: 'Primary Direction',
          trend: analyses.H1?.trend ?? 'UNKNOWN',
          bias: params.modules.H1.direction,
          timeframeState: params.modules.H1.timeframeState,
          summary: analyses.H1?.summary ?? 'Unavailable',
        },
        M30: {
          role: 'Structure Confirmation',
          trend: analyses.M30?.trend ?? 'UNKNOWN',
          bias: params.modules.M30.direction,
          timeframeState: params.modules.M30.timeframeState,
          summary: analyses.M30?.summary ?? 'Unavailable',
        },
        M15: {
          role: 'Setup Detection',
          trend: analyses.M15?.trend ?? 'UNKNOWN',
          bias: params.modules.M15.direction,
          timeframeState: params.modules.M15.timeframeState,
          summary: analyses.M15?.summary ?? 'Unavailable',
        },
        M5: {
          role: 'Entry Confirmation',
          trend: analyses.M5?.trend ?? 'UNKNOWN',
          bias: params.modules.M5.direction,
          timeframeState: params.modules.M5.timeframeState,
          summary: analyses.M5?.summary ?? 'Unavailable',
        },
        M1: {
          role: 'Precision Entry',
          trend: analyses.M1?.trend ?? 'UNKNOWN',
          bias: params.modules.M1.direction,
          timeframeState: params.modules.M1.timeframeState,
          summary: analyses.M1?.summary ?? 'Unavailable',
        },
      },
      timeframeModules: params.modules,
      syncMatrix,
      limitValidation: waitLimitValidation,
      bestAvailableSetup,
      nextRequiredConfirmation,
      currentWaitReason,
      conflictReport: params.conflictReport,
      riskManagement: params.riskManagement,
      scenarios,
      falseSignalReport: params.falseSignalReport,
      ensembleReport: signal.ensembleReport,
      entryGatesReport: signal.entryGatesReport,
      structuredReport,
      entryQualityPassed: false,
      rejectionReasons: params.rejectionReasons,
      confidenceBreakdown: emptyConf,
      newsRisk,
      dataFeedStatus: tvStatus.feedStatus,
      explanation: params.explanation,
      strategyRouterReport: waitRouter,
      smcIctReport,
      premiumDiscountZone: waitPd.zone,
      dealingRange: waitPd.rangeHigh !== null && waitPd.rangeLow !== null && waitPd.equilibrium !== null
        ? { high: waitPd.rangeHigh, low: waitPd.rangeLow, equilibrium: waitPd.equilibrium, rangePct: waitPd.rangePct }
        : null,
      setupScanner: waitScanner,
      threeMetricQuality: waitThreeMetric,
    };

    return { signal: attachLocalizedExplanation(signal, preferences.language), summary };
  }
}
