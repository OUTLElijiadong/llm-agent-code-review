import { ADMIN_NAVIGATION_GROUPS } from './adminNavigation'

/**
 * 管理路由与管理侧栏中的产品页共用同一个壳层。路由守卫仍负责授权。
 */
const ADMIN_SHELL_ROUTE_ROOTS = [
  '/admin',
  ...ADMIN_NAVIGATION_GROUPS.flatMap((group) => group.paths)
    .filter((path) => !path.startsWith('/admin/')),
  '/profile',
] as const

export function isAdminSharedRoute(path: string): boolean {
  const normalized = path.replace(/\/+$/, '').toLowerCase() || '/'
  return ADMIN_SHELL_ROUTE_ROOTS.some((root) => (
    normalized === root || normalized.startsWith(`${root}/`)
  ))
}
