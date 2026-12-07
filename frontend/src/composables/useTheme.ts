import { computed, ref } from 'vue'

export type ThemeMode = 'light' | 'dark' | 'system'
export type ResolvedTheme = 'light' | 'dark'

const THEME_STORAGE_KEY = 'prism.theme'

const themeMode = ref<ThemeMode>('system')
const systemPrefersDark = ref(false)
let initialized = false
let mediaQuery: MediaQueryList | null = null

export const resolvedTheme = computed<ResolvedTheme>(() => {
  if (themeMode.value === 'system') {
    return systemPrefersDark.value ? 'dark' : 'light'
  }
  return themeMode.value
})

export const themeLabel = computed(() => {
  if (themeMode.value === 'dark') return '深色'
  if (themeMode.value === 'light') return '浅色'
  return '跟随系统'
})

function readStoredMode(): ThemeMode {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return 'system'
    const raw = window.localStorage.getItem(THEME_STORAGE_KEY)
    if (raw === 'light' || raw === 'dark' || raw === 'system') return raw
  } catch {
    /* 存储受限时回退跟随系统 */
  }
  return 'system'
}

function applyDomTheme(): void {
  if (typeof document === 'undefined') return
  const root = document.documentElement
  const next = resolvedTheme.value
  root.dataset.theme = next
  root.dataset.themeMode = themeMode.value
  root.classList.toggle('dark', next === 'dark')
  root.style.colorScheme = next
}

function onSystemMediaChange(event: MediaQueryListEvent): void {
  systemPrefersDark.value = event.matches
  applyDomTheme()
}

export function initTheme(): void {
  themeMode.value = readStoredMode()
  if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
    if (!mediaQuery) {
      mediaQuery = window.matchMedia('(prefers-color-scheme: dark)')
      mediaQuery.addEventListener?.('change', onSystemMediaChange)
    }
    systemPrefersDark.value = Boolean(mediaQuery.matches)
  }
  applyDomTheme()
  initialized = true
}

export function setTheme(mode: ThemeMode): void {
  themeMode.value = mode
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.setItem(THEME_STORAGE_KEY, mode)
    }
  } catch {
    /* ignore */
  }
  applyDomTheme()
}

export function cycleTheme(): ThemeMode {
  const order: ThemeMode[] = ['light', 'dark', 'system']
  const idx = order.indexOf(themeMode.value)
  const next = order[(idx + 1) % order.length]
  setTheme(next)
  return next
}

export function useTheme() {
  if (!initialized && typeof window !== 'undefined') {
    initTheme()
  }
  return {
    themeMode,
    resolvedTheme,
    themeLabel,
    initTheme,
    setTheme,
    cycleTheme,
  }
}
