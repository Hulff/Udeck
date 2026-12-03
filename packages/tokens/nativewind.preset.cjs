module.exports = {
  theme: {
    extend: {
      colors: {
        bg: '#0F1214',
        surface: '#181C20',
        'surface-raised': '#262C32',
        border: '#262C32',
        'border-strong': '#3A434B',
        text: '#E8ECEF',
        'text-muted': '#9AA4AD',
        accent: '#3DD6B0',
        'on-accent': '#06231C',
        warning: '#F5B94A',
        'neutral-badge': '#6B7680'
      },
      borderRadius: {
        'nav-item': '8px',
        button: '10px',
        chip: '12px',
        card: '12px',
        bubble: '14px',
        composer: '16px',
        pill: '9999px'
      },
      fontFamily: {
        sans: ['Inter', 'system-ui', 'sans-serif'],
        mono: ['ui-monospace', 'Menlo', 'monospace']
      },
      spacing: {
        tap: '44px',
        sidebar: '260px',
        'chat-max': '720px'
      },
      fontSize: {
        'hero-desktop': ['28px', { lineHeight: '1.25' }],
        'hero-android': ['24px', { lineHeight: '1.25' }],
        section: ['22px', { lineHeight: '1.3' }],
        body: ['15px', { lineHeight: '1.6' }],
        'card-title': ['14px', { lineHeight: '1.4' }],
        meta: ['12px', { lineHeight: '1.4' }],
        terminal: ['12px', { lineHeight: '1.7' }],
        brand: ['20px', { lineHeight: '1.2' }]
      }
    }
  }
};
