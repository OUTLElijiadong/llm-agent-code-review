import { expect, test, type Locator, type Page } from '@playwright/test'

test.use({ serviceWorkers: 'block' })

const pagePath = '/admin/governance?section=skills'
const recordPath = '/api/agents/skill-records'
const alphaPath = '/api/agents/alpha/skills'
const betaPath = '/api/agents/beta/skills'
const unfilteredSummary = '合成的未筛选调用记录'
const filteredSummary = '合成的 Beta 定时调用记录'

function skillMetadata(agent: string) {
  return {
    name: agent + '.self_improve',
    agent_name: agent,
    description: '合成 Skill 元数据',
    type: 'self_improvement',
    invocable: false,
  }
}

function samePath(url: string, path: string) {
  return new URL(url).pathname === path
}

async function mockSkillApi(page: Page, waitForAlpha: Promise<void> = Promise.resolve(), alphaStatus = 200) {
  const writes: string[] = []
  const skillReads: string[] = []
  const recordReads: Array<{ agentName: string | null; triggerType: string | null; limit: string | null }> = []
  await page.addInitScript(() => localStorage.setItem('review_token', 'admin-skill-manager-fixture'))
  await page.route('**/*', async route => {
    const { hostname } = new URL(route.request().url())
    if (hostname === '127.0.0.1' || hostname === 'localhost') {
      await route.continue()
      return
    }
    await route.abort('blockedbyclient')
  })
  await page.route(url => url.pathname.startsWith('/api/'), async route => {
    const request = route.request()
    const url = new URL(request.url())
    if (request.method() !== 'GET') {
      writes.push(request.method() + ' ' + url.pathname)
      await route.abort('blockedbyclient')
      return
    }
    if (url.hostname !== '127.0.0.1' && url.hostname !== 'localhost') {
      await route.abort('blockedbyclient')
      return
    }

    let data: unknown = []
    if (url.pathname === '/api/auth/me') {
      data = { id: 702, username: '技能管理测试', role: 'admin', status: 1 }
    } else if (/^\/api\/rbac\/users\/\d+\/roles$/.test(url.pathname)) {
      data = [{ id: 2, code: 'admin' }]
    } else if (url.pathname.endsWith('/data-scope')) {
      data = { scope: 'all' }
    } else if (url.pathname === '/api/agents/runtime') {
      data = [{ code: 'alpha', name: 'Alpha' }, { code: 'beta', name: 'Beta' }]
    } else if (url.pathname === alphaPath || url.pathname === betaPath) {
      const agent = url.pathname === alphaPath ? 'alpha' : 'beta'
      skillReads.push(agent)
      if (agent === 'alpha') {
        await waitForAlpha
        if (alphaStatus !== 200) {
          return route.fulfill({ status: alphaStatus, json: { code: 50300, message: '迟到的 Alpha 错误' } })
        }
      }
      data = [skillMetadata(agent)]
    } else if (url.pathname === recordPath) {
      const agentName = url.searchParams.get('agent_name')
      const triggerType = url.searchParams.get('trigger_type')
      recordReads.push({ agentName, triggerType, limit: url.searchParams.get('limit') })
      const filtered = agentName === 'beta' && triggerType === 'scheduled'
      data = [{
        id: filtered ? 2 : 1,
        agent_name: filtered ? 'beta' : 'alpha',
        skill_name: filtered ? 'beta.self_improve' : 'alpha.self_improve',
        trigger_type: filtered ? 'scheduled' : 'manual',
        success: true,
        effect: 'success',
        duration_ms: 37,
        output_summary: filtered ? filteredSummary : unfilteredSummary,
        create_time: '2026-11-20T00:00:00Z',
      }]
    }
    await route.fulfill({ json: { code: 0, message: 'ok', data } })
  })
  return { writes, skillReads, recordReads }
}

async function selectOption(page: Page, select: Locator, option: string | RegExp) {
  await select.press('ArrowDown', { timeout: 8000 })
  await page.getByRole('option', { name: option, exact: true }).click({ timeout: 8000 })
}

async function settleRender(page: Page) {
  await page.evaluate(() => new Promise<void>(resolve => {
    requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
  }))
}

for (const alphaStatus of [200, 503]) {
  test('切换 Agent 后忽略旧技能读取的 HTTP ' + alphaStatus + ' 回执', async ({ page }) => {
    let settleAlpha: () => void = () => undefined
    const alphaHold = new Promise<void>(resolve => { settleAlpha = resolve })
    const { writes, skillReads } = await mockSkillApi(page, alphaHold, alphaStatus)
    await page.goto(pagePath)

    const skills = page.locator('.el-card').filter({
      has: page.getByText(/^Skill 列表(?:与手动调用)?$/),
    })
    const primarySelect = skills.getByRole('combobox')
    try {
      await Promise.all([
        page.waitForRequest(request => samePath(request.url(), alphaPath), { timeout: 15_000 }),
        selectOption(page, primarySelect, 'Alpha (alpha)'),
      ])
      await selectOption(page, primarySelect, 'Beta (beta)')
      await expect(skills.getByText('beta.self_improve', { exact: true })).toBeVisible()
      const alphaResponded = page.waitForResponse(response => samePath(response.url(), alphaPath))
      settleAlpha()
      const alphaResponse = await alphaResponded
      expect(alphaResponse.status()).toBe(alphaStatus)
      expect(await alphaResponse.finished()).toBeNull()
      await settleRender(page)

      await expect(skills.getByText('Beta (beta)', { exact: true })).toBeVisible()
      await expect(skills.getByText('beta.self_improve', { exact: true })).toBeVisible()
      await expect(skills.getByText('alpha.self_improve', { exact: true })).toHaveCount(0)
      await expect(page.getByText('迟到的 Alpha 错误', { exact: true })).toHaveCount(0)
      await expect(page.getByText('Skill 列表读取失败', { exact: true })).toHaveCount(0)
      expect(skillReads).toEqual(['alpha', 'beta'])
      expect(writes).toEqual([])
    } finally {
      settleAlpha()
    }
  })
}

test('390 像素下在浮层集中筛选，Escape 回焦，应用只读取一次调用记录', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  const { writes, recordReads, skillReads } = await mockSkillApi(page)
  await page.goto(pagePath)

  const records = page.locator('.el-card').filter({
    has: page.getByText(/^(?:Skill )?调用记录$/),
  })
  const trigger = records.getByRole('button', { name: '筛选调用记录', exact: true })
  const dialog = page.getByRole('dialog', { name: '筛选调用记录', exact: true })
  const recordAgent = dialog.getByRole('combobox', { name: '调用记录 Agent', exact: true })
  const triggerType = dialog.getByRole('combobox', { name: '触发类型', exact: true })
  await expect(records.getByText(unfilteredSummary, { exact: true })).toBeVisible()
  expect(recordReads).toEqual([{ agentName: null, triggerType: null, limit: '30' }])
  await expect(records.getByRole('combobox')).toHaveCount(0)

  await trigger.focus()
  await page.keyboard.press('Enter')
  await expect(dialog).toBeVisible()
  const bounds = await dialog.evaluate(element => {
    const { left, right } = element.getBoundingClientRect()
    return { left, right, scrollWidth: element.scrollWidth, clientWidth: element.clientWidth }
  })
  expect(bounds.left).toBeGreaterThanOrEqual(0)
  expect(bounds.right).toBeLessThanOrEqual(390)
  expect(bounds.scrollWidth).toBeLessThanOrEqual(bounds.clientWidth + 1)
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)

  await selectOption(page, recordAgent, /^Beta(?: \(beta\))?$/)
  await page.keyboard.press('Escape')
  await expect(dialog).toBeHidden()
  await expect(trigger).toBeFocused()
  await settleRender(page)
  expect(recordReads).toHaveLength(1)

  await page.keyboard.press('Enter')
  await expect(dialog).toBeVisible()
  await selectOption(page, recordAgent, /^Beta(?: \(beta\))?$/)
  await selectOption(page, triggerType, '定时')
  expect(recordReads).toHaveLength(1)
  await dialog.getByRole('button', { name: /^(?:应用|应用筛选)$/ }).click()
  await expect(dialog).toBeHidden()
  await expect(records.getByText(filteredSummary, { exact: true })).toBeVisible()
  await expect(records.getByText(unfilteredSummary, { exact: true })).toHaveCount(0)
  await expect(records.locator('.card-head')).toContainText('Beta')
  await expect(records.locator('.card-head')).toContainText('定时')
  await settleRender(page)
  expect(recordReads).toEqual([
    { agentName: null, triggerType: null, limit: '30' },
    { agentName: 'beta', triggerType: 'scheduled', limit: '30' },
  ])
  expect(skillReads).toEqual([])
  expect(writes).toEqual([])
})
