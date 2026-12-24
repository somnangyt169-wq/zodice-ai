import React, { useEffect, useRef, useState } from 'react';
import { Bell, CheckCheck, Play, Volume2, VolumeX } from 'lucide-react';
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
  const timersRef = useRef<number[]>([]);

  const isMuted = soundMuted ?? localMuted;

  useEffect(() => {
    onReload();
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
                className={`rounded-xl border p-3 text-xs ${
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
