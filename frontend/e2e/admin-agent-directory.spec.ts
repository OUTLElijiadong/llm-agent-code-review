import { expect, test } from '@playwright/test'

test.use({ serviceWorkers: 'block', viewport: { width: 390, height: 844 } })

const directoryPath = '/api/admin/governance/agents'
const fixtureToken = 'admin-agent-directory-fixture'
const forbiddenMessage = '当前账号无权查看 Agent 目录'
const usageCode = 'fixture_usage_agent'

const directory = [
  {
    code: usageCode,
    name: '用量记录',
    category: 'analytics',
    description: '汇总用量指标',
    status: 'idle',
    is_enabled: 1,
    priority: 25,
    auto_approval_threshold: 0.7,
    memory_count: 12,
    knowledge_count: 8,
    skills: ['fixture_usage_records'],
  },
  {
    code: 'fixture_report_agent',
    name: '报告整理',
    category: 'output',
    description: '整理项目报告',
    status: 'idle',
    is_enabled: 1,
    skills: [],
  },
]

test('窄屏 Agent 目录就地搜索与查看详情，403 后清除旧目录', async ({ page, baseURL }) => {
  const localOrigin = new URL(baseURL!).origin
  const directoryReads: Array<{ query: string; authorization: string | undefined }> = []
  const unexpectedWrites: string[] = []
  let forbidden = false
  await page.addInitScript(token => localStorage.setItem('review_token', token), fixtureToken)

  await page.route('**/*', async route => {
    const request = route.request()
    const url = new URL(request.url())
    if (!['GET', 'HEAD'].includes(request.method())) {
      unexpectedWrites.push(request.method() + ' ' + url.pathname)
      return route.abort('blockedbyclient')
    }
    if (url.origin !== localOrigin) return route.abort('blockedbyclient')
    if (!url.pathname.startsWith('/api/')) return route.continue()

    let data: unknown = []
    if (url.pathname === '/api/auth/me') {
      data = { id: 704, username: 'agent-directory-fixture', role: 'admin', status: 1 }
    } else if (url.pathname === '/api/rbac/users/704/roles') {
      data = [{ id: 2, code: 'admin' }]
    } else if (url.pathname.endsWith('/data-scope')) {
      data = { scope: 'all' }
    } else if (url.pathname === directoryPath) {
      directoryReads.push({ query: url.search, authorization: request.headers().authorization })
      if (forbidden) {
        return route.fulfill({
          status: 403,
          json: { code: 40300, message: forbiddenMessage, data: null },
        })
      }
      data = directory
    }
    await route.fulfill({ json: { code: 0, message: 'ok', data } })
  })

  await page.goto('/admin/governance?section=agents')
  const panel = page.locator('.agent-directory')
  const cards = panel.getByRole('article')
  const search = panel.getByRole('textbox', { name: '搜索 Agent' })
  await expect(page.getByRole('heading', { name: 'Agent 目录', exact: true })).toBeVisible()
  await expect(cards).toHaveCount(2)
  await expect(panel.getByRole('status')).toHaveText('已加载 2 个 Agent')
  expect(await panel.evaluate(element => element.scrollWidth <= element.clientWidth + 1)).toBe(true)

  await search.fill('报告')
  await expect(cards).toHaveCount(1)
  await expect(cards.getByRole('heading', { name: '报告整理' })).toBeVisible()
  await search.fill('  FIXTURE_USAGE_AGENT  ')
  const selectedCard = panel.getByRole('article', { name: '用量记录' })
  await expect(selectedCard).toBeVisible()
  await expect(panel.getByRole('status')).toHaveText('显示 1 / 2 个 Agent')
  await selectedCard.getByRole('button', { name: '查看能力与治理详情' }).press('Enter')
  await expect(selectedCard.locator('code')).toHaveText(usageCode)
  await expect(selectedCard.getByText('已登记能力（1）')).toBeVisible()
  expect(await selectedCard.evaluate(element => element.scrollWidth <= element.clientWidth + 1)).toBe(true)
  expect(directoryReads).toEqual([{ query: '', authorization: 'Bearer ' + fixtureToken }])

  forbidden = true
  const [response] = await Promise.all([
    page.waitForResponse(result => new URL(result.url()).pathname === directoryPath),
    page.getByRole('button', { name: '刷新', exact: true }).click(),
  ])
  expect(response.status()).toBe(403)
  await expect(panel.getByRole('alert')).toContainText(forbiddenMessage)
  await expect(cards).toHaveCount(0)
  await expect(panel.getByText(usageCode, { exact: true })).toHaveCount(0)
  await expect(search).toHaveCount(0)
  expect(directoryReads).toEqual(Array.from({ length: 2 }, () => ({ query: '', authorization: 'Bearer ' + fixtureToken })))
  expect(unexpectedWrites).toEqual([])
})
