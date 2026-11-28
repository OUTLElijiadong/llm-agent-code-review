import { get, post } from '@/api/http'

export interface ApprovalListItem {
  id: number
}

export function listPendingApprovals(limit = 200): Promise<ApprovalListItem[]> {
  return get<ApprovalListItem[]>('/admin/approvals', { status: 'pending', limit })
}

export function bulkApproveApprovals(itemIds: number[], note: string): Promise<{
  succeeded: number[]
  failed: Array<{ item_id: number; reason: string }>
}> {
  return post('/admin/approvals/bulk/approve', { item_ids: itemIds, note })
}
