import { expect, test, type Page } from '@playwright/test'

test.use({ serviceWorkers: 'block' })

type UserFixture = {
  id: number
  username: string
  email: string
  role: string
  status: number
  create_time: string
  last_login: string | null
  last_login_ip: string | null
}

type UserRead = {
  params: Record<string, string>
}

type UserApiOptions = {
  failPageTwoOnce?: boolean
}

function makeUsers(): UserFixture[] {
  const users: UserFixture[] = [{
    id: 1,
    username: 'admin',
    email: 'admin@example.test',
    role: 'admin',
    status: 1,
    create_time: '2026-11-01T00:00:00Z',
    last_login: null,
    last_login_ip: null,
  }]
  for (let index = 1; index <= 44; index += 1) {
    users.push({
      id: index + 1,
      username: 'member-' + String(index).padStart(2, '0'),
      email: 'member-' + String(index).padStart(2, '0') + '@example.test',
      role: 'user',
      status: 1,
      create_time: '2026-11-01T00:00:00Z',
      last_login: null,
      last_login_ip: null,
    })
  }
  users.push({
    id: 46,
    username: 'needle-user-01',
    email: 'needle-user-01@example.test',
    role: 'user',
    status: 1,
    create_time: '2026-11-01T00:00:00Z',
    last_login: null,
    last_login_ip: null,
  })
  users.push({
    id: 47,
    username: 'needle-user-02',
    email: 'needle-user-02@example.test',
    role: 'user',
    status: 0,
    create_time: '2026-11-01T00:00:00Z',
    last_login: null,
    last_login_ip: null,
  })
  return users
}

async function mockUserApi(page: Page, options: UserApiOptions = {}) {
  const state = {
    users: makeUsers(),
    userReads: [] as UserRead[],
    rejectedWrites: [] as string[],
    failedPageTwo: false,
  }

  await page.addInitScript(() => localStorage.setItem('review_token', 'admin-user-recovery-fixture'))
  await page.route('**/*', async route => {
    const request = route.request()
    const url = new URL(request.url())
    const loopback = url.hostname === '127.0.0.1' || url.hostname === 'localhost'
    if (!loopback) {
      await route.abort('blockedbyclient')
      return
    }
    if (request.method() === 'GET') {
      await route.continue()
      return
    }
    state.rejectedWrites.push(request.method() + ' ' + url.pathname)
    await route.fulfill({ status: 405, json: { code: 40500, message: '此合成用户管理测试禁止写请求' } })
  })
  await page.route('**/api/**', async route => {
    const request = route.request()
    const url = new URL(request.url())
    const loopback = url.hostname === '127.0.0.1' || url.hostname === 'localhost'
    if (!loopback) {
      await route.abort('blockedbyclient')
      return
    }
    if (!url.pathname.startsWith('/api/')) {
      await route.fallback()
      return
    }
    if (request.method() !== 'GET') {
      state.rejectedWrites.push(request.method() + ' ' + url.pathname)
      await route.fulfill({ status: 405, json: { code: 40500, message: '此合成用户管理测试禁止写请求' } })
      return
    }

    let data: unknown = []
    if (url.pathname === '/api/auth/me') {
      data = { id: 701, username: '用户管理回归测试', role: 'admin', status: 1 }
    } else if (url.pathname === '/api/rbac/roles') {
      data = [
        { id: 1, code: 'user', name: '普通用户', is_builtin: true },
        { id: 2, code: 'reviewer', name: '审查员', is_builtin: true },
        { id: 3, code: 'admin', name: '管理员', is_builtin: true },
      ]
    } else if (/^\/api\/rbac\/users\/\d+\/roles$/.test(url.pathname)) {
      data = [{ id: 3, code: 'admin' }]
    } else if (url.pathname.endsWith('/data-scope')) {
      data = { scope: 'all' }
    } else if (url.pathname === '/api/enterprises/mine') {
      data = []
    } else if (url.pathname === '/api/users') {
      const params = Object.fromEntries(url.searchParams.entries())
      state.userReads.push({ params })
      const selectedPage = Math.max(1, Number(params.page || 1))
      const pageSize = Math.max(1, Number(params.page_size || 20))
      if (options.failPageTwoOnce && selectedPage === 2 && !state.failedPageTwo) {
        state.failedPageTwo = true
        await route.fulfill({ status: 503, json: { code: 50301, message: '合成用户列表第 2 页读取失败' } })
        return
      }
      const keyword = (params.keyword || '').trim().toLowerCase()
      const filtered = keyword
        ? state.users.filter(user => (user.username + ' ' + user.email).toLowerCase().includes(keyword))
        : state.users
      const start = (selectedPage - 1) * pageSize
      data = {
        items: filtered.slice(start, start + pageSize),
        total: filtered.length,
        page: selectedPage,
        page_size: pageSize,
        pages: Math.max(1, Math.ceil(filtered.length / pageSize)),
      }
    }

    await route.fulfill({ json: { code: 0, message: 'ok', data } })
  })

  return state
}

function userPageNumber(page: Page, number: number) {
  return page.locator('.user-manage-page .el-pagination .el-pager li.number')
    .filter({ hasText: new RegExp('^' + number + '$') })
}

test('用户查询只提交一次，未提交关键词不影响翻页和自动刷新', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  const api = await mockUserApi(page)
  await page.goto('/admin/access?section=users')

  await expect(page.getByRole('heading', { name: '用户管理', exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: '查询', exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: '筛选用户', exact: true })).toBeVisible()
  await expect(page.getByText('member-01', { exact: true })).toBeVisible()
  await userPageNumber(page, 2).click()
  await expect(page.getByText('member-20', { exact: true })).toBeVisible()
  await expect.poll(() => api.userReads.at(-1)?.params.page).toBe('2')

  const search = page.getByRole('textbox', { name: '搜索用户名或邮箱', exact: true })
  await search.fill('draft-only')
  const beforeRefresh = api.userReads.length
  await page.evaluate(() => {
    window.dispatchEvent(new CustomEvent('prism:agent-page-invalidated', {
      detail: { page: '/admin/access' },
    }))
  })
  await expect.poll(() => api.userReads.length).toBe(beforeRefresh + 1)
  expect(api.userReads.at(-1)?.params.page).toBe('2')
  expect(api.userReads.at(-1)?.params.keyword).toBeUndefined()

  const beforePageThree = api.userReads.length
  await userPageNumber(page, 3).click()
  await expect.poll(() => api.userReads.length).toBe(beforePageThree + 1)
  expect(api.userReads.at(-1)?.params.page).toBe('3')
  expect(api.userReads.at(-1)?.params.keyword).toBeUndefined()

  await search.fill('needle')
  const beforeSearch = api.userReads.length
  await search.press('Enter')
  await expect.poll(() => api.userReads.length).toBe(beforeSearch + 1)
  await expect(page.locator('.user-manage-page .el-pagination .el-pager li.is-active')).toHaveText('1')
  await expect(page.getByText('needle-user-01', { exact: true })).toBeVisible()
  const submittedReads = api.userReads.slice(beforeSearch)
  expect(submittedReads).toHaveLength(1)
  expect(submittedReads[0].params.keyword).toBe('needle')
  expect(submittedReads[0].params.page).toBe('1')
  expect(api.rejectedWrites).toEqual([])
})

test('用户列表第 2 页读取失败后，显式重试仍读取并停留在第 2 页', async ({ page }) => {
  const api = await mockUserApi(page, { failPageTwoOnce: true })
  await page.goto('/admin/access?section=users')
  await expect(page.getByText('member-01', { exact: true })).toBeVisible()

  await userPageNumber(page, 2).click()
  const error = page.getByTestId('users-error')
  await expect(error).toBeVisible()
  await expect(error).toContainText('合成用户列表第 2 页读取失败')
  await expect(page.getByTestId('retry-users')).toBeEnabled()
  expect(api.userReads.map(read => read.params.page)).toEqual(['1', '2'])

  await page.getByTestId('retry-users').click()
  await expect(page.getByText('member-20', { exact: true })).toBeVisible()
  await expect.poll(() => api.userReads.length).toBe(3)
  expect(api.userReads.map(read => read.params.page)).toEqual(['1', '2', '2'])
  await expect(page.locator('.user-manage-page .el-pagination .el-pager li.is-active')).toHaveText('2')
  expect(api.rejectedWrites).toEqual([])
})

test('390px 用户行只保留管理入口，受保护管理员无入口且浮层可回焦', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  const api = await mockUserApi(page)
  await page.goto('/admin/access?section=users')
  const rows = page.locator('.user-cards .user-card')
  await expect(rows).toHaveCount(20)

  for (let index = 0; index < await rows.count(); index += 1) {
    const row = rows.nth(index)
    const username = (await row.locator('.uc-name').innerText()).trim()
    const actions = row.locator('.uc-actions').getByRole('button')
    if (username === 'admin') {
      await expect(actions).toHaveCount(0)
      await expect(row.getByText('唯一超级管理员', { exact: true })).toBeVisible()
      continue
    }
    await expect(actions).toHaveCount(1)
    await expect(actions).toHaveText('管理')
    await expect(actions).toHaveAttribute('aria-label', '管理用户 ' + username)
    const bounds = await actions.boundingBox()
    expect(bounds).not.toBeNull()
    expect(bounds!.x).toBeGreaterThanOrEqual(0)
    expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(390)
  }

  const manage = page.getByRole('button', { name: '管理用户 member-01', exact: true })
  await manage.click()
  const dialog = page.getByRole('dialog', { name: '管理用户', exact: true })
  await expect(dialog).toBeVisible()
  await expect(dialog.getByText('member-01', { exact: true })).toBeVisible()
  await expect(dialog.getByRole('button', { name: '编辑角色', exact: true })).toBeVisible()
  await expect(dialog.getByRole('button', { name: '禁用', exact: true })).toBeVisible()
  await expect(dialog.getByRole('button', { name: '重置密码', exact: true })).toBeVisible()
  await expect(dialog.getByRole('button', { name: '删除', exact: true })).toBeVisible()

  const dialogBounds = await dialog.boundingBox()
  expect(dialogBounds).not.toBeNull()
  expect(dialogBounds!.x).toBeGreaterThanOrEqual(0)
  expect(dialogBounds!.x + dialogBounds!.width).toBeLessThanOrEqual(390)

  await page.keyboard.press('Escape')
  await expect(dialog).toBeHidden()
  await expect(manage).toBeFocused()
  expect(api.rejectedWrites).toEqual([])
})
