import { get, post, put, del } from './http'
import type { Page } from '@/types/common'
import { getToken } from '@/utils/token'
import { ENTERPRISE_FORUM_DENIAL } from '@/utils/forumAccessCode'

const localForumErrors = [ENTERPRISE_FORUM_DENIAL]
const forumRequest = (token = getToken()) => ({ authTokenSnapshot: token, silentCodes: localForumErrors })

export type ForumPostSort = 'default' | 'newest'

export interface ForumPost {
  id: number
  detail_route: string
  user_id: number
  author_name: string
  category: string
  title: string
  view_count: number
  reply_count: number
  is_pinned: boolean
  create_time: string
  update_time: string
}

export interface ForumReply {
  id: number
  post_id: number
  user_id: number
  author_name: string
  content: string
  create_time: string
}

export interface ForumPostDetail extends ForumPost {
  content: string
  replies: ForumReply[]
}

export interface AssistResult {
  suggestion: string
  references: { title: string; source_type: string; score: number }[]
}

/** 帖子列表 */
export function getPosts(params?: Record<string, unknown>): Promise<Page<ForumPost>> {
  return get<Page<ForumPost>>('/forum/posts', params, localForumErrors, false, forumRequest())
}

/** 帖子详情 + 回复 */
export async function getPost(id: number, options: {
  recordView?: boolean
  canRecordView?: () => boolean
  onViewError?: (error: unknown) => void
} = {}): Promise<ForumPostDetail> {
  const request = forumRequest()
  const detail = await get<ForumPostDetail>(`/forum/posts/${id}`, undefined, localForumErrors, false, request)
  if (options.recordView === false || options.canRecordView?.() === false) return detail
  try {
    const viewed = await post<ForumPost>(`/forum/posts/${id}/views`, undefined, undefined, localForumErrors, false, request)
    return { ...detail, view_count: viewed.view_count }
  } catch (error) {
    // 浏览计数失败不影响详情，但仍将权限状态交给页面核对。
    options.onViewError?.(error)
    return detail
  }
}

/** 发帖 */
export function createPost(data: {
  title: string; content: string; category?: string
}): Promise<{ id: number }> {
  return post<{ id: number }>('/forum/posts', data, undefined, localForumErrors, false, forumRequest())
}

/** 编辑帖子 */
export function updatePost(id: number, data: {
  title?: string; content?: string; category?: string
}): Promise<ForumPostDetail> {
  return put<ForumPostDetail>(`/forum/posts/${id}`, data, forumRequest())
}

/** 删除帖子 */
export function deletePost(id: number): Promise<void> {
  return del<void>(`/forum/posts/${id}`, forumRequest())
}

/** 置顶/取消置顶 (管理员) */
export function pinPost(id: number, pinned: boolean): Promise<ForumPost> {
  return put<ForumPost>(`/forum/posts/${id}/pin`, { pinned }, forumRequest())
}

/** 回帖 */
export function createReply(postId: number, content: string): Promise<{ id: number }> {
  return post<{ id: number }>(`/forum/posts/${postId}/replies`, { content }, undefined, localForumErrors, false, forumRequest())
}

/** 删除回复 */
export function deleteReply(replyId: number): Promise<void> {
  return del<void>(`/forum/replies/${replyId}`, forumRequest())
}

/** 发帖助手 (RAG) */
export function assistDraft(data: { title?: string; draft: string }): Promise<AssistResult> {
  return post<AssistResult>('/forum/assist', data, undefined, localForumErrors, false, forumRequest())
}
