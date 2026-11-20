import { expect, test, type Page } from '@playwright/test'

const isEnterpriseChatUrl = (enterpriseId: number) => (url: URL): boolean =>
  url.pathname === "/enterprise" &&
  url.searchParams.get("enterprise_id") === String(enterpriseId) &&
  url.searchParams.get("section") === "chat"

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

test('旧企业深链接接受邀请并在刷新后保留企业管理员权限', async ({ browser }) => {
  const targetEnterpriseId = 29
  const oldEnterpriseId = 12
  const ownerId = 1
  const memberId = 2
  const invitationToken = 'e2e-enterprise-invite-29'
  let accepted = false
  let memberRole: 'member' | 'admin' = 'member'
  let issuedToken = ''
  const writeCalls: string[] = []

  const company = (id: number, name: string, role: string) => ({
    id,
    name,
    role,
    status: 'active',
    seat_limit: 5,
    active_member_count: 2,
    subscription_status: 'active'
  })
  const companiesFor = (actor: 'owner' | 'member') => actor === 'owner'
    ? [company(targetEnterpriseId, '邀请目标企业', 'owner')]
    : [
        company(oldEnterpriseId, '原有企业', 'member'),
        ...(accepted ? [company(targetEnterpriseId, '邀请目标企业', memberRole)] : [])
      ]

  const installApi = async (page: Page, actor: 'owner' | 'member') => {
    const sessionToken = actor === 'owner' ? 'e2e-owner-session' : 'e2e-member-session'
    await page.addInitScript((token: string) => localStorage.setItem('review_token', token), sessionToken)
    await page.route('**/api/**', async route => {
      const request = route.request()
      const { pathname } = new URL(request.url())
      const method = request.method()
      if (method !== 'GET') writeCalls.push(`${method} ${pathname}`)
      let data: unknown = []

      if (pathname === '/api/auth/me') {
        data = actor === 'owner'
          ? { id: ownerId, username: '企业所有者', role: 'user', status: 1 }
          : { id: memberId, username: '受邀成员', role: 'user', status: 1 }
      } else if (pathname.endsWith('/roles')) {
        data = [{ id: 2, code: 'user' }]
      } else if (pathname.endsWith('/data-scope')) {
        data = { scope: 'all' }
      } else if (pathname === '/api/enterprises/mine') {
        data = companiesFor(actor)
      } else if (pathname === `/api/enterprises/${targetEnterpriseId}/invitations` && method === 'POST') {
        issuedToken = invitationToken
        data = { token: issuedToken, expires_in_hours: 24 }
      } else if (pathname === '/api/enterprises/invitations/accept' && method === 'POST') {
        const body = request.postDataJSON() as { token?: string }
        expect(body.token).toBe(issuedToken)
        accepted = true
        data = { enterprise_id: targetEnterpriseId }
      } else if (pathname === `/api/enterprises/${targetEnterpriseId}/members/${memberId}/role` && method === 'PUT') {
        const body = request.postDataJSON() as { role?: 'member' | 'admin' }
        memberRole = body.role === 'admin' ? 'admin' : 'member'
        data = { user_id: memberId, role: memberRole, default_group_id: null }
      } else if (pathname === `/api/enterprises/${targetEnterpriseId}/members` && method === 'GET') {
        data = [
          { user_id: ownerId, role: 'owner', default_group_id: null },
          ...(accepted ? [{ user_id: memberId, role: memberRole, default_group_id: null }] : [])
        ]
      } else if (pathname === `/api/enterprises/${oldEnterpriseId}/members` && method === 'GET') {
        data = [{ user_id: memberId, role: 'member', default_group_id: null }]
      } else if (pathname.endsWith('/directory')) {
        data = [
          { user_id: ownerId, username: 'enterprise-owner', display_name: '企业所有者' },
          { user_id: memberId, username: 'enterprise-member', display_name: '受邀成员' }
        ]
      } else if (pathname.endsWith('/groups')) {
        data = []
      } else if (pathname === `/api/enterprises/${targetEnterpriseId}/invitations`) {
        data = issuedToken ? [{ id: 701, use_count: accepted ? 1 : 0, expires_at: '2099-12-31T00:00:00Z', revoked_at: null }] : []
      } else if (pathname.endsWith('/conversations')) {
        data = { items: [], assistant_available: false }
      }

      await route.fulfill({ json: { code: 0, message: 'ok', data } })
    })
  }

  const ownerContext = await browser.newContext()
  const memberContext = await browser.newContext()
  try {
    const ownerPage = await ownerContext.newPage()
    const memberPage = await memberContext.newPage()
    await installApi(ownerPage, 'owner')
    await installApi(memberPage, 'member')

    await ownerPage.goto(`/enterprise?enterprise_id=${targetEnterpriseId}&section=chat`)
    await ownerPage.getByRole('button', { name: '组织管理', exact: true }).click()
    await expect(ownerPage.getByRole('heading', { name: '企业组织管理' })).toBeVisible()
    await ownerPage.getByRole('button', { name: '生成邀请口令', exact: true }).click()
    const tokenInput = ownerPage.getByLabel('邀请口令')
    await expect(tokenInput).toHaveValue(invitationToken)
    expect(issuedToken).toBe(invitationToken)

    await memberPage.goto(`/enterprise?enterprise_id=${oldEnterpriseId}&section=chat`)
    await expect(memberPage.getByLabel('当前企业')).toHaveValue(String(oldEnterpriseId))
    await memberPage.getByRole('button', { name: '加入企业', exact: true }).first().click()
    const invitationInput = memberPage.getByLabel('邀请口令')
    await invitationInput.fill(invitationToken)
    await memberPage.locator('form').filter({ has: invitationInput }).getByRole('button', { name: '加入企业', exact: true }).click()

    await expect(memberPage).toHaveURL(isEnterpriseChatUrl(targetEnterpriseId))
    const memberRoot = memberPage.locator('main[data-xiaoling-page="/enterprise"]')
    await expect(memberRoot).toHaveAttribute('data-xiaoling-enterprise', String(targetEnterpriseId))
    await expect(memberRoot).toHaveAttribute('data-xiaoling-section', 'chat')
    await expect(memberPage.getByRole("button", { name: "组织管理", exact: true })).toBeHidden()
    await expect(memberPage.getByLabel('当前企业')).toHaveValue(String(targetEnterpriseId))

    await memberPage.reload()
    await expect(memberPage).toHaveURL(isEnterpriseChatUrl(targetEnterpriseId))
    await expect(memberRoot).toHaveAttribute('data-xiaoling-enterprise', String(targetEnterpriseId))
    await expect(memberRoot).toHaveAttribute('data-xiaoling-section', 'chat')

    await ownerPage.reload()
    const roleSelect = ownerPage.locator(`select[data-member-role="${memberId}"]`)
    await expect(roleSelect).toHaveValue('member')
    const roleUpdated = ownerPage.waitForResponse(response => {
      const url = new URL(response.url())
      return response.request().method() === 'PUT' && url.pathname === `/api/enterprises/${targetEnterpriseId}/members/${memberId}/role`
    })
    await roleSelect.selectOption('admin')
    await roleUpdated
    await expect.poll(() => memberRole).toBe('admin')

    await ownerPage.reload()
    await expect(ownerPage.locator(`select[data-member-role="${memberId}"]`)).toHaveValue('admin')
    await memberPage.reload()
    const memberRootAfterRoleChange = memberPage.locator('main[data-xiaoling-page="/enterprise"]')
    await expect(memberRootAfterRoleChange).toHaveAttribute('data-xiaoling-enterprise', String(targetEnterpriseId))
    await expect(memberPage.getByRole('button', { name: '组织管理', exact: true })).toBeVisible()

    expect(writeCalls).toEqual([
      `POST /api/enterprises/${targetEnterpriseId}/invitations`,
      'POST /api/enterprises/invitations/accept',
      `PUT /api/enterprises/${targetEnterpriseId}/members/${memberId}/role`
    ])
  } finally {
    await ownerContext.close()
    await memberContext.close()
  }
})
