import { EventEmitter } from 'node:events';
import WebSocket from 'ws';
import type {
  Candle,
  CandleFreshnessState,
  MarketSymbol,
  SymbolSpec,
  TickData,
  Timeframe,
  TradingViewConnectionState,
  TradingViewStatus,
} from '../../../shared/types.js';
import { ALL_TIMEFRAMES, TV_RESOLUTION_BY_TF } from '../../../shared/types.js';
import {
  DEFAULT_TV_TIMEZONE,
  formatDateKeyInTimezone,
  isValidIanaTimezone,
  normalizeTvSymbol,
  pricescaleToDigits,
  resolveBrokerLabel,
  roundToDigits,
} from '../../../shared/tradingViewConfig.js';
import type { AppDatabase } from '../../db/database.js';
import { getXauusdMarketState } from '../../services/sessionService.js';
import { computeWsReconnectDelayMs, fetchWithRetry } from '../../../shared/resilience.js';

import { DEFAULT_XAUUSD_SPEC } from '../../../shared/defaults.js';
export { DEFAULT_XAUUSD_SPEC };

export interface TradingViewIngestPayload {
  tick?: TickData;
  symbolSpec?: Partial<SymbolSpec>;
  candles?: Partial<Record<Timeframe, Candle[]>>;
}

export interface TradingViewWebhookPayload {
  symbol?: string;
  tvSymbol?: string;
  timeframe?: string;
  bid?: number;
  ask?: number;
  price?: number;
  close?: number;
  open?: number;
  high?: number;
  low?: number;
  volume?: number;
  time?: number;
  secret?: string;
}

export interface TradingViewServiceOptions {
  symbol: MarketSymbol;
  tvSymbol: string;
  tvTimezone?: string;
  staleThresholdMs?: number;
  defaultSpread?: number;
}

/**
 * Unified TradingView-Only Market Data Engine.
 * Dedicated live TradingView market feed for XAUUSD.
 * Zero MT5 dependencies, zero silent fallbacks to non-TradingView brokers.
 */
export class TradingViewMarketService extends EventEmitter {
  public readonly symbol: MarketSymbol;
  private tvSymbol: string;
  private tvTimezone: string;
  private state: TradingViewConnectionState = 'DISCONNECTED';
  private sourceName: string;
  private lastTick: TickData | null = null;
  private symbolSpec: SymbolSpec;
  private candles: Record<Timeframe, Candle[]> = {
    D1: [],
    H4: [],
    H1: [],
    M30: [],
    M15: [],
    M5: [],
    M1: [],
  };
  private lastTickTime: number | null = null;
  private lastCandleTime: Record<Timeframe, number | null> = {
    D1: null,
    H4: null,
    H1: null,
    M30: null,
    M15: null,
    M5: null,
    M1: null,
  };
  private missingCandles: Record<Timeframe, number> = {
    D1: 0,
    H4: 0,
    H1: 0,
    M30: 0,
    M15: 0,
    M5: 0,
    M1: 0,
  };
  private reconnectAttempts = 0;
  private errorMessage: string | null = 'Connecting to TradingView live stream...';
  private tvWs: WebSocket | null = null;
  private tvReconnectTimer: NodeJS.Timeout | null = null;
  private tvPingTimer: NodeJS.Timeout | null = null;
  private wsIsAlive = false;
  private lastWsMessageAt = 0;
  private scannerFallbackTimer: NodeJS.Timeout | null = null;
  private pollingScanner = false;
  private watchdogTimer: NodeJS.Timeout | null = null;
  private staleThresholdMs: number;
  private defaultSpread: number;
  private volume24h: number | null = null;
  private lastWebhookDedupKey = '';
  private tvQuoteState: {
    bid: number;
    ask: number;
    lp: number;
    open: number;
    ch: number;
    chp: number;
    vol: number;
    chReceived: boolean;
    chpReceived: boolean;
  } = { bid: 0, ask: 0, lp: 0, open: 0, ch: 0, chp: 0, vol: 0, chReceived: false, chpReceived: false };

  constructor(
    private readonly db: AppDatabase,
    options: TradingViewServiceOptions
  ) {
    super();
    this.symbol = options.symbol;
    this.tvSymbol = normalizeTvSymbol(options.tvSymbol);
    this.tvTimezone =
      options.tvTimezone && isValidIanaTimezone(options.tvTimezone)
        ? options.tvTimezone.trim()
        : DEFAULT_TV_TIMEZONE;
    this.sourceName = `TradingView (${this.tvSymbol})`;
    this.staleThresholdMs =
      options.staleThresholdMs || Number(process.env.TV_STALE_THRESHOLD_MS || 15000);
    this.defaultSpread = options.defaultSpread ?? 0.35;
    this.symbolSpec = { ...DEFAULT_XAUUSD_SPEC };

    // Recover cached historical candles only when they belong to the exact same broker feed
    if (!this.db.getEnginePosture().awaitingFreshFeed) {
      const cachedSymbol = this.db.getCandlesCacheSymbol();
      if (cachedSymbol && cachedSymbol !== this.tvSymbol) {
        this.db.clearCandlesCache();
        this.db.setCandlesCacheSymbol(this.tvSymbol);
      } else {
        if (!cachedSymbol) {
          this.db.setCandlesCacheSymbol(this.tvSymbol);
        }
        for (const tf of ALL_TIMEFRAMES) {
          const cached = this.db.getCachedCandles(tf, 300, this.symbol);
          if (cached.length > 0) {
            this.candles[tf] = cached;
            this.lastCandleTime[tf] = cached[cached.length - 1].time * 1000;
          }
        }
      }
    } else {
      this.errorMessage = 'Zero-state posture — awaiting fresh data feed before generating new signals.';
    }
  }

  public start(): void {
    if (this.watchdogTimer) return;
    this.setState('CONNECTING', null);
    this.startTradingViewWs();
    void this.pollTradingViewScanner();

    this.scannerFallbackTimer = setInterval(() => {
      const tickAge = this.lastTickTime !== null ? Date.now() - this.lastTickTime : Infinity;
      const wsFresh = this.tvWs?.readyState === WebSocket.OPEN && tickAge < 1500;
      if (!wsFresh && !this.pollingScanner) {
        this.pollingScanner = true;
        void this.pollTradingViewScanner().finally(() => {
          this.pollingScanner = false;
        });
      }
    }, 1000);

    this.watchdogTimer = setInterval(() => {
      this.checkStaleness();
    }, 2000);
  }

  public stop(): void {
    if (this.scannerFallbackTimer) {
      clearInterval(this.scannerFallbackTimer);
      this.scannerFallbackTimer = null;
    }
    if (this.watchdogTimer) {
      clearInterval(this.watchdogTimer);
      this.watchdogTimer = null;
    }
    this.stopTradingViewWs();
  }

  public resetToZeroState(
    reason = 'Zero-state reset complete — awaiting fresh data feed before generating new signals.'
  ): void {
    this.stop();
    this.lastTick = null;
    this.lastTickTime = null;
    this.volume24h = null;
    this.lastWebhookDedupKey = '';
    this.reconnectAttempts = 0;
    this.tvQuoteState = {
      bid: 0,
      ask: 0,
      lp: 0,
      open: 0,
      ch: 0,
      chp: 0,
      vol: 0,
      chReceived: false,
      chpReceived: false,
    };
    this.candles = {
      D1: [],
      H4: [],
      H1: [],
      M30: [],
      M15: [],
      M5: [],
      M1: [],
    };
    this.lastCandleTime = {
      D1: null,
      H4: null,
      H1: null,
      M30: null,
      M15: null,
      M5: null,
      M1: null,
    };
    this.missingCandles = {
      D1: 0,
      H4: 0,
      H1: 0,
      M30: 0,
      M15: 0,
      M5: 0,
      M1: 0,
    };
    this.sourceName = `TradingView (${this.tvSymbol})`;
    this.setState('DISCONNECTED', reason);
    for (const tf of ['H4', 'H1', 'M30', 'M15', 'M5'] as Timeframe[]) {
      this.emit('candles', { symbol: this.symbol, timeframe: tf, candles: [] });
    }
  }

  public setTvSymbol(tvSymbol: string): void {
    const clean = normalizeTvSymbol(tvSymbol);
    if (!clean || clean === this.tvSymbol) return;
    this.tvSymbol = clean;
    this.sourceName = `TradingView (${this.tvSymbol})`;
    this.reconnectAttempts = 0;
    this.lastTick = null;
    this.lastTickTime = null;
    this.volume24h = null;
    this.lastWebhookDedupKey = '';
    this.tvQuoteState = {
      bid: 0,
      ask: 0,
      lp: 0,
      open: 0,
      ch: 0,
      chp: 0,
      vol: 0,
      chReceived: false,
      chpReceived: false,
    };
    this.candles = {
      D1: [],
      H4: [],
      H1: [],
      M30: [],
      M15: [],
      M5: [],
      M1: [],
    };
    this.lastCandleTime = {
      D1: null,
      H4: null,
      H1: null,
      M30: null,
      M15: null,
      M5: null,
      M1: null,
    };
    this.missingCandles = {
      D1: 0,
      H4: 0,
      H1: 0,
      M30: 0,
      M15: 0,
      M5: 0,
      M1: 0,
    };
    this.db.clearCandlesCache();
    this.db.setCandlesCacheSymbol(clean);
    for (const tf of ALL_TIMEFRAMES) {
      this.emit('candles', { symbol: this.symbol, timeframe: tf, candles: [] });
    }
    this.setState('CONNECTING', `Switching feed to ${clean}...`);
    if (this.watchdogTimer) {
      this.startTradingViewWs();
      void this.pollTradingViewScanner();
    }
  }

  public setTvTimezone(tvTimezone: string): void {
    const clean = (tvTimezone || '').trim();
    if (!isValidIanaTimezone(clean) || clean === this.tvTimezone) return;
    this.tvTimezone = clean;
    this.emit('status', this.getStatus());
    if (this.watchdogTimer) {
      this.startTradingViewWs();
    }
  }

  public getTvTimezone(): string {
    return this.tvTimezone;
  }

  public getTvSymbol(): string {
    return this.tvSymbol;
  }

  public getStatus(now = Date.now()): TradingViewStatus {
    const dataAgeMs = this.lastTickTime !== null ? Math.max(0, now - this.lastTickTime) : null;
    const isStale =
      this.state === 'STALE DATA' ||
      (this.lastTickTime !== null && dataAgeMs !== null && dataAgeMs > this.staleThresholdMs);

    const feedStatus: TradingViewStatus['feedStatus'] =
      this.state === 'DISCONNECTED' || this.state === 'RECONNECTING' || this.state === 'CONNECTING'
        ? 'DISCONNECTED'
        : isStale
          ? 'STALE'
          : dataAgeMs !== null && dataAgeMs > 15000
            ? 'DELAYED'
            : 'LIVE';

    return {
      symbol: this.symbol,
      tvSymbol: this.tvSymbol,
      broker: resolveBrokerLabel(this.tvSymbol),
      tvTimezone: this.tvTimezone,
      sourceName: this.sourceName,
      state: this.state,
      feedStatus,
      lastTickTime: this.lastTickTime,
      lastCandleTime: { ...this.lastCandleTime },
      missingCandles: { ...this.missingCandles },
      reconnectAttempts: this.reconnectAttempts,
      errorMessage: this.errorMessage,
      isStale,
      dataAgeMs,
      volume24h: this.volume24h,
    };
  }

  public getTick(): TickData | null {
    return this.lastTick ? { ...this.lastTick } : null;
  }

  public getSymbolSpec(): SymbolSpec {
    return { ...this.symbolSpec };
  }

  public getCandles(tf: Timeframe): Candle[] {
    return this.candles[tf].slice();
  }

  public getConfirmedCandles(tf: Timeframe): Candle[] {
    const raw = this.candles[tf];
    const completed = raw.filter((c) => c.isComplete !== false);
    return completed.length > 0 ? completed : raw;
  }

  public getIntervalMapping(): Record<Timeframe, { tvResolution: string; seconds: number; description: string }> {
    return {
      D1: { tvResolution: TV_RESOLUTION_BY_TF.D1, seconds: 86400, description: '1 Day' },
      H4: { tvResolution: TV_RESOLUTION_BY_TF.H4, seconds: 14400, description: '4 Hours' },
      H1: { tvResolution: TV_RESOLUTION_BY_TF.H1, seconds: 3600, description: '1 Hour' },
      M30: { tvResolution: TV_RESOLUTION_BY_TF.M30, seconds: 1800, description: '30 Minutes' },
      M15: { tvResolution: TV_RESOLUTION_BY_TF.M15, seconds: 900, description: '15 Minutes' },
      M5: { tvResolution: TV_RESOLUTION_BY_TF.M5, seconds: 300, description: '5 Minutes' },
      M1: { tvResolution: TV_RESOLUTION_BY_TF.M1, seconds: 60, description: '1 Minute (NOT 1 Month)' },
    };
  }

  public getTimeframeFreshness(tf: Timeframe, now = Date.now()): CandleFreshnessState {
    const list = this.candles[tf];
    if (list.length === 0) return 'UNAVAILABLE';
    const status = this.getStatus(now);
    if (status.state === 'DISCONNECTED' || status.state === 'RECONNECTING') return 'DELAYED';
    if (status.isStale) return 'DELAYED';
    const lastBar = list[list.length - 1];
    if (lastBar.isComplete === false) return 'FORMING';
    return status.feedStatus === 'LIVE' ? 'CONFIRMED' : 'DELAYED';
  }

  public isLiveAndFresh(now = Date.now()): boolean {
    if (this.state !== 'CONNECTED' || !this.lastTick || this.lastTickTime === null) {
      return false;
    }
    return now - this.lastTickTime <= this.staleThresholdMs;
  }

  public checkStaleness(now = Date.now()): void {
    const effectiveThreshold =
      this.tvWs?.readyState === WebSocket.OPEN
        ? Math.max(this.staleThresholdMs, 35000)
        : this.staleThresholdMs;

    if (
      this.state === 'CONNECTED' &&
      this.lastTickTime !== null &&
      now - this.lastTickTime > effectiveThreshold
    ) {
      this.setState(
        'STALE DATA',
        `No fresh TradingView tick (${this.tvSymbol}) for ${Math.round((now - this.lastTickTime) / 1000)}s`
      );
      this.emit('stale', this.getStatus(now));
    }

    // Force-recycle silently stalled WebSocket connections that stopped sending frames/heartbeats
    if (
      this.watchdogTimer &&
      this.tvWs?.readyState === WebSocket.OPEN &&
      this.lastWsMessageAt > 0 &&
      now - this.lastWsMessageAt > Math.max(this.staleThresholdMs * 2, 60_000)
    ) {
      this.setState(
        'RECONNECTING',
        `TradingView keep-alive timeout (${this.tvSymbol}) — reconnecting stream...`
      );
      const staleSocket = this.tvWs;
      this.stopTradingViewWs();
      try {
        staleSocket.terminate();
      } catch {
        // ignore terminate errors
      }
      this.scheduleTradingViewReconnect();
    }
  }

  public disconnect(reason = 'TradingView feed disconnected'): void {
    this.setState('DISCONNECTED', reason);
    this.emit('disconnected', this.getStatus());
  }

  public ingest(payload: TradingViewIngestPayload, now = Date.now()): void {
    if (payload.symbolSpec) {
      this.symbolSpec = { ...this.symbolSpec, ...payload.symbolSpec, symbol: this.symbol };
    }

    if (payload.tick) {
      const t = payload.tick;
      const tickTime = t.time || now;
      if (t.bid <= 0 || t.ask <= 0 || t.ask < t.bid) {
        return;
      }
      if (this.lastTick) {
        if (tickTime < this.lastTick.time) return;
        if (
          tickTime === this.lastTick.time &&
          t.bid === this.lastTick.bid &&
          t.ask === this.lastTick.ask
        ) {
          this.lastTickTime = Math.max(this.lastTickTime ?? 0, now);
          return;
        }
      }
      const dailyOpen =
        t.dailyOpen ?? this.findDailyOpen(this.candles.H1) ?? t.bid;
      const dailyChange =
        t.dailyChange !== undefined
          ? t.dailyChange
          : Number((t.bid - dailyOpen).toFixed(2));
      const dailyChangePercent =
        t.dailyChangePercent !== undefined
          ? t.dailyChangePercent
          : dailyOpen > 0
            ? Number(((dailyChange / dailyOpen) * 100).toFixed(2))
            : 0;

      if (t.volume24h !== undefined) {
        this.volume24h = t.volume24h;
      }

      this.lastTick = {
        ...t,
        symbol: this.symbol,
        spread: Number((t.ask - t.bid).toFixed(this.symbolSpec.digits)),
        spreadPoints: Math.round((t.ask - t.bid) * 100),
        time: tickTime,
        dailyOpen,
        dailyChange,
        dailyChangePercent,
        volume24h: t.volume24h ?? this.volume24h ?? undefined,
      };
      this.lastTickTime = now;
      this.reconnectAttempts = 0;

      if (this.state !== 'CONNECTED') {
        this.setState('CONNECTED', null);
        this.emit('reconnected', this.getStatus(now));
      }
      this.emit('tick', this.lastTick);
    }

    if (payload.candles) {
      const tfSec: Record<Timeframe, number> = {
        D1: 86400,
        H4: 14400,
        H1: 3600,
        M30: 1800,
        M15: 900,
        M5: 300,
        M1: 60,
      };
      for (const tf of ALL_TIMEFRAMES) {
        const list = payload.candles[tf];
        if (list && list.length > 0) {
          this.candles[tf] = list.slice(-500).sort((a, b) => a.time - b.time);
          this.lastCandleTime[tf] = this.candles[tf][this.candles[tf].length - 1].time * 1000;
          let gaps = 0;
          for (let i = 1; i < this.candles[tf].length; i++) {
            const diff = this.candles[tf][i].time - this.candles[tf][i - 1].time;
            if (diff > tfSec[tf] * 1.5 && diff < tfSec[tf] * 4) gaps += 1;
          }
          this.missingCandles[tf] = gaps;
          this.db.setCandlesCacheSymbol(this.tvSymbol);
          this.db.saveCandles(tf, this.candles[tf], this.symbol);
          this.emit('candles', { symbol: this.symbol, timeframe: tf, candles: this.candles[tf] });
        }
      }
    }
  }

  /**
   * Authorized TradingView Alert Webhook ingestion with duplicate & price validation.
   */
  public ingestWebhook(body: TradingViewWebhookPayload, now = Date.now()): { ok: boolean; reason?: string } {
    const expectedSecret = process.env.TV_WEBHOOK_SECRET;
    if (expectedSecret && body.secret !== expectedSecret) {
      return { ok: false, reason: 'Invalid TradingView webhook secret' };
    }
    const price = Number(body.close ?? body.price ?? body.bid ?? 0);
    if (!Number.isFinite(price) || price <= 0) {
      return { ok: false, reason: 'Invalid price in TradingView webhook payload' };
    }
    const tsMs = body.time ? (body.time > 1e12 ? body.time : body.time * 1000) : now;
    const dedupKey = `${body.timeframe || 'TICK'}_${price}_${tsMs}`;
    if (dedupKey === this.lastWebhookDedupKey) {
      return { ok: false, reason: 'Duplicate TradingView webhook alert ignored' };
    }
    this.lastWebhookDedupKey = dedupKey;

    const bid = Number((body.bid ?? price).toFixed(2));
    const ask = Number((body.ask ?? bid + this.defaultSpread).toFixed(2));
    const spread = Number(Math.max(0.01, ask - bid).toFixed(2));
    const tfRaw = String(body.timeframe || '').trim();
    const tfUp = tfRaw.toUpperCase();
    const tf: Timeframe | null =
      tfUp === '1D' || tfUp === 'D1' || tfUp === '1DAY'
        ? 'D1'
        : tfUp === '240' || tfUp === '4H' || tfUp === 'H4'
          ? 'H4'
        : tfUp === '60' || tfUp === '1H' || tfUp === 'H1'
          ? 'H1'
          : tfUp === '30' || tfUp === '30M' || tfUp === 'M30'
            ? 'M30'
            : tfUp === '15' || tfUp === '15M' || tfUp === 'M15'
              ? 'M15'
              : tfUp === '5' || tfUp === '5M' || tfUp === 'M5'
                ? 'M5'
                : tfRaw === '1' || tfUp === '1MIN' || tfUp === 'M1' || tfUp === '1M'
                  ? 'M1'
                  : null;

    let candles: Partial<Record<Timeframe, Candle[]>> | undefined;
    if (tf && body.open && body.high && body.low && body.close) {
      const barTime = Math.floor(tsMs / 1000);
      const bar: Candle = {
        time: barTime,
        open: Number(body.open),
        high: Number(body.high),
        low: Number(body.low),
        close: Number(body.close),
        volume: Number(body.volume ?? 0),
        isComplete: true,
      };
      const existing = [...this.candles[tf]];
      const idx = existing.findIndex((c) => c.time === bar.time);
      if (idx >= 0) existing[idx] = bar;
      else existing.push(bar);
      candles = { [tf]: existing };
    }

    this.sourceName = `TradingView Webhook (${body.tvSymbol || this.tvSymbol})`;
    this.ingest(
      {
        tick: {
          symbol: this.symbol,
          bid,
          ask,
          spread,
          spreadPoints: Math.round(spread * 100),
          last: Number(price.toFixed(2)),
          time: tsMs,
          source: 'TRADINGVIEW_WEBHOOK',
        },
        candles,
      },
      now
    );
    return { ok: true };
  }

  private findDailyOpen(h1Candles: Candle[]): number | null {
    if (h1Candles.length === 0) return null;
    const todayKey = formatDateKeyInTimezone(Date.now(), this.tvTimezone);
    const firstToday = h1Candles.find(
      (c) => formatDateKeyInTimezone(c.time * 1000, this.tvTimezone) === todayKey
    );
    return firstToday ? firstToday.open : h1Candles[0].open;
  }

  private setState(state: TradingViewConnectionState, errorMessage: string | null): void {
    const changed = this.state !== state || this.errorMessage !== errorMessage;
    this.state = state;
    this.errorMessage = errorMessage;
    if (changed) {
      this.emit('status', this.getStatus());
    }
  }

  private safeSendWs(ws: WebSocket, payload: string): boolean {
    if (ws.readyState !== WebSocket.OPEN) return false;
    try {
      ws.send(payload);
      return true;
    } catch {
      return false;
    }
  }

  private scheduleTradingViewReconnect(): void {
    if (!this.watchdogTimer || this.tvReconnectTimer) return;
    const delayMs = computeWsReconnectDelayMs(this.reconnectAttempts, {
      baseDelayMs: 1_000,
      maxDelayMs: 30_000,
      jitterMs: 500,
    });
    this.reconnectAttempts += 1;
    this.tvReconnectTimer = setTimeout(() => {
      this.tvReconnectTimer = null;
      if (this.watchdogTimer) {
        this.startTradingViewWs();
      }
    }, delayMs);
  }

  private stopTradingViewWs(): void {
    if (this.tvReconnectTimer) {
      clearTimeout(this.tvReconnectTimer);
      this.tvReconnectTimer = null;
    }
    if (this.tvPingTimer) {
      clearInterval(this.tvPingTimer);
      this.tvPingTimer = null;
    }
    this.wsIsAlive = false;
    if (this.tvWs) {
      const oldWs = this.tvWs;
      this.tvWs = null;
      try {
        oldWs.removeAllListeners();
        oldWs.terminate();
      } catch {
        // ignore close errors
      }
    }
  }

  private startTradingViewWs(): void {
    this.stopTradingViewWs();
    const pack = (msg: string) => `~m~${msg.length}~m~${msg}`;
    const prefix = 'xau';

    try {
      const ws = new WebSocket('wss://data.tradingview.com/socket.io/websocket', {
        origin: 'https://www.tradingview.com',
        handshakeTimeout: 10_000,
      });
      this.tvWs = ws;
      this.wsIsAlive = true;
      this.lastWsMessageAt = Date.now();

      ws.on('pong', () => {
        if (this.tvWs !== ws) return;
        this.wsIsAlive = true;
        this.lastWsMessageAt = Date.now();
      });

      ws.on('open', () => {
        if (this.tvWs !== ws) return;
        this.reconnectAttempts = 0;
        this.wsIsAlive = true;
        this.lastWsMessageAt = Date.now();
        this.sourceName = `TradingView Live (${this.tvSymbol})`;

        // Keep-alive ping loop to detect half-open TCP drops behind proxies/NAT
        this.tvPingTimer = setInterval(() => {
          if (this.tvWs !== ws) return;
          if (!this.wsIsAlive) {
            try {
              ws.terminate();
            } catch {
              // ignore terminate errors
            }
            return;
          }
          this.wsIsAlive = false;
          try {
            ws.ping();
          } catch {
            try {
              ws.terminate();
            } catch {
              // ignore terminate errors
            }
          }
        }, 20_000);

        this.safeSendWs(ws, pack(JSON.stringify({ m: 'set_auth_token', p: ['unauthorized_user_token'] })));
        this.safeSendWs(ws, pack(JSON.stringify({ m: 'quote_create_session', p: [`qs_zod_${prefix}`] })));
        this.safeSendWs(ws, pack(JSON.stringify({ m: 'quote_add_symbols', p: [`qs_zod_${prefix}`, this.tvSymbol] })));

        const tvTfs: Array<[Timeframe, string, string]> = [
          ['H4', `cs_${prefix}_h4`, TV_RESOLUTION_BY_TF.H4],
          ['H1', `cs_${prefix}_h1`, TV_RESOLUTION_BY_TF.H1],
          ['M30', `cs_${prefix}_m30`, TV_RESOLUTION_BY_TF.M30],
          ['M15', `cs_${prefix}_m15`, TV_RESOLUTION_BY_TF.M15],
          ['M5', `cs_${prefix}_m5`, TV_RESOLUTION_BY_TF.M5],
          ['M1', `cs_${prefix}_m1`, TV_RESOLUTION_BY_TF.M1],
        ];
        for (const [, sessionId, interval] of tvTfs) {
          this.safeSendWs(ws, pack(JSON.stringify({ m: 'chart_create_session', p: [sessionId, ''] })));
          this.safeSendWs(ws, pack(JSON.stringify({ m: 'switch_timezone', p: [sessionId, this.tvTimezone] })));
          this.safeSendWs(
            ws,
            pack(
              JSON.stringify({
                m: 'resolve_symbol',
                p: [
                  sessionId,
                  'sds_sym_1',
                  '=' + JSON.stringify({ symbol: this.tvSymbol, adjustment: 'splits' }),
                ],
              })
            )
          );
          this.safeSendWs(
            ws,
            pack(
              JSON.stringify({
                m: 'create_series',
                p: [sessionId, 'sds_1', 's1', 'sds_sym_1', interval, 250, ''],
              })
            )
          );
        }
      });

      const sessionToTf: Record<string, Timeframe> = {
        [`cs_${prefix}_h4`]: 'H4',
        [`cs_${prefix}_h1`]: 'H1',
        [`cs_${prefix}_m30`]: 'M30',
        [`cs_${prefix}_m15`]: 'M15',
        [`cs_${prefix}_m5`]: 'M5',
        [`cs_${prefix}_m1`]: 'M1',
      };

      ws.on('message', (raw) => {
        if (this.tvWs !== ws) return;
        this.wsIsAlive = true;
        this.lastWsMessageAt = Date.now();
        const text = raw.toString();
        const frames = text.split(/~m~\d+~m~/).filter(Boolean);
        for (const frame of frames) {
          if (frame.startsWith('~h~')) {
            if (this.safeSendWs(ws, pack(frame)) && this.lastTick) {
              this.lastTickTime = Date.now();
              if (this.state === 'STALE DATA') {
                this.setState('CONNECTED', null);
              }
            }
            continue;
          }
          try {
            const parsed = JSON.parse(frame) as { m?: string; p?: unknown[] };
            if (parsed.m === 'symbol_resolved' && Array.isArray(parsed.p)) {
              const meta = parsed.p[2] as { pricescale?: number } | undefined;
              if (meta?.pricescale) {
                const digits = pricescaleToDigits(meta.pricescale, this.symbolSpec.digits);
                this.symbolSpec = {
                  ...this.symbolSpec,
                  digits,
                  tickSize: Number((1 / Math.pow(10, digits)).toFixed(digits)),
                };
              }
              continue;
            }
            if ((parsed.m === 'timescale_update' || parsed.m === 'du') && Array.isArray(parsed.p)) {
              const sessionId = String(parsed.p[0] || '');
              const tf = sessionToTf[sessionId];
              const seriesObj = parsed.p[1] as { sds_1?: { s?: Array<{ v?: number[] }> } } | undefined;
              const bars = seriesObj?.sds_1?.s;
              if (tf && Array.isArray(bars) && bars.length > 0) {
                const digits = this.symbolSpec.digits || 2;
                const incoming: Candle[] = [];
                for (const b of bars) {
                  const v = b.v;
                  if (!v || v.length < 5) continue;
                  incoming.push({
                    time: Math.floor(v[0]),
                    open: roundToDigits(v[1], digits),
                    high: roundToDigits(v[2], digits),
                    low: roundToDigits(v[3], digits),
                    close: roundToDigits(v[4], digits),
                    volume: Number(v[5] ?? 0),
                    isComplete: true,
                  });
                }
                if (incoming.length > 0) {
                  if (parsed.m === 'timescale_update' && incoming.length > 10) {
                    const dedupMap = new Map<number, Candle>();
                    for (const bar of incoming) {
                      dedupMap.set(bar.time, { ...bar, isComplete: true });
                    }
                    const sorted = Array.from(dedupMap.values()).sort((a, b) => a.time - b.time);
                    if (sorted.length > 0) {
                      sorted[sorted.length - 1].isComplete = false;
                    }
                    this.ingest({ candles: { [tf]: sorted } }, Date.now());
                  } else {
                    const dedupMap = new Map<number, Candle>();
                    for (const bar of this.candles[tf]) {
                      dedupMap.set(bar.time, { ...bar });
                    }
                    for (const bar of incoming) {
                      dedupMap.set(bar.time, { ...bar, isComplete: false });
                    }
                    const sorted = Array.from(dedupMap.values()).sort((a, b) => a.time - b.time);
                    for (let i = 0; i < sorted.length - 1; i++) {
                      sorted[i].isComplete = true;
                    }
                    if (sorted.length > 0) {
                      sorted[sorted.length - 1].isComplete = false;
                    }
                    this.ingest({ candles: { [tf]: sorted } }, Date.now());
                  }
                }
              }
              continue;
            }

            if (parsed.m === 'qsd' && Array.isArray(parsed.p)) {
              const quotePayload = parsed.p[1] as { v?: Record<string, number> } | undefined;
              if (quotePayload?.v) {
                const v = quotePayload.v;
                if (typeof v.bid === 'number') this.tvQuoteState.bid = v.bid;
                if (typeof v.ask === 'number') this.tvQuoteState.ask = v.ask;
                if (typeof v.lp === 'number') this.tvQuoteState.lp = v.lp;
                if (typeof v.open_price === 'number') this.tvQuoteState.open = v.open_price;
                if (typeof v.volume === 'number') this.tvQuoteState.vol = v.volume;
                if (typeof v.ch === 'number') { this.tvQuoteState.ch = v.ch; this.tvQuoteState.chReceived = true; }
                if (typeof v.chp === 'number') { this.tvQuoteState.chp = v.chp; this.tvQuoteState.chpReceived = true; }

                const price = this.tvQuoteState.lp || this.tvQuoteState.bid;
                if (price > 0) {
                  const digits = this.symbolSpec.digits || 2;
                  const bid = roundToDigits(this.tvQuoteState.bid || price, digits);
                  const ask = roundToDigits(this.tvQuoteState.ask || bid + this.defaultSpread, digits);
                  const spread = roundToDigits(Math.max(0.01, ask - bid), digits);
                  const dailyOpen =
                    this.tvQuoteState.open ||
                    (this.tvQuoteState.chReceived ? roundToDigits(price - this.tvQuoteState.ch, digits) : price);
                  const dailyChange = this.tvQuoteState.chReceived
                    ? roundToDigits(this.tvQuoteState.ch, digits)
                    : roundToDigits(bid - dailyOpen, digits);
                  const dailyChangePercent = this.tvQuoteState.chpReceived
                    ? Number(this.tvQuoteState.chp.toFixed(2))
                    : dailyOpen > 0
                      ? Number(((dailyChange / dailyOpen) * 100).toFixed(2))
                      : 0;

                  this.sourceName = `TradingView Live (${this.tvSymbol})`;
                  this.ingest(
                    {
                      tick: {
                        symbol: this.symbol,
                        bid,
                        ask,
                        spread,
                        spreadPoints: Math.round(spread * 100),
                        last: roundToDigits(price, digits),
                        dailyOpen,
                        dailyChange,
                        dailyChangePercent,
                        volume24h: this.tvQuoteState.vol > 0 ? this.tvQuoteState.vol : undefined,
                        time: Date.now(),
                        source: 'TRADINGVIEW',
                      },
                      symbolSpec: {
                        ...this.symbolSpec,
                        marketStatus: getXauusdMarketState().status,
                      },
                    },
                    Date.now()
                  );
                }
              }
            }
          } catch {
            // ignore non-JSON frame
          }
        }
      });

      ws.on('error', (err) => {
        if (this.tvWs !== ws) return;
        this.setState('RECONNECTING', `TradingView stream error: ${err.message}`);
      });

      ws.on('close', () => {
        if (this.tvWs !== ws) return;
        if (this.tvPingTimer) {
          clearInterval(this.tvPingTimer);
          this.tvPingTimer = null;
        }
        this.wsIsAlive = false;
        this.tvWs = null;
        if (!this.watchdogTimer) return;
        this.setState('RECONNECTING', `Reconnecting to TradingView (${this.tvSymbol})...`);
        this.scheduleTradingViewReconnect();
      });
    } catch (err) {
      this.setState(
        this.watchdogTimer ? 'RECONNECTING' : 'DISCONNECTED',
        err instanceof Error ? err.message : 'TradingView WS failed to initialize'
      );
      this.scheduleTradingViewReconnect();
    }
  }

  public async pollTradingViewScanner(): Promise<boolean> {
    const url = 'https://scanner.tradingview.com/cfd/scan';
    try {
      const res = await fetchWithRetry(
        url,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            symbols: { tickers: [this.tvSymbol] },
            columns: ['close', 'open', 'change', 'bid', 'ask'],
          }),
        },
        {
          timeoutMs: 4500,
          retries: 2,
          baseDelayMs: 250,
          maxDelayMs: 2000,
        }
      );
      if (!res.ok) return false;
      const json = (await res.json()) as { data?: Array<{ d?: number[] }> };
      const row = json.data?.[0]?.d;
      if (!row || !row[0]) return false;

      const close = row[0];
      const open = row[1] || close;
      const changePct = row[2] ?? (open > 0 ? ((close - open) / open) * 100 : 0);
      const bid = row[3] ? Number(row[3].toFixed(2)) : Number(close.toFixed(2));
      const ask = row[4]
        ? Number(row[4].toFixed(2))
        : Number((bid + this.defaultSpread).toFixed(2));
      const vol = undefined;

      this.sourceName = `TradingView Scanner (${this.tvSymbol})`;
      this.ingest({
        tick: {
          symbol: this.symbol,
          bid,
          ask: ask >= bid ? ask : bid + this.defaultSpread,
          spread: Number(Math.max(0.01, ask - bid).toFixed(2)),
          spreadPoints: Math.round(Math.max(0.01, ask - bid) * 100),
          last: Number(close.toFixed(2)),
          dailyOpen: Number(open.toFixed(2)),
          dailyChange: Number((close - open).toFixed(2)),
          dailyChangePercent: Number(changePct.toFixed(2)),
          volume24h: vol,
          time: Date.now(),
          source: 'TRADINGVIEW_SCANNER',
        },
      });
      return true;
    } catch {
      return false;
    }
  }
}
