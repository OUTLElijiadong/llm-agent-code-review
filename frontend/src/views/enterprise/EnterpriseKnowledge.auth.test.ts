import { flushPromises, mount } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createMemoryHistory, createRouter, RouterView } from 'vue-router'

const mocks = vi.hoisted(() => ({
  listMyEnterprises: vi.fn(), listEnterpriseGroups: vi.fn(), listEnterpriseDirectory: vi.fn(),
  listEnterpriseConversations: vi.fn(), listEnterpriseKnowledge: vi.fn(), getEnterpriseKnowledge: vi.fn(),
  listEnterpriseKnowledgeAttachments: vi.fn(), searchEnterpriseKnowledgeAttachments: vi.fn(),
}))
const account = vi.hoisted(() => ({ profile: { id: 1 }, token: 'old-token' }))
const workspaceState = vi.hoisted(() => ({
  activeSpace: 'enterprise',
  activeEnterpriseId: null as number | null,
  activateEnterprise: vi.fn((id?: number | null) => { workspaceState.activeEnterpriseId = id ?? null }),
  setEnterpriseMembership: vi.fn(),
}))
vi.mock('@/stores/user', async () => {
  const { reactive } = await import('vue')
  const store = reactive(account)
  return { useUserStore: () => store }
})
vi.mock('@/stores/workspace', () => ({ useWorkspaceStore: () => workspaceState }))
vi.mock('@/api/enterprise', () => ({ ...mocks,
  acceptEnterpriseInvitation: vi.fn(), openEnterpriseConversation: vi.fn(), getEnterpriseMessages: vi.fn(),
  sendEnterpriseMessage: vi.fn(),
}))
vi.mock('@/api/enterpriseKnowledge', () => ({ ...mocks,
  createEnterpriseKnowledge: vi.fn(), updateEnterpriseKnowledge: vi.fn(), deleteEnterpriseKnowledge: vi.fn(),
  listEnterpriseKnowledgeAttachments: mocks.listEnterpriseKnowledgeAttachments,
  searchEnterpriseKnowledgeAttachments: mocks.searchEnterpriseKnowledgeAttachments,
  uploadEnterpriseKnowledgeAttachment: vi.fn(), deleteEnterpriseKnowledgeAttachment: vi.fn(),
  downloadEnterpriseKnowledgeAttachment: vi.fn(),
}))
import EnterpriseCommunication from './EnterpriseCommunication.vue'
import { useUserStore } from '@/stores/user'

beforeEach(() => {
  Object.values(mocks).forEach(fn => fn.mockReset())
  sessionStorage.clear(); localStorage.setItem('review_token', 'old-token')
  useUserStore().token = 'old-token'
  mocks.listMyEnterprises.mockResolvedValue([{ id: 10, name: '甲公司', role: 'member', status: 'active' }])
  mocks.listEnterpriseGroups.mockResolvedValue([])
  mocks.listEnterpriseDirectory.mockResolvedValue([])
  mocks.listEnterpriseConversations.mockResolvedValue({ items: [], assistant_available: false })
  mocks.listEnterpriseKnowledge.mockResolvedValue({ items: [{ id: 5, title: '旧条目' }] })
  mocks.listEnterpriseKnowledgeAttachments.mockResolvedValue({ items: [] })
  mocks.searchEnterpriseKnowledgeAttachments.mockResolvedValue({ items: [], search_mode: 'local_hash_vector_and_terms' })
})

describe('企业知识登录状态', () => {
  it('跨页定位企业知识库，在同页通过路由离开时遵守未保存稿确认', async () => {
    mocks.listMyEnterprises.mockResolvedValue([{ id: 10, name: '甲公司', role: 'owner', status: 'active' }])
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: '/enterprise', component: EnterpriseCommunication },
        { path: '/billing', name: 'BillingCenter', component: { render: () => null } },
      ],
    })
    await router.push('/billing')
    const wrapper = mount(RouterView, { global: { plugins: [router] } })
    try {
      await router.push('/enterprise?section=knowledge')
      await flushPromises()
      expect(wrapper.get('[data-xiaoling-page="/enterprise"]').attributes('data-xiaoling-section')).toBe('knowledge')
      await wrapper.get('#knowledge-title').setValue('企业草稿')
      const cancel = router.push('/enterprise?section=announcement')
      await flushPromises()
      await wrapper.get('[data-action="keep-knowledge-draft"]').trigger('click')
      await cancel
      expect(router.currentRoute.value.query.section).toBe('knowledge')
      expect((wrapper.get('#knowledge-title').element as HTMLInputElement).value).toBe('企业草稿')

      const leave = router.push('/enterprise?section=announcement')
      await flushPromises()
      await wrapper.get('[data-action="discard-knowledge-draft"]').trigger('click')
      await leave
      await flushPromises()
      expect(router.currentRoute.value.query.section).toBe('announcement')
      expect(wrapper.get('[data-xiaoling-page="/enterprise"]').attributes('data-xiaoling-section')).toBe('announcement')
    } finally { wrapper.unmount() }
  })

  it('同分区跨企业深链与下拉共用一次确认，取消前后都不提前加载目标', async () => {
    mocks.listMyEnterprises.mockResolvedValue([
      { id: 10, name: '甲公司', role: 'owner', status: 'active' },
      { id: 20, name: '乙公司', role: 'owner', status: 'active' },
    ])
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: '/enterprise', component: EnterpriseCommunication },
        { path: '/billing', name: 'BillingCenter', component: { render: () => null } },
      ],
    })
    await router.push('/enterprise?section=knowledge&enterprise_id=10')
    const wrapper = mount(RouterView, { global: { plugins: [router] } })
    try {
      await flushPromises()
      await wrapper.get('#knowledge-title').setValue('甲公司未保存')
      const target = router.push('/enterprise?section=knowledge&enterprise_id=20')
      await flushPromises()
      expect(mocks.listEnterpriseGroups).not.toHaveBeenCalledWith(20)
      await wrapper.get('[data-action="keep-knowledge-draft"]').trigger('click')
      await target
      expect(router.currentRoute.value.query.enterprise_id).toBe('10')
      expect((wrapper.get('#knowledge-title').element as HTMLInputElement).value).toBe('甲公司未保存')

      await wrapper.get('#company-select').setValue('20'); await flushPromises()
      expect(mocks.listEnterpriseGroups).not.toHaveBeenCalledWith(20)
      expect((wrapper.get('#company-select').element as HTMLSelectElement).value).toBe('10')
      await wrapper.get('[data-action="discard-knowledge-draft"]').trigger('click')
      await flushPromises()
      expect(mocks.listEnterpriseGroups.mock.calls.filter(([id]) => id === 20)).toHaveLength(1)
      expect((wrapper.get('#company-select').element as HTMLSelectElement).value).toBe('20')
      expect(wrapper.find('#knowledge-title').exists()).toBe(false)
    } finally { wrapper.unmount() }
  })

  it('跨企业确认期间账号切换使旧导航失效且立即清除旧稿', async () => {
    mocks.listMyEnterprises.mockResolvedValueOnce([
      { id: 10, name: '甲公司', role: 'owner', status: 'active' },
      { id: 20, name: '乙公司', role: 'owner', status: 'active' },
    ]).mockResolvedValueOnce([{ id: 30, name: '丙公司', role: 'member', status: 'active' }])
    const router = createRouter({ history: createMemoryHistory(),
      routes: [
        { path: '/enterprise', component: EnterpriseCommunication },
        { path: '/billing', name: 'BillingCenter', component: { render: () => null } },
      ] })
    await router.push('/enterprise?section=knowledge&enterprise_id=10')
    const wrapper = mount(RouterView, { global: { plugins: [router] } })
    try {
      await flushPromises()
      await wrapper.get('#knowledge-title').setValue('旧账号未保存')
      const target = router.push('/enterprise?enterprise_id=20')
      await flushPromises()
      expect(wrapper.find('[data-action="keep-knowledge-draft"]').exists()).toBe(true)
      localStorage.setItem('review_token', 'new-token')
      useUserStore().token = 'new-token'
      await target
      await flushPromises()
      expect(wrapper.find('#knowledge-title').exists()).toBe(false)
      expect(mocks.listEnterpriseGroups).not.toHaveBeenCalledWith(20)
      expect(router.currentRoute.value.query.enterprise_id).toBe('10')
      expect((wrapper.get('#company-select').element as HTMLSelectElement).value).toBe('30')
    } finally { wrapper.unmount() }
  })

  it.each(['target-revoked', 'source-role-changed', 'replaced'])('慢跨企业确认失效（%s）时不采纳旧目标', async change => {
    const first = { id: 10, name: '甲公司', role: 'owner', status: 'active' }
    const target = { id: 20, name: '乙公司', role: 'owner', status: 'active' }
    const other = { id: 30, name: '丙公司', role: 'owner', status: 'active' }
    mocks.listMyEnterprises.mockResolvedValue([first, target, other])
    const router = createRouter({ history: createMemoryHistory(),
      routes: [
        { path: '/enterprise', component: EnterpriseCommunication },
        { path: '/billing', name: 'BillingCenter', component: { render: () => null } },
      ] })
    await router.push('/enterprise?section=knowledge&enterprise_id=10')
    const wrapper = mount(RouterView, { global: { plugins: [router] } })
    try {
      await flushPromises()
      await wrapper.get('#knowledge-title').setValue('未保存内容')
      const firstNavigation = router.push('/enterprise?section=knowledge&enterprise_id=20')
      await flushPromises()
      expect(wrapper.findAll('[data-action="discard-knowledge-draft"]')).toHaveLength(1)
      if (change === 'replaced') {
        await router.push('/enterprise?section=knowledge&enterprise_id=30')
        await flushPromises()
        expect(wrapper.findAll('[data-action="discard-knowledge-draft"]')).toHaveLength(1)
      } else {
        mocks.listMyEnterprises.mockResolvedValue(change === 'target-revoked'
          ? [first, other] : [{ ...first, role: 'member' }, target, other])
        await wrapper.findAll('button').find(button => button.text() === '刷新企业')!.trigger('click')
        await flushPromises()
      }
      if (change !== 'source-role-changed') {
        await wrapper.get('[data-action="discard-knowledge-draft"]').trigger('click')
      }
      await firstNavigation
      await flushPromises()
      expect(router.currentRoute.value.query.enterprise_id).toBe('10')
      expect(mocks.listEnterpriseGroups).not.toHaveBeenCalledWith(20)
      expect(mocks.listEnterpriseGroups).not.toHaveBeenCalledWith(30)
      if (change === 'source-role-changed') {
        expect(wrapper.find('#knowledge-title').exists()).toBe(false)
      } else {
        expect((wrapper.get('#knowledge-title').element as HTMLInputElement).value).toBe('未保存内容')
      }
    } finally { wrapper.unmount() }
  })

  it.each(['loaded', 'failed'])('现用企业重新验证中或失败时不保留导航成功标记（%s）', async result => {
    const first = { id: 10, name: '甲公司', role: 'owner', status: 'active' }
    let resolveList!: (value: unknown) => void
    let rejectList!: (cause: unknown) => void
    mocks.listMyEnterprises.mockResolvedValueOnce([first]).mockImplementationOnce(() =>
      new Promise((resolve, reject) => { resolveList = resolve; rejectList = reject }))
    const router = createRouter({ history: createMemoryHistory(),
      routes: [
        { path: '/enterprise', component: EnterpriseCommunication },
        { path: '/billing', name: 'BillingCenter', component: { render: () => null } },
      ] })
    await router.push('/enterprise?section=knowledge')
    const wrapper = mount(RouterView, { global: { plugins: [router] } })
    const view = () => wrapper.get('[data-xiaoling-page="/enterprise"]')
    try {
      await flushPromises()
      expect(view().attributes('data-xiaoling-enterprise')).toBe('10')
      await router.push('/enterprise?section=knowledge&enterprise_id=10')
      await flushPromises()
      expect(view().attributes('data-xiaoling-enterprise')).toBeUndefined()
      expect(view().attributes('data-xiaoling-section')).toBe('knowledge')
      expect(wrapper.find('#knowledge-title').exists()).toBe(true)
      if (result === 'loaded') resolveList([first])
      else rejectList(new Error('network'))
      await flushPromises()
      expect(view().attributes('data-xiaoling-enterprise')).toBe(result === 'loaded' ? '10' : undefined)
      expect(view().attributes('data-xiaoling-section')).toBe('knowledge')
    } finally { wrapper.unmount() }
  })

  it('静默回前台重新验证时保留编辑器，只采纳最新导航凭据', async () => {
    const company = { id: 10, name: '甲公司', role: 'owner', status: 'active' }
    let resolveOld!: (value: unknown) => void
    let rejectCurrent!: (cause: unknown) => void
    mocks.listMyEnterprises.mockResolvedValue([company])
      .mockResolvedValueOnce([company])
      .mockImplementationOnce(() => new Promise(resolve => { resolveOld = resolve }))
      .mockImplementationOnce(() => new Promise((_resolve, reject) => { rejectCurrent = reject }))
    const router = createRouter({ history: createMemoryHistory(),
      routes: [
        { path: '/enterprise', component: EnterpriseCommunication },
        { path: '/billing', name: 'BillingCenter', component: { render: () => null } },
      ],
    })
    await router.push('/enterprise?section=knowledge&enterprise_id=10')
    const wrapper = mount(RouterView, { global: { plugins: [router] } })
    const view = () => wrapper.get('[data-xiaoling-page="/enterprise"]')
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
    const clock = vi.spyOn(Date, 'now')
    const now = Date.now()
    try {
      await flushPromises()
      await wrapper.get('#knowledge-title').setValue('正在编辑')
      expect(view().attributes('data-xiaoling-enterprise')).toBe('10')

      document.dispatchEvent(new Event('visibilitychange'))
      await flushPromises()
      expect(mocks.listMyEnterprises).toHaveBeenCalledTimes(2)
      expect(view().attributes('data-xiaoling-enterprise')).toBeUndefined()
      expect(view().attributes('data-xiaoling-section')).toBe('knowledge')

      clock.mockReturnValue(now + 2000)
      document.dispatchEvent(new Event('visibilitychange'))
      await flushPromises()
      expect(mocks.listMyEnterprises).toHaveBeenCalledTimes(3)
      resolveOld([company])
      await flushPromises()
      expect(view().attributes('data-xiaoling-enterprise')).toBeUndefined()

      rejectCurrent(new Error('network'))
      await flushPromises()
      expect(view().attributes('data-xiaoling-enterprise')).toBeUndefined()
      expect((wrapper.get('#knowledge-title').element as HTMLInputElement).value).toBe('正在编辑')

      clock.mockReturnValue(now + 4000)
      document.dispatchEvent(new Event('visibilitychange'))
      await flushPromises()
      expect(view().attributes('data-xiaoling-enterprise')).toBe('10')
      expect((wrapper.get('#knowledge-title').element as HTMLInputElement).value).toBe('正在编辑')
    } finally { wrapper.unmount(); visibility.mockRestore(); clock.mockRestore() }
  })

  it('从企业工作台离开实际路由时可选择保留知识草稿', async () => {
    mocks.listMyEnterprises.mockResolvedValue([{ id: 10, name: '甲公司', role: 'owner', status: 'active' }])
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: '/enterprise', component: EnterpriseCommunication },
        { path: '/billing', name: 'BillingCenter', component: { render: () => null } },
      ],
    })
    await router.push('/enterprise')
    const wrapper = mount(RouterView, { global: { plugins: [router] } })
    try {
      await flushPromises()
      await wrapper.findAll('button').find(button => button.text() === '企业知识库')!.trigger('click')
      await flushPromises()
      await wrapper.get('#knowledge-title').setValue('待保存知识')
      const cancel = router.push('/billing')
      await flushPromises()
      await wrapper.get('[data-action="keep-knowledge-draft"]').trigger('click')
      await cancel
      expect(router.currentRoute.value.path).toBe('/enterprise')
      expect((wrapper.get('#knowledge-title').element as HTMLInputElement).value).toBe('待保存知识')

      const leave = router.push('/billing')
      await flushPromises()
      await wrapper.get('[data-action="discard-knowledge-draft"]').trigger('click')
      await leave
      expect(router.currentRoute.value.path).toBe('/billing')
      expect(wrapper.find('#knowledge-title').exists()).toBe(false)
    } finally { wrapper.unmount() }
  })

  it('同账号令牌切换时旧知识正文迟到不会显示在新会话', async () => {
    let resolveOld!: (value: unknown) => void
    mocks.getEnterpriseKnowledge.mockReturnValueOnce(new Promise(resolve => { resolveOld = resolve }))
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: '/enterprise', component: EnterpriseCommunication },
        { path: '/billing', name: 'BillingCenter', component: { render: () => null } },
      ],
    })
    await router.push('/enterprise')
    const wrapper = mount(EnterpriseCommunication, { global: { plugins: [router] } })
    await flushPromises()
    await wrapper.findAll('button').find(button => button.text() === '企业知识库')!.trigger('click'); await flushPromises()
    await wrapper.findAll('button').find(button => button.text() === '旧条目')!.trigger('click')
    localStorage.setItem('review_token', 'new-token')
    useUserStore().token = 'new-token'
    await flushPromises()
    resolveOld({ id: 5, title: '旧条目', content: '旧会话不应显示的秘密' }); await flushPromises()
    expect(wrapper.text()).not.toContain('旧会话不应显示的秘密')
    wrapper.unmount()
  })
})
