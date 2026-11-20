import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { defineComponent, h } from 'vue'

import type { UserOut } from '@/types/auth'
import type { AgentRuntimeOut, AgentSkillRecordOut, SkillInvokeOut, SkillMetaOut } from '@/types/agent'
import { setToken } from '@/utils/token'

const api = vi.hoisted(() => ({
  listRuntimeAgents: vi.fn(),
  listAgentSkills: vi.fn(),
  invokeAgentSkill: vi.fn(),
  listSkillRecords: vi.fn(),
}))
const messages = vi.hoisted(() => ({
  success: vi.fn(),
  warning: vi.fn(),
  error: vi.fn(),
}))

vi.mock('@/api/agent', () => ({
  listRuntimeAgents: api.listRuntimeAgents,
  listAgentSkills: api.listAgentSkills,
  invokeAgentSkill: api.invokeAgentSkill,
  listSkillRecords: api.listSkillRecords,
}))
vi.mock('element-plus/es/components/message/index', () => ({
  ElMessage: messages,
}))

import { useUserStore } from '@/stores/user'
import SkillManager from './SkillManager.vue'

const AGENT_ALPHA = 'agent-alpha'
const AGENT_BETA = 'agent-beta'

function agent(code: string, name: string): AgentRuntimeOut {
  return {
    code,
    name,
    description: '仅用于组件隔离测试的合成 Agent',
    icon: 'fixture',
    color: '#000000',
    category: 'fixture',
    skills: [],
    status: 'idle',
    model: 'fixture-model',
    call_count: 0,
    success_count: 0,
    failed_count: 0,
  }
}

function skill(agentName: string, name: string, description: string): SkillMetaOut {
  return {
    agent_name: agentName,
    name,
    description,
    type: 'self_improvement',
    invocable: true,
  }
}

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise
    reject = rejectPromise
  })
  return { promise, resolve, reject }
}

const ElSelectStub = defineComponent({
  name: 'ElSelectStub',
  props: {
    modelValue: { type: String, default: '' },
    placeholder: { type: String, default: '' },
  },
  emits: ['update:modelValue', 'change'],
  setup(props, { attrs, emit, slots }) {
    function onChange(event: Event): void {
      const value = (event.target as HTMLSelectElement).value
      emit('update:modelValue', value)
      emit('change', value)
    }
    return () => h('select', {
      ...attrs,
      'data-testid': props.placeholder === '选择 Agent' ? 'agent-selector' : 'record-filter',
      value: props.modelValue,
      onChange,
    }, [
      h('option', { value: '' }, props.placeholder),
      ...(slots.default?.() ?? []),
    ])
  },
})

const ElOptionStub = defineComponent({
  name: 'ElOptionStub',
  props: {
    label: { type: String, default: '' },
    value: { type: String, default: '' },
  },
  setup(props) {
    return () => h('option', { value: props.value }, props.label)
  },
})

const ElInputStub = defineComponent({
  name: 'ElInputStub',
  inheritAttrs: false,
  props: {
    size: String,
    modelValue: { type: String, default: '' },
    type: { type: String, default: 'text' },
    placeholder: { type: String, default: '' },
  },
  emits: ['update:modelValue'],
  setup(props, { attrs, emit }) {
    function onInput(event: Event): void {
      emit('update:modelValue', (event.target as HTMLInputElement | HTMLTextAreaElement).value)
    }
    return () => props.type === 'textarea'
      ? h('textarea', { ...attrs, placeholder: props.placeholder, value: props.modelValue, onInput })
      : h('input', { ...attrs, placeholder: props.placeholder, value: props.modelValue, onInput })
  },
})

const ElButtonStub = defineComponent({
  name: 'ElButtonStub',
  props: {
    disabled: { type: Boolean, default: false },
    loading: { type: Boolean, default: false },
  },
  setup(props, { attrs, slots }) {
    return () => h('button', { ...attrs, type: 'button', disabled: props.disabled }, slots.default?.())
  },
})

const ElCardStub = defineComponent({
  name: 'ElCardStub',
  setup(_props, { slots }) {
    return () => h('section', { class: 'el-card' }, [
      ...(slots.header ? [h('header', slots.header())] : []),
      h('div', slots.default?.()),
    ])
  },
})

const PrismOptionsDialogStub = defineComponent({
  name: 'PrismOptionsDialogStub',
  props: {
    modelValue: { type: Boolean, default: false },
    title: { type: String, default: '' },
  },
  setup(props, { slots }) {
    return () => props.modelValue
      ? h('div', { role: 'dialog', 'aria-label': props.title }, [
          h('div', slots.default?.()),
          h('div', slots.footer?.()),
        ])
      : null
  },
})

const wrappers: VueWrapper[] = []
let userStore: ReturnType<typeof useUserStore>

function user(id: number, username: string): UserOut {
  return { id, username, role: 'super_admin', status: 1 }
}

function mountPage(): VueWrapper {
  const pinia = createPinia()
  setActivePinia(pinia)
  userStore = useUserStore(pinia)
  userStore.$patch({ profile: user(101, '合成账号甲'), token: 'fixture-token-account-alpha' })
  setToken('fixture-token-account-alpha')

  const wrapper = mount(SkillManager, {
    global: {
      plugins: [pinia],
      directives: { loading: () => undefined },
      stubs: {
        'el-card': ElCardStub,
        'el-button': ElButtonStub,
        'el-select': ElSelectStub,
        'el-option': ElOptionStub,
        'el-input': ElInputStub,
        'el-tag': { template: '<span><slot /></span>' },
        'el-table': {
          props: ['data'],
          template: '<div class="el-table"><span v-for="row in data" :key="row.id">{{ row.output_summary }}</span></div>',
        },
        'el-table-column': { template: '<span />' },
        PrismLoading: { template: '<div class="loading-stub" />' },
        EmptyState: { props: ['description'], template: '<div class="empty-stub">{{ description }}</div>' },
        PrismOptionsDialog: PrismOptionsDialogStub,
      },
    },
  })
  wrappers.push(wrapper)
  return wrapper
}

async function settleInitialLoad(wrapper: VueWrapper): Promise<void> {
  await flushPromises()
  expect(wrapper.get('[data-testid="agent-selector"]').text()).toContain('账号甲 Agent (' + AGENT_ALPHA + ')')
  expect(wrapper.get('[data-testid="agent-selector"]').text()).toContain('账号乙 Agent (' + AGENT_BETA + ')')
}

async function chooseAgent(wrapper: VueWrapper, code: string): Promise<void> {
  await wrapper.get('[data-testid="agent-selector"]').setValue(code)
  await flushPromises()
}

async function setDraft(wrapper: VueWrapper, action: string, paramsJson: string): Promise<void> {
  await wrapper.get('input[aria-label="Skill 动作"]').setValue(action)
  await wrapper.get('textarea[aria-label="Skill JSON 参数"]').setValue(paramsJson)
}

function runtimeAgents(): AgentRuntimeOut[] {
  return [
    agent(AGENT_ALPHA, '账号甲 Agent'),
    agent(AGENT_BETA, '账号乙 Agent'),
  ]
}

function sameNameSkills(): Record<string, SkillMetaOut[]> {
  return {
    [AGENT_ALPHA]: [skill(AGENT_ALPHA, 'fixture.shared_skill', '甲 Agent 合成 Skill')],
    [AGENT_BETA]: [skill(AGENT_BETA, 'fixture.shared_skill', '乙 Agent 合成 Skill')],
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  api.listRuntimeAgents.mockResolvedValue(runtimeAgents())
  api.listAgentSkills.mockImplementation(async (agentName: string) => {
    if (agentName === AGENT_ALPHA) return [skill(agentName, 'alpha.self_improve', '甲 Agent 自我进化')]
    if (agentName === AGENT_BETA) return [skill(agentName, 'beta.self_improve', '乙 Agent 自我进化')]
    return []
  })
  api.invokeAgentSkill.mockResolvedValue({
    success: true,
    data: { fixture_receipt: 'synthetic-success' },
    effect: 'success',
    duration_ms: 5,
    record_id: 501,
  } satisfies SkillInvokeOut)
  api.listSkillRecords.mockResolvedValue([])
})

afterEach(() => {
  wrappers.splice(0).forEach(wrapper => wrapper.unmount())
})

describe('SkillManager account and Agent state scope', () => {
  it('A 的迟到技能目录不能覆盖当前 B 的不同前缀目录', async () => {
    const alphaList = deferred<SkillMetaOut[]>()
    api.listAgentSkills.mockImplementation((agentName: string) => (
      agentName === AGENT_ALPHA
        ? alphaList.promise
        : Promise.resolve([skill(AGENT_BETA, 'beta.self_improve', 'B 当前技能目录')])
    ))

    const wrapper = mountPage()
    await settleInitialLoad(wrapper)
    await chooseAgent(wrapper, AGENT_ALPHA)
    await chooseAgent(wrapper, AGENT_BETA)

    expect(wrapper.find('.skill-block-desc').text()).toBe('B 当前技能目录')
    alphaList.resolve([skill(AGENT_ALPHA, 'alpha.self_improve', 'A 迟到技能目录')])
    await flushPromises()

    expect(wrapper.find('.skill-block-desc').text()).toBe('B 当前技能目录')
    expect(wrapper.text()).not.toContain('A 迟到技能目录')
    expect((wrapper.get('[data-testid="agent-selector"]').element as HTMLSelectElement).value).toBe(AGENT_BETA)
  })

  it('应用新筛选后，旧调用记录迟到时仍只显示当前范围', async () => {
    const previous = deferred<AgentSkillRecordOut[]>()
    const record = (id: number, output_summary: string): AgentSkillRecordOut => ({
      id, agent_name: AGENT_BETA, skill_name: 'beta.self_improve', trigger_type: 'scheduled', success: true, output_summary,
    })
    api.listSkillRecords.mockReturnValueOnce(previous.promise)
      .mockResolvedValue([record(2, '当前范围合成记录')])
    const wrapper = mountPage()
    await settleInitialLoad(wrapper)
    await wrapper.get('[aria-label="筛选调用记录"]').trigger('click')
    const dialog = wrapper.get('[role="dialog"]')
    await dialog.get('select[aria-label="调用记录 Agent"]').setValue(AGENT_BETA)
    await dialog.get('select[aria-label="触发类型"]').setValue('scheduled')
    await dialog.findAll('button').find(button => button.text() === '应用')!.trigger('click')
    await flushPromises()
    expect(wrapper.get('.el-table').text()).toBe('当前范围合成记录')

    previous.resolve([record(1, '旧范围迟到记录')])
    await flushPromises()

    expect(wrapper.get('.el-table').text()).toBe('当前范围合成记录')
    expect(api.listSkillRecords).toHaveBeenCalledTimes(2)
    expect(api.listSkillRecords).toHaveBeenLastCalledWith({
      agentName: AGENT_BETA, triggerType: 'scheduled', limit: 30,
    }, 'fixture-token-account-alpha')
  })

  it('同名合成 Skill 的草稿按 Agent 隔离，并在 A→B→A 时各自保留', async () => {
    const skills = sameNameSkills()
    api.listAgentSkills.mockImplementation(async (agentName: string) => skills[agentName] ?? [])

    const wrapper = mountPage()
    await settleInitialLoad(wrapper)
    await chooseAgent(wrapper, AGENT_ALPHA)
    await setDraft(wrapper, 'evolve-alpha', '{"fixture_owner":"alpha","window_days":90}')

    await chooseAgent(wrapper, AGENT_BETA)
    expect((wrapper.get('input[aria-label="Skill 动作"]').element as HTMLInputElement).value).toBe('')
    expect((wrapper.get('textarea[aria-label="Skill JSON 参数"]').element as HTMLTextAreaElement).value).toBe('')
    expect(wrapper.find('.skill-block-desc').text()).toBe('乙 Agent 合成 Skill')

    await setDraft(wrapper, 'check-beta', '{"fixture_owner":"beta","window_days":30}')
    await chooseAgent(wrapper, AGENT_ALPHA)
    expect((wrapper.get('input[aria-label="Skill 动作"]').element as HTMLInputElement).value).toBe('evolve-alpha')
    expect((wrapper.get('textarea[aria-label="Skill JSON 参数"]').element as HTMLTextAreaElement).value)
      .toBe('{"fixture_owner":"alpha","window_days":90}')

    await chooseAgent(wrapper, AGENT_BETA)
    expect((wrapper.get('input[aria-label="Skill 动作"]').element as HTMLInputElement).value).toBe('check-beta')
    expect((wrapper.get('textarea[aria-label="Skill JSON 参数"]').element as HTMLTextAreaElement).value)
      .toBe('{"fixture_owner":"beta","window_days":30}')
  })

  it('调用保留所选 Agent、原动作与 JSON 参数，并显示其合成回执', async () => {
    api.listAgentSkills.mockImplementation(async (agentName: string) => (
      agentName === AGENT_BETA
        ? [skill(AGENT_BETA, 'beta.self_improve', '乙 Agent 自我进化')]
        : [skill(AGENT_ALPHA, 'alpha.self_improve', '甲 Agent 自我进化')]
    ))
    api.invokeAgentSkill.mockResolvedValue({
      success: true,
      data: { fixture_owner: 'beta', window_days: 30 },
      effect: 'success',
      duration_ms: 8,
      record_id: 502,
    } satisfies SkillInvokeOut)

    const wrapper = mountPage()
    await settleInitialLoad(wrapper)
    await chooseAgent(wrapper, AGENT_BETA)
    await setDraft(wrapper, 'check_proactive', '{"fixture_owner":"beta","window_days":30}')

    await wrapper.get('.invoke-form button').trigger('click')
    await flushPromises()

    expect(api.invokeAgentSkill).toHaveBeenCalledTimes(1)
    expect(api.invokeAgentSkill.mock.calls[0].slice(0, 3)).toEqual([
      AGENT_BETA,
      'beta.self_improve',
      { action: 'check_proactive', params: { fixture_owner: 'beta', window_days: 30 } },
    ])
    expect(api.invokeAgentSkill.mock.calls[0][3]).toBe('fixture-token-account-alpha')
    expect(wrapper.get('.invoke-result').text()).toContain('fixture_owner')
    expect(wrapper.get('.invoke-result').text()).toContain('beta')
    expect(wrapper.get('.invoke-result').text()).toContain('window_days')
    expect(wrapper.get('.invoke-result').text()).toContain('30')
  })

  it('A 的迟到回执只归 A，B 不显示且不收到过期成功提示', async () => {
    const skills = sameNameSkills()
    const pending = deferred<SkillInvokeOut>()
    api.listAgentSkills.mockImplementation(async (agentName: string) => skills[agentName] ?? [])
    api.invokeAgentSkill.mockReturnValueOnce(pending.promise)

    const wrapper = mountPage()
    await settleInitialLoad(wrapper)
    await chooseAgent(wrapper, AGENT_ALPHA)
    await setDraft(wrapper, 'evolve-alpha', '{"fixture_owner":"alpha"}')
    await wrapper.get('.invoke-form button').trigger('click')
    expect(api.invokeAgentSkill.mock.calls[0].slice(0, 3)).toEqual([
      AGENT_ALPHA,
      'fixture.shared_skill',
      { action: 'evolve-alpha', params: { fixture_owner: 'alpha' } },
    ])

    await chooseAgent(wrapper, AGENT_BETA)
    const recordsReadsBeforeLateReply = api.listSkillRecords.mock.calls.length
    pending.resolve({
      success: true,
      data: { receipt_owner: 'alpha-only-fixture' },
      effect: 'success',
      duration_ms: 6,
      record_id: 503,
    })
    await flushPromises()

    expect(wrapper.find('.invoke-result').exists()).toBe(false)
    expect(messages.success).not.toHaveBeenCalled()
    expect(api.listSkillRecords).toHaveBeenCalledTimes(recordsReadsBeforeLateReply)

    await chooseAgent(wrapper, AGENT_ALPHA)
    expect(wrapper.get('.invoke-result').text()).toContain('alpha-only-fixture')
    await chooseAgent(wrapper, AGENT_BETA)
    expect(wrapper.find('.invoke-result').exists()).toBe(false)
  })

  it('账号切换清空 Agent 草稿与回执，并忽略旧账号迟到调用', async () => {
    const skills = sameNameSkills()
    const pending = deferred<SkillInvokeOut>()
    api.listAgentSkills.mockImplementation(async (agentName: string) => skills[agentName] ?? [])
    api.invokeAgentSkill.mockReturnValueOnce(pending.promise)

    const wrapper = mountPage()
    await settleInitialLoad(wrapper)
    await chooseAgent(wrapper, AGENT_ALPHA)
    await setDraft(wrapper, 'evolve-alpha', '{"fixture_owner":"old-account"}')
    await wrapper.get('.invoke-form button').trigger('click')

    setToken('fixture-token-account-beta')
    userStore.$patch({ profile: user(202, '合成账号乙'), token: 'fixture-token-account-beta' })
    await flushPromises()

    expect((wrapper.get('[data-testid="agent-selector"]').element as HTMLSelectElement).value).toBe('')
    expect(wrapper.find('.skill-block').exists()).toBe(false)
    pending.resolve({
      success: true,
      data: { receipt_owner: 'old-account-only-fixture' },
      effect: 'success',
      duration_ms: 4,
      record_id: 504,
    })
    await flushPromises()

    expect(messages.success).not.toHaveBeenCalled()
    expect(wrapper.text()).not.toContain('old-account-only-fixture')
    await chooseAgent(wrapper, AGENT_ALPHA)
    expect((wrapper.get('input[aria-label="Skill 动作"]').element as HTMLInputElement).value).toBe('')
    expect((wrapper.get('textarea[aria-label="Skill JSON 参数"]').element as HTMLTextAreaElement).value).toBe('')
    expect(wrapper.find('.invoke-result').exists()).toBe(false)
  })
})
