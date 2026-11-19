import { expect, test } from '@playwright/test'

test('企业项目由创建者纳入小组，管理员维护成员权限并回读', async ({ page }) => {
  const prefix = '/api/enterprises/10'
  let projectBound = false
  let grant: 'editor' | null = null
  const writes: string[] = []
  await page.addInitScript(() => localStorage.setItem('review_token', 'enterprise-project-browser-fixture'))
  await page.route('**/api/**', async route => {
    const request = route.request()
    const { pathname } = new URL(request.url())
    if (!pathname.startsWith('/api/')) return route.continue()
    let data: unknown = []
    if (pathname === '/api/auth/me') data = { id: 7, username: '项目管理员', role: 'user', status: 1 }
    else if (pathname.endsWith('/roles')) data = [{ id: 2, code: 'user' }]
    else if (pathname.endsWith('/permissions')) data = ['project:view']
    else if (pathname.endsWith('/data-scope')) data = { scope: 'all' }
    else if (pathname === '/api/enterprises/mine') {
      data = [{ id: 10, name: '测试企业', role: 'owner', status: 'active' }]
    } else if (pathname === `${prefix}/groups`) {
      data = [{ id: 20, enterprise_id: 10, name: '研发组', status: 'active', my_role: 'member' }]
    } else if (pathname === `${prefix}/conversations`) {
      data = { items: [], assistant_available: false }
    } else if (pathname === `${prefix}/projects/owned-candidates`) {
      data = projectBound ? { items: [], total: 0 } : { items: [{ project_id: 31, project_name: '项目 A' }], total: 1 }
    } else if (pathname === `${prefix}/projects`) {
      if (request.method() === 'POST') {
        expect(projectBound).toBe(false)
        expect(request.postDataJSON()).toEqual({ project_id: 31, group_id: 20 })
        projectBound = true
        writes.push('bind')
      }
      const project = {
        project_id: 31, project_name: '项目 A', enterprise_id: 10, group_id: 20,
        group_name: '研发组', role: 'admin', can_manage: true,
      }
      data = request.method() === 'POST' ? project : projectBound ? [project] : []
    } else if (pathname === `${prefix}/projects/31/grants`) {
      data = {
        items: [{ user_id: 8, display_name: '研发组成员', role: grant, is_group_member: true }],
        total: 1,
      }
    } else if (pathname === `${prefix}/projects/31/grants/8`) {
      if (request.method() === 'PUT') {
        expect(request.postDataJSON()).toEqual({ role: 'editor' })
        grant = 'editor'
        writes.push('grant')
        data = { project_id: 31, user_id: 8, role: grant, status: 'active' }
      } else {
        expect(request.method()).toBe('DELETE')
        grant = null
        writes.push('revoke')
        data = null
      }
    }
    await route.fulfill({ json: { code: 0, message: 'ok', data } })
  })

  await page.goto('/enterprise')
  await page.getByRole('button', { name: '企业项目', exact: true }).click()
  await page.getByRole('button', { name: '纳入项目' }).click()
  const bind = page.getByRole('dialog', { name: '纳入项目' })
  await bind.getByLabel('本人项目').selectOption('31')
  await bind.getByLabel('所属小组').selectOption('20')
  await bind.getByRole('button', { name: '确认纳入' }).click()
  await expect(bind).toBeHidden()
  await expect(page.getByRole('link', { name: '项目 A', exact: true })).toHaveAttribute('href', '/projects/31')

  await page.getByRole('button', { name: '项目 A成员权限' }).click()
  const permissions = page.getByRole('dialog', { name: '成员权限' })
  const row = permissions.getByRole('row').filter({ hasText: '研发组成员' })
  await expect(row.getByText('组内默认审查')).toBeVisible()
  await row.getByLabel('研发组成员的项目权限').selectOption('editor')
  await row.getByRole('button', { name: '保存' }).click()
  await expect(row.locator('[data-grant-current]')).toHaveText(/编辑/)
  await row.getByRole('button', { name: '撤销显式权限' }).click()
  await expect(row.getByText('组内默认审查')).toBeVisible()
  expect(writes).toEqual(['bind', 'grant', 'revoke'])
})
