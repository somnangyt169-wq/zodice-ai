import type {
  EnsembleModelVote,
  IndicatorSnapshot,
  MacroClassification,
  MarketRegimeClass,
  MultiModelEnsembleReport,
  Timeframe,
  TimeframeAnalysis,
} from '../../shared/types.js';
import type { AppDatabase } from '../db/database.js';

export interface EnsembleInput {
  analyses: Record<Timeframe, TimeframeAnalysis | null>;
  indicators: Record<Timeframe, IndicatorSnapshot | null>;
  regime: MarketRegimeClass;
  macroBias: MacroClassification;
  newsRisk: 'LOW' | 'MEDIUM' | 'HIGH' | 'EXTREME';
}

/**
 * Multi-Model Coordinated Ensemble (Models A-H).
 * Combines 8 specialized analytical models with regime-calibrated weights
 * and surfaces disagreements or LOW CONFIDENCE when evidence is mixed.
 */
export class MultiModelEnsembleEngine {
  constructor(private readonly db: AppDatabase) {}

  public evaluate(input: EnsembleInput): MultiModelEnsembleReport {
    const { analyses, indicators, regime, macroBias, newsRisk } = input;
    const h1 = analyses.H1;
    const m30 = analyses.M30;
    const m15 = analyses.M15;
    const m5 = analyses.M5;

    const isRangingRegime =
      regime === 'RANGING' ||
      regime === 'RANGING MARKET' ||
      regime === 'CONSOLIDATION' ||
      regime === 'LOW VOLATILITY';

    // Model A: Price Action Model (candles, patterns, displacement)
    const paBull = (m5?.patterns.filter((p) => p.direction === 'BULLISH').length ?? 0) + (m15?.displacementDirection === 'BULLISH' ? 1 : 0);
    const paBear = (m5?.patterns.filter((p) => p.direction === 'BEARISH').length ?? 0) + (m15?.displacementDirection === 'BEARISH' ? 1 : 0);
    const paDir: EnsembleModelVote['direction'] = paBull > paBear ? 'BULLISH' : paBear > paBull ? 'BEARISH' : 'NEUTRAL';

    // Model B: Market Structure Model (BOS / CHoCH across 1H/30M/15M)
    const msBull = [h1, m30, m15].filter((a) => a?.structureBreaks[a.structureBreaks.length - 1]?.direction === 'BULLISH').length;
    const msBear = [h1, m30, m15].filter((a) => a?.structureBreaks[a.structureBreaks.length - 1]?.direction === 'BEARISH').length;
    const msDir: EnsembleModelVote['direction'] = msBull > msBear ? 'BULLISH' : msBear > msBull ? 'BEARISH' : 'NEUTRAL';

    // Model C: Liquidity Model (sweeps & P/D zone alignment)
    const sslSwept = m15?.liquidityLevels.some((l) => l.type === 'SSL' && l.swept) || m30?.liquidityLevels.some((l) => l.type === 'SSL' && l.swept);
    const bslSwept = m15?.liquidityLevels.some((l) => l.type === 'BSL' && l.swept) || m30?.liquidityLevels.some((l) => l.type === 'BSL' && l.swept);
    const liqDir: EnsembleModelVote['direction'] =
      sslSwept && !bslSwept
        ? 'BULLISH'
        : bslSwept && !sslSwept
          ? 'BEARISH'
          : m15?.premiumDiscount?.currentZone === 'DISCOUNT'
            ? 'BULLISH'
            : m15?.premiumDiscount?.currentZone === 'PREMIUM'
              ? 'BEARISH'
              : 'NEUTRAL';

    // Model D: Trend Model (1H + 30M + 15M EMA alignment)
    const trBull = [h1, m30, m15].filter((a) => a?.trend === 'BULLISH').length;
    const trBear = [h1, m30, m15].filter((a) => a?.trend === 'BEARISH').length;
    const trDir: EnsembleModelVote['direction'] = trBull > trBear ? 'BULLISH' : trBear > trBull ? 'BEARISH' : 'NEUTRAL';

    // Model E: Momentum Model (RSI + MACD across 15M/5M with exhaustion check)
    const m15Mom = m15?.momentum ?? 'NEUTRAL';
    const m15Rsi = indicators.M15?.rsi14 ?? 50;
    const m5MacdHist = indicators.M5?.macd?.histogram ?? 0;
    const momDir: EnsembleModelVote['direction'] =
      m15Mom === 'BULLISH' || m15Mom === 'STRONG_BULL'
        ? 'BULLISH'
        : m15Mom === 'BEARISH' || m15Mom === 'STRONG_BEAR'
          ? 'BEARISH'
          : 'NEUTRAL';
    const momExhausted =
      (momDir === 'BULLISH' && (m15Rsi >= 68 || m5MacdHist <= 0)) ||
      (momDir === 'BEARISH' && (m15Rsi <= 32 || m5MacdHist >= 0));

    // Model F: Volatility Model
    const m15Vol = m15?.volatility ?? 'NORMAL';
    const volConfidence = m15Vol === 'EXTREME' ? 20 : m15Vol === 'LOW' ? 45 : 80;

    // Model G: Statistical Pattern Model (strictly from historical closed DB outcomes + empirical E[R])
    const outcomes = this.db.getLearningOutcomes(200);
    const buyOutcomes = outcomes.filter((o) => o.direction === 'BUY');
    const sellOutcomes = outcomes.filter((o) => o.direction === 'SELL');
    const buyWr = buyOutcomes.length >= 5 ? Math.round((buyOutcomes.filter((o) => o.outcome === 'WIN').length / buyOutcomes.length) * 100) : null;
    const sellWr = sellOutcomes.length >= 5 ? Math.round((sellOutcomes.filter((o) => o.outcome === 'WIN').length / sellOutcomes.length) * 100) : null;
    const avgExpectancyR =
      outcomes.length >= 5
        ? Number((outcomes.reduce((acc, o) => acc + (o.outcome === 'WIN' ? Math.max(0.5, o.rrRealized || 1) : -1), 0) / outcomes.length).toFixed(2))
        : null;
    const statDir: EnsembleModelVote['direction'] =
      buyWr !== null && sellWr !== null
        ? buyWr > sellWr + 5
          ? 'BULLISH'
          : sellWr > buyWr + 5
            ? 'BEARISH'
            : 'NEUTRAL'
        : 'NEUTRAL';

    // Model H: Economic Intelligence Model (Macro & USD News)
    const econDir: EnsembleModelVote['direction'] =
      newsRisk === 'EXTREME'
        ? 'NEUTRAL'
        : macroBias === 'BULLISH GOLD'
          ? 'BULLISH'
          : macroBias === 'BEARISH GOLD'
            ? 'BEARISH'
            : 'NEUTRAL';

    const models: EnsembleModelVote[] = [
      {
        modelId: 'PRICE_ACTION',
        name: 'Model A · Price Action',
        direction: paDir,
        confidence: paDir === 'NEUTRAL' ? 40 : 76,
        weight: 1.2,
        evidence: `${m5?.patterns.map((p) => p.name).join(', ') || 'No pattern'}${m15?.displacementDetected ? ` · Disp ${m15.displacementDirection}` : ''}`,
      },
      {
        modelId: 'MARKET_STRUCTURE',
        name: 'Model B · Market Structure',
        direction: msDir,
        confidence: msBull >= 2 || msBear >= 2 ? 84 : 52,
        weight: 1.4,
        evidence: `BOS/CHoCH votes: ${msBull} Bull / ${msBear} Bear`,
      },
      {
        modelId: 'LIQUIDITY',
        name: 'Model C · Liquidity',
        direction: liqDir,
        confidence: sslSwept || bslSwept ? 80 : 50,
        weight: isRangingRegime ? 1.5 : 1.1,
        evidence: `${sslSwept ? 'SSL Swept' : bslSwept ? 'BSL Swept' : 'No sweep'} · Zone ${m15?.premiumDiscount?.currentZone ?? 'N/A'}`,
      },
      {
        modelId: 'TREND',
        name: 'Model D · Trend',
        direction: trDir,
        confidence: trBull === 3 || trBear === 3 ? 88 : 55,
        weight: isRangingRegime ? 0.6 : 1.3,
        evidence: `1H/30M/15M: ${trBull} Bull / ${trBear} Bear (${regime})`,
      },
      {
        modelId: 'MOMENTUM',
        name: 'Model E · Momentum',
        direction: momDir,
        confidence: momDir === 'NEUTRAL' ? 35 : momExhausted ? 56 : m15Mom === 'STRONG_BULL' || m15Mom === 'STRONG_BEAR' ? 82 : 68,
        weight: momExhausted ? 0.75 : 1.0,
        evidence: `15M ${m15Mom} (ADX ${Math.round(indicators.M15?.adx?.adx ?? 0)}, RSI ${m15Rsi.toFixed(1)})${momExhausted ? ' · Exhaustion/Decel' : ''}`,
      },
      {
        modelId: 'VOLATILITY',
        name: 'Model F · Volatility',
        direction: 'NEUTRAL',
        confidence: volConfidence,
        weight: 0.7,
        evidence: `15M Volatility: ${m15Vol}`,
      },
      {
        modelId: 'STATISTICAL_PATTERN',
        name: 'Model G · Statistical History',
        direction: statDir,
        confidence: outcomes.length >= 10 ? 70 : 35,
        weight: outcomes.length >= 10 ? 1.0 : 0.4,
        evidence:
          outcomes.length >= 5
            ? `Sample n=${outcomes.length} (BUY ${buyWr ?? 'N/A'}% / SELL ${sellWr ?? 'N/A'}% · E[R]=${avgExpectancyR !== null ? `${avgExpectancyR >= 0 ? '+' : ''}${avgExpectancyR}R` : 'N/A'})`
            : `Insufficient sample (n=${outcomes.length} < 5)`,
      },
      {
        modelId: 'ECONOMIC_INTELLIGENCE',
        name: 'Model H · Economic & Macro',
        direction: econDir,
        confidence: newsRisk === 'EXTREME' ? 20 : 65,
        weight: newsRisk === 'HIGH' || newsRisk === 'EXTREME' ? 1.3 : 0.8,
        evidence: `Macro: ${macroBias} · News Risk: ${newsRisk}`,
      },
    ];

    let bullWeight = 0;
    let bearWeight = 0;
    let totalWeight = 0;
    for (const m of models) {
      if (m.direction === 'BULLISH') bullWeight += m.weight * (m.confidence / 100);
      else if (m.direction === 'BEARISH') bearWeight += m.weight * (m.confidence / 100);
      if (m.direction !== 'NEUTRAL') totalWeight += m.weight * (m.confidence / 100);
    }

    const consensusDirection: MultiModelEnsembleReport['consensusDirection'] =
      bullWeight > bearWeight * 1.15
        ? 'BULLISH'
        : bearWeight > bullWeight * 1.15
          ? 'BEARISH'
          : 'NEUTRAL';

    const disagreementCount = models.filter(
      (m) => m.direction !== 'NEUTRAL' && consensusDirection !== 'NEUTRAL' && m.direction !== consensusDirection
    ).length;

    const dominantRatio = totalWeight > 0 ? Math.max(bullWeight, bearWeight) / totalWeight : 0;
    const agreementScore = Math.round(dominantRatio * 100);

    const directionalProbabilityLabel =
      consensusDirection === 'NEUTRAL' || agreementScore < 60 || disagreementCount >= 2
        ? 'LOW CONFIDENCE'
        : `${Math.min(88, Math.max(52, agreementScore))}% ${consensusDirection}${
            outcomes.length >= 5 ? ` (n=${outcomes.length})` : ' (structural weight)'
          }`;

    return {
      models,
      consensusDirection,
      directionalProbabilityLabel,
      disagreementCount,
      agreementScore,
      summary: `Ensemble: ${consensusDirection} (${directionalProbabilityLabel}) · Disagreements: ${disagreementCount}`,
    };
  }
}
