/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{js,ts,jsx,tsx}'],
  theme: {
    extend: {
      colors: {
        obsidian: '#000000',
        deepSpace: '#000000',
        midnightNavy: '#0d1226',
        cosmicPurple: '#1a0f3b',
        galaxyPurple: '#8b5cf6',
        electricBlue: '#3b82f6',
        cosmicCyan: '#22d3ee',
        terminal: '#070b18',
        panel: '#0d1326',
        panelHover: '#162040',
        borderSubtle: '#2c3b64',
        gold: {
          DEFAULT: '#eab308',
          bright: '#fde047',
          dim: '#a16207',
          glow: 'rgba(234, 179, 8, 0.25)',
        },
        bull: {
          DEFAULT: '#10b981',
          bright: '#6ee7b7',
          dim: 'rgba(16, 185, 129, 0.16)',
        },
        bear: {
          DEFAULT: '#f43f5e',
          bright: '#fda4af',
          dim: 'rgba(244, 63, 94, 0.16)',
        },
      },
      fontFamily: {
        sans: ['"Plus Jakarta Sans"', '"Noto Sans Khmer"', 'system-ui', '-apple-system', 'sans-serif'],
        mono: ['"JetBrains Mono"', 'ui-monospace', 'SFMono-Regular', 'monospace'],
      },
    },
  },
  plugins: [],
};
