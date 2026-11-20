import { expect, test, type Page } from '@playwright/test'

type JobFixture = {
  id: number
  job_code: string
  job_type: string
  agent_code: string
  schedule: string
  status: 'enabled' | 'disabled'
  last_run_at: string | null
  last_run_status: string | null
}

type UpdateAttempt = {
  path: string
  body: Record<string, unknown>
}

const initialJob: JobFixture = {
  id: 942,
  job_code: 'daily_agent_reflection_fixture',
  job_type: 'reflection',
  agent_code: 'reflection',
  schedule: 'daily@03:00',
  status: 'enabled',
  last_run_at: null,
  last_run_status: null,
}

async function mockJobApi(page: Page) {
  const state = {
    job: { ...initialJob },
    jobReads: 0,
    updates: [] as UpdateAttempt[],
    rejectedWrites: [] as string[],
  }

  await page.addInitScript(() => localStorage.setItem('review_token', 'admin-job-settings-fixture'))
  await page.route('**/*', async route => {
    const request = route.request()
    const url = new URL(request.url())
    const loopback = url.hostname === '127.0.0.1' || url.hostname === 'localhost'
    if (loopback && request.method() === 'GET') {
      await route.continue()
      return
    }
    if (loopback && request.method() === 'PUT' && /^\/api\/admin\/jobs\/\d+$/.test(url.pathname)) {
      await route.continue()
      return
    }
    if (!loopback) {
      await route.abort('blockedbyclient')
      return
    }
    state.rejectedWrites.push(request.method() + ' ' + url.pathname)
    await route.fulfill({ status: 405, json: { code: 40500, message: '此合成测试禁止该写操作' } })
  })
  await page.route('**/api/**', async route => {
    const request = route.request()
    const url = new URL(request.url())
    if (!url.pathname.startsWith('/api/')) {
      await route.fallback()
      return
    }

    const method = request.method()
    if (method === 'GET') {
      let data: unknown = []
      if (url.pathname === '/api/auth/me') {
        data = { id: 701, username: '调度设置测试', role: 'admin', status: 1 }
      } else if (/\/api\/rbac\/users\/\d+\/roles$/.test(url.pathname)) {
        data = [{ id: 1, code: 'admin' }]
      } else if (url.pathname.endsWith('/data-scope')) {
        data = { scope: 'all' }
      } else if (url.pathname === '/api/enterprises/mine') {
        data = []
      } else if (url.pathname === '/api/admin/jobs') {
        state.jobReads += 1
        data = [{ ...state.job }]
      }
      await route.fulfill({ json: { code: 0, message: 'ok', data } })
      return
    }

    if (method === 'PUT' && /^\/api\/admin\/jobs\/\d+$/.test(url.pathname)) {
      const body = (request.postDataJSON() || {}) as Record<string, unknown>
      state.updates.push({ path: url.pathname, body })
      if (state.updates.length === 1) {
        await route.fulfill({
          status: 503,
          json: { code: 50301, message: '合成调度器更新失败' },
        })
        return
      }
      if (Number(url.pathname.split('/').at(-1)) !== state.job.id) {
        await route.fulfill({ status: 404, json: { code: 40400, message: '合成任务不存在' } })
        return
      }
      if (typeof body.schedule === 'string') state.job.schedule = body.schedule
      if (body.status === 'enabled' || body.status === 'disabled') state.job.status = body.status
      await route.fulfill({ json: { code: 0, message: 'ok', data: { ...state.job } } })
      return
    }

    state.rejectedWrites.push(method + ' ' + url.pathname)
    await route.fulfill({ status: 405, json: { code: 40500, message: '此合成测试禁止该写操作' } })
  })

  return state
}

function jobRow(page: Page) {
  return page.locator('.el-table__body-wrapper .el-table__row').filter({
    has: page.getByTestId(`edit-job-${initialJob.id}`),
  })
}

test('任务配置只提交变更字段，失败保留草稿，成功后刷新读回新计划和状态', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  const api = await mockJobApi(page)
  await page.goto('/admin/operations?section=jobs')

  const edit = page.getByTestId(`edit-job-${initialJob.id}`)
  await expect(edit).toBeVisible()
  await edit.click()

  const dialog = page.getByRole('dialog', { name: '任务配置', exact: true })
  const schedule = dialog.getByRole('textbox', { name: '计划', exact: true })
  const status = dialog.getByRole('combobox', { name: '状态', exact: true })
  await expect(dialog).toBeVisible()
  await expect(schedule).toHaveValue('daily@03:00')
  await expect(status).toBeVisible()

  await page.keyboard.press('Escape')
  await expect(dialog).toBeHidden()
  await expect(edit).toBeFocused()

  await edit.click()
  await schedule.fill('daily@04:00')
  await dialog.getByRole('button', { name: '保存', exact: true }).click()
  await expect.poll(() => api.updates.length).toBe(1)
  expect(api.updates[0]).toEqual({ path: `/api/admin/jobs/${initialJob.id}`, body: { schedule: 'daily@04:00' } })
  await expect(dialog).toBeVisible()
  await expect(schedule).toHaveValue('daily@04:00')
  expect(api.job.schedule).toBe(initialJob.schedule)

  await dialog.getByRole('button', { name: '保存', exact: true }).click()
  await expect.poll(() => api.updates.length).toBe(2)
  expect(api.updates[1]).toEqual({ path: `/api/admin/jobs/${initialJob.id}`, body: { schedule: 'daily@04:00' } })
  expect(api.job.schedule).toBe('daily@04:00')
  await expect(dialog).toBeHidden()

  let readsBeforeRefresh = api.jobReads
  await page.getByRole('button', { name: '刷新', exact: true }).click()
  await expect.poll(() => api.jobReads).toBe(readsBeforeRefresh + 1)
  const row = jobRow(page)
  await expect(row.locator('[title="daily@04:00"]')).toBeVisible()
  await expect(row).toContainText('已启用')

  await edit.click()
  await status.selectOption('disabled')
  await dialog.getByRole('button', { name: '保存', exact: true }).click()
  await expect.poll(() => api.updates.length).toBe(3)
  expect(api.updates[2]).toEqual({ path: `/api/admin/jobs/${initialJob.id}`, body: { status: 'disabled' } })
  expect(api.job.status).toBe('disabled')
  await expect(dialog).toBeHidden()

  readsBeforeRefresh = api.jobReads
  await page.getByRole('button', { name: '刷新', exact: true }).click()
  await expect.poll(() => api.jobReads).toBe(readsBeforeRefresh + 1)
  await expect(row.locator('[title="daily@04:00"]')).toBeVisible()
  await expect(row).toContainText('已停用')
  expect(api.rejectedWrites).toEqual([])
  expect(api.updates.every(update => !update.path.endsWith('/run'))).toBe(true)
})

test('刷新任务列表读回其他会话已更新的计划和状态', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  const api = await mockJobApi(page)
  await page.goto('/admin/operations?section=jobs')
  const row = jobRow(page)
  await expect(row.locator('[title="daily@03:00"]')).toBeVisible()
  await expect(row).toContainText('已启用')

  api.job.schedule = 'daily@05:00'
  api.job.status = 'disabled'
  const readsBeforeRefresh = api.jobReads
  await page.getByRole('button', { name: '刷新', exact: true }).click()
  await expect.poll(() => api.jobReads).toBe(readsBeforeRefresh + 1)
  await expect(row.locator('[title="daily@05:00"]')).toBeVisible()
  await expect(row).toContainText('已停用')
  expect(api.updates).toEqual([])
  expect(api.rejectedWrites).toEqual([])
})

test('390px 下任务操作入口和配置浮层均可见且回焦原操作按钮', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  const api = await mockJobApi(page)
  await page.goto('/admin/operations?section=jobs')

  const edit = page.getByTestId(`edit-job-${initialJob.id}`)
  await expect(edit).toBeVisible()
  await expect(page.locator(`[title="${initialJob.job_code}"]`)).toBeVisible()
  const actionBounds = await edit.boundingBox()
  expect(actionBounds).not.toBeNull()
  expect(actionBounds!.x).toBeGreaterThanOrEqual(0)
  expect(actionBounds!.x + actionBounds!.width).toBeLessThanOrEqual(390)

  await edit.click()
  const dialog = page.getByRole('dialog', { name: '任务配置', exact: true })
  await expect(dialog).toBeVisible()
  await expect(dialog.getByRole('textbox', { name: '计划', exact: true })).toBeVisible()
  await expect(dialog.getByRole('combobox', { name: '状态', exact: true })).toBeVisible()
  await expect(dialog.getByRole('button', { name: '保存', exact: true })).toBeVisible()

  const bounds = await dialog.evaluate(element => {
    const rect = element.getBoundingClientRect()
    return { left: rect.left, right: rect.right }
  })
  expect(bounds.left).toBeGreaterThanOrEqual(0)
  expect(bounds.right).toBeLessThanOrEqual(390)

  await page.keyboard.press('Escape')
  await expect(dialog).toBeHidden()
  await expect(edit).toBeFocused()
  expect(api.updates).toEqual([])
  expect(api.rejectedWrites).toEqual([])
})
