import { enableAutoUnmount, flushPromises, shallowMount } from '@vue/test-utils'
import {
  computed, defineComponent, h, inject, nextTick, provide, reactive,
  type ComputedRef, type InjectionKey, type PropType,
} from 'vue'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentJob } from '@/types/adminGovernance'

const governanceApi = vi.hoisted(() => ({
  listJobs: vi.fn(),
  updateJob: vi.fn(),
}))
const messages = vi.hoisted(() => ({
  success: vi.fn(),
  warning: vi.fn(),
  error: vi.fn(),
}))
const router = vi.hoisted(() => ({ push: vi.fn() }))
const accountToken = vi.hoisted(() => 'scheduler-fixture-token')

vi.mock('@/api/adminGovernance', () => governanceApi)
vi.mock('@/stores/user', () => ({
  useUserStore: () => userStore,
}))
vi.mock('@/utils/token', () => ({ getToken: () => userStore.token }))
vi.mock('vue-router', () => ({ useRouter: () => router }))
vi.mock('element-plus/es/components/message/index', () => ({ ElMessage: messages }))

import GovernanceWorkstation from './GovernanceWorkstation.vue'
import { isScheduleValid } from '@/utils/cronValidate'

const userStore = reactive({
  profile: { id: 702 } as { id: number } | null,
  token: accountToken,
  isSuperAdmin: () => true,
})

function signInAsSecondAdmin() {
  const token = 'scheduler-second-admin-fixture-token'
  userStore.profile = null
  userStore.token = token
  userStore.profile = { id: 703 }
  return token
}

const job: AgentJob = {
  id: 1,
  job_code: 'daily_agent_reflection',
  job_type: 'reflection',
  agent_code: 'reflection',
  schedule: 'daily@03:00',
  status: 'enabled',
}

type JobConfig = Pick<AgentJob, 'schedule' | 'status'>
type SchedulerPage = {
  jobs: AgentJob[]
  loading: boolean
  jobEditor: ({ id: number; baseline: JobConfig } & JobConfig) | null
  jobSaving: boolean
  jobSaveError: string
  openJobEditor: (row: AgentJob) => void
  saveJob: () => Promise<void>
  loadData: () => Promise<void>
}

const GenericStub = { template: '<div><slot /></div>' }
const InputStub = {
  props: ['modelValue', 'size'],
  emits: ['update:modelValue'],
  template: `<input :value="modelValue" @input="$emit('update:modelValue', $event.target.value)" />`,
}
const AlertStub = {
  props: ['title'],
  template: '<section role="alert"><span v-if="title">{{ title }}</span><slot name="title" /><slot /></section>',
}
const ButtonStub = {
  inheritAttrs: false,
  props: ['disabled', 'loading'],
  template: '<button type="button" v-bind="$attrs" :disabled="disabled" :aria-busy="loading"><slot /></button>',
}
const DialogStub = {
  props: ['modelValue', 'title', 'busy'],
  template: '<section v-if="modelValue" role="dialog" :aria-label="title" :aria-busy="busy"><slot /><slot name="footer" /></section>',
}
const tableRows = Symbol() as InjectionKey<ComputedRef<AgentJob[]>>
const TableStub = defineComponent({
  props: { data: { type: Array as PropType<AgentJob[]>, default: () => [] } },
  setup(props, { slots }) {
    provide(tableRows, computed(() => props.data))
    return () => h('div', slots.default?.())
  },
})
const TableColumnStub = defineComponent({
  props: { label: String },
  setup(props, { slots }) {
    const rows = inject(tableRows)!
    return () => h('div', { 'data-column': props.label }, rows.value.map(row =>
      h('div', { key: row.id }, slots.default?.({ row })),
    ))
  },
})

function mountJobs() {
  return shallowMount(GovernanceWorkstation, {
    props: { mode: 'jobs' },
    global: {
      stubs: {
        'el-alert': AlertStub,
        'el-button': ButtonStub,
        'el-tag': GenericStub,
        'el-dialog': GenericStub,
        'el-input-number': GenericStub,
        'el-pagination': GenericStub,
        'el-input': InputStub,
        'el-select': GenericStub,
        'el-option': GenericStub,
        'el-table': TableStub,
        'el-table-column': TableColumnStub,
        PrismOptionsDialog: DialogStub,
      },
      directives: { loading: {} },
    },
  })
}

async function openEditor(wrapper: ReturnType<typeof mountJobs>) {
  const vm = wrapper.vm as unknown as SchedulerPage
  await wrapper.get(`[data-testid="edit-job-${job.id}"]`).trigger('click')
  expect(wrapper.find('[role="dialog"][aria-label="任务配置"]').exists()).toBe(true)
  expect(vm.jobEditor).not.toBeNull()
  return { vm, draft: vm.jobEditor! }
}

enableAutoUnmount(afterEach)

beforeEach(() => {
  vi.clearAllMocks()
  userStore.profile = { id: 702 }
  userStore.token = accountToken
  governanceApi.listJobs.mockReset().mockResolvedValue([{ ...job }])
  governanceApi.updateJob.mockReset().mockResolvedValue({ ...job })
})

describe('GovernanceWorkstation scheduler compatibility', () => {
  it.each(['daily@03:00', 'hourly@*:23', 'hourly@23', 'interval@5m', 'interval@5M', 'interval@30s'])('accepts backend schedule %s', (schedule) => {
    expect(isScheduleValid(schedule)).toBe(true)
  })

  it('keeps strict five-field cron validation while rejecting malformed legacy values', () => {
    expect(isScheduleValid('*/5 * * * *')).toBe(true)
    expect(isScheduleValid('0 25 * * *')).toBe(false)
    expect(isScheduleValid('daily@25:00')).toBe(false)
    expect(isScheduleValid('hourly@60')).toBe(false)
    expect(isScheduleValid('interval@0m')).toBe(false)
    expect(isScheduleValid('interval@86401s')).toBe(false)
    expect(isScheduleValid('interval@5')).toBe(false)
    expect(isScheduleValid('MANUAL')).toBe(false)
    expect(isScheduleValid('DAILY@02:30')).toBe(false)
    expect(isScheduleValid('60 * * * *')).toBe(false)
    expect(isScheduleValid('0 24 * * *')).toBe(false)
    expect(isScheduleValid('* * 0 * *')).toBe(false)
    expect(isScheduleValid('* * * 13 *')).toBe(false)
    expect(isScheduleValid('* * * * 7')).toBe(false)
    expect(isScheduleValid('0-100 * * * *')).toBe(false)
    expect(isScheduleValid('*/0 * * * *')).toBe(false)
  })

  it.each([
    '0 9 * * mon',
    '0 9 * * MON',
    '0 9 * jan mon',
    '0 9 * JAN MON',
    '0 9 * jan-mar mon-fri',
    '0 9 * * mon,wed,fri',
  ])('accepts APScheduler named cron fields %s', (schedule) => {
    expect(isScheduleValid(schedule)).toBe(true)
  })

  it.each([
    '0 9 * monday mon',
    '0 9 * jany mon',
    '0 9 * jan monday',
    '0 9 * jan-febx mon-fri',
  ])('rejects unknown APScheduler cron names %s', (schedule) => {
    expect(isScheduleValid(schedule)).toBe(false)
  })

  it.each(['daily@02:00', 'hourly@*:17', 'hourly@17', 'interval@7m', 'interval@45s'])('submits existing %s without cron false positive', async (schedule) => {
    const wrapper = mountJobs()
    await flushPromises()
    const { vm } = await openEditor(wrapper)
    const saved = { ...job, schedule }
    governanceApi.updateJob.mockResolvedValueOnce(saved)
    governanceApi.listJobs.mockResolvedValue([saved])
    await wrapper.get('[role="dialog"] input').setValue(schedule)
    await wrapper.get('[data-testid="save-job"]').trigger('click')
    await flushPromises()

    expect(governanceApi.updateJob).toHaveBeenCalledExactlyOnceWith(job.id, { schedule }, accountToken)
    expect(messages.success).toHaveBeenCalledWith('任务配置已保存')
    expect(vm.jobs[0]?.schedule).toBe(schedule)
  })

  it('rejects an invalid schedule before submitting', async () => {
    const wrapper = mountJobs()
    await flushPromises()
    const { vm, draft } = await openEditor(wrapper)
    draft.schedule = 'hourly@60'

    await vm.saveJob()

    expect(governanceApi.updateJob).not.toHaveBeenCalled()
    expect(vm.jobSaveError || messages.warning.mock.calls[0]?.[0]).toContain('调度计划格式不正确')
    expect(vm.jobEditor?.schedule).toBe('hourly@60')
  })

  it('shows the refreshed configuration in the table and adopts it in a newly opened editor', async () => {
    const wrapper = mountJobs()
    await flushPromises()
    const vm = wrapper.vm as unknown as SchedulerPage
    expect(wrapper.get('[data-column="计划"]').text()).toContain('每天 03:00')

    const changed = { ...job, schedule: 'interval@12m', status: 'disabled' }
    governanceApi.listJobs.mockResolvedValueOnce([changed])
    await vm.loadData()
    await nextTick()

    expect(governanceApi.listJobs).toHaveBeenLastCalledWith(accountToken)
    expect(wrapper.get('[data-column="计划"]').text()).toContain('每 12 分钟')
    const { draft } = await openEditor(wrapper)
    expect(draft).toMatchObject({
      id: job.id,
      baseline: { schedule: 'interval@12m', status: 'disabled' },
      schedule: 'interval@12m',
      status: 'disabled',
    })
    expect(governanceApi.updateJob).not.toHaveBeenCalled()
  })

  it('retains a pending schedule draft when a refresh changes only the saved status', async () => {
    const wrapper = mountJobs()
    await flushPromises()
    const { vm, draft } = await openEditor(wrapper)
    draft.schedule = 'interval@12m'
    const external = { ...job, status: 'disabled' }
    governanceApi.listJobs.mockResolvedValue([external])
    await vm.loadData()

    expect(vm.jobEditor?.schedule).toBe('interval@12m')
    expect(vm.jobs[0]?.status).toBe('disabled')
    expect(governanceApi.updateJob).not.toHaveBeenCalled()
    const saved = { ...external, schedule: 'interval@12m' }
    governanceApi.updateJob.mockResolvedValueOnce(saved)
    governanceApi.listJobs.mockResolvedValue([saved])
    await vm.saveJob()
    await flushPromises()

    expect(governanceApi.updateJob).toHaveBeenCalledExactlyOnceWith(job.id, { schedule: 'interval@12m' }, accountToken)
    expect(vm.jobs[0]).toMatchObject({ schedule: 'interval@12m', status: 'disabled' })
  })

  it('allows disabling an invalid legacy schedule by submitting the status alone', async () => {
    const legacy = { ...job, schedule: 'legacy-invalid' }
    governanceApi.listJobs.mockResolvedValueOnce([legacy])
    const wrapper = mountJobs()
    await flushPromises()
    const { vm, draft } = await openEditor(wrapper)
    expect(draft.baseline.schedule).toBe('legacy-invalid')
    draft.status = 'disabled'
    const saved = { ...legacy, status: 'disabled' }
    governanceApi.updateJob.mockResolvedValueOnce(saved)
    governanceApi.listJobs.mockResolvedValue([saved])

    await vm.saveJob()
    await flushPromises()

    expect(governanceApi.updateJob).toHaveBeenCalledExactlyOnceWith(job.id, { status: 'disabled' }, accountToken)
    expect(vm.jobs[0]).toMatchObject({ schedule: 'legacy-invalid', status: 'disabled' })
  })

  it('keeps the draft unsaved when a refresh reveals a conflict on the same field', async () => {
    const wrapper = mountJobs()
    await flushPromises()
    const { vm, draft } = await openEditor(wrapper)
    draft.schedule = 'interval@12m'
    draft.status = 'disabled'
    const external = { ...job, schedule: 'interval@30m' }
    governanceApi.listJobs.mockResolvedValueOnce([external])

    await vm.loadData()
    await nextTick()

    expect(wrapper.get('[role="dialog"] [role="alert"]').text()).toContain('其他操作已更改同一项配置')
    expect(wrapper.get('[data-testid="save-job"]').attributes('disabled')).toBeDefined()
    await vm.saveJob()
    expect(governanceApi.updateJob).not.toHaveBeenCalled()
    expect(vm.jobEditor?.schedule).toBe('interval@12m')
    expect(vm.jobEditor?.baseline.schedule).toBe(job.schedule)
    expect(vm.jobs[0]?.schedule).toBe('interval@30m')

    const reloadConflict = wrapper.get('.job-config-conflict button')
    expect(reloadConflict.text()).toBe('载入最新')
    await reloadConflict.trigger('click')

    expect(wrapper.find('.job-config-conflict').exists()).toBe(false)
    expect(vm.jobEditor).toMatchObject({
      schedule: 'interval@30m',
      baseline: { schedule: 'interval@30m', status: 'enabled' },
      status: 'disabled',
    })
    expect(governanceApi.updateJob).not.toHaveBeenCalled()

    const saved = { ...external, status: 'disabled' }
    governanceApi.updateJob.mockResolvedValueOnce(saved)
    governanceApi.listJobs.mockResolvedValue([saved])
    await wrapper.get('[data-testid="save-job"]').trigger('click')
    await flushPromises()

    expect(governanceApi.updateJob).toHaveBeenCalledExactlyOnceWith(job.id, { status: 'disabled' }, accountToken)
    expect(vm.jobs).toEqual([saved])
  })

  it('rejects a late job list after an account change', async () => {
    let resolveOldRead!: (value: AgentJob[]) => void
    const wrapper = mountJobs()
    await flushPromises()
    const { vm } = await openEditor(wrapper)
    governanceApi.listJobs.mockImplementationOnce(() => new Promise(resolve => { resolveOldRead = resolve }))
    const oldRead = vm.loadData()
    expect(governanceApi.listJobs).toHaveBeenLastCalledWith(accountToken)

    const replacement = { ...job, schedule: 'interval@23m', status: 'disabled' }
    governanceApi.listJobs.mockResolvedValue([replacement])
    const nextToken = signInAsSecondAdmin()
    await flushPromises()
    expect(governanceApi.listJobs).toHaveBeenLastCalledWith(nextToken)
    expect(vm.jobEditor).toBeNull()
    expect(vm.jobs).toEqual([replacement])

    resolveOldRead([{ ...job, schedule: 'interval@17m' }])
    await oldRead
    expect(vm.jobs).toEqual([replacement])
    expect(vm.jobEditor).toBeNull()
    expect(governanceApi.updateJob).not.toHaveBeenCalled()
  })

  it('rejects an old save response and leaves the new account editor and jobs intact', async () => {
    let resolveOldSave!: (value: AgentJob) => void
    governanceApi.updateJob.mockImplementationOnce(() => new Promise(resolve => { resolveOldSave = resolve }))
    const wrapper = mountJobs()
    await flushPromises()
    const { vm, draft } = await openEditor(wrapper)
    draft.schedule = 'interval@17m'
    const saveFromFirstAdmin = vm.saveJob()
    expect(governanceApi.updateJob).toHaveBeenCalledExactlyOnceWith(job.id, { schedule: 'interval@17m' }, accountToken)

    const replacement = { ...job, schedule: 'interval@23m', status: 'disabled' }
    governanceApi.listJobs.mockResolvedValue([replacement])
    const nextToken = signInAsSecondAdmin()
    await flushPromises()
    expect(governanceApi.listJobs).toHaveBeenLastCalledWith(nextToken)
    expect(vm.jobSaving).toBe(false)
    expect(vm.jobEditor).toBeNull()
    const newEditor = await openEditor(wrapper)
    newEditor.draft.schedule = 'interval@25m'

    resolveOldSave({ ...job, schedule: 'interval@17m' })
    await saveFromFirstAdmin

    expect(vm.jobs).toEqual([replacement])
    expect(vm.jobEditor).toMatchObject({ schedule: 'interval@25m', baseline: { schedule: 'interval@23m' } })
    expect(governanceApi.listJobs).toHaveBeenCalledTimes(2)
    expect(governanceApi.updateJob).toHaveBeenCalledTimes(1)
    expect(messages.success).not.toHaveBeenCalled()
  })

  it('locks the editor while saving and ignores duplicate submissions', async () => {
    let resolveUpdate!: (value: AgentJob) => void
    governanceApi.updateJob.mockImplementationOnce(() => new Promise((resolve) => { resolveUpdate = resolve }))
    const wrapper = mountJobs()
    await flushPromises()
    const { vm, draft } = await openEditor(wrapper)
    draft.schedule = 'interval@12m'

    const saving = vm.saveJob()
    const duplicate = vm.saveJob()
    await flushPromises()
    await nextTick()

    expect(vm.jobSaving).toBe(true)
    const button = wrapper.get('[data-testid="save-job"]')
    expect(button.attributes('disabled')).toBeDefined()
    expect(button.attributes('aria-busy')).toBe('true')
    expect(governanceApi.updateJob).toHaveBeenCalledExactlyOnceWith(job.id, { schedule: 'interval@12m' }, accountToken)

    resolveUpdate({ ...job, schedule: 'interval@12m' })
    await Promise.all([saving, duplicate])
    expect(vm.jobSaving).toBe(false)
    expect(governanceApi.updateJob).toHaveBeenCalledTimes(1)
  })

  it('clears visible jobs and closes the editor when a same-account read is forbidden', async () => {
    const wrapper = mountJobs()
    await flushPromises()
    const { vm, draft } = await openEditor(wrapper)
    draft.schedule = 'interval@12m'
    governanceApi.listJobs.mockRejectedValueOnce({ code: 40300, message: '当前账号无法读取任务配置' })

    await vm.loadData()
    await nextTick()

    expect(governanceApi.listJobs).toHaveBeenLastCalledWith(accountToken)
    expect(userStore.token).toBe(accountToken)
    expect(vm.jobs).toEqual([])
    expect(vm.jobEditor).toBeNull()
    expect(wrapper.find('[role="dialog"]').exists()).toBe(false)
    expect(wrapper.find(`[data-testid="edit-job-${job.id}"]`).exists()).toBe(false)
    expect(wrapper.get('[role="alert"]').text()).toContain('当前账号无法读取任务配置')
    expect(governanceApi.updateJob).not.toHaveBeenCalled()
  })

  it.each([
    [40322, '当前账号无法修改此任务'],
    [40400, '调度任务不存在'],
  ])('removes only the affected row and discards a late GET after a %i update failure', async (code, message) => {
    const unaffected = { ...job, id: 2, job_code: 'unaffected_job', schedule: 'interval@22m' }
    governanceApi.listJobs.mockResolvedValueOnce([job, unaffected])
    governanceApi.updateJob.mockRejectedValueOnce({ code, message })
    const wrapper = mountJobs()
    await flushPromises()
    const { vm, draft } = await openEditor(wrapper)
    draft.schedule = 'interval@12m'

    let resolveOldRead!: (value: AgentJob[]) => void
    governanceApi.listJobs.mockImplementationOnce(() => new Promise(resolve => { resolveOldRead = resolve }))
    const oldRead = vm.loadData()
    expect(governanceApi.listJobs).toHaveBeenLastCalledWith(accountToken)
    expect(vm.loading).toBe(true)

    await vm.saveJob()
    expect(vm.jobs).toEqual([unaffected])
    expect(vm.loading).toBe(false)

    resolveOldRead([job, { ...unaffected, schedule: 'interval@18m' }])
    await oldRead
    await nextTick()

    expect(governanceApi.updateJob).toHaveBeenCalledExactlyOnceWith(job.id, { schedule: 'interval@12m' }, accountToken)
    expect(governanceApi.listJobs).toHaveBeenCalledTimes(2)
    expect(vm.jobs).toEqual([unaffected])
    expect(vm.jobEditor).toBeNull()
    expect(vm.jobSaving).toBe(false)
    expect(wrapper.find('[role="dialog"]').exists()).toBe(false)
    expect(wrapper.find(`[data-testid="edit-job-${job.id}"]`).exists()).toBe(false)
    expect(wrapper.find(`[data-testid="edit-job-${unaffected.id}"]`).exists()).toBe(true)
    expect(wrapper.get('[role="alert"]').text()).toContain(message)
    expect(messages.success).not.toHaveBeenCalled()
  })

  it('keeps edits and clears saving state after a failed configuration update', async () => {
    governanceApi.updateJob.mockRejectedValueOnce({ message: '调度器同步失败，请稍后重试' })
    const wrapper = mountJobs()
    await flushPromises()
    const { vm, draft } = await openEditor(wrapper)
    draft.schedule = 'interval@9m'

    await vm.saveJob()

    expect(vm.jobEditor?.schedule).toBe('interval@9m')
    expect(vm.jobSaving).toBe(false)
    expect(vm.jobSaveError).toBe('调度器同步失败，请稍后重试')
    expect(governanceApi.listJobs).toHaveBeenCalledTimes(1)
  })

  it('keeps the confirmed configuration and recent result when only the follow-up read fails', async () => {
    const original = { ...job, last_run_status: 'failed', last_run_error: '最近执行的历史失败原因' }
    const updated = { ...job, schedule: 'interval@12m', last_run_status: null, last_run_error: null }
    governanceApi.listJobs.mockResolvedValueOnce([original])
    governanceApi.updateJob.mockResolvedValueOnce(updated)
    const wrapper = mountJobs()
    await flushPromises()
    const { vm, draft } = await openEditor(wrapper)
    draft.schedule = 'interval@12m'
    governanceApi.listJobs.mockRejectedValueOnce({ message: '回查任务配置失败' })

    await vm.saveJob()
    await flushPromises()

    expect(governanceApi.updateJob).toHaveBeenCalledTimes(1)
    expect(governanceApi.listJobs).toHaveBeenCalledTimes(2)
    expect(messages.success).toHaveBeenCalledTimes(1)
    expect(vm.jobSaveError).toBe('')
    expect(vm.jobEditor).toBeNull()
    expect(vm.jobs[0]).toMatchObject({ schedule: 'interval@12m', last_run_status: 'failed', last_run_error: '最近执行的历史失败原因' })
    expect(wrapper.get('[data-column="计划"]').text()).toContain('每 12 分钟')
    expect(wrapper.text()).toContain('回查任务配置失败')
  })
})
