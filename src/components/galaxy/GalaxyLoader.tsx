import React from 'react';

interface Props {
  message?: string;
  compact?: boolean;
}

/**
 * Custom ZODICE AI Cosmic Black Hole Loader — glowing event horizon, orbiting rings, and star accents.
 */
export const GalaxyLoader: React.FC<Props> = ({
  message = 'Synchronizing cosmic telemetry...',
  compact = false,
}) => {
  return (
    <div
      className={`zodice-glass flex flex-col items-center justify-center gap-3.5 text-center ${
        compact ? 'p-6' : 'p-10'
      }`}
    >
      <div className="relative flex h-16 w-16 items-center justify-center">
        {/* Outer cosmic accretion halo */}
        <span className="zodice-orbit-spin absolute -inset-1 rounded-full bg-[conic-gradient(from_0deg,rgba(56,189,248,0.45),rgba(139,92,246,0.5),rgba(253,224,71,0.22),transparent,rgba(56,189,248,0.45))] blur-[6px] opacity-80" />
        {/* Crisp orbital ring */}
        <span className="zodice-orbit-spin absolute inset-0 rounded-full border border-violet-300/45 border-t-cyan-300 border-r-amber-300" />
        {/* Inner event horizon shadow */}
        <span className="absolute inset-2 rounded-full border border-cyan-300/25 bg-black/85 shadow-[inset_0_0_12px_rgba(0,0,0,0.95)]" />
        {/* Orbiting star dot */}
        <span className="zodice-orbit-spin absolute -inset-1.5" style={{ animationDuration: '4.5s' }}>
          <span className="block h-1.5 w-1.5 rounded-full bg-cyan-200 shadow-[0_0_10px_rgba(56,189,248,0.95)]" />
        </span>
        {/* Glowing ZODICE AI emblem */}
        <img
          src="/zodice-logo.jpg"
          alt="ZODICE AI"
          className="relative h-8 w-8 rounded-full object-cover border border-amber-300/60 shadow-[0_0_16px_rgba(234,179,8,0.45)]"
        />
      </div>
      <div className="space-y-0.5">
        <div className="text-[11px] font-black tracking-[0.22em] text-transparent bg-clip-text bg-gradient-to-r from-violet-200 via-cyan-200 to-amber-200 uppercase">
          ZODICE AI · GALAXY ENGINE
        </div>
        <div className="text-xs text-slate-300 font-mono">{message}</div>
      </div>
    </div>
  );
};
