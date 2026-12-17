import assert from 'node:assert/strict';
import { test } from 'node:test';
import { requestsSlipwing, updateComputerUseActivity } from '../catcake/desktop/dsh-computer-use.cjs';
import { registerWindowsSelection } from '../runtime/qwen4-agent-harness/catcake-cua.mjs';

test('explicit Slipwing directives are distinct from questions, negations and names', () => {
  for (const prompt of ['打开测试窗口。指定使用Slipwing工具', '只用 Slipwing 操作', '请改用 `slipwing`', '/slipwing 检查窗口', 'Use Slipwing to inspect the window']) {
    assert.equal(requestsSlipwing(prompt), true, prompt);
  }
  for (const prompt of ['Slipwing 是什么？', '如何使用 Slipwing？', '请不要用Slipwing，改用 CUA', 'do not use Slipwing', '使用 SlipwingDemo', '继续']) {
    assert.equal(requestsSlipwing(prompt), false, prompt);
  }
});

const shortcut = { identifier: 'Chat', displayName: 'Chat', target: 'C:\\Apps\\Chat.exe' };
const active = { name: 'Chat', id: 'C:\\APPS\\Chat.exe', identity: null, isRunning: true };
const catalogEntry = { displayName: 'Chat', id: 'Chat', identity: null, isRunning: false };

function createFixture({ links = [shortcut], windows = [active] } = {}) {
  let dispatch;
  const scope = { on(event, listener) { assert.equal(event, 'tools/execute'); dispatch = listener; } };
  const agent = { session: { header: {} } };
  const selections = [];
  const request = (method, params) => Object.freeze({
    name: 'cua', definition: {}, agent, signal: new AbortController().signal,
    arguments: Object.freeze({ method, params: Object.freeze(params) }),
  });
  const select = selector => dispatch(request('getApp', { selector }), () => {
    selections.push(selector);
    return { isError: true, error: { message: 'APP_ACCESS_DENIED' } };
  });
  registerWindowsSelection(scope, async () => links, async (_scope, execution, method, params) => {
    assert.equal(execution.agent, agent);
    if (method === 'listApps') return { isError: false, value: windows };
    assert.equal(method, 'getApp');
    return select(params.selector);
  });
  return {
    select, selections,
    find: () => dispatch(request('findApps', { query: 'Chat' }), async () => ({
      isError: false, value: [{ ...catalogEntry, displayName: 'Chat Music', id: 'Music' }, catalogEntry],
    })),
  };
}

test('shortcut discovery and direct selection use the same live ID and propagate denial without fallback', async () => {
  const fixture = createFixture({ windows: [{ ...active, id: 'C:\\Other\\Chat.exe' }, active] });
  const found = await fixture.find();
  assert.deepEqual(found.value[0], { ...catalogEntry, id: active.id, isRunning: true });
  assert.equal(found.value[1].id, 'Music');
  assert.equal((await fixture.select('Chat')).error.message, 'APP_ACCESS_DENIED');
  assert.deepEqual(fixture.selections, [active.id]);
});

test('unverified names, ambiguous shortcuts, profile arguments and tray-only instances never auto-launch', async () => {
  for (const options of [
    { links: [] },
    { links: [{ ...shortcut, target: 'D:\\Other\\Chat.exe' }] },
    { links: [shortcut, { ...shortcut, target: 'D:\\Other\\Chat.exe' }] },
    { links: [{ ...shortcut, hasArguments: true }] },
    { links: [{ ...shortcut, running: true }], windows: [] },
  ]) {
    const fixture = createFixture(options);
    await assert.rejects(fixture.select('Chat'), /listApps/);
    assert.deepEqual(fixture.selections, []);
  }
});

test('a vanished window cannot be reopened by its path or shortcut, but can be selected once visible', async () => {
  const windows = [active];
  const fixture = createFixture({ windows });
  await fixture.find();
  windows.length = 0;
  await assert.rejects(fixture.select('Chat'), /listApps/);
  await assert.rejects(fixture.select(active.id), /listApps/);
  windows.push(active);
  await fixture.select(active.id);
  assert.deepEqual(fixture.selections, [active.id]);
});

test('cold selection uses the normal approval once per agent, even for concurrent attempts', async () => {
  const fixture = createFixture({ windows: [] });
  const results = await Promise.allSettled([fixture.select('Chat'), fixture.select('Chat')]);
  assert.equal(results.filter(result => result.status === 'rejected').length, 1);
  await assert.rejects(fixture.select(shortcut.target), /listApps/);
  assert.deepEqual(fixture.selections, ['Chat']);
  const nextAgent = createFixture({ windows: [] });
  await nextAgent.select('Chat');
  assert.deepEqual(nextAgent.selections, ['Chat']);
});

test('control timings remain distinct, redacted and ordered after out-of-order completion', () => {
  const record = { entry: {} };
  const read = { method: 'getState', readId: 1, startedAt: 120, target: { appName: 'secret' } };
  updateComputerUseActivity(record, read);
  updateComputerUseActivity(record, { ...read, readId: 2, startedAt: 130 });
  updateComputerUseActivity(record, { ...read, elapsedMs: 23 });
  assert.equal(record.entry.controlReadStartedAt, 130);
  updateComputerUseActivity(record, { method: 'screenshot' });
  assert.equal(record.entry.controlReadStartedAt, undefined);
  updateComputerUseActivity(record, { ...read, readId: 2, elapsedMs: 17800 });
  assert.equal(record.entry.toolTarget, '读取控件 23ms → 读取控件 17.8s → 截取窗口');
  assert.equal(updateComputerUseActivity(record, { ...read, readId: 3, elapsedMs: 42 }), '');
  assert.doesNotMatch(JSON.stringify(record), /secret/);
});
