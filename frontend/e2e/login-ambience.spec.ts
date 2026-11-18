import { expect, test } from '@playwright/test'

test('登录背景跟随鼠标，表单不位移，减少动态效果立即生效', async ({ page }) => {
  await page.goto('/login')
  await expect(page.getByText('棱镜 Prism', { exact: true })).toBeVisible()
  await expect(page.getByText('代码审查 · 安全治理 · 智能体协作', { exact: true })).toBeVisible()
  const form = page.locator('.form-wrap')
  await expect(page.locator('.login-page.page-fade-enter-active')).toHaveCount(0)
  const bounds = await form.boundingBox()
  const glow = page.locator('.login-ambience span')
  await expect(glow).toHaveCSS('pointer-events', 'none')
  await expect.poll(() => glow.evaluate(node => getComputedStyle(node).animationName)).not.toBe('none')

  await page.mouse.move(160, 140)
  const left = await glow.evaluate(node => getComputedStyle(node).getPropertyValue('--login-light-x'))
  await page.mouse.move(1200, 170)
  await expect.poll(() => glow.evaluate(node => getComputedStyle(node).getPropertyValue('--login-light-x'))).not.toBe(left)
  expect(await form.boundingBox()).toEqual(bounds)

  await page.emulateMedia({ reducedMotion: 'reduce' })
  await expect(glow).toHaveCSS('animation-name', 'none')
  await expect(glow).toHaveCSS('translate', 'none')
  await page.locator('input[autocomplete="username"]').focus()
  await expect(page.locator('input[autocomplete="username"]')).toBeFocused()
  await page.getByRole('link', { name: '注册' }).click()
  await expect(page).toHaveURL(/\/register$/)
})

test.describe('触屏登录', () => {
  test.use({ viewport: { width: 390, height: 690 }, hasTouch: true, isMobile: true })
  test('保留静态背景且表单可以操作', async ({ page }) => {
    await page.goto('/login')
    await expect(page.getByText('棱镜 Prism', { exact: true })).toBeVisible()
    await expect(page.locator('.login-ambience span')).toHaveCSS('animation-name', 'none')
    await expect(page.getByRole('button', { name: '进入棱镜' })).toBeVisible()
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
  })
})
