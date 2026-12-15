import { mount } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { nextTick, ref } from 'vue'
import { adminAssistantUnreadKey } from '@/utils/assistantSurface'

const harness = vi.hoisted(() => ({
  permission: true,
  agentPermission: true,
  role: 'user',
  activeSpace: 'personal',
  enterpriseMember: false,
  push: vi.fn(),
  replace: vi.fn(),
}))

vi.mock('@/api/avatar', () => ({ fetchAvatarBlob: async () => null }))

vi.mock('vue-router', () => ({
  useRoute: () => ({ path: '/dashboard', matched: [], meta: { title: '工作台' } }),
  useRouter: () => ({
    push: harness.push,
    replace: harness.replace,
    resolve: ({ path }: { path: string }) => ({
      matched: [{}],
      meta: path === '/agents'
        ? { permissions: ['agent:view', 'agent_asset:create'] }
        : path.startsWith('/remote-pentests') ? { permissions: ['pentest:view'] }
          : ['/forum', '/knowledge', '/usage'].includes(path) ? { workspace: 'personal' } : {},
    }),
  }),
}))

vi.mock('@/stores/user', () => ({
  useUserStore: () => ({
    get profile() { return { id: 7, role: harness.role } },
    token: 'token',
    displayName: '普通成员',
    isAdmin: () => harness.role === 'admin' || harness.role === 'super_admin',
    isSuperAdmin: () => harness.role === 'super_admin',
    hasRole: (role: string) => role === harness.role,
    hasPermission: (code: string) => code === 'agent:chat' ? harness.agentPermission : harness.permission,
    logout: vi.fn(),
  }),
}))

vi.mock('@/stores/workspace', () => ({
  getActiveWorkspaceMode: () => harness.activeSpace,
  useWorkspaceStore: () => ({
    activeSpace: harness.activeSpace,
    get hasEnterpriseMembership() { return harness.enterpriseMember },
  }),
}))

import AppHeader from './AppHeader.vue'

function mountHeader(openAgentChat = vi.fn(), adminUnread = ref(0)) {
  return mount(AppHeader, {
    global: {
      provide: { openAgentChat, [adminAssistantUnreadKey as symbol]: adminUnread },
      stubs: {
        'el-icon': true,
        'el-dialog': { template: '<section><slot /></section>' },
        'el-input': true,
        'el-dropdown': { template: '<div><slot /><slot name="dropdown" /></div>' },
        'el-dropdown-menu': { template: '<div><slot /></div>' },
        'el-dropdown-item': { template: '<button><slot /></button>' },
      },
    },
  })
}

describe('AppHeader navigation visibility', () => {
  it('管理员未读提醒跟随共享状态显示在唯一入口', async () => {
    harness.role = 'admin'
    const unread = ref(2)
    const wrapper = mountHeader(vi.fn(), unread)
    expect(wrapper.find('.agent-trigger .assistant-unread').exists()).toBe(true)
    unread.value = 0
    await nextTick()
    expect(wrapper.find('.agent-trigger .assistant-unread').exists()).toBe(false)
    wrapper.unmount()
    harness.role = 'user'
    const userHeader = mountHeader(vi.fn(), ref(2))
    expect(userHeader.find('.agent-trigger .assistant-unread').exists()).toBe(false)
    userHeader.unmount()
  })
  beforeEach(() => {
    harness.permission = true
    harness.agentPermission = true
    harness.role = 'user'
    harness.activeSpace = 'personal'
    harness.enterpriseMember = false
    harness.push.mockReset()
    harness.replace.mockReset()
  })

  it('uses the same permission gate for the merged Agent workspace search result', () => {
    harness.role = 'reviewer'
    harness.permission = false
    expect(mountHeader().text()).not.toContain('Agent 工作台')

    harness.permission = true
    expect(mountHeader().text()).toContain('Agent 工作台')
  })

  it('普通用户和审查员使用同一个 Agent 工作台入口', () => {
    harness.role = 'user'
    harness.permission = true
    expect(mountHeader().text()).toContain('Agent 工作台')

    harness.role = 'reviewer'
    expect(mountHeader().text()).toContain('Agent 工作台')
  })

  it('renders accessible top navigation with active underline state', () => {
    const wrapper = mountHeader()
    const dashboard = wrapper.get('.header-nav-item[data-route="/dashboard"]')

    expect(dashboard.classes()).toContain('is-active')
    expect(dashboard.attributes('aria-current')).toBe('page')
    expect(wrapper.get('.agent-trigger').attributes('aria-label')).toBe('打开小菱助手')
    expect(wrapper.get('.agent-trigger .prismling')).toBeTruthy()
    expect(wrapper.find('#roundtable-header-slot').exists()).toBe(false)
    expect(wrapper.find('[aria-label="打开圆桌讨论"]').exists()).toBe(false)
  })

  it('功能导航包含问题追踪、代码沙箱和个人中心', () => {
    const wrapper = mountHeader()
    const items = (wrapper.vm as any).searchItems as Array<{ title: string; path?: string }>
    expect(items).toEqual(expect.arrayContaining([
      expect.objectContaining({ title: '问题追踪', path: '/issues' }),
      expect.objectContaining({ title: '代码沙箱', path: '/sandboxes' }),
      expect.objectContaining({ title: '个人中心', path: '/profile' }),
    ]))
    wrapper.unmount()
  })

  it.each([
    ['user', 'personal'], ['reviewer', 'personal'], ['user', 'enterprise'], ['reviewer', 'enterprise'],
  ])('账号 %s 在 %s 空间可通过功能导航找到自己的钱包', (role, space) => {
    harness.role = role
    harness.activeSpace = space
    const wrapper = mountHeader()
    const items = (wrapper.vm as any).searchItems as Array<{ title: string; path?: string }>
    expect(items.filter((item) => item.path === '/billing')).toEqual([
      expect.objectContaining({ title: '我的钱包' }),
    ])
    wrapper.unmount()
  })

  it('企业空间功能导航不显示个人论坛与个人知识库', () => {
    harness.activeSpace = 'enterprise'
    const wrapper = mountHeader()
    const items = (wrapper.vm as any).searchItems as Array<{ path?: string }>
    expect(items.some((item) => item.path === '/forum')).toBe(false)
    expect(items.some((item) => item.path === '/knowledge')).toBe(false)
    wrapper.unmount()
  })

  it('企业成员账号在个人页面模式下也不显示公开论坛导航', () => {
    harness.enterpriseMember = true
    harness.activeSpace = 'personal'
    const wrapper = mountHeader()
    const items = (wrapper.vm as any).searchItems as Array<{ path?: string }>

    expect(items.some((item) => item.path === '/forum')).toBe(false)
    wrapper.unmount()
  })

  it('功能导航包含“远程网站评估”，普通用户、审查员和管理员都能搜到', () => {
    for (const role of ['user', 'reviewer', 'admin', 'super_admin']) {
      harness.role = role
      const wrapper = mountHeader()
      const items = (wrapper.vm as any).searchItems as Array<{ title: string; path?: string; description: string }>
      const entry = items.find((item) => item.path === '/remote-pentests')
      expect(entry, role).toBeDefined()
      expect(entry!.title).toBe('远程网站评估')
      expect(entry!.description).toContain('授权')
      wrapper.unmount()
    }
  })

  it('缺少 pentest:view 权限时功能导航不出现远程网站评估', () => {
    harness.role = 'user'
    harness.permission = false
    const wrapper = mountHeader()
    const items = (wrapper.vm as any).searchItems as Array<{ path?: string }>
    expect(items.some((item) => item.path === '/remote-pentests')).toBe(false)
  })

  it('缺少 agent:chat 时不显示小菱按钮和搜索入口', () => {
    harness.agentPermission = false
    const wrapper = mountHeader()

    expect(wrapper.find('.agent-trigger').exists()).toBe(false)
    expect(wrapper.text()).not.toContain('小菱助手')
  })

  it('使用小菱作为顶栏 Agent 助手的主入口名称', () => {
    expect(mountHeader().get('.agent-trigger').text()).toContain('小菱助手')
  })

  it('顶栏小菱按钮可以打开助手面板', async () => {
    const openAgentChat = vi.fn()
    const wrapper = mountHeader(openAgentChat)

    await wrapper.get('.agent-trigger').trigger('click')

    expect(openAgentChat).toHaveBeenCalledOnce()
  })

  it('审查员拥有项目权限时不被静态角色规则误隐藏', () => {
    harness.role = 'reviewer'
    const wrapper = mountHeader()

    expect(wrapper.find('[data-route="/projects"]').exists()).toBe(true)
  })

  it('命令面板按 superAdmin 过滤费率入口并支持方向键与回车直达', async () => {
    window.localStorage.removeItem('prism.header.recentCommands')
    harness.role = 'admin'
    const adminHeader = mountHeader()
    expect(((adminHeader.vm as any).searchItems as Array<{ path?: string }>).some(i => i.path === '/admin/billing-pricing')).toBe(false)
    adminHeader.unmount()

    harness.role = 'super_admin'
    const superHeader = mountHeader()
    expect(((superHeader.vm as any).searchItems as Array<{ path?: string }>).some(i => i.path === '/admin/billing-pricing')).toBe(true)
    await superHeader.get('.search-trigger').trigger('click')
    const panel = superHeader.get('.command-panel')
    await panel.trigger('keydown', { key: 'ArrowDown' })
    expect((superHeader.vm as any).activeCommandIndex).toBe(1)
    await panel.trigger('keydown', { key: 'Enter' })
    expect(harness.push).toHaveBeenCalledOnce()
    superHeader.unmount()
    window.localStorage.removeItem('prism.header.recentCommands')
  })

  it('管理员命令面板过滤代码沙箱与发起审查，企业成员在个人空间仍可直达协同群且支持切换演示模式', async () => {
    window.localStorage.clear()
    harness.role = 'admin'
    const adminHeader = mountHeader()
    const adminItems = (adminHeader.vm as any).searchItems as Array<{ path?: string }>
    expect(adminItems.some((i) => i.path === '/sandboxes')).toBe(false)
    expect(adminItems.some((i) => i.path === '/reviews/start')).toBe(false)
    expect(adminItems.some((i) => i.path === '/butler-council')).toBe(true)
    adminHeader.unmount()

    harness.role = 'user'
    harness.enterpriseMember = true
    harness.activeSpace = 'personal'
    const entHeader = mountHeader()
    const entItems = (entHeader.vm as any).searchItems as Array<{ path?: string; action?: string }>
    expect(entItems.some((i) => i.path === '/butler-council')).toBe(true)
    const cursorAction = entItems.find((i) => i.action === 'cursor_mode')!
    expect(cursorAction).toBeDefined()
    expect((entHeader.vm as any).commandStatusTag(cursorAction)).toBe('当前：视觉演示')
    ;(entHeader.vm as any).runSearchItem(cursorAction)
    expect(window.localStorage.getItem('prism:butler:prefs')).toContain('"silent"')
    expect((entHeader.vm as any).commandStatusTag(cursorAction)).toBe('当前：静默快执')
    entHeader.unmount()
    window.localStorage.clear()
  })
})
