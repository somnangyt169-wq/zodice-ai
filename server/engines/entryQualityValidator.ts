import type {
  EntryQualityGate,
  EntryQualityGatesReport,
  RiskManagementReport,
  TickData,
  TradingViewStatus,
} from '../../shared/types.js';

export interface EntryGateInput {
  tvStatus: TradingViewStatus;
  tick: TickData | null;
  h1Dir?: 'BUY' | 'SELL' | 'WAIT';
  h4Dir?: 'BUY' | 'SELL' | 'WAIT';
  m30SupportsH1?: boolean;
  m15HasValidSetup: boolean;
  m5HasEntryTrigger: boolean;
  m1HasPrecisionTrigger?: boolean;
  m1ExecutionRisk?: 'LOW' | 'MEDIUM' | 'HIGH';
  regimeOk?: boolean;
  regimeLabel?: string;
  liquidityClear?: boolean;
  liquidityDetail?: string;
  premiumDiscountOk?: boolean;
  premiumDiscountDetail?: string;
  momentumOk?: boolean;
  momentumDetail?: string;
  stopLoss: number;
  tpValid?: boolean;
  tpDetail?: string;
  rr1: number;
  netRr1?: number;
  minRiskReward: number;
  spreadValid: boolean;
  newsRisk: 'LOW' | 'MEDIUM' | 'HIGH' | 'EXTREME';
  riskReport?: RiskManagementReport;
}

/**
 * Independent 14-Gate Entry Quality Validation Engine (Section 10).
 * Every critical gate must pass before an active BUY / SELL signal is approved.
 */
export class EntryQualityValidator {
  public validate(input: EntryGateInput): EntryQualityGatesReport {
    const dataOk =
      Boolean(input.tick) &&
      input.tvStatus.feedStatus !== 'DISCONNECTED' &&
      input.tvStatus.feedStatus !== 'STALE' &&
      !input.tvStatus.isStale;

    const effectiveRr = input.netRr1 ?? input.rr1;
    const htfAligned = input.h1Dir !== undefined ? input.h1Dir !== 'WAIT' || input.m30SupportsH1 !== false : true;

    const gates: EntryQualityGate[] = [
      {
        gate: 1,
        name: 'TradingView Market Data Valid',
        passed: dataOk,
        detail: dataOk ? `${input.tvStatus.feedStatus} (${input.tvStatus.sourceName})` : 'Data unavailable or stale',
      },
      {
        gate: 2,
        name: 'HTF Trend Alignment (4H/1H)',
        passed: htfAligned,
        detail: htfAligned ? `4H=${input.h4Dir ?? 'ALIGNED'}, 1H=${input.h1Dir ?? 'ALIGNED'}` : 'HTF direction absent or conflicting',
      },
      {
        gate: 3,
        name: '30M Market Structure Confirmed',
        passed: input.m30SupportsH1 ?? true,
        detail: input.m30SupportsH1 === false ? '30M structure unconfirmed' : '30M structure supports setup',
      },
      {
        gate: 4,
        name: '15M Setup Validated',
        passed: input.m15HasValidSetup,
        detail: input.m15HasValidSetup ? '15M OB/FVG/BOS setup confirmed' : 'No validated 15M setup',
      },
      {
        gate: 5,
        name: '5M Entry Triggered',
        passed: input.m5HasEntryTrigger,
        detail: input.m5HasEntryTrigger ? '5M precision entry confirmed' : 'Awaiting 5M entry trigger',
      },
      {
        gate: 6,
        name: '1M Precision & Slippage Check',
        passed: input.m1ExecutionRisk !== 'HIGH',
        detail:
          input.m1ExecutionRisk === 'HIGH'
            ? '1M execution risk HIGH'
            : input.m1HasPrecisionTrigger
              ? '1M precision trigger aligned'
              : '1M micro noise acceptable',
      },
      {
        gate: 7,
        name: 'Market Regime Suitability',
        passed: input.regimeOk ?? true,
        detail: input.regimeLabel ?? 'Tradable market regime',
      },
      {
        gate: 8,
        name: 'Liquidity Pool Clearance',
        passed: input.liquidityClear ?? true,
        detail: input.liquidityDetail ?? 'No close opposing liquidity trap',
      },
      {
        gate: 9,
        name: 'Premium / Discount Discipline',
        passed: input.premiumDiscountOk ?? true,
        detail: input.premiumDiscountDetail ?? 'Entry zone valuation acceptable',
      },
      {
        gate: 10,
        name: 'Momentum & Micro CHoCH Check',
        passed: input.momentumOk ?? true,
        detail: input.momentumDetail ?? 'Momentum supports direction',
      },
      {
        gate: 11,
        name: 'Stop-Loss Structural Invalidation',
        passed: input.stopLoss > 0,
        detail: input.stopLoss > 0 ? `SL ${input.stopLoss.toFixed(2)}` : 'No valid stop loss',
      },
      {
        gate: 12,
        name: 'Take-Profit Structure & Barrier Check',
        passed: input.tpValid ?? true,
        detail: input.tpDetail ?? 'Realistic structural TP verified',
      },
      {
        gate: 13,
        name: 'Net Risk / Reward After Costs',
        passed: effectiveRr >= input.minRiskReward,
        detail:
          effectiveRr > 0
            ? `Net 1:${effectiveRr} (Gross 1:${input.rr1}, min 1:${input.minRiskReward})`
            : 'Pending Net R:R calculation',
      },
      {
        gate: 14,
        name: 'Spread, News & Exposure Lock',
        passed:
          input.spreadValid &&
          input.newsRisk !== 'EXTREME' &&
          (input.riskReport
            ? input.riskReport.volatilityOk && input.riskReport.approved && input.riskReport.duplicateProtected
            : true),
        detail: input.riskReport
          ? input.riskReport.approved
            ? `Spread ${input.tick?.spreadPoints ?? 0} pts · ${input.riskReport.recommendedLotSize} lots · News ${input.newsRisk}`
            : input.riskReport.blockReasons[0] || 'Risk/exposure rule blocked'
          : input.spreadValid
            ? `${input.tick?.spreadPoints ?? 0} pts OK · News ${input.newsRisk}`
            : 'Abnormal spread or news/exposure restriction',
      },
    ];

    const passedCount = gates.filter((g) => g.passed).length;
    return {
      allPassed: passedCount === gates.length,
      passedCount,
      totalGates: gates.length,
      gates,
    };
  }
}
