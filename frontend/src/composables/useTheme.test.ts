import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { initTheme, setTheme, cycleTheme, useTheme } from './useTheme'

describe('useTheme 主题切换与持久化', () => {
  beforeEach(() => {
    window.localStorage.clear()
    document.documentElement.classList.remove('dark')
    delete document.documentElement.dataset.theme
    initTheme()
  })

  afterEach(() => {
    window.localStorage.clear()
    document.documentElement.classList.remove('dark')
    delete document.documentElement.dataset.theme
  })

  it('支持浅色、深色与跟随系统切换，并同步 html.dark 与 localStorage', () => {
    const { themeMode, resolvedTheme } = useTheme()
    expect(themeMode.value).toBe('system')

    setTheme('dark')
    expect(themeMode.value).toBe('dark')
    expect(resolvedTheme.value).toBe('dark')
    expect(document.documentElement.classList.contains('dark')).toBe(true)
    expect(document.documentElement.dataset.theme).toBe('dark')
    expect(window.localStorage.getItem('prism.theme')).toBe('dark')

    setTheme('light')
    expect(resolvedTheme.value).toBe('light')
    expect(document.documentElement.classList.contains('dark')).toBe(false)
    expect(document.documentElement.dataset.theme).toBe('light')

    const next = cycleTheme()
    expect(next).toBe('dark')
  })
})
