import { expect, test, type Page } from '@playwright/test'

test.use({ serviceWorkers: 'block' })

const config = {
  provider: 'custom',
  base_url: 'https://provider.example.invalid/v1',
  model: 'fixture-model',
  active: true,
  api_key_masked: 'fixture-mask',
  is_set: true,
  source: 'global',
  fallback_reason: '',
  timeout_seconds: 60,
  max_retries: 2,
  temperature: 0.2,
}

const registry = {
  models: [{ id: 'fixture-model', label: 'Fixture', vision: false, source: 'manual', capability_source: 'manual', added_at: '' }],
  roles: { chat: '小菱文字', chat_vision: '小菱视觉', subagent: '子 Agent 默认' },
  assignments: { chat: 'fixture-model' },
  warnings: [],
}

async function mockConfig(page: Page, superAdmin = true) {
  const reads = { embedding: 0, llm: 0, registry: 0 }
  const writes: string[] = []
  const role = superAdmin ? 'super_admin' : 'admin'
  await page.addInitScript(() => localStorage.setItem('review_token', 'platform-config-fixture'))
  await page.routeWebSocket('**/*', ws => ws.close())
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

    async function fail(message: string): Promise<void> {
      await route.fulfill({ status: 503, json: { code: 50305, message } })
    }

    let data: unknown = []
    switch (url.pathname) {
      case '/api/auth/me':
        data = { id: 61, username: superAdmin ? 'admin' : 'fixture-admin', role, status: 1 }
        break
      case '/api/rbac/users/61/roles':
        data = [{ id: 4, code: role }]
        break
      case '/api/rbac/users/61/data-scope':
        data = { scope: 'all' }
        break
      case '/api/admin/beta-codes':
        data = { items: [], total: 0, page: 1, page_size: 20, pages: 0 }
        break
      case '/api/knowledge/embedding-config':
        if (++reads.embedding === 1) return fail('合成嵌入配置读取失败')
        data = { base_url: 'https://embedding.example.invalid/v1', model: 'embed-fixture', enabled: true, api_key_set: true }
        break
      case '/api/admin/llm/config':
        if (++reads.llm === 1) return fail('合成模型配置读取失败')
        data = config
        break
      case '/api/admin/llm/models/registry':
        if ([1, 3].includes(++reads.registry)) return fail('合成注册表读取失败')
        data = registry
        break
    }
    await route.fulfill({ json: { code: 0, message: 'ok', data } })
  })
  return { reads, writes }
}

test('RAG 首读失败可恢复，草稿不改变生效状态，逃离重建确认回焦', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  const api = await mockConfig(page)
  await page.goto('/admin/platform?section=embedding')

  const view = page.locator('.embedding-page')
  await expect(view.getByRole('heading', { name: 'RAG 嵌入配置' })).toBeVisible()
  await expect(view.getByRole('alert').filter({ hasText: '嵌入配置加载失败' })).toBeVisible()
  await expect(view.getByText('当前使用本地向量', { exact: true })).toHaveCount(0)
  const save = view.getByRole('button', { name: '保存配置', exact: true })
  await expect(save).toHaveCount(0)
  await view.getByRole('button', { name: '重试', exact: true }).click()

  const effective = view.getByText('当前使用远端嵌入', { exact: true })
  await expect(effective).toBeVisible()
  const enabled = view.getByRole('switch', { name: '启用远端嵌入' })
  const rebuild = view.getByRole('button', { name: '重建存量向量', exact: true })
  await expect(rebuild).toBeEnabled()
  await enabled.press('Enter')
  await expect(enabled).not.toBeChecked()
  await expect(effective).toBeVisible()
  await expect(rebuild).toBeDisabled()
  await expect(save).toBeEnabled()
  await enabled.press('Enter')
  await rebuild.click()
  const dialog = page.getByRole('dialog', { name: '重建存量向量', exact: true })
  await expect(dialog).toBeVisible()
  const bounds = await dialog.boundingBox()
  expect(bounds).not.toBeNull()
  expect(bounds!.x).toBeGreaterThanOrEqual(0)
  expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(390)
  await page.keyboard.press('Escape')
  await expect(dialog).not.toBeVisible()
  await expect(rebuild).toBeFocused()
  expect(api.reads).toEqual({ embedding: 2, llm: 0, registry: 0 })
  expect(api.writes).toEqual([])
})

test('模型配置与注册表可独立重试，保留已读注册表，取消恢复默认不写入', async ({ page }) => {
  const api = await mockConfig(page)
  await page.goto('/admin/platform?section=llm')

  const view = page.locator('.llm-page')
  const panel = view.locator('.registry-card')
  const reload = view.getByRole('button', { name: '重新加载', exact: true })
  const reloadRegistry = panel.getByRole('button', { name: '重新加载模型注册表', exact: true })
  await expect(reload).toBeVisible()
  await expect(reloadRegistry).toBeVisible()
  await expect(view.getByText('系统默认配置未就绪', { exact: true })).toHaveCount(0)
  await expect(panel.getByText('尚未登记模型', { exact: false })).toHaveCount(0)
  await expect(panel.getByRole('button', { name: '添加', exact: true })).not.toBeVisible()

  await reload.click()
  const restore = view.getByRole('button', { name: '恢复系统默认', exact: true })
  await expect(restore).toBeVisible()
  await expect(reloadRegistry).toBeVisible()
  expect(api.reads).toEqual({ embedding: 0, llm: 2, registry: 1 })

  await reloadRegistry.click()
  const model = panel.locator('code').filter({ hasText: /^fixture-model$/ })
  await expect(model).toBeVisible()
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('prism:agent-page-invalidated', {
    detail: { page: '/admin/platform?section=llm' },
  })))
  const registryFailure = panel.getByText('合成注册表读取失败', { exact: true })
  await expect(registryFailure).toBeVisible()
  await expect(model).toBeVisible()
  expect(api.reads.registry).toBe(3)
  await reloadRegistry.click()
  await expect(registryFailure).not.toBeVisible()
  await expect(reloadRegistry).toBeVisible()
  await expect(model).toBeVisible()
  expect(api.reads.registry).toBe(4)

  await restore.click()
  const dialog = page.getByRole('dialog', { name: '恢复系统默认', exact: true })
  await expect(dialog).toBeVisible()
  await dialog.getByRole('button', { name: '取消', exact: true }).click()
  await expect(dialog).not.toBeVisible()
  await expect(restore).toBeFocused()
  expect(api.writes).toEqual([])
})

test('普通管理员不会读取超管模型或嵌入配置', async ({ page }) => {
  const api = await mockConfig(page, false)
  await page.goto('/admin/platform?section=llm')
  await expect(page.locator('.beta-code-page')).toBeVisible()
  await page.goto('/admin/platform?section=embedding')
  await expect(page.locator('.beta-code-page')).toBeVisible()
  expect(api.reads).toEqual({ embedding: 0, llm: 0, registry: 0 })
  expect(api.writes).toEqual([])
})
