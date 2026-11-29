const test = require('node:test');
const assert = require('node:assert');
const { actionsFor } = require('../workspace/approval-actions.js');

test('admin sees actionable buttons but not protected', () => {
  const actionable = actionsFor({ approval_group: 'actionable' }, { role: 'admin' });
  assert.deepStrictEqual([actionable.showApprove, actionable.showReject], [true, true]);
  assert.strictEqual(actionable.badge, '待审批');
  const protectedItem = actionsFor({ approval_group: 'protected' }, { role: 'admin' });
  assert.deepStrictEqual([protectedItem.showApprove, protectedItem.showReject], [false, false]);
  assert.strictEqual(protectedItem.badge, '重大操作 · 需最高管理员审批');
});

test('super admin sees protected buttons; session-bound never gets buttons', () => {
  const protectedItem = actionsFor({ approval_group: 'protected' }, { role: 'super_admin' });
  assert.deepStrictEqual([protectedItem.showApprove, protectedItem.showReject], [true, true]);
  const session = actionsFor({ approval_group: 'needs_session' }, { role: 'super_admin' });
  assert.deepStrictEqual([session.showApprove, session.showReject], [false, false]);
  assert.strictEqual(session.note, '请回原会话处理');
});

test('regular user gets no decision buttons', () => {
  const actions = actionsFor({ approval_group: 'actionable' }, { role: 'user' });
  assert.deepStrictEqual([actions.showApprove, actions.showReject], [false, false]);
});

test('admin sees a protected explanation without decision buttons', () => {
  const protectedItem = actionsFor({ approval_group: 'protected' }, { role: 'admin' });
  assert.strictEqual(protectedItem.note, '需最高管理员处理');
});

test('overview alone does not grant super-admin treatment', () => {
  const actions = actionsFor({ approval_group: 'protected' }, { role: 'admin', overview: true });
  assert.deepStrictEqual([actions.showApprove, actions.showReject], [false, false]);
  assert.strictEqual(actions.badge, '重大操作 · 需最高管理员审批');
});
