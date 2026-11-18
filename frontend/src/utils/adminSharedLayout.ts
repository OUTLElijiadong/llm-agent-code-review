import { ADMIN_NAVIGATION_GROUPS } from './adminNavigation'

/**
 * 管理员侧栏内的产品工作区入口继续使用同一管理壳层，避免点击导航后整套
 * 品牌、侧栏和小菱入口突然切换；普通账号仍由 AppLayout 渲染。
 */
const ADMIN_SHELL_ROUTE_ROOTS = [
  ...ADMIN_NAVIGATION_GROUPS.flatMap((group) => group.paths)
    .filter((path) => !path.startsWith('/admin/')),
  '/profile',
] as const

export function isAdminSharedRoute(path: string): boolean {
  const normalized = path.replace(/\/+$/, '') || '/'
  return ADMIN_SHELL_ROUTE_ROOTS.some((root) => (
    normalized === root || normalized.startsWith(`${root}/`)
  ))
}
