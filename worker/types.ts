import type { D1Database, DurableObjectNamespace, Fetcher } from '@cloudflare/workers-types';

export interface Env {
  ASSETS: Fetcher;
  DB: D1Database;
  ENGINE: DurableObjectNamespace;
  // Optional Cloudflare Worker Secrets
  TWELVEDATA_API_KEY?: string;
  GOLD_API_KEY?: string;
  FINNHUB_API_KEY?: string;
  FRED_API_KEY?: string;
  AI_REASONING_API_KEY?: string;
  TELEGRAM_BOT_TOKEN?: string;
  TELEGRAM_CHAT_ID?: string;
}
