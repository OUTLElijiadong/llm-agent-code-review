import { expect, test } from "@playwright/test"

test("登录背景跟随鼠标，表单不位移，外围稀疏短粒子不侵入表单区，减少动态效果立即生效", async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto("/login")
  await expect(page.getByText("棱镜 Prism", { exact: true })).toBeVisible()
  await expect(page.getByText("代码审查 · 安全治理 · 智能体协作", { exact: true })).toBeVisible()
  const loginPage = page.locator(".login-page")
  const form = page.locator(".form-wrap")
  const card = page.locator(".form-card")
  const glow = page.locator(".login-ambience span")
  const particles = page.locator(".login-particles")
  const allParticles = particles.locator(".login-particle")
  const particle = allParticles.first()

  await expect(glow).toHaveCSS("pointer-events", "none")
  await expect.poll(() => glow.evaluate(node => getComputedStyle(node).animationName)).not.toBe("none")
  await expect(particles).toBeVisible()
  await expect(particles).toHaveCSS("pointer-events", "none")
  expect(await allParticles.count()).toBe(24)
  await expect.poll(() => particle.evaluate(node => getComputedStyle(node).animationName)).not.toBe("none")

  // 核对外围稀疏短粒子均在中央表单点击区域之外
  const cardBox = await card.boundingBox()
  expect(cardBox).not.toBeNull()
  const particleBoxes = await allParticles.evaluateAll(nodes =>
    nodes.map(node => {
      const rect = node.getBoundingClientRect()
      return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2, width: rect.width, height: rect.height }
    })
  )
  for (const p of particleBoxes) {
    const insideCard =
      cardBox! &&
      p.x >= cardBox.x + 12 &&
      p.x <= cardBox.x + cardBox.width - 12 &&
      p.y >= cardBox.y + 12 &&
      p.y <= cardBox.y + cardBox.height - 12
    expect(insideCard).toBe(false)
  }

  await expect(loginPage).toHaveCSS("transform", "none")
  const bounds = await form.boundingBox()
  const particleOffset = () => particles.evaluate(node => getComputedStyle(node).translate.split(" ").map(Number.parseFloat))
  await page.mouse.move(160, 140)
  const left = await glow.evaluate(node => getComputedStyle(node).getPropertyValue("--login-light-x"))
  await expect.poll(async () => (await particleOffset())[0]).toBeLessThan(-5)
  await page.mouse.move(1200, 170)
  await expect.poll(() => glow.evaluate(node => getComputedStyle(node).getPropertyValue("--login-light-x"))).not.toBe(left)
  await expect.poll(async () => (await particleOffset())[0]).toBeGreaterThan(5)
  expect(Math.abs((await particleOffset())[0])).toBeLessThan(26)
  expect(await form.boundingBox()).toEqual(bounds)

  // 保存 1440x900 桌面验收大图
  await page.screenshot({ path: testInfo.outputPath("login-1440x900.png"), fullPage: true })

  await loginPage.dispatchEvent("pointerleave")
  await expect.poll(async () => (await particleOffset())[0]).toBe(0)

  // 减少动态效果立即生效
  await page.emulateMedia({ reducedMotion: "reduce" })
  await expect(glow).toHaveCSS("animation-name", "none")
  await expect(glow).toHaveCSS("translate", "none")
  await expect(particles).toBeHidden()
  await expect(particle).toHaveCSS("animation-name", "none")
  await page.locator("input[autocomplete=\"username\"]").focus()
  await expect(page.locator("input[autocomplete=\"username\"]")).toBeFocused()
  await page.getByRole("link", { name: "注册" }).click()
  await expect(page).toHaveURL(/\/register$/)
})

test.describe("触屏登录", () => {
  test.use({ viewport: { width: 390, height: 690 }, hasTouch: true, isMobile: true })
  test("保留静态背景且表单可以操作", async ({ page }, testInfo) => {
      await page.goto("/login")
    await expect(page.getByText("棱镜 Prism", { exact: true })).toBeVisible()
    await expect(page.locator(".login-ambience span")).toHaveCSS("animation-name", "none")
    await expect(page.locator(".login-particles")).toBeHidden()
    await expect(page.getByRole("button", { name: "进入棱镜" })).toBeVisible()
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
    // 保存 390x690 移动验收大图
    await page.screenshot({ path: testInfo.outputPath("login-390x690.png"), fullPage: true })
  })
})

test.describe("平板登录", () => {
  test.use({ viewport: { width: 820, height: 1180 }, hasTouch: true, isMobile: true })

  test("横竖屏切换保留登录入口且无横向滚动", async ({ page }) => {
    await page.goto("/login")
    const form = page.getByRole("button", { name: "进入棱镜" })
    await expect(page.getByText("棱镜 Prism", { exact: true })).toBeVisible()
    for (const viewport of [{ width: 820, height: 1180 }, { width: 1180, height: 820 }]) {
      await page.setViewportSize(viewport)
      await expect(form).toBeInViewport()
      await expect(page.locator(".login-particles")).toBeHidden()
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(viewport.width)
    }
  })
})
