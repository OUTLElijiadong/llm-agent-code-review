import { flushPromises, mount, shallowMount } from '@vue/test-utils'
import ElementPlus from 'element-plus'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const permissionState = vi.hoisted(() => ({ importAllowed: false, createAllowed: false, updateAllowed: false, deleteAllowed: false }))
const routerState = vi.hoisted(() => ({ push: vi.fn() }))
const messageBox = vi.hoisted(() => ({ confirm: vi.fn() }))
const projectApi = vi.hoisted(() => ({
  getProjects: vi.fn(),
  deleteProject: vi.fn(),
  createProject: vi.fn(),
  updateProject: vi.fn(),
  queueRemoteProjectImport: vi.fn(),
  getRemoteProjectImport: vi.fn(),
  cancelRemoteProjectImport: vi.fn(),
}))

vi.mock('@/stores/user', () => ({
  useUserStore: () => ({
    hasPermission: (code: string) => {
      if (code === 'project:import') return permissionState.importAllowed
      if (code === 'project:create') return permissionState.createAllowed
      if (code === 'project:update') return permissionState.updateAllowed
      if (code === 'project:delete') return permissionState.deleteAllowed
      return false
    },
  }),
}))
vi.mock('vue-router', () => ({ useRouter: () => routerState }))
vi.mock('@/api/project', () => projectApi)
vi.mock('@/api/codeFile', () => ({ uploadFolder: vi.fn() }))
vi.mock('element-plus/es/components/message-box/index', () => ({
  ElMessageBox: messageBox,
}))
vi.mock('element-plus/es/components/message/index', () => ({
  ElMessage: { success: vi.fn(), info: vi.fn(), warning: vi.fn(), error: vi.fn() },
}))

import ProjectList from './ProjectList.vue'

const ButtonStub = {
  inheritAttrs: false,
  template: '<button v-bind="$attrs"><slot /></button>',
}
const GenericStub = { template: '<div><slot /></div>' }

function mountProjectList() {
  return shallowMount(ProjectList, {
    global: {
      stubs: {
        'el-button': ButtonStub,
        'el-input': GenericStub,
        'el-option': { props: ['label', 'value'], template: '<option :value="value">{{ label }}</option>' },
        'el-select': { props: ['modelValue'], emits: ['update:modelValue'], template: `<select v-bind="$attrs" :value="modelValue" @change="$emit('update:modelValue', $event.target.value)"><slot /></select>` },
        PrismOptionsDialog: { props: ['modelValue'], emits: ['update:modelValue'], template: `<section v-if="modelValue" class="options-dialog-stub" @keydown.esc="$emit('update:modelValue', false)"><slot /><slot name="footer" /></section>` },
        'el-pagination': GenericStub,
        'el-form-item': GenericStub,
        'el-form': GenericStub,
        'el-alert': GenericStub,
        'el-dialog': GenericStub,
        'el-tooltip': GenericStub,
        'el-checkbox': GenericStub,
        ProjectForm: true,
        EmptyState: true,
      },
      directives: { loading: {} },
    },
  })
}

beforeEach(() => {
  permissionState.importAllowed = false
  permissionState.createAllowed = false
  permissionState.updateAllowed = false
  permissionState.deleteAllowed = false
  routerState.push.mockReset()
  messageBox.confirm.mockReset()
  projectApi.deleteProject.mockReset()
  projectApi.getProjects.mockReset().mockResolvedValue({ items: [], total: 0 })
  projectApi.queueRemoteProjectImport.mockReset()
  projectApi.getRemoteProjectImport.mockReset()
  projectApi.cancelRemoteProjectImport.mockReset()
  window.localStorage.clear()
  projectApi.getProjects.mockResolvedValue({ items: [], total: 0 })
})

describe('ProjectList remote import permission', () => {
  it('不向缺少 project:import 权限的只读角色显示远程导入', async () => {
    const wrapper = mountProjectList()
    await flushPromises()

    expect(wrapper.find('[data-testid="remote-import-button"]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('向具备 project:import 权限的普通用户显示远程导入', async () => {
    permissionState.importAllowed = true
    const wrapper = mountProjectList()
    await flushPromises()

    expect(wrapper.find('[data-testid="remote-import-button"]').exists()).toBe(true)
    wrapper.unmount()
  })
})

describe('ProjectList create permission', () => {
  it('缺少 project:create 时隐藏创建入口且处理器不打开表单', async () => {
    const wrapper = mountProjectList()
    await flushPromises()

    expect(wrapper.find('[data-testid="create-project-button"]').exists()).toBe(false)
    ;(wrapper.vm as any).handleCreate()
    expect((wrapper.vm as any).formVisible).toBe(false)
    wrapper.unmount()
  })

  it('具备 project:create 时显示创建入口', async () => {
    permissionState.createAllowed = true
    const wrapper = mountProjectList()
    await flushPromises()

    expect(wrapper.find('[data-testid="create-project-button"]').exists()).toBe(true)
    wrapper.unmount()
  })
})

describe('ProjectList 筛选与视图', () => {
  it('在弹窗中应用语言、状态与视图，筛选一次请求且重置页码', async () => {
    const wrapper = mountProjectList()
    await flushPromises()
    ;(wrapper.vm as any).page = 3
    await wrapper.get('[data-testid="project-options"]').trigger('click')
    await wrapper.get('select[aria-label="项目语言"]').setValue('python')
    await wrapper.get('select[aria-label="项目状态"]').setValue('archived')
    await wrapper.get('[data-testid="project-view-table"]').trigger('click')
    expect(projectApi.getProjects).toHaveBeenCalledTimes(1)
    expect(wrapper.find('.card-grid').isVisible()).toBe(true)
    await wrapper.get('[data-testid="project-options-apply"]').trigger('click')
    await flushPromises()
    expect(projectApi.getProjects).toHaveBeenCalledTimes(2)
    expect(projectApi.getProjects).toHaveBeenLastCalledWith({ page: 1, page_size: 10, language: 'python', status: 'archived' })
    expect(wrapper.find('.table-card').isVisible()).toBe(true)
    expect(wrapper.get('[data-testid="project-filter-summary"]').text()).toContain('Python')
    expect(wrapper.get('[data-testid="project-filter-summary"]').text()).toContain('归档')
    wrapper.unmount()
  })

  it('取消和 Escape 放弃草稿，重开保留已应用条件且不请求', async () => {
    const wrapper = mountProjectList()
    await flushPromises()
    await wrapper.get('[data-testid="project-options"]').trigger('click')
    await wrapper.get('select[aria-label="项目语言"]').setValue('python')
    await wrapper.get('[data-testid="project-view-table"]').trigger('click')
    await wrapper.get('[data-testid="project-options-cancel"]').trigger('click')
    expect(projectApi.getProjects).toHaveBeenCalledTimes(1)
    expect(wrapper.find('.card-grid').isVisible()).toBe(true)
    await wrapper.get('[data-testid="project-options"]').trigger('click')
    expect((wrapper.get('select[aria-label="项目语言"]').element as HTMLSelectElement).value).toBe('')
    await wrapper.get('select[aria-label="项目状态"]').setValue('active')
    await wrapper.get('.options-dialog-stub').trigger('keydown.esc')
    expect(projectApi.getProjects).toHaveBeenCalledTimes(1)
    await wrapper.get('[data-testid="project-options"]').trigger('click')
    expect((wrapper.get('select[aria-label="项目状态"]').element as HTMLSelectElement).value).toBe('')
    wrapper.unmount()
  })

  it('只切换视图不发网络请求', async () => {
    const wrapper = mountProjectList()
    await flushPromises()
    await wrapper.get('[data-testid="project-options"]').trigger('click')
    await wrapper.get('[data-testid="project-view-table"]').trigger('click')
    await wrapper.get('[data-testid="project-options-apply"]').trigger('click')
    expect(wrapper.find('.table-card').isVisible()).toBe(true)
    expect(projectApi.getProjects).toHaveBeenCalledTimes(1)
    wrapper.unmount()
  })
})

describe('ProjectList 真实筛选弹窗', () => {
  it('真实分页器从第 3 页应用筛选只发送一个查询', async () => {
    projectApi.getProjects.mockResolvedValue({ items: [], total: 30 })
    const wrapper = mount(ProjectList, {
      attachTo: document.body,
      global: { plugins: [ElementPlus], stubs: { ProjectForm: true, EmptyState: true } },
    })
    try {
      await flushPromises()
      ;(wrapper.vm as any).page = 3
      await flushPromises()
      const before = projectApi.getProjects.mock.calls.length
      await wrapper.get('[data-testid="project-options"]').trigger('click')
      await flushPromises()
      ;(wrapper.vm as any).optionsDraft.language = 'python'
      ;(wrapper.vm as any).optionsDraft.status = 'active'
      const apply = document.querySelector<HTMLElement>('[data-testid="project-options-apply"]')
      expect(apply).not.toBeNull()
      apply?.click()
      await flushPromises()
      expect(projectApi.getProjects).toHaveBeenCalledTimes(before + 1)
      expect(projectApi.getProjects).toHaveBeenLastCalledWith({ page: 1, page_size: 10, language: 'python', status: 'active' })
    } finally {
      wrapper.unmount()
    }
  })

  it('关闭已收起的下拉选择时 Escape 放弃草稿，不请求', async () => {
    const wrapper = mount(ProjectList, {
      attachTo: document.body,
      global: { plugins: [ElementPlus], stubs: { ProjectForm: true, EmptyState: true } },
    })
    try {
      await flushPromises()
      await wrapper.get('[data-testid="project-options"]').trigger('click')
      await flushPromises()
      const select = document.querySelector<HTMLElement>('[role="combobox"][aria-label="项目语言"]')
      expect(select).not.toBeNull()
      expect(select?.getAttribute('aria-expanded')).toBe('false')
      select?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
      await flushPromises()
      expect((wrapper.vm as any).optionsVisible).toBe(false)
      expect(projectApi.getProjects).toHaveBeenCalledTimes(1)
    } finally {
      wrapper.unmount()
    }
  })
})

describe('ProjectList 卡片和表格的行内操作', () => {
  it.each(['card', 'table'] as const)('%s 视图的编辑/删除点击不会冒泡成项目详情跳转', async (view) => {
    permissionState.updateAllowed = true
    permissionState.deleteAllowed = true
    messageBox.confirm.mockResolvedValue('确认')
    projectApi.deleteProject.mockResolvedValue(undefined)
    projectApi.getProjects.mockResolvedValue({
      total: 1,
      items: [{
        id: 41,
        project_name: '按钮事件项目',
        description: '',
        language: null,
        status: 'active',
        file_count: 0,
        can_update: true,
        can_delete: true,
        score: null,
        create_time: '2026-09-30T00:00:00Z',
      }],
    })

    const wrapper = mountProjectList()
    await flushPromises()
    ;(wrapper.vm as any).view = view
    await flushPromises()

    const actions = wrapper.findAll('button.card-action')
    if (view === 'card') {
      await actions[0].trigger('click')
      expect((wrapper.vm as any).formVisible).toBe(true)
      expect(routerState.push).not.toHaveBeenCalled()

      await actions[1].trigger('click')
    } else {
      const tableActions = wrapper.findAll('.table-card td.col-act button')
      await tableActions[1].trigger('click')
      expect((wrapper.vm as any).formVisible).toBe(true)
      expect(routerState.push).not.toHaveBeenCalled()

      await tableActions[2].trigger('click')
    }

    await flushPromises()
    expect(messageBox.confirm).toHaveBeenCalledOnce()
    expect(projectApi.deleteProject).toHaveBeenCalledWith(41)
    expect(routerState.push).not.toHaveBeenCalled()
    wrapper.unmount()
  })
})

function remoteTask(overrides: Record<string, unknown> = {}) {
  return {
    task_id: 'remote-task-1',
    status: 'queued',
    attempt_count: 0,
    max_attempts: 3,
    project_id: null,
    result: {},
    error: null,
    next_attempt_at: null,
    started_at: null,
    completed_at: null,
    create_time: '2026-08-27T00:00:00Z',
    update_time: '2026-08-27T00:00:00Z',
    ...overrides,
  }
}

function pendingImport(overrides: Record<string, unknown> = {}) {
  return {
    version: 1,
    taskId: 'remote-task-1',
    idempotencyKey: 'remote-import-test-key',
    payload: {
      url: 'https://example.com/project.zip',
      project_name: '测试项目',
      description: '',
      audit_mode: false,
    },
    ...overrides,
  }
}

describe('ProjectList 远程导入异步任务', () => {
  it('运行中显示取消按钮并防止重复取消请求', async () => {
    permissionState.importAllowed = true
    projectApi.queueRemoteProjectImport.mockResolvedValue(remoteTask({ status: 'downloading' }))
    let resolveCancel!: (value: unknown) => void
    projectApi.cancelRemoteProjectImport.mockReturnValue(new Promise((resolve) => {
      resolveCancel = resolve
    }))

    const wrapper = mountProjectList()
    await flushPromises()
    const vm = wrapper.vm as any
    vm.remoteForm = {
      url: 'https://example.com/project.zip',
      project_name: '可取消项目',
      description: '',
      audit_mode: false,
    }
    await vm.submitRemoteImport()
    await flushPromises()

    expect(wrapper.text()).toContain('正在下载源码')
    const cancelButton = wrapper.find('[data-testid="remote-import-cancel"]')
    expect(cancelButton.exists()).toBe(true)
    await cancelButton.trigger('click')
    await cancelButton.trigger('click')
    expect(projectApi.cancelRemoteProjectImport).toHaveBeenCalledTimes(1)

    resolveCancel(remoteTask({
      status: 'cancelled',
      cancel_reason: '用户在项目页取消远程导入',
      error: { code: 'cancelled', message: '用户在项目页取消远程导入' },
    }))
    await flushPromises()

    expect(wrapper.text()).toContain('远程导入已取消')
    expect(wrapper.text()).toContain('用户在项目页取消远程导入')
    expect(window.localStorage.getItem('prism:remote-import-task')).toBeNull()
    expect(wrapper.find('[data-testid="remote-import-cancel"]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('提交时携带幂等键，轮询完成后刷新项目并跳转', async () => {
    permissionState.importAllowed = true
    vi.useFakeTimers()
    projectApi.queueRemoteProjectImport.mockResolvedValue(remoteTask())
    projectApi.getRemoteProjectImport
      .mockResolvedValueOnce(remoteTask({ status: 'running', result: { progress: { phase: 'downloading' } } }))
      .mockResolvedValueOnce(remoteTask({
        status: 'succeeded',
        project_id: 42,
        result: { id: 42, file_count: 6 },
      }))

    const wrapper = mountProjectList()
    await flushPromises()
    const vm = wrapper.vm as any
    vm.remoteForm = {
      url: 'https://example.com/project.zip',
      project_name: '测试项目',
      description: '异步导入',
      audit_mode: true,
    }

    await vm.submitRemoteImport()
    await flushPromises()

    expect(projectApi.queueRemoteProjectImport).toHaveBeenCalledWith(
      {
        url: 'https://example.com/project.zip',
        project_name: '测试项目',
        description: '异步导入',
        audit_mode: true,
      },
      expect.stringMatching(/^prism-remote-import-/),
    )
    expect(window.localStorage.getItem('prism:remote-import-task')).toContain('remote-task-1')

    await vi.advanceTimersByTimeAsync(1000)
    await flushPromises()
    await vi.advanceTimersByTimeAsync(1000)
    await flushPromises()

    expect(projectApi.getRemoteProjectImport).toHaveBeenCalledWith('remote-task-1')
    expect(projectApi.getProjects).toHaveBeenCalledTimes(2)
    expect(routerState.push).toHaveBeenCalledWith('/projects/42')
    expect(window.localStorage.getItem('prism:remote-import-task')).toBeNull()
    wrapper.unmount()
  })

  it('刷新后从 localStorage 恢复任务，网络错误时保留待恢复记录', async () => {
    permissionState.importAllowed = true
    vi.useFakeTimers()
    window.localStorage.setItem('prism:remote-import-task', JSON.stringify(pendingImport()))
    projectApi.getRemoteProjectImport.mockRejectedValue(new Error('网络暂时不可用'))

    const wrapper = mountProjectList()
    await flushPromises()

    expect(projectApi.getRemoteProjectImport).toHaveBeenCalledWith('remote-task-1')
    expect(window.localStorage.getItem('prism:remote-import-task')).toContain('remote-task-1')
    expect((wrapper.vm as any).remoteImportError).toContain('网络暂时不可用')

    await vi.advanceTimersByTimeAsync(5000)
    await flushPromises()
    expect(window.localStorage.getItem('prism:remote-import-task')).toContain('remote-task-1')
    wrapper.unmount()
  })

  it('服务端 5xx/429 错误仍保留待恢复记录', async () => {
    permissionState.importAllowed = true
    window.localStorage.setItem('prism:remote-import-task', JSON.stringify(pendingImport()))
    projectApi.getRemoteProjectImport.mockRejectedValue({ code: 50201, message: '上游服务暂不可用' })

    const wrapper = mountProjectList()
    await flushPromises()

    expect(window.localStorage.getItem('prism:remote-import-task')).toContain('remote-task-1')
    expect((wrapper.vm as any).remoteImportError).toBe('上游服务暂不可用')
    wrapper.unmount()
  })

  it('明确的任务不存在错误清理记录并保留失败原因', async () => {
    permissionState.importAllowed = true
    window.localStorage.setItem('prism:remote-import-task', JSON.stringify(pendingImport()))
    projectApi.getRemoteProjectImport.mockRejectedValue({ code: 40400, message: '远程导入任务不存在' })

    const wrapper = mountProjectList()
    await flushPromises()

    expect(window.localStorage.getItem('prism:remote-import-task')).toBeNull()
    expect((wrapper.vm as any).remoteImportError).toBe('远程导入任务不存在')
    wrapper.unmount()
  })

  it('刷新时若提交响应丢失，会用原幂等键重新排队而不是创建重复任务', async () => {
    permissionState.importAllowed = true
    vi.useFakeTimers()
    window.localStorage.setItem('prism:remote-import-task', JSON.stringify(pendingImport({ taskId: null })))
    projectApi.queueRemoteProjectImport.mockResolvedValue(remoteTask())

    const wrapper = mountProjectList()
    await flushPromises()

    expect(projectApi.queueRemoteProjectImport).toHaveBeenCalledWith(
      expect.objectContaining({ project_name: '测试项目' }),
      'remote-import-test-key',
    )
    expect(window.localStorage.getItem('prism:remote-import-task')).toContain('remote-task-1')
    wrapper.unmount()
  })

  it('没有导入权限时不恢复或轮询本地任务', async () => {
    window.localStorage.setItem('prism:remote-import-task', JSON.stringify(pendingImport()))

    const wrapper = mountProjectList()
    await flushPromises()

    expect(projectApi.getRemoteProjectImport).not.toHaveBeenCalled()
    expect(projectApi.queueRemoteProjectImport).not.toHaveBeenCalled()
    expect(window.localStorage.getItem('prism:remote-import-task')).toContain('remote-task-1')
    wrapper.unmount()
  })

  it('队列请求网络失败时不删除幂等任务，且显示可读提示', async () => {
    permissionState.importAllowed = true
    projectApi.queueRemoteProjectImport.mockRejectedValue(new Error('连接服务器失败'))

    const wrapper = mountProjectList()
    await flushPromises()
    const vm = wrapper.vm as any
    vm.remoteForm = {
      url: 'https://example.com/project.zip',
      project_name: '待恢复项目',
      description: '',
      audit_mode: false,
    }

    await vm.submitRemoteImport()
    await flushPromises()

    const saved = window.localStorage.getItem('prism:remote-import-task')
    expect(saved).toContain('待恢复项目')
    expect(saved).toContain('prism-remote-import-')
    expect((wrapper.vm as any).remoteImportError).toContain('连接服务器失败')
    wrapper.unmount()
  })

  it('任务失败时保留可读原因并清理已结束的恢复记录', async () => {
    permissionState.importAllowed = true
    vi.useFakeTimers()
    projectApi.queueRemoteProjectImport.mockResolvedValue(remoteTask())
    projectApi.getRemoteProjectImport.mockResolvedValue(remoteTask({
      status: 'failed',
      error: { code: 'archive_invalid', message: '压缩包路径校验失败' },
    }))

    const wrapper = mountProjectList()
    await flushPromises()
    const vm = wrapper.vm as any
    vm.remoteForm = {
      url: 'https://example.com/bad.zip',
      project_name: '失败项目',
      description: '',
      audit_mode: false,
    }

    await vm.submitRemoteImport()
    await flushPromises()
    await vi.advanceTimersByTimeAsync(1000)
    await flushPromises()

    expect((wrapper.vm as any).remoteImportError).toContain('压缩包路径校验失败')
    expect(wrapper.text()).toContain('压缩包路径校验失败')
    expect(window.localStorage.getItem('prism:remote-import-task')).toBeNull()
    wrapper.unmount()
  })

  it('成功响应缺少项目编号时保留恢复记录并显示可操作原因', async () => {
    permissionState.importAllowed = true
    window.localStorage.setItem('prism:remote-import-task', JSON.stringify(pendingImport()))
    projectApi.getRemoteProjectImport.mockResolvedValue(remoteTask({
      status: 'succeeded',
      project_id: null,
      result: { file_count: 6 },
    }))

    const wrapper = mountProjectList()
    await flushPromises()

    expect((wrapper.vm as any).remoteImportError).toContain('没有返回项目编号')
    expect(window.localStorage.getItem('prism:remote-import-task')).toContain('remote-task-1')
    expect(routerState.push).not.toHaveBeenCalled()
    wrapper.unmount()
  })
})


it('入库文件与整包归档文件区分口径，不把全部归档成员当可编辑代码文件', async () => {
  projectApi.getProjects.mockResolvedValue({items:[{id:1,project_name:'归档项目',status:'active',file_count:4276,active_file_count:0,archive_file_count:4276,source_mode:'audit_archive',can_update:false,can_delete:false}],total:1})
  const wrapper = mountProjectList()
  await flushPromises()
  expect(wrapper.text()).toContain('4276 个归档文件')
  expect(wrapper.text()).not.toContain('4276 files')
  wrapper.unmount()
})

it('筛选条内联表格/卡片视图按钮可即时切换且不发送额外请求', async () => {
  const wrapper = mountProjectList()
  await flushPromises()
  expect(wrapper.find('.card-grid').isVisible()).toBe(true)
  await wrapper.get('[data-testid="project-inline-view-table"]').trigger('click')
  expect(wrapper.find('.table-card').isVisible()).toBe(true)
  expect(projectApi.getProjects).toHaveBeenCalledTimes(1)
  wrapper.unmount()
})
