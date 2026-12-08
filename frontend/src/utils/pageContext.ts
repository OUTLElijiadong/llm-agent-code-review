export interface ButlerPrefsHint {
  reply_style?: 'concise' | 'detailed' | 'coach'
  review_focus?: 'security' | 'performance' | 'maintainability' | 'balanced'
  cursor_mode?: 'silent' | 'guided'
  custom_note?: string
}

interface PageContextHint {
  path: string
  section: string
  enterprise_id?: number
  butler_prefs?: ButlerPrefsHint
}

const RENDERED_PAGE_PATHS = new Set([
  '/agents', '/billing', '/enterprise', '/support', '/admin/governance', '/admin/operations', '/admin/access', '/admin/platform',
])

function sanitizeButlerPrefs(raw?: ButlerPrefsHint): ButlerPrefsHint | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const out: ButlerPrefsHint = {}
  if (raw.reply_style && ['concise', 'detailed', 'coach'].includes(raw.reply_style)) {
    out.reply_style = raw.reply_style
  }
  if (raw.review_focus && ['security', 'performance', 'maintainability', 'balanced'].includes(raw.review_focus)) {
    out.review_focus = raw.review_focus
  }
  if (raw.cursor_mode && ['silent', 'guided'].includes(raw.cursor_mode)) {
    out.cursor_mode = raw.cursor_mode
  }
  if (typeof raw.custom_note === 'string') {
    const clean = Array.from(raw.custom_note)
      .map(ch => (ch.charCodeAt(0) < 32 ? ' ' : ch))
      .join('')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 200)
    if (clean) out.custom_note = clean
  }
  return Object.keys(out).length ? out : undefined
}

/** Page location is an untrusted hint; the server maps it to registered pages. */
export function currentPageContext(
  path: string,
  routeSection: string,
  butlerPrefs?: ButlerPrefsHint,
): PageContextHint | undefined {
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
  const cleanPrefs = sanitizeButlerPrefs(butlerPrefs)
  const attach = (base: PageContextHint): PageContextHint => (
    cleanPrefs ? { ...base, butler_prefs: cleanPrefs } : base
  )
  if (path === '/agents') return attach({ path, section: ['directory', 'studio'].includes(section) ? section : '' })
  if (path !== '/billing') return attach({ path, section })
  if (section !== 'enterprise') return attach({ path, section: section === 'personal' ? section : '' })
  const id = rendered?.dataset.xiaolingEnterpriseId || ''
  const enterpriseId = Number(id)
  return /^[1-9]\d*$/.test(id) && Number.isSafeInteger(enterpriseId)
    ? attach({ path, section, enterprise_id: enterpriseId }) : attach({ path, section })
}
