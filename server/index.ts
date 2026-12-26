import fs from 'node:fs';
import http from 'node:http';
import { WebSocketServer, WebSocket } from 'ws';
import { AppDatabase } from './db/database.js';
import { PlatformOrchestrator } from './services/orchestrator.js';
import { createApp } from './app.js';

if (fs.existsSync('.env') && typeof process.loadEnvFile === 'function') {
  try {
    process.loadEnvFile('.env');
  } catch {
    // Ignore malformed .env without blocking startup
  }
}

const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || '0.0.0.0';
const isProd = process.env.NODE_ENV === 'production';

async function bootstrap(): Promise<void> {
  const db = new AppDatabase(process.env.DB_PATH || './data/ai_smart_xauusd.db');
  const orchestrator = new PlatformOrchestrator(db);
  const app = createApp(orchestrator, { serveStatic: isProd });

  const server = http.createServer(app);
  const wss = new WebSocketServer({ server, path: '/ws' });

  wss.on('error', (err) => {
    console.warn('WebSocket server warning:', err.message);
  });

  function safeSend(ws: WebSocket, msg: string): void {
    if (ws.readyState === WebSocket.OPEN) {
      try {
        ws.send(msg);
      } catch {
        // Ignore send errors on closing sockets
      }
    }
  }

  function broadcast(type: string, payload: unknown): void {
    if (wss.clients.size === 0) return;
    const msg = JSON.stringify({ type, payload, ts: Date.now() });
    for (const client of wss.clients) {
      safeSend(client, msg);
    }
  }

  const aliveClients = new Map<WebSocket, boolean>();
  const heartbeatInterval = setInterval(() => {
    for (const client of wss.clients) {
      if (aliveClients.get(client) === false) {
        aliveClients.delete(client);
        try {
          client.terminate();
        } catch {
          // Ignore terminate errors on already-closing sockets
        }
        continue;
      }
      aliveClients.set(client, false);
      try {
        if (client.readyState === WebSocket.OPEN) {
          client.ping();
        }
      } catch {
        // Ignore ping errors; close handler will clean up
      }
    }
  }, 25_000);

  wss.on('close', () => {
    clearInterval(heartbeatInterval);
    aliveClients.clear();
  });

  // On new WS connection — send full overview, alerts & candle snapshot immediately
  wss.on('connection', (ws) => {
    aliveClients.set(ws, true);
    ws.on('pong', () => {
      aliveClients.set(ws, true);
    });
    ws.on('close', () => {
      aliveClients.delete(ws);
    });
    ws.on('error', () => {
      aliveClients.delete(ws);
    });
    safeSend(
      ws,
      JSON.stringify({
        type: 'overview',
        payload: orchestrator.getOverview(),
        ts: Date.now(),
      })
    );
    safeSend(
      ws,
      JSON.stringify({
        type: 'alerts',
        payload: orchestrator.ensureSignalAlertsSynced(100),
        ts: Date.now(),
      })
    );
    // Also push current candles so the SMC chart doesn't wait for the next candle update (5-TF: 4H, 1H, 30M, 15M, 5M)
    for (const tf of ['H4', 'H1', 'M30', 'M15', 'M5'] as const) {
      const candles = orchestrator.xauFeed.getCandles(tf);
      if (candles.length > 0) {
        safeSend(ws, JSON.stringify({ type: 'candles', payload: { timeframe: tf, candles }, ts: Date.now() }));
      }
    }

    ws.on('message', (raw) => {
      aliveClients.set(ws, true);
      try {
        const msg = JSON.parse(raw.toString()) as { type?: string };
        if (msg.type === 'ping') {
          safeSend(ws, JSON.stringify({ type: 'pong', ts: Date.now() }));
        } else if (msg.type === 'sync') {
          safeSend(
            ws,
            JSON.stringify({
              type: 'overview',
              payload: orchestrator.getOverview(),
              ts: Date.now(),
            })
          );
          safeSend(
            ws,
            JSON.stringify({
              type: 'alerts',
              payload: orchestrator.db.getAlerts(100),
              ts: Date.now(),
            })
          );
        }
      } catch {
        // Ignore malformed client frames
      }
    });
  });

  let lastOverviewBroadcast = 0;
  let pendingOverview: unknown = null;
  let overviewTimer: NodeJS.Timeout | null = null;
  const OVERVIEW_MIN_INTERVAL_MS = 1500;

  const scheduleOverviewBroadcast = (overview: unknown) => {
    const now = Date.now();
    const elapsed = now - lastOverviewBroadcast;
    if (elapsed >= OVERVIEW_MIN_INTERVAL_MS) {
      lastOverviewBroadcast = now;
      pendingOverview = null;
      broadcast('overview', overview);
      return;
    }
    pendingOverview = overview;
    if (!overviewTimer) {
      overviewTimer = setTimeout(() => {
        overviewTimer = null;
        if (pendingOverview !== null) {
          const next = pendingOverview;
          pendingOverview = null;
          lastOverviewBroadcast = Date.now();
          broadcast('overview', next);
        }
      }, OVERVIEW_MIN_INTERVAL_MS - elapsed);
    }
  };

  orchestrator.on('tick', (tick) => broadcast('tick', tick));
  orchestrator.on('tv_status', (status) => broadcast('tv_status', status));
  orchestrator.on('signal_update', (signal) => broadcast('signal_update', signal));
  orchestrator.on('alert', (alert) => broadcast('alert', alert));
  orchestrator.on('overview', scheduleOverviewBroadcast);
  // Broadcast live candle updates so the ZODICE VIEW chart stays in sync with TradingView
  orchestrator.on('candles', (data) => broadcast('candles', data));

  let viteServer: { close: () => Promise<void> } | null = null;
  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: false,
        ws: false,
        allowedHosts: true,
      },
      appType: 'spa',
    });
    viteServer = vite;
    app.use(vite.middlewares);
  }

  orchestrator.start();

  server.listen(PORT, HOST, () => {
    console.log(`AI_SMART_XAUUSD Server listening on http://${HOST}:${PORT}`);
    console.log(`Zero mandatory AI API keys — Local Intelligence Engine active.`);
  });

  const shutdown = () => {
    clearInterval(heartbeatInterval);
    if (overviewTimer) {
      clearTimeout(overviewTimer);
      overviewTimer = null;
    }
    orchestrator.stop();
    try {
      wss.close();
    } catch {
      // ignore wss close error
    }
    void viteServer?.close();
    db.close();
    server.close(() => process.exit(0));
  };

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

bootstrap().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
