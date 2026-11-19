interface PageContextHint {
  path: string
  section: string
  enterprise_id?: number
}

const RENDERED_PAGE_PATHS = new Set([
  '/agents', '/billing', '/enterprise', '/support', '/admin/governance', '/admin/operations', '/admin/access', '/admin/platform',
])

/** Page location is an untrusted hint; the server maps it to registered pages. */
export function currentPageContext(path: string, routeSection: string): PageContextHint | undefined {
  if (path.length > 300 || !/^\/(?!\/)[a-zA-Z0-9/_-]*$/.test(path) || path.includes('..')) return undefined
  if (path === '/billing/' || path === '/agents/') path = path.slice(0, -1)
  let section = routeSection
  let rendered: HTMLElement | undefined
  if (RENDERED_PAGE_PATHS.has(path)) {
    // Outgoing views can remain mounted through a route transition.
    const pages = typeof document === 'undefined' ? [] : Array.from(
      document.querySelectorAll<HTMLElement>('[data-xiaoling-page]'),
    ).filter(element => element.dataset.xiaolingPage === path)
    rendered = pages.length === 1 ? pages[0] : undefined
    section = rendered?.dataset.xiaolingSection || ''
  }
  if (section.length > 80 || !/^[a-zA-Z0-9_-]*$/.test(section)) section = ''
  if (path === '/agents') return { path, section: ['directory', 'studio'].includes(section) ? section : '' }
  if (path !== '/billing') return { path, section }
  if (section !== 'enterprise') return { path, section: section === 'personal' ? section : '' }
  const id = rendered?.dataset.xiaolingEnterpriseId || ''
  const enterpriseId = Number(id)
  return /^[1-9]\d*$/.test(id) && Number.isSafeInteger(enterpriseId)
    ? { path, section, enterprise_id: enterpriseId } : { path, section }
}
