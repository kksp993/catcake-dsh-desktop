import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseSkydiveTarget } from '../catcake/desktop/dsh-computer-use.cjs';
import { createSkydiveGate } from '../runtime/qwen4-agent-harness/openskydive/desktop.mjs';

test('only an explicit desktop command with one process name selects Open Skydive', () => {
  assert.equal(parseSkydiveTarget('/skydive Notepad.exe test'), 'notepad');
  assert.equal(parseSkydiveTarget('explain /skydive notepad'), '');
  for (const prompt of ['/skydive', '/skydive notepad', '/skydive --fake test', '/skydive C:\\app.exe test']) {
    assert.throws(() => parseSkydiveTarget(prompt));
  }
});

test('Open Skydive filters unreviewable commands and never reuses consent', async () => {
  const prompts = [];
  const gate = createSkydiveGate({ userQuestions: { async ask({ questions: [question] }) {
    prompts.push(question.detail);
    return { answers: [{ id: question.id, selected: [prompts.length <= 2 ? 'Allow once' : 'Deny'] }] };
  } } }, 'fixture');
  const invoke = (operation, parameters, origin = 'desktop') => gate({
    name: `mcp__openskydive__openskydive_${operation}`, arguments: parameters,
    agent: { session: { header: { origin } } }, signal: new AbortController().signal,
  }, () => 'dispatched');
  assert.equal((await invoke('observe', {}, 'subagent')).kind, 'deny');
  assert.equal((await invoke('set_mode', { mode: 'drive' })).kind, 'deny');
  for (const lines of [['open "Mail"'], ['type "a\nb"'], ['press ctrl+v'], Array(6).fill('click 1 2')]) {
    assert.equal((await invoke('act', { lines })).kind, 'deny');
  }
  assert.equal(prompts.length, 0);
  assert.equal(await invoke('observe', {}), 'dispatched');
  const batch = { lines: ['click 10 20', 'type "test"'] };
  assert.equal(await invoke('act', batch), 'dispatched');
  assert.ok(prompts[1].endsWith(batch.lines.join('\n')));
  assert.equal((await invoke('act', batch)).kind, 'deny');
  assert.equal((await invoke('observe', {})).kind, 'deny');
  assert.equal(prompts.length, 3);
});
