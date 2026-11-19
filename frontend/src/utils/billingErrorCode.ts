export function billingErrorCode(error: unknown): unknown {
  type ErrorBody = { code?: unknown; detail?: { code?: unknown } }
  const failure = error as (ErrorBody & { response?: { data?: ErrorBody; status?: number } }) | null
  const body = failure?.response?.data ?? failure
  const code = body?.detail?.code ?? body?.code ?? failure?.response?.status
  return typeof code === 'number' && code >= 10_000 ? Math.floor(code / 100) : code
}
