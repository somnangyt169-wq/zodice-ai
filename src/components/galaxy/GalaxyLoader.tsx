import React from 'react';

interface Props {
  message?: string;
  compact?: boolean;
}

/**
 * Custom ZODICE AI Galaxy Loader — small glowing logo, orbiting cosmic rings, and star accents.
 */
export const GalaxyLoader: React.FC<Props> = ({
  message = 'Synchronizing cosmic telemetry...',
  compact = false,
}) => {
  return (
    <div
      className={`zodice-card flex flex-col items-center justify-center gap-3 text-center ${
        compact ? 'p-6' : 'p-10'
      }`}
    >
      <div className="relative flex h-14 w-14 items-center justify-center">
        {/* Outer cosmic orbit ring */}
        <span className="zodice-orbit-spin absolute inset-0 rounded-full border border-violet-400/35 border-t-cyan-400 border-r-gold" />
        {/* Inner glow ring */}
        <span className="absolute inset-1.5 rounded-full border border-indigo-400/20 bg-violet-950/30" />
        {/* Tiny orbiting star dot */}
        <span className="zodice-orbit-spin absolute -inset-1" style={{ animationDuration: '4.5s' }}>
          <span className="block h-1.5 w-1.5 rounded-full bg-cyan-300 shadow-[0_0_8px_rgba(34,211,238,0.9)]" />
        </span>
        {/* Glowing ZODICE AI logo */}
        <img
          src="/zodice-logo.jpg"
          alt="ZODICE AI"
          className="relative h-8 w-8 rounded-full object-cover border border-gold/60 shadow-[0_0_14px_rgba(234,179,8,0.45)]"
        />
      </div>
      <div className="space-y-0.5">
        <div className="text-[11px] font-black tracking-[0.22em] text-transparent bg-clip-text bg-gradient-to-r from-violet-300 via-cyan-200 to-gold-bright uppercase">
          ZODICE AI · GALAXY ENGINE
        </div>
        <div className="text-xs text-slate-400 font-mono">{message}</div>
      </div>
    </div>
  );
};
