# ZODICE vs. Zoqira.Pro — Behavioral Comparison & Replication Design

**Note on Honesty & Verifiability:**  
This comparison is based strictly on publicly observable trading terminal workflows, trend-following multi-timeframe principles, and documented user-facing behavior. Proprietary Zoqira.Pro internal weights and private source code are not accessible and are not guessed or claimed. Where exact internal thresholds are not publicly verifiable, ZODICE implements transparent, testable, deterministic equivalents validated via historical backtesting.

---

## Behavioral Comparison Matrix

| Dimension | Observable Zoqira.Pro-Inspired Behavior | Previous `AI_SMART_XAUUSD` Behavior | ZODICE Upgrade |
| :--- | :--- | :--- | :--- |
| **Timeframe Hierarchy** | 4 synchronized timeframes (`1H`, `30M`, `15M`, `5M`) feeding one cohesive market view. | 3 timeframes (`H1`, `M15`, `M5`) without `30M` structure bridge. | Full 4-TF pipeline: `1H` Direction → `30M` Structure Confirmation → `15M` Setup → `5M` Precision Entry. |
| **Decision Architecture** | Single unified voice: clear `BUY`, `SELL`, or `WAIT` with disciplined patience. | Two separate engines (`Technical` vs `LocalIntelligence`) + `NO TRADE` vs `WAIT`. | **ONE centralized `ZodiceIntelligenceEngine`** emitting strictly `BUY`, `SELL`, or `WAIT`. |
| **Trend & Structure Priority** | Price action & market structure (`BOS`, `CHoCH`, `HH/HL`, `LH/LL`, `S/R`, `OB`, `FVG`, Liquidity) lead; indicators confirm. | Mixed weighting; lacked `30M` trend-continuation/reversal bridge. | Structure-first scoring across all 4 TFs; indicators (`EMA 20/50/100/200`, `RSI`, `MACD`, `ATR`) act strictly as confirmation. |
| **Entry Quality & Patience** | Rejects late entries, chasing extended candles, and weak setups; waits for pullbacks/retests. | Entered `MARKET` even after large expansion candles. | **Advanced Entry Quality Filter**: rejects extended price (`> 1.5x ATR` from EMA20/OB), unconfirmed breakouts, wide spreads, and `< 1.5R` setups. |
| **SL / TP Placement** | Structure-aware Stop Loss + 3 progressive Take Profits (`TP1`, `TP2`, `TP3`). | Fixed ATR multiplier SL without swing invalidation check. | Hybrid `Swing/OB + ATR` Stop Loss with `TP1 (1.5R)`, `TP2 (2.5R)`, `TP3 (3.8R)` and explicit invalidation level. |
| **Confidence Model** | Transparent confluence score tied to measurable evidence. | Static base score (`55 + bonuses`). | Weighted 8-factor measurable confidence (`TF Agreement`, `Structure`, `Trend`, `Entry Trigger`, `Liquidity`, `Volatility`, `R:R`, `Data Quality`), explicitly not a win-rate guarantee. |
| **Data & News Safety** | Honest data freshness & news-risk protection. | Used `NO TRADE` state. | Explicit `LIVE` / `DELAYED` / `STALE` / `DISCONNECTED` status; returns `WAIT` with clear safety disclosure during stale data or high-impact USD news. |
