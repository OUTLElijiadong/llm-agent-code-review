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
