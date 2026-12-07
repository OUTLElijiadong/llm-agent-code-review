export interface HumanizedUserError {
  message: string
  nextAction?: string
}

interface ErrorPatternRule {
  pattern: RegExp
  message: string
  nextAction: string
}

const ERROR_RULES: readonly ErrorPatternRule[] = [
  {
    pattern: /平台模型调用未进入可信计费作用域|商业计量已启用，但模型请求未进入可信计费作用域/,
    message: '模型计费服务尚未就绪，本次请求未发送。',
    nextAction: '请联系管理员确认费率目录与计费开关配置。',
  },
  {
    pattern: /该模型的供应商路由或结算价格尚未确认|模型价格来源未完成核验|模型中英文价格或汇率来源/,
    message: '当前模型的计费价格尚未生效，暂时无法发起调用。',
    nextAction: '请联系管理员在费率目录中审批并启用最新费率。',
  },
  {
    pattern: /积分不足|余额不足|insufficient_credits|insufficient_balance/i,
    message: '当前账户可用积分不足，未能完成本次请求。',
    nextAction: '请前往钱包补充积分包，或联系管理员调整额度。',
  },
  {
    pattern: /\b429\b|rate[_ ]?limit|too many requests|请求过于频繁/i,
    message: '当前请求较集中，已触发限流保护。',
    nextAction: '请等待 10～30 秒后点击「重试」。',
  },
  {
    pattern: /finish_reason\s*=\s*length|output_truncated|输出被截断/i,
    message: '本次回复内容过长，生成被提前截断。',
    nextAction: '可发送「继续输出剩余部分」，或缩小范围后重试。',
  },
  {
    pattern: /^(?:network error|failed to fetch|load failed|err_network)$/i,
    message: '网络连接暂时中断，未能收到服务端响应。',
    nextAction: '请检查网络状态后点击「重试」。',
  },
  {
    pattern: /\btimeout\b|\beconnaborted\b|timeout of \d+ms exceeded|请求超时/i,
    message: '本次处理耗时较长，连接已超时。',
    nextAction: '请先点击「重试」，或刷新确认后台是否已完成。',
  },
]

/**
 * 将后端计费校验、网络和限流等偏技术报错翻译为普通用户可理解的中文提示与下一步建议。
 */
export function humanizeUserError(rawMessage: string, existingNextAction?: string): HumanizedUserError {
  const trimmed = String(rawMessage ?? '').trim()
  const preservedNext = typeof existingNextAction === 'string' && existingNextAction.trim()
    ? existingNextAction.trim()
    : undefined
  for (const rule of ERROR_RULES) {
    if (rule.pattern.test(trimmed)) {
      return {
        message: rule.message,
        nextAction: preservedNext ?? rule.nextAction,
      }
    }
  }
  return {
    message: trimmed || '操作未完成，请稍后重试。',
    nextAction: preservedNext,
  }
}
