const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { sourcePosition, matchesProject } = require('../workspace/report-navigation.js');

test('matches current and legacy workspaces without accepting a different bound directory', () => {
  assert.equal(matchesProject({workspace: 'demo', workspace_sha256: 'one'}, {label: 'demo', identity: 'two'}), false);
  assert.equal(matchesProject({workspace: 'old', workspace_sha256: 'one'}, {label: 'renamed', identity: 'one'}), true);
  assert.equal(matchesProject({workspace: 'demo'}, {label: 'demo', identity: 'two'}), true);
  assert.equal(matchesProject({workspace: 'old'}, {label: 'other'}), false);
});

test('verifies original bytes and locates textarea offsets across newline styles', async () => {
  const source = '首行\r\n第二行🙂\r结尾';
  const digest = createHash('sha256').update(source).digest('hex');
  assert.deepEqual(await sourcePosition(source, digest, 2), {start: 3, end: 8});
  assert.equal(await sourcePosition(source + 'x', digest, 2), null);
  assert.equal(await sourcePosition(source, '', 2), null);
  assert.equal(await sourcePosition(source, digest, 0), null);
  assert.equal(await sourcePosition(source, digest, 4), null);
});
