import { expect, test } from '@playwright/test'

test('刷新保留后续页选中的历史成员和原企业用量布局', async ({ page }) => {
  const usagePath = '/api/billing/enterprises/10/usage'
  const day = {
    date: '2026-11-19', input_tokens: 10, output_tokens: 5, reported_calls: 1, unknown_calls: 0,
    pending_calls: 0, charged_milli: 30, server_tool_search_calls: 0, server_tool_fetch_calls: 0,
    server_tool_usage_reported_calls: 0, search_success_calls: 0, search_charged_milli: 0,
    search_unknown_calls: 0, search_unknown_milli: 0, search_pending_calls: 0, search_pending_milli: 0,
    search_not_billable_calls: 0, fetch_success_calls: 0, fetch_charged_milli: 0, fetch_unknown_calls: 0,
    fetch_unknown_milli: 0, fetch_pending_calls: 0, fetch_pending_milli: 0, fetch_not_billable_calls: 0,
  }
  const received: string[] = []
  const unexpectedWrites: string[] = []
  let refreshed = false
  let releaseResponse = () => {}
  const refreshResponse = new Promise<void>(resolve => { releaseResponse = resolve })
  await page.addInitScript(() => localStorage.setItem('review_token', 'usage-history-fixture'))
  await page.route('**/api/**', async route => {
    const request = route.request()
    const { pathname, searchParams } = new URL(request.url())
    if (!pathname.startsWith('/api/')) return route.continue()
    if (request.method() !== 'GET') {
      unexpectedWrites.push(request.method() + ' ' + pathname)
      return route.fulfill({ status: 405 })
    }
    let data: unknown = []
    if (pathname === '/api/auth/me') data = { id: 7, username: '项目管理员', role: 'user', status: 1 }
    else if (pathname.endsWith('/roles')) data = [{ id: 2, code: 'user' }]
    else if (pathname.endsWith('/data-scope')) data = { scope: 'all' }
    else if (pathname === '/api/enterprises/mine') {
      data = [{ id: 10, name: '测试企业', role: 'owner', status: 'active' }]
    } else if (pathname.endsWith('/directory')) {
      data = [{ user_id: 7, display_name: '企业所有者' }]
    } else if (pathname.endsWith('/conversations')) {
      data = { items: [], assistant_available: false }
    } else if (pathname.endsWith('/limits')) {
      data = { period: '2026-11', timezone: 'Asia/Shanghai', items: [] }
    } else if (pathname === usagePath) {
      const member = searchParams.get('member_id')
      const after = searchParams.get('history_after')
      received.push(`${member ?? 'all'}:${after}`)
      if (refreshed && member === '44' && after === '0') await refreshResponse
      data = {
        timezone: 'UTC', scope_note: '测试统计',
        items: [{ ...day, input_tokens: member === '44' ? (refreshed ? 15 : 10) : 25 }],
        historical_members: after === '33'
          ? { items: [{ user_id: 44 }], next_after: null }
          : { items: [{ user_id: 33 }], next_after: 33,
              selected_user_id: member === '44' ? 44 : null },
      }
    }
    await route.fulfill({ json: { code: 0, message: 'ok', data } })
  })

  await page.goto('/enterprise?enterprise_id=10')
  await page.getByRole('button', { name: '企业用量' }).click()
  const usage = page.locator('section.usage')
  const filter = usage.getByRole('button', { name: /^更改统计范围与时间/ })
  const options = page.getByRole('dialog', { name: '统计范围与时间' })
  const members = options.getByLabel('成员', { exact: true })
  const more = options.getByRole('button', { name: '加载更多历史成员' })
  await filter.click()
  await expect(members.getByText(/已移出成员.*33/)).toHaveCount(1)
  await more.click()
  await expect(members.getByText(/已移出成员.*44/)).toHaveCount(1)
  await members.selectOption('44')
  await options.getByRole('button', { name: '应用' }).click()
  await expect(options).toBeHidden()
  await expect.poll(() => received.at(-1)).toBe('44:0')
  const chart = usage.getByRole('img', { name: /每日已记录 Token 趋势/ })
  await expect(chart).toBeVisible()
  await expect(usage.locator('.summary strong').first()).toHaveText('15')
  await usage.getByLabel('设置范围').selectOption('member')
  await expect(usage.getByLabel('目标成员').locator('option[value="44"]')).toHaveCount(0)

  refreshed = true
  await usage.getByRole('button', { name: '刷新', exact: true }).click()
  try {
    await expect(chart).toBeVisible()
    await expect(usage.locator('.summary strong').first()).toHaveText('15')
  } finally {
    releaseResponse()
  }
  await expect(usage.locator('.summary strong').first()).toHaveText('20')
  await filter.click()
  await expect(members).toHaveValue('44')
  await more.click()
  await expect.poll(() => received.at(-1)).toBe('44:33')
  await expect(members.getByText(/已移出成员.*44/)).toHaveCount(1)
  await expect(more).toHaveCount(0)
  await options.getByRole('button', { name: '取消' }).click()
  await expect(options).toBeHidden()
  expect(unexpectedWrites).toEqual([])
})
