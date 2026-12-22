import React, { useEffect, useRef } from 'react';
import type { GalaxyAppearanceSettings } from '../../../shared/types';
import cosmicGalaxyBg from '../../assets/images/cosmic_galaxy_bg_1797844140376.jpg';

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
 * Cinematic 4K Cosmic Galaxy & Rotating Black Hole Background:
 * - High-res generated spiral galaxy + black hole artwork with subtle slow drift on desktop
 * - Soft dark cosmic scrim & radial vignette for crisp glassmorphism readability
 * - Multi-layered pure CSS twinkling starfields
 * - Pre-baked luminous cosmic dust particles (zero per-frame gradient allocations)
 * Automatically scales down GPU passes on mobile phones to keep scrolling smooth and cool.
 */
export const GalaxyBackground: React.FC<Props> = ({ settings }) => {
  const cfg = settings ?? DEFAULT_GALAXY_SETTINGS;
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const mobile = isMobileDevice();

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

    let isMob = isMobileDevice();
    let width = window.innerWidth;
    let height = window.innerHeight;
    let dpr = isMob ? 1 : Math.min(window.devicePixelRatio || 1, 1.5);

    const resize = () => {
      isMob = isMobileDevice();
      width = window.innerWidth;
      height = window.innerHeight;
      dpr = isMob ? 1 : Math.min(window.devicePixelRatio || 1, 1.5);
      canvas.width = Math.floor(width * dpr);
      canvas.height = Math.floor(height * dpr);
      canvas.style.width = `${width}px`;
      canvas.style.height = `${height}px`;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };
    resize();

    const intensityScale =
      cfg.animationIntensity === 'HIGH' ? 1.3 : cfg.animationIntensity === 'LOW' ? 0.65 : 1.0;

    const areaFactor = Math.min(1.35, Math.max(0.55, (width * height) / (1440 * 900)));
    const dustCount = isMob
      ? Math.max(12, Math.round(20 * intensityScale))
      : Math.round(80 * areaFactor * intensityScale);

    // Palette harmonized with the deep blue, purple, cyan, and warm orange galaxy
    const palette = [
      '255, 255, 255', // crisp star white
      '186, 230, 253', // icy blue
      '196, 181, 253', // royal violet
      '253, 186, 116', // warm cosmic orange
      '253, 224, 71',  // amber gold dust
      '103, 232, 249', // luminous cyan
    ];

    // Pre-render one tiny radial-glow sprite per hue once (eliminates thousands of gradients/sec)
    const spriteSize = 32;
    const halfSprite = spriteSize / 2;
    const glowSprites = new Map<string, HTMLCanvasElement>();
    if (!isMob && typeof document !== 'undefined') {
      for (const hue of palette) {
        const off = document.createElement('canvas');
        off.width = spriteSize;
        off.height = spriteSize;
        const octx = off.getContext('2d');
        if (octx) {
          const grad = octx.createRadialGradient(halfSprite, halfSprite, 0, halfSprite, halfSprite, halfSprite);
          grad.addColorStop(0, `rgba(${hue}, 0.65)`);
          grad.addColorStop(0.4, `rgba(${hue}, 0.2)`);
          grad.addColorStop(1, `rgba(${hue}, 0)`);
          octx.fillStyle = grad;
          octx.fillRect(0, 0, spriteSize, spriteSize);
          glowSprites.set(hue, off);
        }
      }
    }

    const particles: DustParticle[] = [];
    for (let i = 0; i < dustCount; i++) {
      const depth: 1 | 2 | 3 = i % 7 === 0 ? 3 : i % 3 === 0 ? 2 : 1;
      const speedMul = depth === 3 ? 1.6 : depth === 2 ? 1.0 : 0.55;
      particles.push({
        x: Math.random() * width,
        y: Math.random() * height,
        r:
          depth === 3
            ? 1.7 + Math.random() * 1.3
            : depth === 2
              ? 1.0 + Math.random() * 0.85
              : 0.55 + Math.random() * 0.6,
        baseAlpha:
          depth === 3
            ? 0.34 + Math.random() * 0.34
            : depth === 2
              ? 0.24 + Math.random() * 0.28
              : 0.16 + Math.random() * 0.22,
        phase: Math.random() * Math.PI * 2,
        twinkleSpeed: 0.45 + Math.random() * 1.1,
        vx: (2.2 + Math.random() * 5.2) * speedMul * (i % 5 === 0 ? -0.4 : 1),
        vy: (-1.4 - Math.random() * 3.6) * speedMul,
        hue: palette[i % palette.length],
        depth,
      });
    }

    let rafId = 0;
    let lastTs = performance.now();
    let lastDrawTs = 0;
    let isPaused = document.hidden;
    const minFrameMs = isMob ? 50 : 16; // ~20fps on mobile phones to stay cool & fluid

    const renderFrame = (now: number) => {
      if (now - lastDrawTs < minFrameMs) {
        if (!cfg.reducedMotion && !isOsReduced && !isPaused) {
          rafId = window.requestAnimationFrame(renderFrame);
        }
        return;
      }
      lastDrawTs = now;
      const dt = Math.min(0.08, (now - lastTs) / 1000);
      lastTs = now;
      const t = now * 0.001;
      const animateMotion = !cfg.reducedMotion && !isOsReduced;
      const brightness = Math.max(0.4, Math.min(1.4, cfg.brightness));

      ctx.clearRect(0, 0, width, height);

      for (let i = 0; i < particles.length; i++) {
        const p = particles[i];
        if (animateMotion) {
          p.x += p.vx * dt * intensityScale;
          p.y += p.vy * dt * intensityScale;
          if (p.y < -16) p.y = height + 16;
          if (p.y > height + 16) p.y = -16;
          if (p.x < -16) p.x = width + 16;
          if (p.x > width + 16) p.x = -16;
        }

        const twinkle =
          animateMotion && cfg.starAnimation
            ? 0.55 + 0.45 * Math.sin(t * p.twinkleSpeed + p.phase)
            : 0.85;
        const alpha = Math.min(0.95, p.baseAlpha * twinkle * brightness);

        // Soft pre-baked luminous outer halo (desktop only for cool mobile battery life)
        if (!isMob && p.depth >= 2 && cfg.glowIntensity > 0.1) {
          const sprite = glowSprites.get(p.hue);
          if (sprite) {
            const glowR = p.r * (p.depth === 3 ? 4.2 : 2.9) * Math.max(0.7, cfg.glowIntensity);
            ctx.globalAlpha = alpha;
            ctx.drawImage(sprite, p.x - glowR, p.y - glowR, glowR * 2, glowR * 2);
            ctx.globalAlpha = 1;
          }
        }

        // Crisp luminous particle core
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
        ctx.fillStyle = `rgba(${p.hue}, ${alpha.toFixed(2)})`;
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

  const animateNebula = !mobile && cfg.nebulaAnimation && !cfg.reducedMotion;
  const imgBrightness = Math.max(0.45, Math.min(1.15, cfg.brightness * 0.88));

  return (
    <div
      aria-hidden="true"
      className="pointer-events-none fixed inset-0 z-0 overflow-hidden bg-[#000000]"
    >
      {/* Layer 1: High-Resolution 4K Spiral Galaxy & Rotating Black Hole Artwork */}
      <img
        src={cosmicGalaxyBg}
        alt=""
        decoding="async"
        className={`absolute inset-0 h-full w-full object-cover object-center select-none ${
          animateNebula ? 'zodice-cosmos-drift' : ''
        }`}
        style={{
          opacity: Math.min(0.96, 0.82 * cfg.brightness),
          ...(mobile
            ? {}
            : { filter: `brightness(${imgBrightness}) saturate(1.12) contrast(1.06)` }),
        }}
      />

      {/* Layer 2: Soft Atmospheric Blue / Purple / Orange Nebula Pulse */}
      <div
        className={`absolute inset-0 ${mobile ? '' : 'mix-blend-screen'}`}
        style={{
          opacity: animateNebula ? 0.36 : 0.2,
          background:
            'radial-gradient(ellipse 48% 42% at 70% 52%, rgba(249, 115, 22, 0.24) 0%, rgba(139, 92, 246, 0.22) 45%, transparent 74%), radial-gradient(ellipse 36% 34% at 28% 52%, rgba(56, 189, 248, 0.22) 0%, rgba(109, 40, 217, 0.16) 50%, transparent 76%)',
        }}
      />

      {/* Layer 3: Subtle Contrast Scrim & Edge Vignette for Crisp Glassmorphism Readability */}
      <div
        className="absolute inset-0"
        style={{
          background:
            'radial-gradient(circle at 50% 48%, rgba(4, 7, 20, 0.18) 0%, rgba(4, 7, 20, 0.42) 62%, rgba(0, 0, 0, 0.72) 100%)',
        }}
      />

      {/* Layer 4: Multi-Layered Pure CSS Twinkling Starfields (lighter layer count on mobile) */}
      <div
        className={`zodice-starfield zodice-starfield-xs ${mobile ? '' : 'mix-blend-screen'}`}
        style={{ opacity: Math.min(0.9, 0.65 * cfg.brightness) }}
      />
      {!mobile && (
        <>
          <div
            className="zodice-starfield zodice-starfield-sm mix-blend-screen"
            style={{ opacity: Math.min(0.95, 0.78 * cfg.brightness) }}
          />
          <div
            className="zodice-starfield zodice-starfield-md mix-blend-screen"
            style={{ opacity: Math.min(0.95, 0.8 * cfg.brightness) }}
          />
        </>
      )}

      {/* Layer 5: Fine Luminous Cosmic Dust Particles Drifting Slowly Across Foreground */}
      {cfg.particleAnimation && (
        <canvas
          ref={canvasRef}
          className={`absolute inset-0 h-full w-full ${mobile ? '' : 'mix-blend-screen'}`}
        />
      )}
    </div>
  );
};
