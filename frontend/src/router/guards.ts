/**
 * 路由守卫模块
 * 提供全局路由鉴权逻辑:登录验证、角色权限检查、RBAC 权限点检查
 */

import type { Router, RouteLocationNormalized, RouteRecordRaw } from 'vue-router'
import { useUserStore } from '@/stores/user'
import { useWorkspaceStore } from '@/stores/workspace'
import { getRoleHomePath } from '@/utils/roleHome'

/**
 * 路由 meta 扩展字段,用于 RBAC 鉴权
 */
declare module 'vue-router' {
  interface RouteMeta {
    /** 页面标题 */
    title?: string
    /** 是否为公开页面(无需登录) */
    public?: boolean
    /** 历史角色字段(单值),与 profile.role 比对 */
    role?: string
    /** 需要的角色列表(满足任一即可,admin 自动放行) */
    roles?: string[]
    /** 需要的权限点列表(满足任一即可,admin 自动放行) */
    permissions?: string[]
    /** 是否仅允许唯一超级管理员 admin,此限制不可被普通管理员绕过 */
    superAdmin?: boolean
    /** 仅控制全站个人/企业页面模式，不替代后端资源授权 */
    workspace?: 'personal' | 'enterprise'
    /** 企业成员账号不得访问公开开发者论坛，即使切换到个人页面模式。 */
    personalAccountOnly?: boolean
    /** 后台合并中心所属业务域,用于在一个容器内切换子功能 */
    unifiedDomain?: 'agents' | 'operations' | 'access' | 'platform'
  }
}

/**
 * 安装全局路由守卫
 * @param router - Vue Router 实例
 */
export function setupGuards(router: Router): void {
  let latestNavigation = 0
  // Vue Router skips beforeEach for a duplicate target. Count the explicit
  // attempt too, so an older asynchronous guard cannot override that choice.
  const push = router.push.bind(router)
  const replace = router.replace.bind(router)
  router.push = (to) => { latestNavigation += 1; return push(to) }
  router.replace = (to) => { latestNavigation += 1; return replace(to) }
  router.beforeEach(async (to: RouteLocationNormalized, _from: RouteLocationNormalized) => {
    const navigation = ++latestNavigation
    const user = useUserStore()
    const workspace = useWorkspaceStore()

    if (to.meta.public) {
      if ((to.path === '/login' || to.path === '/register') && user.token) {
        try {
          if (!user.profile) {
            await user.fetchProfile({ silent: true })
          }
          workspace.syncIdentity(user.profile?.id, user.token)
          return { path: getRoleHomePath(user.profile?.role), replace: true }
        } catch {
          user.clearSession()
        }
      } else if (!user.token) {
        workspace.syncIdentity(null, null)
      }
      return true
    }

    if (!user.token) {
      workspace.syncIdentity(null, null)
      return { path: '/login', query: { redirect: to.fullPath } }
    }

    if (!user.profile) {
      try {
        await user.fetchProfile(to.path === '/' ? { silent: true } : undefined)
      } catch {
        user.clearSession()
        return { path: '/login', query: { redirect: to.fullPath } }
      }
    }

    workspace.syncIdentity(user.profile?.id, user.token)

    if (to.meta.personalAccountOnly) {
      const isEnterpriseMember = await workspace.refreshEnterpriseMembership(true)
      if (navigation !== latestNavigation) return false
      if (isEnterpriseMember !== false) return { path: '/enterprise', replace: true }
    }

    if (to.path === '/') {
      return { path: getRoleHomePath(user.profile?.role), replace: true }
    }

    // 空间标记只切换页面模式；企业 ID 和成员资格仍由企业 API 按当前用户重新验证。
    if (to.meta.workspace === 'enterprise') {
      workspace.activateEnterprise(workspace.activeEnterpriseId)
    } else if (to.meta.workspace === 'personal' && workspace.activeSpace === 'enterprise') {
      return { path: '/enterprise', replace: true }
    }

    // 唯一超级管理员限制必须先于 admin 的通用 RBAC 放行。
    if (to.meta.superAdmin && !user.isSuperAdmin()) {
      return { path: '/403' }
    }

    const isAdmin = user.isAdmin()

    // 管理账号与代码工作区隔离：管理员只访问管理面，不进入代码审查页面。
    const codeWorkspaces = [
      '/review', '/projects', '/code-files', '/rules', '/issues', '/reports',
      '/sandboxes', '/agents', '/agent-studio', '/agent-catalog', '/knowledge',
      '/evolution', '/security', '/forum', '/feedback', '/maintenance',
    ]
    if (isAdmin && codeWorkspaces.some((prefix) => to.path === prefix || to.path.startsWith(`${prefix}/`))) {
      return { path: getRoleHomePath(user.profile?.role), replace: true }
    }

    // 历史单角色字段检查(向后兼容)
    if (!isAdmin && to.meta.role && to.meta.role !== user.profile?.role) {
      return { path: '/403' }
    }

    // RBAC 角色列表检查:meta.roles 非空时,用户需拥有其中任一角色
    if (!isAdmin && to.meta.roles && to.meta.roles.length > 0) {
      const hasAnyRole = to.meta.roles.some((r) => user.hasRole(r))
      if (!hasAnyRole) {
        return { path: '/403' }
      }
    }

    // RBAC 权限点检查:meta.permissions 非空时,用户需拥有其中任一权限点
    if (!isAdmin && to.meta.permissions && to.meta.permissions.length > 0) {
      const hasAnyPerm = to.meta.permissions.some((p) => user.hasPermission(p))
      if (!hasAnyPerm) {
        return { path: '/403' }
      }
    }

    return true
  })

  router.afterEach((to: RouteLocationNormalized) => {
    const title = to.meta.title as string | undefined
    if (title) {
      document.title = `${title} - 棱镜 Prism`
    } else {
      document.title = '棱镜 Prism'
    }
  })
}

/**
 * 重新导出路由记录原始类型,便于其他模块引用
 */
export type { RouteRecordRaw }
