/**
 * 路由守卫模块
 * 提供全局路由鉴权逻辑:登录验证、角色权限检查、RBAC 权限点检查
 */

import type { Router, RouteLocationNormalized, RouteRecordRaw } from 'vue-router'
import { useUserStore } from '@/stores/user'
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
    /** 后台合并中心所属业务域,用于在一个容器内切换子功能 */
    unifiedDomain?: 'agents' | 'operations' | 'access' | 'platform'
  }
}

/**
 * 安装全局路由守卫
 * @param router - Vue Router 实例
 */
export function setupGuards(router: Router): void {
  router.beforeEach(async (to: RouteLocationNormalized, _from: RouteLocationNormalized) => {
    const user = useUserStore()

    if (to.meta.public) {
      if ((to.path === '/login' || to.path === '/register') && user.token) {
        try {
          if (!user.profile) {
            await user.fetchProfile()
          }
          return { path: getRoleHomePath(user.profile?.role), replace: true }
        } catch {
          user.clearSession()
        }
      }
      return true
    }

    if (!user.token) {
      return { path: '/login', query: { redirect: to.fullPath } }
    }

    if (!user.profile) {
      try {
        await user.fetchProfile()
      } catch {
        user.clearSession()
        return { path: '/login', query: { redirect: to.fullPath } }
      }
    }

    if (to.path === '/') {
      return { path: getRoleHomePath(user.profile?.role), replace: true }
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
