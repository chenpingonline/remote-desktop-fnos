const uiSize = length => `calc(${length} * var(--ui-font-scale, 1))`
const uiPixelSizes = [9, 9.5, 10, 10.5, 11, 11.5, 12, 12.5, 13, 13.5, 14, 15, 17, 18]

/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{vue,js,ts,jsx,tsx}'],
  theme: {
    extend: {
      colors: {
        canvas: 'var(--bg)',
        surface: 'var(--surface)',
        soft: 'var(--surface-2)',
        inset: 'var(--surface-3)',
        ink: 'var(--text)',
        muted: 'var(--text-2)',
        faint: 'var(--text-3)',
        line: 'var(--border)',
        'line-strong': 'var(--border-strong)',
        accent: 'var(--accent)',
        'accent-strong': 'var(--accent-strong)',
        'accent-ink': 'var(--accent-ink)',
        brand: 'var(--brand)',
        danger: 'var(--danger)',
        'danger-soft': 'var(--danger-soft)',
        success: 'var(--success)',
        'success-soft': 'var(--success-soft)',
        warning: 'var(--warning)',
        'warning-soft': 'var(--warning-soft)',
        info: 'var(--info)',
        'info-soft': 'var(--info-soft)',
        sidebar: {
          DEFAULT: 'var(--sidebar)',
          soft: 'var(--sidebar-soft)',
          line: 'var(--sidebar-line)',
          text: 'var(--sidebar-text)',
          muted: 'var(--sidebar-muted)',
          faint: 'var(--sidebar-faint)',
          hover: 'var(--sidebar-hover)',
          active: 'var(--sidebar-active)',
          icon: 'var(--sidebar-icon-active)',
        },
      },
      fontWeight: Object.fromEntries(
        Object.entries({ normal: 400, medium: 500, semibold: 600, bold: 700, extrabold: 800 })
          .map(([name, weight]) => [name, `clamp(100, calc(${weight} + var(--ui-weight-offset, 0)), 900)`]),
      ),
      fontSize: {
        ...Object.fromEntries(uiPixelSizes.map(px => [`ui-${px}`, uiSize(`${px}px`)])),
        xs: [uiSize('0.75rem'), uiSize('1rem')],
        sm: [uiSize('0.875rem'), uiSize('1.25rem')],
        base: [uiSize('1rem'), uiSize('1.5rem')],
        lg: [uiSize('1.125rem'), uiSize('1.75rem')],
      },
      fontFamily: {
        sans: [
          'Manrope Variable',
          '-apple-system',
          'BlinkMacSystemFont',
          'Segoe UI',
          'PingFang SC',
          'Hiragino Sans GB',
          'Microsoft YaHei',
          'sans-serif',
        ],
        mono: ['SFMono-Regular', 'Cascadia Code', 'Roboto Mono', 'Menlo', 'monospace'],
      },
      boxShadow: {
        card: 'var(--shadow-card)',
        float: 'var(--shadow-float)',
        soft: 'var(--shadow-soft)',
      },
      borderRadius: {
        '4xl': '28px',
      },
      screens: {
        nav: '980px',
      },
    },
  },
  plugins: [],
}
