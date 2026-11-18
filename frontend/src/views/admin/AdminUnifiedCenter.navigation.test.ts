import { flushPromises, shallowMount } from '@vue/test-utils'
import { describe, expect, it, vi } from 'vitest'

const navigation = vi.hoisted(() => ({
  route: { path: '/admin/governance', meta: { unifiedDomain: 'agents' }, query: { section: 'agents' } },
  push: vi.fn(),
  superAdmin: true,
  roleGate: undefined as Promise<void> | undefined,
  toolsGate: undefined as Promise<void> | undefined,
  permissionFailure: undefined as Error | undefined,
}))

vi.mock('vue-router', async (importOriginal) => {
  const { reactive } = await import('vue')
  navigation.route = reactive(navigation.route)
  return {
    ...await importOriginal<typeof import('vue-router')>(),
    useRoute: () => navigation.route,
    useRouter: () => ({ push: navigation.push }),
  }
})
vi.mock('@/stores/user', () => ({ useUserStore: () => ({ isSuperAdmin: () => navigation.superAdmin }) }))

vi.mock('./RoleManage.vue', async (importOriginal) => {
  await navigation.roleGate
  return await importOriginal()
})
vi.mock('./ToolGovernance.vue', async (importOriginal) => {
  await navigation.toolsGate
  return await importOriginal()
})
vi.mock('./PermissionList.vue', async (importOriginal) => {
  if (navigation.permissionFailure) throw navigation.permissionFailure
  return await importOriginal()
})

import AdminUnifiedCenter from './AdminUnifiedCenter.vue'
import { ADMIN_CENTER_SECTIONS, type AdminCenterDomain } from '@/utils/adminUnifiedNavigation'

describe('统一管理中心页签导航', () => {
  it.each(['agents', 'operations', 'access', 'platform'] as AdminCenterDomain[])(
    '%s 页面显示的全部分区与导航确认使用同一清单', async (domain) => {
      navigation.superAdmin = true
      navigation.route.meta.unifiedDomain = domain
      navigation.route.query.section = ''
      const wrapper = shallowMount(AdminUnifiedCenter, { global: { stubs: {
        'el-tabs': { name: 'ElTabs', template: '<div><slot /></div>' },
        'el-tab-pane': { name: 'ElTabPane', props: ['name', 'label'], template: '<span>{{ label }}</span>' },
        'el-empty': { name: 'ElEmpty', template: '<div />' },
      } } })
      expect(wrapper.findAllComponents({ name: 'ElTabPane' }).map(tab => tab.props('name')))
        .toEqual(ADMIN_CENTER_SECTIONS[domain])
      await flushPromises()
      await vi.dynamicImportSettled()
      wrapper.unmount()
      navigation.route.meta.unifiedDomain = 'agents'
      navigation.route.query.section = 'agents'
    }, 20_000,
  )
  it('点击发布审批时留在治理中心路由，并切换到 releases', async () => {
    navigation.route.path = '/admin/governance'
    navigation.route.meta.unifiedDomain = 'agents'
    navigation.route.query.section = 'agents'
    navigation.push.mockClear()
    const wrapper = shallowMount(AdminUnifiedCenter, {
      global: {
        stubs: {
          'el-tabs': { name: 'ElTabs', template: '<div><slot /></div>' },
          'el-tab-pane': { name: 'ElTabPane', template: '<div />' },
          'el-empty': { name: 'ElEmpty', template: '<div />' },
        },
      },
    })

    wrapper.getComponent({ name: 'ElTabs' }).vm.$emit('tab-change', 'releases')

    expect(navigation.push).toHaveBeenCalledWith({
      path: '/admin/governance',
      query: { section: 'releases' },
    })
    await flushPromises()
    await vi.dynamicImportSettled()
    wrapper.unmount()
  })

  it('渗透执行核查只向最高管理员显示', async () => {
    navigation.route.path = '/admin/operations'
    navigation.route.meta.unifiedDomain = 'operations'
    navigation.route.query.section = 'pentest-evidence'
    const options = { global: { stubs: {
      'el-tabs': { name: 'ElTabs', template: '<div><slot /></div>' },
      'el-tab-pane': { name: 'ElTabPane', props: ['label', 'name'], template: '<span>{{ label }}</span>' },
      'el-empty': { name: 'ElEmpty', template: '<div />' },
    } } }
    navigation.superAdmin = false
    const ordinary = shallowMount(AdminUnifiedCenter, options)
    expect(ordinary.text()).not.toContain('渗透执行核查')
    expect(ordinary.get('.unified-center').attributes('data-xiaoling-section')).toBe('overview')
    await flushPromises()
    await vi.dynamicImportSettled()
    ordinary.unmount()
    navigation.superAdmin = true
    const administrator = shallowMount(AdminUnifiedCenter, options)
    expect(administrator.text()).toContain('渗透执行核查')
    expect(administrator.get('.unified-center').attributes('data-xiaoling-section')).toBe('pentest-evidence')
    await flushPromises()
    await vi.dynamicImportSettled()
    administrator.unmount()
    navigation.route.path = '/admin/governance'
    navigation.route.meta.unifiedDomain = 'agents'
    navigation.route.query.section = 'agents'
  })

  const domainPaths: Record<AdminCenterDomain, string> = {
    agents: '/admin/governance',
    operations: '/admin/operations',
    access: '/admin/access',
    platform: '/admin/platform',
  }
  function mountSection(domain: AdminCenterDomain, section: string) {
    navigation.route.path = domainPaths[domain]
    navigation.route.meta.unifiedDomain = domain
    navigation.route.query.section = section
    navigation.superAdmin = true
    return shallowMount(AdminUnifiedCenter, { global: { stubs: {
      'el-tabs': { name: 'ElTabs', template: '<div><slot /></div>' },
      'el-tab-pane': { name: 'ElTabPane', template: '<span />' },
      'el-empty': { name: 'ElEmpty', template: '<div />' },
    } } })
  }

  it('子页加载失败时保留同域返回，不跳转到另一个管理外壳', async () => {
    navigation.permissionFailure = new Error('permission chunk unavailable')
    navigation.push.mockClear()
    const wrapper = mountSection('access', 'permissions')
    try {
      expect(wrapper.get('.unified-state').attributes('data-state')).toBe('loading')
      await vi.dynamicImportSettled()
      await flushPromises()
      expect(wrapper.get('.unified-state').attributes('data-state')).toBe('error')
      expect(wrapper.get('[role="alert"]').text()).toBe('页面加载失败')
      await wrapper.get('.return-link').trigger('click')
      expect(navigation.push).toHaveBeenCalledWith({
        path: '/admin/access',
        query: { section: 'users' },
      })
    } finally {
      wrapper.unmount()
      navigation.permissionFailure = undefined
      vi.doUnmock('./PermissionList.vue')
    }
  })

  it('超时后重试可加载，导航区域保持可操作', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    let settleRole!: () => void
    navigation.roleGate = new Promise<void>((resolve) => { settleRole = resolve })
    const wrapper = mountSection('access', 'roles')
    try {
      expect(wrapper.get('.unified-state').attributes('data-state')).toBe('loading')
      await vi.advanceTimersByTimeAsync(12_000)
      expect(wrapper.get('.unified-state').attributes('data-state')).toBe('timeout')
      expect(wrapper.get('[role="alert"]').text()).toBe('页面加载超时')
      expect(wrapper.findComponent({ name: 'ElTabs' }).exists()).toBe(true)
      await wrapper.get('.state-actions button').trigger('click')
      expect(wrapper.get('.unified-state').attributes('data-state')).toBe('loading')
      settleRole()
      await vi.dynamicImportSettled()
      await flushPromises()
      expect(wrapper.find('.unified-state').exists()).toBe(false)
      expect(wrapper.find('role-manage-stub').exists()).toBe(true)
    } finally {
      wrapper.unmount()
      settleRole()
      navigation.roleGate = undefined
      vi.useRealTimers()
    }
  })

  it('切换子页后忽略旧分包迟到结果', async () => {
    let settleTools!: () => void
    navigation.toolsGate = new Promise<void>((resolve) => { settleTools = resolve })
    const wrapper = mountSection('operations', 'tools')
    try {
      await flushPromises()
      expect(wrapper.get('.unified-state').attributes('data-state')).toBe('loading')
      navigation.route.query.section = 'overview'
      await flushPromises()
      expect(wrapper.get('.unified-center').attributes('data-xiaoling-section')).toBe('overview')
      settleTools()
      await vi.dynamicImportSettled()
      await flushPromises()
      expect(wrapper.find('tool-governance-stub').exists()).toBe(false)
      expect(wrapper.find('admin-overview-stub').exists()).toBe(true)
    } finally {
      settleTools()
      navigation.toolsGate = undefined
      wrapper.unmount()
    }
  })

  it.each(Object.entries(ADMIN_CENTER_SECTIONS).flatMap(([domain, sections]) =>
    sections.map(section => [domain as AdminCenterDomain, section] as const),
  ))('%s/%s 直达正确子页，子页导入后结束占位', async (domain, section) => {
    const wrapper = mountSection(domain, section)
    expect(wrapper.get('.unified-center').attributes('data-xiaoling-page')).toBe(domainPaths[domain])
    expect(wrapper.get('.unified-center').attributes('data-xiaoling-section')).toBe(section)
    await vi.dynamicImportSettled()
    await flushPromises()
    expect(wrapper.find('.unified-state').exists()).toBe(false)
    expect(wrapper.find('.return-link').exists()).toBe(section !== ADMIN_CENTER_SECTIONS[domain][0])
    wrapper.unmount()
  }, 20_000)
})
