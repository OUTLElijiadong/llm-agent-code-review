import { expect, test, type Page } from '@playwright/test'

type DirectoryStatus = 'personal' | 'enterprise' | 'unavailable'
type ForumFixture = {
  directory: DirectoryStatus
  directoryReads: number
  holdDirectory?: Promise<void>
  denial?: 40300 | 40346
  detailReads: number
  listLength?: number
  listQueries?: Record<string, string>[]
  actions: string[]
}

const fixturePost = {
  id: 7, user_id: 19, detail_route: '/forum/7', author_name: '论坛验收账号',
  category: 'qa', title: '已打开的公开帖子', content: '已经读取的公开正文',
  view_count: 2, reply_count: 0, is_pinned: false, replies: [],
  create_time: '2026-11-18T02:00:00Z', update_time: '2026-11-18T02:00:00Z',
}

const fixtureCompany = {
  id: 10, name: '论坛验收企业', status: 'active', role: 'member',
  default_group_id: null, subscription_status: 'active', seat_limit: 5,
}

function newFixture(): ForumFixture {
  return { directory: 'personal', directoryReads: 0, detailReads: 0, actions: [] }
}

async function installForumApi(page: Page, fixture: ForumFixture) {
  await page.addInitScript(() => localStorage.setItem('review_token', 'forum-resume-fixture'))
  await page.route('**/api/**', async route => {
    const request = route.request()
    const { pathname, searchParams } = new URL(request.url())
    if (!pathname.startsWith('/api/')) return route.fallback()
    const method = request.method()
    let data: unknown = []
    if (pathname === '/api/auth/me') data = { id: 19, username: '论坛验收账号', role: 'user', status: 1 }
    else if (pathname.endsWith('/roles')) data = [{ id: 2, code: 'user' }]
    else if (pathname.endsWith('/data-scope')) data = { scope: 'all' }
    else if (pathname === '/api/enterprises/mine') {
      fixture.directoryReads++
      if (fixture.holdDirectory) await fixture.holdDirectory
      if (fixture.directory === 'unavailable') {
        return route.fulfill({ status: 503, json: { code: 50300, message: '暂无法读取成员目录' } })
      }
      data = fixture.directory === 'enterprise' ? [fixtureCompany] : []
    } else if (pathname.endsWith('/conversations')) {
      data = { items: [], assistant_available: false }
    } else if (pathname.startsWith('/api/forum/')) {
      if (method !== 'GET') fixture.actions.push(method + ' ' + pathname)
      if (fixture.denial && method === 'GET') {
        const message = fixture.denial === 40346 ? '企业成员请使用公司社区' : '这条帖子无法操作'
        return route.fulfill({ status: 403, json: { code: fixture.denial, message } })
      }
      if (pathname === '/api/forum/posts' && method === 'GET') {
        fixture.listQueries?.push(Object.fromEntries(searchParams))
        const items = Array.from({ length: fixture.listLength ?? 1 }, (_, index) => index === 0 ? fixturePost : {
          ...fixturePost, id: fixturePost.id + index, detail_route: '/forum/' + (fixturePost.id + index),
          title: '公开论坛滚动验收条目 ' + index,
        })
        data = { items, total: items.length }
      }
      else if (pathname === '/api/forum/posts/7' && method === 'GET') {
        fixture.detailReads++
        data = fixturePost
      } else if (pathname === '/api/forum/posts/7/views' && method === 'POST') data = fixturePost
      else return route.fulfill({ status: 405, json: { code: 40500, message: '验收未登记写动作' } })
    }
    await route.fulfill({ json: { code: 0, message: 'ok', data } })
  })
}

function focusPage(page: Page) {
  return page.evaluate(() => window.dispatchEvent(new Event('focus')))
}

test('身份更新回到旧列表时，公开内容先收起再进入企业空间', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  const fixture = { ...newFixture(), listLength: 14 }
  await installForumApi(page, fixture)
  await page.goto('/forum')
  const oldPost = page.getByRole('link', { name: /已打开的公开帖子/ })
  await expect(oldPost).toBeVisible()
  const pane = page.locator('.app-layout-main')
  const scroll = await pane.evaluate(element => {
    element.scrollTop = 360
    return { top: element.scrollTop, height: element.scrollHeight }
  })
  expect(scroll.top).toBeGreaterThan(120)
  const priorReads = fixture.directoryReads
  let release!: () => void
  fixture.holdDirectory = new Promise<void>(resolve => { release = resolve })
  fixture.directory = 'enterprise'
  try {
    await focusPage(page)
    await expect.poll(() => fixture.directoryReads).toBeGreaterThan(priorReads)
    await expect(page.getByRole('status').filter({ hasText: '正在核对论坛访问权限' })).toBeInViewport()
    await expect(oldPost).toBeHidden()
    expect(await pane.evaluate(element => ({ top: element.scrollTop, height: element.scrollHeight }))).toEqual(scroll)
    await expect(page.getByRole('button', { name: '发布新帖' })).toBeHidden()
  } finally {
    release()
    fixture.holdDirectory = undefined
  }
  await expect(page).toHaveURL(/\/enterprise$/)
  await expect(page.getByRole('heading', { name: '企业空间' })).toBeVisible()
  await expect(oldPost).toHaveCount(0)
  expect(fixture.actions).toEqual([])
})

test('论坛筛选在窄屏只应用一次，身份复核即卸载浮层', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  const listQueries: Record<string, string>[] = []
  const fixture = { ...newFixture(), listLength: 14, listQueries }
  await installForumApi(page, fixture)
  await page.goto('/forum')
  const trigger = page.getByRole('button', { name: '筛选帖子', exact: true })
  const dialog = page.getByRole('dialog', { name: '筛选帖子', exact: true })
  const post = page.getByRole('link', { name: /已打开的公开帖子/ })
  const choose = async (label: string, value: string) => {
    await dialog.locator('.el-select').filter({
      has: page.getByRole('combobox', { name: label, exact: true }),
    }).locator('.el-select__wrapper').click()
    await page.getByRole('option', { name: value, exact: true }).click()
  }

  await expect(post).toBeVisible()
  await page.locator('.el-pager .number').filter({ hasText: /^2$/ }).click()
  await expect.poll(() => listQueries.at(-1)?.page).toBe('2')
  await expect(post).toBeVisible()
  const readsOnPageTwo = listQueries.length
  await trigger.click()
  await expect(dialog).toBeVisible()
  const optionCard = dialog.locator('.prism-options-dialog')
  const panel = await optionCard.boundingBox()
  expect(panel).not.toBeNull()
  expect(panel!.x).toBeGreaterThanOrEqual(0)
  expect(panel!.x + panel!.width).toBeLessThanOrEqual(390)
  await choose('帖子分类', '技术')
  await choose('帖子排序', '最新发布')
  await page.keyboard.press('Escape')
  await expect(dialog).toBeHidden()
  await expect(trigger).toBeFocused()
  expect(listQueries).toHaveLength(readsOnPageTwo)

  await page.getByRole('textbox', { name: '搜索帖子标题' }).fill('  核验关键词  ')
  await trigger.click()
  await choose('帖子分类', '技术')
  await choose('帖子排序', '最新发布')
  expect(listQueries).toHaveLength(readsOnPageTwo)
  await dialog.getByRole('button', { name: '应用', exact: true }).click()
  await expect(dialog).toBeHidden()
  await expect(post).toBeVisible()
  expect(listQueries).toHaveLength(readsOnPageTwo + 1)
  expect(listQueries.at(-1)).toEqual({ page: '1', page_size: '10', keyword: '核验关键词', category: 'tech', sort: 'newest' })
  await expect(page).toHaveURL(/\/forum$/)

  await trigger.click()
  await choose('帖子分类', '分享')
  const settledReads = listQueries.length
  const priorDirectoryReads = fixture.directoryReads
  let release!: () => void
  fixture.holdDirectory = new Promise<void>(resolve => { release = resolve })
  fixture.directory = 'enterprise'
  try {
    await focusPage(page)
    await expect.poll(() => fixture.directoryReads).toBeGreaterThan(priorDirectoryReads)
    await expect(dialog).toHaveCount(0)
    await expect(post).toBeHidden()
    expect(listQueries).toHaveLength(settledReads)
  } finally {
    release()
    fixture.holdDirectory = undefined
  }
  await expect(page).toHaveURL(/\/enterprise$/)
  expect(fixture.actions).toEqual([])
})

test('编辑页网络恢复后原地保留同一账号的帖子草稿', async ({ page }) => {
  const fixture = newFixture()
  await installForumApi(page, fixture)
  await page.goto('/forum/7/edit')
  const draft = page.getByRole('textbox', { name: '帖子正文' })
  await expect(draft).toHaveValue(fixturePost.content)
  await draft.fill('保留的编辑草稿')
  fixture.directory = 'unavailable'
  await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true })))
  await expect(page.getByText('无法核对论坛访问权限')).toBeVisible()
  await expect(draft).toBeHidden()
  await expect(page.getByRole('button', { name: '保存', exact: true })).toBeHidden()
  fixture.directory = 'personal'
  await page.getByRole('button', { name: '重试', exact: true }).press('Enter')
  await expect(draft).toHaveValue('保留的编辑草稿')
  await expect(page.getByRole('button', { name: '保存', exact: true })).toBeEnabled()
  await expect(page).toHaveURL(/\/forum\/7\/edit$/)
  expect(fixture.detailReads).toBe(1)
  expect(fixture.actions).toEqual([])
})

test('单帖通用拒绝保留个人空间，明确企业账号拒绝结束公开详情', async ({ page }) => {
  const fixture = newFixture()
  await installForumApi(page, fixture)
  await page.goto('/forum/7')
  const oldPost = page.getByText(fixturePost.content, { exact: true })
  await expect(oldPost).toBeVisible()
  const refreshDetail = () => page.evaluate(() => window.dispatchEvent(new CustomEvent(
    'prism:agent-page-invalidated', { detail: { page: '/forum/7', capability: 'forum.posts.update' } },
  )))
  fixture.denial = 40300
  const priorReads = fixture.directoryReads
  await refreshDetail()
  await expect.poll(() => fixture.directoryReads).toBeGreaterThan(priorReads)
  await expect(page.locator('.post-detail-page').getByText('这条帖子无法操作', { exact: true })).toBeVisible()
  await expect(page).toHaveURL(/\/forum\/7$/)

  fixture.denial = 40346
  await refreshDetail()
  await expect(page).toHaveURL(/\/enterprise$/)
  await expect(oldPost).toHaveCount(0)
  expect(fixture.actions).toEqual(['POST /api/forum/posts/7/views'])
})


test('个人账户从论坛列表进入详情、编辑和发帖入口', async ({ page }) => {
  const fixture = newFixture()
  await installForumApi(page, fixture)
  await page.goto('/forum')
  await page.getByRole('link', { name: /已打开的公开帖子/ }).click()
  await expect(page).toHaveURL(/\/forum\/7$/)
  await expect(page.getByText(fixturePost.content, { exact: true })).toBeVisible()
  await page.getByRole('button', { name: '编辑', exact: true }).click()
  await expect(page).toHaveURL(/\/forum\/7\/edit$/)
  await expect(page.getByRole('textbox', { name: '帖子正文' })).toHaveValue(fixturePost.content)
  await page.getByRole('button', { name: '返回', exact: true }).click()
  await expect(page).toHaveURL(/\/forum\/7$/)
  await page.getByRole('button', { name: '返回论坛' }).click()
  await expect(page).toHaveURL(/\/forum$/)
  await page.getByRole('button', { name: '发布新帖' }).click()
  await expect(page).toHaveURL(/\/forum\/new$/)
  await expect(page.getByRole('heading', { name: '发布新帖' })).toBeVisible()
  await expect(page.getByRole('textbox', { name: '帖子正文' })).toHaveValue('')
  expect(fixture.actions.every(action => action === 'POST /api/forum/posts/7/views')).toBe(true)
})
