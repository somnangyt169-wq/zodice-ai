import { describe, expect, it, vi } from 'vitest';
import type { AlertRecord, SignalRecord } from '../shared/types.js';
import {
  TelegramSignalDispatcher,
  escapeTelegramHtml,
  formatAlertForTelegram,
  formatSignalForTelegram,
  isValidTelegramBotToken,
  isValidTelegramChatId,
  resolveTelegramConfig,
  sendTelegramMessage,
} from '../server/services/telegramService.js';

function makeSignal(overrides: Partial<SignalRecord> = {}): SignalRecord {
  const now = 1_700_000_000_000;
  return {
    id: 'sig_tg_1',
    symbol: 'XAUUSD',
    decision: 'BUY',
    status: 'CONFIRMED',
    livePrice: 2650.25,
    createdAt: now,
    updatedAt: now,
    expiresAt: now + 3_600_000,
    entryType: 'LIMIT',
    entryZoneLow: 2648.5,
    entryZoneHigh: 2650.0,
    entryPrice: 2649.25,
    stopLoss: 2642.0,
    tp1: 2662.0,
    tp2: 2670.5,
    tp3: 2680.0,
    riskUnits: 7.25,
    reward1Units: 12.75,
    reward2Units: 21.25,
    reward3Units: 30.75,
    rr1: 1.76,
    rr2: 2.93,
    rr3: 4.24,
    invalidationLevel: 2642.0,
    invalidationReason: null,
    confidenceScore: 86,
    evidenceScore: 86,
    missingConfirmations: [],
    conflictingFactors: [],
    dataQuality: 'LIVE',
    riskWarnings: ['Volatility elevated <NY Open> & NFP'],
    h1Summary: 'BULLISH',
    m30Summary: 'BULLISH',
    m15Summary: 'BULLISH',
    m5Summary: 'BULLISH',
    newsConditions: 'USD CPI in 45m',
    macroBias: 'BULLISH',
    spreadAtCreation: 0.25,
    spreadValid: true,
    explanation: 'Sweep & BOS confirmed on M15 <demand>',
    ...overrides,
  };
}

describe('TelegramService', () => {
  it('validates bot token and chat ID formats strictly', () => {
    expect(isValidTelegramBotToken('123456789:ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghij')).toBe(true);
    expect(isValidTelegramBotToken('invalid-token/../../etc')).toBe(false);
    expect(isValidTelegramChatId('8026620214')).toBe(true);
    expect(isValidTelegramChatId('-1001234567890')).toBe(true);
    expect(isValidTelegramChatId('@my_trading_channel')).toBe(true);
    expect(isValidTelegramChatId('bad chat id!')).toBe(false);
  });

  it('dynamically formats full signal details and safely escapes HTML', () => {
    const formatted = formatSignalForTelegram(makeSignal());
    expect(formatted).toContain('ZODICE BUY — XAUUSD');
    expect(formatted).toContain('2649.25');
    expect(formatted).toContain('2642.00');
    expect(formatted).toContain('2662.00');
    expect(formatted).toContain('2670.50');
    expect(formatted).toContain('2680.00');
    expect(formatted).toContain('1:1.76');
    expect(formatted).toContain('86/100');
    expect(formatted).toContain('&lt;demand&gt;');
    expect(formatted).toContain('&lt;NY Open&gt; &amp; NFP');
    expect(escapeTelegramHtml('<script>"x"&</script>')).toBe('&lt;script&gt;&quot;x&quot;&amp;&lt;/script&gt;');
  });

  it('formats AlertRecord metadata dynamically when no full signal is linked', () => {
    const alert: AlertRecord = {
      id: 'alt_1',
      type: 'NEW_SELL',
      severity: 'SUCCESS',
      title: 'ZODICE SELL Signal: XAUUSD',
      message: 'Bearish OB rejection',
      timestamp: 1_700_000_000_000,
      read: false,
      telegramSent: false,
      metadata: {
        signalId: 'sig_9',
        symbol: 'XAUUSD',
        entryPrice: 2660,
        stopLoss: 2668,
        tp1: 2645,
        rr1: 1.88,
        confidenceScore: 82,
      },
    };
    const text = formatAlertForTelegram(alert);
    expect(text).toContain('2660.00');
    expect(text).toContain('2668.00');
    expect(text).toContain('2645.00');
    expect(text).toContain('1:1.88');
  });

  it('sends HTTP POST JSON payload and redacts token on failure', async () => {
    const fakeToken = '123456789:TEST_TOKEN_SECRET_VALUE_ABCDEFG123456';
    const mockFetch = vi.fn().mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({ ok: true, result: { message_id: 42 } }),
    });

    const okRes = await sendTelegramMessage({
      botToken: fakeToken,
      chatId: '8026620214',
      text: '<b>Hello</b>',
      fetchImpl: mockFetch as unknown as typeof fetch,
    });
    expect(okRes.ok).toBe(true);
    expect(okRes.messageId).toBe(42);
    expect(mockFetch).toHaveBeenCalledTimes(1);
    const [url, init] = mockFetch.mock.calls[0];
    expect(url).toBe(`https://api.telegram.org/bot${fakeToken}/sendMessage`);
    expect(init.method).toBe('POST');
    expect(JSON.parse(init.body)).toMatchObject({
      chat_id: '8026620214',
      text: '<b>Hello</b>',
      parse_mode: 'HTML',
    });

    const failingFetch = vi.fn().mockRejectedValueOnce(
      new Error(`Network error calling https://api.telegram.org/bot${fakeToken}/sendMessage`)
    );
    const errRes = await sendTelegramMessage({
      botToken: fakeToken,
      chatId: '8026620214',
      text: 'test',
      fetchImpl: failingFetch as unknown as typeof fetch,
    });
    expect(errRes.ok).toBe(false);
    expect(errRes.error).not.toContain(fakeToken);
    expect(errRes.error).toContain('[REDACTED_TOKEN]');
  });

  it('deduplicates repeated Telegram signal dispatches within 60 seconds', async () => {
    const fakeToken = '123456789:TEST_TOKEN_SECRET_VALUE_ABCDEFG123456';
    const mockFetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ ok: true, result: { message_id: 77 } }),
    });
    const dispatcher = new TelegramSignalDispatcher();
    const t0 = 1_700_000_000_000;
    const sig = makeSignal({ id: 'sig_dup', createdAt: t0, updatedAt: t0 });

    const r1 = await dispatcher.sendSignal(sig, {
      botToken: fakeToken,
      chatId: '8026620214',
      fetchImpl: mockFetch as unknown as typeof fetch,
      now: t0,
    });
    const r2 = await dispatcher.sendSignal(sig, {
      botToken: fakeToken,
      chatId: '8026620214',
      fetchImpl: mockFetch as unknown as typeof fetch,
      now: t0 + 10_000,
    });

    expect(r1.ok).toBe(true);
    expect(r1.skipped).toBeUndefined();
    expect(r2.ok).toBe(true);
    expect(r2.skipped).toBe(true);
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });

  it('resolves credentials strictly from server env before preferences', () => {
    const prevToken = process.env.TELEGRAM_BOT_TOKEN;
    const prevChat = process.env.TELEGRAM_CHAT_ID;
    try {
      process.env.TELEGRAM_BOT_TOKEN = '123456789:ENV_TOKEN_SECRET_VALUE_ABCDEFGHIJK';
      process.env.TELEGRAM_CHAT_ID = '8026620214';
      const cfg = resolveTelegramConfig({ telegramEnabled: false });
      expect(cfg.configured).toBe(true);
      expect(cfg.source).toBe('ENV');
    } finally {
      if (prevToken === undefined) delete process.env.TELEGRAM_BOT_TOKEN;
      else process.env.TELEGRAM_BOT_TOKEN = prevToken;
      if (prevChat === undefined) delete process.env.TELEGRAM_CHAT_ID;
      else process.env.TELEGRAM_CHAT_ID = prevChat;
    }
  });
});
