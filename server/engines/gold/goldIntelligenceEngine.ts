import type {
  EconomicEvent,
  GoldIntelligenceReport,
  MacroAssessment,
  MarketSessionsState,
  Timeframe,
  TimeframeAnalysis,
  UserPreferences,
} from '../../../shared/types.js';
import type { MacroService } from '../../services/macroService.js';
import { evaluateNewsBlackout } from '../../services/multiSourceNewsService.js';

/**
 * Specialized XAUUSD Gold Intelligence Engine (Section 3).
 * Analyzes Gold independently from BTC using DXY, US10Y Yields, Silver cross-confirmation,
 * London/NY session sweeps, false breakouts, and USD macroeconomic event risk.
 */
export class GoldIntelligenceEngine {
  public evaluate(params: {
    spotPrice: number | null;
    macroService: MacroService;
    macro: MacroAssessment;
    events: EconomicEvent[];
    sessions: MarketSessionsState;
    analyses: Record<Timeframe, TimeframeAnalysis | null>;
    preferences: UserPreferences;
    now?: number;
  }): GoldIntelligenceReport {
    const now = params.now ?? Date.now();
    const quotes = params.macroService.getLiveQuotes();
    const dxy = quotes.DXY ?? null;
    const us10y = quotes.US10Y ?? null;
    const silver = quotes.SILVER ?? null;

    const blackout = evaluateNewsBlackout('XAUUSD', params.events, params.preferences, now);
    const activeEventsSummary = params.events
      .filter((e) => e.currency === 'USD' && (e.impact === 'HIGH' || e.impact === 'MEDIUM'))
      .slice(0, 5)
      .map((e) => `${e.title}${e.actual ? ` (${e.actual} vs ${e.forecast ?? '-'})` : ` (${e.timeUtc} UTC)`}`);

    const sweeps: string[] = [];
    const falseBreakouts: string[] = [];
    for (const tf of ['D1', 'H4', 'H1', 'M15', 'M5'] as Timeframe[]) {
      const ana = params.analyses[tf];
      if (!ana) continue;
      for (const l of ana.liquidityLevels.filter((x) => x.swept).slice(-2)) {
        sweeps.push(`${tf} ${l.type}: ${l.label}`);
      }
      if (ana.chartPatterns?.some((p) => p.name.toLowerCase().includes('fail'))) {
        falseBreakouts.push(`${tf} false breakout detected`);
      }
    }

    const macroDrivers: string[] = [];
    let score = 50;
    if (dxy) {
      macroDrivers.push(`DXY ${dxy.price} (${dxy.changePct >= 0 ? '+' : ''}${dxy.changePct}%)`);
      if (dxy.changePct <= -0.15) score += 12;
      else if (dxy.changePct >= 0.15) score -= 12;
    }
    if (us10y) {
      macroDrivers.push(`US10Y ${us10y.price}% (${us10y.changePct >= 0 ? '+' : ''}${us10y.changePct}%)`);
      if (us10y.changePct <= -0.4) score += 10;
      else if (us10y.changePct >= 0.4) score -= 10;
    }
    if (silver) {
      macroDrivers.push(`Silver XAG ${silver.price} (${silver.changePct >= 0 ? '+' : ''}${silver.changePct}%)`);
      if (silver.changePct > 0.25) score += 5;
      else if (silver.changePct < -0.25) score -= 5;
    }

    const h1Trend = params.analyses.H1?.trend ?? 'UNKNOWN';
    if (h1Trend === 'BULLISH') score += 10;
    else if (h1Trend === 'BEARISH') score -= 10;

    const m15Trend = params.analyses.M15?.trend ?? 'UNKNOWN';
    const openSess = params.sessions.sessions.filter((s) => s.isOpen).map((s) => s.name);
    const sessionState = openSess.length > 0 ? openSess.join(' + ') : params.sessions.marketStatusLabel;

    let bias: GoldIntelligenceReport['bias'] = 'NEUTRAL';
    if (!params.spotPrice) {
      bias = 'WAIT';
    } else if (blackout.blackoutActive) {
      bias = 'HIGH RISK';
    } else if (params.analyses.M15?.volatility === 'EXTREME') {
      bias = 'HIGH RISK';
    } else if (h1Trend === 'BULLISH' && (score >= 55 || (m15Trend === 'BULLISH' && score >= 48))) {
      bias = 'BULLISH';
    } else if (h1Trend === 'BEARISH' && (score <= 45 || (m15Trend === 'BEARISH' && score <= 52))) {
      bias = 'BEARISH';
    } else if (params.macro.classification === 'MIXED' || h1Trend === 'RANGING') {
      bias = 'NEUTRAL';
    }

    const reasoningEn = blackout.blackoutActive
      ? `${blackout.reason} Gold macro factors: ${macroDrivers.join(' · ') || 'Macro quotes pending'}.`
      : `Gold bias ${bias} (Session: ${sessionState}). ${macroDrivers.length > 0 ? `Drivers: ${macroDrivers.join(', ')}. ` : ''}${sweeps.length > 0 ? `Sweeps: ${sweeps.slice(0, 2).join('; ')}.` : 'Monitoring technical structure & USD macro.'}`;

    const reasoningKm = blackout.blackoutActive
      ? `${blackout.reasonKm} កត្តាម៉ាក្រូមាស៖ ${macroDrivers.join(' · ') || 'កំពុងរង់ចាំទិន្នន័យម៉ាក្រូ'}។`
      : `ទិសដៅមាស XAUUSD៖ ${bias} (វគ្គទីផ្សារ៖ ${sessionState})។ ${macroDrivers.length > 0 ? `កត្តាជំរុញ៖ ${macroDrivers.join(', ')}។ ` : ''}តាមដាន DXY, US10Y និងរចនាសម្ព័ន្ធតម្លៃ។`;

    return {
      market: 'XAUUSD',
      bias,
      score: Math.max(0, Math.min(100, Math.round(score))),
      spotPrice: params.spotPrice,
      dxyPrice: dxy?.price ?? null,
      dxyChangePct: dxy?.changePct ?? null,
      us10yYield: us10y?.price ?? null,
      us10yChangePct: us10y?.changePct ?? null,
      silverPrice: silver?.price ?? null,
      sessionState,
      liquiditySweeps: sweeps,
      falseBreakouts,
      macroDrivers,
      eventBlackoutActive: blackout.blackoutActive,
      blackoutReason: blackout.reason,
      activeEventsSummary,
      reasoningEn,
      reasoningKm,
      updatedAt: now,
    };
  }
}
