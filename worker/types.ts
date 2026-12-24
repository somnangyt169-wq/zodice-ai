import type { D1Database, DurableObjectNamespace, Fetcher } from '@cloudflare/workers-types';

export interface Env {
  ASSETS: Fetcher;
  DB: D1Database;
  ENGINE: DurableObjectNamespace;
  // Optional Cloudflare Worker Secrets
  TWELVEDATA_API_KEY?: string;
  FINANCIAL_MODELING_PREP_API_KEY?: string;
  /** @deprecated Replaced by FINANCIAL_MODELING_PREP_API_KEY */
  GOLD_API_KEY?: string;
  FINNHUB_API_KEY?: string;
  FRED_API_KEY?: string;
  AI_REASONING_API_KEY?: string;
  AI_WEBHOOK_URL?: string;
  AI_WEBHOOK_SECRET?: string;
  OPENAI_API_KEY?: string;
  OPENAI_MODEL?: string;
  ANTHROPIC_API_KEY?: string;
  ANTHROPIC_MODEL?: string;
  TELEGRAM_BOT_TOKEN?: string;
  TELEGRAM_CHAT_ID?: string;
  CLOUDFLARE_SIGNAL_WEBHOOK_URL?: string;
  CLOUDFLARE_WEBHOOK_SECRET?: string;
  ALERT_WEBHOOK_URL?: string;
  BYPASS_VALIDATION_GATING?: string;
}
