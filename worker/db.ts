import type { D1Database } from '@cloudflare/workers-types';
import type {
  AlertRecord,
  BacktestReport,
  Candle,
  EconomicEvent,
  MacroAssessment,
  MarketSymbol,
  ResearchItem,
  SignalRecord,
  SignalStatus,
  Timeframe,
  TimeframeAnalysis,
  TradeRecord,
  TradeSource,
  UserPreferences,
} from '../shared/types.js';

export const WORKER_DEFAULT_PREFERENCES: UserPreferences = {
  timezone: 'GMT+7',
  language: 'en',
  tradingViewXauSymbol: 'OANDA:XAUUSD',
  maxSpreadPoints: 55,
  minRiskReward: 1.5,
  signalExpirationMinutes: 60,
  telegramEnabled: false,
  telegramBotToken: '',
  telegramChatId: '',
  localLlmUrl: '',
  localLlmModel: '',
  autoExecutionEnabled: false,
  defaultRiskPercent: 0.5,
  activityProfile: 'HIGH_ACTIVITY',
  signalFrequencyMode: 'ACTIVE_SCANNING',
  galaxy: {
    galaxyEnabled: true,
    starAnimation: true,
    particleAnimation: true,
    nebulaAnimation: true,
    animationIntensity: 'MEDIUM',
    brightness: 1.0,
    glowIntensity: 1.0,
    reducedMotion: false,
    layoutDensity: 'COMFORTABLE',
  },
  indicators: {
    ema20: { enabled: true, period: 20 },
    ema50: { enabled: true, period: 50 },
    ema100: { enabled: true, period: 100 },
    ema200: { enabled: true, period: 200 },
    rsi14: { enabled: true, period: 14 },
    macd: { enabled: true, fast: 12, slow: 26, signal: 9 },
    adx: { enabled: true, period: 14 },
    atr: { enabled: true, period: 14 },
    bollinger: { enabled: true, period: 20, stdDev: 2 },
    vwap: { enabled: true },
  },
};

export interface LearningOutcomeRow {
  id: string;
  signalId: string;
  direction: 'BUY' | 'SELL';
  outcome: 'WIN' | 'LOSS';
  session: string;
  confidenceScore: number;
  rrRealized: number;
  notes: string;
  recordedAt: number;
}

const QUOTA_ERROR_RE =
  /exceeded D1.*limit|D1_ERROR.*limit|row read limit|row write limit|daily.*limit|quota/i;
const QUOTA_COOLDOWN_MS = 5 * 60_000;

interface CacheEntry {
  value: unknown;
  expiresAt: number;
}

const d1Cache = new Map<string, CacheEntry>();
const d1StaleCache = new Map<string, unknown>();
const d1InFlight = new Map<string, Promise<unknown>>();
let d1QuotaCooldownUntil = 0;
let lastQuotaWarnAt = 0;

export function isD1QuotaError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err ?? '');
  return QUOTA_ERROR_RE.test(msg);
}

export function isD1QuotaCooldownActive(): boolean {
  return Date.now() < d1QuotaCooldownUntil;
}

function recordQuotaTrip(err: unknown): void {
  const now = Date.now();
  d1QuotaCooldownUntil = now + QUOTA_COOLDOWN_MS;
  if (now - lastQuotaWarnAt >= 60_000) {
    lastQuotaWarnAt = now;
    const msg = err instanceof Error ? err.message : String(err ?? '');
    console.warn(`[D1] Quota limit reached; serving cache/fallbacks for 5m. (${msg.slice(0, 160)})`);
  }
}

function invalidateCachePrefixes(prefixes: string[]): void {
  if (prefixes.length === 0) return;
  for (const key of Array.from(d1Cache.keys())) {
    if (prefixes.some((p) => key.startsWith(p))) {
      d1Cache.delete(key);
    }
  }
}

function cloneSafe<T>(val: T): T {
  if (val === null || val === undefined) return val;
  if (Array.isArray(val)) return val.slice() as unknown as T;
  if (typeof val === 'object') return { ...(val as Record<string, unknown>) } as T;
  return val;
}

export class WorkerD1Database {
  constructor(private readonly db: D1Database) {}

  private async readCached<T>(
    key: string,
    ttlMs: number,
    query: () => Promise<T>,
    fallback: T
  ): Promise<T> {
    const now = Date.now();
    const hit = d1Cache.get(key);
    if (hit && now < hit.expiresAt) {
      return cloneSafe(hit.value as T);
    }

    if (isD1QuotaCooldownActive()) {
      return d1StaleCache.has(key) ? cloneSafe(d1StaleCache.get(key) as T) : cloneSafe(fallback);
    }

    const existing = d1InFlight.get(key);
    if (existing) {
      const val = (await existing) as T;
      return cloneSafe(val);
    }

    const promise = (async () => {
      try {
        const result = await query();
        d1Cache.set(key, { value: result, expiresAt: Date.now() + ttlMs });
        d1StaleCache.set(key, result);
        return result;
      } catch (err) {
        if (isD1QuotaError(err)) {
          recordQuotaTrip(err);
        } else {
          console.warn(`[D1] Read failed for ${key}:`, err instanceof Error ? err.message : err);
        }
        return d1StaleCache.has(key) ? (d1StaleCache.get(key) as T) : fallback;
      } finally {
        d1InFlight.delete(key);
      }
    })();

    d1InFlight.set(key, promise);
    const val = (await promise) as T;
    return cloneSafe(val);
  }

  private async writeSafe(invalidatePrefixes: string[], query: () => Promise<void>): Promise<boolean> {
    invalidateCachePrefixes(invalidatePrefixes);
    if (isD1QuotaCooldownActive()) {
      return false;
    }
    try {
      await query();
      return true;
    } catch (err) {
      if (isD1QuotaError(err)) {
        recordQuotaTrip(err);
      } else {
        console.warn('[D1] Write failed:', err instanceof Error ? err.message : err);
      }
      return false;
    }
  }

  private mapSignalRow(r: Record<string, unknown>): SignalRecord {
    const meta = r.zodice_meta_json ? JSON.parse(String(r.zodice_meta_json)) : {};
    return {
      ...meta,
      id: String(r.id),
      symbol: (String(r.symbol || 'XAUUSD') === 'XAUUSD' ? 'XAUUSD' : 'XAUUSD') as MarketSymbol,
      decision: r.decision as SignalRecord['decision'],
      status: r.status as SignalStatus,
      livePrice: Number(r.live_price),
      createdAt: Number(r.created_at),
      updatedAt: Number(r.updated_at),
      expiresAt: Number(r.expires_at),
      entryType: r.entry_type as SignalRecord['entryType'],
      entryZoneLow: Number(r.entry_zone_low),
      entryZoneHigh: Number(r.entry_zone_high),
      entryPrice: Number(r.entry_price),
      stopLoss: Number(r.stop_loss),
      tp1: Number(r.tp1),
      tp2: Number(r.tp2),
      tp3: Number(r.tp3),
      riskUnits: Number(r.risk_units),
      reward1Units: Number(r.reward1_units),
      reward2Units: Number(r.reward2_units),
      reward3Units: Number(r.reward3_units),
      rr1: Number(r.rr1),
      rr2: Number(r.rr2),
      rr3: Number(r.rr3),
      invalidationLevel: Number(r.invalidation_level),
      invalidationReason: r.invalidation_reason ? String(r.invalidation_reason) : null,
      confidenceScore: Number(r.confidence_score),
      evidenceScore: Number(r.evidence_score),
      missingConfirmations: JSON.parse(String(r.missing_confirmations || '[]')),
      conflictingFactors: JSON.parse(String(r.conflicting_factors || '[]')),
      dataQuality: r.data_quality as SignalRecord['dataQuality'],
      riskWarnings: JSON.parse(String(r.risk_warnings || '[]')),
      h1Summary: String(r.h1_summary),
      m30Summary: String(r.m30_summary ?? ''),
      m15Summary: String(r.m15_summary),
      m5Summary: String(r.m5_summary),
      newsConditions: String(r.news_conditions),
      macroBias: r.macro_bias as SignalRecord['macroBias'],
      spreadAtCreation: Number(r.spread_at_creation),
      spreadValid: Boolean(r.spread_valid),
      explanation: String(r.explanation),
    };
  }

  public async saveSignal(sig: SignalRecord): Promise<void> {
    const meta = {
      confidenceBreakdown: sig.confidenceBreakdown,
      fourTfConfirmation: sig.fourTfConfirmation,
      sixTfConfirmation: sig.sixTfConfirmation,
      supportingTimeframes: sig.supportingTimeframes,
      entryQualityPassed: sig.entryQualityPassed,
      rejectionReasons: sig.rejectionReasons,
      tradeDecision: sig.tradeDecision,
      marketRegimeClass: sig.marketRegimeClass,
      qualityGrade: sig.qualityGrade,
      alignmentStatus: sig.alignmentStatus,
      conflictReport: sig.conflictReport,
      riskManagement: sig.riskManagement,
      scenarios: sig.scenarios,
      falseSignalReport: sig.falseSignalReport,
      ensembleReport: sig.ensembleReport,
      entryGatesReport: sig.entryGatesReport,
      structuredReport: sig.structuredReport,
      smartExitReport: sig.smartExitReport,
      slJustification: sig.slJustification,
      tpJustification: sig.tpJustification,
      whyThisTrade: sig.whyThisTrade,
      whyThisEntry: sig.whyThisEntry,
      finalDecision: sig.finalDecision,
      v2EvidenceBreakdown: sig.v2EvidenceBreakdown,
      selectedStrategies: sig.selectedStrategies,
      strategyRouterReport: sig.strategyRouterReport,
      smcIctReport: sig.smcIctReport,
      analysisMode: sig.analysisMode,
      zoqiraState: sig.zoqiraState,
      twoEngineReport: sig.twoEngineReport,
      signalStage: sig.signalStage,
      developingSetup: sig.developingSetup,
      explanationKm: sig.explanationKm,
      netRr1: sig.netRr1,
      executionCostUnits: sig.executionCostUnits,
      slMethod: sig.slMethod,
      tpMethod: sig.tpMethod,
      maeR: sig.maeR,
      mfeR: sig.mfeR,
      marketValidation: sig.marketValidation,
      newsBlackoutActive: sig.newsBlackoutActive,
      goldIntelligence: sig.goldIntelligence,
      premiumDiscountZone: sig.premiumDiscountZone,
      dealingRange: sig.dealingRange,
    };

    const existing = (d1StaleCache.get('signals:XAUUSD:all:200') as SignalRecord[] | undefined) ?? [];
    const nextAll = [sig, ...existing.filter((s) => s.id !== sig.id)].slice(0, 200);
    d1StaleCache.set('signals:XAUUSD:all:200', nextAll);
    d1StaleCache.set(
      'signals:XAUUSD:actionable:50',
      nextAll.filter((s) => s.decision === 'BUY' || s.decision === 'SELL').slice(0, 50)
    );

    await this.writeSafe(['signals:', 'active_signals:'], async () => {
      await this.db
        .prepare(
          `INSERT OR REPLACE INTO signals (
            id, symbol, decision, status, live_price, created_at, updated_at, expires_at,
            entry_type, entry_zone_low, entry_zone_high, entry_price, stop_loss,
            tp1, tp2, tp3, risk_units, reward1_units, reward2_units, reward3_units,
            rr1, rr2, rr3, invalidation_level, invalidation_reason,
            confidence_score, evidence_score, missing_confirmations, conflicting_factors,
            data_quality, risk_warnings, h1_summary, m30_summary, m15_summary, m5_summary,
            news_conditions, macro_bias, spread_at_creation, spread_valid, explanation, zodice_meta_json
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .bind(
          sig.id,
          sig.symbol,
          sig.decision,
          sig.status,
          sig.livePrice,
          sig.createdAt,
          sig.updatedAt,
          sig.expiresAt,
          sig.entryType,
          sig.entryZoneLow,
          sig.entryZoneHigh,
          sig.entryPrice,
          sig.stopLoss,
          sig.tp1,
          sig.tp2,
          sig.tp3,
          sig.riskUnits,
          sig.reward1Units,
          sig.reward2Units,
          sig.reward3Units,
          sig.rr1,
          sig.rr2,
          sig.rr3,
          sig.invalidationLevel,
          sig.invalidationReason ?? null,
          sig.confidenceScore,
          sig.evidenceScore,
          JSON.stringify(sig.missingConfirmations ?? []),
          JSON.stringify(sig.conflictingFactors ?? []),
          sig.dataQuality,
          JSON.stringify(sig.riskWarnings ?? []),
          sig.h1Summary,
          sig.m30Summary ?? '',
          sig.m15Summary,
          sig.m5Summary,
          sig.newsConditions,
          sig.macroBias,
          sig.spreadAtCreation,
          sig.spreadValid ? 1 : 0,
          sig.explanation,
          JSON.stringify(meta)
        )
        .run();
    });
  }

  public async getSignals(limit = 50, symbol?: MarketSymbol, actionableOnly = false): Promise<SignalRecord[]> {
    const safeLimit = Math.min(Math.max(1, Math.floor(limit || 50)), 200);
    const key = `signals:${symbol ?? 'ALL'}:${actionableOnly ? 'actionable' : 'all'}:${safeLimit}`;
    return this.readCached(
      key,
      20_000,
      async () => {
        const conds: string[] = [];
        const args: unknown[] = [];
        if (symbol) {
          conds.push('symbol = ?');
          args.push(symbol);
        }
        if (actionableOnly) {
          conds.push("decision IN ('BUY', 'SELL')");
        }
        const where = conds.length > 0 ? ` WHERE ${conds.join(' AND ')}` : '';
        args.push(safeLimit);
        const res = await this.db
          .prepare(`SELECT * FROM signals${where} ORDER BY created_at DESC LIMIT ?`)
          .bind(...args)
          .all();
        return (res.results as Record<string, unknown>[]).map((r) => this.mapSignalRow(r));
      },
      []
    );
  }

  public async getActiveSignals(symbol?: MarketSymbol): Promise<SignalRecord[]> {
    const key = `active_signals:${symbol ?? 'ALL'}`;
    return this.readCached(
      key,
      20_000,
      async () => {
        const res = symbol
          ? await this.db
              .prepare(
                "SELECT * FROM signals WHERE symbol = ? AND status IN ('WATCHING', 'CONFIRMED', 'LIVE') ORDER BY created_at DESC"
              )
              .bind(symbol)
              .all()
          : await this.db
              .prepare("SELECT * FROM signals WHERE status IN ('WATCHING', 'CONFIRMED', 'LIVE') ORDER BY created_at DESC")
              .all();
        return (res.results as Record<string, unknown>[]).map((r) => this.mapSignalRow(r));
      },
      []
    );
  }

  public async saveEconomicEvents(events: EconomicEvent[]): Promise<void> {
    if (events.length === 0) return;
    d1StaleCache.set('events:100', events.slice(0, 100));
    await this.writeSafe(['events:'], async () => {
      // Purge legacy fuzzy-matched ff_usd_* rows once canonical TradingView/fresh events are saved
      if (events.some((e) => !e.id.startsWith('ff_usd_'))) {
        await this.db.prepare("DELETE FROM economic_events WHERE is_manual_entry = 0 AND id LIKE 'ff_usd_%'").run();
      }
      const stmts = events.map((e) =>
        this.db
          .prepare(
            `INSERT OR REPLACE INTO economic_events (
              id, title, currency, date, time_utc, timestamp, impact,
              previous, forecast, actual, release_status, surprise, lifecycle,
              usd_interpretation, gold_interpretation, pre_release_analysis,
              post_release_analysis, source_url, retrieved_at, is_manual_entry
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
          )
          .bind(
            e.id,
            e.title,
            e.currency,
            e.date,
            e.timeUtc,
            e.timestamp,
            e.impact,
            e.previous ?? null,
            e.forecast ?? null,
            e.actual ?? null,
            e.releaseStatus || 'UPCOMING',
            e.surprise || 'UNKNOWN',
            e.lifecycle || 'WATCHING',
            e.usdInterpretation || '',
            e.goldInterpretation || '',
            e.preReleaseAnalysis || '',
            e.postReleaseAnalysis || '',
            e.sourceUrl || '',
            e.retrievedAt || Date.now(),
            e.isManualEntry ? 1 : 0
          )
      );
      for (let i = 0; i < stmts.length; i += 50) {
        await this.db.batch(stmts.slice(i, i + 50));
      }
    });
  }

  public async getEconomicEvents(limit = 100): Promise<EconomicEvent[]> {
    const safeLimit = Math.min(Math.max(1, Math.floor(limit || 100)), 150);
    return this.readCached(
      `events:${safeLimit}`,
      60_000,
      async () => {
        const res = await this.db
          .prepare('SELECT * FROM economic_events ORDER BY timestamp ASC LIMIT ?')
          .bind(safeLimit)
          .all();
        return (res.results as Record<string, unknown>[]).map((r) => ({
          id: String(r.id),
          title: String(r.title),
          currency: String(r.currency),
          date: String(r.date),
          timeUtc: String(r.time_utc),
          timestamp: Number(r.timestamp),
          impact: r.impact as EconomicEvent['impact'],
          previous: r.previous ? String(r.previous) : null,
          forecast: r.forecast ? String(r.forecast) : null,
          actual: r.actual ? String(r.actual) : null,
          releaseStatus: r.release_status as EconomicEvent['releaseStatus'],
          surprise: r.surprise as EconomicEvent['surprise'],
          lifecycle: r.lifecycle as EconomicEvent['lifecycle'],
          usdInterpretation: String(r.usd_interpretation),
          goldInterpretation: String(r.gold_interpretation),
          preReleaseAnalysis: String(r.pre_release_analysis),
          postReleaseAnalysis: String(r.post_release_analysis),
          sourceUrl: String(r.source_url),
          retrievedAt: Number(r.retrieved_at),
          isManualEntry: Boolean(r.is_manual_entry),
        }));
      },
      []
    );
  }

  public async saveMacro(macro: MacroAssessment): Promise<void> {
    d1StaleCache.set('macro:latest', macro);
    await this.writeSafe(['macro:'], async () => {
      await this.db
        .prepare(
          `INSERT OR REPLACE INTO macro_assessments (id, classification, score, summary, factors_json, updated_at)
           VALUES (?, ?, ?, ?, ?, ?)`
        )
        .bind(
          'latest',
          macro.classification,
          macro.score,
          macro.summary,
          JSON.stringify(macro.factors),
          macro.updatedAt
        )
        .run();
    });
  }

  public async getLatestMacro(): Promise<MacroAssessment | null> {
    return this.readCached(
      'macro:latest',
      60_000,
      async () => {
        const r = (await this.db
          .prepare('SELECT * FROM macro_assessments WHERE id = ?')
          .bind('latest')
          .first()) as Record<string, unknown> | null;
        if (!r) return null;
        return {
          classification: r.classification as MacroAssessment['classification'],
          score: Number(r.score),
          summary: String(r.summary),
          factors: JSON.parse(String(r.factors_json)),
          updatedAt: Number(r.updated_at),
        };
      },
      null
    );
  }

  public async saveMarketAnalysis(analysis: TimeframeAnalysis): Promise<void> {
    await this.writeSafe([], async () => {
      await this.db
        .prepare(
          `INSERT OR REPLACE INTO market_analysis (id, timeframe, timestamp, trend, bias, payload_json)
           VALUES (?, ?, ?, ?, ?, ?)`
        )
        .bind(
          `${analysis.timeframe}_${analysis.timestamp}`,
          analysis.timeframe,
          analysis.timestamp,
          analysis.trend,
          analysis.bias,
          JSON.stringify(analysis)
        )
        .run();
    });
  }

  public async saveCandles(timeframe: Timeframe, candles: Candle[], maxRows = 15): Promise<void> {
    if (candles.length === 0) return;
    const recent = candles.slice(-Math.min(Math.max(1, maxRows), 60));
    d1StaleCache.set(`candles:${timeframe}:150`, candles.slice(-150));
    await this.writeSafe([`candles:${timeframe}:`], async () => {
      const stmts = recent.map((c) =>
        this.db
          .prepare(
            `INSERT OR REPLACE INTO candles_cache (timeframe, time, open, high, low, close, volume, is_complete)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
          )
          .bind(timeframe, c.time, c.open, c.high, c.low, c.close, c.volume, c.isComplete ? 1 : 0)
      );
      await this.db.batch(stmts);
    });
  }

  public async getCachedCandles(timeframe: Timeframe, limit = 150): Promise<Candle[]> {
    const safeLimit = Math.min(Math.max(1, Math.floor(limit || 150)), 200);
    return this.readCached(
      `candles:${timeframe}:${safeLimit}`,
      120_000,
      async () => {
        const res = await this.db
          .prepare('SELECT time, open, high, low, close, volume, is_complete FROM candles_cache WHERE timeframe = ? ORDER BY time DESC LIMIT ?')
          .bind(timeframe, safeLimit)
          .all();
        return (res.results as Record<string, unknown>[])
          .map((r) => ({
            time: Number(r.time),
            open: Number(r.open),
            high: Number(r.high),
            low: Number(r.low),
            close: Number(r.close),
            volume: Number(r.volume),
            isComplete: Boolean(r.is_complete),
          }))
          .reverse();
      },
      []
    );
  }

  public async saveTrade(t: TradeRecord): Promise<void> {
    const existing = (d1StaleCache.get('trades:ALL:ALL') as TradeRecord[] | undefined) ?? [];
    d1StaleCache.set('trades:ALL:ALL', [t, ...existing.filter((x) => x.id !== t.id)]);
    await this.writeSafe(['trades:'], async () => {
      await this.db
        .prepare(
          `INSERT OR REPLACE INTO trades (
            id, source, symbol, direction, entry_price, exit_price, stop_loss,
            take_profit, lot_size, pnl, risk_reward, status, signal_id, timeframe,
            opened_at, closed_at, notes
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .bind(
          t.id,
          t.source,
          t.symbol,
          t.direction,
          t.entryPrice,
          t.exitPrice,
          t.stopLoss,
          t.takeProfit,
          t.lotSize,
          t.pnl,
          t.riskReward,
          t.status,
          t.signalId ?? null,
          t.timeframe,
          t.openedAt,
          t.closedAt,
          t.notes
        )
        .run();
    });
  }

  public async getTrades(source?: TradeSource, symbol?: MarketSymbol): Promise<TradeRecord[]> {
    const key = `trades:${source ?? 'ALL'}:${symbol ?? 'ALL'}`;
    return this.readCached(
      key,
      20_000,
      async () => {
        let sql = 'SELECT * FROM trades';
        const conds: string[] = [];
        const args: unknown[] = [];
        if (source) {
          conds.push('source = ?');
          args.push(source);
        }
        if (symbol) {
          conds.push('symbol = ?');
          args.push(symbol);
        }
        if (conds.length > 0) sql += ' WHERE ' + conds.join(' AND ');
        sql += ' ORDER BY opened_at DESC LIMIT 200';
        const stmt = this.db.prepare(sql);
        const res = args.length > 0 ? await stmt.bind(...args).all() : await stmt.all();
        return (res.results as Record<string, unknown>[]).map((r) => ({
          id: String(r.id),
          source: r.source as TradeSource,
          symbol: (String(r.symbol || 'XAUUSD') === 'XAUUSD' ? 'XAUUSD' : 'XAUUSD') as MarketSymbol,
          direction: r.direction as 'BUY' | 'SELL',
          entryPrice: Number(r.entry_price),
          exitPrice: r.exit_price !== null && r.exit_price !== undefined ? Number(r.exit_price) : null,
          stopLoss: Number(r.stop_loss),
          takeProfit: Number(r.take_profit),
          lotSize: Number(r.lot_size),
          pnl: r.pnl !== null && r.pnl !== undefined ? Number(r.pnl) : null,
          riskReward: r.risk_reward !== null && r.risk_reward !== undefined ? Number(r.risk_reward) : null,
          status: r.status as 'OPEN' | 'CLOSED',
          signalId: r.signal_id ? String(r.signal_id) : null,
          timeframe: r.timeframe as Timeframe,
          openedAt: Number(r.opened_at),
          closedAt: r.closed_at !== null && r.closed_at !== undefined ? Number(r.closed_at) : null,
          notes: String(r.notes || ''),
        }));
      },
      []
    );
  }

  public async saveAlert(a: AlertRecord): Promise<void> {
    const existing = (d1StaleCache.get('alerts:100') as AlertRecord[] | undefined) ?? [];
    d1StaleCache.set('alerts:100', [a, ...existing.filter((x) => x.id !== a.id)].slice(0, 100));
    await this.writeSafe(['alerts:'], async () => {
      await this.db
        .prepare(
          `INSERT OR REPLACE INTO alerts (id, type, severity, title, message, timestamp, read, telegram_sent, metadata_json)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .bind(
          a.id,
          a.type,
          a.severity,
          a.title,
          a.message,
          a.timestamp,
          a.read ? 1 : 0,
          a.telegramSent ? 1 : 0,
          a.metadata ? JSON.stringify(a.metadata) : null
        )
        .run();
    });
  }

  public async getAlerts(limit = 100): Promise<AlertRecord[]> {
    const safeLimit = Math.min(Math.max(1, Math.floor(limit || 100)), 100);
    return this.readCached(
      `alerts:${safeLimit}`,
      20_000,
      async () => {
        const res = await this.db
          .prepare('SELECT * FROM alerts ORDER BY timestamp DESC LIMIT ?')
          .bind(safeLimit)
          .all();
        return (res.results as Record<string, unknown>[]).map((r) => ({
          id: String(r.id),
          type: r.type as AlertRecord['type'],
          severity: r.severity as AlertRecord['severity'],
          title: String(r.title),
          message: String(r.message),
          timestamp: Number(r.timestamp),
          read: Boolean(r.read),
          telegramSent: Boolean(r.telegram_sent),
          metadata: r.metadata_json ? JSON.parse(String(r.metadata_json)) : undefined,
        }));
      },
      []
    );
  }

  public async markAllAlertsRead(): Promise<void> {
    const existing = d1StaleCache.get('alerts:100') as AlertRecord[] | undefined;
    if (existing) {
      d1StaleCache.set(
        'alerts:100',
        existing.map((a) => ({ ...a, read: true }))
      );
    }
    await this.writeSafe(['alerts:'], async () => {
      await this.db.prepare('UPDATE alerts SET read = 1').run();
    });
  }

  public async saveResearchItem(item: ResearchItem): Promise<void> {
    const existing = (d1StaleCache.get('research:100') as ResearchItem[] | undefined) ?? [];
    d1StaleCache.set('research:100', [item, ...existing.filter((x) => x.id !== item.id)].slice(0, 100));
    await this.writeSafe(['research:'], async () => {
      await this.db
        .prepare(
          `INSERT OR REPLACE INTO research_items (id, category, title, verified_fact, analytical_interpretation, source, source_url, retrieved_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .bind(
          item.id,
          item.category,
          item.title,
          item.verifiedFact,
          item.analyticalInterpretation,
          item.source,
          item.sourceUrl ?? null,
          item.retrievedAt
        )
        .run();
    });
  }

  public async getResearchItems(limit = 100): Promise<ResearchItem[]> {
    const safeLimit = Math.min(Math.max(1, Math.floor(limit || 100)), 100);
    return this.readCached(
      `research:${safeLimit}`,
      45_000,
      async () => {
        const res = await this.db
          .prepare('SELECT * FROM research_items ORDER BY retrieved_at DESC LIMIT ?')
          .bind(safeLimit)
          .all();
        return (res.results as Record<string, unknown>[]).map((r) => ({
          id: String(r.id),
          category: r.category as ResearchItem['category'],
          title: String(r.title),
          verifiedFact: String(r.verified_fact),
          analyticalInterpretation: String(r.analytical_interpretation),
          source: String(r.source),
          sourceUrl: r.source_url ? String(r.source_url) : undefined,
          retrievedAt: Number(r.retrieved_at),
        }));
      },
      []
    );
  }

  public async savePreferences(prefs: UserPreferences): Promise<void> {
    d1StaleCache.set('preferences', prefs);
    d1Cache.set('preferences', { value: prefs, expiresAt: Date.now() + 60_000 });
    if (isD1QuotaCooldownActive()) return;
    try {
      await this.db
        .prepare('INSERT OR REPLACE INTO preferences (key, value_json, updated_at) VALUES (?, ?, ?)')
        .bind('user_preferences', JSON.stringify(prefs), Date.now())
        .run();
    } catch (err) {
      if (isD1QuotaError(err)) {
        recordQuotaTrip(err);
      } else {
        console.warn('[D1] savePreferences failed:', err instanceof Error ? err.message : err);
      }
    }
  }

  public async getPreferences(): Promise<UserPreferences> {
    return this.readCached(
      'preferences',
      60_000,
      async () => {
        const r = (await this.db
          .prepare('SELECT value_json FROM preferences WHERE key = ?')
          .bind('user_preferences')
          .first()) as { value_json: string } | null;
        if (!r) return WORKER_DEFAULT_PREFERENCES;
        const saved = JSON.parse(r.value_json) as Partial<UserPreferences>;
        return {
          ...WORKER_DEFAULT_PREFERENCES,
          ...saved,
          indicators: {
            ...WORKER_DEFAULT_PREFERENCES.indicators,
            ...(saved.indicators || {}),
          },
        };
      },
      WORKER_DEFAULT_PREFERENCES
    );
  }

  public async log(level: string, service: string, message: string, details?: unknown): Promise<void> {
    await this.writeSafe(['logs:'], async () => {
      await this.db
        .prepare(
          'INSERT INTO system_logs (level, service, message, details_json, timestamp) VALUES (?, ?, ?, ?, ?)'
        )
        .bind(level, service, message, details ? JSON.stringify(details) : null, Date.now())
        .run();
    });
  }

  public async getLogs(limit = 50): Promise<{ id: number; level: string; service: string; message: string; timestamp: number }[]> {
    const safeLimit = Math.min(Math.max(1, Math.floor(limit || 50)), 50);
    return this.readCached(
      `logs:${safeLimit}`,
      30_000,
      async () => {
        const res = await this.db
          .prepare('SELECT id, level, service, message, timestamp FROM system_logs ORDER BY timestamp DESC LIMIT ?')
          .bind(safeLimit)
          .all();
        return (res.results as Record<string, unknown>[]).map((r) => ({
          id: Number(r.id),
          level: String(r.level),
          service: String(r.service),
          message: String(r.message),
          timestamp: Number(r.timestamp),
        }));
      },
      []
    );
  }

  public async recordLearningOutcome(entry: LearningOutcomeRow): Promise<void> {
    const existing = (d1StaleCache.get('learning:200') as LearningOutcomeRow[] | undefined) ?? [];
    d1StaleCache.set('learning:200', [entry, ...existing.filter((x) => x.id !== entry.id)].slice(0, 200));
    await this.writeSafe(['learning:'], async () => {
      await this.db
        .prepare(
          `INSERT OR REPLACE INTO learning_outcomes (id, signal_id, direction, outcome, session, confidence_score, rr_realized, notes, recorded_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .bind(
          entry.id,
          entry.signalId,
          entry.direction,
          entry.outcome,
          entry.session,
          entry.confidenceScore,
          entry.rrRealized,
          entry.notes,
          entry.recordedAt
        )
        .run();
    });
  }

  public async getLearningOutcomes(limit = 100): Promise<LearningOutcomeRow[]> {
    const safeLimit = Math.min(Math.max(1, Math.floor(limit || 100)), 200);
    return this.readCached(
      `learning:${safeLimit}`,
      30_000,
      async () => {
        const res = await this.db
          .prepare('SELECT * FROM learning_outcomes ORDER BY recorded_at DESC LIMIT ?')
          .bind(safeLimit)
          .all();
        return (res.results as Record<string, unknown>[]).map((r) => ({
          id: String(r.id),
          signalId: String(r.signal_id),
          direction: r.direction as 'BUY' | 'SELL',
          outcome: r.outcome as 'WIN' | 'LOSS',
          session: String(r.session),
          confidenceScore: Number(r.confidence_score),
          rrRealized: Number(r.rr_realized),
          notes: String(r.notes || ''),
          recordedAt: Number(r.recorded_at),
        }));
      },
      []
    );
  }

  public async saveBacktestRun(symbol: MarketSymbol, report: BacktestReport): Promise<void> {
    await this.writeSafe([], async () => {
      await this.db
        .prepare(
          `INSERT OR REPLACE INTO backtest_runs (id, symbol, total_trades, win_rate, net_r, profit_factor, max_drawdown_r, payload_json, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .bind(
          `bt_${symbol}_${Date.now()}`,
          symbol,
          report.totalTrades,
          report.winRate,
          report.expectancyDollars,
          report.profitFactor,
          report.maxDrawdownDollars,
          JSON.stringify(report),
          Date.now()
        )
        .run();
    });
  }

  public async clearSignalsAndHistory(): Promise<void> {
    await this.writeSafe(['signals:', 'active_signals:', 'trades:', 'alerts:', 'learning:'], async () => {
      await this.db.batch([
        this.db.prepare('DELETE FROM signals'),
        this.db.prepare('DELETE FROM trades'),
        this.db.prepare('DELETE FROM learning_outcomes'),
        this.db.prepare('DELETE FROM backtest_runs'),
        this.db.prepare('DELETE FROM alerts'),
        this.db.prepare('DELETE FROM system_logs'),
      ]);
    });
  }
}
