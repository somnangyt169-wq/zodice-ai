import type {
  MarketSymbol,
  Timeframe,
  TradeRecord,
  TradeSource,
  TradeStats,
} from '../../shared/types.js';
import type { AppDatabase } from '../db/database.js';

export class TradeJournalService {
  constructor(private readonly db: AppDatabase) {}

  public recordTrade(input: {
    source: TradeSource;
    symbol?: MarketSymbol;
    direction: 'BUY' | 'SELL';
    entryPrice: number;
    stopLoss: number;
    takeProfit: number;
    lotSize: number;
    timeframe: Timeframe;
    signalId?: string | null;
    notes?: string;
    exitPrice?: number | null;
    pnl?: number | null;
    status?: 'OPEN' | 'CLOSED';
  }): TradeRecord {
    const now = Date.now();
    const risk = Math.abs(input.entryPrice - input.stopLoss);
    const reward = Math.abs(input.takeProfit - input.entryPrice);
    const rr = risk > 0 ? Number((reward / risk).toFixed(2)) : null;

    const trade: TradeRecord = {
      id: `trd_${now}_${Math.random().toString(36).slice(2, 7)}`,
      source: input.source,
      symbol: (input.symbol ?? 'XAUUSD') as 'XAUUSD',
      direction: input.direction,
      entryPrice: input.entryPrice,
      exitPrice: input.exitPrice ?? null,
      stopLoss: input.stopLoss,
      takeProfit: input.takeProfit,
      lotSize: input.lotSize,
      pnl: input.pnl ?? null,
      riskReward: rr,
      status: input.status ?? (input.exitPrice != null ? 'CLOSED' : 'OPEN'),
      signalId: input.signalId ?? null,
      timeframe: input.timeframe,
      openedAt: now,
      closedAt: input.status === 'CLOSED' || input.exitPrice != null ? now : null,
      notes: input.notes ?? '',
    };

    this.db.saveTrade(trade);
    return trade;
  }

  public closeTrade(id: string, exitPrice: number): TradeRecord | null {
    const all = this.db.getTrades();
    const trade = all.find((t) => t.id === id);
    if (!trade) return null;

    const diff =
      trade.direction === 'BUY'
        ? exitPrice - trade.entryPrice
        : trade.entryPrice - exitPrice;
    // XAUUSD: 1.00 lot = 100 oz -> $100 per $1 move; BTCUSDT: 1.0 BTC = $1 per $1 move
    const multiplier = (trade.symbol as string) === 'BTCUSDT' ? 1 : 100;
    const pnl = Number((diff * trade.lotSize * multiplier).toFixed(2));
    const risk = Math.abs(trade.entryPrice - trade.stopLoss);
    const realizedRR = risk > 0 ? Number((diff / risk).toFixed(2)) : null;

    const updated: TradeRecord = {
      ...trade,
      exitPrice,
      pnl,
      riskReward: realizedRR,
      status: 'CLOSED',
      closedAt: Date.now(),
    };
    this.db.saveTrade(updated);
    return updated;
  }

  public getTrades(source?: TradeSource, symbol?: MarketSymbol): TradeRecord[] {
    return this.db.getTrades(source, symbol);
  }

  public computeStats(
    source: TradeSource | 'ALL_EXCLUDING_SIMULATED',
    symbol?: MarketSymbol
  ): TradeStats {
    const trades =
      source === 'ALL_EXCLUDING_SIMULATED'
        ? this.db.getTrades(undefined, symbol).filter((t) => t.source !== 'SIMULATED')
        : this.db.getTrades(source, symbol);

    const closed = trades.filter((t) => t.status === 'CLOSED' && t.pnl !== null);
    const wins = closed.filter((t) => (t.pnl ?? 0) > 0);
    const losses = closed.filter((t) => (t.pnl ?? 0) < 0);

    const grossProfit = wins.reduce((s, t) => s + (t.pnl ?? 0), 0);
    const grossLoss = Math.abs(losses.reduce((s, t) => s + (t.pnl ?? 0), 0));
    const totalPnl = Number((grossProfit - grossLoss).toFixed(2));

    const winRate =
      closed.length > 0 ? Number(((wins.length / closed.length) * 100).toFixed(1)) : 0;
    const profitFactor =
      grossLoss > 0
        ? Number((grossProfit / grossLoss).toFixed(2))
        : grossProfit > 0
          ? 99.99
          : 0;

    const rrs = closed.map((t) => t.riskReward).filter((v): v is number => v !== null);
    const averageRR =
      rrs.length > 0 ? Number((rrs.reduce((a, b) => a + b, 0) / rrs.length).toFixed(2)) : 0;

    const averageProfit =
      wins.length > 0 ? Number((grossProfit / wins.length).toFixed(2)) : 0;
    const averageLoss =
      losses.length > 0 ? Number((grossLoss / losses.length).toFixed(2)) : 0;

    // Max drawdown on chronological equity curve
    const chronological = [...closed].sort(
      (a, b) => (a.closedAt ?? a.openedAt) - (b.closedAt ?? b.openedAt)
    );
    let peak = 0;
    let equity = 0;
    let maxDrawdown = 0;
    for (const t of chronological) {
      equity += t.pnl ?? 0;
      if (equity > peak) peak = equity;
      const dd = peak - equity;
      if (dd > maxDrawdown) maxDrawdown = dd;
    }

    return {
      source,
      totalTrades: closed.length,
      winningTrades: wins.length,
      losingTrades: losses.length,
      winRate,
      profitFactor,
      averageRR,
      averageProfit,
      averageLoss,
      maxDrawdown: Number(maxDrawdown.toFixed(2)),
      totalPnl,
    };
  }
}
