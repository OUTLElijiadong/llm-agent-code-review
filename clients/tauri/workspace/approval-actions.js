/* 原生审批按钮的纯展示规则；后端仍是权限边界。 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.PrismApprovalActions = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  const GROUPS = new Set(['actionable', 'protected', 'needs_session']);

  function groupOf(item) {
    const group = String(item?.approval_group || 'actionable');
    return GROUPS.has(group) ? group : 'actionable';
  }

  function isSuper(rights) {
    return rights?.role === 'super_admin' || rights?.is_super_admin === true || rights?.overview === true;
  }

  function isAdmin(rights) {
    return rights?.role === 'admin' || isSuper(rights);
  }

  function canShowDecision(group, superAdmin, admin = true) {
    if (!admin) return false;
    if (group === 'actionable') return true;
    if (group === 'protected') return Boolean(superAdmin);
    return false;
  }

  function badgeText(group, superAdmin) {
    if (superAdmin || group === 'protected') return '重大操作 · 需最高管理员审批';
    return '待审批';
  }

  function actionsFor(item, rights) {
    const group = groupOf(item);
    const superAdmin = isSuper(rights);
    const canDecide = canShowDecision(group, superAdmin, isAdmin(rights));
    return {
      group,
      canDecide,
      showApprove: canDecide,
      showReject: canDecide,
      note: group === 'needs_session'
        ? '请回原会话处理'
        : (group === 'protected' && !superAdmin ? '需最高管理员处理' : ''),
      badge: badgeText(group, superAdmin),
    };
  }

  return { groupOf, isSuper, canShowDecision, badgeText, actionsFor };
});
