import { flushPromises, shallowMount, type VueWrapper } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const rbacApi = vi.hoisted(() => ({
  listRoles: vi.fn(),
  updateRole: vi.fn(),
  listPermissions: vi.fn(),
  fetchRolePermissions: vi.fn(),
  assignRolePermissions: vi.fn(),
  fetchRoleDataScope: vi.fn(),
  updateRoleDataScope: vi.fn(),
}))
const projectApi = vi.hoisted(() => ({ getProjects: vi.fn() }))
const messages = vi.hoisted(() => ({ success: vi.fn(), warning: vi.fn(), error: vi.fn() }))

vi.mock('@/api/rbac', () => rbacApi)
vi.mock('@/api/project', () => projectApi)
vi.mock('element-plus/es/components/message/index', () => ({ ElMessage: messages }))

import RoleManage from './RoleManage.vue'

const role = {
  id: 10,
  code: 'reviewer',
  name: '评审员',
  description: '代码评审',
  status: 'active',
  sort: 100,
  is_builtin: false,
}

function mountRoleManage(): VueWrapper {
  return shallowMount(RoleManage, {
    global: {
      stubs: {
        'el-button': true,
        'el-card': true,
        'el-alert': { props: ['title'], template: '<div role="alert">{{ title }}<slot /></div>' },
        'el-dialog': true,
        'el-drawer': true,
        'el-form': true,
        'el-form-item': true,
        'el-input': true,
        'el-option': true,
        'el-radio': true,
        'el-radio-group': true,
        'el-select': true,
        'el-table': true,
        'el-table-column': { template: '<div />' },
        'el-tag': true,
        'el-tree': true,
      },
      directives: { loading: () => undefined },
    },
  })
}

function setupState(wrapper: VueWrapper): Record<string, any> {
  return (wrapper.vm as unknown as { $: { setupState: Record<string, any> } }).$.setupState
}

beforeEach(() => {
  vi.clearAllMocks()
  rbacApi.listRoles.mockResolvedValue([role])
  rbacApi.fetchRoleDataScope.mockResolvedValue({
    id: 1,
    role_id: role.id,
    scope_type: 'custom',
    project_ids: [22],
  })
  projectApi.getProjects.mockResolvedValue({
    items: [{ id: 22, project_name: '现有项目' }],
    total: 1,
    page: 1,
    page_size: 100,
    pages: 1,
  })
})

describe('RoleManage list', () => {
  it('shows a recoverable error and loads the role list on retry', async () => {
    rbacApi.listRoles.mockRejectedValueOnce({ code: 50300 })
    const wrapper = mountRoleManage()
    await flushPromises()

    expect(wrapper.get('[role="alert"]').text()).toContain('角色列表加载失败')
    expect(setupState(wrapper).roles).toEqual([])

    await wrapper.get('[aria-label="刷新角色列表"]').trigger('click')
    await flushPromises()

    expect(wrapper.find('[role="alert"]').exists()).toBe(false)
    expect(setupState(wrapper).roles).toEqual([role])
    expect(rbacApi.listRoles).toHaveBeenCalledTimes(2)
    wrapper.unmount()
  })

  it('keeps the saved role when an older refresh finishes last', async () => {
    const wrapper = mountRoleManage()
    await flushPromises()
    const state = setupState(wrapper)
    let resolveOlderRead!: (roles: typeof role[]) => void
    const olderRead = new Promise<typeof role[]>(resolve => { resolveOlderRead = resolve })
    const savedRole = { ...role, description: '更新后的说明' }
    rbacApi.listRoles.mockReturnValueOnce(olderRead).mockResolvedValueOnce([savedRole])
    rbacApi.updateRole.mockResolvedValueOnce(savedRole)

    await wrapper.get('[aria-label="刷新角色列表"]').trigger('click')
    state.onEdit(role)
    await flushPromises()
    state.formData.description = savedRole.description
    state.formRef = { validate: vi.fn().mockResolvedValue(true) }
    await state.onConfirmForm()
    await flushPromises()
    resolveOlderRead([role])
    await flushPromises()

    expect(rbacApi.listRoles).toHaveBeenCalledTimes(3)
    expect(state.roles).toEqual([savedRole])
    wrapper.unmount()
  })
})

describe('RoleManage data scope', () => {
  it('统一 reviewer 固定角色的展示名称，同时保留其他角色的服务端名称', async () => {
    const wrapper = mountRoleManage()
    await flushPromises()

    const state = setupState(wrapper)
    expect(state.roleNameText(role)).toBe('审查员')
    expect(state.roleNameText({ ...role, code: 'user', name: '普通用户' })).toBe('普通用户')
    state.onEdit(role)
    expect(state.formData.name).toBe('审查员')
    expect(state.roleNameForSave(role, state.formData.name)).toBe('评审员')
    expect(state.roleNameForSave(role, '安全审查员')).toBe('安全审查员')

    wrapper.unmount()
  })

  it('loads the saved scope before allowing edits instead of overwriting defaults', async () => {
    const wrapper = mountRoleManage()
    await flushPromises()

    const state = setupState(wrapper)
    await state.onSetDataScope(role)
    await flushPromises()

    expect(rbacApi.fetchRoleDataScope).toHaveBeenCalledWith(role.id)
    expect(projectApi.getProjects).toHaveBeenCalledWith({ page: 1, page_size: 100 })
    expect(state.scopeForm.scope_type).toBe('custom')
    expect(state.scopeForm.project_ids).toEqual([22])
    expect(rbacApi.updateRoleDataScope).not.toHaveBeenCalled()

    wrapper.unmount()
  })

  it('loads later project pages so custom scopes can select projects beyond the first 100', async () => {
    projectApi.getProjects.mockImplementation(({ page }: { page: number }) => {
      if (page === 1) {
        return Promise.resolve({
          items: Array.from({ length: 100 }, (_, index) => ({
            id: index + 1,
            project_name: `项目${index + 1}`,
          })),
          total: 101,
          page: 1,
          page_size: 100,
          pages: 2,
        })
      }
      return Promise.resolve({
        items: [{ id: 101, project_name: '第 101 个项目' }],
        total: 101,
        page: 2,
        page_size: 100,
        pages: 2,
      })
    })
    rbacApi.fetchRoleDataScope.mockResolvedValueOnce({
      id: 1,
      role_id: role.id,
      scope_type: 'custom',
      project_ids: [101],
    })

    const wrapper = mountRoleManage()
    await flushPromises()
    const state = setupState(wrapper)
    await state.onSetDataScope(role)
    await flushPromises()

    expect(projectApi.getProjects).toHaveBeenNthCalledWith(1, { page: 1, page_size: 100 })
    expect(projectApi.getProjects).toHaveBeenNthCalledWith(2, { page: 2, page_size: 100 })
    expect(state.projectOptions).toHaveLength(101)
    expect(state.projectOptions.at(-1)).toEqual({ id: 101, project_name: '第 101 个项目' })
    expect(state.scopeForm.project_ids).toEqual([101])
    expect(state.scopeDialogVisible).toBe(true)

    wrapper.unmount()
  })

  it('rejects incomplete project pagination instead of showing a partial data-scope list', async () => {
    projectApi.getProjects.mockResolvedValueOnce({
      items: Array.from({ length: 100 }, (_, index) => ({ id: index + 1, project_name: `项目${index + 1}` })),
      total: 101,
      page: 1,
      page_size: 100,
      pages: 2,
    })
    projectApi.getProjects.mockResolvedValueOnce({
      items: [],
      total: 101,
      page: 2,
      page_size: 100,
      pages: 2,
    })

    const wrapper = mountRoleManage()
    await flushPromises()
    const state = setupState(wrapper)
    await state.onSetDataScope(role)
    await flushPromises()

    expect(projectApi.getProjects).toHaveBeenNthCalledWith(2, { page: 2, page_size: 100 })
    expect(state.scopeDialogVisible).toBe(false)
    expect(state.projectOptions).toEqual([])
    expect(messages.error).toHaveBeenCalledWith('数据范围加载失败')

    wrapper.unmount()
  })

  it('rejects project pages whose declared total changes while loading', async () => {
    projectApi.getProjects.mockResolvedValueOnce({
      items: Array.from({ length: 100 }, (_, index) => ({ id: index + 1, project_name: `项目${index + 1}` })),
      total: 101,
      page: 1,
      page_size: 100,
      pages: 2,
    })
    projectApi.getProjects.mockResolvedValueOnce({
      items: [{ id: 101, project_name: '第 101 个项目' }],
      total: 102,
      page: 2,
      page_size: 100,
      pages: 2,
    })

    const wrapper = mountRoleManage()
    await flushPromises()
    const state = setupState(wrapper)
    await state.onSetDataScope(role)
    await flushPromises()

    expect(state.scopeDialogVisible).toBe(false)
    expect(state.projectOptions).toEqual([])
    expect(messages.error).toHaveBeenCalledWith('数据范围加载失败')
    wrapper.unmount()
  })

  it('rejects duplicate projects across pages', async () => {
    projectApi.getProjects.mockResolvedValueOnce({
      items: Array.from({ length: 100 }, (_, index) => ({ id: index + 1, project_name: `项目${index + 1}` })),
      total: 101,
      page: 1,
      page_size: 100,
      pages: 2,
    })
    projectApi.getProjects.mockResolvedValueOnce({
      items: [{ id: 100, project_name: '重复项目' }],
      total: 101,
      page: 2,
      page_size: 100,
      pages: 2,
    })

    const wrapper = mountRoleManage()
    await flushPromises()
    const state = setupState(wrapper)
    await state.onSetDataScope(role)
    await flushPromises()

    expect(state.scopeDialogVisible).toBe(false)
    expect(state.projectOptions).toEqual([])
    expect(messages.error).toHaveBeenCalledWith('数据范围加载失败')
    wrapper.unmount()
  })

  it('closes the dialog and reports an error when the saved scope cannot load', async () => {
    rbacApi.fetchRoleDataScope.mockRejectedValueOnce(new Error('failed'))
    const wrapper = mountRoleManage()
    await flushPromises()

    const state = setupState(wrapper)
    await state.onSetDataScope(role)
    await flushPromises()

    expect(state.scopeDialogVisible).toBe(false)
    expect(messages.error).toHaveBeenCalledWith('数据范围加载失败')

    wrapper.unmount()
  })
})

describe('RoleManage 权限分配失败保护', () => {
  it.each([
    ['权限目录返回空列表', () => rbacApi.listPermissions.mockResolvedValueOnce([])],
    ['权限目录读取失败', () => rbacApi.listPermissions.mockRejectedValueOnce(new Error('network'))],
    ['角色权限读取失败', () => {
      rbacApi.listPermissions.mockResolvedValueOnce([{ id: 1, module: 'project', code: 'project:view', name: '查看项目' }])
      rbacApi.fetchRolePermissions.mockRejectedValueOnce(new Error('network'))
    }],
  ])('当%s时不得把空权限提交成覆盖更新', async (_label, prepareFailure) => {
    rbacApi.fetchRolePermissions.mockReset()
    prepareFailure()
    const wrapper = mountRoleManage()
    await flushPromises()

    const state = setupState(wrapper)
    await state.onAssignPermissions(role).catch(() => undefined)
    expect(state.permissionDataReady).toBe(false)
    state.permTreeRef = {
      getCheckedKeys: vi.fn(() => []),
      getHalfCheckedKeys: vi.fn(() => []),
      setCheckedKeys: vi.fn(),
    }
    await state.onConfirmPermissions()

    expect(rbacApi.assignRolePermissions).not.toHaveBeenCalled()
    expect(messages.error).toHaveBeenCalled()
    wrapper.unmount()
  })
})
