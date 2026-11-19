import { expect, test } from '@playwright/test'

test('在钱包弹窗重新查询退款前不显示申请表', async ({ page }) => {
  const orderNo = 'fixture-wallet-refund-recovery'
  const order = {
    order_no: orderNo, product: 'reviewer_month', channel: 'wallet', status: 'paid',
    payment_status: 'paid', quantity: 1, amount_fen: 0, amount_milli: 12_250_000,
    created_at: '2026-11-19T00:00:00Z',
  }
  const attempts: string[] = []
  let releaseRefund!: () => void
  const waitForRefund = new Promise<void>(resolve => { releaseRefund = resolve })
  await page.addInitScript(() => localStorage.setItem('review_token', 'refund-read-fixture'))
  await page.route('**/api/**', async route => {
    const request = route.request()
    const { pathname } = new URL(request.url())
    if (!pathname.startsWith('/api/')) return route.continue()
    let data: unknown = []
    if (pathname === '/api/auth/me') data = { id: 7, username: '钱包付款人', role: 'user', status: 1 }
    else if (pathname.endsWith('/roles')) data = [{ id: 2, code: 'user' }]
    else if (pathname.endsWith('/data-scope')) data = { scope: 'all' }
    else if (pathname === '/api/billing/pricing') {
      data = {
        currency: 'CNY', pricing_version: 'fixture', credit_pack: { credits: 1000, price_fen: 400 },
        reviewer_month: { credits: 5000, price_fen: 4900 }, enterprise_seat_month: { credits: 5000, price_fen: 6900 },
        channels: { alipay: false, wechat: false }, sales_enabled: false,
      }
    } else if (pathname === '/api/billing/wallet') data = { available_milli: 100_000 }
    else if (pathname === '/api/billing/entitlement') data = { reviewer: true, enforcement_enabled: true }
    else if (pathname === '/api/billing/order-history') data = {
      items: [{ ...order, id: '45', amount_fen: '0', amount_milli: '12250000' }], next_before_id: null,
    }
    else if (pathname === `/api/billing/orders/${orderNo}`) data = { ...order, amount_fen: '0', amount_milli: '12250000' }
    else if (pathname.startsWith('/api/billing/orders/')) {
      attempts.push(`${request.method()} ${pathname}`)
      if (request.method() === 'GET') {
        expect(new URL(request.url()).searchParams.get('amount_format')).toBe('decimal_string')
      }
      expect(request.headers().authorization).toBe('Bearer refund-read-fixture')
      if (request.method() === 'POST') await waitForRefund
      if (attempts.length === 1) {
        await route.fulfill({ status: 202, json: { code: 0, message: 'accepted', data: null } })
        return
      }
      if (attempts.length === 2) {
        await route.fulfill({ status: 503, json: { code: 50300, message: '退款查询暂不可用', data: null } })
        return
      }
      data = attempts.length < 5 ? null : {
        refund_no: 'fixture-refund', status: 'manual_review', reason: '申请等待审核',
      }
    }
    await route.fulfill({ json: { code: 0, message: 'ok', data } })
  })

  await page.goto('/billing')
  const optionsButton = page.getByRole('button', { name: /更改购买选项/ })
  const optionsDialog = page.getByRole('dialog', { name: '购买选项', exact: true })
  await optionsButton.focus()
  await page.keyboard.press('Enter')
  const scopes = optionsDialog.getByRole('radiogroup', { name: '购买范围' })
  const personal = scopes.getByRole('radio', { name: '个人账户', exact: true })
  const enterprise = scopes.getByRole('radio', { name: '企业账户', exact: true })
  await personal.focus()
  await page.keyboard.press('ArrowRight')
  await expect(enterprise).toBeFocused()
  await expect(enterprise).toBeChecked()
  await expect(optionsDialog.getByLabel('公司名称')).toBeVisible()
  await page.keyboard.press('ArrowLeft')
  await expect(personal).toBeFocused()
  await expect(personal).toBeChecked()
  await expect(optionsDialog.getByLabel('购买内容')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(optionsDialog).toBeHidden()
  await expect(optionsButton).toBeFocused()
  await page.getByRole('row').filter({ hasText: orderNo }).getByRole('button', { name: '查看' }).click()
  const dialog = page.getByRole('dialog', { name: '订单详情' })
  await expect(dialog).not.toHaveAttribute('aria-describedby')
  await expect(dialog.getByRole('alert')).toHaveText('退款状态暂不可用。')
  await expect(dialog.getByRole('button', { name: '提交退款申请' })).toHaveCount(0)
  const retry = dialog.getByRole('button', { name: '重新查询退款状态' })
  await retry.click()
  await expect(dialog.getByRole('alert')).toHaveText('退款状态暂不可用。')
  await retry.click()
  const reason = dialog.getByLabel('申请退款原因')
  await reason.fill('回执验证')
  const submit = dialog.getByRole('button', { name: '提交退款申请' })
  await submit.focus()
  await page.keyboard.press('Enter')
  try {
    const status = dialog.getByRole('status')
    await expect(status).toHaveText('正在提交退款申请…')
    expect(await status.ariaSnapshot()).toContain('正在提交退款申请…')
    await expect(reason).toHaveValue('回执验证')
    const submitting = dialog.getByRole('button', { name: '正在提交退款申请…' })
    await expect(submitting).toBeFocused()
    await expect(submitting).toBeDisabled()
  } finally {
    releaseRefund()
  }
  await expect(dialog.getByRole('alert')).toHaveText('退款申请未确认，请重新查询退款状态。')
  await expect(retry).toBeFocused()
  await expect(dialog.getByRole('button', { name: '提交退款申请' })).toHaveCount(0)
  await retry.click()
  await expect(dialog.getByText('申请等待审核')).toBeVisible()
  await expect(dialog.getByRole('button', { name: '提交退款申请' })).toHaveCount(0)
  expect(attempts).toEqual(['GET', 'GET', 'GET', 'POST', 'GET'].map(
    method => `${method} /api/billing/orders/${orderNo}/refunds`,
  ))
})
