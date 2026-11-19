import { flushPromises, mount } from '@vue/test-utils'
import { nextTick } from 'vue'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ fetch: vi.fn(), billingFetch: vi.fn(), token: 'session-a', init: vi.fn(), setOption: vi.fn(), resize: vi.fn(), dispose: vi.fn() }))
const account = vi.hoisted(() => ({ profile: { id: 1 } as { id: number } | null, token: 'session-a' }))
vi.mock('@/api/personalUsage', () => ({ getPersonalTokenUsage: mocks.fetch, getPersonalBillingUsage: mocks.billingFetch }))
vi.mock('@/utils/token', () => ({ getToken: () => mocks.token }))
vi.mock('@/stores/user', async () => {
  const { reactive } = await import('vue')
  const store = reactive(account)
  return { useUserStore: () => store }
})
vi.mock('echarts/core', () => ({
  use: vi.fn(),
  init: mocks.init,
}))
import PersonalTokenUsage from './PersonalTokenUsage.vue'
import { useUserStore } from '@/stores/user'

const emptyPlatformCost = {
  timezone: 'UTC',
  days: 30,
  start_date: '2026-10-01',
  end_date: '2026-10-31',
  total_tokens: 0,
  input_tokens: 0,
  output_tokens: 0,
  calls: 0,
  settled_calls: 0,
  unknown_calls: 0,
  pending_calls: 0,
  actual_cost_cny_micros: 0,
  daily: [],
}

let billingWidth: number
let notifyResize: ResizeObserverCallback | undefined
const originalResizeObserver = window.ResizeObserver

beforeEach(() => {
  mocks.token = 'session-a'
  account.token = 'session-a'; account.profile = { id: 1 }
  mocks.fetch.mockReset(); mocks.billingFetch.mockReset(); mocks.setOption.mockReset()
  mocks.init.mockReset().mockReturnValue({ setOption: mocks.setOption, resize: mocks.resize, dispose: mocks.dispose })
  mocks.resize.mockReset()
  mocks.dispose.mockReset()
  mocks.billingFetch.mockResolvedValue({ timezone: 'UTC', items: [], scope_note: '仅统计计费记录。' })
  billingWidth = 600
  notifyResize = undefined
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(function (this: HTMLElement) {
    const billing = this.closest<HTMLElement>('#usage-billing-view')
    return billing ? (billing.style.display === 'none' ? 0 : billingWidth) : 600
  })
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(280)
  window.ResizeObserver = class {
    constructor(notify: ResizeObserverCallback) { notifyResize = notify }
    observe() {}
    unobserve() {}
    disconnect() {}
  }
})

afterEach(() => {
  vi.restoreAllMocks()
  window.ResizeObserver = originalResizeObserver
})

describe('个人 Token 用量', () => {
  it('以可切换视图保留调用日志和计费图，费用明细默认折叠', async () => {
    mocks.fetch.mockResolvedValue({ timezone: 'UTC', platform_cost: emptyPlatformCost, days: 30, start_date: '2026-10-31', end_date: '2026-10-31',
      total_tokens: 12, input_tokens: 10, output_tokens: 2, component_unknown_calls: 0,
      known_calls: 1, unknown_calls: 0, daily: [{ date: '2026-10-31', tokens: 12, calls: 1, known_calls: 1, unknown_calls: 0 }] })
    mocks.billingFetch.mockResolvedValue({ timezone: 'UTC', scope_note: '仅统计计费记录。', items: [] })
    const wrapper = mount(PersonalTokenUsage, { attachTo: document.body })
    await flushPromises()
    const logButton = wrapper.get('[data-view="logs"]')
    const billingButton = wrapper.get('[data-view="billing"]')
    expect(logButton.attributes('aria-pressed')).toBe('true')
    expect(wrapper.get('#usage-log-view').isVisible()).toBe(true)
    expect(wrapper.get('#usage-billing-view').isVisible()).toBe(false)
    await billingButton.trigger('click')
    await nextTick()
    expect(billingButton.attributes('aria-pressed')).toBe('true')
    expect(wrapper.get('#usage-log-view').isVisible()).toBe(false)
    expect(wrapper.get('#usage-billing-view').isVisible()).toBe(true)
    const details = wrapper.get('details.billing-details')
    expect(details.attributes('open')).toBeUndefined()
    expect(details.text()).toContain('独立 Search 扣费')
    expect(details.find('table').exists()).toBe(true)
    wrapper.unmount()
  })
  it('计费图表首次可见且尺寸有效时才建立，切页不会重复建立', async () => {
    mocks.fetch.mockResolvedValue({ timezone: 'UTC', platform_cost: emptyPlatformCost, days: 30, start_date: '2026-10-31', end_date: '2026-10-31',
      total_tokens: 0, input_tokens: 0, output_tokens: 0, component_unknown_calls: 0,
      known_calls: 0, unknown_calls: 0, daily: [] })
    billingWidth = 0
    const wrapper = mount(PersonalTokenUsage, { attachTo: document.body })
    await flushPromises()
    expect(mocks.init).toHaveBeenCalledTimes(1)
    expect(mocks.init).toHaveBeenLastCalledWith(wrapper.get('#usage-log-view .chart').element)

    await wrapper.get('[data-view="billing"]').trigger('click')
    await nextTick()
    expect(mocks.init).toHaveBeenCalledTimes(1)
    billingWidth = 600
    expect(notifyResize).toBeTypeOf('function')
    notifyResize?.([], {} as ResizeObserver)
    expect(mocks.init).toHaveBeenCalledTimes(2)
    expect(mocks.init).toHaveBeenLastCalledWith(wrapper.get('#usage-billing-view .chart').element)

    await wrapper.get('[data-view="logs"]').trigger('click')
    await wrapper.get('[data-view="billing"]').trigger('click')
    await nextTick()
    expect(mocks.init).toHaveBeenCalledTimes(2)
    expect(mocks.resize).toHaveBeenCalled()
    wrapper.unmount()
    expect(mocks.dispose).toHaveBeenCalledTimes(2)
  })

  it('展示账号用量，缺失用量显示未知', async () => {
    mocks.fetch.mockResolvedValue({
      timezone: 'UTC', platform_cost: emptyPlatformCost, days: 30, start_date: '2026-10-30', end_date: '2026-10-31',
      total_tokens: 1234, input_tokens: 1000, output_tokens: 234, component_unknown_calls: 1,
      known_calls: 1, unknown_calls: 1,
      daily: [
        { date: '2026-10-30', tokens: 1234, calls: 1, known_calls: 1, unknown_calls: 0 },
        { date: '2026-10-31', tokens: null, calls: 1, known_calls: 0, unknown_calls: 1 },
      ],
    })
    const wrapper = mount(PersonalTokenUsage)
    await flushPromises()
    expect(mocks.fetch).toHaveBeenCalledWith(30, 'session-a')
    expect(wrapper.text()).toContain('1,234')
    expect(wrapper.text()).toContain('未知')
    expect(wrapper.text()).toContain('不代表支付账单')
    expect(mocks.setOption.mock.calls[0][0].series[0].data).toEqual([1234, null])
    wrapper.unmount()
  })

  it('请求失败时允许重试', async () => {
    mocks.fetch.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({
      timezone: 'UTC', platform_cost: emptyPlatformCost, days: 30, start_date: '2026-10-31', end_date: '2026-10-31',
      total_tokens: 0, input_tokens: 0, output_tokens: 0, component_unknown_calls: 0,
      known_calls: 0, unknown_calls: 0,
      daily: [{ date: '2026-10-31', tokens: 0, calls: 0, known_calls: 0, unknown_calls: 0 }],
    })
    const wrapper = mount(PersonalTokenUsage)
    await flushPromises()
    expect(wrapper.get('[role="alert"]').text()).toContain('加载失败')
    await wrapper.get('[role="alert"] button').trigger('click')
    await flushPromises()
    expect(wrapper.text()).toContain('没有模型调用记录')
    wrapper.unmount()
  })

  it('显示当前账号发起的企业与个人计费调用', async () => {
    mocks.fetch.mockResolvedValue({ timezone: 'UTC', platform_cost: emptyPlatformCost, days: 7, start_date: '2026-10-25', end_date: '2026-10-31',
      total_tokens: 0, input_tokens: 0, output_tokens: 0, component_unknown_calls: 0,
      known_calls: 0, unknown_calls: 0, daily: [] })
    mocks.billingFetch.mockResolvedValue({ timezone: 'UTC', scope_note: '按账号归集。', items: [
      { date: '2026-10-31', input_tokens: 100, output_tokens: 25, reported_calls: 1,
        unknown_calls: 1, pending_calls: 0, charged_milli: 500,
        enterprise_wallet_charged_milli: 300, personal_wallet_charged_milli: 200,
        server_tool_search_calls: 2, server_tool_fetch_calls: 1, server_tool_usage_reported_calls: 1,
        search_success_calls: 1, search_charged_milli: 1800, search_unknown_calls: 0, search_unknown_milli: 0,
        search_pending_calls: 1, search_pending_milli: 1800, search_not_billable_calls: 0,
        fetch_success_calls: 0, fetch_charged_milli: 0, fetch_unknown_calls: 0, fetch_unknown_milli: 0,
        fetch_pending_calls: 0, fetch_pending_milli: 0, fetch_not_billable_calls: 0 },
    ] })
    const wrapper = mount(PersonalTokenUsage)
    await flushPromises()
    expect(mocks.billingFetch).toHaveBeenCalledWith(30, 'session-a')
    expect(wrapper.text()).toContain('计费系统记录的个人与企业调用')
    expect(wrapper.text()).toContain('模型已确认扣费积分0.5')
    expect(wrapper.text()).toContain('独立 Search 扣费1.8')
    expect(wrapper.text()).toContain('0.5')
    expect(wrapper.text()).toContain('企业钱包扣费 0.3 积分')
    expect(wrapper.text()).toContain('独立 Search 成功')
    expect(wrapper.text()).toContain('独立 Search 扣费')
    expect(wrapper.text()).toContain('独立 Search 待处理（冻结）')
    expect(wrapper.text()).toContain('独立 Fetch 成功')
    expect(wrapper.text()).toContain('模型内 Search / Fetch 计数请求')
    await wrapper.get('[data-view="billing"]').trigger('click')
    expect(wrapper.get('#usage-billing-view [role="status"]').text()).toContain('未知或待结算')
    expect(wrapper.text()).toContain('2')
    expect(mocks.setOption.mock.calls[1][0].series[0].data).toEqual([125])
    wrapper.unmount()
  })

  it('待结算用量在计费趋势中显示断点，不伪装为零', async () => {
    mocks.fetch.mockResolvedValue({ timezone: 'UTC', platform_cost: emptyPlatformCost, days: 30, start_date: '2026-10-31', end_date: '2026-10-31',
      total_tokens: 0, input_tokens: 0, output_tokens: 0, component_unknown_calls: 0,
      known_calls: 0, unknown_calls: 0, daily: [] })
    mocks.billingFetch.mockResolvedValue({ timezone: 'UTC', scope_note: '按账号归集。', items: [
      { date: '2026-10-31', input_tokens: 0, output_tokens: 0, reported_calls: 0,
        unknown_calls: 0, pending_calls: 1, charged_milli: 0,
        enterprise_wallet_charged_milli: 0, personal_wallet_charged_milli: 0,
        server_tool_search_calls: 0, server_tool_fetch_calls: 0, server_tool_usage_reported_calls: 0,
        search_success_calls: 0, search_charged_milli: 0, search_unknown_calls: 0, search_unknown_milli: 0,
        search_pending_calls: 0, search_pending_milli: 0, search_not_billable_calls: 0,
        fetch_success_calls: 0, fetch_charged_milli: 0, fetch_unknown_calls: 0, fetch_unknown_milli: 0,
        fetch_pending_calls: 1, fetch_pending_milli: 1800, fetch_not_billable_calls: 0 },
    ] })

    const wrapper = mount(PersonalTokenUsage)
    await flushPromises()
    await wrapper.get('[data-view="billing"]').trigger('click')
    await nextTick()
    expect(mocks.setOption.mock.calls[1][0].series[0].data).toEqual([null])
    expect(wrapper.text()).toContain('待结算调用')
    wrapper.unmount()
  })

  it('统计时间在浮层内编辑，取消不读取，应用只读一次对应时段', async () => {
    mocks.fetch.mockResolvedValue({
      timezone: 'UTC', platform_cost: emptyPlatformCost, days: 30, start_date: '2026-10-01', end_date: '2026-10-31',
      total_tokens: 0, input_tokens: 0, output_tokens: 0, component_unknown_calls: 0, known_calls: 0, unknown_calls: 0, daily: [],
    })
    const wrapper = mount(PersonalTokenUsage, { global: { stubs: {
      PrismOptionsDialog: { props: ['modelValue'], template: '<section v-if="modelValue"><slot/><slot name="footer"/></section>' },
      ElButton: { props: ['disabled'], template: '<button type="button" :disabled="disabled"><slot/></button>' },
    } } })
    await flushPromises()
    const open = wrapper.get('[aria-haspopup="dialog"]')
    const action = (text: string) => wrapper.findAll('button').find(button => button.text() === text)!
    await open.trigger('click')
    await wrapper.get('input[value="7"]').setValue(true)
    expect(mocks.fetch).toHaveBeenCalledTimes(1)
    expect(mocks.billingFetch).toHaveBeenCalledTimes(1)
    await action('取消').trigger('click')
    expect(open.text()).toContain('30')
    await open.trigger('click')
    expect((wrapper.get('input[value="30"]').element as HTMLInputElement).checked).toBe(true)
    await wrapper.get('input[value="90"]').setValue(true)
    let finish!: (value: unknown) => void
    mocks.fetch.mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
    await action('应用').trigger('click'); await flushPromises()
    expect(open.attributes('disabled')).toBeUndefined()
    expect(wrapper.find('[aria-busy="true"]').exists()).toBe(true)
    finish({
      timezone: 'UTC', platform_cost: emptyPlatformCost, days: 90, start_date: '2026-08-03', end_date: '2026-10-31',
      total_tokens: 0, input_tokens: 0, output_tokens: 0, component_unknown_calls: 0, known_calls: 0, unknown_calls: 0, daily: [],
    })
    await flushPromises()
    expect(mocks.fetch.mock.calls).toEqual([[30, 'session-a'], [90, 'session-a']])
    expect(mocks.billingFetch.mock.calls).toEqual([[30, 'session-a'], [90, 'session-a']])
    expect(open.text()).toContain('90')
    wrapper.unmount()
  })

  it('刷新确认没有平台承担记录时回到调用日志，失败时保留上次数据', async () => {
    const usage = {
      timezone: 'UTC', days: 30, start_date: '2026-10-01', end_date: '2026-10-31',
      total_tokens: 0, input_tokens: 0, output_tokens: 0, component_unknown_calls: 0,
      known_calls: 0, unknown_calls: 0, daily: [],
    }
    mocks.fetch
      .mockResolvedValueOnce({ ...usage, platform_cost: { ...emptyPlatformCost, calls: 1 } })
      .mockRejectedValueOnce(new Error('网络暂不可用'))
      .mockResolvedValueOnce({ ...usage, platform_cost: emptyPlatformCost })
    const wrapper = mount(PersonalTokenUsage, { attachTo: document.body })
    await flushPromises()
    await wrapper.get('[data-view="platform"]').trigger('click')
    const refresh = wrapper.findAll('button').find(button => button.text() === '刷新')!
    await refresh.trigger('click'); await flushPromises()
    expect(wrapper.get('[data-view="platform"]').attributes('aria-pressed')).toBe('true')
    expect(wrapper.get('#usage-platform-view').isVisible()).toBe(true)
    await refresh.trigger('click'); await flushPromises()
    expect(wrapper.find('[data-view="platform"]').exists()).toBe(false)
    expect(wrapper.get('[data-view="logs"]').attributes('aria-pressed')).toBe('true')
    expect(wrapper.get('#usage-log-view').isVisible()).toBe(true)
    wrapper.unmount()
  })

  it('认证会话失效时清除已显示的旧账号用量', async () => {
    mocks.fetch.mockResolvedValue({
      timezone: 'UTC', platform_cost: emptyPlatformCost, days: 30, start_date: '2026-10-31', end_date: '2026-10-31',
      total_tokens: 1234, input_tokens: 1000, output_tokens: 234, component_unknown_calls: 0,
      known_calls: 1, unknown_calls: 0,
      daily: [{ date: '2026-10-31', tokens: 1234, calls: 1, known_calls: 1, unknown_calls: 0 }],
    })
    const wrapper = mount(PersonalTokenUsage)
    await flushPromises()
    expect(wrapper.text()).toContain('1,234')
    window.dispatchEvent(new Event('prism:auth-expired'))
    await flushPromises()
    expect(wrapper.text()).not.toContain('1,234')
    wrapper.unmount()
  })

  it('同标签静默切换账号时立即清除旧数据并加载新账号用量', async () => {
    const response = (total: number) => ({
      timezone: 'UTC', platform_cost: emptyPlatformCost, days: 30, start_date: '2026-10-31', end_date: '2026-10-31',
      total_tokens: total, input_tokens: total, output_tokens: 0, component_unknown_calls: 0,
      known_calls: 1, unknown_calls: 0,
      daily: [{ date: '2026-10-31', tokens: total, calls: 1, known_calls: 1, unknown_calls: 0 }],
    })
    mocks.fetch.mockResolvedValueOnce(response(1234))
    const wrapper = mount(PersonalTokenUsage)
    await flushPromises()
    expect(wrapper.text()).toContain('1,234')

    let resolveNew!: (value: ReturnType<typeof response>) => void
    mocks.fetch.mockImplementationOnce(() => new Promise(resolve => { resolveNew = resolve }))
    mocks.token = 'session-b'
    useUserStore().token = 'session-b'
    useUserStore().profile!.id = 2
    await nextTick()
    expect(wrapper.text()).not.toContain('1,234')
    await flushPromises()

    expect(mocks.fetch).toHaveBeenLastCalledWith(30, 'session-b')
    resolveNew(response(5678))
    await flushPromises()
    expect(wrapper.text()).not.toContain('1,234')
    expect(wrapper.text()).toContain('5,678')
    expect(mocks.fetch).toHaveBeenLastCalledWith(30, 'session-b')
    wrapper.unmount()
  })

  it('丢弃账号切换前迟到的用量响应', async () => {
    const response = (total: number) => ({
      timezone: 'UTC', platform_cost: emptyPlatformCost, days: 30, start_date: '2026-10-31', end_date: '2026-10-31',
      total_tokens: total, input_tokens: total, output_tokens: 0, component_unknown_calls: 0,
      known_calls: 1, unknown_calls: 0,
      daily: [{ date: '2026-10-31', tokens: total, calls: 1, known_calls: 1, unknown_calls: 0 }],
    })
    let resolveOld!: (value: ReturnType<typeof response>) => void
    mocks.fetch.mockImplementationOnce(() => new Promise(resolve => { resolveOld = resolve }))
    const wrapper = mount(PersonalTokenUsage)
    await flushPromises()
    expect(mocks.fetch).toHaveBeenCalledWith(30, 'session-a')

    mocks.fetch.mockResolvedValueOnce(response(5678))
    mocks.token = 'session-b'
    useUserStore().token = 'session-b'
    useUserStore().profile!.id = 2
    await flushPromises()
    expect(wrapper.text()).toContain('5,678')

    resolveOld(response(1234))
    await flushPromises()
    expect(wrapper.text()).toContain('5,678')
    expect(wrapper.text()).not.toContain('1,234')
    wrapper.unmount()
  })
})
