import { get, post } from './http'

export interface CouncilParticipant {
  butler_key: string
  butler_name: string
  owner_name: string
  role_kind: 'super_admin' | 'platform_admin' | 'enterprise_admin'
  enterprise_id: number | null
  enterprise_name: string | null
  member_role?: string
  auto_approve_privilege: boolean
  online: boolean
}

export interface CouncilMessage {
  id: number
  sender_user_id: number | null
  sender_butler_key: string
  sender_butler_name: string
  sender_role_kind: string
  enterprise_id: number | null
  message_kind: string
  content: string
  mentions: string[]
  approval_id: number | null
  meta: Record<string, unknown>
  create_time: string
}

export interface CouncilApprovalItem {
  id: number
  title: string
  agent_code: string
  action: string
  resource: string
  risk_level: string
  status: string
  decision: string | null
  decision_reason: string
  group: string
  requires_super_admin: boolean
  create_time: string
  decided_at: string | null
}

export interface OpsCapability {
  action: string
  label?: string
  description?: string
  category?: 'health' | 'audit' | 'maintenance' | 'recovery' | string
  risk_level: string
  read_only: boolean
  auto_allowed: boolean
  super_admin_only: boolean
  param_keys?: string[]
  param_hints?: Record<string, string>
}

export interface OpsExecutionRecord {
  id: number
  request_id: string
  action: string
  risk_level: string
  status: string
  duration_ms: number | null
  error: string
  started_at: string
}

export interface CouncilOpsSummary {
  available: boolean
  can_execute_ops?: boolean
  recent_executions: OpsExecutionRecord[]
  capabilities: OpsCapability[]
}

export interface CouncilAccessState {
  accessible: boolean
  role_kind: 'super_admin' | 'platform_admin' | 'enterprise_admin' | null
  butler_name: string | null
  can_ops: boolean
  can_execute_ops: boolean
  pending_count: number
}

export interface CouncilOverview {
  me: {
    user_id: number
    role_kind: 'super_admin' | 'platform_admin' | 'enterprise_admin'
    butler_key: string
    butler_name: string
    owner_name: string
    auto_approve_privilege: boolean
    can_ops: boolean
    can_decide_protected: boolean
    enterprises: Array<{ id: number; name: string; role: string }>
  }
  participants: CouncilParticipant[]
  messages: CouncilMessage[]
  pending_approvals: CouncilApprovalItem[]
  recent_auto_approved: CouncilApprovalItem[]
  ops_summary: CouncilOpsSummary
  server_time?: string
  latest_message_id?: number
}

export function fetchCouncilAccess() {
  return get<CouncilAccessState>('/butler-council/access', undefined, undefined, false, {
    silentErrorToast: true,
  })
}

export function fetchCouncilOverview(limit = 80, kind?: string) {
  return get<CouncilOverview>(
    '/butler-council/overview',
    kind ? { limit, kind } : { limit },
    [40300],
    false,
    { silentErrorToast: true },
  )
}

export function sendCouncilMessage(payload: {
  content: string
  message_kind?: string
  mentions?: string[]
  approval_id?: number
  enterprise_id?: number
}) {
  return post<CouncilMessage>('/butler-council/messages', payload, undefined, undefined, false, {
    silentErrorToast: true,
  })
}

export function nudgePendingApprovals() {
  return post<{ pending_count: number; message: CouncilMessage }>(
    '/butler-council/nudge-pending',
    {},
    undefined,
    undefined,
    false,
    { silentErrorToast: true },
  )
}

export function decideCouncilApproval(approvalId: number, payload: { approve: boolean; note?: string }) {
  return post<Record<string, unknown>>(
    `/butler-council/approvals/${approvalId}/decide`,
    {
      approve: payload.approve,
      note: payload.note ?? '',
    },
    undefined,
    undefined,
    false,
    { silentErrorToast: true },
  )
}

export function fetchDynamicOpsSummary() {
  return get<CouncilOpsSummary>('/butler-council/ops/summary', undefined, undefined, false, {
    silentErrorToast: true,
  })
}

export function executeDynamicOps(payload: { action: string; params?: Record<string, unknown> }) {
  return post<Record<string, unknown>>(
    '/butler-council/ops/execute',
    {
      action: payload.action,
      params: payload.params ?? {},
    },
    undefined,
    undefined,
    false,
    { silentErrorToast: true },
  )
}
