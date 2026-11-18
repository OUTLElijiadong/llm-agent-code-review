import http, { type Resp } from './http'

export interface BillingAdminOverview {
  as_of: string
  days: number
  payments: {
    gross_fen: number
    refunds_fen: number
    net_fen: number
    paid_count: number
  }
  wallet: {
    personal_available_milli: number
    enterprise_available_milli: number
    reserved_milli: number
    refund_reserved_milli: number
    admin_issued_milli: number
    wallet_charge_milli: number
    paid_count?: number
  }
  cost: {
    platform_cny_micros: number
    platform_pending_count: number
    unpriced_member_requests: number
    documented_difference_cny_micros: number | null
  }
  pricing: {
    version: string
    credit_pack_credits: number
    credit_pack_price_fen: number
    reviewer_month_fen: number
    enterprise_seat_month_fen: number
  } | null
}

export interface BillingAdminWalletTopup {
  owner_type: 'user' | 'enterprise'
  owner_id: number
  amount_milli: number
  reason: string
  client_request_id: string
}

interface BillingAdminWalletTopupReceipt extends Omit<BillingAdminWalletTopup, 'client_request_id'> {
  batch_id: number
  wallet_id: number
  source: 'admin_topup'
  issued_at: string
  replayed: boolean
}

const silentStatuses = [400, 403, 404, 408, 409, 422, 429, 500, 501, 502, 503, 504]

export async function getBillingAdminOverview(days: number, token: string, signal: AbortSignal) {
  const response = await http.get<Resp<BillingAdminOverview>>('/billing/admin/overview', {
    params: { days }, authTokenSnapshot: token, signal, timeout: 15_000, silentStatuses,
    silentTransportError: true,
  })
  return response.data.data
}

export async function createBillingAdminWalletTopup(payload: BillingAdminWalletTopup, token: string) {
  const response = await http.post<Resp<BillingAdminWalletTopupReceipt>>('/billing/admin/wallet-topups', payload, {
    authTokenSnapshot: token, timeout: 20_000, silentStatuses, silentTransportError: true,
  })
  if (!response.data.data) throw new Error('未收到积分发放回执')
  return response.data.data
}
