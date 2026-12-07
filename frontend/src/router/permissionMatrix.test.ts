import { createPinia, setActivePinia } from 'pinia'
import type { RouteLocationNormalized, Router } from 'vue-router'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { useUserStore } from '@/stores/user'
import { useWorkspaceStore } from '@/stores/workspace'
import { setupGuards } from './guards'
import router from './index'

const membershipService = vi.hoisted(() => ({
  hasEnterpriseMembership: vi.fn<(token: string) => Promise<boolean | null>>(async () => false),
}))

vi.mock('@/services/enterpriseMembership', () => membershipService)

const records = router.getRoutes().filter((record) => record.name && !record.meta.public)
const allMemberPermissions = records.flatMap((record) => record.meta.permissions || [])
type Guard = (to: RouteLocationNormalized, from: RouteLocationNormalized) => Promise<unknown>

function installedGuard(): Guard {
  let before!: Guard
  setupGuards({
    push: vi.fn(), replace: vi.fn(),
    beforeEach: (guard: Guard) => { before = guard }, afterEach: () => undefined,
  } as unknown as Router)
  return before
}

function resolve(path: string): RouteLocationNormalized {
  return router.resolve(path.replace(/:[A-Za-z]+/g, '1')) as unknown as RouteLocationNormalized
}

beforeEach(() => {
  localStorage.clear()
  sessionStorage.clear()
  setActivePinia(createPinia())
  membershipService.hasEnterpriseMembership.mockReset().mockResolvedValue(false)
})

describe('全部已注册私有页面的真实路由守卫与用户 store 矩阵', () => {
  it.each(records)('未登录访问 $path 保留原地址并跳转登录', async (record) => {
    const target = resolve(record.path)
    expect(await installedGuard()(target, resolve('/login'))).toEqual({
      path: '/login', query: { redirect: target.fullPath },
    })
  })

  it.each(records)('无权限账号访问 $path 按页面真实契约拒绝或开放', async (record) => {
    const user = useUserStore()
    user.token = 'isolated-frontend-fixture'
    user.profile = { id: 104, username: 'no_permission', role: 'user', status: 1 }
    user.roles = ['user']
    const target = resolve(record.path)
    const restricted = target.meta.superAdmin || target.meta.role || target.meta.roles?.some((role) => role !== 'user')
      || (target.meta.permissions?.length || 0) > 0
    expect(await installedGuard()(target, resolve('/dashboard'))).toEqual(restricted ? { path: '/403' } : true)
  })

  it.each(records)('普通成员访问 $path：成员业务正向放行、管理页面拒绝', async (record) => {
    const user = useUserStore()
    user.token = 'isolated-frontend-fixture'
    user.profile = { id: 102, username: 'member_a', role: 'user', status: 1 }
    user.roles = ['user']
    user.permissions = new Set(allMemberPermissions)
    const target = resolve(record.path)
    // 工坊等仅审查者页面对普通成员同样是拒绝面(meta.roles 不含 user)
    const denied = target.path.startsWith('/admin/') || target.meta.superAdmin
      || Boolean(target.meta.roles?.length && !target.meta.roles.includes('user'))
    expect(await installedGuard()(target, resolve('/dashboard'))).toEqual(denied ? { path: '/403' } : true)
  })

const adminHome = { path: '/admin/operations?section=overview', replace: true }
const codeWorkspaces = [
  '/review', '/projects', '/code-files', '/rules', '/issues', '/reports',
  '/sandboxes', '/agents', '/agent-studio', '/agent-catalog', '/knowledge',
  '/evolution', '/security', '/forum', '/feedback', '/maintenance',
]
const isCodeWorkspace = (path: string) => codeWorkspaces.some((prefix) => path === prefix || path.startsWith(`${prefix}/`))

  it.each(records)('普通管理员访问 $path 仍受超级管理员限制且与代码工作区隔离', async (record) => {
    const user = useUserStore()
    user.token = 'isolated-frontend-fixture'
    user.profile = { id: 105, username: 'manager', role: 'admin', status: 1 }
    user.roles = ['admin']
    const target = resolve(record.path)
    const expected = target.meta.superAdmin ? { path: '/403' } : (isCodeWorkspace(target.path) ? adminHome : true)
    expect(await installedGuard()(target, resolve('/admin/overview'))).toEqual(expected)
  })

  it.each(records)('超级管理员访问 $path 管理面放行、代码工作区回总览', async (record) => {
    const user = useUserStore()
    user.token = 'isolated-frontend-fixture'
    user.profile = { id: 106, username: 'admin', role: 'super_admin', status: 1 }
    user.roles = ['super_admin']
    const target = resolve(record.path)
    expect(await installedGuard()(target, resolve('/admin/overview'))).toEqual(isCodeWorkspace(target.path) ? adminHome : true)
  })
})

describe('审查员与审计员合并后的操作审计权限', () => {
  it('拥有 audit:view 的审查员可进入，缺少该权限时拒绝', async () => {
    const user = useUserStore()
    user.token = 'isolated-reviewer-fixture'
    user.profile = { id: 107, username: 'reviewer', role: 'reviewer', status: 1 }
    user.roles = ['reviewer']
    user.permissions = new Set(['audit:view'])
    const target = resolve('/audit')

    expect(await installedGuard()(target, resolve('/dashboard'))).toBe(true)

    user.permissions = new Set(['review:view'])
    expect(await installedGuard()(target, resolve('/dashboard'))).toEqual({ path: '/403' })
  })
})

describe('个人与企业工作空间路由边界', () => {
  it('企业空间下拒绝直达个人论坛、知识和用量，并回到企业入口', async () => {
    const user = useUserStore()
    user.token = 'enterprise-session'
    user.profile = { id: 130, username: 'enterprise_member', role: 'user', status: 1 }
    const workspace = useWorkspaceStore()
    workspace.syncIdentity(130, user.token)
    workspace.activateEnterprise(77)

    for (const path of ['/forum', '/forum/new', '/forum/7', '/knowledge', '/usage']) {
      expect(await installedGuard()(resolve(path), resolve('/dashboard')), path)
        .toEqual({ path: '/enterprise', replace: true })
    }
  })

  it('直接进入企业空间会切换全站上下文；切回个人后论坛路由恢复', async () => {
    const user = useUserStore()
    user.token = 'enterprise-session'
    user.profile = { id: 131, username: 'dual_space_member', role: 'user', status: 1 }
    const workspace = useWorkspaceStore()
    workspace.syncIdentity(131, user.token)

    expect(await installedGuard()(resolve('/enterprise'), resolve('/dashboard'))).toBe(true)
    expect(workspace.activeSpace).toBe('enterprise')
    expect(await installedGuard()(resolve('/forum'), resolve('/enterprise')))
      .toEqual({ path: '/enterprise', replace: true })

    workspace.activatePersonal()
    expect(await installedGuard()(resolve('/forum'), resolve('/dashboard'))).toBe(true)
  })

  it('企业成员账号在个人页面模式下仍不能进入公开论坛', async () => {
    membershipService.hasEnterpriseMembership.mockResolvedValue(true)
    const user = useUserStore()
    user.token = 'enterprise-session'
    user.profile = { id: 132, username: 'enterprise_member', role: 'user', status: 1 }
    const workspace = useWorkspaceStore()
    workspace.syncIdentity(132, user.token)
    workspace.activatePersonal()

    expect(await installedGuard()(resolve('/forum'), resolve('/dashboard')))
      .toEqual({ path: '/enterprise', replace: true })
    expect(workspace.hasEnterpriseMembership).toBe(true)
  })
})
