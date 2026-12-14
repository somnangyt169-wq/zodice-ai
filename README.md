# AI_SMART_XAUUSD — Professional Trading Intelligence Workspace

**AI_SMART_XAUUSD** is an institutional-grade, local-first XAUUSD (Gold) live trading intelligence platform. It combines MetaTrader 5 live market data, multi-timeframe Smart Money Concepts (H1 / M15 / M5), Forex Factory economic event intelligence, Macro Radar, Dual Engine verification, and persistent SQLite storage — **with zero mandatory AI API keys**.

---

## Core Architecture

- **MT5 (`server/services/mt5Service.ts` + `mt5_bridge/`)**: Live XAUUSD Bid/Ask/Spread ticks, H1/M15/M5 OHLC candles, and contract specs. Automatic reconnection and strict stale-data gating (`CONNECTED`, `CONNECTING`, `DISCONNECTED`, `STALE DATA`, `RECONNECTING`).
- **Forex Factory (`server/services/forexFactoryService.ts`)**: USD economic calendar tracking (CPI, Core CPI, PCE, NFP, Unemployment, FOMC, Powell, GDP, Retail Sales, PPI, Jobless Claims, ISM), surprise classification, and event lifecycle (`WATCHING` → `ANALYZING` → `LEAN PUBLISHED` → `RELEASE` → `DECISION` → `PLAN LIVE` → `RESULT`). Includes manual event entry fallback if Forex Factory is unavailable.
- **Technical & SMC Engines (`server/engines/indicatorEngine.ts`, `chartAnalyzerEngine.ts`)**: Real-time EMA 20/50/100/200, RSI 14, MACD, ADX, ATR, Bollinger Bands, VWAP, Swing HH/HL/LH/LL, BOS/CHoCH, Order Blocks, Fair Value Gaps, Liquidity Levels (BSL/SSL/EQH/EQL), S/R zones, and Premium/Discount.
- **Dual Engine & Signal Engine (`server/engines/signalEngine.ts`, `localAiEngine.ts`)**: Cross-verifies Technical Engine vs Local Intelligence Engine. Never forces alignment (`WAIT` on conflict, `NO TRADE` on stale/disconnected MT5 or extreme news). Tracks TP1/TP2/TP3, SL, Expiration, and cancels pending limit plans if TP1 is reached before entry fills.
- **Database (`server/db/database.ts`, `migrations.ts`)**: Persistent SQLite (`node:sqlite`) with versioned migrations, trade journal (Strictly separating `ACTUAL`, `MANUAL`, and `SIMULATED`), alerts, research notes, and JSON backup/restore.
- **Dashboard (`src/`)**: Institutional dark React + Tailwind + HTML5 Canvas terminal with 15 dedicated workspaces, desktop sidebar, mobile drawer, mobile bottom navigation, and incremental WebSocket updates.

---

## Installation & Startup

### 1. Prerequisites
- **Node.js 22+ / 24+** (`node --version`)
- **MetaTrader 5** (optional for live ticks; platform starts and runs safely in `DISCONNECTED` state without MT5)
- **Python + `uv`** (optional, for `mt5_bridge/bridge.py`)

### 2. Install & Configure
```bash
npm install
cp .env.example .env
```
*No AI API keys are required.*

### 3. Start Development Mode (API + UI)
```bash
npm run dev
```
- Backend API & WebSocket: `http://localhost:3001`
- Frontend Dashboard: `http://localhost:5173`

### 4. Production Build & Start
```bash
npm run build
npm start
```

### 5. Connect MetaTrader 5 (Optional Live Feed)
**Option A — Python MT5 Bridge:**
```bash
uv run --with MetaTrader5 python mt5_bridge/bridge.py
```
**Option B — MQL5 Expert Advisor:**
Compile and attach `mt5_bridge/AI_SMART_XAUUSD_Bridge.mq5` to an `XAUUSD` chart in MetaTrader 5, and add `http://127.0.0.1:3001` to **Tools → Options → Expert Advisors → Allow WebRequest for listed URL**.

---

## Automated Testing
```bash
npm run typecheck
npm test
```

---

## Troubleshooting

- **MT5 shows `DISCONNECTED` or `RECONNECTING`**: Ensure MetaTrader 5 is open, `XAUUSD` is in Market Watch, and either `mt5_bridge/bridge.py` is running on port `5005` or `AI_SMART_XAUUSD_Bridge.mq5` is attached. Live signal generation is intentionally paused while MT5 is disconnected or stale.
- **Forex Factory unavailable**: Use the **Manual Entry** button in **News Signals** to record upcoming USD events and actuals without bypassing any site protections.
- **Database Backup**: Use **Settings → Create DB Backup** or `POST /api/backup` to export all signals, events, trades, alerts, and preferences.
