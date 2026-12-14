import type { SignalRecord } from '../../shared/types.js';
import type { AppDatabase } from '../db/database.js';

export interface OutcomeEntry {
  id: string;
  signalId: string;
  direction: 'BUY' | 'SELL';
  outcome: 'WIN' | 'LOSS';
  session: 'ASIAN' | 'LONDON' | 'NEW YORK';
  confidenceScore: number;
  rrRealized: number;
  notes: string;
  recordedAt: number;
}

export interface LearningStats {
  totalRecorded: number;
  rightCount: number;
  wrongCount: number;
  winRate: number;
  buyRight: number;
  buyWrong: number;
  buyWinRate: number;
  sellRight: number;
  sellWrong: number;
  sellWinRate: number;
  adaptiveMinConfidence: number;
  activeLesson: string;
  recentEntries: OutcomeEntry[];
}

export function detectSessionFromTimestamp(tsMs: number): 'ASIAN' | 'LONDON' | 'NEW YORK' {
  const hourUtc = new Date(tsMs).getUTCHours();
  if (hourUtc >= 12 && hourUtc < 21) return 'NEW YORK';
  if (hourUtc >= 7 && hourUtc < 16) return 'LONDON';
  return 'ASIAN';
}

export class LearningEngine {
  constructor(private readonly db: AppDatabase) {}

  public recordOutcome(params: {
    signalId: string;
    direction: 'BUY' | 'SELL';
    outcome: 'WIN' | 'LOSS';
    confidenceScore?: number;
    rrRealized?: number;
    notes?: string;
    recordedAt?: number;
  }): OutcomeEntry {
    const now = params.recordedAt ?? Date.now();
    const entry: OutcomeEntry = {
      id: `lrn_${params.signalId}`,
      signalId: params.signalId,
      direction: params.direction,
      outcome: params.outcome,
      session: detectSessionFromTimestamp(now),
      confidenceScore: params.confidenceScore ?? 70,
      rrRealized: params.rrRealized ?? (params.outcome === 'WIN' ? 1.5 : -1.0),
      notes:
        params.notes ||
        `${params.direction} entry marked ${params.outcome === 'WIN' ? 'RIGHT (WIN)' : 'WRONG (LOSS)'}`,
      recordedAt: now,
    };

    this.db.saveLearningOutcome(entry);
    return entry;
  }

  public recordFromSignalStatus(sig: SignalRecord): OutcomeEntry | null {
    if (sig.decision !== 'BUY' && sig.decision !== 'SELL') return null;
    if (
      sig.status !== 'TP1 HIT' &&
      sig.status !== 'TP2 HIT' &&
      sig.status !== 'TP3 HIT' &&
      sig.status !== 'STOP LOSS HIT'
    ) {
      return null;
    }
    const outcome: 'WIN' | 'LOSS' =
      sig.status === 'STOP LOSS HIT' ? 'LOSS' : 'WIN';
    const rr =
      sig.status === 'TP3 HIT'
        ? sig.rr3
        : sig.status === 'TP2 HIT'
          ? sig.rr2
          : sig.status === 'TP1 HIT'
            ? sig.rr1
            : -1.0;

    return this.recordOutcome({
      signalId: sig.id,
      direction: sig.decision,
      outcome,
      confidenceScore: sig.confidenceScore,
      rrRealized: rr,
      notes: `${sig.symbol} auto-recorded (${sig.status}) · SL=${sig.slMethod ?? 'ADAPTIVE'} · TP=${sig.tpMethod ?? 'STRUCTURE'}`,
    });
  }

  public getAdaptiveAdjustment(
    direction: 'BUY' | 'SELL',
    now = Date.now()
  ): { requiredConfidence: number; note: string | null } {
    const all = this.db.getLearningOutcomes(200);
    const session = detectSessionFromTimestamp(now);
    const matching = all.filter(
      (e) => e.direction === direction && e.session === session
    );

    if (matching.length < 10) {
      return {
        requiredConfidence: 65,
        note:
          matching.length >= 3
            ? `Sample size ${matching.length} < 10 for ${direction} (${session}) — holding baseline threshold until statistical significance.`
            : null,
      };
    }

    const wins = matching.filter((e) => e.outcome === 'WIN').length;
    const wr = Math.round((wins / matching.length) * 100);

    if (wr < 45) {
      return {
        requiredConfidence: 78,
        note: `Adaptive Learning Caution: ${direction} in ${session} session has ${wr}% accuracy (${wins}/${matching.length}); raising minimum confluence to 78/100.`,
      };
    }

    if (wr >= 70) {
      return {
        requiredConfidence: 65,
        note: `Adaptive Learning Confirmed: ${direction} in ${session} session has ${wr}% accuracy (${wins}/${matching.length}).`,
      };
    }

    return { requiredConfidence: 65, note: null };
  }

  public getStats(): LearningStats {
    const all = this.db.getLearningOutcomes(200);
    const wins = all.filter((e) => e.outcome === 'WIN');
    const losses = all.filter((e) => e.outcome === 'LOSS');

    const buyAll = all.filter((e) => e.direction === 'BUY');
    const buyRight = buyAll.filter((e) => e.outcome === 'WIN').length;
    const buyWrong = buyAll.filter((e) => e.outcome === 'LOSS').length;

    const sellAll = all.filter((e) => e.direction === 'SELL');
    const sellRight = sellAll.filter((e) => e.outcome === 'WIN').length;
    const sellWrong = sellAll.filter((e) => e.outcome === 'LOSS').length;

    const winRate = all.length > 0 ? Math.round((wins.length / all.length) * 100) : 0;
    const buyWinRate = buyAll.length > 0 ? Math.round((buyRight / buyAll.length) * 100) : 0;
    const sellWinRate = sellAll.length > 0 ? Math.round((sellRight / sellAll.length) * 100) : 0;

    const activeLesson =
      all.length === 0
        ? 'No BUY/SELL outcomes recorded yet. Mark entries RIGHT or WRONG to train ZODICE adaptive filters.'
        : winRate < 50
          ? `Recorded Win Rate is ${winRate}% (${wins.length}R/${losses.length}W). ZODICE is tightening confluence filters to protect capital.`
          : `Recorded Win Rate is ${winRate}% (${wins.length} right / ${losses.length} wrong). BUY ${buyWinRate}% | SELL ${sellWinRate}%.`;

    return {
      totalRecorded: all.length,
      rightCount: wins.length,
      wrongCount: losses.length,
      winRate,
      buyRight,
      buyWrong,
      buyWinRate,
      sellRight,
      sellWrong,
      sellWinRate,
      adaptiveMinConfidence: winRate > 0 && winRate < 45 ? 75 : 65,
      activeLesson,
      recentEntries: all.slice(0, 15),
    };
  }
}
