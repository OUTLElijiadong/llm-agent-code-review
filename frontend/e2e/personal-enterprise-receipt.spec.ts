import { expect, test } from '@playwright/test'

for (const status of ['paid', 'refunded'] as const) {
  test(`原付款人能查看${status === 'refunded' ? '已退款' : '已支付'}的个人钱包首购收据`, async ({ page }) => {
    const orderNo = 'fixture-paid-personal-wallet'
    const unavailableNo = 'fixture-enterprise-wallet-renewal'
    const personalReceipt = {
      order_no: orderNo, product: 'enterprise_create', channel: 'wallet', status, payment_status: status,
      detail_access: 'personal_receipt', quantity: 1, amount_fen: '0', amount_milli: '17250000',
      created_at: '2026-11-19T00:00:00Z', paid_at: '2026-11-19T00:00:08Z',
      starts_at: '2026-11-19T00:00:08Z', ends_at: '2026-12-19T00:00:08Z',
      ...(status === 'refunded' ? {
        refund_no: 'fixture-refund-reference', refunded_milli: '17250000', refunded_at: '2026-11-19T02:00:00Z',
      } : {}),
    }
    const details: string[] = []
    const unexpected: string[] = []
    await page.addInitScript(() => localStorage.setItem('review_token', 'personal-receipt-fixture'))
    await page.route('**/api/**', async route => {
      const request = route.request()
      const { pathname, searchParams } = new URL(request.url())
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
      else if (pathname === '/api/billing/order-history') {
        data = { items: [
          { ...personalReceipt, id: '42', enterprise_id: 59 },
          { ...personalReceipt, id: '41', order_no: unavailableNo, product: 'enterprise_renew',
            enterprise_id: 59, detail_access: 'unavailable' },
        ], next_before_id: null }
      } else if (pathname === `/api/billing/orders/${orderNo}` && request.method() === 'GET') {
        details.push(pathname)
        expect(searchParams.get('amount_format')).toBe('decimal_string')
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

test('赠送积分记录在窄屏保留金额和分页精度，关闭后隔离企业钱包', async ({ page }) => {
  test.setTimeout(45_000)
  await page.setViewportSize({ width: 390, height: 844 })
  const grantsPath = '/api/billing/wallet/grants'
  const token = 'wallet-grant-ledger-fixture'
  const created_at = '2026-11-19T00:00:08Z'
  const personal = { id: '9007199254740995', amount_milli: '9007199254740993', created_at }
  const firstCompany = { id: '9007199254740997', amount_milli: '120125', created_at }
  const olderFirstCompany = { id: '9007199254740996', amount_milli: '990375', created_at }
  const secondCompany = { id: '83', amount_milli: '590625', created_at }
  const reads: Array<{ enterprise: string | null; before: string | null }> = []
  const writes: string[] = []
  let releaseOldPage!: () => void
  let finishOldPage!: () => void
  const delayedPage = new Promise<void>(resolve => { releaseOldPage = resolve })
  const oldPageHandled = new Promise<void>(resolve => { finishOldPage = resolve })

  await page.addInitScript(value => localStorage.setItem('review_token', value), token)
  await page.route('**/api/**', async route => {
    const request = route.request()
    const { pathname, searchParams } = new URL(request.url())
    if (!pathname.startsWith('/api/')) return route.fallback()
    if (request.method() !== 'GET') {
      writes.push(request.method() + ' ' + pathname)
      return route.fulfill({ status: 405, json: { code: 40500, message: '模拟接口只读', data: null } })
    }

    let data: unknown = []
    let isDelayedPage = false
    if (pathname === '/api/auth/me') data = { id: 7, username: '钱包验收账号', role: 'user', status: 1 }
    else if (pathname.endsWith('/roles')) data = [{ id: 2, code: 'user' }]
    else if (pathname.endsWith('/data-scope')) data = { scope: 'all' }
    else if (pathname === '/api/enterprises/mine') {
      data = [
        { id: 12, name: '甲公司', role: 'owner', status: 'active', subscription_status: 'active', seat_limit: 8 },
        { id: 59, name: '乙公司', role: 'admin', status: 'active', subscription_status: 'active', seat_limit: 3 },
      ]
    } else if (pathname === '/api/billing/pricing') {
      data = {
        currency: 'CNY', pricing_version: 'fixture', credit_pack: { credits: 1000, price_fen: 400 },
        reviewer_month: { credits: 5000, price_fen: 4900 }, enterprise_seat_month: { credits: 5000, price_fen: 6900 },
        channels: { alipay: false, wechat: false }, sales_enabled: false,
      }
    } else if (pathname.endsWith('/wallet')) data = { available_milli: 100_000 }
    else if (pathname === '/api/billing/entitlement') data = { reviewer: false, enforcement_enabled: true }
    else if (pathname === '/api/billing/order-history') data = { items: [], next_before_id: null }
    else if (pathname === grantsPath) {
      expect(request.headers().authorization).toBe('Bearer ' + token)
      const enterprise = searchParams.get('enterprise_id')
      const before = searchParams.get('before_id')
      reads.push({ enterprise, before })
      const limit = searchParams.get('limit')
      if (limit !== null) expect(Number(limit)).toBeGreaterThan(0)
      if (enterprise === null) data = { items: [personal], next_before_id: null }
      else if (enterprise === '59') data = { items: [secondCompany], next_before_id: null }
      else if (enterprise === '12' && before === null) {
        data = { items: [firstCompany], next_before_id: firstCompany.id }
      } else {
        expect({ enterprise, before }).toEqual({ enterprise: '12', before: firstCompany.id })
        isDelayedPage = true
        await delayedPage
        data = { items: [olderFirstCompany], next_before_id: olderFirstCompany.id }
      }
    }
    try {
      if (!request.failure()) await route.fulfill({ json: { code: 0, message: 'ok', data } })
    } finally {
      if (isDelayedPage) finishOldPage()
    }
  })

  const personalButton = page.getByRole('button', { name: '个人到账记录', exact: true })
  const enterpriseButton = page.getByRole('button', { name: '企业到账记录', exact: true })
  const billingOptions = page.getByRole('dialog', { name: '购买选项', exact: true })
  async function selectBillingAccount(scope: '个人账户' | '企业账户', enterpriseId?: string) {
    await page.getByRole('button', { name: /更改购买选项/ }).click()
    await billingOptions.getByRole('radio', { name: scope, exact: true }).check()
    if (enterpriseId) await billingOptions.getByLabel('管理企业').selectOption(enterpriseId)
    await billingOptions.getByRole('button', { name: '应用', exact: true }).click()
    await expect(billingOptions).toBeHidden()
  }
  const dialog = page.getByRole('dialog', { name: '赠送积分记录', exact: true })
  const olderButton = dialog.getByRole('button', { name: '加载更早记录', exact: true })
  try {
    await page.goto('/billing')
    await expect(personalButton).toHaveText('到账记录')
    await personalButton.focus()
    await page.keyboard.press('Enter')
    await expect(dialog.getByText(/9,007,199,254,740\.993/)).toBeVisible()
    const box = await dialog.boundingBox()
    expect(box).not.toBeNull()
    expect(box!.x).toBeGreaterThanOrEqual(0)
    expect(box!.x + box!.width).toBeLessThanOrEqual(390)
    await page.keyboard.press('Escape')
    await expect(dialog).toBeHidden()
    await expect(personalButton).toBeFocused()

    await selectBillingAccount('企业账户', '12')
    await expect(enterpriseButton).toHaveText('到账记录')
    await enterpriseButton.click()
    await expect(dialog.getByText(/120\.125/)).toBeVisible()
    const olderRequest = page.waitForRequest(request => {
      const { pathname, searchParams } = new URL(request.url())
      return pathname === grantsPath && searchParams.get('before_id') === firstCompany.id
    })
    await olderButton.click()
    await olderRequest
    await page.keyboard.press('Escape')
    await expect(dialog).toBeHidden()
    await expect(enterpriseButton).toBeFocused()
    await selectBillingAccount('企业账户', '59')
    await enterpriseButton.click()
    await expect(dialog.getByText(/590\.625/)).toBeVisible()

    releaseOldPage()
    await oldPageHandled
    await expect(dialog.getByText(/590\.625/)).toBeVisible()
    await expect(dialog.getByText(/120\.125|990\.375|9,007,199,254,740\.993/)).toHaveCount(0)
    await expect(olderButton).toHaveCount(0)

    await page.keyboard.press('Escape')
    await expect(dialog).toBeHidden()
    await selectBillingAccount('个人账户')
    await personalButton.click()
    await expect(dialog.getByText(/9,007,199,254,740\.993/)).toBeVisible()
    await expect(dialog.getByText(/120\.125|590\.625|990\.375/)).toHaveCount(0)
    await dialog.getByRole('button', { name: '关闭', exact: true }).last().click()
    await expect(dialog).toBeHidden()
    expect(reads).toEqual([
      { enterprise: null, before: null },
      { enterprise: '12', before: null },
      { enterprise: '12', before: firstCompany.id },
      { enterprise: '59', before: null },
      { enterprise: null, before: null },
    ])
    expect(writes).toEqual([])
  } finally {
    releaseOldPage()
  }
})

test('钱包可在窄屏打开第 101 笔订单并精确显示扣款', async ({ page }) => {
  test.setTimeout(60_000)
  await page.setViewportSize({ width: 390, height: 844 })
  const token = 'wallet-order-history-fixture'
  const orders = Array.from({ length: 101 }, (_, index) => ({
    id: String(9007199254741101n - BigInt(index)),
    order_no: 'history-' + String(index + 1).padStart(3, '0'),
    detail_access: 'personal_receipt',
    product: 'enterprise_create',
    quantity: 1,
    status: 'paid',
    payment_status: 'paid',
    channel: 'wallet',
    amount_fen: '0',
    amount_milli: index === 100 ? '9007199254740993' : '17250000',
    created_at: '2026-11-19T00:00:00Z',
    paid_at: '2026-11-19T00:00:08Z',
  }))
  const cursors: Array<string | null> = []
  const fetchedReceipts: string[] = []
  const writes: string[] = []
  await page.addInitScript(value => localStorage.setItem('review_token', value), token)
  await page.route('**/api/**', async route => {
    const request = route.request()
    const { pathname, searchParams } = new URL(request.url())
    if (!pathname.startsWith('/api/')) return route.fallback()
    if (request.method() !== 'GET') {
      writes.push(request.method() + ' ' + pathname)
      return route.fulfill({ status: 405, json: { code: 40500, message: '模拟接口只读', data: null } })
    }
    let data: unknown = []
    if (pathname === '/api/auth/me') data = { id: 7, username: '钱包验收', role: 'user', status: 1 }
    else if (pathname.endsWith('/roles')) data = [{ id: 2, code: 'user' }]
    else if (pathname.endsWith('/data-scope')) data = { scope: 'all' }
    else if (pathname === '/api/billing/pricing') data = {
      currency: 'CNY', pricing_version: 'fixture', credit_pack: { credits: 1000, price_fen: 400 },
      reviewer_month: { credits: 5000, price_fen: 4900 }, enterprise_seat_month: { credits: 5000, price_fen: 6900 },
      channels: { alipay: false, wechat: false }, sales_enabled: false,
    }
    else if (pathname === '/api/billing/wallet') data = { available_milli: 100_000 }
    else if (pathname === '/api/billing/entitlement') data = { reviewer: false, enforcement_enabled: true }
    else if (pathname === '/api/billing/order-history') {
      expect(request.headers().authorization).toBe('Bearer ' + token)
      expect(searchParams.get('enterprise_id')).toBeNull()
      expect(searchParams.get('limit')).toBe('20')
      const cursor = searchParams.get('before_id')
      cursors.push(cursor)
      const offset = cursor ? orders.findIndex(order => order.id === cursor) + 1 : 0
      if (cursor) expect(offset).toBeGreaterThan(0)
      const items = orders.slice(offset, offset + 20)
      data = { items, next_before_id: offset + items.length < orders.length ? items.at(-1)?.id : null }
    } else if (pathname === '/api/billing/orders/history-101') {
      expect(request.headers().authorization).toBe('Bearer ' + token)
      expect(searchParams.get('amount_format')).toBe('decimal_string')
      fetchedReceipts.push(pathname)
      data = orders.at(-1)
    }
    await route.fulfill({ json: { code: 0, message: 'ok', data } })
  })

  await page.goto('/billing')
  await expect(page.getByRole('heading', { name: '我的订单' })).toBeVisible()
  await expect(page.getByText('history-020', { exact: true })).toBeVisible({ timeout: 7_000 })
  await expect(page.getByText('history-101', { exact: true })).toHaveCount(0)
  const more = page.getByRole('button', { name: '加载更早订单', exact: true })
  for (const end of [40, 60, 80, 100, 101]) {
    await more.press('Enter')
    await expect(page.getByText('history-' + String(end).padStart(3, '0'), { exact: true })).toBeVisible()
  }
  await expect(more).toHaveCount(0)
  await expect(page.getByText('history-001', { exact: true })).toHaveCount(1)
  const detailButton = page.getByRole('row').filter({ hasText: 'history-101' }).getByRole('button', { name: '查看收据' })
  await expect(detailButton).toBeFocused()
  await detailButton.press('Enter')
  const receipt = page.getByRole('dialog', { name: '付款收据' })
  await expect(receipt.getByText('history-101', { exact: true })).toBeVisible()
  await expect(receipt.locator('dl > div').filter({ hasText: '积分扣款' }).locator('dd')).toHaveText('9,007,199,254,740.993 积分')
  await page.keyboard.press('Escape')
  await expect(receipt).toBeHidden()
  await expect(detailButton).toBeFocused()
  expect(cursors).toEqual([null, ...[19, 39, 59, 79, 99].map(index => orders[index].id)])
  expect(fetchedReceipts).toEqual(['/api/billing/orders/history-101'])
  expect(writes).toEqual([])
})
