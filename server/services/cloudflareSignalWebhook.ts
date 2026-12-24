import crypto from 'node:crypto';
import type { SignalRecord } from '../../shared/types.js';
import { SIGNAL_DEDUP_WINDOW_MS, SignalDeduplicator } from '../../shared/signalDeduplication.js';

export const DEFAULT_CLOUDFLARE_SIGNAL_WEBHOOK_URL =
  'https://zodice.zodice.workers.dev/api/signals/webhook';

export interface CloudflareWebhookPushStatus {
  enabled: boolean;
  targetUrl: string;
  signed: boolean;
  pushCount: number;
  lastPushAt: number | null;
  lastSignalId: string | null;
  lastHttpStatus: number | null;
  lastError: string | null;
}

function isSafeWebhookUrl(rawUrl: string): boolean {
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

/**
 * Immediately transmits CONFIRMED XAUUSD signals (complete SignalRecord payload)
 * to the Cloudflare Worker webhook for instant D1 database synchronization.
 * Bypasses any subsequent engine disagreement checks.
 */
export class CloudflareSignalWebhookService {
  private readonly pushedSignalIds = new Set<string>();
  private readonly signalDeduplicator = new SignalDeduplicator(SIGNAL_DEDUP_WINDOW_MS);
  private pushCount = 0;
  private lastPushAt: number | null = null;
  private lastSignalId: string | null = null;
  private lastHttpStatus: number | null = null;
  private lastError: string | null = null;

  public getTargetUrl(): string {
    return (
      process.env.CLOUDFLARE_SIGNAL_WEBHOOK_URL?.trim() ||
      DEFAULT_CLOUDFLARE_SIGNAL_WEBHOOK_URL
    );
  }

  public getSecret(): string | null {
    return (
      process.env.CLOUDFLARE_WEBHOOK_SECRET?.trim() ||
      process.env.AI_WEBHOOK_SECRET?.trim() ||
      null
    );
  }

  public isEnabled(): boolean {
    if (process.env.CLOUDFLARE_SIGNAL_WEBHOOK_DISABLED === 'true') return false;
    const url = this.getTargetUrl();
    return Boolean(url && isSafeWebhookUrl(url));
  }

  public getStatus(): CloudflareWebhookPushStatus {
    return {
      enabled: this.isEnabled(),
      targetUrl: this.getTargetUrl(),
      signed: Boolean(this.getSecret()),
      pushCount: this.pushCount,
      lastPushAt: this.lastPushAt,
      lastSignalId: this.lastSignalId,
      lastHttpStatus: this.lastHttpStatus,
      lastError: this.lastError,
    };
  }

  public resetCache(): void {
    this.pushedSignalIds.clear();
    this.signalDeduplicator.reset();
  }

  public verifyInboundSignature(rawBody: string, signatureHeader?: string): boolean {
    const secret = this.getSecret();
    if (!secret) return true;
    if (!signatureHeader) return false;
    const cleanSig = signatureHeader.replace(/^sha256=/i, '').trim().toLowerCase();
    const expected = crypto.createHmac('sha256', secret).update(rawBody).digest('hex');
    const a = Buffer.from(cleanSig, 'utf8');
    const b = Buffer.from(expected, 'utf8');
    if (a.length !== b.length) return false;
    return crypto.timingSafeEqual(a, b);
  }

  public async pushConfirmedSignal(
    signal: SignalRecord
  ): Promise<{ ok: boolean; status: number | null; skipped?: boolean; error?: string }> {
    if (signal.symbol !== 'XAUUSD' || signal.status !== 'CONFIRMED') {
      return { ok: false, status: null, skipped: true };
    }
    if (signal.decision !== 'BUY' && signal.decision !== 'SELL') {
      return { ok: false, status: null, skipped: true };
    }
    if (!this.isEnabled()) {
      return { ok: false, status: null, skipped: true, error: 'Webhook disabled or unsafe URL' };
    }
    if (this.pushedSignalIds.has(signal.id)) {
      return { ok: true, status: 200, skipped: true };
    }
    const dedupCheck = this.signalDeduplicator.checkAndRecord(signal);
    if (dedupCheck.isDuplicate) {
      return { ok: true, status: 200, skipped: true };
    }

    const targetUrl = this.getTargetUrl();
    const secret = this.getSecret();
    const payload = {
      event: 'SIGNAL_CONFIRMED',
      symbol: signal.symbol,
      status: signal.status,
      bypassDisagreementChecks: true,
      sentAt: Date.now(),
      source: 'ZODICE_NODE_ENGINE',
      signal,
    };
    const body = JSON.stringify(payload);
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      'User-Agent': 'ZodiceAI-Webhook/2.0',
    };
    if (secret) {
      const sig = crypto.createHmac('sha256', secret).update(body).digest('hex');
      headers['x-zodice-signature'] = `sha256=${sig}`;
    }

    // Reserve ID before network request to prevent parallel duplicate sends
    this.pushedSignalIds.add(signal.id);
    if (this.pushedSignalIds.size > 500) {
      const oldest = this.pushedSignalIds.values().next().value;
      if (oldest) this.pushedSignalIds.delete(oldest);
    }

    let lastErr: string | null = null;
    for (let attempt = 0; attempt < 2; attempt++) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 6000);
      try {
        const res = await fetch(targetUrl, {
          method: 'POST',
          headers,
          body,
          signal: controller.signal,
        });
        clearTimeout(timer);
        this.lastHttpStatus = res.status;
        if (res.ok) {
          this.pushCount += 1;
          this.lastPushAt = Date.now();
          this.lastSignalId = signal.id;
          this.lastError = null;
          return { ok: true, status: res.status };
        }
        lastErr = `HTTP ${res.status}`;
        if (res.status < 500 && attempt === 0) break;
      } catch (err) {
        clearTimeout(timer);
        lastErr = err instanceof Error ? err.message : 'Webhook push failed';
      }
      if (attempt === 0) {
        await new Promise((r) => setTimeout(r, 250));
      }
    }

    // Allow retry on a future confirmation if push failed completely
    this.pushedSignalIds.delete(signal.id);
    this.lastError = lastErr;
    return { ok: false, status: this.lastHttpStatus, error: lastErr ?? 'Webhook push failed' };
  }
}
