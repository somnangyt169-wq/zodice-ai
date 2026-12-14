import type {
  BtcIntelligenceReport,
  EconomicEvent,
  Timeframe,
  TimeframeAnalysis,
  UserPreferences,
} from '../../../shared/types.js';
import type { ApiProviderRegistry } from '../../services/apiRegistry.js';
import { evaluateNewsBlackout } from '../../services/multiSourceNewsService.js';

export interface BtcDerivativesSnapshot {
  futuresMarkPrice: number | null;
  indexPrice: number | null;
  fundingRatePct: number | null;
  openInterestBtc: number | null;
  orderBookImbalancePct: number | null;
  fetchedAt: number;
  available: boolean;
}

/**
 * Specialized BTCUSDT Bitcoin Intelligence Engine (Section 4).
 * Independently monitors Binance Spot vs Futures basis divergence, Funding Rate,
 * Open Interest, Order Book depth imbalance, squeeze regimes, and 24/7 weekend liquidity.
 * Never fabricates derivatives numbers when offline/unreachable.
 */
export class BtcSpecialIntelligenceEngine {
  private lastDerivatives: BtcDerivativesSnapshot = {
    futuresMarkPrice: null,
    indexPrice: null,
    fundingRatePct: null,
    openInterestBtc: null,
    orderBookImbalancePct: null,
    fetchedAt: 0,
    available: false,
  };

  constructor(private readonly registry: ApiProviderRegistry) {}

  public async refreshDerivativesSnapshot(): Promise<BtcDerivativesSnapshot> {
    const res = await this.registry.fetchWithCache(
      'binance_futures',
      'btc:binance_futures_intel',
      async () => {
        const [premRes, oiRes, depthRes] = await Promise.all([
          this.registry.fetchJson<{ markPrice: string; indexPrice: string; lastFundingRate: string }>(
            'https://fapi.binance.com/fapi/v1/premiumIndex?symbol=BTCUSDT'
          ),
          this.registry.fetchJson<{ openInterest: string }>(
            'https://fapi.binance.com/fapi/v1/openInterest?symbol=BTCUSDT'
          ),
          this.registry.fetchJson<{ bids: [string, string][]; asks: [string, string][] }>(
            'https://fapi.binance.com/fapi/v1/depth?symbol=BTCUSDT&limit=20'
          ),
        ]);

        const mark = Number.parseFloat(premRes.markPrice);
        const index = Number.parseFloat(premRes.indexPrice);
        const funding = Number.parseFloat(premRes.lastFundingRate) * 100;
        const oi = Number.parseFloat(oiRes.openInterest);

        const bidVol = (depthRes.bids || []).reduce((s, [, q]) => s + Number.parseFloat(q), 0);
        const askVol = (depthRes.asks || []).reduce((s, [, q]) => s + Number.parseFloat(q), 0);
        const totalDepth = bidVol + askVol;
        const imbalance = totalDepth > 0 ? Number((((bidVol - askVol) / totalDepth) * 100).toFixed(2)) : null;

        return {
          futuresMarkPrice: Number.isFinite(mark) ? Number(mark.toFixed(2)) : null,
          indexPrice: Number.isFinite(index) ? Number(index.toFixed(2)) : null,
          fundingRatePct: Number.isFinite(funding) ? Number(funding.toFixed(4)) : null,
          openInterestBtc: Number.isFinite(oi) ? Number(oi.toFixed(1)) : null,
          orderBookImbalancePct: imbalance,
          fetchedAt: Date.now(),
          available: true,
        } satisfies BtcDerivativesSnapshot;
      },
      30000
    );

    if (res.ok) {
      this.lastDerivatives = res.data;
    }
    return this.lastDerivatives;
  }

  public evaluate(params: {
    spotPrice: number | null;
    analyses: Record<Timeframe, TimeframeAnalysis | null>;
    events: EconomicEvent[];
    preferences: UserPreferences;
    now?: number;
  }): BtcIntelligenceReport {
    const now = params.now ?? Date.now();
    const deriv = this.lastDerivatives;
    const blackout = evaluateNewsBlackout('BTCUSDT', params.events, params.preferences, now);

    const utcDay = new Date(now).getUTCDay();
    const weekendCondition = utcDay === 0 || utcDay === 6;

    const spotFuturesBasisPct =
      params.spotPrice && deriv.futuresMarkPrice && params.spotPrice > 0
        ? Number((((deriv.futuresMarkPrice - params.spotPrice) / params.spotPrice) * 100).toFixed(3))
        : null;

    const h1Trend = params.analyses.H1?.trend ?? 'UNKNOWN';
    const drivers: string[] = [];
    let score = 50;

    if (deriv.fundingRatePct !== null) {
      drivers.push(`Funding ${deriv.fundingRatePct >= 0 ? '+' : ''}${deriv.fundingRatePct}%`);
    }
    if (deriv.openInterestBtc !== null) {
      drivers.push(`OI ${deriv.openInterestBtc.toLocaleString()} BTC`);
    }
    if (spotFuturesBasisPct !== null) {
      drivers.push(`Spot/Perp Basis ${spotFuturesBasisPct >= 0 ? '+' : ''}${spotFuturesBasisPct}%`);
    }
    if (deriv.orderBookImbalancePct !== null) {
      drivers.push(`Orderbook Imbalance ${deriv.orderBookImbalancePct >= 0 ? '+' : ''}${deriv.orderBookImbalancePct}%`);
      if (deriv.orderBookImbalancePct >= 15 && h1Trend === 'BULLISH') score += 8;
      else if (deriv.orderBookImbalancePct <= -15 && h1Trend === 'BEARISH') score -= 8;
    }

    // Evaluate funding + price structure together (never assume positive funding alone means price falls)
    let liquidationRisk: BtcIntelligenceReport['liquidationRisk'] = deriv.available ? 'BALANCED' : 'UNAVAILABLE';
    if (deriv.available && deriv.fundingRatePct !== null) {
      if (deriv.fundingRatePct >= 0.04 && h1Trend !== 'BULLISH') {
        liquidationRisk = 'LONG_SQUEEZE_RISK';
        drivers.push('Elevated positive funding + non-bullish structure -> Long Squeeze risk');
      } else if (deriv.fundingRatePct <= -0.02 && h1Trend !== 'BEARISH') {
        liquidationRisk = 'SHORT_SQUEEZE_RISK';
        drivers.push('Negative funding + non-bearish structure -> Short Squeeze risk');
      }
    }

    if (h1Trend === 'BULLISH') score += 12;
    else if (h1Trend === 'BEARISH') score -= 12;
    if (weekendCondition) drivers.push('Weekend session (thinner institutional liquidity)');

    let bias: BtcIntelligenceReport['bias'] = 'NEUTRAL';
    if (!params.spotPrice) {
      bias = 'WAIT';
    } else if (blackout.blackoutActive || params.analyses.M15?.volatility === 'EXTREME') {
      bias = 'HIGH RISK';
    } else if (score >= 62 && h1Trend === 'BULLISH') {
      bias = 'BULLISH';
    } else if (score <= 38 && h1Trend === 'BEARISH') {
      bias = 'BEARISH';
    }

    const reasoningEn = blackout.blackoutActive
      ? `${blackout.reason} ${drivers.join(' · ')}`
      : `BTC bias ${bias} (${liquidationRisk}). ${drivers.length > 0 ? drivers.join(' · ') : 'Awaiting public futures derivatives telemetry; using price structure.'}`;

    const reasoningKm = blackout.blackoutActive
      ? `${blackout.reasonKm} ${drivers.join(' · ')}`
      : `ទិសដៅ BTCUSDT៖ ${bias} (${liquidationRisk})។ ${drivers.length > 0 ? drivers.join(' · ') : 'កំពុងប្រើរចនាសម្ព័ន្ធតម្លៃ TradingView និងសាច់ប្រាក់។'}`;

    return {
      market: 'BTCUSDT',
      bias,
      score: Math.max(0, Math.min(100, Math.round(score))),
      spotPrice: params.spotPrice,
      futuresMarkPrice: deriv.futuresMarkPrice,
      indexPrice: deriv.indexPrice,
      spotFuturesBasisPct,
      fundingRatePct: deriv.fundingRatePct,
      openInterestBtc: deriv.openInterestBtc,
      orderBookImbalancePct: deriv.orderBookImbalancePct,
      liquidationRisk,
      weekendCondition,
      eventBlackoutActive: blackout.blackoutActive,
      blackoutReason: blackout.reason,
      drivers,
      reasoningEn,
      reasoningKm,
      updatedAt: now,
    };
  }
}
