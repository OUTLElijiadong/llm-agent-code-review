import { describe, expect, it } from 'vitest'
import { PRISM_DARK_THEME_NAME, PRISM_THEME_NAME, prismDarkThemeOption, prismThemeOption } from './prismTheme'

describe('prismTheme dark & light options', () => {
  it('defines distinct theme names and dark axis/tooltip contrast', () => {
    expect(PRISM_THEME_NAME).toBe('prism')
    expect(PRISM_DARK_THEME_NAME).toBe('prism-dark')
    expect(prismThemeOption.categoryAxis.axisLabel.color).not.toBe(prismDarkThemeOption.categoryAxis.axisLabel.color)
    expect(prismDarkThemeOption.tooltip.backgroundColor).toBe('#1F2330')
    expect(prismDarkThemeOption.pie.itemStyle.borderColor).toBe('#1A1E2B')
  })
})
