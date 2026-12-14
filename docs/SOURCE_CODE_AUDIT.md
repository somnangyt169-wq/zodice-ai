# ZODICE — Complete Source Code Audit

**Backup Snapshot:** `backups/pre_zodice_20261126_232626/`  
**Audited Codebase:** `AI_SMART_XAUUSD` v2.0.0 (`server/`, `shared/`, `src/`, `mt5_bridge/`, `tests/`)

---

## 1. Key Findings & Architectural Gaps

1. **Missing `30M` (`M30`) Timeframe**: Existing system only supports `H1`, `M15`, `M5`. ZODICE requires synchronized `1H` / `30M` / `15M` / `5M` (`H1`, `M30`, `M15`, `M5`) intelligence.
2. **Split / Conflicting Decision Engines**: `LocalAiEngine.verifyDualEngine()` + `SignalEngine.evaluateAndGenerate()` operated as two separate decision layers that could disagree or duplicate checks. Replaced by **ONE centralized `ZodiceIntelligenceEngine`**.
3. **Four-Decision Enum (`BUY`, `SELL`, `WAIT`, `NO TRADE`)**: Old `SignalEngine` emitted `NO TRADE` separately from `WAIT`. ZODICE enforces **only three primary decisions: `BUY`, `SELL`, `WAIT`** (with explicit reason/warning tags when `WAIT` is caused by data/news/spread/quality filters).
4. **No Late-Entry / Chasing Filter**: Old `SignalEngine` did not reject entries when price had already expanded far beyond the setup OB/FVG/EMA (chasing extended candles).
5. **Unnecessary Recalculation**: `PlatformOrchestrator.computeTimeframe()` recomputed indicators and chart structure on every 5s cycle even when the latest completed candle timestamp had not changed.
6. **Missing Historical Backtesting Engine**: No walk-forward / out-of-sample XAUUSD backtesting engine with spread, commission, and slippage existed.
7. **Signal Performance Tracking**: `TradeJournalService` tracked user trades, but there was no dedicated `PerformanceEngine` tracking signal accuracy (`BUY` vs `SELL` accuracy, expectancy, timeframe performance).

---

## 2. Module & Function Classification

| File / Function | Classification | Reason & Action |
| :--- | :--- | :--- |
| `server/db/database.ts` (`AppDatabase`) | **IMPROVE** | Preserve SQLite persistence, migrations, backup/restore; add `M30` timeframe support & backtest/performance queries. |
| `server/db/migrations.ts` (`runMigrations`) | **KEEP** | Clean, transactional schema migrations. |
| `server/services/mt5Service.ts` (`MT5Service`) | **IMPROVE** | Add `M30` candle ingestion/caching, `LIVE` / `DELAYED` / `STALE` / `DISCONNECTED` status mapping, and missing-candle detection. |
| `mt5_bridge/bridge.py` | **IMPROVE** | Add `M30: mt5.TIMEFRAME_M30` to `TIMEFRAME_MAP`. |
| `server/services/forexFactoryService.ts` | **KEEP** | Clean USD event parsing, deduplication, surprise classification, and honest unavailability handling. |
| `server/services/macroService.ts` | **KEEP** | Honest macro classification without fabricating DXY/Treasury feeds. |
| `server/services/sessionService.ts` | **KEEP** | DST-aware Asian/London/NY session levels and UTC/GMT+7 support. |
| `server/services/alertService.ts` | **KEEP** | Deduplicated alerts + optional Telegram delivery. |
| `server/services/tradeJournalService.ts` | **KEEP** | Strictly separates `ACTUAL`, `MANUAL`, and `SIMULATED` trades. |
| `server/engines/indicatorEngine.ts` | **IMPROVE** | Keep pure math functions (`EMA`, `RSI`, `MACD`, `ADX`, `ATR`, `BB`, `VWAP`); add calculation caching by `(timeframe, lastCandleTime, candleCount)`. |
| `server/engines/chartAnalyzerEngine.ts` | **IMPROVE** | Keep SMC detection (`BOS`, `CHoCH`, `OB`, `FVG`, `Liquidity`, `S/R`, `Premium/Discount`); standardize for `H1`, `M30`, `M15`, `M5` and completed-candle anti-repainting. |
| `server/engines/signalEngine.ts` | **REMOVE / REPLACE** | Replaced by unified `ZodiceIntelligenceEngine` (`server/engines/zodiceIntelligence.ts`) to eliminate split decision logic and `NO TRADE` vs `WAIT` duplication. |
| `server/engines/localAiEngine.ts` (`verifyDualEngine`) | **REMOVE** | Removed conflicting Dual Engine split; replaced by single `ZodiceIntelligenceEngine`. Chat & screenshot helper preserved in `server/engines/zodiceChatService.ts`. |
| `server/services/orchestrator.ts` | **IMPROVE** | Wire to 4-timeframe `ZodiceIntelligenceEngine` + `PerformanceEngine`, remove redundant recalculation. |
| `src/App.tsx` & `src/components/*` | **IMPROVE** | Rebrand to **ZODICE — SMART XAUUSD TRADING INTELLIGENCE**, display all 4 timeframes (`1H`, `30M`, `15M`, `5M`), Backtest & Performance views, and `BUY`/`SELL`/`WAIT` clarity. |
