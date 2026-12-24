import { EventEmitter } from 'node:events';
import type { AlertRecord, AlertType } from '../../shared/types.js';
import {
  SIGNAL_DEDUP_WINDOW_MS,
  extractAlertAssetPair,
  extractAlertSignalId,
} from '../../shared/signalDeduplication.js';
import type { AppDatabase } from '../db/database.js';
import {
  formatAlertForTelegram,
  resolveTelegramConfig,
  sendTelegramMessage,
} from './telegramService.js';

interface AlertDedupFingerprint {
  id: string;
  signalId: string;
  pair: string;
  type: AlertType;
  title: string;
  timestamp: number;
  processedAt: number;
}

export class AlertService extends EventEmitter {
  private lastAlertKeys = new Map<string, number>();
  private recentFingerprints: AlertDedupFingerprint[] = [];

  constructor(private readonly db: AppDatabase) {
    super();
  }

  public resetCache(): void {
    this.lastAlertKeys.clear();
    this.recentFingerprints = [];
  }

  private pruneFingerprints(now: number, maxWindowMs: number): void {
    const cutoff = now - Math.max(SIGNAL_DEDUP_WINDOW_MS, maxWindowMs);
    this.recentFingerprints = this.recentFingerprints.filter((f) => f.processedAt >= cutoff);
    if (this.recentFingerprints.length > 500) {
      this.recentFingerprints = this.recentFingerprints.slice(this.recentFingerprints.length - 500);
    }
  }

  public async trigger(
    type: AlertType,
    severity: AlertRecord['severity'],
    title: string,
    message: string,
    metadata?: Record<string, unknown>,
    dedupeWindowMs = SIGNAL_DEDUP_WINDOW_MS,
    dedupeKey?: string,
    customId?: string
  ): Promise<AlertRecord | null> {
    const key = dedupeKey || customId || `${type}:${title}`;
    const now = Date.now();
    const effectiveWindowMs = Math.max(SIGNAL_DEDUP_WINDOW_MS, dedupeWindowMs);
    const prev = this.lastAlertKeys.get(key);
    if (prev && now - prev < dedupeWindowMs) {
      return null;
    }

    const alertId = customId || `alt_${now}_${Math.random().toString(36).slice(2, 8)}`;
    const draftAlert: Partial<AlertRecord> = { id: alertId, type, title, message, metadata };
    const signalId = extractAlertSignalId(draftAlert);
    const pair = extractAlertAssetPair(draftAlert);
    const metaTs =
      typeof metadata?.signalTimestamp === 'number' && Number.isFinite(metadata.signalTimestamp)
        ? metadata.signalTimestamp
        : typeof metadata?.timestamp === 'number' && Number.isFinite(metadata.timestamp)
          ? metadata.timestamp
          : now;

    this.pruneFingerprints(now, effectiveWindowMs);

    const isDuplicateFingerprint = this.recentFingerprints.some((fp) => {
      const processedAge = now - fp.processedAt;
      if (processedAge < -SIGNAL_DEDUP_WINDOW_MS || processedAge > SIGNAL_DEDUP_WINDOW_MS) {
        return false;
      }
      const tsDelta = Math.abs(metaTs - fp.timestamp);
      if (tsDelta > SIGNAL_DEDUP_WINDOW_MS) {
        return false;
      }
      if (fp.id === alertId && fp.type === type) return true;
      if (
        signalId &&
        fp.signalId === signalId &&
        fp.type === type &&
        (!pair || !fp.pair || fp.pair === pair)
      ) {
        return true;
      }
      if (
        (type === 'NEW_BUY' || type === 'NEW_SELL') &&
        fp.type === type &&
        pair &&
        fp.pair === pair
      ) {
        return true;
      }
      return false;
    });

    if (isDuplicateFingerprint) {
      return null;
    }

    this.lastAlertKeys.set(key, now);
    this.recentFingerprints.push({
      id: alertId,
      signalId,
      pair,
      type,
      title,
      timestamp: metaTs,
      processedAt: now,
    });

    const alert: AlertRecord = {
      id: alertId,
      type,
      severity,
      title,
      message,
      timestamp: now,
      read: false,
      telegramSent: false,
      metadata,
    };

    // Persist and broadcast over WebSocket IMMEDIATELY (zero delay) so UI never waits on Telegram
    this.db.saveAlert(alert);
    this.emit('alert', alert);

    const prefs = this.db.getPreferences();
    const tgConfig = resolveTelegramConfig(prefs);
    if (tgConfig.configured && tgConfig.enabled) {
      const linkedSignal = signalId
        ? this.db.getSignals(50, 'XAUUSD', false).find((s) => s.id === signalId) ?? null
        : null;
      const formattedText = formatAlertForTelegram(alert, linkedSignal);
      void sendTelegramMessage({
        botToken: tgConfig.botToken,
        chatId: tgConfig.chatId,
        text: formattedText,
        parseMode: 'HTML',
        timeoutMs: 6000,
      }).then((result) => {
        if (result.ok) {
          alert.telegramSent = true;
          this.db.saveAlert(alert);
        }
      });
    }

    return alert;
  }
}
