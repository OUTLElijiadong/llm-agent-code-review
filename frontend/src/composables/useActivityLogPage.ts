import { nextTick, ref, shallowRef } from 'vue'
import { useAgentChatScope } from '@/composables/useAgentChatScope'
import { useUserStore } from '@/stores/user'
import type { Page } from '@/types/common'
import { getToken } from '@/utils/token'

type PageQuery = { page: number; page_size: number }

export function useActivityLogPage<Row, Filter extends object>(
  getFilters: () => Filter,
  readPage: (params: Filter & PageQuery, token: string | null) => Promise<Page<Row>>,
  fallbackMessage: string,
) {
  const userStore = useUserStore()
  const scope = useAgentChatScope(() => userStore.profile?.id, () => userStore.token, () => '')
  const rows = shallowRef<Row[]>([])
  const total = ref(0)
  const page = ref(1)
  const pageSize = ref(20)
  const loading = ref(false)
  const loadError = ref('')
  let requestVersion = 0
  let shownQuery = ''

  async function load(): Promise<void> {
    const token = getToken()
    if (!token || token !== userStore.token || !userStore.profile) return

    const params = { ...getFilters(), page: page.value, page_size: pageSize.value }
    const query = JSON.stringify(params)
    const accountIsCurrent = scope.captureAccount()
    const version = ++requestVersion
    const isCurrent = () => version === requestVersion && accountIsCurrent()
    if (shownQuery !== query && rows.value.length) rows.value = []
    loading.value = true
    loadError.value = ''

    try {
      const data = await readPage(params, token)
      if (!isCurrent()) return
      const lastPage = Math.max(1, Math.ceil(data.total / params.page_size))
      total.value = data.total
      if (params.page > lastPage && !data.items.length) {
        page.value = lastPage
        if (data.total > 0) {
          await load()
          return
        }
      }
      shownQuery = query
      rows.value = data.items
    } catch (error) {
      if (!isCurrent()) return
      rows.value = []
      shownQuery = ''
      const failure = error as { code?: number; response?: { status?: number }; message?: string } | null
      const code = Number(failure?.code)
      if (failure?.response?.status === 403 || code === 403 || (code >= 40300 && code < 40400)) {
        page.value = 1
        total.value = 0
      }
      loadError.value = (typeof failure?.message === 'string' && failure.message.trim()) || fallbackMessage
    } finally {
      if (isCurrent()) loading.value = false
    }
  }

  function changePage(value: number): void {
    if (page.value === value) return
    page.value = value
    void load()
  }

  function changePageSize(value: number): void {
    if (pageSize.value === value) return
    pageSize.value = value
    page.value = Math.min(page.value, Math.max(1, Math.ceil(total.value / value)))
    void load()
  }

  function loadForCurrentAccount(): void {
    const isCurrent = scope.captureAccount()
    void nextTick(() => { if (isCurrent()) void load() })
  }

  function reset(): void {
    requestVersion += 1
    shownQuery = ''
    rows.value = []
    total.value = 0
    page.value = 1
    pageSize.value = 20
    loading.value = false
    loadError.value = ''
  }

  return { rows, total, page, pageSize, loading, loadError, load, reset, changePage, changePageSize, loadForCurrentAccount }
}
