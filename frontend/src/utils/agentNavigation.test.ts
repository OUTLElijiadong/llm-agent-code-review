import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createMemoryHistory, createRouter } from 'vue-router'
import { createPinia, setActivePinia } from 'pinia'
import { useWorkspaceStore } from '@/stores/workspace'

import {
  extractAgentNavigations,
  hasReachedNavigationTarget,
  isNavigationPathAllowed,
  resolveLocalNavigationRequest,
  renderAuthorizedAgentMarkdown,
} from './agentNavigation'

beforeEach(() => setActivePinia(createPinia()))
afterEach(() => setActivePinia(createPinia()))

function guard(permission: boolean) {
  return {
    token: 'token',
    isAdmin: () => false,
    isSuperAdmin: () => false,
    hasRole: (role: string): boolean => role === 'user',
    hasPermission: () => permission,
  }
}

describe('shared navigation visibility', () => {
  it('personal-account-only links fail closed until non-membership is known', () => {
    const router = createRouter({ history: createMemoryHistory(), routes: [
      { path: '/forum', component: {}, meta: { workspace: 'personal', personalAccountOnly: true } },
    ] })
    const workspace = useWorkspaceStore()
    workspace.syncIdentity(7, 'token')
    workspace.activatePersonal()
    expect(isNavigationPathAllowed(router, '/forum', guard(true))).toBe(false)
    workspace.hasEnterpriseMembership = true
    expect(isNavigationPathAllowed(router, '/forum', guard(true))).toBe(false)
    workspace.hasEnterpriseMembership = false
    expect(isNavigationPathAllowed(router, '/forum', guard(true))).toBe(true)
    expect(isNavigationPathAllowed(router, '/forum', { ...guard(true), token: 'other-session' })).toBe(false)
    workspace.activateEnterprise(23)
    expect(isNavigationPathAllowed(router, '/forum', guard(true))).toBe(false)
  })

  it('allows a canonical numeric forum detail with query and hash for an eligible personal account', () => {
    const router = createRouter({ history: createMemoryHistory(), routes: [
      { path: '/forum/:id', component: {}, meta: { workspace: 'personal', personalAccountOnly: true } },
    ] })
    useWorkspaceStore().syncIdentity(7, 'token')
    useWorkspaceStore().activatePersonal()
    useWorkspaceStore().hasEnterpriseMembership = false
    expect(isNavigationPathAllowed(router, '/forum/44?sort=latest#reply', guard(true))).toBe(true)
    expect(isNavigationPathAllowed(router, '/forum/44?sort=latest&sort=old#reply', guard(true))).toBe(true)
    expect(isNavigationPathAllowed(router, '/forum/44?sort=latest&next=/admin#reply', guard(true))).toBe(false)
    expect(isNavigationPathAllowed(router, '/forum/44?%6e%65%78%74=/admin', guard(true))).toBe(false)
    expect(isNavigationPathAllowed(router, '/forum/44?NEXT=/admin&next=/safe', guard(true))).toBe(false)
    expect(isNavigationPathAllowed(router, '/forum/44?next%5B%5D=/admin', guard(true))).toBe(false)
    expect(isNavigationPathAllowed(router, '/forum/44?returnUrl=https%3A%2F%2Fevil.example', guard(true))).toBe(false)
    expect(isNavigationPathAllowed(router, '/forum/44#next=/admin', guard(true))).toBe(true)
    expect(isNavigationPathAllowed(router, '/forum/44#anchor?next=/admin', guard(true))).toBe(true)
    expect(isNavigationPathAllowed(router, '//evil.example/forum/44?sort=latest', guard(true))).toBe(false)
    expect(isNavigationPathAllowed(router, '/forum/0?sort=latest#reply', guard(true))).toBe(false)
  })

  it('识别企业分区的精确导航目标，附带业务要求时继续原对话路径', () => {
    const router = createRouter({ history: createMemoryHistory(), routes: [
      { path: '/enterprise', component: {}, meta: { title: '企业空间', workspace: 'enterprise' } },
      { path: '/knowledge', component: {}, meta: { title: '个人知识库', workspace: 'personal' } },
    ] })
    expect(resolveLocalNavigationRequest('请打开企业知识库', router, guard(true))).toMatchObject({
      kind: 'navigate', directive: { route: '/enterprise?section=knowledge', label: '企业知识库' },
    })
    expect(resolveLocalNavigationRequest('打开企业公告，帮我发布新公告', router, guard(true))).toBeNull()
  })

  it('企业分区导航仅在权威工作台实际渲染正确企业和分区后确认', async () => {
    const router = createRouter({ history: createMemoryHistory(), routes: [
      { path: '/enterprise', component: {}, meta: { title: '企业空间', workspace: 'enterprise' } },
    ] })
    const actor = guard(true)
    expect(isNavigationPathAllowed(router, '/enterprise?section=knowledge&section=chat', actor)).toBe(false)
    expect(isNavigationPathAllowed(router, '/enterprise?section=unknown', actor)).toBe(false)
    expect(isNavigationPathAllowed(router, '/enterprise?section=knowledge&enterprise_id=0', actor)).toBe(false)
    const target = '/enterprise?section=knowledge&enterprise_id=10'
    await router.push(target)
    const page = document.createElement('main')
    page.dataset.xiaolingPage = '/enterprise'
    page.dataset.xiaolingSection = 'chat'
    page.dataset.xiaolingEnterprise = '10'
    document.body.append(page)
    try {
      expect(hasReachedNavigationTarget(router, target, actor)).toBe(false)
      page.dataset.xiaolingSection = 'knowledge'
      page.dataset.xiaolingEnterprise = '11'
      expect(hasReachedNavigationTarget(router, target, actor)).toBe(false)
      page.dataset.xiaolingEnterprise = '10'
      expect(hasReachedNavigationTarget(router, target, actor)).toBe(true)
      const duplicate = page.cloneNode(true) as HTMLElement
      document.body.append(duplicate)
      expect(hasReachedNavigationTarget(router, target, actor)).toBe(false)
      duplicate.remove()
    } finally { page.remove() }
  })

  it('指定企业不带分区仍须等待目标组织，普通企业入口可用于无企业账号', async () => {
    const router = createRouter({ history: createMemoryHistory(), routes: [
      { path: '/enterprise', component: {}, meta: { title: '企业空间', workspace: 'enterprise' } },
    ] })
    const actor = guard(true)
    for (const invalid of ['0', '-1', '01', '9007199254740992', '10&enterprise_id=11', '']) {
      expect(isNavigationPathAllowed(router, '/enterprise?enterprise_id=' + invalid, actor)).toBe(false)
    }
    await router.push('/enterprise')
    expect(hasReachedNavigationTarget(router, '/enterprise', actor)).toBe(true)
    const target = '/enterprise?enterprise_id=10'
    await router.push(target)
    expect(hasReachedNavigationTarget(router, target, actor)).toBe(false)
    const page = document.createElement('main')
    page.dataset.xiaolingPage = '/enterprise'
    page.dataset.xiaolingEnterprise = '11'
    page.dataset.xiaolingSection = 'chat'
    document.body.append(page)
    try {
      expect(hasReachedNavigationTarget(router, target, actor)).toBe(false)
      page.dataset.xiaolingEnterprise = '10'
      page.dataset.xiaolingSection = 'announcement'
      expect(hasReachedNavigationTarget(router, target, actor)).toBe(true)
    } finally { page.remove() }
  })

  it('does not report reaching an unregistered admin section which falls back to the first tab', async () => {
    const router = createRouter({ history: createMemoryHistory(), routes: [
      { path: '/admin/operations', component: {}, meta: { role: 'admin', unifiedDomain: 'operations' } },
    ] })
    const admin = { ...guard(true), isAdmin: () => true }
    await router.push('/admin/operations?section=does-not-exist')
    expect(isNavigationPathAllowed(router, '/admin/operations?section=does-not-exist', admin)).toBe(false)
    expect(hasReachedNavigationTarget(router, '/admin/operations?section=does-not-exist')).toBe(false)
    expect(isNavigationPathAllowed(router, '/admin/operations?section=logs&section=overview', admin)).toBe(false)
    await router.push('/admin/operations?section=audit')
    expect(isNavigationPathAllowed(router, '/admin/operations?section=audit', admin)).toBe(true)
    expect(hasReachedNavigationTarget(router, '/admin/operations?section=audit')).toBe(true)
  })

  it('does not allow unknown sections through redirects into a unified center', () => {
    const router = createRouter({ history: createMemoryHistory(), routes: [
      { path: '/admin/old', redirect: { path: '/admin/platform', query: { section: 'invented' } } },
      { path: '/admin/platform', component: {}, meta: { role: 'admin', unifiedDomain: 'platform' } },
    ] })
    expect(isNavigationPathAllowed(router, '/admin/old', { ...guard(true), isAdmin: () => true })).toBe(false)
  })

  it('企业空间的小菱导航不会显示或执行个人论坛链接', () => {
    useWorkspaceStore().activateEnterprise(23)
    const router = {
      resolve: ({ path }: { path: string }) => ({
        matched: path === '/forum' ? [{ path: '/forum' }] : [],
        meta: path === '/forum' ? { workspace: 'personal' } : {},
      }),
    }

    expect(isNavigationPathAllowed(router as never, '/forum', guard(true))).toBe(false)
  })

  it('fails closed for unknown, external and unauthorized routes', () => {
    const resolve = vi.fn(({ path }: { path: string }) => ({
      matched: path === '/known' ? [{}] : [],
      meta: { permissions: ['known:view'] },
    }))
    const router = { resolve }

    expect(isNavigationPathAllowed(router as never, '/known', guard(false))).toBe(false)
    expect(isNavigationPathAllowed(router as never, '/missing', guard(true))).toBe(false)
    expect(isNavigationPathAllowed(router as never, '//evil.example', guard(true))).toBe(false)
  })

  it('shows a registered route after its guard requirements pass', () => {
    const router = {
      resolve: () => ({ matched: [{}], meta: { permissions: ['known:view'] } }),
    }

    expect(isNavigationPathAllowed(router as never, '/known', guard(true))).toBe(true)
  })

  it('rejects a model-invented path resolved by the catch-all route', () => {
    const router = {
      resolve: () => ({
        matched: [{ path: '/:pathMatch(.*)*' }],
        meta: { public: true },
      }),
    }

    expect(isNavigationPathAllowed(router as never, '/model-invented-page', guard(true))).toBe(false)
  })

  it('matches legacy single-role routes with the router guard semantics', () => {
    const router = {
      resolve: () => ({ matched: [{ path: '/reviewer-only' }], meta: { role: 'reviewer' } }),
    }
    const reviewerGuard = guard(true)
    reviewerGuard.hasRole = (role: string): boolean => role === 'reviewer'

    expect(isNavigationPathAllowed(router as never, '/reviewer-only', reviewerGuard)).toBe(true)
  })

  it('历史 AI 导航文本不把危险协议或 SVG 变成可点击入口', () => {
    const router = {
      resolve: ({ path }: { path: string }) => ({
        matched: path === '/known' ? [{ path }] : [],
        meta: { permissions: ['known:view'] },
      }),
    }
    const html = renderAuthorizedAgentMarkdown(
      '[安全](/known) [无权](/admin) [脚本](javascript:alert%281%29) '
      + '[数据](data:text/html;base64,PHN2Zz4=) <svg onload="alert(1)"></svg>',
      router as never,
      guard(true),
    )
    const root = document.createElement('div')
    root.innerHTML = html
    expect([...root.querySelectorAll('a')].map((link) => link.getAttribute('href'))).toEqual(['/known'])
    expect(root.querySelector('svg, script, [onload]')).toBeNull()
  })

  it('只把规范论坛详情路径渲染为链接，不自动链接裸路径或未知动态路径', () => {
    const router = {
      resolve: ({ path }: { path: string }) => {
        if (/^\/forum\/[1-9]\d*$/.test(path)) {
          return { matched: [{ path: '/forum/:id' }], meta: {} }
        }
        if (/^\/forum\/[1-9]\d*\/edit$/.test(path)) {
          return { matched: [{ path: '/forum/:id/edit' }], meta: {} }
        }
        if (path === '/forum/new') return { matched: [{ path: '/forum/new' }], meta: {} }
        return { matched: [], meta: {} }
      },
    }
    const html = renderAuthorizedAgentMarkdown(
      '[第一篇](/forum/44)\n[第二篇](/forum/43)\n[第三篇](/forum/42)\n'
      + '裸路径 /forum/44；[非数字 ID](/forum/not-a-post) [零 ID](/forum/0) '
      + '[伪造页面](/forum/admin) [未登记路径](/forum/999/edit/extra) '
      + '[添加参数](/forum/44?next=/admin)',
      router as never,
      guard(true),
    )
    const root = document.createElement('div')
    root.innerHTML = html

    expect([...root.querySelectorAll('a')].map((link) => [link.textContent, link.getAttribute('href')])).toEqual([
      ['第一篇', '/forum/44'],
      ['第二篇', '/forum/43'],
      ['第三篇', '/forum/42'],
    ])
    expect(root.textContent).toContain('裸路径 /forum/44')
    expect(root.textContent).not.toContain('非数字 ID')
    expect(root.textContent).not.toContain('零 ID')
    expect(root.textContent).not.toContain('伪造页面')
    expect(root.textContent).not.toContain('未登记路径')
    expect(root.textContent).not.toContain('添加参数')
  })
})

describe('navigation fallback extraction', () => {
  const router = {
    options: {
      routes: [
        {
          path: '/admin',
          children: [
            { path: 'audit', meta: { title: '系统操作审计' } },
          ],
        },
      ],
    },
  }

  it('turns a known bare route in navigation context into a button directive', () => {
    const result = extractAgentNavigations(
      '页面导航\n页面名称：系统操作审计\n路由：/admin/audit\n你可以直接进入该页面。',
      router as never,
    )

    expect(result.directives).toEqual([
      { action: 'navigate', route: '/admin/audit', label: '系统操作审计' },
    ])
  })

  it('ignores unknown routes and routes shown only inside code fences', () => {
    const result = extractAgentNavigations(
      '页面路由：/model-invented\n```text\n页面路由：/admin/audit\n```',
      router as never,
    )

    expect(result.directives).toEqual([])
  })
})

describe('local navigation cost guard', () => {
  const routeOptions = {
    routes: [
      { path: '/audit', meta: { title: '操作审计', roles: ['reviewer'], permissions: ['audit:view'] } },
      {
        path: '/admin',
        children: [
          { path: 'audit', meta: { title: '系统操作审计', role: 'admin' } },
          { path: 'platform', meta: { title: '平台配置中心', role: 'admin' } },
          { path: 'access', meta: { title: '用户与权限中心', role: 'admin', roles: ['admin'] } },
          { path: 'operations', meta: { title: '运行监控', role: 'admin' } },
          { path: 'users', meta: { title: '用户管理', role: 'admin', permissions: ['user:view'] } },
          { path: 'embedding', meta: { title: 'RAG 嵌入配置', role: 'admin', superAdmin: true } },
          { path: 'mcp-workers', meta: { title: 'MCP 与沙箱节点', role: 'admin', superAdmin: true } },
          { path: 'llm', meta: { title: '大模型配置', role: 'admin', superAdmin: true } },
        ],
      },
      { path: '/projects', meta: { title: '项目管理', permissions: ['project:view'] } },
      { path: '/code', meta: { title: '代码中心', permissions: ['code:view'] } },
      { path: '/reviews', meta: { title: '审查记录', permissions: ['review:view'] } },
    ],
  }

  function routerFor(_path: string) {
    return createRouter({ history: createMemoryHistory(), routes: routeOptions.routes.map(route => ({
      component: {}, ...route, children: route.children?.map(child => ({ component: {}, ...child })),
    })) })
  }
  it('resolves an explicit navigation request without requiring a model round', () => {
    const result = resolveLocalNavigationRequest(
      '请只执行页面导航：打开系统操作审计页面。不要查询、修改、删除或执行任何运维操作。',
      routerFor('/audit') as never,
      { ...guard(true), isAdmin: () => true },
    )

    expect(result).toEqual({
      kind: 'navigate',
      directive: {
        action: 'navigate',
        route: '/audit',
        label: '操作审计',
      },
    })
  })

  it.each(['不要发起审查', '不启动测试', '不用运行扫描', '不要创建圆桌讨论'])(
    '打开代码中心并限定“%s”时只导航', boundary => {
      expect(resolveLocalNavigationRequest(`打开代码中心，${boundary}。`, routerFor('/code'), guard(true)))
        .toEqual({ kind: 'navigate', directive: { action: 'navigate', route: '/code', label: '代码中心' } })
    },
  )

  it.each(['不要发起审查，直接启动测试', '不要创建圆桌讨论并删除项目', '不要运行扫描；读取文件'])(
    '业务否定分句之后的其他请求不能被纯导航吞掉：%s', boundary => {
      expect(resolveLocalNavigationRequest(`打开代码中心，${boundary}`, routerFor('/code'), guard(true)))
        .toBeNull()
    },
  )

  it('审查员打开系统操作审计时导航到 audit:view 页面', () => {
    const result = resolveLocalNavigationRequest(
      '打开系统操作审计页面',
      routerFor('/audit') as never,
      { ...guard(true), hasRole: (role: string) => role === 'reviewer' },
    )

    expect(result).toEqual({
      kind: 'navigate',
      directive: { action: 'navigate', route: '/audit', label: '操作审计' },
    })
  })

  it.each(['打开审计', '打开审计页面'])('审查员输入“%s”选择可访问的审计页，不误派管理端', content => {
    const result = resolveLocalNavigationRequest(
      content,
      routerFor('/audit') as never,
      {
        ...guard(true),
        hasRole: (role: string) => role === 'reviewer',
      },
    )

    expect(result).toEqual({
      kind: 'navigate',
      directive: { action: 'navigate', route: '/audit', label: '操作审计' },
    })
  })

  it('无审计权限的普通用户请求“审计”时拒绝，不回退到管理路径', () => {
    const result = resolveLocalNavigationRequest(
      '打开审计页面',
      routerFor('/audit') as never,
      { ...guard(true), hasRole: () => false, hasPermission: () => false },
    )

    expect(result).toEqual({ kind: 'forbidden' })
  })

  it('明确要求管理后台审计时仍选择管理路由并拒绝普通用户', () => {
    const result = resolveLocalNavigationRequest(
      '打开管理后台审计页面',
      routerFor('/admin/operations') as never,
      { ...guard(true), hasRole: (role: string) => role === 'reviewer' },
    )

    expect(result).toEqual({ kind: 'forbidden' })
  })

  it('管理员明确要求管理后台审计时进入审计分区，不能误开运行总览', () => {
    expect(resolveLocalNavigationRequest('打开管理后台审计页面', routerFor('/admin/audit'),
      { ...guard(true), isAdmin: () => true })).toEqual({
      kind: 'navigate', directive: { action: 'navigate', route: '/admin/audit', label: '系统操作审计' },
    })
  })

  it.each([true, false])('菜单原名“用户与权限”直接使用管理路由权限，管理员=%s', admin => {
    expect(resolveLocalNavigationRequest('打开用户与权限', routerFor('/admin/access'), {
      ...guard(true), isAdmin: () => admin,
    })).toEqual(admin ? {
      kind: 'navigate', directive: { action: 'navigate', route: '/admin/access', label: '用户与权限中心' },
    } : { kind: 'forbidden' })
  })

  describe.each(['管理后台的', '管理端的', '管理员的'])('中文管理限定词 %s', qualifier => {
    it.each([
      ['用户与权限', '/admin/access', '用户与权限中心'],
      ['平台配置', '/admin/platform', '平台配置中心'],
      ['审计', '/admin/audit', '系统操作审计'],
    ])('无权账号打开%s直接禁止，不降级同名用户入口', (target, _route, _label) => {
      const actor = { ...guard(true), hasRole: (role: string) => role === 'reviewer' }
      expect(resolveLocalNavigationRequest(`打开${qualifier}${target}`, routerFor('/audit'), actor))
        .toEqual({ kind: 'forbidden' })
    })

    it.each([
      ['用户与权限', '/admin/access', '用户与权限中心'],
      ['平台配置', '/admin/platform', '平台配置中心'],
      ['审计', '/admin/audit', '系统操作审计'],
    ])('具备管理权限打开%s准确选择管理路径', (target, route, label) => {
      expect(resolveLocalNavigationRequest(`打开${qualifier}${target}`, routerFor(route),
        { ...guard(true), isAdmin: () => true })).toEqual({
        kind: 'navigate', directive: { action: 'navigate', route, label },
      })
    })

    it.each([
      ['用户与权限', '读取用户列表'],
      ['平台配置', '修改默认模型'],
      ['审计', '删除审计日志'],
    ])('打开%s同时要求%s时不得当作纯导航吞掉写入命令', (target, operation) => {
      expect(resolveLocalNavigationRequest(`打开${qualifier}${target}并${operation}`, routerFor('/admin/platform'),
        { ...guard(true), isAdmin: () => true })).toBeNull()
    })
  })

  describe.each([
    { target: '管理后台的平台配置', route: '/admin/platform', label: '平台配置中心', admin: true, operation: '修改默认模型' },
    { target: '管理端的平台配置', route: '/admin/platform', label: '平台配置中心', admin: true, operation: '修改默认模型' },
    { target: '管理员的平台配置', route: '/admin/platform', label: '平台配置中心', admin: true, operation: '修改默认模型' },
    { target: '用户与权限', route: '/admin/access', label: '用户与权限中心', admin: true, operation: '读取用户列表' },
    { target: '平台配置', route: '/admin/platform', label: '平台配置中心', admin: true, operation: '修改默认模型' },
    { target: '审计', route: '/audit', label: '操作审计', admin: false, operation: '删除审计日志' },
    { target: '项目', route: '/projects', label: '项目管理', admin: false, operation: '删除项目' },
  ])('导航分句边界：$target', ({ target, route, label, admin, operation }) => {
    const actor = {
      ...guard(true),
      isAdmin: () => admin,
      hasRole: (role: string) => role === 'reviewer',
    }

    it('否定查询后肯定写入必须保留完整命令', () => {
      expect(resolveLocalNavigationRequest(`打开${target}，不要查询，直接${operation}`,
        routerFor(route), actor)).toBeNull()
    })

    it.each(['，', '\n'])('否定查询后无宾语的肯定删除也不能当成否定动作列表，分隔符=%j', separator => {
      expect(resolveLocalNavigationRequest(`打开${target}，不要查询${separator}删除`,
        routerFor(route), actor)).toBeNull()
    })

    it.each(['不要查询，不要修改', '不要查询、修改'])(
      '只有否定动作边界“%s”时仍本地导航', boundary => {
        expect(resolveLocalNavigationRequest(`打开${target}，${boundary}`, routerFor(route), actor)).toEqual({
          kind: 'navigate', directive: { action: 'navigate', route, label },
        })
      },
    )
  })

  it('否定查询后要求读取页面标题时不能只执行导航', () => {
    expect(resolveLocalNavigationRequest('打开管理后台的平台配置，不要查询，读取页面标题',
      routerFor('/admin/platform'), { ...guard(true), isAdmin: () => true })).toBeNull()
  })

  it.each([false, true])('没有管理限定词的同名审计入口保持用户路径，管理员=%s', isAdmin => {
    expect(resolveLocalNavigationRequest('打开审计', routerFor('/audit'), {
      ...guard(true), isAdmin: () => isAdmin, hasRole: (role: string) => role === 'reviewer',
    })).toEqual({
      kind: 'navigate', directive: { action: 'navigate', route: '/audit', label: '操作审计' },
    })
  })

  it('未加管理限定词的平台配置仍按管理入口权限拒绝普通用户', () => {
    expect(resolveLocalNavigationRequest('打开平台配置', routerFor('/admin/platform'), guard(true)))
      .toEqual({ kind: 'forbidden' })
  })

  it.each(['/admin/embedding', '/admin/mcp-workers', '/admin/llm'])(
    '普通管理员不能本地导航到最高管理员页面 %s',
    (route) => {
      const result = resolveLocalNavigationRequest(
        `打开${route === '/admin/embedding' ? 'RAG 嵌入配置' : route === '/admin/mcp-workers' ? 'MCP 与沙箱节点' : '大模型配置'}页面`,
        routerFor(route) as never,
        { ...guard(true), isAdmin: () => true, isSuperAdmin: () => false },
      )

      expect(result).toEqual({ kind: 'forbidden' })
    },
  )

  it('does not intercept a request that combines navigation with an operation', () => {
    const result = resolveLocalNavigationRequest(
      '打开系统操作审计页面并检查最近的高风险操作',
      routerFor('/admin/audit') as never,
      { ...guard(true), isAdmin: () => true },
    )

    expect(result).toBeNull()
  })

  it('returns a non-action result for an unauthorized target so no hidden link is rendered', () => {
    const result = resolveLocalNavigationRequest(
      '打开用户管理页面',
      routerFor('/admin/users') as never,
      guard(false),
    )

    expect(result).toEqual({ kind: 'forbidden' })
  })

  it('把侧边栏显示名“审查任务”解析为已有审查记录路由', () => {
    const result = resolveLocalNavigationRequest(
      '打开审查任务页面',
      routerFor('/reviews') as never,
      guard(true),
    )

    expect(result).toEqual({
      kind: 'navigate',
      directive: {
        action: 'navigate',
        route: '/reviews',
        label: '审查记录',
      },
    })
  })
})


describe('真实管理入口重定向权限', () => {
  const routes = [{ path: '/admin', meta: { role: 'admin' }, children: [
    { path: 'platform', component: {}, meta: { title: '平台配置中心', unifiedDomain: 'platform' as const } },
    { path: 'operations', component: {}, meta: { title: '运行与审计中心', unifiedDomain: 'operations' as const } },
    { path: 'beta-codes', redirect: { path: '/admin/platform', query: { section: 'beta-codes' } } },
    { path: 'legacy-string', redirect: '/admin/platform' },
    { path: 'legacy-query', redirect: '/admin/platform?section=beta-codes' },
    { path: 'legacy-hash', redirect: '/admin/platform#new' },
    ...['embedding', 'mcp-workers', 'llm'].map(section => ({
      path: section, redirect: { path: '/admin/platform', query: { section } },
      meta: { superAdmin: true },
    })),
  ] }]
  const router = createRouter({ history: createMemoryHistory(), routes })
  it.each(['embedding', 'mcp-workers', 'llm'])('普通管理员不能通过旧入口或 section 查询进入 %s', section => {
    const actor = { ...guard(true), isAdmin: () => true }
    expect(isNavigationPathAllowed(router, `/admin/${section}`, actor)).toBe(false)
    expect(isNavigationPathAllowed(router, `/admin/platform?section=${section}`, actor)).toBe(false)
    expect(isNavigationPathAllowed(router, '/admin/platform?section=report-templates', actor)).toBe(true)
    const superAdmin = { ...actor, isSuperAdmin: () => true }
    expect(isNavigationPathAllowed(router, `/admin/${section}`, superAdmin)).toBe(true)
    expect(isNavigationPathAllowed(router, `/admin/platform?section=${section}`, superAdmin)).toBe(true)
  })
  it('普通管理员不可通过小菱导航打开最高管理员的渗透证据核查', () => {
    const actor = { ...guard(true), isAdmin: () => true }
    expect(isNavigationPathAllowed(router, '/admin/operations?section=pentest-evidence', actor)).toBe(false)
    expect(isNavigationPathAllowed(router, '/admin/operations?section=pentest-evidence',
      { ...actor, isSuperAdmin: () => true })).toBe(true)
  })

  it.each([
    '/admin/platform/?section=llm', '/ADMIN/PLATFORM?section=llm',
    '/admin/operations/?section=pentest-evidence', '/ADMIN/OPERATIONS?section=pentest-evidence',
  ])('真实路由的大小写和尾斜杠不能绕过敏感分区 %s', async (route) => {
    const actor = { ...guard(true), isAdmin: () => true }
    const superAdmin = { ...actor, isSuperAdmin: () => true }
    expect(isNavigationPathAllowed(router, route, actor)).toBe(false)
    expect(isNavigationPathAllowed(router, route, superAdmin)).toBe(true)
    await router.push('/admin')
    await router.push(route)
    expect(hasReachedNavigationTarget(router, route, actor)).toBe(false)
    expect(hasReachedNavigationTarget(router, route, superAdmin)).toBe(true)
    expect(hasReachedNavigationTarget(router, route)).toBe(false)
  })

  it('敏感分区跳转后角色降级不得被误报为已到达', async () => {
    let superAdmin = true
    const actor = { ...guard(true), isAdmin: () => true, isSuperAdmin: () => superAdmin }
    await router.push('/admin/platform?section=llm')
    expect(hasReachedNavigationTarget(router, '/admin/platform?section=llm', actor)).toBe(true)
    superAdmin = false
    expect(hasReachedNavigationTarget(router, '/admin/platform?section=llm', actor)).toBe(false)
  })

  it('旧敏感入口由最高管理员进入并完成重定向后可确认', async () => {
    const actor = { ...guard(true), isAdmin: () => true, isSuperAdmin: () => true }
    await router.push('/admin/embedding')
    expect(hasReachedNavigationTarget(router, '/admin/embedding', actor)).toBe(true)
    expect(hasReachedNavigationTarget(router, '/admin/embedding', { ...actor, isSuperAdmin: () => false })).toBe(false)
  })

  it.each([
    ['/admin/beta-codes#anchor', '/admin/platform?section=beta-codes#anchor'],
    ['/admin/beta-codes?x=1#anchor', '/admin/platform?section=beta-codes#anchor'],
    ['/admin/legacy-string?section=beta-codes#anchor', '/admin/platform?section=beta-codes#anchor'],
    ['/admin/legacy-query?x=1#anchor', '/admin/platform?section=beta-codes'],
    ['/admin/legacy-hash?section=beta-codes#old', '/admin/platform#new'],
  ])('旧入口 %s 的到达确认遵循真实路由 query/hash 继承', async (source, expected) => {
    const actor = { ...guard(true), isAdmin: () => true }
    await router.push('/admin/platform')
    await router.push(source)
    expect(router.currentRoute.value.fullPath).toBe(expected)
    expect(hasReachedNavigationTarget(router, source, actor)).toBe(true)
  })

  it('继承的 section 在旧字符串入口仍受最高管理员权限限制', () => {
    const actor = { ...guard(true), isAdmin: () => true }
    expect(isNavigationPathAllowed(router, '/admin/legacy-string?section=llm#anchor', actor)).toBe(false)
    expect(isNavigationPathAllowed(router, '/admin/legacy-string?section=llm#anchor',
      { ...actor, isSuperAdmin: () => true })).toBe(true)
  })
})
