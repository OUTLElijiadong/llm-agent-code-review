export type ResponseStreamEventType =
  | 'response.created'
  | 'response.deferred'
  | 'response.output_text.delta'
  | 'response.output_item.added'
  | 'response.output_item.done'
  | 'response.function_call_arguments.delta'
  | 'response.function_call_arguments.done'
  | 'response.tool.started'
  | 'response.tool.completed'
  | 'response.tool.failed'
  | 'response.tool.rejected'
  | 'response.supervisor.reviewed'
  | 'response.sandbox.progress'
  | 'response.audit.progress'
  | 'response.approval.required'
  | 'response.input.required'
  | 'response.sensitive.result'
  | 'response.browser.required'
  | 'response.completed'
  | 'response.incomplete'
  | 'response.failed'
  | 'response.cancelled'
  | 'auth_expired'
  | 'error'

export interface ResponseStreamEventBase {
  type: ResponseStreamEventType
  sequence_number?: number
  [key: string]: unknown
}

export interface ResponseDeferredEvent extends ResponseStreamEventBase {
  type: 'response.deferred'
  message_id: string
  reason: 'session_busy'
  retry_after_seconds: number
}

export interface ResponseCreatedEvent extends ResponseStreamEventBase {
  type: 'response.created'
  response: Record<string, unknown>
}

export interface ResponseOutputTextDeltaEvent extends ResponseStreamEventBase {
  type: 'response.output_text.delta'
  delta: string
  item_id?: string
  output_index?: number
  content_index?: number
}

export interface ResponseOutputItemAddedEvent extends ResponseStreamEventBase {
  type: 'response.output_item.added' | 'response.output_item.done'
  output_index?: number
  item: Record<string, unknown>
}

export interface ButlerAlternativeOption {
  label: string
  description?: string
  tool?: string
  route?: string
  action_kind?: 'navigate' | 'ask_butler' | 'copy_command' | 'escalate_council' | string
  target?: string
}

export interface ButlerDenialRecovery {
  title?: string
  butler_message?: string
  message?: string
  permission?: string
  reason_plain?: string
  approver_role?: string
  handoff_template?: string
  alternatives?: ButlerAlternativeOption[]
}

export interface ResponseToolLifecycleEvent extends ResponseStreamEventBase {
  type: 'response.tool.started' | 'response.tool.completed' | 'response.tool.failed' | 'response.tool.rejected'
  call_id?: string
  item_id?: string
  tool_name?: string
  name?: string
  agent_code?: string
  arguments?: string | Record<string, unknown>
  output?: unknown
  output_summary?: unknown
  preview?: unknown
  error?: string | Record<string, unknown>
  denial_recovery?: ButlerDenialRecovery
  cached?: boolean
}

export interface ResponseSupervisorReviewEvent extends ResponseStreamEventBase {
  type: 'response.supervisor.reviewed'
  run_id: string
  call_id: string
  tool_name: string
  decision: 'allow' | 'escalate' | 'deny'
  risk_level: 'low' | 'medium' | 'high' | 'critical'
  classification: string
  reason: string
}

export interface ResponseInputOption {
  label: string
  value: string | number | boolean
  description?: string
}

export interface ResponseInputQuestion {
  key?: string
  question?: string
  label?: string
  title?: string
  options?: Array<ResponseInputOption | string | number | boolean | Record<string, unknown> | null>
  [key: string]: unknown
}

export interface ResponseFunctionCallArgumentsDeltaEvent extends ResponseStreamEventBase {
  type: 'response.function_call_arguments.delta'
  delta: string
  item_id?: string
  output_index?: number
}

export interface ResponseFunctionCallArgumentsDoneEvent extends ResponseStreamEventBase {
  type: 'response.function_call_arguments.done'
  arguments: string
  item_id?: string
  output_index?: number
}

export interface ResponseApprovalRequiredEvent extends ResponseStreamEventBase {
  type: 'response.approval.required'
  run_id: string
  call_id: string
  tool_name: string
  arguments: Record<string, unknown>
  operation: string
  impact: string
  danger: boolean
  preview?: unknown
}

export interface ResponseInputRequiredEvent extends ResponseStreamEventBase {
  type: 'response.input.required'
  run_id: string
  call_id?: string
  question?: string
  questions?: ResponseInputQuestion[]
  options?: Array<ResponseInputOption | string | number | boolean | Record<string, unknown> | null>
  arguments?: Record<string, unknown>
  allow_custom?: boolean
  allow_free_text?: boolean
}

export interface ResponseSensitiveResultEvent extends ResponseStreamEventBase {
  type: 'response.sensitive.result'
  run_id: string
  call_id: string
  capability: 'beta_codes.generate' | 'users.reset_password'
  title: string
  notice: string
  values: string[]
}

export interface ResponseBrowserRequiredEvent extends ResponseStreamEventBase {
  type: 'response.browser.required'
  action_id: number
  run_id: string
  session_id: string
  surface: 'user' | 'admin'
  account_id: number
  client_nonce: string
  observation_snapshot_id: string
  action: 'inspect' | 'navigate' | 'click' | 'fill' | 'select' | 'check' | 'scroll'
  args: { route?: string; client_handle?: string; snapshot_id?: string; value?: string; checked?: boolean; direction?: 'up' | 'down' }
  expires_at: string
}

export interface ResponseApprovalDecision {
  action: 'approve' | 'reject'
  confirmation?: string
}

export interface ResponseTerminalEvent extends ResponseStreamEventBase {
  type: 'response.completed' | 'response.incomplete' | 'response.failed' | 'response.cancelled'
  response: Record<string, unknown>
}

export interface ResponseErrorEvent extends ResponseStreamEventBase {
  type: 'error'
  message?: string
  error?: {
    message?: string
    type?: string
    code?: string | null
    [key: string]: unknown
  }
}

export interface ResponseSandboxProgressEvent extends ResponseStreamEventBase {
  type: 'response.sandbox.progress'
  environment_id?: string
  status?: string
  stage?: string
  message?: string
}

export interface ResponseAuditProgressEvent extends ResponseStreamEventBase {
  type: 'response.audit.progress'
  call_id?: string
  phase?: 'recon' | 'analysis' | 'verification' | 'report'
  message?: string
  label?: string
}

export interface ResponseAuthExpiredEvent extends ResponseStreamEventBase {
  type: 'auth_expired'
  code: 40102
  message: string
}

export type ResponseStreamEvent =
  | ResponseCreatedEvent
  | ResponseDeferredEvent
  | ResponseOutputTextDeltaEvent
  | ResponseOutputItemAddedEvent
  | ResponseFunctionCallArgumentsDeltaEvent
  | ResponseFunctionCallArgumentsDoneEvent
  | ResponseToolLifecycleEvent
  | ResponseSupervisorReviewEvent
  | ResponseApprovalRequiredEvent
  | ResponseInputRequiredEvent
  | ResponseSensitiveResultEvent
  | ResponseBrowserRequiredEvent
  | ResponseSandboxProgressEvent
  | ResponseAuditProgressEvent
  | ResponseTerminalEvent
  | ResponseAuthExpiredEvent
  | ResponseErrorEvent

export interface ResponsesStreamOptions {
  endpoint?: string
  signal?: AbortSignal
  onEvent: (event: ResponseStreamEvent) => void
  onError?: (error: unknown) => void
}

export interface ResponsesStreamHandle {
  abort: () => void
  signal: AbortSignal
  done: Promise<void>
}
