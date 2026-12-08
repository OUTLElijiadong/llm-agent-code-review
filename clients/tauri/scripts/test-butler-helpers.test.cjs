'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const butler = require('../workspace/prism-butler.js');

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
