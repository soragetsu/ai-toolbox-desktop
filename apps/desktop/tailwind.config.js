/** @type {import('tailwindcss').Config} */
module.exports = {
  content: ['./src/renderer/**/*.{html,tsx,ts}'],
  theme: {
    extend: {
      colors: {
        bg: '#0b0b12',
        panel: 'rgba(255,255,255,0.04)',
        line: 'rgba(255,255,255,0.08)',
        brand: { DEFAULT: '#8b5cf6', 2: '#22d3ee' },
      },
      fontFamily: { sans: ['Inter', '"PingFang SC"', '"Microsoft YaHei"', 'system-ui', 'sans-serif'] },
      borderRadius: { xl2: '1.25rem' },
      boxShadow: { glow: '0 0 0 1px rgba(139,92,246,.35), 0 8px 40px -8px rgba(139,92,246,.45)' },
    },
  },
  plugins: [],
}
