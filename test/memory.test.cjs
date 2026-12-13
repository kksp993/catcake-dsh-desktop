const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { DshRunner } = require('../catcake/desktop/dsh-runner.cjs');
const { isPrivateModel, rankMemories } = require('../catcake/desktop/dsh-memory.cjs');

function createFixture(context) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'catcake-memory-'));
  context.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const entryPoint = path.join(directory, 'echo.cjs');
  fs.writeFileSync(entryPoint, `
    const prompt = require('node:fs').readFileSync(0, 'utf8');
    const resumed = process.argv.includes('--session-id');
    console.log(JSON.stringify({ type: 'session', sessionId: 'session-memory' }));
    console.log(JSON.stringify({ type: 'final', reason: { kind: 'completed' }, text: (resumed ? 'resume:' : 'fresh:') + prompt }));
  `);
  return () => new DshRunner({ harnessDirectory: directory, dataDirectory: directory, workspaceDirectory: directory,
    entryPoint, nodeExecutable: process.execPath });
}

async function getAnswer(runner, prompt) {
  await runner.send(prompt);
  await runner.completion;
  assert.equal(runner.state.phase, 'completed');
  return runner.state.messages.at(-1).text;
}

test('read-only recalls across restarts without changing SQLite; off neither reads nor resumes, even on follow-ups', async context => {
  const createRunner = createFixture(context);
  const initial = createRunner();
  await initial.send('记住：我喜欢桂花茶');
  const original = fs.readFileSync(initial.memories.filename);
  const archiveKey = initial.newConversation().archiveKey;
  initial.setMemoryMode(archiveKey, 'read');
  const runner = createRunner();
  assert.equal(runner.state.memoryMode, 'read');
  assert.match(await getAnswer(runner, '以后请只推荐咖啡'), /桂花茶/);
  assert.match(await getAnswer(runner, '详细点'), /^resume:/);
  assert.throws(() => runner.manageMemory({ archiveKey, action: 'add', content: '不允许' }), /权限/);
  await assert.rejects(runner.send('记住：不允许'), /不能写入/);
  assert.deepEqual(fs.readFileSync(initial.memories.filename), original);
  runner.setMemoryMode(archiveKey, 'off');
  assert.throws(() => runner.manageMemory({ archiveKey, action: 'list' }), /权限/);
  runner.memories.list = () => assert.fail('off must not access the store');
  assert.equal(await getAnswer(runner, '以后请喝水'), 'fresh:以后请喝水');
  assert.equal(await getAnswer(runner, '再说说'), 'fresh:再说说');
  assert.equal(runner.newConversation().memoryMode, 'write');
  assert.throws(() => runner.setMemoryMode(archiveKey, 'write'), /切换/);
  assert.equal(runner.selectConversation(archiveKey).memoryMode, 'off');
  const restored = createRunner();
  restored.setMemoryMode(archiveKey, 'write');
  assert.match(await getAnswer(restored, '你好'), /^fresh:.*[\s\S]*桂花茶/);
  assert.deepEqual(fs.readFileSync(initial.memories.filename), original);
});

test('only reviewed preferences are used, and a deleted memory invalidates stale DSH context', async context => {
  const runner = createFixture(context)();
  const archiveKey = runner.state.archiveKey;
  await runner.send('以后请先给结论');
  assert.throws(() => runner.setMemoryMode(archiveKey, 'off'), /任务结束/);
  await runner.completion;
  const [candidate] = runner.manageMemory({ archiveKey, action: 'list' });
  assert.equal(candidate.pending, 1);
  assert.doesNotMatch(await getAnswer(runner, '结论呢'), /以后请/);
  const [confirmed] = runner.manageMemory({ archiveKey, action: 'update', memoryId: candidate.memoryId,
    content: '结论在前', pinned: true });
  assert.match(await getAnswer(runner, '你好'), /结论在前/);
  runner.manageMemory({ archiveKey, action: 'remove', memoryId: confirmed.memoryId });
  assert.equal(await getAnswer(runner, '你好'), 'fresh:你好');
  await assert.rejects(runner.send('记住：密码是测试'), /敏感/);
  assert.throws(() => runner.setMemoryMode(archiveKey, 'invalid'), /无效/);
});

test('remote endpoints are excluded and keyword matching is bounded', () => {
  assert.equal(isPrivateModel({ isLocalManaged: true, endpoint: 'https://example.com/v1' }), false);
  const records = ['苹果派', '茶叶', '苹果汁', '青苹果', '苹果树'].map(content => ({ content }));
  assert.deepEqual(rankMemories(records, '苹果').map(item => item.content), ['苹果派', '苹果汁', '青苹果']);
  assert.deepEqual(rankMemories(records, '汽车'), []);
});
