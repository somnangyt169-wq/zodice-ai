/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{js,ts,jsx,tsx}'],
  theme: {
    extend: {
      colors: {
        obsidian: '#04060e',
        deepSpace: '#03040b',
        midnightNavy: '#090e24',
        cosmicPurple: '#150d2e',
        galaxyPurple: '#8b5cf6',
        electricBlue: '#3b82f6',
        cosmicCyan: '#22d3ee',
        terminal: '#0a0f1f',
        panel: '#10162c',
        panelHover: '#17203d',
        borderSubtle: '#222b4a',
        gold: {
          DEFAULT: '#eab308',
          bright: '#fde047',
          dim: '#a16207',
          glow: 'rgba(234, 179, 8, 0.2)',
        },
        bull: {
          DEFAULT: '#10b981',
          bright: '#34d399',
          dim: 'rgba(16, 185, 129, 0.14)',
        },
        bear: {
          DEFAULT: '#ef4444',
          bright: '#f87171',
          dim: 'rgba(239, 68, 68, 0.14)',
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
