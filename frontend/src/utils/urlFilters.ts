export function readUrlQuery(
  router?: { currentRoute?: { value?: { query?: Record<string, unknown> } } } | null,
): URLSearchParams {
  if (typeof process !== 'undefined' && process.env?.VITEST && !router?.currentRoute?.value?.query) {
    return new URLSearchParams()
  }
  const routeQuery = router?.currentRoute?.value?.query
  if (routeQuery && typeof routeQuery === 'object') {
    const params = new URLSearchParams()
    for (const [k, v] of Object.entries(routeQuery)) {
      if (v !== undefined && v !== null && v !== '') params.set(k, String(v))
    }
    return params
  }
  if (typeof window === 'undefined') return new URLSearchParams()
  return new URLSearchParams(window.location.search)
}

export function syncUrlQuery(
  values: Record<string, string | number | boolean | null | undefined>,
  router?: { replace?: unknown; currentRoute?: { value?: { query?: Record<string, unknown> } } } | null,
): void {
  if (typeof window === 'undefined') return
  if (typeof router?.replace !== 'function' || !router.currentRoute?.value) return
  const params = new URLSearchParams()
  const record: Record<string, string> = {}
  for (const [key, val] of Object.entries(values)) {
    if (val === undefined || val === null || val === '' || val === false) continue
    const str = String(val)
    params.set(key, str)
    record[key] = str
  }
  const nextSearch = params.toString()
  const currentQuery = router.currentRoute.value.query || {}
  const currentParams = new URLSearchParams()
  for (const [k, v] of Object.entries(currentQuery)) {
    if (v !== undefined && v !== null && v !== '') currentParams.set(k, String(v))
  }
  if (nextSearch === currentParams.toString()) return
  try {
    void (router.replace as (to: unknown) => Promise<unknown>)({ query: record }).catch(() => {})
  } catch {
    /* ignore router errors */
  }
}
