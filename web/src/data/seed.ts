import type { Settings } from '../types'

export const uiFontLimits = {
  size: { min: 10, max: 32 },
  weight: { min: 100, max: 900 },
}

export const defaultSettings: Settings = {
  connectionSort: 'recent',
  connectionViewMode: 'grid',
  language: 'zh-CN',
  timezone: 'Asia/Shanghai',
  startPage: 'connections',
  autoReconnect: true,
  rememberWindow: true,
  confirmDisconnect: true,
  autoLock: '15',
  clipboardClear: true,
  auditEvents: true,
  theme: 'light',
  accent: 'sky',
  palette: 'native',
  density: 'compact',
  uiFontSize: 14,
  uiFontWeight: 450,
  reduceMotion: false,
  notifications: {
    connect: true,
    failure: true,
    weekly: false,
    desktop: false,
  },
  quietHours: '22:00 - 08:00',
}
