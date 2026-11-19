import { flushPromises, mount } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'

const mock = vi.hoisted(() => ({ list: vi.fn(), decide: vi.fn(), revoke: vi.fn() }))
const auth = vi.hoisted(() => ({ token: 'platform-session' }))
vi.mock('@/api/enterpriseAssets', () => ({ listPlatformEnterpriseAssetPublications: mock.list,
  decidePlatformEnterpriseAssetPublication: mock.decide,
  revokePlatformEnterpriseAssetPublication: mock.revoke }))
vi.mock('@/utils/token', () => ({ getToken: () => auth.token }))

import EnterpriseAssetPublicationReview from './EnterpriseAssetPublicationReview.vue'
import { useUserStore } from '@/stores/user'

const pending = { id: 31, enterprise_id: 12, draft_id: 8, version_id: 19, version_number: 3, requested_by: 22,
  kind: 'agent', scope: 'global', status: 'pending', title: '自动归纳 Agent', definition: { policy: 'read-only' },
  content_sha256: 'd'.repeat(64), decided_by: null, decided_at: null, decision_reason: '',
  revoked_by: null, revoked_at: null, revocation_reason: '' }

beforeEach(() => {
  setActivePinia(createPinia())
  const user = useUserStore(); user.token = 'platform-session'
  user.profile = { id: 1, username: 'admin', role: 'admin', status: 1 }
  auth.token = 'platform-session'
  Object.values(mock).forEach(fn => fn.mockReset())
  mock.list.mockResolvedValue([pending]); mock.decide.mockResolvedValue({ ...pending, status: 'approved' })
  mock.revoke.mockResolvedValue({ ...pending, status: 'revoked' })
})

describe('平台全局资产审批', () => {
  it('展示固定申请快照并将批准记录写回服务端', async () => {
    const wrapper = mount(EnterpriseAssetPublicationReview)
    await flushPromises()
    expect(mock.list).toHaveBeenCalledWith('pending', 'platform-session')
    expect(wrapper.text()).toContain('自动归纳 Agent')
    expect(wrapper.text()).toContain('SHA-256')
    await wrapper.get('#global-review-reason').setValue('检查了配置边界')
    await wrapper.findAll('button').find(button => button.text() === '批准进入全局目录')!.trigger('click')
    await flushPromises()
    expect(mock.decide).toHaveBeenCalledWith(31, { decision: 'approve', reason: '检查了配置边界' }, 'platform-session')
    expect(wrapper.text()).toContain('已批准该固定版本进入全局目录。')
    expect(wrapper.text()).toContain('Agent/Skill 执行状态：关闭')
    wrapper.unmount()
  })

  it('切换状态筛选并仅对已发布条目提供撤销操作', async () => {
    mock.list.mockResolvedValueOnce([{ ...pending, status: 'approved' }]).mockResolvedValueOnce([])
    const prompt = vi.spyOn(window, 'prompt').mockReturnValue('全局策略变更')
    const wrapper = mount(EnterpriseAssetPublicationReview)
    await flushPromises()
    expect(wrapper.text()).toContain('已发布')
    expect(wrapper.findAll('button').some(button => button.text() === '撤销全局发布')).toBe(true)
    expect(wrapper.findAll('button').some(button => button.text() === '批准进入全局目录')).toBe(false)
    await wrapper.findAll('button').find(button => button.text() === '撤销全局发布')!.trigger('click')
    await flushPromises()
    expect(mock.revoke).toHaveBeenCalledWith(31, { reason: '全局策略变更' }, 'platform-session')
    expect(wrapper.text()).toContain('全局发布已撤销')
    wrapper.unmount()
    prompt.mockRestore()
  })
})

describe('发布审核筛选草稿', () => {
  function deferred<T>() {
    let resolve!: (value: T) => void
    const promise = new Promise<T>(done => { resolve = done })
    return { promise, resolve }
  }
  it('取消不修改来源和状态，应用后仅请求一次并清除旧状态对象', async () => {
    const next = deferred<typeof pending[]>()
    mock.list.mockResolvedValueOnce([pending]).mockReturnValueOnce(next.promise)
    const wrapper = mount(EnterpriseAssetPublicationReview, { global: { stubs: { PrismOptionsDialog: true, PersonalPublicationReview: true } } })
    await flushPromises()
    const vm = (wrapper.vm.$ as unknown as { setupState: {
      source: string; status: string; filtersVisible: boolean
      filterDraft: { source: string; status: string }
      openFilters: () => void; applyFilters: () => void
    } }).setupState
    vm.openFilters(); vm.filterDraft.status = 'approved'; vm.filtersVisible = false
    vm.openFilters(); expect(vm.filterDraft).toEqual({ source: 'enterprise', status: 'pending' })
    expect(mock.list).toHaveBeenCalledTimes(1)
    vm.filterDraft.status = 'approved'; vm.applyFilters(); await flushPromises()
    expect(mock.list).toHaveBeenCalledTimes(2)
    expect(mock.list).toHaveBeenLastCalledWith('approved', 'platform-session')
    expect(wrapper.text()).not.toContain('自动归纳 Agent')
    expect(wrapper.text()).toContain('正在加载申请')
    next.resolve([{ ...pending, status: 'approved' }]); await flushPromises()
    expect(wrapper.text()).toContain('自动归纳 Agent')
    vm.openFilters(); vm.applyFilters(); await flushPromises()
    expect(mock.list).toHaveBeenCalledTimes(2)
    wrapper.unmount()
  })
  it('切换到个人审核不发企业查询，返回企业时重新读取', async () => {
    const wrapper = mount(EnterpriseAssetPublicationReview, { global: { stubs: { PrismOptionsDialog: true, PersonalPublicationReview: true } } })
    await flushPromises()
    const vm = (wrapper.vm.$ as unknown as { setupState: {
      source: string; filterDraft: { source: string }; openFilters: () => void; applyFilters: () => void
    } }).setupState
    vm.openFilters(); vm.filterDraft.source = 'personal'; vm.applyFilters(); await flushPromises()
    expect(vm.source).toBe('personal'); expect(mock.list).toHaveBeenCalledTimes(1)
    vm.openFilters(); vm.filterDraft.source = 'enterprise'; vm.applyFilters(); await flushPromises()
    expect(vm.source).toBe('enterprise'); expect(mock.list).toHaveBeenCalledTimes(2)
    wrapper.unmount()
  })
  it('审批进行中不能切换筛选上下文，避免给结果归错对象', async () => {
    const operation = deferred<typeof pending>()
    mock.decide.mockReturnValueOnce(operation.promise)
    const wrapper = mount(EnterpriseAssetPublicationReview, { global: { stubs: { PrismOptionsDialog: true, PersonalPublicationReview: true } } })
    await flushPromises()
    const vm = (wrapper.vm.$ as unknown as { setupState: {
      source: string; filterDraft: { source: string }; openFilters: () => void; applyFilters: () => void
    } }).setupState
    await wrapper.findAll('button').find(button => button.text() === '批准进入全局目录')!.trigger('click')
    vm.openFilters(); vm.filterDraft.source = 'personal'; vm.applyFilters()
    expect(vm.source).toBe('enterprise'); expect(mock.decide).toHaveBeenCalledTimes(1)
    operation.resolve({ ...pending, status: 'approved' }); await flushPromises()
    wrapper.unmount()
  })
  it('筛选读取失败不能显示没有记录，仍可重试', async () => {
    mock.list.mockResolvedValueOnce([pending]).mockRejectedValueOnce(new Error('offline'))
    const wrapper = mount(EnterpriseAssetPublicationReview, { global: { stubs: { PrismOptionsDialog: true, PersonalPublicationReview: true } } })
    await flushPromises()
    const vm = (wrapper.vm.$ as unknown as { setupState: {
      filterDraft: { status: string }; openFilters: () => void; applyFilters: () => void
    } }).setupState
    vm.openFilters(); vm.filterDraft.status = 'approved'; vm.applyFilters(); await flushPromises()
    expect(wrapper.get('[role="alert"]').text()).toContain('审批记录加载失败')
    expect(wrapper.text()).not.toContain('此状态下没有全局发布记录')
    wrapper.unmount()
  })
})

describe('发布审核会话和筛选并发', () => {
  function deferred<T>() {
    let resolve!: (value: T) => void
    const promise = new Promise<T>(done => { resolve = done })
    return { promise, resolve }
  }
  it('旧筛选列表迟到不覆盖新状态对象', async () => {
    const older = deferred<typeof pending[]>()
    mock.list.mockReturnValueOnce(older.promise).mockResolvedValueOnce([{ ...pending, id: 45, status: 'approved', title: '新状态条目' }])
    const wrapper = mount(EnterpriseAssetPublicationReview, { global: { stubs: { PrismOptionsDialog: true, PersonalPublicationReview: true } } })
    await flushPromises()
    const vm = (wrapper.vm.$ as unknown as { setupState: {
      filterDraft: { status: string }; openFilters: () => void; applyFilters: () => void
    } }).setupState
    vm.openFilters(); vm.filterDraft.status = 'approved'; vm.applyFilters(); await flushPromises()
    older.resolve([pending]); await flushPromises()
    expect(wrapper.text()).toContain('新状态条目')
    expect(wrapper.text()).not.toContain('自动归纳 Agent')
    wrapper.unmount()
  })
  it('账号切换后旧审批返回不能解除新审批的忙态', async () => {
    const first = deferred<typeof pending>(), second = deferred<typeof pending>()
    mock.decide.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise)
    const wrapper = mount(EnterpriseAssetPublicationReview, { global: { stubs: { PrismOptionsDialog: true, PersonalPublicationReview: true } } })
    await flushPromises()
    await wrapper.findAll('button').find(button => button.text() === '批准进入全局目录')!.trigger('click')
    auth.token = 'new-session'; useUserStore().token = 'new-session'; await flushPromises()
    await wrapper.findAll('button').find(button => button.text() === '批准进入全局目录')!.trigger('click')
    expect(mock.decide).toHaveBeenCalledTimes(2)
    first.resolve(pending); await flushPromises()
    expect(wrapper.findAll('button').find(button => button.text() === '批准进入全局目录')!.attributes('disabled')).toBeDefined()
    second.resolve(pending); await flushPromises()
    wrapper.unmount()
  })
})

it('同账号换令牌时 store 先更新、存储后更新仍读取新会话记录', async () => {
  const wrapper = mount(EnterpriseAssetPublicationReview, { global: { stubs: { PrismOptionsDialog: true, PersonalPublicationReview: true } } })
  await flushPromises()
  expect(mock.list).toHaveBeenCalledTimes(1)
  useUserStore().token = 'new-session'
  auth.token = 'new-session'
  await flushPromises()
  expect(mock.list).toHaveBeenCalledTimes(2)
  expect(mock.list).toHaveBeenLastCalledWith('pending', 'new-session')
  wrapper.unmount()
})
