import { expect, test } from '@playwright/test'

for (const status of ['paid', 'refunded'] as const) {
  test(`原付款人能查看${status === 'refunded' ? '已退款' : '已支付'}的个人钱包首购收据`, async ({ page }) => {
    const orderNo = 'fixture-paid-personal-wallet'
    const unavailableNo = 'fixture-enterprise-wallet-renewal'
    const personalReceipt = {
      order_no: orderNo, product: 'enterprise_create', channel: 'wallet', status, payment_status: status,
      detail_access: 'personal_receipt', quantity: 1, amount_fen: 0, amount_milli: 17_250_000,
      created_at: '2026-11-19T00:00:00Z', paid_at: '2026-11-19T00:00:08Z',
      starts_at: '2026-11-19T00:00:08Z', ends_at: '2026-12-19T00:00:08Z',
      ...(status === 'refunded' ? {
        refund_no: 'fixture-refund-reference', refunded_milli: 17_250_000, refunded_at: '2026-11-19T02:00:00Z',
      } : {}),
    }
    const details: string[] = []
    const unexpected: string[] = []
    await page.addInitScript(() => localStorage.setItem('review_token', 'personal-receipt-fixture'))
    await page.route('**/api/**', async route => {
      const request = route.request()
      const { pathname } = new URL(request.url())
      if (!pathname.startsWith('/api/')) return route.continue()
      let data: unknown = []
      if (pathname === '/api/auth/me') data = { id: 7, username: '个人付款人', role: 'user', status: 1 }
      else if (pathname.endsWith('/roles')) data = [{ id: 2, code: 'user' }]
      else if (pathname.endsWith('/data-scope')) data = { scope: 'all' }
      else if (pathname === '/api/billing/pricing') {
        data = {
          currency: 'CNY', pricing_version: 'fixture', credit_pack: { credits: 1000, price_fen: 400 },
          reviewer_month: { credits: 5000, price_fen: 4900 }, enterprise_seat_month: { credits: 5000, price_fen: 6900 },
          channels: { alipay: false, wechat: false }, sales_enabled: false,
        }
      } else if (pathname === '/api/billing/wallet') data = { available_milli: 100_000 }
      else if (pathname === '/api/billing/entitlement') data = { reviewer: false, enforcement_enabled: true }
      else if (pathname === '/api/billing/orders') {
        data = [
          { ...personalReceipt, enterprise_id: 59 },
          { ...personalReceipt, order_no: unavailableNo, product: 'enterprise_renew', enterprise_id: 59, detail_access: 'unavailable' },
        ]
      } else if (pathname === `/api/billing/orders/${orderNo}` && request.method() === 'GET') {
        details.push(pathname)
        expect(request.headers().authorization).toBe('Bearer personal-receipt-fixture')
        data = personalReceipt
      } else if (pathname.startsWith('/api/billing/orders/')) {
        unexpected.push(`${request.method()} ${pathname}`)
      }
      await route.fulfill({ json: { code: 0, message: 'ok', data } })
    })

    await page.goto('/billing')
    const row = page.getByRole('row').filter({ hasText: orderNo })
    await row.getByRole('button', { name: '查看收据' }).click()
    const receipt = page.getByRole('dialog', { name: '付款收据' })
    await expect(receipt.getByText(orderNo, { exact: true })).toBeVisible()
    await expect(receipt.locator('dl > div').filter({ hasText: '积分扣款' }).locator('dd')).toHaveText('17,250 积分')
    await expect(receipt.getByText(status === 'refunded' ? '原订阅周期' : '订阅周期', { exact: true })).toBeVisible()
    if (status === 'refunded') {
      await expect(receipt.locator('dl > div').filter({ hasText: '已退积分' }).locator('dd')).toHaveText('17,250 积分')
      await expect(receipt.getByText('fixture-refund-reference', { exact: true })).toBeVisible()
      await expect(receipt.getByText('退款完成时间', { exact: true })).toBeVisible()
    }
    await expect(receipt.getByText('付款时间', { exact: true })).toBeVisible()
    await expect(receipt.getByRole('button', { name: /退款|查询支付|取消订单|进入企业/ })).toHaveCount(0)
    await expect(receipt.getByRole('link', { name: '进入企业' })).toHaveCount(0)
    await receipt.getByRole('button', { name: '关闭', exact: true }).click()
    await expect(receipt).toBeHidden()
    await expect(page.getByRole('row').filter({ hasText: unavailableNo }).getByRole('button')).toHaveCount(0)
    expect(details).toEqual([`/api/billing/orders/${orderNo}`])
    expect(unexpected).toEqual([])
  })
}
