import { flushPromises, mount } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const api = vi.hoisted(() => ({
  listEnterpriseProjects: vi.fn(),
  listEnterpriseOwnedProjectCandidates: vi.fn(),
  bindEnterpriseProject: vi.fn(),
  listEnterpriseProjectGrants: vi.fn(),
  setEnterpriseProjectGrant: vi.fn(),
  revokeEnterpriseProjectGrant: vi.fn(),
}))
vi.mock('@/api/enterprise', () => api)
import EnterpriseProjects from './EnterpriseProjects.vue'

const props = {
  enterpriseId: 10, currentUserId: 1,
  groups: [
    { id: 11, enterprise_id: 10, name: '研发组', status: 'active', my_role: 'member' as const },
    { id: 12, enterprise_id: 10, name: '其他组', status: 'active', my_role: null },
    { id: 13, enterprise_id: 10, name: '暂停组', status: 'suspended', my_role: 'leader' as const },
  ],
}
const project = {
  project_id: 71, project_name: '研发项目', enterprise_id: 10, group_id: 11, group_name: '研发组',
  role: 'leader', can_manage: true,
}
const observerProject = { ...project, project_id: 72, project_name: '只读项目', role: 'viewer', can_manage: false }
const candidate = { project_id: 74, project_name: '待纳入项目' }
const member = { user_id: 82, display_name: '组内同事', role: null, is_group_member: true }
const outsider = { user_id: 83, display_name: '企业同事', role: null, is_group_member: false }

function mountProjects() {
  return mount(EnterpriseProjects, {
    props,
    global: { stubs: {
      'el-dialog': {
        props: ['modelValue', 'title'],
        template: '<div v-if="modelValue" role="dialog" :aria-label="title"><slot /><slot name="footer" /></div>',
      },
    } },
  })
}
beforeEach(() => {
  localStorage.setItem('review_token', 'session-a')
  Object.values(api).forEach(method => method.mockReset())
  api.listEnterpriseProjects.mockResolvedValue([project, observerProject])
  api.listEnterpriseOwnedProjectCandidates.mockResolvedValue({ items: [candidate], total: 1 })
  api.listEnterpriseProjectGrants.mockResolvedValue({ items: [member, outsider], total: 2 })
})

describe('企业项目', () => {
  it('按服务端项目权限展示成员入口，只为活动所属小组开放纳入', async () => {
    const wrapper = mountProjects()
    try {
      await flushPromises()
      expect(api.listEnterpriseProjects).toHaveBeenCalledWith(10, 'session-a')
      expect(wrapper.text()).toContain('只读项目')
      expect(wrapper.findAll('[data-action="project-grants"]')).toHaveLength(1)
      const bind = wrapper.get('[data-action="project-bind"]')
      await bind.trigger('click'); await flushPromises()
      expect(wrapper.get('[role="dialog"]').attributes('aria-label')).toBe('纳入项目')
      expect(wrapper.get('#project-bind-group').text()).toContain('研发组')
      expect(wrapper.get('#project-bind-group').text()).not.toContain('其他组')
      expect(wrapper.get('#project-bind-group').text()).not.toContain('暂停组')
      await wrapper.setProps({ groups: props.groups.slice(1) })
      expect(wrapper.find('[data-action="project-bind"]').exists()).toBe(false)
      expect(wrapper.find('[role="dialog"]').exists()).toBe(false)
    } finally { wrapper.unmount() }
  })

  it('在同一弹窗选择项目和小组，防止并发提交，成功后刷新目录', async () => {
    let finish!: (value: unknown) => void
    api.bindEnterpriseProject.mockReturnValue(new Promise(resolve => { finish = resolve }))
    const wrapper = mountProjects()
    try {
      await flushPromises()
      await wrapper.get('[data-action="project-bind"]').trigger('click'); await flushPromises()
      expect(api.listEnterpriseOwnedProjectCandidates).toHaveBeenCalledWith(10,
        expect.objectContaining({ offset: 0 }), 'session-a')
      const dialog = wrapper.get('[role="dialog"]')
      expect(dialog.text()).toContain('默认审查权限')
      await dialog.get('#project-bind-project').setValue('74')
      await dialog.get('#project-bind-group').setValue('11')
      await dialog.get('#enterprise-project-bind').trigger('submit')
      await dialog.get('#enterprise-project-bind').trigger('submit')
      expect(api.bindEnterpriseProject).toHaveBeenCalledExactlyOnceWith(10, { project_id: 74, group_id: 11 }, 'session-a')
      api.listEnterpriseProjects.mockResolvedValue([project, { ...project, ...candidate }])
      finish({}); await flushPromises()
      expect(wrapper.find('[role="dialog"]').exists()).toBe(false)
      expect(wrapper.text()).toContain('待纳入项目')
    } finally { wrapper.unmount() }
  })

  it('权限保存和撤销后重读具名名单，同组成员恢复默认审查', async () => {
    const wrapper = mountProjects()
    try {
      await flushPromises()
      await wrapper.get('[data-action="project-grants"]').trigger('click'); await flushPromises()
      expect(api.listEnterpriseProjectGrants).toHaveBeenCalledWith(10, 71,
        expect.objectContaining({ offset: 0 }), 'session-a')
      const dialog = wrapper.get('[role="dialog"]')
      expect(dialog.text()).toContain('组内同事')
      expect(dialog.text()).toContain('企业同事')
      expect(dialog.text()).toContain('组内默认审查')
      expect(dialog.text()).toContain('未授予项目权限')
      await dialog.get('[data-grant-role="82"]').setValue('editor')
      api.listEnterpriseProjectGrants.mockResolvedValue({ items: [{ ...member, role: 'editor' }, outsider], total: 2 })
      await dialog.get('[data-grant-save="82"]').trigger('click'); await flushPromises()
      expect(api.setEnterpriseProjectGrant).toHaveBeenCalledExactlyOnceWith(10, 71, 82, 'editor', 'session-a')
      expect(dialog.get('[data-grant-current="82"]').text()).toContain('编辑')
      api.listEnterpriseProjectGrants.mockResolvedValue({ items: [member, outsider], total: 2 })
      await dialog.get('[data-grant-revoke="82"]').trigger('click'); await flushPromises()
      expect(api.revokeEnterpriseProjectGrant).toHaveBeenCalledExactlyOnceWith(10, 71, 82, 'session-a')
      expect(dialog.get('[data-grant-current="82"]').text()).toBe('组内默认审查')
      expect(dialog.find('[data-grant-revoke="82"]').exists()).toBe(false)
    } finally { wrapper.unmount() }
  })

  it('切换企业后忽略旧弹窗名单，拒绝重复提交旧作用域权限', async () => {
    let finish!: (value: unknown) => void
    api.listEnterpriseProjectGrants.mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
    const wrapper = mountProjects()
    try {
      await flushPromises()
      await wrapper.get('[data-action="project-grants"]').trigger('click')
      api.listEnterpriseProjects.mockResolvedValue([])
      await wrapper.setProps({ enterpriseId: 20, currentUserId: 2 }); await flushPromises()
      finish({ items: [member], total: 1 }); await flushPromises()
      expect(wrapper.find('[role="dialog"]').exists()).toBe(false)
      expect(wrapper.text()).not.toContain('组内同事')
      expect(wrapper.text()).not.toContain('研发项目')
      expect(api.setEnterpriseProjectGrant).not.toHaveBeenCalled()
      expect(api.listEnterpriseProjects).toHaveBeenLastCalledWith(20, 'session-a')
    } finally { wrapper.unmount() }
  })

  it('凭据直接切换时清除旧项目和迟到的权限列表', async () => {
    let finish!: (value: unknown) => void
    api.listEnterpriseProjectGrants.mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
    const wrapper = mountProjects()
    try {
      await flushPromises()
      await wrapper.get('[data-action="project-grants"]').trigger('click')
      localStorage.setItem('review_token', 'session-b')
      window.dispatchEvent(new StorageEvent('storage', { key: 'review_token' }))
      finish({ items: [member], total: 1 }); await flushPromises()
      expect(wrapper.find('[role="dialog"]').exists()).toBe(false)
      expect(wrapper.text()).not.toContain('组内同事')
      expect(wrapper.text()).not.toContain('研发项目')
      expect(wrapper.text()).toContain('登录状态已变化')
    } finally { wrapper.unmount() }
  })

  it('责任组组长被降级后立即隐藏旧名单，按服务端重读项目管理权', async () => {
    const wrapper = mountProjects()
    try {
      await wrapper.setProps({ groups: [{ ...props.groups[0]!, my_role: 'leader' }] })
      await flushPromises()
      await wrapper.get('[data-action="project-grants"]').trigger('click'); await flushPromises()
      expect(wrapper.text()).toContain('组内同事')
      api.listEnterpriseProjects.mockResolvedValue([{ ...project, can_manage: false, role: 'reviewer' }])
      await wrapper.setProps({ groups: [props.groups[0]!] }); await flushPromises()
      expect(wrapper.find('[role="dialog"]').exists()).toBe(false)
      expect(wrapper.text()).not.toContain('组内同事')
      expect(wrapper.text()).toContain('研发项目')
      expect(wrapper.find('[data-action="project-grants"]').exists()).toBe(false)
    } finally { wrapper.unmount() }
  })

  it('授权被拒绝时关闭旧弹窗并重新核验项目，保留仍有权限的企业目录', async () => {
    api.setEnterpriseProjectGrant.mockRejectedValue({ code: 40300 })
    const wrapper = mountProjects()
    try {
      await flushPromises()
      await wrapper.get('[data-action="project-grants"]').trigger('click'); await flushPromises()
      await wrapper.get('[data-grant-role="82"]').setValue('reviewer')
      api.listEnterpriseProjects.mockResolvedValue([{ ...project, can_manage: false }])
      await wrapper.get('[data-grant-save="82"]').trigger('click'); await flushPromises()
      expect(wrapper.find('[role="dialog"]').exists()).toBe(false)
      expect(wrapper.text()).toContain('研发项目')
      expect(wrapper.text()).toContain('项目权限已变化')
      expect(wrapper.find('[data-action="project-grants"]').exists()).toBe(false)
      expect(wrapper.emitted('access-lost')).toBeUndefined()
    } finally { wrapper.unmount() }
  })

  it('企业成员权限撤销时清除可见项目并通知企业空间', async () => {
    const wrapper = mountProjects()
    try {
      await flushPromises()
      expect(wrapper.text()).toContain('研发项目')
      api.listEnterpriseProjects.mockRejectedValue({ code: 40300 })
      await wrapper.get('[data-action="project-refresh"]').trigger('click'); await flushPromises()
      expect(wrapper.text()).not.toContain('研发项目')
      expect(wrapper.emitted('access-lost')).toHaveLength(1)
    } finally { wrapper.unmount() }
  })
})
