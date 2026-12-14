# ZODICE AI — Complete System Repair & Intelligence Upgrade V2 Audit Report

## 1. Forensic Audit of Historical Consecutive Losses (`data/ai_smart_xauusd.db`)

Inspection of closed historical signals in `data/ai_smart_xauusd.db` identified two consecutive `SELL` losses (`-2R` combined):

1. **Trade 1 (`zod_1796755523740_v37et`) — SELL @ `3767.76` | SL `3778.05` | TP1 `3752.33` (`STOP LOSS HIT`, `-1R`)**
   - Recorded `h1Summary`: `"H1 Trend: RANGING | Bias: WAIT | Structure: CHoCH (BULLISH) | Zone: DISCOUNT (EQ 3774.41)"`.
   - Recorded `riskWarnings` included `15M ADX 8 < 16`, `"Weak BOS without displacement"`, `"SELL in 15M DISCOUNT zone below EQ 3779.29"`, and `"6 consecutive losses recorded — trade with caution"` (previously downgraded from block to warning after 120m).
   - **Root Causes Found**:
     - `ZodiceIntelligenceEngine` permitted `intradayBearish` (`30M+15M+5M`) even when `1H` already printed a conflicting bullish `CHoCH` in `RANGING` and `ADX < 16` without displacement.
     - `RiskManagementEngine` automatically downgraded `consecutiveLosses >= maxConsecutiveLosses` to a warning after 120 minutes without requiring explicit review acknowledgement or session reset.

2. **Trade 2 (`zod_1796780704753_34zj2`) — SELL @ `3754.08` | SL `3771.86` | TP1 `3727.41` (`STOP LOSS HIT`, `-1R`)**
   - `4H` was `BULLISH`, `M5` had printed `CHoCH (BULLISH)`, and `M1` momentum was `BULLISH`.
   - Entry `3754.08` chased into `1H / 30M / 15M DISCOUNT` directly near `1H Support 3755.15`, `30M Support 3748.09`, and `15M Support 3757.24` (`Unmitigated Bullish OB` + `Bullish Engulfing`).
   - `SmartTakeProfitEngine` did not inspect `srZones` or `supplyDemandZones` in `collectTargets`, allowing its ATR fallback to place TP1 (`3727.41`) below `30M Support 3748.09`.

---

## 2. Implemented Code Repairs & Architectural Upgrades

### Priority 1 — Stop Loss, Take Profit, Net R:R & Risk Sizing
- **`server/engines/adaptiveStopLossEngine.ts`**: Added structural `srZones` and unbroken `supplyDemandZones` invalidation checks alongside OB and Swing invalidation; classifies `slMethod` (`ORDER_BLOCK_INVALIDATION`, `SWING_INVALIDATION`, `SR_ZONE_INVALIDATION`, `LIQUIDITY_PROTECTED_SL`, `ATR_VOLATILITY_FALLBACK`) and rejects setups where required structural SL exceeds `maxSl * 1.25`.
- **`server/engines/smartTakeProfitEngine.ts`**: Added opposing `srZones` and unbroken `supplyDemandZones` across `M5/M15/M30/H1/H4` as hard barriers. Refuses to push TP1 past a major opposing barrier via ATR fallback, computes Net R:R (`tp1NetRr = (tp1Dist - spread - slippage - commission) / (risk + slippage)`), and fails validation (`validationPassed = false`) when realistic `netRr1 < minRiskReward`.
- **`server/engines/btc/riskEngine.ts`**: Added barrier-capped TP1 check across `M15/M30/H1/H4`, `netRiskReward1` net of spread + fee + slippage, `slMethod`/`tpMethod` reporting, and minimum BTC order qty (`0.0001 BTC`) risk-budget validation.
- **`server/engines/riskManagementEngine.ts` & `server/app.ts`**: Included spread, expected slippage, and commission per lot in XAUUSD position sizing, rejected trades when minimum `0.01` lot exceeds `riskAmountUsd * 1.15`, added configurable `maxWeeklyLossPct` and `maxSimultaneousExposure`, and enforced mandatory review lock (`riskReviewAcknowledgedAt < latestSlTime`) after hitting `maxConsecutiveLosses`, unlocked explicitly via `POST /api/risk/acknowledge`.

### Priority 2 & 3 — Entry Intelligence, 14-Gate Validation & Synchronized Snapshots
- **`server/engines/zodiceIntelligence.ts` & `server/engines/btc/btcIntelligenceEngine.ts`**:
  - Blocked `intraday` entries when `1H` has an opposing `CHoCH` or `ADX < 16` without displacement.
  - Blocked entries against an opposing latest `M5 CHoCH`.
  - Blocked chasing `SELL` in `DISCOUNT` (or `BUY` in `PREMIUM`) within `0.85x ATR` of opposing `1H/30M/15M` S/R or OB barriers when `ADX < 28`.
  - Enforced `netRr1 >= preferences.minRiskReward` and `smartExitReport.validationPassed`.
- **`server/engines/entryQualityValidator.ts`**: Expanded from 8 to 14 mandatory gates covering TradingView data freshness, HTF alignment (`4H/1H`), `30M` structure, `15M` setup, `5M` trigger, `1M` slippage check, market regime, liquidity pool clearance, Premium/Discount discipline, momentum & micro-CHoCH, SL structural invalidation, TP barrier check, Net R:R after costs, and spread/news/exposure/review lock.
- **`server/services/orchestrator.ts`**: Captured atomic synchronized tick + 6-TF candle/analysis/indicator snapshots (`syncedAnalyses`, `syncedIndicators`) per evaluation cycle for both XAUUSD and BTCUSDT.

### Priority 4 & 5 — Strategy Router, Learning, AI Review & Performance Reports
- **`server/engines/strategyRouter.ts`**: Deduplicated consensus voting across strategy families so correlated indicators (`MOMENTUM_RSI_MACD` + `TREND_EMA_ADX`) cannot double-vote direction.
- **`server/engines/lossAnalysisEngine.ts`**: Added `slMethod`, `tpMethod`, `maeR`, `mfeR`, consecutive loss-cluster detection (`clusterWarnings`), and updated review summary strings (`6-TF sync`).
- **`server/engines/learningEngine.ts`**: Required minimum sample size (`>= 10`) before adjusting confidence thresholds dynamically (preventing small-sample overreaction) and recorded symbol/SL/TP metadata cleanly.
- **`server/engines/performanceEngine.ts`**: Added weighted partial-TP realization (`weightedRealizedR` using configured `50% / 30% / 20%`), propagated execution/method telemetry (`netRr1`, `slMethod`, `tpMethod`, `maeR`, `mfeR`), and kept GMT+7 timezone reporting and open-trade exclusion intact.

### Priority 6 — English & Khmer ONLY Language Architecture
- Removed unsupported `'zh'` / Chinese strings from `shared/types.ts`, `src/App.tsx`, `src/i18n/translations.ts`, and sanitized `PUT /api/settings` in `server/app.ts` to `'en' | 'km'`.
- Created centralized dictionaries `shared/i18n/en.json`, `shared/i18n/km.json`, helper `shared/i18n/index.ts`, React `src/i18n/LanguageContext.tsx`, and backend bilingual signal explanation generator `server/services/i18nService.ts`.
- Added Google Fonts (`Inter` + `Noto Sans Khmer`) and Khmer Unicode wrapping rules (`html[lang='km']`) in `index.html` and `src/index.css`.
- Connected `EN | ខ្មែរ` selector in header and Settings to both `localStorage` and SQLite `/api/settings` persistence.
