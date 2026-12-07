/* 原生流错误解析：只认 Rust 约定的类型，其余整串按普通错误处理。 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.PrismStreamErrors = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  const KINDS = new Set(['network', 'timeout', 'auth', 'version', 'other', 'not_submitted']);
  function parseStreamError(raw) {
    const text = String(raw ?? '');
    const separator = text.indexOf('|');
    if (separator <= 0) return { kind: 'other', message: text };
    const kind = text.slice(0, separator);
    if (!KINDS.has(kind)) return { kind: 'other', message: text };
    return { kind, message: text.slice(separator + 1) };
  }
  function registrationNotice(message) {
    const prefix = '设备登记未完成，本次审查尚未提交。';
    const detail = message.startsWith(prefix) ? message.slice(prefix.length) : '';
    // The native registration bridge emits fixed public Chinese notices. An unexpected body stays private.
    return prefix + (/^[\p{Script=Han}，。 ]{1,64}$/u.test(detail)
      ? detail : '请稍后重新登记设备并重试。');
  }
  function runtimeFailure(error) {
    let message = (typeof error === 'string' ? error : typeof error?.message === 'string' ? error.message : '').trim();
    if (message.startsWith('{') && message.length <= 4000) {
      try {
        const field = JSON.parse(message)?.message;
        message = typeof field === 'string' ? field.trim() : '';
      } catch { message = ''; }
    }
    if (/^(?:Responses transport 调用失败[:：] *)?该模型的供应商路由或结算价格尚未确认，禁止平台计费[。]?$/.test(message)) {
      return '所选模型尚未启用积分计费，本次模型调用未发送。';
    }
    if (message.includes('平台模型调用未进入可信计费作用域')) {
      return '主站尚未为当前账号启用平台模型计费。请联系管理员确认模型服务。';
    }
    if (message.includes('商业计量已启用，但模型请求未进入可信计费作用域')) {
      return '模型服务的计费配置未就绪。请联系管理员确认模型服务。';
    }
    if (/积分不足|余额不足|insufficient_credits|insufficient_balance/i.test(message)) {
      return '当前账户可用积分不足，本次请求未能完成。请补充积分或联系管理员。';
    }
    if (/\b429\b|rate[_ ]?limit|too many requests|请求过于频繁/i.test(message)) {
      return '当前请求较为集中，触发了限流保护。请稍候再试。';
    }
    if (/finish_reason\s*=\s*length|output_truncated|输出被截断/i.test(message)) {
      return '本次回复内容过长被提前截断，可输入“继续输出”或缩小范围重试。';
    }
    // Display short public notices only. Backend exceptions can also contain provider bodies and credentials.
    if (/^[\p{Script=Han}，。！？、；：　 ]{1,180}$/u.test(message)
        && !/密钥|密码|令牌|凭据|私钥|堆栈|内部异常/.test(message)) return message;
    return '本次运行未完成。请重新读取会话，若问题持续，请联系管理员。';
  }
  return { parseStreamError, runtimeFailure, registrationNotice, KINDS };
});
