const test = require('node:test');
const assert = require('node:assert/strict');
const { createNavHistoryStack } = require('../workspace/prism-page-host.js');

test('nav history stack steps back, forward, deduplicates, and clears forward on branch', () => {
  const stack = createNavHistoryStack(10);
  assert.equal(stack.canStepBack(), false);
  assert.equal(stack.canStepForward(), false);

  assert.equal(stack.push('home', 'projects'), true);
  assert.equal(stack.push('projects', 'reports'), true);
  // Ignores self-navigation and deduplicates adjacent source key
  assert.equal(stack.push('projects', 'projects'), false);
  stack.push('projects', 'issues');
  assert.deepEqual(stack.snapshot().back, ['home', 'projects']);

  assert.equal(stack.stepBack('reports', () => true), 'projects');
  assert.equal(stack.canStepForward(), true);
  assert.deepEqual(stack.snapshot().forward, ['reports']);

  // Branching from 'projects' pushes 'projects' -> 'tasks' and clears forward stack
  assert.equal(stack.push('projects', 'tasks'), true);
  assert.equal(stack.canStepForward(), false);

  assert.equal(stack.stepBack('tasks', () => true), 'projects');
  assert.equal(stack.stepForward('projects', () => true), 'tasks');
  assert.equal(stack.canStepForward(), false);
});

test('nav history stack respects suppression and skips failing targets', () => {
  const stack = createNavHistoryStack(2);
  stack.push('a', 'b');
  stack.push('b', 'c');
  stack.push('c', 'd');
  // Limit=2 drops oldest 'a'
  assert.deepEqual(stack.snapshot().back, ['b', 'c']);

  // Skips 'c' when resolver returns false, falls back to 'b'
  const landed = stack.stepBack('d', (key) => key !== 'c');
  assert.equal(landed, 'b');

  stack.suppressNext('b');
  assert.equal(stack.push('x', 'b'), false);
});
