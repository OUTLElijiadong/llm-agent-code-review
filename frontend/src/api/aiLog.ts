import { get } from './http'
import type { Page } from '@/types/common'
import type { AiLogOut, AiLogDetailOut } from '@/types/aiLog'

export function getAiLogs(params?: Record<string, unknown>, authTokenSnapshot?: string | null) {
  const options = authTokenSnapshot === undefined ? undefined : { authTokenSnapshot, silentErrorToast: true }
  return get<Page<AiLogOut>>('/ai-logs', params, undefined, false, options)
}

export function getAiLogDetail(logId: number, authTokenSnapshot?: string | null) {
  const options = authTokenSnapshot === undefined ? undefined : { authTokenSnapshot, silentErrorToast: true }
  return get<AiLogDetailOut>(`/ai-logs/${logId}`, undefined, undefined, false, options)
}
