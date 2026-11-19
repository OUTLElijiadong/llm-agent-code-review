import { expect, test, type Page } from '@playwright/test'
import type { BillingOrder } from '../src/api/billing'

async function mockApi(page: Page, salesEnabled = false, role: 'admin' | 'super_admin' | 'user' | 'reviewer' = 'admin') {
  await page.addInitScript(() => localStorage.setItem('review_token', 'admin-billing-layout-fixture'))
  await page.route('**/api/**', async route => {
    const path = new URL(route.request().url()).pathname
    if (!path.startsWith('/api/')) return route.continue()
    let data: unknown = []
    if (path === '/api/auth/me') data = { id: 7, username: role === 'super_admin' ? 'admin' : '布局测试', role, status: 1 }
    else if (path.endsWith('/roles')) data = [{ id: 2, code: role }]
    else if (path.endsWith('/data-scope')) data = { scope: 'all' }
    else if (path === '/api/billing/pricing') data = {
      currency: 'CNY', pricing_version: 'fixture', credit_pack: { credits: 1000, price_fen: 400 },
      reviewer_month: { credits: 5000, price_fen: 4900 }, enterprise_seat_month: { credits: 5000, price_fen: 6900 },
      channels: { alipay: salesEnabled, wechat: salesEnabled }, sales_enabled: salesEnabled,
    }
    else if (path === '/api/billing/wallet') data = { available_milli: 1000000 }
    else if (path === '/api/billing/entitlement') data = { reviewer: false, enforcement_enabled: true }
    else if (path === '/api/billing/order-history') data = { items: [], next_before_id: null }
    await route.fulfill({ json: { code: 0, message: 'ok', data } })
  })
}

test('管理员连续切换平台、充值和支持页面时小菱入口始终可见可打开', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await mockApi(page)
  await page.goto('/admin/platform?section=report-templates')
  expect(new URL(page.url()).searchParams.get('section')).toBe('report-templates')

  async function checkAssistant() {
    await expect(page.locator('.admin-layout')).toBeVisible()
    const trigger = page.locator('#admin-copilot-trigger-slot').getByRole('button', { name: '打开小菱 · 管理助手' })
    await expect(trigger).toBeVisible()
    await trigger.click()
    await expect(page.getByRole('dialog', { name: '管理副驾驶对话' })).toBeVisible()
    await page.getByRole('button', { name: '收起管理副驾驶' }).click()
    await expect(trigger).toBeVisible()
  }

  async function navigate(group: string, path: string) {
    const section = page.getByRole('button', { name: group, exact: true })
    if (await section.getAttribute('aria-expanded') === 'false') await section.click()
    await page.locator(`[data-route="${path}"]`).click()
    await expect.poll(() => new URL(page.url()).pathname).toBe(path)
  }

  await checkAssistant()
  await navigate('计费与对账', '/billing')
  await checkAssistant()
  await expect(page.getByRole('button', { name: '选择支付方式' })).toBeDisabled()
  await navigate('社区与支持', '/support')
  await checkAssistant()
  await navigate('平台治理', '/admin/platform')
  await checkAssistant()
})

for (const path of ['/billing/?enterprise_id=7', '/support/?section=feedback']) {
  test(`管理员带尾斜杠访问 ${path} 时保留页头小菱入口和参数`, async ({ page }) => {
    await mockApi(page)
    await page.goto(path)
    await expect(page.locator('.admin-layout')).toBeVisible()
    await expect(page.locator('#admin-copilot-trigger-slot .copilot-trigger')).toBeVisible()
    expect(new URL(page.url()).search).toBe(new URL(path, 'http://localhost').search)
  })
}

for (const role of ['user', 'reviewer'] as const) {
  test(`${role} 带尾斜杠访问充值页仍使用普通外壳`, async ({ page }) => {
    await mockApi(page, false, role)
    await page.goto('/billing/?enterprise_id=7')
    await expect(page.locator('.app-layout')).toBeVisible()
    await expect(page.locator('.admin-layout')).toHaveCount(0)
    expect(new URL(page.url()).searchParams.get('enterprise_id')).toBe('7')
  })
}

for (const width of [1440, 390]) {
  test(`${width}px 管理员充值页的真实样式显示小菱入口`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 })
    await mockApi(page)
    await page.goto('/billing?enterprise_id=7')
    await expect(page.locator('.admin-layout')).toBeVisible()
    const slot = page.locator('#admin-copilot-trigger-slot')
    await expect(slot).toBeVisible()
    const trigger = slot.getByRole('button', { name: '打开小菱 · 管理助手' })
    await expect(trigger).toBeVisible()
    await trigger.click()
    await expect(page.getByRole('dialog', { name: '管理副驾驶对话' })).toBeVisible()
    await expect(page.getByRole('button', { name: '选择支付方式' })).toBeDisabled()
    expect(new URL(page.url()).searchParams.get('enterprise_id')).toBe('7')
  })
}

for (const width of [1440, 390]) {
  test(`${width}px 付款浮层完成渠道选择、续付和查单`, async ({ page }) => {
    const height = 800
    await page.setViewportSize({ width, height })
    await mockApi(page, true)
    let order: BillingOrder | undefined
    const actions: string[] = []
    const orderNo = 'pr_layout_fixture'
    await page.route(url => url.pathname === '/api/billing/order-history', route => route.fulfill({
      json: { code: 0, message: 'ok', data: {
        items: order ? [{ ...order, id: '45', amount_fen: String(order.amount_fen), amount_milli: null }] : [],
        next_before_id: null,
      } },
    }))
    await page.route('**/api/billing/orders**', async route => {
      const request = route.request()
      const path = new URL(request.url()).pathname
      if (path === '/api/billing/orders' && request.method() === 'POST') {
        actions.push('create')
        expect(request.postDataJSON()).toMatchObject({
          channel: 'wechat', expected_pricing_version: 'fixture', expected_amount_fen: 400,
        })
        order = {
          order_no: orderNo, product: 'personal_credits', amount_fen: 400, quantity: 1,
          channel: 'wechat', status: 'created', payment_status: 'ready',
          payment_code_url: 'weixin://pay/fixture',
          created_at: '2026-01-01T00:00:00Z',
        }
      } else if (path.endsWith('/refresh') && order) {
        actions.push('refresh')
        order = { ...order, status: 'paid', payment_status: 'paid', payment_code_url: null }
      } else if (path.endsWith('/cancel')) {
        actions.push('cancel')
      } else if (path.endsWith(orderNo)) {
        actions.push('resume')
      }
      const data = path.endsWith('/refunds') ? null : path === '/api/billing/orders' && request.method() === 'GET'
        ? (order ? [order] : []) : order && path.endsWith(orderNo)
          ? { ...order, amount_fen: String(order.amount_fen), amount_milli: null } : order
      await route.fulfill({ json: { code: 0, message: 'ok', data } })
    })

    await page.goto('/billing/')
    await page.getByRole('button', { name: '选择支付方式' }).click()
    const payment = page.getByRole('dialog', { name: '选择支付方式' })
    await expect(payment).toBeVisible()
    await expect(payment.getByLabel('支付宝')).toBeVisible()
    await payment.getByLabel('微信支付').check()
    await expect(payment.getByLabel('微信支付')).toBeChecked()
    await expect.poll(async () => {
      const box = await page.locator('.billing-payment-dialog').boundingBox()
      if (!box) return Infinity
      return width < 680
        ? Math.max(Math.abs(box.x), Math.abs(box.width - width), Math.abs(box.y + box.height - height))
        : Math.max(Math.abs(box.x + box.width / 2 - width / 2), Math.abs(box.y + box.height / 2 - height / 2))
    }).toBeLessThan(3)

    await payment.getByRole('button', { name: '确认并创建订单' }).click()
    const detail = page.getByRole('dialog', { name: '订单详情' })
    await expect(detail.getByRole('img', { name: /支付二维码/ })).toBeVisible()
    await expect(detail.getByText(orderNo, { exact: true })).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(detail).toBeHidden()
    expect(actions).toEqual(['create'])

    await page.getByRole('button', { name: '继续支付' }).click()
    await expect(detail.getByRole('button', { name: '查询支付状态' })).toBeEnabled()
    await detail.getByRole('button', { name: '查询支付状态' }).click()
    await expect(detail.getByText('已支付', { exact: true })).toBeVisible()
    await expect(detail.getByRole('img', { name: /支付二维码/ })).toHaveCount(0)
    expect(actions).toEqual(['create', 'resume', 'refresh'])
  })
}

for (const width of [1440, 390]) {
  test(width + 'px 计费总览失联保留快照并可原位重试', async ({ page }) => {
    await page.setViewportSize({ width, height: 800 })
    await page.clock.install()
    await mockApi(page, false, 'super_admin')
    let reads = 0
    await page.route('**/api/billing/admin/overview?*', async route => {
      reads++
      if (reads === 2) {
        await route.abort('internetdisconnected')
        return
      }
      await route.fulfill({ json: { code: 0, message: 'ok', data: {
        as_of: reads === 1 ? '2026-11-19T00:00:00Z' : '2026-11-19T00:01:00Z',
        days: 30,
        payments: { net_fen: reads === 1 ? 2_000 : 2_100 },
        wallet: { personal_available_milli: 126_750, enterprise_available_milli: 0 },
        cost: { platform_cny_micros: 30_000, documented_difference_cny_micros: 19_970_000 },
        pricing: null,
      } } })
    })
    await page.goto('/admin/overview')
    const panel = page.getByRole('region', { name: '计费总览' })
    const net = panel.locator('[data-metric="net"]')
    const disclosure = panel.locator('summary')
    const details = panel.locator('details')
    const metricTop = () => net.evaluate(element => element.getBoundingClientRect().top
      - (element.closest('.wallet-overview')?.getBoundingClientRect().top ?? 0))
    await expect(net).toContainText('20.00')
    await disclosure.click()
    await expect(details).not.toHaveAttribute('open')
    const before = await metricTop()

    await page.clock.fastForward(61_000)
    await expect(panel.getByRole('status')).toContainText('保留上次数据')
    await expect(disclosure).toBeFocused()
    await expect(net).toContainText('20.00')
    expect(await metricTop()).toBeCloseTo(before, 0)
    await panel.getByRole('button', { name: '重试', exact: true }).click()

    await expect(net).toContainText('21.00')
    await expect(panel.getByRole('status')).toBeEmpty()
    await expect(details).not.toHaveAttribute('open')
    expect(await metricTop()).toBeCloseTo(before, 0)
  })
}

test('390px 支付链接复制失败后可手工选中，迟到回执不会影响另一订单', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 800 })
  await mockApi(page, true)
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: {
      writeText: (text: string) => new Promise<void>((resolve, reject) => {
        document.documentElement.dataset.fixtureClipboard = text
        window.addEventListener('fixture:clipboard', event => {
          if ((event as CustomEvent<boolean>).detail) resolve()
          else reject(new DOMException('Fixture clipboard denied', 'NotAllowedError'))
        }, { once: true })
      }),
    } })
  })
  const orders = ['pr_copy_first', 'pr_copy_next'].map((orderNo, index) => ({
    id: String(index + 11), order_no: orderNo, product: 'personal_credits',
    channel: 'alipay', status: 'created', payment_status: 'ready',
    amount_fen: '400', amount_milli: null, quantity: 1, created_at: '2026-11-19T00:00:00Z',
    payment_code_url: 'https://qr.alipay.com/prism-fixture-' + (index + 1),
  }))
  const billingWrites: string[] = []
  page.on('request', request => {
    const { pathname } = new URL(request.url())
    if (pathname.startsWith('/api/billing/') && request.method() !== 'GET') {
      billingWrites.push(request.method() + ' ' + pathname)
    }
  })
  await page.route(url => url.pathname === '/api/billing/order-history', route => route.fulfill({
    json: { code: 0, message: 'ok', data: { items: orders, next_before_id: null } },
  }))
  await page.route(url => url.pathname.startsWith('/api/billing/orders'), async route => {
    const { pathname } = new URL(route.request().url())
    const order = orders.find(row => pathname.endsWith('/' + row.order_no))
    await route.fulfill({ json: { code: 0, message: 'ok', data: order ?? [] } })
  })
  const clipboard = (ok: boolean) => page.evaluate(value => {
    delete document.documentElement.dataset.fixtureClipboard
    window.dispatchEvent(new CustomEvent('fixture:clipboard', { detail: value }))
  }, ok)

  await page.goto('/billing')
  const openOrder = (orderNo: string) => page.locator('.orders-panel tbody tr')
    .filter({ hasText: orderNo }).getByRole('button', { name: '查看', exact: true }).click()
  await openOrder(orders[0].order_no)
  const modal = page.getByRole('dialog', { name: '订单详情' })
  const copy = modal.getByRole('button', { name: '复制链接' })
  const fallback = modal.getByRole('textbox', { name: '手动复制支付链接' })
  const refresh = modal.getByRole('button', { name: '查询支付状态' })
  const copiedText = page.locator('html')
  await expect(modal.getByRole('img', { name: /支付二维码/ })).toBeVisible()
  await copy.press('Enter')
  await expect(copiedText).toHaveAttribute('data-fixture-clipboard', orders[0].payment_code_url)
  await clipboard(false)
  await expect(fallback).toBeFocused()
  await expect(fallback).toHaveValue(orders[0].payment_code_url)
  expect(await modal.evaluate(element => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(1)
  expect(await fallback.evaluate((field: HTMLInputElement) =>
    [field.readOnly, field.selectionStart, field.selectionEnd])).toEqual([true, 0, orders[0].payment_code_url.length])
  await expect(modal.getByRole('img', { name: /支付二维码/ })).toBeVisible()

  await copy.press('Enter')
  await expect(copiedText).toHaveAttribute('data-fixture-clipboard', orders[0].payment_code_url)
  await refresh.focus()
  await clipboard(false)
  await expect(fallback).toBeVisible()
  await expect(refresh).toBeFocused()

  await copy.press('Enter')
  await expect(copiedText).toHaveAttribute('data-fixture-clipboard', orders[0].payment_code_url)
  await page.keyboard.press('Escape')
  await expect(modal).toBeHidden()
  await openOrder(orders[1].order_no)
  await expect(modal.getByText(orders[1].order_no, { exact: true })).toBeVisible()
  await clipboard(false)
  await expect(fallback).toHaveCount(0)
  await expect(modal.getByRole('alert')).toHaveCount(0)

  await copy.press('Enter')
  await expect(copiedText).toHaveAttribute('data-fixture-clipboard', orders[1].payment_code_url)
  await clipboard(true)
  await expect(modal.locator('.billing-dialog-status')).toHaveText('支付链接已复制。')
  await expect(fallback).toHaveCount(0)
  await copy.press('Enter')
  await expect(copiedText).toHaveAttribute('data-fixture-clipboard', orders[1].payment_code_url)
  await page.keyboard.press('Escape')
  await expect(modal).toBeHidden()
  await openOrder(orders[0].order_no)
  await expect(modal.getByText(orders[0].order_no, { exact: true })).toBeVisible()
  await clipboard(true)
  await expect(modal.locator('.billing-dialog-status')).toHaveText('订单状态 等待支付')
  await expect(fallback).toHaveCount(0)
  expect(billingWrites).toEqual([])
})

test('390px 企业续费查单后回到原输入和焦点', async ({ page }) => {
  const enterpriseId = 19
  const orderNo = 'enterprise-auto-renewal-fixture'
  await page.setViewportSize({ width: 390, height: 800 })
  await mockApi(page, false, 'reviewer')
  await page.route('**/api/enterprises/mine', route => route.fulfill({
    json: { code: 0, message: 'ok', data: [{ id: enterpriseId, name: '云杉研发', role: 'admin', status: 'active', seat_limit: 3 }] },
  }))
  let finishInitialRead!: () => void
  const initialRead = new Promise<void>(resolve => { finishInitialRead = resolve })
  let reads = 0
  await page.route('**/api/billing/wallet/subscriptions/auto-renewal?*', async route => {
    expect(route.request().method()).toBe('GET')
    expect(new URL(route.request().url()).searchParams.get('enterprise_id')).toBe(String(enterpriseId))
    if (++reads === 1) {
      await initialRead
      await new Promise(resolve => setTimeout(resolve, 650))
    }
    await route.fulfill({ json: { code: 0, message: 'ok', data: {
      enabled: true, quantity: 3, max_amount_milli: 60_000_000, authorized_at: '2026-11-18T00:00:00Z',
      last_attempt: { status: 'paid', at: '2026-11-19T00:00:00Z', order_no: orderNo, order_status: 'paid' },
    } } })
  })
  await page.route(url => url.pathname === '/api/billing/orders/' + orderNo, route => route.fulfill({
    json: { code: 0, message: 'ok', data: {
      order_no: orderNo, product: 'enterprise_renew', quantity: 3, enterprise_id: enterpriseId,
      channel: 'wallet', status: 'paid', payment_status: 'paid', amount_milli: '51750000',
      amount_fen: '0', created_at: '2026-11-19T00:00:00Z',
    } },
  }))
  const saves: unknown[] = []
  await page.route(url => url.pathname === '/api/billing/wallet/subscriptions/auto-renewal' && !url.search, async route => {
    expect(route.request().method()).toBe('PUT')
    saves.push(route.request().postDataJSON())
    await route.fulfill({ json: { code: 0, message: 'ok', data: {
      enabled: true, quantity: 3, max_amount_milli: 75_000_000, authorized_at: '2026-11-20T00:00:00Z',
    } } })
  })
  await page.goto('/billing?scope=enterprise&enterprise_id=' + enterpriseId)
  const openRenewal = page.getByRole('button', { name: '自动续费设置' })
  await openRenewal.press('Enter')
  const modal = page.getByRole('dialog', { name: '自动续费', exact: true })
  const headerClose = modal.locator('.el-dialog__headerbtn')
  try {
    await expect(modal.getByRole('button', { name: '返回', exact: true })).toBeFocused()
    await page.keyboard.press('Shift+Tab')
    await expect(headerClose).toBeFocused()
  } finally {
    finishInitialRead()
  }
  const seats = modal.getByRole('spinbutton', { name: '每期续费席位' })
  const limit = modal.getByRole('textbox', { name: '每期扣款上限（积分）' })
  await expect(modal).not.toHaveAttribute('aria-describedby')
  const status = modal.locator('.billing-dialog-status')
  const lastRenewal = modal.getByRole('heading', { name: '上次自动续费 · 已扣款' })
  await expect(lastRenewal).toHaveText('上次自动续费 · 已扣款')
  await expect(status).toHaveText('续费设置已读取。')
  await expect(status).not.toContainText('已扣款')
  await expect(headerClose).toBeFocused()
  await expect(seats).toHaveValue('3')
  await seats.fill('4')
  await limit.fill('72000.5')
  await modal.getByRole('button', { name: '查看订单' }).press('Enter')

  const order = page.getByRole('dialog', { name: '订单详情' })
  const back = order.getByRole('button', { name: '返回续费设置' })
  await expect(back).toBeFocused()
  await expect(order.getByText(orderNo, { exact: true })).toBeVisible()
  await back.press('Enter')

  await expect(modal.getByRole('region', { name: '自动续费设置' })).toBeFocused()
  await expect(seats).toHaveValue('4')
  await expect(limit).toHaveValue('72000.5')
  await modal.getByRole('button', { name: '查看订单' }).press('Enter')
  await expect(back).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(modal.getByRole('region', { name: '自动续费设置' })).toBeFocused()
  await expect(seats).toHaveValue('4')
  await expect(limit).toHaveValue('72000.5')
  await expect(lastRenewal).toHaveText('上次自动续费 · 已扣款')
  await expect(status).toBeEmpty()
  expect(reads).toBe(3)
  await page.keyboard.press('Escape')
  await expect(modal).toBeHidden()
  await expect(openRenewal).toBeFocused()

  await openRenewal.press('Enter')
  await limit.fill('75000')
  await modal.getByRole('button', { name: '确认授权' }).press('Enter')
  await expect(status).toHaveText('已授权自动续费。')
  await expect(modal.getByRole('button', { name: '关闭', exact: true })).toBeFocused({ timeout: 3000 })
  expect(saves).toEqual([{ enterprise_id: enterpriseId, enabled: true, quantity: 3, max_amount_milli: 75_000_000 }])
  await page.keyboard.press('Escape')
  await expect(openRenewal).toBeFocused()
})

test('退款审核队列在窄宽屏明确区分读取失败、待办与积分到账', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 800 })
  await mockApi(page)
  const refund = {
    refund_no: 'fixture-wallet-refund', order_no: 'fixture-wallet-order',
    product: 'reviewer_month', channel: 'wallet', status: 'manual_review',
    amount_fen: 0, amount_milli: 1_250_500, reason: '隔离验证',
  }
  let reads = 0
  const actions: unknown[] = []
  await page.route(/\/api\/billing\/refund-reviews(?:\?|$)/, async route => {
    reads++
    if (reads !== 2) {
      await route.fulfill({ status: 503, json: { code: 50300, message: '暂不可用', data: null } })
      return
    }
    await route.fulfill({ json: { code: 0, message: 'ok', data: { items: [refund] } } })
  })
  await page.route('**/api/billing/admin/refunds/fixture-wallet-refund/decision', async route => {
    expect(route.request().method()).toBe('POST')
    actions.push(route.request().postDataJSON())
    await route.fulfill({ json: { code: 0, message: 'ok', data: { ...refund, status: 'succeeded' } } })
  })

  await page.goto('/admin/billing-refund-reviews')
  await expect(page.getByRole('heading', { name: '退款待审核', exact: true })).toHaveCount(1)
  const queue = page.locator('.review-queue')
  await expect(queue.getByRole('alert')).toHaveText('待审核列表加载失败，请重试。')
  await expect(queue.getByText('暂无待审核退款。')).toHaveCount(0)
  await queue.getByRole('button', { name: '刷新' }).click()
  const row = queue.getByRole('button', { name: /审查员会员.*1,250.5 积分/ })
  await row.click()
  const detail = page.getByRole('dialog', { name: '退款详情' })
  await expect(detail).toBeVisible()
  await expect.poll(() => detail.evaluate(element => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(1)
  await page.setViewportSize({ width: 1440, height: 900 })
  await detail.getByLabel('审核说明').fill('核对原钱包')
  await detail.getByRole('button', { name: '批准并退回积分' }).click()
  const confirmation = page.getByRole('dialog', { name: '积分退款审核' })
  await expect(confirmation.getByText(/1,250.5 积分/)).toBeVisible()
  await confirmation.getByRole('button', { name: '确认退回' }).click()
  await expect(queue.getByText('退款已批准，积分已退回原钱包。')).toBeVisible()
  await expect(queue.getByRole('alert')).toHaveText('待审核列表加载失败，请重试。')
  await expect(row).toHaveCount(0)
  expect(actions).toHaveLength(1)
})

test('切换空间时个人工作台和企业首页始终与导航一致', async ({ page }) => {
  await mockApi(page, false, 'reviewer')
  await page.goto('/enterprise')
  const navigation = page.getByRole('navigation', { name: '主导航', exact: true })
  const switcher = page.getByRole('button', { name: /切换到个人空间.*当前为企业空间/ })
  await expect(switcher).toBeVisible()
  await expect(navigation.locator('[data-route="/dashboard"]')).toHaveCount(0)
  await expect(page.locator('.header-nav-item[data-route="/dashboard"]')).toHaveCount(0)

  await page.goto('/dashboard')
  await expect(page).toHaveURL(/\/enterprise$/)
  await switcher.click()
  await expect(page).toHaveURL(/\/dashboard$/)
  await expect(navigation.locator('[data-route="/dashboard"]')).toBeVisible()
  await expect(page.getByRole('button', { name: /切换到企业空间.*当前为个人空间/ })).toBeVisible()
})

test('两位费率复核人在同一工作台申请和决定取消', async ({ page, browser, baseURL }) => {
  const futureRate = { id: 8, effective_at: '2099-03-02T00:00:00Z', version_key: 'c'.repeat(64) }
  const cancellation = {
    id: 13, catalog_id: 8, status: 'pending',
    proposed_by: 7, proposal_note: '核验价格来源', proposed_at: '2026-11-19T00:00:00Z',
    catalog: {
      ...futureRate, change_note: '隔离验证', source_sha256: 'b'.repeat(64),
      credit_pack_price_fen: 400, credit_pack_credits: 1000, fx_cny_per_usd: 7, items: [],
    },
  }
  let state: 'available' | 'pending' | 'approved' = 'available'
  const writes: string[] = []

  async function setup(reviewer: Page, id: number) {
    await mockApi(reviewer)
    await reviewer.route('**/api/auth/me', route => route.fulfill({
      json: { code: 0, message: 'ok', data: { id, username: '费率复核人', role: 'admin', status: 1 } },
    }))
    await reviewer.route('**/api/billing/rate-reviews', route => route.fulfill({
      json: { code: 0, message: 'ok', data: { items: [], future_items: state === 'available' ? [futureRate] : [] } },
    }))
    await reviewer.route('**/api/billing/rate-cancel-requests', route => route.fulfill({
      json: { code: 0, message: 'ok', data: { items: state === 'pending' ? [cancellation] : [] } },
    }))
    await reviewer.route('**/api/billing/rate-catalogs/8/cancel-requests', async route => {
      expect(id).toBe(7)
      expect(state).toBe('available')
      expect(route.request().method()).toBe('POST')
      expect(route.request().postDataJSON()).toEqual({ note: cancellation.proposal_note })
      writes.push('propose')
      state = 'pending'
      await route.fulfill({ json: { code: 0, message: 'ok', data: cancellation } })
    })
    await reviewer.route('**/api/billing/rate-cancel-requests/13/decision', async route => {
      expect(id).toBe(8)
      expect(state).toBe('pending')
      expect(route.request().method()).toBe('POST')
      expect(route.request().postDataJSON()).toEqual({ decision: 'approve', note: '核对通过' })
      writes.push('decide')
      state = 'approved'
      await route.fulfill({ json: { code: 0, message: 'ok', data: { ...cancellation, status: 'approved' } } })
    })
    await reviewer.goto('/admin/billing-rate-reviews')
  }

  await setup(page, 7)
  await page.getByRole('button', { name: /费率 #8.*计划生效/ }).click()
  const request = page.getByRole('button', { name: '申请取消', exact: true })
  await expect(request).toBeDisabled()
  await page.getByLabel('取消原因', { exact: true }).fill(cancellation.proposal_note)
  await request.click()
  const application = page.getByRole('button', { name: /申请 #13.*费率 #8/ })
  await expect(page.getByText('申请 #13 已提交，等待另一位费率复核人决定。')).toBeVisible()
  await application.click()
  await expect(page.getByText('不能复核自己的取消申请。')).toBeVisible()
  await expect(page.getByRole('button', { name: '批准取消', exact: true })).toHaveCount(0)

  const second = await browser.newPage({ baseURL })
  try {
    await setup(second, 8)
    const pending = second.getByRole('button', { name: /申请 #13.*费率 #8/ })
    await pending.click()
    await second.getByLabel('复核说明', { exact: true }).fill('核对通过')
    await second.getByRole('button', { name: '批准取消', exact: true }).click()
    await expect(second.getByText('取消申请已批准。')).toBeVisible()
    await expect(pending).toHaveCount(0)
    expect(writes).toEqual(['propose', 'decide'])
  } finally { await second.close() }
})
