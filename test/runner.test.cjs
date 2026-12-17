const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { DshRunner } = require('../catcake/desktop/dsh-runner.cjs');
const { DshSearchAuthStore } = require('../catcake/desktop/dsh-search-auth.cjs');

test('search auth stores plaintext JSON without encryption keys, migrates legacy enc files, and keeps raw secrets out of status IPC', (context) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'catcake-search-auth-'));
  context.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const unavailableSafeStorage = { isEncryptionAvailable: () => false };
  const options = {
    dataDirectory: directory,
    safeStorage: unavailableSafeStorage,
    ambientEnvironment: { GITHUB_TOKEN: 'test-inherited-token' },
  };
  const store = new DshSearchAuthStore(options);
  assert.equal(store.getStatus().enabled, true);
  assert.equal(store.getStatus().available, true);
  assert.equal(store.getStatus().storage, 'plaintext');
  assert.deepEqual(store.environmentForDsh(), {});

  const testKey = 'test-search-key-98654';
  const saved = store.save({ updates: { TAVILY_API_KEY: testKey } });
  assert.equal(saved.credentials.find(item => item.name === 'TAVILY_API_KEY').saved, true);
  assert.equal(saved.credentials.find(item => item.name === 'GITHUB_TOKEN').inherited, true);
  assert.doesNotMatch(JSON.stringify(saved), /test-search-key|test-inherited-token/);
  assert.equal(path.basename(store.filePath), 'search-auth.json');
  assert.equal(JSON.parse(fs.readFileSync(store.filePath, 'utf8')).values.TAVILY_API_KEY, testKey);

  const restarted = new DshSearchAuthStore(options);
  restarted.save({ updates: { TAVILY_API_KEY: ' ' }, enabled: false });
  assert.deepEqual(restarted.environmentForDsh(), {});
  restarted.save({ enabled: true });
  assert.deepEqual(restarted.environmentForDsh(), { TAVILY_API_KEY: testKey });
  assert.throws(() => restarted.save({ updates: { PATH: 'unknown credential' } }), /Unknown API credential/);
  restarted.save({ remove: ['TAVILY_API_KEY'] });
  assert.deepEqual(restarted.environmentForDsh(), {});

  // Legacy .enc migration to plaintext search-auth.json when plain file does not yet exist
  const legacyDir = fs.mkdtempSync(path.join(os.tmpdir(), 'catcake-search-legacy-'));
  context.after(() => fs.rmSync(legacyDir, { recursive: true, force: true }));
  const legacySafeStorage = {
    isEncryptionAvailable: () => true,
    encryptString: (text) => Buffer.from(text, 'utf8').reverse(),
    decryptString: (ciphertext) => Buffer.from(ciphertext).reverse().toString('utf8'),
  };
  fs.writeFileSync(
    path.join(legacyDir, 'search-auth.enc'),
    legacySafeStorage.encryptString(JSON.stringify({ version: 1, enabled: true, values: { SERPER_API_KEY: 'legacy-serper-123' } })),
  );
  const migratedStore = new DshSearchAuthStore({ dataDirectory: legacyDir, safeStorage: legacySafeStorage });
  assert.deepEqual(migratedStore.environmentForDsh(), { SERPER_API_KEY: 'legacy-serper-123' });
  assert.equal(JSON.parse(fs.readFileSync(migratedStore.filePath, 'utf8')).values.SERPER_API_KEY, 'legacy-serper-123');
});

function createFixture(context, behavior) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'catcake-runner-'));
  context.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const entryPoint = path.join(directory, 'fixture.cjs');
  fs.writeFileSync(entryPoint, `let stdinText = ''; process.stdin.setEncoding('utf8'); process.stdin.on('data', (chunk) => { stdinText += chunk; }); process.stdin.on('end', () => { ${behavior} });`);
  const configuration = { harnessDirectory: directory, workspaceDirectory: directory, nodeExecutable: process.execPath, dataDirectory: directory, entryPoint };
  return { runner: new DshRunner(configuration), configuration };
}

test('frequent progress snapshots reuse sidebar summaries but respect archive updates and removals', context => {
  const { runner, configuration } = createFixture(context, '');
  const archive = path.join(configuration.dataDirectory, 'conversation-saved.json');
  const save = (text, privateQq = false) => fs.writeFileSync(archive, JSON.stringify({
    sessionId: 'session-saved', messages: [{ role: 'user', text, privateQq }],
  }));
  save('original');
  const readFile = fs.readFileSync;
  let archiveReads = 0;
  context.mock.method(fs, 'readFileSync', (file, ...options) => {
    if (file === archive) archiveReads++;
    return readFile(file, ...options);
  });
  runner.snapshot().conversations[0].title = 'modified by a consumer';
  assert.equal(runner.snapshot().conversations[0].title, 'original');
  assert.equal(archiveReads, 1);
  save('sensitive contents', true);
  assert.equal(runner.snapshot().conversations[0].title, 'QQ 本机查询');
  assert.equal(archiveReads, 2);
  fs.unlinkSync(archive);
  assert.deepEqual(runner.snapshot().conversations, []);
});

test('ordinary QQ questions carry source boundaries without changing the displayed request or unrelated turns', async context => {
  const { runner } = createFixture(context, `
    const guided = stdinText.includes('本轮没有内置 QQ 群消息工具');
    console.log(JSON.stringify({type:'final',reason:{kind:'completed'},text:guided ? 'guided' : 'normal'}));
  `);
  const prompt = '为什么查不到 QQ 群的聊天记录？';
  await runner.send({ prompt, source: 'mobile', accessScope: 'single' });
  await runner.completion;
  assert.equal(runner.state.messages.at(-2).text, prompt);
  assert.equal(runner.state.messages.at(-1).text, 'guided');
  await runner.send('帮我看看 QQ 音乐播放记录');
  await runner.completion;
  assert.equal(runner.state.messages.at(-1).text, 'normal');
});

test('QQ retry context follows only the last user task in the current conversation', async context => {
  const { runner } = createFixture(context, `
    console.log(JSON.stringify({type:'final',reason:{kind:'completed'},text:'normal'}));
  `);
  const send = async prompt => {
    await runner.send({ prompt, source: 'desktop' });
    await runner.completion;
    return runner.state.messages.at(-1);
  };
  // A setup request sent before the routing fix may still be in an ordinary DSH session.
  runner.addMessage('user', '帮我配置 QQ 消息中间件');
  runner.addMessage('error', 'EPERM');
  assert.ok((await send('你再试试')).privateQq);
  runner.newConversation();
  assert.equal((await send('你再试试')).text, 'normal');
  await send('/qq');
  assert.equal((await send('帮我连接 QQ 音乐')).text, 'normal');
  runner.addMessage('assistant', '连接 QQ 失败');
  assert.equal((await send('再试一次')).text, 'normal');
});

test('retired QQ requests stay local instead of falling back to general tools or a remembered session', async context => {
  const { runner } = createFixture(context, 'process.exit(1)');
  runner.state.sessionId = 'session-existing';
  for (const prompt of ['/qq', '/chatlab 历史消息', '消息群搜索有哪些限制？', '看看 QQ 群最近的消息', '用 ChatLab 查群消息']) {
    await runner.send({ prompt, source: 'desktop' });
    await runner.completion;
    assert.equal(runner.state.messages.at(-2).text, prompt);
    assert.equal(runner.state.messages.at(-2).memoryMode, 'off');
    assert.match(runner.state.messages.at(-1).text, /未接入 QQ.*未读取群消息/);
    assert.equal(runner.state.sessionId, 'session-existing');
    assert.equal(runner.activeRun, null);
  }
});

test('overflow recovery keeps the workspace and previous session, then scopes short video retries to the archive', async (context) => {
  const { runner, configuration } = createFixture(context, `
    const resumed = process.argv.includes('--session-id');
    console.log(JSON.stringify({type:'session',sessionId:'session-recovered'}));
    console.log(JSON.stringify({type:'final',reason:{kind:'completed'},text:process.env.CATCAKE_TOOL_POLICY + (resumed ? ':resume' : ':new')}));
  `);
  const archiveKey = runner.state.archiveKey;
  const workspace = runner.ensureWorkspaceDirectory(runner.state);
  runner.state.sessionId = 'session-overflow';
  runner.addMessage('error', 'DSH did not complete. CONTEXT_WINDOW_EXCEEDED');
  await assert.rejects(runner.send('继续生成'), /重新描述任务/);
  assert.equal(runner.state.sessionId, 'session-overflow');
  await runner.send('用 H3 生成纸船视频');
  await runner.completion;
  assert.equal(runner.state.messages.at(-1).text, 'video:new');
  assert.equal(runner.state.sessionId, 'session-recovered');
  for (let index = 0; index < 201; index++) runner.addMessage('tool', 'old tool');
  runner.save();
  const restored = new DshRunner(configuration);
  assert.equal(restored.state.previousSessionId, 'session-overflow');
  assert.equal(restored.state.workspaceDirectory, workspace);
  restored.newConversation();
  await restored.send('继续生成');
  await restored.completion;
  assert.equal(restored.state.messages.at(-1).text, 'general:new');
  restored.selectConversation(archiveKey);
  await restored.send('换成竖屏');
  await restored.completion;
  assert.equal(restored.state.messages.at(-1).text, 'video:resume');
});

test('policy stop surfaces a readable failure, not a cancellation or generic exit code', async context => {
  const { runner } = createFixture(context, `
    console.log(JSON.stringify({type:'catcake_tool_policy',phase:'blocked',reason:'target_denied'}));
    console.log(JSON.stringify({type:'final',reason:{kind:'blocked'}}));
    process.exitCode = 1;
  `);
  await runner.send('test');
  await runner.completion;
  assert.equal(runner.state.phase, 'error');
  assert.match(runner.state.messages.at(-1).text, /拒绝访问 3 次/);
});

test('only completed final plus exit zero is successful; session survives restart', async (context) => {
  const { runner, configuration } = createFixture(context, `
    console.log(JSON.stringify({type:'session',sessionId:'session-test-123'}));
    console.log(JSON.stringify({type:'tool_call',tool:'read_file'}));
    console.log(JSON.stringify({type:'tool_result',status:'completed'}));
    console.log(JSON.stringify({type:'final',reason:{kind:'completed'},text:process.argv.includes('--session-id')?'continued':'first'}));
  `);
  const phases = [];
  runner.on('state', (state) => phases.push(state.phase));
  await runner.send('hello');
  await runner.completion;
  assert.equal(runner.state.phase, 'completed');
  assert.ok(phases.includes('tool'));
  const restored = new DshRunner(configuration);
  assert.equal(restored.state.sessionId, 'session-test-123');
  await restored.send('continue');
  await restored.completion;
  assert.equal(restored.state.messages.at(-1).text, 'continued');
  restored.newConversation();
  assert.equal(restored.state.sessionId, null);
});

test('final text followed by failure is not presented as completed', async (context) => {
  const { runner } = createFixture(context, `
    console.log(JSON.stringify({type:'final',reason:{kind:'completed'},text:'false success'}));
    process.exitCode=2;
  `);
  const finishedPhases = [];
  runner.on('run-finished', ({ phase }) => finishedPhases.push(phase));
  await runner.send('test');
  await runner.completion;
  assert.deepEqual(finishedPhases, ['error']);
  assert.equal(runner.state.phase, 'error');
  assert.equal(runner.state.messages.some((message) => message.role === 'assistant'), false);
});

test('live drafts are replaced on retry and never saved as a final answer', async (context) => {
  const { runner } = createFixture(context, `
    const sendEvent = (event) => console.log(JSON.stringify(event));
    const sendLive = (phase, attempt, extra) => sendEvent({ type: 'catcake_assistant_live', phase, attempt, ...extra });
    sendLive('start', 'first');
    sendLive('text', 'first', { text: 'Discard this draft' });
    sendLive('end', 'first', { committed: false });
    sendLive('start', 'second');
    sendLive('text', 'first', { text: 'Stale chunk' });
    sendLive('text', 'second', { text: 'Kept' });
    sendLive('text', 'second', { text: ' answer' });
    sendEvent({ type: 'text', text: 'Kept answer' });
    sendLive('end', 'second', { committed: true });
    sendEvent({ type: 'final', reason: { kind: 'completed' }, text: 'Kept answer' });
  `);
  const liveUpdates = [];
  runner.on('live-answer', ({ text }) => liveUpdates.push(text));
  await runner.send('Stream a response');
  const result = await runner.completion;
  assert.deepEqual(liveUpdates, ['Discard this draft', '', 'Kept', 'Kept answer']);
  assert.equal(result.liveAnswer, '');
  assert.deepEqual(result.messages.filter(({ role }) => role === 'assistant').map(({ text }) => text), ['Kept answer']);
  assert.doesNotMatch(fs.readFileSync(result.logPath, 'utf8'), /catcake_assistant_live|Discard this draft/);
});

test('an unreachable local model reports how to recover without starting DSH', async (context) => {
  const { configuration } = createFixture(context, '');
  const runner = new DshRunner({ ...configuration, entryPoint: undefined });
  const modelRequest = context.mock.method(globalThis, 'fetch', async () => { throw new TypeError('fetch failed'); });

  await runner.send('hello');
  const result = await runner.completion;

  assert.equal(modelRequest.mock.calls[0].arguments[0], 'http://127.0.0.1:18180/v1/models');
  assert.equal(result.phase, 'error');
  assert.equal(result.busy, false);
  assert.match(result.messages.at(-1).text, /Start-Qwen4\.cmd.*resend/);
  assert.equal(result.logPath, undefined);
});

test('duplicate tasks are rejected and cancellation ends the worker', async (context) => {
  const { runner } = createFixture(context, `
    console.log(JSON.stringify({type:'status',phase:'step_start',step:1}));
    setInterval(() => {}, 1000);
  `);
  await runner.send('wait');
  await assert.rejects(runner.send('duplicate'), /already running/);
  await new Promise((resolve) => setTimeout(resolve, 250));
  await runner.cancel();
  assert.equal(runner.state.phase, 'cancelled');
  assert.equal(runner.state.busy, false);
  assert.equal(runner.activeRun, null);
});

test('Windows cancellation also terminates a detached tool grandchild', { skip: process.platform !== 'win32' }, async (context) => {
  const { runner, configuration } = createFixture(context, `
    const tool = require('node:child_process').spawn(process.execPath, ['-e', 'setTimeout(() => {}, 15000)'], {
      detached: true, windowsHide: true, stdio: 'ignore',
    });
    tool.on('spawn', () => require('node:fs').writeFileSync('tool-pid', String(tool.pid)));
    setTimeout(() => {}, 15000);
  `);
  const pidPath = path.join(runner.getWorkspaceDirectory(), 'tool-pid');
  await runner.send('wait for detached tool');
  try {
    const deadline = Date.now() + 8000;
    while (!fs.existsSync(pidPath) && runner.state.busy && Date.now() < deadline) await delay(50);
    assert.ok(fs.existsSync(pidPath), 'The fixture must launch a real descendant before cancellation.');
    const toolPid = Number(fs.readFileSync(pidPath, 'utf8'));
    process.kill(toolPid, 0); // Confirm the PID is still alive before cancellation.
    await runner.cancel();
    const exitDeadline = Date.now() + 3000;
    while (Date.now() < exitDeadline) {
      try { process.kill(toolPid, 0); } catch (error) {
        if (error.code === 'ESRCH') return;
        throw error;
      }
      await delay(50);
    }
    assert.fail('The detached tool survived cancellation.');
  } finally {
    if (runner.activeRun) await runner.cancel();
  }
});

test('archived historical conversations can be listed, selected, continued, and switched back without data loss', async (context) => {
  const { runner, configuration } = createFixture(context, `
    const resumed = process.argv.includes('--session-id') ? process.argv[process.argv.indexOf('--session-id') + 1] : 'new';
    const sid = resumed === 'new' ? 'session-second-456' : resumed;
    console.log(JSON.stringify({type:'session',sessionId:sid}));
    console.log(JSON.stringify({type:'final',reason:{kind:'completed'},text:'reply:' + sid}));
  `);
  const legacyId = 'conversation-1796748382452';
  fs.writeFileSync(path.join(configuration.dataDirectory, `${legacyId}.json`), JSON.stringify({
    sessionId: 'session-legacy-123',
    messages: [
      { id: 'm1', role: 'user', text: 'Legacy question', time: 1796748300000 },
      { id: 'm2', role: 'assistant', text: 'Legacy answer', time: 1796748310000 },
    ],
  }));

  await runner.send('Current question');
  await runner.completion;
  const currentId = runner.snapshot().archiveKey;
  const listed = runner.listConversations();
  assert.equal(listed.length, 2);
  assert.equal(listed[0].id, currentId);
  assert.equal(listed[0].active, true);
  assert.equal(listed[1].id, legacyId);
  assert.equal(listed[1].title, 'Legacy question');
  assert.equal(listed[1].active, false);

  const switched = runner.selectConversation(legacyId);
  assert.equal(switched.sessionId, 'session-legacy-123');
  assert.equal(switched.messages.length, 2);
  assert.equal(switched.conversations.find((item) => item.id === legacyId)?.active, true);
  assert.equal(switched.conversations.find((item) => item.id === currentId)?.title, 'Current question');

  await runner.send('Follow-up in legacy');
  await runner.completion;
  assert.equal(runner.state.messages.at(-1).text, 'reply:session-legacy-123');

  const backToCurrent = runner.selectConversation(currentId);
  assert.equal(backToCurrent.sessionId, 'session-second-456');
  assert.equal(backToCurrent.messages[0].text, 'Current question');
  assert.equal(backToCurrent.conversations.find((item) => item.id === legacyId)?.messageCount, 4);
  assert.throws(() => runner.selectConversation('../escape'), /Invalid conversation identifier/);
});

test('out-of-order search results leave pending tools visible until the last one finishes', async (context) => {
  const { runner } = createFixture(context, `
    for (const event of [
      { type: 'tool_call', callId: 'slow', tool: 'multi_search' },
      { type: 'tool_call', callId: 'fast', tool: 'platform_search' },
      { type: 'tool_result', callId: 'fast', status: 'completed' },
      { type: 'tool_result', callId: 'slow', status: 'error' },
      { type: 'final', reason: {kind: 'completed'}, text: 'finished' },
    ]) console.log(JSON.stringify(event));
  `);
  const pending = [];
  runner.on('state', snapshot => {
    if (snapshot.phase === 'tool') pending.push(snapshot.detail);
  });
  await runner.send('search');
  const result = await runner.completion;
  assert.deepEqual(pending, ['multi_search', 'multi_search · platform_search', 'multi_search']);
  assert.deepEqual(result.messages.filter(message => message.role === 'tool').map(message => message.status), ['error', 'completed']);
});

test('only live, paired web searches emit deduplicated pet cues outside the snapshot', async (context) => {
  const search = (callId, tool = 'web_search') => ({ type: 'tool_call', callId, tool, input: { query: 'private' } });
  const result = (callId, result, status = 'completed') => ({ type: 'tool_result', callId, status, result });
  const weak = 'Search results: 3\n"private": engine=ok/3/50ms (weak match)';
  const events = [
    search('first'), search('first'), search('file', 'read_file'), result('file', weak),
    result('first', weak), result('first', weak),
    search('mixed'), result('mixed', weak + '\n"another": engine=ok/2/30ms'),
    search('empty'), result('empty', 'Search results: 0\n"query": engine=empty/0/12ms'),
    search('failed'), result('failed', 'Search results: 0\n"query": engine=timeout/0/300ms, alt=failed/0/2ms'),
    search('error'), result('error', 'untrusted error', 'error'),
    search('invalid'), result('invalid', 'not a search header'),
    search('unpaired'), result('wrong', weak), search(''), result('', weak),
    { type: 'final', reason: { kind: 'completed' }, text: 'finished' },
  ];
  const { runner } = createFixture(context, `
    for (const event of ${JSON.stringify(events)}) console.log(JSON.stringify(event));
  `);
  const cues = [];
  runner.on('state', (snapshot, cue) => {
    assert.equal(snapshot.searchCue, undefined);
    if (cue) cues.push(cue);
  });
  await runner.send('search');
  await runner.completion;
  assert.deepEqual(cues, [
    'dsh.search', 'dsh.uncertain', 'dsh.search', 'dsh.search', 'dsh.uncertain',
    'dsh.search', 'dsh.search-error', 'dsh.search', 'dsh.search-error', 'dsh.search', 'dsh.search',
  ]);
  assert.equal(runner.snapshot().searchCue, undefined);
});

test('users can freely switch and read other conversations while a task runs in background', async (context) => {
  const signalFile = path.join(os.tmpdir(), `catcake-bg-release-${Date.now()}-${Math.random().toString(16).slice(2)}.flag`);
  context.after(() => fs.rmSync(signalFile, { force: true }));
  const { runner, configuration } = createFixture(context, `
    console.log(JSON.stringify({ type: 'session', sessionId: 'session-bg-a' }));
    console.log(JSON.stringify({ type: 'status', phase: 'step_start', step: 1 }));
    console.log(JSON.stringify({ type: 'thinking', text: '后台持续思考内容' }));
    console.log(JSON.stringify({ type: 'tool_call', callId: 'c1', tool: 'web_search' }));
    const timer = setInterval(() => {
      if (require('node:fs').existsSync(${JSON.stringify(signalFile)})) {
        clearInterval(timer);
        console.log(JSON.stringify({ type: 'tool_result', callId: 'c1', status: 'completed' }));
        console.log(JSON.stringify({ type: 'final', reason: { kind: 'completed' }, text: '后台任务已完成答复' }));
      }
    }, 30);
  `);
  const legacyId = 'conversation-1796748999999';
  fs.writeFileSync(path.join(configuration.dataDirectory, `${legacyId}.json`), JSON.stringify({
    sessionId: 'session-read-b',
    messages: [{ id: 'm1', role: 'user', text: 'Archived chat B', time: 1796748999000 }],
  }));

  try {
    await runner.send('run task in A');
    const runArchiveId = runner.snapshot().archiveKey;
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline) {
      const snap = runner.snapshot();
      if (snap.thinking.includes('后台持续思考内容') && snap.messages.some((m) => m.role === 'tool')) break;
      await delay(25);
    }

    // Switching to legacyId mid-run must succeed cleanly and keep background run alive.
    const readingB = runner.selectConversation(legacyId);
    assert.equal(readingB.archiveKey, legacyId);
    assert.equal(readingB.messages[0].text, 'Archived chat B');
    assert.equal(readingB.busy, true);
    assert.equal(readingB.viewBusy, false);
    assert.equal(readingB.thinking, '');
    assert.equal(readingB.activeRunArchiveKey, runArchiveId);
    assert.equal(readingB.conversations.find((item) => item.id === runArchiveId)?.running, true);
    assert.equal(readingB.conversations.find((item) => item.id === legacyId)?.active, true);

    // Sending another prompt while background task executes still guards single active runner.
    await assert.rejects(runner.send('overlap in B'), /already running/);

    // Starting a blank draft conversation mid-run is also allowed.
    const draftSnap = runner.newConversation();
    assert.equal(draftSnap.messages.length, 0);
    assert.equal(draftSnap.busy, true);
    assert.equal(draftSnap.viewBusy, false);

    // Switching back to the running conversation re-attaches live state seamlessly.
    const backToA = runner.selectConversation(runArchiveId);
    assert.equal(backToA.archiveKey, runArchiveId);
    assert.equal(backToA.viewBusy, true);
    assert.match(backToA.thinking, /后台持续思考内容/);

    // Switch back to B before completion; A completes cleanly on disk without corrupting B.
    runner.selectConversation(legacyId);
    fs.writeFileSync(signalFile, 'go');
    const completedSnap = await runner.completion;
    assert.equal(completedSnap.busy, false);
    assert.equal(runner.snapshot().archiveKey, legacyId);
    assert.equal(runner.snapshot().messages.length, 1);

    const finalA = runner.selectConversation(runArchiveId);
    assert.equal(finalA.messages.at(-1).text, '后台任务已完成答复');
    assert.equal(finalA.sessionId, 'session-bg-a');
  } finally {
    fs.writeFileSync(signalFile, 'go');
    if (runner.activeRun) await runner.cancel();
  }
});

test('multimodal attachments are validated, materialized under workspace uploads, and passed cleanly to DSH', async (context) => {
  const { runner, configuration } = createFixture(context, `
    console.log(JSON.stringify({type:'session',sessionId:'session-mm-1'}));
    console.log(JSON.stringify({type:'final',reason:{kind:'completed'},text:stdinText}));
  `);
  const pngBytes = Buffer.from([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
    0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
    0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
    0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4, 0x89,
  ]);
  const xlsxPath = path.join(configuration.dataDirectory, 'report.xlsx');
  fs.writeFileSync(xlsxPath, 'fake-xlsx-bytes');

  await runner.send({
    prompt: '',
    attachments: [
      { id: 'a1', name: '截图.png', bytes: pngBytes, previewDataUrl: 'data:image/png;base64,AAAA' },
      { id: 'a2', name: 'report.xlsx', sourcePath: xlsxPath },
    ],
  });
  const result = await runner.completion;
  assert.equal(result.phase, 'completed');
  const userMessage = result.messages.find((msg) => msg.role === 'user');
  assert.equal(userMessage.attachments.length, 2);
  assert.match(userMessage.attachments[0].relativePath, /^uploads\/[^/]+\/截图\.png$/);
  assert.equal(userMessage.attachments[0].previewDataUrl, 'data:image/png;base64,AAAA');
  const activeConvWorkspace = runner.getWorkspaceDirectory();
  assert.ok(activeConvWorkspace.includes(`${path.sep}conversations${path.sep}`), 'attachments isolate under per-conversation directory');
  assert.equal(fs.existsSync(path.join(activeConvWorkspace, userMessage.attachments[0].relativePath)), true);
  assert.equal(fs.existsSync(path.join(activeConvWorkspace, userMessage.attachments[1].relativePath)), true);
  const sentToDsh = result.messages.at(-1).text;
  assert.match(sentToDsh, /read_image/);
  assert.match(sentToDsh, /inspect_spreadsheet/);
  assert.match(sentToDsh, /uploads\/[^/]+\/report\.xlsx/);

  const badPngPath = path.join(configuration.dataDirectory, 'fake.png');
  fs.writeFileSync(badPngPath, 'not actually a png image');
  await assert.rejects(
    runner.send({ prompt: 'check', attachments: [{ id: 'bad', name: 'fake.png', sourcePath: badPngPath }] }),
    /PNG\/JPEG\/WebP\/GIF/,
  );
  const exePath = path.join(configuration.dataDirectory, 'run.exe');
  fs.writeFileSync(exePath, 'MZ');
  await assert.rejects(
    runner.send({ prompt: 'check', attachments: [{ id: 'exe', name: 'run.exe', sourcePath: exePath }] }),
    /暂不支持/,
  );
});

test('theme and cake image helpers match renderMode and glowColor configuration', () => {
  const { resolveTheme, resolveCakeImagePaths } = require('../catcake/desktop/renderer/theme.js');
  const { getCakeName } = require('../catcake/desktop/renderer/names.js');

  assert.equal(getCakeName('cake03'), '冰糕');
  assert.equal(getCakeName('cake03', { cake03: '小蓝' }), '小蓝');

  assert.equal(resolveCakeImagePaths('cake03', '3d').primary, 'cakes3d/cake03.webp');
  assert.equal(resolveCakeImagePaths('cake03', '2d').primary, 'cakes/cake03.webp');
  assert.equal(resolveCakeImagePaths('cake03', '2d-art').primary, 'cakes-art/cake03.webp');

  const rainbowIceCake = resolveTheme({ cake: 'cake03', glowColor: 'rainbow' });
  const pinkTheme = resolveTheme({ cake: 'cake03', glowColor: 'pink' });
  assert.equal(rainbowIceCake.rainbow, true);
  assert.equal(pinkTheme.rainbow, false);
  assert.equal(pinkTheme.glowColor, 'pink');
  assert.notEqual(rainbowIceCake.accent, pinkTheme.accent);
});

test('markdown parser handles tables, nested lists, code fences, snake_case, think blocks, math, and unsafe links', () => {
  const { parseMarkdown, parseInline, sanitizeHttpUrl } = require('../catcake/desktop/renderer/markdown.js');

  assert.equal(sanitizeHttpUrl('https://www.bilibili.com/video/BV1TEST00001'), 'https://www.bilibili.com/video/BV1TEST00001');
  assert.equal(sanitizeHttpUrl('javascript:alert(1)'), '');
  assert.equal(sanitizeHttpUrl('file:///C:/Windows/win.ini'), '');
  assert.equal(sanitizeHttpUrl('data:text/html,<script>1</script>'), '');

  const sample = [
    '<think>',
    '先核对 `subtitle_url` 与 **snake_case** 字段。',
    '</think>',
    '',
    '## ✅ 实测结果',
    '',
    '| 能力 | 状态 | 示例 |',
    '|---|:---:|---|',
    '| **搜索** | ✅ 正常 | `a \\| b` + `platform_search` |',
    '',
    '1. 第一条存在 `subtitle_url` 问题',
    '   - 嵌套子项 [文档](https://example.com/docs_(v2))',
    '   - 屏蔽恶意 [坏链接](javascript:alert(1)) 与 <script>alert(1)</script>',
    '2. 第二条继续有序编号',
    '',
    '- [x] 已完成渲染',
    '- [ ] 待验证',
    '',
    '> [!TIP]',
    '> 价格 $100 和 $200 不应误判为数学公式，但 $x^2 + y^2$ 会保留公式标记。',
    '',
    '```python',
    'def greet(name):',
    '    return f"hi {name}"',
    '```',
  ].join('\n');

  const ast = parseMarkdown(sample);
  assert.equal(ast[0].type, 'think');
  assert.equal(ast[0].closed, true);
  assert.equal(ast[1].type, 'heading');
  assert.equal(ast[1].level, 2);

  const table = ast[2];
  assert.equal(table.type, 'table');
  assert.deepEqual(table.alignments, ['left', 'center', 'left']);
  assert.equal(table.rows.length, 1);
  assert.equal(table.rows[0][2].some((node) => node.type === 'code' && node.text === 'a | b'), true);

  const ol = ast[3];
  assert.equal(ol.type, 'list');
  assert.equal(ol.ordered, true);
  assert.equal(ol.items.length, 2);
  const subList = ol.items[0].children.find((node) => node.type === 'list');
  assert.ok(subList && !subList.ordered && subList.items.length === 2);
  const subFirstPara = subList.items[0].children[0];
  const linkNode = subFirstPara.inlines.find((node) => node.type === 'link');
  assert.equal(linkNode?.url, 'https://example.com/docs_(v2)');
  const subSecondPara = subList.items[1].children[0];
  assert.equal(subSecondPara.inlines.some((node) => node.type === 'link'), false);

  const tasks = ast[4];
  assert.equal(tasks.type, 'list');
  assert.deepEqual(tasks.items.map((item) => item.task?.checked), [true, false]);

  const callout = ast[5];
  assert.equal(callout.type, 'blockquote');
  assert.equal(callout.callout, 'tip');
  const calloutInlines = callout.children[0].inlines;
  assert.equal(calloutInlines.some((node) => node.type === 'math_inline' && node.tex === 'x^2 + y^2'), true);
  assert.equal(calloutInlines.filter((node) => node.type === 'math_inline').length, 1);

  const code = ast[6];
  assert.equal(code.type, 'code');
  assert.equal(code.lang, 'python');
  assert.match(code.code, /def greet/);

  const snakeInlines = parseInline('foo_bar_baz and *斜体* and **粗体 *内嵌***');
  assert.equal(snakeInlines[0].type, 'text');
  assert.match(snakeInlines[0].text, /^foo_bar_baz/);
  assert.equal(snakeInlines.some((node) => node.type === 'em'), true);
  assert.equal(snakeInlines.some((node) => node.type === 'strong' && node.children.some((c) => c.type === 'em')), true);
});

test('tray icon core crop focuses tightly on the CatCake face instead of wide side tails', () => {
  const { computeCoreCropFromAlpha } = require('../catcake/desktop/renderer/icon-renderer.js');
  const width = 512;
  const height = 512;
  const rgba = new Uint8Array(width * height * 4);
  const fillRect = (x0, y0, x1, y1) => {
    for (let y = y0; y < y1; y += 1) {
      for (let x = x0; x < x1; x += 1) {
        rgba[(y * width + x) * 4 + 3] = 255;
      }
    }
  };
  // Tall head/body on the right half (x: 200..470, y: 140..360) and thin tail extending far left.
  fillRect(200, 140, 470, 360);
  fillRect(20, 310, 200, 350);

  const crop = computeCoreCropFromAlpha(rgba, width, height);
  assert.ok(crop.sSize <= 300, `Expected tight face crop (${crop.sSize} <= 300) rather than full width`);
  assert.ok(crop.sx >= 120, `Expected crop to center toward dense body (${crop.sx} >= 120)`);
  assert.equal(fs.existsSync(path.join(__dirname, '..', 'catcake', 'desktop', 'renderer', 'assets', 'tray-cake-default.png')), true);
});

test('DshRunner collects multi-step thinking and thinkingMs cleanly while excluding tool wait', async (context) => {
  const { runner, configuration } = createFixture(context, `
    (async () => {
      const wait = (ms) => new Promise((r) => setTimeout(r, ms));
      console.log(JSON.stringify({ type: 'session', sessionId: 'session-think-1' }));
      console.log(JSON.stringify({ type: 'status', phase: 'turn_start', turn: 1 }));
      console.log(JSON.stringify({ type: 'status', phase: 'step_start', turn: 1, step: 1 }));
      await wait(160);
      console.log(JSON.stringify({ type: 'thinking', text: '第一步思考内容' }));
      console.log(JSON.stringify({ type: 'tool_call', tool: 'web_fetch' }));
      await wait(240);
      console.log(JSON.stringify({ type: 'tool_result', status: 'completed' }));
      console.log(JSON.stringify({ type: 'status', phase: 'step_start', turn: 1, step: 2 }));
      await wait(140);
      console.log(JSON.stringify({ type: 'thinking', text: '第二步总结' }));
      console.log(JSON.stringify({ type: 'final', reason: { kind: 'completed' }, text: '完成回答' }));
    })();
  `);

  await runner.send('测试思考过程');
  await runner.completion;
  const assistant = runner.state.messages.at(-1);
  assert.equal(assistant.role, 'assistant');
  assert.equal(assistant.text, '完成回答');
  assert.match(assistant.thinking, /第一步思考内容[\s\S]*第二步总结/);
  assert.ok(assistant.thinkingMs >= 200, `Expected thinkingMs >= 200, got ${assistant.thinkingMs}`);
  assert.equal(runner.state.thinking, '');
  assert.equal(runner.state.thinkingMs, 0);

  const restored = new DshRunner(configuration);
  assert.equal(restored.state.messages.at(-1).thinking, assistant.thinking);
  assert.equal(restored.state.messages.at(-1).thinkingMs, assistant.thinkingMs);

  const { formatThinkingDuration, normalizeToolSteps, formatToolCallSummary } = require('../catcake/desktop/renderer/markdown.js');
  assert.equal(formatThinkingDuration(500), '0.5 秒');
  assert.equal(formatThinkingDuration(4200), '4.2 秒');
  assert.equal(formatThinkingDuration(65300), '1 分 5.3 秒');

  const webSearchSummary = formatToolCallSummary('web_call', { action: 'search.query', args: { query: 'ComfyUI 最新节点安装教程与避坑指南说明' } });
  assert.equal(webSearchSummary.label, '联网搜索');
  assert.match(webSearchSummary.target, /^ComfyUI 最新节点/);
  const skillSummary = formatToolCallSummary('skill', { name: 'video-digest' });
  assert.deepEqual(skillSummary, { label: '加载技能', target: 'video-digest', known: true });

  const mergedToolMessages = runner.state.messages.filter((m) => m.role === 'tool');
  assert.equal(mergedToolMessages.length, 1, 'tool_call + tool_result must merge into 1 tool entry without double counting');
  assert.equal(mergedToolMessages[0].tool, 'web_fetch');
  assert.equal(mergedToolMessages[0].status, 'completed');
  assert.equal(mergedToolMessages[0].text, '已完成 读取网页');

  const legacyNormalized = normalizeToolSteps([
    { id: '1', role: 'tool', text: 'Running: web_fetch' },
    { id: '2', role: 'tool', text: 'Running: pwsh' },
    { id: '3', role: 'tool', text: 'Tool result: completed' },
    { id: '4', role: 'tool', text: 'Tool result: error' },
  ]);
  assert.equal(legacyNormalized.length, 2, 'Legacy paired tool logs must not double count');
  assert.equal(legacyNormalized[0].tool, 'web_fetch');
  assert.equal(legacyNormalized[0].status, 'completed');
  assert.equal(legacyNormalized[0].displayText, '已完成 读取网页');
  assert.equal(legacyNormalized[1].tool, 'pwsh');
  assert.equal(legacyNormalized[1].status, 'error');
  assert.equal(legacyNormalized[1].displayText, '失败 执行命令');
});

test('DshRunner defaults DSH_MAX_SEARCH_QUERIES to 8 and propagates custom counts to child env', async (context) => {
  const { runner } = createFixture(context, `
    console.log(JSON.stringify({ type: 'final', reason: { kind: 'completed' }, text: process.env.DSH_MAX_SEARCH_QUERIES || '' }));
  `);
  await runner.send('first');
  await runner.completion;
  assert.equal(runner.state.messages.at(-1).text, '8');

  assert.equal(runner.setMaxSearchQueries(12), 12);
  await runner.send('second');
  await runner.completion;
  assert.equal(runner.state.messages.at(-1).text, '12');
});

test('parseDumpConfigLayers handles !!js tags and layer overrides accurately', () => {
  const harnessDirectory = path.resolve(__dirname, '..', 'runtime', 'qwen4-agent-harness');
  const { parseDumpConfigLayers } = require('../catcake/desktop/dsh-tools-service.cjs');
  const sampleDump = [
    '# == default',
    '- id: tool-bash',
    '  name: "@deepseek-ai/dsh-tool-bash"',
    '  disabled: !!js process.platform === \'win32\'',
    '  config:',
    '    timeoutMs: 1000',
    '# == dsh-tools.patch.yml',
    '- id: tool-bash',
    '  disabled: true',
    '- id: agent-loop',
    '  name: "@deepseek-ai/dsh-agent-loop"',
    '  config:',
    '    maxParallelToolCalls: 12',
  ].join('\n');

  const { layers, rawEntries } = parseDumpConfigLayers(harnessDirectory, sampleDump);
  assert.deepEqual(layers, ['default', 'dsh-tools.patch.yml']);
  const bash = rawEntries.find((item) => item.id === 'tool-bash');
  const loop = rawEntries.find((item) => item.id === 'agent-loop');
  assert.equal(bash.disabled, true);
  assert.equal(bash.source, 'dsh-tools.patch.yml');
  assert.equal(loop.config.maxParallelToolCalls, 12);
});

test('DshToolsService inspects real DSH config dump and manages user patch overrides cleanly', async (context) => {
  const harnessDirectory = path.resolve(__dirname, '..', 'runtime', 'qwen4-agent-harness');
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'catcake-tools-svc-'));
  context.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));

  const { DshToolsService } = require('../catcake/desktop/dsh-tools-service.cjs');
  const service = new DshToolsService({
    harnessDirectory,
    nodeExecutable: process.execPath,
    dataDirectory: dataDir,
  });

  const baseInv = await service.getInventory({ maxSearchQueries: 8 });
  assert.ok(baseInv.entries.length > 20, `Expected >20 DSH entries, got ${baseInv.entries.length}`);
  assert.equal(baseInv.overrideCount, 0);
  assert.equal(baseInv.quickConfig.maxSearchQueries, 8);
  assert.ok(baseInv.layers.some((layer) => layer.includes('dsh-qwen4.patch.yml')));
  assert.ok(baseInv.layers.some((layer) => layer.includes('dsh-work.patch.yml')));

  assert.ok(!baseInv.entries.some(entry => ['mcp-chatlab', 'mcp-tulpa'].includes(entry.id)));
  const browserEntry = baseInv.entries.find((e) => e.id === 'mcp-browser');
  const sysEntry = baseInv.entries.find((e) => e.id === 'system-prompt');
  assert.ok(browserEntry && browserEntry.category === 'mcp' && browserEntry.editable === true);
  assert.equal(browserEntry.version, require(path.join(harnessDirectory, 'package.json')).dependencies['@deepseek-ai/dsh']);
  assert.ok(sysEntry && sysEntry.category === 'system' && sysEntry.editable === false);

  await assert.rejects(() => service.toggleEntry({ entryId: 'system-prompt', disabled: true, maxSearchQueries: 8 }));

  const toggledInv = await service.toggleEntry({ entryId: 'mcp-browser', disabled: true, maxSearchQueries: 8 });
  assert.equal(toggledInv.overrideCount, 1);
  assert.equal(fs.existsSync(service.toolsPatchPath), true);
  const toggledBrowser = toggledInv.entries.find((e) => e.id === 'mcp-browser');
  assert.equal(toggledBrowser.enabled, false);
  assert.equal(toggledBrowser.overridden, true);

  const loopInv = await service.updateEntryConfig({
    entryId: 'agent-loop',
    configPatch: { maxParallelToolCalls: 14 },
    maxSearchQueries: 10,
  });
  assert.equal(loopInv.overrideCount, 2);
  assert.equal(loopInv.quickConfig.maxSearchQueries, 10);
  assert.equal(loopInv.quickConfig.maxParallelToolCalls, 14);

  const clearedOneInv = await service.clearEntryOverride({ entryId: 'mcp-browser', maxSearchQueries: 10 });
  assert.equal(clearedOneInv.overrideCount, 1);
  assert.equal(clearedOneInv.entries.find((e) => e.id === 'mcp-browser').overridden, false);

  const resetInv = await service.resetOverrides({ maxSearchQueries: 8 });
  assert.equal(resetInv.overrideCount, 0);
  assert.equal(fs.existsSync(service.toolsPatchPath), false);
});

test('About page credits the original team and links DSH', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'catcake', 'desktop', 'renderer', 'about.html'), 'utf8');
  assert.match(html, /<h1>猫猫糕-DSH<\/h1>/);
  const thanksHeadingIdx = html.indexOf('特别鸣谢');
  const origIdx = html.indexOf('@渊源远愿');
  assert.ok(thanksHeadingIdx > 0 && origIdx > thanksHeadingIdx);
  assert.match(html, /@黎昼[\s\S]*@Ricer_Chung[\s\S]*@素素素嘻🌱[\s\S]*@Kimi/);
  assert.match(html, /https:\/\/github\.com\/deepseek-ai\/deepseek-harness/);
});

test('DshRunner tracks live step TPS (excluding tool wait) and context occupancy across step_end and restore', async (context) => {
  const { runner } = createFixture(context, `
    const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
    (async () => {
      console.log(JSON.stringify({ type: 'session', sessionId: 'session-metrics-test' }));
      console.log(JSON.stringify({ type: 'status', phase: 'step_start', turn: 1, step: 1 }));
      await wait(110);
      console.log(JSON.stringify({ type: 'tool_call', name: 'web_search', args: { q: 'metrics' } }));
      await wait(450);
      console.log(JSON.stringify({ type: 'tool_result', name: 'web_search', ok: true }));
      console.log(JSON.stringify({
        type: 'status',
        phase: 'step_end',
        turn: 1,
        step: 1,
        usage: {
          inputTokens: 12000,
          outputTokens: 20,
          totalTokens: 15020,
          cacheReadTokens: 3000,
          cacheWriteTokens: 0,
        },
      }));
      await wait(30);
      console.log(JSON.stringify({ type: 'status', phase: 'step_start', turn: 1, step: 2 }));
      await wait(110);
      console.log(JSON.stringify({
        type: 'status',
        phase: 'step_end',
        turn: 1,
        step: 2,
        usage: {
          inputTokens: 6000,
          outputTokens: 10,
          totalTokens: 6010,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
        },
      }));
      console.log(JSON.stringify({ type: 'final', reason: { kind: 'completed' }, text: 'metrics ok' }));
    })();
  `);

  const observedSteps = [];
  runner.on('state', (snapshot) => {
    if (snapshot?.metrics?.step) {
      observedSteps.push({
        step: snapshot.metrics.step,
        tps: snapshot.metrics.tps,
        contextTokens: snapshot.metrics.contextTokens,
      });
    }
  });

  await runner.send('measure tps and context');
  await runner.completion;

  const firstStepSample = observedSteps.find((entry) => entry.step === 1);
  assert.ok(firstStepSample, 'Expected live snapshot published at step 1 step_end');
  assert.equal(firstStepSample.contextTokens, 15020);
  assert.ok(firstStepSample.tps > 0, `Expected positive live step 1 TPS, got ${firstStepSample.tps}`);

  const finalMetrics = runner.state.metrics;
  assert.ok(finalMetrics, 'Expected final metrics persisted on runner.state');
  assert.equal(finalMetrics.step, 2);
  assert.equal(finalMetrics.contextTokens, 6010);
  assert.equal(finalMetrics.lastOutputTokens, 10);
  assert.equal(finalMetrics.totalOutputTokens, 30);
  assert.equal(finalMetrics.contextWindow, 131072);
  assert.ok(finalMetrics.totalInferMs < 400, `Expected tool execution wait excluded from inference ms, got ${finalMetrics.totalInferMs}`);
  assert.ok(finalMetrics.tps > 0 && finalMetrics.avgTps > 0);

  await runner.newConversation();
  assert.equal(runner.state.metrics, null, 'Expected new conversation to reset metrics');

  const archived = runner.snapshot().conversations.find((entry) => String(entry.title || '').includes('measure tps'));
  assert.ok(archived?.id, 'Expected archived conversation entry after newConversation()');
  await runner.selectConversation(archived.id);
  assert.equal(runner.state.metrics?.contextTokens, 6010);
  assert.equal(runner.state.metrics?.totalOutputTokens, 30);
  assert.ok(runner.state.metrics?.tps > 0);
});

test('DshRunner propagates 6-tier reasoningEffort and contextWindow cleanly into DSH env', async (context) => {
  const { runner } = createFixture(context, `
    console.log(JSON.stringify({
      type: 'final',
      reason: { kind: 'completed' },
      text: JSON.stringify({
        effort: process.env.DSH_REASONING_EFFORT || null,
        contextWindow: process.env.DSH_CONTEXT_WINDOW || null,
      }),
    }));
  `);

  await runner.send('default');
  await runner.completion;
  assert.deepEqual(JSON.parse(runner.state.messages.at(-1).text), { effort: 'high', contextWindow: '131072' });

  runner.setReasoningConfig({ reasoningEffort: 'xhigh', contextWindow: 65536 });
  await runner.send('xhigh-64k');
  await runner.completion;
  assert.deepEqual(JSON.parse(runner.state.messages.at(-1).text), { effort: 'xhigh', contextWindow: '65536' });

  runner.setReasoningConfig({ reasoningEffort: 'max', contextWindow: 65536 });
  await runner.send('max-64k');
  await runner.completion;
  assert.deepEqual(JSON.parse(runner.state.messages.at(-1).text), { effort: 'max', contextWindow: '65536' });

  runner.setReasoningConfig({ reasoningEffort: 'minimal', contextWindow: 16384 });
  await runner.send('min-16k');
  await runner.completion;
  assert.deepEqual(JSON.parse(runner.state.messages.at(-1).text), { effort: 'minimal', contextWindow: '16384' });

  runner.setReasoningConfig({ reasoningEffort: 'high', contextWindow: 131072 });
  await runner.send('reset');
  await runner.completion;
  assert.deepEqual(JSON.parse(runner.state.messages.at(-1).text), { effort: 'high', contextWindow: '131072' });
});

test('dsh-qwen4.patch.yml scales contextWindow, maxTokens, and 80% compaction-basic cleanly through 256K', () => {
  const harnessDirectory = path.resolve(__dirname, '..', 'runtime', 'qwen4-agent-harness');
  const yaml = require(path.join(harnessDirectory, 'node_modules', 'js-yaml'));
  const vm = require('node:vm');
  const patchText = fs.readFileSync(path.join(harnessDirectory, 'dsh-qwen4.patch.yml'), 'utf8');
  const { computeScaledCompactionParams } = require('../catcake/desktop/model-providers.cjs');

  const evaluatePatchFor = (ctxValue, ratioValue) => {
    const jsType = new yaml.Type('tag:yaml.org,2002:js', {
      kind: 'scalar',
      construct: (code) => vm.runInNewContext(String(code), {
        process: {
          env: {
            ...(ctxValue === undefined ? {} : { DSH_CONTEXT_WINDOW: String(ctxValue) }),
            ...(ratioValue === undefined ? {} : { DSH_COMPACTION_THRESHOLD_RATIO: String(ratioValue) }),
          },
        },
        Math,
        Number,
      }),
    });
    const schema = yaml.DEFAULT_SCHEMA.extend([jsType]);
    return yaml.load(patchText, { schema });
  };

  for (const [input, expected] of [
    [undefined, { W: 131072, O: 18350, headroom: 7864, retain: 8192 }],
    [131072, { W: 131072, O: 18350, headroom: 7864, retain: 8192 }],
    [262144, { W: 262144, O: 32768, headroom: 15728, retain: 8192 }],
    [98304, { W: 98304, O: 13762, headroom: 5898, retain: 6144 }],
    [65536, { W: 65536, O: 9175, headroom: 3932, retain: 4096 }],
    [32768, { W: 32768, O: 4587, headroom: 1966, retain: 2048 }],
    [16384, { W: 16384, O: 2293, headroom: 983, retain: 1024 }],
  ]) {
    const parsed = evaluatePatchFor(input, undefined);
    const llmEntry = parsed.find((e) => e && e.id === 'llm-pi-ai');
    const compactEntry = parsed.find((e) => e && e.id === 'compaction-basic');
    const model = llmEntry.config.providers['qwen4-local'].models[0];
    const policy = compactEntry.config.modelPolicies[0];

    assert.equal(model.contextWindow, expected.W);
    assert.equal(model.maxTokens, expected.O);
    assert.equal(policy.thresholdRatio, 0.8);
    assert.equal(policy.headroomTokens, expected.headroom);
    assert.equal(policy.retainTokens, expected.retain);

    // Compaction invariants required by @deepseek-ai/dsh-compaction-basic resolveCompactSpec.
    const available = model.contextWindow - model.maxTokens - policy.headroomTokens;
    const trigger = Math.floor(Math.min(model.contextWindow * policy.thresholdRatio, available));
    assert.ok(available > 0, `available tokens positive at W=${expected.W}`);
    assert.equal(trigger, Math.floor(expected.W * 0.8), `must genuinely reach 80% trigger at W=${expected.W}`);
    assert.ok(policy.retainTokens < trigger, `retainTokens < trigger at W=${expected.W}`);

    const jsScaled = computeScaledCompactionParams(expected.W, { maxOutputTokens: 32768 }, true);
    assert.equal(jsScaled.thresholdRatio, 0.8);
    assert.equal(jsScaled.maxTokens, expected.O);
    assert.equal(jsScaled.headroomTokens, expected.headroom);
  }

  const parsed85 = evaluatePatchFor(131072, 85);
  const policy85 = parsed85.find((e) => e && e.id === 'compaction-basic').config.modelPolicies[0];
  const model85 = parsed85.find((e) => e && e.id === 'llm-pi-ai').config.providers['qwen4-local'].models[0];
  assert.equal(policy85.thresholdRatio, 0.85);
  assert.equal(
    Math.floor(Math.min(model85.contextWindow * policy85.thresholdRatio, model85.contextWindow - model85.maxTokens - policy85.headroomTokens)),
    Math.floor(131072 * 0.85),
  );
});

test('DshToolsService.updateEntryConfig preserves base layer fields when applying partial patch', async (context) => {
  const harnessDirectory = path.resolve(__dirname, '..', 'runtime', 'qwen4-agent-harness');
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'catcake-tools-merge-'));
  context.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));

  const { DshToolsService } = require('../catcake/desktop/dsh-tools-service.cjs');
  const service = new DshToolsService({ harnessDirectory, nodeExecutable: process.execPath, dataDirectory: dataDir });
  const updated = await service.updateEntryConfig({
    entryId: 'tool-web',
    configPatch: { fetchTimeoutMs: 60000 },
    maxSearchQueries: 8,
  });
  const toolWeb = updated.entries.find((e) => e.id === 'tool-web');
  assert.equal(toolWeb.config.fetchTimeoutMs, 60000);
  assert.equal(toolWeb.config.search, false, 'Preserves base config key tool-web.search when partially patched');
});

test('ModelProvidersStore supports .ccursor-compatible JSON schema, remote APIs without local Basalt, and real DSH config dump', async (context) => {
  const harnessDirectory = path.resolve(__dirname, '..', 'runtime', 'qwen4-agent-harness');
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'catcake-providers-'));
  context.after(() => fs.rmSync(tempDir, { recursive: true, force: true }));

  const {
    ModelProvidersStore,
    buildDshEnvironmentSecrets,
    assertActiveProviderReadyToRun,
    toPublicProvidersState,
    exportProvidersConfig,
    importProvidersPayload,
  } = require('../catcake/desktop/model-providers.cjs');
  const { DshToolsService } = require('../catcake/desktop/dsh-tools-service.cjs');

  const store = new ModelProvidersStore({ harnessDirectory, dataDirectory: tempDir });
  const initial = store.readConfig();
  assert.equal(initial.activeProviderId, 'qwen4-local');
  assert.equal(initial.activeModelId, 'qwen4-local');

  const imported = importProvidersPayload(initial, {
    $schemaVersion: 1,
    activeProviderId: 'provider-fixture',
    activeModelId: 'model-sol',
    providers: [
      {
        id: 'provider-fixture',
        name: 'fixture-cloud',
        type: 'openai-responses',
        baseUrl: 'https://model.example.invalid/v1',
        auth: { kind: 'apiKey', value: 'sk-super-secret-xyz' },
        models: [
          {
            id: 'model-sol',
            apiModel: 'fixture-model',
            displayName: 'fixture-model',
            thinking: true,
            defaultOn: true,
            thinkingLevel: 'xhigh',
            supportsImages: true,
            noMaxTokens: true,
            contextTokenLimit: 666666,
            contextTokenLimitForMaxMode: 1000000,
            parameters: {
              context: [131072, 271997, 500000, 666666, 1000000],
              fast: true,
              reasoning: ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'],
            },
          },
          {
            id: 'model-plain',
            apiModel: 'plain-chat',
            displayName: 'plain-chat',
            thinking: false,
            supportsImages: false,
            contextTokenLimit: 32768,
          },
        ],
      },
    ],
  }, { mode: 'merge' });

  const saved = store.saveConfig(imported);
  const patchText = fs.readFileSync(store.patchPath, 'utf8');
  assert.doesNotMatch(patchText, /sk-super-secret-xyz/, 'API key secret must never be written into DSH YAML patch');
  assert.match(patchText, /provider: provider-fixture/);
  assert.match(patchText, /model: fixture-model/);
  assert.match(patchText, /supportsMaxOutputTokens: false/);

  const publicState = toPublicProvidersState(saved);
  assert.equal(JSON.stringify(publicState).includes('sk-super-secret-xyz'), false, 'Public chat state masks/omits raw secrets');
  const redactedExport = exportProvidersConfig(saved, { redactSecrets: true });
  assert.equal(JSON.stringify(redactedExport).includes('sk-super-secret-xyz'), false);

  const secretEnv = buildDshEnvironmentSecrets(saved, {});
  assert.equal(secretEnv.DSH_PROVIDER_KEY_PROVIDER_FIXTURE, 'sk-super-secret-xyz');

  // Verify real DSH --dump-config accepts the multi-provider JSON-compiled patch cleanly.
  const toolsSvc = new DshToolsService({ harnessDirectory, nodeExecutable: process.execPath, dataDirectory: tempDir });
  const inv = await toolsSvc.getInventory({ maxSearchQueries: 8, contextWindow: 666666 });
  assert.match(inv.rawDumpYaml, /fixture-model/);
  assert.match(inv.rawDumpYaml, /dsh-providers\.patch\.yml/);

  // Verify DshRunner with remote active provider skips local 127.0.0.1:18180 Basalt preflight.
  const remoteFixturePath = path.join(tempDir, 'remote-fixture.cjs');
  fs.writeFileSync(remoteFixturePath, `
    console.log(JSON.stringify({
      type: 'final',
      reason: { kind: 'completed' },
      text: JSON.stringify({
        keyPresent: process.env.DSH_PROVIDER_KEY_PROVIDER_FIXTURE === 'sk-super-secret-xyz',
        effort: process.env.DSH_REASONING_EFFORT,
        ctx: process.env.DSH_CONTEXT_WINDOW,
      }),
    }));
  `);
  const runner = new DshRunner({
    harnessDirectory,
    workspaceDirectory: tempDir,
    nodeExecutable: process.execPath,
    dataDirectory: tempDir,
    entryPoint: remoteFixturePath,
    providersStore: store,
  });
  assert.equal(runner.isLocalBasaltActive(), false);
  await runner.send('run on remote config');
  await runner.completion;
  assert.deepEqual(JSON.parse(runner.state.messages.at(-1).text), {
    keyPresent: true,
    effort: 'xhigh',
    ctx: '666666',
  });

  // Verify missing API key gives a localized actionable error before spawning DSH.
  assert.throws(
    () => assertActiveProviderReadyToRun({
      ...saved,
      providers: saved.providers.map((p) => (p.id === 'provider-fixture' ? { ...p, auth: { kind: 'apiKey', value: '' } } : p)),
    }, {}),
    /尚未填写 API Key/,
  );
});

test('Conversations isolate workspaces, support quoting A into B without exposing A folder, and support folder delete & orphan cleanup', async (context) => {
  const { runner, configuration } = createFixture(context, `
    const fs = require('node:fs');
    const path = require('node:path');
    const files = fs.readdirSync(process.cwd());
    const idx = process.argv.indexOf('--session-id');
    const sid = idx >= 0 ? process.argv[idx + 1] : 'session-' + Date.now();
    console.log(JSON.stringify({ type: 'session', sessionId: sid }));
    console.log(JSON.stringify({
      type: 'final',
      reason: { kind: 'completed' },
      text: JSON.stringify({ cwd: process.cwd(), files, prompt: stdinText }),
    }));
  `);

  // Conversation A creates an isolated file inside its own workspace.
  await runner.send('Start conversation A');
  await runner.completion;
  const convAId = runner.state.archiveKey;
  const wsA = runner.getWorkspaceDirectory();
  assert.ok(wsA.endsWith(path.join('conversations', convAId)));
  fs.writeFileSync(path.join(wsA, 'only-in-A.txt'), 'secret-A-data');

  // Switch to Conversation B: its workspace must be completely isolated from A.
  runner.newConversation();
  const convBId = runner.state.archiveKey;
  assert.notEqual(convBId, convAId);
  const wsB = runner.getWorkspaceDirectory();
  assert.notEqual(wsB, wsA);

  // Quote Conversation A into Conversation B cleanly.
  const quotedA = runner.quoteConversation(convAId);
  assert.equal(quotedA.id, convAId);
  assert.match(quotedA.quoteText, /Start conversation A/);

  await runner.send({ prompt: 'Compare with A', references: [convAId] });
  await runner.completion;
  const resultB = JSON.parse(runner.state.messages.at(-1).text);
  assert.equal(resultB.cwd, wsB);
  assert.equal(resultB.files.includes('only-in-A.txt'), false, 'Quoting A into B must NOT expose A files in B workspace');
  assert.match(resultB.prompt, /<referenced_conversation[^>]*>/);
  assert.match(resultB.prompt, /Start conversation A/);
  assert.match(resultB.prompt, /严格文件夹隔离约束/);

  // Inspect & delete Conversation A including its isolated workspace folder.
  const inspectA = runner.inspectConversationDelete(convAId);
  assert.equal(inspectA.folder.isolated, true);
  assert.equal(inspectA.folder.exists, true);
  assert.equal(inspectA.folder.fileCount, 1);

  const delRes = runner.deleteConversation({ conversationId: convAId, deleteWorkspace: true });
  assert.equal(delRes.deletedWorkspace, true);
  assert.equal(fs.existsSync(wsA), false, 'Conversation A isolated folder must be deleted');
  assert.equal(fs.existsSync(wsB), true, 'Conversation B folder stays intact');
  assert.equal(fs.existsSync(path.join(configuration.dataDirectory, `${convAId}.json`)), false);

  // Protect shared root workspace from deletion for legacy pre-isolation archives.
  const legacyId = 'conversation-1796740000000';
  fs.writeFileSync(path.join(configuration.dataDirectory, `${legacyId}.json`), JSON.stringify({
    sessionId: 'session-legacy-root',
    messages: [{ id: 'm1', role: 'user', text: 'Legacy root chat', time: 1796740000000 }],
  }));
  const legacyInspect = runner.inspectConversationDelete(legacyId);
  assert.equal(legacyInspect.legacyRootWorkspace, true);
  assert.equal(legacyInspect.folder.isolated, false);
  runner.deleteConversation({ conversationId: legacyId, deleteWorkspace: true });
  assert.equal(fs.existsSync(configuration.workspaceDirectory), true, 'Legacy shared root workspace must NEVER be deleted');

  // Scan & clean unassociated/no-session folders under conversations/.
  const orphanDir = path.join(runner.getConversationsRoot(), 'conversation-orphan-junk');
  fs.mkdirSync(orphanDir, { recursive: true });
  fs.writeFileSync(path.join(orphanDir, 'junk.tmp'), '0123456789');

  const noSessionArchiveId = 'conversation-1796741111111';
  fs.writeFileSync(path.join(configuration.dataDirectory, `${noSessionArchiveId}.json`), JSON.stringify({
    sessionId: null,
    messages: [],
  }));
  const emptyDraftDir = path.join(runner.getConversationsRoot(), noSessionArchiveId);
  fs.mkdirSync(emptyDraftDir, { recursive: true });
  fs.writeFileSync(path.join(emptyDraftDir, 'temp.txt'), 'draft');

  const scan = runner.scanOrphanWorkspaces();
  const names = scan.folders.map((f) => f.name);
  assert.ok(names.includes('conversation-orphan-junk'));
  assert.ok(names.includes(noSessionArchiveId));
  assert.equal(names.includes(convBId), false, 'Active conversation with sessionId must NOT be flagged as garbage');

  const cleaned = runner.cleanOrphanWorkspaces(['conversation-orphan-junk', noSessionArchiveId, convBId]);
  assert.equal(cleaned.deletedCount, 2);
  assert.equal(fs.existsSync(orphanDir), false);
  assert.equal(fs.existsSync(emptyDraftDir), false);
  assert.equal(fs.existsSync(wsB), true, 'cleanOrphanWorkspaces ignores valid active session folder even if passed in');
});

test('deleting an archived conversation keeps it retryable when Windows locks its folder', (context) => {
  const { runner, configuration } = createFixture(context, '');
  const conversationId = runner.state.archiveKey;
  const workspace = runner.ensureWorkspaceDirectory();
  const archive = path.join(configuration.dataDirectory, `${conversationId}.json`);
  runner.addMessage('user', 'retry deletion');
  const nextId = runner.newConversation().archiveKey;
  const removeFolder = context.mock.method(fs, 'rmSync', () => {
    throw Object.assign(new Error('resource busy'), { code: 'EBUSY' });
  });
  try {
    assert.throws(() => runner.deleteConversation({ conversationId }), /busy|占用/);
    assert.equal(fs.existsSync(archive), true);
    assert.equal(runner.state.archiveKey, nextId);
  } finally {
    removeFolder.mock.restore();
  }
  const restarted = new DshRunner(configuration);
  assert.equal(restarted.inspectConversationDelete(conversationId).messageCount, 1);
  assert.equal(restarted.deleteConversation({ conversationId }).deletedWorkspace, true);
  assert.equal(fs.existsSync(workspace), false);
  assert.equal(fs.existsSync(archive), false);
});

test('deleting the current conversation reconnects to the live background run and survives restart', async (context) => {
  const { runner, configuration } = createFixture(context, `
    console.log(JSON.stringify({type:'session',sessionId:'session-background'}));
    console.log(JSON.stringify({type:'final',reason:{kind:'completed'},text:'background reply'}));
  `);
  const backgroundId = runner.state.archiveKey;
  await runner.send('background request');
  const completion = runner.completion;
  const conversationId = runner.newConversation().archiveKey;
  const workspace = runner.ensureWorkspaceDirectory();
  runner.addMessage('user', 'delete this');
  runner.save();
  assert.throws(() => runner.deleteConversation({ conversationId: backgroundId }), /正在后台/);
  const result = runner.deleteConversation({ conversationId });
  await completion;
  assert.equal(result.snapshot.archiveKey, backgroundId);
  assert.equal(result.snapshot.viewBusy, true);
  assert.equal(runner.state.phase, 'completed');
  assert.equal(fs.existsSync(workspace), false);
  const restarted = new DshRunner(configuration);
  assert.deepEqual(restarted.listConversations().map(item => item.id), [backgroundId]);
  assert.equal(restarted.state.messages.at(-1).text, 'background reply');
  const backgroundWorkspace = restarted.getWorkspaceDirectory();
  restarted.deleteConversation({ conversationId: backgroundId, deleteWorkspace: false });
  assert.equal(fs.existsSync(backgroundWorkspace), true);
  const empty = new DshRunner(configuration);
  assert.notEqual(empty.state.archiveKey, backgroundId);
  assert.deepEqual(empty.listConversations(), []);
  assert.deepEqual(empty.state.messages, []);
});

test('a managed engine switch routes summaries to the active peer, never to a remote endpoint', () => {
  const { compileDshOverlayEntries, createDefaultProvidersConfig, createLocalStrataProviderPreset } = require('../catcake/desktop/model-providers.cjs');
  const config = createDefaultProvidersConfig();
  const basalt = config.providers[0];
  const strata = createLocalStrataProviderPreset();
  const remote = { ...structuredClone(basalt), id: 'remote-example', kind: 'remote', baseUrl: 'https://example.invalid/v1' };
  config.providers.push(strata, remote);

  function inspectPolicies(activeProvider) {
    const entries = compileDshOverlayEntries({
      ...config, activeProviderId: activeProvider.id, activeModelId: activeProvider.models[0].id,
    });
    return Object.fromEntries(entries.find(({ id }) => id === 'compaction-basic').config.modelPolicies
      .map((policy) => [policy.provider, policy]));
  }

  const strataPolicies = inspectPolicies(strata);
  assert.equal(strataPolicies[basalt.id].summarizationProvider, strata.id);
  assert.equal(strataPolicies[basalt.id].summarizationModel, strata.models[0].apiModel);
  assert.ok(strataPolicies[basalt.id].maxTokens <= strataPolicies[strata.id].maxTokens);
  assert.equal(strataPolicies[strata.id].summarizationProvider, undefined);
  assert.equal(strataPolicies[remote.id].summarizationProvider, undefined);

  const basaltPolicies = inspectPolicies(basalt);
  assert.equal(basaltPolicies[strata.id].summarizationProvider, basalt.id);
  assert.equal(basaltPolicies[strata.id].summarizationModel, basalt.models[0].apiModel);
  assert.equal(basaltPolicies[basalt.id].summarizationProvider, undefined);

  const remotePolicies = inspectPolicies(remote);
  assert.ok(Object.values(remotePolicies).every((policy) => !policy.summarizationProvider));
});

test('official DSH resumes and compacts a Basalt session with only the Strata endpoint running', async (context) => {
  const { createServer } = require('node:http');
  const { execFile } = require('node:child_process');
  const { promisify } = require('node:util');
  const { compileDshOverlayEntries, createDefaultProvidersConfig, createLocalStrataProviderPreset } = require('../catcake/desktop/model-providers.cjs');
  const harnessDirectory = path.resolve(__dirname, '..', 'runtime', 'qwen4-agent-harness');
  const temporaryDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'catcake-dsh-switch-'));
  const yaml = require(path.join(harnessDirectory, 'node_modules', 'js-yaml'));
  const config = createDefaultProvidersConfig();
  const basalt = config.providers[0];
  const strata = createLocalStrataProviderPreset();
  strata.models[0].selectedContextTokens = 16384;
  config.providers.push(strata);
  const testCode = 'SWITCH-57108';
  const releaseFirstStream = Promise.withResolvers();
  let firstStreamWaiting = false;

  async function startFakeEngine() {
    const requests = [];
    const server = createServer(async (request, response) => {
      try {
        assert.equal(request.url, '/v1/chat/completions');
        let requestBody = '';
        for await (const chunk of request) requestBody += chunk;
        const body = JSON.parse(requestBody);
        // DSH replays the previous prefix and appends a checkpoint request as the last message.
        const isSummary = JSON.stringify(body.messages.at(-1)).includes('CONTEXT CHECKPOINT COMPACTION');
        requests.push({ body, isSummary });
        const content = isSummary ? `The user's test code is ${testCode}.`
          : body.model === strata.models[0].apiModel ? testCode : 'ACK';
        const envelope = { id: 'chatcmpl-fixture', object: 'chat.completion.chunk', model: body.model, created: 1 };
        response.writeHead(200, { 'Content-Type': 'text/event-stream' });
        if (requests.length === 1 && body.model === basalt.models[0].apiModel) {
          const openingChoice = { index: 0, delta: { role: 'assistant', content: 'A' }, finish_reason: null };
          response.write(`data: ${JSON.stringify({ ...envelope, choices: [openingChoice] })}\n\n`);
          firstStreamWaiting = true;
          await Promise.race([releaseFirstStream.promise, delay(8000, undefined, { ref: false })]);
        }
        const streamContent = requests.length === 1 && body.model === basalt.models[0].apiModel ? content.slice(1) : content;
        for (const choice of [
          { index: 0, delta: { content: streamContent, role: 'assistant' }, finish_reason: null },
          { index: 0, delta: {}, finish_reason: 'stop' },
        ]) response.write(`data: ${JSON.stringify({ ...envelope, choices: [choice] })}\n\n`);
        response.end('data: [DONE]\n\n');
      } catch (error) {
        response.writeHead(500).end(error.message);
      }
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const stop = () => new Promise((resolve) => server.close(resolve));
    return { requests, stop, endpoint: `http://127.0.0.1:${server.address().port}/v1` };
  }

  const fakeBasalt = await startFakeEngine();
  const fakeStrata = await startFakeEngine();
  context.after(async () => {
    await Promise.all([fakeBasalt.stop(), fakeStrata.stop()]);
    fs.rmSync(temporaryDirectory, { force: true, recursive: true });
  });
  const overlayPath = path.join(temporaryDirectory, 'provider-overlay.yml');
  const environment = {
    ...process.env,
    DSH_HOME: path.join(temporaryDirectory, 'home'),
    DSH_TELEMETRY_DISABLED: '1',
    DSH_PROJECT_ROOT: harnessDirectory,
    DSH_WORK_PYTHON: path.join(harnessDirectory, '.venv-work', 'Scripts', 'python.exe'),
    DSH_MAX_SEARCH_QUERIES: '12',
    QWEN4_LOCAL_API_KEY: 'local-test-only',
    STRATA_LOCAL_API_KEY: 'local-test-only',
  };

  async function sendHeadless(activeProvider, prompt, sessionId, verifyLiveStream = false) {
    const entries = compileDshOverlayEntries({ ...config, activeProviderId: activeProvider.id, activeModelId: activeProvider.models[0].id });
    const compiledProviders = entries.find(({ id }) => id === 'llm-pi-ai').config.providers;
    compiledProviders[basalt.id].baseURL = fakeBasalt.endpoint;
    compiledProviders[strata.id].baseURL = fakeStrata.endpoint;
    // Test the real DSH work profile without starting unrelated tool processes.
    for (const id of ['web-search-free', 'mcp-documents', 'mcp-media', 'mcp-browser']) entries.push({ id, disabled: true });
    fs.writeFileSync(overlayPath, yaml.dump(entries));
    const argumentsList = [
      path.join(harnessDirectory, 'node_modules', '@deepseek-ai', 'dsh', 'lib', 'bin.js'), 'headless',
      '--patch', path.join(harnessDirectory, 'dsh-qwen4.patch.yml'),
      '--patch', path.join(harnessDirectory, 'dsh-work.patch.yml'),
      ...(verifyLiveStream ? ['--patch', path.join(harnessDirectory, 'dsh-catcake.patch.yml')] : []),
      '--patch', overlayPath, '--permission-mode', 'workspace-write', '--approval-policy', 'never', '--json',
      ...(sessionId ? ['--session-id', sessionId] : []), '-',
    ];
    // The prompt is larger than the Windows argument limit; production also uses stdin.
    const child = promisify(execFile)(process.execPath, argumentsList, {
      cwd: temporaryDirectory, env: { ...environment, CATCAKE_DESKTOP_STREAM: verifyLiveStream ? '1' : '0' }, windowsHide: true, timeout: 45000,
    });
    let streamedWhileResponseOpen = false;
    if (verifyLiveStream) {
      const lines = require('node:readline').createInterface({ input: child.child.stdout, crlfDelay: Infinity });
      lines.on('line', (line) => {
        let event;
        try { event = JSON.parse(line); } catch { return; }
        if (event.type === 'catcake_assistant_live' && event.phase === 'text' && event.text === 'A' && firstStreamWaiting) {
          streamedWhileResponseOpen = true;
          releaseFirstStream.resolve();
        }
      });
    }
    child.child.stdin.end(prompt);
    const { stdout, stderr } = await child;
    assert.doesNotMatch(stderr, /did not activate|without inject/);
    const events = stdout.trim().split(/\r?\n/).map((line) => JSON.parse(line));
    const final = events.find(({ type }) => type === 'final');
    assert.equal(final?.reason?.kind, 'completed');
    if (verifyLiveStream) assert.ok(streamedWhileResponseOpen, 'DSH must emit the first real SSE chunk before the model completes');
    return { sessionId: events.find(({ type }) => type === 'session')?.sessionId, text: final.text };
  }

  const initial = await sendHeadless(basalt, `Remember ${testCode}.\n${'fruit orchard timeline '.repeat(2800)}`, undefined, true);
  assert.ok(initial.sessionId);
  assert.equal(initial.text, 'ACK');
  const searchTool = fakeBasalt.requests[0].body.tools.find((tool) => tool.function?.name === 'web_search');
  assert.match(searchTool?.function?.description, /up to 12/);
  // DSH retains a recent tail and triggers 80% compaction when switching to a tighter 16K Strata window.
  const additionalTurn = await sendHeadless(basalt, `${'retained test conversation '.repeat(900)}\nReply ACK.`, initial.sessionId);
  assert.equal(additionalTurn.sessionId, initial.sessionId);
  await fakeBasalt.stop();

  const continued = await sendHeadless(strata, 'Recall the test code.', initial.sessionId);
  assert.equal(continued.sessionId, initial.sessionId);
  assert.equal(continued.text, testCode);
  assert.deepEqual(fakeStrata.requests.map(({ isSummary }) => isSummary), [true, false]);
  assert.match(JSON.stringify(fakeStrata.requests[0].body.messages), /SWITCH-57108/);
  assert.match(JSON.stringify(fakeStrata.requests[1].body.messages), /<compacted-summary>.*SWITCH-57108/);
});

test('Strata Q8 preset discovery, DSH config compilation, and multi-engine ModelService switching lifecycle', async (context) => {
  const { EventEmitter } = require('node:events');
  const harnessDirectory = path.resolve(__dirname, '..', 'runtime', 'qwen4-agent-harness');
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'catcake-strata-svc-'));
  context.after(() => fs.rmSync(tempDir, { recursive: true, force: true }));

  const {
    ModelProvidersStore,
    getActiveSelection,
    buildDshEnvironmentSecrets,
    resolveStrataDirectory,
    inspectStrataDeployment,
  } = require('../catcake/desktop/model-providers.cjs');
  const { ModelService, buildManagedTarget } = require('../catcake/desktop/model-service.cjs');
  const { DshToolsService } = require('../catcake/desktop/dsh-tools-service.cjs');

  const strataDir = resolveStrataDirectory(harnessDirectory);
  assert.ok(strataDir, 'Expected local Strata deployment under runtime/engines/strata or CATCAKE_STRATA_DIR');
  assert.equal(resolveStrataDirectory(harnessDirectory, path.join(tempDir, 'missing-deployment')), strataDir);
  const deployment = inspectStrataDeployment(strataDir);
  assert.equal(deployment.installed, true, `Missing Strata files: ${deployment.missingFiles.join(', ')}`);
  assert.equal(deployment.modelName, 'qwen4-strata-compact-ple-q8');
  assert.equal(deployment.supportsMtp, true);
  assert.equal(deployment.supportsImages, false);

  const store = new ModelProvidersStore({ harnessDirectory, dataDirectory: tempDir });
  const initial = store.readConfig();
  const { config: detectedCfg, added } = store.ensureDetectedLocalProviders(initial);
  assert.deepEqual(added, ['qwen4-local/qwen4-strata-compact-ple-q8']);
  assert.equal(detectedCfg.activeProviderId, 'qwen4-local');
  assert.equal(detectedCfg.providers.length, 1, 'Basalt and Strata must merge into one single local provider');
  const localProv = detectedCfg.providers.find((p) => p.id === 'qwen4-local' && p.kind === 'local');
  assert.ok(localProv, 'Unified local provider qwen4-local must exist with kind="local"');
  assert.equal(localProv.name, '本地（local）');
  assert.equal(localProv.baseUrl, 'http://127.0.0.1:18180/v1');
  const basaltModel = localProv.models.find((m) => m.id === 'qwen4-local');
  const strataModel = localProv.models.find((m) => m.id === 'qwen4-strata-compact-ple-q8');
  assert.ok(basaltModel && strataModel);
  assert.equal(basaltModel.displayName, 'qwen4-35B-A3B_basalt_mvfp4');
  assert.equal(strataModel.displayName, 'qwen4-35B-A3B_strata_q8');
  assert.equal(strataModel.baseUrl, 'http://127.0.0.1:18181/v1');
  assert.equal(strataModel.localRuntime?.engine, 'strata');

  // Legacy two-provider config on disk (including activeProviderId="qwen4-strata-local" and 0.375/legacy names)
  // auto-merges into ONE local provider and persists cleanly.
  const legacyDir = fs.mkdtempSync(path.join(os.tmpdir(), 'catcake-legacy-names-'));
  context.after(() => fs.rmSync(legacyDir, { recursive: true, force: true }));
  const legacyStore = new ModelProvidersStore({ harnessDirectory, dataDirectory: legacyDir });
  fs.writeFileSync(legacyStore.providersJsonPath, JSON.stringify({
    schemaVersion: 1,
    activeProviderId: 'qwen4-strata-local',
    activeModelId: 'qwen4-strata-compact-ple-q8',
    providers: [
      { id: 'qwen4-local', name: 'Qwen4 / Basalt (Local)', kind: 'local-basalt', baseUrl: 'http://127.0.0.1:18180/v1', models: [{ id: 'qwen4-local', apiModel: 'qwen4-local', displayName: 'Qwen4 35B A3B Local', compaction: { auto: true, thresholdRatio: 0.375 } }] },
      { id: 'qwen4-strata-local', name: 'Qwen4 / Strata Q8 (Local)', kind: 'local-strata', baseUrl: 'http://127.0.0.1:18181/v1', localRuntime: { engine: 'strata', directory: strataDir, profilePath: path.join(strataDir, 'strata-compact-ple-q8.json'), kvCache: 'int8', idleUnloadSec: 60 }, models: [{ id: 'qwen4-strata-compact-ple-q8', apiModel: 'qwen4-strata-compact-ple-q8', displayName: 'Qwen4 Strata Compact PLE-Q8', compaction: { auto: true, thresholdRatio: 0.375 } }] },
    ],
  }, null, 2));
  const migratedCfg = legacyStore.readConfig();
  assert.equal(migratedCfg.providers.length, 1);
  assert.equal(migratedCfg.activeProviderId, 'qwen4-local');
  assert.equal(migratedCfg.activeModelId, 'qwen4-strata-compact-ple-q8');
  assert.equal(migratedCfg.providers[0].id, 'qwen4-local');
  assert.equal(migratedCfg.providers[0].kind, 'local');
  assert.equal(migratedCfg.providers[0].name, '本地（local）');
  assert.equal(migratedCfg.providers[0].models[0].displayName, 'qwen4-35B-A3B_basalt_mvfp4');
  assert.equal(migratedCfg.providers[0].models[0].compaction.thresholdRatio, 0.8);
  assert.equal(migratedCfg.providers[0].models[1].displayName, 'qwen4-35B-A3B_strata_q8');
  assert.equal(migratedCfg.providers[0].models[1].baseUrl, 'http://127.0.0.1:18181/v1');
  assert.equal(migratedCfg.providers[0].models[1].localRuntime?.engine, 'strata');
  assert.equal(migratedCfg.providers[0].models[1].compaction.thresholdRatio, 0.8);
  const persistedMerged = JSON.parse(fs.readFileSync(legacyStore.providersJsonPath, 'utf8'));
  assert.equal(persistedMerged.providers.length, 1);
  assert.equal(persistedMerged.activeProviderId, 'qwen4-local');

  // Re-running ensureDetectedLocalProviders is idempotent and respects manual removal of Strata model.
  const withoutStrata = store.saveConfig({
    ...detectedCfg,
    providers: detectedCfg.providers.map((p) => (
      p.id === 'qwen4-local'
        ? { ...p, models: p.models.filter((m) => m.id !== 'qwen4-strata-compact-ple-q8') }
        : p
    )),
  });
  const secondDetect = store.ensureDetectedLocalProviders(withoutStrata);
  assert.deepEqual(secondDetect.added, []);
  const resetCfg = store.resetToDefault();
  assert.equal(resetCfg.providers.length, 1);
  assert.ok(resetCfg.providers[0].models.some((m) => m.id === 'qwen4-strata-compact-ple-q8'), 'resetToDefault re-registers detected Strata Q8 inside qwen4-local');

  // Existing profiles acquire the larger presets without losing explicit selections.
  const legacyConfig = structuredClone(resetCfg);
  const legacyStrataModel = legacyConfig.providers[0].models.find((m) => m.id === 'qwen4-strata-compact-ple-q8');
  legacyStrataModel.contextTokenLimit = 32768;
  legacyStrataModel.contextTokenLimitForMaxMode = 65536;
  legacyStrataModel.parameters.context = [16384, 32768, 65536];
  legacyConfig.activeProviderId = 'qwen4-local';
  legacyConfig.activeModelId = legacyStrataModel.id;
  assert.equal(getActiveSelection(legacyConfig).contextWindow, 131072);
  assert.equal(getActiveSelection(legacyConfig).endpoint, 'http://127.0.0.1:18181/v1');
  legacyStrataModel.selectedContextTokens = 32768;
  assert.equal(getActiveSelection(legacyConfig).contextWindow, 32768);
  assert.deepEqual(getActiveSelection(legacyConfig).contextOptions.slice(-2), [131072, 262144]);

  // Select Strata Q8 inside unified qwen4-local and verify DSH overlay YAML + secret env + real DSH --dump-config.
  const { active: strataActive } = store.updateSelection({
    providerId: 'qwen4-local',
    modelId: 'qwen4-strata-compact-ple-q8',
    reasoningEffort: 'xhigh',
    contextWindow: 262144,
  });
  assert.equal(strataActive.isLocalStrata, true);
  assert.equal(strataActive.isLocalBasalt, false);
  assert.equal(strataActive.isLocalManaged, true);
  assert.equal(strataActive.endpoint, 'http://127.0.0.1:18181/v1');
  assert.equal(strataActive.contextWindow, 262144);

  const patchText = fs.readFileSync(store.patchPath, 'utf8');
  assert.match(patchText, /http:\/\/127\.0\.0\.1:18181\/v1/);
  assert.match(patchText, /model: qwen4-strata-compact-ple-q8/);
  assert.match(patchText, /apiKeyEnv: STRATA_LOCAL_API_KEY/);

  const secrets = buildDshEnvironmentSecrets(store.readConfig(), {});
  assert.equal(secrets.STRATA_LOCAL_API_KEY, 'local-only');

  const toolsSvc = new DshToolsService({ harnessDirectory, nodeExecutable: process.execPath, dataDirectory: tempDir });
  const inv = await toolsSvc.getInventory({ maxSearchQueries: 8, contextWindow: 262144 });
  assert.match(inv.rawDumpYaml, /qwen4-strata-compact-ple-q8/);
  assert.match(inv.rawDumpYaml, /contextWindow: 262144/);

  // Verify buildManagedTarget builds Strata runtime JSON cleanly with --kv int8 and dynamic --max-ctx.
  const strataTarget = buildManagedTarget(strataActive, { harnessDirectory, dataDirectory: tempDir });
  assert.equal(strataTarget.engine, 'strata');
  assert.equal(strataTarget.port, 18181);
  const spec = strataTarget.prepareLaunch();
  assert.match(spec.command, /python\.exe$/i);
  assert.equal(spec.env.STRATA_API_KEY, 'local-only');
  const runtimeProfile = JSON.parse(fs.readFileSync(strataTarget.runtimeProfilePath, 'utf8'));
  assert.equal(runtimeProfile.lazy_load, true);
  assert.equal(runtimeProfile.idle_unload_s, 0, 'the desktop owns the idle policy even for legacy Strata profiles');
  assert.equal(runtimeProfile.effort, 'high');
  assert.equal(runtimeProfile.thinking, 'on');
  assert.ok(runtimeProfile.args.includes('--kv') && runtimeProfile.args[runtimeProfile.args.indexOf('--kv') + 1] === 'int8');
  assert.equal(runtimeProfile.args[runtimeProfile.args.indexOf('--max-ctx') + 1], '262144');

  // Verify ModelService stops Basalt cleanly before starting Strata, and stops Strata when switching to Remote.
  const launchedCommands = [];
  const runningPorts = new Map();
  const fakeFetch = async (url) => {
    const parsed = new URL(url);
    const port = Number(parsed.port);
    if (!runningPorts.has(port)) {
      const err = new Error('connect ECONNREFUSED');
      err.cause = { code: 'ECONNREFUSED' };
      throw err;
    }
    if (port === 18180) {
      return new Response(JSON.stringify({ service: 'basalt', model: 'qwen4-local', loaded: false, max_context: runningPorts.get(port) }), { status: 200 });
    }
    return new Response(JSON.stringify({ status: 'ok', service: 'strata', model: 'qwen4-strata-compact-ple-q8', loaded: false, max_context: runningPorts.get(port) }), { status: 200 });
  };

  class FakeChild extends EventEmitter {
    constructor(port) {
      super();
      this.pid = 90000 + port;
      this.port = port;
    }
  }
  const fakeChildren = [];
  const svc = new ModelService({
    harnessDirectory,
    dataDirectory: tempDir,
    pollIntervalMs: 5000,
    fetchImpl: fakeFetch,
    spawner: (command, args) => {
      const port = command.toLowerCase().includes('python') ? 18181 : 18180;
      launchedCommands.push({ port, command, args });
      const contextWindow = port === 18180 ? Number(args[args.indexOf('-ContextWindow') + 1]) : strataActive.contextWindow;
      runningPorts.set(port, contextWindow);
      const child = new FakeChild(port);
      fakeChildren.push(child);
      return child;
    },
    stopper: (child) => {
      runningPorts.delete(child.port);
      queueMicrotask(() => child.emit('close', 0));
    },
  });

  const basaltActive = getActiveSelection(store.updateSelection({ providerId: 'qwen4-local', modelId: 'qwen4-local' }).config);
  await svc.start(basaltActive);
  assert.ok(launchedCommands[0].args.includes('-DesktopManagedIdle'));
  assert.equal(svc.state.phase, 'standby');
  assert.equal(svc.state.engine, 'basalt');
  assert.equal(runningPorts.get(18180), 131072);

  const basaltLong = store.updateSelection({ contextWindow: 262144 }).active;
  await svc.switchTarget(basaltLong);
  assert.equal(svc.state.phase, 'standby');
  assert.equal(svc.state.contextWindow, 262144);
  assert.equal(runningPorts.get(18180), 262144, 'Basalt must restart its runtime for the larger context');

  await svc.switchTarget(strataActive);
  assert.equal(svc.state.phase, 'standby');
  assert.equal(svc.state.engine, 'strata');
  assert.equal(svc.state.modelName, 'qwen4-strata-compact-ple-q8');
  assert.equal(runningPorts.has(18180), false, 'Basalt port must be closed before Strata serves');
  assert.equal(runningPorts.has(18181), true);

  // Switch to remote API -> releases Strata GPU process cleanly.
  await svc.switchTarget(null);
  assert.equal(runningPorts.has(18181), false);
  assert.equal(svc.state.engine, 'remote');

  runningPorts.set(18180, 131072); // Independently launched endpoint, not owned by ModelService.
  await svc.switchTarget(basaltLong);
  assert.equal(svc.state.phase, 'error');
  assert.match(svc.state.detail, /131072.+262144/);
  await svc.stop();
  assert.equal(runningPorts.get(18180), 131072);
  assert.equal(launchedCommands.length, 3);
});

test('DshRunner streams live /metrics telemetry states (loading/reading/generating), ignores stale baseline requests, settles decode_tok_s, and falls back to /status', async (context) => {
  const { ModelProvidersStore } = require('../catcake/desktop/model-providers.cjs');
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'catcake-live-tps-'));
  context.after(() => fs.rmSync(directory, { recursive: true, force: true }));

  const providersStore = new ModelProvidersStore({
    harnessDirectory: directory,
    dataDirectory: directory,
  });

  const entryPoint = path.join(directory, 'live-tps-fixture.cjs');
  const step1Gate = path.join(directory, 'step1-gate.flag');
  fs.writeFileSync(entryPoint, `
    const fs = require('node:fs');
    process.stdin.resume();
    process.stdin.on('end', async () => {
      const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
      console.log(JSON.stringify({ type: 'session', sessionId: 'session-live-tps-1' }));
      console.log(JSON.stringify({ type: 'status', phase: 'turn_start', turn: 1 }));
      console.log(JSON.stringify({ type: 'status', phase: 'step_start', turn: 1, step: 1 }));
      const deadline = Date.now() + 5000;
      while (!fs.existsSync(${JSON.stringify(step1Gate)}) && Date.now() < deadline) {
        await wait(15);
      }
      console.log(JSON.stringify({ type: 'tool_call', tool: 'web_search', callId: 'call-live-1', args: { q: 'strata' } }));
      await wait(160);
      console.log(JSON.stringify({ type: 'tool_result', tool: 'web_search', callId: 'call-live-1', status: 'completed' }));
      console.log(JSON.stringify({
        type: 'status',
        phase: 'step_end',
        turn: 1,
        step: 1,
        usage: {
          inputTokens: 3072,
          outputTokens: 60,
          totalTokens: 4156,
          cacheReadTokens: 1024,
          cacheWriteTokens: 0,
        },
      }));
      console.log(JSON.stringify({ type: 'final', reason: { kind: 'completed' }, text: 'live telemetry ok' }));
    });
  `);

  const staleBaselineReq = {
    id: 'req-stale-0',
    time: 1000,
    output_tokens: 8,
    decode_tok_s: 11.1,
    prompt_tokens: 128,
    reused: 0,
    prompt_ms: 900,
    decode_ms: 720,
  };
  const finishedStepReq = {
    id: 'req-step-1',
    time: 2000,
    output_tokens: 60,
    decode_tok_s: 124.6,
    prompt_tokens: 4096,
    reused: 1024,
    prompt_ms: 320,
    decode_ms: 480,
  };

  let metricsStage = 0;
  const queriedUrls = [];
  const telemetryFetch = async (url) => {
    queriedUrls.push(String(url));
    if (String(url).endsWith('/metrics')) {
      metricsStage += 1;
      if (metricsStage === 1) {
        // Baseline query before prompt launch.
        return new Response(JSON.stringify({
          live: { state: 'idle' },
          requests: [staleBaselineReq],
        }), { status: 200 });
      }
      if (metricsStage === 2) {
        return new Response(JSON.stringify({
          live: { state: 'loading', load: { percent: 45 } },
          requests: [staleBaselineReq],
        }), { status: 200 });
      }
      if (metricsStage === 3) {
        return new Response(JSON.stringify({
          live: {
            state: 'reading',
            prompt_total: 4096,
            prompt_read: 2048,
            prompt_tokens: 4096,
            reused: 1024,
            prefill_tok_s_mean: 1840.2,
          },
          requests: [staleBaselineReq],
        }), { status: 200 });
      }
      if (metricsStage === 4) {
        return new Response(JSON.stringify({
          live: {
            state: 'generating',
            tok_s: 118.4,
            tok_s_mean: 114.2,
            generated: 18,
            prompt_tokens: 4096,
            reused: 1024,
          },
          requests: [staleBaselineReq],
        }), { status: 200 });
      }
      if (metricsStage === 5) {
        return new Response(JSON.stringify({
          live: {
            state: 'generating',
            tok_s: 126.2,
            tok_s_mean: 121.0,
            generated: 42,
            prompt_tokens: 4096,
            reused: 1024,
          },
          requests: [staleBaselineReq],
        }), { status: 200 });
      }
      return new Response(JSON.stringify({
        live: { state: 'idle' },
        requests: [finishedStepReq, staleBaselineReq],
      }), { status: 200 });
    }
    return new Response('{}', { status: 404 });
  };

  const runner = new DshRunner({
    harnessDirectory: directory,
    workspaceDirectory: directory,
    nodeExecutable: process.execPath,
    dataDirectory: directory,
    entryPoint,
    providersStore,
    telemetryFetch,
    telemetryPollMs: 25,
  });

  const liveSnapshots = [];
  let openedGate = false;
  runner.on('state', (snapshot) => {
    if (snapshot?.metrics) {
      liveSnapshots.push({ ...snapshot.metrics });
      if (!openedGate && snapshot.metrics.engineState === 'generating' && snapshot.metrics.tps === 126.2) {
        openedGate = true;
        fs.writeFileSync(step1Gate, 'go');
      }
    }
  });

  await runner.send('stream telemetry');
  const result = await runner.completion;
  assert.equal(result.phase, 'completed');
  assert.ok(queriedUrls.every((u) => u === 'http://127.0.0.1:18180/metrics'));
  assert.ok(liveSnapshots.some((m) => m.engineState === 'loading' && m.loadPercent === 45));
  assert.ok(liveSnapshots.some((m) => m.engineState === 'reading' && m.prefillPct === 50 && m.prefillTps === 1840.2 && m.contextTokens === 4096));
  assert.ok(liveSnapshots.some((m) => m.engineState === 'generating' && m.tps === 118.4 && m.liveGenerated === 18 && m.contextTokens === 4114));
  assert.ok(liveSnapshots.some((m) => m.engineState === 'generating' && m.tps === 126.2 && m.liveGenerated === 42 && m.contextTokens === 4138));
  assert.equal(liveSnapshots.some((m) => m.tps === 11.1), false, 'Stale baseline request decode_tok_s must never leak into live metrics');

  const finalMetrics = runner.state.metrics;
  assert.equal(finalMetrics.engineState, 'idle');
  assert.equal(finalMetrics.tps, 124.6);
  assert.equal(finalMetrics.decodeMs, 480);
  assert.equal(finalMetrics.promptMs, 320);
  assert.equal(finalMetrics.prefillTps, 9600);
  assert.equal(finalMetrics.contextTokens, 4156);

  // Verify /status fallback when /metrics returns 404 (no requests[] history available).
  const dir2 = fs.mkdtempSync(path.join(os.tmpdir(), 'catcake-status-tps-'));
  context.after(() => fs.rmSync(dir2, { recursive: true, force: true }));
  const entry2 = path.join(dir2, 'status-fallback-fixture.cjs');
  const gate2 = path.join(dir2, 'gate2.flag');
  fs.writeFileSync(entry2, `
    const fs = require('node:fs');
    process.stdin.resume();
    process.stdin.on('end', async () => {
      const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
      console.log(JSON.stringify({ type: 'session', sessionId: 'session-status-tps-1' }));
      console.log(JSON.stringify({ type: 'status', phase: 'step_start', turn: 1, step: 1 }));
      const deadline = Date.now() + 5000;
      while (!fs.existsSync(${JSON.stringify(gate2)}) && Date.now() < deadline) {
        await wait(15);
      }
      console.log(JSON.stringify({
        type: 'status',
        phase: 'step_end',
        turn: 1,
        step: 1,
        usage: { inputTokens: 512, outputTokens: 20, totalTokens: 532, cacheReadTokens: 0, cacheWriteTokens: 0 },
      }));
      console.log(JSON.stringify({ type: 'final', reason: { kind: 'completed' }, text: 'status fallback ok' }));
    });
  `);

  const store2 = new ModelProvidersStore({ harnessDirectory: dir2, dataDirectory: dir2 });
  const runner2 = new DshRunner({
    harnessDirectory: dir2,
    workspaceDirectory: dir2,
    nodeExecutable: process.execPath,
    dataDirectory: dir2,
    entryPoint: entry2,
    providersStore: store2,
    telemetryPollMs: 25,
    telemetryFetch: async (url) => {
      if (String(url).endsWith('/metrics')) return new Response('not found', { status: 404 });
      if (String(url).endsWith('/status')) {
        return new Response(JSON.stringify({
          busy: true,
          tokens_per_s: 95.3,
          tokens_per_s_mean: 92.1,
          generated: 14,
          prompt_tokens: 512,
        }), { status: 200 });
      }
      return new Response('{}', { status: 404 });
    },
  });

  let openedGate2 = false;
  const fallbackSnapshots = [];
  runner2.on('state', (snapshot) => {
    if (snapshot?.metrics) {
      fallbackSnapshots.push({ ...snapshot.metrics });
      if (!openedGate2 && snapshot.metrics.engineState === 'generating' && snapshot.metrics.tps === 95.3) {
        openedGate2 = true;
        fs.writeFileSync(gate2, 'go');
      }
    }
  });

  await runner2.send('status fallback');
  const res2 = await runner2.completion;
  assert.equal(res2.phase, 'completed');
  assert.ok(fallbackSnapshots.some((m) => m.engineState === 'generating' && m.tps === 95.3));
  assert.equal(runner2.state.metrics.tps, 95.3);
  assert.equal(runner2.state.metrics.engineState, 'idle');
});

test('remote models run multiple conversations concurrently without lock while local models enforce configurable maxLocalConcurrency', async (context) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'catcake-concurrency-'));
  context.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const gateFile = path.join(dir, 'release-all.flag');
  const startedFile = path.join(dir, 'started.log');

  const entryPoint = path.join(dir, 'conc-fixture.cjs');
  fs.writeFileSync(entryPoint, `
    const fs = require('node:fs');
    let prompt = '';
    process.stdin.on('data', (c) => { prompt += c.toString(); });
    process.stdin.on('end', async () => {
      const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
      const tag = prompt.trim();
      const sid = 'session-' + tag.replace(/[^a-z0-9]/gi, '') + '-' + process.pid;
      fs.appendFileSync(${JSON.stringify(startedFile)}, tag + ':' + (process.env.DSH_CONTEXT_WINDOW || '') + '\\n');
      console.log(JSON.stringify({ type: 'session', sessionId: sid }));
      console.log(JSON.stringify({ type: 'status', phase: 'step_start', step: 1 }));
      const deadline = Date.now() + 8000;
      while (!fs.existsSync(${JSON.stringify(gateFile)}) && Date.now() < deadline) {
        await wait(20);
      }
      console.log(JSON.stringify({ type: 'final', reason: { kind: 'completed' }, text: 'done:' + tag }));
    });
  `);

  const { ModelProvidersStore } = require('../catcake/desktop/model-providers.cjs');
  const providersStore = new ModelProvidersStore({ harnessDirectory: dir, dataDirectory: dir });
  providersStore.saveConfig({
    schemaVersion: 1,
    activeProviderId: 'qwen4-local',
    activeModelId: 'qwen4-local',
    providers: [
      providersStore.readConfig().providers[0],
      {
        id: 'fixture-remote',
        name: 'fixture-cloud',
        kind: 'remote',
        type: 'openai-responses',
        baseUrl: 'https://model.example.invalid/v1',
        enabled: true,
        auth: { kind: 'apiKey', value: 'sk-test-remote' },
        models: [
          { id: 'fixture-model', apiModel: 'fixture-model', displayName: 'fixture-model', enabled: true, thinking: true, contextTokenLimit: 131072 },
        ],
      },
    ],
  });

  const runner = new DshRunner({
    harnessDirectory: dir,
    workspaceDirectory: dir,
    nodeExecutable: process.execPath,
    dataDirectory: dir,
    entryPoint,
    providersStore,
  });

  try {
    assert.equal(runner.maxLocalConcurrency, 1);

    // 1. Default maxLocalConcurrency = 1: local conversation A blocks a second local conversation B.
    const snapA = await runner.send('local-A');
    const localKeyA = snapA.archiveKey;
    assert.equal(runner.snapshot().localActiveCount, 1);

    const draftB = runner.newConversation();
    await assert.rejects(runner.send('local-B'), /Local model concurrency limit reached \(1\/1 already running\)/);

    // 2. Raising maxLocalConcurrency to 2 allows local-B to execute in parallel with local-A!
    assert.equal(runner.setMaxLocalConcurrency(2), 2);
    const snapB = await runner.send('local-B');
    const localKeyB = snapB.archiveKey;
    assert.equal(runner.snapshot().localActiveCount, 2);

    // Same conversation still prevents duplicate overlapping sends inside the exact same chat.
    await assert.rejects(runner.send('local-B-dup'), /already running in this conversation/);

    // 3. Switch active model to remote -> zero concurrency lock! Three remote chats start concurrently even while local-A and local-B run.
    runner.setReasoningConfig({ providerId: 'fixture-remote', modelId: 'fixture-model' });
    const remoteKeys = [];
    for (const label of ['remote-1', 'remote-2', 'remote-3']) {
      runner.newConversation();
      const s = await runner.send(label);
      remoteKeys.push(s.archiveKey);
    }

    const busySnap = runner.snapshot();
    assert.equal(busySnap.localActiveCount, 2);
    assert.equal(busySnap.remoteActiveCount, 3);
    assert.equal(busySnap.activeRuns.length, 5);
    assert.equal(busySnap.conversations.filter((c) => c.running).length, 5);
    const completedArchives = [];
    runner.on('run-finished', ({ phase, archiveKey }) => {
      if (phase === 'completed') completedArchives.push(archiveKey);
    });

    // Wait briefly until all 5 child fixtures have spawned and logged, then release gate.
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline) {
      const started = fs.existsSync(startedFile) ? fs.readFileSync(startedFile, 'utf8').trim().split('\n').filter(Boolean) : [];
      if (started.length >= 5) break;
      await delay(25);
    }
    fs.writeFileSync(gateFile, 'go');
    await runner.waitForAll();

    const settled = runner.snapshot();
    assert.equal(settled.busy, false);
    assert.equal(settled.activeRuns.length, 0);
    assert.deepEqual(completedArchives.sort(), [localKeyA, localKeyB, ...remoteKeys].sort());
    for (const [key, expected] of [
      [localKeyA, 'done:local-A'],
      [localKeyB, 'done:local-B'],
      [remoteKeys[0], 'done:remote-1'],
      [remoteKeys[1], 'done:remote-2'],
      [remoteKeys[2], 'done:remote-3'],
    ]) {
      const rec = runner.selectConversation(key);
      assert.equal(rec.messages.at(-1).text, expected);
    }
  } finally {
    fs.writeFileSync(gateFile, 'go');
    await runner.cancelAll();
  }
});

test('DshQuestionBridgeServer and DshRunner handle interactive ask_user_question non-deadlock switching, skip, and cancellation', async (context) => {
  const { DshQuestionBridgeServer } = require('../catcake/desktop/dsh-question-bridge.cjs');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'catcake-question-'));
  context.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const entryPoint = path.join(dir, 'question-fixture.cjs');
  fs.writeFileSync(entryPoint, `
    const http = require('node:http');
    let prompt = '';
    process.stdin.on('data', (c) => { prompt += c.toString(); });
    process.stdin.on('end', () => {
      console.log(JSON.stringify({ type: 'session', sessionId: 'session-ask-' + process.pid }));
      console.log(JSON.stringify({ type: 'tool_call', callId: 'call-q1', tool: 'ask_user_question' }));
      const url = new URL(process.env.CATCAKE_QUESTION_BRIDGE_URL);
      const body = JSON.stringify({
        requestId: 'req-q1',
        runId: process.env.CATCAKE_RUN_ID,
        conversationId: process.env.CATCAKE_CONVERSATION_ID,
        questions: [
          {
            id: 'q1',
            header: '部署目标',
            question: '希望启用哪种模式？',
            options: [
              { label: '本地模式 (Recommended)', description: '数据留在本机' },
              { label: '远端 API', description: '并发更快' },
            ],
          },
          {
            id: 'q2',
            question: '补充说明',
          },
        ],
      });
      const req = http.request({
        hostname: url.hostname,
        port: url.port,
        path: url.pathname,
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(body),
          Authorization: 'Bearer ' + process.env.CATCAKE_QUESTION_BRIDGE_TOKEN,
        },
      }, (res) => {
        const chunks = [];
        res.on('data', (d) => chunks.push(d));
        res.on('end', () => {
          const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
          console.log(JSON.stringify({ type: 'tool_result', callId: 'call-q1', status: 'completed', result: JSON.stringify(parsed) }));
          console.log(JSON.stringify({ type: 'final', reason: { kind: 'completed' }, text: 'answered:' + JSON.stringify(parsed.answers) }));
        });
      });
      req.on('error', (err) => {
        console.error(err.message);
        process.exitCode = 1;
      });
      req.end(body);
    });
  `);

  let runner;
  const bridge = new DshQuestionBridgeServer({
    onQuestionRequest: (payload, signal) => runner.handleQuestionBridgeRequest(payload, signal),
  });
  const bridgeInfo = await bridge.start();
  context.after(() => bridge.stop());

  runner = new DshRunner({
    harnessDirectory: dir,
    workspaceDirectory: dir,
    nodeExecutable: process.execPath,
    dataDirectory: dir,
    entryPoint,
    questionBridge: bridgeInfo,
  });

  // 1. Trigger question, switch to another conversation, verify waitingQuestion flags, switch back, and submit answer.
  const firstSnap = await runner.send('need user choice');
  const convA = firstSnap.archiveKey;
  const waitDeadline = Date.now() + 5000;
  while (!runner.snapshot().pendingQuestion && Date.now() < waitDeadline) {
    await delay(20);
  }
  const qSnap = runner.snapshot();
  assert.equal(qSnap.phase, 'question');
  assert.equal(qSnap.pendingQuestion.requestId, 'req-q1');
  assert.equal(qSnap.pendingQuestion.questions.length, 2);

  // Switch away while A waits for answer (non-deadlocking).
  const convB = runner.newConversation().archiveKey;
  assert.notEqual(convB, convA);
  const bgSnap = runner.snapshot();
  assert.equal(bgSnap.pendingQuestion, null);
  assert.equal(bgSnap.backgroundRuns.length, 1);
  assert.equal(bgSnap.backgroundRuns[0].waitingQuestion, true);
  assert.equal(bgSnap.conversations.find((c) => c.id === convA)?.waitingQuestion, true);

  // Switch back to A and submit answer.
  const backSnap = runner.selectConversation(convA);
  assert.equal(backSnap.pendingQuestion.requestId, 'req-q1');
  runner.answerPendingQuestion({
    archiveKey: convA,
    requestId: 'req-q1',
    answers: [
      { id: 'q1', selected: ['本地模式 (Recommended)'] },
      { id: 'q2', selected: [], custom: '优先保持安全' },
    ],
  });

  await runner.completion;
  const doneSnap = runner.snapshot();
  assert.equal(doneSnap.phase, 'completed');
  assert.equal(doneSnap.pendingQuestion, null);
  assert.match(doneSnap.messages.at(-1).text, /本地模式 \(Recommended\)/);
  assert.match(doneSnap.messages.at(-1).text, /优先保持安全/);

  // 2. Test skip-all returns empty selected arrays cleanly.
  runner.newConversation();
  const skipSnap = await runner.send('test skip');
  const convSkip = skipSnap.archiveKey;
  const skipDeadline = Date.now() + 5000;
  while (!runner.snapshot().pendingQuestion && Date.now() < skipDeadline) {
    await delay(20);
  }
  runner.answerPendingQuestion({ archiveKey: convSkip, requestId: 'req-q1', skipped: true });
  await runner.completion;
  assert.match(runner.snapshot().messages.at(-1).text, /"selected":\[\]/);

  // 3. Test cancelling while waiting for question unblocks cleanly.
  runner.newConversation();
  const cancelSnap = await runner.send('test cancel');
  const convCancel = cancelSnap.archiveKey;
  const cancelDeadline = Date.now() + 5000;
  while (!runner.snapshot().pendingQuestion && Date.now() < cancelDeadline) {
    await delay(20);
  }
  assert.ok(runner.snapshot().pendingQuestion);
  await runner.cancel(convCancel);
  assert.equal(runner.snapshot().phase, 'cancelled');
  assert.equal(runner.snapshot().pendingQuestion, null);
});

async function createPromptRuntime(context, promptConfig = {}) {
  const { createRequire } = require('node:module');
  const { pathToFileURL } = require('node:url');
  const harness = path.resolve(__dirname, '../runtime/qwen4-agent-harness');
  const resolveFromDsh = createRequire(path.join(harness, 'node_modules', '@deepseek-ai', 'dsh', 'package.json'));
  const loadPlugin = name => import(pathToFileURL(resolveFromDsh.resolve(`@deepseek-ai/${name}`)));
  const { Context } = await loadPlugin('cordis');
  const prompts = await loadPlugin('dsh-system-prompt');
  const runtime = new Context();
  context.after(() => runtime.fiber.dispose());
  // The official prompt service now tracks section admission through session projections.
  await runtime.plugin((await loadPlugin('dsh-session-data-persisted')).default);
  await runtime.plugin((await loadPlugin('dsh-session-projection')).default);
  await runtime.plugin(prompts.default);
  await runtime.plugin((await loadPlugin('dsh-user-questions')).default);
  await runtime.plugin(await import('../runtime/qwen4-agent-harness/custom-system-prompt.mjs'), promptConfig);
  await runtime.plugin(await import('../runtime/qwen4-agent-harness/user-questions-bridge.mjs'));
  return { runtime, prompts };
}

test('CatCake refreshes model context across local midnight without changing the system prompt', async (context) => {
  const { runtime, prompts } = await createPromptRuntime(context);
  const systemPrompt = runtime.get('systemPrompt');
  const clock = context.mock.method(Date, 'now', () => new Date(2026, 11, 12, 23, 59).getTime());
  const assembly = await systemPrompt.assemble();
  assert.match(prompts.renderContextSnapshot(assembly), /2026年12月12日星期六.*23:59/);

  clock.mock.mockImplementation(() => new Date(2026, 11, 13, 0, 1).getTime());
  const refreshed = systemPrompt.refreshContext(assembly);
  const snapshot = prompts.renderContextSnapshot(refreshed);
  assert.match(snapshot, /2026年12月13日星期日.*00:01/);
  assert.doesNotMatch(snapshot, /12月12日/);
  assert.equal(prompts.renderPrompt(refreshed), prompts.renderPrompt(assembly));
});

test('DSH tools service manages system prompt customization, complete override, variable validation, and tool-ask-user on real harness', async (context) => {
  const harnessDir = path.resolve(__dirname, '..', 'runtime', 'qwen4-agent-harness');
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'catcake-dsh-prompt-'));
  context.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));

  const { DshToolsService, validatePromptVariables } = require('../catcake/desktop/dsh-tools-service.cjs');
  assert.throws(() => validatePromptVariables('hello {{cwd}}'), /未注册变量/);
  assert.doesNotThrow(() => validatePromptVariables('hello {{model}} via {{provider}}'));
  assert.doesNotThrow(() => validatePromptVariables('literal {{anything}} allowed', { interpolate: false }));

  const svc = new DshToolsService({
    harnessDirectory: harnessDir,
    nodeExecutable: process.execPath,
    dataDirectory: dataDir,
  });

  const initialInv = await svc.getInventory();
  const askUserEntry = initialInv.entries.find((e) => e.id === 'tool-ask-user');
  const sysPromptEntry = initialInv.entries.find((e) => e.id === 'system-prompt');
  const customPromptEntry = initialInv.entries.find((e) => e.id === 'custom-system-prompt');
  assert.ok(askUserEntry && askUserEntry.enabled, 'tool-ask-user should be enabled by default');
  assert.equal(askUserEntry.editable, true, 'tool-ask-user should be toggleable');
  assert.ok(sysPromptEntry && sysPromptEntry.category === 'system' && sysPromptEntry.editable === false);
  assert.ok(customPromptEntry);
  assert.equal(initialInv.systemPrompt.mode, 'default');
  assert.match(initialInv.systemPrompt.defaults.personaPrefix, /\{\{model\}\}/);

  // Cannot disable protected system-prompt core service.
  await assert.rejects(() => svc.toggleEntry({ entryId: 'system-prompt', disabled: true }), /不允许在桌面端停用/);

  // Save custom persona override and verify persistence.
  const personaRes = await svc.saveSystemPromptConfig({
    includeHarnessIdentity: false,
    includeRuntimeContext: true,
    personaPrefix: 'Custom prefix by {{model}}',
    personaSuffix: 'Custom suffix rules.',
    completeEnabled: false,
    completeText: '',
    interpolate: true,
  });
  assert.equal(personaRes.systemPrompt.mode, 'persona');
  assert.equal(personaRes.systemPrompt.effective.includeHarnessIdentity, false);
  assert.equal(personaRes.systemPrompt.effective.personaPrefix, 'Custom prefix by {{model}}');
  assert.equal(svc.getSystemPromptSummarySync().label, '已自定义');

  // Invalid variable must fail fast before writing patch.
  await assert.rejects(() => svc.saveSystemPromptConfig({
    includeHarnessIdentity: true,
    includeRuntimeContext: true,
    personaPrefix: 'bad {{cwd}}',
    personaSuffix: '',
    completeEnabled: false,
    completeText: '',
    interpolate: true,
  }), /未注册变量/);

  // Enable complete replacement mode with custom prompt.
  const completeRes = await svc.saveSystemPromptConfig({
    includeHarnessIdentity: true,
    includeRuntimeContext: true,
    personaPrefix: 'Custom prefix by {{model}}',
    personaSuffix: 'Custom suffix rules.',
    completeEnabled: true,
    completeText: 'Full standalone prompt for {{model}} / {{provider}}',
    interpolate: true,
  });
  assert.equal(completeRes.systemPrompt.mode, 'complete');
  assert.equal(svc.getSystemPromptSummarySync().label, '完整替换');

  const { DshQuestionBridgeServer } = require('../catcake/desktop/dsh-question-bridge.cjs');
  const { runtime, prompts } = await createPromptRuntime(context, {
    completeEnabled: true,
    completeText: 'Standalone {{model}} prompt',
    interpolate: true,
  });
  const systemPrompt = runtime.get('systemPrompt');
  systemPrompt.variable('model', () => 'qwen4-test');
  const assembly = await systemPrompt.assemble();
  const rendered = prompts.renderPrompt(assembly);
  assert.equal(assembly.sections.length, 1);
  assert.equal(rendered, 'Standalone qwen4-test prompt');
  assert.match(prompts.renderContextSnapshot(assembly), /本机当前日期和时间/);

  const bridgeSrv = new DshQuestionBridgeServer({
    onQuestionRequest: async (payload) => ({
      answers: payload.questions.map((q) => ({ id: q.id, selected: ['Yes'] })),
    }),
  });
  const info = await bridgeSrv.start();
  context.after(() => bridgeSrv.stop());
  const prevUrl = process.env.CATCAKE_QUESTION_BRIDGE_URL;
  const prevTok = process.env.CATCAKE_QUESTION_BRIDGE_TOKEN;
  process.env.CATCAKE_QUESTION_BRIDGE_URL = info.url;
  process.env.CATCAKE_QUESTION_BRIDGE_TOKEN = info.token;
  try {
    const asked = await runtime.get('userQuestions').ask({
      questions: [{ id: 'confirm1', question: 'Continue?' }],
    });
    assert.deepEqual(asked, { answers: [{ id: 'confirm1', selected: ['Yes'] }] });
  } finally {
    if (prevUrl === undefined) delete process.env.CATCAKE_QUESTION_BRIDGE_URL;
    else process.env.CATCAKE_QUESTION_BRIDGE_URL = prevUrl;
    if (prevTok === undefined) delete process.env.CATCAKE_QUESTION_BRIDGE_TOKEN;
    else process.env.CATCAKE_QUESTION_BRIDGE_TOKEN = prevTok;
  }

  // Reset overrides back to clean default state.
  const resetRes = await svc.resetSystemPromptConfig();
  assert.equal(resetRes.systemPrompt.mode, 'default');
  assert.equal(resetRes.systemPrompt.overridden, false);
  assert.equal(svc.getSystemPromptSummarySync().label, '默认模板');
});
