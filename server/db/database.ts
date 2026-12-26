import { createRequire } from 'node:module';
import type { DatabaseSync as DatabaseSyncType } from 'node:sqlite';
const require = createRequire(import.meta.url);
const { DatabaseSync } = require('node:sqlite') as typeof import('node:sqlite');
import fs from 'node:fs';
import path from 'node:path';
import type {
  AlertRecord,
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
  UserPreferences,
} from '../../shared/types.js';
import { BASE_DEFAULT_PREFERENCES } from '../../shared/defaults.js';
import { runMigrations } from './migrations.js';

export const DEFAULT_PREFERENCES: UserPreferences = {
  ...BASE_DEFAULT_PREFERENCES,
  telegramBotToken: process.env.TELEGRAM_BOT_TOKEN || '',
  telegramChatId: process.env.TELEGRAM_CHAT_ID || '',
  localLlmUrl: process.env.LOCAL_LLM_URL || '',
  localLlmModel: process.env.LOCAL_LLM_MODEL || '',
};

export class AppDatabase {
  public readonly db: DatabaseSyncType;
  public readonly dbPath: string;

  constructor(dbPath = process.env.DB_PATH || './data/ai_smart_xauusd.db') {
    this.dbPath = dbPath;
    if (dbPath !== ':memory:') {
      const dir = path.dirname(path.resolve(dbPath));
      fs.mkdirSync(dir, { recursive: true });
    }
    this.db = new DatabaseSync(dbPath);
    this.db.exec('PRAGMA journal_mode = WAL;');
    this.db.exec('PRAGMA foreign_keys = ON;');
    runMigrations(this.db);
  }

  public close(): void {
    this.db.close();
  }

  // ==================== SIGNALS ====================

  public saveSignal(signal: SignalRecord): void {
    this.db
      .prepare(
        `INSERT OR REPLACE INTO signals (
          id, symbol, decision, status, live_price, created_at, updated_at, expires_at,
          entry_type, entry_zone_low, entry_zone_high, entry_price, stop_loss, tp1, tp2, tp3,
          risk_units, reward1_units, reward2_units, reward3_units, rr1, rr2, rr3,
          invalidation_level, invalidation_reason, confidence_score, evidence_score,
          missing_confirmations, conflicting_factors, data_quality, risk_warnings,
          h1_summary, m30_summary, m15_summary, m5_summary, news_conditions, macro_bias,
          spread_at_creation, spread_valid, explanation, zodice_meta_json
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        signal.id,
        signal.symbol,
        signal.decision,
        signal.status,
        signal.livePrice,
        signal.createdAt,
        signal.updatedAt,
        signal.expiresAt,
        signal.entryType,
        signal.entryZoneLow,
        signal.entryZoneHigh,
        signal.entryPrice,
        signal.stopLoss,
        signal.tp1,
        signal.tp2,
        signal.tp3,
        signal.riskUnits,
        signal.reward1Units,
        signal.reward2Units,
        signal.reward3Units,
        signal.rr1,
        signal.rr2,
        signal.rr3,
        signal.invalidationLevel,
        signal.invalidationReason,
        signal.confidenceScore,
        signal.evidenceScore,
        JSON.stringify(signal.missingConfirmations),
        JSON.stringify(signal.conflictingFactors),
        signal.dataQuality,
        JSON.stringify(signal.riskWarnings),
        signal.h1Summary,
        signal.m30Summary,
        signal.m15Summary,
        signal.m5Summary,
        signal.newsConditions,
        signal.macroBias,
        signal.spreadAtCreation,
        signal.spreadValid ? 1 : 0,
        signal.explanation,
        JSON.stringify({
          confidenceBreakdown: signal.confidenceBreakdown,
          fourTfConfirmation: signal.fourTfConfirmation,
          sixTfConfirmation: signal.sixTfConfirmation,
          supportingTimeframes: signal.supportingTimeframes,
          h4Summary: signal.h4Summary,
          m1Summary: signal.m1Summary,
          syncMatrix: signal.syncMatrix,
          bestAvailableSetup: signal.bestAvailableSetup,
          nextRequiredConfirmation: signal.nextRequiredConfirmation,
          currentWaitReason: signal.currentWaitReason,
          entryQualityPassed: signal.entryQualityPassed,
          rejectionReasons: signal.rejectionReasons,
          tradeDecision: signal.tradeDecision,
          marketRegimeClass: signal.marketRegimeClass,
          qualityGrade: signal.qualityGrade,
          alignmentStatus: signal.alignmentStatus,
          conflictReport: signal.conflictReport,
          riskManagement: signal.riskManagement,
          scenarios: signal.scenarios,
          falseSignalReport: signal.falseSignalReport,
          ensembleReport: signal.ensembleReport,
          entryGatesReport: signal.entryGatesReport,
          structuredReport: signal.structuredReport,
          slJustification: signal.slJustification,
          tpJustification: signal.tpJustification,
          whyThisTrade: signal.whyThisTrade,
          whyThisEntry: signal.whyThisEntry,
          finalDecision: signal.finalDecision,
          v2EvidenceBreakdown: signal.v2EvidenceBreakdown,
          selectedStrategies: signal.selectedStrategies,
          strategyRouterReport: signal.strategyRouterReport,
        })
      );
  }

  public updateSignalStatus(
    id: string,
    status: SignalStatus,
    invalidationReason: string | null = null
  ): void {
    this.db
      .prepare(
        'UPDATE signals SET status = ?, updated_at = ?, invalidation_reason = COALESCE(?, invalidation_reason) WHERE id = ?'
      )
      .run(status, Date.now(), invalidationReason, id);
  }

  public getSignals(limit = 50, symbol?: MarketSymbol, actionableOnly = false): SignalRecord[] {
    const decisionClause = actionableOnly ? ` AND decision IN ('BUY', 'SELL')` : '';
    const rows = symbol
      ? (this.db
          .prepare(`SELECT * FROM signals WHERE symbol = ?${decisionClause} ORDER BY created_at DESC LIMIT ?`)
          .all(symbol, limit) as Record<string, unknown>[])
      : actionableOnly
        ? (this.db
            .prepare(`SELECT * FROM signals WHERE decision IN ('BUY', 'SELL') ORDER BY created_at DESC LIMIT ?`)
            .all(limit) as Record<string, unknown>[])
        : (this.db
            .prepare('SELECT * FROM signals ORDER BY created_at DESC LIMIT ?')
            .all(limit) as Record<string, unknown>[]);
    return rows.map((r) => this.mapSignalRow(r));
  }

  public getActiveSignals(symbol?: MarketSymbol): SignalRecord[] {
    const rows = symbol
      ? (this.db
          .prepare(
            `SELECT * FROM signals WHERE symbol = ? AND status IN ('WATCHING', 'ANALYZING', 'CONFIRMED', 'LIVE', 'TP1 HIT', 'TP2 HIT') ORDER BY created_at DESC`
          )
          .all(symbol) as Record<string, unknown>[])
      : (this.db
          .prepare(
            `SELECT * FROM signals WHERE status IN ('WATCHING', 'ANALYZING', 'CONFIRMED', 'LIVE', 'TP1 HIT', 'TP2 HIT') ORDER BY created_at DESC`
          )
          .all() as Record<string, unknown>[]);
    return rows.map((r) => this.mapSignalRow(r));
  }

  private mapSignalRow(r: Record<string, unknown>): SignalRecord {
    const meta = r.zodice_meta_json ? JSON.parse(String(r.zodice_meta_json)) : {};
    return {
      id: String(r.id),
      symbol: (String(r.symbol || 'XAUUSD') as MarketSymbol),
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
      confidenceBreakdown: meta.confidenceBreakdown,
      fourTfConfirmation: meta.fourTfConfirmation,
      sixTfConfirmation: meta.sixTfConfirmation,
      supportingTimeframes: meta.supportingTimeframes,
      h4Summary: meta.h4Summary,
      m1Summary: meta.m1Summary,
      syncMatrix: meta.syncMatrix,
      bestAvailableSetup: meta.bestAvailableSetup,
      nextRequiredConfirmation: meta.nextRequiredConfirmation,
      currentWaitReason: meta.currentWaitReason,
      entryQualityPassed: meta.entryQualityPassed,
      rejectionReasons: meta.rejectionReasons,
      missingConfirmations: JSON.parse(String(r.missing_confirmations || '[]')),
      conflictingFactors: JSON.parse(String(r.conflicting_factors || '[]')),
      dataQuality: r.data_quality as SignalRecord['dataQuality'],
      riskWarnings: JSON.parse(String(r.risk_warnings || '[]')),
      h1Summary: String(r.h1_summary),
      m30Summary: String(r.m30_summary || ''),
      m15Summary: String(r.m15_summary),
      m5Summary: String(r.m5_summary),
      newsConditions: String(r.news_conditions),
      macroBias: r.macro_bias as SignalRecord['macroBias'],
      spreadAtCreation: Number(r.spread_at_creation),
      spreadValid: Boolean(r.spread_valid),
      explanation: String(r.explanation),
      tradeDecision: meta.tradeDecision,
      marketRegimeClass: meta.marketRegimeClass,
      qualityGrade: meta.qualityGrade,
      alignmentStatus: meta.alignmentStatus,
      conflictReport: meta.conflictReport,
      riskManagement: meta.riskManagement,
      scenarios: meta.scenarios,
      falseSignalReport: meta.falseSignalReport,
      ensembleReport: meta.ensembleReport,
      entryGatesReport: meta.entryGatesReport,
      structuredReport: meta.structuredReport,
      slJustification: meta.slJustification,
      tpJustification: meta.tpJustification,
      whyThisTrade: meta.whyThisTrade,
      whyThisEntry: meta.whyThisEntry,
      finalDecision: meta.finalDecision,
      v2EvidenceBreakdown: meta.v2EvidenceBreakdown,
      selectedStrategies: meta.selectedStrategies,
      strategyRouterReport: meta.strategyRouterReport,
    };
  }

  // ==================== ECONOMIC EVENTS ====================

  public upsertEconomicEvents(events: EconomicEvent[]): void {
    const stmt = this.db.prepare(
      `INSERT OR REPLACE INTO economic_events (
        id, title, currency, date, time_utc, timestamp, impact,
        previous, forecast, actual, release_status, surprise, lifecycle,
        usd_interpretation, gold_interpretation, pre_release_analysis,
        post_release_analysis, source_url, retrieved_at, is_manual_entry
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    this.db.exec('BEGIN');
    try {
      for (const ev of events) {
        stmt.run(
          ev.id,
          ev.title,
          ev.currency,
          ev.date,
          ev.timeUtc,
          ev.timestamp,
          ev.impact,
          ev.previous,
          ev.forecast,
          ev.actual,
          ev.releaseStatus,
          ev.surprise,
          ev.lifecycle,
          ev.usdInterpretation,
          ev.goldInterpretation,
          ev.preReleaseAnalysis,
          ev.postReleaseAnalysis,
          ev.sourceUrl,
          ev.retrievedAt,
          ev.isManualEntry ? 1 : 0
        );
      }
      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }

  public getEconomicEvents(limit = 100): EconomicEvent[] {
    const rows = (
      this.db
        .prepare('SELECT * FROM economic_events ORDER BY timestamp DESC LIMIT ?')
        .all(limit) as Record<string, unknown>[]
    ).reverse();
    return rows.map((r) => ({
      id: String(r.id),
      title: String(r.title),
      currency: String(r.currency),
      date: String(r.date),
      timeUtc: String(r.time_utc),
      timestamp: Number(r.timestamp),
      impact: r.impact as EconomicEvent['impact'],
      previous: r.previous !== null ? String(r.previous) : null,
      forecast: r.forecast !== null ? String(r.forecast) : null,
      actual: r.actual !== null ? String(r.actual) : null,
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
  }

  // ==================== MACRO ====================

  public saveMacroAssessment(assessment: MacroAssessment): void {
    this.db
      .prepare(
        `INSERT OR REPLACE INTO macro_assessments (id, classification, score, summary, factors_json, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)`
      )
      .run(
        `macro_${assessment.updatedAt}`,
        assessment.classification,
        assessment.score,
        assessment.summary,
        JSON.stringify(assessment.factors),
        assessment.updatedAt
      );
  }

  public getLatestMacroAssessment(): MacroAssessment | null {
    const row = this.db
      .prepare('SELECT * FROM macro_assessments ORDER BY updated_at DESC LIMIT 1')
      .get() as Record<string, unknown> | undefined;
    if (!row) return null;
    return {
      classification: row.classification as MacroAssessment['classification'],
      score: Number(row.score),
      summary: String(row.summary),
      factors: JSON.parse(String(row.factors_json || '[]')),
      updatedAt: Number(row.updated_at),
    };
  }

  // ==================== MARKET ANALYSIS ====================

  public saveMarketAnalysis(analysis: TimeframeAnalysis): void {
    this.db
      .prepare(
        `INSERT OR REPLACE INTO market_analysis (id, timeframe, timestamp, trend, bias, payload_json)
         VALUES (?, ?, ?, ?, ?, ?)`
      )
      .run(
        `${analysis.timeframe}_${analysis.timestamp}`,
        analysis.timeframe,
        analysis.timestamp,
        analysis.trend,
        analysis.bias,
        JSON.stringify(analysis)
      );
    // Prune older snapshots per timeframe so market_analysis stays compact and fast
    this.db
      .prepare(
        `DELETE FROM market_analysis
         WHERE timeframe = ?
           AND id NOT IN (
             SELECT id FROM market_analysis WHERE timeframe = ? ORDER BY timestamp DESC LIMIT 100
           )`
      )
      .run(analysis.timeframe, analysis.timeframe);
  }

  public getMarketAnalysisHistory(timeframe?: Timeframe, limit = 20): TimeframeAnalysis[] {
    const rows = timeframe
      ? (this.db
          .prepare('SELECT payload_json FROM market_analysis WHERE timeframe = ? ORDER BY timestamp DESC LIMIT ?')
          .all(timeframe, limit) as { payload_json: string }[])
      : (this.db
          .prepare('SELECT payload_json FROM market_analysis ORDER BY timestamp DESC LIMIT ?')
          .all(limit) as { payload_json: string }[]);
    return rows.map((r) => JSON.parse(r.payload_json) as TimeframeAnalysis);
  }

  // ==================== CANDLES CACHE ====================

  public saveCandles(timeframe: Timeframe, candles: Candle[], _symbol: MarketSymbol = 'XAUUSD'): void {
    const table = 'candles_cache';
    const stmt = this.db.prepare(
      `INSERT OR REPLACE INTO ${table} (timeframe, time, open, high, low, close, volume, is_complete)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    );
    this.db.exec('BEGIN');
    try {
      for (const c of candles) {
        stmt.run(timeframe, c.time, c.open, c.high, c.low, c.close, c.volume, c.isComplete ? 1 : 0);
      }
      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }

  public upsertCachedCandles(timeframe: Timeframe, candles: Candle[], symbol: MarketSymbol = 'XAUUSD'): void {
    this.saveCandles(timeframe, candles, symbol);
  }

  public getCachedCandles(timeframe: Timeframe, limit = 500, _symbol: MarketSymbol = 'XAUUSD'): Candle[] {
    const table = 'candles_cache';
    const rows = this.db
      .prepare(
        `SELECT time, open, high, low, close, volume, is_complete FROM ${table} WHERE timeframe = ? ORDER BY time DESC LIMIT ?`
      )
      .all(timeframe, limit) as Record<string, unknown>[];
    return rows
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
  }

  public clearCandlesCache(): void {
    this.db.exec('DELETE FROM candles_cache;');
  }

  public getCandlesCacheSymbol(): string | null {
    const row = this.db
      .prepare('SELECT value_json FROM preferences WHERE key = ?')
      .get('candles_cache_symbol') as { value_json: string } | undefined;
    if (!row) return null;
    try {
      const parsed = JSON.parse(row.value_json) as { tvSymbol?: unknown };
      return typeof parsed.tvSymbol === 'string' && parsed.tvSymbol.trim()
        ? parsed.tvSymbol.trim().toUpperCase()
        : null;
    } catch {
      return null;
    }
  }

  public setCandlesCacheSymbol(tvSymbol: string): void {
    const clean = tvSymbol.trim().toUpperCase();
    this.db
      .prepare('INSERT OR REPLACE INTO preferences (key, value_json, updated_at) VALUES (?, ?, ?)')
      .run('candles_cache_symbol', JSON.stringify({ tvSymbol: clean }), Date.now());
  }

  // ==================== TRADES ====================

  public saveTrade(trade: TradeRecord): void {
    this.db
      .prepare(
        `INSERT OR REPLACE INTO trades (
          id, source, symbol, direction, entry_price, exit_price, stop_loss, take_profit,
          lot_size, pnl, risk_reward, status, signal_id, timeframe, opened_at, closed_at, notes
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        trade.id,
        trade.source,
        trade.symbol,
        trade.direction,
        trade.entryPrice,
        trade.exitPrice,
        trade.stopLoss,
        trade.takeProfit,
        trade.lotSize,
        trade.pnl,
        trade.riskReward,
        trade.status,
        trade.signalId,
        trade.timeframe,
        trade.openedAt,
        trade.closedAt,
        trade.notes
      );
  }

  public getTrades(source?: TradeRecord['source'], symbol?: MarketSymbol): TradeRecord[] {
    let rows: Record<string, unknown>[];
    if (source && symbol) {
      rows = this.db
        .prepare('SELECT * FROM trades WHERE source = ? AND symbol = ? ORDER BY opened_at DESC')
        .all(source, symbol) as Record<string, unknown>[];
    } else if (source) {
      rows = this.db
        .prepare('SELECT * FROM trades WHERE source = ? ORDER BY opened_at DESC')
        .all(source) as Record<string, unknown>[];
    } else if (symbol) {
      rows = this.db
        .prepare('SELECT * FROM trades WHERE symbol = ? ORDER BY opened_at DESC')
        .all(symbol) as Record<string, unknown>[];
    } else {
      rows = this.db
        .prepare('SELECT * FROM trades ORDER BY opened_at DESC')
        .all() as Record<string, unknown>[];
    }

    return rows.map((r) => ({
      id: String(r.id),
      source: r.source as TradeRecord['source'],
      symbol: (String(r.symbol || 'XAUUSD') as MarketSymbol) as 'XAUUSD',
      direction: r.direction as TradeRecord['direction'],
      entryPrice: Number(r.entry_price),
      exitPrice: r.exit_price !== null ? Number(r.exit_price) : null,
      stopLoss: Number(r.stop_loss),
      takeProfit: Number(r.take_profit),
      lotSize: Number(r.lot_size),
      pnl: r.pnl !== null ? Number(r.pnl) : null,
      riskReward: r.risk_reward !== null ? Number(r.risk_reward) : null,
      status: r.status as TradeRecord['status'],
      signalId: r.signal_id ? String(r.signal_id) : null,
      timeframe: r.timeframe as Timeframe,
      openedAt: Number(r.opened_at),
      closedAt: r.closed_at !== null ? Number(r.closed_at) : null,
      notes: String(r.notes || ''),
    }));
  }

  // ==================== ALERTS ====================

  public saveAlert(alert: AlertRecord): void {
    this.db
      .prepare(
        `INSERT OR REPLACE INTO alerts (id, type, severity, title, message, timestamp, read, telegram_sent, metadata_json)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        alert.id,
        alert.type,
        alert.severity,
        alert.title,
        alert.message,
        alert.timestamp,
        alert.read ? 1 : 0,
        alert.telegramSent ? 1 : 0,
        alert.metadata ? JSON.stringify(alert.metadata) : null
      );
  }

  public getAlerts(limit = 100): AlertRecord[] {
    const rows = this.db
      .prepare('SELECT * FROM alerts ORDER BY timestamp DESC LIMIT ?')
      .all(limit) as Record<string, unknown>[];
    return rows.map((r) => ({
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
  }

  public markAllAlertsRead(): void {
    this.db.prepare('UPDATE alerts SET read = 1 WHERE read = 0').run();
  }

  // ==================== RESEARCH ====================

  public saveResearchItem(item: ResearchItem): void {
    this.db
      .prepare(
        `INSERT OR REPLACE INTO research_items (id, category, title, verified_fact, analytical_interpretation, source, source_url, retrieved_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        item.id,
        item.category,
        item.title,
        item.verifiedFact,
        item.analyticalInterpretation,
        item.source,
        item.sourceUrl || null,
        item.retrievedAt
      );
  }

  public getResearchItems(limit = 100): ResearchItem[] {
    const rows = this.db
      .prepare('SELECT * FROM research_items ORDER BY retrieved_at DESC LIMIT ?')
      .all(limit) as Record<string, unknown>[];
    return rows.map((r) => ({
      id: String(r.id),
      category: r.category as ResearchItem['category'],
      title: String(r.title),
      verifiedFact: String(r.verified_fact),
      analyticalInterpretation: String(r.analytical_interpretation),
      source: String(r.source),
      sourceUrl: r.source_url ? String(r.source_url) : undefined,
      retrievedAt: Number(r.retrieved_at),
    }));
  }

  // ==================== PREFERENCES ====================

  public getPreferences(): UserPreferences {
    const row = this.db
      .prepare('SELECT value_json FROM preferences WHERE key = ?')
      .get('user_preferences') as { value_json: string } | undefined;
    if (!row) return { ...DEFAULT_PREFERENCES };
    try {
      const parsed = JSON.parse(row.value_json) as Partial<UserPreferences> & {
        marketDataProvider?: unknown;
        mt5BridgeUrl?: unknown;
      };
      const { marketDataProvider: _legacyProvider, mt5BridgeUrl: _legacyUrl, ...clean } = parsed;
      const sanitizedLanguage = clean.language === 'km' ? 'km' : 'en';
      return {
        ...DEFAULT_PREFERENCES,
        ...clean,
        language: sanitizedLanguage,
        indicators: {
          ...DEFAULT_PREFERENCES.indicators,
          ...(clean.indicators || {}),
        },
        galaxy: {
          ...DEFAULT_PREFERENCES.galaxy!,
          ...(clean.galaxy || {}),
        },
      };
    } catch {
      return { ...DEFAULT_PREFERENCES };
    }
  }

  public savePreferences(prefs: UserPreferences): void {
    const raw = prefs as UserPreferences & {
      marketDataProvider?: unknown;
      mt5BridgeUrl?: unknown;
    };
    const { marketDataProvider: _legacyProvider, mt5BridgeUrl: _legacyUrl, ...clean } = raw;
    const sanitized: UserPreferences = {
      ...clean,
      language: clean.language === 'km' ? 'km' : 'en',
    };
    this.db
      .prepare(
        'INSERT OR REPLACE INTO preferences (key, value_json, updated_at) VALUES (?, ?, ?)'
      )
      .run('user_preferences', JSON.stringify(sanitized), Date.now());
  }

  // ==================== SYSTEM LOGS ====================

  public log(
    level: 'INFO' | 'WARN' | 'ERROR',
    service: string,
    message: string,
    details?: unknown
  ): void {
    this.db
      .prepare(
        'INSERT INTO system_logs (level, service, message, details_json, timestamp) VALUES (?, ?, ?, ?, ?)'
      )
      .run(level, service, message, details ? JSON.stringify(details) : null, Date.now());
  }

  public getLogs(limit = 100): {
    id: number;
    level: string;
    service: string;
    message: string;
    details: unknown;
    timestamp: number;
  }[] {
    const rows = this.db
      .prepare('SELECT * FROM system_logs ORDER BY timestamp DESC LIMIT ?')
      .all(limit) as Record<string, unknown>[];
    return rows.map((r) => ({
      id: Number(r.id),
      level: String(r.level),
      service: String(r.service),
      message: String(r.message),
      details: r.details_json ? JSON.parse(String(r.details_json)) : null,
      timestamp: Number(r.timestamp),
    }));
  }

  // ==================== ADAPTIVE LEARNING OUTCOMES ====================

  public saveLearningOutcome(entry: {
    id: string;
    signalId: string;
    direction: 'BUY' | 'SELL';
    outcome: 'WIN' | 'LOSS';
    session: 'ASIAN' | 'LONDON' | 'NEW YORK';
    confidenceScore: number;
    rrRealized: number;
    notes: string;
    recordedAt: number;
  }): void {
    this.db
      .prepare(
        `INSERT OR REPLACE INTO learning_outcomes (
          id, signal_id, direction, outcome, session, confidence_score, rr_realized, notes, recorded_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        entry.id,
        entry.signalId,
        entry.direction,
        entry.outcome,
        entry.session,
        entry.confidenceScore,
        entry.rrRealized,
        entry.notes,
        entry.recordedAt
      );
  }

  public getLearningOutcomes(limit = 200): Array<{
    id: string;
    signalId: string;
    direction: 'BUY' | 'SELL';
    outcome: 'WIN' | 'LOSS';
    session: 'ASIAN' | 'LONDON' | 'NEW YORK';
    confidenceScore: number;
    rrRealized: number;
    notes: string;
    recordedAt: number;
  }> {
    const rows = this.db
      .prepare('SELECT * FROM learning_outcomes ORDER BY recorded_at DESC LIMIT ?')
      .all(limit) as Record<string, unknown>[];
    return rows.map((r) => ({
      id: String(r.id),
      signalId: String(r.signal_id),
      direction: r.direction as 'BUY' | 'SELL',
      outcome: r.outcome as 'WIN' | 'LOSS',
      session: r.session as 'ASIAN' | 'LONDON' | 'NEW YORK',
      confidenceScore: Number(r.confidence_score),
      rrRealized: Number(r.rr_realized),
      notes: String(r.notes || ''),
      recordedAt: Number(r.recorded_at),
    }));
  }

  // ==================== BACKUP & RESTORE ====================

  public createBackup(backupDir = process.env.BACKUP_DIR || './data/backups'): string {
    fs.mkdirSync(backupDir, { recursive: true });
    const fileName = `ai_smart_xauusd_backup_${Date.now()}.json`;
    const fullPath = path.join(backupDir, fileName);

    const payload = {
      exportedAt: Date.now(),
      version: 1,
      signals: this.getSignals(1000),
      economicEvents: this.getEconomicEvents(1000),
      trades: this.getTrades(),
      alerts: this.getAlerts(1000),
      researchItems: this.getResearchItems(1000),
      preferences: this.getPreferences(),
    };

    fs.writeFileSync(fullPath, JSON.stringify(payload, null, 2), 'utf-8');
    return fullPath;
  }

  public restoreBackup(backupFilePath: string): {
    signals: number;
    economicEvents: number;
    trades: number;
    alerts: number;
    researchItems: number;
  } {
    const raw = fs.readFileSync(backupFilePath, 'utf-8');
    const data = JSON.parse(raw) as {
      signals?: SignalRecord[];
      economicEvents?: EconomicEvent[];
      trades?: TradeRecord[];
      alerts?: AlertRecord[];
      researchItems?: ResearchItem[];
      preferences?: UserPreferences;
    };

    for (const s of data.signals || []) this.saveSignal(s);
    if (data.economicEvents?.length) this.upsertEconomicEvents(data.economicEvents);
    for (const t of data.trades || []) this.saveTrade(t);
    for (const a of data.alerts || []) this.saveAlert(a);
    for (const r of data.researchItems || []) this.saveResearchItem(r);
    if (data.preferences) this.savePreferences(data.preferences);

    return {
      signals: data.signals?.length || 0,
      economicEvents: data.economicEvents?.length || 0,
      trades: data.trades?.length || 0,
      alerts: data.alerts?.length || 0,
      researchItems: data.researchItems?.length || 0,
    };
  }

  // ==================== ENGINE POSTURE & ZERO-STATE RESET ====================

  public getEnginePosture(): { awaitingFreshFeed: boolean; resetAt: number | null } {
    const row = this.db
      .prepare('SELECT value_json FROM preferences WHERE key = ?')
      .get('engine_posture') as { value_json: string } | undefined;
    if (!row) return { awaitingFreshFeed: false, resetAt: null };
    try {
      const parsed = JSON.parse(row.value_json) as {
        awaitingFreshFeed?: boolean;
        resetAt?: number | null;
      };
      return {
        awaitingFreshFeed: Boolean(parsed.awaitingFreshFeed),
        resetAt: typeof parsed.resetAt === 'number' ? parsed.resetAt : null,
      };
    } catch {
      return { awaitingFreshFeed: false, resetAt: null };
    }
  }

  public saveEnginePosture(posture: { awaitingFreshFeed: boolean; resetAt: number | null }): void {
    this.db
      .prepare(
        'INSERT OR REPLACE INTO preferences (key, value_json, updated_at) VALUES (?, ?, ?)'
      )
      .run('engine_posture', JSON.stringify(posture), Date.now());
  }

  public getFmpQuotaState(): { dateKey: string; count: number; lastRequestAt?: number | null } | null {
    const row = this.db
      .prepare('SELECT value_json FROM preferences WHERE key = ?')
      .get('fmp_daily_quota') as { value_json: string } | undefined;
    if (!row) return null;
    try {
      const parsed = JSON.parse(row.value_json) as {
        dateKey?: unknown;
        count?: unknown;
        lastRequestAt?: unknown;
      };
      if (typeof parsed.dateKey !== 'string' || typeof parsed.count !== 'number' || !Number.isFinite(parsed.count)) {
        return null;
      }
      return {
        dateKey: parsed.dateKey,
        count: Math.max(0, Math.floor(parsed.count)),
        lastRequestAt:
          typeof parsed.lastRequestAt === 'number' && Number.isFinite(parsed.lastRequestAt)
            ? parsed.lastRequestAt
            : null,
      };
    } catch {
      return null;
    }
  }

  public saveFmpQuotaState(state: { dateKey: string; count: number; lastRequestAt?: number | null }): void {
    this.db
      .prepare(
        'INSERT OR REPLACE INTO preferences (key, value_json, updated_at) VALUES (?, ?, ?)'
      )
      .run('fmp_daily_quota', JSON.stringify(state), Date.now());
  }

  public getTableCounts(): {
    signals: number;
    trades: number;
    learningOutcomes: number;
    marketAnalysis: number;
    candlesCache: number;
    btcCandlesCache: number;
    backtestRuns: number;
    alerts: number;
    macroAssessments: number;
  } {
    const count = (table: string): number => {
      const row = this.db.prepare(`SELECT COUNT(*) as n FROM ${table}`).get() as { n: number };
      return Number(row?.n ?? 0);
    };
    return {
      signals: count('signals'),
      trades: count('trades'),
      learningOutcomes: count('learning_outcomes'),
      marketAnalysis: count('market_analysis'),
      candlesCache: count('candles_cache'),
      btcCandlesCache: count('btc_candles_cache'),
      backtestRuns: count('backtest_runs'),
      alerts: count('alerts'),
      macroAssessments: count('macro_assessments'),
    };
  }

  public purgeTradingState(): {
    resetAt: number;
    purged: {
      signals: number;
      trades: number;
      learningOutcomes: number;
      marketAnalysis: number;
      candlesCache: number;
      btcCandlesCache: number;
      backtestRuns: number;
      alerts: number;
      macroAssessments: number;
    };
  } {
    const resetAt = Date.now();
    const purged = this.getTableCounts();
    this.db.exec('BEGIN');
    try {
      this.db.exec(`
        DELETE FROM signals;
        DELETE FROM trades;
        DELETE FROM learning_outcomes;
        DELETE FROM market_analysis;
        DELETE FROM candles_cache;
        DELETE FROM btc_candles_cache;
        DELETE FROM backtest_runs;
        DELETE FROM alerts;
        DELETE FROM macro_assessments;
      `);
      this.saveEnginePosture({ awaitingFreshFeed: true, resetAt });
      this.db
        .prepare(
          'INSERT INTO system_logs (level, service, message, details_json, timestamp) VALUES (?, ?, ?, ?, ?)'
        )
        .run(
          'INFO',
          'SYSTEM',
          'Zero-state reset complete — active signal buffer, historical trades, and caches purged; awaiting fresh data feed.',
          JSON.stringify(purged),
          resetAt
        );
      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
    return { resetAt, purged };
  }

  public clearSignalsAndHistory(): void {
    this.db.exec('BEGIN');
    try {
      this.db.exec(`
        DELETE FROM signals;
        DELETE FROM trades;
        DELETE FROM learning_outcomes;
        DELETE FROM backtest_runs;
        DELETE FROM alerts;
        DELETE FROM system_logs;
        DELETE FROM sqlite_sequence WHERE name IN ('signals','trades','learning_outcomes','backtest_runs','alerts','system_logs');
      `);
      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }
}
