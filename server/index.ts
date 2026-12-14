import http from 'node:http';
import { WebSocketServer, WebSocket } from 'ws';
import { AppDatabase } from './db/database.js';
import { PlatformOrchestrator } from './services/orchestrator.js';
import { createApp } from './app.js';

const PORT = Number(process.env.PORT || 3001);
const HOST = process.env.HOST || '0.0.0.0';

const db = new AppDatabase(process.env.DB_PATH || './data/ai_smart_xauusd.db');
const orchestrator = new PlatformOrchestrator(db);
const app = createApp(orchestrator);

const server = http.createServer(app);
const wss = new WebSocketServer({ server, path: '/ws' });

function broadcast(type: string, payload: unknown): void {
  const msg = JSON.stringify({ type, payload, ts: Date.now() });
  for (const client of wss.clients) {
    if (client.readyState === WebSocket.OPEN) {
      client.send(msg);
    }
  }
}

// On new WS connection — send full candle snapshot for all 4 TFs so the SMC chart is fresh
wss.on('connection', (ws) => {
  ws.send(
    JSON.stringify({
      type: 'overview',
      payload: orchestrator.getOverview(),
      ts: Date.now(),
    })
  );
  ws.send(
    JSON.stringify({
      type: 'btc_overview',
      payload: orchestrator.getBtcOverview(),
      ts: Date.now(),
    })
  );
  // Also push current candles so the SMC chart doesn't wait for the next candle update (4-TF: 1H, 15M, 5M, 1M)
  for (const tf of ['H1', 'M15', 'M5', 'M1'] as const) {
    const candles = orchestrator.xauFeed.getCandles(tf);
    if (candles.length > 0) {
      ws.send(JSON.stringify({ type: 'candles', payload: { timeframe: tf, candles }, ts: Date.now() }));
    }
  }
});

orchestrator.on('tick', (tick) => broadcast('tick', tick));
orchestrator.on('tv_status', (status) => broadcast('tv_status', status));
orchestrator.on('signal_update', (signal) => broadcast('signal_update', signal));
orchestrator.on('alert', (alert) => broadcast('alert', alert));
orchestrator.on('overview', (overview) => broadcast('overview', overview));
// Broadcast live candle updates so the ZODICE SMC chart stays in sync with TradingView
orchestrator.on('candles', (data) => broadcast('candles', data));
orchestrator.on('btc_tick', (tick) => broadcast('btc_tick', tick));
orchestrator.on('btc_status', (status) => broadcast('btc_status', status));
orchestrator.on('btc_signal_update', (signal) => broadcast('btc_signal_update', signal));
orchestrator.on('btc_overview', (overview) => broadcast('btc_overview', overview));
orchestrator.on('btc_candles', (data) => broadcast('btc_candles', data));

orchestrator.start();

server.listen(PORT, HOST, () => {
  console.log(`AI_SMART_XAUUSD Server listening on http://${HOST}:${PORT}`);
  console.log(`Zero mandatory AI API keys — Local Intelligence Engine active.`);
});

process.on('SIGINT', () => {
  orchestrator.stop();
  db.close();
  server.close(() => process.exit(0));
});
