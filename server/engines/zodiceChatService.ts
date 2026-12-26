import type {
  EconomicEvent,
  IndicatorSnapshot,
  MacroAssessment,
  ScreenshotAnalysisResult,
  SignalRecord,
  TickData,
  Timeframe,
  TimeframeAnalysis,
  TradingViewStatus,
  UserPreferences,
  ZodiceDecisionSummary,
} from '../../shared/types.js';
import { fetchWithRetry } from '../../shared/resilience.js';

export interface ZodiceChatContext {
  tvStatus: TradingViewStatus;
  tick: TickData | null;
  analyses: Record<Timeframe, TimeframeAnalysis | null>;
  indicators: Record<Timeframe, IndicatorSnapshot | null>;
  latestSignal: SignalRecord | null;
  zodiceSummary: ZodiceDecisionSummary | null;
  events: EconomicEvent[];
  macro: MacroAssessment;
  newsRisk: 'LOW' | 'MEDIUM' | 'HIGH' | 'EXTREME';
}

export class ZodiceChatService {
  public async answerQuestion(
    question: string,
    ctx: ZodiceChatContext,
    prefs: UserPreferences
  ): Promise<{ answer: string; engine: 'ZODICE_LOCAL' | 'LOCAL_LLM' }> {
    const deterministic = this.buildDeterministicAnswer(question, ctx);

    if (prefs.localLlmUrl && prefs.localLlmModel) {
      try {
        const res = await fetchWithRetry(
          `${prefs.localLlmUrl.replace(/\/$/, '')}/v1/chat/completions`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              model: prefs.localLlmModel,
              messages: [
                {
                  role: 'system',
                  content:
                    'You are ZODICE — Smart XAUUSD Trading Intelligence. Only use facts provided in the context. Never invent prices or news.',
                },
                {
                  role: 'user',
                  content: `Context:\n${deterministic}\n\nUser Question: ${question}`,
                },
              ],
              temperature: 0.2,
            }),
          },
          { timeoutMs: 8000, retries: 1, baseDelayMs: 200, maxDelayMs: 1500 }
        );
        if (res.ok) {
          const data = (await res.json()) as {
            choices?: { message?: { content?: string } }[];
          };
          const content = data.choices?.[0]?.message?.content;
          if (content) {
            return { answer: content, engine: 'LOCAL_LLM' };
          }
        }
      } catch {
        // Fall back silently to ZODICE deterministic engine
      }
    }

    return { answer: deterministic, engine: 'ZODICE_LOCAL' };
  }

  private buildDeterministicAnswer(question: string, ctx: ZodiceChatContext): string {
    const q = question.toLowerCase();
    const { tvStatus, tick, analyses, indicators, latestSignal, events, macro } = ctx;

    const priceLine = tick
      ? `Live XAUUSD (${tvStatus.tvSymbol}): Bid ${tick.bid.toFixed(2)} / Ask ${tick.ask.toFixed(2)} (Spread ${tick.spread.toFixed(2)}) [${tvStatus.feedStatus}]`
      : `TradingView Status: ${tvStatus.feedStatus} (${tvStatus.state})`;

    if (q.includes('news') || q.includes('event') || q.includes('calendar')) {
      const upcoming = events.filter((e) => e.currency === 'USD').slice(0, 4);
      if (upcoming.length === 0) {
        return `${priceLine}\n\nNo USD economic events currently stored from Forex Factory.`;
      }
      const list = upcoming
        .map(
          (e) =>
            `- ${e.date} ${e.timeUtc} UTC | ${e.impact} | ${e.title} | Fcst: ${e.forecast ?? 'N/A'} | Prev: ${e.previous ?? 'N/A'} | Actual: ${e.actual ?? 'Pending'}`
        )
        .join('\n');
      return `${priceLine}\n\nTracked USD Events (News Risk: ${ctx.newsRisk}):\n${list}`;
    }

    if (q.includes('liquidity') || q.includes('resistance') || q.includes('support')) {
      const liq =
        analyses.M15?.liquidityLevels
          .slice(-5)
          .map((l) => `${l.label} (${l.swept ? 'SWEPT' : 'UNSWEPT'})`)
          .join(', ') || 'No liquidity levels calculated';
      const sr =
        analyses.H1?.srZones
          .slice(0, 4)
          .map((z) => `${z.type} ${z.bottom}-${z.top}`)
          .join(', ') || 'No S/R zones calculated';
      return `${priceLine}\n\n15M Liquidity Levels: ${liq}\n1H Key S/R Zones: ${sr}`;
    }

    if (q.includes('macro')) {
      return `${priceLine}\n\nMacro Classification: ${macro.classification}\nSummary: ${macro.summary}`;
    }

    if (q.includes('plan') || q.includes('signal') || q.includes('invalid')) {
      if (!latestSignal) {
        return `${priceLine}\n\nNo ZODICE signal generated yet.`;
      }
      return `${priceLine}\n\nLatest ZODICE Signal (${latestSignal.status}): ${latestSignal.decision}\n${latestSignal.explanation}`;
    }

    return `${priceLine}\n\n[ZODICE 6-Timeframe Intelligence Summary]\n- 4H (Macro): ${analyses.H4?.summary ?? 'Unavailable'}\n- 1H (Direction): ${analyses.H1?.summary ?? 'Unavailable'}\n- 30M (Structure): ${analyses.M30?.summary ?? 'Unavailable'}\n- 15M (Setup): ${analyses.M15?.summary ?? 'Unavailable'}\n- 5M (Entry): ${analyses.M5?.summary ?? 'Unavailable'}\n- 1M (Precision): ${analyses.M1?.summary ?? 'Unavailable'}\n- 15M RSI(14): ${indicators.M15?.rsi14 ?? 'N/A'} | ATR(14): ${indicators.M15?.atr ?? 'N/A'}\n- Decision: ${latestSignal ? `${latestSignal.decision} (${latestSignal.status})` : 'WAIT'}`;
  }

  public analyzeScreenshot(base64Data: string, fileName?: string): ScreenshotAnalysisResult {
    let width = 0;
    let height = 0;
    try {
      const clean = base64Data.replace(/^data:image\/\w+;base64,/, '');
      const buf = Buffer.from(clean, 'base64');
      if (buf.length > 24 && buf[0] === 0x89 && buf[1] === 0x50) {
        width = buf.readUInt32BE(16);
        height = buf.readUInt32BE(20);
      } else if (buf.length > 4 && buf[0] === 0xff && buf[1] === 0xd8) {
        let i = 2;
        while (i < buf.length - 9) {
          if (buf[i] === 0xff && (buf[i + 1] === 0xc0 || buf[i + 1] === 0xc2)) {
            height = buf.readUInt16BE(i + 5);
            width = buf.readUInt16BE(i + 7);
            break;
          }
          i += 2 + buf.readUInt16BE(i + 2);
        }
      }
    } catch {
      // Ignore parse error
    }

    const nameUpper = (fileName || '').toUpperCase();
    const detectedSymbol =
      nameUpper.includes('XAU') || nameUpper.includes('GOLD') ? 'XAUUSD' : null;
    const detectedTimeframe = nameUpper.includes('H4') || nameUpper.includes('4H')
      ? 'H4'
      : nameUpper.includes('H1')
        ? 'H1'
        : nameUpper.includes('M30') || nameUpper.includes('30M')
          ? 'M30'
          : nameUpper.includes('M15')
            ? 'M15'
            : nameUpper.includes('M5')
              ? 'M5'
              : nameUpper.includes('M1')
                ? 'M1'
                : null;

    return {
      detectedSymbol,
      detectedTimeframe,
      imageDimensions: { width, height },
      estimatedCandleBias: 'UNKNOWN',
      visibleColorRatio: { bullishPct: 0, bearishPct: 0 },
      detectedAnnotations: [
        width > 0 ? `Image decoded (${width}x${height}px)` : 'Image received',
      ],
      disclaimer:
        'VISUAL ESTIMATE ONLY — Not verified TradingView live data. Never invent prices or hidden levels outside the screenshot.',
      isVerifiedMarketData: false,
    };
  }
}
