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
  assert.deepEqual(plan[1], { action: 'fill', target: '搜索', value: 'approval_service', stepLabel: '填入「approval_service」' });
  assert.deepEqual(plan[2], { action: 'click', target: '任务进度中心', stepLabel: '任务进度中心' });
  assert.deepEqual(virtualCursor.parseNaturalUiPlan('这段代码有什么安全隐患？', []), []);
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
