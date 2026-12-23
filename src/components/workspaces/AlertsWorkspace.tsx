import React, { useEffect, useRef, useState } from 'react';
import { Bell, CheckCheck, Play, Send, Volume2, VolumeX } from 'lucide-react';
import type { AlertRecord } from '../../../shared/types';
import { api } from '../../services/api';
import {
  ALERT_SOUND_PRESETS,
  soundAlerts,
  type AcousticAlertType,
} from '../../services/soundAlerts';
import { useTranslation } from '../../i18n/LanguageContext';

interface Props {
  alerts: AlertRecord[];
  onReload: () => void;
  onAlertCreated?: (alert: AlertRecord) => void;
  soundMuted?: boolean;
  onToggleSound?: () => void;
}

export const AlertsWorkspace: React.FC<Props> = ({
  alerts,
  onReload,
  onAlertCreated,
  soundMuted,
  onToggleSound,
}) => {
  const { dict } = useTranslation();
  const [localMuted, setLocalMuted] = useState<boolean>(() => soundAlerts.isMuted());
  const [volume, setVolume] = useState<number>(() => Math.round(soundAlerts.getVolume() * 100));
  const [activeTone, setActiveTone] = useState<AcousticAlertType | null>(null);
  const [testingAll, setTestingAll] = useState(false);
  const [testTitle, setTestTitle] = useState('Cloudflare D1 Alert Test — XAUUSD');
  const [testMessage, setTestMessage] = useState(
    'Test alert verified in database and pushed live via WebSocket.'
  );
  const [testSeverity, setTestSeverity] = useState<AlertRecord['severity']>('SUCCESS');
  const [sendingTest, setSendingTest] = useState(false);
  const [testResult, setTestResult] = useState<{
    tone: 'success' | 'warning' | 'error';
    text: string;
  } | null>(null);
  const timersRef = useRef<number[]>([]);

  const isMuted = soundMuted ?? localMuted;

  useEffect(() => {
    return () => {
      for (const id of timersRef.current) {
        window.clearTimeout(id);
      }
      timersRef.current = [];
    };
  }, []);

  const clearTimers = () => {
    for (const id of timersRef.current) {
      window.clearTimeout(id);
    }
    timersRef.current = [];
  };

  const handleToggleMute = () => {
    if (onToggleSound) {
      onToggleSound();
      return;
    }
    const nextMuted = !localMuted;
    setLocalMuted(nextMuted);
    soundAlerts.setMuted(nextMuted);
    if (!nextMuted) {
      soundAlerts.play('BUY_SIGNAL', true);
    }
  };

  const handleVolumeChange = (nextPct: number) => {
    setVolume(nextPct);
    soundAlerts.setVolume(nextPct / 100);
  };

  const handlePlayTone = (type: AcousticAlertType) => {
    clearTimers();
    setTestingAll(false);
    setActiveTone(type);
    soundAlerts.play(type, true);
    const id = window.setTimeout(() => setActiveTone(null), 650);
    timersRef.current.push(id);
  };

  const handleTestAll = () => {
    clearTimers();
    setTestingAll(true);
    ALERT_SOUND_PRESETS.forEach((preset, idx) => {
      const startId = window.setTimeout(() => {
        setActiveTone(preset.type);
        soundAlerts.play(preset.type, true);
      }, idx * 800);
      timersRef.current.push(startId);
    });
    const endId = window.setTimeout(() => {
      setActiveTone(null);
      setTestingAll(false);
    }, ALERT_SOUND_PRESETS.length * 800 + 200);
    timersRef.current.push(endId);
  };

  const handleMarkAll = async () => {
    await api.markAlertsRead();
    onReload();
  };

  const handleSendTestAlert = async () => {
    setSendingTest(true);
    setTestResult(null);
    try {
      const res = await api.sendTestAlert({
        title: testTitle.trim() || undefined,
        message: testMessage.trim() || undefined,
        severity: testSeverity,
        type:
          testSeverity === 'CRITICAL'
            ? 'HIGH_IMPACT_NEWS'
            : testSeverity === 'WARNING'
              ? 'SPREAD_WARNING'
              : 'NEW_BUY',
      });
      if (res.alert && onAlertCreated) {
        onAlertCreated(res.alert);
      }
      if (res.d1QuotaExceeded || !res.persistedToD1) {
        setTestResult({
          tone: 'warning',
          text: res.d1QuotaExceeded
            ? `Saved to Durable Object backup (D1 daily write limit reached — resets 00:00 UTC)`
            : `Saved to ${res.storage} (${res.alert.id})`,
        });
      } else {
        setTestResult({
          tone: 'success',
          text: `Saved to ${res.storage} (${res.alert.id})`,
        });
        onReload();
      }
    } catch (err) {
      setTestResult({
        tone: 'error',
        text: err instanceof Error ? err.message : 'Failed to send test alert.',
      });
    } finally {
      setSendingTest(false);
    }
  };

  return (
    <div className="space-y-4">
      <div className="zodice-card flex flex-wrap items-center justify-between gap-3 p-4">
        <div className="flex items-center gap-2">
          <Bell className="h-5 w-5 text-gold" />
          <div>
            <h2 className="text-sm font-bold text-white">{dict.nav.alerts}</h2>
            <p className="text-xs text-slate-400">
              {dict.common.sourceTradingViewOnly}
            </p>
          </div>
        </div>
        <button
          onClick={handleMarkAll}
          className="zodice-btn-ghost min-h-[48px] px-3 py-1.5 text-xs"
        >
          <CheckCheck className="h-3.5 w-3.5" /> Mark All Read
        </button>
      </div>

      {/* Database / D1 Test Alert Message Sender */}
      <div className="zodice-card space-y-3 p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-bold text-white">Test Alert Message (D1 / Database)</h3>
            <p className="text-xs text-slate-400">
              Write a test alert row to the database and broadcast it live over WebSocket
            </p>
          </div>
          {testResult && (
            <span
              className={`rounded-lg border px-2.5 py-1 text-[11px] font-medium ${
                testResult.tone === 'success'
                  ? 'border-emerald-400/35 bg-emerald-500/10 text-emerald-300'
                  : testResult.tone === 'warning'
                    ? 'border-amber-400/40 bg-amber-500/10 text-amber-200'
                    : 'border-rose-400/35 bg-rose-500/10 text-rose-300'
              }`}
            >
              {testResult.text}
            </span>
          )}
        </div>
        <div className="grid grid-cols-1 gap-2.5 md:grid-cols-4">
          <input
            type="text"
            value={testTitle}
            onChange={(e) => setTestTitle(e.target.value)}
            placeholder="Alert title"
            className="min-h-[42px] rounded-xl border border-white/[0.12] bg-black/30 px-3 text-xs text-white placeholder-slate-500 outline-none focus:border-cyan-400/60 md:col-span-2"
          />
          <select
            value={testSeverity}
            onChange={(e) => setTestSeverity(e.target.value as AlertRecord['severity'])}
            className="min-h-[42px] rounded-xl border border-white/[0.12] bg-black/40 px-3 text-xs text-white outline-none focus:border-cyan-400/60"
          >
            <option value="SUCCESS">SUCCESS</option>
            <option value="INFO">INFO</option>
            <option value="WARNING">WARNING</option>
            <option value="CRITICAL">CRITICAL</option>
          </select>
          <button
            type="button"
            disabled={sendingTest}
            onClick={handleSendTestAlert}
            className="inline-flex min-h-[42px] items-center justify-center gap-2 rounded-xl border border-gold/40 bg-gold/15 px-4 text-xs font-semibold text-gold transition hover:bg-gold/25 disabled:opacity-50"
          >
            <Send className="h-3.5 w-3.5" />
            {sendingTest ? 'Sending...' : 'Send Test Alert'}
          </button>
        </div>
        <textarea
          rows={2}
          value={testMessage}
          onChange={(e) => setTestMessage(e.target.value)}
          placeholder="Test alert message..."
          className="w-full rounded-xl border border-white/[0.12] bg-black/30 px-3 py-2 text-xs text-white placeholder-slate-500 outline-none focus:border-cyan-400/60"
        />
      </div>

      {/* Acoustic Alert Sound Tester */}
      <div className="zodice-card space-y-4 p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            {isMuted ? (
              <VolumeX className="h-5 w-5 text-slate-400" />
            ) : (
              <Volume2 className="h-5 w-5 text-cyan-300" />
            )}
            <div>
              <h3 className="text-sm font-bold text-white">Alert Sound Test</h3>
              <p className="text-xs text-slate-400">
                Preview chimes and set alert volume (plays even when muted)
              </p>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={handleToggleMute}
              className={`zodice-btn-ghost min-h-[48px] px-3.5 text-xs ${
                isMuted ? 'text-slate-300' : 'border-cyan-400/35 text-cyan-200'
              }`}
            >
              {isMuted ? <VolumeX className="h-4 w-4" /> : <Volume2 className="h-4 w-4" />}
              {isMuted ? 'Sound Off' : 'Sound On'}
            </button>
            <button
              type="button"
              onClick={handleTestAll}
              className="inline-flex min-h-[48px] items-center justify-center gap-2 rounded-xl border border-cyan-400/40 bg-cyan-400/15 px-4 text-xs font-semibold text-cyan-100 transition hover:bg-cyan-400/25 active:scale-[0.98]"
            >
              <Play className="h-4 w-4" />
              {testingAll ? 'Playing All...' : 'Test All Sounds'}
            </button>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-3 rounded-xl border border-white/[0.08] bg-white/[0.03] px-3.5 py-2.5">
          <label
            htmlFor="zodice-alert-volume"
            className="text-xs font-semibold text-slate-300 whitespace-nowrap"
          >
            Volume
          </label>
          <input
            id="zodice-alert-volume"
            type="range"
            min={0}
            max={100}
            step={5}
            value={volume}
            onChange={(e) => handleVolumeChange(Number(e.target.value))}
            className="h-2 min-w-[140px] flex-1 cursor-pointer accent-cyan-400"
          />
          <span className="w-10 text-right font-mono text-xs font-bold tabular-nums text-cyan-300">
            {volume}%
          </span>
        </div>

        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-5">
          {ALERT_SOUND_PRESETS.map((preset) => {
            const isPlaying = activeTone === preset.type;
            return (
              <button
                key={preset.type}
                type="button"
                onClick={() => handlePlayTone(preset.type)}
                className={`flex min-h-[48px] flex-col items-start justify-center rounded-xl border px-3.5 py-2.5 text-left transition active:scale-[0.98] ${
                  preset.toneClass
                } ${isPlaying ? 'ring-2 ring-white/60 scale-[1.01]' : ''}`}
              >
                <span className="flex w-full items-center justify-between gap-2 text-xs font-bold">
                  <span>{preset.label}</span>
                  <Play className={`h-3.5 w-3.5 shrink-0 ${isPlaying ? 'fill-current' : ''}`} />
                </span>
                <span className="mt-0.5 text-[11px] opacity-80">{preset.description}</span>
              </button>
            );
          })}
        </div>
      </div>

      <div className="space-y-2">
        {alerts.length === 0 ? (
          <div className="zodice-card p-6 text-center text-xs text-slate-400">
            {dict.common.noData}
          </div>
        ) : (
          alerts.map((a) => {
            const isSellAlert = a.type === 'NEW_SELL';
            return (
              <div
                key={a.id}
                className={`rounded-xl border p-3 text-xs backdrop-blur-md ${
                  isSellAlert
                    ? a.read
                      ? 'border-rose-400/25 bg-[rgba(13,19,38,0.58)] text-slate-300'
                      : 'border-rose-400/50 bg-rose-500/[0.08] text-slate-200'
                    : a.read
                      ? 'border-white/[0.08] bg-[rgba(13,19,38,0.55)] text-slate-400'
                      : 'border-gold/40 bg-[rgba(13,19,38,0.7)] text-slate-200'
                }`}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span
                      className={`rounded px-1.5 py-0.5 text-[10px] font-bold ${
                        isSellAlert
                          ? 'border zodice-badge-sell'
                          : a.severity === 'CRITICAL'
                            ? 'bg-bear/20 text-bear-bright'
                            : a.severity === 'WARNING'
                              ? 'bg-yellow-500/20 text-yellow-300'
                              : a.severity === 'SUCCESS'
                                ? 'bg-bull/20 text-bull-bright'
                                : 'bg-slate-800 text-slate-300'
                      }`}
                    >
                      {a.type}
                    </span>
                    <span className={`font-bold ${isSellAlert ? 'text-rose-300' : 'text-white'}`}>
                      {a.title}
                    </span>
                  </div>
                  <span className="font-mono text-[11px] text-slate-500">
                    {new Date(a.timestamp).toLocaleString()}
                  </span>
                </div>
                <p className="mt-1 text-slate-300">{a.message}</p>
              </div>
            );
          })
        )}
      </div>
    </div>
  );
};
