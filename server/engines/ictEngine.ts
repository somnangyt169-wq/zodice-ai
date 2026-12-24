import type {
  Candle,
  IctKillZoneInfo,
  IctModuleReport,
  MarketSessionsState,
  SmcDetectionItem,
  Timeframe,
  TimeframeAnalysis,
} from '../../shared/types.js';

function isUsDst(date: Date): boolean {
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

/**
 * Computes DST-aware ICT Kill Zones, NY Midnight Open (00:00 NY), NY 08:30 Open,
 * Asian Range (20:00–00:00 NY), and PDH/PDL/PWH/PWL.
 */
export function computeIctKillZoneInfo(
  h1Candles: Candle[],
  sessions?: MarketSessionsState,
  now = new Date()
): IctKillZoneInfo {
  const usDst = isUsDst(now);
  // NY EST = UTC-5, EDT = UTC-4
  const nyOffsetHours = usDst ? -4 : -5;
  const nyTime = new Date(now.getTime() + nyOffsetHours * 3600_000);
  const nyHour = nyTime.getUTCHours();

  // ICT Kill Zones in NY local time:
  // London Kill Zone: 02:00 - 05:00 NY
  // NY AM Kill Zone: 08:30 - 11:00 NY (using 08:00 - 11:00 window)
  // NY PM Kill Zone: 13:30 - 16:00 NY (using 13:00 - 16:00 window)
  // Asian Range: 20:00 - 00:00 NY
  let activeKillZone: IctKillZoneInfo['activeKillZone'] = 'OFF_KILLZONE';
  let label = 'Off Kill Zone';
  let isActive = false;

  if (nyHour >= 2 && nyHour < 5) {
    activeKillZone = 'LONDON_KZ';
    label = 'London Kill Zone (02:00–05:00 NY)';
    isActive = true;
  } else if (nyHour >= 8 && nyHour < 11) {
    activeKillZone = 'NY_AM_KZ';
    label = 'New York AM Kill Zone (08:00–11:00 NY)';
    isActive = true;
  } else if (nyHour >= 13 && nyHour < 16) {
    activeKillZone = 'NY_PM_KZ';
    label = 'New York PM Kill Zone (13:00–16:00 NY)';
    isActive = true;
  } else if (nyHour >= 20 || nyHour === 23) {
    activeKillZone = 'ASIAN_RANGE';
    label = 'Asian Liquidity Range (20:00–00:00 NY)';
    isActive = false;
  }

  // NY Midnight Open (00:00 NY in UTC)
  const midnightNyUtcSec =
    Date.UTC(nyTime.getUTCFullYear(), nyTime.getUTCMonth(), nyTime.getUTCDate(), -nyOffsetHours, 0, 0) / 1000;
  const ny0830UtcSec = midnightNyUtcSec + 8 * 3600;

  const midnightCandle = h1Candles.find((c) => c.time >= midnightNyUtcSec);
  const ny0830Candle = h1Candles.find((c) => c.time >= ny0830UtcSec);

  const asianSession = sessions?.sessions.find((s) => s.name === 'ASIAN');

  return {
    activeKillZone,
    label,
    isActive,
    isDstActive: usDst,
    midnightOpen: midnightCandle ? midnightCandle.open : null,
    nyOpen0830: ny0830Candle ? ny0830Candle.open : null,
    dailyOpen: sessions?.dailyOpen ?? null,
    asianHigh: asianSession?.high ?? null,
    asianLow: asianSession?.low ?? null,
    pdh: sessions?.previousDayHigh ?? null,
    pdl: sessions?.previousDayLow ?? null,
    pwh: sessions?.weeklyHigh ?? null,
    pwl: sessions?.weeklyLow ?? null,
  };
}

/**
 * Complete Inner Circle Trader (ICT) Analysis Module.
 * Evaluates ICT Kill Zones, Dealing Range, Consequent Encroachment (50% FVG),
 * Optimal Trade Entry (OTE), Judas Swing, and ICT institutional setups.
 */
export function analyzeIctModule(
  analyses: Record<Timeframe, TimeframeAnalysis | null>,
  h1Candles: Candle[],
  sessions?: MarketSessionsState,
  now = new Date()
): IctModuleReport {
  const killZone = computeIctKillZoneInfo(h1Candles, sessions, now);
  const m15 = analyses.M15;
  const m30 = analyses.M30;
  const m5 = analyses.M5;
  const primary = m15 ?? m30 ?? analyses.H1;
  const ts = primary?.lastCandleTime ? primary.lastCandleTime * 1000 : now.getTime();
  const livePrice = primary?.lastCandleClose ?? 0;

  const activeFvg = (m15?.fvgs ?? []).filter((f) => !f.filled && !f.inverse).slice(-1)[0]
    ?? (m30?.fvgs ?? []).filter((f) => !f.filled && !f.inverse).slice(-1)[0]
    ?? (m15?.fvgs ?? []).filter((f) => !f.filled).slice(-1)[0];
  const consequentEncroachment = activeFvg
    ? Number(((activeFvg.top + activeFvg.bottom) / 2).toFixed(2))
    : null;

  const pd = m15?.premiumDiscount ?? m30?.premiumDiscount;
  const dealingRange = pd
    ? { high: pd.rangeHigh, low: pd.rangeLow, equilibrium: pd.equilibrium, zone: pd.currentZone }
    : null;

  const hasSweep = Boolean(
    m15?.liquidityLevels.some((l) => l.swept) || m30?.liquidityLevels.some((l) => l.swept)
  );
  const mssBreak = (['M15', 'M30', 'M5'] as Timeframe[])
    .map((tf) => ({
      tf,
      brk: analyses[tf]?.structureBreaks.filter((b) => b.type === 'CHoCH' || b.type === 'MSS').slice(-1)[0],
    }))
    .find((x) => Boolean(x.brk));

  const hasFvg = Boolean(activeFvg);
  const hasOb = Boolean(m15?.orderBlocks.some((o) => !o.mitigated));
  const hasDisp = Boolean(m15?.displacementDetected || m5?.displacementDetected);
  const hasBreaker = Boolean(m15?.orderBlocks.some((o) => o.blockType === 'BREAKER'));
  const oteActive = Boolean(m15?.oteZone?.inOteZone || m30?.oteZone?.inOteZone);

  // Judas Swing: only valid during London or NY AM Kill Zone when Asian Range or Midnight Open is swept + MSS forms
  const sweptAsianOrMidnight = Boolean(
    killZone.isActive &&
    livePrice > 0 &&
    ((killZone.asianHigh && m15?.liquidityLevels.some((l) => l.swept && Math.abs(l.price - killZone.asianHigh!) < 15)) ||
      (killZone.asianLow && m15?.liquidityLevels.some((l) => l.swept && Math.abs(l.price - killZone.asianLow!) < 15)) ||
      hasSweep)
  );
  const judasSwingDetected = Boolean(sweptAsianOrMidnight && mssBreak?.brk && (killZone.activeKillZone === 'LONDON_KZ' || killZone.activeKillZone === 'NY_AM_KZ'));

  const setups: SmcDetectionItem[] = [
    {
      key: 'LIQUIDITY_SWEEP_MSS_FVG',
      name: 'ICT Liquidity Sweep + MSS + FVG',
      detected: Boolean(hasSweep && mssBreak?.brk && hasFvg),
      direction: mssBreak?.brk?.direction ?? 'NEUTRAL',
      priceRange: activeFvg ? { low: activeFvg.bottom, high: activeFvg.top } : null,
      timeframe: 'M15',
      confirmationStatus: hasSweep && mssBreak?.brk && hasFvg ? 'CONFIRMED' : 'UNAVAILABLE',
      invalidationCondition: 'Close beyond sweep extreme',
      timestamp: ts,
      evidenceStrength: hasSweep && mssBreak?.brk && hasFvg ? 92 : 0,
      detail: hasSweep && mssBreak?.brk && hasFvg
        ? `Sweep + ${mssBreak.tf} MSS + FVG ($${activeFvg!.bottom.toFixed(2)}–$${activeFvg!.top.toFixed(2)})`
        : 'Awaiting Sweep + MSS + FVG alignment',
    },
    {
      key: 'OB_DISPLACEMENT',
      name: 'ICT Order Block + Displacement',
      detected: Boolean(hasOb && hasDisp),
      direction: m15?.displacementDirection && m15.displacementDirection !== 'NONE' ? m15.displacementDirection : 'NEUTRAL',
      priceRange: null,
      timeframe: 'M15',
      confirmationStatus: hasOb && hasDisp ? 'CONFIRMED' : 'UNAVAILABLE',
      invalidationCondition: 'Close beyond OB invalidation',
      timestamp: ts,
      evidenceStrength: hasOb && hasDisp ? 86 : 0,
      detail: hasOb && hasDisp ? 'Unmitigated OB backed by displacement' : 'Awaiting OB + displacement',
    },
    {
      key: 'BREAKER_REVERSAL',
      name: 'ICT Breaker Block Reversal',
      detected: hasBreaker,
      direction: m15?.orderBlocks.find((o) => o.blockType === 'BREAKER')?.direction ?? 'NEUTRAL',
      priceRange: null,
      timeframe: 'M15',
      confirmationStatus: hasBreaker ? 'CONFIRMED' : 'UNAVAILABLE',
      invalidationCondition: 'Close back through breaker block',
      timestamp: ts,
      evidenceStrength: hasBreaker ? 82 : 0,
      detail: hasBreaker ? 'Active Breaker Block reversal zone' : 'No breaker block',
    },
    {
      key: 'FVG_RETRACEMENT',
      name: 'ICT FVG / Consequent Encroachment (50%)',
      detected: Boolean(activeFvg && consequentEncroachment !== null),
      direction: activeFvg?.direction ?? 'NEUTRAL',
      priceRange: activeFvg ? { low: activeFvg.bottom, high: activeFvg.top } : null,
      timeframe: 'M15',
      confirmationStatus: activeFvg ? 'CONFIRMED' : 'UNAVAILABLE',
      invalidationCondition: 'Body close past CE 50% and far boundary',
      timestamp: ts,
      evidenceStrength: activeFvg ? 84 : 0,
      detail: activeFvg ? `CE 50% @ $${consequentEncroachment!.toFixed(2)}` : 'No active FVG',
    },
    {
      key: 'PD_REVERSAL',
      name: 'ICT Premium / Discount Reversal',
      detected: Boolean(
        dealingRange &&
        ((dealingRange.zone === 'DISCOUNT' && mssBreak?.brk?.direction === 'BULLISH') ||
          (dealingRange.zone === 'PREMIUM' && mssBreak?.brk?.direction === 'BEARISH'))
      ),
      direction: dealingRange?.zone === 'DISCOUNT' ? 'BULLISH' : dealingRange?.zone === 'PREMIUM' ? 'BEARISH' : 'NEUTRAL',
      priceRange: dealingRange ? { low: dealingRange.low, high: dealingRange.high } : null,
      timeframe: 'M15',
      confirmationStatus: dealingRange ? 'CONFIRMED' : 'UNAVAILABLE',
      invalidationCondition: 'Dealing range break',
      timestamp: ts,
      evidenceStrength: 80,
      detail: dealingRange ? `${dealingRange.zone} vs EQ $${dealingRange.equilibrium.toFixed(2)}` : 'No dealing range',
    },
    {
      key: 'JUDAS_SWING',
      name: 'ICT Judas Swing',
      detected: judasSwingDetected,
      direction: mssBreak?.brk?.direction ?? 'NEUTRAL',
      priceRange: killZone.asianLow && killZone.asianHigh ? { low: killZone.asianLow, high: killZone.asianHigh } : null,
      timeframe: 'M15',
      confirmationStatus: judasSwingDetected ? 'CONFIRMED' : 'UNAVAILABLE',
      invalidationCondition: 'Continuation beyond session high/low',
      timestamp: ts,
      evidenceStrength: judasSwingDetected ? 90 : 0,
      detail: judasSwingDetected ? `${killZone.label} false move swept liquidity + MSS` : `Not active (${killZone.label})`,
    },
    {
      key: 'OTE',
      name: 'ICT Optimal Trade Entry (0.618–0.786)',
      detected: oteActive,
      direction: m15?.oteZone?.direction ?? m30?.oteZone?.direction ?? 'NEUTRAL',
      priceRange: m15?.oteZone ? { low: m15.oteZone.low, high: m15.oteZone.high } : null,
      timeframe: 'M15',
      confirmationStatus: oteActive ? 'CONFIRMED' : 'UNAVAILABLE',
      invalidationCondition: 'Close past 100% dealing range origin',
      timestamp: ts,
      evidenceStrength: oteActive ? 88 : 0,
      detail: m15?.oteZone ? `OTE 70.5% @ $${m15.oteZone.sweetSpot705.toFixed(2)}` : 'Price outside OTE',
    },
    (() => {
      const usDst = killZone.isDstActive;
      const nyOffsetHours = usDst ? -4 : -5;
      const nyTime = new Date(now.getTime() + nyOffsetHours * 3600_000);
      const nyHour = nyTime.getUTCHours();
      const fmtHour = (h: number) => `${String(((h % 24) + 24) % 24).padStart(2, '0')}:00`;
      const khShift = usDst ? 11 : 12; // Cambodia GMT+7 relative to NY (EDT=-4 -> +11, EST=-5 -> +12)
      const fmtKhWindow = (nyStart: number) =>
        `${fmtHour(nyStart + khShift)}–${fmtHour(nyStart + 1 + khShift)}`;

      const londonKh = fmtKhWindow(3);  // 03:00–04:00 NY -> 15:00–16:00 EST / 14:00–15:00 EDT GMT+7
      const nyAmKh = fmtKhWindow(10);   // 10:00–11:00 NY -> 22:00–23:00 EST / 21:00–22:00 EDT GMT+7
      const nyPmKh = fmtKhWindow(14);   // 14:00–15:00 NY -> 02:00–03:00 EST / 01:00–02:00 EDT GMT+7

      const activeSbSession =
        nyHour === 3
          ? { label: 'London', windowKh: londonKh }
          : nyHour === 10
            ? { label: 'NY AM', windowKh: nyAmKh }
            : nyHour === 14
              ? { label: 'NY PM', windowKh: nyPmKh }
              : null;

      const sbFvg =
        (m5?.fvgs ?? []).filter((f) => !f.filled || f.inverse).slice(-1)[0] ??
        (m15?.fvgs ?? []).filter((f) => !f.filled || f.inverse).slice(-1)[0] ??
        (m30?.fvgs ?? []).filter((f) => !f.filled || f.inverse).slice(-1)[0];
      const sbOb =
        (m5?.orderBlocks ?? []).filter((o) => !o.mitigated).slice(-1)[0] ??
        (m15?.orderBlocks ?? []).filter((o) => !o.mitigated).slice(-1)[0];
      const anyBreak =
        mssBreak?.brk ??
        m5?.structureBreaks.slice(-1)[0] ??
        m15?.structureBreaks.slice(-1)[0] ??
        null;
      const hasPattern = Boolean((sbFvg || sbOb) && (hasSweep || anyBreak || hasDisp));
      const detected = Boolean(activeSbSession && hasPattern);
      const zone = sbFvg
        ? { low: sbFvg.bottom, high: sbFvg.top }
        : sbOb
          ? { low: sbOb.bottom, high: sbOb.top }
          : null;
      const dir =
        sbFvg?.direction ??
        sbOb?.direction ??
        anyBreak?.direction ??
        'NEUTRAL';
      const entryKind = sbFvg ? (sbFvg.inverse ? 'iFVG' : 'FVG') : 'OB';
      return {
        key: 'SILVER_BULLET',
        name: activeSbSession
          ? `ICT Silver Bullet — ${activeSbSession.label} (${activeSbSession.windowKh} GMT+7)`
          : `ICT Silver Bullet (Cambodia GMT+7)`,
        detected,
        direction: detected ? dir : 'NEUTRAL',
        priceRange: detected ? zone : null,
        timeframe: m5?.fvgs.some((f) => f === sbFvg) || m5?.orderBlocks.some((o) => o === sbOb) ? 'M5' : 'M15',
        confirmationStatus: detected ? 'CONFIRMED' : 'UNAVAILABLE',
        invalidationCondition: 'Close beyond Silver Bullet entry zone / invalidation',
        timestamp: ts,
        evidenceStrength: detected ? (hasSweep && mssBreak?.brk && sbFvg ? 92 : 85) : 0,
        detail:
          detected && zone && activeSbSession
            ? `${activeSbSession.label} SB (${activeSbSession.windowKh} GMT+7) ${entryKind} ($${zone.low.toFixed(2)}–$${zone.high.toFixed(2)})${hasSweep ? ' + Sweep' : ''}${anyBreak ? ` + ${anyBreak.type}` : ''}`
            : activeSbSession
              ? `Active ${activeSbSession.label} SB (${activeSbSession.windowKh} GMT+7) — awaiting M5/M15 FVG/OB + Sweep/BOS`
              : `Cambodia GMT+7: London ${londonKh} · NY AM ${nyAmKh} · NY PM ${nyPmKh}`,
      } as SmcDetectionItem;
    })(),
  ];

  const bullSetups = setups.filter((s) => s.detected && s.direction === 'BULLISH').length;
  const bearSetups = setups.filter((s) => s.detected && s.direction === 'BEARISH').length;
  const bias: IctModuleReport['bias'] =
    bullSetups > bearSetups ? 'BULLISH' : bearSetups > bullSetups ? 'BEARISH' : 'NEUTRAL';
  const activeSetups = setups.filter((s) => s.detected);
  const score = activeSetups.length > 0
    ? Math.min(100, Math.round(activeSetups.reduce((s, x) => s + x.evidenceStrength, 0) / activeSetups.length))
    : 0;

  return {
    killZone,
    setups,
    consequentEncroachment,
    dealingRange,
    oteActive,
    judasSwingDetected,
    bias,
    score,
  };
}
