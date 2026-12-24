import type { AlertRecord, SignalRecord, UserPreferences } from '../../shared/types.js';
import {
  SIGNAL_DEDUP_WINDOW_MS,
  SignalDeduplicator,
  extractSignalTimestamp,
} from '../../shared/signalDeduplication.js';

const TELEGRAM_API_BASE = 'https://api.telegram.org';
const TELEGRAM_MAX_MESSAGE_LENGTH = 4096;
const TELEGRAM_TOKEN_RE = /^\d{5,16}:[A-Za-z0-9_-]{20,100}$/;
const TELEGRAM_CHAT_ID_RE = /^(-?\d{5,20}|@[A-Za-z0-9_]{5,32})$/;

export interface TelegramResolvedConfig {
  configured: boolean;
  enabled: boolean;
  botToken: string;
  chatId: string;
  source: 'ENV' | 'PREFERENCES' | 'NONE';
}

export interface TelegramSendResult {
  ok: boolean;
  status: number | null;
  messageId?: number;
  skipped?: boolean;
  reason?: string;
  error?: string;
}

export function escapeTelegramHtml(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function isValidTelegramBotToken(token: string): boolean {
  return TELEGRAM_TOKEN_RE.test(token.trim());
}

export function isValidTelegramChatId(chatId: string): boolean {
  return TELEGRAM_CHAT_ID_RE.test(chatId.trim());
}

function redactSecret(text: string, secret: string): string {
  if (!secret || !text) return text;
  return text.split(secret).join('[REDACTED_TOKEN]');
}

function truncateTelegramText(text: string, maxLen = TELEGRAM_MAX_MESSAGE_LENGTH): string {
  if (text.length <= maxLen) return text;
  return `${text.slice(0, maxLen - 20)}\n\n<i>…(truncated)</i>`;
}

function formatPrice(value: unknown, decimals = 2): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '—';
  return value.toFixed(decimals);
}

function formatRatio(value: unknown): string {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return '—';
  return `1:${value.toFixed(2)}`;
}

function formatTimestampUtc(ts: number): string {
  const validTs = Number.isFinite(ts) && ts > 0 ? ts : Date.now();
  return new Date(validTs).toISOString().replace('T', ' ').slice(0, 19) + ' UTC';
}

/**
 * Resolves Telegram credentials strictly on the server.
 * Prefers TELEGRAM_BOT_TOKEN / TELEGRAM_CHAT_ID environment variables.
 */
export function resolveTelegramConfig(
  prefs?: Partial<UserPreferences> | null,
  envOverride?: { TELEGRAM_BOT_TOKEN?: string; TELEGRAM_CHAT_ID?: string }
): TelegramResolvedConfig {
  const procEnv =
    typeof process !== 'undefined' && process?.env ? process.env : undefined;
  const envToken = (
    envOverride?.TELEGRAM_BOT_TOKEN ??
    procEnv?.TELEGRAM_BOT_TOKEN ??
    ''
  ).trim();
  const envChatId = (
    envOverride?.TELEGRAM_CHAT_ID ??
    procEnv?.TELEGRAM_CHAT_ID ??
    ''
  ).trim();
  if (envToken && envChatId && isValidTelegramBotToken(envToken) && isValidTelegramChatId(envChatId)) {
    return {
      configured: true,
      enabled: true,
      botToken: envToken,
      chatId: envChatId,
      source: 'ENV',
    };
  }

  const prefToken = (prefs?.telegramBotToken || '').trim();
  const prefChatId = (prefs?.telegramChatId || '').trim();
  if (
    prefs?.telegramEnabled &&
    prefToken &&
    prefChatId &&
    isValidTelegramBotToken(prefToken) &&
    isValidTelegramChatId(prefChatId)
  ) {
    return {
      configured: true,
      enabled: true,
      botToken: prefToken,
      chatId: prefChatId,
      source: 'PREFERENCES',
    };
  }

  return {
    configured: false,
    enabled: false,
    botToken: '',
    chatId: '',
    source: 'NONE',
  };
}

/**
 * Dynamically formats a full trading SignalRecord for Telegram using safe HTML escaping.
 */
export function formatSignalForTelegram(signal: SignalRecord): string {
  const symbol = escapeTelegramHtml(signal.symbol || 'XAUUSD');
  const decision = String(signal.decision || 'WAIT').toUpperCase();
  const status = escapeTelegramHtml(signal.status || 'ANALYZING');
  const dirEmoji = decision === 'BUY' ? '🟢' : decision === 'SELL' ? '🔴' : '🟡';
  const entryType = escapeTelegramHtml(signal.entryType || 'LIMIT');
  const ts = extractSignalTimestamp(signal);
  const priceDecimals = symbol === 'XAUUSD' ? 2 : 4;

  const lines: string[] = [
    `${dirEmoji} <b>ZODICE ${escapeTelegramHtml(decision)} — ${symbol}</b>`,
    `<b>Status:</b> ${status} | <b>Type:</b> ${entryType}`,
    `<b>Signal ID:</b> <code>${escapeTelegramHtml(signal.id)}</code>`,
    `<b>Time:</b> ${escapeTelegramHtml(formatTimestampUtc(ts))}`,
    '',
    `<b>Entry:</b> <code>${formatPrice(signal.entryPrice, priceDecimals)}</code>` +
      (Number.isFinite(signal.entryZoneLow) && Number.isFinite(signal.entryZoneHigh)
        ? ` (Zone ${formatPrice(signal.entryZoneLow, priceDecimals)} – ${formatPrice(signal.entryZoneHigh, priceDecimals)})`
        : ''),
    `<b>Stop Loss:</b> <code>${formatPrice(signal.stopLoss, priceDecimals)}</code>`,
    `<b>TP1:</b> <code>${formatPrice(signal.tp1, priceDecimals)}</code> (R:R ${formatRatio(signal.rr1)})`,
  ];

  if (typeof signal.tp2 === 'number' && signal.tp2 > 0) {
    lines.push(`<b>TP2:</b> <code>${formatPrice(signal.tp2, priceDecimals)}</code> (R:R ${formatRatio(signal.rr2)})`);
  }
  if (typeof signal.tp3 === 'number' && signal.tp3 > 0) {
    lines.push(`<b>TP3:</b> <code>${formatPrice(signal.tp3, priceDecimals)}</code> (R:R ${formatRatio(signal.rr3)})`);
  }

  lines.push('');
  const confidence = Number.isFinite(signal.confidenceScore) ? `${Math.round(signal.confidenceScore)}/100` : '—';
  lines.push(`<b>Confidence:</b> ${confidence}`);
  if (signal.macroBias) {
    lines.push(`<b>Macro Bias:</b> ${escapeTelegramHtml(signal.macroBias)}`);
  }
  if (typeof signal.spreadAtCreation === 'number' && Number.isFinite(signal.spreadAtCreation)) {
    lines.push(`<b>Spread:</b> ${signal.spreadAtCreation.toFixed(2)}${signal.spreadValid === false ? ' (Wide)' : ''}`);
  }
  if (signal.newsConditions) {
    lines.push(`<b>News:</b> ${escapeTelegramHtml(signal.newsConditions)}`);
  }
  if (signal.explanation) {
    const cleanExp = signal.explanation.trim().slice(0, 600);
    lines.push('', `<b>Analysis:</b>\n${escapeTelegramHtml(cleanExp)}`);
  }
  if (Array.isArray(signal.riskWarnings) && signal.riskWarnings.length > 0) {
    const warnings = signal.riskWarnings.slice(0, 3).map((w) => `• ${escapeTelegramHtml(w)}`);
    lines.push('', `<b>Risk Notes:</b>\n${warnings.join('\n')}`);
  }

  return truncateTelegramText(lines.join('\n'));
}

/**
 * Dynamically formats an AlertRecord (plus optional embedded signal metadata) for Telegram.
 */
export function formatAlertForTelegram(alert: AlertRecord, signal?: SignalRecord | null): string {
  if (signal) {
    return formatSignalForTelegram(signal);
  }

  const sevEmoji =
    alert.severity === 'CRITICAL'
      ? '🚨'
      : alert.severity === 'WARNING'
        ? '⚠️'
        : alert.severity === 'SUCCESS'
          ? '🟢'
          : 'ℹ️';

  const meta = alert.metadata || {};
  const lines: string[] = [
    `${sevEmoji} <b>${escapeTelegramHtml(alert.title)}</b>`,
    `<b>Type:</b> ${escapeTelegramHtml(alert.type)} | <b>Severity:</b> ${escapeTelegramHtml(alert.severity)}`,
    `<b>Time:</b> ${escapeTelegramHtml(formatTimestampUtc(alert.timestamp))}`,
  ];

  if (typeof meta.signalId === 'string' && meta.signalId.trim()) {
    lines.push(`<b>Signal ID:</b> <code>${escapeTelegramHtml(meta.signalId)}</code>`);
  }
  if (typeof meta.symbol === 'string' && meta.symbol.trim()) {
    lines.push(`<b>Pair:</b> ${escapeTelegramHtml(meta.symbol.toUpperCase())}`);
  }
  if (typeof meta.entryPrice === 'number' && Number.isFinite(meta.entryPrice)) {
    const entryLine = [`<b>Entry:</b> <code>${formatPrice(meta.entryPrice)}</code>`];
    if (typeof meta.stopLoss === 'number' && Number.isFinite(meta.stopLoss)) {
      entryLine.push(`<b>SL:</b> <code>${formatPrice(meta.stopLoss)}</code>`);
    }
    if (typeof meta.tp1 === 'number' && Number.isFinite(meta.tp1)) {
      entryLine.push(`<b>TP1:</b> <code>${formatPrice(meta.tp1)}</code>`);
    }
    lines.push(entryLine.join(' | '));
  }
  if (typeof meta.tp2 === 'number' && Number.isFinite(meta.tp2) && meta.tp2 > 0) {
    const tpLine = [`<b>TP2:</b> <code>${formatPrice(meta.tp2)}</code>`];
    if (typeof meta.tp3 === 'number' && Number.isFinite(meta.tp3) && meta.tp3 > 0) {
      tpLine.push(`<b>TP3:</b> <code>${formatPrice(meta.tp3)}</code>`);
    }
    lines.push(tpLine.join(' | '));
  }
  if (typeof meta.rr1 === 'number' && Number.isFinite(meta.rr1) && meta.rr1 > 0) {
    lines.push(`<b>R:R (TP1):</b> ${formatRatio(meta.rr1)}`);
  }
  if (typeof meta.confidenceScore === 'number' && Number.isFinite(meta.confidenceScore)) {
    lines.push(`<b>Confidence:</b> ${Math.round(meta.confidenceScore)}/100`);
  }

  if (alert.message) {
    lines.push('', escapeTelegramHtml(alert.message.trim().slice(0, 1200)));
  }

  return truncateTelegramText(lines.join('\n'));
}

/**
 * Sends a formatted message via HTTP POST to the Telegram Bot API `sendMessage` endpoint.
 */
export async function sendTelegramMessage(params: {
  botToken: string;
  chatId: string;
  text: string;
  parseMode?: 'HTML';
  disableNotification?: boolean;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}): Promise<TelegramSendResult> {
  const token = params.botToken.trim();
  const chatId = params.chatId.trim();

  if (!isValidTelegramBotToken(token)) {
    return { ok: false, status: null, error: 'Invalid Telegram Bot API token format.' };
  }
  if (!isValidTelegramChatId(chatId)) {
    return { ok: false, status: null, error: 'Invalid Telegram Chat ID format.' };
  }
  const text = truncateTelegramText(String(params.text || '').trim());
  if (!text) {
    return { ok: false, status: null, error: 'Telegram message text cannot be empty.' };
  }

  const doFetch = params.fetchImpl ?? fetch;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), params.timeoutMs ?? 6000);

  try {
    const endpoint = `${TELEGRAM_API_BASE}/bot${token}/sendMessage`;
    const res = await doFetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        chat_id: chatId,
        text,
        parse_mode: params.parseMode ?? 'HTML',
        disable_web_page_preview: true,
        disable_notification: Boolean(params.disableNotification),
      }),
      signal: controller.signal,
    });

    const data = (await res.json().catch(() => null)) as
      | { ok?: boolean; result?: { message_id?: number }; description?: string }
      | null;

    if (!res.ok || data?.ok === false) {
      const errDetail = data?.description || `HTTP ${res.status}`;
      return {
        ok: false,
        status: res.status,
        error: redactSecret(errDetail, token),
      };
    }

    return {
      ok: true,
      status: res.status,
      messageId: data?.result?.message_id,
    };
  } catch (err) {
    const rawMsg = err instanceof Error ? err.message : 'Telegram request failed';
    return {
      ok: false,
      status: null,
      error: redactSecret(rawMsg, token),
    };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * High-level signal sender with built-in 60-second deduplication to prevent channel spam.
 */
export class TelegramSignalDispatcher {
  private readonly deduplicator = new SignalDeduplicator(SIGNAL_DEDUP_WINDOW_MS);

  public resetCache(): void {
    this.deduplicator.reset();
  }

  public async sendSignal(
    signal: SignalRecord,
    config: { botToken: string; chatId: string; fetchImpl?: typeof fetch; now?: number }
  ): Promise<TelegramSendResult> {
    const check = this.deduplicator.check(signal, [], {
      now: config.now ?? Date.now(),
      allowStatusTransition: true,
    });
    if (check.isDuplicate) {
      return {
        ok: true,
        status: null,
        skipped: true,
        reason: check.reason || 'Duplicate signal suppressed within 60-second window',
      };
    }
    const text = formatSignalForTelegram(signal);
    const result = await sendTelegramMessage({
      botToken: config.botToken,
      chatId: config.chatId,
      text,
      parseMode: 'HTML',
      fetchImpl: config.fetchImpl,
    });
    if (result.ok) {
      this.deduplicator.record(signal, config.now ?? Date.now());
    }
    return result;
  }
}
