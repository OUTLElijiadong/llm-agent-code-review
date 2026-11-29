import { get, post } from '@/api/http'

export interface ApprovalListItem {
  id: number
  title?: string
  action?: string
  approval_group?: 'actionable' | 'needs_session' | 'protected' | 'hidden'
}

export function listPendingApprovals(limit = 1000): Promise<ApprovalListItem[]> {
  return get<ApprovalListItem[]>('/admin/approvals', { status: 'pending', limit })
}

export function bulkApproveApprovals(
  itemIds: number[],
  note: string,
  scope: 'actionable' | 'protected' = 'actionable',
): Promise<{
  succeeded: number[]
  failed: Array<{ item_id: number; reason: string }>
  skipped: Array<{ item_id: number; group: string; reason: string }>
}> {
  return post('/admin/approvals/bulk/approve', { item_ids: itemIds, note, scope })
}
