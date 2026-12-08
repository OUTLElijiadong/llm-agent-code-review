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

  it('calls overview and ops summary endpoints with expected paths', async () => {
    mocks.get.mockResolvedValue({})
    await fetchCouncilOverview(60)
    expect(mocks.get).toHaveBeenCalledWith('/butler-council/overview', { params: { limit: 60 } })

    await fetchDynamicOpsSummary()
    expect(mocks.get).toHaveBeenCalledWith('/butler-council/ops/summary')
  })

  it('posts council messages, nudge, approval decisions, and dynamic ops execute', async () => {
    mocks.post.mockResolvedValue({})
    await sendCouncilMessage({ content: '@李东 请关注待审', mentions: ['butler:super:1'] })
    expect(mocks.post).toHaveBeenCalledWith('/butler-council/messages', {
      content: '@李东 请关注待审',
      mentions: ['butler:super:1'],
    })

    await nudgePendingApprovals()
    expect(mocks.post).toHaveBeenCalledWith('/butler-council/nudge-pending', {})

    await decideCouncilApproval(12, { approve: true, note: '确认通过' })
    expect(mocks.post).toHaveBeenCalledWith('/butler-council/approvals/12/decide', {
      approve: true,
      note: '确认通过',
    })

    await executeDynamicOps({ action: 'service_health', params: {} })
    expect(mocks.post).toHaveBeenCalledWith('/butler-council/ops/execute', {
      action: 'service_health',
      params: {},
    })
  })
})
