'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { pathToFileURL } = require('node:url');
const { setTimeout: delay } = require('node:timers/promises');
const { Script } = require('node:vm');

const { DshRunner } = require('../catcake/desktop/dsh-runner.cjs');
const { MobileBridge } = require('../catcake/desktop/mobile-bridge.cjs');
const {
  extractDshSessionTurns,
  readDshSessionSnapshot,
  rewindDshSession,
  resolveTurnSpan,
  isLocalOnlyTurn,
  countLegacyDshTurns,
} = require('../catcake/desktop/dsh-recall.cjs');

function createFixture(context, behavior) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'catcake-recall-'));
  context.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const entryPoint = path.join(directory, 'fixture.cjs');
  fs.writeFileSync(
    entryPoint,
    `let stdinText = ''; process.stdin.setEncoding('utf8'); process.stdin.on('data', (chunk) => { stdinText += chunk; }); process.stdin.on('end', () => { ${behavior} });`,
  );
  const configuration = {
    harnessDirectory: directory,
    workspaceDirectory: directory,
    nodeExecutable: process.execPath,
    dataDirectory: directory,
    entryPoint,
  };
  return { runner: new DshRunner(configuration), configuration, directory };
}

function linkHarnessDshModules(harnessDir) {
  const srcModules = path.resolve(__dirname, '..', 'runtime', 'qwen4-agent-harness', 'node_modules');
  const dstModules = path.join(harnessDir, 'node_modules');
  if (!fs.existsSync(srcModules)) return false;
  fs.mkdirSync(dstModules, { recursive: true });
  const dstScope = path.join(dstModules, '@deepseek-ai');
  if (!fs.existsSync(dstScope)) {
    fs.symlinkSync(path.join(srcModules, '@deepseek-ai'), dstScope, 'junction');
  }
  return true;
}

async function seedRealDshSession(harnessDir, sessionId, cwd, turnPrompts) {
  const nm = path.join(harnessDir, 'node_modules', '@deepseek-ai');
  const { Context } = await import(pathToFileURL(path.join(nm, 'cordis', 'lib', 'index.js')).href);
  const spj = await import(pathToFileURL(path.join(nm, 'dsh-session-persistence-jsonl', 'lib', 'index.js')).href);
  const sess = await import(pathToFileURL(path.join(nm, 'dsh-session', 'lib', 'index.js')).href);

  const sessionsRoot = path.join(harnessDir, 'dsh-home', 'sessions');
  fs.mkdirSync(sessionsRoot, { recursive: true });
  const ctx = new Context();
  const persistence = new spj.JsonlSessionPersistence(ctx, { root: sessionsRoot });

  const header = sess.buildSessionHeader(sessionId, { cwd, isSeeded: false });
  const handle = await persistence.create(header);
  const events = [];
  let seq = 0;
  let now = 1797490000000;

  for (let i = 0; i < turnPrompts.length; i += 1) {
    const turn = i + 1;
    events.push({ type: 'turn/start', seq: seq++, time: now++, data: { turn } });
    events.push({ type: 'step/start', seq: seq++, time: now++, data: { turn, step: 1 } });
    events.push({
      type: 'user/message',
      seq: seq++,
      time: now++,
      surfaceOp: 'append',
      data: {
        role: 'user',
        id: randomUUID(),
        content: [{ type: 'text', text: turnPrompts[i] }],
        source: { kind: 'user' },
      },
    });
    events.push({
      type: 'assistant/message',
      seq: seq++,
      time: now++,
      surfaceOp: 'append',
      data: {
        turn,
        step: 1,
        message: {
          role: 'assistant',
          id: randomUUID(),
          content: [{ type: 'text', text: `reply-${turn}` }],
          source: { kind: 'model', provider: 'qwen4-local', model: 'qwen4-local' },
        },
        stream: [],
      },
    });
    events.push({ type: 'step/end', seq: seq++, time: now++, data: { turn, step: 1 } });
    events.push({ type: 'turn/end', seq: seq++, time: now++, data: { turn, reason: { kind: 'completed' } } });
  }
  await handle.append(events);
  await handle.close();
  return { events, persistence };
}

test('resolveTurnSpan and legacy turn helpers identify turns and tool counts accurately', () => {
  const messages = [
    { id: 'u1', role: 'user', text: 'first' },
    { id: 't1', role: 'tool', text: 'read_file' },
    { id: 'a1', role: 'assistant', text: 'done 1' },
    { id: 'u2', role: 'user', text: '1' },
    { id: 'e2', role: 'error', text: 'Task stopped. Already completed file/network actions are not rolled back.' },
  ];

  const spanLast = resolveTurnSpan(messages, 'e2');
  assert.equal(spanLast.turnStartIdx, 3);
  assert.equal(spanLast.turnEndIdx, 5);
  assert.equal(spanLast.userMessage.id, 'u2');
  assert.equal(spanLast.recalledTurnsCount, 1);
  assert.equal(spanLast.toolCount, 0);
  assert.equal(spanLast.hasTools, false);
  assert.equal(spanLast.isFirstTurn, false);
  assert.equal(spanLast.isLatestTurn, true);

  const spanFirst = resolveTurnSpan(messages, 'u1');
  assert.equal(spanFirst.turnStartIdx, 0);
  assert.equal(spanFirst.recalledTurnsCount, 2);
  assert.equal(spanFirst.trailingTurnsCount, 1);
  assert.equal(spanFirst.toolCount, 1);
  assert.equal(spanFirst.hasTools, true);
  assert.equal(spanFirst.isFirstTurn, true);

  assert.equal(isLocalOnlyTurn(messages, 0, 3), false);
  assert.equal(countLegacyDshTurns(messages, 0, 5), 2);
});

test('recalling a stopped first turn resets messages, sessionId, and removes empty archive file', async (context) => {
  const { runner, configuration } = createFixture(context, `
    console.log(JSON.stringify({ type: 'session', sessionId: 'session-stopped-first' }));
    setTimeout(() => {
      console.log(JSON.stringify({ type: 'final', reason: { kind: 'completed' }, text: 'should be cancelled' }));
    }, 5000);
  `);

  const runPromise = runner.send('1');
  await runPromise;
  await delay(120);
  await runner.cancel();

  assert.equal(runner.state.messages.length, 2);
  assert.equal(runner.state.messages[0].role, 'user');
  assert.equal(runner.state.messages[1].role, 'error');

  const userMsgId = runner.state.messages[0].id;
  const archiveKey = runner.state.archiveKey;
  const archivePath = path.join(configuration.dataDirectory, `${archiveKey}.json`);
  assert.equal(fs.existsSync(archivePath), true);

  const inspection = runner.inspectRecall({ archiveKey, messageId: userMsgId });
  assert.equal(inspection.isFirstTurn, true);
  assert.equal(inspection.recalledTurnsCount, 1);
  assert.equal(inspection.hasTools, false);

  const res = await runner.recallConversation({ archiveKey, messageId: userMsgId, restoreDraft: true });
  assert.equal(res.snapshot.messages.length, 0);
  assert.equal(res.snapshot.sessionId, null);
  assert.equal(res.recalled.promptText, '1');
  assert.equal(fs.existsSync(archivePath), false);

  const persisted = JSON.parse(fs.readFileSync(runner.historyPath, 'utf8'));
  assert.equal(persisted.messages.length, 0);
  assert.equal(persisted.sessionId, null);
});

test('real DSH session rewind forks exact prefix before recalled turn and preserves earlier turns', async (context) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'catcake-real-rewind-'));
  context.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  if (!linkHarnessDshModules(dir)) return;

  const entryPoint = path.join(dir, 'fixture.cjs');
  fs.writeFileSync(entryPoint, 'process.exit(0);');
  const runner = new DshRunner({
    harnessDirectory: dir,
    workspaceDirectory: dir,
    nodeExecutable: process.execPath,
    dataDirectory: dir,
    entryPoint,
  });

  const cwd = runner.ensureWorkspaceDirectory(runner.state);
  const { events } = await seedRealDshSession(dir, 'session-real-multi-1', cwd, ['first question', 'bad second question']);
  const turns = extractDshSessionTurns(events);
  assert.equal(turns.length, 2);
  const turn1EndSeq = turns[0].endBoundarySeq;

  runner.state.sessionId = 'session-real-multi-1';
  runner.state.messages = [
    {
      id: 'u1',
      role: 'user',
      text: 'first question',
      time: Date.now() - 2000,
      checkpoint: { sessionId: null, sessionSeq: null, freshSession: false, localOnly: false, sessionMemoryIds: [], metrics: null },
    },
    { id: 'a1', role: 'assistant', text: 'reply-1', time: Date.now() - 1500 },
    {
      id: 'u2',
      role: 'user',
      text: 'bad second question',
      time: Date.now() - 1000,
      checkpoint: {
        sessionId: 'session-real-multi-1',
        sessionSeq: turn1EndSeq,
        freshSession: false,
        localOnly: false,
        sessionMemoryIds: ['mem-keep'],
        metrics: { contextTokens: 120 },
      },
    },
    { id: 'e2', role: 'error', text: 'Task stopped. Already completed file/network actions are not rolled back.', time: Date.now() - 500 },
  ];
  runner.save();

  const res = await runner.recallConversation({ messageId: 'u2', restoreDraft: false });
  assert.equal(res.snapshot.messages.length, 2);
  assert.equal(res.snapshot.messages[0].id, 'u1');
  assert.notEqual(res.snapshot.sessionId, 'session-real-multi-1');
  assert.match(res.snapshot.sessionId, /^session-/);
  assert.deepEqual(res.snapshot.sessionMemoryIds, ['mem-keep']);
  assert.deepEqual(res.snapshot.metrics, { contextTokens: 120 });

  const rewoundSnap = await readDshSessionSnapshot({
    harnessDirectory: dir,
    sessionId: res.snapshot.sessionId,
  });
  assert.ok(rewoundSnap);
  assert.equal(rewoundSnap.header.origin, 'rewind');
  assert.equal(rewoundSnap.header.parentSession, 'session-real-multi-1');
  assert.equal(rewoundSnap.header.cwd, cwd);
  assert.equal(rewoundSnap.turns.length, 1);
  assert.equal(rewoundSnap.turns[0].userPromptText, 'first question');
  assert.equal(rewoundSnap.events.at(-1).type, 'session/end-seed');
});

test('legacy conversation without checkpoint rewinds DSH session by turn count', async (context) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'catcake-legacy-rewind-'));
  context.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  if (!linkHarnessDshModules(dir)) return;

  const entryPoint = path.join(dir, 'fixture.cjs');
  fs.writeFileSync(entryPoint, 'process.exit(0);');
  const runner = new DshRunner({
    harnessDirectory: dir,
    workspaceDirectory: dir,
    nodeExecutable: process.execPath,
    dataDirectory: dir,
    entryPoint,
  });

  const cwd = runner.ensureWorkspaceDirectory(runner.state);
  await seedRealDshSession(dir, 'session-legacy-1', cwd, ['turn 1', 'turn 2', 'turn 3']);

  runner.state.sessionId = 'session-legacy-1';
  runner.state.messages = [
    { id: 'u1', role: 'user', text: 'turn 1', time: 1 },
    { id: 'a1', role: 'assistant', text: 'reply 1', time: 2 },
    { id: 'u2', role: 'user', text: 'turn 2', time: 3 },
    { id: 't2', role: 'tool', text: 'bash', time: 4 },
    { id: 'a2', role: 'assistant', text: 'reply 2', time: 5 },
    { id: 'u3', role: 'user', text: 'turn 3', time: 6 },
    { id: 'e3', role: 'error', text: 'Task stopped', time: 7 },
  ];
  runner.save();

  const inspection = runner.inspectRecall({ messageId: 'u2' });
  assert.equal(inspection.recalledTurnsCount, 2);
  assert.equal(inspection.toolCount, 1);
  assert.equal(inspection.hasTools, true);

  const res = await runner.recallConversation({ messageId: 'u2', restoreDraft: false });
  assert.equal(res.snapshot.messages.length, 2);
  assert.notEqual(res.snapshot.sessionId, 'session-legacy-1');

  const rewoundSnap = await readDshSessionSnapshot({
    harnessDirectory: dir,
    sessionId: res.snapshot.sessionId,
  });
  assert.equal(rewoundSnap.turns.length, 1);
  assert.equal(rewoundSnap.turns[0].userPromptText, 'turn 1');
});

test('recalling an active running turn cancels the task cleanly and cleans pending memories', async (context) => {
  const { runner } = createFixture(context, `
    if (stdinText.includes('first')) {
      console.log(JSON.stringify({ type: 'session', sessionId: 'session-active-1' }));
      console.log(JSON.stringify({ type: 'final', reason: { kind: 'completed' }, text: 'first done' }));
    } else {
      setTimeout(() => {
        console.log(JSON.stringify({ type: 'final', reason: { kind: 'completed' }, text: 'too late' }));
      }, 5000);
    }
  `);

  await runner.send('first');
  await runner.completion;

  await runner.send('以后请用简短的中文回答');
  // Seed a pending memory candidate bound to the active turn's user message id to verify cleanup.
  const activeUserId = runner.state.messages.at(-1).id;
  runner.memories.save('write', {
    archiveKey: runner.state.archiveKey,
    messageId: activeUserId,
    content: '以后请用简短的中文回答',
    pending: true,
    pinned: true,
  });
  assert.equal(runner.memories.list('write').length, 1);

  const inspection = runner.inspectRecall({ messageId: activeUserId });
  assert.equal(inspection.busyRunning, true);

  const res = await runner.recallConversation({ messageId: activeUserId, restoreDraft: false });
  assert.equal(res.snapshot.busy, false);
  assert.equal(res.snapshot.messages.length, 2);
  assert.equal(res.snapshot.sessionId, 'session-active-1');
  assert.equal(runner.memories.list('write').length, 0);
});

test('MobileBridge broadcasts snapshot when messages are removed by recall', async (context) => {
  const { runner } = createFixture(context, `
    console.log(JSON.stringify({ type: 'session', sessionId: 'session-mob-1' }));
    console.log(JSON.stringify({ type: 'final', reason: { kind: 'completed' }, text: 'ok' }));
  `);
  await runner.send('hello');
  await runner.completion;
  await runner.send('second');
  await runner.completion;

  const bridge = new MobileBridge({
    runner,
    dataDirectory: runner.configuration.dataDirectory,
    harnessDirectory: runner.configuration.harnessDirectory,
    sendAction: async () => runner.snapshot(),
    tailscaleManager: {
      async start(loopbackPort, httpsPort) {
        return { baseUrl: `http://127.0.0.1:${loopbackPort}/v1`, httpsPort, async stop() {} };
      },
    },
  });
  bridge.enabled = true;
  bridge.paused = false;
  bridge.sharedArchiveKey = runner.state.archiveKey;
  bridge._lastProjected = bridge.computeCurrentProjection();
  runner.on('state', bridge._onRunnerState);
  context.after(() => runner.off('state', bridge._onRunnerState));

  const events = [];
  bridge.broadcastSse = (type, payload) => events.push({ type, payload });

  const secondUserId = runner.state.messages[2].id;
  await runner.recallConversation({ messageId: secondUserId, restoreDraft: false });

  assert.ok(events.some((ev) => ev.type === 'snapshot' && ev.payload.messages.length === 2));
});

test('chat HTML and JS wire user-only recall button and clean confirmRecallModal', () => {
  const html = fs.readFileSync(path.resolve(__dirname, '..', 'catcake', 'desktop', 'renderer', 'dsh-chat.html'), 'utf8');
  const js = fs.readFileSync(path.resolve(__dirname, '..', 'catcake', 'desktop', 'renderer', 'dsh-chat.js'), 'utf8');
  const preload = fs.readFileSync(path.resolve(__dirname, '..', 'catcake', 'desktop', 'dsh-chat-preload.cjs'), 'utf8');

  assert.match(html, /id="confirmRecallModal"/);
  assert.match(html, /id="recallConfirmBtn"[^>]*>确认撤回<\/button>/);
  assert.doesNotMatch(html, /id="recallOnlyBtn"/);
  assert.doesNotMatch(html, /id="recallRestoreBtn"/);

  assert.doesNotThrow(() => new Script(js, { filename: 'dsh-chat.js' }));
  assert.doesNotMatch(js, /recallOnlyBtn|recallRestoreBtn/);
  assert.match(js, /message\.role === 'user'[\s\S]*?recallBtn\.textContent = '撤回'/);
  assert.match(js, /recallConversation\(\{[\s\S]*?restoreDraft:\s*true/);
  assert.doesNotMatch(js, /recallTurnBtn/);

  assert.match(preload, /inspectRecall:/);
  assert.match(preload, /recallConversation:/);
  assert.match(preload, /forkConversation:/);
  assert.match(html, /id="ctxForkBtn"/);
  assert.match(js, /ctxForkBtn[\s\S]*?forkConversation\(target\.id\)/);
});

test('forkConversation clones messages, isolated workspace files, and forks DSH session cleanly', async (context) => {
  const { runner, directory } = createFixture(context, '');
  if (!linkHarnessDshModules(directory)) {
    context.skip('DSH harness node_modules unavailable');
    return;
  }

  const parentKey = runner.createArchiveKey();
  const parentWorkspace = path.join(runner.getConversationsRoot(), parentKey);
  fs.mkdirSync(path.join(parentWorkspace, 'uploads'), { recursive: true });
  fs.writeFileSync(path.join(parentWorkspace, 'uploads', 'note.txt'), 'parent-attachment-content', 'utf8');
  await seedRealDshSession(directory, 'session-fork-src-1', parentWorkspace, ['first question', 'second question']);

  runner.state = {
    ...runner.createIdleConversation(parentKey),
    sessionId: 'session-fork-src-1',
    workspaceDirectory: parentWorkspace,
    messages: [
      { id: 'u1', role: 'user', text: 'first question', time: 1000, checkpoint: { sessionId: 'session-fork-src-1', sessionSeq: 0, freshSession: true } },
      { id: 'a1', role: 'assistant', text: 'reply-1', time: 1001 },
      { id: 'u2', role: 'user', text: 'second question', time: 2000, checkpoint: { sessionId: 'session-fork-src-1', sessionSeq: 5 } },
      { id: 'a2', role: 'assistant', text: 'reply-2', time: 2001 },
    ],
  };
  runner.save();

  const snapshot = await runner.forkConversation(parentKey);
  assert.notEqual(snapshot.archiveKey, parentKey);
  assert.equal(snapshot.messages.length, 4);
  assert.notEqual(snapshot.sessionId, 'session-fork-src-1');
  assert.match(snapshot.sessionId, /^session-/);

  const forkedWorkspace = runner.resolveWorkspacePath(runner.state);
  assert.notEqual(forkedWorkspace, parentWorkspace);
  assert.equal(fs.readFileSync(path.join(forkedWorkspace, 'uploads', 'note.txt'), 'utf8'), 'parent-attachment-content');

  // Modifying forked workspace file must not touch parent workspace.
  fs.writeFileSync(path.join(forkedWorkspace, 'uploads', 'note.txt'), 'forked-modified', 'utf8');
  assert.equal(fs.readFileSync(path.join(parentWorkspace, 'uploads', 'note.txt'), 'utf8'), 'parent-attachment-content');

  // Forked DSH session must exist on disk, inherit all turns, and record forked workspace cwd.
  const forkedSnap = await readDshSessionSnapshot({ harnessDirectory: directory, sessionId: snapshot.sessionId });
  assert.ok(forkedSnap);
  assert.equal(forkedSnap.header.parentSession, 'session-fork-src-1');
  assert.equal(forkedSnap.header.origin, 'side');
  assert.equal(path.resolve(forkedSnap.header.cwd), path.resolve(forkedWorkspace));
  assert.equal(forkedSnap.turns.length, 2);

  // Checkpoints on inherited turns must point to the forked session, never the parent.
  assert.equal(runner.state.messages[0].checkpoint.sessionId, snapshot.sessionId);
  assert.equal(runner.state.messages[2].checkpoint.sessionId, snapshot.sessionId);

  const list = runner.listConversations();
  const forkEntry = list.find((item) => item.id === snapshot.archiveKey);
  const parentEntry = list.find((item) => item.id === parentKey);
  assert.ok(forkEntry && parentEntry);
  assert.equal(forkEntry.title, '分支 · first question');
  assert.equal(parentEntry.title, 'first question');
});
