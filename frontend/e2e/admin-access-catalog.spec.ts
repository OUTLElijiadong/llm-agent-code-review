import { expect, test, type Page } from '@playwright/test'

test.use({ serviceWorkers: 'block' })

const permissions = [
  { id: 11, module: 'project', code: 'project:view', name: '查看项目' },
  { id: 12, module: 'project', code: 'project:edit', name: '编辑项目' },
  { id: 13, module: 'review', code: 'review:view', name: '查看审查' },
  { id: 14, module: 'user', code: 'user:view', name: '查看用户' },
]

const roles = [
  { id: 1, code: 'reviewer', name: '历史审查角色', is_builtin: true },
  { id: 2, code: 'super_admin', name: '超级管理员', is_builtin: true },
]

async function mockAccessCatalog(page: Page, failFirstPermissionRead = false) {
  const writes: string[] = []
  let permissionReads = 0
  await page.addInitScript(() => localStorage.setItem('review_token', 'access-catalog-fixture'))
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
    if (url.pathname === '/api/auth/me') {
      data = { id: 71, username: 'access-fixture-admin', role: 'admin', status: 1 }
    } else if (url.pathname === '/api/rbac/users/71/roles') {
      data = [{ id: 3, code: 'admin' }]
    } else if (url.pathname === '/api/rbac/users/71/data-scope') {
      data = { scope: 'all' }
    } else if (url.pathname === '/api/rbac/roles') {
      data = roles
    } else if (url.pathname === '/api/rbac/roles/1/permissions') {
      data = [permissions[0]]
    } else if (url.pathname === '/api/rbac/permissions') {
      permissionReads += 1
      if (failFirstPermissionRead && permissionReads === 1) {
        await route.fulfill({ status: 503, json: { code: 50301, message: '合成权限目录读取失败' } })
        return
      }
      data = permissions
    }
    await route.fulfill({ json: { code: 0, message: 'ok', data } })
  })
  return { writes, permissionReads: () => permissionReads }
}

test('角色管理显示既有权限和受保护角色，打开详情不写入', async ({ page }) => {
  const api = await mockAccessCatalog(page)
  await page.goto('/admin/access?section=roles')

  const rolesPage = page.locator('.role-manage-page')
  await expect(rolesPage.getByRole('heading', { name: '角色管理', exact: true })).toBeVisible()
  await expect(rolesPage.getByRole('row', { name: /reviewer/ })).toContainText('审查员')
  const protectedRole = rolesPage.getByRole('row', { name: /super_admin/ })
  await expect(protectedRole).toContainText('固定最高权限')
  await expect(protectedRole.getByRole('button')).toHaveCount(0)

  await rolesPage.getByRole('button', { name: '分配权限', exact: true }).click()
  const drawer = page.getByRole('dialog', { name: /分配权限.*审查员/ })
  await expect(drawer.getByText('project:view · 查看项目', { exact: true })).toBeVisible()
  await expect(drawer.getByRole('button', { name: '保存', exact: true })).toBeEnabled()
  await drawer.getByRole('button', { name: '取消', exact: true }).click()
  await expect(drawer).not.toBeVisible()
  expect(api.writes).toEqual([])
})

test('权限目录恢复后同时显示匹配数和总数，搜索为本地操作', async ({ page }) => {
  const api = await mockAccessCatalog(page, true)
  await page.goto('/admin/access?section=permissions')

  const permissionsPage = page.locator('.permission-list-page')
  await expect(permissionsPage.getByRole('heading', { name: '权限点列表', exact: true })).toBeVisible()
  await expect(permissionsPage.getByText(/权限点加载失败/)).toBeVisible()
  await expect(permissionsPage.getByText(/共 — 个/)).toBeVisible()
  await permissionsPage.getByRole('button', { name: '重试加载', exact: true }).click()
  await expect(permissionsPage.getByText(/共 4 个/)).toBeVisible()

  const search = permissionsPage.getByPlaceholder('按编码或名称搜索权限点')
  await search.fill('  PROJECT:VIEW  ')
  await expect(permissionsPage.getByText(/筛选结果 1 \/ 4/)).toBeVisible()
  await expect(permissionsPage.getByText('project:view', { exact: true })).toBeVisible()
  await expect(permissionsPage.getByText('project:edit', { exact: true })).toHaveCount(0)

  await search.fill('不存在的权限')
  await expect(permissionsPage.getByText(/筛选结果 0 \/ 4/)).toBeVisible()
  await expect(permissionsPage.getByText('未找到匹配的权限点', { exact: true })).toBeVisible()
  await search.clear()
  await expect(permissionsPage.getByText(/共 4 个/)).toBeVisible()
  expect(api.permissionReads()).toBe(2)
  expect(api.writes).toEqual([])
})
