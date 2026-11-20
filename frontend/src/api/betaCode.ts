import { del, get, post } from './http'
import type {
  BetaCodePage,
  BetaCodeQuery,
  BetaInviteCode,
  GenerateBetaCodesIn,
  GenerateBetaCodesOut,
} from '@/types/betaCode'

export function generateBetaCodes(body: GenerateBetaCodesIn, token?: string | null): Promise<GenerateBetaCodesOut> {
  return post<GenerateBetaCodesOut>('/admin/beta-codes', body, undefined, undefined, false, token === undefined ? undefined : { authTokenSnapshot: token })
}

export function listBetaCodes(params: BetaCodeQuery, token?: string | null): Promise<BetaCodePage> {
  return get<BetaCodePage>('/admin/beta-codes', params, undefined, false,
    token === undefined ? undefined : { authTokenSnapshot: token, silentErrorToast: true })
}

export function revokeBetaCode(id: number, token?: string | null): Promise<BetaInviteCode> {
  return post<BetaInviteCode>(`/admin/beta-codes/${id}/revoke`, undefined, undefined, undefined, false, token === undefined ? undefined : { authTokenSnapshot: token })
}


export function deleteBetaCode(id: number, token?: string | null): Promise<{ id: number; status: string }> {
  return del(`/admin/beta-codes/${id}`, token === undefined ? undefined : { authTokenSnapshot: token })
}
