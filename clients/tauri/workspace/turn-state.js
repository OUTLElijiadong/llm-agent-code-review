/* 本地回合与服务端结果合并的纯规则；不依赖 DOM。 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.PrismTurnState = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  const TERMINAL = new Set(['completed', 'failed', 'cancelled']);

  function shouldBlockRunningUpdate(previous) {
    if (!previous) return false;
    if (previous.status === 'cancelled') return true;
    return TERMINAL.has(previous.status) && !previous.unconfirmed;
  }

  function shouldRetainTerminal(previous) {
    return Boolean(previous && TERMINAL.has(previous.status) && !previous.unconfirmed);
  }

  function withoutUnconfirmed(turn) {
    if (!turn) return turn;
    return { ...turn, unconfirmed: false };
  }

  return { TERMINAL, shouldBlockRunningUpdate, shouldRetainTerminal, withoutUnconfirmed };
});
