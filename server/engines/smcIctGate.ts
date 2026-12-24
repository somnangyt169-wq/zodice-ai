import type {
  Candle,
  MarketSessionsState,
  SignalDecision,
  SignalFrequencyMode,
  SmcIctReport,
  Timeframe,
  TimeframeAnalysis,
} from '../../shared/types.js';
import { analyzeSmcModule } from './smcEngine.js';
import { analyzeIctModule } from './ictEngine.js';

const THREE_TFS: Timeframe[] = ['D1', 'H4', 'H1', 'M15', 'M5'];

/**
 * Core SMC + ICT Confluence Gate (1H / 15M / 5M).
 * - CONSERVATIVE: Requires OB + BOS/CHoCH + FVG/iFVG.
 * - BALANCED / ACTIVE_SCANNING: Allows valid OB OR valid FVG/iFVG independently with BOS/CHoCH,
 *   prioritizing OB + FVG/iFVG overlap as higher confluence.
 */
export function evaluateSmcIctConfluence(
  direction: SignalDecision,
  analyses: Record<Timeframe, TimeframeAnalysis | null>,
  opts?: {
    h1Candles?: Candle[];
    sessions?: MarketSessionsState;
    now?: number;
    frequencyMode?: SignalFrequencyMode;
  }
): SmcIctReport {
  const effectiveDir: 'BUY' | 'SELL' =
    direction === 'BUY' || direction === 'SELL'
      ? direction
      : analyses.M15?.bias === 'SELL' || analyses.H1?.trend === 'BEARISH'
        ? 'SELL'
        : 'BUY';
  const expectedDir = effectiveDir === 'BUY' ? 'BULLISH' : 'BEARISH';

  let obDetail = 'Missing strong OB';
  let hasOrderBlock = false;
  for (const tf of ['M15', 'M5'] as Timeframe[]) {
    const ana = analyses[tf];
    const ob = ana?.orderBlocks.filter((o) => !o.mitigated && o.direction === expectedDir).slice(-1)[0];
    if (ob) {
      hasOrderBlock = true;
      obDetail = `${tf === 'H1' ? '1H' : tf.replace('M', '') + 'M'} ${expectedDir} OB ($${ob.bottom.toFixed(2)}–$${ob.top.toFixed(2)})`;
      break;
    }
  }

  let chochDetail = 'Missing BOS/CHoCH';
  let hasChoch = false;
  let hasBos = false;
  for (const tf of ['M15', 'M5', 'H1'] as Timeframe[]) {
    const ana = analyses[tf];
    if (!ana) continue;
    const choch = ana.structureBreaks.filter((b) => (b.type === 'CHoCH' || b.type === 'MSS') && b.direction === expectedDir).slice(-1)[0];
    if (choch) {
      hasChoch = true;
      chochDetail = `${tf === 'H1' ? '1H' : tf.replace('M', '') + 'M'} ${expectedDir} ${choch.type} @ $${choch.price.toFixed(2)}`;
      break;
    }
    if (ana.structureIntelligence?.mssDetected && ana.structureIntelligence.latestChoch?.toUpperCase().includes(expectedDir)) {
      hasChoch = true;
      chochDetail = `${tf === 'H1' ? '1H' : tf.replace('M', '') + 'M'} MSS/CHoCH (${expectedDir})`;
      break;
    }
    const bos = ana.structureBreaks.filter((b) => b.type === 'BOS' && b.direction === expectedDir).slice(-1)[0];
    if (bos && !hasBos) {
      hasBos = true;
      chochDetail = `${tf === 'H1' ? '1H' : tf.replace('M', '') + 'M'} ${expectedDir} BOS @ $${bos.price.toFixed(2)}`;
    }
  }
  const hasStructureBreak = hasChoch || hasBos;

  let fvgDetail = 'Missing FVG/iFVG';
  let hasFvg = false;
  for (const tf of ['M15', 'M5'] as Timeframe[]) {
    const ana = analyses[tf];
    const fvg = ana?.fvgs.filter((f) => (!f.filled || f.inverse) && f.direction === expectedDir).slice(-1)[0];
    if (fvg) {
      hasFvg = true;
      fvgDetail = `${tf === 'H1' ? '1H' : tf.replace('M', '') + 'M'} ${expectedDir} ${fvg.inverse ? 'iFVG' : 'FVG'} ($${fvg.bottom.toFixed(2)}–$${fvg.top.toFixed(2)})`;
      break;
    }
  }

  const hasLiquiditySweep = THREE_TFS.some((tf) =>
    Boolean(analyses[tf]?.liquidityLevels.some((l) => l.swept))
  );
  const hasOteZone = Boolean(
    analyses.M15?.oteZone?.inOteZone || analyses.M5?.oteZone?.inOteZone
  );

  const smcModule = analyzeSmcModule(analyses, opts?.now);
  const ictModule = analyzeIctModule(
    analyses,
    opts?.h1Candles ?? [],
    opts?.sessions,
    opts?.now ? new Date(opts.now) : new Date()
  );
  const inKillZone = Boolean(ictModule.killZone?.isActive);
  const inSilverBullet = Boolean(
    ictModule.setups?.some((s) => s.key === 'SILVER_BULLET_24_7' && s.detected)
  );

  const frequencyMode: SignalFrequencyMode = opts?.frequencyMode ?? 'BALANCED';
  const missing: Array<'OB' | 'CHoCH' | 'FVG'> = [];
  if (!hasOrderBlock) missing.push('OB');
  if (!hasStructureBreak) missing.push('CHoCH');
  if (!hasFvg) missing.push('FVG');

  const hasZoneOverlap = hasOrderBlock && hasFvg;
  const independentZoneValid =
    frequencyMode === 'ACTIVE_SCANNING' || inKillZone || inSilverBullet
      ? hasStructureBreak || hasOrderBlock || hasFvg || hasLiquiditySweep
      : hasStructureBreak && (hasOrderBlock || hasFvg);
  const passed =
    (direction === 'BUY' || direction === 'SELL') &&
    (frequencyMode === 'CONSERVATIVE' ? missing.length === 0 : independentZoneValid);

  const kzTag = `${inKillZone ? ` · ${ictModule.killZone.activeKillZone.replace(/_/g, ' ')} ACTIVE` : ''}${inSilverBullet ? ' · SILVER BULLET 24/7' : ''}`;
  const summaryEn = passed
    ? `SMC + ICT Confirmed (${effectiveDir}${hasZoneOverlap ? ' · OB+FVG Overlap' : ''}${kzTag}): ${hasOrderBlock ? obDetail : hasFvg ? 'FVG/iFVG Independent' : 'Liquidity Sweep + Structure'} · ${chochDetail} · ${hasFvg ? fvgDetail : hasOrderBlock ? 'OB Independent' : 'Sweep Reversal'}${hasLiquiditySweep ? ' · Liq Sweep ✓' : ''}${hasOteZone ? ' · ICT OTE ✓' : ''}`
    : `SMC + ICT WAIT: Awaiting ${missing.join(' + ')} on 15M/5M (${obDetail} | ${chochDetail} | ${fvgDetail}).`;

  const summaryKm = passed
    ? `បញ្ជាក់ SMC + ICT (${effectiveDir}${kzTag})៖ ${obDetail} · ${chochDetail} · ${fvgDetail}`
    : `រង់ចាំ SMC + ICT (WAIT)៖ ខ្វះ ${missing.join(' + ')} លើ 15M/5M។`;

  return {
    strategy: 'SMC & ICT',
    direction,
    passed,
    hasOrderBlock,
    hasChoch: hasStructureBreak,
    hasFvg,
    hasLiquiditySweep,
    hasOteZone,
    missing,
    obDetail,
    chochDetail,
    fvgDetail,
    summaryEn,
    summaryKm,
    smcModule,
    ictModule,
  };
}
