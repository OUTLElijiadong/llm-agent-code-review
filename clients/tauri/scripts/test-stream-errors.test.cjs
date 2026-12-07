const test = require('node:test');
const assert = require('node:assert');
const { parseStreamError, registrationNotice } = require('../workspace/stream-errors.js');

test('recognises the structured kinds including the pre-submission failure', () => {
  for (const kind of ['network', 'timeout', 'auth', 'version', 'other', 'not_submitted']) {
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

test('registration notices keep known device-token errors public and discard diagnostic bodies', () => {
  const prefix = '设备登记未完成，本次审查尚未提交。';
  assert.equal(registrationNotice(prefix + '主站没有返回设备令牌。'), prefix + '主站没有返回设备令牌。');
  assert.equal(registrationNotice(prefix + 'raw token=abc'), prefix + '请稍后重新登记设备并重试。');
});
