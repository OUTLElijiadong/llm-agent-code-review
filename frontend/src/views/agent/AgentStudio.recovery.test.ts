import { flushPromises, mount } from '@vue/test-utils'
import { beforeEach, expect, it, vi } from 'vitest'
import AgentStudio from './AgentStudio.vue'
const api = vi.hoisted(() => Object.fromEntries(['listStudioAgents', 'listStudioSkills', 'createStudioAgent', 'reviseStudioAgent', 'createStudioSkill', 'getAgentVersion', 'listAgentVersions', 'bindStudioSkill', 'testStudioAgent', 'submitStudioAgent', 'unbindStudioSkill', 'withdrawStudioAgent'].map(name => [name, vi.fn()])))
vi.mock('@/api/agentStudio', () => api)
vi.mock('element-plus', () => ({ ElMessage: { success: vi.fn(), error: vi.fn(), warning: vi.fn() }, ElMessageBox: { prompt: vi.fn() } }))
const detail = { id: 11, version_number: 1, status: 'draft', checksum: '1234567890', bindings: [], prompt: 'a'.repeat(20), review_focus: 'security', model_config: {} }
beforeEach(() => {
  Object.values(api).forEach(fn => fn.mockReset())
  api.listStudioAgents.mockResolvedValue([]); api.listStudioSkills.mockResolvedValue([])
  api.createStudioAgent.mockResolvedValue({ agent: { id: 1, code: 'draft', name: '草稿' }, version: { id: 11 } })
  api.reviseStudioAgent.mockResolvedValue({ id: 12, status: 'draft' })
  api.getAgentVersion.mockImplementation(async () => ({ ...detail, bindings: [] }))
  api.createStudioSkill.mockResolvedValue({ skill: { id: 2 }, version: { id: 21 } })
  api.bindStudioSkill.mockResolvedValue({ id: 31 }); api.testStudioAgent.mockResolvedValue({ status: 'testing' })
})

it.each(['published', 'rejected'])('已有 %s 版本必须先创建新草稿，不能复测旧版', async (status) => {
  const asset = { id: 1, code: 'reviewer', name: '鉴权审查员', status }
  api.listStudioAgents.mockResolvedValue([asset])
  api.listAgentVersions.mockResolvedValue([{ id: 11, version_number: 1, status }])
  api.getAgentVersion.mockImplementation(async (id: number) => ({ ...detail, id, status: id === 11 ? status : 'draft', bindings: [] }))
  const wrapper = render(); await flushPromises()
  const vm = wrapper.vm as unknown as {
    resume: (agent: typeof asset) => Promise<void>
    beginRevision: () => void
    persistAndTest: () => Promise<void>
    skillForm: { enabled: boolean }
    agentForm: { prompt: string; review_focus: string }
  }
  await vm.resume(asset)
  vm.skillForm.enabled = false
  await vm.persistAndTest()
  expect(api.testStudioAgent).not.toHaveBeenCalled()

  vm.beginRevision()
  vm.agentForm.prompt = '仅根据给定代码核对资源归属与账号隔离，输出证据充分的问题。'
  vm.agentForm.review_focus = '资源归属与账号隔离'
  await vm.persistAndTest()
  expect(api.reviseStudioAgent).toHaveBeenCalledWith(1, expect.objectContaining({ prompt: vm.agentForm.prompt }))
  expect(api.createStudioAgent).not.toHaveBeenCalled()
  expect(api.testStudioAgent).toHaveBeenCalledWith(12)
  wrapper.unmount()
})
function render() {
  return mount(AgentStudio, { global: { directives: { loading: () => {} }, stubs: Object.fromEntries(['ElButton', 'ElIcon', 'ElInput', 'ElForm', 'ElFormItem', 'ElSteps', 'ElStep', 'ElSwitch', 'ElSelect', 'ElOption', 'ElInputNumber', 'ElAlert', 'ElDescriptions', 'ElDescriptionsItem'].map(name => [name, { template: '<div><slot/></div>' }])) } })
}
it('创建已成功但详情读取失败，重试不会重复创建', async () => {
  const wrapper = render(); await flushPromises()
  const vm = wrapper.vm as unknown as { skillForm: { enabled: boolean }; persistAndTest: () => Promise<void>; actionError: string }
  vm.skillForm.enabled = false
  api.getAgentVersion.mockRejectedValueOnce(new Error('detail offline'))
  await vm.persistAndTest()
  expect(vm.actionError).toContain('offline')
  await vm.persistAndTest()
  expect(api.createStudioAgent).toHaveBeenCalledTimes(1)
  expect(api.testStudioAgent).toHaveBeenCalledWith(11)
  wrapper.unmount()
})
it('Skill已创建但绑定失败，重试继续绑定且不能跳过绑定直接测试', async () => {
  const wrapper = render(); await flushPromises()
  const vm = wrapper.vm as unknown as { persistAndTest: () => Promise<void> }
  api.bindStudioSkill.mockRejectedValueOnce(new Error('binding offline'))
  await vm.persistAndTest()
  expect(api.testStudioAgent).not.toHaveBeenCalled()
  await vm.persistAndTest()
  expect(api.createStudioSkill).toHaveBeenCalledTimes(1)
  expect(api.bindStudioSkill).toHaveBeenCalledTimes(2)
  expect(api.testStudioAgent).toHaveBeenCalledTimes(1)
  wrapper.unmount()
})

it.each([
  '', '12,abc,34', '1,,2', '1, ', '0', '-1', '1.5', '1e3',
  '9007199254740992', '1,1', '1,2,3,4,5,6,7,8,9',
])('工作流输入 %s 无效时不得先创建 Agent 或 Skill', async (input) => {
  const wrapper = render(); await flushPromises()
  const vm = wrapper.vm as unknown as {
    skillForm: { enabled: boolean; skill_type: string; workflow_ids: string }
    persistAndTest: () => Promise<void>; actionError: string
  }
  vm.skillForm.enabled = true; vm.skillForm.skill_type = 'sequence_workflow'; vm.skillForm.workflow_ids = input
  await vm.persistAndTest()
  expect(vm.actionError).toContain('工作流')
  expect(api.createStudioAgent).not.toHaveBeenCalled()
  expect(api.reviseStudioAgent).not.toHaveBeenCalled()
  expect(api.createStudioSkill).not.toHaveBeenCalled()
  expect(api.bindStudioSkill).not.toHaveBeenCalled()
  expect(api.testStudioAgent).not.toHaveBeenCalled()
  expect(vm.skillForm.workflow_ids).toBe(input)
  wrapper.unmount()
})

it('有效工作流保留空格容忍与节点顺序', async () => {
  const wrapper = render(); await flushPromises()
  const vm = wrapper.vm as unknown as {
    skillForm: { enabled: boolean; skill_type: string; workflow_ids: string }
    persistAndTest: () => Promise<void>
  }
  vm.skillForm.enabled = true; vm.skillForm.skill_type = 'sequence_workflow'; vm.skillForm.workflow_ids = ' 12, 34,  56 '
  await vm.persistAndTest()
  expect(api.createStudioSkill).toHaveBeenCalledWith(expect.objectContaining({
    skill_type: 'sequence_workflow',
    definition: { steps: [{ skill_version_id: 12 }, { skill_version_id: 34 }, { skill_version_id: 56 }] },
  }))
  wrapper.unmount()
})

it('工作流 Skill 已保存后绑定失败，重试不重复创建或要求修改已锁定输入', async () => {
  const wrapper = render(); await flushPromises()
  const vm = wrapper.vm as unknown as {
    skillForm: { enabled: boolean; skill_type: string; workflow_ids: string }; persistAndTest: () => Promise<void>
  }
  vm.skillForm.enabled = true; vm.skillForm.skill_type = 'sequence_workflow'; vm.skillForm.workflow_ids = '12,34'
  api.bindStudioSkill.mockRejectedValueOnce(new Error('binding offline'))
  await vm.persistAndTest()
  vm.skillForm.workflow_ids = '旧字段不可编辑'
  await vm.persistAndTest()
  expect(api.createStudioAgent).toHaveBeenCalledTimes(1)
  expect(api.createStudioSkill).toHaveBeenCalledTimes(1)
  expect(api.bindStudioSkill).toHaveBeenCalledTimes(2)
  expect(api.testStudioAgent).toHaveBeenCalledTimes(1)
  wrapper.unmount()
})

it.each([
  ['1', [1]],
  ['1,2,3,4,5,6,7,8', [1, 2, 3, 4, 5, 6, 7, 8]],
  ['9007199254740991', [9007199254740991]],
] as const)('有效工作流边界 %s 保留所有节点', async (input, ids) => {
  const wrapper = render(); await flushPromises()
  const vm = wrapper.vm as unknown as {
    skillForm: { enabled: boolean; skill_type: string; workflow_ids: string }; persistAndTest: () => Promise<void>
  }
  vm.skillForm.enabled = true; vm.skillForm.skill_type = 'sequence_workflow'; vm.skillForm.workflow_ids = input
  await vm.persistAndTest()
  expect(api.createStudioSkill).toHaveBeenCalledWith(expect.objectContaining({
    definition: { steps: ids.map(skill_version_id => ({ skill_version_id })) },
  }))
  wrapper.unmount()
})

it('创建 Agent 在途时表单变化不会更改已校验的工作流', async () => {
  let finish!: (value: { agent: { id: number; code: string; name: string }; version: { id: number } }) => void
  api.createStudioAgent.mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
  const wrapper = render(); await flushPromises()
  const vm = wrapper.vm as unknown as {
    skillForm: { enabled: boolean; skill_type: string; workflow_ids: string }; persistAndTest: () => Promise<void>
  }
  vm.skillForm.enabled = true; vm.skillForm.skill_type = 'sequence_workflow'; vm.skillForm.workflow_ids = '12,34'
  const request = vm.persistAndTest()
  vm.skillForm.workflow_ids = '12,abc,34'; vm.skillForm.skill_type = 'readonly_tool'
  finish({ agent: { id: 1, code: 'draft', name: '草稿' }, version: { id: 11 } })
  await request
  expect(api.createStudioSkill).toHaveBeenCalledWith(expect.objectContaining({
    skill_type: 'sequence_workflow', definition: { steps: [{ skill_version_id: 12 }, { skill_version_id: 34 }] },
    requested_capabilities: [],
  }))
  wrapper.unmount()
})

it('未启用 Skill 时不校验未提交的工作流输入', async () => {
  const wrapper = render(); await flushPromises()
  const vm = wrapper.vm as unknown as {
    skillForm: { enabled: boolean; skill_type: string; workflow_ids: string }; persistAndTest: () => Promise<void>
  }
  vm.skillForm.enabled = false; vm.skillForm.skill_type = 'sequence_workflow'; vm.skillForm.workflow_ids = '非法'
  await vm.persistAndTest()
  expect(api.createStudioAgent).toHaveBeenCalledTimes(1)
  expect(api.createStudioSkill).not.toHaveBeenCalled()
  expect(api.testStudioAgent).toHaveBeenCalledTimes(1)
  wrapper.unmount()
})
