import type {
  EconomicEvent,
  MacroAssessment,
  MacroClassification,
  MacroFactor,
  ResearchItem,
} from '../../shared/types.js';
import type { AppDatabase } from '../db/database.js';
import type { ApiProviderRegistry } from './apiRegistry.js';

interface LiveMacroQuote {
  symbol: string;
  price: number;
  prevClose: number;
  changePct: number;
  retrievedAt: number;
}

export class MacroService {
  private liveQuotes: Record<string, LiveMacroQuote> = {};
  private lastFetchAt = 0;

  constructor(
    private readonly db: AppDatabase,
    private readonly apiRegistry?: ApiProviderRegistry
  ) {}

  public getLiveQuotes(): Record<string, LiveMacroQuote> {
    return { ...this.liveQuotes };
  }

  public async refreshLiveMacroQuotes(): Promise<void> {
    const now = Date.now();
    const targets = [
      { key: 'DXY', label: 'US Dollar Index (DXY)', tv: 'TVC:DXY', url: 'https://scanner.tradingview.com/cfd/scan' },
      { key: 'US10Y', label: 'US 10Y Treasury Yield', tv: 'TVC:US10Y', url: 'https://scanner.tradingview.com/global/scan' },
      { key: 'SPX', label: 'S&P 500 Index', tv: 'SP:SPX', url: 'https://scanner.tradingview.com/america/scan' },
      { key: 'SILVER', label: 'Silver Spot (XAGUSD)', tv: 'OANDA:XAGUSD', url: 'https://scanner.tradingview.com/cfd/scan' },
    ];

    const fetchQuotes = async (): Promise<Record<string, LiveMacroQuote>> => {
      const fetched: Record<string, LiveMacroQuote> = {};
      await Promise.allSettled(
        targets.map(async (t) => {
          const controller = new AbortController();
          const timer = setTimeout(() => controller.abort(), 5000);
          try {
            const res = await fetch(t.url, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                symbols: { tickers: [t.tv] },
                columns: ['close', 'open', 'change'],
              }),
              signal: controller.signal,
            });
            if (!res.ok) return;
            const json = (await res.json()) as { data?: Array<{ d?: number[] }> };
            const row = json.data?.[0]?.d;
            if (!row || !row[0]) return;
            const price = Number(row[0].toFixed(3));
            const prevClose = Number((row[1] || row[0]).toFixed(3));
            const changePct = Number((row[2] ?? (prevClose > 0 ? ((price - prevClose) / prevClose) * 100 : 0)).toFixed(2));
            fetched[t.key] = { symbol: t.tv, price, prevClose, changePct, retrievedAt: now };
          } finally {
            clearTimeout(timer);
          }
        })
      );
      if (Object.keys(fetched).length === 0) {
        throw new Error('TradingView macro quotes unavailable');
      }
      return fetched;
    };

    let fetched: Record<string, LiveMacroQuote> = {};
    let shouldPersistTv = true;
    if (this.apiRegistry) {
      const res = await this.apiRegistry.fetchWithCache(
        'tv_macro_scanner',
        'macro:tv_quotes',
        fetchQuotes,
        120000
      );
      if (res.ok) {
        if (res.cached && Object.keys(this.liveQuotes).length > 0) {
          shouldPersistTv = false;
        } else {
          fetched = res.data;
        }
      } else {
        shouldPersistTv = false;
      }
    } else {
      if (now - this.lastFetchAt < 120000 && Object.keys(this.liveQuotes).length > 0) {
        shouldPersistTv = false;
      } else {
        try {
          fetched = await fetchQuotes();
        } catch {
          shouldPersistTv = false;
        }
      }
    }

    if (shouldPersistTv && Object.keys(fetched).length > 0) {
      this.liveQuotes = { ...this.liveQuotes, ...fetched };
      this.lastFetchAt = now;

      // Persist verified macro research snapshot into Research Center
      for (const t of targets) {
        const q = fetched[t.key];
        if (!q) continue;
        const item: ResearchItem = {
          id: `res_macro_${t.key}_${Math.floor(now / 3600000)}`,
          category: t.key === 'DXY' ? 'USD_RESEARCH' : 'MACRO_REPORT',
          title: `${t.label}: ${q.price} (${q.changePct >= 0 ? '+' : ''}${q.changePct}%)`,
          verifiedFact: `${t.label} (${q.symbol}) trading at ${q.price} vs previous close ${q.prevClose} (${q.changePct >= 0 ? '+' : ''}${q.changePct}%).`,
          analyticalInterpretation:
            t.key === 'DXY' || t.key === 'US10Y'
              ? q.changePct < -0.15
                ? `Falling ${t.key} generally reduces headwinds for XAUUSD.`
                : q.changePct > 0.15
                  ? `Rising ${t.key} can pressure XAUUSD.`
                  : `${t.key} is flat/neutral for Gold.`
              : `${t.label} provides broader cross-asset context for Gold.`,
          source: 'TradingView Scanner Live Market Feed',
          sourceUrl: `https://www.tradingview.com/symbols/${encodeURIComponent(t.tv.replace(':', '-'))}/`,
          retrievedAt: now,
        };
        this.db.saveResearchItem(item);
      }
    }

    // Fetch Federal Reserve Economic Data (FRED) when FRED_API_KEY is configured (cached 1h)
    const fredKey = this.apiRegistry?.getApiKey('FRED_API_KEY');
    if (fredKey && this.apiRegistry) {
      const fredRes = await this.apiRegistry.fetchWithCache(
        'fred_macro',
        'macro:fred_yields',
        async () => {
          const fetchSeries = async (seriesId: string) => {
            const url = `https://api.stlouisfed.org/fred/series/observations?series_id=${seriesId}&api_key=${encodeURIComponent(fredKey)}&file_type=json&sort_order=desc&limit=5`;
            const json = await this.apiRegistry!.fetchJson<{
              observations?: Array<{ date: string; value: string }>;
            }>(url);
            const valid = (json.observations || []).filter(
              (o) => o.value && o.value !== '.' && Number.isFinite(Number.parseFloat(o.value))
            );
            if (valid.length === 0) return null;
            const latest = Number.parseFloat(valid[0].value);
            const prev = valid.length > 1 ? Number.parseFloat(valid[1].value) : latest;
            const changePct = prev !== 0 ? ((latest - prev) / Math.abs(prev)) * 100 : 0;
            return {
              symbol: `FRED:${seriesId}`,
              price: Number(latest.toFixed(3)),
              prevClose: Number(prev.toFixed(3)),
              changePct: Number(changePct.toFixed(2)),
              retrievedAt: now,
              date: valid[0].date,
            };
          };

          const [dgs10, dfii10] = await Promise.all([
            fetchSeries('DGS10'),
            fetchSeries('DFII10'),
          ]);
          if (!dgs10 && !dfii10) {
            throw new Error('FRED returned no valid yield observations');
          }
          return { dgs10, dfii10 };
        },
        3600000
      );

      if (fredRes.ok) {
        if (fredRes.data.dgs10) {
          this.liveQuotes.FRED_DGS10 = fredRes.data.dgs10;
        }
        if (fredRes.data.dfii10) {
          this.liveQuotes.FRED_DFII10 = fredRes.data.dfii10;
          this.db.saveResearchItem({
            id: `res_fred_dfii10_${Math.floor(now / 3600000)}`,
            category: 'MACRO_REPORT',
            title: `FRED 10Y Real Yield (TIPS): ${fredRes.data.dfii10.price}% (${fredRes.data.dfii10.changePct >= 0 ? '+' : ''}${fredRes.data.dfii10.changePct}%)`,
            verifiedFact: `Federal Reserve Economic Data (DFII10) 10Y TIPS real yield at ${fredRes.data.dfii10.price}% (as of ${fredRes.data.dfii10.date}).`,
            analyticalInterpretation:
              fredRes.data.dfii10.changePct < 0
                ? 'Falling real yields historically reduce Gold holding cost and support XAUUSD.'
                : 'Rising real yields can act as a headwind for XAUUSD.',
            source: 'Federal Reserve Economic Data (FRED)',
            sourceUrl: 'https://fred.stlouisfed.org/series/DFII10',
            retrievedAt: now,
          });
        }
      }
    }
  }

  public evaluateMacro(events: EconomicEvent[], now = Date.now()): MacroAssessment {
    const releasedUsd = events.filter((e) => e.currency === 'USD' && e.actual !== null);

    let bullGoldPoints = 0;
    let bearGoldPoints = 0;

    const dxy = this.liveQuotes.DXY;
    const us10y = this.liveQuotes.US10Y;
    const spx = this.liveQuotes.SPX;
    const silver = this.liveQuotes.SILVER;

    const dxyBias: MacroClassification = !dxy
      ? 'UNKNOWN'
      : dxy.changePct <= -0.15
        ? (bullGoldPoints++, 'BULLISH GOLD')
        : dxy.changePct >= 0.15
          ? (bearGoldPoints++, 'BEARISH GOLD')
          : 'NEUTRAL';

    const yieldBias: MacroClassification = !us10y
      ? 'UNKNOWN'
      : us10y.changePct <= -0.4
        ? (bullGoldPoints++, 'BULLISH GOLD')
        : us10y.changePct >= 0.4
          ? (bearGoldPoints++, 'BEARISH GOLD')
          : 'NEUTRAL';

    const inflationEvents = releasedUsd.filter((e) => /cpi|pce|ppi/i.test(e.title));
    const employmentEvents = releasedUsd.filter((e) =>
      /nfp|non-farm|unemployment|jobless/i.test(e.title)
    );
    const fedEvents = releasedUsd.filter((e) => /fomc|federal funds|powell/i.test(e.title));

    const scoreEvents = (list: EconomicEvent[]): MacroClassification => {
      if (list.length === 0) return 'UNKNOWN';
      const latest = list[list.length - 1];
      if (latest.surprise === 'NEGATIVE SURPRISE') {
        bullGoldPoints += 1;
        return 'BULLISH GOLD';
      }
      if (latest.surprise === 'POSITIVE SURPRISE') {
        bearGoldPoints += 1;
        return 'BEARISH GOLD';
      }
      if (latest.surprise === 'UNEXPECTED') {
        return 'HIGH RISK';
      }
      return 'NEUTRAL';
    };

    const inflationBias = scoreEvents(inflationEvents);
    const employmentBias = scoreEvents(employmentEvents);
    const fedBias = scoreEvents(fedEvents);

    const factors: MacroFactor[] = [
      {
        id: 'macro_dxy',
        category: 'DXY',
        title: 'US Dollar Index (DXY)',
        bias: dxyBias,
        value: dxy ? `${dxy.price} (${dxy.changePct >= 0 ? '+' : ''}${dxy.changePct}%)` : 'Connecting...',
        evidence: dxy
          ? `Live DXY at ${dxy.price} vs prev close ${dxy.prevClose}.`
          : 'Fetching live DXY quote.',
        interpretation:
          'XAUUSD is inversely correlated with USD strength; DXY weakness supports Gold.',
        xauusdImplication: `DXY signal: ${dxyBias}`,
        source: dxy ? 'TradingView (TVC:DXY)' : 'Pending',
        updatedAt: dxy?.retrievedAt ?? now,
        isConnectedSource: Boolean(dxy),
      },
      {
        id: 'macro_yields',
        category: 'TREASURY_YIELDS',
        title: 'US 10Y Treasury Yield (TVC:US10Y / FRED)',
        bias: yieldBias,
        value: us10y
          ? `${us10y.price}% (${us10y.changePct >= 0 ? '+' : ''}${us10y.changePct}%)${this.liveQuotes.FRED_DFII10 ? ` · Real ${this.liveQuotes.FRED_DFII10.price}%` : ''}`
          : this.liveQuotes.FRED_DGS10
            ? `${this.liveQuotes.FRED_DGS10.price}% (FRED)`
            : 'Connecting...',
        evidence: us10y
          ? `Live US 10Y Yield at ${us10y.price}% vs prev ${us10y.prevClose}%.${this.liveQuotes.FRED_DFII10 ? ` FRED 10Y TIPS Real Yield: ${this.liveQuotes.FRED_DFII10.price}%.` : ''}`
          : this.liveQuotes.FRED_DGS10
            ? `FRED DGS10 at ${this.liveQuotes.FRED_DGS10.price}% vs prev ${this.liveQuotes.FRED_DGS10.prevClose}%.`
            : 'Fetching live US 10Y Yield.',
        interpretation:
          'Rising yields increase the opportunity cost of holding non-yielding Gold.',
        xauusdImplication: `Yield signal: ${yieldBias}`,
        source: this.liveQuotes.FRED_DFII10
          ? 'TradingView + FRED (DGS10 / DFII10)'
          : us10y
            ? 'TradingView (TVC:US10Y)'
            : 'Pending',
        updatedAt: us10y?.retrievedAt ?? this.liveQuotes.FRED_DGS10?.retrievedAt ?? now,
        isConnectedSource: Boolean(us10y || this.liveQuotes.FRED_DGS10),
      },
      {
        id: 'macro_fed',
        category: 'FED_POLICY',
        title: 'Federal Reserve & Interest Rates',
        bias: fedBias,
        value: fedEvents.length > 0 ? fedEvents[fedEvents.length - 1].actual || 'Pending' : 'Awaiting FOMC/Fed',
        evidence:
          fedEvents.length > 0
            ? `Latest Fed event: ${fedEvents[fedEvents.length - 1].title}`
            : 'No recent Fed rate release in local database.',
        interpretation:
          fedBias === 'UNKNOWN'
            ? 'No verified Fed surprise recorded yet.'
            : `Latest Fed communication/rate surprise leans ${fedBias}.`,
        xauusdImplication: 'Rate cut expectations support Gold; hawkishness weighs on Gold.',
        source: 'Forex Factory / Local DB',
        updatedAt: now,
        isConnectedSource: fedEvents.length > 0,
      },
      {
        id: 'macro_inflation',
        category: 'INFLATION',
        title: 'US Inflation (CPI / PCE / PPI)',
        bias: inflationBias,
        value:
          inflationEvents.length > 0
            ? `${inflationEvents[inflationEvents.length - 1].title}: ${inflationEvents[inflationEvents.length - 1].actual}`
            : 'No recent release',
        evidence:
          inflationEvents.length > 0
            ? inflationEvents[inflationEvents.length - 1].postReleaseAnalysis
            : 'Awaiting verified CPI/PCE/PPI release.',
        interpretation:
          'Hotter inflation can push Fed hawkish (USD up); cooler inflation eases rate pressure.',
        xauusdImplication: `Current inflation bias: ${inflationBias}`,
        source: 'Forex Factory / Local DB',
        updatedAt: now,
        isConnectedSource: inflationEvents.length > 0,
      },
      {
        id: 'macro_employment',
        category: 'EMPLOYMENT',
        title: 'US Employment (NFP / Unemployment / Claims)',
        bias: employmentBias,
        value:
          employmentEvents.length > 0
            ? `${employmentEvents[employmentEvents.length - 1].title}: ${employmentEvents[employmentEvents.length - 1].actual}`
            : 'No recent release',
        evidence:
          employmentEvents.length > 0
            ? employmentEvents[employmentEvents.length - 1].postReleaseAnalysis
            : 'Awaiting verified labor market release.',
        interpretation:
          'Strong labor data supports USD; weakening labor data supports Gold.',
        xauusdImplication: `Current employment bias: ${employmentBias}`,
        source: 'Forex Factory / Local DB',
        updatedAt: now,
        isConnectedSource: employmentEvents.length > 0,
      },
      {
        id: 'macro_cross_asset',
        category: 'GOLD_DEMAND',
        title: 'Cross-Asset (Silver & S&P 500)',
        bias:
          silver && silver.changePct > 0.25
            ? 'BULLISH GOLD'
            : silver && silver.changePct < -0.25
              ? 'BEARISH GOLD'
              : 'NEUTRAL',
        value:
          silver && spx
            ? `Silver: ${silver.price} (${silver.changePct}%) | SPX: ${spx.price} (${spx.changePct}%)`
            : 'Connecting...',
        evidence:
          silver
            ? `Precious metals correlation tracked via Silver (${silver.changePct}%) and S&P 500 (${spx?.changePct ?? 0}%).`
            : 'Fetching live cross-asset quotes.',
        interpretation: 'Silver confirmation strengthens precious-metals directional moves.',
        xauusdImplication: 'Use as secondary confirmation alongside 4-TF price action.',
        source: silver ? 'TradingView (OANDA:XAGUSD, SP:SPX)' : 'Pending',
        updatedAt: silver?.retrievedAt ?? now,
        isConnectedSource: Boolean(silver),
      },
    ];

    const totalSources = releasedUsd.length + (dxy ? 1 : 0) + (us10y ? 1 : 0);
    let classification: MacroClassification = 'UNKNOWN';
    if (totalSources === 0) {
      classification = 'UNKNOWN';
    } else if (bullGoldPoints > 0 && bearGoldPoints > 0 && bullGoldPoints === bearGoldPoints) {
      classification = 'MIXED';
    } else if (bullGoldPoints > bearGoldPoints) {
      classification = 'BULLISH GOLD';
    } else if (bearGoldPoints > bullGoldPoints) {
      classification = 'BEARISH GOLD';
    } else {
      classification = 'NEUTRAL';
    }

    const score =
      totalSources === 0
        ? 0
        : Math.round(
            ((bullGoldPoints - bearGoldPoints) / Math.max(1, bullGoldPoints + bearGoldPoints)) * 100
          );

    const summary =
      classification === 'UNKNOWN'
        ? 'Macro classification is UNKNOWN: awaiting live DXY/Yields or USD economic releases.'
        : `Macro bias is ${classification} (DXY: ${dxy?.price ?? 'N/A'}, US10Y: ${us10y?.price ?? 'N/A'}%, USD Releases: ${releasedUsd.length}).`;

    const assessment: MacroAssessment = {
      classification,
      score,
      summary,
      factors,
      updatedAt: now,
    };

    this.db.saveMacroAssessment(assessment);
    return assessment;
  }
}
