import { z } from 'zod';
import { PerformanceEngine } from '../server/engines/performanceEngine.js';
import { ZodiceChatService } from '../server/engines/zodiceChatService.js';
import type {
  EconomicEvent,
  MarketSymbol,
  TradeRecord,
  TradeSource,
  TradeStats,
  UserPreferences,
} from '../shared/types.js';
import { SIGNAL_DEDUP_WINDOW_MS, dedupeSignalsForDisplay } from '../shared/signalDeduplication.js';
import {
  isValidIanaTimezone,
  legacyTimezoneFromIana,
  normalizeTvSymbol,
  resolveTvTimezone,
} from '../shared/tradingViewConfig.js';
import { isD1QuotaCooldownActive, isD1QuotaError, WORKER_DEFAULT_PREFERENCES, WorkerD1Database } from './db.js';
import type { Env } from './types.js';

export { ZodiceEngine } from './engine.js';

const CORS_HEADERS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Zodice-Signature, x-zodice-signature',
  'Access-Control-Max-Age': '86400',
};

class MissingBindingError extends Error {
  constructor(public readonly bindingName: 'ASSETS' | 'DB' | 'ENGINE') {
    super(
      `Cloudflare Worker binding "${bindingName}" is not configured. Deploy with wrangler.jsonc (npm run deploy) so all bindings are attached.`
    );
    this.name = 'MissingBindingError';
  }
}

function withCors(response: Response): Response {
  // Never reconstruct a 101 Switching Protocols WebSocket upgrade response
  if (response.status === 101) {
    return response;
  }
  const headers = new Headers(response.headers);
  for (const [key, value] of Object.entries(CORS_HEADERS)) {
    headers.set(key, value);
  }
  const body =
    response.status === 204 || response.status === 205 || response.status === 304
      ? null
      : response.body;
  return new Response(body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json',
      ...CORS_HEADERS,
    },
  });
}

function getEngineStub(env: Env | undefined) {
  if (
    !env?.ENGINE ||
    typeof env.ENGINE.idFromName !== 'function' ||
    typeof env.ENGINE.get !== 'function'
  ) {
    throw new MissingBindingError('ENGINE');
  }
  const id = env.ENGINE.idFromName('global-xauusd-engine');
  const stub = env.ENGINE.get(id);
  if (!stub || typeof stub.fetch !== 'function') {
    throw new MissingBindingError('ENGINE');
  }
  return stub;
}

function getD1(env: Env | undefined): WorkerD1Database {
  if (!env?.DB || typeof env.DB.prepare !== 'function') {
    throw new MissingBindingError('DB');
  }
  return new WorkerD1Database(env.DB);
}

async function forwardToEngine(env: Env, internalPath: string, init?: RequestInit): Promise<Response> {
  const stub = getEngineStub(env);
  const res = await stub.fetch(`https://zodice-engine${internalPath}`, init);
  const body = await res.text();
  return new Response(body, {
    status: res.status,
    headers: {
      'Content-Type': res.headers.get('Content-Type') || 'application/json',
      ...CORS_HEADERS,
    },
  });
}

function computeTradeStats(
  trades: TradeRecord[],
  source: TradeStats['source']
): TradeStats {
  const closed = trades.filter((t) => t.status === 'CLOSED');
  const wins = closed.filter((t) => (t.pnl ?? 0) > 0);
  const losses = closed.filter((t) => (t.pnl ?? 0) < 0);
  const grossProfit = wins.reduce((s, t) => s + (t.pnl ?? 0), 0);
  const grossLoss = Math.abs(losses.reduce((s, t) => s + (t.pnl ?? 0), 0));
  const netPnl = closed.reduce((s, t) => s + (t.pnl ?? 0), 0);
  const rrs = closed.map((t) => t.riskReward ?? 0).filter((r) => r !== 0);
  const avgRR = rrs.length > 0 ? Number((rrs.reduce((a, b) => a + b, 0) / rrs.length).toFixed(2)) : 0;

  return {
    source,
    totalTrades: trades.length,
    winningTrades: wins.length,
    losingTrades: losses.length,
    winRate: closed.length > 0 ? Number(((wins.length / closed.length) * 100).toFixed(1)) : 0,
    profitFactor: grossLoss > 0 ? Number((grossProfit / grossLoss).toFixed(2)) : grossProfit > 0 ? 99.99 : 0,
    averageRR: avgRR,
    averageProfit: wins.length > 0 ? Number((grossProfit / wins.length).toFixed(2)) : 0,
    averageLoss: losses.length > 0 ? Number((grossLoss / losses.length).toFixed(2)) : 0,
    maxDrawdown: 0,
    totalPnl: Number(netPnl.toFixed(2)),
  };
}

const tradeCreateSchema = z.object({
  source: z.enum(['ACTUAL', 'MANUAL', 'SIMULATED']).default('MANUAL'),
  symbol: z.literal('XAUUSD').optional().default('XAUUSD'),
  direction: z.enum(['BUY', 'SELL']),
  entryPrice: z.number().positive(),
  stopLoss: z.number().positive(),
  takeProfit: z.number().positive(),
  lotSize: z.number().positive().default(0.1),
  timeframe: z.enum(['H4', 'H1', 'M30', 'M15', 'M5', 'M1']).default('M15'),
  notes: z.string().optional().default(''),
});

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }

    try {
      const url = new URL(request.url);
      const { pathname, searchParams } = url;

      // 1. WebSocket upgrade -> ZodiceEngine Durable Object
      if (pathname === '/ws') {
        const upgrade = (request.headers.get('Upgrade') || '').toLowerCase();
        if (upgrade !== 'websocket') {
          return jsonResponse({ ok: false, error: 'Expected WebSocket upgrade request.' }, 426);
        }
        const stub = getEngineStub(env);
        const wsRes = await stub.fetch(request);
        return withCors(wsRes);
      }

      // 2. Non-API routes -> Static Vite React SPA Assets (if ASSETS binding is attached)
      if (!pathname.startsWith('/api/')) {
        if (env?.ASSETS && typeof env.ASSETS.fetch === 'function') {
          const assetRes = await env.ASSETS.fetch(request);
          return withCors(assetRes);
        }
        return jsonResponse(
          {
            ok: true,
            service: 'ZODICE AI Worker API',
            message:
              'Static ASSETS binding is not configured on this Worker. API endpoints are served under /api/* and WebSocket under /ws.',
          },
          pathname === '/' || pathname === '' ? 200 : 404
        );
      }

      const perfEngine = new PerformanceEngine();
      // ==================== HEALTH & OVERVIEW ====================
      if (pathname === '/api/health') {
        const [ovRes, wsRes] = await Promise.all([
          getEngineStub(env).fetch('https://zodice-engine/internal/overview'),
          getEngineStub(env).fetch('https://zodice-engine/internal/ws/health'),
        ]);
        const ov = (await ovRes.json()) as { tvStatus?: { state?: string; feedStatus?: string } };
        const ws = (await wsRes.json().catch(() => null)) as Record<string, unknown> | null;
        return jsonResponse({
          ok: true,
          product: 'ZODICE TRADING INTELLIGENT (CLOUDFLARE WORKER + D1 + DO)',
          tvState: ov.tvStatus?.state ?? 'CONNECTING',
          feedStatus: ov.tvStatus?.feedStatus ?? 'DISCONNECTED',
          storageDegraded: isD1QuotaCooldownActive(),
          zeroApiKeysRequired: true,
          ws,
          timestamp: Date.now(),
        });
      }

      if (pathname === '/api/system/posture' && request.method === 'GET') {
        return forwardToEngine(env, '/internal/system/posture');
      }

      if (pathname === '/api/system/reset' && request.method === 'POST') {
        return forwardToEngine(env, '/internal/system/reset', { method: 'POST' });
      }

      if (pathname === '/api/system/resume' && request.method === 'POST') {
        return forwardToEngine(env, '/internal/system/resume', { method: 'POST' });
      }

      if (pathname === '/api/db/health' && request.method === 'GET') {
        return forwardToEngine(env, '/internal/db/health');
      }

      if (pathname === '/api/db/repair' && request.method === 'POST') {
        return forwardToEngine(env, '/internal/db/repair', { method: 'POST' });
      }

      if (pathname === '/api/ws/health' && request.method === 'GET') {
        return forwardToEngine(env, '/internal/ws/health');
      }

      if (pathname === '/api/overview') {
        return forwardToEngine(env, '/internal/overview');
      }

      // ==================== TRADINGVIEW FEED & CANDLES ====================
      if (pathname === '/api/tv/status') {
        const ovRes = await getEngineStub(env).fetch('https://zodice-engine/internal/overview');
        const ov = (await ovRes.json()) as { tvStatus: unknown; tick: unknown; symbolSpec: unknown };
        return jsonResponse({
          status: ov.tvStatus,
          tick: ov.tick,
          symbolSpec: ov.symbolSpec,
          intervals: {
            H4: { tvResolution: '240', seconds: 14400 },
            H1: { tvResolution: '60', seconds: 3600 },
            M30: { tvResolution: '30', seconds: 1800 },
            M15: { tvResolution: '15', seconds: 900 },
            M5: { tvResolution: '5', seconds: 300 },
          },
        });
      }

      if (pathname === '/api/tv/intervals') {
        const ovRes = await getEngineStub(env).fetch('https://zodice-engine/internal/overview');
        const ov = (await ovRes.json()) as { tvStatus?: { timeframeFreshness?: Record<string, string> } };
        return jsonResponse({
          xauusd: { H4: '240', H1: '60', M30: '30', M15: '15', M5: '5' },
          xauFreshness: {
            H4: ov.tvStatus?.timeframeFreshness?.H4 ?? 'UNAVAILABLE',
            H1: ov.tvStatus?.timeframeFreshness?.H1 ?? 'UNAVAILABLE',
            M30: ov.tvStatus?.timeframeFreshness?.M30 ?? 'UNAVAILABLE',
            M15: ov.tvStatus?.timeframeFreshness?.M15 ?? 'UNAVAILABLE',
            M5: ov.tvStatus?.timeframeFreshness?.M5 ?? 'UNAVAILABLE',
          },
        });
      }

      if (pathname === '/api/tv/candles') {
        const tf = (searchParams.get('tf') || 'M15').toUpperCase();
        if (!['H4', 'H1', 'M30', 'M15', 'M5', 'D1', 'M1'].includes(tf)) {
          return jsonResponse({ error: 'Invalid timeframe. Supported: H4, H1, M30, M15, M5' }, 400);
        }
        return forwardToEngine(env, `/internal/candles?tf=${tf}`);
      }

      if ((pathname === '/api/tv/ingest' || pathname === '/api/tv/webhook') && request.method === 'POST') {
        const body = await request.text();
        return forwardToEngine(env, '/internal/ingest', { method: 'POST', body });
      }

      if (pathname === '/api/tv/replay' && request.method === 'POST') {
        return forwardToEngine(env, '/internal/replay', { method: 'POST' });
      }

      // ==================== SIGNALS & ANALYSIS ====================
      if (pathname === '/api/signals' && request.method === 'GET') {
        const limit = Number(searchParams.get('limit') || 50);
        const includeWait = searchParams.get('includeWait') === 'true';
        const [signals, ovRes, waitRes] = await Promise.all([
          getD1(env).getSignals(limit, 'XAUUSD', !includeWait),
          getEngineStub(env).fetch('https://zodice-engine/internal/overview'),
          getEngineStub(env).fetch('https://zodice-engine/internal/filtered-wait-count'),
        ]);
        const ov = (await ovRes.json()) as { zodiceSummary: unknown; signalPerformance: unknown };
        const waitJson = (await waitRes.json().catch(() => ({ filteredWaitCount: 0 }))) as { filteredWaitCount?: number };
        return jsonResponse({
          signals: dedupeSignalsForDisplay(signals, SIGNAL_DEDUP_WINDOW_MS),
          filteredWaitCount: waitJson.filteredWaitCount ?? 0,
          zodiceSummary: ov.zodiceSummary,
          signalPerformance: ov.signalPerformance,
        });
      }

      if (pathname === '/api/signals/analyze' && request.method === 'POST') {
        return forwardToEngine(env, '/internal/analyze', { method: 'POST' });
      }

      if (pathname === '/api/signals/clear' && request.method === 'POST') {
        return forwardToEngine(env, '/internal/signals/clear', { method: 'POST' });
      }

      if (pathname === '/api/signals/webhook/status' && request.method === 'GET') {
        return forwardToEngine(env, '/internal/signals/webhook/status');
      }

      if (pathname === '/api/signals/webhook' && request.method === 'POST') {
        const body = await request.text();
        const sig = request.headers.get('x-zodice-signature') || '';
        return forwardToEngine(env, '/internal/signals/webhook', {
          method: 'POST',
          headers: sig ? { 'x-zodice-signature': sig } : undefined,
          body,
        });
      }

      if (pathname === '/api/signals/institutional-json' && request.method === 'GET') {
        return forwardToEngine(env, '/internal/institutional-json');
      }

      if (pathname === '/api/ai/institutional/status' && request.method === 'GET') {
        return forwardToEngine(env, '/internal/ai/institutional/status');
      }

      if (pathname === '/api/ai/institutional/analyze' && request.method === 'POST') {
        return forwardToEngine(env, '/internal/ai/institutional/analyze', { method: 'POST' });
      }

      if (pathname === '/api/ai/institutional/webhook' && request.method === 'POST') {
        const body = await request.text();
        const sig = request.headers.get('x-zodice-signature') || '';
        return forwardToEngine(env, '/internal/ai/institutional/webhook', {
          method: 'POST',
          headers: sig ? { 'x-zodice-signature': sig } : undefined,
          body,
        });
      }

      if (pathname === '/api/ai/chat' && request.method === 'POST') {
        const body = (await request.json()) as { question?: string };
        const question = String(body.question || '').trim();
        if (!question) {
          return jsonResponse({ error: 'Question is required' }, 400);
        }
        const [ovRes, prefs] = await Promise.all([
          getEngineStub(env).fetch('https://zodice-engine/internal/overview'),
          getD1(env).getPreferences(),
        ]);
        const ov = (await ovRes.json()) as {
          tick: unknown;
          tvStatus: unknown;
          analysis: unknown;
          indicators: unknown;
          latestSignal: unknown;
          zodiceSummary: unknown;
          macro: unknown;
          newsRisk?: 'LOW' | 'MEDIUM' | 'HIGH' | 'EXTREME' | 'UNKNOWN';
          upcomingEvents?: EconomicEvent[];
        };
        const chatService = new ZodiceChatService();
        const result = await chatService.answerQuestion(
          question,
          {
            tick: ov.tick as never,
            tvStatus: ov.tvStatus as never,
            analyses: ov.analysis as never,
            indicators: ov.indicators as never,
            latestSignal: ov.latestSignal as never,
            zodiceSummary: ov.zodiceSummary as never,
            macro: ov.macro as never,
            events: ov.upcomingEvents ?? [],
            newsRisk: ov.newsRisk === 'UNKNOWN' || !ov.newsRisk ? 'LOW' : ov.newsRisk,
          },
          prefs
        );
        return jsonResponse(result);
      }

      if (pathname === '/api/ai/screenshot' && request.method === 'POST') {
        const body = (await request.json()) as { imageBase64?: string; fileName?: string };
        if (!body.imageBase64) {
          return jsonResponse({ error: 'imageBase64 is required' }, 400);
        }
        const chatService = new ZodiceChatService();
        return jsonResponse(chatService.analyzeScreenshot(body.imageBase64, body.fileName));
      }

      if (pathname === '/api/scanner') {
        return forwardToEngine(env, '/internal/scanner');
      }

      // ==================== PROVIDERS & V3 INTELLIGENCE ====================
      if (pathname === '/api/providers' && request.method === 'GET') {
        return forwardToEngine(env, '/internal/providers');
      }
      if (pathname === '/api/providers/fmp-quota' && request.method === 'GET') {
        return forwardToEngine(env, '/internal/providers/fmp-quota');
      }
      if (pathname === '/api/providers/refresh' && request.method === 'POST') {
        return forwardToEngine(env, '/internal/v3?force=1');
      }
      if (pathname === '/api/providers/configure' && request.method === 'POST') {
        const body = await request.text();
        return forwardToEngine(env, '/internal/providers/configure', { method: 'POST', body });
      }
      if (pathname === '/api/providers/test' && request.method === 'POST') {
        const body = await request.text();
        return forwardToEngine(env, '/internal/providers/test', { method: 'POST', body });
      }
      if (pathname === '/api/v3/intelligence') {
        return forwardToEngine(env, '/internal/v3');
      }

      // ==================== LEARNING & REPORTS ====================
      if (pathname === '/api/learning') {
        const rows = await getD1(env).getLearningOutcomes(200);
        const rightCount = rows.filter((r) => r.outcome === 'WIN').length;
        const wrongCount = rows.filter((r) => r.outcome === 'LOSS').length;
        const buyRows = rows.filter((r) => r.direction === 'BUY');
        const sellRows = rows.filter((r) => r.direction === 'SELL');
        const buyRight = buyRows.filter((r) => r.outcome === 'WIN').length;
        const sellRight = sellRows.filter((r) => r.outcome === 'WIN').length;
        return jsonResponse({
          totalRecorded: rows.length,
          rightCount,
          wrongCount,
          winRate: rows.length > 0 ? Number(((rightCount / rows.length) * 100).toFixed(1)) : 0,
          buyRight,
          buyWrong: buyRows.length - buyRight,
          buyWinRate: buyRows.length > 0 ? Number(((buyRight / buyRows.length) * 100).toFixed(1)) : 0,
          sellRight,
          sellWrong: sellRows.length - sellRight,
          sellWinRate: sellRows.length > 0 ? Number(((sellRight / sellRows.length) * 100).toFixed(1)) : 0,
          adaptiveMinConfidence: 65,
          activeLesson: rows[0]?.notes || 'Monitoring XAUUSD SMC performance outcomes.',
        });
      }

      if (pathname.startsWith('/api/signals/') && pathname.endsWith('/outcome') && request.method === 'POST') {
        const signalId = pathname.split('/')[3];
        const body = (await request.json()) as {
          outcome: 'WIN' | 'LOSS';
          direction: 'BUY' | 'SELL';
          confidenceScore?: number;
          rrRealized?: number;
          notes?: string;
        };
        if (body.outcome !== 'WIN' && body.outcome !== 'LOSS') {
          return jsonResponse({ error: 'outcome must be WIN or LOSS' }, 400);
        }
        await getD1(env).recordLearningOutcome({
          id: `learn_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          signalId,
          direction: body.direction || 'BUY',
          outcome: body.outcome,
          session: 'ACTIVE',
          confidenceScore: body.confidenceScore ?? 75,
          rrRealized: body.rrRealized ?? (body.outcome === 'WIN' ? 2.0 : -1.0),
          notes: body.notes ?? '',
          recordedAt: Date.now(),
        });
        return jsonResponse({ ok: true });
      }

      if (pathname === '/api/reports/daily') {
        const d1 = getD1(env);
        const prefs = await d1.getPreferences();
        const signals = await d1.getSignals(200, 'XAUUSD');
        const date = searchParams.get('date') || undefined;
        const tz = (searchParams.get('tz') as 'UTC' | 'GMT+7' | null) || prefs.timezone;
        const direction = (searchParams.get('direction') as 'ALL' | 'BUY' | 'SELL' | null) || 'ALL';
        return jsonResponse(
          perfEngine.computeDailyReport(signals, { date, timezone: tz, symbol: 'XAUUSD', direction })
        );
      }

      if (pathname === '/api/reports/weekly') {
        const d1 = getD1(env);
        const prefs = await d1.getPreferences();
        const signals = await d1.getSignals(200, 'XAUUSD');
        const tz = (searchParams.get('tz') as 'UTC' | 'GMT+7' | null) || prefs.timezone;
        const direction = (searchParams.get('direction') as 'ALL' | 'BUY' | 'SELL' | null) || 'ALL';
        const outcome = (searchParams.get('outcome') as 'ALL' | 'WIN' | 'LOSS' | 'BREAKEVEN' | null) || 'ALL';
        return jsonResponse(
          perfEngine.computeSevenDayReport(signals, {
            timezone: tz,
            symbol: 'XAUUSD',
            direction,
            outcome,
          })
        );
      }

      if (pathname === '/api/review') {
        const signals = await getD1(env).getSignals(200, 'XAUUSD');
        return jsonResponse(perfEngine.computeTradeReview(signals));
      }

      if (pathname === '/api/performance/timeframes') {
        const signals = await getD1(env).getSignals(200, 'XAUUSD');
        return jsonResponse(perfEngine.computeTimeframePerformance(signals, 'XAUUSD'));
      }

      if (pathname === '/api/strategies') {
        return forwardToEngine(env, '/internal/strategies');
      }

      if (pathname === '/api/backtest' && request.method === 'POST') {
        const body = await request.text();
        return forwardToEngine(env, '/internal/backtest', { method: 'POST', body });
      }

      // ==================== NEWS, MACRO & SESSIONS ====================
      if (pathname === '/api/news' && request.method === 'GET') {
        return forwardToEngine(env, '/internal/news');
      }

      if (pathname === '/api/news/signals' && request.method === 'GET') {
        return forwardToEngine(env, '/internal/news/signals');
      }

      if (pathname === '/api/news/refresh' && request.method === 'POST') {
        return forwardToEngine(env, '/internal/news/refresh', { method: 'POST' });
      }

      if (pathname === '/api/news/manual' && request.method === 'POST') {
        const body = (await request.json()) as Partial<EconomicEvent>;
        const now = Date.now();
        const ev: EconomicEvent = {
          id: `manual_${now}`,
          title: String(body.title || 'USD High-Impact Event'),
          currency: 'USD',
          date: String(body.date || new Date(now).toISOString().slice(0, 10)),
          timeUtc: String(body.timeUtc || '13:30'),
          timestamp: now,
          impact: (body.impact as EconomicEvent['impact']) || 'HIGH',
          previous: body.previous ?? null,
          forecast: body.forecast ?? null,
          actual: body.actual ?? null,
          releaseStatus: 'UPCOMING',
          surprise: 'UNKNOWN',
          lifecycle: 'WATCHING',
          usdInterpretation: 'Manual USD event',
          goldInterpretation: 'Monitor XAUUSD volatility',
          preReleaseAnalysis: 'Manual event blackout window',
          postReleaseAnalysis: '',
          sourceUrl: 'manual',
          retrievedAt: now,
          isManualEntry: true,
        };
        await getD1(env).saveEconomicEvents([ev]);
        return jsonResponse({ ok: true, event: ev });
      }

      if (pathname === '/api/macro') {
        const ovRes = await getEngineStub(env).fetch('https://zodice-engine/internal/overview');
        const ov = (await ovRes.json()) as { macro: unknown };
        return jsonResponse(ov.macro);
      }

      if (pathname === '/api/sessions') {
        const ovRes = await getEngineStub(env).fetch('https://zodice-engine/internal/overview');
        const ov = (await ovRes.json()) as { sessions: unknown };
        return jsonResponse(ov.sessions);
      }

      // ==================== TRADES JOURNAL ====================
      if (pathname === '/api/trades' && request.method === 'GET') {
        const source = searchParams.get('source') as TradeSource | null;
        const symbol = searchParams.get('symbol')?.toUpperCase() === 'XAUUSD' ? 'XAUUSD' : undefined;
        const allTrades = await getD1(env).getTrades(source ?? undefined, symbol as MarketSymbol | undefined);
        return jsonResponse({
          trades: allTrades,
          stats: {
            actual: computeTradeStats(allTrades.filter((t) => t.source === 'ACTUAL'), 'ACTUAL'),
            manual: computeTradeStats(allTrades.filter((t) => t.source === 'MANUAL'), 'MANUAL'),
            simulated: computeTradeStats(allTrades.filter((t) => t.source === 'SIMULATED'), 'SIMULATED'),
            combinedReal: computeTradeStats(allTrades.filter((t) => t.source !== 'SIMULATED'), 'ALL_EXCLUDING_SIMULATED'),
          },
        });
      }

      if (pathname === '/api/trades' && request.method === 'POST') {
        const parsed = tradeCreateSchema.safeParse(await request.json());
        if (!parsed.success) {
          return jsonResponse({ error: parsed.error.message }, 400);
        }
        const b = parsed.data;
        const trade: TradeRecord = {
          id: `tr_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          source: b.source,
          symbol: 'XAUUSD',
          direction: b.direction,
          entryPrice: b.entryPrice,
          exitPrice: null,
          stopLoss: b.stopLoss,
          takeProfit: b.takeProfit,
          lotSize: b.lotSize,
          pnl: null,
          riskReward: Number(
            (Math.abs(b.takeProfit - b.entryPrice) / Math.max(0.01, Math.abs(b.entryPrice - b.stopLoss))).toFixed(2)
          ),
          status: 'OPEN',
          signalId: null,
          timeframe: b.timeframe,
          openedAt: Date.now(),
          closedAt: null,
          notes: b.notes,
        };
        await getD1(env).saveTrade(trade);
        return jsonResponse({ ok: true, trade });
      }

      if (pathname.startsWith('/api/trades/') && pathname.endsWith('/close') && request.method === 'POST') {
        const d1 = getD1(env);
        const tradeId = pathname.split('/')[3];
        const { exitPrice } = (await request.json()) as { exitPrice: number };
        const list = await d1.getTrades(undefined, 'XAUUSD');
        const target = list.find((t) => t.id === tradeId);
        if (!target) return jsonResponse({ error: 'Trade not found' }, 404);
        const diff = target.direction === 'BUY' ? exitPrice - target.entryPrice : target.entryPrice - exitPrice;
        const pnl = Number((diff * target.lotSize * 100).toFixed(2));
        const closed: TradeRecord = {
          ...target,
          exitPrice,
          pnl,
          status: 'CLOSED',
          closedAt: Date.now(),
        };
        await d1.saveTrade(closed);
        return jsonResponse({ ok: true, trade: closed });
      }

      // ==================== ALERTS, RESEARCH, SETTINGS ====================
      if (pathname === '/api/alerts' && request.method === 'GET') {
        return forwardToEngine(env, '/internal/alerts');
      }
      if (pathname === '/api/alerts/read-all' && request.method === 'POST') {
        return forwardToEngine(env, '/internal/alerts/read-all', { method: 'POST' });
      }
      if (pathname === '/api/alerts/test' && request.method === 'POST') {
        const body = await request.text();
        return forwardToEngine(env, '/internal/alerts/test', {
          method: 'POST',
          body: body || '{}',
        });
      }
      if (pathname === '/api/alerts/telegram/status' && request.method === 'GET') {
        return forwardToEngine(env, '/internal/alerts/telegram/status');
      }
      if (pathname === '/api/alerts/telegram/test' && request.method === 'POST') {
        return forwardToEngine(env, '/internal/alerts/telegram/test', { method: 'POST' });
      }
      if (pathname === '/api/alerts/webhook/status' && request.method === 'GET') {
        return forwardToEngine(env, '/internal/alerts/webhook/status');
      }
      if (pathname === '/api/alerts/webhook' && request.method === 'POST') {
        const body = await request.text();
        const sig = request.headers.get('x-zodice-signature') || '';
        return forwardToEngine(env, '/internal/alerts/webhook', {
          method: 'POST',
          headers: sig ? { 'x-zodice-signature': sig } : undefined,
          body: body || '{}',
        });
      }

      if (pathname === '/api/research' && request.method === 'GET') {
        return jsonResponse({ items: await getD1(env).getResearchItems(100) });
      }
      if (pathname === '/api/research' && request.method === 'POST') {
        const body = (await request.json()) as Record<string, unknown>;
        const now = Date.now();
        const item = {
          id: `res_${now}_${Math.random().toString(36).slice(2, 6)}`,
          category: (String(body.category || 'GOLD_MARKET') as 'GOLD_MARKET'),
          title: String(body.title || 'Research Note'),
          verifiedFact: String(body.verifiedFact || ''),
          analyticalInterpretation: String(body.analyticalInterpretation || ''),
          source: String(body.source || 'User Research'),
          sourceUrl: body.sourceUrl ? String(body.sourceUrl) : undefined,
          retrievedAt: now,
        };
        await getD1(env).saveResearchItem(item);
        return jsonResponse({ ok: true, item });
      }

      if (pathname === '/api/settings' && request.method === 'GET') {
        const d1 = getD1(env);
        const [enginePrefRes, logs] = await Promise.all([
          getEngineStub(env)
            .fetch('https://zodice-engine/internal/settings')
            .then((r) => (r.ok ? (r.json() as Promise<{ preferences?: UserPreferences }>) : null))
            .catch(() => null),
          d1.getLogs(50),
        ]);
        const rawPrefs = enginePrefRes?.preferences ?? (await d1.getPreferences()) ?? WORKER_DEFAULT_PREFERENCES;
        const preferences: UserPreferences = {
          ...rawPrefs,
          telegramBotToken: rawPrefs.telegramBotToken ? '••••••••' : '',
        };
        return jsonResponse({
          preferences,
          logs,
          storageDegraded: isD1QuotaCooldownActive(),
        });
      }
      if (pathname === '/api/settings' && request.method === 'PUT') {
        const d1 = getD1(env);
        const body = (await request.json()) as Partial<UserPreferences>;
        const enginePrefRes = await getEngineStub(env)
          .fetch('https://zodice-engine/internal/settings')
          .then((r) => (r.ok ? (r.json() as Promise<{ preferences?: UserPreferences }>) : null))
          .catch(() => null);
        const current = enginePrefRes?.preferences ?? (await d1.getPreferences());
        const incomingToken = typeof body.telegramBotToken === 'string' ? body.telegramBotToken.trim() : '';
        const nextToken =
          !incomingToken || incomingToken === '••••••••'
            ? current.telegramBotToken
            : incomingToken;
        const incomingSymbol =
          typeof body.tradingViewXauSymbol === 'string' && body.tradingViewXauSymbol.trim()
            ? normalizeTvSymbol(body.tradingViewXauSymbol)
            : normalizeTvSymbol(current.tradingViewXauSymbol);
        const incomingTvTz =
          typeof body.tradingViewTimezone === 'string' && isValidIanaTimezone(body.tradingViewTimezone)
            ? body.tradingViewTimezone.trim()
            : undefined;
        const incomingLegacyTz =
          body.timezone === 'UTC' || body.timezone === 'GMT+7' ? body.timezone : undefined;
        const nextTvTz = incomingTvTz
          ? incomingTvTz
          : incomingLegacyTz && incomingLegacyTz !== current.timezone
            ? incomingLegacyTz === 'UTC'
              ? 'Etc/UTC'
              : 'Asia/Bangkok'
            : resolveTvTimezone(current);
        const nextLegacyTz = incomingTvTz
          ? legacyTimezoneFromIana(incomingTvTz, current.timezone)
          : incomingLegacyTz || current.timezone;
        const updated: UserPreferences = {
          ...current,
          ...body,
          tradingViewXauSymbol: incomingSymbol,
          tradingViewTimezone: nextTvTz,
          timezone: nextLegacyTz,
          telegramBotToken: nextToken,
          galaxy: {
            ...WORKER_DEFAULT_PREFERENCES.galaxy!,
            ...(current.galaxy ?? {}),
            ...(body.galaxy ?? {}),
          },
          indicators: {
            ...current.indicators,
            ...(body.indicators ?? {}),
          },
          language: body.language === 'km' ? 'km' : body.language === 'en' ? 'en' : current.language ?? 'en',
        };
        const res = await forwardToEngine(env, '/internal/settings', {
          method: 'PUT',
          body: JSON.stringify(updated),
        });
        const data = (await res.json()) as { ok?: boolean; preferences?: UserPreferences };
        if (data?.preferences) {
          data.preferences = {
            ...data.preferences,
            telegramBotToken: data.preferences.telegramBotToken ? '••••••••' : '',
          };
        }
        return jsonResponse(data, res.status);
      }

      if (pathname === '/api/risk/acknowledge' && request.method === 'POST') {
        const d1 = getD1(env);
        const enginePrefRes = await getEngineStub(env)
          .fetch('https://zodice-engine/internal/settings')
          .then((r) => (r.ok ? (r.json() as Promise<{ preferences?: UserPreferences }>) : null))
          .catch(() => null);
        const current = enginePrefRes?.preferences ?? (await d1.getPreferences());
        const ackAt = Date.now();
        const updated: UserPreferences = { ...current, riskReviewAcknowledgedAt: ackAt };
        await forwardToEngine(env, '/internal/settings', {
          method: 'PUT',
          body: JSON.stringify(updated),
        });
        return jsonResponse({ ok: true, riskReviewAcknowledgedAt: ackAt, preferences: updated });
      }

      if (pathname === '/api/backup' && request.method === 'POST') {
        const d1 = getD1(env);
        const [preferences, signals, trades, alerts, research] = await Promise.all([
          d1.getPreferences(),
          d1.getSignals(200, 'XAUUSD'),
          d1.getTrades(undefined, 'XAUUSD'),
          d1.getAlerts(100),
          d1.getResearchItems(100),
        ]);
        const stamp = new Date().toISOString().replace(/[:.]/g, '-');
        return jsonResponse({
          ok: true,
          filePath: `cloudflare-d1-snapshot-${stamp}.json`,
          counts: {
            signals: signals.length,
            trades: trades.length,
            alerts: alerts.length,
            research: research.length,
          },
          snapshot: { preferences, signals, trades, alerts, research },
        });
      }

      if (pathname === '/api/restore' && request.method === 'POST') {
        return jsonResponse(
          {
            ok: false,
            error: 'Direct file-path restore is only available on local Node.js deployments; Cloudflare uses D1 backups.',
          },
          400
        );
      }

      return jsonResponse({ error: `Route not found: ${pathname}` }, 404);
    } catch (err) {
      if (err instanceof MissingBindingError) {
        return jsonResponse(
          {
            ok: false,
            error: err.message,
            missingBinding: err.bindingName,
          },
          503
        );
      }
      if (isD1QuotaError(err)) {
        return jsonResponse({
          ok: false,
          storageDegraded: true,
          error: 'D1 free tier daily row limit reached; serving temporary fallback until midnight UTC.',
        });
      }
      return jsonResponse(
        { error: err instanceof Error ? err.message : 'Internal Worker Error' },
        500
      );
    }
  },
};
