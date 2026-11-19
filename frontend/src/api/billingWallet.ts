import http, { type Resp } from './http'

export type WalletSubscription =
  | { product: 'reviewer_month'; quantity: number; enterprise_id?: never; enterprise_name?: never }
  | { product: 'enterprise_renew'; quantity: number; enterprise_id: number; enterprise_name?: never }
  | { product: 'enterprise_create'; quantity: number; enterprise_id?: never; enterprise_name: string }

export interface WalletSubscriptionQuote {
  product: WalletSubscription['product']
  quantity: number
  enterprise_id: number | null
  enterprise_name?: string | null
  pricing_version: string
  amount_milli: number
  available_milli: number
}

export type WalletSubscriptionPurchase = WalletSubscription & {
  client_request_id: string
  expected_pricing_version: string
  expected_amount_milli: number
}

export interface WalletSubscriptionReceipt {
  order_no: string
  status: string
  payment_status: string
  channel: 'wallet'
  quantity: number
  product: WalletSubscription['product']
  amount_fen: number
  amount_milli: number
  pricing_version: string
  enterprise_id: number | null
  starts_at: string
  ends_at: string
  created_at: string
}

export interface WalletAutoRenewalAttempt {
  status: 'paid' | 'price_limit' | 'insufficient_balance'
  at: string
  order_no: string | null
  order_status: 'paid' | 'refunded' | null
}

export interface WalletAutoRenewal {
  enabled: boolean
  quantity: number | null
  max_amount_milli: number | null
  authorized_at?: string | null
  revoked_at?: string | null
  last_attempt?: WalletAutoRenewalAttempt | null
}

export type WalletAutoRenewalUpdate = { enterprise_id?: number } & (
  | { enabled: true; quantity: number; max_amount_milli: number }
  | { enabled: false }
)

export interface WalletGrantRecord {
  id: string
  amount_milli: string
  created_at: string
}

export interface WalletGrantHistory {
  items: WalletGrantRecord[]
  next_before_id: string | null
}

const basePath = '/billing/wallet/subscriptions'
const requestConfig = (authTokenSnapshot: string | null) => ({
  authTokenSnapshot,
  silentStatuses: [400, 403, 404, 409, 422, 500, 502, 503, 504],
  silentTransportError: true,
})

export async function quoteWalletSubscription(input: WalletSubscription, token: string | null): Promise<WalletSubscriptionQuote> {
  const response = await http.post<Resp<WalletSubscriptionQuote>>(`${basePath}/quote`, input, requestConfig(token))
  return response.data.data as WalletSubscriptionQuote
}

export async function buyWalletSubscription(input: WalletSubscriptionPurchase, token: string | null): Promise<WalletSubscriptionReceipt> {
  const response = await http.post<Resp<WalletSubscriptionReceipt>>(`${basePath}/purchase`, input, requestConfig(token))
  return response.data.data as WalletSubscriptionReceipt
}

export async function getWalletAutoRenewal(enterpriseId: number | null, token: string | null): Promise<WalletAutoRenewal> {
  const response = await http.get<Resp<WalletAutoRenewal>>(`${basePath}/auto-renewal`, {
    ...requestConfig(token),
    params: enterpriseId === null ? undefined : { enterprise_id: enterpriseId },
  })
  return response.data.data as WalletAutoRenewal
}

export async function updateWalletAutoRenewal(input: WalletAutoRenewalUpdate, token: string | null): Promise<WalletAutoRenewal> {
  const response = await http.put<Resp<WalletAutoRenewal>>(`${basePath}/auto-renewal`, input, requestConfig(token))
  return response.data.data as WalletAutoRenewal
}

export async function getWalletGrantHistory(
  enterpriseId: number | null, beforeId: string | null, token: string | null, signal: AbortSignal,
): Promise<WalletGrantHistory> {
  const response = await http.get<Resp<WalletGrantHistory>>('/billing/wallet/grants', {
    ...requestConfig(token), signal, timeout: 15_000,
    params: { enterprise_id: enterpriseId ?? undefined, before_id: beforeId ?? undefined },
  })
  const history = response.data.data
  if (!history || !Array.isArray(history.items)) throw new Error('未收到到账记录')
  return history
}
