import type { DatabaseSync } from 'node:sqlite';

export interface Migration {
  version: number;
  name: string;
  up: string;
}

export const MIGRATIONS: Migration[] = [
  {
    version: 1,
    name: 'initial_schema',
    up: `
      CREATE TABLE IF NOT EXISTS schema_migrations (
        version INTEGER PRIMARY KEY,
        name TEXT NOT NULL,
        applied_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS signals (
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
        m15_summary TEXT NOT NULL,
        m5_summary TEXT NOT NULL,
        news_conditions TEXT NOT NULL,
        macro_bias TEXT NOT NULL,
        spread_at_creation REAL NOT NULL,
        spread_valid INTEGER NOT NULL,
        explanation TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_signals_created_at ON signals(created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_signals_status ON signals(status);

      CREATE TABLE IF NOT EXISTS economic_events (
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
      );

      CREATE INDEX IF NOT EXISTS idx_events_timestamp ON economic_events(timestamp ASC);

      CREATE TABLE IF NOT EXISTS macro_assessments (
        id TEXT PRIMARY KEY,
        classification TEXT NOT NULL,
        score REAL NOT NULL,
        summary TEXT NOT NULL,
        factors_json TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS market_analysis (
        id TEXT PRIMARY KEY,
        timeframe TEXT NOT NULL,
        timestamp INTEGER NOT NULL,
        trend TEXT NOT NULL,
        bias TEXT NOT NULL,
        payload_json TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_market_analysis_tf ON market_analysis(timeframe, timestamp DESC);

      CREATE TABLE IF NOT EXISTS trades (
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
      );

      CREATE INDEX IF NOT EXISTS idx_trades_source ON trades(source, opened_at DESC);

      CREATE TABLE IF NOT EXISTS alerts (
        id TEXT PRIMARY KEY,
        type TEXT NOT NULL,
        severity TEXT NOT NULL,
        title TEXT NOT NULL,
        message TEXT NOT NULL,
        timestamp INTEGER NOT NULL,
        read INTEGER NOT NULL DEFAULT 0,
        telegram_sent INTEGER NOT NULL DEFAULT 0,
        metadata_json TEXT
      );

      CREATE INDEX IF NOT EXISTS idx_alerts_timestamp ON alerts(timestamp DESC);

      CREATE TABLE IF NOT EXISTS research_items (
        id TEXT PRIMARY KEY,
        category TEXT NOT NULL,
        title TEXT NOT NULL,
        verified_fact TEXT NOT NULL,
        analytical_interpretation TEXT NOT NULL,
        source TEXT NOT NULL,
        source_url TEXT,
        retrieved_at INTEGER NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_research_retrieved ON research_items(retrieved_at DESC);

      CREATE TABLE IF NOT EXISTS preferences (
        key TEXT PRIMARY KEY,
        value_json TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS system_logs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        level TEXT NOT NULL,
        service TEXT NOT NULL,
        message TEXT NOT NULL,
        details_json TEXT,
        timestamp INTEGER NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_logs_timestamp ON system_logs(timestamp DESC);

      CREATE TABLE IF NOT EXISTS candles_cache (
        timeframe TEXT NOT NULL,
        time INTEGER NOT NULL,
        open REAL NOT NULL,
        high REAL NOT NULL,
        low REAL NOT NULL,
        close REAL NOT NULL,
        volume REAL NOT NULL,
        is_complete INTEGER NOT NULL,
        PRIMARY KEY (timeframe, time)
      );
    `,
  },
  {
    version: 2,
    name: 'zodice_4tf_upgrade',
    up: `
      ALTER TABLE signals ADD COLUMN m30_summary TEXT NOT NULL DEFAULT '';
      ALTER TABLE signals ADD COLUMN zodice_meta_json TEXT;
    `,
  },
  {
    version: 3,
    name: 'zodice_adaptive_learning',
    up: `
      CREATE TABLE IF NOT EXISTS learning_outcomes (
        id TEXT PRIMARY KEY,
        signal_id TEXT NOT NULL,
        direction TEXT NOT NULL,
        outcome TEXT NOT NULL,
        session TEXT NOT NULL,
        confidence_score REAL NOT NULL,
        rr_realized REAL NOT NULL,
        notes TEXT NOT NULL DEFAULT '',
        recorded_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_learning_recorded ON learning_outcomes(recorded_at DESC);
    `,
  },
  {
    version: 4,
    name: 'multi_asset_btcusdt',
    up: `
      CREATE TABLE IF NOT EXISTS btc_candles_cache (
        timeframe TEXT NOT NULL,
        time INTEGER NOT NULL,
        open REAL NOT NULL,
        high REAL NOT NULL,
        low REAL NOT NULL,
        close REAL NOT NULL,
        volume REAL NOT NULL,
        is_complete INTEGER NOT NULL,
        PRIMARY KEY (timeframe, time)
      );

      CREATE INDEX IF NOT EXISTS idx_signals_symbol_created ON signals(symbol, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_trades_symbol_opened ON trades(symbol, opened_at DESC);

      CREATE TABLE IF NOT EXISTS backtest_runs (
        id TEXT PRIMARY KEY,
        symbol TEXT NOT NULL,
        total_trades INTEGER NOT NULL,
        win_rate REAL NOT NULL,
        net_r REAL NOT NULL,
        profit_factor REAL NOT NULL,
        max_drawdown_r REAL NOT NULL,
        payload_json TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_backtest_symbol_created ON backtest_runs(symbol, created_at DESC);
    `,
  },
];

export function runMigrations(db: DatabaseSync): number[] {
  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      applied_at INTEGER NOT NULL
    );
  `);

  const appliedRows = db
    .prepare('SELECT version FROM schema_migrations')
    .all() as { version: number }[];
  const appliedVersions = new Set(appliedRows.map((r) => r.version));
  const newlyApplied: number[] = [];

  for (const migration of MIGRATIONS) {
    if (!appliedVersions.has(migration.version)) {
      db.exec('BEGIN');
      try {
        db.exec(migration.up);
        db.prepare(
          'INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)'
        ).run(migration.version, migration.name, Date.now());
        db.exec('COMMIT');
        newlyApplied.push(migration.version);
      } catch (err) {
        db.exec('ROLLBACK');
        throw err;
      }
    }
  }

  return newlyApplied;
}
