import React, { useEffect, useRef } from 'react';
import type { GalaxyAppearanceSettings } from '../../../shared/types';

export const DEFAULT_GALAXY_SETTINGS: GalaxyAppearanceSettings = {
  galaxyEnabled: true,
  starAnimation: true,
  particleAnimation: true,
  nebulaAnimation: true,
  animationIntensity: 'MEDIUM',
  brightness: 1.0,
  glowIntensity: 1.0,
  reducedMotion: false,
  layoutDensity: 'COMFORTABLE',
};

interface Star {
  x: number;
  y: number;
  r: number;
  baseAlpha: number;
  phase: number;
  twinkleSpeed: number;
  vx: number;
  vy: number;
  hue: string;
  layer: 1 | 2;
}

interface Props {
  settings?: GalaxyAppearanceSettings;
}

/**
 * Full-Screen Deep Space Galaxy & Rotating Black Hole Background:
 * - Rich dark radial gradient (#0d1226 -> #000000)
 * - 4-layer pure CSS radial-gradient twinkling starfield (xs, sm, md, lg)
 * - Dynamic glowing nebula cloud anchored in the center
 * - Distinct slowly rotating black hole with lensing crown, tilted accretion disk & event horizon
 * - Lightweight drifting cosmic dust canvas layer (respects reduced-motion & visibilitychange)
 */
export const GalaxyBackground: React.FC<Props> = ({ settings }) => {
  const cfg = settings ?? DEFAULT_GALAXY_SETTINGS;
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const glowVal = cfg.galaxyEnabled ? cfg.glowIntensity : 0.25;
    document.documentElement.style.setProperty('--zodice-glow', String(glowVal));
    document.documentElement.setAttribute(
      'data-density',
      cfg.layoutDensity === 'COMPACT' ? 'compact' : 'comfortable'
    );
    if (cfg.reducedMotion) {
      document.documentElement.classList.add('zodice-reduced-motion');
    } else {
      document.documentElement.classList.remove('zodice-reduced-motion');
    }
  }, [cfg]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !cfg.galaxyEnabled || !cfg.particleAnimation) return;

    const ctx = canvas.getContext('2d', { alpha: true });
    if (!ctx) return;

    const mediaQuery =
      typeof window.matchMedia === 'function'
        ? window.matchMedia('(prefers-reduced-motion: reduce)')
        : null;

    let isOsReduced = mediaQuery?.matches ?? false;
    const handleMediaChange = (e: MediaQueryListEvent) => {
      isOsReduced = e.matches;
    };
    mediaQuery?.addEventListener?.('change', handleMediaChange);

    let width = window.innerWidth;
    let height = window.innerHeight;
    const dpr = Math.min(window.devicePixelRatio || 1, 1.5);

    const resize = () => {
      width = window.innerWidth;
      height = window.innerHeight;
      canvas.width = Math.floor(width * dpr);
      canvas.height = Math.floor(height * dpr);
      canvas.style.width = `${width}px`;
      canvas.style.height = `${height}px`;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };
    resize();

    const intensityScale =
      cfg.animationIntensity === 'HIGH' ? 1.3 : cfg.animationIntensity === 'LOW' ? 0.6 : 1.0;

    const areaFactor = Math.min(1.25, Math.max(0.5, (width * height) / (1440 * 900)));
    const dustCount = Math.round(44 * areaFactor * intensityScale);

    const palette = [
      '226, 232, 240', // star white
      '196, 181, 253', // cosmic violet
      '103, 232, 249', // cyan glow
      '147, 197, 253', // electric blue
      '253, 224, 71',  // faint gold dust
    ];

    const particles: Star[] = [];
    for (let i = 0; i < dustCount; i++) {
      const isForeground = i % 3 === 0;
      particles.push({
        x: Math.random() * width,
        y: Math.random() * height,
        r: isForeground ? 1.3 + Math.random() * 1.4 : 0.8 + Math.random() * 0.9,
        baseAlpha: isForeground ? 0.22 + Math.random() * 0.3 : 0.18 + Math.random() * 0.26,
        phase: Math.random() * Math.PI * 2,
        twinkleSpeed: 0.45 + Math.random() * 0.95,
        vx: (Math.random() - 0.5) * (isForeground ? 6.0 : 2.8),
        vy: -1.4 - Math.random() * (isForeground ? 4.2 : 2.0),
        hue: palette[i % palette.length],
        layer: isForeground ? 2 : 1,
      });
    }

    let rafId = 0;
    let lastTs = performance.now();
    let isPaused = document.hidden;

    const renderFrame = (now: number) => {
      const dt = Math.min(0.05, (now - lastTs) / 1000);
      lastTs = now;
      const t = now * 0.001;
      const animateMotion = !cfg.reducedMotion && !isOsReduced;
      const brightness = Math.max(0.35, Math.min(1.4, cfg.brightness));

      ctx.clearRect(0, 0, width, height);

      for (let i = 0; i < particles.length; i++) {
        const s = particles[i];
        if (animateMotion) {
          s.x += s.vx * dt * intensityScale;
          s.y += s.vy * dt * intensityScale;
          if (s.y < -10) s.y = height + 10;
          if (s.y > height + 10) s.y = -10;
          if (s.x < -10) s.x = width + 10;
          if (s.x > width + 10) s.x = -10;
        }

        const twinkle =
          animateMotion && cfg.starAnimation
            ? 0.56 + 0.44 * Math.sin(t * s.twinkleSpeed + s.phase)
            : 0.85;
        const alpha = Math.min(0.92, s.baseAlpha * twinkle * brightness);

        if (s.layer === 2 && cfg.glowIntensity > 0.1) {
          ctx.beginPath();
          ctx.arc(s.x, s.y, s.r * (2.5 + cfg.glowIntensity * 0.9), 0, Math.PI * 2);
          ctx.fillStyle = `rgba(${s.hue}, ${(alpha * 0.2 * cfg.glowIntensity).toFixed(3)})`;
          ctx.fill();
        }

        ctx.beginPath();
        ctx.arc(s.x, s.y, s.r, 0, Math.PI * 2);
        ctx.fillStyle = `rgba(${s.hue}, ${alpha.toFixed(3)})`;
        ctx.fill();
      }

      if (animateMotion && !isPaused) {
        rafId = window.requestAnimationFrame(renderFrame);
      }
    };

    const handleVisibility = () => {
      isPaused = document.hidden;
      if (!isPaused) {
        lastTs = performance.now();
        window.cancelAnimationFrame(rafId);
        rafId = window.requestAnimationFrame(renderFrame);
      } else {
        window.cancelAnimationFrame(rafId);
      }
    };

    window.addEventListener('resize', resize, { passive: true });
    document.addEventListener('visibilitychange', handleVisibility);
    renderFrame(performance.now());

    return () => {
      window.cancelAnimationFrame(rafId);
      window.removeEventListener('resize', resize);
      document.removeEventListener('visibilitychange', handleVisibility);
      mediaQuery?.removeEventListener?.('change', handleMediaChange);
    };
  }, [
    cfg.galaxyEnabled,
    cfg.starAnimation,
    cfg.particleAnimation,
    cfg.animationIntensity,
    cfg.brightness,
    cfg.glowIntensity,
    cfg.reducedMotion,
  ]);

  if (!cfg.galaxyEnabled) {
    return (
      <div
        aria-hidden="true"
        className="pointer-events-none fixed inset-0 z-0"
        style={{
          background:
            'radial-gradient(circle at 50% 44%, #0d1226 0%, #070a19 46%, #02030a 80%, #000000 100%)',
        }}
      />
    );
  }

  const nebulaOpacity = Math.max(0.32, Math.min(1, cfg.brightness * 0.9));
  const animateNebula = cfg.nebulaAnimation && !cfg.reducedMotion;

  return (
    <div
      aria-hidden="true"
      className="pointer-events-none fixed inset-0 z-0 overflow-hidden"
      style={{
        background:
          'radial-gradient(circle at 50% 44%, #0d1226 0%, #070a19 42%, #02030a 78%, #000000 100%)',
      }}
    >
      {/* Layer 1: 4-Plane Pure CSS Radial-Gradient Twinkling Starfield */}
      <div
        className="zodice-starfield zodice-starfield-xs"
        style={{ opacity: Math.min(1, 0.72 * cfg.brightness) }}
      />
      <div
        className="zodice-starfield zodice-starfield-sm"
        style={{ opacity: Math.min(1, 0.85 * cfg.brightness) }}
      />
      <div
        className="zodice-starfield zodice-starfield-md"
        style={{ opacity: Math.min(1, 0.92 * cfg.brightness) }}
      />
      <div
        className="zodice-starfield zodice-starfield-lg"
        style={{ opacity: Math.min(1, 0.82 * cfg.brightness) }}
      />

      {/* Layer 2: Dynamic Glowing Nebula Cloud in the Center */}
      <div
        className="zodice-nebula-core"
        style={{
          opacity: animateNebula ? nebulaOpacity * 0.85 : nebulaOpacity * 0.55,
          animationPlayState: animateNebula ? 'running' : 'paused',
        }}
      />
      <div
        className={`absolute -top-1/4 -left-1/4 h-[80vh] w-[74vw] rounded-full blur-3xl ${
          animateNebula ? 'zodice-nebula-drift' : ''
        }`}
        style={{
          opacity: nebulaOpacity * 0.45,
          background:
            'radial-gradient(circle at 42% 46%, rgba(109, 40, 217, 0.32), rgba(30, 58, 138, 0.16) 48%, transparent 74%)',
        }}
      />
      <div
        className={`absolute top-1/4 -right-1/4 h-[76vh] w-[70vw] rounded-full blur-3xl ${
          animateNebula ? 'zodice-nebula-drift' : ''
        }`}
        style={{
          animationDelay: '-12s',
          opacity: nebulaOpacity * 0.44,
          background:
            'radial-gradient(circle at 58% 50%, rgba(14, 165, 233, 0.25), rgba(124, 58, 237, 0.14) 48%, transparent 74%)',
        }}
      />

      {/* Layer 3: Distinct Slowly Rotating Black Hole & Event Horizon */}
      <div
        className="zodice-blackhole-stage"
        style={{
          opacity: Math.min(0.98, 0.78 * cfg.brightness * Math.max(0.65, cfg.glowIntensity)),
        }}
      >
        <div className="zodice-blackhole-halo" />
        <div className="zodice-blackhole-lens" />
        <div className="zodice-blackhole-disk-wrap">
          <div className="zodice-blackhole-disk" />
        </div>
        <div className="zodice-blackhole-ring">
          <div className="zodice-blackhole-core" />
        </div>
      </div>

      {/* Layer 4: Drifting Cosmic Dust Particles */}
      {cfg.particleAnimation && (
        <canvas ref={canvasRef} className="absolute inset-0 h-full w-full" />
      )}

      {/* Subtle Deep-Space Edge Vignette for Text & Table Contrast */}
      <div
        className="absolute inset-0"
        style={{
          background:
            'radial-gradient(circle at 50% 44%, transparent 36%, rgba(0, 0, 0, 0.5) 100%)',
        }}
      />
    </div>
  );
};
