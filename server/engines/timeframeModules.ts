import type {
  CandleFreshnessState,
  IndicatorSnapshot,
  SignalDecision,
  SixTfSyncMatrixRow,
  StrategyRouterReport,
  Timeframe,
  TimeframeAlignmentState,
  TimeframeAnalysis,
  TimeframeModuleOutput,
} from '../../shared/types.js';
import { ACTIVE_FIVE_TIMEFRAMES } from '../../shared/types.js';

export interface EvaluatedTimeframeModules {
  d1Dir: SignalDecision;
  h4Dir: SignalDecision;
  h1Dir: SignalDecision;
  m30Dir: SignalDecision;
  m15Dir: SignalDecision;
  m5Dir: SignalDecision;
  m1Dir: SignalDecision;
  h1ConfirmsH4: boolean;
  m30SupportsH1: boolean;
  m15HasValidSetup: boolean;
  m15InvalidationLevel: number;
  m5HasEntryTrigger: boolean;
  m1HasPrecisionTrigger: boolean;
  m1ExecutionRisk: 'LOW' | 'MEDIUM' | 'HIGH';
  modules: Record<Timeframe, TimeframeModuleOutput>;
}

const TF_DISPLAY_LABEL: Record<Timeframe, string> = {
  D1: '1D',
  H4: '4H',
  H1: '1H',
  M30: '30M',
  M15: '15M',
  M5: '5M',
  M1: '1M',
};

function dirOf(a: TimeframeAnalysis | null): SignalDecision {
  if (!a) return 'WAIT';
  if (a.bias !== 'WAIT') return a.bias;
  if (a.trend === 'BULLISH') return 'BUY';
  if (a.trend === 'BEARISH') return 'SELL';
  return 'WAIT';
}

function classifyTfState(
  ana: TimeframeAnalysis | null,
  ind: IndicatorSnapshot | null,
  dir: SignalDecision
): TimeframeAlignmentState {
  if (!ana) return 'DATA UNAVAILABLE';
  if (ana.trend === 'RANGING' && dir === 'WAIT') return 'NEUTRAL';
  if (dir === 'WAIT') return 'WAIT';
  const adx = ind?.adx?.adx ?? 18;
  const strongMom =
    (dir === 'BUY' && ana.momentum === 'STRONG_BULL') ||
    (dir === 'SELL' && ana.momentum === 'STRONG_BEAR');
  if (dir === 'BUY') return adx >= 26 || strongMom ? 'STRONG BULLISH' : 'BULLISH';
  return adx >= 26 || strongMom ? 'STRONG BEARISH' : 'BEARISH';
}

function strengthLabel(ind: IndicatorSnapshot | null, ana: TimeframeAnalysis | null): string {
  if (!ana) return 'UNAVAILABLE';
  const adx = ind?.adx?.adx;
  if (ana.trendIntelligence) {
    return `${ana.trendIntelligence.strengthLabel} (${ana.trendIntelligence.strengthScore}/100)`;
  }
  if (adx !== undefined) {
    if (adx >= 28) return `STRONG (ADX ${Math.round(adx)})`;
    if (adx >= 18) return `MODERATE (ADX ${Math.round(adx)})`;
    return `WEAK (ADX ${Math.round(adx)})`;
  }
  return ana.momentum;
}

function structLabel(ana: TimeframeAnalysis | null): string {
  if (!ana) return 'Unavailable';
  const brk = ana.structureBreaks[ana.structureBreaks.length - 1];
  const swept = ana.liquidityLevels.some((l) => l.swept);
  const mss = ana.structureIntelligence?.mssDetected ? ' · MSS' : '';
  const disp = ana.displacementDetected ? ` · Disp ${ana.displacementDirection}` : '';
  return `${brk ? `${brk.type} ${brk.direction}` : ana.trend}${swept ? ' · Liq Swept' : ''}${mss}${disp}`;
}

function extractSupportResistance(ana: TimeframeAnalysis | null): {
  supportLevel: number | null;
  resistanceLevel: number | null;
} {
  if (!ana) return { supportLevel: null, resistanceLevel: null };
  const supports = ana.srZones.filter((z) => z.type === 'SUPPORT' || z.type === 'DEMAND');
  const resistances = ana.srZones.filter((z) => z.type === 'RESISTANCE' || z.type === 'SUPPLY');
  const supportLevel =
    supports.length > 0
      ? Number(supports[0].top.toFixed(2))
      : ana.liquidityIntelligence?.sellSideLevels?.[0] ?? null;
  const resistanceLevel =
    resistances.length > 0
      ? Number(resistances[0].bottom.toFixed(2))
      : ana.liquidityIntelligence?.buySideLevels?.[0] ?? null;
  return { supportLevel, resistanceLevel };
}

function collectEvidence(
  ana: TimeframeAnalysis | null,
  ind: IndicatorSnapshot | null
): { bullishEvidence: string[]; bearishEvidence: string[] } {
  const bullishEvidence: string[] = [];
  const bearishEvidence: string[] = [];
  if (!ana) return { bullishEvidence, bearishEvidence };

  if (ana.trend === 'BULLISH') bullishEvidence.push(`Trend BULLISH (${ana.marketCycle ?? 'MARKUP'})`);
  if (ana.trend === 'BEARISH') bearishEvidence.push(`Trend BEARISH (${ana.marketCycle ?? 'MARKDOWN'})`);

  const brk = ana.structureBreaks[ana.structureBreaks.length - 1];
  if (brk?.direction === 'BULLISH') bullishEvidence.push(`${brk.type} Bullish @ ${brk.price.toFixed(2)}`);
  if (brk?.direction === 'BEARISH') bearishEvidence.push(`${brk.type} Bearish @ ${brk.price.toFixed(2)}`);

  if (ind?.emaAlignment === 'BULLISH') bullishEvidence.push('EMA Ribbon Bullish');
  if (ind?.emaAlignment === 'BEARISH') bearishEvidence.push('EMA Ribbon Bearish');

  if (ana.momentum === 'BULLISH' || ana.momentum === 'STRONG_BULL') {
    bullishEvidence.push(`Momentum ${ana.momentum} (RSI ${ind?.rsi14?.toFixed(1) ?? '--'})`);
  }
  if (ana.momentum === 'BEARISH' || ana.momentum === 'STRONG_BEAR') {
    bearishEvidence.push(`Momentum ${ana.momentum} (RSI ${ind?.rsi14?.toFixed(1) ?? '--'})`);
  }

  if (ana.rsiDivergence === 'BULLISH') bullishEvidence.push('Bullish RSI Divergence');
  if (ana.rsiDivergence === 'BEARISH') bearishEvidence.push('Bearish RSI Divergence');

  const bullPat = ana.patterns.filter((p) => p.direction === 'BULLISH').slice(-1)[0];
  const bearPat = ana.patterns.filter((p) => p.direction === 'BEARISH').slice(-1)[0];
  if (bullPat) bullishEvidence.push(bullPat.name);
  if (bearPat) bearishEvidence.push(bearPat.name);

  if (ana.orderBlocks.some((o) => !o.mitigated && o.direction === 'BULLISH')) {
    bullishEvidence.push('Unmitigated Bullish OB');
  }
  if (ana.orderBlocks.some((o) => !o.mitigated && o.direction === 'BEARISH')) {
    bearishEvidence.push('Unmitigated Bearish OB');
  }

  return { bullishEvidence: bullishEvidence.slice(0, 4), bearishEvidence: bearishEvidence.slice(0, 4) };
}

/**
 * Six Independent Institutional Analysis Engines (4H / 1H / 30M / 15M / 5M / 1M).
 */
export class TimeframeModulesEngine {
  public evaluate(
    analyses: Record<Timeframe, TimeframeAnalysis | null>,
    indicators: Record<Timeframe, IndicatorSnapshot | null>,
    livePrice: number,
    spreadPoints = 25,
    maxSpreadPoints = 55
  ): EvaluatedTimeframeModules {
    const d1 = analyses.D1;
    const h4 = analyses.H4;
    const h1 = analyses.H1;
    const m30 = analyses.M30;
    const m15 = analyses.M15;
    const m5 = analyses.M5;
    const m1 = analyses.M1;

    // 0. 1D — DAILY MACRO TREND ENGINE (Soft Macro Bias Filter)
    const d1Dir = dirOf(d1);
    const d1Label = !d1
      ? 'WAIT'
      : d1.trend === 'RANGING'
        ? 'RANGING'
        : d1Dir === 'BUY'
          ? 'UPTREND'
          : d1Dir === 'SELL'
            ? 'DOWNTREND'
            : 'WAIT';
    const d1SR = extractSupportResistance(d1);
    const d1Ev = collectEvidence(d1, indicators.D1);
    const d1Module: TimeframeModuleOutput = {
      timeframe: 'D1',
      role: 'MACRO TREND',
      outputLabel: d1Label,
      timeframeState: classifyTfState(d1, indicators.D1, d1Dir),
      direction: d1Dir,
      trendStrength: strengthLabel(indicators.D1, d1),
      marketStructure: structLabel(d1),
      currentPrice: d1?.lastCandleClose ?? livePrice,
      confirmationStatus: d1 && d1Label !== 'WAIT' ? 'CONFIRMED' : d1 ? 'PENDING' : 'UNAVAILABLE',
      dataFreshness: d1?.dataFreshness ?? 'UNAVAILABLE',
      lastCandleUpdate: d1?.lastCandleTime ?? null,
      supportLevel: d1SR.supportLevel,
      resistanceLevel: d1SR.resistanceLevel,
      bullishEvidence: d1Ev.bullishEvidence,
      bearishEvidence: d1Ev.bearishEvidence,
      evidence: d1Dir === 'BUY' ? d1Ev.bullishEvidence : d1Dir === 'SELL' ? d1Ev.bearishEvidence : [],
      confidence: d1 ? (d1.trendIntelligence?.strengthScore ?? (d1Dir === 'WAIT' ? 45 : 78)) : 0,
      details: d1
        ? `1D Macro ${d1Label} · PDH/PDL & Major Swings · Liq: ${d1.liquidityIntelligence?.condition ?? 'N/A'}`
        : '1D daily macro candles pending (soft macro bias)',
    };

    // 1. 4H — MACRO TREND INTELLIGENCE (strategic context, never automatic entry)
    const h4Dir = dirOf(h4);
    const h4Label = !h4
      ? 'WAIT'
      : h4.trend === 'RANGING'
        ? 'RANGING'
        : h4Dir === 'BUY'
          ? 'BULLISH'
          : h4Dir === 'SELL'
            ? 'BEARISH'
            : 'WAIT';
    const h4SR = extractSupportResistance(h4);
    const h4Ev = collectEvidence(h4, indicators.H4);
    const h4Module: TimeframeModuleOutput = {
      timeframe: 'H4',
      role: 'MACRO TREND',
      outputLabel: h4Label,
      timeframeState: classifyTfState(h4, indicators.H4, h4Dir),
      direction: h4Dir,
      trendStrength: strengthLabel(indicators.H4, h4),
      marketStructure: structLabel(h4),
      currentPrice: h4?.lastCandleClose ?? livePrice,
      confirmationStatus: h4 && h4Label !== 'WAIT' ? 'CONFIRMED' : h4 ? 'PENDING' : 'UNAVAILABLE',
      dataFreshness: h4?.dataFreshness ?? 'UNAVAILABLE',
      lastCandleUpdate: h4?.lastCandleTime ?? null,
      supportLevel: h4SR.supportLevel,
      resistanceLevel: h4SR.resistanceLevel,
      bullishEvidence: h4Ev.bullishEvidence,
      bearishEvidence: h4Ev.bearishEvidence,
      evidence: h4Dir === 'BUY' ? h4Ev.bullishEvidence : h4Dir === 'SELL' ? h4Ev.bearishEvidence : [],
      confidence: h4 ? (h4.trendIntelligence?.strengthScore ?? (h4Dir === 'WAIT' ? 40 : 75)) : 0,
      details: h4
        ? `4H Macro ${h4Label} · Cycle: ${h4.marketCycle ?? 'N/A'} · Exhaustion: ${h4.trendIntelligence?.exhaustionDetected ? 'YES' : 'NO'} · Liq: ${h4.liquidityIntelligence?.condition ?? 'N/A'}`
        : '4H macro context candles unavailable',
    };

    // 2. 1H — PRIMARY DIRECTION INTELLIGENCE
    const h1Dir = dirOf(h1);
    const h1ConfirmsH4 = !h4 || h4Dir === 'WAIT' || h1Dir === h4Dir;
    const h1Label = !h1
      ? 'WAIT'
      : h1.trend === 'RANGING'
        ? 'RANGING'
        : h1Dir === 'BUY'
          ? 'BULLISH'
          : h1Dir === 'SELL'
            ? 'BEARISH'
            : 'WAIT';
    const h1SR = extractSupportResistance(h1);
    const h1Ev = collectEvidence(h1, indicators.H1);
    const h1Module: TimeframeModuleOutput = {
      timeframe: 'H1',
      role: 'PRIMARY DIRECTION',
      outputLabel: h1Label,
      timeframeState: classifyTfState(h1, indicators.H1, h1Dir),
      direction: h1Dir,
      trendStrength: strengthLabel(indicators.H1, h1),
      marketStructure: structLabel(h1),
      currentPrice: h1?.lastCandleClose ?? livePrice,
      confirmationStatus: !h1
        ? 'UNAVAILABLE'
        : h4 && h4Dir !== 'WAIT' && h1Dir !== 'WAIT' && h1Dir !== h4Dir
          ? 'CONFLICT'
          : h1Label !== 'WAIT'
            ? 'CONFIRMED'
            : 'PENDING',
      dataFreshness: h1?.dataFreshness ?? 'UNAVAILABLE',
      lastCandleUpdate: h1?.lastCandleTime ?? null,
      supportLevel: h1SR.supportLevel,
      resistanceLevel: h1SR.resistanceLevel,
      bullishEvidence: h1Ev.bullishEvidence,
      bearishEvidence: h1Ev.bearishEvidence,
      evidence: h1Dir === 'BUY' ? h1Ev.bullishEvidence : h1Dir === 'SELL' ? h1Ev.bearishEvidence : [],
      blockers: !h1ConfirmsH4 ? [`Conflicts with 4H (${h4Label})`] : [],
      confidence: h1 ? (h1ConfirmsH4 && h1Dir !== 'WAIT' ? 82 : h1Dir !== 'WAIT' ? 58 : 38) : 0,
      details: h1
        ? `1H ${h1Label} · ${h4 ? (h1ConfirmsH4 ? 'Confirms 4H' : `Conflicts 4H (${h4Label})`) : '4H unavailable'} · ATR ${indicators.H1?.atr ?? 'N/A'}`
        : '1H directional candles unavailable',
    };

    // 3. 30M — MARKET STRUCTURE INTELLIGENCE
    const m30Dir = dirOf(m30);
    const m30LatestBreak = m30?.structureBreaks[m30.structureBreaks.length - 1];
    const m30IsReversal =
      Boolean(h1 && m30 && h1Dir !== 'WAIT' && m30Dir !== 'WAIT' && h1Dir !== m30Dir) &&
      m30LatestBreak?.type === 'CHoCH';
    const m30Label = !m30
      ? 'WAIT'
      : m30IsReversal
        ? 'REVERSAL'
        : m30.trend === 'RANGING'
          ? 'RANGING'
          : m30Dir === 'BUY'
            ? 'BULLISH'
            : m30Dir === 'SELL'
              ? 'BEARISH'
              : 'WAIT';
    const m30SupportsH1 = h1Dir !== 'WAIT' && m30Dir === h1Dir && m30?.trend !== 'RANGING';
    const m30SR = extractSupportResistance(m30);
    const m30Ev = collectEvidence(m30, indicators.M30);
    const m30Module: TimeframeModuleOutput = {
      timeframe: 'M30',
      role: 'STRUCTURE CONFIRMATION',
      outputLabel: m30Label,
      timeframeState: classifyTfState(m30, indicators.M30, m30Dir),
      direction: m30Dir,
      trendStrength: strengthLabel(indicators.M30, m30),
      marketStructure: structLabel(m30),
      currentPrice: m30?.lastCandleClose ?? livePrice,
      confirmationStatus: !m30
        ? 'UNAVAILABLE'
        : h1Dir !== 'WAIT' && m30Dir !== 'WAIT' && m30Dir !== h1Dir
          ? 'CONFLICT'
          : m30SupportsH1
            ? 'CONFIRMED'
            : 'PENDING',
      dataFreshness: m30?.dataFreshness ?? 'UNAVAILABLE',
      lastCandleUpdate: m30?.lastCandleTime ?? null,
      supportLevel: m30SR.supportLevel,
      resistanceLevel: m30SR.resistanceLevel,
      bullishEvidence: m30Ev.bullishEvidence,
      bearishEvidence: m30Ev.bearishEvidence,
      evidence: m30Dir === 'BUY' ? m30Ev.bullishEvidence : m30Dir === 'SELL' ? m30Ev.bearishEvidence : [],
      confidence: m30 ? (m30SupportsH1 ? 80 : 50) : 0,
      details: m30
        ? `30M ${m30Label} · Phase: ${m30.marketCycle ?? 'N/A'} · ${m30SupportsH1 ? 'Supports 1H' : m30IsReversal ? 'Reversal vs 1H' : 'Awaiting alignment'}`
        : '30M structure candles unavailable',
    };

    // 4. 15M — TRADING SETUP INTELLIGENCE (requires SMC/ICT OB + FVG or structure evidence)
    const m15Dir = dirOf(m15);
    const m15HasOb = Boolean(m15 && m15.orderBlocks.some((o) => !o.mitigated));
    const m15HasFvg = Boolean(m15 && m15.fvgs.some((f) => !f.filled));
    const m15HasStructure = Boolean(
      m15 &&
        (m15.structureBreaks.length > 0 ||
          m15.liquidityLevels.some((l) => l.swept) ||
          (m15.chartPatterns?.length ?? 0) > 0)
    );
    const m15HasEvidence = m15HasOb && m15HasFvg || (m15HasStructure && (m15HasOb || m15HasFvg));
    const m15HasValidSetup = Boolean(m15 && m15Dir !== 'WAIT' && m15HasEvidence);
    const m15Label = !m15 || !m15HasValidSetup
      ? 'NO SETUP'
      : m15Dir === 'BUY'
        ? 'BUY SETUP'
        : 'SELL SETUP';

    const m15Swings = m15?.swings ?? [];
    const lastSwingLow = [...m15Swings].reverse().find((s) => s.type === 'HL' || s.type === 'LL' || s.type === 'LOW');
    const lastSwingHigh = [...m15Swings].reverse().find((s) => s.type === 'HH' || s.type === 'LH' || s.type === 'HIGH');
    const m15InvalidationLevel =
      m15Dir === 'BUY'
        ? lastSwingLow?.price ?? (livePrice - (indicators.M15?.atr ?? 3.5) * 1.5)
        : lastSwingHigh?.price ?? (livePrice + (indicators.M15?.atr ?? 3.5) * 1.5);
    const m15SR = extractSupportResistance(m15);
    const m15Ev = collectEvidence(m15, indicators.M15);

    const m15Module: TimeframeModuleOutput = {
      timeframe: 'M15',
      role: 'SETUP DETECTION',
      outputLabel: m15Label,
      timeframeState: classifyTfState(m15, indicators.M15, m15HasValidSetup ? m15Dir : 'WAIT'),
      direction: m15HasValidSetup ? m15Dir : 'WAIT',
      trendStrength: strengthLabel(indicators.M15, m15),
      marketStructure: structLabel(m15),
      currentPrice: m15?.lastCandleClose ?? livePrice,
      confirmationStatus: !m15
        ? 'UNAVAILABLE'
        : m15HasValidSetup
          ? h1Dir !== 'WAIT' && m15Dir !== h1Dir
            ? 'CONFLICT'
            : 'CONFIRMED'
          : 'PENDING',
      dataFreshness: m15?.dataFreshness ?? 'UNAVAILABLE',
      lastCandleUpdate: m15?.lastCandleTime ?? null,
      supportLevel: m15SR.supportLevel,
      resistanceLevel: m15SR.resistanceLevel,
      bullishEvidence: m15Ev.bullishEvidence,
      bearishEvidence: m15Ev.bearishEvidence,
      evidence: m15Dir === 'BUY' ? m15Ev.bullishEvidence : m15Dir === 'SELL' ? m15Ev.bearishEvidence : [],
      invalidationLevel: Number(m15InvalidationLevel.toFixed(2)),
      confidence: m15 ? (m15HasValidSetup ? 84 : 42) : 0,
      details: m15
        ? `15M ${m15Label} · OB:${m15.orderBlocks.length} FVG:${m15.fvgs.length} · Zone ${m15.premiumDiscount?.currentZone ?? 'N/A'} · Inval ${m15InvalidationLevel.toFixed(2)}`
        : '15M setup candles unavailable',
    };

    // 5. 5M — ENTRY CONFIRMATION INTELLIGENCE
    const m5RawDir = dirOf(m5);
    const m5TargetDir = m15Dir === 'BUY' ? 'BULLISH' : 'BEARISH';
    const m5HasTrigger = Boolean(
      m5 &&
        m15HasValidSetup &&
        m5RawDir === m15Dir &&
        (m5.bias === m15Dir ||
          indicators.M5?.emaAlignment === m5TargetDir ||
          m5.patterns.some((p) => p.direction === m5TargetDir) ||
          m5.structureBreaks.some((b) => b.direction === m5TargetDir) ||
          m5.displacementDetected)
    );
    const m5Dir: SignalDecision = m5HasTrigger ? m15Dir : 'WAIT';
    const m5Label = !m5
      ? 'NO TRADE'
      : !m15HasValidSetup
        ? 'NO TRADE'
        : m5HasTrigger
          ? m15Dir === 'BUY'
            ? 'BUY ENTRY'
            : 'SELL ENTRY'
          : 'WAIT';
    const m5SR = extractSupportResistance(m5);
    const m5Ev = collectEvidence(m5, indicators.M5);
    const m5Module: TimeframeModuleOutput = {
      timeframe: 'M5',
      role: 'ENTRY CONFIRMATION',
      outputLabel: m5Label,
      timeframeState: classifyTfState(m5, indicators.M5, m5Dir),
      direction: m5Dir,
      trendStrength: strengthLabel(indicators.M5, m5),
      marketStructure: structLabel(m5),
      currentPrice: m5?.lastCandleClose ?? livePrice,
      confirmationStatus: !m5
        ? 'UNAVAILABLE'
        : m5HasTrigger
          ? 'CONFIRMED'
          : m15HasValidSetup && m5RawDir !== 'WAIT' && m5RawDir !== m15Dir
            ? 'CONFLICT'
            : 'PENDING',
      dataFreshness: m5?.dataFreshness ?? 'UNAVAILABLE',
      lastCandleUpdate: m5?.lastCandleTime ?? null,
      supportLevel: m5SR.supportLevel,
      resistanceLevel: m5SR.resistanceLevel,
      bullishEvidence: m5Ev.bullishEvidence,
      bearishEvidence: m5Ev.bearishEvidence,
      evidence: m5Dir === 'BUY' ? m5Ev.bullishEvidence : m5Dir === 'SELL' ? m5Ev.bearishEvidence : [],
      confidence: m5 ? (m5HasTrigger ? 85 : 40) : 0,
      details: m5
        ? !m15HasValidSetup
          ? '5M waiting — requires valid 15M setup first'
          : m5HasTrigger
            ? `5M ${m5Label} confirmed`
            : '5M awaiting micro BOS/CHoCH, rejection candle, or OB/FVG retest'
        : '5M confirmation candles unavailable',
    };

    // 6. 1M — PRECISION ENTRY INTELLIGENCE (strictly subordinated to HTF context)
    const m1RawDir = dirOf(m1);
    const expectedDir = m15Dir === 'BUY' ? 'BULLISH' : 'BEARISH';
    const m1HasMicroSignal = Boolean(
      m1 &&
        m15HasValidSetup &&
        m1RawDir === m15Dir &&
        (m1.patterns.some((p) => p.direction === expectedDir) ||
          m1.structureBreaks.some((b) => b.direction === expectedDir) ||
          m1.displacementDetected ||
          m1.momentum === (m15Dir === 'BUY' ? 'STRONG_BULL' : 'STRONG_BEAR'))
    );
    // 1M NEVER manufactures confirmation without 15M + 5M backing
    const m1HasPrecisionTrigger = Boolean(m15HasValidSetup && m5HasTrigger && m1HasMicroSignal);
    const m1Dir: SignalDecision = m1HasPrecisionTrigger ? m15Dir : 'WAIT';
    const m1VolatilityHigh = m1?.volatility === 'EXTREME' || spreadPoints > maxSpreadPoints * 0.85;
    const m1ExecutionRisk: 'LOW' | 'MEDIUM' | 'HIGH' =
      spreadPoints > maxSpreadPoints || m1?.volatility === 'EXTREME'
        ? 'HIGH'
        : m1VolatilityHigh || m1?.volatility === 'HIGH'
          ? 'MEDIUM'
          : 'LOW';

    const m1Label = !m1
      ? 'WAIT'
      : !m15HasValidSetup || !m5HasTrigger
        ? 'WAIT'
        : m1HasPrecisionTrigger
          ? m15Dir === 'BUY'
            ? 'PRECISION BUY'
            : 'PRECISION SELL'
          : 'WAIT';
    const m1SR = extractSupportResistance(m1);
    const m1Ev = collectEvidence(m1, indicators.M1);
    const m1Module: TimeframeModuleOutput = {
      timeframe: 'M1',
      role: 'PRECISION ENTRY',
      outputLabel: m1Label,
      timeframeState: classifyTfState(m1, indicators.M1, m1Dir),
      direction: m1Dir,
      trendStrength: strengthLabel(indicators.M1, m1),
      marketStructure: structLabel(m1),
      currentPrice: m1?.lastCandleClose ?? livePrice,
      confirmationStatus: !m1
        ? 'UNAVAILABLE'
        : m1HasPrecisionTrigger
          ? 'CONFIRMED'
          : m15HasValidSetup && m1RawDir !== 'WAIT' && m1RawDir !== m15Dir
            ? 'CONFLICT'
            : 'PENDING',
      dataFreshness: m1?.dataFreshness ?? 'UNAVAILABLE',
      lastCandleUpdate: m1?.lastCandleTime ?? null,
      supportLevel: m1SR.supportLevel,
      resistanceLevel: m1SR.resistanceLevel,
      bullishEvidence: m1Ev.bullishEvidence,
      bearishEvidence: m1Ev.bearishEvidence,
      evidence: m1Dir === 'BUY' ? m1Ev.bullishEvidence : m1Dir === 'SELL' ? m1Ev.bearishEvidence : [],
      executionRisk: m1ExecutionRisk,
      confidence: m1 ? (m1HasPrecisionTrigger ? 86 : 45) : 0,
      details: m1
        ? !m5HasTrigger
          ? `1M precision timing standing by (requires 5M confirmation · Exec Risk: ${m1ExecutionRisk})`
          : m1HasPrecisionTrigger
            ? `1M ${m1Label} trigger · Execution Risk: ${m1ExecutionRisk}`
            : `1M waiting for clean pullback / micro BOS trigger (Exec Risk: ${m1ExecutionRisk})`
        : '1M (1-minute) candles unavailable — HTF gating unaffected',
    };

    return {
      d1Dir,
      h4Dir,
      h1Dir,
      m30Dir,
      m15Dir: m15HasValidSetup ? m15Dir : 'WAIT',
      m5Dir,
      m1Dir,
      h1ConfirmsH4,
      m30SupportsH1,
      m15HasValidSetup,
      m15InvalidationLevel: Number(m15InvalidationLevel.toFixed(2)),
      m5HasEntryTrigger: m5HasTrigger,
      m1HasPrecisionTrigger,
      m1ExecutionRisk,
      modules: {
        D1: d1Module,
        H4: h4Module,
        H1: h1Module,
        M30: m30Module,
        M15: m15Module,
        M5: m5Module,
        M1: m1Module,
      },
    };
  }
}

/**
 * Shared Five-Timeframe Synchronization Matrix builder (1H -> 30M -> 15M -> 5M -> 1M).
 */
export function buildSixTfSyncMatrix(params: {
  modules: Record<Timeframe, TimeframeModuleOutput>;
  routerReport?: StrategyRouterReport;
  freshnessByTf?: Partial<Record<Timeframe, CandleFreshnessState>>;
}): SixTfSyncMatrixRow[] {
  const { modules, routerReport, freshnessByTf } = params;
  const allStrats = [
    ...(routerReport?.selectedStrategies ?? []),
    ...(routerReport?.ignoredStrategies ?? []),
  ];

  return ACTIVE_FIVE_TIMEFRAMES.map((tf) => {
    const m = modules[tf];
    const tfStrats = allStrats
      .filter((s) => s.timeframe === tf && s.status === 'SELECTED')
      .map((s) => s.strategyName);

    return {
      timeframe: tf,
      label: TF_DISPLAY_LABEL[tf],
      role: m?.role ?? 'UNAVAILABLE',
      direction: m?.direction ?? 'WAIT',
      timeframeState: m?.timeframeState ?? (m ? 'WAIT' : 'DATA UNAVAILABLE'),
      trendStrength: m?.trendStrength ?? 'UNAVAILABLE',
      marketStructure: m?.marketStructure ?? 'Unavailable',
      selectedStrategies: tfStrats.length > 0 ? tfStrats : m?.selectedStrategies ?? [],
      bullishEvidence: m?.bullishEvidence ?? [],
      bearishEvidence: m?.bearishEvidence ?? [],
      supportLevel: m?.supportLevel ?? null,
      resistanceLevel: m?.resistanceLevel ?? null,
      confirmationStatus: m?.confirmationStatus ?? 'UNAVAILABLE',
      dataFreshness: freshnessByTf?.[tf] ?? m?.dataFreshness ?? 'UNAVAILABLE',
      currentPrice: m?.currentPrice ?? 0,
      confidence: m?.confidence ?? 0,
      lastCandleUpdate: m?.lastCandleUpdate ?? null,
    };
  });
}
