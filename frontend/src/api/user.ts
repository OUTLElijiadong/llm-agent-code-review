import { get, post, del } from './http'
import type { Page } from '@/types/common'
import type { UserListItem } from '@/types/user'

export function getUsers(params?: Record<string, unknown>, token?: string | null) {
  return get<Page<UserListItem>>('/users', params, undefined, false,
    token === undefined ? undefined : { authTokenSnapshot: token, silentErrorToast: true })
}

export function resetPassword(userId: number, token?: string | null) {
  return post<{ temporary_password: string }>(`/users/${userId}/reset-password`, undefined, undefined, undefined, false,
    token === undefined ? undefined : { authTokenSnapshot: token })
}

export function toggleUserStatus(userId: number, status: number, token?: string | null) {
  return post<null>(`/users/${userId}/toggle-status`, { status }, undefined, undefined, false,
    token === undefined ? undefined : { authTokenSnapshot: token })
}

export function deleteUser(userId: number, token?: string | null) {
  return del<null>(`/users/${userId}`, token === undefined ? undefined : { authTokenSnapshot: token })
}
