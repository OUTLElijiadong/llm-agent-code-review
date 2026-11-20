import { get, put, post } from './http'

export interface UserProfile {
  user_id: number
  hobbies: string
  goals: string
  tech_stack: string
  focus_areas: string[]
  preferred_language: string
  experience_level: string
  auto_learn: boolean
  derived_summary: string
  derived_stats: Record<string, unknown>
  last_learned_at?: string | null
  should_prompt?: boolean
  preference_prompted?: number
  preference_prompted_at?: string | null
  update_time?: string | null
}

/** 获取本人画像 */
export function getProfile(authTokenSnapshot?: string | null): Promise<UserProfile> {
  const options = authTokenSnapshot === undefined ? undefined : { authTokenSnapshot, silentErrorToast: true }
  return get<UserProfile>('/me/profile', undefined, undefined, false, options)
}

/** 更新本人显式画像 */
export function updateProfile(data: Partial<{
  hobbies: string
  goals: string
  tech_stack: string
  focus_areas: string[]
  preferred_language: string
  experience_level: string
  auto_learn: boolean
  preference_prompted: 1 | 2
  clear_learned: boolean
}>, authTokenSnapshot?: string | null): Promise<UserProfile> {
  const options = authTokenSnapshot === undefined ? undefined : { authTokenSnapshot, silentErrorToast: true }
  return put<UserProfile>('/me/profile', data, options)
}

/** 触发隐式学习(从行为重新推断画像) */
export function relearnProfile(authTokenSnapshot?: string | null): Promise<UserProfile> {
  const options = authTokenSnapshot === undefined ? undefined : { authTokenSnapshot, silentErrorToast: true }
  return post<UserProfile>('/me/profile/relearn', undefined, undefined, undefined, false, options)
}

/** 上报小菱偏好询问结果(1=已答 2=跳过) */
export function markPreferencePrompted(state: 1 | 2): Promise<UserProfile> {
  return post<UserProfile>('/me/profile/preference-prompted', { state })
}
