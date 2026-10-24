/** @type {import('tailwindcss').Config} */
/**
 * 所有颜色都读取 src/renderer/src/styles/themes.css 中的 CSS 变量（RGB 通道），
 * 由根元素的 data-theme 决定取值，浅色 / 深色共用同一套 class。
 * 旧代码里的 zinc / red / emerald / amber 等色板也映射到语义变量：
 * 浅色主题自动变成深色文字，深色主题只调明度，保证对比度。
 */
const v = (name) => `rgb(var(--c-${name}) / <alpha-value>)`
const family = (name) => Object.fromEntries([50, 100, 200, 300, 400, 500, 600, 700, 800, 900, 950].map((k) => [k, v(name)]))

module.exports = {
  content: ['./src/renderer/**/*.{html,tsx,ts}'],
  theme: {
    extend: {
      colors: {
        ink: { DEFAULT: v('ink'), 2: v('ink2') },
        sub: { DEFAULT: v('sub'), 2: v('sub2') },
        faint: v('faint'),
        fg: v('fg'),
        canvas: v('canvas'),
        primary: v('primary'),
        'on-primary': v('on-primary'),
        accent: v('accent'),
        success: v('success'),
        warning: v('warning'),
        danger: v('danger'),
        info: v('info'),
        violet: family('violet'),
        line: 'var(--line)',
        fill: 'var(--fill)',
        // 兼容旧 class：brand 统一为主题强调色（不再使用紫青渐变）
        brand: { DEFAULT: v('accent'), 2: v('accent') },
        bg: v('canvas'),
        zinc: {
          50: v('ink'), 100: v('ink'), 200: v('ink'), 300: v('ink2'), 400: v('sub2'), 500: v('sub'),
          600: v('faint'), 700: v('faint'), 800: v('canvas'), 900: v('canvas'), 950: v('canvas'),
        },
        red: family('danger'), rose: family('danger'),
        emerald: family('success'), green: family('success'),
        amber: family('warning'), yellow: family('warning'), orange: family('warning'),
        sky: family('info'), blue: family('info'), cyan: family('info'),
        purple: family('violet'), indigo: family('violet'),
      },
      fontFamily: {
        sans: ['-apple-system', 'BlinkMacSystemFont', '"SF Pro Text"', '"PingFang SC"', '"MiSans"', '"HarmonyOS Sans SC"', '"Microsoft YaHei UI"', '"Microsoft YaHei"', 'system-ui', 'sans-serif'],
        mono: ['"SF Mono"', 'ui-monospace', 'Menlo', 'Consolas', 'monospace'],
      },
      borderRadius: { xl2: 'var(--r-xl)', card: 'var(--r-lg)', panel: 'var(--r-window)' },
      transitionTimingFunction: { out: 'cubic-bezier(.2,.8,.2,1)', spring: 'cubic-bezier(.34,1.4,.64,1)' },
      boxShadow: { glow: 'none' },
    },
  },
  plugins: [],
}
