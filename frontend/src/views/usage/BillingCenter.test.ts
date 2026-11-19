import { flushPromises, mount } from '@vue/test-utils'
import { ElDialog } from 'element-plus/es/components/dialog/index'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mock = vi.hoisted(() => ({
  pricing: vi.fn(), wallet: vi.fn(), entitlement: vi.fn(), orders: vi.fn(), companyWallet: vi.fn(),
  enterpriseOrders: vi.fn(), orderHistory: vi.fn(),
  createOrder: vi.fn(), refreshOrder: vi.fn(), cancelOrder: vi.fn(), getOrder: vi.fn(),
  getRefund: vi.fn(), requestRefund: vi.fn(), listEnterprises: vi.fn(), qr: vi.fn(),
  walletQuote: vi.fn(), walletPurchase: vi.fn(), getRenewal: vi.fn(), saveRenewal: vi.fn(),
  getGrants: vi.fn(), setEnterpriseMembership: vi.fn(),
}))
const account = vi.hoisted(() => ({
  profile: { id: 1, role: 'user' as string },
  token: null as string | null,
  isAdmin: () => account.profile.role === 'admin',
}))
vi.mock('@/api/billing', () => ({
  getBillingPricing: mock.pricing, getBillingWallet: mock.wallet, getBillingEntitlement: mock.entitlement,
  getBillingOrders: mock.orders, getEnterpriseBillingWallet: mock.companyWallet,
  getEnterpriseBillingOrders: mock.enterpriseOrders, getBillingOrderHistory: mock.orderHistory,
  getBillingOrderDecimal: mock.getOrder, getBillingRefundDecimal: mock.getRefund,
  createBillingOrder: mock.createOrder, refreshBillingOrder: mock.refreshOrder,
  cancelBillingOrder: mock.cancelOrder, getBillingOrder: mock.getOrder,
  getBillingRefund: mock.getRefund, requestBillingRefund: mock.requestRefund,
}))
vi.mock('@/api/billingWallet', () => ({
  quoteWalletSubscription: mock.walletQuote, buyWalletSubscription: mock.walletPurchase,
  getWalletAutoRenewal: mock.getRenewal, updateWalletAutoRenewal: mock.saveRenewal,
  getWalletGrantHistory: mock.getGrants,
}))
vi.mock('@/api/enterprise', () => ({ listMyEnterprises: mock.listEnterprises }))
const routerState = vi.hoisted(() => ({ query: {} as Record<string, string> }))
vi.mock('vue-router', async () => {
  const { reactive } = await import('vue')
  const route = reactive(routerState)
  return { useRoute: () => route }
})
vi.mock('@/stores/workspace', () => ({
  useWorkspaceStore: () => ({ setEnterpriseMembership: mock.setEnterpriseMembership }),
}))
vi.mock('@/stores/user', async () => {
  const { reactive } = await import('vue')
  const store = reactive(account)
  return { useUserStore: () => store }
})
vi.mock('qrcode', () => ({ default: { toDataURL: mock.qr } }))

import BillingCenter from './BillingCenter.vue'
import { useUserStore } from '@/stores/user'
import { useRoute } from 'vue-router'

function mountBillingCenter(attachTo?: HTMLElement, options: { stubOptionsDialog?: boolean; realDialogs?: boolean } = {}) {
  const stubs: Record<string, object> = {
    RouterLink: {
      props: ['to'],
      template: `<a :href="to.path + '?enterprise_id=' + to.query.enterprise_id"><slot /></a>`,
    },
  }
  const components: Record<string, object> = {}
  if (options.realDialogs) {
    components.ElDialog = ElDialog
  } else {
    stubs['el-dialog'] = {
      props: ['modelValue', 'title'],
      template: '<div v-if="modelValue" :data-title="title" class="payment-dialog-stub"><slot /><slot name="footer" /></div>',
    }
    if (options.stubOptionsDialog !== false) {
      stubs.PrismOptionsDialog = {
        props: ['modelValue', 'title'],
        emits: ['update:modelValue'],
        template: '<section v-if="modelValue" :data-title="title" class="options-dialog-stub"><slot /><slot name="footer" /></section>',
      }
    }
  }
  return mount(BillingCenter, {
    attachTo,
    global: { components, stubs },
  })
}

type DraftOptionChoices = {
  scope?: 'personal' | 'enterprise'
  enterpriseId?: number | string
  personalProduct?: 'personal_credits' | 'reviewer_month'
  enterpriseProduct?: 'enterprise_renew' | 'enterprise_credits'
  quantity?: number | string
  renewalSeats?: number | string
  enterpriseName?: string
  createSeats?: number | string
}

async function openOptionsDialog(wrapper: ReturnType<typeof mountBillingCenter>) {
  await wrapper.get('.purchase-options-btn').trigger('click')
  await flushPromises()
  return wrapper.get('.options-dialog-stub')
}

async function fillOptionsDraft(dialog: ReturnType<ReturnType<typeof mountBillingCenter>['get']>, choices: DraftOptionChoices) {
  if (choices.scope) {
    await dialog.get(`input[name="billing-options-scope"][value="${choices.scope}"]`).setValue(true)
  }
  if (choices.enterpriseId !== undefined) {
    await dialog.get('select[aria-label="管理企业"]').setValue(String(choices.enterpriseId))
  }
  if (choices.personalProduct) {
    await dialog.get('select[aria-label="购买内容"]').setValue(choices.personalProduct)
  }
  if (choices.enterpriseProduct) {
    await dialog.get('select[aria-label="购买内容"]').setValue(choices.enterpriseProduct)
  }
  if (choices.enterpriseName !== undefined) {
    await dialog.get('input[autocomplete="organization"]').setValue(choices.enterpriseName)
  }
  if (choices.renewalSeats !== undefined) {
    await dialog.get('input[type="number"]').setValue(String(choices.renewalSeats))
  }
  if (choices.createSeats !== undefined) {
    await dialog.get('input[type="number"]').setValue(String(choices.createSeats))
  }
  if (choices.quantity !== undefined) {
    await dialog.get('input[type="number"]').setValue(String(choices.quantity))
  }
}

async function applyBillingOptions(wrapper: ReturnType<typeof mountBillingCenter>, choices: DraftOptionChoices) {
  const dialog = await openOptionsDialog(wrapper)
  await fillOptionsDraft(dialog, choices)
  await dialog.findAll('button').find(button => button.text() === '应用')!.trigger('click')
  await flushPromises()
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
  delete useRoute().query.scope
  delete useRoute().query.enterprise_id
  useUserStore().profile!.id = 1
  useUserStore().profile!.role = 'user'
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
  mock.orderHistory.mockImplementation(async (id: number | null, _cursor: string | null, token: string | null) => ({
    items: await (id === null ? mock.orders(token) : mock.enterpriseOrders(id, token)),
    next_before_id: null,
  }))
  mock.listEnterprises.mockResolvedValue([])
  mock.qr.mockResolvedValue('data:image/png;base64,qr')
  mock.getRefund.mockResolvedValue(null)
  mock.walletQuote.mockImplementation(async input => ({
    ...input, enterprise_id: input.enterprise_id ?? null, pricing_version: 'catalog-v1',
    amount_milli: 500_000, available_milli: 1_000_000,
  }))
  mock.getRenewal.mockResolvedValue({ enabled: false, quantity: null, max_amount_milli: null })
  mock.getGrants.mockResolvedValue({ items: [], next_before_id: null })
})
afterEach(() => { vi.unstubAllGlobals() })

describe('计费中心', () => {
  it('企业名单迟到剔除草稿目标后必须重新明确选公司', async () => {
    const first = { id: 10, name: '甲公司', role: 'owner', status: 'active' }
    const second = { id: 20, name: '乙公司', role: 'admin', status: 'active' }
    mock.listEnterprises.mockResolvedValueOnce([first, second])
    const wrapper = mountBillingCenter()
    try {
      await flushPromises()
      let finishRefresh!: (companies: typeof first[]) => void
      mock.listEnterprises.mockReturnValueOnce(new Promise<typeof first[]>(resolve => { finishRefresh = resolve }))
      await wrapper.get('.page-head button').trigger('click')
      const dialog = await openOptionsDialog(wrapper)
      await fillOptionsDraft(dialog, { scope: 'enterprise', enterpriseId: 20, renewalSeats: 12 })
      finishRefresh([first, { ...second, role: 'member' }])
      await flushPromises()

      const apply = dialog.findAll('button').find(button => button.text() === '应用')!
      expect(dialog.text()).toContain('企业管理权限已变更')
      expect((dialog.get('select[aria-label="管理企业"]').element as HTMLSelectElement).value).toBe('')
      expect(apply.attributes('disabled')).toBeDefined()
      await apply.trigger('click')
      expect(wrapper.get('.billing-page').attributes('data-xiaoling-section')).toBe('personal')
      expect(mock.createOrder).not.toHaveBeenCalled()
      expect(mock.walletPurchase).not.toHaveBeenCalled()

      await fillOptionsDraft(dialog, { enterpriseId: 10 })
      expect(apply.attributes('disabled')).toBeUndefined()
      await apply.trigger('click')
      await flushPromises()
      expect(wrapper.get('.billing-page').attributes('data-xiaoling-enterprise-id')).toBe('10')
    } finally { wrapper.unmount() }
  })

  it('浮层内重读企业列表剔除草稿目标后禁用应用，关闭不写业务数据并保留原链接错误', async () => {
    useRoute().query.scope = 'enterprise'
    useRoute().query.enterprise_id = '999'
    const first = { id: 10, name: '甲公司', role: 'owner', status: 'active' }
    const second = { id: 20, name: '乙公司', role: 'admin', status: 'active' }
    mock.listEnterprises
      .mockResolvedValueOnce([first, second])
      .mockRejectedValueOnce({ response: { status: 403 } })
    const wrapper = mountBillingCenter()
    try {
      await flushPromises()
      expect(wrapper.text()).toContain('无法管理链接中的企业')

      const dialog = await openOptionsDialog(wrapper)
      await fillOptionsDraft(dialog, { enterpriseId: 20, renewalSeats: 9 })

      await wrapper.get('.page-head button').trigger('click')
      await flushPromises()
      expect(dialog.text()).toContain('企业列表加载失败')

      let finishInnerRetry!: (companies: typeof first[]) => void
      mock.listEnterprises.mockReturnValueOnce(new Promise<typeof first[]>(resolve => { finishInnerRetry = resolve }))
      await dialog.findAll('button').find(button => button.text() === '刷新企业列表')!.trigger('click')
      finishInnerRetry([first])
      await flushPromises()

      const apply = dialog.findAll('button').find(button => button.text() === '应用')!
      expect(dialog.text()).toContain('企业管理权限已变更')
      expect((dialog.get('select[aria-label="管理企业"]').element as HTMLSelectElement).value).toBe('')
      expect(apply.attributes('disabled')).toBeDefined()
      await apply.trigger('click')
      expect(wrapper.get('.billing-page').attributes('data-xiaoling-enterprise-id')).toBeUndefined()

      let finishEvictAll!: (companies: typeof first[]) => void
      mock.listEnterprises.mockReturnValueOnce(new Promise<typeof first[]>(resolve => { finishEvictAll = resolve }))
      await wrapper.get('.page-head button').trigger('click')
      finishEvictAll([])
      await flushPromises()
      expect(dialog.text()).toContain('企业管理权限已变更')
      expect(dialog.text()).toContain('请关闭后重新打开购买选项')
      expect(dialog.find('input[autocomplete="organization"]').exists()).toBe(false)
      expect(apply.attributes('disabled')).toBeDefined()

      await dialog.findAll('button').find(button => button.text() === '取消')!.trigger('click')
      await flushPromises()
      expect(wrapper.text()).toContain('无法管理链接中的企业')
      expect(mock.createOrder).not.toHaveBeenCalled()
      expect(mock.walletPurchase).not.toHaveBeenCalled()
      expect(mock.saveRenewal).not.toHaveBeenCalled()
    } finally { wrapper.unmount() }
  })

  it('小菱钱包标记跟随实际购买范围和已选择企业，不沿用旧账号', async () => {
    mock.listEnterprises.mockResolvedValue([
      { id: 10, name: '甲公司', role: 'owner', status: 'active' },
      { id: 20, name: '乙公司', role: 'admin', status: 'active' },
      { id: 30, name: '普通成员公司', role: 'member', status: 'active' },
    ])
    const wrapper = mountBillingCenter()
    try {
      await flushPromises()
      const surface = wrapper.get('.billing-page')
      expect(surface.attributes('data-xiaoling-page')).toBe('/billing')
      expect(surface.attributes('data-xiaoling-section')).toBe('personal')
      expect(surface.attributes('data-xiaoling-enterprise-id')).toBeUndefined()

      const dialog = await openOptionsDialog(wrapper)
      await fillOptionsDraft(dialog, { scope: 'enterprise' })
      expect(surface.attributes('data-xiaoling-section')).toBe('personal')
      expect(surface.attributes('data-xiaoling-enterprise-id')).toBeUndefined()
      await dialog.findAll('button').find(button => button.text() === '应用')!.trigger('click')
      await flushPromises()
      expect(surface.attributes('data-xiaoling-section')).toBe('enterprise')
      expect(surface.attributes('data-xiaoling-enterprise-id')).toBe('10')

      await applyBillingOptions(wrapper, { enterpriseId: 20 })
      expect(surface.attributes('data-xiaoling-enterprise-id')).toBe('20')

      mock.listEnterprises.mockResolvedValue([])
      useUserStore().profile!.id = 2
      await flushPromises()
      expect(surface.attributes('data-xiaoling-enterprise-id')).toBeUndefined()
    } finally { wrapper.unmount() }
  })

  it('小菱不使用无法管理的企业链接，用户明确选择后才带上企业编号', async () => {
    useRoute().query.scope = 'enterprise'
    useRoute().query.enterprise_id = '999'
    mock.listEnterprises.mockResolvedValue([{ id: 10, name: '甲公司', role: 'owner', status: 'active' }])
    const wrapper = mountBillingCenter()
    try {
      await flushPromises()
      const surface = wrapper.get('.billing-page')
      expect(wrapper.text()).toContain('无法管理链接中的企业')
      expect(surface.attributes('data-xiaoling-section')).toBe('enterprise')
      expect(surface.attributes('data-xiaoling-enterprise-id')).toBeUndefined()

      const dialog = await openOptionsDialog(wrapper)
      await dialog.findAll('button').find(button => button.text() === '取消')!.trigger('click')
      expect(surface.attributes('data-xiaoling-enterprise-id')).toBeUndefined()
      expect(wrapper.text()).toContain('无法管理链接中的企业')

      await applyBillingOptions(wrapper, { enterpriseId: 10 })
      expect(surface.attributes('data-xiaoling-enterprise-id')).toBe('10')
      expect(wrapper.text()).not.toContain('无法管理链接中的企业')
    } finally { wrapper.unmount() }
  })

  it('赠送积分记录精确显示原始金额并在翻页失败后保留上页', async () => {
    const first = { id: '9007199254741001', amount_milli: '9007199254740993', created_at: '2026-11-19T00:00:00Z' }
    const earlier = { id: '9007199254741000', amount_milli: '4250', created_at: '2026-11-18T00:30:00Z' }
    mock.getGrants.mockResolvedValueOnce({ items: [first], next_before_id: first.id })
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce({ items: [earlier], next_before_id: null })
    const wrapper = mountBillingCenter()
    try {
      await flushPromises()
      await wrapper.get('[aria-label="个人到账记录"]').trigger('click')
      await flushPromises()
      const dialog = wrapper.get('.payment-dialog-stub')
      expect(dialog.attributes('data-title')).toBe('赠送积分记录')
      expect(dialog.text()).toContain('9,007,199,254,740.993')
      expect(dialog.get('time').attributes('datetime')).toBe(first.created_at)
      const button = (label: string) => dialog.findAll('button').find(item => item.text() === label)!
      await button('加载更早记录').trigger('click')
      await flushPromises()
      expect(dialog.get('[role="alert"]').text()).toContain('到账记录加载失败')
      expect(dialog.text()).toContain('9,007,199,254,740.993')
      await button('重试').trigger('click')
      await flushPromises()
      expect(dialog.findAll('tbody tr')).toHaveLength(2)
      expect(dialog.text()).toContain('4.25')
      expect(mock.getGrants.mock.calls.map(args => args.slice(0, 3)))
        .toEqual([[null, null, null], [null, first.id, null], [null, first.id, null]])
    } finally { wrapper.unmount() }
  })

  it('赠送积分记录会清除已展示记录并区分无权访问和空列表', async () => {
    const first = { id: '71', amount_milli: '973000', created_at: '2026-11-19T00:00:00Z' }
    mock.getGrants.mockResolvedValueOnce({ items: [first], next_before_id: first.id })
      .mockRejectedValueOnce({ code: 40300 })
    const wrapper = mountBillingCenter()
    try {
      await flushPromises()
      const open = () => wrapper.get('[aria-label="个人到账记录"]').trigger('click')
      await open()
      await flushPromises()
      const dialog = () => wrapper.get('.payment-dialog-stub')
      const button = (label: string) => dialog().findAll('button').find(item => item.text() === label)!
      await button('加载更早记录').trigger('click')
      await flushPromises()
      expect(dialog().get('[role="alert"]').text()).toContain('无权查看到账记录')
      expect(dialog().find('tbody tr').exists()).toBe(false)
      expect(dialog().text()).not.toContain('暂无赠送积分记录')

      await button('关闭').trigger('click')
      await open()
      await flushPromises()
      expect(dialog().text()).toContain('暂无赠送积分记录')
      expect(dialog().find('[role="alert"]').exists()).toBe(false)
    } finally { wrapper.unmount() }
  })

  it('购买范围、受管企业与商品收进选项浮层，页面醒目保留账户、余额、应付和订单，取消不改已应用项', async () => {
    mock.pricing.mockResolvedValue(pricing(true))
    mock.listEnterprises.mockResolvedValue([
      { id: 10, name: '甲公司', role: 'owner', status: 'active', seat_limit: 4 },
      { id: 20, name: '乙公司', role: 'admin', status: 'active', seat_limit: 6 },
      { id: 30, name: '普通成员公司', role: 'member', status: 'active', seat_limit: 8 },
    ])
    mock.orders.mockResolvedValue([{ order_no: 'personal-order-1', product: 'personal_credits', channel: 'alipay',
      amount_fen: 400, quantity: 1, status: 'paid', created_at: '2026-11-18T00:00:00Z' }])
    mock.enterpriseOrders.mockImplementation(async (id: number) => id === 20 ? [{
      order_no: 'company-20-order', enterprise_id: 20, product: 'enterprise_credits', channel: 'alipay',
      amount_fen: 800, quantity: 2, status: 'paid', created_at: '2026-11-18T00:00:00Z',
    }] : [])
    const wrapper = mountBillingCenter()
    try {
      await flushPromises()
      expect(wrapper.find('h1').text()).toBe('我的钱包')
      expect(wrapper.find('[role="tablist"]').exists()).toBe(false)
      expect(wrapper.find('.purchase select').exists()).toBe(false)
      expect(wrapper.find('.purchase input').exists()).toBe(false)
      expect(wrapper.find('.options-dialog-stub').exists()).toBe(false)
      expect(wrapper.get('.summary-grid').text()).toContain('1,234')
      expect(wrapper.get('.purchase').text()).toContain('个人账户')
      expect(wrapper.get('.purchase').text()).toContain('¥4.00')
      expect(wrapper.get('.orders-panel').text()).toContain('personal-order-1')

      const dialog = await openOptionsDialog(wrapper)
      expect(dialog.attributes('data-title')).toBe('购买选项')
      expect(dialog.findAll('select[aria-label="管理企业"] option')).toHaveLength(0)
      await fillOptionsDraft(dialog, { scope: 'enterprise', enterpriseId: 20, enterpriseProduct: 'enterprise_credits', quantity: 3 })
      expect(dialog.findAll('select[aria-label="管理企业"] option').map(opt => opt.text())).toEqual(['甲公司', '乙公司'])
      expect(dialog.text()).not.toContain('普通成员公司')
      expect(dialog.get('.options-preview[role="status"][aria-atomic="true"]').text()).toBe('预计应付 12.00 元')
      expect(mock.companyWallet).not.toHaveBeenCalledWith(20)
      expect(mock.createOrder).not.toHaveBeenCalled()
      expect(mock.walletPurchase).not.toHaveBeenCalled()
      expect(wrapper.get('.purchase').text()).toContain('个人账户')
      expect(wrapper.get('.purchase').text()).toContain('¥4.00')

      await dialog.findAll('button').find(button => button.text() === '取消')!.trigger('click')
      await flushPromises()
      expect(wrapper.find('.options-dialog-stub').exists()).toBe(false)
      expect(wrapper.get('.purchase').text()).toContain('个人账户')
      expect(wrapper.get('.purchase').text()).toContain('¥4.00')
      expect(mock.companyWallet).not.toHaveBeenCalledWith(20)

      const reopened = await openOptionsDialog(wrapper)
      expect((reopened.get('input[name="billing-options-scope"][value="personal"]').element as HTMLInputElement).checked).toBe(true)
      expect((reopened.get('input[type="number"]').element as HTMLInputElement).value).toBe('1')

      await fillOptionsDraft(reopened, { scope: 'enterprise', enterpriseId: 20, enterpriseProduct: 'enterprise_credits', quantity: 3 })
      await reopened.findAll('button').find(button => button.text() === '应用')!.trigger('click')
      await flushPromises()
      expect(wrapper.find('.options-dialog-stub').exists()).toBe(false)
      expect(wrapper.get('.purchase').text()).toContain('企业账户 · 乙公司')
      expect(wrapper.get('.purchase').text()).toContain('3 份')
      expect(wrapper.get('.purchase').text()).toContain('¥12.00')
      expect(wrapper.get('.summary-grid').text()).toContain('乙公司 企业积分')
      expect(wrapper.text()).toContain('company-20-order')
      expect(mock.companyWallet).toHaveBeenCalledWith(20)
      expect(mock.createOrder).not.toHaveBeenCalled()
    } finally { wrapper.unmount() }
  })

  it('真实 PrismOptionsDialog 按 Escape 或关闭不应用草稿，回车与页面按钮不误触下单', async () => {
    mock.pricing.mockResolvedValue(pricing(true))
    mock.listEnterprises.mockResolvedValue([{ id: 10, name: '甲公司', role: 'owner', status: 'active', seat_limit: 5 }])
    const wrapper = mountBillingCenter(document.body, { realDialogs: true })
    try {
      await flushPromises()
      const trigger = wrapper.get<HTMLButtonElement>('.purchase-options-btn')
      await trigger.trigger('click')
      await flushPromises()

      const dialogBody = () => document.body.querySelector('.prism-options-dialog')!
      expect(dialogBody()).not.toBeNull()
      const enterpriseRadio = dialogBody().querySelector<HTMLInputElement>('input[name="billing-options-scope"][value="enterprise"]')!
      enterpriseRadio.checked = true
      enterpriseRadio.dispatchEvent(new Event('change'))
      await flushPromises()
      expect(wrapper.get('.purchase').text()).toContain('个人账户')

      document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
      await flushPromises()
      expect(wrapper.get('.purchase').text()).toContain('个人账户')
      expect(mock.createOrder).not.toHaveBeenCalled()

      await trigger.trigger('click')
      await flushPromises()
      const productSelect = dialogBody().querySelector<HTMLSelectElement>('select[aria-label="购买内容"]')!
      productSelect.value = 'reviewer_month'
      productSelect.dispatchEvent(new Event('change'))
      await flushPromises()
      productSelect.focus()
      productSelect.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
      await flushPromises()
      expect(wrapper.get('.purchase').text()).toContain('积分充值包')
      expect(wrapper.get('.purchase').text()).toContain('¥4.00')

      await trigger.trigger('click')
      await flushPromises()
      const closeSelect = dialogBody().querySelector<HTMLSelectElement>('select[aria-label="购买内容"]')!
      closeSelect.value = 'reviewer_month'
      closeSelect.dispatchEvent(new Event('change'))
      await flushPromises()
      const closeBtn = dialogBody().querySelector<HTMLButtonElement>('.el-dialog__headerbtn')!
      closeBtn.click()
      await flushPromises()
      expect(wrapper.get('.purchase').text()).toContain('积分充值包')
      expect(wrapper.get('.purchase').text()).toContain('¥4.00')

      await trigger.trigger('click')
      await flushPromises()
      const select2 = dialogBody().querySelector<HTMLSelectElement>('select[aria-label="购买内容"]')!
      select2.value = 'reviewer_month'
      select2.dispatchEvent(new Event('change'))
      await flushPromises()
      dialogBody().querySelector<HTMLFormElement>('form.options-form')!.dispatchEvent(new Event('submit', { cancelable: true }))
      await flushPromises()
      expect(wrapper.get('.purchase').text()).toContain('审查员月度会员')
      expect(wrapper.get('.purchase').text()).toContain('¥49.00')
      expect(mock.createOrder).not.toHaveBeenCalled()
      expect(document.body.querySelector('.billing-payment-dialog')).toBeNull()

      const orderButton = wrapper.findAll('button').find(button => button.text() === '选择支付方式')!
      await orderButton.trigger('keydown', { key: 'ArrowRight' })
      expect(mock.createOrder).not.toHaveBeenCalled()
      expect(document.body.querySelector('.billing-payment-dialog')).toBeNull()
    } finally {
      wrapper.unmount()
      document.body.innerHTML = ''
    }
  })

  it('选项弹窗与支付确认互斥不堆叠，账号、深链或企业变化时不沿用旧草稿', async () => {
    mock.pricing.mockResolvedValue(pricing(true))
    mock.listEnterprises.mockResolvedValue([
      { id: 10, name: '甲公司', role: 'owner', status: 'active', seat_limit: 4 },
      { id: 20, name: '乙公司', role: 'admin', status: 'active', seat_limit: 7 },
    ])
    const wrapper = mountBillingCenter()
    try {
      await flushPromises()
      const optionsBtn = () => wrapper.get('.purchase-options-btn')

      await wrapper.findAll('button').find(button => button.text() === '选择支付方式')!.trigger('click')
      await flushPromises()
      expect(wrapper.find('.payment-dialog-stub').exists()).toBe(true)
      expect(optionsBtn().attributes('disabled')).toBeDefined()
      await optionsBtn().trigger('click')
      expect(wrapper.find('.options-dialog-stub').exists()).toBe(false)
      await wrapper.findAll('button').find(button => button.text() === '返回')!.trigger('click')
      await flushPromises()

      let dialog = await openOptionsDialog(wrapper)
      await fillOptionsDraft(dialog, { scope: 'enterprise', enterpriseId: 10, renewalSeats: 12 })
      expect((dialog.get('input[type="number"]').element as HTMLInputElement).value).toBe('12')
      await fillOptionsDraft(dialog, { enterpriseId: 20 })
      expect((dialog.get('input[type="number"]').element as HTMLInputElement).value).toBe('7')
      await fillOptionsDraft(dialog, { enterpriseId: 20, renewalSeats: 15 })
      mock.listEnterprises.mockResolvedValue([{ id: 10, name: '甲公司', role: 'owner', status: 'active', seat_limit: 4 }])
      await wrapper.findAll('button').find(button => button.text() === '刷新')!.trigger('click')
      await flushPromises()
      expect((dialog.get('select[aria-label="管理企业"]').element as HTMLSelectElement).value).toBe('')
      const apply = dialog.findAll('button').find(button => button.text() === '应用')!
      expect(apply.attributes('disabled')).toBeDefined()
      await fillOptionsDraft(dialog, { enterpriseId: 10 })
      expect((dialog.get('input[type="number"]').element as HTMLInputElement).value).toBe('4')
      expect(apply.attributes('disabled')).toBeUndefined()

      useRoute().query.enterprise_id = '10'
      await flushPromises()
      expect(wrapper.find('.options-dialog-stub').exists()).toBe(false)

      dialog = await openOptionsDialog(wrapper)
      await fillOptionsDraft(dialog, { scope: 'enterprise', renewalSeats: 19 })
      mock.listEnterprises.mockResolvedValue([])
      useUserStore().profile!.id = 2
      await flushPromises()
      expect(wrapper.find('.options-dialog-stub').exists()).toBe(false)
      const newAccountDialog = await openOptionsDialog(wrapper)
      expect((newAccountDialog.get('input[name="billing-options-scope"][value="personal"]').element as HTMLInputElement).checked).toBe(true)
      await fillOptionsDraft(newAccountDialog, { scope: 'enterprise' })
      expect((newAccountDialog.get('input[autocomplete="organization"]').element as HTMLInputElement).value).toBe('')
      expect((newAccountDialog.get('input[type="number"]').element as HTMLInputElement).value).toBe('1')
      await wrapper.get('[aria-label="个人到账记录"]').trigger('click')
      await flushPromises()
      expect(wrapper.find('.options-dialog-stub').exists()).toBe(false)
      expect(wrapper.find('.payment-dialog-stub').exists()).toBe(true)
    } finally { wrapper.unmount() }
  })

  it('选项弹窗校验数量、续费席位与开通公司名称，管理员隐藏页内标题但仍可使用浮层', async () => {
    useUserStore().profile!.role = 'admin'
    mock.pricing.mockResolvedValue(pricing(true))
    const wrapper = mountBillingCenter()
    try {
      await flushPromises()
      expect(wrapper.find('h1').exists()).toBe(false)

      const dialog = await openOptionsDialog(wrapper)
      const applyBtn = () => dialog.findAll('button').find(button => button.text() === '应用')!
      await fillOptionsDraft(dialog, { quantity: 0 })
      expect(dialog.get('[role="alert"]').text()).toContain('1 到 100')
      expect(applyBtn().attributes('disabled')).toBeDefined()

      await fillOptionsDraft(dialog, { quantity: 101 })
      expect(applyBtn().attributes('disabled')).toBeDefined()
      await fillOptionsDraft(dialog, { quantity: 2 })
      expect(applyBtn().attributes('disabled')).toBeUndefined()

      await fillOptionsDraft(dialog, { scope: 'enterprise' })
      expect(applyBtn().attributes('disabled')).toBeDefined()
      await dialog.get('form.options-form').trigger('submit')
      expect(dialog.get('[role="alert"]').text()).toContain('公司名称')
      await fillOptionsDraft(dialog, { enterpriseName: '校验测试企业', createSeats: 0 })
      expect(dialog.text()).toContain('10,000')
      expect(applyBtn().attributes('disabled')).toBeDefined()
      await fillOptionsDraft(dialog, { createSeats: 4 })
      expect(applyBtn().attributes('disabled')).toBeUndefined()
      await applyBtn().trigger('click')
      await flushPromises()
      expect(wrapper.get('.purchase').text()).toContain('校验测试企业')
      expect(wrapper.get('.purchase').text()).toContain('4 席')
      expect(wrapper.get('.purchase').text()).toContain('¥276.00')
    } finally { wrapper.unmount() }
  })

  it.each([null, 'manual_review'])('查询失败后等待服务端明确退款状态（%s）', async status => {
    const order = { order_no: 'cash-paid', product: 'personal_credits', channel: 'alipay',
      amount_fen: 400, quantity: 1, status: 'paid', payment_status: 'paid', created_at: '2026-11-18T00:00:00Z' }
    mock.orders.mockResolvedValue([order]); mock.getOrder.mockResolvedValue(order)
    mock.getRefund.mockRejectedValueOnce(new Error('断网')).mockResolvedValueOnce(
      status ? { refund_no: 'rf-1', status, reason: '已有申请' } : null,
    )
    const wrapper = mountBillingCenter()
    await flushPromises()
    await wrapper.findAll('button').find(button => button.text() === '查看')!.trigger('click')
    await flushPromises()
    const dialog = wrapper.get('.payment-dialog-stub')
    expect(dialog.find('.refund-form').exists()).toBe(false)
    expect(dialog.text()).toContain('退款状态暂不可用')
    const details = dialog.get('.order-panel').element
    let finishOrder!: (value: typeof order) => void
    mock.getOrder.mockReturnValueOnce(new Promise(resolve => { finishOrder = resolve }))
    await dialog.findAll('button').find(button => button.text() === '重新查询退款状态')!.trigger('click')
    expect(dialog.get('.order-panel').element).toBe(details)
    finishOrder(order)
    await flushPromises()
    expect(mock.getRefund).toHaveBeenCalledTimes(2)
    expect(mock.refreshOrder).not.toHaveBeenCalled()
    expect(dialog.find('.refund-form').exists()).toBe(status === null)
    if (status) expect(dialog.text()).toContain('已有申请')
    wrapper.unmount()
  })

  it('退款提交结果未知时先回查原订单，确认未申请后保留原因', async () => {
    const order = { order_no: 'wallet-paid', product: 'reviewer_month', channel: 'wallet',
      amount_milli: 500_000, quantity: 1, status: 'paid', payment_status: 'paid', created_at: '2026-11-18T00:00:00Z' }
    mock.orders.mockResolvedValue([order]); mock.getOrder.mockResolvedValue(order)
    mock.requestRefund.mockRejectedValue(new Error('提交响应丢失'))
    const wrapper = mountBillingCenter()
    await flushPromises()
    await wrapper.findAll('button').find(button => button.text() === '查看')!.trigger('click')
    await flushPromises()
    const dialog = wrapper.get('.payment-dialog-stub')
    await dialog.get('textarea').setValue('申请原因保留')
    await dialog.get('.refund-form').trigger('submit')
    await flushPromises()
    expect(dialog.find('.refund-form').exists()).toBe(false)
    await dialog.findAll('button').find(button => button.text() === '重新查询退款状态')!.trigger('click')
    await flushPromises()
    expect(dialog.get('textarea').element.value).toBe('申请原因保留')
    expect(mock.requestRefund).toHaveBeenCalledOnce()
    wrapper.unmount()
  })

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
    await applyBillingOptions(wrapper, { scope: 'enterprise' })
    await wrapper.findAll('button').find(item => item.text() === '查看')!.trigger('click'); await flushPromises()
    await wrapper.findAll('button').find(item => item.text() === '查询支付状态')!.trigger('click'); await flushPromises()
    await wrapper.findAll('button').find(item => item.text() === '关闭')!.trigger('click'); await flushPromises()
    await applyBillingOptions(wrapper, { enterpriseId: 20 })
    finishWallet({ available_milli: 1_000_000 }); await flushPromises()
    const card = wrapper.findAll('.summary-card').find(item => item.text().includes('乙公司 企业积分'))!
    expect(card.get('strong').text()).toBe('9,000')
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

  it('商品价格失败时仍展示余额与订单，并可刷新恢复购买', async () => {
    mock.pricing.mockRejectedValueOnce(new Error('商品目录超时')).mockResolvedValue(pricing(true))
    mock.orders.mockResolvedValue([{ order_no: 'wallet-history', product: 'reviewer_month', channel: 'wallet',
      amount_milli: 500_000, status: 'paid', created_at: '2026-11-18T00:00:00Z' }])
    const wrapper = mountBillingCenter()
    await flushPromises()
    expect(wrapper.get('.summary-card strong').text()).toBe('1,234')
    expect(wrapper.text()).toContain('wallet-history')
    expect(wrapper.get('.error-note').text()).toContain('商品价格加载失败')
    expect(wrapper.find('.purchase').exists()).toBe(false)
    expect(mock.wallet).toHaveBeenCalledOnce()

    const refresh = () => wrapper.findAll('button').find(button => button.text() === '刷新')!
    const buy = () => wrapper.findAll('button').find(button => button.text() === '选择支付方式')!
    await refresh().trigger('click')
    await flushPromises()
    expect(buy().attributes('disabled')).toBeUndefined()
    expect(mock.wallet).toHaveBeenCalledTimes(2)

    mock.pricing.mockRejectedValueOnce(new Error('商品目录超时'))
    await refresh().trigger('click')
    await flushPromises()
    expect(wrapper.get('.summary-card strong').text()).toBe('1,234')
    expect(buy().attributes('disabled')).toBeDefined()
    expect(mock.wallet).toHaveBeenCalledTimes(3)
    wrapper.unmount()
  })

  it('权益失败时余额保持可见，已加载的价格可继续用于购买', async () => {
    mock.entitlement.mockRejectedValueOnce(new Error('权益接口超时'))
    const wrapper = mountBillingCenter()
    await flushPromises()
    expect(wrapper.get('.summary-card strong').text()).toBe('1,234')
    expect(wrapper.findAll('.summary-card strong')[1]!.text()).toBe('—')
    expect(wrapper.text()).toContain('会员状态加载失败')
    await applyBillingOptions(wrapper, { personalProduct: 'reviewer_month' })
    expect(wrapper.findAll('button').find(button => button.text() === '选择支付方式')!.attributes('disabled')).toBeUndefined()
    expect(mock.wallet).toHaveBeenCalledOnce()
    wrapper.unmount()
  })

  it('余额无需等待价格加载，换号时立即清除旧账号余额', async () => {
    let finishOldPricing!: (value: ReturnType<typeof pricing>) => void
    mock.pricing.mockReturnValueOnce(new Promise(resolve => { finishOldPricing = resolve }))
    let finishNewWallet!: (value: { available_milli: number }) => void
    mock.wallet.mockResolvedValueOnce({ available_milli: 1_234_000 })
      .mockReturnValueOnce(new Promise(resolve => { finishNewWallet = resolve }))
    const wrapper = mountBillingCenter()
    await flushPromises()
    expect(wrapper.get('.summary-card strong').text()).toBe('1,234')
    useUserStore().profile!.id = 2
    await flushPromises()
    expect(wrapper.get('.summary-card strong').text()).toBe('—')
    finishOldPricing(pricing(true))
    finishNewWallet({ available_milli: 9_000_000 })
    await flushPromises()
    expect(wrapper.get('.summary-card strong').text()).toBe('9,000')
    expect(mock.wallet).toHaveBeenCalledTimes(2)
    wrapper.unmount()
  })

  it('订单接口失败时保留个人余额和购买能力，可独立重试订单', async () => {
    mock.orders.mockRejectedValueOnce(new Error('订单接口超时')).mockResolvedValueOnce([
      { order_no: 'retried-order', product: 'reviewer_month', channel: 'wallet',
        amount_milli: 500_000, status: 'paid', created_at: '2026-11-18T00:00:00Z' },
    ])
    const wrapper = mountBillingCenter()
    await flushPromises()
    expect(wrapper.get('.summary-card strong').text()).toBe('1,234')
    expect(wrapper.text()).toContain('订单列表加载失败')
    expect(wrapper.text()).not.toContain('暂无由当前账号创建的订单')
    await applyBillingOptions(wrapper, { personalProduct: 'reviewer_month' })
    expect(wrapper.findAll('button').find(button => button.text() === '选择支付方式')!.attributes('disabled')).toBeUndefined()
    await wrapper.findAll('button').find(button => button.text() === '刷新订单')!.trigger('click')
    await flushPromises()
    expect(wrapper.text()).toContain('retried-order')
    expect(wrapper.text()).not.toContain('订单列表加载失败')
    expect(mock.wallet).toHaveBeenCalledOnce()
    wrapper.unmount()
  })

  it('企业列表失败时可继续选择个人会员，可独立重试企业列表且不误导新建', async () => {
    mock.listEnterprises.mockRejectedValueOnce(new Error('企业接口超时'))
      .mockResolvedValueOnce([{ id: 7, name: '企业甲', role: 'owner' }])
    const wrapper = mountBillingCenter()
    await flushPromises()
    expect(wrapper.get('.summary-card strong').text()).toBe('1,234')
    await applyBillingOptions(wrapper, { personalProduct: 'reviewer_month' })
    expect(wrapper.findAll('button').find(button => button.text() === '选择支付方式')!.attributes('disabled')).toBeUndefined()

    const dialog = await openOptionsDialog(wrapper)
    await fillOptionsDraft(dialog, { scope: 'enterprise' })
    expect(dialog.text()).toContain('企业列表加载失败')
    expect(dialog.text()).not.toContain('当前账号没有可管理的企业')
    expect(dialog.find('input[autocomplete="organization"]').exists()).toBe(false)
    expect(dialog.findAll('button').find(button => button.text() === '应用')!.attributes('disabled')).toBeDefined()
    await dialog.findAll('button').find(button => button.text() === '刷新企业列表')!.trigger('click')
    await flushPromises()
    expect(dialog.text()).toContain('企业甲')
    expect(dialog.text()).not.toContain('企业列表加载失败')
    await dialog.findAll('button').find(button => button.text() === '应用')!.trigger('click')
    await flushPromises()
    expect(wrapper.text()).toContain('企业甲')
    expect(wrapper.text()).not.toContain('企业列表加载失败')
    expect(mock.wallet).toHaveBeenCalledOnce()

    useRoute().query.scope = 'enterprise'
    mock.listEnterprises.mockRejectedValueOnce(new Error('网络错误'))
      .mockResolvedValueOnce([{ id: 8, name: '企业乙', role: 'owner', seat_limit: 6 }])
    await wrapper.findAll('button').find(button => button.text() === '刷新')!.trigger('click')
    await flushPromises()
    expect(wrapper.get('.purchase').text()).toContain('企业列表加载失败')
    expect(wrapper.find('button').exists()).toBe(true)
    await wrapper.get('.purchase').findAll('button').find(button => button.text() === '刷新企业列表')!.trigger('click')
    await flushPromises()
    expect(wrapper.get('.purchase').text()).toContain('企业账户 · 企业乙')
    wrapper.unmount()
  })

  it.each([
    '该会员周期积分已使用，不能全额退还钱包积分',
    '存在未结算预占，暂不能审批退款',
  ])('退款冲突在订单浮层显示原因「%s」，同时保留输入', async (detail) => {
    const order = { order_no: 'wallet-paid', product: 'reviewer_month', channel: 'wallet',
      amount_milli: 500_000, status: 'paid', created_at: '2026-11-18T00:00:00Z' }
    mock.orders.mockResolvedValue([order]); mock.getOrder.mockResolvedValue(order)
    mock.requestRefund.mockRejectedValue({ detail })
    const wrapper = mountBillingCenter()
    await flushPromises()
    await wrapper.findAll('button').find(button => button.text() === '查看')!.trigger('click')
    await flushPromises()
    const dialog = wrapper.get('.payment-dialog-stub')
    await dialog.get('textarea').setValue('用户的退款理由')
    await dialog.get('.refund-form').trigger('submit')
    await flushPromises()
    expect(dialog.get('[role="alert"]').text()).toBe(detail)
    expect(dialog.get('textarea').element.value).toBe('用户的退款理由')
    wrapper.unmount()
  })

  it('结算浮层保持同一状态节点，按当前渠道播报价格、核价和下单', async () => {
    let finishPrice!: (value: ReturnType<typeof pricing>) => void
    let finishOrder!: (value: unknown) => void
    mock.pricing.mockResolvedValueOnce(pricing(true))
      .mockReturnValueOnce(new Promise(resolve => { finishPrice = resolve }))
    mock.createOrder.mockReturnValueOnce(new Promise(resolve => { finishOrder = resolve }))
    const wrapper = mountBillingCenter()
    try {
      await flushPromises()
      await applyBillingOptions(wrapper, { personalProduct: 'reviewer_month' })
      await wrapper.findAll('button').find(button => button.text() === '选择支付方式')!.trigger('click')
      const dialog = wrapper.get('.payment-dialog-stub')
      const live = () => dialog.get('[role="status"][aria-atomic="true"]')
      const originalLive = live().element
      expect(dialog.get('.checkout-total').text()).toContain('49.00 元')
      expect(live().text()).toBe('')

      await dialog.get('input[value="wallet"]').setValue(true)
      await flushPromises()
      expect(live().element).toBe(originalLive)
      expect(live().text()).toBe('应付积分 500 积分')

      await dialog.get('input[value="alipay"]').setValue(true)
      expect(live().text()).toBe('应付金额 49.00 元')
      await dialog.findAll('button').find(button => button.text() === '确认并创建订单')!.trigger('click')
      expect(live().text()).toBe('正在核对价格…')
      finishPrice(pricing(true))
      await flushPromises()
      expect(live().text()).toBe('正在创建订单…')
      finishOrder({
        order_no: 'accessible-cash-order', channel: 'alipay', product: 'reviewer_month', amount_fen: 4900,
        quantity: 1, status: 'pending', payment_status: 'ready', created_at: '2026-11-19T00:00:00Z',
      })
      await flushPromises()
      expect(live().element).toBe(originalLive)
      expect(live().text()).toBe('订单状态 等待支付')
      expect(dialog.get('.order-meta').text()).toContain('金额49.00 元')
    } finally { wrapper.unmount() }
  })

  it.each([
    [true, false, '关闭'],
    [true, true, '关闭'],
    [false, false, '重新查询退款状态'],
  ])('退款等待保留表单，结束后保留或移交焦点（成功=%s，移开=%s）', async (success, moveFocus, expectedFocus) => {
    const order = { order_no: 'accessible-refund', product: 'reviewer_month', channel: 'wallet',
      amount_milli: 500_000, quantity: 1, status: 'paid', payment_status: 'paid', created_at: '2026-11-18T00:00:00Z' }
    mock.orders.mockResolvedValue([order])
    mock.getOrder.mockResolvedValue(order)
    let finish!: () => void
    mock.requestRefund.mockReturnValueOnce(new Promise((resolve, reject) => {
      finish = () => success ? resolve({ refund_no: 'refund-1', status: 'requested', reason: '原退款原因' })
        : reject(new Error('提交响应丢失'))
    }))
    const wrapper = mountBillingCenter(document.body)
    try {
      await flushPromises()
      await wrapper.findAll('button').find(button => button.text() === '查看')!.trigger('click')
      await flushPromises()
      const dialog = wrapper.get('.payment-dialog-stub')
      const live = () => dialog.get('[role="status"][aria-atomic="true"]')
      const originalLive = live().element
      const form = dialog.get('.refund-form')
      await form.get('textarea').setValue('原退款原因')
      const button = form.get('button')
      button.element.focus()
      await form.trigger('submit')
      expect(live().text()).toBe('正在提交退款申请…')
      expect(dialog.get('.refund-form').element).toBe(form.element)
      expect(form.get('textarea').element.readOnly).toBe(true)
      expect(document.activeElement).toBe(button.element)
      expect(button.attributes('aria-disabled')).toBe('true')
      await form.trigger('submit')
      expect(mock.requestRefund).toHaveBeenCalledOnce()

      const close = dialog.findAll('button').find(button => button.text() === '关闭')!
      if (moveFocus) close.element.focus()
      finish()
      await flushPromises()
      expect(live().element).toBe(originalLive)
      if (moveFocus) expect(document.activeElement).toBe(close.element)
      expect(document.activeElement?.textContent?.trim()).toBe(expectedFocus)
      if (success) {
        expect(dialog.get('.refund-status strong').text()).toBe('退款状态 待审核')
        expect(live().text()).toBe('退款状态 待审核')
      } else {
        expect(dialog.get('[role="alert"]').text()).toContain('退款申请未确认')
      }
    } finally { wrapper.unmount() }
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

  it('核对现金报价时切换账号，不使用新账号创建旧订单', async () => {
    localStorage.setItem('review_token', 'first-account')
    let finishQuote!: (value: ReturnType<typeof pricing>) => void
    mock.pricing.mockResolvedValueOnce(pricing(true))
      .mockReturnValueOnce(new Promise(resolve => { finishQuote = resolve }))
      .mockResolvedValue(pricing(true))
    const wrapper = mountBillingCenter()
    await flushPromises()
    const button = (label: string) => wrapper.findAll('button').find(item => item.text() === label)!
    await button('选择支付方式').trigger('click')
    await button('确认并创建订单').trigger('click')
    expect(wrapper.text()).toContain('正在核对价格')

    localStorage.setItem('review_token', 'second-account')
    useUserStore().profile!.id = 2
    useUserStore().token = 'second-account'
    finishQuote(pricing(true))
    await flushPromises()
    expect(mock.createOrder).not.toHaveBeenCalled()
    expect(wrapper.find('.payment-dialog-stub').exists()).toBe(false)
    wrapper.unmount()
  })

  it('现金回执未知时跨刷新和报价变化保留旧请求，确认后只删除该购买记录', async () => {
    const storageKey = 'prism:billing-order-request:1'
    const intent = { product: 'personal_credits', quantity: 1, channel: 'alipay' }
    const legacy = { ...intent, expected_pricing_version: 'catalog-v0', expected_amount_fen: 300 }
    const otherKey = storageKey + ':' + JSON.stringify({ ...intent, quantity: 2 })
    sessionStorage.setItem(storageKey, JSON.stringify({ id: 'previous-cash-request', fingerprint: JSON.stringify(legacy) }))
    sessionStorage.setItem(otherKey, 'unrelated-request')
    localStorage.setItem('review_token', 'cash-account')
    mock.pricing.mockResolvedValue(pricing(true))
    mock.createOrder.mockRejectedValueOnce(new Error('现金回执未知'))
      .mockResolvedValueOnce({ order_no: 'original-cash-order', ...intent, amount_fen: 300,
        status: 'created', payment_status: 'ready', created_at: '2026-11-18T00:00:00Z' })
    async function confirm(wrapper: ReturnType<typeof mountBillingCenter>) {
      await flushPromises()
      await wrapper.findAll('button').find(item => item.text() === '选择支付方式')!.trigger('click')
      await wrapper.findAll('button').find(item => item.text() === '确认并创建订单')!.trigger('click')
      await flushPromises()
    }

    let wrapper = mountBillingCenter()
    await confirm(wrapper)
    expect(wrapper.text()).toContain('订单结果暂未确认')
    wrapper.unmount()
    mock.pricing.mockResolvedValue(pricing(true, 'catalog-v2', 550))
    wrapper = mountBillingCenter()
    await confirm(wrapper)

    expect(mock.createOrder.mock.calls).toEqual([
      [{ ...intent, client_request_id: 'previous-cash-request', expected_pricing_version: 'catalog-v1', expected_amount_fen: 400 }, 'cash-account'],
      [{ ...intent, client_request_id: 'previous-cash-request', expected_pricing_version: 'catalog-v2', expected_amount_fen: 550 }, 'cash-account'],
    ])
    expect(wrapper.get('.payment-dialog-stub').text()).toContain('original-cash-order')
    expect(wrapper.get('.payment-dialog-stub').text()).toContain('3.00 元')
    expect(sessionStorage.getItem(storageKey)).toBeNull()
    expect(sessionStorage.getItem(storageKey + ':' + JSON.stringify(intent))).toBeNull()
    expect(sessionStorage.getItem(otherKey)).toBe('unrelated-request')
    wrapper.unmount()
  })

  it('审查员月卡不受隐藏的积分包数量影响，弹窗只显示商品和金额', async () => {
    mock.pricing.mockResolvedValue(pricing(true))
    const wrapper = mountBillingCenter()
    await flushPromises()
    const optionsDialog = await openOptionsDialog(wrapper)
    await fillOptionsDraft(optionsDialog, { quantity: 0 })
    expect(optionsDialog.findAll('button').find(item => item.text() === '应用')!.attributes('disabled')).toBeDefined()
    await fillOptionsDraft(optionsDialog, { personalProduct: 'reviewer_month' })
    const apply = optionsDialog.findAll('button').find(item => item.text() === '应用')!
    expect(apply.attributes('disabled')).toBeUndefined()
    await apply.trigger('click')
    await flushPromises()

    const open = wrapper.findAll('button').find(item => item.text() === '选择支付方式')!
    expect(open.attributes('disabled')).toBeUndefined()
    await open.trigger('click')

    const dialog = wrapper.get('.payment-dialog-stub')
    expect(dialog.text()).toContain('个人审查员月度会员')
    expect(dialog.text()).toContain('49.00 元')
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
    mock.orders.mockResolvedValue([order])
    mock.getOrder.mockResolvedValue(order)
    mock.refreshOrder.mockResolvedValue({
      order_no: 'pr_personal_1', product: 'personal_credits', amount_fen: 400, quantity: 1,
      channel: 'alipay', status: 'paid', payment_status: 'paid', created_at: '2026-11-01T00:00:00',
    })
    const wrapper = mountBillingCenter()
    await flushPromises()
    await wrapper.findAll('button').find(item => item.text() === '选择支付方式')!.trigger('click')
    expect(wrapper.find('.payment-dialog-stub').exists()).toBe(true)
    expect(wrapper.find('.payment-dialog-stub').text()).toContain('4.00 元')
    expect(mock.createOrder).not.toHaveBeenCalled()
    await wrapper.findAll('button').find(item => item.text() === '确认并创建订单')!.trigger('click')
    await flushPromises()
    expect(mock.createOrder).toHaveBeenCalledWith(expect.objectContaining({
      product: 'personal_credits', quantity: 1, channel: 'alipay', client_request_id: expect.any(String),
      expected_pricing_version: 'catalog-v1', expected_amount_fen: 400,
    }), null)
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
    expect(wrapper.find('.order-resume').exists()).toBe(false)
    await wrapper.get('.orders-panel tbody button').trigger('click')
    await flushPromises()
    expect(mock.getOrder).toHaveBeenCalledWith(order.order_no, null)
    expect(mock.createOrder).toHaveBeenCalledTimes(1)
    expect(dialog().text()).toContain(order.order_no)
    await dialog().findAll('button').find(item => item.text() === '查询支付状态')!.trigger('click')
    await flushPromises()
    expect(mock.refreshOrder).toHaveBeenCalledWith(order.order_no, null)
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
    await applyBillingOptions(wrapper, { scope: 'enterprise', enterpriseName: '棱镜研发公司', createSeats: 3 })
    await wrapper.findAll('button').find(item => item.text() === '选择支付方式')!.trigger('click')
    await wrapper.get('input[type="radio"][value="wechat"]').setValue()
    await wrapper.findAll('button').find(item => item.text() === '确认并创建订单')!.trigger('click')
    await flushPromises()
    expect(mock.createOrder).toHaveBeenCalledWith(expect.objectContaining({
      product: 'enterprise_create', quantity: 3, channel: 'wechat', enterprise_name: '棱镜研发公司',
    }), null)
    expect(wrapper.text()).toContain('¥207.00')
    wrapper.unmount()
  })

  it('选择对应企业显示当前及已付待生效席位，默认当前席位并保存主动修改', async () => {
    useRoute().query.scope = 'enterprise'
    useRoute().query.enterprise_id = '20'
    const a = { id: 10, name: '甲公司', role: 'owner', status: 'active', seat_limit: 5, active_member_count: 2 }
    const b = { id: 20, name: '乙公司', role: 'admin', status: 'active', seat_limit: 9, active_member_count: 7,
      subscription_status: 'active', subscription_ends_at: '2026-12-01T00:00:00Z',
      next_subscription_seats: 11, next_subscription_starts_at: '2026-12-01T00:00:00Z' }
    mock.pricing.mockResolvedValue(pricing(true))
    mock.listEnterprises.mockResolvedValue([a, b])
    const wrapper = mountBillingCenter()
    try {
      await flushPromises()
      expect(wrapper.get('.purchase').text()).toContain('企业账户 · 乙公司')
      expect(wrapper.get('.purchase').text()).toContain('9 席')
      expect(wrapper.text()).toContain('已用 / 当前席位')
      expect(wrapper.text()).toContain('7 / 9')
      expect(wrapper.text()).toContain('当前周期截止')
      expect(wrapper.text()).toContain('下个已付待生效')
      expect(wrapper.text()).toContain('11 席')

      await applyBillingOptions(wrapper, { renewalSeats: 12 })
      expect(wrapper.get('.purchase').text()).toContain('12 席')
      mock.listEnterprises.mockResolvedValue([a, { ...b, seat_limit: 8 }])
      await wrapper.findAll('button').find(button => button.text() === '刷新')!.trigger('click')
      await flushPromises()
      expect(wrapper.get('.purchase').text()).toContain('12 席')

      const dialog = await openOptionsDialog(wrapper)
      await fillOptionsDraft(dialog, { enterpriseProduct: 'enterprise_credits' })
      await fillOptionsDraft(dialog, { enterpriseProduct: 'enterprise_renew' })
      expect((dialog.get('input[type="number"]').element as HTMLInputElement).value).toBe('8')
      await fillOptionsDraft(dialog, { enterpriseId: 10 })
      expect((dialog.get('input[type="number"]').element as HTMLInputElement).value).toBe('5')
      await dialog.findAll('button').find(button => button.text() === '应用')!.trigger('click')
      await flushPromises()
      expect(wrapper.get('.purchase').text()).toContain('企业账户 · 甲公司')
      expect(wrapper.get('.purchase').text()).toContain('5 席')
      await wrapper.findAll('button').find(button => button.text() === '刷新')!.trigger('click')
      await flushPromises()
      expect(wrapper.get('.purchase').text()).toContain('企业账户 · 甲公司')
      expect(wrapper.get('.purchase').text()).toContain('5 席')
    } finally { wrapper.unmount() }
  })

  it('同页更换账单链接只选择当前目录验证的企业，并取消旧确认弹窗', async () => {
    useRoute().query.scope = 'enterprise'
    useRoute().query.enterprise_id = '10'
    mock.listEnterprises.mockResolvedValue([
      { id: 10, name: '甲公司', role: 'owner', status: 'active', seat_limit: 3 },
      { id: 20, name: '乙公司', role: 'owner', status: 'active', seat_limit: 7 },
    ])
    const wrapper = mountBillingCenter()
    try {
      await flushPromises()
      await wrapper.findAll('button').find(button => button.text() === '选择支付方式')!.trigger('click')
      await flushPromises()
      expect(wrapper.get('.payment-dialog-stub').text()).toContain('甲公司')
      let finishDirectory!: (result: unknown) => void
      mock.listEnterprises.mockReturnValueOnce(new Promise(resolve => { finishDirectory = resolve }))
      useRoute().query.enterprise_id = '20'
      await flushPromises()
      expect(wrapper.find('.payment-dialog-stub').exists()).toBe(false)
      expect(mock.companyWallet).not.toHaveBeenCalledWith(20)
      finishDirectory([
        { id: 10, name: '甲公司', role: 'owner', status: 'active', seat_limit: 3 },
        { id: 20, name: '乙公司', role: 'owner', status: 'active', seat_limit: 7 },
      ])
      await flushPromises()
      expect(wrapper.get('.purchase').text()).toContain('企业账户 · 乙公司')
      expect(wrapper.get('.purchase').text()).toContain('7 席')
      useRoute().query.enterprise_id = '999'
      await flushPromises()
      expect(wrapper.get('.purchase').text()).toContain('企业账户 · 乙公司')
      expect(mock.companyWallet).not.toHaveBeenCalledWith(999)
    } finally { wrapper.unmount() }
  })

  it('无权管理的账单链接提示无法管理，改选有权企业或移除链接后清除提示', async () => {
    useRoute().query.scope = 'enterprise'
    useRoute().query.enterprise_id = '999'
    mock.listEnterprises.mockResolvedValue([
      { id: 10, name: '甲公司', role: 'owner', status: 'active', seat_limit: 3 },
      { id: 20, name: '乙公司', role: 'admin', status: 'active', seat_limit: 7 },
      { id: 999, name: '丙公司', role: 'member', status: 'active', seat_limit: 4 },
    ])
    const wrapper = mountBillingCenter()
    try {
      await flushPromises()
      const notice = '无法管理链接中的企业。'
      expect(wrapper.get('.purchase').text()).toContain('企业账户 · 甲公司')
      expect(wrapper.text()).toContain(notice)
      expect(mock.companyWallet).not.toHaveBeenCalledWith(999)

      await applyBillingOptions(wrapper, { enterpriseId: 20 })
      expect(wrapper.text()).not.toContain(notice)
      await wrapper.findAll('button').find(button => button.text() === '刷新')!.trigger('click')
      await flushPromises()
      expect(wrapper.get('.purchase').text()).toContain('企业账户 · 乙公司')
      expect(wrapper.text()).not.toContain(notice)

      useRoute().query.enterprise_id = '998'
      await flushPromises()
      expect(wrapper.text()).toContain(notice)
      useRoute().query.enterprise_id = 'invalid'
      await flushPromises()
      expect(wrapper.text()).not.toContain(notice)
      delete useRoute().query.enterprise_id
      await flushPromises()
      expect(wrapper.text()).not.toContain(notice)
    } finally { wrapper.unmount() }
  })

  it('余额续费确认后重读企业目录，保留当前席位并显示待生效计划', async () => {
    useRoute().query.scope = 'enterprise'
    const company = { id: 10, name: '甲公司', role: 'owner', status: 'active', seat_limit: 5, active_member_count: 4 }
    mock.listEnterprises.mockResolvedValue([company])
    const wrapper = mountBillingCenter()
    try {
      await flushPromises()
      await applyBillingOptions(wrapper, { renewalSeats: 8 })
      await wrapper.findAll('button').find(button => button.text() === '选择支付方式')!.trigger('click')
      await flushPromises()
      mock.walletPurchase.mockResolvedValue({
        order_no: 'planned-renewal', enterprise_id: 10, product: 'enterprise_renew', quantity: 8,
        channel: 'wallet', status: 'paid', amount_milli: 500_000, created_at: '2026-11-20T00:00:00Z',
        starts_at: '2026-12-01T00:00:00Z', ends_at: '2027-01-01T00:00:00Z',
      })
      mock.listEnterprises.mockResolvedValue([{
        ...company, next_subscription_seats: 8, next_subscription_starts_at: '2026-12-01T00:00:00Z',
      }])
      await wrapper.get('.payment-dialog-stub .checkout-actions .primary').trigger('click')
      await flushPromises()
      expect(wrapper.get('.payment-dialog-stub').text()).toContain('planned-renewal')
      expect(wrapper.get('.enterprise-subscription').text()).toContain('4 / 5')
      expect(wrapper.get('.enterprise-subscription').text()).toContain('8 席')
      expect(mock.listEnterprises).toHaveBeenCalledTimes(2)
    } finally { wrapper.unmount() }
  })

  it('重新打开已付企业续费订单仍显示实购席位及订阅周期', async () => {
    const paid = { order_no: 'renewed', enterprise_id: 10, product: 'enterprise_renew', amount_fen: 55_200,
      quantity: 8, channel: 'alipay', status: 'paid', payment_status: 'paid', starts_at: '2026-12-01T00:00:00Z',
      ends_at: '2027-01-01T00:00:00Z', created_at: '2026-11-10T00:00:00Z' }
    mock.orders.mockResolvedValue([paid])
    mock.getOrder.mockResolvedValue(paid)
    const wrapper = mountBillingCenter()
    try {
      await flushPromises()
      await wrapper.findAll('button').find(button => button.text() === '查看')!.trigger('click')
      await flushPromises()
      const dialog = wrapper.get('.payment-dialog-stub')
      expect(dialog.text()).toContain('席位数8')
      expect(dialog.text()).toContain('订阅周期')
      expect(dialog.text()).toContain('2026/12/1')
      expect(dialog.text()).toContain('2027/1/1')
    } finally { wrapper.unmount() }
  })

  it('既有企业的续费确认弹窗明确显示付款企业', async () => {
    mock.pricing.mockResolvedValue(pricing(true))
    mock.listEnterprises.mockResolvedValue([{ id: 31, name: '棱镜研发', role: 'admin', status: 'active' }])
    const wrapper = mountBillingCenter()
    await flushPromises()
    await applyBillingOptions(wrapper, { scope: 'enterprise' })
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
    expect(wrapper.get('.payment-dialog-stub').text()).toContain('5.50 元')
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
    await applyBillingOptions(wrapper, { scope: 'enterprise' })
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
    await applyBillingOptions(wrapper, { scope: 'enterprise' })
    await flushPromises()

    expect(mock.enterpriseOrders).toHaveBeenCalledWith(10, null)
    expect(wrapper.text()).toContain('甲公司 企业订单')
    expect(wrapper.text()).toContain('pr_company_order_1')
    await wrapper.findAll('button').find(item => item.text() === '查看')!.trigger('click')
    await flushPromises()
    expect(mock.getOrder).toHaveBeenCalledWith('pr_company_order_1', null)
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
    await applyBillingOptions(wrapper, { scope: 'enterprise' })
    await wrapper.findAll('button').find(button => button.text() === '选择支付方式')!.trigger('click')
    await wrapper.get('.payment-dialog-stub').findAll('button')
      .find(button => button.text() === '确认并创建订单')!.trigger('click')
    await vi.waitFor(() => expect(mock.createOrder).toHaveBeenCalledTimes(1))

    useRoute().query.scope = 'enterprise'
    useRoute().query.enterprise_id = '20'
    await flushPromises()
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
    await applyBillingOptions(wrapper, { personalProduct: 'reviewer_month' })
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
    expect(dialog.text()).not.toMatch(/查询支付状态|49\.00 元/)
    expect(mock.getRefund).toHaveBeenCalledWith('wallet-1', null)
    localStorage.setItem('review_token', 'refund-account-token')
    mock.requestRefund.mockResolvedValue({ refund_no: 'refund-1', status: 'manual_review', amount_milli: 500_000 })
    await dialog.get('textarea').setValue('误购，申请退回积分')
    await dialog.get('.refund-form').trigger('submit')
    await flushPromises()
    expect(mock.requestRefund).toHaveBeenCalledWith('wallet-1', '误购，申请退回积分', 'refund-account-token')
    expect(dialog.text()).toContain('人工审核中')
    expect(dialog.find('.refund-form').exists()).toBe(false)
    expect(mock.createOrder).not.toHaveBeenCalled()
    expect(mock.qr).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  it('不同钱包订单交错未知时跨刷新复用原请求编号，并兼容旧版会话记录', async () => {
    const storageKey = 'prism:billing-order-request:1'
    const legacyFingerprint = JSON.stringify({
      product: 'enterprise_renew', quantity: 1, enterprise_id: 10, channel: 'wallet',
    })
    sessionStorage.setItem(storageKey, JSON.stringify({ id: 'existing-request-id', fingerprint: legacyFingerprint }))
    mock.listEnterprises.mockResolvedValue([
      { id: 10, name: '甲公司', role: 'owner' }, { id: 20, name: '乙公司', role: 'owner' },
    ])
    mock.walletPurchase.mockRejectedValue(new Error('回执暂未确认'))
    async function buy(wrapper: ReturnType<typeof mountBillingCenter>, enterpriseId: number) {
      await applyBillingOptions(wrapper, { scope: 'enterprise', enterpriseId })
      await wrapper.findAll('button').find(button => button.text() === '选择支付方式')!.trigger('click')
      await flushPromises()
      await wrapper.get('.checkout-actions .primary').trigger('click')
      await flushPromises()
      await wrapper.findAll('button').find(button => button.text() === '返回' || button.text() === '关闭')?.trigger('click')
      await flushPromises()
    }
    let wrapper = mountBillingCenter()
    await flushPromises()
    await buy(wrapper, 10)
    await buy(wrapper, 20)
    wrapper.unmount()

    wrapper = mountBillingCenter()
    await flushPromises()
    mock.walletPurchase.mockResolvedValueOnce({ order_no: 'confirmed-a', product: 'enterprise_renew',
      enterprise_id: 10, channel: 'wallet', amount_milli: 500_000, status: 'paid', created_at: '2026-11-18T00:00:00Z' })
    await buy(wrapper, 10)
    wrapper.unmount()

    wrapper = mountBillingCenter()
    await flushPromises()
    await buy(wrapper, 20)
    const [a, b, confirmedA, retriedB] = mock.walletPurchase.mock.calls.map(([input]) => input.client_request_id)
    expect(a).toBe('existing-request-id')
    expect(b).not.toBe(a)
    expect(confirmedA).toBe(a)
    expect(retriedB).toBe(b)
    wrapper.unmount()
  })

  async function openPersonalWallet() {
    const wrapper = mountBillingCenter()
    await flushPromises()
    await applyBillingOptions(wrapper, { personalProduct: 'reviewer_month' })
    await wrapper.findAll('button').find(button => button.text() === '选择支付方式')!.trigger('click')
    await flushPromises()
    return wrapper
  }

  it('钱包扣款回执丢失后跨刷新按原报价恢复，余额低于新报价也可查明结果', async () => {
    mock.walletPurchase.mockRejectedValueOnce(new Error('响应丢失'))
    let wrapper = await openPersonalWallet()
    await wrapper.get('.checkout-actions .primary').trigger('click')
    await flushPromises()
    wrapper.unmount()

    mock.walletQuote.mockResolvedValueOnce({ product: 'reviewer_month', quantity: 1, enterprise_id: null,
      pricing_version: 'catalog-v2', amount_milli: 700_000, available_milli: 200_000 })
    mock.walletPurchase.mockResolvedValueOnce({ order_no: 'paid-at-first-attempt', channel: 'wallet',
      product: 'reviewer_month', amount_milli: 500_000, status: 'paid', created_at: '2026-11-18T00:00:00Z' })
    wrapper = await openPersonalWallet()
    expect(mock.walletPurchase).toHaveBeenCalledOnce()
    const dialog = wrapper.get('.payment-dialog-stub')
    expect(dialog.get('.checkout-total').text()).toContain('500 积分')
    expect(dialog.get('.checkout-actions .primary').attributes('disabled')).toBeUndefined()
    await dialog.get('.checkout-actions .primary').trigger('click')
    await flushPromises()
    expect(mock.walletPurchase).toHaveBeenCalledTimes(2)
    expect(mock.walletPurchase.mock.calls[1]).toEqual(mock.walletPurchase.mock.calls[0])
    expect(dialog.text()).toContain('paid-at-first-attempt')
    wrapper.unmount()
  })

  it('会话存储不可写时，页内恢复使用原编号与报价且无需等待新报价', async () => {
    const storage = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('storage unavailable')
    })
    try {
      mock.walletPurchase.mockRejectedValueOnce(new Error('响应丢失'))
        .mockResolvedValueOnce({ order_no: 'same-page-recovery', channel: 'wallet',
          product: 'reviewer_month', amount_milli: 500_000, status: 'paid', created_at: '2026-11-18T00:00:00Z' })
      const wrapper = await openPersonalWallet()
      await wrapper.get('.checkout-actions .primary').trigger('click')
      await flushPromises()
      expect(wrapper.text()).toContain('请保留当前页面')
      await wrapper.findAll('button').find(button => button.text() === '返回')!.trigger('click')
      mock.walletQuote.mockReturnValueOnce(new Promise(() => undefined))
      await wrapper.findAll('button').find(button => button.text() === '选择支付方式')!.trigger('click')
      await flushPromises()
      const confirm = wrapper.get('.checkout-actions .primary')
      expect(confirm.text()).toBe('恢复上次支付')
      expect(confirm.attributes('disabled')).toBeUndefined()
      await confirm.trigger('click')
      await flushPromises()
      expect(mock.walletPurchase.mock.calls[1]).toEqual(mock.walletPurchase.mock.calls[0])
      expect(wrapper.get('.payment-dialog-stub').text()).toContain('same-page-recovery')
      wrapper.unmount()
    } finally {
      storage.mockRestore()
    }
  })

  it('明确余额不足后重新打开支付时重新确认，沿用原请求编号', async () => {
    mock.walletPurchase.mockRejectedValueOnce({ code: 40900, detail: { code: 'INSUFFICIENT_BALANCE' } })
    let wrapper = await openPersonalWallet()
    mock.walletQuote.mockResolvedValueOnce({ product: 'reviewer_month', quantity: 1, enterprise_id: null,
      pricing_version: 'catalog-v1', amount_milli: 500_000, available_milli: 200_000 })
    await wrapper.get('.checkout-actions .primary').trigger('click')
    await flushPromises()
    expect(wrapper.get('.checkout-actions .primary').attributes('disabled')).toBeDefined()
    wrapper.unmount()

    wrapper = await openPersonalWallet()
    const confirm = wrapper.get('.checkout-actions .primary')
    expect(confirm.text()).toBe('确认扣除积分')
    expect(mock.walletPurchase).toHaveBeenCalledOnce()
    await confirm.trigger('click')
    await flushPromises()
    expect(mock.walletPurchase.mock.calls[1]).toEqual(mock.walletPurchase.mock.calls[0])
    wrapper.unmount()
  })

  it('跨刷新恢复返回明确未扣款时展示新报价并等待再次确认', async () => {
    mock.walletPurchase.mockRejectedValueOnce(new Error('响应丢失'))
      .mockRejectedValueOnce({ code: 40900, detail: { code: 'PRICING_CHANGED' } })
    let wrapper = await openPersonalWallet()
    await wrapper.get('.checkout-actions .primary').trigger('click')
    await flushPromises()
    wrapper.unmount()

    mock.walletQuote.mockResolvedValue({ product: 'reviewer_month', quantity: 1, enterprise_id: null,
      pricing_version: 'catalog-v2', amount_milli: 700_000, available_milli: 1_000_000 })
    wrapper = await openPersonalWallet()
    const dialog = wrapper.get('.payment-dialog-stub')
    await dialog.get('.checkout-actions .primary').trigger('click')
    await flushPromises()
    expect(mock.walletPurchase).toHaveBeenCalledTimes(2)
    expect(mock.walletPurchase.mock.calls[1]).toEqual(mock.walletPurchase.mock.calls[0])
    expect(dialog.get('.checkout-total').text()).toContain('700 积分')
    expect(dialog.text()).toContain('请核对后再次确认')
    mock.walletPurchase.mockResolvedValueOnce({ order_no: 'paid-after-new-confirmation', channel: 'wallet',
      product: 'reviewer_month', amount_milli: 700_000, status: 'paid', created_at: '2026-11-18T00:00:00Z' })
    await dialog.get('.checkout-actions .primary').trigger('click')
    await flushPromises()
    expect(mock.walletPurchase).toHaveBeenCalledTimes(3)
    expect(mock.walletPurchase.mock.calls[2]![0]).toMatchObject({
      client_request_id: mock.walletPurchase.mock.calls[0]![0].client_request_id,
      expected_pricing_version: 'catalog-v2', expected_amount_milli: 700_000,
    })
    expect(dialog.text()).toContain('paid-after-new-confirmation')
    wrapper.unmount()
  })

  it('从企业入口选择企业账户，余额首购后保留回执并指向准确企业', async () => {
    useRoute().query.scope = 'enterprise'
    const wrapper = mountBillingCenter()
    await flushPromises()
    expect(wrapper.get('.billing-page').attributes('data-xiaoling-section')).toBe('enterprise')
    expect(wrapper.get('.purchase').text()).toContain('企业账户 · 开通企业')
    await applyBillingOptions(wrapper, { scope: 'enterprise', enterpriseName: '示例企业', createSeats: 5 })
    await wrapper.findAll('button').find(button => button.text() === '选择支付方式')!.trigger('click')
    await flushPromises()
    const quoteInput = { product: 'enterprise_create', enterprise_name: '示例企业', quantity: 5 }
    expect(mock.walletQuote).toHaveBeenCalledWith(quoteInput, null)
    const dialog = wrapper.get('.payment-dialog-stub')
    expect(dialog.text()).toContain('示例企业')
    expect(dialog.findAll('input[type="radio"]').map(option => option.attributes('value'))).toEqual(['wallet'])

    mock.listEnterprises.mockResolvedValue([
      { id: 8, name: '另外一家企业', role: 'admin', status: 'active' },
      { id: 7, name: '示例企业', role: 'owner', status: 'active' },
    ])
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
    expect(dialog.get('a').text()).toBe('进入企业')
    expect(dialog.get('a').attributes('href')).toBe('/enterprise?enterprise_id=7')
    expect(wrapper.get('.summary-grid').text()).toContain('示例企业')
    expect(mock.setEnterpriseMembership).toHaveBeenLastCalledWith(true)
    wrapper.unmount()
  })

  it('个人历史付款收据在原弹窗显示凭证，跳过退款和查单', async () => {
    localStorage.setItem('review_token', 'committed-owner')
    const receipt = {
      order_no: 'wallet-former-company', channel: 'wallet', product: 'enterprise_create',
      status: 'paid', payment_status: 'paid', quantity: 12, detail_access: 'personal_receipt',
      amount_milli: 17_250_000, created_at: '2026-11-18T00:00:00Z', paid_at: '2026-11-18T00:03:00Z',
      starts_at: '2026-11-18T00:00:00Z', ends_at: '2026-12-18T00:00:00Z',
    }
    mock.orders.mockResolvedValue([{ ...receipt, enterprise_id: 7 }])
    mock.getOrder.mockResolvedValue(receipt)
    mock.listEnterprises.mockResolvedValue([{ id: 8, name: '其他企业', role: 'owner', status: 'active' }])
    const wrapper = mountBillingCenter()
    try {
      await flushPromises()
      await wrapper.findAll('button').find(button => button.text() === '查看收据')!.trigger('click')
      await flushPromises()
      const dialog = wrapper.get('.payment-dialog-stub')
      expect(dialog.attributes('data-title')).toBe('付款收据')
      expect(dialog.text()).toContain('wallet-former-company')
      expect(dialog.text()).toContain('17,250 积分')
      expect(dialog.text()).toContain('席位数12')
      expect(dialog.text()).toContain('付款时间')
      expect(dialog.text()).toContain('订阅周期')
      expect(dialog.findAll('button').map(button => button.text())).toEqual(['关闭'])
      expect(dialog.find('a').exists()).toBe(false)
      expect(mock.getOrder).toHaveBeenCalledWith(receipt.order_no, 'committed-owner')
      expect(mock.getRefund).not.toHaveBeenCalled()
      expect(mock.refreshOrder).not.toHaveBeenCalled()
      expect(mock.walletPurchase).not.toHaveBeenCalled()
    } finally { wrapper.unmount() }
  })

  it('个人钱包退款收据同时显示原扣款和已核验积分返还', async () => {
    localStorage.setItem('review_token', 'original-payer')
    const receipt = {
      order_no: 'wallet-refunded-company', product: 'enterprise_create', channel: 'wallet',
      status: 'refunded', payment_status: 'refunded', quantity: 1, detail_access: 'personal_receipt',
      amount_fen: 0, amount_milli: 17_250_000, refunded_milli: 17_250_000,
      created_at: '2026-11-18T00:00:00Z', paid_at: '2026-11-18T00:01:00Z',
      starts_at: '2026-11-18T00:01:00Z', ends_at: '2026-12-18T00:01:00Z',
      refund_no: 'wallet-refund-proof', refunded_at: '2026-11-18T05:00:00Z',
    }
    mock.orders.mockResolvedValue([{ ...receipt, enterprise_id: 7 }])
    mock.getOrder.mockResolvedValue(receipt)
    const wrapper = mountBillingCenter()
    try {
      await flushPromises()
      await wrapper.findAll('button').find(button => button.text() === '查看收据')!.trigger('click')
      await flushPromises()
      const dialog = wrapper.get('.payment-dialog-stub')
      expect(dialog.attributes('data-title')).toBe('付款收据')
      expect(dialog.text()).toContain('积分扣款17,250 积分')
      expect(dialog.text()).toContain('已退积分17,250 积分')
      expect(dialog.text()).toContain('原订阅周期')
      expect(dialog.text()).toContain('退款完成时间')
      expect(dialog.text()).toContain('wallet-refund-proof')
      expect(dialog.findAll('button').map(button => button.text())).toEqual(['关闭'])
      expect(mock.getOrder).toHaveBeenCalledWith(receipt.order_no, 'original-payer')
      expect(mock.getRefund).not.toHaveBeenCalled()
      expect(mock.refreshOrder).not.toHaveBeenCalled()
    } finally { wrapper.unmount() }
  })

  it('回执动作以新鲜详情权限为准，个人列表不可查看的订单只显示状态', async () => {
    const order = {
      order_no: 'former-enterprise', enterprise_id: 7, channel: 'wallet', product: 'enterprise_create',
      status: 'paid', payment_status: 'paid', amount_milli: 500_000, created_at: '2026-11-18T00:00:00Z',
      quantity: 1,
    }
    mock.orders.mockResolvedValue([
      { ...order, detail_access: 'order' },
      { ...order, order_no: 'unavailable-enterprise', detail_access: 'unavailable' },
    ])
    // The list's older classification and local membership cannot authorize actions.
    mock.listEnterprises.mockResolvedValue([{ id: 7, name: '旧状态企业', role: 'owner', status: 'active' }])
    mock.getOrder.mockResolvedValue({ ...order, detail_access: 'personal_receipt' })
    const wrapper = mountBillingCenter()
    try {
      await flushPromises()
      const unavailable = wrapper.findAll('tbody tr').find(row => row.text().includes('unavailable-enterprise'))!
      expect(unavailable.text()).toContain('暂不可查看')
      expect(unavailable.find('button').exists()).toBe(false)
      await wrapper.findAll('button').find(button => button.text() === '查看')!.trigger('click')
      await flushPromises()
      const dialog = wrapper.get('.payment-dialog-stub')
      expect(dialog.attributes('data-title')).toBe('付款收据')
      expect(dialog.findAll('button').map(button => button.text())).toEqual(['关闭'])
      expect(dialog.find('a').exists()).toBe(false)
      expect(mock.getRefund).not.toHaveBeenCalled()
      expect(mock.listEnterprises).toHaveBeenCalledTimes(1)
    } finally { wrapper.unmount() }
  })

  it('只读收据读取失败不显示旧详情，换号后丢弃迟到的原账号收据', async () => {
    localStorage.setItem('review_token', 'first-account')
    const receipt = {
      order_no: 'private-history', channel: 'wallet', product: 'enterprise_create',
      status: 'paid', payment_status: 'paid', quantity: 5, detail_access: 'personal_receipt',
      amount_milli: 45_000, created_at: '2026-11-18T00:00:00Z',
    }
    mock.orders.mockResolvedValue([receipt])
    mock.getOrder.mockRejectedValueOnce({ response: { status: 404 } })
    const wrapper = mountBillingCenter()
    try {
      await flushPromises()
      const findEntry = () => wrapper.findAll('button').find(button => button.text() === '查看收据')!
      await findEntry().trigger('click')
      await flushPromises()
      const dialog = wrapper.get('.payment-dialog-stub')
      expect(dialog.attributes('data-title')).toBe('付款收据')
      expect(dialog.get('[role="alert"]').text()).toBe('付款收据加载失败。')
      expect(dialog.text()).not.toContain('private-history')
      await dialog.findAll('button').find(button => button.text() === '关闭')!.trigger('click')

      let finish!: (value: unknown) => void
      mock.getOrder.mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
      await findEntry().trigger('click')
      await flushPromises()
      expect(mock.getOrder).toHaveBeenLastCalledWith(receipt.order_no, 'first-account')
      mock.orders.mockResolvedValue([])
      localStorage.setItem('review_token', 'second-account')
      useUserStore().profile!.id = 2
      finish(receipt)
      await flushPromises()
      expect(wrapper.find('.payment-dialog-stub').exists()).toBe(false)
      expect(wrapper.text()).not.toContain('private-history')
      expect(mock.getRefund).not.toHaveBeenCalled()
    } finally { wrapper.unmount() }
  })

  it('报价失败与余额不足都不能扣积分，额度变化后要求手动重新确认', async () => {
    mock.walletQuote.mockRejectedValueOnce(new Error('报价不可用'))
      .mockResolvedValueOnce({ product: 'reviewer_month', quantity: 1, enterprise_id: null,
        pricing_version: 'catalog-v1', amount_milli: 500_000, available_milli: 100_000 })
    const wrapper = mountBillingCenter()
    await flushPromises()
    await applyBillingOptions(wrapper, { personalProduct: 'reviewer_month' })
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
    await applyBillingOptions(wrapper, { personalProduct: 'reviewer_month' })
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
    await applyBillingOptions(wrapper, { scope: 'enterprise' })
    await wrapper.findAll('button').find(item => item.text() === '选择支付方式')!.trigger('click')
    await flushPromises()
    expect(mock.walletQuote).toHaveBeenLastCalledWith({ product: 'enterprise_renew', quantity: 1, enterprise_id: 10 }, null)

    useRoute().query.scope = 'enterprise'
    useRoute().query.enterprise_id = '20'
    await flushPromises()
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
    expect(dialog().find('[aria-label="上次自动续费"]').exists()).toBe(false)
    await checkbox().setValue(true)
    const button = () => dialog().findAll('button').find(item => item.text() === '确认授权')!
    expect(button().attributes('disabled')).toBeDefined()
    await dialog().get('input[inputmode="decimal"]').setValue('200.125')
    expect(mock.saveRenewal).not.toHaveBeenCalled()
    let finishRenewal!: () => void
    mock.saveRenewal.mockReturnValueOnce(new Promise(resolve => {
      finishRenewal = () => resolve({ enabled: true, quantity: 1, max_amount_milli: 200_125 })
    }))
    const live = () => dialog().get('.billing-dialog-status[aria-live="polite"][aria-atomic="true"]')
    const originalLive = live().element
    const submit = button()
    await submit.trigger('click')
    expect(submit.attributes('aria-disabled')).toBe('true')
    expect(submit.attributes('disabled')).toBeUndefined()
    await submit.trigger('click')
    expect(mock.saveRenewal).toHaveBeenCalledTimes(1)
    expect(live().text()).toBe('正在保存续费设置…')
    finishRenewal()
    await flushPromises()
    expect(mock.saveRenewal).toHaveBeenLastCalledWith({ enabled: true, quantity: 1, max_amount_milli: 200_125 }, null)
    expect(live().element).toBe(originalLive)
    expect(live().text()).toBe('已授权自动续费。')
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

  it('续费授权等待较久后只播报读取完成，历史结果在原位置展示一次', async () => {
    const wrapper = mountBillingCenter()
    const elapsed = vi.spyOn(performance, 'now').mockReturnValue(10)
    try {
      await flushPromises()
      let finishRead!: () => void
      mock.getRenewal.mockReturnValueOnce(new Promise(resolve => {
        finishRead = () => resolve({
          enabled: true, quantity: 1, max_amount_milli: 200_125,
          last_attempt: { status: 'price_limit', at: '2026-11-19T00:00:00Z' },
        })
      }))
      await wrapper.findAll('button').find(item => item.text() === '自动续费设置')!.trigger('click')
      const dialog = wrapper.get('.payment-dialog-stub')
      expect(dialog.get('.billing-dialog-status').text()).toBe('')
      elapsed.mockReturnValue(810)
      finishRead()
      await flushPromises()
      expect(dialog.get('.billing-dialog-status').text()).toBe('续费设置已读取。')
      expect(dialog.get('h3').text()).toBe('上次自动续费 · 超过授权上限，未扣款')
      expect(dialog.text().split('超过授权上限，未扣款')).toHaveLength(2)
    } finally {
      elapsed.mockRestore()
      wrapper.unmount()
    }
  })

  it.each([
    ['price_limit', null, null, '超过授权上限，未扣款'],
    ['insufficient_balance', null, null, '积分余额不足，未扣款'],
    ['paid', 'paid', 'renewal-1', '已扣款'],
    ['paid', 'refunded', 'renewal-1', '已退款'],
    ['paid', null, null, '订单状态待核对'],
  ])('在原弹窗显示上次续费结果 %s / %s', async (status, orderStatus, orderNo, label) => {
    mock.getRenewal.mockResolvedValueOnce({
      enabled: true, quantity: 1, max_amount_milli: 200_125,
      last_attempt: { status, at: '2026-11-19T00:00:00Z', order_no: orderNo, order_status: orderStatus },
    })
    const wrapper = mountBillingCenter()
    try {
      await flushPromises()
      await wrapper.findAll('button').find(item => item.text() === '自动续费设置')!.trigger('click')
      await flushPromises()
      const dialog = wrapper.get('.payment-dialog-stub')
      const result = dialog.get('[aria-label="上次自动续费"]')
      expect(result.text()).toContain(label)
      expect(result.get('time').attributes('datetime')).toBe('2026-11-19T00:00:00Z')
      expect(result.get('h3').text()).toBe(`上次自动续费 · ${label}`)
      expect(dialog.get('.billing-dialog-status').text()).toBe('')
      expect(dialog.text().split(`上次自动续费 · ${label}`)).toHaveLength(2)
      if (orderNo) {
        mock.getOrder.mockResolvedValueOnce({ order_no: orderNo, channel: 'wallet', product: 'reviewer_month',
          amount_fen: 4900, amount_milli: 12_250_000, status: orderStatus, created_at: '2026-11-19T00:00:00Z' })
        await result.get('button').trigger('click')
        await flushPromises()
        expect(mock.getOrder).toHaveBeenCalledWith(orderNo, null)
      } else {
        expect(result.find('button').exists()).toBe(false)
        expect(mock.getOrder).not.toHaveBeenCalled()
      }
      expect(mock.saveRenewal).not.toHaveBeenCalled()
    } finally { wrapper.unmount() }
  })

  it.each(['同一授权', '授权变化', '返回离线后恢复', '撤销访问', '订单拒绝'])(
    '从续费订单返回核对%s并按当前授权恢复表单', async (state) => {
      const settings = {
        enabled: true, quantity: 1, max_amount_milli: 200_125, authorized_at: '2026-11-18T00:00:00Z',
        last_attempt: { status: 'paid', at: '2026-11-19T00:00:00Z', order_no: 'renewal-1', order_status: 'paid' },
      }
      mock.getRenewal.mockResolvedValueOnce(settings)
      mock.getOrder.mockResolvedValue({ order_no: 'renewal-1', channel: 'wallet', product: 'reviewer_month',
        amount_fen: 4900, amount_milli: 12_250_000, status: 'paid', created_at: '2026-11-19T00:00:00Z' })
      if (state === '订单拒绝') mock.getOrder.mockRejectedValueOnce({ code: 40300 })
      if (state === '授权变化') mock.getRenewal.mockResolvedValueOnce({
        ...settings, max_amount_milli: 300_000, authorized_at: '2026-11-19T00:00:00Z', last_attempt: null,
      })
      else if (state === '撤销访问') mock.getRenewal.mockRejectedValueOnce({ code: 40300 }).mockResolvedValueOnce(settings)
      else if (state === '返回离线后恢复') mock.getRenewal.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(settings)
      else mock.getRenewal.mockResolvedValueOnce(settings)
      const wrapper = mountBillingCenter()
      try {
        await flushPromises()
        const button = (label: string) => wrapper.findAll('button').find(item => item.text() === label)!
        await button('自动续费设置').trigger('click')
        await flushPromises()
        const dialog = () => wrapper.get('.payment-dialog-stub')
        const input = () => dialog().get<HTMLInputElement>('input[inputmode="decimal"]')
        await input().setValue('217.875')
        await dialog().get('[aria-label="上次自动续费"] button').trigger('click')
        await flushPromises()
        expect(dialog().attributes('data-title')).toBe('订单详情')
        if (state === '同一授权') {
          await button('刷新订单状态').trigger('click')
          await flushPromises()
        }
        await button('返回续费设置').trigger('click')
        await flushPromises()
        expect(dialog().attributes('data-title')).toBe('自动续费')
        if (state === '返回离线后恢复' || state === '撤销访问') {
          expect(dialog().find('input[inputmode="decimal"]').exists()).toBe(false)
          await button('重新读取').trigger('click')
          await flushPromises()
        }
        const denied = state === '撤销访问' || state === '订单拒绝'
        const expected = state === '授权变化' ? '300' : denied ? '200.125' : '217.875'
        expect(input().element.value).toBe(expected)
        if (state === '授权变化') expect(dialog().get('[role="alert"]').text()).toContain('授权已更新')
        expect(mock.getRenewal).toHaveBeenLastCalledWith(null, null)
        expect(mock.saveRenewal).not.toHaveBeenCalled()
      } finally { wrapper.unmount() }
    },
  )

  it.each(['返回设置', '切换账号', '切换购买范围'])('续费查单未返回时%s，迟到订单不会改写当前界面', async (action) => {
    const settings = { enabled: true, quantity: 1, max_amount_milli: 200_125,
      last_attempt: { status: 'paid', at: '2026-11-19T00:00:00Z', order_no: 'slow-renewal', order_status: 'paid' } }
    mock.getRenewal.mockResolvedValue(settings)
    let resolveOrder!: (value: unknown) => void
    mock.getOrder.mockReturnValueOnce(new Promise(resolve => { resolveOrder = resolve }))
    const wrapper = mountBillingCenter()
    try {
      await flushPromises()
      const button = (label: string) => wrapper.findAll('button').find(item => item.text() === label)!
      await button('自动续费设置').trigger('click')
      await flushPromises()
      await wrapper.get('input[inputmode="decimal"]').setValue('234.25')
      await wrapper.get('[aria-label="上次自动续费"] button').trigger('click')
      if (action === '返回设置') await button('返回续费设置').trigger('click')
      else if (action === '切换账号') useUserStore().profile!.id = 2
      else useRoute().query.scope = 'enterprise'
      resolveOrder({ order_no: 'slow-renewal', channel: 'wallet', product: 'reviewer_month', status: 'paid',
        amount_fen: 4900, amount_milli: 12_250_000, created_at: '2026-11-19T00:00:00Z' })
      await flushPromises()
      expect(mock.getRefund).not.toHaveBeenCalled()
      if (action === '返回设置') {
        expect(wrapper.get('.payment-dialog-stub').attributes('data-title')).toBe('自动续费')
        expect(wrapper.get<HTMLInputElement>('input[inputmode="decimal"]').element.value).toBe('234.25')
      } else {
        expect(wrapper.find('.payment-dialog-stub').exists()).toBe(false)
      }
    } finally { wrapper.unmount() }
  })

  it('自动续费写入回执未知时禁止重复写，可在同一弹窗重读当前授权', async () => {
    mock.saveRenewal.mockRejectedValueOnce(new Error('请求超时'))
    const wrapper = mountBillingCenter()
    try {
      await flushPromises()
      await wrapper.findAll('button').find(item => item.text() === '自动续费设置')!.trigger('click')
      await flushPromises()
      const dialog = wrapper.get('.payment-dialog-stub')
      await dialog.get('input[type="checkbox"]').setValue(true)
      await dialog.get('input[inputmode="decimal"]').setValue('200')
      const confirm = () => dialog.findAll('button').find(button => button.text() === '确认授权')!
      await confirm().trigger('click'); await flushPromises()
      expect(confirm().attributes('disabled')).toBeDefined()
      expect(dialog.text()).not.toContain('已授权自动续费')
      mock.getRenewal.mockResolvedValueOnce({ enabled: true, quantity: 1, max_amount_milli: 200_000 })
      await dialog.findAll('button').find(button => button.text() === '重新读取')!.trigger('click')
      await flushPromises()
      expect(mock.getRenewal).toHaveBeenCalledTimes(2)
      expect(mock.saveRenewal).toHaveBeenCalledTimes(1)
      expect(dialog.get<HTMLInputElement>('input[type="checkbox"]').element.checked).toBe(true)
      expect(dialog.get<HTMLInputElement>('input[inputmode="decimal"]').element.value).toBe('200')
    } finally { wrapper.unmount() }
  })

  it('个人订单按精确游标加载，页面去重，刷新恢复首批金额与历史详情以服务端为准', async () => {
    const id = '9007199254741003'
    const first = {
      id, order_no: 'first', product: 'reviewer_month', channel: 'wallet', status: 'refunded', payment_status: 'refunded',
      quantity: 1, amount_fen: '0', amount_milli: '9007199254740993', created_at: '2026-11-19T12:00:00Z',
      detail_access: 'personal_receipt',
    }
    const older = {
      ...first, id: '9007199254741002', order_no: 'older', channel: 'alipay', amount_fen: '9007199254740993',
      amount_milli: null, detail_access: 'order',
    }
    mock.orderHistory.mockResolvedValueOnce({ items: [first], next_before_id: id })
      .mockResolvedValueOnce({ items: [first, older], next_before_id: null })
      .mockResolvedValueOnce({ items: [first], next_before_id: id })
    mock.getOrder.mockResolvedValue({ ...first, amount_milli: '9007199254740994', refunded_milli: '9007199254740994',
      refund_no: 'confirmed-refund', refunded_at: '2026-11-19T13:00:00Z' })
    const wrapper = mountBillingCenter()
    const panel = () => wrapper.get('.orders-panel')
    const button = (label: string) => panel().findAll('button').find(item => item.text() === label)!
    try {
      await flushPromises()
      expect(panel().get('tbody tr').text()).toContain('9,007,199,254,740.993 积分')
      const originalRow = panel().get('tbody tr').element
      await button('加载更早订单').trigger('click')
      await flushPromises()
      expect(mock.orderHistory.mock.calls.map(args => args.slice(0, 3))).toEqual([[null, null, null], [null, id, null]])
      expect(panel().findAll('tbody tr')).toHaveLength(2)
      expect(panel().get('tbody tr').element).toBe(originalRow)
      expect(panel().text()).toContain('¥90071992547409.93')
      expect(button('加载更早订单')).toBeUndefined()
      await button('查看收据').trigger('click')
      await flushPromises()
      const dialog = wrapper.get('.payment-dialog-stub')
      expect(dialog.text()).toContain('积分扣款9,007,199,254,740.994 积分')
      expect(dialog.text()).toContain('已退积分9,007,199,254,740.994 积分')
      expect(mock.getRefund).not.toHaveBeenCalled()
      await button('刷新订单').trigger('click')
      await flushPromises()
      expect(mock.orderHistory.mock.lastCall?.slice(0, 3)).toEqual([null, null, null])
      expect(panel().findAll('tbody tr')).toHaveLength(1)
      expect(panel().get('tbody tr').element).toBe(originalRow)
    } finally { wrapper.unmount() }
  })

  it.each([401, 403])('切换企业与账号丢弃旧翻页，订单访问被拒时清除记录（%s）', async status => {
    useRoute().query.scope = 'enterprise'
    mock.listEnterprises.mockResolvedValue([
      { id: 10, name: '甲公司', role: 'owner', status: 'active' },
      { id: 20, name: '乙公司', role: 'admin', status: 'active' },
    ])
    const order = (name: string) => ({
      id: '421', order_no: name, product: 'enterprise_renew', channel: 'wallet', status: 'paid', payment_status: 'paid',
      amount_fen: '0', amount_milli: '321000', created_at: '2026-11-19T00:00:00Z',
    })
    let finishOld!: (page: unknown) => void
    let finishOldPersonal!: (page: unknown) => void
    let rejectEnterprise = false
    mock.orderHistory.mockImplementation(async (id: number | null, cursor: string | null) => {
      if (id === 10 && cursor) return new Promise(resolve => { finishOld = resolve })
      if (id === null && cursor) return new Promise(resolve => { finishOldPersonal = resolve })
      if (id === 20 && rejectEnterprise) throw { response: { status } }
      const name = id === 10 ? '甲公司新单' : id === 20 ? '乙公司新单'
        : useUserStore().profile!.id === 1 ? '旧账号订单' : '新账号订单'
      return { items: [order(name)], next_before_id: '421' }
    })
    const wrapper = mountBillingCenter()
    const panel = (label: string) => wrapper.findAll('.orders-panel').find(node => node.get('h2').text() === label)!
    const click = async (panelName: string, buttonName: string) => {
      await panel(panelName).findAll('button').find(item => item.text() === buttonName)!.trigger('click')
      await flushPromises()
    }
    try {
      await flushPromises()
      await click('甲公司 企业订单', '加载更早订单')
      await applyBillingOptions(wrapper, { enterpriseId: 20 })
      finishOld({ items: [order('甲公司迟到旧单')], next_before_id: null })
      await flushPromises()
      expect(panel('乙公司 企业订单').text()).toContain('乙公司新单')
      expect(wrapper.text()).not.toContain('甲公司迟到旧单')

      rejectEnterprise = true
      await click('乙公司 企业订单', '加载更早订单')
      expect(panel('乙公司 企业订单').text()).not.toContain('乙公司新单')
      expect(panel('乙公司 企业订单').text()).not.toContain('加载更早订单')

      await click('我的订单', '加载更早订单')
      useUserStore().profile!.id = 2
      await flushPromises()
      finishOldPersonal({ items: [order('旧账号迟到结果')], next_before_id: null })
      await flushPromises()
      expect(panel('我的订单').text()).toContain('新账号订单')
      expect(panel('我的订单').text()).not.toMatch(/旧账号订单|旧账号迟到结果/)
    } finally { wrapper.unmount() }
  })

  it.each(['order', 'refresh'])('末页只将分页焦点移到当前面板的操作（%s）', async destination => {
    const row = (id: string, detailAccess: string) => ({
      id, order_no: 'focus-order-' + id, channel: 'wallet', product: 'reviewer_month', amount_fen: '0',
      amount_milli: '500000', status: 'paid', payment_status: 'paid', detail_access: detailAccess,
      created_at: '2026-11-18T00:00:00Z',
    })
    let finish!: (result: unknown) => void
    mock.orderHistory.mockResolvedValueOnce({ items: [row('25', 'order')], next_before_id: '25' })
      .mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
    const wrapper = mountBillingCenter(document.body)
    try {
      await flushPromises()
      const panel = wrapper.get('.orders-panel')
      const load = panel.get<HTMLButtonElement>('.orders-more')
      load.element.focus()
      await load.trigger('click')
      expect(document.activeElement).toBe(load.element)
      finish({
        items: [row('24', 'unavailable'), row('23', destination === 'order' ? 'personal_receipt' : 'unavailable')],
        next_before_id: null,
      })
      await flushPromises()
      const next = destination === 'order' ? panel.get('tbody tr:last-child button') : panel.get('.section-head button')
      expect(document.activeElement).toBe(next.element)
      expect(panel.find('.orders-more').exists()).toBe(false)
      expect(mock.getOrder).not.toHaveBeenCalled()
    } finally { wrapper.unmount() }
  })

  it('订单详情权限失效后清空可继续操作的旧订单，保留独立已授权的订单列表', async () => {
    const order = { order_no: 'revoked-current-order', channel: 'wallet', product: 'reviewer_month',
      amount_fen: '0', amount_milli: '500000', status: 'paid', payment_status: 'paid', detail_access: 'order',
      created_at: '2026-11-18T00:00:00Z' }
    mock.orders.mockResolvedValue([order])
    mock.getOrder.mockResolvedValueOnce(order).mockRejectedValueOnce({ response: { status: 403 } })
    const wrapper = mountBillingCenter()
    try {
      await flushPromises()
      await wrapper.get('.orders-panel tbody button').trigger('click')
      await flushPromises()
      expect(wrapper.get('.order-resume').text()).toContain('已支付')
      const dialog = wrapper.get('.payment-dialog-stub')
      await dialog.findAll('button').find(button => button.text() === '刷新订单状态')!.trigger('click')
      await flushPromises()
      expect(wrapper.find('.order-resume').exists()).toBe(false)
      expect(dialog.get('[role="alert"]').text()).toBe('订单详情加载失败。')
      expect(dialog.find('form').exists()).toBe(false)
      expect(wrapper.get('.orders-panel tbody').text()).toContain('revoked-current-order')
    } finally { wrapper.unmount() }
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
