# ZODICE AI V3 — Complete Code Audit, Multi-Asset Architecture & Operations Guide

## 1. Detected Stack & Universal Modular Architecture

ZODICE AI preserves the existing multi-language codebase without forcing rewrites:

| Layer | Language / Runtime | Framework / Library | Role |
| :--- | :--- | :--- | :--- |
| **Backend Core** | TypeScript (ES Modules) / Node.js 22+ | Express 4, `ws`, `zod` | Multi-asset intelligence, REST API, WebSocket broadcast |
| **Database** | SQLite (`node:sqlite`) | WAL mode + versioned migrations (`v1`–`v4`) | Persistent signals, candles, trades, alerts, backtests, learning |
| **Frontend UI** | TypeScript / React 18 | Vite 5, Tailwind CSS, Lucide Icons, Canvas | Multi-market dark terminal with `prefers-reduced-motion` |
| **Broker Bridge (Optional)** | Python 3 + MQL5 | `MetaTrader5` (`uv`), MetaTrader 5 EA | Optional local MT5 tick/candle bridge (`mt5_bridge/`) |

Services communicate through documented REST JSON endpoints (`/api/*`) and real-time WebSocket streams (`/ws`).

---

## 2. Code Audit Findings & Fixes Applied

| Area | Finding | Resolution |
| :--- | :--- | :--- |
| **Duplicate Trade Protection** | `RiskManagementEngine` pushed active same-direction duplicates into `warnings` instead of `blockReasons`, allowing multiple stacked `BUY`s to stop out together. | Hard-blocked same-direction duplicates and added a cross-market exposure cap (max 2 open signals across XAUUSD + BTCUSDT) + weekly drawdown guard. |
| **Stop-Loss Tightness** | Gold SL was capped at `$11.00–$15.00` even when `15M ATR` exceeded `$9.50`. | Extracted `AdaptiveStopLossEngine` (`15M` swing/OB invalidation + `ATR` + liquidity sweep pool padding + spread buffer). |
| **TP1 Target Cap Bug** | `Math.min(18.0, ...)` capped `TP1` below `1.5R` when SL exceeded `$12`. | Floored `minTp1Dist >= riskUnits * minRiskReward` (`>= 1.5R`). |
| **Counter-Session Chop** | `1H/30M` HTF bias lagged intraday selloffs (`-0.67%` below daily open / `15M EMA50`). | Added `15M EMA20/50` stack alignment, opposing `15M BOS` chop rejection (`ADX < 22`), `5M RSI` exhaustion guard (`>72` / `<28`), and counter-session guard in `FalseSignalFilter`. |
| **LIMIT Self-Cancellation Loop** | Deep `EMA20` pullback `LIMIT`s left `< $2` to `TP1`, cancelling before fill. | Enforced `max(0.9x ATR, $5.00)` live-to-`TP1` room, excluded `CANCELLED`/`EXPIRED` from daily quotas, added 10m post-cancel cooldown. |
| **BTCUSDT Live Connectivity** | Direct Binance/Bybit REST/WS timed out on restricted networks. | Added **TradingView Live WebSocket (`BINANCE:BTCUSDT`)**, **TradingView Crypto Scanner**, and **KuCoin Spot** fallback alongside Binance/Bybit. |
| **News Ordering** | `SELECT * FROM economic_events ORDER BY timestamp ASC LIMIT ?` returned stale weeks first. | Switched to newest-window `DESC` + reverse chronological, live `lifecycle` calculation, and `HIGH`-impact USD prioritization (`Non-Farm Employment Change`). |

---

## 3. Independent Multi-Asset Engine Architecture

### Engine A — XAUUSD (Gold)
- **Data**: `server/services/mt5Service.ts` (`TradingView OANDA:XAUUSD` WS or local MT5 Bridge) + `server/services/forexFactoryService.ts` (Forex Factory + TradingView US calendar actuals).
- **Pipeline**: `1H` Direction → `30M` Structure → `15M` Setup → `5M` Entry (`server/engines/zodiceIntelligence.ts`), `AdaptiveStopLossEngine`, `SmartTakeProfitEngine`, `FalseSignalFilter`, `RiskManagementEngine`.

### Engine B — BTCUSDT (Bitcoin)
- **Data**: `server/data/crypto_exchange/binanceBtcService.ts` (`TradingView BINANCE:BTCUSDT` WS + Binance/Bybit/KuCoin/TV Scanner fallbacks) + `server/intelligence/btcNewsEngine.ts` (CryptoCompare public news + US Fed/macro events).
- **Pipeline**: `server/engines/btc/trendEngine.ts` (`1H`) → `structureEngine.ts` (`30M`) → `setupEngine.ts` (`15M`) → `entryEngine.ts` (`5M`) → `riskEngine.ts` → `btcIntelligenceEngine.ts`.

---

## 4. Documented Integration Interfaces

### REST API
- `GET /api/health` — Server health & feed status
- `GET /api/overview` — Live XAUUSD overview (`mt5Status`, `tick`, `indicators`, `analysis`, `latestSignal`, `signalPerformance`)
- `GET /api/btc/overview`, `/api/btc/status`, `/api/btc/candles?tf=H1|M30|M15|M5`, `/api/btc/news` — Independent BTCUSDT live state
- `GET /api/scanner` — Side-by-side XAUUSD vs BTCUSDT `1H/30M/15M/5M` scanner
- `GET /api/signals?symbol=XAUUSD|BTCUSDT`, `POST /api/signals/analyze?symbol=XAUUSD|BTCUSDT`
- `GET /api/reports/daily?date=YYYY-MM-DD&tz=GMT+7|UTC&symbol=ALL|XAUUSD|BTCUSDT&direction=ALL|BUY|SELL`
- `GET /api/reports/weekly?tz=GMT+7|UTC&symbol=ALL|XAUUSD|BTCUSDT&direction=ALL|BUY|SELL&outcome=ALL|WIN|LOSS`
- `GET /api/review?symbol=ALL|XAUUSD|BTCUSDT` — Completed trade win/loss diagnostic report
- `POST /api/backtest?symbol=XAUUSD|BTCUSDT` — Walk-forward OOS backtest with spread, commission, and slippage

### WebSocket (`/ws`)
Broadcasts typed JSON messages: `overview`, `tick`, `mt5_status`, `candles`, `signal_update`, `btc_overview`, `btc_tick`, `btc_status`, `btc_candles`, `btc_signal_update`, `alert`.

---

## 5. Installation & Configuration

```bash
npm install
npm run typecheck
npm test
npm run build
npm run dev      # Starts Express API (:3001) + Vite UI (:5173)
```

Optional environment variables (zero paid API keys required):
- `PORT=3001`
- `DB_PATH=./data/ai_smart_xauusd.db`
- `MT5_BRIDGE_URL=http://127.0.0.1:5005` (optional local MT5 Python bridge via `npm run dev:bridge`)
- `BTC_STALE_THRESHOLD_MS=12000`
