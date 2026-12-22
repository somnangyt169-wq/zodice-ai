export type MarketSymbol = 'XAUUSD';

export type AppLanguage = 'en' | 'km';

export type Timeframe = 'D1' | 'H4' | 'H1' | 'M30' | 'M15' | 'M5' | 'M1';

export const ALL_TIMEFRAMES: Timeframe[] = ['H4', 'H1', 'M30', 'M15', 'M5'];

export const ACTIVE_THREE_TIMEFRAMES: Timeframe[] = ['H4', 'H1', 'M30', 'M15', 'M5'];

export const ACTIVE_FIVE_TIMEFRAMES: Timeframe[] = ['H4', 'H1', 'M30', 'M15', 'M5'];

export const ACTIVE_FOUR_TIMEFRAMES: Timeframe[] = ['H4', 'H1', 'M30', 'M15', 'M5'];

export interface SmcDetectionItem {
  key: string;
  name: string;
  detected: boolean;
  direction: 'BULLISH' | 'BEARISH' | 'NEUTRAL';
  priceRange: { low: number; high: number } | null;
  timeframe: Timeframe;
  confirmationStatus: 'CONFIRMED' | 'PROVISIONAL' | 'MITIGATED' | 'UNAVAILABLE';
  invalidationCondition: string;
  timestamp: number;
  evidenceStrength: number; // 0-100
  detail: string;
}

export interface IctKillZoneInfo {
  activeKillZone: 'LONDON_KZ' | 'NY_AM_KZ' | 'NY_PM_KZ' | 'ASIAN_RANGE' | 'OFF_KILLZONE';
  label: string;
  isActive: boolean;
  isDstActive: boolean;
  midnightOpen: number | null;
  nyOpen0830: number | null;
  dailyOpen: number | null;
  asianHigh: number | null;
  asianLow: number | null;
  pdh: number | null;
  pdl: number | null;
  pwh: number | null;
  pwl: number | null;
}

export interface SmcModuleReport {
  items: SmcDetectionItem[];
  inducementDetected: boolean;
  breakerCount: number;
  mitigationCount: number;
  inverseFvgCount: number;
  bias: 'BULLISH' | 'BEARISH' | 'NEUTRAL';
  score: number;
}

export interface IctModuleReport {
  killZone: IctKillZoneInfo;
  setups: SmcDetectionItem[];
  consequentEncroachment: number | null;
  dealingRange: {
    high: number;
    low: number;
    equilibrium: number;
    zone: 'PREMIUM' | 'DISCOUNT' | 'EQUILIBRIUM';
  } | null;
  oteActive: boolean;
  judasSwingDetected: boolean;
  bias: 'BULLISH' | 'BEARISH' | 'NEUTRAL';
  score: number;
}

export interface SmcIctReport {
  strategy: 'SMC & ICT';
  direction: SignalDecision;
  passed: boolean;
  hasOrderBlock: boolean;
  hasChoch: boolean;
  hasFvg: boolean;
  hasLiquiditySweep: boolean;
  hasOteZone: boolean;
  missing: Array<'OB' | 'CHoCH' | 'FVG'>;
  obDetail: string;
  chochDetail: string;
  fvgDetail: string;
  summaryEn: string;
  summaryKm: string;
  smcModule?: SmcModuleReport;
  ictModule?: IctModuleReport;
}

export const TV_RESOLUTION_BY_TF: Record<Timeframe, string> = {
  D1: '1D',
  H4: '240',
  H1: '60',
  M30: '30',
  M15: '15',
  M5: '5',
  M1: '1', // Explicit 1-minute resolution (never '1M' monthly)
};

export type TimeframeAlignmentState =
  | 'STRONG BULLISH'
  | 'BULLISH'
  | 'NEUTRAL'
  | 'BEARISH'
  | 'STRONG BEARISH'
  | 'WAIT'
  | 'DATA UNAVAILABLE';

export type CandleFreshnessState = 'CONFIRMED' | 'LIVE' | 'FORMING' | 'DELAYED' | 'UNAVAILABLE';

export type WorkspaceId =
  | 'overview'
  | 'xauusd-intelligence'
  | 'btc-intelligence'
  | 'terminal'
  | 'chart-analyzer'
  | 'mtf-analysis'
  | 'smc-analysis'
  | 'strategy-center'
  | 'indicators'
  | 'live-signals'
  | 'market-scanner'
  | 'news-signals'
  | 'risk-management'
  | 'performance-tracker'
  | 'backtesting'
  | 'daily-report'
  | 'weekly-report'
  | 'ai-learning'
  | 'signal-review'
  | 'desk-chart'
  | 'my-trades'
  | 'alerts'
  | 'ai-workspace'
  | 'macro-radar'
  | 'market-sessions'
  | 'research-center'
  | 'api-management'
  | 'settings';

export type TradingViewConnectionState =
  | 'CONNECTED'
  | 'CONNECTING'
  | 'DISCONNECTED'
  | 'STALE DATA'
  | 'RECONNECTING';

export type DataFeedStatus = 'LIVE' | 'DELAYED' | 'STALE' | 'DISCONNECTED';

export interface Candle {
  time: number; // Unix seconds
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  isComplete: boolean;
}

export interface TickData {
  symbol: MarketSymbol;
  bid: number;
  ask: number;
  spread: number;
  spreadPoints: number;
  last: number;
  time: number; // Unix ms
  dailyOpen?: number;
  dailyChange?: number;
  dailyChangePercent?: number;
  volume24h?: number;
  quoteVolume24h?: number;
  source: 'TRADINGVIEW' | 'TRADINGVIEW_SCANNER' | 'TRADINGVIEW_WEBHOOK' | 'NONE';
}

export interface SymbolSpec {
  symbol: MarketSymbol;
  tickSize: number;
  tickValue: number;
  minLot: number;
  maxLot: number;
  lotStep: number;
  contractSize: number;
  digits: number;
  marketStatus: 'OPEN' | 'CLOSED' | 'UNKNOWN';
  tradingSessions: string[];
}

export interface TradingViewStatus {
  symbol?: MarketSymbol;
  tvSymbol: string;
  sourceName: string;
  state: TradingViewConnectionState;
  feedStatus: DataFeedStatus;
  lastTickTime: number | null;
  lastCandleTime: Record<Timeframe, number | null>;
  missingCandles: Record<Timeframe, number>;
  reconnectAttempts: number;
  errorMessage: string | null;
  isStale: boolean;
  dataAgeMs: number | null;
  volume24h?: number | null;
}

export interface IndicatorConfig {
  ema20: { enabled: boolean; period: number };
  ema50: { enabled: boolean; period: number };
  ema100: { enabled: boolean; period: number };
  ema200: { enabled: boolean; period: number };
  rsi14: { enabled: boolean; period: number };
  macd: { enabled: boolean; fast: number; slow: number; signal: number };
  adx: { enabled: boolean; period: number };
  atr: { enabled: boolean; period: number };
  bollinger: { enabled: boolean; period: number; stdDev: number };
  vwap: { enabled: boolean };
}

export interface IndicatorSnapshot {
  timeframe: Timeframe;
  timestamp: number;
  ema20: number | null;
  ema50: number | null;
  ema100: number | null;
  ema200: number | null;
  rsi14: number | null;
  macd: { macd: number; signal: number; histogram: number } | null;
  adx: { adx: number; plusDi: number; minusDi: number } | null;
  atr: number | null;
  bollinger: { upper: number; middle: number; lower: number } | null;
  vwap: number | null;
  emaAlignment: 'BULLISH' | 'BEARISH' | 'MIXED' | 'NEUTRAL';
  series: {
    ema20: (number | null)[];
    ema50: (number | null)[];
    ema100: (number | null)[];
    ema200: (number | null)[];
    bollingerUpper: (number | null)[];
    bollingerLower: (number | null)[];
    vwap: (number | null)[];
  };
}

export interface SwingPoint {
  index: number;
  time: number;
  price: number;
  type: 'HH' | 'HL' | 'LH' | 'LL' | 'HIGH' | 'LOW';
}

export interface StructureBreak {
  type: 'BOS' | 'CHoCH' | 'MSS';
  direction: 'BULLISH' | 'BEARISH';
  time: number;
  price: number;
  brokenLevelTime: number;
  description: string;
}

export interface OrderBlock {
  id: string;
  direction: 'BULLISH' | 'BEARISH';
  top: number;
  bottom: number;
  startTime: number;
  endTime: number;
  mitigated: boolean;
  blockType?: 'ORDER_BLOCK' | 'BREAKER' | 'MITIGATION';
}

export interface FairValueGap {
  id: string;
  direction: 'BULLISH' | 'BEARISH';
  top: number;
  bottom: number;
  time: number;
  filled: boolean;
  inverse?: boolean;
}

export interface LiquidityLevel {
  id: string;
  type: 'BSL' | 'SSL' | 'EQH' | 'EQL';
  price: number;
  time: number;
  swept: boolean;
  sweptTime?: number;
  sweepType?: 'SWEEP' | 'BREAKOUT' | 'NONE';
  rejectionConfirmed?: boolean;
  label: string;
}

export interface SupportResistanceZone {
  id: string;
  type: 'SUPPORT' | 'RESISTANCE' | 'SUPPLY' | 'DEMAND';
  top: number;
  bottom: number;
  strength: number;
  touches: number;
}

export interface CandlestickPattern {
  name: string;
  direction: 'BULLISH' | 'BEARISH' | 'NEUTRAL';
  time: number;
  index: number;
}

export type MarketCycle = 'ACCUMULATION' | 'MARKUP' | 'DISTRIBUTION' | 'MARKDOWN' | 'CONSOLIDATION';

export type MarketRegimeClass =
  | 'STRONG BULLISH TREND'
  | 'STRONG BEARISH TREND'
  | 'WEAK BULLISH TREND'
  | 'WEAK BEARISH TREND'
  | 'TRENDING BULLISH'
  | 'TRENDING BEARISH'
  | 'RANGING MARKET'
  | 'RANGING'
  | 'HIGH VOLATILITY'
  | 'LOW VOLATILITY'
  | 'BREAKOUT FORMATION'
  | 'REVERSAL FORMATION'
  | 'TREND EXHAUSTION'
  | 'REVERSAL FORMING'
  | 'BREAKOUT FORMING'
  | 'CONSOLIDATION'
  | 'UNCERTAIN MARKET'
  | 'UNCERTAIN';

export type SignalQualityGrade =
  | 'EXCEPTIONAL'
  | 'VERY HIGH QUALITY'
  | 'HIGH QUALITY'
  | 'GOOD'
  | 'MODERATE'
  | 'NO TRADE';

export interface TrendIntelligenceMetrics {
  direction: 'BULLISH' | 'BEARISH' | 'NEUTRAL';
  strengthScore: number; // 0-100
  strengthLabel: 'STRONG' | 'MODERATE' | 'WEAK';
  ageBars: number;
  exhaustionDetected: boolean;
  continuationLikelihood: 'HIGH' | 'MEDIUM' | 'LOW';
  reversalRisk: 'HIGH' | 'MEDIUM' | 'LOW';
}

export interface StructureIntelligenceMetrics {
  internalStructure: 'BULLISH' | 'BEARISH' | 'RANGING';
  externalStructure: 'BULLISH' | 'BEARISH' | 'RANGING';
  swingStructure: string;
  latestBos: string | null;
  latestChoch: string | null;
  mssDetected: boolean;
  invalidationLevel: number | null;
}

export interface LiquidityIntelligenceMetrics {
  buySideLevels: number[];
  sellSideLevels: number[];
  equalHighs: number[];
  equalLows: number[];
  previousDayHigh: number | null;
  previousDayLow: number | null;
  previousWeekHigh: number | null;
  previousWeekLow: number | null;
  sessionHigh: number | null;
  sessionLow: number | null;
  sweptCount: number;
  nearestTarget: number | null;
  condition: string;
}

export interface SupplyDemandZone {
  id: string;
  type: 'DEMAND' | 'SUPPLY';
  top: number;
  bottom: number;
  status: 'FRESH' | 'TESTED' | 'MITIGATED' | 'BROKEN';
  strength: number;
}

export interface VolatilityIntelligenceMetrics {
  atr: number | null;
  bbWidth: number | null;
  state: 'EXPANSION' | 'CONTRACTION' | 'ABNORMAL' | 'NORMAL';
  slBuffer: number;
}

export interface ChartPatternDetection {
  name: string;
  direction: 'BULLISH' | 'BEARISH' | 'NEUTRAL';
  confidence: number;
  targetPrice?: number;
}

export interface SessionContextMetrics {
  session: 'ASIAN' | 'LONDON' | 'NEW_YORK' | 'LDN_NY_OVERLAP' | 'OFF_HOURS';
  sessionHigh: number | null;
  sessionLow: number | null;
  breakout: 'BULLISH' | 'BEARISH' | 'NONE';
  sweep: 'BULLISH' | 'BEARISH' | 'NONE';
}

export interface TimeframeAnalysis {
  timeframe: Timeframe;
  timestamp: number;
  candleCount: number;
  lastCandleTime?: number;
  lastCandleClose?: number;
  trend: 'BULLISH' | 'BEARISH' | 'RANGING' | 'UNKNOWN';
  bias: 'BUY' | 'SELL' | 'WAIT';
  volatility: 'LOW' | 'NORMAL' | 'HIGH' | 'EXTREME';
  momentum: 'STRONG_BULL' | 'BULLISH' | 'NEUTRAL' | 'BEARISH' | 'STRONG_BEAR';
  marketCycle?: MarketCycle;
  displacementDetected?: boolean;
  displacementDirection?: 'BULLISH' | 'BEARISH' | 'NONE';
  oteZone?: {
    low: number;
    high: number;
    sweetSpot705: number;
    direction: 'BULLISH' | 'BEARISH';
    inOteZone: boolean;
  } | null;
  premiumDiscount: {
    rangeHigh: number;
    rangeLow: number;
    equilibrium: number;
    currentZone: 'PREMIUM' | 'DISCOUNT' | 'EQUILIBRIUM';
  } | null;
  swings: SwingPoint[];
  structureBreaks: StructureBreak[];
  orderBlocks: OrderBlock[];
  fvgs: FairValueGap[];
  liquidityLevels: LiquidityLevel[];
  srZones: SupportResistanceZone[];
  patterns: CandlestickPattern[];
  summary: string;
  // Section 4 Extended Intelligence
  trendIntelligence?: TrendIntelligenceMetrics;
  structureIntelligence?: StructureIntelligenceMetrics;
  liquidityIntelligence?: LiquidityIntelligenceMetrics;
  supplyDemandZones?: SupplyDemandZone[];
  volatilityIntelligence?: VolatilityIntelligenceMetrics;
  chartPatterns?: ChartPatternDetection[];
  sessionContext?: SessionContextMetrics;
  rsiDivergence?: 'BULLISH' | 'BEARISH' | 'NONE';
  dataFreshness?: CandleFreshnessState;
}

export type SignalDecision = 'BUY' | 'SELL' | 'WAIT';
export type TradeDecision =
  | 'PREMIUM BUY'
  | 'STRONG BUY'
  | 'BUY'
  | 'PREMIUM SELL'
  | 'STRONG SELL'
  | 'SELL'
  | 'WAIT'
  | 'NO TRADE';
export type EntryType = 'MARKET' | 'LIMIT' | 'STOP';
export type SignalStatus =
  | 'WATCHING'
  | 'ANALYZING'
  | 'CONFIRMED'
  | 'LIVE'
  | 'TP1 HIT'
  | 'TP2 HIT'
  | 'TP3 HIT'
  | 'STOP LOSS HIT'
  | 'INVALIDATED'
  | 'EXPIRED'
  | 'CANCELLED';

export interface ConfidenceBreakdown {
  timeframeAgreement: number;
  structureQuality: number;
  trendStrength: number;
  entryConfirmation: number;
  liquidityConditions: number;
  volatility: number;
  riskReward: number;
  dataQuality: number;
  total: number;
  // Supreme 8-factor scoring (15+15+20+20+10+5+10+5 = 100)
  h4DirectionScore?: number;
  h1StructureScore?: number;
  m15SetupScore?: number;
  m5EntryScore?: number;
  riskExecutionScore?: number;
  momentumScore?: number;
  marketConditionScore?: number;
  qualityGrade?: SignalQualityGrade;
  scoreReasons?: Record<string, string>;
}

export interface MarketScenario {
  label: 'PRIMARY' | 'ALTERNATIVE' | 'INVALIDATION';
  title: string;
  direction: 'BULLISH' | 'BEARISH' | 'NEUTRAL';
  probabilityPct: number;
  targetOrTrigger: string;
  rationale: string;
}

export interface PredictiveScenarios {
  primary: MarketScenario;
  alternative: MarketScenario;
  invalidation: MarketScenario;
  calibrationNote: string;
}

export interface FalseSignalReport {
  blocked: boolean;
  triggers: string[];
  warnings: string[];
}

export interface EnsembleModelVote {
  modelId: 'PRICE_ACTION' | 'MARKET_STRUCTURE' | 'LIQUIDITY' | 'TREND' | 'MOMENTUM' | 'VOLATILITY' | 'STATISTICAL_PATTERN' | 'ECONOMIC_INTELLIGENCE';
  name: string;
  direction: 'BULLISH' | 'BEARISH' | 'NEUTRAL';
  confidence: number; // 0-100
  weight: number; // regime-calibrated reliability weight
  evidence: string;
}

export interface MultiModelEnsembleReport {
  models: EnsembleModelVote[];
  consensusDirection: 'BULLISH' | 'BEARISH' | 'NEUTRAL';
  directionalProbabilityLabel: string; // e.g. "64% BULLISH (n=38)" or "LOW CONFIDENCE"
  disagreementCount: number;
  agreementScore: number; // 0-100
  summary: string;
}

export interface EntryQualityGate {
  gate: number;
  name: string;
  passed: boolean;
  detail: string;
}

export interface EntryQualityGatesReport {
  allPassed: boolean;
  passedCount: number;
  totalGates: number;
  gates: EntryQualityGate[];
}

export interface ConflictReport {
  hasConflict: boolean;
  dominantDirection: 'BULLISH' | 'BEARISH' | 'NEUTRAL';
  conflictingTimeframes: Timeframe[];
  classification:
    | 'ALIGNED'
    | 'HTF_VS_LTF_PULLBACK'
    | 'REVERSAL_FORMING'
    | 'LIQUIDITY_SWEEP_VS_CONTINUATION'
    | 'FALSE_BREAKOUT'
    | 'WEAK_MOMENTUM'
    | 'LATE_ENTRY'
    | 'TIMEFRAME_CONFLICT';
  reason: string;
  confirmationRequired: string;
  invalidationConditions: string;
}

export interface RiskManagementReport {
  approved: boolean;
  riskPercent: number;
  accountBalanceUsd: number;
  recommendedLotSize: number;
  riskAmountUsd: number;
  actualRiskAmountUsd?: number;
  actualRiskPercent?: number;
  minLotExceededBudget?: boolean;
  spreadCostUsd?: number;
  commissionUsd?: number;
  slippageUsd?: number;
  totalExecutionCostUsd?: number;
  netRr1?: number;
  dailyLossPct: number;
  weeklyLossPct?: number;
  consecutiveLosses: number;
  reviewLockRequired?: boolean;
  dailyTradeCount: number;
  simultaneousExposureCount?: number;
  spreadOk: boolean;
  volatilityOk: boolean;
  newsOk: boolean;
  duplicateProtected: boolean;
  lateEntryBlocked: boolean;
  warnings: string[];
  blockReasons: string[];
}

export interface TimeframeModuleOutput {
  timeframe: Timeframe;
  role:
    | 'MACRO TREND'
    | 'PRIMARY DIRECTION'
    | 'STRUCTURE CONFIRMATION'
    | 'SETUP DETECTION'
    | 'ENTRY CONFIRMATION'
    | 'ENTRY EXECUTION'
    | 'PRECISION ENTRY';
  outputLabel: string;
  timeframeState?: TimeframeAlignmentState;
  direction: SignalDecision;
  trendStrength: string;
  marketStructure: string;
  currentPrice: number;
  confirmationStatus: 'CONFIRMED' | 'PENDING' | 'CONFLICT' | 'UNAVAILABLE';
  dataFreshness?: CandleFreshnessState;
  lastCandleUpdate: number | null;
  details: string;
  confidence?: number;
  keyLevels?: string[];
  supportLevel?: number | null;
  resistanceLevel?: number | null;
  selectedStrategies?: string[];
  bullishEvidence?: string[];
  bearishEvidence?: string[];
  evidence?: string[];
  blockers?: string[];
  invalidationLevel?: number | null;
  executionRisk?: 'LOW' | 'MEDIUM' | 'HIGH';
}

export interface SixTfSyncMatrixRow {
  timeframe: Timeframe;
  label: string;
  role: string;
  direction: SignalDecision;
  timeframeState: TimeframeAlignmentState;
  trendStrength: string;
  marketStructure: string;
  selectedStrategies: string[];
  bullishEvidence: string[];
  bearishEvidence: string[];
  supportLevel: number | null;
  resistanceLevel: number | null;
  confirmationStatus: 'CONFIRMED' | 'PENDING' | 'CONFLICT' | 'UNAVAILABLE';
  dataFreshness: CandleFreshnessState;
  currentPrice: number;
  confidence: number;
  lastCandleUpdate: number | null;
}

export interface StructuredAnalysisReport {
  marketPrice: string;
  dataStatus: string;
  lastUpdate: string;
  h4Direction: string;
  h1Structure: string;
  m15Setup: string;
  m5Entry: string;
  m30Structure?: string;
  m1Precision?: string;
  overallBias: string;
  marketRegime: MarketRegimeClass;
  fourTfAlignment: string;
  signalQuality: string;
  marketStructure: string;
  liquidity: string;
  momentum: string;
  volatility: string;
  newsRisk: string;
  tradeDecision: TradeDecision;
  entryPrice: string;
  stopLoss: string;
  takeProfit1: string;
  takeProfit2: string;
  takeProfit3: string;
  riskReward: string;
  confirmationRequired: string;
  invalidationLevel: string;
  aiReasoning: string[];
  formattedText: string;
}

export interface SignalRecord {
  id: string;
  symbol: MarketSymbol;
  decision: SignalDecision;
  status: SignalStatus;
  livePrice: number;
  createdAt: number;
  updatedAt: number;
  expiresAt: number;
  entryType: EntryType;
  entryZoneLow: number;
  entryZoneHigh: number;
  entryPrice: number;
  stopLoss: number;
  tp1: number;
  tp2: number;
  tp3: number;
  riskUnits: number;
  reward1Units: number;
  reward2Units: number;
  reward3Units: number;
  rr1: number;
  rr2: number;
  rr3: number;
  invalidationLevel: number;
  invalidationReason: string | null;
  confidenceScore: number; // Measurable confluence score (NOT a win probability)
  evidenceScore: number;
  confidenceBreakdown?: ConfidenceBreakdown;
  fourTfConfirmation?: Record<Timeframe, 'BUY' | 'SELL' | 'WAIT'>;
  sixTfConfirmation?: Record<Timeframe, 'BUY' | 'SELL' | 'WAIT'>;
  supportingTimeframes?: Timeframe[];
  entryQualityPassed?: boolean;
  rejectionReasons?: string[];
  missingConfirmations: string[];
  conflictingFactors: string[];
  dataQuality: DataFeedStatus;
  riskWarnings: string[];
  h4Summary?: string;
  h1Summary: string;
  m30Summary: string;
  m15Summary: string;
  m5Summary: string;
  m1Summary?: string;
  newsConditions: string;
  macroBias: MacroClassification;
  spreadAtCreation: number;
  spreadValid: boolean;
  explanation: string;
  explanationKm?: string;
  netRr1?: number;
  executionCostUnits?: number;
  slMethod?: string;
  tpMethod?: string;
  maeR?: number | null;
  mfeR?: number | null;
  marketValidation?: MarketDataValidationResult | null;
  newsBlackoutActive?: boolean;
  goldIntelligence?: GoldIntelligenceReport | null;
  btcIntelligence?: BtcIntelligenceReport | null;
  // Institutional 4-TF Intelligence extensions
  tradeDecision?: TradeDecision;
  marketRegimeClass?: MarketRegimeClass;
  qualityGrade?: SignalQualityGrade;
  alignmentStatus?: string;
  conflictReport?: ConflictReport;
  riskManagement?: RiskManagementReport;
  scenarios?: PredictiveScenarios;
  falseSignalReport?: FalseSignalReport;
  ensembleReport?: MultiModelEnsembleReport;
  entryGatesReport?: EntryQualityGatesReport;
  structuredReport?: StructuredAnalysisReport;
  smartExitReport?: SmartExitReport;
  // V2 Ultra Precision Signal Brief
  slJustification?: string;
  tpJustification?: string;
  whyThisTrade?: string;
  whyThisEntry?: string;
  finalDecision?: 'TRADE' | 'WAIT' | 'REJECT';
  v2EvidenceBreakdown?: {
    trendAlignment: number; // /20
    marketStructure: number; // /20
    liquidityConfirmation: number; // /15
    entryConfirmation: number; // /15
    momentum: number; // /10
    riskReward: number; // /10
    newsAndVolatility: number; // /10
    total: number; // /100
  };
  selectedStrategies?: string[];
  strategyRouterReport?: StrategyRouterReport;
  syncMatrix?: SixTfSyncMatrixRow[];
  smcIctReport?: SmcIctReport | null;
  analysisMode?: AnalysisEngineMode;
  zoqiraState?: ZoqiraSignalState;
  twoEngineReport?: TwoEngineAgreementReport;
  premiumDiscountZone?: 'PREMIUM' | 'DISCOUNT' | 'EQUILIBRIUM';
  dealingRange?: { high: number; low: number; equilibrium: number; rangePct?: number | null } | null;
  limitValidation?: LimitEntryValidationReport | null;
  setupScanner?: SetupScannerReport | null;
  threeMetricQuality?: ThreeMetricQuality | null;
  signalStage?: SignalStage;
  developingSetup?: DevelopingSetupInfo | null;
  bestAvailableSetup?: string;
  nextRequiredConfirmation?: string;
  currentWaitReason?: string;
}

export type ActivityProfile = 'BALANCED' | 'HIGH_ACTIVITY' | 'STRICT';

export type SignalFrequencyMode = 'CONSERVATIVE' | 'BALANCED' | 'ACTIVE_SCANNING';

export type SignalStage = 'EARLY_SETUP' | 'SETUP_CONFIRMED' | 'TRADE_CONFIRMED';

export type AnalysisEngineMode =
  | 'LOCAL ANALYSIS'
  | 'AI-ENHANCED ANALYSIS'
  | 'DATA UNAVAILABLE';

export type ZoqiraSignalState =
  | 'WATCHLIST'
  | 'SETUP CONFIRMED'
  | 'WAITING FOR ENTRY'
  | 'BUY CONFIRMED'
  | 'SELL CONFIRMED'
  | 'TRADE ACTIVE'
  | 'TP1 HIT'
  | 'TP2 HIT'
  | 'STOP LOSS HIT'
  | 'CANCELLED';

export interface TwoEngineProcessResult {
  name: string;
  decision: SignalDecision;
  summary: string;
  evidence: string[];
}

export interface TwoEngineAgreementReport {
  engineA: TwoEngineProcessResult;
  engineB: TwoEngineProcessResult;
  agreementStatus: 'BOTH ENGINES CHOSE BUY' | 'BOTH ENGINES CHOSE SELL' | 'ENGINES DISAGREE — WAIT';
  agreed: boolean;
}

export interface DevelopingSetupInfo {
  stage: SignalStage;
  direction: 'BUY' | 'SELL';
  setupType: string;
  zoneLow: number;
  zoneHigh: number;
  obFvgConfluence: boolean;
  reason: string;
  remainingConfirmation: string;
}

export type SetupModelId =
  | 'LIQUIDITY_SWEEP_REVERSAL'
  | 'BOS_RETEST_CONTINUATION'
  | 'CHOCH_REVERSAL'
  | 'ORDER_BLOCK_MITIGATION'
  | 'FVG_RETRACEMENT'
  | 'DISPLACEMENT_CONTINUATION'
  | 'PDH_PDL_SWEEP'
  | 'ASIAN_RANGE_SWEEP'
  | 'LONDON_SESSION_SETUP'
  | 'NY_SESSION_SETUP'
  | 'EQH_EQL_SWEEP'
  | 'BREAKOUT_RETEST';

export interface SetupCandidate {
  id: SetupModelId;
  name: string;
  direction: 'BUY' | 'SELL' | 'NEUTRAL';
  category: 'CONFIRMED' | 'WATCHLIST' | 'REJECTED';
  timeframe: Timeframe;
  entryZone: { low: number; high: number } | null;
  stopLossHint: number | null;
  tpHint: number | null;
  premiumDiscountZone: 'PREMIUM' | 'DISCOUNT' | 'EQUILIBRIUM';
  score: number;
  reason: string;
  historicalWinRate: number | null;
  historicalCount: number;
}

export interface SetupScannerReport {
  profile: ActivityProfile;
  confirmed: SetupCandidate[];
  watchlist: SetupCandidate[];
  rejected: SetupCandidate[];
  totalDetected: number;
  scannedAt: number;
}

export interface ThreeMetricQuality {
  confluenceScore: number; // 0-100 technical evidence
  historicalWinRate: number | null; // measured win rate from verified closed trades for this asset
  historicalSampleSize: number;
  executionQuality: 'HIGH' | 'MODERATE' | 'POOR';
  executionNotes: string[];
}

export interface HybridEngineStatus {
  coreEngine: string;
  aiReasoning: 'Connected' | 'Active (Local)' | 'Disabled' | 'Error';
  newsIntelligence: 'Connected' | 'Delayed' | 'Disabled';
  signalValidation: 'Passed' | 'Rejected' | 'Waiting';
}

export interface DailySignalCounter {
  date: string;
  targetPerDay: number;
  signalsGenerated: number;
  buySignals: number;
  sellSignals: number;
  pendingLimitSignals: number;
  confirmedEntries: number;
  executedTrades: number;
  wins: number;
  losses: number;
  targetReached: boolean;
  statusNote: string;
}

export interface LimitEntryValidationReport {
  direction: 'BUY' | 'SELL' | 'WAIT';
  entryZoneLow: number | null;
  entryZoneHigh: number | null;
  preferredEntry: number | null;
  equilibrium: number | null;
  rangeHigh: number | null;
  rangeLow: number | null;
  premiumDiscountLabel: string;
  obRange: { low: number; high: number } | null;
  fvgRange: { low: number; high: number } | null;
  obValidation: 'PASS' | 'FAIL';
  fvgValidation: 'PASS' | 'FAIL';
  obFvgOverlap: 'PASS' | 'FAIL';
  finalEligibility: 'READY' | 'BLOCKED';
  statusCode: string;
  reason: string;
}

export interface ZodiceDecisionSummary {
  timestamp: number;
  decision: SignalDecision;
  tradeDecision?: TradeDecision;
  marketDirection?: 'BULLISH' | 'BEARISH' | 'NEUTRAL' | 'RANGING';
  hybridEngineStatus?: HybridEngineStatus;
  dailySignalCounter?: DailySignalCounter;
  marketRegime: 'FULL_ALIGNMENT' | 'PARTIAL_ALIGNMENT' | 'REVERSAL_DEVELOPING' | 'CONFLICTING' | 'WEAK_OR_UNSAFE';
  marketRegimeClass?: MarketRegimeClass;
  alignmentStatus?: string;
  alignmentScorePct?: number;
  qualityGrade?: SignalQualityGrade;
  timeframeStates: Record<Timeframe, {
    role: string;
    trend: TimeframeAnalysis['trend'];
    bias: SignalDecision;
    timeframeState?: TimeframeAlignmentState;
    summary: string;
  }>;
  timeframeModules?: Record<Timeframe, TimeframeModuleOutput>;
  syncMatrix?: SixTfSyncMatrixRow[];
  smcIctReport?: SmcIctReport | null;
  analysisMode?: AnalysisEngineMode;
  zoqiraState?: ZoqiraSignalState;
  twoEngineReport?: TwoEngineAgreementReport;
  premiumDiscountZone?: 'PREMIUM' | 'DISCOUNT' | 'EQUILIBRIUM';
  dealingRange?: { high: number; low: number; equilibrium: number; rangePct?: number | null } | null;
  limitValidation?: LimitEntryValidationReport | null;
  setupScanner?: SetupScannerReport | null;
  threeMetricQuality?: ThreeMetricQuality | null;
  signalStage?: SignalStage;
  developingSetup?: DevelopingSetupInfo | null;
  bestAvailableSetup?: string;
  nextRequiredConfirmation?: string;
  currentWaitReason?: string;
  conflictReport?: ConflictReport;
  riskManagement?: RiskManagementReport;
  scenarios?: PredictiveScenarios;
  falseSignalReport?: FalseSignalReport;
  ensembleReport?: MultiModelEnsembleReport;
  entryGatesReport?: EntryQualityGatesReport;
  structuredReport?: StructuredAnalysisReport;
  smartExitReport?: SmartExitReport;
  entryQualityPassed: boolean;
  rejectionReasons: string[];
  confidenceBreakdown: ConfidenceBreakdown;
  newsRisk: 'LOW' | 'MEDIUM' | 'HIGH' | 'EXTREME' | 'UNKNOWN';
  dataFeedStatus: DataFeedStatus;
  explanation: string;
  strategyRouterReport?: StrategyRouterReport;
}

export interface SignalPerformanceStats {
  totalSignals: number;
  totalPredictions?: number;
  expiredCancelledTrades?: number;
  falseSignalPct?: number;
  resolvedSignals: number;
  winningSignals: number;
  losingSignals: number;
  tp3Count: number;
  tp1HitRate?: number;
  tp2HitRate?: number;
  tp3HitRate?: number;
  avgTimeToTpMinutes?: number;
  winRate: number;
  winRateCiLow?: number;
  winRateCiHigh?: number;
  last30dWinRate: number;
  last30dCount: number;
  last7dWinRate: number;
  last7dCount: number;
  profitFactor: number;
  profitFactorAtTp1: number;
  totalRAtTp1: number;
  avgRAtTp1: number;
  runnerTotalR: number;
  runnerAvgR: number;
  runnerTradesCount: number;
  monthlyPerformance: Array<{
    month: string;
    closed: number;
    wins: number;
    winRate: number;
  }>;
  dailyPerformance: Array<{
    date: string;
    closed: number;
    wins: number;
    losses: number;
    winRate: number;
    totalR: number;
  }>;
  bestStreak: number;
  currentStreak: number;
  maxDrawdownUnits: number;
  expectancyUnits: number;
  averageRR: number;
  buyTotal: number;
  buyAccuracy: number;
  sellTotal: number;
  sellAccuracy: number;
  latestClosed: Array<{
    id: string;
    symbol: 'XAUUSD';
    direction: 'BUY' | 'SELL';
    status: SignalStatus;
    closedAt: number;
  }>;
  byTimeframe: Record<Timeframe, { total: number; wins: number; accuracy: number }>;
  lossAnalysis?: LossAnalysisReport;
}

export type LossCauseCategory =
  | 'INCORRECT_DIRECTION'
  | 'PREMATURE_ENTRY'
  | 'LIQUIDITY_SWEEP'
  | 'WEAK_CONFIRMATION'
  | 'INCORRECT_SL'
  | 'NEWS_VOLATILITY'
  | 'SPREAD_OR_SLIPPAGE'
  | 'REGIME_CHANGE';

export interface LossAnalysisItem {
  signalId: string;
  direction: 'BUY' | 'SELL';
  createdAt: number;
  closedAt: number;
  entryPrice: number;
  stopLoss: number;
  cause: LossCauseCategory;
  summary: string;
  slMethod?: string;
  tpMethod?: string;
  maeR?: number | null;
  mfeR?: number | null;
  marketValidation?: MarketDataValidationResult | null;
  newsBlackoutActive?: boolean;
  goldIntelligence?: GoldIntelligenceReport | null;
  btcIntelligence?: BtcIntelligenceReport | null;
}

export interface LossAnalysisReport {
  totalLossesAnalyzed: number;
  countsByCause: Record<LossCauseCategory, number>;
  topCause: LossCauseCategory | null;
  recentDiagnoses: LossAnalysisItem[];
  clusterWarnings?: string[];
}

export interface BacktestTrade {
  entryTime: number;
  exitTime: number;
  direction: 'BUY' | 'SELL';
  entryPrice: number;
  stopLoss: number;
  tp1: number;
  exitPrice: number;
  outcome: 'WIN' | 'LOSS';
  netPnlDollars: number;
  rrRealized: number;
  confidence: number;
  regime: string;
}

export interface BacktestReport {
  runAt: number;
  barsTested: number;
  inSampleBars: number;
  outOfSampleBars: number;
  spreadPrice: number;
  commissionPerLot: number;
  slippagePrice: number;
  totalTrades: number;
  wins: number;
  losses: number;
  winRate: number;
  profitFactor: number;
  expectancyDollars: number;
  maxDrawdownDollars: number;
  averageRR: number;
  buyAccuracy: number;
  sellAccuracy: number;
  outOfSampleWinRate: number;
  outOfSampleProfitFactor: number;
  winRateCiLow?: number;
  winRateCiHigh?: number;
  sampleSizeNote?: string;
  regimeSummary: Record<string, { trades: number; winRate: number; netPnl: number }>;
  trades: BacktestTrade[];
}

export type NewsImpact = 'HIGH' | 'MEDIUM' | 'LOW' | 'HOLIDAY';
export type NewsSurprise =
  | 'POSITIVE SURPRISE'
  | 'NEGATIVE SURPRISE'
  | 'IN LINE'
  | 'UNEXPECTED'
  | 'NOT CALCULABLE'
  | 'UNKNOWN';
export type ActualDataStatus =
  | 'PENDING'
  | 'FETCHING'
  | 'VERIFIED'
  | 'AWAITING_DATA'
  | 'NOT_RELEASED'
  | 'UNAVAILABLE'
  | 'ERROR';
export type NewsLean = 'BULLISH GOLD' | 'BEARISH GOLD' | 'NEUTRAL' | 'INSUFFICIENT DATA';
export type NewsLifecycle =
  | 'WATCHING'
  | 'PRE_RELEASE'
  | 'RELEASED'
  | 'AWAITING_ACTUAL'
  | 'ACTUAL_PUBLISHED'
  | 'ANALYZING'
  | 'LEAN_PUBLISHED'
  | 'CONFIRMED'
  | 'INVALIDATED'
  | 'LEAN PUBLISHED'
  | 'RELEASE'
  | 'DECISION'
  | 'PLAN LIVE'
  | 'RESULT';

export interface EconomicEvent {
  id: string;
  providerEventId?: string;
  title: string;
  currency: 'USD' | string;
  date: string;
  timeUtc: string;
  timeGmt7?: string;
  timestamp: number;
  minutesToEvent?: number;
  sourceTimezone?: string;
  impact: NewsImpact;
  previous: string | null;
  previousRevision?: string | null;
  forecast: string | null;
  actual: string | null;
  unit?: string;
  rawSurprise?: number | null;
  releaseStatus: 'UPCOMING' | 'RELEASED' | 'DELAYED' | 'UNKNOWN';
  actualStatus?: ActualDataStatus;
  surprise: NewsSurprise;
  lifecycle: NewsLifecycle;
  newsLean?: NewsLean;
  newsConfidence?: number;
  usdInterpretation: string;
  goldInterpretation: string;
  goldReactionNote?: string;
  technicalConfirmationNote?: string;
  preReleaseAnalysis: string;
  postReleaseAnalysis: string;
  sourceUrl: string;
  providerSource?: string;
  sourcePublishedAt?: number | null;
  retrievedAt: number;
  lastAttemptedAt?: number;
  errorStatus?: string | null;
  dataFreshness?: 'LIVE' | 'CACHED' | 'STALE' | 'ERROR';
  isManualEntry?: boolean;
}

export type NewsSignalStageId = 'WATCHING' | 'ANALYZING' | 'LEAN_PUBLISHED' | 'RELEASE' | 'DECISION';

export interface NewsSignalStage {
  id: NewsSignalStageId;
  label: string;
  timestamp: number;
  status: 'COMPLETED' | 'ACTIVE' | 'UPCOMING';
}

export interface NewsSignalFactor {
  id: string;
  label: string;
  passed: boolean;
  direction: 'BUY' | 'SELL' | 'NEUTRAL';
  detail: string;
}

export interface NewsSignalReferenceLevels {
  entryZoneLow: number;
  entryZoneHigh: number;
  stopLoss: number;
  invalidationLevel: number;
  tp1: number;
  rr1: number;
  tp2: number;
  rr2: number;
  expiresMinutes: number;
  spotPriceAtCreation: number;
}

export interface NewsSignalCard {
  id: string;
  eventId: string;
  title: string;
  currency: string;
  impact: NewsImpact;
  timestamp: number;
  date: string;
  timeUtc: string;
  timeGmt7: string;
  previous: string | null;
  forecast: string | null;
  actual: string | null;
  surprise: NewsSurprise;
  warningLevel: 'CRITICAL' | 'WARNING' | 'WATCH' | 'POST_RELEASE';
  warningMessage: string;
  stage: NewsSignalStageId;
  stages: NewsSignalStage[];
  leanDirection: 'BUY' | 'SELL' | 'WAIT';
  leanHeadline: string;
  instruction: string;
  factorsPassed: number;
  factorsTotal: number;
  factors: NewsSignalFactor[];
  referenceLevels: NewsSignalReferenceLevels | null;
  generatedAt: number;
  source: string;
}


export type MacroClassification =
  | 'BULLISH GOLD'
  | 'BEARISH GOLD'
  | 'NEUTRAL'
  | 'MIXED'
  | 'HIGH RISK'
  | 'UNKNOWN';

export interface MacroFactor {
  id: string;
  category:
  | 'DXY'
  | 'TREASURY_YIELDS'
  | 'FED_POLICY'
  | 'INFLATION'
  | 'EMPLOYMENT'
  | 'GOLD_DEMAND'
  | 'CENTRAL_BANKS'
  | 'GEOPOLITICS'
  | 'GLOBAL_MACRO';
  title: string;
  bias: MacroClassification;
  value: string;
  evidence: string;
  interpretation: string;
  xauusdImplication: string;
  source: string;
  updatedAt: number;
  isConnectedSource: boolean;
}

export interface MacroAssessment {
  classification: MacroClassification;
  score: number;
  summary: string;
  factors: MacroFactor[];
  updatedAt: number;
}

export interface SessionInfo {
  name: 'ASIAN' | 'LONDON' | 'NEW YORK';
  isOpen: boolean;
  openTimeUtc: string;
  closeTimeUtc: string;
  openTimeGmt7: string;
  closeTimeGmt7: string;
  countdownSeconds: number;
  countdownLabel: string;
  high: number | null;
  low: number | null;
  volatility: 'LOW' | 'NORMAL' | 'HIGH' | 'UNKNOWN';
}

export interface MarketSessionsState {
  currentTimeUtc: string;
  currentTimeGmt7: string;
  isDstActive: boolean;
  marketOpen: boolean;
  marketStatusLabel: 'OPEN' | 'CLOSED';
  marketReason: string;
  marketCountdownLabel: string;
  sessions: SessionInfo[];
  previousDayHigh: number | null;
  previousDayLow: number | null;
  dailyOpen: number | null;
  weeklyHigh: number | null;
  weeklyLow: number | null;
  killZone?: IctKillZoneInfo;
}

export type TradeSource = 'ACTUAL' | 'SIMULATED' | 'MANUAL';

export interface TradeRecord {
  id: string;
  source: TradeSource;
  symbol: 'XAUUSD';
  direction: 'BUY' | 'SELL';
  entryPrice: number;
  exitPrice: number | null;
  stopLoss: number;
  takeProfit: number;
  lotSize: number;
  pnl: number | null;
  riskReward: number | null;
  status: 'OPEN' | 'CLOSED';
  signalId: string | null;
  timeframe: Timeframe;
  openedAt: number;
  closedAt: number | null;
  notes: string;
}

export interface TradeStats {
  source: TradeSource | 'ALL_EXCLUDING_SIMULATED';
  totalTrades: number;
  winningTrades: number;
  losingTrades: number;
  winRate: number;
  profitFactor: number;
  averageRR: number;
  averageProfit: number;
  averageLoss: number;
  maxDrawdown: number;
  totalPnl: number;
}

export type AlertType =
  | 'NEW_BUY'
  | 'NEW_SELL'
  | 'ENTRY_TRIGGERED'
  | 'TP1'
  | 'TP2'
  | 'TP3'
  | 'STOP_LOSS'
  | 'SIGNAL_INVALIDATED'
  | 'HIGH_IMPACT_NEWS'
  | 'LIQUIDITY_SWEEP'
  | 'BOS'
  | 'CHOCH'
  | 'SPREAD_WARNING'
  | 'TV_DISCONNECTED'
  | 'STALE_DATA';

export interface AlertRecord {
  id: string;
  type: AlertType;
  severity: 'INFO' | 'WARNING' | 'CRITICAL' | 'SUCCESS';
  title: string;
  message: string;
  timestamp: number;
  read: boolean;
  telegramSent: boolean;
  metadata?: Record<string, unknown>;
}

export interface ResearchItem {
  id: string;
  category:
  | 'ECONOMIC_NEWS'
  | 'GOLD_MARKET'
  | 'USD_RESEARCH'
  | 'MACRO_REPORT'
  | 'HISTORICAL_PRICE'
  | 'SETUP_RESEARCH'
  | 'SIGNAL_ANALYSIS'
  | 'STRUCTURE_HISTORY';
  title: string;
  verifiedFact: string;
  analyticalInterpretation: string;
  source: string;
  sourceUrl?: string;
  retrievedAt: number;
}

export interface GalaxyAppearanceSettings {
  galaxyEnabled: boolean;
  starAnimation: boolean;
  particleAnimation: boolean;
  nebulaAnimation: boolean;
  animationIntensity: 'LOW' | 'MEDIUM' | 'HIGH';
  brightness: number; // 0.4 - 1.4
  glowIntensity: number; // 0 - 1.5
  reducedMotion: boolean;
  layoutDensity: 'COMFORTABLE' | 'COMPACT';
}

export interface UserPreferences {
  timezone: 'UTC' | 'GMT+7';
  language?: AppLanguage;
  tradingViewXauSymbol?: string;
  tradingViewBtcSymbol?: string;
  maxSpreadPoints: number;
  minRiskReward: number;
  signalExpirationMinutes: number;
  telegramEnabled: boolean;
  telegramBotToken: string;
  telegramChatId: string;
  localLlmUrl: string;
  localLlmModel: string;
  autoExecutionEnabled: boolean;
  partialTp1Pct?: number;
  partialTp2Pct?: number;
  partialTp3Pct?: number;
  ultraPrecisionMode?: boolean;
  activityProfile?: ActivityProfile;
  signalFrequencyMode?: SignalFrequencyMode;
  maxDailySignals?: number;
  maxConsecutiveLosses?: number;
  maxDailyLossPct?: number;
  maxWeeklyLossPct?: number;
  maxSimultaneousExposure?: number;
  defaultRiskPercent?: number;
  accountEquityUsd?: number;
  commissionPerLot?: number;
  expectedSlippage?: number;
  riskReviewAcknowledgedAt?: number;
  newsBlackoutMinutesBefore?: number;
  newsBlackoutMinutesAfter?: number;
  marketDiscrepancyTolerancePct?: number;
  indicators: IndicatorConfig;
  galaxy?: GalaxyAppearanceSettings;
}

export interface SmartTpTarget {
  price: number;
  rr: number;
  netRr?: number;
  rrRangeMin?: number;
  rrRangeMax?: number;
  marketLevel: string;
  sourceTf: Timeframe | 'ATR';
  reason: string;
  atrMultiple: number;
  partialClosePct: number;
  available: boolean;
  cappedByBarrier?: boolean;
  hitRateHistory: {
    ratePct: number | null;
    sampleSize: number;
    note: string;
  };
}

export interface SmartExitReport {
  direction: 'BUY' | 'SELL';
  assumedEntryPrice: number;
  entryZoneLow: number;
  entryZoneHigh: number;
  stopLoss: number;
  riskUnits: number;
  rrRangeMin: number;
  rrRangeMax: number;
  netRr1?: number;
  spreadCost: number;
  slippageCost?: number;
  commissionCost?: number;
  totalExecutionCostUnits?: number;
  slMethod?: string;
  tpMethod?: string;
  tp1: SmartTpTarget;
  tp2: SmartTpTarget;
  tp3: SmartTpTarget | null;
  atrSummary: {
    m5Atr: number;
    m15Atr: number;
    m30Atr: number;
    h1Atr: number;
  };
  nearestResistance: number | null;
  nearestSupport: number | null;
  liquidityTarget: string;
  validationPassed: boolean;
  warnings: string[];
  breakevenRule: string;
  partialConfig: {
    tp1Pct: number;
    tp2Pct: number;
    tp3Pct: number;
  };
  exitReasoning: string[];
}

export interface ScreenshotAnalysisResult {
  detectedSymbol: string | null;
  detectedTimeframe: string | null;
  imageDimensions: { width: number; height: number };
  estimatedCandleBias: 'BULLISH' | 'BEARISH' | 'MIXED' | 'UNKNOWN';
  visibleColorRatio: { bullishPct: number; bearishPct: number };
  detectedAnnotations: string[];
  disclaimer: string;
  isVerifiedMarketData: false;
}

export interface SystemOverviewPayload {
  activeMarket?: MarketSymbol;
  tvStatus: TradingViewStatus;
  tick: TickData | null;
  symbolSpec: SymbolSpec;
  indicators: Record<Timeframe, IndicatorSnapshot | null>;
  analysis: Record<Timeframe, TimeframeAnalysis | null>;
  latestSignal: SignalRecord | null;
  zodiceSummary: ZodiceDecisionSummary | null;
  signalPerformance: SignalPerformanceStats;
  upcomingEvents: EconomicEvent[];
  macro: MacroAssessment;
  sessions: MarketSessionsState;
  lastSuccessfulAnalysisAt: number | null;
  newsRisk: 'LOW' | 'MEDIUM' | 'HIGH' | 'EXTREME' | 'UNKNOWN';
  marketValidation?: MarketDataValidationResult | null;
  goldIntelligence?: GoldIntelligenceReport | null;
  multiSourceNews?: MultiSourceNewsReport | null;
  apiProviders?: ApiProviderStatus[];
  newsSignals?: NewsSignalCard[];
}

// ==================== BTCUSDT MULTI-ASSET TYPES ====================

export type BtcNewsSentiment = 'BULLISH' | 'BEARISH' | 'NEUTRAL';
export type BtcNewsCategory = 'BTC' | 'ETF' | 'FED_MACRO' | 'REGULATION' | 'EXCHANGE' | 'BLOCKCHAIN';

export interface BtcNewsItem {
  id: string;
  title: string;
  publishedAt: number; // Unix ms
  source: string;
  url: string;
  category: BtcNewsCategory;
  impact: 'HIGH' | 'MEDIUM' | 'LOW';
  sentiment: BtcNewsSentiment;
  verified: boolean; // true = verified primary/official or multi-source; false = unconfirmed/rumor
  relevanceToBtc: string;
  summary: string;
}

export interface BtcNewsStatus {
  available: boolean;
  lastFetchAt: number | null;
  sourceUsed: string;
  errorMessage: string | null;
  isStale: boolean;
  overallSentiment: BtcNewsSentiment;
  highImpactCount: number;
}

export type BtcFeedStatus = TradingViewStatus;

export interface BtcRiskMetrics {
  approved: boolean;
  entryPrice: number;
  stopLoss: number;
  tp1: number;
  tp2: number;
  tp3: number;
  atrDistance: number;
  stopDistanceUsd: number;
  stopDistancePct: number;
  riskReward1: number;
  netRiskReward1?: number;
  riskReward2: number;
  riskReward3: number;
  estimatedFeeAndSlippagePct: number;
  executionCostUsd?: number;
  slMethod?: string;
  tpMethod?: string;
  riskPercent: number;
  configuredAccountBalanceUsd: number | null;
  riskAmountUsd: number | null;
  recommendedBtcQty: number | null;
  recommendedNotionalUsd: number | null;
  warnings: string[];
  blockReasons: string[];
}

export interface BtcOverviewPayload {
  symbol: 'BTCUSDT';
  feedStatus: TradingViewStatus;
  tick: TickData | null;
  symbolSpec: SymbolSpec;
  indicators: Record<Timeframe, IndicatorSnapshot | null>;
  analysis: Record<Timeframe, TimeframeAnalysis | null>;
  latestSignal: SignalRecord | null;
  zodiceSummary: ZodiceDecisionSummary | null;
  signalPerformance: SignalPerformanceStats;
  btcNews: BtcNewsItem[];
  btcNewsStatus: BtcNewsStatus;
  btcRisk: BtcRiskMetrics | null;
  lastSuccessfulAnalysisAt: number | null;
  marketValidation?: MarketDataValidationResult | null;
  btcIntelligence?: BtcIntelligenceReport | null;
  multiSourceNews?: MultiSourceNewsReport | null;
  apiProviders?: ApiProviderStatus[];
}

export interface MarketScannerRow {
  symbol: MarketSymbol;
  name: string;
  feedStatus: DataFeedStatus;
  price: number | null;
  dailyChangePercent: number | null;
  spread: number | null;
  sessionLabel: string;
  h4Bias?: SignalDecision;
  h1Bias: SignalDecision;
  m30Bias: SignalDecision;
  m15Bias: SignalDecision;
  m5Bias: SignalDecision;
  m1Bias?: SignalDecision;
  decision: TradeDecision | SignalDecision;
  confidenceScore: number;
  volatility: string;
  regime: string;
  entryPrice: number | null;
  stopLoss: number | null;
  tp1: number | null;
  updatedAt: number | null;
}

export interface MarketScannerPayload {
  timestamp: number;
  markets: MarketScannerRow[];
}

// ==================== V3 REPORTS & AI TRADE REVIEW ====================

export interface ReportTradeEntry {
  id: string;
  symbol: MarketSymbol;
  direction: 'BUY' | 'SELL';
  date: string;
  createdAt: number;
  updatedAt: number;
  entryType: EntryType;
  entryPrice: number;
  stopLoss: number;
  tp1: number;
  tp2: number;
  tp3: number;
  status: SignalStatus;
  outcome: 'WIN' | 'LOSS' | 'BREAKEVEN' | 'OPEN' | 'CANCELLED';
  realizedR: number;
  weightedRealizedR?: number;
  rr1: number;
  netRr1?: number;
  evidenceScore: number;
  regime: string;
  newsConditions: string;
  slMethod?: string;
  tpMethod?: string;
  maeR?: number | null;
  mfeR?: number | null;
  marketValidation?: MarketDataValidationResult | null;
  newsBlackoutActive?: boolean;
  goldIntelligence?: GoldIntelligenceReport | null;
  btcIntelligence?: BtcIntelligenceReport | null;
}

export interface DailyReportPayload {
  date: string;
  timezone: 'UTC' | 'GMT+7';
  symbolFilter: 'ALL' | MarketSymbol;
  directionFilter: 'ALL' | 'BUY' | 'SELL';
  totalSignalsIssued?: number;
  totalCompleted: number;
  wins: number;
  losses: number;
  breakeven: number;
  openCount: number;
  winRate: number;
  winRateCiLow: number;
  winRateCiHigh: number;
  buyWins: number;
  buyTotal: number;
  sellWins: number;
  sellTotal: number;
  xauusdWins: number;
  xauusdTotal: number;
  btcusdtWins: number;
  btcusdtTotal: number;
  tp1Hits: number;
  tp2Hits: number;
  tp3Hits: number;
  slHits: number;
  realizedR: number;
  averageRR: number;
  profitFactor: number;
  maxDrawdownR: number;
  trades: ReportTradeEntry[];
}

export interface WeeklyDayBucket {
  dayName: 'Mon' | 'Tue' | 'Wed' | 'Thu' | 'Fri' | 'Sat' | 'Sun';
  date: string;
  totalCompleted: number;
  wins: number;
  losses: number;
  breakeven: number;
  winRate: number;
  realizedR: number;
  buyWins: number;
  buyLosses: number;
  sellWins: number;
  sellLosses: number;
  trades: ReportTradeEntry[];
}

export interface WeeklyReportPayload {
  weekStartDate: string;
  weekEndDate: string;
  timezone: 'UTC' | 'GMT+7';
  symbolFilter: 'ALL' | MarketSymbol;
  directionFilter: 'ALL' | 'BUY' | 'SELL';
  outcomeFilter: 'ALL' | 'WIN' | 'LOSS' | 'BREAKEVEN';
  days: WeeklyDayBucket[];
  totalCompleted: number;
  wins: number;
  losses: number;
  breakeven: number;
  winRate: number;
  winRateCiLow: number;
  winRateCiHigh: number;
  realizedR: number;
  profitFactor: number;
  expectancyR: number;
  maxDrawdownR: number;
  bestDay: { date: string; dayName: string; realizedR: number } | null;
  worstDay: { date: string; dayName: string; realizedR: number } | null;
  xauusd: { total: number; wins: number; winRate: number; realizedR: number };
  btcusdt: { total: number; wins: number; winRate: number; realizedR: number };
  buyStats: { total: number; wins: number; winRate: number; realizedR: number };
  sellStats: { total: number; wins: number; winRate: number; realizedR: number };
  equityCurve: Array<{ date: string; cumulativeR: number }>;
}

export interface WinAnalysisItem {
  signalId: string;
  symbol: MarketSymbol;
  direction: 'BUY' | 'SELL';
  status: SignalStatus;
  createdAt: number;
  closedAt: number;
  entryPrice: number;
  realizedR: number;
  regime: string;
  summary: string;
}

export interface TradeReviewReport {
  totalCompleted: number;
  totalWins: number;
  totalLosses: number;
  winRate: number;
  recentWins: WinAnalysisItem[];
  lossAnalysis: LossAnalysisReport;
  learningNote: string;
}

// ==================== STRATEGY LIBRARY & ROUTER ====================

export type RouterMarketRegime =
  | 'STRONG_UPTREND'
  | 'STRONG_DOWNTREND'
  | 'WEAK_TREND'
  | 'SIDEWAYS_MARKET'
  | 'HIGH_VOLATILITY'
  | 'LOW_VOLATILITY'
  | 'BREAKOUT_CONDITIONS'
  | 'REVERSAL_CONDITIONS'
  | 'NEWS_DRIVEN_MARKET'
  | 'UNCERTAIN_OR_DISCONNECTED';

export type StrategyFamily =
  | 'SMC'
  | 'PRICE_ACTION'
  | 'TREND_FOLLOWING'
  | 'MOMENTUM'
  | 'SR_SUPPLY_DEMAND'
  | 'BREAKOUT'
  | 'LIQUIDITY'
  | 'MEAN_REVERSION'
  | 'VOLATILITY_VOLUME'
  | 'FIBONACCI_GEOMETRY'
  | 'NEWS_MACRO';

export interface StrategyEvaluation {
  strategyId: string;
  strategyName: string;
  family: StrategyFamily;
  market: MarketSymbol;
  timeframe: Timeframe;
  regime: RouterMarketRegime;
  bias: 'BULLISH' | 'BEARISH' | 'NEUTRAL';
  detectedConditions: string[];
  entryRelevance: 'HIGH' | 'MEDIUM' | 'LOW';
  invalidatingConditions: string[];
  dataQuality: DataFeedStatus;
  status: 'SELECTED' | 'IGNORED' | 'DISABLED';
  reason: string;
}

export interface StrategyRouterReport {
  market: MarketSymbol;
  regime: RouterMarketRegime;
  routingSummary: string;
  selectedStrategies: StrategyEvaluation[];
  ignoredStrategies: StrategyEvaluation[];
  disabledStrategies: StrategyEvaluation[];
  consensusDirection: 'BULLISH' | 'BEARISH' | 'NEUTRAL';
  disagreementCount: number;
}

export interface StrategyPerformanceItem {
  strategyId: string;
  strategyName: string;
  closedTrades: number;
  wins: number;
  losses: number;
  winRate: number;
  avgWinR: number;
  avgLossR: number;
  expectancyR: number;
  profitFactor: number;
  status: 'CONSISTENT' | 'INSUFFICIENT_SAMPLE' | 'NEEDS_RECALIBRATION';
}

export interface TimeframePerformanceItem {
  timeframe: Timeframe;
  label: string;
  signalsGenerated: number;
  closedSignals: number;
  wins: number;
  losses: number;
  breakeven: number;
  winRate: number;
  avgR: number;
  expectancyR: number;
  profitFactor: number;
  maxDrawdownR: number;
  xauusd: { closed: number; wins: number; winRate: number; realizedR: number };
  btcusdt: { closed: number; wins: number; winRate: number; realizedR: number };
  topStrategies: Array<{ strategyId: string; closed: number; wins: number; winRate: number }>;
}

export interface TimeframeComboPerformance {
  combo: string;
  closedSignals: number;
  wins: number;
  winRate: number;
  expectancyR: number;
}

export interface TimeframePerformanceReport {
  marketFilter: 'ALL' | MarketSymbol;
  totalUniqueClosedTrades: number;
  items: TimeframePerformanceItem[];
  bestCombinations: TimeframeComboPerformance[];
  note: string;
}

// ==================== V3 API, VALIDATION, GOLD/BTC & NEWS INTELLIGENCE ====================

export type ApiProviderCategory =
  | 'MARKET_DATA'
  | 'FINANCIAL_NEWS'
  | 'ECONOMIC_CALENDAR'
  | 'MACRO_DATA'
  | 'CRYPTO_INTEL';

export type ApiConnectionStatus =
  | 'CONNECTED'
  | 'DEGRADED'
  | 'DISCONNECTED'
  | 'UNCONFIGURED'
  | 'RATE_LIMITED';

export type ApiFreshnessStatus = 'REALTIME' | 'DELAYED' | 'HISTORICAL' | 'UNAVAILABLE';

export interface ApiProviderStatus {
  id: string;
  name: string;
  category: ApiProviderCategory;
  requiresKey: boolean;
  keyEnvVar: string | null;
  configured: boolean;
  enabled: boolean;
  status: ApiConnectionStatus;
  freshness: ApiFreshnessStatus;
  lastSuccessAt: number | null;
  lastError: string | null;
  latencyMs: number | null;
  requestCount: number;
  cacheHits: number;
  cacheTtlMs: number;
  rateLimitNote: string;
  docsUrl: string;
}

export interface MarketDataValidationResult {
  valid: boolean;
  conflictDetected: boolean;
  symbol: MarketSymbol;
  primaryProvider: string;
  referenceProvider: string | null;
  primaryPrice: number | null;
  referencePrice: number | null;
  discrepancyAbs: number | null;
  discrepancyPct: number | null;
  tolerancePct: number;
  bidAskConsistent: boolean;
  dataFreshness: ApiFreshnessStatus;
  timestampDiscrepancyMs: number | null;
  spotVsFuturesNote?: string | null;
  reason: string;
  validatedAt: number;
}

export interface GoldIntelligenceReport {
  market: 'XAUUSD';
  bias: 'BULLISH' | 'BEARISH' | 'NEUTRAL' | 'HIGH RISK' | 'WAIT';
  score: number; // 0-100 evidence quality
  spotPrice: number | null;
  dxyPrice: number | null;
  dxyChangePct: number | null;
  us10yYield: number | null;
  us10yChangePct: number | null;
  silverPrice: number | null;
  sessionState: string;
  liquiditySweeps: string[];
  falseBreakouts: string[];
  macroDrivers: string[];
  eventBlackoutActive: boolean;
  blackoutReason: string | null;
  activeEventsSummary: string[];
  reasoningEn: string;
  reasoningKm: string;
  updatedAt: number;
}

export interface BtcIntelligenceReport {
  market: 'BTCUSDT';
  bias: 'BULLISH' | 'BEARISH' | 'NEUTRAL' | 'HIGH RISK' | 'WAIT';
  score: number; // 0-100 evidence quality
  spotPrice: number | null;
  futuresMarkPrice: number | null;
  indexPrice: number | null;
  spotFuturesBasisPct: number | null;
  fundingRatePct: number | null;
  openInterestBtc: number | null;
  orderBookImbalancePct: number | null;
  liquidationRisk: 'LONG_SQUEEZE_RISK' | 'SHORT_SQUEEZE_RISK' | 'BALANCED' | 'UNAVAILABLE';
  weekendCondition: boolean;
  eventBlackoutActive: boolean;
  blackoutReason: string | null;
  drivers: string[];
  reasoningEn: string;
  reasoningKm: string;
  updatedAt: number;
}

export interface NewsIntelligenceArticle {
  id: string;
  headline: string;
  headlineKm?: string;
  publisher: string;
  publishedAt: number;
  eventTime?: number;
  url: string;
  category: 'GOLD' | 'BITCOIN' | 'MACRO' | 'CENTRAL_BANK' | 'REGULATION';
  reliability: 'PRIMARY' | 'VERIFIED_MEDIA' | 'AGGREGATOR' | 'UNCONFIRMED';
  impact: 'HIGH IMPACT' | 'MEDIUM IMPACT' | 'LOW IMPACT' | 'UNCONFIRMED' | 'OUTDATED';
  sentiment: 'BULLISH' | 'BEARISH' | 'NEUTRAL';
  instruments: MarketSymbol[];
  consensusCount: number;
  pricedInAssessment: string;
  summaryEn: string;
  summaryKm: string;
}

export interface MultiSourceNewsReport {
  available: boolean;
  unavailableReason: string | null;
  lastUpdatedAt: number | null;
  goldNews: NewsIntelligenceArticle[];
  btcNews: NewsIntelligenceArticle[];
  centralBankNews: NewsIntelligenceArticle[];
  disagreementWarnings: string[];
  deduplicatedRemovedCount: number;
  sourceSummaries: Array<{ source: string; ok: boolean; count: number; freshness: ApiFreshnessStatus }>;
}

export interface NewsBlackoutAssessment {
  blackoutActive: boolean;
  symbol: MarketSymbol;
  reason: string | null;
  reasonKm: string | null;
  activeEventTitle: string | null;
  minutesToEvent: number | null;
}

export interface LossReplayDiagnosis {
  signalId: string;
  symbol: MarketSymbol;
  direction: 'BUY' | 'SELL';
  entryPrice: number;
  stopLoss: number;
  tp1: number;
  outcome: SignalStatus;
  reconstructedCause: LossCauseCategory;
  candleTrace: {
    m15BarsInspected: number;
    maxFavorablePrice: number | null;
    maxAdversePrice: number | null;
    mfeR: number | null;
    maeR: number | null;
    slHitObservedInCandles: boolean;
  };
  evidence: string[];
  recommendationEn: string;
  recommendationKm: string;
}

export interface V3IntelligenceBundle {
  updatedAt: number;
  xauValidation: MarketDataValidationResult | null;
  btcValidation: MarketDataValidationResult | null;
  goldIntelligence: GoldIntelligenceReport | null;
  btcIntelligence: BtcIntelligenceReport | null;
  multiSourceNews: MultiSourceNewsReport;
  lossReplays: LossReplayDiagnosis[];
  providers: ApiProviderStatus[];
}
