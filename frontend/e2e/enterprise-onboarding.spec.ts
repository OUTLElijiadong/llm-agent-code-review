import { expect, test } from '@playwright/test'

test('普通用户从企业空态用余额开通并进入回执对应企业', async ({ page }) => {
  const companyId = 59
  const companyName = '新开通的企业'
  const orderNo = 'pr-enterprise-onboarding-fixture'
  const quote = {
    product: 'enterprise_create', quantity: 5, enterprise_id: null, enterprise_name: companyName,
    pricing_version: 'fixture', amount_milli: 500_000, available_milli: 1_000_000,
  }
  const receipt = {
    ...quote, order_no: orderNo, enterprise_id: companyId, channel: 'wallet', status: 'paid',
    payment_status: 'paid', amount_fen: 0, created_at: '2026-11-19T00:00:00Z',
    starts_at: '2026-11-19T00:00:00Z', ends_at: '2026-12-19T00:00:00Z',
  }
  let purchased = false
  const businessRequests: string[] = []
  await page.addInitScript(() => localStorage.setItem('review_token', 'enterprise-onboarding-fixture'))
  await page.route('**/api/**', async route => {
    const request = route.request()
    const { pathname } = new URL(request.url())
    if (!pathname.startsWith('/api/')) return route.continue()
    let data: unknown = []
    if (pathname === '/api/auth/me') data = { id: 7, username: '企业开通验收', role: 'user', status: 1 }
    else if (pathname.endsWith('/roles')) data = [{ id: 2, code: 'user' }]
    else if (pathname.endsWith('/data-scope')) data = { scope: 'all' }
    else if (pathname === '/api/enterprises/mine') {
      data = purchased ? [
        { id: 12, name: '旧企业', role: 'member', status: 'active' },
        { id: companyId, name: companyName, role: 'owner', status: 'active', seat_limit: 5,
          active_member_count: 1, subscription_status: 'active' },
      ] : []
    } else if (pathname === '/api/billing/pricing') {
      data = {
        currency: 'CNY', pricing_version: 'fixture', credit_pack: { credits: 1000, price_fen: 400 },
        reviewer_month: { credits: 5000, price_fen: 4900 }, enterprise_seat_month: { credits: 5000, price_fen: 6900 },
        channels: { alipay: false, wechat: false }, sales_enabled: false,
      }
    } else if (pathname.endsWith('/wallet')) data = { available_milli: 1_000_000 }
    else if (pathname === '/api/billing/entitlement') data = { reviewer: false, enforcement_enabled: true }
    else if (pathname === '/api/billing/wallet/subscriptions/quote') {
      expect(request.method()).toBe('POST')
      expect(request.postDataJSON()).toEqual({ product: 'enterprise_create', quantity: 5, enterprise_name: companyName })
      data = quote
    } else if (pathname === '/api/billing/wallet/subscriptions/purchase') {
      expect(request.method()).toBe('POST')
      expect(purchased).toBe(false)
      expect(request.postDataJSON()).toMatchObject({
        product: 'enterprise_create', quantity: 5, enterprise_name: companyName,
        expected_pricing_version: 'fixture', expected_amount_milli: 500_000, client_request_id: expect.any(String),
      })
      purchased = true
      data = receipt
    } else if (pathname.endsWith('/refunds')) data = null
    else if (pathname === '/api/billing/order-history') data = {
      items: purchased ? [{ ...receipt, id: '45', amount_fen: '0', amount_milli: '500000' }] : [],
      next_before_id: null,
    }
    else if (pathname === `/api/billing/orders/${orderNo}`) data = { ...receipt, amount_fen: '0', amount_milli: '500000' }
    else if (pathname.endsWith('/conversations')) data = { items: [], assistant_available: false }
    if (/^\/api\/enterprises\/\d+\/(groups|directory|conversations)$/.test(pathname)) businessRequests.push(pathname)
    await route.fulfill({ json: { code: 0, message: 'ok', data } })
  })

  await page.goto('/enterprise')
  await expect(page.getByRole('heading', { name: '还没有加入企业' })).toBeVisible()
  await expect(page.getByLabel('邀请口令')).toBeVisible()
  await page.getByRole('link', { name: '开通企业' }).click()
  await expect(page).toHaveURL(/\/billing\?scope=enterprise$/)
  await page.getByRole('button', { name: /更改购买选项/ }).click()
  const billingOptions = page.getByRole('dialog', { name: '购买选项', exact: true })
  await expect(billingOptions.getByRole('radio', { name: '企业账户', exact: true })).toBeChecked()
  await billingOptions.getByLabel('公司名称').fill(companyName)
  await billingOptions.getByRole('spinbutton', { name: /首期席位数/ }).fill('5')
  await billingOptions.getByRole('button', { name: '应用', exact: true }).click()
  await expect(billingOptions).toBeHidden()
  await page.getByRole('button', { name: '选择支付方式' }).click()
  await page.getByRole('dialog', { name: '选择支付方式' })
    .getByRole('button', { name: '确认扣除积分' }).click()

  const detail = page.getByRole('dialog', { name: '订单详情' })
  await expect(detail.getByText(orderNo, { exact: true })).toBeVisible()
  const enter = detail.getByRole('link', { name: '进入企业' })
  await expect(enter).toHaveAttribute('href', `/enterprise?enterprise_id=${companyId}`)
  await enter.click()
  await expect(page).toHaveURL(new RegExp(`/enterprise\\?enterprise_id=${companyId}$`))
  await expect(page.getByLabel('当前企业')).toHaveValue(String(companyId))
  await expect(page.locator('#company-select option').filter({ hasText: '旧企业' })).toHaveCount(1)
  await expect(page.getByRole('button', { name: '组织管理' })).toBeVisible()
  expect(purchased).toBe(true)
  await expect.poll(() => businessRequests).toContain(`/api/enterprises/${companyId}/groups`)
  expect(businessRequests.every(path => path.startsWith(`/api/enterprises/${companyId}/`))).toBe(true)
})
