import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import ElementPlus from 'element-plus'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { nextTick } from 'vue'
import { clearToken, setToken } from '@/utils/token'

const h = vi.hoisted(() => ({
  get: vi.fn(),
  save: vi.fn(),
  rebuild: vi.fn(),
  user: {
    profile: { id: 1, username: 'admin', status: 1, role: 'super_admin' },
    roles: ['super_admin'],
    token: 'fixture-a',
  },
}))

vi.mock('@/api/knowledge', () => ({
  getEmbeddingConfig: h.get,
  updateEmbeddingConfig: h.save,
  reembedAll: h.rebuild,
}))

vi.mock('@/stores/user', async () => {
  const { reactive } = await import('vue')
  const user = reactive(h.user)
  return { useUserStore: () => user }
})

import EmbeddingConfig from './EmbeddingConfig.vue'
import { useUserStore } from '@/stores/user'
import { AGENT_PAGE_INVALIDATED_EVENT } from '@/utils/agentPageActions'

const config = {
  base_url: 'https://embedding.example.invalid/v1',
  model: 'fixture-embedding',
  enabled: true,
  api_key_set: true,
}
const localConfig = { ...config, enabled: false }

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((onResolve, onReject) => {
    resolve = onResolve
    reject = onReject
  })
  return { promise, resolve, reject }
}

let view: VueWrapper
function render() {
  view = mount(EmbeddingConfig, {
    attachTo: document.body,
    global: {
      plugins: [ElementPlus],
      stubs: {
        PrismOptionsDialog: {
          props: ['title', 'modelValue', 'busy'],
          emits: ['update:modelValue'],
          template: '<div v-if="modelValue" role="dialog" :aria-label="title" :aria-busy="busy"><slot/><slot name="footer"/></div>',
        },
      },
    },
  })
  return view
}

const control = (id: string) => view.get(`[data-testid="${id}"]`)
const alert = () => view.get('[role="alert"]')
const mode = () => control('embedding-mode').text()
const switchValue = (value: boolean) => {
  view.getComponent({ name: 'ElSwitch' }).vm.$emit('update:modelValue', value)
  return nextTick()
}
const invalidate = () => window.dispatchEvent(new CustomEvent(AGENT_PAGE_INVALIDATED_EVENT, {
  detail: { page: '/admin/platform?section=embedding' },
}))

beforeEach(() => {
  vi.resetAllMocks()
  const user = useUserStore()
  user.profile = { id: 1, username: 'admin', status: 1, role: 'super_admin' } as typeof user.profile
  user.roles = ['super_admin']
  user.token = 'fixture-a'
  setToken('fixture-a')
  h.get.mockResolvedValue(config)
})

afterEach(() => {
  view?.unmount()
  clearToken()
})

describe('RAG 嵌入配置恢复', () => {
  it('加载中及首次 503 不宣称已降级且不展示写入按钮，原位重试后显示配置', async () => {
    const slow = deferred<typeof config>()
    h.get.mockReturnValueOnce(slow.promise)
    render()
    await nextTick()
    expect(view.get('[role="status"]').text()).toBe('正在加载嵌入配置…')
    expect(view.find('[data-testid="embedding-mode"]').exists()).toBe(false)
    expect(view.find('[data-testid="save-embedding"]').exists()).toBe(false)
    slow.reject({ code: 50301 })
    await flushPromises()
    expect(alert().text()).toContain('嵌入配置加载失败，请重试。')
    expect(view.find('[data-testid="open-embedding-rebuild"]').exists()).toBe(false)
    const retry = control('retry-embedding')
    const retryButton = retry.element as HTMLElement
    retryButton.focus()
    await retry.trigger('click')
    await flushPromises()
    expect(document.activeElement).toBe(view.get('h2').element)
    expect(h.get).toHaveBeenCalledTimes(2)
    expect(h.get).toHaveBeenLastCalledWith(expect.objectContaining({ authTokenSnapshot: 'fixture-a', silentErrorToast: true }))
    expect(view.find('[role="alert"]').exists()).toBe(false)
    expect(mode()).toBe('当前使用远端嵌入')
    expect(h.save).not.toHaveBeenCalled()
    expect(h.rebuild).not.toHaveBeenCalled()
  })

  it('草稿开关不改变当前模式，保存期间不能重建，保存返回值成为新快照', async () => {
    h.get.mockResolvedValueOnce(localConfig)
    const pending = deferred<typeof config>()
    h.save.mockReturnValueOnce(pending.promise)
    render()
    await flushPromises()

    await switchValue(true)
    expect(mode()).toBe('当前使用本地向量')
    expect(control('open-embedding-rebuild').attributes('disabled')).toBeDefined()
    await view.get('form').trigger('submit')
    expect(h.save).not.toHaveBeenCalled()
    expect(control('save-embedding').attributes('type')).toBe('button')
    await control('save-embedding').trigger('click')
    expect(h.save).toHaveBeenCalledExactlyOnceWith(
      { enabled: true },
      expect.objectContaining({ authTokenSnapshot: 'fixture-a' }),
    )
    await control('save-embedding').trigger('click')
    await control('open-embedding-rebuild').trigger('click')
    expect(h.save).toHaveBeenCalledTimes(1)
    expect(h.rebuild).not.toHaveBeenCalled()
    expect(mode()).toBe('当前使用本地向量')

    pending.resolve({ ...config, model: 'normalized-embedding' })
    await flushPromises()
    expect(mode()).toBe('当前使用远端嵌入')
    expect((view.get('input[aria-label="模型名称"]').element as HTMLInputElement).value).toBe('normalized-embedding')
    expect(control('open-embedding-rebuild').attributes('disabled')).toBeUndefined()
    expect(control('save-embedding').attributes('disabled')).toBeDefined()
  })

  it('后台读取不覆盖同一端点的草稿，未编辑字段更新且提交只发改动', async () => {
    const fresh = deferred<typeof config>()
    h.get.mockReturnValueOnce(Promise.resolve(config)).mockReturnValueOnce(fresh.promise)
    h.save.mockResolvedValue({ ...config, model: 'draft-embedding' })
    render()
    await flushPromises()

    invalidate()
    await vi.waitFor(() => expect(h.get).toHaveBeenCalledTimes(2))
    await view.get('input[aria-label="模型名称"]').setValue('draft-embedding')
    await view.get('input[aria-label="API Key"]').setValue(' fixture-key ')
    fresh.resolve({ ...config, model: 'other-embedding', api_key_set: false })
    await flushPromises()

    expect((view.get('input[aria-label="模型名称"]').element as HTMLInputElement).value).toBe('draft-embedding')
    expect(view.get('input[aria-label="API Key"]').attributes('placeholder')).toBe('未配置')
    await control('save-embedding').trigger('click')
    await flushPromises()
    expect(h.save).toHaveBeenCalledExactlyOnceWith(
      { model: 'draft-embedding', api_key: 'fixture-key' },
      expect.objectContaining({ authTokenSnapshot: 'fixture-a' }),
    )
    expect((view.get('input[aria-label="API Key"]').element as HTMLInputElement).value).toBe('')
  })

  it('刷新切换端点时阻止提交旧密钥，明确清除后才能填入新端点的密钥', async () => {
    const fresh = deferred<typeof config>()
    const nextConfig = { ...config, base_url: 'https://other.example.invalid/v1' }
    h.get.mockReturnValueOnce(Promise.resolve(config)).mockReturnValueOnce(fresh.promise)
    h.save.mockResolvedValue({ ...nextConfig, model: 'draft-embedding' })
    render()
    await flushPromises()

    invalidate()
    await vi.waitFor(() => expect(h.get).toHaveBeenCalledTimes(2))
    const key = view.get('input[aria-label="API Key"]')
    await key.setValue('old-endpoint-fixture-key')
    fresh.resolve(nextConfig)
    await flushPromises()

    expect((view.get('input[aria-label="端点 Base URL"]').element as HTMLInputElement).value).toBe(nextConfig.base_url)
    expect(alert().text()).toContain('端点已更新')
    expect(key.attributes('disabled')).toBeDefined()
    expect(control('save-embedding').attributes('disabled')).toBeDefined()
    await view.get('form').trigger('submit')
    expect(h.save).not.toHaveBeenCalled()

    await view.get('input[aria-label="模型名称"]').setValue('draft-embedding')
    await control('clear-embedding-key-draft').trigger('click')
    expect((key.element as HTMLInputElement).value).toBe('')
    expect(document.activeElement).toBe(key.element)
    await key.setValue('new-endpoint-fixture-key')
    await control('save-embedding').trigger('click')
    await flushPromises()
    expect(h.save).toHaveBeenCalledExactlyOnceWith(
      { model: 'draft-embedding', api_key: 'new-endpoint-fixture-key' },
      expect.objectContaining({ authTokenSnapshot: 'fixture-a' }),
    )
  })

  it('后台刷新失败保留已读配置，原位重试更新生效模式', async () => {
    h.get.mockResolvedValueOnce(config).mockRejectedValueOnce({ code: 50301 }).mockResolvedValueOnce(localConfig)
    render()
    await flushPromises()
    invalidate()
    await vi.waitFor(() => expect(alert().text()).toContain('嵌入配置加载失败，请重试。'))
    expect(mode()).toBe('上次读取使用远端嵌入')
    expect(control('open-embedding-rebuild').attributes('disabled')).toBeDefined()

    await control('retry-embedding').trigger('click')
    await flushPromises()
    expect(mode()).toBe('当前使用本地向量')
    expect(view.find('[role="alert"]').exists()).toBe(false)
  })

  it('保存失败保留编辑内容及原生效模式，权限拒绝清除旧配置', async () => {
    render()
    await flushPromises()
    await view.get('input[aria-label="模型名称"]').setValue('draft-embedding')
    await view.get('input[aria-label="API Key"]').setValue('fixture-key')
    h.save.mockRejectedValueOnce({ code: 42201 }).mockRejectedValueOnce({ code: 40322 })

    await control('save-embedding').trigger('click')
    await flushPromises()
    expect(alert().text()).toContain('嵌入配置保存失败')
    expect((view.get('input[aria-label="模型名称"]').element as HTMLInputElement).value).toBe('draft-embedding')
    expect((view.get('input[aria-label="API Key"]').element as HTMLInputElement).value).toBe('fixture-key')
    expect(mode()).toBe('当前使用远端嵌入')

    await control('save-embedding').trigger('click')
    await flushPromises()
    expect(alert().text()).toBe('没有管理嵌入配置的权限。')
    expect(view.find('input[aria-label="API Key"]').exists()).toBe(false)
    expect(view.find('[data-testid="embedding-mode"]').exists()).toBe(false)
  })

  it('取消确认不提交，执行锁定界面，失败批次在回执中标明保留原向量', async () => {
    const pending = deferred<{ kb_chunks: number; agent_chunks: number; failed_batches: number }>()
    h.rebuild.mockReturnValueOnce(pending.promise)
    render()
    await flushPromises()
    await control('open-embedding-rebuild').trigger('click')
    expect(view.get('[role="dialog"]').attributes('aria-label')).toBe('重建存量向量')
    await control('cancel-embedding-rebuild').trigger('click')
    expect(view.find('[role="dialog"]').exists()).toBe(false)
    expect(h.rebuild).not.toHaveBeenCalled()

    await control('open-embedding-rebuild').trigger('click')
    await control('confirm-embedding-rebuild').trigger('click')
    expect(view.get('[role="dialog"]').attributes('aria-busy')).toBe('true')
    await control('confirm-embedding-rebuild').trigger('click')
    expect(h.rebuild).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ authTokenSnapshot: 'fixture-a' }))
    pending.resolve({ kb_chunks: 3, agent_chunks: 2, failed_batches: 1 })
    await flushPromises()
    expect(view.find('[role="dialog"]').exists()).toBe(false)
    expect(control('embedding-rebuild-result').text()).toContain('1 个失败批次保留原向量')
  })

  it('服务端仍未启用远端时恢复实际开关并给出保存反馈', async () => {
    h.get.mockResolvedValueOnce(localConfig)
    h.save.mockResolvedValueOnce(localConfig)
    render()
    await flushPromises()
    await switchValue(true)
    await control('save-embedding').trigger('click')
    await flushPromises()
    expect(mode()).toBe('当前使用本地向量')
    expect(view.get('[role="switch"]').attributes('aria-checked')).toBe('false')
    expect(view.get('[role="status"]').text()).toContain('远端嵌入尚未生效')
    expect(control('open-embedding-rebuild').attributes('disabled')).toBeDefined()
  })

  it('角色标志与绑定不一致时不读取配置', async () => {
    const user = useUserStore()
    user.roles = ['admin']
    render()
    await flushPromises()
    expect(alert().text()).toBe('没有管理嵌入配置的权限。')
    expect(h.get).not.toHaveBeenCalled()
  })

  it('切换账号丢弃旧配置的迟到响应，降权关闭确认且不提交', async () => {
    const stale = deferred<typeof config>()
    h.get.mockReturnValueOnce(stale.promise).mockResolvedValueOnce({ ...config, model: 'fixture-current' })
    const user = useUserStore()
    render()
    setToken('fixture-b')
    user.token = 'fixture-b'
    user.profile = { id: 2, username: 'admin', role: 'super_admin', status: 1 } as typeof user.profile
    await flushPromises()
    stale.resolve({ ...config, model: 'fixture-stale' })
    await flushPromises()
    expect((view.get('input[aria-label="模型名称"]').element as HTMLInputElement).value).toBe('fixture-current')

    await control('open-embedding-rebuild').trigger('click')
    if (!user.profile) throw new Error('管理员夹具缺少资料')
    user.profile.role = 'admin'
    await nextTick()
    expect(view.find('[role="dialog"]').exists()).toBe(false)
    expect(view.find('[data-testid="embedding-mode"]').exists()).toBe(false)
    expect(h.rebuild).not.toHaveBeenCalled()
  })
})
