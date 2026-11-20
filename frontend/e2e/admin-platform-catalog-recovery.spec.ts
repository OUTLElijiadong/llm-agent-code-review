import { expect, test, type Locator, type Page } from '@playwright/test'

test.use({ serviceWorkers: 'block' })

const timestamp = '2026-11-01T00:00:00Z'
const templates = [
  { id: 1, name: '风险简报', type: 'simple', is_builtin: 1 },
  { id: 2, name: '风险详报', type: 'detailed', is_builtin: 0 },
  { id: 3, name: '常规简报', type: 'simple', is_builtin: 0 },
].map(template => ({
  ...template,
  content: '<p>合成模板</p>',
  create_time: timestamp,
  update_time: timestamp,
}))

const betaCodes = Array.from({ length: 22 }, (_, index) => ({
  id: index + 1,
  display_prefix: '合成样例-' + String(index + 1).padStart(2, '0'),
  status: index % 2 === 0 ? 'active' : 'used',
  expires_at: '2099-01-01T00:00:00Z',
  created_by: 61,
  create_time: timestamp,
}))

type BetaRead = { page: number; status: string }

async function mockPlatformCatalog(page: Page, options: {
  protectedAdmin?: boolean
  failTemplateRefresh?: boolean
  failInitialBetaAndPageTwo?: boolean
} = {}) {
  const role = options.protectedAdmin ? 'super_admin' : 'admin'
  const username = options.protectedAdmin ? 'admin' : 'platform-fixture-admin'
  const writes: string[] = []
  const templateReads: Record<string, string>[] = []
  const betaReads: BetaRead[] = []
  let failedBetaPageTwo = false

  await page.addInitScript(() => localStorage.setItem('review_token', 'platform-catalog-fixture'))
  await page.route('**/*', async route => {
    const request = route.request()
    const url = new URL(request.url())
    if (!['127.0.0.1', 'localhost'].includes(url.hostname)) {
      await route.abort('blockedbyclient')
      return
    }
    if (request.method() !== 'GET') {
      writes.push(request.method() + ' ' + url.pathname)
      await route.abort('blockedbyclient')
      return
    }
    if (!url.pathname.startsWith('/api/')) {
      await route.continue()
      return
    }

    let data: unknown = []
    switch (url.pathname) {
      case '/api/auth/me':
        data = { id: 61, username, role, status: 1 }
        break
      case '/api/rbac/users/61/roles':
        data = [{ id: 4, code: role }]
        break
      case '/api/rbac/users/61/permissions':
        data = ['report:template_manage']
        break
      case '/api/rbac/users/61/data-scope':
        data = { scope: 'all' }
        break
      case '/api/reports/templates':
        templateReads.push(Object.fromEntries(url.searchParams))
        if (options.failTemplateRefresh && templateReads.length === 2) {
          await route.fulfill({ status: 503, json: { code: 50301, message: '合成模板刷新失败' } })
          return
        }
        data = templateReads.length >= 3
          ? templates.map(template => template.id === 1 ? { ...template, name: '风险简报已同步' } : template)
          : templates
        break
      case '/api/admin/beta-codes': {
        const current = Number(url.searchParams.get('page') || '1')
        const pageSize = Number(url.searchParams.get('page_size') || '20')
        const status = url.searchParams.get('status') || ''
        betaReads.push({ page: current, status })

        const firstRead = betaReads.length === 1
        const firstPageTwo = current === 2 && !status && !failedBetaPageTwo
        if (options.failInitialBetaAndPageTwo && (firstRead || firstPageTwo)) {
          if (firstPageTwo) failedBetaPageTwo = true
          await route.fulfill({ status: 503, json: { code: 50302, message: '合成内测码读取失败' } })
          return
        }

        const filtered = status ? betaCodes.filter(code => code.status === status) : betaCodes
        const start = (current - 1) * pageSize
        data = {
          items: filtered.slice(start, start + pageSize),
          total: filtered.length,
          page: current,
          page_size: pageSize,
          pages: Math.ceil(filtered.length / pageSize),
        }
        break
      }
    }
    await route.fulfill({ json: { code: 0, message: 'ok', data } })
  })
  return { writes, templateReads, betaReads }
}

async function expectInsideMobileViewport(dialog: Locator): Promise<void> {
  await expect(dialog).toBeVisible()
  const bounds = await dialog.boundingBox()
  expect(bounds).not.toBeNull()
  expect(bounds!.x).toBeGreaterThanOrEqual(0)
  expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(390)
}

test('报告模板按名称和类型就地筛选，刷新失败保留结果并可回读', async ({ page }) => {
  const api = await mockPlatformCatalog(page, { failTemplateRefresh: true })
  await page.goto('/admin/platform?section=report-templates')

  const view = page.locator('.template-manage-page')
  await expect(view.getByRole('heading', { name: '报告模板管理', exact: true })).toBeVisible()
  await expect(view.getByText('常规简报', { exact: true })).toBeVisible()

  await view.getByRole('textbox', { name: '搜索模板名称', exact: true }).fill('风险')
  await expect(view.getByText('风险详报', { exact: true })).toBeVisible()
  await expect(view.getByText('常规简报', { exact: true })).toHaveCount(0)

  await view.getByRole('button', { name: '筛选模板', exact: true }).click()
  const filter = page.getByRole('dialog', { name: '筛选模板', exact: true })
  await filter.getByRole('combobox', { name: '模板类型', exact: true }).press('ArrowDown', { timeout: 8000 })
  await page.getByRole('option', { name: '简洁模板 (Simple)', exact: true }).click()
  await expect(view.getByText('风险详报', { exact: true })).toBeVisible()
  await filter.getByRole('button', { name: '应用', exact: true }).click()
  await expect(filter).not.toBeVisible()
  await expect(view.getByText('风险简报', { exact: true })).toBeVisible()
  await expect(view.getByText('风险详报', { exact: true })).toHaveCount(0)
  expect(api.templateReads).toEqual([{}])

  await view.getByRole('button', { name: '刷新报告模板', exact: true }).click()
  await expect(view.getByTestId('report-templates-load-error')).toBeVisible()
  await expect(view.getByText('风险简报', { exact: true })).toBeVisible()
  expect(api.templateReads).toEqual([{}, {}])
  await view.getByTestId('retry-report-templates').click()
  await expect(view.getByText('风险简报已同步', { exact: true })).toBeVisible()
  await expect(view.getByTestId('report-templates-load-error')).not.toBeVisible()
  await expect(view.getByText('风险详报', { exact: true })).toHaveCount(0)
  expect(api.templateReads).toEqual([{}, {}, {}])
  expect(api.writes).toEqual([])
})

test('390px 内测码错误就地重试，筛选单次读取且浮层可回焦', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  const api = await mockPlatformCatalog(page, { failInitialBetaAndPageTwo: true })
  await page.goto('/admin/platform?section=beta-codes')

  const view = page.locator('.beta-code-page')
  const error = view.getByRole('alert').and(view.getByTestId('beta-code-list-error'))
  const retry = error.getByRole('button', { name: '重试', exact: true })
  await expect(error).toContainText('合成内测码读取失败')
  await expect(view.getByText('暂无内测码', { exact: true })).toHaveCount(0)
  expect(api.betaReads).toEqual([{ page: 1, status: '' }])
  await retry.click()
  await expect(view.getByText('合成样例-01', { exact: true })).toBeVisible()
  await expect(error).not.toBeVisible()
  await expect(view.getByTestId('delete-beta-code')).toHaveCount(0)

  const pager = view.locator('.el-pagination')
  await pager.locator('.el-pager').getByText('2', { exact: true }).click()
  await expect(error).toContainText('合成内测码读取失败')
  await expect(pager.locator('.el-pager .is-active')).toHaveText('2')
  expect(api.betaReads).toEqual([{ page: 1, status: '' }, { page: 1, status: '' }, { page: 2, status: '' }])
  await retry.click()
  await expect(view.getByText('合成样例-21', { exact: true })).toBeVisible()
  await expect(pager.locator('.el-pager .is-active')).toHaveText('2')

  const filterButton = view.getByRole('button', { name: '筛选内测码', exact: true })
  await filterButton.click()
  const filter = page.getByRole('dialog', { name: '筛选内测码', exact: true })
  await expectInsideMobileViewport(filter)
  const status = filter.getByRole('combobox', { name: '内测码状态', exact: true })
  await status.selectOption('active')
  expect(api.betaReads).toHaveLength(4)
  await filter.getByRole('button', { name: '应用', exact: true }).click()
  await expect(filter).not.toBeVisible()
  await expect(view.getByText('合成样例-01', { exact: true })).toBeVisible()
  await expect(view.getByText('合成样例-02', { exact: true })).toHaveCount(0)

  await filterButton.click()
  await status.selectOption('used')
  await page.keyboard.press('Escape')
  await expect(filter).not.toBeVisible()
  await expect(filterButton).toBeFocused()
  expect(api.betaReads).toHaveLength(5)
  await filterButton.click()
  await expect(status).toHaveValue('active')
  await status.selectOption('used')
  await filter.getByRole('button', { name: '应用', exact: true }).click()
  await expect(view.getByText('合成样例-02', { exact: true })).toBeVisible()
  await expect(view.getByText('合成样例-01', { exact: true })).toHaveCount(0)
  expect(api.betaReads).toEqual([
    { page: 1, status: '' },
    { page: 1, status: '' },
    { page: 2, status: '' },
    { page: 2, status: '' },
    { page: 1, status: 'active' },
    { page: 1, status: 'used' },
  ])

  const generate = view.getByRole('button', { name: '生成内测码', exact: true })
  await generate.click()
  const generator = page.getByRole('dialog', { name: '生成内测码', exact: true })
  await expectInsideMobileViewport(generator)
  await generator.getByRole('button', { name: '取消', exact: true }).click()
  await expect(generator).not.toBeVisible()
  await expect(generate).toBeFocused()
  expect(api.writes).toEqual([])
})

test('受保护 admin 保留内测码删除入口', async ({ page }) => {
  const api = await mockPlatformCatalog(page, { protectedAdmin: true })
  await page.goto('/admin/platform?section=beta-codes')

  const firstCode = page.getByTestId('code-cards').getByRole('listitem')
    .filter({ hasText: '合成样例-01' })
  await expect(firstCode.getByTestId('delete-beta-code')).toBeVisible()
  expect(api.writes).toEqual([])
})
