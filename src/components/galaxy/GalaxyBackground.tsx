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
  layer: 1 | 2 | 3;
}

interface Props {
  settings?: GalaxyAppearanceSettings;
}

/**
 * Shared 4-Layer Deep-Space Galaxy Environment:
 * Layer 4: Subtle Nebula Clouds (CSS GPU transform)
 * Layer 1-3: Distant Twinkling Stars, Medium Glowing Stars, Foreground Cosmic Particles (Single Canvas)
 * Respects reduced-motion, visibilitychange pause, capped DPR (<= 1.5), and user toggles.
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
    if (!canvas || !cfg.galaxyEnabled) return;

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
      cfg.animationIntensity === 'HIGH' ? 1.35 : cfg.animationIntensity === 'LOW' ? 0.6 : 1.0;

    const areaFactor = Math.min(1.3, Math.max(0.55, (width * height) / (1440 * 900)));
    const distantCount = Math.round(70 * areaFactor * intensityScale);
    const mediumCount = Math.round(28 * areaFactor * intensityScale);
    const particleCount = Math.round(20 * areaFactor * intensityScale);

    const palette = [
      '226, 232, 240', // soft white
      '196, 181, 253', // violet tint
      '147, 197, 253', // electric blue
      '103, 232, 249', // cyan accent
      '253, 224, 71',  // subtle warm gold dust
    ];

    const stars: Star[] = [];
    for (let i = 0; i < distantCount; i++) {
      stars.push({
        x: Math.random() * width,
        y: Math.random() * height,
        r: 0.6 + Math.random() * 0.9,
        baseAlpha: 0.22 + Math.random() * 0.42,
        phase: Math.random() * Math.PI * 2,
        twinkleSpeed: 0.4 + Math.random() * 0.9,
        vx: 0,
        vy: 0,
        hue: palette[i % 3],
        layer: 1,
      });
    }
    for (let i = 0; i < mediumCount; i++) {
      stars.push({
        x: Math.random() * width,
        y: Math.random() * height,
        r: 1.2 + Math.random() * 1.1,
        baseAlpha: 0.3 + Math.random() * 0.4,
        phase: Math.random() * Math.PI * 2,
        twinkleSpeed: 0.6 + Math.random() * 0.8,
        vx: (Math.random() - 0.5) * 3.5,
        vy: -1.2 - Math.random() * 2.8,
        hue: palette[i % 4],
        layer: 2,
      });
    }
    for (let i = 0; i < particleCount; i++) {
      stars.push({
        x: Math.random() * width,
        y: Math.random() * height,
        r: 1.5 + Math.random() * 1.6,
        baseAlpha: 0.14 + Math.random() * 0.24,
        phase: Math.random() * Math.PI * 2,
        twinkleSpeed: 0.35 + Math.random() * 0.6,
        vx: (Math.random() - 0.5) * 7.5,
        vy: -3 - Math.random() * 5.5,
        hue: palette[(i + 1) % palette.length],
        layer: 3,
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

      for (let i = 0; i < stars.length; i++) {
        const s = stars[i];
        if (s.layer <= 2 && !cfg.starAnimation && animateMotion === false) {
          // still draw static starfield fallback below
        }
        if (s.layer === 3 && !cfg.particleAnimation) continue;

        if (animateMotion) {
          const canMove =
            (s.layer === 2 && cfg.starAnimation) || (s.layer === 3 && cfg.particleAnimation);
          if (canMove) {
            s.x += s.vx * dt * intensityScale;
            s.y += s.vy * dt * intensityScale;
            if (s.y < -10) s.y = height + 10;
            if (s.y > height + 10) s.y = -10;
            if (s.x < -10) s.x = width + 10;
            if (s.x > width + 10) s.x = -10;
          }
        }

        const twinkle =
          animateMotion && cfg.starAnimation
            ? 0.62 + 0.38 * Math.sin(t * s.twinkleSpeed + s.phase)
            : 0.85;
        const alpha = Math.min(0.9, s.baseAlpha * twinkle * brightness);

        if (s.layer >= 2 && cfg.glowIntensity > 0.1) {
          ctx.beginPath();
          ctx.arc(s.x, s.y, s.r * (2.2 + cfg.glowIntensity * 0.8), 0, Math.PI * 2);
          ctx.fillStyle = `rgba(${s.hue}, ${(alpha * 0.16 * cfg.glowIntensity).toFixed(3)})`;
          ctx.fill();
        }

        ctx.beginPath();
        ctx.arc(s.x, s.y, s.r, 0, Math.PI * 2);
        ctx.fillStyle = `rgba(${s.hue}, ${alpha.toFixed(3)})`;
        ctx.fill();
      }

      if (
        animateMotion &&
        (cfg.starAnimation || cfg.particleAnimation) &&
        !isPaused
      ) {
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

    // Draw initial frame (serves as static fallback when reduced-motion or animations off)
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
        className="pointer-events-none fixed inset-0 z-0 bg-[#04060e]"
      />
    );
  }

  const nebulaOpacity = Math.max(0.25, Math.min(1, cfg.brightness * 0.75));
  const animateNebula = cfg.nebulaAnimation && !cfg.reducedMotion;

  return (
    <div
      aria-hidden="true"
      className="pointer-events-none fixed inset-0 z-0 overflow-hidden bg-[#03040b]"
    >
      {/* Layer 4: Subtle Deep-Space Nebula Clouds */}
      <div
        className={`absolute -top-1/4 -left-1/4 h-[80vh] w-[75vw] rounded-full blur-3xl ${
          animateNebula ? 'zodice-nebula-drift' : ''
        }`}
        style={{
          opacity: nebulaOpacity * 0.55,
          background:
            'radial-gradient(circle at 40% 45%, rgba(109, 40, 217, 0.24), rgba(30, 58, 138, 0.12) 45%, transparent 72%)',
        }}
      />
      <div
        className={`absolute top-1/4 -right-1/4 h-[75vh] w-[70vw] rounded-full blur-3xl ${
          animateNebula ? 'zodice-nebula-drift' : ''
        }`}
        style={{
          animationDelay: '-11s',
          opacity: nebulaOpacity * 0.5,
          background:
            'radial-gradient(circle at 60% 50%, rgba(37, 99, 235, 0.2), rgba(6, 182, 212, 0.1) 45%, transparent 72%)',
        }}
      />
      <div
        className="absolute bottom-[-20%] left-1/4 h-[55vh] w-[60vw] rounded-full blur-3xl"
        style={{
          opacity: nebulaOpacity * 0.35,
          background:
            'radial-gradient(circle at 50% 60%, rgba(139, 92, 246, 0.18), rgba(234, 179, 8, 0.04) 50%, transparent 75%)',
        }}
      />

      {/* Layer 1, 2, 3: Twinkling Distant Stars, Medium Stars & Foreground Cosmic Dust */}
      <canvas ref={canvasRef} className="absolute inset-0 h-full w-full" />
    </div>
  );
};
