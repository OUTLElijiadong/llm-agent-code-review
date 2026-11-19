export const ENTERPRISE_FORUM_DENIAL = 40346

export function forumErrorCode(error: unknown): number | undefined {
  const failure = error as {
    code?: unknown
    response?: { status?: number; data?: { code?: unknown } }
  } | null
  return [failure?.response?.data?.code, failure?.code, failure?.response?.status]
    .find((code): code is number => typeof code === 'number')
}

export function isForumForbidden(code: number | undefined): boolean {
  return code === 403 || (code !== undefined && code >= 40300 && code < 40400)
}
