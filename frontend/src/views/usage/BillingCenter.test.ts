import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mock = vi.hoisted(() => ({
  pricing: vi.fn(), wallet: vi.fn(), entitlement: vi.fn(), orders: vi.fn(), companyWallet: vi.fn(),
  enterpriseOrders: vi.fn(),
  createOrder: vi.fn(), refreshOrder: vi.fn(), cancelOrder: vi.fn(), getOrder: vi.fn(),
  getRefund: vi.fn(), requestRefund: vi.fn(), listEnterprises: vi.fn(), qr: vi.fn(),
  walletQuote: vi.fn(), walletPurchase: vi.fn(), getRenewal: vi.fn(), saveRenewal: vi.fn(),
}))
const account = vi.hoisted(() => ({ profile: { id: 1 }, token: null as string | null, isAdmin: () => false }))
vi.mock('@/api/billing', () => ({
  getBillingPricing: mock.pricing, getBillingWallet: mock.wallet, getBillingEntitlement: mock.entitlement,
  getBillingOrders: mock.orders, getEnterpriseBillingWallet: mock.companyWallet,
  getEnterpriseBillingOrders: mock.enterpriseOrders,
  createBillingOrder: mock.createOrder, refreshBillingOrder: mock.refreshOrder,
  cancelBillingOrder: mock.cancelOrder, getBillingOrder: mock.getOrder,
  getBillingRefund: mock.getRefund, requestBillingRefund: mock.requestRefund,
}))
vi.mock('@/api/billingWallet', () => ({
  quoteWalletSubscription: mock.walletQuote, buyWalletSubscription: mock.walletPurchase,
  getWalletAutoRenewal: mock.getRenewal, updateWalletAutoRenewal: mock.saveRenewal,
}))
vi.mock('@/api/enterprise', () => ({ listMyEnterprises: mock.listEnterprises }))
vi.mock('vue-router', () => ({ useRoute: () => ({ query: {} }) }))
vi.mock('@/stores/user', async () => {
  const { reactive } = await import('vue')
  const store = reactive(account)
  return { useUserStore: () => store }
})
vi.mock('qrcode', () => ({ default: { toDataURL: mock.qr } }))

import BillingCenter from './BillingCenter.vue'
import { useUserStore } from '@/stores/user'

function mountBillingCenter() {
  return mount(BillingCenter, {
    global: {
      stubs: {
        'el-dialog': {
          props: ['modelValue'],
          template: '<div v-if="modelValue" class="payment-dialog-stub"><slot /><slot name="footer" /></div>',
        },
      },
    },
  })
}

const pricing = (salesEnabled: boolean, version = 'catalog-v1', creditPackPriceFen = 400) => ({
  currency: 'CNY' as const,
  pricing_version: version,
  credit_pack: { credits: 1000, price_fen: creditPackPriceFen },
  reviewer_month: { credits: 5000, price_fen: 4900 },
  enterprise_seat_month: { credits: 5000, price_fen: 6900 },
  model_milli_per_token: {}, billable_models: [],
  channels: { alipay: salesEnabled, wechat: salesEnabled }, sales_enabled: salesEnabled,
})

beforeEach(() => {
  useUserStore().profile!.id = 1
  useUserStore().token = ''
  localStorage.removeItem('review_token')
  sessionStorage.clear()
  Object.values(mock).forEach(fn => fn.mockReset())
  mock.pricing.mockResolvedValue(pricing(false))
  mock.wallet.mockResolvedValue({ available_milli: 1_234_000 })
  mock.entitlement.mockResolvedValue({ reviewer: false, enforcement_enabled: true })
  mock.orders.mockResolvedValue([])
  mock.companyWallet.mockResolvedValue({ available_milli: 2_500_000 })
  mock.enterpriseOrders.mockResolvedValue([])
  mock.listEnterprises.mockResolvedValue([])
  mock.qr.mockResolvedValue('data:image/png;base64,qr')
  mock.getRefund.mockResolvedValue(null)
  mock.walletQuote.mockImplementation(async input => ({
    ...input, enterprise_id: input.enterprise_id ?? null, pricing_version: 'catalog-v1',
    amount_milli: 500_000, available_milli: 1_000_000,
  }))
  mock.getRenewal.mockResolvedValue({ enabled: false, quantity: null, max_amount_milli: null })
})
afterEach(() => { vi.unstubAllGlobals() })

describe('计费中心', () => {
  it('切换订单时忽略前一订单迟到的退款查询', async () => {
    const makeOrder = (id: string) => ({ order_no: id, product: 'personal_credits', amount_fen: 400, quantity: 1,
      channel: 'alipay', status: 'paid', payment_status: 'paid', created_at: '2026-11-01T00:00:00' })
    const a = makeOrder('order-a'), b = makeOrder('order-b')
    mock.orders.mockResolvedValue([a, b])
    mock.getOrder.mockImplementation(async (id: string) => id === 'order-a' ? a : b)
    let finishA!: (value: unknown) => void
    mock.getRefund.mockReturnValueOnce(new Promise(resolve => { finishA = resolve })).mockResolvedValueOnce(null)
    const wrapper = mountBillingCenter(); await flushPromises()
    let buttons = wrapper.findAll('button').filter(item => item.text() === '查看')
    await buttons[0]!.trigger('click'); await flushPromises()
    buttons = wrapper.findAll('button').filter(item => item.text() === '查看')
    await buttons[1]!.trigger('click'); await flushPromises()
    finishA({ status: 'requested', reason: 'A 的退款原因' }); await flushPromises()
    expect(wrapper.text()).not.toContain('A 的退款原因')
    expect(wrapper.text()).toContain('提交退款申请')
    wrapper.unmount()
  })

  it('切换订单时忽略前一订单迟到的二维码', async () => {
    const makeOrder = (id: string) => ({ order_no: id, product: 'personal_credits', amount_fen: 400, quantity: 1,
      channel: 'alipay', status: 'created', payment_status: 'ready', payment_code_url: `alipay://${id}`,
      created_at: '2026-11-01T00:00:00' })
    const a = makeOrder('order-a'), b = makeOrder('order-b')
    mock.orders.mockResolvedValue([a, b])
    mock.getOrder.mockImplementation(async (id: string) => id === 'order-a' ? a : b)
    let finishA!: (value: string) => void
    mock.qr.mockReturnValueOnce(new Promise(resolve => { finishA = resolve })).mockResolvedValueOnce('qr-b')
    const wrapper = mountBillingCenter(); await flushPromises()
    let buttons = wrapper.findAll('button').filter(item => item.text() === '查看')
    await buttons[0]!.trigger('click'); await flushPromises()
    buttons = wrapper.findAll('button').filter(item => item.text() === '查看')
    await buttons[1]!.trigger('click'); await flushPromises()
    finishA('qr-a'); await flushPromises()
    expect(wrapper.get('img[alt="支付二维码，请使用对应支付应用扫码"]').attributes('src')).toBe('qr-b')
    expect(wrapper.get('.order-panel').text()).toContain('order-b')
    wrapper.unmount()
  })

  it('账号切换后忽略支付查单中迟到的旧个人余额', async () => {
    const pending = { order_no: 'order-a', product: 'personal_credits', amount_fen: 400, quantity: 1,
      channel: 'alipay', status: 'created', payment_status: 'ready', created_at: '2026-11-01T00:00:00' }
    mock.orders.mockResolvedValue([pending]); mock.getOrder.mockResolvedValue(pending)
    mock.refreshOrder.mockResolvedValue({ ...pending, status: 'paid', payment_status: 'paid' })
    let finishWallet!: (value: unknown) => void
    mock.wallet.mockResolvedValueOnce({ available_milli: 1_000_000 })
      .mockReturnValueOnce(new Promise(resolve => { finishWallet = resolve }))
      .mockResolvedValue({ available_milli: 9_000_000 })
    const wrapper = mountBillingCenter(); await flushPromises()
    await wrapper.findAll('button').find(item => item.text() === '查看')!.trigger('click'); await flushPromises()
    await wrapper.findAll('button').find(item => item.text() === '查询支付状态')!.trigger('click'); await flushPromises()
    useUserStore().profile!.id = 2; await flushPromises()
    finishWallet({ available_milli: 1_000_000 }); await flushPromises()
    expect(wrapper.get('.summary-card strong').text()).toBe('9,000')
    wrapper.unmount()
  })

  it('企业切换后忽略查单中迟到的旧企业余额', async () => {
    mock.listEnterprises.mockResolvedValue([
      { id: 10, name: '甲公司', role: 'admin', status: 'active' },
      { id: 20, name: '乙公司', role: 'admin', status: 'active' },
    ])
    const order = { order_no: 'company-a', enterprise_id: 10, product: 'enterprise_credits', amount_fen: 400,
      quantity: 1, channel: 'alipay', status: 'paid', payment_status: 'paid', created_at: '2026-11-01T00:00:00' }
    mock.enterpriseOrders.mockImplementation(async (id: number) => id === 10 ? [order] : [])
    mock.getOrder.mockResolvedValue(order); mock.refreshOrder.mockResolvedValue(order)
    let finishWallet!: (value: unknown) => void
    mock.companyWallet.mockImplementation((id: number) => id === 20
      ? Promise.resolve({ available_milli: 9_000_000 })
      : mock.companyWallet.mock.calls.filter(call => call[0] === 10).length > 1
        ? new Promise(resolve => { finishWallet = resolve }) : Promise.resolve({ available_milli: 1_000_000 }))
    const wrapper = mountBillingCenter(); await flushPromises()
    await wrapper.findAll('button').find(item => item.text() === '企业账户')!.trigger('click'); await flushPromises()
    await wrapper.findAll('button').find(item => item.text() === '查看')!.trigger('click'); await flushPromises()
    await wrapper.findAll('button').find(item => item.text() === '查询支付状态')!.trigger('click'); await flushPromises()
    await wrapper.get('select').setValue('20'); await flushPromises()
    finishWallet({ available_milli: 1_000_000 }); await flushPromises()
    expect(wrapper.text()).toContain('乙公司 企业积分9,000')
    wrapper.unmount()
  })

  it('会话存储不可用且下单结果未知时，同页面相同购买复用请求标识', async () => {
    mock.pricing.mockResolvedValue(pricing(true)); mock.createOrder.mockRejectedValue(new Error('timeout'))
    const get = Storage.prototype.getItem, set = Storage.prototype.setItem
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(function (this: Storage, key: string) {
      if (this === sessionStorage) throw new Error('blocked')
      return get.call(this, key)
    })
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, key: string, value: string) {
      if (this === sessionStorage) throw new Error('blocked')
      set.call(this, key, value)
    })
    const wrapper = mountBillingCenter(); await flushPromises()
    const open = () => wrapper.findAll('button').find(item => item.text() === '选择支付方式')!
    const confirm = () => wrapper.findAll('button').find(item => item.text() === '确认并创建订单')!
    await open().trigger('click'); await confirm().trigger('click'); await flushPromises()
    await open().trigger('click'); await confirm().trigger('click'); await flushPromises()
    expect(mock.createOrder).toHaveBeenCalledTimes(2)
    expect(mock.createOrder.mock.calls[0]![0].client_request_id).toBe(mock.createOrder.mock.calls[1]![0].client_request_id)
    expect(wrapper.text()).toContain('刷新页面后')
    wrapper.unmount()
    vi.restoreAllMocks()
  })

  it('展示个人余额，并在销售门关闭时禁用支付下单', async () => {
    const wrapper = mountBillingCenter()
    await flushPromises()
    expect(wrapper.text()).toContain('1,234')
    expect(wrapper.text()).toContain('线上收款暂未开放')
    const button = wrapper.findAll('button').find(item => item.text() === '选择支付方式')!
    expect(button.attributes('disabled')).toBeDefined()
    expect(mock.createOrder).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  it('用户核价时关闭弹窗，迟到的报价不会创建订单或影响重新打开的确认', async () => {
    let finishOld!: (value: ReturnType<typeof pricing>) => void
    let finishNew!: (value: ReturnType<typeof pricing>) => void
    mock.pricing.mockResolvedValueOnce(pricing(true))
      .mockReturnValueOnce(new Promise(resolve => { finishOld = resolve }))
      .mockReturnValueOnce(new Promise(resolve => { finishNew = resolve }))
    mock.createOrder.mockRejectedValue(new Error('offline'))
    const wrapper = mountBillingCenter(); await flushPromises()
    const open = () => wrapper.findAll('button').find(item => item.text() === '选择支付方式')!
    const confirm = () => wrapper.findAll('button').find(item => item.text() === '确认并创建订单')!
    await open().trigger('click')
    await confirm().trigger('click')
    await wrapper.findAll('button').find(item => item.text() === '返回')!.trigger('click')
    expect(wrapper.find('.payment-dialog-stub').exists()).toBe(false)
    await open().trigger('click')
    await confirm().trigger('click')
    finishOld(pricing(true)); await flushPromises()
    expect(mock.createOrder).not.toHaveBeenCalled()
    expect(wrapper.text()).toContain('正在核对价格')
    finishNew(pricing(true)); await flushPromises()
    expect(mock.createOrder).toHaveBeenCalledTimes(1)
    wrapper.unmount()
  })

  it('审查员月卡不受隐藏的积分包数量影响，弹窗只显示商品和金额', async () => {
    mock.pricing.mockResolvedValue(pricing(true))
    const wrapper = mountBillingCenter()
    await flushPromises()
    await wrapper.get('input[type="number"]').setValue('0')
    await wrapper.get('select').setValue('reviewer_month')

    const open = wrapper.findAll('button').find(item => item.text() === '选择支付方式')!
    expect(open.attributes('disabled')).toBeUndefined()
    await open.trigger('click')

    const dialog = wrapper.get('.payment-dialog-stub')
    expect(dialog.text()).toContain('个人审查员月度会员')
    expect(dialog.text()).toContain('¥49.00')
    expect(dialog.text()).not.toContain('数量')
    wrapper.unmount()
  })

  it('按服务端价格创建支付宝订单，展示二维码并只在查单确认后显示已支付', async () => {
    mock.pricing.mockResolvedValue(pricing(true))
    const order = {
      order_no: 'pr_personal_1', product: 'personal_credits', amount_fen: 400, quantity: 1,
      channel: 'alipay', status: 'created', payment_status: 'ready', payment_code_url: 'alipay://pay/order-1',
      payment_expires_at: '2026-11-02T00:00:00', created_at: '2026-11-01T00:00:00',
    }
    mock.createOrder.mockResolvedValue(order)
    mock.getOrder.mockResolvedValue(order)
    mock.refreshOrder.mockResolvedValue({
      order_no: 'pr_personal_1', product: 'personal_credits', amount_fen: 400, quantity: 1,
      channel: 'alipay', status: 'paid', payment_status: 'paid', created_at: '2026-11-01T00:00:00',
    })
    const wrapper = mountBillingCenter()
    await flushPromises()
    await wrapper.findAll('button').find(item => item.text() === '选择支付方式')!.trigger('click')
    expect(wrapper.find('.payment-dialog-stub').exists()).toBe(true)
    expect(wrapper.find('.payment-dialog-stub').text()).toContain('¥4.00')
    expect(mock.createOrder).not.toHaveBeenCalled()
    await wrapper.findAll('button').find(item => item.text() === '确认并创建订单')!.trigger('click')
    await flushPromises()
    expect(mock.createOrder).toHaveBeenCalledWith(expect.objectContaining({
      product: 'personal_credits', quantity: 1, channel: 'alipay', client_request_id: expect.any(String),
      expected_pricing_version: 'catalog-v1', expected_amount_fen: 400,
    }))
    const dialog = () => wrapper.get('.payment-dialog-stub')
    expect(dialog().get('img').attributes('src')).toBe('data:image/png;base64,qr')
    expect(dialog().text()).toContain('等待支付')
    expect(dialog().find('input[type="radio"]').exists()).toBe(false)
    await dialog().findAll('button').find(button => button.text() === '关闭')!.trigger('click')
    expect(wrapper.find('.payment-dialog-stub').exists()).toBe(false)
    expect(mock.cancelOrder).not.toHaveBeenCalled()

    mock.getOrder.mockRejectedValueOnce({ response: { status: 404 } })
    await wrapper.findAll('button').find(button => button.text() === '继续支付')!.trigger('click')
    expect(dialog().find('img').exists()).toBe(false)
    await flushPromises()
    expect(dialog().text()).toContain('订单详情加载失败')
    expect(dialog().find('[href^="alipay://"]').exists()).toBe(false)
    await dialog().findAll('button').find(button => button.text() === '关闭')!.trigger('click')
    await wrapper.findAll('button').find(button => button.text() === '继续支付')!.trigger('click')
    await flushPromises()
    expect(mock.getOrder).toHaveBeenCalledWith(order.order_no)
    expect(mock.createOrder).toHaveBeenCalledTimes(1)
    expect(dialog().text()).toContain(order.order_no)
    await dialog().findAll('button').find(item => item.text() === '查询支付状态')!.trigger('click')
    await flushPromises()
    expect(mock.refreshOrder).toHaveBeenCalledWith(order.order_no)
    expect(dialog().text()).toContain('已支付')
    expect(dialog().find('img').exists()).toBe(false)
    expect(mock.wallet).toHaveBeenCalledTimes(2)
    wrapper.unmount()
  })

  it('企业购买席位包时传入企业名和席位数，不向用户端信任价格输入', async () => {
    mock.pricing.mockResolvedValue(pricing(true))
    mock.createOrder.mockResolvedValue({
      order_no: 'pr_enterprise_1', product: 'enterprise_create', amount_fen: 20700, quantity: 3,
      channel: 'wechat', status: 'created', payment_status: 'ready', payment_code_url: 'weixin://pay/order-1',
      created_at: '2026-11-01T00:00:00',
    })
    const wrapper = mountBillingCenter()
    await flushPromises()
    await wrapper.findAll('button').find(item => item.text() === '企业账户')!.trigger('click')
    await wrapper.get('input[autocomplete="organization"]').setValue('棱镜研发公司')
    await wrapper.get('input[type="number"]').setValue('3')
    await wrapper.findAll('button').find(item => item.text() === '选择支付方式')!.trigger('click')
    await wrapper.get('input[type="radio"][value="wechat"]').setValue()
    await wrapper.findAll('button').find(item => item.text() === '确认并创建订单')!.trigger('click')
    await flushPromises()
    expect(mock.createOrder).toHaveBeenCalledWith(expect.objectContaining({
      product: 'enterprise_create', quantity: 3, channel: 'wechat', enterprise_name: '棱镜研发公司',
    }))
    expect(wrapper.text()).toContain('¥207.00')
    wrapper.unmount()
  })

  it('既有企业的续费确认弹窗明确显示付款企业', async () => {
    mock.pricing.mockResolvedValue(pricing(true))
    mock.listEnterprises.mockResolvedValue([{ id: 31, name: '棱镜研发', role: 'admin', status: 'active' }])
    const wrapper = mountBillingCenter()
    await flushPromises()
    await wrapper.findAll('button').find(item => item.text() === '企业账户')!.trigger('click')
    await wrapper.findAll('button').find(item => item.text() === '选择支付方式')!.trigger('click')

    expect(wrapper.get('.payment-dialog-stub').text()).toContain('棱镜研发')
    wrapper.unmount()
  })

  it('确认下单前刷新报价，发现金额变化时要求重新确认且不提前下单', async () => {
    mock.pricing.mockResolvedValueOnce(pricing(true, 'catalog-v1', 400))
      .mockResolvedValue(pricing(true, 'catalog-v2', 550))
    const wrapper = mountBillingCenter()
    await flushPromises()
    await wrapper.findAll('button').find(item => item.text() === '选择支付方式')!.trigger('click')
    await wrapper.findAll('button').find(item => item.text() === '确认并创建订单')!.trigger('click')
    await flushPromises()

    expect(mock.createOrder).not.toHaveBeenCalled()
    expect(wrapper.get('.payment-dialog-stub').text()).toContain('¥5.50')
    expect(wrapper.text()).toContain('价格已更新')
    wrapper.unmount()
  })

  it('仅显示企业所有者或管理员的企业钱包入口', async () => {
    mock.listEnterprises.mockResolvedValue([
      { id: 10, name: '甲公司', role: 'owner', status: 'active' },
      { id: 20, name: '乙公司', role: 'member', status: 'active' },
    ])
    const wrapper = mountBillingCenter()
    await flushPromises()
    await wrapper.findAll('button').find(item => item.text() === '企业账户')!.trigger('click')
    expect(wrapper.text()).toContain('甲公司 企业积分')
    expect(wrapper.text()).not.toContain('乙公司 企业积分')
    expect(mock.companyWallet).toHaveBeenCalledWith(10)
    wrapper.unmount()
  })

  it('企业管理员可查看企业级订单并打开由其他管理员创建的企业订单', async () => {
    mock.listEnterprises.mockResolvedValue([{ id: 10, name: '甲公司', role: 'admin', status: 'active' }])
    const row = {
      order_no: 'pr_company_order_1', enterprise_id: 10, product: 'enterprise_credits', amount_fen: 800,
      quantity: 2, channel: 'wechat', status: 'paid', payment_status: 'paid', created_at: '2026-11-01T00:00:00',
    }
    mock.enterpriseOrders.mockResolvedValue([row])
    mock.getOrder.mockResolvedValue(row)

    const wrapper = mountBillingCenter()
    await flushPromises()
    await wrapper.findAll('button').find(item => item.text() === '企业账户')!.trigger('click')
    await flushPromises()

    expect(mock.enterpriseOrders).toHaveBeenCalledWith(10)
    expect(wrapper.text()).toContain('甲公司 企业订单')
    expect(wrapper.text()).toContain('pr_company_order_1')
    await wrapper.findAll('button').find(item => item.text() === '查看')!.trigger('click')
    await flushPromises()
    expect(mock.getOrder).toHaveBeenCalledWith('pr_company_order_1')
    expect(wrapper.text()).toContain('当前订单')
    wrapper.unmount()
  })

  it('切换企业时丢弃前一企业尚未显示的迟到订单', async () => {
    mock.pricing.mockResolvedValue(pricing(true))
    mock.listEnterprises.mockResolvedValue([
      { id: 10, name: '甲公司', role: 'admin', status: 'active' },
      { id: 20, name: '乙公司', role: 'admin', status: 'active' },
    ])
    let finish!: (value: unknown) => void
    mock.createOrder.mockReturnValue(new Promise(resolve => { finish = resolve }))
    const wrapper = mountBillingCenter()
    await flushPromises()
    await wrapper.findAll('button').find(button => button.text() === '企业账户')!.trigger('click')
    await wrapper.findAll('button').find(button => button.text() === '选择支付方式')!.trigger('click')
    await wrapper.get('.payment-dialog-stub').findAll('button')
      .find(button => button.text() === '确认并创建订单')!.trigger('click')
    await vi.waitFor(() => expect(mock.createOrder).toHaveBeenCalledTimes(1))

    await wrapper.get('select').setValue('20')
    finish({
      order_no: 'old-company-order', enterprise_id: 10, product: 'enterprise_renew', amount_fen: 6900, quantity: 1,
      channel: 'alipay', status: 'created', payment_status: 'ready', payment_code_url: 'alipay://company-a',
      created_at: '2026-11-01T00:00:00',
    })
    await flushPromises()
    expect(wrapper.find('.payment-dialog-stub').exists()).toBe(false)
    expect(wrapper.text()).not.toContain('old-company-order')
    expect(mock.qr).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  it('账号切换后丢弃旧账号迟到的付款二维码响应', async () => {
    mock.pricing.mockResolvedValue(pricing(true))
    let resolveOld!: (value: unknown) => void
    mock.createOrder.mockReturnValueOnce(new Promise(resolve => { resolveOld = resolve }))
    const wrapper = mountBillingCenter()
    await flushPromises()
    await wrapper.findAll('button').find(item => item.text() === '选择支付方式')!.trigger('click')
    await wrapper.findAll('button').find(item => item.text() === '确认并创建订单')!.trigger('click')
    await vi.waitFor(() => expect(mock.createOrder).toHaveBeenCalledTimes(1))

    useUserStore().profile!.id = 2
    await vi.waitFor(() => expect(mock.pricing).toHaveBeenCalledTimes(3))
    resolveOld({
      order_no: 'pr_old_account', product: 'personal_credits', amount_fen: 400, quantity: 1,
      channel: 'alipay', status: 'created', payment_status: 'ready', payment_code_url: 'alipay://old-account',
      created_at: '2026-11-01T00:00:00',
    })
    await flushPromises()
    expect(wrapper.text()).not.toContain('pr_old_account')
    expect(mock.qr).not.toHaveBeenCalled()
    wrapper.unmount()
  })
})

describe('积分余额支付与续费授权', () => {
  it('关闭线上收款仍可使用个人积分购买会员，支付后同一弹窗显示积分回执', async () => {
    const wrapper = mountBillingCenter()
    await flushPromises()
    await wrapper.get('select').setValue('reviewer_month')
    await wrapper.findAll('button').find(item => item.text() === '选择支付方式')!.trigger('click')
    await flushPromises()

    const dialog = wrapper.get('.payment-dialog-stub')
    expect(dialog.findAll('input[type="radio"]').map(option => option.attributes('value'))).toEqual(['wallet'])
    expect(dialog.text()).toContain('500 积分')
    expect(dialog.text()).toContain('1,000 积分')
    expect(mock.walletPurchase).not.toHaveBeenCalled()

    mock.walletPurchase.mockResolvedValue({
      order_no: 'wallet-1', channel: 'wallet', product: 'reviewer_month', quantity: 1, status: 'paid',
      amount_fen: 4900, amount_milli: 500_000, enterprise_id: null, pricing_version: 'catalog-v1',
      starts_at: '2026-11-18T00:00:00Z', ends_at: '2026-12-18T00:00:00Z',
      payment_status: 'paid', created_at: '2026-11-18T00:00:00Z',
    })
    await dialog.findAll('button').find(item => item.text() === '确认扣除积分')!.trigger('click')
    await flushPromises()

    expect(mock.walletPurchase).toHaveBeenCalledWith(expect.objectContaining({
      product: 'reviewer_month', quantity: 1, expected_pricing_version: 'catalog-v1', expected_amount_milli: 500_000,
      client_request_id: expect.any(String),
    }), null)
    expect(wrapper.findAll('.payment-dialog-stub')).toHaveLength(1)
    expect(dialog.text()).toContain('wallet-1')
    expect(dialog.text()).toContain('订阅周期')
    expect(dialog.text()).not.toMatch(/查询支付状态|¥49/)
    expect(mock.getRefund).toHaveBeenCalledWith('wallet-1')
    mock.requestRefund.mockResolvedValue({ refund_no: 'refund-1', status: 'manual_review', amount_milli: 500_000 })
    await dialog.get('textarea').setValue('误购，申请退回积分')
    await dialog.get('.refund-form').trigger('submit')
    await flushPromises()
    expect(mock.requestRefund).toHaveBeenCalledWith('wallet-1', '误购，申请退回积分')
    expect(dialog.text()).toContain('人工审核中')
    expect(dialog.find('.refund-form').exists()).toBe(false)
    expect(mock.createOrder).not.toHaveBeenCalled()
    expect(mock.qr).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  it('现金渠道关闭时可用个人积分购买首次企业席位', async () => {
    const wrapper = mountBillingCenter()
    await flushPromises()
    await wrapper.findAll('[role="tab"]').find(tab => tab.text() === '企业账户')!.trigger('click')
    await wrapper.get('input[autocomplete="organization"]').setValue('示例企业')
    await wrapper.get('input[type="number"]').setValue(5)
    await wrapper.findAll('button').find(button => button.text() === '选择支付方式')!.trigger('click')
    await flushPromises()
    const quoteInput = { product: 'enterprise_create', enterprise_name: '示例企业', quantity: 5 }
    expect(mock.walletQuote).toHaveBeenCalledWith(quoteInput, null)
    const dialog = wrapper.get('.payment-dialog-stub')
    expect(dialog.text()).toContain('示例企业')
    expect(dialog.findAll('input[type="radio"]').map(option => option.attributes('value'))).toEqual(['wallet'])

    mock.listEnterprises.mockResolvedValue([{ id: 7, name: '示例企业', role: 'owner' }])
    mock.walletPurchase.mockResolvedValue({
      order_no: 'wallet-new-company', channel: 'wallet', status: 'paid', payment_status: 'paid',
      ...quoteInput, amount_milli: 500_000, enterprise_id: 7, created_at: '2026-11-18T00:00:00Z',
    })
    await dialog.findAll('button').find(button => button.text() === '确认扣除积分')!.trigger('click')
    await flushPromises()
    expect(mock.walletPurchase).toHaveBeenCalledWith(expect.objectContaining({
      ...quoteInput, expected_amount_milli: 500_000, expected_pricing_version: 'catalog-v1',
    }), null)
    expect(mock.createOrder).not.toHaveBeenCalled()
    expect(dialog.text()).toContain('wallet-new-company')
    expect(wrapper.get('.summary-grid').text()).toContain('示例企业')
    wrapper.unmount()
  })

  it('报价失败与余额不足都不能扣积分，额度变化后要求手动重新确认', async () => {
    mock.walletQuote.mockRejectedValueOnce(new Error('报价不可用'))
      .mockResolvedValueOnce({ product: 'reviewer_month', quantity: 1, enterprise_id: null,
        pricing_version: 'catalog-v1', amount_milli: 500_000, available_milli: 100_000 })
    const wrapper = mountBillingCenter()
    await flushPromises()
    await wrapper.get('select').setValue('reviewer_month')
    await wrapper.findAll('button').find(item => item.text() === '选择支付方式')!.trigger('click')
    await flushPromises()

    const dialog = wrapper.get('.payment-dialog-stub')
    const confirm = () => dialog.findAll('button').find(item => item.text() === '确认扣除积分')!
    expect(confirm().attributes('disabled')).toBeDefined()
    expect(dialog.get('[role="alert"]').text()).toContain('积分报价获取失败')
    await dialog.findAll('button').find(item => item.text() === '重新报价')!.trigger('click')
    await flushPromises()
    expect(confirm().attributes('disabled')).toBeDefined()
    expect(dialog.text()).toContain('积分余额不足')
    expect(mock.walletPurchase).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  it('余额扣款报价变化后保留同一弹窗，以新版本和原请求标识重新确认', async () => {
    mock.walletPurchase.mockRejectedValueOnce({ code: 40900, detail: { code: 'PRICING_CHANGED' } })
    const wrapper = mountBillingCenter()
    await flushPromises()
    await wrapper.get('select').setValue('reviewer_month')
    await wrapper.findAll('button').find(item => item.text() === '选择支付方式')!.trigger('click')
    await flushPromises()
    const dialog = wrapper.get('.payment-dialog-stub')
    const confirm = () => dialog.findAll('button').find(item => item.text() === '确认扣除积分')!
    mock.walletQuote.mockResolvedValueOnce({ product: 'reviewer_month', quantity: 1, enterprise_id: null,
      pricing_version: 'catalog-v2', amount_milli: 600_000, available_milli: 1_000_000 })
    await confirm().trigger('click')
    await flushPromises()
    expect(dialog.text()).toContain('600 积分')
    expect(dialog.text()).toContain('请核对后再次确认')
    expect(mock.walletPurchase).toHaveBeenCalledOnce()
    mock.walletPurchase.mockRejectedValueOnce(new Error('状态未知'))
    await confirm().trigger('click')
    await flushPromises()
    const [oldRequest, newRequest] = mock.walletPurchase.mock.calls.map(([input]) => input)
    expect(newRequest).toMatchObject({ client_request_id: oldRequest.client_request_id,
      expected_pricing_version: 'catalog-v2', expected_amount_milli: 600_000 })
    wrapper.unmount()
  })

  it('已有企业可选择企业余额，切换空间后迟到报价不渲染也不扣款', async () => {
    mock.listEnterprises.mockResolvedValue([
      { id: 10, name: '甲公司', role: 'owner' }, { id: 20, name: '乙公司', role: 'admin' },
    ])
    let finish!: (value: unknown) => void
    mock.walletQuote.mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
    const wrapper = mountBillingCenter()
    await flushPromises()
    await wrapper.get('[role="tab"]:last-child').trigger('click')
    await wrapper.findAll('button').find(item => item.text() === '选择支付方式')!.trigger('click')
    await flushPromises()
    expect(mock.walletQuote).toHaveBeenLastCalledWith({ product: 'enterprise_renew', quantity: 1, enterprise_id: 10 }, null)

    await wrapper.findAll('select')[0]!.setValue('20')
    finish({ product: 'enterprise_renew', quantity: 1, enterprise_id: 10, pricing_version: 'old',
      amount_milli: 123_000, available_milli: 321_000 })
    await flushPromises()
    expect(wrapper.find('.payment-dialog-stub').exists()).toBe(false)
    expect(mock.walletPurchase).not.toHaveBeenCalled()
    await wrapper.findAll('button').find(item => item.text() === '选择支付方式')!.trigger('click')
    await flushPromises()
    expect(wrapper.get('.payment-dialog-stub').text()).toContain('乙公司')
    expect(wrapper.get('.payment-dialog-stub').text()).not.toContain('123 积分')
    wrapper.unmount()
  })

  it('自动续费默认关闭，设置积分上限后须确认授权，也可显式撤销', async () => {
    const wrapper = mountBillingCenter()
    await flushPromises()
    const open = () => wrapper.findAll('button').find(item => item.text() === '自动续费设置')!
    await open().trigger('click')
    await flushPromises()
    expect(mock.getRenewal).toHaveBeenCalledWith(null, null)
    const dialog = () => wrapper.get('.payment-dialog-stub')
    const checkbox = () => dialog().get('input[type="checkbox"]')
    expect((checkbox().element as HTMLInputElement).checked).toBe(false)
    await checkbox().setValue(true)
    const button = () => dialog().findAll('button').find(item => item.text() === '确认授权')!
    expect(button().attributes('disabled')).toBeDefined()
    await dialog().get('input[inputmode="decimal"]').setValue('200.125')
    expect(mock.saveRenewal).not.toHaveBeenCalled()
    mock.saveRenewal.mockResolvedValueOnce({ enabled: true, quantity: 1, max_amount_milli: 200_125 })
    await button().trigger('click')
    await flushPromises()
    expect(mock.saveRenewal).toHaveBeenLastCalledWith({ enabled: true, quantity: 1, max_amount_milli: 200_125 }, null)
    expect(dialog().text()).toContain('已授权自动续费')
    await dialog().findAll('button').find(item => item.text() === '关闭')!.trigger('click')

    mock.getRenewal.mockResolvedValueOnce({ enabled: true, quantity: 1, max_amount_milli: 200_125 })
    await open().trigger('click')
    await flushPromises()
    await checkbox().setValue(false)
    expect(mock.saveRenewal).toHaveBeenCalledTimes(1)
    mock.saveRenewal.mockResolvedValueOnce({ enabled: false, quantity: null, max_amount_milli: null })
    await dialog().findAll('button').find(item => item.text() === '确认关闭续费')!.trigger('click')
    await flushPromises()
    expect(mock.saveRenewal).toHaveBeenLastCalledWith({ enabled: false }, null)
    expect(dialog().text()).toContain('已关闭自动续费')
    wrapper.unmount()
  })

  it('刷新个人订单时保留表格与 DOM，使用 aria-busy 说明该区状态', async () => {
    const receipt = { order_no: 'visible-order', channel: 'wallet', product: 'reviewer_month',
      amount_fen: 4900, amount_milli: 500_000, status: 'paid', created_at: '2026-11-18T00:00:00Z' }
    mock.orders.mockResolvedValueOnce([receipt])
    const wrapper = mountBillingCenter()
    await flushPromises()
    let finish!: (value: unknown) => void
    mock.orders.mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
    const section = wrapper.get('.orders-panel')
    const originalRow = section.get('tbody tr').element
    await section.findAll('button').find(item => item.text() === '刷新订单')!.trigger('click')
    expect(section.attributes('aria-busy')).toBe('true')
    expect(section.get('tbody tr').element).toBe(originalRow)
    expect(section.get('tbody tr').text()).toContain('500 积分')
    finish([receipt]); await flushPromises()
    expect(section.attributes('aria-busy')).toBe('false')
    expect(section.get('tbody tr').element).toBe(originalRow)
    wrapper.unmount()
  })
})
