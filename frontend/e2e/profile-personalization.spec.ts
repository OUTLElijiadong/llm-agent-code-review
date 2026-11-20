import { expect, test } from '@playwright/test'

test.use({ serviceWorkers: 'block' })

const routeName = '/profile/personalization'
const token = 'personalization-browser-fixture'
const initialProfile = {
  user_id: 701,
  hobbies: '合成兴趣',
  goals: '此前保存的目标',
  tech_stack: 'TypeScript',
  focus_areas: ['代码规范'],
  preferred_language: 'Python',
  experience_level: 'intermediate',
  auto_learn: true,
  derived_summary: '此前的合成统计',
  derived_stats: { forum_posts: 1 },
  last_learned_at: '2026-11-18T00:00:00Z',
  should_prompt: false,
}

test('个性化画像路由重新学习后保留编辑，显式保存后刷新读回', async ({ page }) => {
  const profile = { ...initialProfile }
  const rejectedWrites: string[] = []
  const profileWrites: Array<{ method: string; path: string; token?: string; goals?: string }> = []
  await page.addInitScript(value => localStorage.setItem('review_token', value), token)
  await page.route('**/*', async route => {
    const request = route.request()
    const url = new URL(request.url())
    if (url.hostname !== '127.0.0.1' && url.hostname !== 'localhost') {
      await route.abort('blockedbyclient')
      return
    }
    if (!url.pathname.startsWith('/api/')) {
      if (request.method() === 'GET') {
        await route.continue()
      } else {
        rejectedWrites.push(request.method() + ' ' + url.pathname)
        await route.abort('blockedbyclient')
      }
      return
    }

    const method = request.method()
    let data: unknown = []
    if (method === 'GET') {
      if (url.pathname === '/api/auth/me') {
        data = { id: 701, username: '画像验证用户', role: 'user', status: 1 }
      } else if (url.pathname === '/api/me/profile') {
        data = { ...profile }
      }
    } else if (method === 'POST' && url.pathname === '/api/me/profile/relearn') {
      profileWrites.push({ method, path: url.pathname, token: request.headers().authorization })
      profile.derived_summary = '重新学习后的合成统计'
      profile.derived_stats = { forum_posts: 5 }
      profile.last_learned_at = '2026-11-20T00:00:00Z'
      data = { ...profile }
    } else if (method === 'PUT' && url.pathname === '/api/me/profile') {
      const body = request.postDataJSON() as { goals?: string }
      profileWrites.push({ method, path: url.pathname, token: request.headers().authorization, goals: body.goals })
      if (typeof body.goals === 'string') profile.goals = body.goals
      data = { ...profile }
    } else {
      rejectedWrites.push(method + ' ' + url.pathname)
      await route.abort('blockedbyclient')
      return
    }
    await route.fulfill({ json: { code: 0, message: 'ok', data } })
  })

  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto(routeName)
  await expect(page.getByRole('heading', { name: '个性化画像', exact: true })).toBeVisible()
  const goals = page.getByPlaceholder(/^如:成为/)
  await expect(goals).toHaveValue('此前保存的目标')
  await goals.fill('正在编辑的合成目标')
  await page.getByRole('button', { name: '重新学习', exact: true }).click()
  await expect(page.getByText('重新学习后的合成统计')).toBeVisible()
  await expect(goals).toHaveValue('正在编辑的合成目标')
  expect(profileWrites).toEqual([{ method: 'POST', path: '/api/me/profile/relearn', token: 'Bearer ' + token }])

  await page.getByRole('button', { name: '保存画像', exact: true }).click()
  await expect(page.getByText('偏好已保存')).toBeVisible()
  expect(profileWrites).toEqual([
    { method: 'POST', path: '/api/me/profile/relearn', token: 'Bearer ' + token },
    { method: 'PUT', path: '/api/me/profile', token: 'Bearer ' + token, goals: '正在编辑的合成目标' },
  ])

  await page.reload()
  await expect(page).toHaveURL(/\/profile\/personalization$/)
  await expect(goals).toHaveValue('正在编辑的合成目标')
  await expect(page.getByText('重新学习后的合成统计')).toBeVisible()
  expect(rejectedWrites).toEqual([])
})
