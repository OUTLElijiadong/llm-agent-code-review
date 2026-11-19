import { tokenFingerprint } from './sessionFingerprint'

const prefix = 'prism:enterprise-mention:'

export interface MentionReceipt {
  clientId: string
  messageKey: string
  groupId: number | null
}

interface StoredReceipt extends MentionReceipt {
  session: string
}

function roomPrefix(accountId: number, enterpriseId: number, conversationId: number) {
  return [prefix + accountId, enterpriseId, conversationId, ''].join(':')
}

function keysStartingWith(start: string): string[] {
  const keys: string[] = []
  for (let i = 0; i < sessionStorage.length; i++) {
    const key = sessionStorage.key(i)
    if (key?.startsWith(start)) keys.push(key)
  }
  return keys
}

export function rememberMentionReceipt(
  accountId: number, enterpriseId: number, conversationId: number, token: string | null, receipt: MentionReceipt,
) {
  try {
    const record: StoredReceipt = { ...receipt, session: tokenFingerprint(token ?? '') }
    sessionStorage.setItem(roomPrefix(accountId, enterpriseId, conversationId) + receipt.clientId, JSON.stringify(record))
  } catch { /* 正常发送在浏览器禁用存储时仍可继续。 */ }
}

export function mentionReceipts(
  accountId: number, enterpriseId: number, conversationId: number, token: string | null,
): MentionReceipt[] {
  const start = roomPrefix(accountId, enterpriseId, conversationId)
  const receipts: MentionReceipt[] = []
  try {
    for (const key of keysStartingWith(start)) {
      try {
        const stored = JSON.parse(sessionStorage.getItem(key) || 'null') as Partial<StoredReceipt> | null
        if (stored?.session === tokenFingerprint(token ?? '') && typeof stored.clientId === 'string'
          && stored.clientId.length > 0 && stored.clientId.length <= 80 && key === start + stored.clientId
          && typeof stored.messageKey === 'string'
          && stored.messageKey.startsWith(['prism:pending-message', accountId, enterpriseId, conversationId, ''].join(':'))
          && (stored.groupId === null || Number.isSafeInteger(stored.groupId))) {
          receipts.push({ clientId: stored.clientId, messageKey: stored.messageKey, groupId: stored.groupId ?? null })
        }
      } catch { /* 可继续恢复此会话的其他记录。 */ }
    }
  } catch { /* 存储不可用时没有跨页面回执。 */ }
  return receipts
}

export function forgetMentionReceipt(accountId: number, enterpriseId: number, conversationId: number, clientId: string) {
  try { sessionStorage.removeItem(roomPrefix(accountId, enterpriseId, conversationId) + clientId) }
  catch { /* 清理失败不影响服务端幂等。 */ }
}

export function pruneMentionReceipts(
  accountId: number, remove: (enterpriseId: number, groupId: number | null) => boolean,
) {
  try {
    for (const key of keysStartingWith(prefix + accountId + ':')) {
      try {
        const enterpriseId = Number(key.split(':')[3])
        const receipt = JSON.parse(sessionStorage.getItem(key) || 'null') as Partial<StoredReceipt> | null
        if (remove(enterpriseId, receipt?.groupId ?? null)) sessionStorage.removeItem(key)
      } catch { sessionStorage.removeItem(key) }
    }
  } catch { /* 存储不可用时仍以服务端房间权限为准。 */ }
}
