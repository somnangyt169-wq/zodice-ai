export type AcousticAlertType =
  | 'BUY_SIGNAL'
  | 'SELL_SIGNAL'
  | 'TP_HIT'
  | 'SL_HIT'
  | 'FEED_WARNING';

const STORAGE_MUTE_KEY = 'zodice_acoustic_muted';
const STORAGE_VOL_KEY = 'zodice_acoustic_volume';

interface ToneStep {
  freq: number;
  start: number;
  duration: number;
  gain?: number;
  wave?: OscillatorType;
}

const ALERT_PATTERNS: Record<AcousticAlertType, ToneStep[]> = {
  // Ascending crystalline chord for validated BUY signal
  BUY_SIGNAL: [
    { freq: 523.25, start: 0, duration: 0.14, gain: 0.22, wave: 'triangle' },
    { freq: 659.25, start: 0.09, duration: 0.16, gain: 0.24, wave: 'triangle' },
    { freq: 783.99, start: 0.18, duration: 0.26, gain: 0.26, wave: 'sine' },
  ],
  // Descending crisp double pulse for validated SELL signal
  SELL_SIGNAL: [
    { freq: 587.33, start: 0, duration: 0.14, gain: 0.22, wave: 'triangle' },
    { freq: 440.0, start: 0.11, duration: 0.18, gain: 0.24, wave: 'triangle' },
    { freq: 349.23, start: 0.22, duration: 0.26, gain: 0.24, wave: 'sine' },
  ],
  // Bright uplifting arpeggio for Take Profit hit
  TP_HIT: [
    { freq: 659.25, start: 0, duration: 0.1, gain: 0.18, wave: 'sine' },
    { freq: 880.0, start: 0.08, duration: 0.12, gain: 0.2, wave: 'sine' },
    { freq: 1046.5, start: 0.16, duration: 0.28, gain: 0.24, wave: 'sine' },
  ],
  // Low muted double alert for Stop Loss hit
  SL_HIT: [
    { freq: 220.0, start: 0, duration: 0.18, gain: 0.26, wave: 'sawtooth' },
    { freq: 174.61, start: 0.16, duration: 0.28, gain: 0.22, wave: 'triangle' },
  ],
  // Soft subtle radar ping for feed/spread warning
  FEED_WARNING: [
    { freq: 493.88, start: 0, duration: 0.12, gain: 0.14, wave: 'sine' },
    { freq: 493.88, start: 0.18, duration: 0.12, gain: 0.1, wave: 'sine' },
  ],
};

class SoundAlertsService {
  private ctx: AudioContext | null = null;
  private muted: boolean;
  private volume: number;
  private lastPlayedAt = new Map<string, number>();

  constructor() {
    if (typeof window !== 'undefined') {
      this.muted = window.localStorage.getItem(STORAGE_MUTE_KEY) === 'true';
      const savedVol = Number(window.localStorage.getItem(STORAGE_VOL_KEY));
      this.volume = Number.isFinite(savedVol) && savedVol >= 0 && savedVol <= 1 ? savedVol : 0.6;
    } else {
      this.muted = false;
      this.volume = 0.6;
    }
  }

  private getContext(): AudioContext | null {
    if (typeof window === 'undefined') return null;
    if (!this.ctx) {
      const AudioCtor =
        window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtor) return null;
      try {
        this.ctx = new AudioCtor();
      } catch {
        return null;
      }
    }
    if (this.ctx.state === 'suspended') {
      void this.ctx.resume().catch(() => {
        // Ignore browser autoplay block until next user gesture
      });
    }
    return this.ctx;
  }

  public isMuted(): boolean {
    return this.muted;
  }

  public setMuted(muted: boolean): void {
    this.muted = muted;
    if (typeof window !== 'undefined') {
      window.localStorage.setItem(STORAGE_MUTE_KEY, String(muted));
    }
  }

  public getVolume(): number {
    return this.volume;
  }

  public setVolume(vol: number): void {
    const clamped = Math.max(0, Math.min(1, vol));
    this.volume = clamped;
    if (typeof window !== 'undefined') {
      window.localStorage.setItem(STORAGE_VOL_KEY, String(clamped));
    }
  }

  public play(type: AcousticAlertType, force = false): void {
    if (this.muted && !force) return;
    const now = Date.now();
    const prev = this.lastPlayedAt.get(type) ?? 0;
    if (!force && now - prev < 1500) return;
    this.lastPlayedAt.set(type, now);

    const ctx = this.getContext();
    if (!ctx) return;

    const steps = ALERT_PATTERNS[type];
    const t0 = ctx.currentTime + 0.01;
    const masterGain = ctx.createGain();
    masterGain.gain.setValueAtTime(Math.max(0.01, this.volume), t0);
    masterGain.connect(ctx.destination);

    for (const step of steps) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = step.wave || 'sine';
      osc.frequency.setValueAtTime(step.freq, t0 + step.start);

      const peak = step.gain ?? 0.2;
      gain.gain.setValueAtTime(0.0001, t0 + step.start);
      gain.gain.exponentialRampToValueAtTime(peak, t0 + step.start + 0.018);
      gain.gain.exponentialRampToValueAtTime(0.0001, t0 + step.start + step.duration);

      osc.connect(gain);
      gain.connect(masterGain);
      osc.start(t0 + step.start);
      osc.stop(t0 + step.start + step.duration + 0.02);
    }
  }
}

export const soundAlerts = new SoundAlertsService();
