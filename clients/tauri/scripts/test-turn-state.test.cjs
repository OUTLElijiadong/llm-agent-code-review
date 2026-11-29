const test = require('node:test');
const assert = require('node:assert');
const { shouldBlockRunningUpdate, shouldRetainTerminal, withoutUnconfirmed } = require('../workspace/turn-state.js');

test('unconfirmed terminal is replaced by server running', () => {
  const local = { status: 'completed', unconfirmed: true };
  assert.strictEqual(shouldBlockRunningUpdate(local), false);
  assert.strictEqual(shouldRetainTerminal(local), false);
});

test('real terminal is not overwritten by running', () => {
  const local = { status: 'completed', unconfirmed: false };
  assert.strictEqual(shouldBlockRunningUpdate(local), true);
  assert.strictEqual(shouldRetainTerminal(local), true);
});

test('cancelled always stays cancelled', () => {
  const local = { status: 'cancelled' };
  assert.strictEqual(shouldBlockRunningUpdate(local), true);
  assert.strictEqual(shouldRetainTerminal(local), true);
});

test('snapshot helper drops a stale unconfirmed flag without mutating input', () => {
  const local = { status: 'completed', unconfirmed: true, answer: '未确认' };
  const cleaned = withoutUnconfirmed(local);
  assert.strictEqual(cleaned.unconfirmed, false);
  assert.strictEqual(local.unconfirmed, true);
  assert.strictEqual(withoutUnconfirmed(null), null);
});
