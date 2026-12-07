import { flushPromises, mount } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const api = vi.hoisted(() => ({ list: vi.fn(), get: vi.fn(), decide: vi.fn(), cancellations: vi.fn(), decideCancellation: vi.fn(), propose: vi.fn() }))
const account = vi.hoisted(() => ({
  profile: { id: 5 } as { id: number; username?: string; role?: string },
  token: 'review-session',
  change: null as null | ((id: number, token: string) => void),
}))
vi.mock('@/api/billing', () => ({ listBillingRateReviews: api.list, getBillingRateReview: api.get, decideBillingRateReview: api.decide, listBillingRateCancellations: api.cancellations, decideBillingRateCancellation: api.decideCancellation, proposeBillingRateCancellation: api.propose }))
vi.mock('@/utils/token', () => ({ getToken: () => account.token }))
vi.mock('@/stores/user', async () => {
  const { reactive } = await import('vue'); const store = reactive(account)
  account.change = (id, token) => { store.profile.id = id; store.token = token }
  return { useUserStore: () => store }
})
import BillingRateReviews from './BillingRateReviews.vue'
const row = { id: 2, created_by: 9, version_key: 'a'.repeat(64), effective_at: '2099-01-01T00:00:00Z',
  change_note: '价格更新', source_url: 'https://api-docs.deepseek.com/quick_start/pricing/', source_checked_at: '2026-11-08T00:00:00Z',
  model_cny_source_url: null, model_cny_source_checked_at: null, fx_source_url: 'https://www.boc.cn/sourcedb/whpj/index.html',
  fx_source_checked_at: '2026-11-08T00:00:00Z', fx_cny_per_usd: 7, source_sha256: 'b'.repeat(64), credit_pack_price_fen: 400,
  credit_pack_credits: 1000, tool_cny_source_url: null, tool_usd_source_url: null, tool_cny_source_checked_at: null, tool_usd_source_checked_at: null,
  tool_search_cost_cny_micros_per_success: 0, tool_search_price_milli_per_success: 0, tool_fetch_cost_cny_micros_per_success: 0,
  tool_fetch_price_milli_per_success: 0, tool_margin_bps: { search: null, fetch: null }, margin_bps: {}, supplier_price_diff: { increases: [], decreases: [] },
  tool_supplier_price_diff: { increases: [], decreases: [] }, items: [] }
const future = { id: 8, effective_at: '2099-03-02T00:00:00Z', version_key: 'c'.repeat(64) }
const cancellation = { id: 13, catalog_id: future.id, status: 'pending', proposed_by: 5,
  proposal_note: '核验价格来源', proposed_at: '2026-11-08T00:00:00Z',
  catalog: { ...row, ...future, status: 'approved' } }
beforeEach(() => { Object.values(api).forEach(fn => fn.mockReset()); account.profile.id = 5; account.token = 'review-session';
  api.cancellations.mockResolvedValue({ items: [] }); api.list.mockResolvedValue({ items: [row] }); api.get.mockResolvedValue(row); api.decide.mockResolvedValue(row) })
describe('费率待复核', () => {
  it('首次读取失败只显示错误，刷新成功后才显示空队列', async () => {
    api.list.mockRejectedValueOnce(new Error('network')).mockResolvedValueOnce({ items: [] })
    const wrapper = mount(BillingRateReviews)
    try {
      await flushPromises()
      expect(wrapper.get('[role="alert"]').text()).toContain('待审费率加载失败')
      expect(wrapper.text()).not.toContain('暂无待审草稿')
      await wrapper.findAll('button').find(button => button.text() === '刷新')!.trigger('click')
      await flushPromises()
      expect(wrapper.find('[role="alert"]').exists()).toBe(false)
      expect(wrapper.get('[role="status"]').text()).toContain('暂无待审草稿')
    } finally { wrapper.unmount() }
  })

  it('展示真实待审详情并使用独立费率审批接口', async () => {
    const wrapper = mount(BillingRateReviews); await flushPromises()
    await wrapper.get('[data-review="2"]').trigger('click'); await flushPromises()
    expect(wrapper.text()).toContain('价格更新')
    await wrapper.get('[data-action="approve"]').trigger('click'); await flushPromises()
    expect(api.decide).toHaveBeenCalledWith(2, 'approve', '', 'review-session')
    wrapper.unmount()
  })

  it('草稿复核成功后读取失败时保留回执并移除该草稿', async () => {
    api.list.mockResolvedValueOnce({ items: [row] }).mockRejectedValueOnce(new Error('network'))
    const wrapper = mount(BillingRateReviews)
    try {
      await flushPromises()
      await wrapper.get('[data-review="2"]').trigger('click')
      await flushPromises()
      await wrapper.get('[data-action="approve"]').trigger('click')
      await flushPromises()
      expect(wrapper.find('[data-review="2"]').exists()).toBe(false)
      expect(wrapper.find('[aria-label="费率详情"]').exists()).toBe(false)
      expect(wrapper.get('[role="status"]').text()).toContain('费率已批准')
      expect(wrapper.get('[role="alert"]').text()).toContain('加载失败')
    } finally { wrapper.unmount() }
  })

  it('取消复核成功后读取失败时保留回执并移除该申请', async () => {
    api.cancellations.mockResolvedValueOnce({ items: [{ ...cancellation, proposed_by: 9 }] })
      .mockRejectedValueOnce(new Error('network'))
    api.decideCancellation.mockResolvedValue({ ...cancellation, status: 'approved' })
    const wrapper = mount(BillingRateReviews)
    try {
      await flushPromises()
      await wrapper.get('[data-cancellation="13"]').trigger('click')
      await wrapper.get('#rate-cancel-note').setValue('核验通过')
      await wrapper.get('[data-action="approve-cancel"]').trigger('click')
      await flushPromises()
      expect(wrapper.find('[data-cancellation="13"]').exists()).toBe(false)
      expect(wrapper.find('[aria-label="取消申请详情"]').exists()).toBe(false)
      expect(wrapper.get('[role="status"]').text()).toContain('取消申请已批准')
      expect(wrapper.get('[role="alert"]').text()).toContain('加载失败')
    } finally { wrapper.unmount() }
  })

  it('复核人从待生效费率提出取消，随后在同一队列查看但不能自审', async () => {
    api.list.mockResolvedValueOnce({ items: [], future_items: [future] })
      .mockResolvedValueOnce({ items: [], future_items: [] })
    api.cancellations.mockResolvedValueOnce({ items: [] }).mockResolvedValueOnce({ items: [cancellation] })
    api.propose.mockResolvedValue(cancellation)
    const wrapper = mount(BillingRateReviews)
    try {
      await flushPromises()
      await wrapper.get('[data-future-rate="8"]').trigger('click')
      const submit = wrapper.get('[data-action="request-cancellation"]')
      expect(submit.attributes('disabled')).toBeDefined()
      await wrapper.get('#rate-proposal-note').setValue(' 核验价格来源 ')
      await wrapper.get('form').trigger('submit')
      await flushPromises()
      expect(api.propose).toHaveBeenCalledExactlyOnceWith(8, '核验价格来源', 'review-session')
      expect(wrapper.find('[data-future-rate="8"]').exists()).toBe(false)
      expect(wrapper.text()).toContain('等待另一位费率复核人决定')
      await wrapper.get('[data-cancellation="13"]').trigger('click')
      expect(wrapper.text()).toContain('不能复核自己的取消申请')
      expect(wrapper.find('[data-action="approve-cancel"]').exists()).toBe(false)
    } finally { wrapper.unmount() }
  })

  it('打开的草稿跨过截止时间会禁用批准，仍然可以拒绝', async () => {
    const deadline = Date.parse('2026-11-18T16:43:00.322Z')
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
    vi.setSystemTime(deadline)
    const draft = { ...row, effective_at: '2026-11-18T17:43:00.322' }
    api.list.mockResolvedValue({ items: [draft] })
    api.get.mockResolvedValue(draft)
    const wrapper = mount(BillingRateReviews)
    try {
      await flushPromises()
      await wrapper.get('[data-review="2"]').trigger('click')
      await flushPromises()
      const approve = wrapper.get('[data-action="approve"]')
      expect((approve.element as HTMLButtonElement).disabled).toBe(false)
      await vi.advanceTimersByTimeAsync(1)
      expect((approve.element as HTMLButtonElement).disabled).toBe(true)
      expect(wrapper.text()).toContain('审批已截止')
      expect(api.decide).not.toHaveBeenCalled()
      await wrapper.get('#rate-review-note').setValue('已过审批窗口')
      const reject = wrapper.findAll('button').find(button => button.text() === '拒绝')!
      await reject.trigger('click')
      await flushPromises()
      expect(api.decide).toHaveBeenCalledWith(2, 'reject', '已过审批窗口', 'review-session')
    } finally {
      wrapper.unmount()
      vi.useRealTimers()
    }
  })

  it('切换账号后不显示旧账号迟到的费率详情', async () => {
    let resolve!: (value: unknown) => void
    api.get.mockReturnValueOnce(new Promise(done => { resolve = done }))
    const wrapper = mount(BillingRateReviews); await flushPromises()
    await wrapper.get('[data-review="2"]').trigger('click'); await flushPromises()
    account.change?.(8, 'new-session'); await flushPromises()
    resolve(row); await flushPromises()
    expect(wrapper.text()).not.toContain('价格更新')
    wrapper.unmount()
  })
  it('取消申请展示目录事实，过期决定不会说成取消成功', async () => {
    api.cancellations.mockResolvedValue({ items: [{ id: 13, catalog_id: 2, status: 'pending', proposed_by: 9,
      proposal_note: '价格来源待核验', proposed_at: '2026-11-08T00:00:00Z', catalog: row }] })
    api.decideCancellation.mockResolvedValue({ id: 13, status: 'expired' })
    const wrapper = mount(BillingRateReviews); await flushPromises()
    await wrapper.get('[data-cancellation="13"]').trigger('click'); await flushPromises()
    expect(wrapper.text()).toContain('价格来源待核验')
    expect(wrapper.text()).toContain('价格更新')
    await wrapper.get('#rate-cancel-note').setValue('核验通过')
    await wrapper.get('[data-action="approve-cancel"]').trigger('click'); await flushPromises()
    expect(api.decideCancellation).toHaveBeenCalledWith(13, 'approve', '核验通过', 'review-session')
    expect(wrapper.text()).toContain('申请已过期，费率未取消')
    wrapper.unmount()
  })

  it('不能复核本人取消申请', async () => {
    api.cancellations.mockResolvedValue({ items: [{ id: 13, catalog_id: 2, status: 'pending', proposed_by: 5,
      proposal_note: '申请取消', proposed_at: '2026-11-08T00:00:00Z', catalog: row }] })
    const wrapper = mount(BillingRateReviews); await flushPromises()
    await wrapper.get('[data-cancellation="13"]').trigger('click')
    expect(wrapper.text()).toContain('不能复核自己的取消申请')
    expect(wrapper.find('[data-action="approve-cancel"]').exists()).toBe(false)
    expect(api.decideCancellation).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  it('一条列表先网络失败时仍处理另一条列表迟到的撤权', async () => {
    let reject!: (cause: unknown) => void
    api.list.mockResolvedValueOnce({ items: [row], future_items: [future, { ...future, id: 9 }] })
      .mockRejectedValueOnce(new Error('network'))
    api.cancellations.mockResolvedValueOnce({ items: [cancellation] })
      .mockReturnValueOnce(new Promise((_resolve, fail) => { reject = fail }))
    const wrapper = mount(BillingRateReviews)
    try {
      await flushPromises()
      expect(wrapper.find('[data-future-rate="8"]').exists()).toBe(false)
      expect(wrapper.find('[data-future-rate="9"]').exists()).toBe(true)
      await wrapper.get('[data-action="refresh"]').trigger('click')
      await flushPromises()
      reject({ code: 40300 })
      await flushPromises()
      expect(wrapper.get('[role="alert"]').text()).toContain('无费率复核权限')
      expect(wrapper.find('[data-review="2"]').exists()).toBe(false)
      expect(wrapper.find('[data-future-rate="9"]').exists()).toBe(false)
      expect(wrapper.find('[data-cancellation="13"]').exists()).toBe(false)
    } finally { wrapper.unmount() }
  })

  it('不允许自审并在撤权时清除详情', async () => {
    api.get.mockResolvedValueOnce({ ...row, created_by: 5 })
    const wrapper = mount(BillingRateReviews); await flushPromises()
    await wrapper.get('[data-review="2"]').trigger('click'); await flushPromises()
    expect(wrapper.text()).toContain('不能复核自己的草稿')
    expect(wrapper.find('[data-action="approve"]').exists()).toBe(false)
    api.list.mockRejectedValueOnce({ code: 40300 })
    await wrapper.get('[data-action="refresh"]').trigger('click'); await flushPromises()
    expect(wrapper.text()).toContain('无费率复核权限')
    expect(wrapper.text()).not.toContain('价格更新')
    wrapper.unmount()
  })

  it('唯一超级管理员 admin 可在待复核页直接批准自己的草稿', async () => {
    account.profile = { id: 1, username: 'admin', role: 'super_admin' }
    api.get.mockResolvedValueOnce({ ...row, created_by: 1 })
    const wrapper = mount(BillingRateReviews)
    await flushPromises()
    await wrapper.get('[data-review="2"]').trigger('click')
    await flushPromises()
    expect(wrapper.text()).not.toContain('不能复核自己的草稿')
    await wrapper.get('[data-action="approve"]').trigger('click')
    await flushPromises()
    expect(api.decide).toHaveBeenCalledWith(2, 'approve', '', 'review-session')
    wrapper.unmount()
  })

  it('待审费率详情将供应商微美元/微元同步换算为易读金额与毛利标签', async () => {
    const pricedRow = {
      ...row,
      model_cny_source_url: 'https://api-docs.deepseek.com/zh-cn/quick_start/pricing/',
      model_cny_source_checked_at: '2026-11-08T00:00:00Z',
      margin_bps: { 'deepseek-flash': { input_bps: 4962, output_bps: 2500 } },
      items: [{
        model_name: 'deepseek-flash',
        input_rate_numerator: 1, input_rate_denominator: 1,
        output_rate_numerator: 4, output_rate_denominator: 1,
        provider_input_usd_micros_per_million: 300000,
        provider_output_usd_micros_per_million: 1200000,
        provider_input_cny_micros_per_million: 2000000,
        provider_output_cny_micros_per_million: 8000000,
      }],
    }
    api.list.mockResolvedValueOnce({ items: [pricedRow], future_items: [future] })
    api.get.mockResolvedValueOnce(pricedRow)
    const wrapper = mount(BillingRateReviews)
    await flushPromises()
    await wrapper.get('[data-review="2"]').trigger('click')
    await flushPromises()
    expect(wrapper.text()).toContain('$0.30')
    expect(wrapper.text()).toContain('¥2.00')
    expect(wrapper.text()).toContain('输入 49.62%')
    expect(wrapper.find('.margin-pill.is-ok').exists()).toBe(true)
    expect(wrapper.find('.margin-pill.is-warn').exists()).toBe(true)
    wrapper.unmount()
  })
})
