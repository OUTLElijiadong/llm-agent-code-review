import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mock = vi.hoisted(() => ({
  overview: vi.fn(), issue: vi.fn(), accounts: vi.fn(), companies: vi.fn(),
  account: { id: 10, token: 'root-a', admin: true },
  changeAccess: null as null | ((admin: boolean) => void),
}))
vi.mock('@/api/billingAdminOverview', () => ({
  getBillingAdminOverview: mock.overview,
  createBillingAdminWalletTopup: mock.issue,
}))
vi.mock('@/api/user', () => ({ getUsers: mock.accounts }))
vi.mock('@/api/billing', () => ({ listGrantTargetEnterprises: mock.companies }))
vi.mock('@/utils/token', () => ({ getToken: () => mock.account.token }))
vi.mock('@/stores/user', async () => {
  const { reactive } = await import('vue')
  const state = reactive(mock.account)
  mock.changeAccess = admin => { state.admin = admin }
  return {
    useUserStore: () => ({
      get profile() { return { id: state.id } },
      get token() { return state.token },
      isSuperAdmin: () => state.admin,
    }),
  }
})

import BillingWalletOverview from './BillingWalletOverview.vue'

const overview = {
  as_of: '2026-11-18T12:00:00Z',
  days: 30,
  payments: { gross_fen: 2500, refunds_fen: 500, net_fen: 2000, paid_count: 2 },
  wallet: {
    personal_available_milli: 125_750, enterprise_available_milli: 600_000,
    reserved_milli: 7000, refund_reserved_milli: 8000, admin_issued_milli: 500_000, wallet_charge_milli: 12_345,
    paid_count: 1,
  },
  cost: {
    platform_cny_micros: 30_001, platform_pending_count: 1,
    unpriced_member_requests: 2, documented_difference_cny_micros: null,
  },
  pricing: null,
}

const dialogStub = {
  props: ['modelValue'],
  template: '<div v-if="modelValue" role="dialog"><slot /><slot name="footer" /></div>',
}
const buttonStub = {
  props: ['type', 'nativeType', 'loading'],
  template: '<button :type="nativeType || \'button\'"><slot /></button>',
}

function render(attachTo?: HTMLElement) {
  return mount(BillingWalletOverview, {
    attachTo, global: { stubs: { ElDialog: dialogStub, ElButton: buttonStub } },
  })
}

beforeEach(() => {
  mock.changeAccess?.(true)
  mock.overview.mockReset().mockResolvedValue(overview)
  mock.issue.mockReset()
  mock.accounts.mockReset().mockResolvedValue({ items: [{ id: 15, username: 'target' }] })
  mock.companies.mockReset().mockResolvedValue({ items: [{ id: 45, name: '甲企业' }] })
  sessionStorage.clear()
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
})

describe('计费总览', () => {
  it('渠道、模型成本、可用或人工发放积分以各自单位显示，未知收支差显示待核算', async () => {
    const wrapper = render()
    await flushPromises()

    expect(mock.overview).toHaveBeenCalledWith(30, 'root-a', expect.any(AbortSignal))
    expect(wrapper.get('[data-metric="net"]').text()).toContain('20.00')
    expect(wrapper.get('[data-metric="cost"]').text()).toContain('0.030001')
    expect(wrapper.get('[data-metric="difference"]').text()).toBe('待核算')
    const wallet = wrapper.get('[aria-label="积分账本"]')
    const payments = wrapper.get('[aria-label="渠道收支"]')
    expect(wallet.text()).toContain('500 积分')
    expect(wallet.text()).toContain('余额支付订单1')
    expect(payments.text()).toContain('渠道支付订单2')
    expect(payments.text()).not.toMatch(/人工发放|余额支付订单/)
    expect(wallet.text()).not.toContain('渠道支付订单')
    expect(wrapper.text()).toContain('当前费率待核准')
    wrapper.unmount()
  })

  it('旧接口缺少余额支付订单数量时显示未知，真实零笔则显示 0', async () => {
    const { paid_count: _paidCount, ...legacyWallet } = overview.wallet
    mock.overview.mockResolvedValueOnce({ ...overview, wallet: legacyWallet })
      .mockResolvedValueOnce({ ...overview, wallet: { ...overview.wallet, paid_count: 0 } })

    const legacy = render()
    await flushPromises()
    expect(legacy.get('[aria-label="积分账本"]').text()).toContain('余额支付订单未知')
    legacy.unmount()

    const current = render()
    await flushPromises()
    expect(current.get('[aria-label="积分账本"]').text()).toContain('余额支付订单0')
    current.unmount()
  })

  it('后台刷新失败标记旧快照，重试后就地恢复，且保留展开明细', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
    let finishRetry!: (value: typeof overview) => void
    mock.overview.mockResolvedValueOnce(overview).mockRejectedValueOnce(new Error('offline'))
      .mockReturnValueOnce(new Promise(resolve => { finishRetry = resolve }))
    const wrapper = render(document.body)
    await flushPromises()

    const details = wrapper.get('details').element as HTMLDetailsElement
    details.open = true
    const summary = wrapper.get('summary')
    ;(summary.element as HTMLElement).focus()
    vi.advanceTimersByTime(60_000)
    await flushPromises()

    expect(mock.overview).toHaveBeenCalledTimes(2)
    expect(wrapper.get('[data-metric="net"]').text()).toContain('20.00')
    expect(details.open).toBe(true)
    expect(document.activeElement).toBe(summary.element)
    expect(wrapper.get('[role="status"]').text()).toContain('保留上次数据')
    const status = wrapper.get('[role="status"]')
    const retry = status.get('button')
    await retry.trigger('click')
    expect(mock.overview).toHaveBeenCalledTimes(3)
    expect((retry.element as HTMLButtonElement).disabled).toBe(true)
    expect(wrapper.get('[data-metric="net"]').text()).toContain('20.00')
    finishRetry({
      ...overview, as_of: '2026-11-18T12:01:00Z', payments: { ...overview.payments, net_fen: 2100 },
    })
    await flushPromises()

    expect(wrapper.get('details').element).toBe(details)
    expect(details.open).toBe(true)
    expect(wrapper.get('[data-metric="net"]').text()).toContain('21.00')
    expect(wrapper.get('time').attributes('datetime')).toBe('2026-11-18T12:01:00Z')
    expect(status.text()).toBe('')
    wrapper.unmount()
  })

  it('首次加载失败与保留旧快照使用不同状态', async () => {
    mock.overview.mockRejectedValueOnce(new Error('offline'))
    const wrapper = render()
    await flushPromises()

    const status = wrapper.get('[role="status"]')
    expect(status.text()).toContain('计费总览暂不可用')
    expect(status.text()).not.toContain('保留上次数据')
    expect(wrapper.get('[data-metric="net"]').text()).toBe('—')
    await status.get('button').trigger('click')
    await flushPromises()

    expect(status.text()).toBe('')
    expect(wrapper.get('[data-metric="net"]').text()).toContain('20.00')
    wrapper.unmount()
  })

  it('收到权限拒绝后立即清除总览和打开的发放弹窗', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
    mock.overview.mockResolvedValueOnce(overview).mockRejectedValueOnce({ code: 40300 })
    const wrapper = render()
    await flushPromises()
    await wrapper.get('button').trigger('click')
    expect(wrapper.find('[role="dialog"]').exists()).toBe(true)

    vi.advanceTimersByTime(60_000)
    await flushPromises()
    expect(wrapper.find('[data-metric="net"]').exists()).toBe(false)
    expect(wrapper.find('[role="dialog"]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('身份降权后丢弃迟到的总览，不显示旧数据', async () => {
    let finish!: (value: unknown) => void
    mock.overview.mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
    const wrapper = render()
    await flushPromises()
    mock.changeAccess?.(false)
    finish(overview)
    await flushPromises()

    expect(wrapper.find('[data-metric="net"]').exists()).toBe(false)
    expect(wrapper.text()).not.toContain('500 积分')
    wrapper.unmount()
  })

  it('发放后以新快照为准，拒绝已取消读取的迟到结果', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
    let finishStale!: (value: typeof overview) => void
    mock.overview.mockResolvedValueOnce(overview)
      .mockReturnValueOnce(new Promise(resolve => { finishStale = resolve }))
      .mockResolvedValueOnce({ ...overview, wallet: { ...overview.wallet, personal_available_milli: 126_750 } })
    mock.issue.mockResolvedValueOnce({ owner_id: 15, owner_type: 'user', amount_milli: 1000, source: 'admin_topup' })
    const wrapper = render()
    try {
      await flushPromises()
      vi.advanceTimersByTime(60_000)
      await flushPromises()
      const staleSignal = mock.overview.mock.calls[1][2] as AbortSignal
      await wrapper.get('button').trigger('click')
      const dialog = wrapper.get('[role="dialog"]')
      const search = dialog.get('input[autocomplete="off"]')
      await search.setValue('target')
      await search.trigger('keydown', { key: 'Enter' })
      await flushPromises()
      await dialog.get('select').setValue('15')
      await dialog.get('input[inputmode="decimal"]').setValue('1')
      await dialog.get('textarea').setValue('积分补充')
      await dialog.get('form').trigger('submit')
      await flushPromises()

      expect(staleSignal.aborted).toBe(true)
      expect(mock.overview).toHaveBeenCalledTimes(3)
      finishStale(overview)
      await flushPromises()
      expect(wrapper.get('[aria-label="积分账本"]').text()).toContain('126.75 积分')
    } finally { wrapper.unmount() }
  })

  it('在统一弹窗发放企业积分，失败重试复用请求编号并清晰显示归属', async () => {
    mock.issue.mockRejectedValueOnce(new Error('timeout'))
      .mockResolvedValueOnce({ owner_id: 45, owner_type: 'enterprise', amount_milli: 1251, source: 'admin_topup', replayed: true })
    const wrapper = render()
    await flushPromises()
    await wrapper.get('button').trigger('click')

    const dialog = wrapper.get('[role="dialog"]')
    await dialog.get('input[value="enterprise"]').setValue(true)
    const search = dialog.get('input[autocomplete="off"]')
    await search.setValue('target')
    await search.trigger('keydown', { key: 'Enter' })
    await flushPromises()
    await dialog.get('select').setValue('15')
    await flushPromises()
    const selects = dialog.findAll('select')
    await selects[1].setValue('45')
    await dialog.get('input[inputmode="decimal"]').setValue('1.251')
    await dialog.get('textarea').setValue('账本额度补充')
    await dialog.get('form').trigger('submit')
    await flushPromises()
    expect(mock.issue.mock.calls[0][0]).toMatchObject({
      owner_type: 'enterprise', owner_id: 45, amount_milli: 1251, reason: '账本额度补充',
    })
    expect(dialog.text()).toContain('结果待确认')
    await dialog.get('form').trigger('submit')
    await flushPromises()

    expect(mock.issue.mock.calls[1]).toEqual(mock.issue.mock.calls[0])
    expect(wrapper.find('[role="dialog"]').exists()).toBe(false)
    expect(wrapper.text()).toContain('甲企业 已发放 1.251 积分')
    wrapper.unmount()
  })
})
