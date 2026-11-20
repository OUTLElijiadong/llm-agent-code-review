import { expect, test, type BrowserContext, type Page } from '@playwright/test'

const companyRoom = {
  id: 9, enterprise_id: 10, kind: 'company', group_id: null,
  participant_low_id: null, participant_high_id: null, create_time: null,
}
const groupRoom = {
  id: 20, enterprise_id: 10, kind: 'group', group_id: 22,
  participant_low_id: null, participant_high_id: null, create_time: null,
}

async function installApi(context: BrowserContext, page: Page,
                          options: { groupAssistantAvailable?: boolean; enterpriseRole?: 'owner' | 'member' } = {}): Promise<void> {
  await context.addInitScript(() => localStorage.setItem('review_token', 'enterprise-floating-chat-fixture'))
  await page.route('**/api/**', async (route) => {
    const request = route.request()
    const { pathname } = new URL(request.url())
    const method = request.method()
    if (!pathname.startsWith('/api/')) return route.continue()

    let data: unknown = []
    if (pathname === '/api/auth/me') {
      data = { id: 1, username: '悬浮窗验收成员', nickname: '成员', role: 'user', status: 1 }
    } else if (pathname === '/api/rbac/users/1/roles') {
      data = [{ code: 'user' }]
    } else if (pathname === '/api/rbac/users/1/permissions' || pathname === '/api/rbac/users/1/menus') {
      data = []
    } else if (pathname === '/api/rbac/users/1/data-scope') {
      data = null
    } else if (pathname === '/api/me/profile') {
      data = {
        user_id: 1, hobbies: '', goals: '', tech_stack: '', focus_areas: [],
        preferred_language: 'zh-CN', experience_level: 'beginner', auto_learn: false,
        derived_summary: '', derived_stats: {},
      }
    } else if (pathname === '/api/enterprises/mine') {
      data = [{ id: 10, name: '企业空间验收', status: 'active', role: options.enterpriseRole ?? 'member',
        default_group_id: 22, subscription_status: 'active' }]
    } else if (pathname === '/api/enterprises/10/groups') {
      data = [{ id: 22, enterprise_id: 10, name: '研发组', status: 'active', my_role: 'leader' }]
    } else if (pathname === '/api/enterprises/10/directory') {
      data = [{ user_id: 1, display_name: '成员' }, { user_id: 2, display_name: '王工' }]
    } else if (pathname === '/api/enterprises/10/conversations' && method === 'GET') {
      data = { items: [companyRoom], assistant_available: false }
    } else if (pathname === '/api/enterprises/10/conversations' && method === 'POST') {
      data = request.postDataJSON().kind === 'company' ? companyRoom : groupRoom
    } else if (pathname === '/api/enterprises/10/conversations/20/messages') {
      data = {
        items: [{ id: 1, conversation_id: 20, sender_id: 2, sender_type: 'human',
          client_message_id: 'floating-fixture-message', content: '只显示在当前小组会话的消息',
          create_time: '2026-11-07T08:00:00Z' }],
        assistant_available: options.groupAssistantAvailable === true,
      }
    } else if (pathname === '/api/enterprises/10/conversations/20/assistant-runs') {
      data = { items: [], assistant_mode: 'enterprise_agent_runtime' }
    } else if (pathname === '/api/enterprises/10/announcements') {
      data = { items: [] }
    }

    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ code: 0, message: 'ok', data }),
    })
  })
}

function recordConversationPosts(page: Page) {
  const posts: Array<{ pathname: string, body: unknown }> = []
  page.on('request', (request) => {
    const { pathname } = new URL(request.url())
    if (request.method() === 'POST' && /\/conversations\/\d+\/(messages|assistant-runs)$/.test(pathname)) {
      posts.push({ pathname, body: request.postDataJSON() })
    }
  })
  return posts
}

async function openGroupChat(page: Page): Promise<void> {
  await page.goto('/enterprise')
  await expect(page.getByRole('heading', { name: '企业空间', exact: true })).toBeVisible()
  await page.locator('.conversation-quick-actions button').filter({ hasText: '研发组' }).click()
  await expect(page.getByText('只显示在当前小组会话的消息')).toBeVisible()
}

async function floatingMetrics(page: Page) {
  return page.locator('.chat-pane.is-floating').evaluate((element) => {
    const rect = element.getBoundingClientRect()
    return {
      x: rect.x,
      y: rect.y,
      width: rect.width,
      height: rect.height,
      scrollWidth: element.scrollWidth,
      clientWidth: element.clientWidth,
      scrollHeight: element.scrollHeight,
      clientHeight: element.clientHeight,
      viewportWidth: window.innerWidth,
      viewportHeight: window.innerHeight,
      documentWidth: document.documentElement.scrollWidth,
    }
  })
}

test('桌面悬浮群聊跨企业功能页保留消息且可以收回', async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  await installApi(page.context(), page)
  await openGroupChat(page)

  await page.getByRole('button', { name: '弹出悬浮聊天窗口' }).click()
  const chat = page.locator('.chat-pane.is-floating')
  await expect(chat).toBeVisible()
  await expect(chat.getByText('只显示在当前小组会话的消息')).toBeVisible()
  const metrics = await floatingMetrics(page)
  expect(metrics.x).toBeGreaterThanOrEqual(0)
  expect(metrics.y).toBeGreaterThanOrEqual(0)
  expect(metrics.x + metrics.width).toBeLessThanOrEqual(metrics.viewportWidth)
  expect(metrics.y + metrics.height).toBeLessThanOrEqual(metrics.viewportHeight)

  const dragHandle = chat.locator('.chat-drag-handle')
  const dragBox = await dragHandle.boundingBox()
  expect(dragBox).not.toBeNull()
  await page.mouse.move(dragBox!.x + dragBox!.width / 2, dragBox!.y + dragBox!.height / 2)
  await page.mouse.down()
  await page.mouse.move(dragBox!.x + dragBox!.width / 2 - 80, dragBox!.y + dragBox!.height / 2 - 40, { steps: 4 })
  await page.mouse.up()
  const moved = await floatingMetrics(page)
  expect(moved.x).toBeLessThan(metrics.x)
  expect(moved.y).toBeLessThan(metrics.y)

  const resizeHandle = chat.locator('.panel-resize-handle[data-direction="se"]')
  const resizeBox = await resizeHandle.boundingBox()
  expect(resizeBox).not.toBeNull()
  await page.mouse.move(resizeBox!.x + resizeBox!.width / 2, resizeBox!.y + resizeBox!.height / 2)
  await page.mouse.down()
  await page.mouse.move(resizeBox!.x + resizeBox!.width / 2 + 40, resizeBox!.y + resizeBox!.height / 2 + 30, { steps: 4 })
  await page.mouse.up()
  const resized = await floatingMetrics(page)
  expect(resized.width).toBeGreaterThan(moved.width)
  expect(resized.height).toBeGreaterThan(moved.height)
  expect(resized.x + resized.width).toBeLessThanOrEqual(resized.viewportWidth)
  expect(resized.y + resized.height).toBeLessThanOrEqual(resized.viewportHeight)

  await page.getByRole('button', { name: '企业公告' }).click()
  await expect(page.getByRole('button', { name: '企业公告' })).toHaveAttribute('aria-pressed', 'true')
  await expect(chat).toBeVisible()
  await expect(chat.getByText('只显示在当前小组会话的消息')).toBeVisible()
  await chat.getByRole('button', { name: '收回聊天窗口' }).click()
  await expect(page.locator('.chat-pane.is-floating')).toHaveCount(0)
  expect(errors).toEqual([])
})

test('跨会话等待发送回执后，返回公司群可按原消息恢复小菱', async ({ page }) => {
  const companyPath = '/api/enterprises/10/conversations/9'
  const question = '@小菱 请概括本周会议安排'
  const answer = '本周会议安排已整理。'
  const original = {
    id: 73, conversation_id: companyRoom.id, sender_id: 1, sender_type: 'human',
    content: question, create_time: '2026-11-07T08:01:00Z',
  }
  let storedMessage: (typeof original & { client_message_id: string }) | null = null
  let releaseReceipt!: () => void
  const delayedReceipt = new Promise<void>(resolve => { releaseReceipt = resolve })
  const posts = recordConversationPosts(page)

  await installApi(page.context(), page, { groupAssistantAvailable: true })
  await page.route('**/api/enterprises/10/conversations/9/**', async (route) => {
    const request = route.request()
    const { pathname } = new URL(request.url())
    const method = request.method()
    let data: unknown
    if (pathname === companyPath + '/messages' && method === 'POST') {
      const message = { ...original, client_message_id: request.postDataJSON().client_message_id }
      storedMessage = message
      await delayedReceipt
      data = { message, assistant_available: true }
    } else if (pathname === companyPath + '/messages' && method === 'GET') {
      data = { items: storedMessage ? [storedMessage] : [], assistant_available: true }
    } else if (pathname === companyPath + '/assistant-billing-context' && method === 'GET') {
      data = { enabled: true, status: 'group', group_id: 22, group_name: '研发组' }
    } else if (pathname === companyPath + '/assistant-runs' && method === 'GET') {
      data = { items: [], assistant_mode: 'enterprise_agent_runtime' }
    } else if (pathname === companyPath + '/assistant-runs' && method === 'POST') {
      data = { assistant_mode: 'enterprise_agent_runtime', run_id: 'mention-browser-fixture',
        status: 'completed', initiator_user_id: 1, source_message_id: original.id, pending: null,
        message: { ...original, id: 74, sender_id: null, sender_type: 'assistant',
          client_message_id: 'mention-browser-fixture-reply', content: answer },
      }
    } else {
      return route.fallback()
    }
    await route.fulfill({ json: { code: 0, message: 'ok', data } })
  })

  const quickRooms = page.locator('.conversation-quick-actions')
  const company = page.getByRole('region', { name: '公司群会话' })
  const group = page.getByRole('region', { name: '研发组会话' })
  const recover = { name: '检查后重试小菱', exact: true } as const
  try {
    await page.goto('/enterprise')
    await quickRooms.getByRole('button', { name: '公司群', exact: true }).click()
    await company.getByRole('textbox', { name: '消息内容' }).fill(question)
    const sentRequest = page.waitForRequest(request =>
      new URL(request.url()).pathname === companyPath + '/messages' && request.method() === 'POST',
    )
    await company.getByRole('button', { name: '发送', exact: true }).click()
    const send = await sentRequest

    await quickRooms.getByRole('button', { name: '研发组', exact: true }).click()
    await expect(group.getByText('只显示在当前小组会话的消息')).toBeVisible()
    await expect(group.locator('.composer-footer')).toContainText('@小菱')
    const receipt = page.waitForResponse(response => response.request() === send)
    releaseReceipt()
    expect((await receipt).ok()).toBe(true)
    await expect(group.getByRole('button', recover)).toHaveCount(0)
    await expect(group.getByText(question, { exact: true })).toHaveCount(0)

    await quickRooms.getByRole('button', { name: '公司群', exact: true }).click()
    await expect(company.getByText(question, { exact: true })).toBeVisible()
    await expect(company.getByRole('button', recover)).toBeEnabled()
    const messagePost = { pathname: companyPath + '/messages',
      body: { content: question, client_message_id: expect.any(String) } }
    expect(posts).toEqual([messagePost])

    await company.getByRole('button', recover).click()
    await expect(company.getByText(answer, { exact: true })).toBeVisible()
    await expect(company.getByRole('button', recover)).toHaveCount(0)
    expect(posts).toEqual([
      messagePost,
      { pathname: companyPath + '/assistant-runs', body: { source_message_id: original.id } },
    ])
  } finally {
    releaseReceipt()
  }
})

for (const alreadyCompleted of [false, true]) {
  test(alreadyCompleted
    ? '已保存的艾特丢失回执，刷新后直接显示已有答复'
    : '已保存的艾特丢失回执，刷新后按原消息显式恢复小菱', async ({ page }) => {
    const companyPath = '/api/enterprises/10/conversations/9'
    const question = '@小菱 请概括项目进展'
    const answer = '项目进展已整理。'
    const sourceId = 73
    const newerMessage = {
      id: 400, conversation_id: companyRoom.id, sender_id: 2, sender_type: 'human',
      client_message_id: 'latest-browser-message', content: '请在会前更新进度。',
      create_time: '2026-11-07T08:20:00Z',
    }
    const completedRun = {
      assistant_mode: 'enterprise_agent_runtime', run_id: 'recovered-browser-fixture', status: 'completed',
      initiator_user_id: 1, source_message_id: sourceId, pending: null,
      message: { ...newerMessage, id: 74, sender_id: null, sender_type: 'assistant',
        client_message_id: 'recovery-browser-reply', content: answer },
    }
    let savedClientKey = ''
    const lookups: string[] = []
    const posts = recordConversationPosts(page)

    await installApi(page.context(), page)
    await page.route('**/api/enterprises/10/conversations/9/**', async (route) => {
      const request = route.request()
      const { pathname, searchParams } = new URL(request.url())
      const method = request.method()
      let data: unknown
      if (pathname === companyPath + '/messages' && method === 'POST') {
        // The server has saved the message, then the response is lost on the wire.
        savedClientKey = request.postDataJSON().client_message_id
        return route.abort('failed')
      } else if (pathname === companyPath + '/messages' && method === 'GET') {
        // The original message is older than the loaded history page.
        data = { items: [newerMessage], assistant_available: true }
      } else if (pathname === companyPath + '/assistant-billing-context' && method === 'GET') {
        data = { enabled: true, status: 'group', group_id: 22, group_name: '研发组' }
      } else if (pathname === companyPath + '/assistant-runs' && method === 'GET') {
        const key = searchParams.get('source_client_message_id')
        if (key !== null) lookups.push(key)
        const found = Boolean(savedClientKey && key === savedClientKey)
        data = { items: found && alreadyCompleted ? [completedRun] : [],
          source_message_id: found ? sourceId : null, assistant_mode: 'enterprise_agent_runtime' }
      } else if (pathname === companyPath + '/assistant-runs' && method === 'POST') {
        data = completedRun
      } else return route.fallback()
      await route.fulfill({ json: { code: 0, message: 'ok', data } })
    })

    const room = page.getByRole('region', { name: '公司群会话' })
    const open = page.locator('.conversation-quick-actions').getByRole('button', { name: '公司群', exact: true })
    const recover = room.getByRole('button', { name: '检查后重试小菱', exact: true })
    await page.goto('/enterprise')
    await open.click()
    await room.getByRole('textbox', { name: '消息内容' }).fill(question)
    const lost = page.waitForEvent('requestfailed', request =>
      new URL(request.url()).pathname === companyPath + '/messages' && request.method() === 'POST',
    )
    await room.getByRole('button', { name: '发送', exact: true }).click()
    const messagePost = { pathname: companyPath + '/messages', body: (await lost).postDataJSON() }
    expect(messagePost.body).toEqual({ content: question, client_message_id: expect.any(String) })
    expect(savedClientKey).not.toBe('')
    expect(posts).toEqual([messagePost])

    await page.reload()
    await open.click()
    await expect(room.getByText(newerMessage.content, { exact: true })).toBeVisible()
    await expect(room.getByText(question, { exact: true })).toHaveCount(0)
    if (alreadyCompleted) {
      await expect(room.getByText(answer, { exact: true })).toBeVisible()
      await expect(recover).toHaveCount(0)
      expect(posts).toEqual([messagePost])
    } else {
      await expect(recover).toBeEnabled()
      expect(posts).toEqual([messagePost])
      await recover.click()
      await expect(room.getByText(answer, { exact: true })).toBeVisible()
      await expect(recover).toHaveCount(0)
      expect(posts).toEqual([
        messagePost,
        { pathname: companyPath + '/assistant-runs', body: { source_message_id: sourceId } },
      ])
    }
    expect(new Set(lookups)).toEqual(new Set([savedClientKey]))
  })
}

test('企业知识草稿切换条目和功能前可取消，确认后才丢弃', async ({ page }) => {
  const entries = '/api/enterprises/10/knowledge/entries'
  const first = { id: 5, enterprise_id: 10, author_id: 1, version: 1, title: '交付规范', content: '交付说明正文' }
  const second = { ...first, id: 6, title: '会议规范', content: '会议说明正文' }
  const draft = '未保存的知识内容'
  const writes: string[] = []
  await installApi(page.context(), page, { enterpriseRole: 'owner' })
  await page.route('**/api/enterprises/10/knowledge/**', async route => {
    const request = route.request()
    const pathname = new URL(request.url()).pathname
    let data: unknown = { items: [] }
    if (request.method() !== 'GET') writes.push(request.method())
    if (pathname === entries) data = { items: [first, second] }
    if (pathname === entries + '/5') data = first
    if (pathname === entries + '/6') data = second
    await route.fulfill({ json: { code: 0, message: 'ok', data } })
  })

  await page.goto('/enterprise')
  const tabs = page.locator('.workspace-tabs')
  const knowledge = tabs.getByRole('button', { name: '企业知识库', exact: true })
  const announcement = tabs.getByRole('button', { name: '企业公告', exact: true })
  const editor = page.getByRole('textbox', { name: '正文', exact: true })
  const dialog = page.getByRole('dialog', { name: '放弃未保存的草稿？' })
  await knowledge.click()
  await page.getByRole('button', { name: first.title, exact: true }).click()
  await page.getByRole('button', { name: '编辑', exact: true }).click()
  await editor.fill(draft)

  await page.getByRole('button', { name: second.title, exact: true }).click()
  await expect(dialog).toBeVisible()
  await dialog.getByRole('button', { name: '继续编辑' }).click()
  await expect(dialog).toBeHidden()
  await expect(editor).toHaveValue(draft)
  await expect(page.getByText(first.content, { exact: true })).toBeVisible()

  await announcement.click()
  await expect(dialog).toBeVisible()
  await dialog.getByRole('button', { name: '继续编辑' }).click()
  await expect(knowledge).toHaveAttribute('aria-pressed', 'true')
  await expect(editor).toHaveValue(draft)

  await announcement.click()
  await dialog.getByRole('button', { name: '放弃草稿' }).click()
  await expect(announcement).toHaveAttribute('aria-pressed', 'true')
  await knowledge.click()
  await expect(editor).toHaveValue('')
  expect(writes).toEqual([])
})

test('手机宽度键盘进入与返回同一个企业会话，保留草稿与焦点', async ({ page, context }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await installApi(context, page)
  await page.route('**/api/enterprises/10/conversations/9/messages*', async route => {
    if (route.request().method() !== 'GET') return route.abort('blockedbyclient')
    await route.fulfill({ json: { code: 0, data: { items: [], assistant_available: false } } })
  })
  const writes = recordConversationPosts(page)
  await page.goto('/enterprise')

  const room = page.locator('.room-row').filter({ hasText: '公司群' })
  await expect(room).toBeVisible()
  await room.focus()
  await page.keyboard.press('Enter')

  const chat = page.getByRole('region', { name: '公司群会话' })
  await expect(chat).toBeFocused({ timeout: 3000 })
  await expect(room).toHaveAttribute('aria-current', 'true')
  const composer = chat.getByRole('textbox', { name: '消息内容' })
  await composer.fill('键盘回归草稿')
  const refreshed = page.waitForResponse(response =>
    new URL(response.url()).pathname === '/api/enterprises/10/conversations/9/messages'
      && response.request().method() === 'GET',
  )
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  await refreshed
  await expect(composer).toBeFocused()

  const back = chat.getByRole('button', { name: '返回会话列表' })
  await back.focus()
  await page.keyboard.press('Enter')
  await expect(room).toBeFocused({ timeout: 3000 })
  await expect(room).not.toHaveAttribute('aria-current', 'true')

  await page.keyboard.press('Enter')
  await expect(chat).toBeFocused({ timeout: 3000 })
  await expect(composer).toHaveValue('键盘回归草稿')
  expect(writes).toEqual([])
})

test('手机竖屏触控可打开并收起全屏小组聊天', async ({ browser, baseURL }) => {
  const context = await browser.newContext({
    baseURL,
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 2,
    hasTouch: true,
    isMobile: true,
  })
  const page = await context.newPage()
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))

  try {
    await installApi(context, page)
    await openGroupChat(page)
    const button = page.getByRole('button', { name: '弹出悬浮聊天窗口' })
    const buttonBox = await button.boundingBox()
    expect(buttonBox).not.toBeNull()
    await page.touchscreen.tap(buttonBox!.x + buttonBox!.width / 2, buttonBox!.y + buttonBox!.height / 2)

    const chat = page.locator('.chat-pane.is-floating')
    await expect(chat).toBeVisible()
    const metrics = await floatingMetrics(page)
    expect(Math.round(metrics.x)).toBe(0)
    expect(Math.round(metrics.y)).toBe(0)
    expect(Math.round(metrics.width)).toBe(390)
    expect(Math.round(metrics.height)).toBe(844)
    expect(metrics.documentWidth).toBeLessThanOrEqual(metrics.viewportWidth)
    await expect(chat.getByText('只显示在当前小组会话的消息')).toBeVisible()

    const close = chat.getByRole('button', { name: '收回聊天窗口' })
    const closeBox = await close.boundingBox()
    expect(closeBox).not.toBeNull()
    await page.touchscreen.tap(closeBox!.x + closeBox!.width / 2, closeBox!.y + closeBox!.height / 2)
    await expect(page.locator('.chat-pane.is-floating')).toHaveCount(0)
    expect(errors).toEqual([])
  } finally {
    await context.close()
  }
})

test('手机横屏短视口保持全屏聊天且没有水平页面溢出', async ({ browser, baseURL }) => {
  const context = await browser.newContext({
    baseURL,
    viewport: { width: 844, height: 390 },
    deviceScaleFactor: 2,
    hasTouch: true,
    isMobile: true,
  })
  const page = await context.newPage()
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  try {
    await installApi(context, page)
    await openGroupChat(page)
    const open = page.getByRole('button', { name: '弹出悬浮聊天窗口' })
    await open.tap()
    const metrics = await floatingMetrics(page)
    expect(Math.round(metrics.x)).toBe(0)
    expect(Math.round(metrics.y)).toBe(0)
    expect(Math.round(metrics.width)).toBe(844)
    expect(Math.round(metrics.height)).toBe(390)
    expect(metrics.documentWidth).toBeLessThanOrEqual(metrics.viewportWidth)
    await expect(page.locator('.chat-pane.is-floating').getByText('只显示在当前小组会话的消息')).toBeVisible()
    expect(errors).toEqual([])
  } finally {
    await context.close()
  }
})
