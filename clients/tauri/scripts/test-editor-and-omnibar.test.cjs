'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  highlightLine,
  computeDiffHunks,
  applyHunkDecisions,
  extractReplacementBlock,
  mergeLineRangeReplacement,
  parseMultiFilePatchBlocks,
  computeNextFindingLine,
  splitHighlightMatches,
} = require('../workspace/prism-editor.js');
const { routeOmnibarQuery, normalizeSearchHit, normalizeFileEntry } = require('../workspace/prism-omnibar.js');

test('highlightLine tokenizes keywords, strings, comments, numbers, and function calls', () => {
  const tokens = highlightLine('const count = calcTotal("abc", 42) // note', 'js');
  assert.ok(tokens.some((t) => t.kind === 'kw' && t.text === 'const'));
  assert.ok(tokens.some((t) => t.kind === 'fn' && t.text === 'calcTotal'));
  assert.ok(tokens.some((t) => t.kind === 'str' && t.text === '"abc"'));
  assert.ok(tokens.some((t) => t.kind === 'num' && t.text === '42'));
  assert.ok(tokens.some((t) => t.kind === 'cmt' && t.text === '// note'));
});

test('computeDiffHunks and applyHunkDecisions support selective accept, reject, and identical inputs', () => {
  const oldText = ['line1', 'oldA', 'line3', 'line4', 'line5', 'line6', 'oldB', 'line8'].join('\n');
  const newText = ['line1', 'newA', 'line3', 'line4', 'line5', 'line6', 'newB', 'line8'].join('\n');
  const hunks = computeDiffHunks(oldText, newText);
  assert.equal(hunks.length, 2);

  const partial = applyHunkDecisions(oldText, hunks, {
    [hunks[0].id]: true,
    [hunks[1].id]: false,
  });
  assert.equal(partial, ['line1', 'newA', 'line3', 'line4', 'line5', 'line6', 'oldB', 'line8'].join('\n'));
  assert.equal(computeDiffHunks(oldText, oldText).length, 0);
});

test('routeOmnibarQuery and Rust WorkspaceSearchMatch / WorkspaceFileEntry normalizers match contracts', () => {
  assert.deepEqual(routeOmnibarQuery('> 新建审查').mode, 'command');
  assert.equal(routeOmnibarQuery('> 新建审查').term, '新建审查');

  assert.deepEqual(routeOmnibarQuery('/approval_service').mode, 'search');
  assert.equal(routeOmnibarQuery('/approval_service').term, 'approval_service');

  assert.deepEqual(routeOmnibarQuery('?如何开启自动运维').mode, 'butler');
  assert.equal(routeOmnibarQuery('?如何开启自动运维').term, '如何开启自动运维');

  assert.deepEqual(routeOmnibarQuery('butler').mode, 'all');

  assert.deepEqual(
    normalizeSearchHit({ path: 'backend/app/main.py', line: 42, preview: 'app.include_router(api_router)' }),
    { path: 'backend/app/main.py', line: 42, preview: 'app.include_router(api_router)' },
  );
  assert.equal(normalizeSearchHit({}), null);
  assert.equal(normalizeFileEntry({ path: 'frontend/src/App.vue', name: 'App.vue' }), 'frontend/src/App.vue');
  assert.equal(normalizeFileEntry('README.md'), 'README.md');
});

test('extractReplacementBlock and mergeLineRangeReplacement preserve surrounding lines accurately', () => {
  const fence = '说明文字：\n```ts\nconst x = 20;\nconst y = 30;\n```\n';
  const block = extractReplacementBlock(fence);
  assert.equal(block, 'const x = 20;\nconst y = 30;\n');
  const full = ['L1', 'L2', 'L3', 'L4'].join('\n');
  assert.equal(mergeLineRangeReplacement(full, 2, 3, block), ['L1', 'const x = 20;', 'const y = 30;', 'L4'].join('\n'));
});

test('parseMultiFilePatchBlocks extracts fence/heading paths, deduplicates, and blocks traversal', () => {
  const md = [
    '### 文件：`backend/app/main.py`',
    '```python',
    'print("v1")',
    '```',
    '',
    '```ts frontend/src/App.vue',
    'const ok = true;',
    '```',
    '',
    '```python backend/app/main.py',
    'print("v2")',
    '```',
    '',
    '**../etc/passwd**',
    '```txt',
    'blocked',
    '```',
    '',
    '```sh /abs/path.sh',
    'echo blocked',
    '```',
  ].join('\n');

  const parsed = parseMultiFilePatchBlocks(md);
  assert.deepEqual(parsed, [
    { path: 'backend/app/main.py', content: 'print("v2")\n' },
    { path: 'frontend/src/App.vue', content: 'const ok = true;\n' },
  ]);
});

test('computeNextFindingLine deduplicates lines and wraps forward and backward', () => {
  assert.deepEqual(computeNextFindingLine([], 10, 1), { line: 0, index: -1, total: 0 });
  const findings = [{ line: 42 }, { line: 8 }, { line: 19 }, { line: 8 }];
  assert.deepEqual(computeNextFindingLine(findings, 0, 1), { line: 8, index: 0, total: 3 });
  assert.deepEqual(computeNextFindingLine(findings, 8, 1), { line: 19, index: 1, total: 3 });
  assert.deepEqual(computeNextFindingLine(findings, 42, 1), { line: 8, index: 0, total: 3 });
  assert.deepEqual(computeNextFindingLine(findings, 8, -1), { line: 42, index: 2, total: 3 });
  assert.deepEqual(computeNextFindingLine(findings, 30, -1), { line: 19, index: 1, total: 3 });
});

test('splitHighlightMatches performs case-insensitive segmentation without regex pitfalls', () => {
  assert.deepEqual(splitHighlightMatches('const authToken = auth_token;', 'AUTH'), [
    { text: 'const ', hit: false },
    { text: 'auth', hit: true },
    { text: 'Token = ', hit: false },
    { text: 'auth', hit: true },
    { text: '_token;', hit: false },
  ]);
  assert.deepEqual(splitHighlightMatches('foo[bar](baz)', '[bar]'), [
    { text: 'foo', hit: false },
    { text: '[bar]', hit: true },
    { text: '(baz)', hit: false },
  ]);
  assert.deepEqual(splitHighlightMatches('abc', ''), [{ text: 'abc', hit: false }]);
});
