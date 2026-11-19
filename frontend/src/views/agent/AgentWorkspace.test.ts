import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { createMemoryHistory, createRouter } from 'vue-router'
import { beforeEach, expect, it, vi } from 'vitest'
import appRouter from '@/router'
import { useUserStore } from '@/stores/user'
import { currentPageContext } from '@/utils/pageContext'
import AgentWorkspace from './AgentWorkspace.vue'
vi.mock('./AgentCenter.vue', () => ({ __esModule: true, default: { template: '<div>directory contents</div>' } }))
vi.mock('./AgentStudio.vue', () => ({ __esModule: true, default: { template: '<div>studio contents</div>' } }))
beforeEach(() => { setActivePinia(createPinia()); document.body.innerHTML = '' })
async function open(path: string, role: string, roles: string[], permissions: string[]) {
  const user = useUserStore()
  user.token = 'test-token'
  user.profile = { id: 1, username: 'test', role, status: 1 } as typeof user.profile
  user.roles = roles; user.permissions = new Set(permissions)
  const router = createRouter({ history: createMemoryHistory(), routes: appRouter.options.routes })
  await router.push(path); await router.isReady()
  const wrapper = mount(AgentWorkspace, { attachTo: document.body, global: { plugins: [router], stubs: { ElTabs: { template: '<div><slot /></div>' }, ElTabPane: true, ElEmpty: true } } })
  await flushPromises()
  return { wrapper, router }
}
it.each([
  ['reviewer', ['reviewer'], ['agent:view', 'agent_asset:create'], true],
  ['reviewer', [], ['agent:view', 'agent_asset:create'], true],
  ['user', ['user'], ['agent:view', 'agent_asset:create'], false],
  ['reviewer', ['user'], ['agent:view', 'agent_asset:create'], false],
  ['reviewer', ['reviewer'], ['agent:view'], false],
  ['admin', ['admin'], [], true],
] as const)('工坊依据角色和权限显示：%s %s', async (role, roles, permissions, allowed) => {
  const { wrapper, router } = await open('/agents?section=studio', role, [...roles], [...permissions])
  expect(wrapper.text().includes('studio contents')).toBe(allowed)
  expect(currentPageContext(router.currentRoute.value.path, 'studio')?.section).toBe(allowed ? 'studio' : 'directory')
  wrapper.unmount()
})
it('真实历史别名重定向到工坊，切换子页后提示反映实际页面', async () => {
  const { wrapper, router } = await open('/agent-studio', 'reviewer', ['reviewer'], ['agent:view', 'agent_asset:create'])
  expect(router.currentRoute.value.fullPath).toBe('/agents?section=studio')
  expect(currentPageContext(router.currentRoute.value.path, 'studio')?.section).toBe('studio')
  await router.push('/agents'); await flushPromises()
  expect(wrapper.text()).toContain('directory contents')
  expect(currentPageContext('/agents', 'studio')?.section).toBe('directory')
  wrapper.unmount()
})
