import type { Timeframe } from './types.js';

export interface BrokerFeedPreset {
  symbol: string;
  broker: string;
  label: string;
}

export interface TradingViewTimezonePreset {
  id: string;
  label: string;
  legacyTimezone?: 'UTC' | 'GMT+7';
}

export const DEFAULT_TV_SYMBOL = 'OANDA:XAUUSD';
export const DEFAULT_TV_TIMEZONE = 'Asia/Bangkok';

export const BROKER_FEED_PRESETS: BrokerFeedPreset[] = [
  { symbol: 'OANDA:XAUUSD', broker: 'OANDA', label: 'OANDA (OANDA:XAUUSD)' },
  { symbol: 'FX:XAUUSD', broker: 'FXCM', label: 'FXCM (FX:XAUUSD)' },
  { symbol: 'FOREXCOM:XAUUSD', broker: 'FOREX.com', label: 'FOREX.com (FOREXCOM:XAUUSD)' },
  { symbol: 'PEPPERSTONE:XAUUSD', broker: 'Pepperstone', label: 'Pepperstone (PEPPERSTONE:XAUUSD)' },
  { symbol: 'CAPITALCOM:XAUUSD', broker: 'Capital.com', label: 'Capital.com (CAPITALCOM:XAUUSD)' },
  { symbol: 'SAXO:XAUUSD', broker: 'Saxo', label: 'Saxo (SAXO:XAUUSD)' },
  { symbol: 'TVC:GOLD', broker: 'TVC', label: 'TradingView CFD (TVC:GOLD)' },
];

export const TV_TIMEZONE_PRESETS: TradingViewTimezonePreset[] = [
  { id: 'Etc/UTC', label: 'UTC+0 — Coordinated Universal Time (Etc/UTC)', legacyTimezone: 'UTC' },
  { id: 'Europe/London', label: 'UTC+0/+1 — London (Europe/London)' },
  { id: 'Europe/Berlin', label: 'UTC+1/+2 — Frankfurt / Berlin (Europe/Berlin)' },
  { id: 'Europe/Athens', label: 'UTC+2/+3 — Athens / EET (Europe/Athens)' },
  { id: 'Europe/Moscow', label: 'UTC+3 — Moscow (Europe/Moscow)' },
  { id: 'Asia/Dubai', label: 'UTC+4 — Dubai (Asia/Dubai)' },
  { id: 'Asia/Kolkata', label: 'UTC+5:30 — India (Asia/Kolkata)' },
  { id: 'Asia/Bangkok', label: 'UTC+7 — Bangkok / Phnom Penh / Jakarta (Asia/Bangkok)', legacyTimezone: 'GMT+7' },
  { id: 'Asia/Singapore', label: 'UTC+8 — Singapore / Hong Kong (Asia/Singapore)' },
  { id: 'Asia/Tokyo', label: 'UTC+9 — Tokyo (Asia/Tokyo)' },
  { id: 'Australia/Sydney', label: 'UTC+10/+11 — Sydney (Australia/Sydney)' },
  { id: 'America/New_York', label: 'UTC-5/-4 — New York (America/New_York)' },
  { id: 'America/Chicago', label: 'UTC-6/-5 — Chicago (America/Chicago)' },
  { id: 'America/Los_Angeles', label: 'UTC-8/-7 — Los Angeles (America/Los_Angeles)' },
];

export function normalizeTvSymbol(raw?: string | null): string {
  const clean = (raw || '').trim().toUpperCase();
  return clean || DEFAULT_TV_SYMBOL;
}

export function resolveBrokerLabel(tvSymbol?: string | null): string {
  const clean = normalizeTvSymbol(tvSymbol);
  const preset = BROKER_FEED_PRESETS.find((p) => p.symbol === clean);
  if (preset) return preset.broker;
  const prefix = clean.split(':')[0]?.trim();
  if (prefix === 'FX') return 'FXCM';
  return prefix || 'TradingView';
}

export function isValidIanaTimezone(tz?: string | null): tz is string {
  if (!tz || typeof tz !== 'string' || !tz.trim()) return false;
  try {
    Intl.DateTimeFormat('en-US', { timeZone: tz.trim() }).format(new Date());
    return true;
  } catch {
    return false;
  }
}

export function resolveTvTimezone(prefs?: {
  timezone?: 'UTC' | 'GMT+7';
  tradingViewTimezone?: string;
} | null): string {
  if (prefs?.tradingViewTimezone && isValidIanaTimezone(prefs.tradingViewTimezone)) {
    return prefs.tradingViewTimezone.trim();
  }
  if (prefs?.timezone === 'UTC') return 'Etc/UTC';
  return DEFAULT_TV_TIMEZONE;
}

export function legacyTimezoneFromIana(
  ianaTz: string,
  fallback: 'UTC' | 'GMT+7' = 'GMT+7'
): 'UTC' | 'GMT+7' {
  const clean = ianaTz.trim();
  if (clean === 'Etc/UTC' || clean === 'UTC') return 'UTC';
  if (clean === 'Asia/Bangkok') return 'GMT+7';
  return fallback;
}

export function getTimezoneOffsetMinutes(ianaTz: string, timestampMs = Date.now()): number {
  const safeTz = isValidIanaTimezone(ianaTz) ? ianaTz : DEFAULT_TV_TIMEZONE;
  if (safeTz === 'Etc/UTC' || safeTz === 'UTC') return 0;
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: safeTz,
      timeZoneName: 'shortOffset',
    }).formatToParts(new Date(timestampMs));
    const offsetToken = parts.find((p) => p.type === 'timeZoneName')?.value || '';
    if (offsetToken === 'GMT' || offsetToken === 'UTC') return 0;
    const match = offsetToken.match(/(?:GMT|UTC)([+-])(\d{1,2})(?::(\d{2}))?/);
    if (!match) return 0;
    const sign = match[1] === '-' ? -1 : 1;
    const hours = Number(match[2] || 0);
    const mins = Number(match[3] || 0);
    return sign * (hours * 60 + mins);
  } catch {
    return 0;
  }
}

export function getTimezoneOffsetLabel(ianaTz: string, timestampMs = Date.now()): string {
  const totalMin = getTimezoneOffsetMinutes(ianaTz, timestampMs);
  if (totalMin === 0) return 'UTC+0';
  const sign = totalMin >= 0 ? '+' : '-';
  const absMin = Math.abs(totalMin);
  const h = Math.floor(absMin / 60);
  const m = absMin % 60;
  return m > 0 ? `UTC${sign}${h}:${String(m).padStart(2, '0')}` : `UTC${sign}${h}`;
}

export function formatDateKeyInTimezone(timestampMs: number, ianaTz: string): string {
  const safeTz = isValidIanaTimezone(ianaTz) ? ianaTz : DEFAULT_TV_TIMEZONE;
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: safeTz,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date(timestampMs));
  const y = parts.find((p) => p.type === 'year')?.value || '1970';
  const m = parts.find((p) => p.type === 'month')?.value || '01';
  const d = parts.find((p) => p.type === 'day')?.value || '01';
  return `${y}-${m}-${d}`;
}

export function pricescaleToDigits(pricescale?: number | null, fallback = 2): number {
  if (typeof pricescale !== 'number' || !Number.isFinite(pricescale) || pricescale <= 0) {
    return fallback;
  }
  const d = Math.round(Math.log10(pricescale));
  return Math.max(0, Math.min(6, d));
}

export function roundToDigits(value: number, digits = 2): number {
  if (!Number.isFinite(value)) return 0;
  return Number(value.toFixed(Math.max(0, Math.min(6, digits))));
}

export function formatCandleAxisLabel(
  unixSec: number,
  timeframe: Timeframe,
  ianaTz: string
): string {
  const safeTz = isValidIanaTimezone(ianaTz) ? ianaTz : DEFAULT_TV_TIMEZONE;
  const date = new Date(unixSec * 1000);
  if (timeframe === 'D1') {
    return new Intl.DateTimeFormat('en-US', {
      timeZone: safeTz,
      month: 'short',
      day: 'numeric',
    }).format(date);
  }
  if (timeframe === 'H4') {
    const d = new Intl.DateTimeFormat('en-US', {
      timeZone: safeTz,
      month: 'short',
      day: 'numeric',
    }).format(date);
    const t = new Intl.DateTimeFormat('en-GB', {
      timeZone: safeTz,
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).format(date);
    return `${d} ${t}`;
  }
  return new Intl.DateTimeFormat('en-GB', {
    timeZone: safeTz,
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(date);
}

export function formatCandleTooltipLabel(unixSec: number, ianaTz: string): string {
  const safeTz = isValidIanaTimezone(ianaTz) ? ianaTz : DEFAULT_TV_TIMEZONE;
  const date = new Date(unixSec * 1000);
  const datePart = new Intl.DateTimeFormat('en-US', {
    timeZone: safeTz,
    month: 'short',
    day: 'numeric',
  }).format(date);
  const timePart = new Intl.DateTimeFormat('en-GB', {
    timeZone: safeTz,
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(date);
  return `${datePart} ${timePart} ${getTimezoneOffsetLabel(safeTz, unixSec * 1000)}`;
}
