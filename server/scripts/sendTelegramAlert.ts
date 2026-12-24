/**
 * Standalone Telegram Trading Alert Integration Script
 *
 * Reads credentials strictly from environment variables (never hardcoded):
 *   TELEGRAM_BOT_TOKEN=<your-bot-token>
 *   TELEGRAM_CHAT_ID=<your-chat-id>
 *
 * Usage:
 *   npx tsx server/scripts/sendTelegramAlert.ts --test
 *   npx tsx server/scripts/sendTelegramAlert.ts --latest
 *   npx tsx server/scripts/sendTelegramAlert.ts --file ./path/to/signal.json
 *   npx tsx server/scripts/sendTelegramAlert.ts --signal-json '{"id":"sig_1","symbol":"XAUUSD",...}'
 */
import fs from 'node:fs';
import path from 'node:path';
import type { SignalRecord } from '../../shared/types.js';
import {
  TelegramSignalDispatcher,
  isValidTelegramBotToken,
  isValidTelegramChatId,
  sendTelegramMessage,
} from '../services/telegramService.js';

if (fs.existsSync('.env') && typeof process.loadEnvFile === 'function') {
  try {
    process.loadEnvFile('.env');
  } catch {
    // Ignore malformed .env
  }
}

function getArgValue(args: string[], flag: string): string | undefined {
  const idx = args.indexOf(flag);
  if (idx >= 0 && idx + 1 < args.length) return args[idx + 1];
  return undefined;
}

function isLocalApiUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    return (
      (parsed.protocol === 'http:' || parsed.protocol === 'https:') &&
      (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1')
    );
  } catch {
    return false;
  }
}

async function loadSignalFromArgs(args: string[]): Promise<SignalRecord | null> {
  const jsonArg = getArgValue(args, '--signal-json');
  if (jsonArg) {
    return JSON.parse(jsonArg) as SignalRecord;
  }

  const fileArg = getArgValue(args, '--file');
  if (fileArg) {
    const resolved = path.resolve(fileArg);
    const content = fs.readFileSync(resolved, 'utf8');
    return JSON.parse(content) as SignalRecord;
  }

  if (args.includes('--latest')) {
    const apiBase = (process.env.LOCAL_API_URL || 'http://127.0.0.1:3000').replace(/\/+$/, '');
    if (!isLocalApiUrl(apiBase)) {
      throw new Error('LOCAL_API_URL must point to localhost or 127.0.0.1.');
    }
    const res = await fetch(`${apiBase}/api/signals?limit=1`);
    if (!res.ok) {
      throw new Error(`Failed to fetch latest signal from local API (HTTP ${res.status})`);
    }
    const payload = (await res.json()) as { signals?: SignalRecord[] };
    const latest = payload.signals?.[0];
    if (!latest) {
      throw new Error('No actionable signals available from local API yet.');
    }
    return latest;
  }

  return null;
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const botToken = (process.env.TELEGRAM_BOT_TOKEN || '').trim();
  const chatId = (process.env.TELEGRAM_CHAT_ID || '').trim();

  if (!botToken || !chatId) {
    console.error('Missing TELEGRAM_BOT_TOKEN or TELEGRAM_CHAT_ID in environment.');
    process.exit(1);
  }
  if (!isValidTelegramBotToken(botToken)) {
    console.error('Invalid TELEGRAM_BOT_TOKEN format.');
    process.exit(1);
  }
  if (!isValidTelegramChatId(chatId)) {
    console.error('Invalid TELEGRAM_CHAT_ID format.');
    process.exit(1);
  }

  if (args.includes('--test')) {
    const now = Date.now();
    const res = await sendTelegramMessage({
      botToken,
      chatId,
      text:
        `🟢 <b>ZODICE AI — Telegram Alert Connected</b>\n` +
        `<b>Time:</b> ${new Date(now).toISOString().replace('T', ' ').slice(0, 19)} UTC\n\n` +
        `Trading alert integration is active and ready to deliver formatted signals.`,
    });
    if (!res.ok) {
      console.error(`Telegram test send failed: ${res.error || 'Unknown error'}`);
      process.exit(1);
    }
    console.log(`Telegram test alert sent successfully (message_id=${res.messageId ?? 'ok'}).`);
    return;
  }

  const signal = await loadSignalFromArgs(args);
  if (!signal) {
    console.error('Provide one of: --test | --latest | --file <path> | --signal-json <json>');
    process.exit(1);
  }

  const dispatcher = new TelegramSignalDispatcher();
  const res = await dispatcher.sendSignal(signal, { botToken, chatId });
  if (!res.ok) {
    console.error(`Telegram alert send failed: ${res.error || 'Unknown error'}`);
    process.exit(1);
  }
  if (res.skipped) {
    console.log(`Telegram alert skipped (deduplicated): ${res.reason}`);
    return;
  }
  console.log(`Telegram alert sent successfully (message_id=${res.messageId ?? 'ok'}).`);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : 'Unexpected error');
  process.exit(1);
});
