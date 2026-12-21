import crypto from 'node:crypto';
import type { SystemOverviewPayload, Timeframe } from '../../shared/types.js';

export type InstitutionalAiProvider = 'WEBHOOK' | 'OPENAI' | 'ANTHROPIC' | 'DETERMINISTIC';

export interface InstitutionalAiAnalysis {
  provider: InstitutionalAiProvider;
  model: string;
  generatedAt: number;
  headline: string;
  verdict: 'BUY' | 'SELL' | 'WAIT' | 'NO_TRADE';
  conviction: 'HIGH' | 'MODERATE' | 'LOW';
  executiveThesis: string;
  timeframeAlignment: Array<{
    timeframe: Timeframe;
    label: string;
    bias: string;
    note: string;
  }>;
  liquidityThesis: string;
  structuralInvalidation: string;
  executionGuidance: string;
  riskWarnings: string[];
  webhookForwarded: boolean;
}

export interface InstitutionalAiStatus {
  configuredProvider: InstitutionalAiProvider;
  webhookConfigured: boolean;
  openaiConfigured: boolean;
  anthropicConfigured: boolean;
  lastAnalysisAt: number | null;
  lastWebhookCallbackAt: number | null;
  model: string;
}

const TF_ORDER: Timeframe[] = ['H4', 'H1', 'M30', 'M15', 'M5'];
const TF_DISPLAY: Record<Timeframe, string> = {
  D1: '1D',
  H4: '4H',
  H1: '1H',
  M30: '30M',
  M15: '15M',
  M5: '5M',
  M1: '1M',
};

/**
 * Validates outbound webhook URLs against non-HTTP schemes and private/loopback/link-local hosts.
 */
function isSafeExternalWebhookUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return false;
    const host = parsed.hostname.toLowerCase();
    if (
      host === 'localhost' ||
      host === '127.0.0.1' ||
      host === '::1' ||
      host === '0.0.0.0' ||
      host === '169.254.169.254' ||
      host.endsWith('.local') ||
      host.endsWith('.internal')
    ) {
      return false;
    }
    const ipv4 = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
    if (ipv4) {
      const a = Number(ipv4[1]);
      const b = Number(ipv4[2]);
      if (a === 10 || a === 127 || a === 0) return false;
      if (a === 169 && b === 254) return false;
      if (a === 172 && b >= 16 && b <= 31) return false;
      if (a === 192 && b === 168) return false;
    }
    return true;
  } catch {
    return false;
  }
}

export class InstitutionalAiWebhookEngine {
  private lastAnalysis: InstitutionalAiAnalysis | null = null;
  private lastWebhookCallbackAt: number | null = null;

  public getStatus(): InstitutionalAiStatus {
    const webhookUrl = process.env.AI_WEBHOOK_URL?.trim() || '';
    const webhookConfigured = Boolean(webhookUrl && isSafeExternalWebhookUrl(webhookUrl));
    const openaiConfigured = Boolean(process.env.OPENAI_API_KEY?.trim());
    const anthropicConfigured = Boolean(process.env.ANTHROPIC_API_KEY?.trim());

    let configuredProvider: InstitutionalAiProvider = 'DETERMINISTIC';
    let model = 'local-smc-engine';
    if (webhookConfigured) {
      configuredProvider = 'WEBHOOK';
      model = 'external-ai-webhook';
    } else if (openaiConfigured) {
      configuredProvider = 'OPENAI';
      model = process.env.OPENAI_MODEL?.trim() || 'gpt-4o';
    } else if (anthropicConfigured) {
      configuredProvider = 'ANTHROPIC';
      model = process.env.ANTHROPIC_MODEL?.trim() || 'claude-3-5-sonnet-20241022';
    }

    return {
      configuredProvider,
      webhookConfigured,
      openaiConfigured,
      anthropicConfigured,
      lastAnalysisAt: this.lastAnalysis?.generatedAt ?? null,
      lastWebhookCallbackAt: this.lastWebhookCallbackAt,
      model,
    };
  }

  public getLatestAnalysis(): InstitutionalAiAnalysis | null {
    return this.lastAnalysis;
  }

  public verifyInboundSignature(rawBody: string, providedHeader: string | undefined): boolean {
    const secret = process.env.AI_WEBHOOK_SECRET?.trim();
    if (!secret) {
      // Allow inbound only when explicitly unconfigured in local preview; recommend setting AI_WEBHOOK_SECRET
      return true;
    }
    if (!providedHeader) return false;
    const expected = crypto.createHmac('sha256', secret).update(rawBody).digest('hex');
    const cleaned = providedHeader.replace(/^sha256=/i, '').trim();
    if (cleaned.length !== expected.length) return false;
    try {
      return crypto.timingSafeEqual(Buffer.from(cleaned, 'hex'), Buffer.from(expected, 'hex'));
    } catch {
      return false;
    }
  }

  public acceptWebhookCallback(payload: {
    headline?: string;
    verdict?: 'BUY' | 'SELL' | 'WAIT' | 'NO_TRADE';
    conviction?: 'HIGH' | 'MODERATE' | 'LOW';
    executiveThesis?: string;
    liquidityThesis?: string;
    structuralInvalidation?: string;
    executionGuidance?: string;
    riskWarnings?: string[];
    model?: string;
    overview: SystemOverviewPayload;
  }): InstitutionalAiAnalysis {
    const fallback = this.buildDeterministicAnalysis(payload.overview);
    const analysis: InstitutionalAiAnalysis = {
      provider: 'WEBHOOK',
      model: payload.model?.slice(0, 64) || 'external-ai-webhook',
      generatedAt: Date.now(),
      headline: payload.headline?.slice(0, 180) || fallback.headline,
      verdict: payload.verdict || fallback.verdict,
      conviction: payload.conviction || fallback.conviction,
      executiveThesis: payload.executiveThesis?.slice(0, 1200) || fallback.executiveThesis,
      timeframeAlignment: fallback.timeframeAlignment,
      liquidityThesis: payload.liquidityThesis?.slice(0, 600) || fallback.liquidityThesis,
      structuralInvalidation: payload.structuralInvalidation?.slice(0, 400) || fallback.structuralInvalidation,
      executionGuidance: payload.executionGuidance?.slice(0, 600) || fallback.executionGuidance,
      riskWarnings: Array.isArray(payload.riskWarnings)
        ? payload.riskWarnings.slice(0, 6).map((w) => String(w).slice(0, 220))
        : fallback.riskWarnings,
      webhookForwarded: true,
    };
    this.lastAnalysis = analysis;
    this.lastWebhookCallbackAt = analysis.generatedAt;
    return analysis;
  }

  public async analyze(overview: SystemOverviewPayload): Promise<InstitutionalAiAnalysis> {
    const fallback = this.buildDeterministicAnalysis(overview);
    const contextPacket = this.buildContextPacket(overview);
    const status = this.getStatus();

    if (status.webhookConfigured && process.env.AI_WEBHOOK_URL) {
      const remote = await this.callWebhook(process.env.AI_WEBHOOK_URL.trim(), contextPacket, fallback);
      if (remote) {
        this.lastAnalysis = remote;
        return remote;
      }
    }

    if (status.openaiConfigured && process.env.OPENAI_API_KEY) {
      const openaiRes = await this.callOpenAi(process.env.OPENAI_API_KEY.trim(), status.model, contextPacket, fallback);
      if (openaiRes) {
        this.lastAnalysis = openaiRes;
        return openaiRes;
      }
    }

    if (status.anthropicConfigured && process.env.ANTHROPIC_API_KEY) {
      const anthropicRes = await this.callAnthropic(
        process.env.ANTHROPIC_API_KEY.trim(),
        status.model,
        contextPacket,
        fallback
      );
      if (anthropicRes) {
        this.lastAnalysis = anthropicRes;
        return anthropicRes;
      }
    }

    this.lastAnalysis = fallback;
    return fallback;
  }

  private buildContextPacket(overview: SystemOverviewPayload) {
    return {
      symbol: 'XAUUSD',
      timestamp: Date.now(),
      livePrice: overview.tick?.bid ?? null,
      spreadPoints: overview.tick?.spreadPoints ?? null,
      feedStatus: overview.tvStatus.feedStatus,
      newsRisk: overview.newsRisk,
      macroBias: overview.macro.classification,
      latestDecision: overview.latestSignal?.decision ?? 'WAIT',
      confidenceScore: overview.latestSignal?.confidenceScore ?? 0,
      entryPrice: overview.latestSignal?.entryPrice ?? null,
      stopLoss: overview.latestSignal?.stopLoss ?? null,
      tp1: overview.latestSignal?.tp1 ?? null,
      tp2: overview.latestSignal?.tp2 ?? null,
      invalidationLevel: overview.latestSignal?.invalidationLevel ?? null,
      timeframes: TF_ORDER.map((tf) => ({
        timeframe: tf,
        trend: overview.analysis[tf]?.trend ?? 'UNKNOWN',
        bias: overview.analysis[tf]?.bias ?? 'WAIT',
        momentum: overview.analysis[tf]?.momentum ?? 'NEUTRAL',
        rsi14: overview.indicators[tf]?.rsi14 ?? null,
        atr: overview.indicators[tf]?.atr ?? null,
        adx: overview.indicators[tf]?.adx?.adx ?? null,
        orderBlocks: overview.analysis[tf]?.orderBlocks.filter((o) => !o.mitigated).length ?? 0,
        fvgs: overview.analysis[tf]?.fvgs.filter((f) => !f.filled).length ?? 0,
        lastBreak: overview.analysis[tf]?.structureBreaks.slice(-1)[0]?.type ?? null,
        summary: overview.analysis[tf]?.summary ?? 'No data',
      })),
    };
  }

  private async callWebhook(
    webhookUrl: string,
    packet: ReturnType<InstitutionalAiWebhookEngine['buildContextPacket']>,
    fallback: InstitutionalAiAnalysis
  ): Promise<InstitutionalAiAnalysis | null> {
    if (!isSafeExternalWebhookUrl(webhookUrl)) return null;
    try {
      const bodyStr = JSON.stringify({
        event: 'zodice.institutional_analysis.requested',
        payload: packet,
      });
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        'X-Zodice-Event': 'institutional_analysis',
      };
      const secret = process.env.AI_WEBHOOK_SECRET?.trim();
      if (secret) {
        const sig = crypto.createHmac('sha256', secret).update(bodyStr).digest('hex');
        headers['X-Zodice-Signature'] = `sha256=${sig}`;
      }
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 8000);
      const res = await fetch(webhookUrl, {
        method: 'POST',
        headers,
        body: bodyStr,
        signal: controller.signal,
      }).finally(() => clearTimeout(timeout));
      if (!res.ok) return null;
      const json = (await res.json()) as Partial<InstitutionalAiAnalysis>;
      return {
        ...fallback,
        provider: 'WEBHOOK',
        model: json.model || 'external-ai-webhook',
        generatedAt: Date.now(),
        headline: json.headline || fallback.headline,
        verdict: json.verdict || fallback.verdict,
        conviction: json.conviction || fallback.conviction,
        executiveThesis: json.executiveThesis || fallback.executiveThesis,
        liquidityThesis: json.liquidityThesis || fallback.liquidityThesis,
        structuralInvalidation: json.structuralInvalidation || fallback.structuralInvalidation,
        executionGuidance: json.executionGuidance || fallback.executionGuidance,
        riskWarnings: Array.isArray(json.riskWarnings) ? json.riskWarnings.slice(0, 6) : fallback.riskWarnings,
        webhookForwarded: true,
      };
    } catch {
      return null;
    }
  }

  private async callOpenAi(
    apiKey: string,
    model: string,
    packet: ReturnType<InstitutionalAiWebhookEngine['buildContextPacket']>,
    fallback: InstitutionalAiAnalysis
  ): Promise<InstitutionalAiAnalysis | null> {
    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 12000);
      const res = await fetch('https://api.openai.com/v1/chat/completions', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({
          model,
          temperature: 0.2,
          response_format: { type: 'json_object' },
          messages: [
            {
              role: 'system',
              content:
                'You are an institutional XAUUSD Smart Money Concepts analyst. Respond ONLY with valid JSON containing keys: headline, verdict (BUY|SELL|WAIT|NO_TRADE), conviction (HIGH|MODERATE|LOW), executiveThesis, liquidityThesis, structuralInvalidation, executionGuidance, riskWarnings (string[]). Use strictly the provided market data; never invent prices.',
            },
            {
              role: 'user',
              content: JSON.stringify(packet),
            },
          ],
        }),
        signal: controller.signal,
      }).finally(() => clearTimeout(timeout));
      if (!res.ok) return null;
      const data = (await res.json()) as {
        choices?: Array<{ message?: { content?: string } }>;
      };
      const raw = data.choices?.[0]?.message?.content;
      if (!raw) return null;
      const parsed = JSON.parse(raw) as Partial<InstitutionalAiAnalysis>;
      return {
        ...fallback,
        provider: 'OPENAI',
        model,
        generatedAt: Date.now(),
        headline: parsed.headline || fallback.headline,
        verdict: parsed.verdict || fallback.verdict,
        conviction: parsed.conviction || fallback.conviction,
        executiveThesis: parsed.executiveThesis || fallback.executiveThesis,
        liquidityThesis: parsed.liquidityThesis || fallback.liquidityThesis,
        structuralInvalidation: parsed.structuralInvalidation || fallback.structuralInvalidation,
        executionGuidance: parsed.executionGuidance || fallback.executionGuidance,
        riskWarnings: Array.isArray(parsed.riskWarnings) ? parsed.riskWarnings.slice(0, 6) : fallback.riskWarnings,
        webhookForwarded: false,
      };
    } catch {
      return null;
    }
  }

  private async callAnthropic(
    apiKey: string,
    model: string,
    packet: ReturnType<InstitutionalAiWebhookEngine['buildContextPacket']>,
    fallback: InstitutionalAiAnalysis
  ): Promise<InstitutionalAiAnalysis | null> {
    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 12000);
      const res = await fetch('https://api.anthropic.com/v1/messages', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-api-key': apiKey,
          'anthropic-version': '2023-06-01',
        },
        body: JSON.stringify({
          model,
          max_tokens: 700,
          system:
            'You are an institutional XAUUSD Smart Money Concepts analyst. Respond ONLY with a raw JSON object with keys: headline, verdict (BUY|SELL|WAIT|NO_TRADE), conviction (HIGH|MODERATE|LOW), executiveThesis, liquidityThesis, structuralInvalidation, executionGuidance, riskWarnings (string[]). Use strictly the provided market data; never invent prices.',
          messages: [{ role: 'user', content: JSON.stringify(packet) }],
        }),
        signal: controller.signal,
      }).finally(() => clearTimeout(timeout));
      if (!res.ok) return null;
      const data = (await res.json()) as {
        content?: Array<{ type?: string; text?: string }>;
      };
      const text = data.content?.find((c) => c.type === 'text')?.text;
      if (!text) return null;
      const jsonMatch = text.match(/\{[\s\S]*\}/);
      if (!jsonMatch) return null;
      const parsed = JSON.parse(jsonMatch[0]) as Partial<InstitutionalAiAnalysis>;
      return {
        ...fallback,
        provider: 'ANTHROPIC',
        model,
        generatedAt: Date.now(),
        headline: parsed.headline || fallback.headline,
        verdict: parsed.verdict || fallback.verdict,
        conviction: parsed.conviction || fallback.conviction,
        executiveThesis: parsed.executiveThesis || fallback.executiveThesis,
        liquidityThesis: parsed.liquidityThesis || fallback.liquidityThesis,
        structuralInvalidation: parsed.structuralInvalidation || fallback.structuralInvalidation,
        executionGuidance: parsed.executionGuidance || fallback.executionGuidance,
        riskWarnings: Array.isArray(parsed.riskWarnings) ? parsed.riskWarnings.slice(0, 6) : fallback.riskWarnings,
        webhookForwarded: false,
      };
    } catch {
      return null;
    }
  }

  private buildDeterministicAnalysis(overview: SystemOverviewPayload): InstitutionalAiAnalysis {
    const sig = overview.latestSignal;
    const decision = sig?.decision ?? 'WAIT';
    const isActionable = decision === 'BUY' || decision === 'SELL';
    const price = overview.tick?.bid;
    const tfAlignment = TF_ORDER.map((tf) => {
      const ana = overview.analysis[tf];
      const mod = overview.zodiceSummary?.timeframeModules?.[tf];
      return {
        timeframe: tf,
        label: TF_DISPLAY[tf],
        bias: mod?.outputLabel ?? ana?.bias ?? 'WAIT',
        note: ana?.summary || `${TF_DISPLAY[tf]} structure pending fresh candles`,
      };
    });

    const m15 = overview.analysis.M15;
    const liqCount = m15?.liquidityLevels?.length ?? 0;
    const sweptCount = m15?.liquidityLevels?.filter((l) => l.swept).length ?? 0;
    const obCount = m15?.orderBlocks?.filter((o) => !o.mitigated).length ?? 0;
    const fvgCount = m15?.fvgs?.filter((f) => !f.filled).length ?? 0;

    const conviction: InstitutionalAiAnalysis['conviction'] = !isActionable
      ? 'LOW'
      : (sig?.confidenceScore ?? 0) >= 82
        ? 'HIGH'
        : 'MODERATE';

    const invPrice =
      sig && sig.invalidationLevel > 0
        ? `$${sig.invalidationLevel.toFixed(2)}`
        : m15?.swings?.length
          ? `$${m15.swings[m15.swings.length - 1].price.toFixed(2)}`
          : 'Awaiting swing structure';

    return {
      provider: 'DETERMINISTIC',
      model: 'zodice-smc-local (configure AI_WEBHOOK_URL / OPENAI_API_KEY / ANTHROPIC_API_KEY for LLM)',
      generatedAt: Date.now(),
      headline: isActionable
        ? `Actionable ${decision} Setup Validated on XAUUSD @ ${price ? `$${price.toFixed(2)}` : '--'}`
        : `Stand Aside — 5-TF SMC Confluence Pending (4H → 1H → 30M → 15M → 5M)`,
      verdict: isActionable ? decision : overview.newsRisk === 'EXTREME' ? 'NO_TRADE' : 'WAIT',
      conviction,
      executiveThesis:
        sig?.explanation ||
        'ZODICE is continuously evaluating 4H swing context, 1H directional bias, 30M structure confirmation, 15M SMC setup zones, and 5M precision entry triggers.',
      timeframeAlignment: tfAlignment,
      liquidityThesis: `15M tracks ${liqCount} liquidity pool${liqCount === 1 ? '' : 's'} (${sweptCount} swept), ${obCount} unmitigated order block${obCount === 1 ? '' : 's'}, and ${fvgCount} open fair value gap${fvgCount === 1 ? '' : 's'}.`,
      structuralInvalidation: `Structural thesis invalidates on decisive break beyond ${invPrice}.`,
      executionGuidance: isActionable && sig
        ? `Execute ${sig.entryType} ${decision} around $${sig.entryPrice.toFixed(2)} with SL $${sig.stopLoss.toFixed(2)}, TP1 $${sig.tp1.toFixed(2)} (1:${sig.rr1}R), TP2 $${sig.tp2.toFixed(2)}. Move SL to breakeven after TP1.`
        : 'Capital preservation active: WAIT states are suppressed from the Signal History Ledger until all SMC validation gates align.',
      riskWarnings: [
        ...(overview.newsRisk === 'HIGH' || overview.newsRisk === 'EXTREME'
          ? [`Elevated USD economic event risk (${overview.newsRisk}).`]
          : []),
        ...(overview.tick && overview.tick.spreadPoints > 45
          ? [`Current spread (${overview.tick.spreadPoints} pts) is elevated.`]
          : []),
        ...(overview.tvStatus.feedStatus !== 'LIVE'
          ? [`Market feed status is ${overview.tvStatus.feedStatus}.`]
          : []),
      ],
      webhookForwarded: false,
    };
  }
}
