/* 原生流错误解析：只认 Rust 约定的五个类型，其余整串按普通错误处理。 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.PrismStreamErrors = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  const KINDS = new Set(['network', 'timeout', 'auth', 'version', 'other']);
  function parseStreamError(raw) {
    const text = String(raw ?? '');
    const separator = text.indexOf('|');
    if (separator <= 0) return { kind: 'other', message: text };
    const kind = text.slice(0, separator);
    if (!KINDS.has(kind)) return { kind: 'other', message: text };
    return { kind, message: text.slice(separator + 1) };
  }
  return { parseStreamError, KINDS };
});
