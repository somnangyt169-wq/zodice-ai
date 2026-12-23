import React, { useEffect, useRef } from 'react';
import type { GalaxyAppearanceSettings } from '../../../shared/types';
import cosmicGalaxyBg from '../../assets/images/cosmic_galaxy_bg_1797844140376.jpg';

export const DEFAULT_GALAXY_SETTINGS: GalaxyAppearanceSettings = {
  galaxyEnabled: true,
  starAnimation: true,
  particleAnimation: true,
  nebulaAnimation: false,
  animationIntensity: 'LOW',
  brightness: 1.0,
  glowIntensity: 0.75,
  reducedMotion: false,
  layoutDensity: 'COMFORTABLE',
};

interface DustParticle {
  x: number;
  y: number;
  r: number;
  baseAlpha: number;
  phase: number;
  twinkleSpeed: number;
  vx: number;
  vy: number;
  hue: string;
  depth: 1 | 2 | 3;
}

interface Props {
  settings?: GalaxyAppearanceSettings;
}

function isMobileDevice(): boolean {
  if (typeof window === 'undefined') return false;
  const coarse =
    typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches;
  return coarse || window.innerWidth < 1024;
}

/**
 * Low-Power Cosmic Galaxy Background:
 * - Static high-res spiral galaxy artwork (zero live CSS filter / blend-mode recomposition)
 * - Lightweight dark scrim for crisp glass readability
 * - Single CSS starfield layer on mobile, two on desktop (static on LOW intensity / mobile)
 * - Optional low-fps, DPR-capped dust canvas (renders once statically on LOW intensity / mobile)
 */
export const GalaxyBackground: React.FC<Props> = ({ settings }) => {
  const cfg = settings ?? DEFAULT_GALAXY_SETTINGS;
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const mobile = isMobileDevice();
  const isLowPower = cfg.animationIntensity === 'LOW' || cfg.reducedMotion;

  useEffect(() => {
    const glowVal = cfg.galaxyEnabled ? cfg.glowIntensity : 0.25;
    document.documentElement.style.setProperty('--zodice-glow', String(glowVal));
    document.documentElement.setAttribute(
      'data-density',
      cfg.layoutDensity === 'COMPACT' ? 'compact' : 'comfortable'
    );
    document.documentElement.setAttribute(
      'data-power',
      isLowPower || mobile ? 'low' : 'balanced'
    );
    if (cfg.reducedMotion) {
      document.documentElement.classList.add('zodice-reduced-motion');
    } else {
      document.documentElement.classList.remove('zodice-reduced-motion');
    }
  }, [cfg.galaxyEnabled, cfg.glowIntensity, cfg.layoutDensity, cfg.reducedMotion, isLowPower, mobile]);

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
      if (isOsReduced) {
        window.cancelAnimationFrame(rafId);
      }
    };
    mediaQuery?.addEventListener?.('change', handleMediaChange);

    let isMob = isMobileDevice();
    let width = window.innerWidth;
    let height = window.innerHeight;
    let dpr = 1; // Keep 1x DPR for ultra-low GPU fill rate and cool battery life

    const palette = [
      '255, 255, 255',
      '186, 230, 253',
      '196, 181, 253',
      '253, 186, 116',
      '103, 232, 249',
    ];

    const intensityScale =
      cfg.animationIntensity === 'HIGH' ? 1.15 : cfg.animationIntensity === 'LOW' ? 0.6 : 0.85;

    const dustCount = isMob
      ? Math.max(10, Math.round(14 * intensityScale))
      : Math.max(18, Math.round(32 * intensityScale));

    const particles: DustParticle[] = [];
    for (let i = 0; i < dustCount; i++) {
      const depth: 1 | 2 | 3 = i % 6 === 0 ? 3 : i % 3 === 0 ? 2 : 1;
      const speedMul = depth === 3 ? 1.1 : depth === 2 ? 0.75 : 0.45;
      particles.push({
        x: Math.random() * width,
        y: Math.random() * height,
        r: depth === 3 ? 1.8 : depth === 2 ? 1.2 : 0.8,
        baseAlpha: depth === 3 ? 0.42 : depth === 2 ? 0.28 : 0.18,
        phase: Math.random() * Math.PI * 2,
        twinkleSpeed: 0.4 + Math.random() * 0.7,
        vx: (1.5 + Math.random() * 2.8) * speedMul * (i % 5 === 0 ? -0.4 : 1),
        vy: (-1.0 - Math.random() * 2.0) * speedMul,
        hue: palette[i % palette.length],
        depth,
      });
    }

    const animateEnabled =
      !isMob &&
      !cfg.reducedMotion &&
      !isOsReduced &&
      cfg.animationIntensity !== 'LOW';

    const drawStaticOrFrame = (now: number, advance: boolean, dt: number) => {
      const t = now * 0.001;
      const brightness = Math.max(0.4, Math.min(1.3, cfg.brightness));
      ctx.clearRect(0, 0, width, height);

      for (let i = 0; i < particles.length; i++) {
        const p = particles[i];
        if (advance) {
          p.x += p.vx * dt * intensityScale;
          p.y += p.vy * dt * intensityScale;
          if (p.y < -12) p.y = height + 12;
          if (p.y > height + 12) p.y = -12;
          if (p.x < -12) p.x = width + 12;
          if (p.x > width + 12) p.x = -12;
        }
        const twinkle =
          advance && cfg.starAnimation
            ? 0.65 + 0.35 * Math.sin(t * p.twinkleSpeed + p.phase)
            : 0.9;
        const alpha = Math.min(0.85, p.baseAlpha * twinkle * brightness);

        ctx.beginPath();
        ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
        ctx.fillStyle = `rgba(${p.hue}, ${alpha.toFixed(2)})`;
        ctx.fill();
      }
    };

    const resize = () => {
      isMob = isMobileDevice();
      width = window.innerWidth;
      height = window.innerHeight;
      dpr = cfg.animationIntensity === 'HIGH' && !isMob ? Math.min(window.devicePixelRatio || 1, 1.25) : 1;
      canvas.width = Math.floor(width * dpr);
      canvas.height = Math.floor(height * dpr);
      canvas.style.width = `${width}px`;
      canvas.style.height = `${height}px`;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      drawStaticOrFrame(performance.now(), false, 0);
    };
    resize();

    let rafId = 0;
    let lastTs = performance.now();
    let lastDrawTs = 0;
    let isPaused = document.hidden;
    const minFrameMs = cfg.animationIntensity === 'HIGH' ? 42 : 66; // ~15-24fps max for low CPU/GPU

    const renderFrame = (now: number) => {
      if (!animateEnabled || isPaused || isOsReduced) return;
      if (now - lastDrawTs < minFrameMs) {
        rafId = window.requestAnimationFrame(renderFrame);
        return;
      }
      lastDrawTs = now;
      const dt = Math.min(0.12, (now - lastTs) / 1000);
      lastTs = now;
      drawStaticOrFrame(now, true, dt);
      rafId = window.requestAnimationFrame(renderFrame);
    };

    const handleVisibility = () => {
      isPaused = document.hidden;
      window.cancelAnimationFrame(rafId);
      if (!isPaused && animateEnabled && !isOsReduced) {
        lastTs = performance.now();
        rafId = window.requestAnimationFrame(renderFrame);
      }
    };

    let resizeTimer: number | null = null;
    const onResize = () => {
      if (resizeTimer !== null) window.clearTimeout(resizeTimer);
      resizeTimer = window.setTimeout(() => {
        resizeTimer = null;
        resize();
      }, 150);
    };

    window.addEventListener('resize', onResize, { passive: true });
    document.addEventListener('visibilitychange', handleVisibility);

    if (animateEnabled && !isPaused) {
      rafId = window.requestAnimationFrame(renderFrame);
    }

    return () => {
      if (resizeTimer !== null) window.clearTimeout(resizeTimer);
      window.cancelAnimationFrame(rafId);
      window.removeEventListener('resize', onResize);
      document.removeEventListener('visibilitychange', handleVisibility);
      mediaQuery?.removeEventListener?.('change', handleMediaChange);
    };
  }, [
    cfg.galaxyEnabled,
    cfg.starAnimation,
    cfg.particleAnimation,
    cfg.animationIntensity,
    cfg.brightness,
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

  // Only animate nebula drift when explicitly on HIGH intensity desktop
  const animateNebula =
    !mobile && cfg.nebulaAnimation && cfg.animationIntensity === 'HIGH' && !cfg.reducedMotion;
  const staticStars = mobile || isLowPower || !cfg.starAnimation;

  return (
    <div
      aria-hidden="true"
      className="pointer-events-none fixed inset-0 z-0 overflow-hidden bg-[#000000] contain-strict"
    >
      {/* Layer 1: Static Spiral Galaxy Artwork (no live CSS filter recomposition) */}
      <img
        src={cosmicGalaxyBg}
        alt=""
        decoding="async"
        loading="eager"
        className={`absolute inset-0 h-full w-full object-cover object-center select-none ${
          animateNebula ? 'zodice-cosmos-drift' : ''
        }`}
        style={{
          opacity: Math.min(0.92, 0.72 * cfg.brightness),
        }}
      />

      {/* Layer 2: Soft Atmospheric Nebula Tint (zero blend-mode cost) */}
      <div
        className="absolute inset-0"
        style={{
          opacity: animateNebula ? 0.34 : 0.22,
          background:
            'radial-gradient(ellipse 48% 42% at 70% 52%, rgba(249, 115, 22, 0.22) 0%, rgba(139, 92, 246, 0.2) 45%, transparent 74%), radial-gradient(ellipse 36% 34% at 28% 52%, rgba(56, 189, 248, 0.2) 0%, rgba(109, 40, 217, 0.14) 50%, transparent 76%)',
        }}
      />

      {/* Layer 3: Contrast Scrim & Vignette for Crisp Readability Without Heavy Blur */}
      <div
        className="absolute inset-0"
        style={{
          background:
            'radial-gradient(circle at 50% 48%, rgba(4, 7, 20, 0.28) 0%, rgba(4, 7, 20, 0.56) 64%, rgba(0, 0, 0, 0.8) 100%)',
        }}
      />

      {/* Layer 4: Lightweight Starfield (static on mobile / LOW power) */}
      <div
        className={`zodice-starfield zodice-starfield-xs ${staticStars ? 'zodice-static-layer' : ''}`}
        style={{ opacity: Math.min(0.85, 0.6 * cfg.brightness) }}
      />
      {!mobile && (
        <div
          className={`zodice-starfield zodice-starfield-sm ${staticStars ? 'zodice-static-layer' : ''}`}
          style={{ opacity: Math.min(0.85, 0.65 * cfg.brightness) }}
        />
      )}

      {/* Layer 5: Low-Power Cosmic Dust Canvas (static render on mobile / LOW power) */}
      {cfg.particleAnimation && (
        <canvas ref={canvasRef} className="absolute inset-0 h-full w-full" />
      )}
    </div>
  );
};
