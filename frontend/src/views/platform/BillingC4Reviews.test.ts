import { flushPromises, mount } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const api = vi.hoisted(() => ({ list: vi.fn(), detail: vi.fn(), decide: vi.fn() }))
const account = vi.hoisted(() => ({ profile: { id: 2 }, token: 'session-a',
  change: null as null | ((id: number, token: string) => void) }))
vi.mock('@/api/billing', () => ({ listBillingC4Reviews: api.list, getBillingC4Review: api.detail,
  decideBillingReservationReconciliation: api.decide }))
vi.mock('@/utils/token', () => ({ getToken: () => account.token }))
vi.mock('@/stores/user', async () => {
  const { reactive } = await import('vue')
  const store = reactive(account)
  account.change = (id, token) => { store.token = token; store.profile.id = id }
  return { useUserStore: () => store }
})
import BillingC4Reviews from './BillingC4Reviews.vue'

const pending = {
  reservation: { id: 5, status: 'unknown', billable_kind: 'model', model_name: 'deepseek-flash',
    requested_milli: 5000, pricing_version: 'v1' },
  proposal: { id: 8, reservation_id: 5, actor_id: 1, decision: 'proposed', resolution: 'settle',
    provider_request_id: 'req-1', input_tokens: 10, output_tokens: 20, tool_successful_calls: null,
    actual_milli: 100, evidence_reference: '工单 1', evidence_sha256: 'a'.repeat(64), note: '核对', created_at: '2026-11-08T00:00:00Z' },
}

beforeEach(() => {
  Object.values(api).forEach(fn => fn.mockReset())
  account.profile.id = 2; account.token = 'session-a'
  api.list.mockResolvedValue({ items: [pending] }); api.detail.mockResolvedValue(pending)
  api.decide.mockResolvedValue({ reservation: { id: 5, status: 'settled' } })
})

describe('委任的账本复核', () => {
  it('首次读取失败只显示错误，刷新成功后才显示空队列', async () => {
    api.list.mockRejectedValueOnce(new Error('network')).mockResolvedValueOnce({ items: [] })
    const wrapper = mount(BillingC4Reviews)
    try {
      await flushPromises()
      expect(wrapper.get('[role="alert"]').text()).toContain('待复核列表加载失败')
      expect(wrapper.text()).not.toContain('暂无待复核提案')
      await wrapper.findAll('button').find(button => button.text() === '刷新')!.trigger('click')
      await flushPromises()
      expect(wrapper.find('[role="alert"]').exists()).toBe(false)
      expect(wrapper.get('[role="status"]').text()).toContain('暂无待复核提案')
    } finally { wrapper.unmount() }
  })

  it('只读取待审清单与详情，填写说明后复核', async () => {
    vi.spyOn(window, 'confirm').mockReturnValue(true)
    const wrapper = mount(BillingC4Reviews)
    await flushPromises()
    expect(wrapper.text()).toContain('待复核')
    expect(wrapper.text()).not.toContain('提交人工提案')
    await wrapper.get('[data-review="5"]').trigger('click'); await flushPromises()
    expect(api.detail).toHaveBeenCalledWith(5, 'session-a')
    expect(wrapper.text()).toContain('工单 1')
    await wrapper.get('#c4-review-note').setValue('已独立核对')
    await wrapper.get('[data-action="approve"]').trigger('click'); await flushPromises()
    expect(api.decide).toHaveBeenCalledWith(5, { expected_proposal_id: 8, decision: 'approve', note: '已独立核对' }, 'session-a')
    wrapper.unmount()
  })

  it('复核冲突时关闭旧提案和说明，刷新后要求重新核对替代提案', async () => {
    const replacement = { ...pending, proposal: { ...pending.proposal, id: 9, evidence_reference: '新证据' } }
    api.list.mockResolvedValueOnce({ items: [pending] }).mockResolvedValueOnce({ items: [replacement] })
    api.detail.mockResolvedValueOnce(pending).mockResolvedValueOnce(replacement)
    const conflict = '待复核提案已变更，请刷新后重新核对'
    api.decide.mockRejectedValueOnce({ code: 40900, message: conflict, detail: conflict, data: null })
    const wrapper = mount(BillingC4Reviews)
    try {
      await flushPromises()
      await wrapper.get('[data-review="5"]').trigger('click')
      await flushPromises()
      await wrapper.get('#c4-review-note').setValue('仅核对旧提案')
      await wrapper.findAll('button').find(button => button.text() === '拒绝')!.trigger('click')
      await flushPromises()
      expect(api.decide).toHaveBeenCalledWith(5, {
        expected_proposal_id: 8, decision: 'reject', note: '仅核对旧提案',
      }, 'session-a')
      expect(api.decide).toHaveBeenCalledTimes(1)
      expect(wrapper.find('[aria-label="提案详情"]').exists()).toBe(false)
      expect(wrapper.get('[role="alert"]').text()).toContain('重新核对')
      await wrapper.get('[data-review="5"]').trigger('click')
      await flushPromises()
      expect(wrapper.text()).toContain('新证据')
      expect((wrapper.get('#c4-review-note').element as HTMLTextAreaElement).value).toBe('')
    } finally { wrapper.unmount() }
  })

  it('分页复核成功后立即移除待办，刷新失败仍保留回执和其他待办', async () => {
    const other = { ...pending, reservation: { ...pending.reservation, id: 56 } }
    let rejectRefresh!: (reason: Error) => void
    api.list.mockResolvedValueOnce({ items: Array.from({ length: 51 }, (_, i) => ({
      ...pending, reservation: { ...pending.reservation, id: 100 + i },
    })) }).mockResolvedValueOnce({ items: [pending, other] })
      .mockImplementationOnce(() => new Promise((_, reject) => { rejectRefresh = reject }))
      .mockResolvedValueOnce({ items: [other] })
    const wrapper = mount(BillingC4Reviews)
    try {
      await flushPromises()
      await wrapper.findAll('button').find(button => button.text() === '下一页')!.trigger('click')
      await flushPromises()
      await wrapper.get('[data-review="5"]').trigger('click')
      await flushPromises()
      await wrapper.get('#c4-review-note').setValue('已独立核对')
      await wrapper.findAll('button').find(button => button.text() === '拒绝')!.trigger('click')
      await flushPromises()
      expect(api.decide).toHaveBeenCalledWith(5, { expected_proposal_id: 8, decision: 'reject', note: '已独立核对' }, 'session-a')
      expect(api.list).toHaveBeenLastCalledWith(51, 50, 'session-a')
      expect(wrapper.find('[data-review="5"]').exists()).toBe(false)
      expect(wrapper.find('[aria-label="提案详情"]').exists()).toBe(false)
      expect(wrapper.get('[role="status"]').text()).toBe('提案已拒绝。')

      rejectRefresh(new Error('network'))
      await flushPromises()
      expect(wrapper.get('[role="status"]').text()).toBe('提案已拒绝。')
      expect(wrapper.get('[role="alert"]').text()).toContain('待复核列表加载失败')
      expect(wrapper.find('[data-review="5"]').exists()).toBe(false)
      expect(wrapper.find('[data-review="56"]').exists()).toBe(true)
      await wrapper.get('[data-action="refresh"]').trigger('click')
      await flushPromises()
      expect(api.list).toHaveBeenLastCalledWith(51, 50, 'session-a')
      expect(wrapper.find('[role="alert"]').exists()).toBe(false)
      expect(wrapper.findAll('button').some(button => button.text() === '上一页')).toBe(true)
    } finally { wrapper.unmount() }
  })

  it('复核成功后的列表刷新遇到权限撤销会移除旧回执和待复核内容', async () => {
    api.list.mockResolvedValueOnce({ items: [pending] }).mockRejectedValueOnce({ code: 40300 })
    const wrapper = mount(BillingC4Reviews)
    try {
      await flushPromises()
      await wrapper.get('[data-review="5"]').trigger('click')
      await flushPromises()
      await wrapper.get('#c4-review-note').setValue('已核对')
      await wrapper.findAll('button').find(button => button.text() === '拒绝')!.trigger('click')
      await flushPromises()
      expect(wrapper.get('[role="alert"]').text()).toContain('尚无复核权限')
      expect(wrapper.text()).not.toContain('提案已拒绝')
      expect(wrapper.find('[data-review="5"]').exists()).toBe(false)
      expect(wrapper.find('[aria-label="提案详情"]').exists()).toBe(false)
    } finally { wrapper.unmount() }
  })

  it('切换账号后忽略旧账号的提案结果和队列刷新', async () => {
    let resolveOld!: (value: unknown) => void
    api.decide.mockImplementationOnce(() => new Promise(resolve => { resolveOld = resolve }))
    api.list.mockImplementation((_limit, _offset, token) => Promise.resolve({
      items: token === 'session-a' ? [pending] : [
        { ...pending, reservation: { ...pending.reservation, id: 6 } },
      ],
    }))
    const wrapper = mount(BillingC4Reviews)
    try {
      await flushPromises()
      await wrapper.get('[data-review="5"]').trigger('click')
      await flushPromises()
      await wrapper.get('#c4-review-note').setValue('已核对')
      await wrapper.findAll('button').find(button => button.text() === '拒绝')!.trigger('click')
      await flushPromises()

      account.change?.(3, 'session-b')
      await flushPromises()
      const calls = api.list.mock.calls.length
      expect(wrapper.find('[data-review="6"]').exists()).toBe(true)
      resolveOld({ reservation: { id: 5, status: 'unknown' } })
      await flushPromises()
      expect(api.list).toHaveBeenCalledTimes(calls)
      expect(wrapper.find('[data-review="6"]').exists()).toBe(true)
      expect(wrapper.find('[data-review="5"]').exists()).toBe(false)
      expect(wrapper.text()).not.toContain('提案已拒绝')
    } finally { wrapper.unmount() }
  })

  it('自己提交的提案不可审批', async () => {
    api.detail.mockResolvedValue({ ...pending, proposal: { ...pending.proposal, actor_id: 2 } })
    const wrapper = mount(BillingC4Reviews)
    await flushPromises(); await wrapper.get('[data-review="5"]').trigger('click'); await flushPromises()
    expect(wrapper.text()).toContain('不能复核自己的提案')
    expect(wrapper.find('[data-action="approve"]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('委任复核者能看到管理员提交的外部工具计数并独立核验', async () => {
    api.detail.mockResolvedValue({ ...pending, proposal: { ...pending.proposal,
      model_search_calls_evidence: 0, model_fetch_calls_evidence: 0 } })
    const wrapper = mount(BillingC4Reviews)
    await flushPromises(); await wrapper.get('[data-review="5"]').trigger('click'); await flushPromises()
    expect(wrapper.text()).toContain('管理员提交：Search 0 · Fetch 0')
    expect(wrapper.text()).toContain('系统不会自动验证证据真实性')
    wrapper.unmount()
  })

  it('无委任权限时清除待审内容并提供明确状态', async () => {
    api.list.mockRejectedValue({ code: 40300 })
    const wrapper = mount(BillingC4Reviews)
    await flushPromises()
    expect(wrapper.text()).toContain('尚无复核权限')
    expect(wrapper.find('[data-review="5"]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('切换账号时不展示旧账号迟到的详情', async () => {
    let resolveOld!: (value: unknown) => void
    api.detail.mockReturnValue(new Promise(resolve => { resolveOld = resolve }))
    const wrapper = mount(BillingC4Reviews)
    await flushPromises(); await wrapper.get('[data-review="5"]').trigger('click'); await flushPromises()
    account.change?.(3, 'session-b')
    await flushPromises(); resolveOld(pending); await flushPromises()
    expect(wrapper.text()).not.toContain('工单 1')
    wrapper.unmount()
  })

  it('刚好五十条时没有空白下一页', async () => {
    api.list.mockResolvedValueOnce({ items: Array.from({ length: 50 }, (_, i) => ({
      ...pending, reservation: { ...pending.reservation, id: i + 1 },
    })) })
    const wrapper = mount(BillingC4Reviews)
    try {
      await flushPromises()
      expect(wrapper.findAll('[data-review]')).toHaveLength(50)
      expect(wrapper.findAll('button').some(button => button.text() === '下一页')).toBe(false)
    } finally { wrapper.unmount() }
  })

  it('最后一页为空时仍能返回上一页', async () => {
    api.list.mockResolvedValueOnce({ items: Array.from({ length: 51 }, (_, i) => ({
      ...pending, reservation: { ...pending.reservation, id: i + 1 },
    })) }).mockResolvedValueOnce({ items: [] }).mockResolvedValueOnce({ items: [pending] })
    const wrapper = mount(BillingC4Reviews)
    await flushPromises(); await wrapper.findAll('button').find(button => button.text() === '下一页')!.trigger('click')
    await flushPromises()
    expect(wrapper.text()).toContain('暂无待复核提案')
    await wrapper.findAll('button').find(button => button.text() === '上一页')!.trigger('click'); await flushPromises()
    expect(api.list).toHaveBeenLastCalledWith(51, 0, 'session-a')
    wrapper.unmount()
  })
})
