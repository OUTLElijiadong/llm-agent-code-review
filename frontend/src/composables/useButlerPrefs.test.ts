import { beforeEach, describe, expect, it } from 'vitest'
import { BUTLER_PREFS_KEY, isExplicitSilentCursorMode, useButlerPrefs } from './useButlerPrefs'

describe('useButlerPrefs', () => {
  beforeEach(() => {
    window.localStorage.clear()
  })

  it('defaults to guided visual mode and tracks explicit silent toggle cleanly', () => {
    expect(isExplicitSilentCursorMode()).toBe(false)

    const { butlerPrefs, hasCustomButlerPrefs, isSilentCursorMode } = useButlerPrefs()
    expect(butlerPrefs.cursor_mode).toBe('guided')
    expect(isSilentCursorMode.value).toBe(false)
    expect(hasCustomButlerPrefs.value).toBe(false)

    butlerPrefs.cursor_mode = 'silent'
    expect(isSilentCursorMode.value).toBe(true)
    expect(hasCustomButlerPrefs.value).toBe(true)
    expect(isExplicitSilentCursorMode()).toBe(true)
    expect(window.localStorage.getItem(BUTLER_PREFS_KEY)).toContain('"silent"')

    butlerPrefs.cursor_mode = 'guided'
    expect(isSilentCursorMode.value).toBe(false)
    expect(isExplicitSilentCursorMode()).toBe(false)
    expect(window.localStorage.getItem(BUTLER_PREFS_KEY)).toBeNull()
  })
})
