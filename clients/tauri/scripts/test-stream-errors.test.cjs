const test = require('node:test');
const assert = require('node:assert');
const { parseStreamError } = require('../workspace/stream-errors.js');

test('recognises the five structured kinds', () => {
  for (const kind of ['network', 'timeout', 'auth', 'version', 'other']) {
    assert.deepStrictEqual(parseStreamError(`${kind}|失败`), { kind, message: '失败' });
  }
});

test('ordinary text containing a pipe stays whole and becomes other', () => {
  assert.deepStrictEqual(parseStreamError('数据库连接失败 | 请重试'), {
    kind: 'other',
    message: '数据库连接失败 | 请重试',
  });
});

test('unknown prefix is not trusted', () => {
  assert.deepStrictEqual(parseStreamError('weird|message'), {
    kind: 'other', message: 'weird|message',
  });
});
