const test = require('node:test');
const assert = require('node:assert/strict');
const pinyin = require('../workspace/prism-pinyin.js');

test('pinyin initials match Chinese command palette labels cleanly', () => {
  assert.equal(pinyin.initials('审查报告'), 'scbg');
  assert.equal(pinyin.initials('任务进度'), 'rwjd');
  assert.equal(pinyin.initials('问题追踪'), 'wtzz');

  assert.ok(pinyin.matchScore('scbg', '审查报告') > 0);
  assert.ok(pinyin.matchScore('rwjd', '任务进度') > 0);
  assert.ok(pinyin.matchScore('wtzz', '问题追踪') > 0);
  assert.ok(pinyin.matchScore('qjs', '工作区全局搜索') > 0);
  assert.equal(pinyin.matchScore('zzzzzz', '审查报告'), 0);
});

test('frecency ranking promotes recently and frequently visited sections', () => {
  const now = Date.now();
  const items = [
    { key: 'projects', title: '云端项目' },
    { key: 'reports', title: '审查报告' },
    { key: 'issues', title: '问题追踪' },
  ];
  const frecencyMap = {
    issues: { count: 8, lastUsed: now - 1000 },
    projects: { count: 1, lastUsed: now - 20 * 86400000 },
  };
  const ranked = pinyin.rankWithFrecency(items, '', frecencyMap);
  assert.deepEqual(ranked.map((x) => x.key), ['issues', 'projects', 'reports']);

  const queried = pinyin.rankWithFrecency(items, 'scbg', frecencyMap);
  assert.equal(queried.length, 1);
  assert.equal(queried[0].key, 'reports');
});
