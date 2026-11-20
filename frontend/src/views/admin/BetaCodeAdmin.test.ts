import { flushPromises, mount } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { nextTick } from 'vue'
import { setToken } from '@/utils/token'
import type { InternalAxiosRequestConfig } from 'axios'

const h = vi.hoisted(() => ({
  list: vi.fn(), generate: vi.fn(), revoke: vi.fn(), remove: vi.fn(),
  confirm: vi.fn(), error: vi.fn(), success: vi.fn(),
  user: { profile: { id: 1, username: 'admin', role: 'admin', status: 1 }, roles: ['admin'], token: 'test-token-a' },
}))
vi.mock('@/api/betaCode', () => ({ listBetaCodes: h.list, generateBetaCodes: h.generate, revokeBetaCode: h.revoke, deleteBetaCode: h.remove }))
vi.mock('@/stores/user', async () => {
  const { reactive } = await import('vue')
  const user = reactive(Object.assign(h.user, {
    isAdmin: (): boolean => [user.profile.role, ...user.roles].some(role => role === 'admin' || role === 'super_admin'),
  }))
  return { useUserStore: () => user }
})
vi.mock('@/composables/useAgentPageRefresh', () => ({ useAgentPageRefresh: () => undefined }))
vi.mock('element-plus', () => ({ ElMessage: { error: h.error, success: h.success }, ElMessageBox: { confirm: h.confirm } }))
import BetaCodeAdmin from './BetaCodeAdmin.vue'

const row = { id: 5, display_prefix: 'SAMPLE-*****', status: 'active', expires_at: '2026-11-30T00:00:00Z', create_time: '2026-11-01T00:00:00Z' }
function deferred<T>() {
  let resolve!: (v: T) => void
  let reject!: (e: Error) => void
  const promise = new Promise<T>((a, b) => { resolve = a; reject = b })
  return { promise, resolve, reject }
}
function render() {
  return mount(BetaCodeAdmin, { global: { directives: { loading: () => undefined }, stubs: {
    PrismOptionsDialog: { name: 'PrismOptionsDialog', props: ['modelValue', 'busy', 'title'], emits: ['update:modelValue'], template: '<div v-if="modelValue" :data-testid="title === \'筛选内测码\' ? \'filter-dialog\' : \'generator-dialog\'"><slot/><slot name="footer"/></div>' },
    'el-dialog': { props: ['modelValue'], template: '<div v-if="modelValue" data-testid="codes-dialog"><slot/><slot name="footer"/></div>' },
    'el-button': { inheritAttrs: false, emits: ['click'], template: '<button v-bind="$attrs" @click="$emit(\'click\')"><slot/></button>' },
    'el-form': { template: '<div><slot/></div>' }, 'el-form-item': { template: '<div><slot/></div>' },
    'el-input-number': true, 'el-input': true, 'el-pagination': true,
    'el-tag': { template: '<span><slot/></span>' }, 'el-alert': true,
    EmptyState: { props: ['description'], template: '<div data-testid="beta-empty">{{ description }}</div>' },
  } } })
}
function state<T extends Record<string, unknown>>(w: ReturnType<typeof render>): T {
  return (w.vm as unknown as { $: { setupState: T } }).$.setupState
}
beforeEach(() => {
  vi.resetAllMocks()
  h.user.profile = { id: 1, username: 'admin', role: 'admin', status: 1 }
  h.user.roles = ['admin']
  h.user.token = 'test-token-a'
  setToken('test-token-a')
  h.list.mockResolvedValue({ items: [row], total: 1 })
  h.confirm.mockResolvedValue(undefined)
})
describe('内测码操作', () => {
  it('生成参数默认收起，打开和取消不发送生成请求', async () => {
    const w = render(); await flushPromises()
    expect(w.find('[data-testid="generator-dialog"]').exists()).toBe(false)
    await w.get('[data-testid="open-beta-generator"]').trigger('click')
    expect(w.find('[data-testid="generator-dialog"]').exists()).toBe(true)
    await w.get('[data-testid="cancel-beta-generator"]').trigger('click')
    expect(w.find('[data-testid="generator-dialog"]').exists()).toBe(false)
    expect(h.generate).not.toHaveBeenCalled()
    w.unmount()
  })
  it('生成中不重复提交，成功即保留一次性结果，即使列表刷新失败', async () => {
    const pending = deferred<{ codes: string[] }>()
    h.generate.mockReturnValue(pending.promise)
    h.list.mockResolvedValueOnce({ items: [row], total: 1 }).mockRejectedValueOnce(new Error('列表暂不可用'))
    const w = render(); await flushPromises()
    const vm = state<{ handleGenerate: () => Promise<void>; generating: boolean; generateDialogVisible: boolean; codesDialogVisible: boolean; generatedCodes: string[] }>(w)
    await w.get('[data-testid="open-beta-generator"]').trigger('click')
    const first = vm.handleGenerate(); const duplicate = vm.handleGenerate()
    expect(h.generate).toHaveBeenCalledTimes(1)
    expect(vm.generating).toBe(true)
    await nextTick()
    expect(w.getComponent({ name: 'PrismOptionsDialog' }).props('busy')).toBe(true)
    pending.resolve({ codes: ['SYNTHETIC-CODE-1'] })
    await Promise.all([first, duplicate, flushPromises()])
    expect(vm.generateDialogVisible).toBe(false)
    expect(vm.codesDialogVisible).toBe(true)
    expect(vm.generatedCodes).toEqual(['SYNTHETIC-CODE-1'])
    expect(w.get('[data-testid="codes-dialog"]').text()).toContain('SYNTHETIC-CODE-1')
    expect(w.get('[data-testid="beta-code-list-error"]').text()).toContain('列表暂不可用')
    expect(h.error).not.toHaveBeenCalled()
    w.unmount()
  })
  it('生成失败保留参数弹窗并提示，不展示成功结果', async () => {
    h.generate.mockRejectedValueOnce(new Error('生成失败'))
    const w = render(); await flushPromises()
    await w.get('[data-testid="open-beta-generator"]').trigger('click')
    const vm = state<{ handleGenerate: () => Promise<void>; generateDialogVisible: boolean; codesDialogVisible: boolean; generateError: string }>(w)
    await vm.handleGenerate(); await flushPromises()
    expect(vm.generateDialogVisible).toBe(true)
    expect(vm.codesDialogVisible).toBe(false)
    expect(vm.generateError).not.toBe('')
    w.unmount()
  })
  it('普通管理员无删除入口及本地删除动作，真正超管可见', async () => {
    const w = render(); await flushPromises()
    expect(w.find('[data-testid="delete-beta-code"]').exists()).toBe(false)
    const vm = state<{ handleDelete: (r: typeof row) => Promise<void> }>(w)
    await vm.handleDelete(row)
    expect(h.confirm).not.toHaveBeenCalled(); expect(h.remove).not.toHaveBeenCalled()
    w.unmount()
    h.user.profile = { id: 1, username: 'admin', role: 'super_admin', status: 1 }
    h.user.roles = ['super_admin']
    const superView = render(); await flushPromises()
    expect(superView.find('[data-testid="delete-beta-code"]').exists()).toBe(true)
    superView.unmount()
  })
  it('权限在删除确认期间撤销时不发送删除请求', async () => {
    h.user.profile = { id: 1, username: 'admin', role: 'super_admin', status: 1 }
    h.user.roles = ['super_admin']
    const confirmation = deferred<void>()
    h.confirm.mockReturnValueOnce(confirmation.promise)
    const w = render(); await flushPromises()
    const vm = state<{ handleDelete: (r: typeof row) => Promise<void>; userStore: { roles: string[] } }>(w)
    const request = vm.handleDelete(row)
    vm.userStore.roles = []
    confirmation.resolve(); await request
    expect(h.remove).not.toHaveBeenCalled()
    w.unmount()
  })
  it('旧结果弹窗的迟到关闭事件不清除新生成的回执', async () => {
    const w = render(); await flushPromises()
    const vm = state<{ codesDialogVisible: boolean; generatedCodes: string[]; clearClosedCodes: () => void }>(w)
    vm.generatedCodes = ['NEW-SYNTHETIC-CODE']; vm.codesDialogVisible = true
    vm.clearClosedCodes()
    expect(vm.generatedCodes).toEqual(['NEW-SYNTHETIC-CODE'])
    vm.codesDialogVisible = false; vm.clearClosedCodes()
    expect(vm.generatedCodes).toEqual([])
    w.unmount()
  })
  it('账号令牌切换后旧生成请求的明文不得展示给新会话', async () => {
    const pending = deferred<{ codes: string[] }>()
    h.generate.mockReturnValueOnce(pending.promise)
    const w = render(); await flushPromises()
    await w.get('[data-testid="open-beta-generator"]').trigger('click')
    const vm = state<{ handleGenerate: () => Promise<void>; userStore: { token: string }; codesDialogVisible: boolean; generatedCodes: string[]; generateDialogVisible: boolean }>(w)
    const old = vm.handleGenerate()
    vm.userStore.token = 'test-token-b'
    pending.resolve({ codes: ['OLD-SESSION-SYNTHETIC'] }); await old; await flushPromises()
    expect(vm.codesDialogVisible).toBe(false)
    expect(vm.generatedCodes).toEqual([])
    expect(vm.generateDialogVisible).toBe(false)
    w.unmount()
  })
  it('账号令牌切换后旧列表请求不能回写新会话', async () => {
    const pending = deferred<{ items: typeof row[]; total: number }>()
    h.list.mockReturnValueOnce(pending.promise).mockResolvedValue({ items: [], total: 0 })
    const w = render()
    const vm = state<{ userStore: { token: string }; rows: typeof row[] }>(w)
    vm.userStore.token = 'test-token-b'; await flushPromises()
    pending.resolve({ items: [row], total: 1 }); await flushPromises()
    expect(vm.rows).toEqual([])
    w.unmount()
  })
  it('列表和生成请求显式携带当前会话快照', async () => {
    h.generate.mockResolvedValueOnce({ codes: ['SYNTHETIC'] })
    const w = render(); await flushPromises()
    expect(h.list).toHaveBeenCalledWith(expect.any(Object), 'test-token-a')
    await w.get('[data-testid="open-beta-generator"]').trigger('click')
    const vm = state<{ handleGenerate: () => Promise<void> }>(w)
    await vm.handleGenerate()
    expect(h.generate).toHaveBeenCalledWith(expect.any(Object), 'test-token-a')
    w.unmount()
  })
  it('撤销与删除使用发起会话的令牌快照', async () => {
    h.user.profile = { id: 1, username: 'admin', role: 'super_admin', status: 1 }
    h.user.roles = ['super_admin']
    h.revoke.mockResolvedValue(row); h.remove.mockResolvedValue({ id: 5, status: 'deleted' })
    const w = render(); await flushPromises()
    const vm = state<{ handleRevoke: (r: typeof row) => Promise<void>; handleDelete: (r: typeof row) => Promise<void> }>(w)
    await vm.handleRevoke(row); await vm.handleDelete(row)
    expect(h.revoke).toHaveBeenCalledWith(5, 'test-token-a')
    expect(h.remove).toHaveBeenCalledWith(5, 'test-token-a')
    w.unmount()
  })
  it.each(['revoke', 'delete'] as const)('确认期间实际令牌变化时 %s 不发送请求', async (action) => {
    h.user.profile = { id: 1, username: 'admin', role: 'super_admin', status: 1 }
    h.user.roles = ['super_admin']
    const confirmation = deferred<void>()
    h.confirm.mockReturnValueOnce(confirmation.promise)
    const w = render(); await flushPromises()
    const vm = state<{ handleRevoke: (r: typeof row) => Promise<void>; handleDelete: (r: typeof row) => Promise<void> }>(w)
    const request = action === 'revoke' ? vm.handleRevoke(row) : vm.handleDelete(row)
    setToken('test-token-b')
    confirmation.resolve(); await request
    expect(h.revoke).not.toHaveBeenCalled()
    expect(h.remove).not.toHaveBeenCalled()
    w.unmount()
  })
  it('同账号重新登录时 store 先更新、存储后更新仍刷新新会话列表', async () => {
    const w = render(); await flushPromises()
    const vm = state<{ userStore: { token: string } }>(w)
    vm.userStore.token = 'test-token-b'
    setToken('test-token-b')
    await flushPromises()
    expect(h.list).toHaveBeenCalledTimes(2)
    expect(h.list).toHaveBeenLastCalledWith(expect.any(Object), 'test-token-b')
    w.unmount()
  })
  it('真实存储令牌先变但 store 未同步时不接受旧回执', async () => {
    const pending = deferred<{ codes: string[] }>()
    h.generate.mockReturnValueOnce(pending.promise)
    const w = render(); await flushPromises()
    await w.get('[data-testid="open-beta-generator"]').trigger('click')
    const vm = state<{ handleGenerate: () => Promise<void>; codesDialogVisible: boolean; generatedCodes: string[] }>(w)
    const old = vm.handleGenerate()
    setToken('test-token-b')
    pending.resolve({ codes: ['OLD-SESSION-SYNTHETIC'] }); await old; await flushPromises()
    expect(vm.codesDialogVisible).toBe(false)
    expect(vm.generatedCodes).toEqual([])
    w.unmount()
  })
  it('四个 Beta API 实际经过拦截器时，发送前令牌变化则全部取消', async () => {
    const api = await vi.importActual<typeof import('@/api/betaCode')>('@/api/betaCode')
    const { default: http } = await vi.importActual<typeof import('@/api/http')>('@/api/http')
    const original = http.defaults.adapter
    const adapter = vi.fn(async (config: InternalAxiosRequestConfig) => ({ config, data: { code: 0, message: 'ok', data: {} }, status: 200, statusText: 'OK', headers: {} }))
    http.defaults.adapter = adapter
    try {
      const operations = [
        () => api.listBetaCodes({ page: 1, page_size: 20, status: '' }, 'test-token-a'),
        () => api.generateBetaCodes({ count: 1, expiry_days: 7 }, 'test-token-a'),
        () => api.revokeBetaCode(5, 'test-token-a'),
        () => api.deleteBetaCode(5, 'test-token-a'),
      ]
      for (const operation of operations) {
        setToken('test-token-a')
        await operation()
        expect(adapter.mock.lastCall?.[0].authTokenSnapshot).toBe('test-token-a')
      }
      expect(adapter).toHaveBeenCalledTimes(4)
      adapter.mockClear()
      for (const operation of operations) {
        setToken('test-token-a')
        const request = operation()
        setToken('test-token-b')
        await expect(request).rejects.toMatchObject({ code: 'ERR_CANCELED' })
      }
      expect(adapter).not.toHaveBeenCalled()
    } finally { http.defaults.adapter = original }
  })
  it.each([
    { profile: { id: 1, username: 'other', role: 'super_admin', status: 1 }, roles: ['super_admin'] },
    { profile: { id: 1, username: 'admin', role: 'admin', status: 1 }, roles: ['super_admin'] },
    { profile: { id: 1, username: 'admin', role: 'super_admin', status: 0 }, roles: ['super_admin'] },
    { profile: { id: 1, username: 'admin', role: 'super_admin', status: 1 }, roles: [] },
  ])('超管身份数据不完整时不暴露删除入口', async ({ profile, roles }) => {
    h.user.profile = profile; h.user.roles = roles
    const w = render(); await flushPromises()
    expect(w.find('[data-testid="delete-beta-code"]').exists()).toBe(false)
    w.unmount()
  })
})

describe('内测码列表读取', () => {
  it('读取中和读取失败分别显示状态，重试空结果才显示暂无内测码', async () => {
    const initial = deferred<{ items: typeof row[]; total: number }>()
    h.list.mockReturnValueOnce(initial.promise).mockResolvedValueOnce({ items: [], total: 0 })
    const w = render()
    await nextTick()
    expect(w.find('[role="status"]').exists()).toBe(true)
    expect(w.find('[data-testid="beta-empty"]').exists()).toBe(false)
    initial.reject(new Error('本次读取失败'))
    await flushPromises()
    expect(w.get('[data-testid="beta-code-list-error"]').text()).toContain('本次读取失败')
    expect(w.find('[data-testid="beta-empty"]').exists()).toBe(false)

    await w.get('[data-testid="beta-code-list-error"] button').trigger('click')
    await flushPromises()
    expect(w.get('[data-testid="beta-empty"]').text()).toBe('暂无内测码')
    expect(w.find('[data-testid="beta-code-list-error"]').exists()).toBe(false)
    expect(h.list).toHaveBeenCalledTimes(2)
    w.unmount()
  })

  it('翻页失败按原页重试，403 清除旧结果与打开的生成浮层', async () => {
    h.list
      .mockResolvedValueOnce({ items: [row], total: 45 })
      .mockRejectedValueOnce(new Error('第 2 页暂不可用'))
      .mockResolvedValueOnce({ items: [row], total: 45 })
      .mockRejectedValueOnce({ response: { status: 403 }, message: '权限不足' })
    const w = render()
    await flushPromises()
    const vm = state<{ changePage: (page: number) => void; page: number; loadCodes: () => Promise<void> }>(w)
    vm.changePage(2)
    await flushPromises()
    expect(vm.page).toBe(2)
    expect(w.find('.code-card').exists()).toBe(false)
    await w.get('[data-testid="beta-code-list-error"] button').trigger('click')
    await flushPromises()
    expect(h.list).toHaveBeenLastCalledWith({ status: '', page: 2, page_size: 20 }, 'test-token-a')
    expect(w.get('.code-card').text()).toContain(row.display_prefix)

    await w.get('[data-testid="open-beta-generator"]').trigger('click')
    expect(w.find('[data-testid="generator-dialog"]').exists()).toBe(true)
    await vm.loadCodes()
    await flushPromises()
    expect(w.find('.code-card').exists()).toBe(false)
    expect(w.find('[data-testid="generator-dialog"]').exists()).toBe(false)
    expect(w.get('[data-testid="beta-code-list-error"]').text()).toContain('权限不足')
    expect(w.get('[data-testid="open-beta-generator"]').attributes('disabled')).toBeDefined()
    w.unmount()
  })

  it('同账号降权关闭筛选、清除列表，迟到的读取不能回写', async () => {
    const pending = deferred<{ items: typeof row[]; total: number }>()
    const w = render()
    await flushPromises()
    const vm = state<{
      userStore: { profile: { role: string }; roles: string[] }
      loadCodes: () => Promise<void>
    }>(w)
    h.list.mockReturnValueOnce(pending.promise)
    const load = vm.loadCodes()
    await w.get('button[aria-label="筛选内测码"]').trigger('click')
    expect(w.find('[data-testid="filter-dialog"]').exists()).toBe(true)

    vm.userStore.roles = []
    vm.userStore.profile.role = 'reviewer'
    await nextTick()
    pending.resolve({ items: [row], total: 1 })
    await load
    expect(w.find('[data-testid="filter-dialog"]').exists()).toBe(false)
    expect(w.find('.code-card').exists()).toBe(false)
    expect(w.get('[data-testid="open-beta-generator"]').attributes('disabled')).toBeDefined()
    expect(h.list).toHaveBeenCalledTimes(2)
    w.unmount()
  })

  it('取消筛选保留原结果，应用时只请求一次并回到第 1 页', async () => {
    h.list.mockResolvedValue({ items: [row], total: 45 })
    const w = render()
    await flushPromises()
    const vm = state<{ changePage: (page: number) => void }>(w)
    vm.changePage(2)
    await flushPromises()

    const open = () => w.get('button[aria-label="筛选内测码"]').trigger('click')
    const action = (name: string) => w.get('[data-testid="filter-dialog"]').findAll('button').find(button => button.text() === name)!
    await open()
    await w.get('select[aria-label="内测码状态"]').setValue('active')
    await action('取消').trigger('click')
    expect(h.list).toHaveBeenCalledTimes(2)

    await open()
    expect(w.get<HTMLSelectElement>('select[aria-label="内测码状态"]').element.value).toBe('')
    await w.get('select[aria-label="内测码状态"]').setValue('used')
    await action('应用').trigger('click')
    await flushPromises()
    expect(h.list).toHaveBeenCalledTimes(3)
    expect(h.list).toHaveBeenLastCalledWith({ status: 'used', page: 1, page_size: 20 }, 'test-token-a')
    w.unmount()
  })
})
