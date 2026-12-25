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
  tradingViewTimezone: 'Asia/Bangkok',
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

function clearCachePrefixes(prefixes: string[]): void {
  if (prefixes.length === 0) return;
  for (const key of Array.from(d1Cache.keys())) {
    if (prefixes.some((p) => key.startsWith(p))) {
      d1Cache.delete(key);
    }
  }
  for (const key of Array.from(d1StaleCache.keys())) {
    if (prefixes.some((p) => key.startsWith(p))) {
      d1StaleCache.delete(key);
    }
  }
}

function safeText(v: unknown, fallback = ''): string {
  if (typeof v === 'string') return v;
  if (v === null || v === undefined) return fallback;
  return String(v);
}

function safeNullableText(v: unknown): string | null {
  if (v === null || v === undefined) return null;
  const s = typeof v === 'string' ? v : String(v);
  return s.length > 0 ? s : null;
}

function safeNum(v: unknown, fallback = 0): number {
  const n = typeof v === 'number' ? v : Number(v);
  return Number.isFinite(n) ? n : fallback;
}

function safeNullableNum(v: unknown): number | null {
  if (v === null || v === undefined || v === '') return null;
  const n = typeof v === 'number' ? v : Number(v);
  return Number.isFinite(n) ? n : null;
}

function safeInt(v: unknown, fallback = 0): number {
  return Math.trunc(safeNum(v, fallback));
}

function safeBoolInt(v: unknown): 0 | 1 {
  return v ? 1 : 0;
}

function safeJson(v: unknown, fallback = '{}'): string {
  try {
    const out = JSON.stringify(v);
    return typeof out === 'string' ? out : fallback;
  } catch {
    return fallback;
  }
}

function safeJsonParse<T>(raw: unknown, fallback: T): T {
  if (raw === null || raw === undefined) return fallback;
  if (typeof raw !== 'string') return fallback;
  if (!raw.trim()) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

const TRANSIENT_D1_ERROR_RE =
  /SQLITE_BUSY|database is locked|D1_ERROR|internal error|network|reset|overloaded|temporarily|timeout|ECONNRESET|service unavailable/i;

function isTransientD1Error(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err ?? '');
  return TRANSIENT_D1_ERROR_RE.test(msg);
}

const D1_EXPECTED_TABLES = [
  'signals',
  'economic_events',
  'macro_assessments',
  'market_analysis',
  'trades',
  'alerts',
  'research_items',
  'preferences',
  'system_logs',
  'candles_cache',
  'learning_outcomes',
  'backtest_runs',
] as const;

const D1_SCHEMA_STATEMENTS: string[] = [
  `CREATE TABLE IF NOT EXISTS signals (
    id TEXT PRIMARY KEY,
    symbol TEXT NOT NULL,
    decision TEXT NOT NULL,
    status TEXT NOT NULL,
    live_price REAL NOT NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL,
    entry_type TEXT NOT NULL,
    entry_zone_low REAL NOT NULL,
    entry_zone_high REAL NOT NULL,
    entry_price REAL NOT NULL,
    stop_loss REAL NOT NULL,
    tp1 REAL NOT NULL,
    tp2 REAL NOT NULL,
    tp3 REAL NOT NULL,
    risk_units REAL NOT NULL,
    reward1_units REAL NOT NULL,
    reward2_units REAL NOT NULL,
    reward3_units REAL NOT NULL,
    rr1 REAL NOT NULL,
    rr2 REAL NOT NULL,
    rr3 REAL NOT NULL,
    invalidation_level REAL NOT NULL,
    invalidation_reason TEXT,
    confidence_score REAL NOT NULL,
    evidence_score REAL NOT NULL,
    missing_confirmations TEXT NOT NULL,
    conflicting_factors TEXT NOT NULL,
    data_quality TEXT NOT NULL,
    risk_warnings TEXT NOT NULL,
    h1_summary TEXT NOT NULL,
    m30_summary TEXT NOT NULL DEFAULT '',
    m15_summary TEXT NOT NULL,
    m5_summary TEXT NOT NULL,
    news_conditions TEXT NOT NULL,
    macro_bias TEXT NOT NULL,
    spread_at_creation REAL NOT NULL,
    spread_valid INTEGER NOT NULL,
    explanation TEXT NOT NULL,
    zodice_meta_json TEXT
  )`,
  `CREATE INDEX IF NOT EXISTS idx_signals_created_at ON signals(created_at DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_signals_status ON signals(status)`,
  `CREATE INDEX IF NOT EXISTS idx_signals_symbol_created ON signals(symbol, created_at DESC)`,
  `CREATE TABLE IF NOT EXISTS economic_events (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    currency TEXT NOT NULL,
    date TEXT NOT NULL,
    time_utc TEXT NOT NULL,
    timestamp INTEGER NOT NULL,
    impact TEXT NOT NULL,
    previous TEXT,
    forecast TEXT,
    actual TEXT,
    release_status TEXT NOT NULL,
    surprise TEXT NOT NULL,
    lifecycle TEXT NOT NULL,
    usd_interpretation TEXT NOT NULL,
    gold_interpretation TEXT NOT NULL,
    pre_release_analysis TEXT NOT NULL,
    post_release_analysis TEXT NOT NULL,
    source_url TEXT NOT NULL,
    retrieved_at INTEGER NOT NULL,
    is_manual_entry INTEGER NOT NULL DEFAULT 0
  )`,
  `CREATE INDEX IF NOT EXISTS idx_events_timestamp ON economic_events(timestamp ASC)`,
  `CREATE TABLE IF NOT EXISTS macro_assessments (
    id TEXT PRIMARY KEY,
    classification TEXT NOT NULL,
    score REAL NOT NULL,
    summary TEXT NOT NULL,
    factors_json TEXT NOT NULL,
    updated_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS market_analysis (
    id TEXT PRIMARY KEY,
    timeframe TEXT NOT NULL,
    timestamp INTEGER NOT NULL,
    trend TEXT NOT NULL,
    bias TEXT NOT NULL,
    payload_json TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_market_analysis_tf ON market_analysis(timeframe, timestamp DESC)`,
  `CREATE TABLE IF NOT EXISTS trades (
    id TEXT PRIMARY KEY,
    source TEXT NOT NULL,
    symbol TEXT NOT NULL,
    direction TEXT NOT NULL,
    entry_price REAL NOT NULL,
    exit_price REAL,
    stop_loss REAL NOT NULL,
    take_profit REAL NOT NULL,
    lot_size REAL NOT NULL,
    pnl REAL,
    risk_reward REAL,
    status TEXT NOT NULL,
    signal_id TEXT,
    timeframe TEXT NOT NULL,
    opened_at INTEGER NOT NULL,
    closed_at INTEGER,
    notes TEXT NOT NULL DEFAULT ''
  )`,
  `CREATE INDEX IF NOT EXISTS idx_trades_source ON trades(source, opened_at DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_trades_symbol_opened ON trades(symbol, opened_at DESC)`,
  `CREATE TABLE IF NOT EXISTS alerts (
    id TEXT PRIMARY KEY,
    type TEXT NOT NULL,
    severity TEXT NOT NULL,
    title TEXT NOT NULL,
    message TEXT NOT NULL,
    timestamp INTEGER NOT NULL,
    read INTEGER NOT NULL DEFAULT 0,
    telegram_sent INTEGER NOT NULL DEFAULT 0,
    metadata_json TEXT
  )`,
  `CREATE INDEX IF NOT EXISTS idx_alerts_timestamp ON alerts(timestamp DESC)`,
  `CREATE TABLE IF NOT EXISTS research_items (
    id TEXT PRIMARY KEY,
    category TEXT NOT NULL,
    title TEXT NOT NULL,
    verified_fact TEXT NOT NULL,
    analytical_interpretation TEXT NOT NULL,
    source TEXT NOT NULL,
    source_url TEXT,
    retrieved_at INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_research_retrieved ON research_items(retrieved_at DESC)`,
  `CREATE TABLE IF NOT EXISTS preferences (
    key TEXT PRIMARY KEY,
    value_json TEXT NOT NULL,
    updated_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS system_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    level TEXT NOT NULL,
    service TEXT NOT NULL,
    message TEXT NOT NULL,
    details_json TEXT,
    timestamp INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_logs_timestamp ON system_logs(timestamp DESC)`,
  `CREATE TABLE IF NOT EXISTS candles_cache (
    timeframe TEXT NOT NULL,
    time INTEGER NOT NULL,
    open REAL NOT NULL,
    high REAL NOT NULL,
    low REAL NOT NULL,
    close REAL NOT NULL,
    volume REAL NOT NULL,
    is_complete INTEGER NOT NULL,
    PRIMARY KEY (timeframe, time)
  )`,
  `CREATE TABLE IF NOT EXISTS learning_outcomes (
    id TEXT PRIMARY KEY,
    signal_id TEXT NOT NULL,
    direction TEXT NOT NULL,
    outcome TEXT NOT NULL,
    session TEXT NOT NULL,
    confidence_score REAL NOT NULL,
    rr_realized REAL NOT NULL,
    notes TEXT NOT NULL DEFAULT '',
    recorded_at INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_learning_recorded ON learning_outcomes(recorded_at DESC)`,
  `CREATE TABLE IF NOT EXISTS backtest_runs (
    id TEXT PRIMARY KEY,
    symbol TEXT NOT NULL,
    total_trades INTEGER NOT NULL,
    win_rate REAL NOT NULL,
    net_r REAL NOT NULL,
    profit_factor REAL NOT NULL,
    max_drawdown_r REAL NOT NULL,
    payload_json TEXT NOT NULL,
    created_at INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_backtest_symbol_created ON backtest_runs(symbol, created_at DESC)`,
];

let schemaVerified = false;
let schemaEnsurePromise: Promise<boolean> | null = null;
const d1Metrics = {
  successfulBatches: 0,
  failedBatches: 0,
  retriedBatches: 0,
  fallbackIndividualWrites: 0,
  lastBatchError: null as string | null,
  lastBatchAt: null as number | null,
  lastSchemaRepairAt: null as number | null,
};

export interface D1HealthReport {
  ok: boolean;
  schemaReady: boolean;
  storageDegraded: boolean;
  tables: string[];
  missingTables: string[];
  signalsColumns: string[];
  tableCounts: Record<string, number>;
  batchMetrics: typeof d1Metrics;
  checkedAt: number;
}

export class WorkerD1Database {
  constructor(private readonly db: D1Database) {}

  public async ensureSchema(force = false): Promise<boolean> {
    if (schemaVerified && !force) return true;
    if (isD1QuotaCooldownActive()) return false;
    if (schemaEnsurePromise && !force) return schemaEnsurePromise;

    const task = (async () => {
      try {
        const stmts = D1_SCHEMA_STATEMENTS.map((sql) => this.db.prepare(sql));
        const ok = await this.executeBatchChunked('schema_init', stmts, 12);
        // Backfill missing columns on older D1 instances without throwing on already-existing columns
        try {
          const info = await this.db.prepare('PRAGMA table_info(signals)').all();
          const cols = new Set(
            ((info.results as Array<{ name?: string }>) ?? []).map((r) => String(r.name || ''))
          );
          if (!cols.has('m30_summary')) {
            await this.db.prepare("ALTER TABLE signals ADD COLUMN m30_summary TEXT NOT NULL DEFAULT ''").run();
          }
          if (!cols.has('zodice_meta_json')) {
            await this.db.prepare('ALTER TABLE signals ADD COLUMN zodice_meta_json TEXT').run();
          }
        } catch (colErr) {
          console.warn('[D1] Column compatibility check skipped:', colErr instanceof Error ? colErr.message : colErr);
        }
        schemaVerified = ok;
        if (ok) {
          d1Metrics.lastSchemaRepairAt = Date.now();
        }
        return ok;
      } catch (err) {
        if (isD1QuotaError(err)) {
          recordQuotaTrip(err);
        } else {
          const msg = err instanceof Error ? err.message : String(err);
          d1Metrics.lastBatchError = `ensureSchema: ${msg}`;
          console.warn('[D1] ensureSchema failed:', msg);
        }
        return false;
      } finally {
        schemaEnsurePromise = null;
      }
    })();

    schemaEnsurePromise = task;
    return task;
  }

  private async executeBatchChunked(
    label: string,
    stmts: D1PreparedStatement[],
    chunkSize = 25
  ): Promise<boolean> {
    if (stmts.length === 0) return true;
    let allSucceeded = true;

    for (let i = 0; i < stmts.length; i += chunkSize) {
      const chunk = stmts.slice(i, i + chunkSize);
      if (chunk.length === 0) continue;

      let chunkDone = false;
      let lastErr: unknown = null;

      for (let attempt = 0; attempt < 3; attempt++) {
        try {
          await this.db.batch(chunk);
          d1Metrics.successfulBatches += 1;
          d1Metrics.lastBatchAt = Date.now();
          chunkDone = true;
          break;
        } catch (err) {
          lastErr = err;
          if (isD1QuotaError(err)) {
            recordQuotaTrip(err);
            d1Metrics.failedBatches += 1;
            d1Metrics.lastBatchError = `${label}: quota exceeded`;
            return false;
          }
          if (isTransientD1Error(err) && attempt < 2) {
            d1Metrics.retriedBatches += 1;
            const waitMs = 120 * Math.pow(2, attempt) + Math.floor(Math.random() * 60);
            await new Promise((r) => setTimeout(r, waitMs));
            continue;
          }
          break;
        }
      }

      if (!chunkDone) {
        // Fallback: execute statements individually so one bad row never aborts the whole batch
        let chunkRecovered = true;
        for (const stmt of chunk) {
          try {
            await stmt.run();
            d1Metrics.fallbackIndividualWrites += 1;
          } catch (rowErr) {
            chunkRecovered = false;
            allSucceeded = false;
            if (isD1QuotaError(rowErr)) {
              recordQuotaTrip(rowErr);
              d1Metrics.failedBatches += 1;
              d1Metrics.lastBatchError = `${label}: quota exceeded`;
              return false;
            }
            const msg = rowErr instanceof Error ? rowErr.message : String(rowErr);
            d1Metrics.lastBatchError = `${label}: ${msg}`;
            console.warn(`[D1] Fallback stmt failed in ${label}:`, msg);
          }
        }
        if (!chunkRecovered) {
          d1Metrics.failedBatches += 1;
          const baseMsg = lastErr instanceof Error ? lastErr.message : String(lastErr ?? 'unknown');
          console.warn(`[D1] Batch chunk failed for ${label}:`, baseMsg);
        }
      }
    }

    return allSucceeded;
  }

  public async getSchemaHealth(): Promise<D1HealthReport> {
    const checkedAt = Date.now();
    const tables: string[] = [];
    const signalsColumns: string[] = [];
    const tableCounts: Record<string, number> = {};
    if (isD1QuotaCooldownActive()) {
      return {
        ok: false,
        schemaReady: schemaVerified,
        storageDegraded: true,
        tables,
        missingTables: [...D1_EXPECTED_TABLES],
        signalsColumns,
        tableCounts,
        batchMetrics: { ...d1Metrics },
        checkedAt,
      };
    }

    try {
      const tblRes = await this.db
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
        .all();
      for (const r of (tblRes.results as Array<{ name?: string }>) ?? []) {
        if (r.name) tables.push(String(r.name));
      }
      const missingTables = D1_EXPECTED_TABLES.filter((t) => !tables.includes(t));

      if (tables.includes('signals')) {
        const colRes = await this.db.prepare('PRAGMA table_info(signals)').all();
        for (const r of (colRes.results as Array<{ name?: string }>) ?? []) {
          if (r.name) signalsColumns.push(String(r.name));
        }
      }

      const existingExpected = D1_EXPECTED_TABLES.filter((t) => tables.includes(t));
      await Promise.all(
        existingExpected.map(async (t) => {
          try {
            const row = (await this.db.prepare(`SELECT COUNT(*) AS cnt FROM ${t}`).first()) as { cnt?: number } | null;
            tableCounts[t] = Number(row?.cnt ?? 0);
          } catch {
            tableCounts[t] = -1;
          }
        })
      );

      return {
        ok: missingTables.length === 0 && signalsColumns.includes('m30_summary'),
        schemaReady: missingTables.length === 0,
        storageDegraded: false,
        tables,
        missingTables,
        signalsColumns,
        tableCounts,
        batchMetrics: { ...d1Metrics },
        checkedAt,
      };
    } catch (err) {
      if (isD1QuotaError(err)) recordQuotaTrip(err);
      const msg = err instanceof Error ? err.message : String(err);
      d1Metrics.lastBatchError = `getSchemaHealth: ${msg}`;
      return {
        ok: false,
        schemaReady: false,
        storageDegraded: isD1QuotaCooldownActive(),
        tables,
        missingTables: [...D1_EXPECTED_TABLES],
        signalsColumns,
        tableCounts,
        batchMetrics: { ...d1Metrics },
        checkedAt,
      };
    }
  }

  public async repairSchema(): Promise<D1HealthReport> {
    await this.ensureSchema(true);
    return this.getSchemaHealth();
  }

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
    const meta = safeJsonParse<Record<string, unknown>>(r.zodice_meta_json, {});
    return {
      ...meta,
      id: safeText(r.id),
      symbol: 'XAUUSD' as MarketSymbol,
      decision: r.decision as SignalRecord['decision'],
      status: r.status as SignalStatus,
      livePrice: safeNum(r.live_price),
      createdAt: safeNum(r.created_at),
      updatedAt: safeNum(r.updated_at),
      expiresAt: safeNum(r.expires_at),
      entryType: r.entry_type as SignalRecord['entryType'],
      entryZoneLow: safeNum(r.entry_zone_low),
      entryZoneHigh: safeNum(r.entry_zone_high),
      entryPrice: safeNum(r.entry_price),
      stopLoss: safeNum(r.stop_loss),
      tp1: safeNum(r.tp1),
      tp2: safeNum(r.tp2),
      tp3: safeNum(r.tp3),
      riskUnits: safeNum(r.risk_units),
      reward1Units: safeNum(r.reward1_units),
      reward2Units: safeNum(r.reward2_units),
      reward3Units: safeNum(r.reward3_units),
      rr1: safeNum(r.rr1),
      rr2: safeNum(r.rr2),
      rr3: safeNum(r.rr3),
      invalidationLevel: safeNum(r.invalidation_level),
      invalidationReason: r.invalidation_reason ? String(r.invalidation_reason) : null,
      confidenceScore: safeNum(r.confidence_score),
      evidenceScore: safeNum(r.evidence_score),
      missingConfirmations: safeJsonParse<string[]>(r.missing_confirmations, []),
      conflictingFactors: safeJsonParse<string[]>(r.conflicting_factors, []),
      dataQuality: r.data_quality as SignalRecord['dataQuality'],
      riskWarnings: safeJsonParse<string[]>(r.risk_warnings, []),
      h1Summary: safeText(r.h1_summary),
      m30Summary: safeText(r.m30_summary),
      m15Summary: safeText(r.m15_summary),
      m5Summary: safeText(r.m5_summary),
      newsConditions: safeText(r.news_conditions),
      macroBias: r.macro_bias as SignalRecord['macroBias'],
      spreadAtCreation: safeNum(r.spread_at_creation),
      spreadValid: Boolean(r.spread_valid),
      explanation: safeText(r.explanation),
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
      await this.ensureSchema();
      const now = Date.now();
      const entryPrice = safeNum(sig.entryPrice);
      const stopLoss = safeNum(sig.stopLoss, entryPrice);
      const tp1 = safeNum(sig.tp1, entryPrice);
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
          safeText(sig.id, `sig_${now}`),
          safeText(sig.symbol, 'XAUUSD'),
          safeText(sig.decision, 'WAIT'),
          safeText(sig.status, 'ANALYZING'),
          safeNum(sig.livePrice, entryPrice),
          safeInt(sig.createdAt, now),
          safeInt(sig.updatedAt, now),
          safeInt(sig.expiresAt, now + 3600_000),
          safeText(sig.entryType, 'LIMIT'),
          safeNum(sig.entryZoneLow, entryPrice),
          safeNum(sig.entryZoneHigh, entryPrice),
          entryPrice,
          stopLoss,
          tp1,
          safeNum(sig.tp2, tp1),
          safeNum(sig.tp3, 0),
          safeNum(sig.riskUnits, Math.abs(entryPrice - stopLoss)),
          safeNum(sig.reward1Units, Math.abs(tp1 - entryPrice)),
          safeNum(sig.reward2Units, 0),
          safeNum(sig.reward3Units, 0),
          safeNum(sig.rr1, 0),
          safeNum(sig.rr2, 0),
          safeNum(sig.rr3, 0),
          safeNum(sig.invalidationLevel, stopLoss),
          safeNullableText(sig.invalidationReason),
          safeNum(sig.confidenceScore, 0),
          safeNum(sig.evidenceScore, safeNum(sig.confidenceScore, 0)),
          safeJson(Array.isArray(sig.missingConfirmations) ? sig.missingConfirmations : [], '[]'),
          safeJson(Array.isArray(sig.conflictingFactors) ? sig.conflictingFactors : [], '[]'),
          safeText(sig.dataQuality, 'LIVE'),
          safeJson(Array.isArray(sig.riskWarnings) ? sig.riskWarnings : [], '[]'),
          safeText(sig.h1Summary),
          safeText(sig.m30Summary),
          safeText(sig.m15Summary),
          safeText(sig.m5Summary),
          safeText(sig.newsConditions),
          safeText(sig.macroBias, 'NEUTRAL'),
          safeNum(sig.spreadAtCreation, 0),
          safeBoolInt(sig.spreadValid ?? true),
          safeText(sig.explanation),
          safeJson(meta, '{}')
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
                "SELECT * FROM signals WHERE symbol = ? AND status IN ('WATCHING', 'CONFIRMED', 'LIVE', 'TP1 HIT', 'TP2 HIT') ORDER BY created_at DESC"
              )
              .bind(symbol)
              .all()
          : await this.db
              .prepare("SELECT * FROM signals WHERE status IN ('WATCHING', 'CONFIRMED', 'LIVE', 'TP1 HIT', 'TP2 HIT') ORDER BY created_at DESC")
              .all();
        return (res.results as Record<string, unknown>[]).map((r) => this.mapSignalRow(r));
      },
      []
    );
  }

  public async saveEconomicEvents(events: EconomicEvent[]): Promise<void> {
    if (!Array.isArray(events) || events.length === 0) return;
    const dedup = new Map<string, EconomicEvent>();
    for (const e of events) {
      if (!e || typeof e.id !== 'string' || !e.id.trim()) continue;
      if (!Number.isFinite(Number(e.timestamp))) continue;
      dedup.set(e.id.trim(), e);
    }
    const allDedup = Array.from(dedup.values());
    const hasCanonical = allDedup.some((e) => !e.id.startsWith('ff_usd_'));
    const cleanEvents = hasCanonical
      ? allDedup.filter((e) => e.isManualEntry || !e.id.startsWith('ff_usd_'))
      : allDedup;
    if (cleanEvents.length === 0) return;

    d1StaleCache.set('events:100', cleanEvents.slice(0, 100));
    await this.writeSafe(['events:'], async () => {
      await this.ensureSchema();
      const stmts: D1PreparedStatement[] = [];
      // Purge legacy fuzzy-matched ff_usd_* rows atomically inside the same batch when canonical events arrive
      if (hasCanonical) {
        stmts.push(
          this.db.prepare("DELETE FROM economic_events WHERE is_manual_entry = 0 AND id LIKE 'ff_usd_%'")
        );
      }
      const now = Date.now();
      for (const e of cleanEvents) {
        stmts.push(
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
              safeText(e.id).trim(),
              safeText(e.title, 'Economic Event'),
              safeText(e.currency, 'USD'),
              safeText(e.date, new Date(now).toISOString().slice(0, 10)),
              safeText(e.timeUtc, '00:00'),
              safeInt(e.timestamp, now),
              safeText(e.impact, 'LOW'),
              safeNullableText(e.previous),
              safeNullableText(e.forecast),
              safeNullableText(e.actual),
              safeText(e.releaseStatus, 'UPCOMING'),
              safeText(e.surprise, 'UNKNOWN'),
              safeText(e.lifecycle, 'WATCHING'),
              safeText(e.usdInterpretation),
              safeText(e.goldInterpretation),
              safeText(e.preReleaseAnalysis),
              safeText(e.postReleaseAnalysis),
              safeText(e.sourceUrl),
              safeInt(e.retrievedAt, now),
              safeBoolInt(e.isManualEntry)
            )
        );
      }
      await this.executeBatchChunked('saveEconomicEvents', stmts, 25);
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
          score: safeNum(r.score),
          summary: safeText(r.summary),
          factors: safeJsonParse(r.factors_json, []),
          updatedAt: safeInt(r.updated_at),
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
    if (!Array.isArray(candles) || candles.length === 0) return;
    const dedup = new Map<number, Candle>();
    for (const c of candles.slice(-Math.min(Math.max(1, maxRows), 60))) {
      if (
        !c ||
        !Number.isFinite(c.time) ||
        !Number.isFinite(c.open) ||
        !Number.isFinite(c.high) ||
        !Number.isFinite(c.low) ||
        !Number.isFinite(c.close)
      ) {
        continue;
      }
      dedup.set(Math.trunc(c.time), c);
    }
    const recent = Array.from(dedup.values());
    if (recent.length === 0) return;

    d1StaleCache.set(`candles:${timeframe}:150`, candles.slice(-150));
    await this.writeSafe([`candles:${timeframe}:`], async () => {
      await this.ensureSchema();
      const stmts = recent.map((c) =>
        this.db
          .prepare(
            `INSERT OR REPLACE INTO candles_cache (timeframe, time, open, high, low, close, volume, is_complete)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
          )
          .bind(
            safeText(timeframe, 'M15'),
            safeInt(c.time),
            safeNum(c.open),
            safeNum(c.high),
            safeNum(c.low),
            safeNum(c.close),
            Math.max(0, safeNum(c.volume, 1)),
            safeBoolInt(c.isComplete)
          )
      );
      await this.executeBatchChunked(`saveCandles:${timeframe}`, stmts, 25);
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

  public async clearCandlesCache(): Promise<void> {
    clearCachePrefixes(['candles:']);
    await this.writeSafe(['candles:'], async () => {
      await this.ensureSchema();
      await this.db.prepare('DELETE FROM candles_cache').run();
    });
  }

  public async saveTrade(t: TradeRecord): Promise<void> {
    const existing = (d1StaleCache.get('trades:ALL:ALL') as TradeRecord[] | undefined) ?? [];
    d1StaleCache.set('trades:ALL:ALL', [t, ...existing.filter((x) => x.id !== t.id)]);
    await this.writeSafe(['trades:'], async () => {
      await this.ensureSchema();
      await this.db
        .prepare(
          `INSERT OR REPLACE INTO trades (
            id, source, symbol, direction, entry_price, exit_price, stop_loss,
            take_profit, lot_size, pnl, risk_reward, status, signal_id, timeframe,
            opened_at, closed_at, notes
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .bind(
          safeText(t.id),
          safeText(t.source, 'MANUAL'),
          safeText(t.symbol, 'XAUUSD'),
          safeText(t.direction, 'BUY'),
          safeNum(t.entryPrice),
          safeNullableNum(t.exitPrice),
          safeNum(t.stopLoss),
          safeNum(t.takeProfit),
          safeNum(t.lotSize, 0.1),
          safeNullableNum(t.pnl),
          safeNullableNum(t.riskReward),
          safeText(t.status, 'OPEN'),
          safeNullableText(t.signalId),
          safeText(t.timeframe, 'M15'),
          safeInt(t.openedAt, Date.now()),
          safeNullableNum(t.closedAt),
          safeText(t.notes)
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

  public async saveAlert(a: AlertRecord): Promise<boolean> {
    const existing = (d1StaleCache.get('alerts:100') as AlertRecord[] | undefined) ?? [];
    d1StaleCache.set('alerts:100', [a, ...existing.filter((x) => x.id !== a.id)].slice(0, 100));
    return this.writeSafe(['alerts:'], async () => {
      await this.ensureSchema();
      await this.db
        .prepare(
          `INSERT OR REPLACE INTO alerts (id, type, severity, title, message, timestamp, read, telegram_sent, metadata_json)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .bind(
          safeText(a.id, `alt_${Date.now()}`),
          safeText(a.type, 'HIGH_IMPACT_NEWS'),
          safeText(a.severity, 'INFO'),
          safeText(a.title, 'Alert'),
          safeText(a.message),
          safeInt(a.timestamp, Date.now()),
          safeBoolInt(a.read),
          safeBoolInt(a.telegramSent),
          a.metadata ? safeJson(a.metadata, '{}') : null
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
          metadata: r.metadata_json ? safeJsonParse(r.metadata_json, undefined) : undefined,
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
        const saved = safeJsonParse<Partial<UserPreferences>>(r.value_json, {});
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
    const prefixes = ['signals:', 'active_signals:', 'trades:', 'alerts:', 'learning:', 'logs:'];
    clearCachePrefixes(prefixes);
    await this.writeSafe(prefixes, async () => {
      await this.ensureSchema();
      const stmts = [
        this.db.prepare('DELETE FROM signals'),
        this.db.prepare('DELETE FROM trades'),
        this.db.prepare('DELETE FROM learning_outcomes'),
        this.db.prepare('DELETE FROM backtest_runs'),
        this.db.prepare('DELETE FROM alerts'),
        this.db.prepare('DELETE FROM system_logs'),
      ];
      await this.executeBatchChunked('clearSignalsAndHistory', stmts, 10);
    });
  }
}
