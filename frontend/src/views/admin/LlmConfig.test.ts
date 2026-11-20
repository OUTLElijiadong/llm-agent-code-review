import { flushPromises, shallowMount } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { useUserStore } from '@/stores/user'

const llmApi = vi.hoisted(() => ({
  fetchLlmModels: vi.fn(),
  getLlmConfig: vi.fn(),
  testLlmConfig: vi.fn(),
  updateLlmConfig: vi.fn(),
  getModelRegistry: vi.fn(),
  saveModelRegistry: vi.fn(),
  saveModelAssignments: vi.fn(),
  syncModelRegistry: vi.fn(),
}))
const messages = vi.hoisted(() => ({
  success: vi.fn(),
  warning: vi.fn(),
}))

vi.mock('@/api/llmConfig', () => llmApi)
vi.mock('element-plus/es/components/message/index', () => ({ ElMessage: messages }))
vi.mock('@/stores/user', async () => {
  const { reactive } = await import('vue')
  const store = reactive({
    token: 'synthetic-admin-a',
    profile: { id: 1, username: 'admin', status: 1, role: 'super_admin' },
    roles: ['super_admin'],
  })
  return { useUserStore: () => store }
})

import LlmConfig from './LlmConfig.vue'

const config = {
  provider: 'custom',
  base_url: 'https://api.example.com/v1',
  model: 'manual-model',
  active: true,
  api_key_masked: 'sk-****cret',
  is_set: true,
  source: 'global',
  fallback_reason: '',
  timeout_seconds: 60,
  max_retries: 2,
  temperature: 0.2,
}

const GenericStub = { template: '<div><slot /></div>' }
const CardStub = { template: '<div><slot name="header" /><slot /></div>' }
const request = expect.objectContaining({ authTokenSnapshot: 'synthetic-admin-a', silentErrorToast: true })

function deferred<T>() {
  let resolve!: (data: T) => void
  const promise = new Promise<T>((done) => { resolve = done })
  return { promise, resolve }
}

function model(id: string, vision = false) {
  return { id, label: id, vision, source: 'manual', added_at: '' }
}

function mountConfig() {
  return shallowMount(LlmConfig, {
    global: {
      stubs: {
        'el-alert': GenericStub,
        'el-divider': GenericStub,
        'el-button': GenericStub,
        'el-card': CardStub,
        'el-form': GenericStub,
        'el-form-item': GenericStub,
        'el-input': GenericStub,
        'el-input-number': GenericStub,
        'el-option': GenericStub,
        'el-select': GenericStub,
        'el-switch': GenericStub,
        'el-tag': GenericStub,
        'el-tooltip': GenericStub,
      },
      directives: { loading: {} },
    },
  })
}

beforeEach(() => {
  vi.resetAllMocks()
  const store = useUserStore()
  store.token = 'synthetic-admin-a'
  store.roles = ['super_admin']
  Object.assign(store.profile!, { id: 1, username: 'admin', status: 1, role: 'super_admin' })
  localStorage.setItem('review_token', store.token)
  llmApi.getModelRegistry.mockResolvedValue({ models: [], assignments: {}, roles: { chat: '小菱对话', chat_vision: '小菱视觉', orchestrator: '总调度', subagent: '子Agent' } })
  llmApi.getLlmConfig.mockResolvedValue({ ...config })
})

describe('LlmConfig recoverable interactions', () => {
  it('主配置未读取成功时隐藏占位表单，并允许原位重试', async () => {
    llmApi.getLlmConfig.mockRejectedValueOnce(new Error('服务暂时不可用'))
    const wrapper = mountConfig()
    await flushPromises()

    const vm = wrapper.vm as any
    expect(vm.loadError).toBe('服务暂时不可用')
    expect(wrapper.find('.config-form').exists()).toBe(false)
    expect(wrapper.text()).not.toContain('系统默认配置未就绪')
    await vm.save()
    expect(llmApi.updateLlmConfig).not.toHaveBeenCalled()
    expect(llmApi.getLlmConfig).toHaveBeenCalledWith(expect.objectContaining({ timeout: 15_000 }))

    llmApi.getLlmConfig.mockResolvedValueOnce({ ...config })
    await vm.load()
    expect(vm.loadError).toBe('')
    expect(vm.form.model).toBe('manual-model')
    wrapper.unmount()
  })

  it('上游不支持模型列表时保留手工模型和操作建议', async () => {
    llmApi.fetchLlmModels.mockResolvedValue({
      success: true,
      message: '上游不支持模型列表，已保留手工模型',
      models: ['manual-model'],
      selected_model: 'manual-model',
      duration_ms: 10,
      attempts: 1,
      fallback: true,
      retryable: false,
      next_action: '确认后继续测试',
    })
    const wrapper = mountConfig()
    await flushPromises()

    const vm = wrapper.vm as any
    await vm.pullModels()

    expect(llmApi.fetchLlmModels).toHaveBeenCalledWith(expect.objectContaining({
      base_url: config.base_url,
      model: config.model,
      timeout_seconds: 60,
      max_retries: 2,
      temperature: 0.2,
    }), request)
    expect(llmApi.fetchLlmModels.mock.calls[0][0].api_key).toBeUndefined()
    expect(llmApi.fetchLlmModels.mock.calls[0][0].api_key).not.toBe(config.api_key_masked)
    expect(vm.form.model).toBe('manual-model')
    expect(vm.operation.type).toBe('warning')
    expect(vm.operation.description).toBe('确认后继续测试')
    wrapper.unmount()
  })

  it('停用的历史覆盖仍可恢复系统默认并清除旧 Key', async () => {
    const inactive = {
      ...config,
      active: false,
      source: 'default',
      fallback_reason: 'inactive',
    }
    llmApi.getLlmConfig.mockResolvedValueOnce(inactive)
    llmApi.updateLlmConfig.mockResolvedValueOnce({
      ...inactive,
      fallback_reason: '',
    })
    const wrapper = mountConfig()
    await flushPromises()

    const vm = wrapper.vm as any
    expect(vm.canRestoreDefault).toBe(true)
    await vm.restoreDefault()
    expect(llmApi.updateLlmConfig).not.toHaveBeenCalled()
    vm.openRestoreDefault()
    await vm.restoreDefault()

    expect(llmApi.updateLlmConfig).toHaveBeenCalledWith({ active: false, api_key: '' }, request)
    wrapper.unmount()
  })

  it('保存失败时不丢失未保存的 Key 和表单内容', async () => {
    llmApi.updateLlmConfig.mockRejectedValue(new Error('数据库未提交'))
    const wrapper = mountConfig()
    await flushPromises()

    const vm = wrapper.vm as any
    vm.form.api_key = 'sk-unsaved'
    vm.form.model = 'edited-model'
    await vm.save()

    expect(vm.form.api_key).toBe('sk-unsaved')
    expect(vm.form.model).toBe('edited-model')
    expect(vm.operation.type).toBe('error')
    expect(vm.operation.description).toContain('表单内容已保留')
    wrapper.unmount()
  })

  it('同一端点的完整资源路径可安全复用已保存 Key', async () => {
    llmApi.updateLlmConfig.mockResolvedValue({ ...config })
    const wrapper = mountConfig()
    await flushPromises()

    const vm = wrapper.vm as any
    vm.form.base_url = 'https://api.example.com/v1/chat/completions'
    vm.form.api_key = ''
    await vm.save()

    expect(messages.warning).not.toHaveBeenCalledWith(
      '启用新的全局端点前，请填写该端点的 API Key',
    )
    expect(llmApi.updateLlmConfig).toHaveBeenCalled()
    wrapper.unmount()
  })

  it('系统默认端点切换模型时可由服务端安全复用 Key 保存', async () => {
    llmApi.updateLlmConfig.mockResolvedValueOnce({
      ...config,
      provider: 'deepseek',
      base_url: 'https://api.deepseek.com',
      model: 'deepseek-flash',
      active: true,
      source: 'global',
      fallback_reason: '',
    })
    llmApi.getLlmConfig.mockResolvedValueOnce({
      ...config,
      provider: 'deepseek',
      base_url: 'https://api.deepseek.com',
      model: 'deepseek-v4-flash',
      active: false,
      source: 'default',
      is_set: true,
      fallback_reason: 'credential_unavailable',
    })
    const wrapper = mountConfig()
    await flushPromises()

    const vm = wrapper.vm as any
    expect(vm.form.base_url).toBe('https://api.deepseek.com')
    expect(vm.statusLabel).toContain('已配置')
    vm.form.active = true
    vm.form.api_key = ''
    vm.form.model = 'deepseek-flash'
    await vm.save()

    expect(messages.warning).not.toHaveBeenCalledWith(
      '启用新的全局端点前，请填写该端点的 API Key',
    )
    expect(llmApi.updateLlmConfig).toHaveBeenCalledWith(expect.objectContaining({
      provider: 'deepseek',
      base_url: 'https://api.deepseek.com',
      model: 'deepseek-flash',
      active: true,
    }), request)
    wrapper.unmount()
  })
})


describe('模型注册表恢复', () => {
  it('首读失败时不显示空注册表或开放局部编辑', async () => {
    llmApi.getModelRegistry.mockRejectedValueOnce(new Error('注册表暂时不可用'))
    const wrapper = mountConfig()
    await flushPromises()

    expect(wrapper.find('.registry-card').text()).not.toContain('尚未登记模型')
    expect(wrapper.find('.registry-tools').exists()).toBe(false)
    wrapper.unmount()
  })

  it('模型配置重新加载后保留待保存的端点、模型和 Key', async () => {
    const wrapper = mountConfig()
    await flushPromises()
    const vm = wrapper.vm as any
    vm.form.base_url = 'https://draft.example.test/v1'
    vm.form.model = 'draft-model'
    vm.form.api_key = 'synthetic-draft-key'
    vm.form.timeout_seconds = 90
    llmApi.getLlmConfig.mockResolvedValueOnce({ ...config, model: 'saved-new-model', temperature: 0.6 })

    await vm.load()

    expect(vm.form.base_url).toBe('https://draft.example.test/v1')
    expect(vm.form.model).toBe('draft-model')
    expect(vm.form.api_key).toBe('synthetic-draft-key')
    expect(vm.form.timeout_seconds).toBe(90)
    expect(vm.form.temperature).toBe(0.6)
    wrapper.unmount()
  })

  it('加载失败禁止空表覆盖，并提供持久错误和重试', async () => {
    llmApi.getModelRegistry.mockRejectedValueOnce(new Error('注册表暂时不可用'))
    const wrapper = mountConfig()
    await flushPromises()
    const vm = wrapper.vm as any
    expect(vm.registryReady).toBe(false)
    expect(vm.registryReadError).toBe('注册表暂时不可用')
    await vm.persistRegistry()
    await vm.persistAssignments()
    expect(llmApi.saveModelRegistry).not.toHaveBeenCalled()
    expect(llmApi.saveModelAssignments).not.toHaveBeenCalled()
    await vm.loadRegistry()
    expect(vm.registryReady).toBe(true)
    expect(vm.registryReadError).toBe('')
    wrapper.unmount()
  })

  it('同步失败保留未保存编辑，避免失败回退覆盖用户输入', async () => {
    const wrapper = mountConfig()
    await flushPromises()
    const vm = wrapper.vm as any
    vm.newModelId = 'deepseek-flash'
    vm.addManualModel()
    llmApi.syncModelRegistry.mockResolvedValueOnce({ success: false, message: '上游限流', models: [], added: [], fetched: [] })
    await vm.syncRegistry()
    expect(vm.registry.map((item: any) => item.id)).toEqual(['deepseek-flash'])
    expect(vm.registry[0].vision).toBe(true)
    expect(vm.registryError).toBe('上游限流')
    expect(vm.registrySyncing).toBe(false)
    wrapper.unmount()
  })

  it('未知模型不凭名称自动标记视觉，分配失败保留选择', async () => {
    const wrapper = mountConfig()
    await flushPromises()
    const vm = wrapper.vm as any
    vm.newModelId = 'unknown-vision-model'
    vm.addManualModel()
    expect(vm.registry[0].vision).toBe(false)
    vm.assignments.chat = 'unknown-vision-model'
    llmApi.saveModelAssignments.mockRejectedValueOnce(new Error('模型尚未登记'))
    await vm.persistAssignments()
    expect(vm.assignments.chat).toBe('unknown-vision-model')
    expect(vm.registryError).toBe('模型尚未登记')
    expect(vm.registrySaving).toBe(false)
    wrapper.unmount()
  })
})

it('逐个子 Agent 默认继承，独立覆盖与失效提示可见', async () => {
  llmApi.getModelRegistry.mockResolvedValueOnce({
    models: [{ id: 'worker', label: 'worker', vision: false, source: 'manual', added_at: '' }],
    assignments: { subagent: 'worker', 'agent:code_reviewer': 'worker' },
    roles: { subagent: '子 Agent 默认', 'agent:code_reviewer': '代码审查', 'agent:language_detector': '语言识别' },
    warnings: ['旧分配已失效，请清除'],
  })
  const wrapper = mountConfig()
  await flushPromises()
  const vm = wrapper.vm as any
  expect(vm.childOverrideCount).toBe(1)
  expect(Object.keys(vm.childRoleLabels)).toHaveLength(2)
  expect(wrapper.text()).toContain('继承默认')
  expect(vm.registryWarnings).toEqual(['旧分配已失效，请清除'])
  vm.assignments['agent:code_reviewer'] = ''
  llmApi.saveModelAssignments.mockResolvedValueOnce({ models: vm.registry, assignments: { subagent: 'worker' }, roles: vm.roleLabels, warnings: [] })
  await vm.persistAssignments()
  expect(llmApi.saveModelAssignments).toHaveBeenCalledWith(expect.objectContaining({ 'agent:code_reviewer': '' }), request)
  expect(vm.childOverrideCount).toBe(0)
  expect(vm.registryWarnings).toEqual([])
  wrapper.unmount()
})

it('服务器换端点时显式保留或采用连接组，保护 Key 不混入新端点', async () => {
  const wrapper = mountConfig()
  await flushPromises()
  const vm = wrapper.vm as any
  vm.form.model = 'draft-model'
  vm.form.api_key = 'synthetic-draft-key'
  vm.form.max_retries = 4
  llmApi.getLlmConfig.mockResolvedValueOnce({
    ...config, provider: 'openai', base_url: 'https://replacement.example.test/v1', model: 'replacement-model',
  })

  await vm.load()
  await vm.save()
  expect(llmApi.updateLlmConfig).not.toHaveBeenCalled()
  expect(vm.endpointConflict).toBe(true)
  expect(vm.form.base_url).toBe(config.base_url)
  expect(vm.form.api_key).toBe('synthetic-draft-key')
  vm.applySavedConnection()
  expect(vm.endpointConflict).toBe(false)
  expect(vm.form.api_key).toBe('')
  expect(vm.form.base_url).toBe('https://replacement.example.test/v1')
  expect(vm.form.model).toBe('replacement-model')
  expect(vm.form.max_retries).toBe(4)
  wrapper.unmount()
})

it('注册表刷新失败保留草稿，读回同时合入服务端变化', async () => {
  llmApi.getModelRegistry.mockResolvedValueOnce({
    models: [model('editable'), model('removed')],
    assignments: { obsolete: 'editable' },
    roles: { chat: '小菱对话', obsolete: '旧角色' },
  })
  const wrapper = mountConfig()
  await flushPromises()
  const vm = wrapper.vm as any
  vm.newModelId = 'local'
  vm.addManualModel()
  vm.registry[0].vision = true
  vm.removeRegistryRow('removed')
  vm.assignments.chat = 'local'

  llmApi.getModelRegistry.mockRejectedValueOnce(new Error('暂时不可用'))
  await vm.loadRegistry()
  expect(wrapper.find('.registry-card').text()).toContain('重新加载模型注册表')
  expect(vm.registry.map((item: { id: string }) => item.id)).toEqual(['editable', 'local'])
  await vm.persistRegistry()
  expect(llmApi.saveModelRegistry).not.toHaveBeenCalled()

  llmApi.getModelRegistry.mockResolvedValueOnce({
    models: [model('editable'), model('removed'), model('server')],
    assignments: { chat: 'server', subagent: 'server' },
    roles: { chat: '小菱对话', subagent: '子 Agent' },
  })
  await vm.loadRegistry()
  expect(vm.registry.map((item: { id: string }) => item.id)).toEqual(['editable', 'server', 'local'])
  expect(vm.registry[0].vision).toBe(true)
  expect(vm.assignments).toEqual({ chat: 'local', subagent: 'server' })
  expect(vm.registryReadError).toBe('')
  wrapper.unmount()
})

it('403 关闭恢复确认并清除两个区域及 Key，迟到回包失效', async () => {
  const wrapper = mountConfig()
  await flushPromises()
  const vm = wrapper.vm as any
  const pending = deferred<typeof config>()
  llmApi.getLlmConfig.mockReturnValueOnce(pending.promise)
  const reading = vm.load()
  vm.form.api_key = 'synthetic-draft-key'
  llmApi.getModelRegistry.mockRejectedValueOnce({ code: 40322, message: '角色变化' })

  await vm.loadRegistry()
  pending.resolve({ ...config, model: 'stale-model' })
  await reading
  expect(vm.cfg).toBe(null)
  expect(vm.registryReady).toBe(false)
  expect(vm.form.api_key).toBe('')
  expect(vm.restoreDialogVisible).toBe(false)
  expect(wrapper.find('.config-form').exists()).toBe(false)
  wrapper.unmount()
})

it('登录身份变化关闭旧确认，旧回包不会覆盖新账号配置', async () => {
  const wrapper = mountConfig()
  await flushPromises()
  const vm = wrapper.vm as any
  vm.openRestoreDefault()
  const pending = deferred<typeof config>()
  llmApi.updateLlmConfig.mockReturnValueOnce(pending.promise)
  const saving = vm.restoreDefault()
  const store = useUserStore()
  localStorage.setItem('review_token', 'synthetic-admin-b')
  llmApi.getLlmConfig.mockResolvedValueOnce({ ...config, model: 'account-b-model' })
  store.token = 'synthetic-admin-b'
  await flushPromises()

  expect(vm.restoreDialogVisible).toBe(false)
  pending.resolve({ ...config, model: 'stale-model' })
  await saving
  expect(vm.cfg.model).toBe('account-b-model')
  expect(vm.form.api_key).toBe('')
  expect(vm.restoring).toBe(false)
  wrapper.unmount()
})
