'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const butler = require('../workspace/prism-butler.js');
const virtualCursor = require('../workspace/prism-virtual-cursor.js');

test('sanitizePrefs clamps invalid values, strips control chars, and limits custom_note', () => {
  const longNote = 'line1\nline2\t' + 'x'.repeat(250);
  const cleaned = butler.sanitizePrefs({
    reply_style: 'invalid_style',
    review_focus: 'performance',
    cursor_mode: 'guided',
    autonomy_level: 'L9',
    custom_note: longNote,
  });
  assert.equal(cleaned.reply_style, 'concise');
  assert.equal(cleaned.review_focus, 'performance');
  assert.equal(cleaned.cursor_mode, 'guided');
  assert.equal(cleaned.autonomy_level, 'L1');
  assert.equal(cleaned.custom_note.includes('\n'), false);
  assert.equal(cleaned.custom_note.length, 200);
});

test('getBackendPrefs strictly exposes only the 4 AgentPageContext.butler_prefs fields', () => {
  const payload = butler.getBackendPrefs({
    reply_style: 'coach',
    review_focus: 'security',
    cursor_mode: 'silent',
    autonomy_level: 'L2',
    custom_note: 'Focus on SQL injection',
    extra_field: 'must_be_dropped',
  });
  assert.deepEqual(Object.keys(payload).sort(), [
    'cursor_mode',
    'custom_note',
    'reply_style',
    'review_focus',
  ]);
  assert.equal(Object.hasOwn(payload, 'autonomy_level'), false);
  assert.equal(Object.hasOwn(payload, 'extra_field'), false);
  assert.equal(payload.reply_style, 'coach');
  assert.equal(payload.review_focus, 'security');
});

test('formatTranscriptMarkdown formats user prompts, assistant replies, and tool steps', () => {
  const md = butler.formatTranscriptMarkdown([
    {
      user_text: '/audit-changes',
      answer: '已检查 2 个改动文件，无高危风险。',
      tool_calls: [{ name: 'workspace_git_status', status: 'completed', summary: 'main branch' }],
    },
  ], { title: '测试记录', exportedAt: '2026-12-08T00:00:00Z', workspace: 'demo-repo' });
  assert.match(md, /# 测试记录/);
  assert.match(md, /工作区：demo-repo/);
  assert.match(md, /## 我/);
  assert.match(md, /## 小菱/);
  assert.match(md, /workspace_git_status/);
});

test('extractSearchKeywords extracts paths, identifiers, and domain terms cleanly', () => {
  const kws = butler.extractSearchKeywords('帮我排查 backend/app/main.py 中的 auth_token 校验问题');
  assert.ok(kws.includes('backend/app/main.py'));
  assert.ok(kws.includes('auth_token'));
  assert.ok(kws.length <= 4);
});

test('parseNaturalUiPlan breaks multi-step UI command into click and fill steps', () => {
  const plan = virtualCursor.parseNaturalUiPlan(
    '打开全部分区然后搜索「approval_service」接着打开任务进度',
    [['任务进度', '任务进度中心']],
  );
  assert.equal(plan.length, 3);
  assert.deepEqual(plan[0], { action: 'click', target: '全部分区', stepLabel: '全部分区' });
  assert.deepEqual(plan[1], { action: 'fill', target: '搜索', value: 'approval_service', submit: true, stepLabel: '填入「approval_service」' });
  assert.deepEqual(plan[2], { action: 'click', target: '任务进度中心', stepLabel: '任务进度中心' });
  assert.deepEqual(virtualCursor.parseNaturalUiPlan('这段代码有什么安全隐患？', []), []);
  const forumPlan = virtualCursor.parseNaturalUiPlan('帮我打开论坛', [['论坛', '开发者社区论坛|企业内部论坛']]);
  assert.deepEqual(forumPlan, [{ action: 'click', target: '开发者社区论坛|企业内部论坛', stepLabel: '开发者社区论坛' }]);
});

test('parseNaturalUiPlan accepts polite leads, enumeration targets and marks search submits', () => {
  assert.deepEqual(
    virtualCursor.parseNaturalUiPlan('请帮我打开钱包'),
    [{ action: 'click', target: '钱包', stepLabel: '钱包' }],
  );
  assert.deepEqual(
    virtualCursor.parseNaturalUiPlan('打开审查报告中心、钱包与积分账单'),
    [
      { action: 'click', target: '审查报告中心', stepLabel: '审查报告中心' },
      { action: 'click', target: '钱包与积分账单', stepLabel: '钱包与积分账单' },
    ],
  );
  const fillPlan = virtualCursor.parseNaturalUiPlan('打开云端项目列表，然后搜索 demo');
  assert.equal(fillPlan[1].action, 'fill');
  assert.equal(fillPlan[1].submit, true);
  const inputPlan = virtualCursor.parseNaturalUiPlan('在任务名称输入 演示任务');
  assert.equal(inputPlan[0].action, 'fill');
  assert.equal(inputPlan[0].submit, false);
});

test('resolveAliasTarget prefers the longest alias so 报告模板 is not stolen by 报告', () => {
  const aliases = [
    ['报告', '审查报告中心'],
    ['报告模板', '报告模板'],
    ['审批', '治理与审批中心'],
    ['Agent 资产审批', 'Agent 资产审批'],
  ];
  assert.equal(virtualCursor.resolveAliasTarget('报告模板', aliases), '报告模板');
  assert.equal(virtualCursor.resolveAliasTarget('Agent 资产审批', aliases), 'Agent 资产审批');
  assert.equal(virtualCursor.resolveAliasTarget('报告中心', aliases), '审查报告中心');
});

test('parseVerifyCommand splits runner, optional subdir, and filter cleanly', () => {
  assert.deepEqual(butler.parseVerifyCommand('pytest backend test_ops'), {
    runner: 'pytest',
    subdir: 'backend',
    filter: 'test_ops',
  });
  assert.deepEqual(butler.parseVerifyCommand('cargo_test desktop'), {
    runner: 'cargo_test',
    subdir: '',
    filter: 'desktop',
  });
  assert.deepEqual(butler.parseVerifyCommand(''), {
    runner: '',
    subdir: '',
    filter: '',
  });
  assert.deepEqual(butler.parseVerifyCommand('detect'), {
    runner: 'detect',
    subdir: '',
    filter: '',
  });
  assert.deepEqual(butler.parseVerifyCommand('cargo_test clients/tauri/src-tauri'), {
    runner: 'cargo_test',
    subdir: 'clients/tauri/src-tauri',
    filter: '',
  });
});

test('extractAtMentions parses @current-file, @git-diff, and relative paths while skipping emails and traversal', () => {
  const res = butler.extractAtMentions(
    '请结合 @current-file 和 @backend/app/services/auth.py、@git-diff 排查 user@example.com 以及 @../etc/passwd',
  );
  assert.deepEqual(res, [
    { raw: '@current-file', kind: 'current', value: 'current-file' },
    { raw: '@backend/app/services/auth.py', kind: 'file', value: 'backend/app/services/auth.py' },
    { raw: '@git-diff', kind: 'git', value: 'git-diff' },
  ]);
});

test('computeMatchReadWindow centers around matched lines and clamps cleanly', () => {
  assert.deepEqual(butler.computeMatchReadWindow([], 500, 35), { startLine: 1, endLine: 110 });
  assert.deepEqual(butler.computeMatchReadWindow([180, 192, 200], 500, 35), { startLine: 157, endLine: 227 });
  assert.deepEqual(butler.computeMatchReadWindow([10], 40, 35), { startLine: 1, endLine: 40 });
});

test('classifyNaturalLocalIntent detects verify, git audit, and deep codex queries conservatively', () => {
  assert.equal(butler.classifyNaturalLocalIntent('帮我运行一下本地单元测试'), 'verify');
  assert.equal(butler.classifyNaturalLocalIntent('请审查一下本次 Git 未提交改动'), 'audit_changes');
  assert.equal(butler.classifyNaturalLocalIntent('为什么 token_refresh 在哪一行会报错？'), 'codex');
  assert.equal(butler.classifyNaturalLocalIntent('你好，介绍一下 Prism'), 'none');
  assert.equal(butler.classifyNaturalLocalIntent('/codex foo'), 'none');
});
