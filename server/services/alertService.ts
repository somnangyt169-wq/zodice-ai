import { EventEmitter } from 'node:events';
import type { AlertRecord, AlertType } from '../../shared/types.js';
import type { AppDatabase } from '../db/database.js';

export class AlertService extends EventEmitter {
  private lastAlertKeys = new Map<string, number>();

  constructor(private readonly db: AppDatabase) {
    super();
  }

  public resetCache(): void {
    this.lastAlertKeys.clear();
  }

  public async trigger(
    type: AlertType,
    severity: AlertRecord['severity'],
    title: string,
    message: string,
    metadata?: Record<string, unknown>,
    dedupeWindowMs = 60000
  ): Promise<AlertRecord | null> {
    const key = `${type}:${title}`;
    const now = Date.now();
    const prev = this.lastAlertKeys.get(key);
    if (prev && now - prev < dedupeWindowMs) {
      return null;
    }
    this.lastAlertKeys.set(key, now);

    const alert: AlertRecord = {
      id: `alt_${now}_${Math.random().toString(36).slice(2, 8)}`,
      type,
      severity,
      title,
      message,
      timestamp: now,
      read: false,
      telegramSent: false,
      metadata,
    };

    const prefs = this.db.getPreferences();
    if (prefs.telegramEnabled && prefs.telegramBotToken && prefs.telegramChatId) {
      alert.telegramSent = await this.sendTelegram(
        prefs.telegramBotToken,
        prefs.telegramChatId,
        `[${severity}] ${title}\n${message}`
      );
    }

    this.db.saveAlert(alert);
    this.emit('alert', alert);
    return alert;
  }

  private async sendTelegram(token: string, chatId: string, text: string): Promise<boolean> {
    try {
      const res = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ chat_id: chatId, text }),
      });
      return res.ok;
    } catch {
      return false;
    }
  }
}
