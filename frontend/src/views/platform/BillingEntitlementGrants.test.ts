import { flushPromises, mount } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mock = vi.hoisted(() => ({
  list: vi.fn(),
  revoke: vi.fn(),
  prompt: vi.fn(),
  account: { id: 1, token: 'admin-1' },
  changeAccount: null as null | ((id: number) => void),
}))

vi.mock('@/api/billing', () => ({
  listAdminEntitlementGrants: mock.list,
  revokeAdminEntitlementGrant: mock.revoke,
}))
vi.mock('@/utils/token', () => ({ getToken: () => mock.account.token }))
vi.mock('@/stores/user', async () => {
  const { reactive } = await import('vue')
  const account = reactive(mock.account)
  mock.changeAccount = (id) => {
    account.id = id
    account.token = `admin-${id}`
  }
  return {
    useUserStore: () => ({
      get profile() { return { id: account.id } },
      get token() { return account.token },
    }),
  }
})
vi.mock('element-plus', () => ({ ElMessageBox: { prompt: mock.prompt } }))

import BillingEntitlementGrants from './BillingEntitlementGrants.vue'

const legacyGrant = {
  id: 20,
  target_user_id: 3,
  target_username: 'historical-reviewer',
  product: 'reviewer',
  monthly_token_cap: 10_000,
  starts_at: '2026-11-18T08:00:00',
  ends_at: '2026-12-18T08:00:00',
  status: 'active',
  effective: true,
  reason: '历史赠予',
}

beforeEach(() => {
  mock.changeAccount?.(1)
  mock.list.mockReset().mockResolvedValue({ items: [legacyGrant] })
  mock.revoke.mockReset().mockResolvedValue({ id: 20, status: 'revoked' })
  mock.prompt.mockReset().mockResolvedValue({ value: '历史撤销' })
})

describe('历史会员赠予', () => {
  it('展示历史记录与撤销按钮，隐藏开通表单', async () => {
    const wrapper = mount(BillingEntitlementGrants)
    await flushPromises()

    expect(wrapper.get('h1').text()).toBe('历史会员赠予')
    expect(wrapper.get('article').text()).toContain('historical-reviewer')
    expect(wrapper.get('article').text()).toContain('生效中')
    expect(wrapper.find('form').exists()).toBe(false)

    mock.list.mockResolvedValue({ items: [{ ...legacyGrant, status: 'revoked', effective: false }] })
    await wrapper.get('article button').trigger('click')
    await flushPromises()
    expect(mock.revoke).toHaveBeenCalledWith(20, '历史撤销', 'admin-1')
    expect(wrapper.get('article').text()).toContain('已撤销')
    expect(wrapper.find('article button').exists()).toBe(false)
    wrapper.unmount()
  })

  it('切换登录账号会使打开中的撤销确认失效', async () => {
    let confirmRevoke: (value: { value: string }) => void = () => {}
    mock.prompt.mockImplementationOnce(() => new Promise((resolve) => { confirmRevoke = resolve }))
    const wrapper = mount(BillingEntitlementGrants)
    await flushPromises()

    await wrapper.get('article button').trigger('click')
    mock.list.mockResolvedValue({ items: [] })
    mock.changeAccount?.(2)
    await flushPromises()
    confirmRevoke({ value: '旧账号确认' })
    await flushPromises()
    expect(mock.revoke).not.toHaveBeenCalled()
    expect(wrapper.text()).toContain('暂无记录')
    wrapper.unmount()
  })
})
