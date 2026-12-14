import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  get: vi.fn(),
  post: vi.fn(),
}))

vi.mock('./http', () => ({
  get: mocks.get,
  post: mocks.post,
}))

import {
  decideCouncilApproval,
  executeDynamicOps,
  fetchCouncilAccess,
  fetchCouncilOverview,
  fetchDynamicOpsSummary,
  nudgePendingApprovals,
  sendCouncilMessage,
} from './butlerCouncil'

describe('butlerCouncil API client', () => {
  beforeEach(() => {
    mocks.get.mockReset()
    mocks.post.mockReset()
  })

  it('calls access, overview and ops summary endpoints with flat query args', async () => {
    mocks.get.mockResolvedValue({})
    await fetchCouncilAccess()
    expect(mocks.get).toHaveBeenCalledWith(
      '/butler-council/access',
      undefined,
      undefined,
      false,
      { silentErrorToast: true },
    )

    await fetchCouncilOverview(60)
    expect(mocks.get).toHaveBeenCalledWith(
      '/butler-council/overview',
      { limit: 60 },
      [40300],
      false,
      { silentErrorToast: true },
    )

    await fetchDynamicOpsSummary()
    expect(mocks.get).toHaveBeenCalledWith(
      '/butler-council/ops/summary',
      undefined,
      undefined,
      false,
      { silentErrorToast: true },
    )
  })

  it('posts council messages, nudge, approval decisions, and dynamic ops execute', async () => {
    mocks.post.mockResolvedValue({ pending_count: 2 })
    await sendCouncilMessage({ content: '@李东 请关注待审', mentions: ['butler:super:1'] })
    expect(mocks.post).toHaveBeenCalledWith(
      '/butler-council/messages',
      { content: '@李东 请关注待审', mentions: ['butler:super:1'] },
      undefined,
      undefined,
      false,
      { silentErrorToast: true },
    )

    const nudgeRes = await nudgePendingApprovals()
    expect(nudgeRes.pending_count).toBe(2)
    expect(mocks.post).toHaveBeenCalledWith(
      '/butler-council/nudge-pending',
      {},
      undefined,
      undefined,
      false,
      { silentErrorToast: true },
    )

    await decideCouncilApproval(12, { approve: true, note: '确认通过' })
    expect(mocks.post).toHaveBeenCalledWith(
      '/butler-council/approvals/12/decide',
      { approve: true, note: '确认通过' },
      undefined,
      undefined,
      false,
      { silentErrorToast: true },
    )

    await executeDynamicOps({ action: 'service_health', params: {} })
    expect(mocks.post).toHaveBeenCalledWith(
      '/butler-council/ops/execute',
      { action: 'service_health', params: {} },
      undefined,
      undefined,
      false,
      { silentErrorToast: true },
    )
  })
})
