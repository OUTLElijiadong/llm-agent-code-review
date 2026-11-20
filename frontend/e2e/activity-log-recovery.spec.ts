import { expect, test, type Page } from '@playwright/test'

type ReadRecord = {
  path: string
  params: Record<string, string>
}

type MockOptions = {
  failAiPageTwoOnce?: boolean
  failAuditPageTwoOnce?: boolean
}

const aiPageOneId = 4101
const aiPageTwoId = 4102

function queryRecord(url: URL): ReadRecord {
  return { path: url.pathname, params: Object.fromEntries(url.searchParams.entries()) }
}

function pageNumber(page: Page, logType: 'ai' | 'operations', number: number) {
  const root = logType === 'ai' ? '.ai-log-list-page' : '.system-audit-page'
  return page.locator(`${root} .el-pagination .el-pager li.number`).filter({ hasText: new RegExp(`^${number}$`) })
}

async function mockLogApi(page: Page, options: MockOptions = {}) {
  const state = {
    aiReads: [] as ReadRecord[],
    auditReads: [] as ReadRecord[],
    aiDetailReads: [] as string[],
    rejectedWrites: [] as string[],
    aiPageTwoFailed: false,
    auditPageTwoFailed: false,
  }

  await page.addInitScript(() => localStorage.setItem('review_token', 'activity-log-recovery-fixture'))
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
    await route.fulfill({ status: 405, json: { code: 40500, message: '此合成日志测试禁止写请求' } })
  })
  await page.route('**/api/**', async route => {
    const request = route.request()
    const url = new URL(request.url())
    if (!url.pathname.startsWith('/api/')) {
      await route.fallback()
      return
    }
    if (request.method() !== 'GET') {
      state.rejectedWrites.push(request.method() + ' ' + url.pathname)
      await route.fulfill({ status: 405, json: { code: 40500, message: '此合成日志测试禁止写请求' } })
      return
    }

    let data: unknown = []
    if (url.pathname === '/api/auth/me') {
      data = { id: 701, username: '日志回归测试', role: 'admin', status: 1 }
    } else if (/\/api\/rbac\/users\/\d+\/roles$/.test(url.pathname)) {
      data = [{ id: 1, code: 'admin' }]
    } else if (url.pathname.endsWith('/data-scope')) {
      data = { scope: 'all' }
    } else if (url.pathname === '/api/enterprises/mine') {
      data = []
    } else if (url.pathname === '/api/ai-logs') {
      const read = queryRecord(url)
      state.aiReads.push(read)
      const pageNo = Number(read.params.page || 1)
      if (options.failAiPageTwoOnce && pageNo === 2 && !state.aiPageTwoFailed) {
        state.aiPageTwoFailed = true
        await route.fulfill({ status: 503, json: { code: 50301, message: '合成 AI 日志第 2 页读取失败' } })
        return
      }
      const status = read.params.status === 'failed' ? 'failed' : 'success'
      const id = pageNo === 2 ? aiPageTwoId : aiPageOneId
      data = {
        items: [{
          id,
          model_name: 'fixture-model',
          prompt_tokens: 12,
          completion_tokens: 8,
          total_tokens: 20,
          duration_ms: 850,
          status,
          create_time: '2026-11-20T01:00:00Z',
          project_id: 71,
          project_name: '合成项目详情跳转',
          task_id: 81,
          task_name: '合成审查任务',
          file_id: 91,
          file_name: '合成文件.java',
          user_id: 701,
          user_name: '日志回归测试',
          chunk_index: 0,
        }],
        total: 45,
        page: pageNo,
        page_size: Number(read.params.page_size || 20),
        pages: 3,
      }
    } else if (/^\/api\/ai-logs\/\d+$/.test(url.pathname)) {
      state.aiDetailReads.push(url.pathname)
      data = {
        id: aiPageOneId,
        model_name: 'fixture-model',
        prompt_tokens: 12,
        completion_tokens: 8,
        total_tokens: 20,
        duration_ms: 850,
        status: 'failed',
        error_message: '合成错误详情',
        create_time: '2026-11-20T01:00:00Z',
        project_id: 71,
        project_name: '合成项目详情跳转',
        task_id: 81,
        task_name: '合成审查任务',
        file_id: 91,
        file_name: '合成文件.java',
      }
    } else if (url.pathname === '/api/admin/audit') {
      const read = queryRecord(url)
      state.auditReads.push(read)
      const pageNo = Number(read.params.page || 1)
      if (options.failAuditPageTwoOnce && pageNo === 2 && !state.auditPageTwoFailed) {
        state.auditPageTwoFailed = true
        await route.fulfill({ status: 503, json: { code: 50302, message: '合成操作审计第 2 页读取失败' } })
        return
      }
      const includeHeartbeat = read.params.include_system_heartbeat === 'true'
      const items = pageNo === 2
        ? [{
            id: 5202,
            actor_id: 701,
            actor_name: '审计第二页样本',
            action: 'login',
            target_type: 'user',
            target_id: '701',
            detail: '合成审计第二页',
            status: 'success',
            ip: '127.0.0.1',
            create_time: '2026-11-20T01:02:00Z',
          }]
        : [
            {
              id: 5101,
              actor_id: 701,
              actor_name: '操作审计样本',
              action: 'login',
              target_type: 'user',
              target_id: '701',
              detail: '合成登录审计记录',
              status: 'success',
              ip: '127.0.0.1',
              create_time: '2026-11-20T01:01:00Z',
            },
            ...(includeHeartbeat ? [{
              id: 5102,
              actor_id: null,
              actor_name: '系统心跳记录',
              action: 'heartbeat',
              target_type: null,
              target_id: null,
              detail: '合成心跳记录',
              status: 'success',
              ip: null,
              create_time: '2026-11-20T01:01:30Z',
            }] : []),
          ]
      data = {
        items,
        total: includeHeartbeat ? 46 : 45,
        page: pageNo,
        page_size: Number(read.params.page_size || 20),
        pages: 3,
      }
    }
    await route.fulfill({ json: { code: 0, message: 'ok', data } })
  })

  return state
}

function logTypeTrigger(page: Page, current: string) {
  return page.getByRole('button', { name: `切换日志类型，当前：${current}`, exact: true })
}

async function openLogTypeDialog(page: Page, current: string) {
  const trigger = logTypeTrigger(page, current)
  await expect(trigger).toBeVisible()
  await trigger.focus()
  await page.keyboard.press('Enter')
  const dialog = page.getByRole('dialog', { name: '切换日志类型', exact: true })
  await expect(dialog).toBeVisible()
  return { trigger, dialog }
}

test('日志类型链接保留深链与历史，移除空 tabs，Escape 回焦', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  const api = await mockLogApi(page)
  await page.goto('/admin/operations?section=logs&logType=ai&source=deep-link#recent')
  await expect(page.getByTestId(`log-card-${aiPageOneId}`)).toBeVisible()
  await expect(page.locator('.activity-log-hub [role="tablist"], .activity-log-hub .el-tabs')).toHaveCount(0)

  const { trigger, dialog } = await openLogTypeDialog(page, 'AI 调用日志')
  const aiLink = dialog.getByRole('link', { name: 'AI 调用日志', exact: true })
  const auditLink = dialog.getByRole('link', { name: '操作审计', exact: true })
  await expect(aiLink).toHaveAttribute('aria-current', 'page')
  await expect(auditLink).toBeVisible()
  const auditTarget = new URL((await auditLink.getAttribute('href')) || '', page.url())
  expect(auditTarget.searchParams.get('section')).toBe('logs')
  expect(auditTarget.searchParams.get('logType')).toBe('operations')
  expect(auditTarget.searchParams.get('source')).toBe('deep-link')
  expect(auditTarget.hash).toBe('#recent')

  const bounds = await dialog.evaluate(element => {
    const rect = element.getBoundingClientRect()
    return { left: rect.left, right: rect.right }
  })
  expect(bounds.left).toBeGreaterThanOrEqual(0)
  expect(bounds.right).toBeLessThanOrEqual(390)

  await page.keyboard.press('Escape')
  await expect(dialog).toBeHidden()
  await expect(trigger).toBeFocused()

  await trigger.focus()
  await page.keyboard.press('Enter')
  await expect(dialog).toBeVisible()
  const operationLink = dialog.getByRole('link', { name: '操作审计', exact: true })
  await operationLink.focus()
  await page.keyboard.press('Enter')
  await expect(page).toHaveURL(/section=logs.*logType=operations.*source=deep-link/)
  expect(new URL(page.url()).hash).toBe('#recent')
  await expect(logTypeTrigger(page, '操作审计')).toBeVisible()
  await expect(page.getByText('操作审计样本', { exact: true })).toBeVisible()

  await page.reload()
  await expect(page).toHaveURL(/section=logs.*logType=operations.*source=deep-link/)
  const { trigger: operationsTrigger, dialog: operationsDialog } = await openLogTypeDialog(page, '操作审计')
  await expect(operationsDialog.getByRole('link', { name: '操作审计', exact: true })).toHaveAttribute('aria-current', 'page')
  await page.keyboard.press('Escape')
  await expect(operationsDialog).toBeHidden()
  await expect(operationsTrigger).toBeFocused()

  await page.goBack()
  await expect(page).toHaveURL(/section=logs.*logType=ai.*source=deep-link/)
  await expect(logTypeTrigger(page, 'AI 调用日志')).toBeVisible()
  expect(api.rejectedWrites).toEqual([])
})

test('AI 状态筛选从第 2 页应用时只重查失败项第 1 页，详情项目跳转保留', async ({ page }) => {
  const api = await mockLogApi(page)
  await page.goto('/admin/operations?section=logs&logType=ai')
  await expect(page.getByTestId(`log-card-${aiPageOneId}`)).toBeVisible()
  await pageNumber(page, 'ai', 2).click()
  await expect(page.getByTestId(`log-card-${aiPageTwoId}`)).toBeVisible()

  const readsBeforeFilter = api.aiReads.length
  await page.getByRole('button', { name: '筛选 AI 调用日志', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: '筛选 AI 调用日志', exact: true })
  await expect(dialog).toBeVisible()
  const status = dialog.getByRole('combobox', { name: '调用状态', exact: true })
  await status.press('ArrowDown', { timeout: 6000 })
  await page.getByRole('option', { name: '失败', exact: true }).click()
  expect(api.aiReads.length).toBe(readsBeforeFilter)
  await dialog.getByRole('button', { name: '应用', exact: true }).click()
  await expect.poll(() => api.aiReads.length).toBe(readsBeforeFilter + 1)
  const filteredRead = api.aiReads.at(-1)!
  expect(filteredRead.path).toBe('/api/ai-logs')
  expect(filteredRead.params.page).toBe('1')
  expect(filteredRead.params.status).toBe('failed')
  expect(filteredRead.params.page_size).toBe('20')
  expect(filteredRead.params.start).toBeUndefined()
  expect(filteredRead.params.end).toBeUndefined()
  await expect(page.getByTestId(`log-card-${aiPageOneId}`)).toHaveAttribute('data-status', 'failed')
  await expect(page.locator('.ai-log-list-page .el-pagination .el-pager li.is-active')).toHaveText('1')
  await expect(dialog).toBeHidden()

  const card = page.getByTestId(`log-card-${aiPageOneId}`)
  await card.getByRole('button', { name: `展开调用 ${aiPageOneId} 详情`, exact: true }).click()
  await expect(card.locator('.tc-detail')).toContainText('日志ID')
  expect(api.aiDetailReads).toContain(`/api/ai-logs/${aiPageOneId}`)
  await card.locator('.tc-detail').getByRole('button', { name: '项目', exact: true }).click()
  await expect(page).toHaveURL(/\/projects\/71\/?$/)
  expect(api.rejectedWrites).toEqual([])
})

test('AI 调用日志第 2 页读取失败后，显式重试仍请求第 2 页', async ({ page }) => {
  const api = await mockLogApi(page, { failAiPageTwoOnce: true })
  await page.goto('/admin/operations?section=logs&logType=ai')
  await expect(page.getByTestId(`log-card-${aiPageOneId}`)).toBeVisible()
  await pageNumber(page, 'ai', 2).click()
  await expect(page.getByTestId('logs-error')).toContainText('合成 AI 日志第 2 页读取失败')
  await page.getByTestId('retry-logs').click()
  await expect(page.getByTestId(`log-card-${aiPageTwoId}`)).toBeVisible()

  expect(api.aiReads.map(read => read.params.page)).toEqual(['1', '2', '2'])
  expect(api.aiReads.map(read => read.params.page_size)).toEqual(['20', '20', '20'])
  await expect(page.locator('.ai-log-list-page .el-pagination .el-pager li.is-active')).toHaveText('2')
  expect(api.rejectedWrites).toEqual([])
})

test('操作审计第 2 页失败后重试留在第 2 页，系统心跳筛选仍生效', async ({ page }) => {
  const api = await mockLogApi(page, { failAuditPageTwoOnce: true })
  await page.goto('/admin/operations?section=logs&logType=operations')
  await expect(page.getByText('操作审计样本', { exact: true })).toBeVisible()
  expect(api.auditReads[0]?.params.include_system_heartbeat).toBe('false')

  await page.getByRole('button', { name: '筛选操作审计', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: '筛选操作审计', exact: true })
  await expect(dialog).toBeVisible()
  const heartbeatToggle = dialog.getByRole('checkbox', { name: '显示系统心跳' })
  await heartbeatToggle.focus()
  await page.keyboard.press('Space')
  await expect(heartbeatToggle).toBeChecked()
  const readsBeforeApply = api.auditReads.length
  await dialog.getByRole('button', { name: '应用', exact: true }).click()
  await expect.poll(() => api.auditReads.length).toBe(readsBeforeApply + 1)
  expect(api.auditReads.at(-1)?.params.page).toBe('1')
  expect(api.auditReads.at(-1)?.params.include_system_heartbeat).toBe('true')
  await expect(page.getByText('系统心跳记录', { exact: true })).toBeVisible()

  await pageNumber(page, 'operations', 2).click()
  await expect(page.getByRole('alert')).toContainText('重试加载')
  await page.getByRole('button', { name: '重试加载', exact: true }).click()
  await expect(page.getByText('审计第二页样本', { exact: true })).toBeVisible()

  expect(api.auditReads.map(read => read.params.page)).toEqual(['1', '1', '2', '2'])
  expect(api.auditReads.map(read => read.params.include_system_heartbeat)).toEqual(['false', 'true', 'true', 'true'])
  expect(api.auditReads.every(read => read.path === '/api/admin/audit')).toBe(true)
  await expect(page.locator('.system-audit-page .el-pagination .el-pager li.is-active')).toHaveText('2')
  expect(api.rejectedWrites).toEqual([])
})
