import type { Candle, MarketSessionsState, SessionInfo } from '../../shared/types.js';
import { computeIctKillZoneInfo } from '../engines/ictEngine.js';

function isUsDst(date: Date): boolean {
  // US DST: Second Sunday in March to First Sunday in November
  const year = date.getUTCFullYear();
  const marchFirst = new Date(Date.UTC(year, 2, 1));
  const marchSecondSunday = 14 - marchFirst.getUTCDay();
  const dstStart = Date.UTC(year, 2, marchSecondSunday, 7, 0, 0);

  const novFirst = new Date(Date.UTC(year, 10, 1));
  const novFirstSunday = 7 - novFirst.getUTCDay();
  const dstEnd = Date.UTC(year, 10, novFirstSunday === 7 ? 0 : novFirstSunday, 6, 0, 0);

  const ts = date.getTime();
  return ts >= dstStart && ts < dstEnd;
}

function isUkDst(date: Date): boolean {
  // UK BST: Last Sunday of March to Last Sunday of October
  const year = date.getUTCFullYear();
  const marchEnd = new Date(Date.UTC(year, 2, 31));
  const bstStart = Date.UTC(year, 2, 31 - marchEnd.getUTCDay(), 1, 0, 0);

  const octEnd = new Date(Date.UTC(year, 9, 31));
  const bstEnd = Date.UTC(year, 9, 31 - octEnd.getUTCDay(), 1, 0, 0);

  const ts = date.getTime();
  return ts >= bstStart && ts < bstEnd;
}

function formatHourMin(utcHour: number): string {
  const h = ((utcHour % 24) + 24) % 24;
  return `${String(h).padStart(2, '0')}:00`;
}

function formatCountdown(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return `${h}h ${m}m`;
}

export function getXauusdMarketState(now = new Date()): {
  isOpen: boolean;
  status: 'OPEN' | 'CLOSED';
  reason: string;
  countdownLabel: string;
} {
  const day = now.getUTCDay(); // 0=Sun .. 6=Sat
  const secOfDay =
    now.getUTCHours() * 3600 + now.getUTCMinutes() * 60 + now.getUTCSeconds();
  const hour = now.getUTCHours();

  // Friday >= 22:00 UTC, Saturday all day, Sunday < 23:00 UTC => Weekend Close
  if (day === 6) {
    const secsToOpen = (24 - hour) * 3600 - now.getUTCMinutes() * 60 - now.getUTCSeconds() + 23 * 3600;
    return {
      isOpen: false,
      status: 'CLOSED',
      reason: 'Weekend Close',
      countdownLabel: `Opens in ${formatCountdown(secsToOpen)}`,
    };
  }
  if (day === 0 && hour < 23) {
    const secsToOpen = 23 * 3600 - secOfDay;
    return {
      isOpen: false,
      status: 'CLOSED',
      reason: 'Weekend Close',
      countdownLabel: `Opens in ${formatCountdown(secsToOpen)}`,
    };
  }
  if (day === 5 && hour >= 22) {
    const secsToOpen = 2 * 86400 - secOfDay + 23 * 3600;
    return {
      isOpen: false,
      status: 'CLOSED',
      reason: 'Weekend Close',
      countdownLabel: `Opens in ${formatCountdown(secsToOpen)}`,
    };
  }
  // Mon-Thu 22:00-23:00 UTC => 1-hour Daily Rollover
  if (day >= 1 && day <= 4 && hour === 22) {
    const secsToOpen = 23 * 3600 - secOfDay;
    return {
      isOpen: false,
      status: 'CLOSED',
      reason: 'Daily Rollover Break',
      countdownLabel: `Reopens in ${formatCountdown(secsToOpen)}`,
    };
  }

  // Otherwise OPEN: compute time until next 22:00 UTC rollover/weekend close
  const secsToClose =
    hour < 22 ? 22 * 3600 - secOfDay : 86400 - secOfDay + 22 * 3600;
  return {
    isOpen: true,
    status: 'OPEN',
    reason: day === 5 ? 'Active Trading (Pre-Weekend)' : 'Active Spot Gold Session',
    countdownLabel: `${day === 5 ? 'Weekend close' : 'Rollover'} in ${formatCountdown(secsToClose)}`,
  };
}

export class SessionService {
  public computeSessions(h1Candles: Candle[], now = new Date()): MarketSessionsState {
    const market = getXauusdMarketState(now);
    const usDst = isUsDst(now);
    const ukDst = isUkDst(now);

    const sessionDefs: {
      name: 'ASIAN' | 'LONDON' | 'NEW YORK';
      openUtc: number;
      closeUtc: number;
    }[] = [
      { name: 'ASIAN', openUtc: 0, closeUtc: 9 },
      { name: 'LONDON', openUtc: ukDst ? 7 : 8, closeUtc: ukDst ? 16 : 17 },
      { name: 'NEW YORK', openUtc: usDst ? 12 : 13, closeUtc: usDst ? 21 : 22 },
    ];

    const utcHour = now.getUTCHours();
    const utcMin = now.getUTCMinutes();
    const utcSec = now.getUTCSeconds();
    const currentSecOfDay = utcHour * 3600 + utcMin * 60 + utcSec;

    const todayStartSec =
      Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()) / 1000;
    const yesterdayStartSec = todayStartSec - 86400;
    const dayOfWeek = now.getUTCDay();
    const daysSinceMonday = (dayOfWeek + 6) % 7;
    const weekStartSec = todayStartSec - daysSinceMonday * 86400;

    const todayCandles = h1Candles.filter((c) => c.time >= todayStartSec);
    const yesterdayCandles = h1Candles.filter(
      (c) => c.time >= yesterdayStartSec && c.time < todayStartSec
    );
    const weekCandles = h1Candles.filter((c) => c.time >= weekStartSec);

    const sessions: SessionInfo[] = sessionDefs.map((def) => {
      const openSec = def.openUtc * 3600;
      const closeSec = def.closeUtc * 3600;
      const isOpen = currentSecOfDay >= openSec && currentSecOfDay < closeSec;
      const countdownSeconds = isOpen
        ? closeSec - currentSecOfDay
        : currentSecOfDay < openSec
          ? openSec - currentSecOfDay
          : 86400 - currentSecOfDay + openSec;

      const sessionCandles = todayCandles.filter((c) => {
        const h = new Date(c.time * 1000).getUTCHours();
        return h >= def.openUtc && h < def.closeUtc;
      });

      const high =
        sessionCandles.length > 0 ? Math.max(...sessionCandles.map((c) => c.high)) : null;
      const low =
        sessionCandles.length > 0 ? Math.min(...sessionCandles.map((c) => c.low)) : null;

      let volatility: SessionInfo['volatility'] = 'UNKNOWN';
      if (high !== null && low !== null) {
        const range = high - low;
        volatility = range > 18 ? 'HIGH' : range > 8 ? 'NORMAL' : 'LOW';
      }

      return {
        name: def.name,
        isOpen,
        openTimeUtc: `${formatHourMin(def.openUtc)} UTC`,
        closeTimeUtc: `${formatHourMin(def.closeUtc)} UTC`,
        openTimeGmt7: `${formatHourMin(def.openUtc + 7)} GMT+7`,
        closeTimeGmt7: `${formatHourMin(def.closeUtc + 7)} GMT+7`,
        countdownSeconds,
        countdownLabel: isOpen
          ? `Closes in ${formatCountdown(countdownSeconds)}`
          : `Opens in ${formatCountdown(countdownSeconds)}`,
        high,
        low,
        volatility,
      };
    });

    const previousDayHigh =
      yesterdayCandles.length > 0 ? Math.max(...yesterdayCandles.map((c) => c.high)) : null;
    const previousDayLow =
      yesterdayCandles.length > 0 ? Math.min(...yesterdayCandles.map((c) => c.low)) : null;
    const dailyOpen = todayCandles.length > 0 ? todayCandles[0].open : null;
    const weeklyHigh =
      weekCandles.length > 0 ? Math.max(...weekCandles.map((c) => c.high)) : null;
    const weeklyLow =
      weekCandles.length > 0 ? Math.min(...weekCandles.map((c) => c.low)) : null;

    const gmt7Date = new Date(now.getTime() + 7 * 3600 * 1000);

    const state: MarketSessionsState = {
      currentTimeUtc: now.toISOString().replace('T', ' ').slice(0, 19) + ' UTC',
      currentTimeGmt7: gmt7Date.toISOString().replace('T', ' ').slice(0, 19) + ' GMT+7',
      isDstActive: usDst || ukDst,
      marketOpen: market.isOpen,
      marketStatusLabel: market.status,
      marketReason: market.reason,
      marketCountdownLabel: market.countdownLabel,
      sessions,
      previousDayHigh,
      previousDayLow,
      dailyOpen,
      weeklyHigh,
      weeklyLow,
    };
    state.killZone = computeIctKillZoneInfo(h1Candles, state, now);
    return state;
  }
}
