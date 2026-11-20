import { expect, test, type Page } from '@playwright/test'

type AdminRole = 'admin' | 'super_admin'

async function mockAdminApi(page: Page, role: AdminRole): Promise<string[]> {
  const writes: string[] = []
  await page.addInitScript(() => localStorage.setItem('review_token', 'admin-section-navigation-fixture'))
  await page.route('**/*', async route => {
    const hostname = new URL(route.request().url()).hostname
    if (hostname === '127.0.0.1' || hostname === 'localhost') {
      await route.continue()
      return
    }
    await route.abort('blockedbyclient')
  })
  await page.route('**/api/**', async route => {
    const request = route.request()
    const url = new URL(request.url())
    if (!url.pathname.startsWith('/api/')) return route.fallback()
    const method = request.method()
    if (!['GET', 'HEAD', 'OPTIONS'].includes(method)) writes.push(method + ' ' + url.pathname)

    let data: unknown = []
    if (url.pathname === '/api/auth/me') {
      data = { id: 701, username: '分区导航测试', role, status: 1 }
    } else if (/\/api\/rbac\/users\/\d+\/roles$/.test(url.pathname)) {
      data = [{ id: role === 'super_admin' ? 1 : 2, code: role }]
    } else if (url.pathname.endsWith('/data-scope')) {
      data = { scope: 'all' }
    } else if (url.pathname === '/api/enterprises/mine') {
      data = []
    }

    await route.fulfill({ json: { code: 0, message: 'ok', data } })
  })
  return writes
}

function sectionTrigger(page: Page, title: string) {
  return page.getByRole('button', { name: '切换管理分区，当前：' + title, exact: true })
}

async function openSectionDialog(page: Page, title: string) {
  const trigger = sectionTrigger(page, title)
  await expect(trigger).toBeVisible()
  await trigger.focus()
  await page.keyboard.press('Enter')
  const dialog = page.getByRole('dialog', { name: '切换管理分区', exact: true })
  await expect(dialog).toBeVisible()
  return { trigger, dialog }
}

test('管理员用键盘切换管理分区，焦点、历史与刷新保留当前选区', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  const writes = await mockAdminApi(page, 'admin')
  await page.goto('/admin/operations?section=overview')

  const { trigger, dialog } = await openSectionDialog(page, '运行总览')
  const overview = dialog.getByRole('link', { name: '运行总览', exact: true })
  await expect(overview).toHaveAttribute('aria-current', 'page')
  await expect(overview).toHaveAttribute('href', /(?:section=overview|\/admin\/overview)/)

  await page.keyboard.press('Escape')
  await expect(dialog).toBeHidden()
  await expect(trigger).toBeFocused()

  const reopened = await openSectionDialog(page, '运行总览')
  const jobs = reopened.dialog.getByRole('link', { name: '任务调度', exact: true })
  await expect(jobs).toHaveAttribute('href', /(?:section=jobs|\/admin\/jobs)/)
  await jobs.focus()
  await page.keyboard.press('Enter')
  await expect(page).toHaveURL(/\/admin\/operations\?.*section=jobs/)
  await expect(sectionTrigger(page, '任务调度')).toBeFocused()

  await page.reload()
  await expect(page).toHaveURL(/\/admin\/operations\?.*section=jobs/)
  const { dialog: jobsDialog } = await openSectionDialog(page, '任务调度')
  await expect(jobsDialog.getByRole('link', { name: '任务调度', exact: true })).toHaveAttribute('aria-current', 'page')
  await page.keyboard.press('Escape')

  await page.goBack()
  await expect(page).toHaveURL(/\/admin\/operations\?.*section=overview/)
  await expect(sectionTrigger(page, '运行总览')).toBeVisible()
  await page.reload()
  await expect(sectionTrigger(page, '运行总览')).toBeVisible()
  expect(writes).toEqual([])
})

test('管理分区选项在 320、390 和 1440 像素下均不产生横向溢出', async ({ page }) => {
  const writes = await mockAdminApi(page, 'admin')

  for (const width of [320, 390, 1440]) {
    await page.setViewportSize({ width, height: 900 })
    await page.goto('/admin/operations?section=overview')
    const { dialog } = await openSectionDialog(page, '运行总览')
    await expect(dialog.getByRole('link', { name: '运行总览', exact: true })).toHaveAttribute('aria-current', 'page')

    const layout = await page.evaluate(() => ({
      viewport: window.innerWidth,
      document: document.documentElement.scrollWidth,
    }))
    expect(layout.document, '页面在 ' + width + 'px 下出现横向溢出').toBeLessThanOrEqual(layout.viewport)

    const bounds = await dialog.evaluate(element => {
      const rect = element.getBoundingClientRect()
      return { left: rect.left, right: rect.right, scrollWidth: element.scrollWidth, clientWidth: element.clientWidth }
    })
    expect(bounds.left, '分区弹窗在 ' + width + 'px 下超出左边界').toBeGreaterThanOrEqual(0)
    expect(bounds.right, '分区弹窗在 ' + width + 'px 下超出右边界').toBeLessThanOrEqual(width)
    expect(bounds.scrollWidth, '分区弹窗在 ' + width + 'px 下出现内部横向溢出').toBeLessThanOrEqual(bounds.clientWidth + 1)

    await page.keyboard.press('Escape')
    expect(writes).toEqual([])
  }
})

test('普通管理员看不到超管分区，超管只读看见该入口且不进入敏感操作', async ({ page }) => {
  const adminWrites = await mockAdminApi(page, 'admin')
  await page.goto('/admin/operations?section=overview')
  const regular = await openSectionDialog(page, '运行总览')
  await expect(regular.dialog.getByRole('link', { name: '渗透执行核查', exact: true })).toHaveCount(0)
  await page.keyboard.press('Escape')
  expect(adminWrites).toEqual([])

  await page.unrouteAll({ behavior: 'wait' })
  const superAdminWrites = await mockAdminApi(page, 'super_admin')
  await page.goto('/admin/operations?section=overview')
  const elevated = await openSectionDialog(page, '运行总览')
  await expect(elevated.dialog.getByRole('link', { name: '渗透执行核查', exact: true })).toBeVisible()
  await expect(page).toHaveURL(/\/admin\/operations\?.*section=overview/)
  await page.keyboard.press('Escape')
  expect(superAdminWrites).toEqual([])
})

test('运行指标和开放告警各自恢复，翻页及重试只读取所属区域', async ({ page }) => {
  const writes = await mockAdminApi(page, 'admin')
  const pages: number[] = []
  let summaries = 0
  let nextPageReads = 0
  await page.route('**/api/admin/observability/**', async route => {
    const request = route.request()
    if (request.method() !== 'GET') return route.fallback()
    const url = new URL(request.url())
    let data: unknown
    if (url.pathname === '/api/admin/observability/overview') {
      if (++summaries === 1) {
        return route.fulfill({ status: 503, json: { code: 50300, message: '合成运行指标读取失败' } })
      }
      data = { job_runs: 17 }
    } else if (url.pathname === '/api/admin/observability/alerts/page') {
      const selectedPage = Number(url.searchParams.get('page'))
      expect(url.searchParams.get('status')).toBe('open')
      expect(url.searchParams.get('page_size')).toBe('20')
      pages.push(selectedPage)
      if (selectedPage === 2 && ++nextPageReads === 1) {
        return route.fulfill({ status: 503, json: { code: 50300, message: '合成告警第二页读取失败' } })
      }
      data = {
        items: [{ id: selectedPage, title: '成对告警第 ' + selectedPage + ' 页', status: 'open', severity: 'warning' }],
        total: 21, page: selectedPage, pages: 2, page_size: 20,
      }
    } else return route.fallback()
    await route.fulfill({ json: { code: 0, data } })
  })

  await page.goto('/admin/operations?section=observability')
  const metrics = page.locator('.panel').filter({ has: page.getByRole('heading', { name: '运行指标', exact: true }) })
  const alerts = page.locator('.panel').filter({ has: page.getByRole('heading', { name: /^开放告警/ }) })
  await expect(metrics.getByRole('alert')).toBeVisible()
  await expect(alerts.getByText('成对告警第 1 页', { exact: true })).toBeVisible()

  await alerts.locator('.btn-next').click()
  await expect(alerts.getByRole('alert')).toBeVisible()
  await expect(alerts.getByText('成对告警第 1 页', { exact: true })).toHaveCount(0)
  await expect(alerts.locator('.el-pagination')).toContainText('21')
  expect(summaries).toBe(1)

  await alerts.getByRole('button', { name: '重试', exact: true }).click()
  await expect(alerts.getByText('成对告警第 2 页', { exact: true })).toBeVisible()
  await expect(metrics.getByRole('alert')).toBeVisible()
  expect(summaries).toBe(1)

  await metrics.getByRole('button', { name: '重试', exact: true }).click()
  await expect(metrics.locator('.metric').filter({ hasText: '调度执行次数' })).toContainText('17')
  await expect(alerts.getByText('成对告警第 2 页', { exact: true })).toBeVisible()
  expect(pages).toEqual([1, 2, 2])
  expect(summaries).toBe(2)
  expect(writes).toEqual([])
})
