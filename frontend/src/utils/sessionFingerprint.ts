/**
 * 返回仅用于识别当前登录会话的短指纹；不保存认证令牌，也不承担授权用途。
 */
export function tokenFingerprint(token: string): string {
  let hash = 2166136261
  for (let index = 0; index < token.length; index += 1) {
    hash ^= token.charCodeAt(index)
    hash = Math.imul(hash, 16777619)
  }
  return (hash >>> 0).toString(36)
}
