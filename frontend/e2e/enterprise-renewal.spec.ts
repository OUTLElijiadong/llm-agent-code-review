import { expect, test } from '@playwright/test'

test('从指定企业续费后，原订单可回读席位和周期', async ({ page }) => {
  const enterpriseId = 59
  const orderNo = 'pr-enterprise-renewal-fixture'
  const currentEnds = '2026-12-19T00:00:00Z'
  const quote = {
    product: 'enterprise_renew', quantity: 3, enterprise_id: enterpriseId, enterprise_name: null,
    pricing_version: 'fixture', amount_milli: 51_750_000, available_milli: 100_000_000,
  }
  const receipt = {
    ...quote, order_no: orderNo, channel: 'wallet', status: 'paid', payment_status: 'paid',
    amount_fen: 0, created_at: '2026-11-19T00:00:00Z', starts_at: currentEnds, ends_at: '2027-01-19T00:00:00Z',
  }
  let purchases = 0
  let detailReads = 0
  await page.addInitScript(() => localStorage.setItem('review_token', 'enterprise-renewal-fixture'))
  await page.route('**/api/**', async route => {
    const request = route.request()
    const { pathname } = new URL(request.url())
    if (!pathname.startsWith('/api/')) return route.continue()
    let data: unknown = []
    if (pathname === '/api/auth/me') data = { id: 7, username: '企业负责人', role: 'user', status: 1 }
    else if (pathname.endsWith('/roles')) data = [{ id: 2, code: 'user' }]
    else if (pathname.endsWith('/data-scope')) data = { scope: 'all' }
    else if (pathname === '/api/enterprises/mine') {
      data = [
        { id: 12, name: '其他企业', role: 'owner', status: 'active', seat_limit: 8 },
        {
          id: enterpriseId, name: '续费企业', role: 'admin', status: 'active', seat_limit: 3,
          active_member_count: 2, subscription_status: 'active', subscription_ends_at: currentEnds,
          next_subscription_seats: purchases ? receipt.quantity : null,
          next_subscription_starts_at: purchases ? receipt.starts_at : null,
        },
      ]
    } else if (pathname === '/api/billing/pricing') {
      data = {
        currency: 'CNY', pricing_version: 'fixture', credit_pack: { credits: 1000, price_fen: 400 },
        reviewer_month: { credits: 5000, price_fen: 4900 }, enterprise_seat_month: { credits: 5000, price_fen: 6900 },
        channels: { alipay: false, wechat: false }, sales_enabled: false,
      }
    } else if (pathname.endsWith('/wallet')) data = { available_milli: 100_000_000 }
    else if (pathname === '/api/billing/entitlement') data = { reviewer: false, enforcement_enabled: true }
    else if (pathname === '/api/billing/wallet/subscriptions/quote') {
      expect(request.method()).toBe('POST')
      expect(request.postDataJSON()).toEqual({ product: 'enterprise_renew', enterprise_id: enterpriseId, quantity: 3 })
      data = quote
    } else if (pathname === '/api/billing/wallet/subscriptions/purchase') {
      expect(request.method()).toBe('POST')
      expect(request.postDataJSON()).toMatchObject({
        product: 'enterprise_renew', enterprise_id: enterpriseId, quantity: 3,
        expected_pricing_version: 'fixture', expected_amount_milli: 51_750_000, client_request_id: expect.any(String),
      })
      purchases++
      data = receipt
    } else if (pathname.endsWith('/refunds')) data = null
    else if (pathname === '/api/billing/order-history') data = {
      items: purchases ? [{ ...receipt, id: '45', amount_fen: '0', amount_milli: '51750000' }] : [],
      next_before_id: null,
    }
    else if (pathname === `/api/billing/orders/${orderNo}`) {
      detailReads++
      expect(new URL(request.url()).searchParams.get('amount_format')).toBe('decimal_string')
      data = { ...receipt, amount_fen: '0', amount_milli: '51750000' }
    } else if (pathname.endsWith('/conversations')) data = { items: [], assistant_available: false }
    await route.fulfill({ json: { code: 0, message: 'ok', data } })
  })

  await page.goto(`/enterprise?enterprise_id=${enterpriseId}`)
  const billing = page.getByRole('link', { name: '管理账单' })
  await expect(billing).toHaveAttribute('href', `/billing?scope=enterprise&enterprise_id=${enterpriseId}`)
  await billing.click()
  await page.getByRole('button', { name: /更改购买选项/ }).click()
  const billingOptions = page.getByRole('dialog', { name: '购买选项', exact: true })
  await expect(billingOptions.getByRole('radio', { name: '企业账户', exact: true })).toBeChecked()
  await expect(billingOptions.getByLabel('管理企业')).toHaveValue(String(enterpriseId))
  await expect(billingOptions.getByRole('spinbutton', { name: /本次续费席位/ })).toHaveValue('3')
  await billingOptions.getByRole('button', { name: '取消', exact: true }).click()
  await expect(billingOptions).toBeHidden()
  await expect(page.getByText('2 / 3', { exact: true })).toBeVisible()
  await expect(page.locator('.billing-page')).toHaveAttribute('aria-busy', 'false')
  await page.getByRole('button', { name: '选择支付方式' }).click()
  await page.getByRole('dialog', { name: '选择支付方式' })
    .getByRole('button', { name: '确认扣除积分' }).click()
  const detail = page.getByRole('dialog', { name: '订单详情' })
  await expect(detail.getByText(orderNo, { exact: true })).toBeVisible()
  await expect(detail.getByText('席位数', { exact: true })).toBeVisible()
  const period = detail.locator('dl > div').filter({ hasText: '订阅周期' }).locator('dd')
  await expect(period).toContainText('2026')
  const originalPeriod = await period.textContent()
  await detail.getByRole('button', { name: '刷新订单状态' }).click()
  await expect.poll(() => detailReads).toBe(1)
  await expect(period).toHaveText(originalPeriod ?? '')
  await detail.getByRole('button', { name: '关闭', exact: true }).click()
  await expect(page.getByText('下个已付待生效', { exact: true })).toBeVisible()
  expect(purchases).toBe(1)
})
