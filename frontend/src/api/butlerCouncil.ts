import { get, post } from './http'
import { getToken } from '@/utils/token'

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
  last_seen_at?: string | null
}

export interface CouncilChannel {
  key: string
  label: string
  enterprise_id: number | null
}

export interface CouncilMessage {
  id: number
  sender_user_id: number | null
  sender_butler_key: string
  sender_butler_name: string
  sender_role_kind: string
  enterprise_id: number | null
  channel_scope?: string
  channel_label?: string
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
  approval_domain?: 'platform' | 'enterprise_remote' | 'enterprise_assistant' | 'enterprise_agent_team' | string
  enterprise_id?: number | null
  can_decide?: boolean
  route?: string
  create_time: string
  decided_at: string | null
}

export interface OpsParamSchemaProperty {
  type?: 'string' | 'integer' | string
  enum?: string[]
  minimum?: number
  maximum?: number
  maxLength?: number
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
  async_execution?: boolean
  param_keys?: string[]
  required_params?: string[]
  param_hints?: Record<string, string>
  param_schema?: {
    type?: string
    properties?: Record<string, OpsParamSchemaProperty>
    required?: string[]
    additionalProperties?: boolean
  }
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
  finished_at?: string | null
}

export interface OpsHealthSnapshotItem {
  action: string
  label: string
  status: string
  duration_ms: number | null
  error: string
  started_at: string
  finished_at?: string | null
}

export interface OpsExecutionResult {
  id?: number
  request_id: string
  action: string
  label?: string
  risk_level?: string
  status: string
  async_mode?: boolean
  message?: string
  duration_ms?: number | null
  result?: Record<string, unknown>
  error?: string | null
  started_at?: string
  finished_at?: string | null
}

export interface CouncilOpsSummary {
  available: boolean
  can_execute_ops?: boolean
  can_request_ops?: boolean
  recent_executions: OpsExecutionRecord[]
  health_snapshot?: OpsHealthSnapshotItem[]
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
  channels?: CouncilChannel[]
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

export function fetchCouncilOverview(
  limit = 80,
  kind?: string,
  channel?: string,
  enterpriseId?: number,
  afterId?: number,
) {
  return get<CouncilOverview>(
    '/butler-council/overview',
    {
      limit,
      ...(kind ? { kind } : {}),
      ...(channel ? { channel } : {}),
      ...(enterpriseId ? { enterprise_id: enterpriseId } : {}),
      ...(afterId ? { after_id: afterId } : {}),
    },
    [40300],
    false,
    { silentErrorToast: true },
  )
}

export function postCouncilHeartbeat() {
  return post<{ ok: boolean; butler_key: string; online_count: number; total_count: number; server_time: string }>(
    '/butler-council/heartbeat',
    {},
    undefined,
    undefined,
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

export function decideCouncilApproval(
  approvalId: number,
  payload: {
    approve: boolean
    note?: string
    approval_domain?: string
    enterprise_id?: number | null
  },
) {
  return post<Record<string, unknown>>(
    `/butler-council/approvals/${approvalId}/decide`,
    {
      approve: payload.approve,
      note: payload.note ?? '',
      ...(payload.approval_domain ? { approval_domain: payload.approval_domain } : {}),
      ...(payload.enterprise_id ? { enterprise_id: payload.enterprise_id } : {}),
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

export function executeDynamicOps(payload: {
  action: string
  params?: Record<string, unknown>
  sync?: boolean
  request_message_id?: number
}) {
  return post<OpsExecutionResult>(
    '/butler-council/ops/execute',
    {
      action: payload.action,
      params: payload.params ?? {},
      ...(payload.sync ? { sync: true } : {}),
      ...(payload.request_message_id ? { request_message_id: payload.request_message_id } : {}),
    },
    undefined,
    undefined,
    false,
    { silentErrorToast: true },
  )
}

export function fetchOpsExecutionStatus(requestId: string) {
  return get<OpsExecutionResult>(
    `/butler-council/ops/executions/${encodeURIComponent(requestId)}`,
    undefined,
    undefined,
    false,
    { silentErrorToast: true },
  )
}

export function requestDynamicOps(payload: {
  action: string
  params?: Record<string, unknown>
  reason?: string
}) {
  return post<CouncilMessage>(
    '/butler-council/ops/request',
    {
      action: payload.action,
      params: payload.params ?? {},
      reason: payload.reason ?? '',
    },
    undefined,
    undefined,
    false,
    { silentErrorToast: true },
  )
}

export function escalatePermissionToCouncil(payload: {
  permission: string
  reason?: string
  handoff_template?: string
  enterprise_id?: number | null
}) {
  return post<{
    deduped: boolean
    channel_scope: string
    enterprise_id: number | null
    message: CouncilMessage
  }>(
    '/butler-council/escalate',
    {
      permission: payload.permission,
      reason: payload.reason ?? '',
      handoff_template: payload.handoff_template ?? '',
      ...(payload.enterprise_id ? { enterprise_id: payload.enterprise_id } : {}),
    },
    undefined,
    undefined,
    false,
    { silentErrorToast: true },
  )
}

export function resolvePermissionEscalation(
  messageId: number,
  payload: { resolution: 'resolved' | 'rejected'; note?: string },
) {
  return post<{ message: CouncilMessage; receipt: CouncilMessage }>(
    `/butler-council/escalations/${messageId}/resolve`,
    {
      resolution: payload.resolution,
      note: payload.note ?? '',
    },
    undefined,
    undefined,
    false,
    { silentErrorToast: true },
  )
}

export function fetchMyEscalations(limit = 10) {
  return get<Array<{
    id: number
    permission: string
    status: string
    channel_scope: string
    enterprise_id: number | null
    resolved_by_name?: string | null
    resolution_note?: string
    resolved_at?: string | null
    create_time: string
  }>>(
    '/butler-council/escalations/mine',
    { limit },
    undefined,
    false,
    { silentErrorToast: true },
  )
}

export function connectCouncilStream(options: {
  onUpdate: (payload: Record<string, unknown>) => void
  onStateChange?: (connected: boolean) => void
}): () => void {
  if (typeof window === 'undefined' || typeof fetch !== 'function') {
    return () => {}
  }
  const token = getToken()
  if (!token) {
    options.onStateChange?.(false)
    return () => {}
  }
  const controller = new AbortController()
  const baseUrl = (import.meta.env.VITE_API_BASE_URL || '/api').replace(/\/$/, '')
  let closed = false

  const start = async () => {
    try {
      const resp = await fetch(`${baseUrl}/butler-council/stream`, {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: 'text/event-stream',
        },
        signal: controller.signal,
      })
      if (!resp.ok || !resp.body) {
        options.onStateChange?.(false)
        return
      }
      options.onStateChange?.(true)
      const reader = resp.body.getReader()
      const decoder = new TextDecoder()
      let buffer = ''
      while (!closed) {
        const { done, value } = await reader.read()
        if (done) break
        buffer += decoder.decode(value, { stream: true })
        const frames = buffer.split('\n\n')
        buffer = frames.pop() ?? ''
        for (const frame of frames) {
          let eventType = 'message'
          const dataLines: string[] = []
          for (const rawLine of frame.split('\n')) {
            const line = rawLine.trimEnd()
            if (line.startsWith('event:')) eventType = line.slice(6).trim()
            else if (line.startsWith('data:')) dataLines.push(line.slice(5).trim())
          }
          if (eventType === 'council.update' && dataLines.length > 0) {
            try {
              const parsed = JSON.parse(dataLines.join('\n')) as Record<string, unknown>
              options.onUpdate(parsed)
            } catch {
              options.onUpdate({})
            }
          }
        }
      }
    } catch {
      // aborted or transient disconnect
    } finally {
      if (!closed) options.onStateChange?.(false)
    }
  }

  void start()
  return () => {
    closed = true
    controller.abort()
    options.onStateChange?.(false)
  }
}
