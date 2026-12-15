import { computed, reactive, watch } from 'vue'
import type { ButlerPrefsHint } from '@/utils/pageContext'

export const BUTLER_PREFS_KEY = 'prism:butler:prefs'
export const BUTLER_PREFS_CHANGED_EVENT = 'prism:butler-prefs-changed'

const DEFAULT_PREFS: Required<ButlerPrefsHint> = {
  reply_style: 'concise',
  review_focus: 'balanced',
  cursor_mode: 'guided',
  custom_note: '',
}

function sanitizeLocalPrefs(raw: unknown): Required<ButlerPrefsHint> {
  const parsed = (raw && typeof raw === 'object' ? raw : {}) as Partial<ButlerPrefsHint>
  return {
    reply_style: parsed.reply_style && ['concise', 'detailed', 'coach'].includes(parsed.reply_style)
      ? parsed.reply_style
      : DEFAULT_PREFS.reply_style,
    review_focus: parsed.review_focus && ['security', 'performance', 'maintainability', 'balanced'].includes(parsed.review_focus)
      ? parsed.review_focus
      : DEFAULT_PREFS.review_focus,
    cursor_mode: parsed.cursor_mode === 'silent' ? 'silent' : 'guided',
    custom_note: typeof parsed.custom_note === 'string'
      ? Array.from(parsed.custom_note).map(ch => (ch.charCodeAt(0) < 32 ? ' ' : ch)).join('').slice(0, 200)
      : '',
  }
}

export function isExplicitSilentCursorMode(): boolean {
  try {
    const raw = window.localStorage.getItem(BUTLER_PREFS_KEY)
    if (!raw) return false
    const parsed = JSON.parse(raw) as Partial<ButlerPrefsHint> | null
    return parsed?.cursor_mode === 'silent'
  } catch {
    return false
  }
}

function loadPrefsFromStorage(): Required<ButlerPrefsHint> {
  try {
    const raw = window.localStorage.getItem(BUTLER_PREFS_KEY)
    if (!raw) return { ...DEFAULT_PREFS }
    return sanitizeLocalPrefs(JSON.parse(raw))
  } catch {
    return { ...DEFAULT_PREFS }
  }
}

const butlerPrefs = reactive<Required<ButlerPrefsHint>>(loadPrefsFromStorage())
let hydrating = false

function assignPrefs(next: Required<ButlerPrefsHint>): void {
  hydrating = true
  try {
    butlerPrefs.reply_style = next.reply_style
    butlerPrefs.review_focus = next.review_focus
    butlerPrefs.cursor_mode = next.cursor_mode
    butlerPrefs.custom_note = next.custom_note
  } finally {
    hydrating = false
  }
}

const hasCustomButlerPrefs = computed<boolean>(() => (
  butlerPrefs.reply_style !== DEFAULT_PREFS.reply_style
  || butlerPrefs.review_focus !== DEFAULT_PREFS.review_focus
  || butlerPrefs.cursor_mode !== DEFAULT_PREFS.cursor_mode
  || Boolean(butlerPrefs.custom_note.trim())
))

const isSilentCursorMode = computed<boolean>(() => butlerPrefs.cursor_mode === 'silent')

watch(butlerPrefs, (val) => {
  if (hydrating) return
  const clean = sanitizeLocalPrefs(val)
  const customized = (
    clean.reply_style !== DEFAULT_PREFS.reply_style
    || clean.review_focus !== DEFAULT_PREFS.review_focus
    || clean.cursor_mode !== DEFAULT_PREFS.cursor_mode
    || Boolean(clean.custom_note.trim())
  )
  try {
    if (customized) {
      window.localStorage.setItem(BUTLER_PREFS_KEY, JSON.stringify(clean))
    } else {
      window.localStorage.removeItem(BUTLER_PREFS_KEY)
    }
    window.dispatchEvent(new CustomEvent(BUTLER_PREFS_CHANGED_EVENT, { detail: clean }))
  } catch { /* ignore storage unavailable */ }
}, { deep: true, flush: 'sync' })

export function syncButlerPrefsFromStorage(): void {
  assignPrefs(loadPrefsFromStorage())
}

if (typeof window !== 'undefined') {
  window.addEventListener('storage', (event: StorageEvent) => {
    if (event.key === BUTLER_PREFS_KEY || event.key === null) {
      syncButlerPrefsFromStorage()
    }
  })
}

export function useButlerPrefs() {
  syncButlerPrefsFromStorage()
  return {
    butlerPrefs,
    hasCustomButlerPrefs,
    isSilentCursorMode,
    syncButlerPrefsFromStorage,
  }
}
