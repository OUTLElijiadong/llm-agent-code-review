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
  escalatePermissionToCouncil,
  executeDynamicOps,
  fetchCouncilAccess,
  fetchCouncilOverview,
  fetchDynamicOpsSummary,
  fetchMyEscalations,
  fetchOpsExecutionStatus,
  nudgePendingApprovals,
  postCouncilHeartbeat,
  requestDynamicOps,
  resolvePermissionEscalation,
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

    await fetchCouncilOverview(40, 'approvals', 'enterprise:9', undefined, 55)
    expect(mocks.get).toHaveBeenCalledWith(
      '/butler-council/overview',
      { limit: 40, kind: 'approvals', channel: 'enterprise:9', after_id: 55 },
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

    await decideCouncilApproval(18, { approve: true, note: '企业批复', approval_domain: 'enterprise_remote', enterprise_id: 5 })
    expect(mocks.post).toHaveBeenCalledWith(
      '/butler-council/approvals/18/decide',
      { approve: true, note: '企业批复', approval_domain: 'enterprise_remote', enterprise_id: 5 },
      undefined,
      undefined,
      false,
      { silentErrorToast: true },
    )

    await executeDynamicOps({ action: 'service_health', params: {}, request_message_id: 77 })
    expect(mocks.post).toHaveBeenCalledWith(
      '/butler-council/ops/execute',
      { action: 'service_health', params: {}, request_message_id: 77 },
      undefined,
      undefined,
      false,
      { silentErrorToast: true },
    )

    await postCouncilHeartbeat()
    expect(mocks.post).toHaveBeenCalledWith(
      '/butler-council/heartbeat',
      {},
      undefined,
      undefined,
      false,
      { silentErrorToast: true },
    )

    await requestDynamicOps({ action: 'restart_service', params: { service: 'backend' }, reason: '响应变慢' })
    expect(mocks.post).toHaveBeenCalledWith(
      '/butler-council/ops/request',
      { action: 'restart_service', params: { service: 'backend' }, reason: '响应变慢' },
      undefined,
      undefined,
      false,
      { silentErrorToast: true },
    )

    await fetchOpsExecutionStatus('ops_req_01')
    expect(mocks.get).toHaveBeenCalledWith(
      '/butler-council/ops/executions/ops_req_01',
      undefined,
      undefined,
      false,
      { silentErrorToast: true },
    )

    await escalatePermissionToCouncil({
      permission: 'project:delete',
      reason: '需要清理旧项目',
      handoff_template: '请协助评估归档删除',
      enterprise_id: 9,
    })
    expect(mocks.post).toHaveBeenCalledWith(
      '/butler-council/escalate',
      {
        permission: 'project:delete',
        reason: '需要清理旧项目',
        handoff_template: '请协助评估归档删除',
        enterprise_id: 9,
      },
      undefined,
      undefined,
      false,
      { silentErrorToast: true },
    )

    await resolvePermissionEscalation(42, { resolution: 'resolved', note: '已协同办理' })
    expect(mocks.post).toHaveBeenCalledWith(
      '/butler-council/escalations/42/resolve',
      { resolution: 'resolved', note: '已协同办理' },
      undefined,
      undefined,
      false,
      { silentErrorToast: true },
    )

    await fetchMyEscalations(5)
    expect(mocks.get).toHaveBeenCalledWith(
      '/butler-council/escalations/mine',
      { limit: 5 },
      undefined,
      false,
      { silentErrorToast: true },
    )
  })
})
