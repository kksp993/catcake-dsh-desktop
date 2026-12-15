'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { DshRunner } = require('../catcake/desktop/dsh-runner.cjs');
const { DshQuestionBridgeServer } = require('../catcake/desktop/dsh-question-bridge.cjs');
const {
  MobileBridge,
  computeConfirmCode,
  sanitizeMobileError,
  extractServeHttpsPorts,
} = require('../catcake/desktop/mobile-bridge.cjs');

function createRunnerFixture(context, behavior) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'catcake-mobile-bridge-'));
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

function createBridgeHarness(context, runner, extra = {}) {
  let capturedQrPayload = null;
  let serveStoppedCount = 0;
  let modelUnloadPromise = null;
  const pendingAttachments = extra.pendingAttachments || new Map([
    ['att-desktop-1', { id: 'att-desktop-1', name: 'desktop-secret.png', kind: 'image', size: 123 }],
  ]);

  const tailscaleManager = extra.tailscaleManager || {
    async start(loopbackPort, httpsPort) {
      return {
        baseUrl: `http://127.0.0.1:${loopbackPort}/v1`,
        httpsPort,
        async stop() { serveStoppedCount += 1; },
      };
    },
  };

  const sendAction = async ({ prompt, source = 'desktop', expectedArchiveKey = null, preflightCheck = null } = {}) => {
    if (modelUnloadPromise) {
      await modelUnloadPromise.catch(() => {});
    }
    if (typeof preflightCheck === 'function') preflightCheck();
    if (expectedArchiveKey && runner.state?.archiveKey !== expectedArchiveKey) {
      const err = new Error('Conversation switched');
      err.statusCode = 409;
      err.code = 'CONVERSATION_MISMATCH';
      throw err;
    }
    if (source === 'mobile') {
      return runner.send({ prompt, attachments: [], references: [] });
    }
    return runner.send({ prompt, attachments: [], references: [] });
  };

  const bridge = new MobileBridge({
    runner,
    sendAction,
    getModelState: extra.getModelState || null,
    updateModelConfig: extra.updateModelConfig || null,
    openWorkspaceFile: extra.openWorkspaceFile || null,
    tailscaleManager,
    qrGenerator: async (text) => {
      capturedQrPayload = JSON.parse(text);
      return `data:image/png;base64,${Buffer.from(text).toString('base64')}`;
    },
    options: extra.options || {},
  });

  context.after(async () => {
    await bridge.stop({ reason: 'test_cleanup' });
  });

  return {
    bridge,
    pendingAttachments,
    getQrPayload: () => capturedQrPayload,
    getServeStoppedCount: () => serveStoppedCount,
    setModelUnloadPromise: (p) => { modelUnloadPromise = p; },
  };
}

async function httpJson(url, { method = 'GET', token = '', body = undefined } = {}) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(url, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
    redirect: 'manual',
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { json = null; }
  return { status: res.status, headers: res.headers, json, text };
}

function connectSse(url, token) {
  const events = [];
  let buffer = '';
  let closed = false;
  let req = null;

  const ready = new Promise((resolve, reject) => {
    req = http.request(url, {
      method: 'GET',
      headers: { Authorization: `Bearer ${token}` },
    }, (res) => {
      if (res.statusCode !== 200) {
        let errBody = '';
        res.on('data', (c) => { errBody += c.toString('utf8'); });
        res.on('end', () => reject(new Error(`SSE HTTP ${res.statusCode}: ${errBody}`)));
        return;
      }
      res.setEncoding('utf8');
      res.on('data', (chunk) => {
        buffer += chunk.replace(/\r\n/g, '\n');
        let idx;
        while ((idx = buffer.indexOf('\n\n')) !== -1) {
          const block = buffer.slice(0, idx);
          buffer = buffer.slice(idx + 2);
          if (!block.trim() || block.startsWith(':')) continue;
          let eventName = 'message';
          const dataLines = [];
          for (const line of block.split('\n')) {
            if (line.startsWith('event:')) eventName = line.slice(6).trim();
            else if (line.startsWith('data:')) dataLines.push(line.slice(5).trim());
          }
          if (dataLines.length > 0) {
            try {
              events.push({ event: eventName, data: JSON.parse(dataLines.join('\n')) });
            } catch {
              events.push({ event: eventName, data: dataLines.join('\n') });
            }
          }
        }
      });
      res.on('end', () => { closed = true; });
      res.on('close', () => { closed = true; });
      resolve();
    });
    req.on('error', (err) => {
      closed = true;
      reject(err);
    });
    req.end();
  });

  return {
    ready,
    events,
    isClosed: () => closed,
    close: () => {
      closed = true;
      try { req?.destroy(); } catch { /* ignore */ }
    },
    async waitFor(predicate, timeoutMs = 4000) {
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        const hit = events.find(predicate);
        if (hit) return hit;
        await delay(20);
      }
      throw new Error(`Timed out waiting for SSE event. Received: ${JSON.stringify(events.map((e) => e.event))}`);
    },
    async waitForClose(timeoutMs = 3000) {
      const deadline = Date.now() + timeoutMs;
      while (!closed && Date.now() < deadline) await delay(20);
      if (!closed) throw new Error('Timed out waiting for SSE stream to close');
    },
  };
}

async function pairDevice(bridge, baseUrl, qrPayload, deviceName = 'Pixel Test') {
  const pairPromise = httpJson(`${baseUrl}/pair`, {
    method: 'POST',
    body: { code: qrPayload.code, deviceName },
  });
  const deadline = Date.now() + 2000;
  while (!bridge.getStatus().pendingPair && Date.now() < deadline) await delay(15);
  const pending = bridge.getStatus().pendingPair;
  assert.ok(pending, 'Desktop should receive pendingPair request');
  assert.equal(pending.confirmCode, computeConfirmCode(qrPayload.code, deviceName));
  bridge.approvePair(pending.requestId);
  const res = await pairPromise;
  assert.equal(res.status, 200);
  return res.json;
}

test('A02: default OFF, unauthorized/expired/replayed/rejected/revoked blocked, and SSE closed on revoke', async (context) => {
  const { runner } = createRunnerFixture(context, `
    console.log(JSON.stringify({type:'final',reason:{kind:'completed'},text:'ok'}));
  `);
  const { bridge, getQrPayload, getServeStoppedCount } = createBridgeHarness(context, runner, {
    options: { pairTtlMs: 120 },
  });

  // Default OFF
  assert.equal(bridge.getStatus().enabled, false);
  assert.equal(bridge.isRunning(), false);

  await bridge.startSharing();
  const qr1 = getQrPayload();
  const baseUrl = qr1.url;
  assert.equal(qr1.v, 1);
  assert.ok(qr1.code);

  // Unauthorized without token
  const unauth = await httpJson(`${baseUrl}/state`);
  assert.equal(unauth.status, 401);

  // Credential in URL query string rejected
  const queryToken = await httpJson(`${baseUrl}/state?token=abc`);
  assert.equal(queryToken.status, 400);
  assert.equal(queryToken.json.code, 'CREDENTIAL_IN_URL');

  // Expired code rejected
  await delay(160);
  const expiredRes = await httpJson(`${baseUrl}/pair`, {
    method: 'POST',
    body: { code: qr1.code, deviceName: 'Phone' },
  });
  assert.equal(expiredRes.status, 401);
  assert.equal(expiredRes.json.code, 'PAIR_CODE_EXPIRED');

  // Refresh with longer TTL for reject + replay + approve + revoke checks
  bridge.pairTtlMs = 60_000;
  await bridge.refreshPairingTicket();
  const qr2 = getQrPayload();

  // Reject pairing fails and consumes code (cannot replay)
  const rejectPairReq = httpJson(`${baseUrl}/pair`, {
    method: 'POST',
    body: { code: qr2.code, deviceName: 'Rejected Phone' },
  });
  while (!bridge.getStatus().pendingPair) await delay(10);
  bridge.rejectPair(bridge.getStatus().pendingPair.requestId);
  const rejectPairRes = await rejectPairReq;
  assert.equal(rejectPairRes.status, 403);
  assert.equal(rejectPairRes.json.code, 'PAIR_REJECTED');

  const replayRes = await httpJson(`${baseUrl}/pair`, {
    method: 'POST',
    body: { code: qr2.code, deviceName: 'Replay Phone' },
  });
  assert.equal(replayRes.status, 401);

  // Approve new phone
  await bridge.refreshPairingTicket();
  const qr3 = getQrPayload();
  const paired = await pairDevice(bridge, baseUrl, qr3, 'My Android');
  assert.ok(paired.token);
  assert.equal(paired.archiveKey, runner.state.archiveKey);

  // Open SSE, then revoke -> SSE receives revoked & closes; old token rejected
  const sse = connectSse(`${baseUrl}/events`, paired.token);
  await sse.ready;
  await sse.waitFor((e) => e.event === 'snapshot');

  bridge.revokeDevice();
  await sse.waitFor((e) => e.event === 'revoked');
  await sse.waitForClose();
  sse.close();

  const afterRevoke = await httpJson(`${baseUrl}/state`, { token: paired.token });
  assert.equal(afterRevoke.status, 401);

  // Stop cleans up only owned serve handle
  await bridge.stop({ reason: 'user_stop' });
  assert.equal(getServeStoppedCount(), 1);
  assert.equal(bridge.isRunning(), false);
});

test('A02/Section5: extractServeHttpsPorts detects occupied HTTPS ports without touching unrelated mappings', () => {
  const ports = extractServeHttpsPorts(
    { Web: { 'host.ts.net:8443': { Handlers: { '/': { Proxy: 'http://127.0.0.1:9000' } } } } },
    'https://host.ts.net:443/\nhttps://host.ts.net:8443/',
  );
  assert.equal(ports.has(8443), true);
  assert.equal(ports.has(443), true);
  assert.equal(ports.has(9443), false);
});

test('A03: desktop conversation A + mobile continuation share exact session and leave desktop attachments untouched', async (context) => {
  const { runner } = createRunnerFixture(context, `
    const sid = process.argv.includes('--session-id') ? process.argv[process.argv.indexOf('--session-id') + 1] : 'session-a-1';
    const promptArg = stdinText.trim();
    console.log(JSON.stringify({ type: 'session', sessionId: sid }));
    console.log(JSON.stringify({ type: 'final', reason: { kind: 'completed' }, text: 'echo:' + promptArg + ':' + sid }));
  `);
  const { bridge, getQrPayload, pendingAttachments } = createBridgeHarness(context, runner);

  // Desktop sends first message in A
  await runner.send('desktop-phrase-42');
  await runner.completion;
  const archiveA = runner.state.archiveKey;

  await bridge.startSharing();
  const qr = getQrPayload();
  const baseUrl = qr.url;
  const creds = await pairDevice(bridge, baseUrl, qr, 'OnePlus');

  const stateBefore = await httpJson(`${baseUrl}/state`, { token: creds.token });
  assert.equal(stateBefore.status, 200);
  assert.equal(stateBefore.json.archiveKey, archiveA);
  assert.equal(stateBefore.json.messages.length, 2);
  assert.equal(stateBefore.json.messages[0].text, 'desktop-phrase-42');

  // Mobile sends follow-up
  const postRes = await httpJson(`${baseUrl}/messages`, {
    method: 'POST',
    token: creds.token,
    body: { archiveKey: archiveA, operationId: 'op-a03-1', prompt: '  mobile-followup-99  ' },
  });
  assert.equal(postRes.status, 202);
  assert.equal(postRes.json.accepted, true);
  await runner.completion;

  // Desktop attachments must not be consumed by mobile send
  assert.equal(pendingAttachments.has('att-desktop-1'), true);

  // Both sides have identical 4 messages (2 user, 2 assistant) on the exact same session
  assert.equal(runner.state.messages.length, 4);
  assert.equal(runner.state.messages[2].role, 'user');
  assert.equal(runner.state.messages[2].text, 'mobile-followup-99');
  assert.equal(runner.state.messages[3].role, 'assistant');
  assert.equal(runner.state.messages[3].text, 'echo:mobile-followup-99:session-a-1');

  const stateAfter = await httpJson(`${baseUrl}/state`, { token: creds.token });
  assert.equal(stateAfter.json.messages.length, 4);
  assert.equal(stateAfter.json.messages[2].text, 'mobile-followup-99');
  assert.equal(stateAfter.json.messages[3].text, 'echo:mobile-followup-99:session-a-1');
});

test('A04: streaming live replacement sequence 甲 -> 甲乙 -> 空 -> 丙 -> final 丙 and tool output privacy', async (context) => {
  const { runner } = createRunnerFixture(context, `
    const emit = (obj) => console.log(JSON.stringify(obj));
    const live = (phase, attempt, extra = {}) => emit({ type: 'catcake_assistant_live', phase, attempt, ...extra });
    const run = async () => {
      emit({ type: 'tool_call', callId: 'c1', tool: 'read_file', input: { path: 'C:\\\\secret\\\\keys.txt' } });
      await new Promise((r) => setTimeout(r, 30));
      emit({ type: 'tool_result', callId: 'c1', status: 'completed', output: 'RAW_SECRET_CONTENT' });
      live('start', 'a1');
      live('text', 'a1', { text: '甲' });
      await new Promise((r) => setTimeout(r, 25));
      live('text', 'a1', { text: '乙' });
      await new Promise((r) => setTimeout(r, 25));
      live('end', 'a1', { committed: false });
      await new Promise((r) => setTimeout(r, 25));
      live('start', 'a2');
      live('text', 'a2', { text: '丙' });
      await new Promise((r) => setTimeout(r, 25));
      live('end', 'a2', { committed: true });
      emit({ type: 'final', reason: { kind: 'completed' }, text: '丙' });
    };
    void run();
  `);
  const { bridge, getQrPayload } = createBridgeHarness(context, runner);
  await bridge.startSharing();
  const qr = getQrPayload();
  const creds = await pairDevice(bridge, qr.url, qr, 'Phone-A04');

  const sse = connectSse(`${qr.url}/events`, creds.token);
  await sse.ready;
  await sse.waitFor((e) => e.event === 'snapshot');

  const sendRes = await httpJson(`${qr.url}/messages`, {
    method: 'POST',
    token: creds.token,
    body: { archiveKey: creds.archiveKey, operationId: 'op-a04-1', prompt: 'stream test' },
  });
  assert.equal(sendRes.status, 202);
  await runner.completion;
  await sse.waitFor((e) => e.event === 'phase' && e.data.phase === 'completed');

  const liveTexts = sse.events.filter((e) => e.event === 'live').map((e) => e.data.text);
  assert.deepEqual(liveTexts, ['甲', '甲乙', '', '丙', '']);

  // Also verify disconnect mid-run recovers final answer on /state
  const sse2 = connectSse(`${qr.url}/events`, creds.token);
  await sse2.ready;
  await sse2.waitFor((e) => e.event === 'snapshot');
  sse2.close();
  const sendRes2 = await httpJson(`${qr.url}/messages`, {
    method: 'POST',
    token: creds.token,
    body: { archiveKey: creds.archiveKey, operationId: 'op-a04-2', prompt: 'disconnect test' },
  });
  assert.equal(sendRes2.status, 202);
  await runner.completion;
  const recoveredState = await httpJson(`${qr.url}/state`, { token: creds.token });
  assert.equal(recoveredState.status, 200);
  assert.equal(recoveredState.json.messages.at(-1).text, '丙');

  const allJson = JSON.stringify(sse.events);
  assert.equal(allJson.includes('RAW_SECRET_CONTENT'), false);
  assert.equal(allJson.includes('keys.txt'), false);

  const stateRes = await httpJson(`${qr.url}/state`, { token: creds.token });
  assert.equal(stateRes.status, 200);
  const toolMsg = stateRes.json.messages.find((m) => m.role === 'tool');
  assert.deepEqual(Object.keys(toolMsg).sort(), ['durationMs', 'id', 'role', 'status', 'time', 'tool']);
  assert.equal(toolMsg.tool, 'read_file');
  assert.equal(toolMsg.status, 'completed');
  assert.equal(stateRes.json.messages.at(-1).text, '丙');
  sse.close();
});

test('A05: interactive ask_user_question answers, desktop-first 409 conflict, and targeted cancel preserving B', async (context) => {
  const { runner } = createRunnerFixture(context, `
    const mode = stdinText.trim();
    if (mode.includes('bg-B')) {
      setInterval(() => {}, 1000);
    } else {
      const bridgeUrl = process.env.CATCAKE_QUESTION_BRIDGE_URL;
      const bridgeToken = process.env.CATCAKE_QUESTION_BRIDGE_TOKEN;
      const runId = process.env.CATCAKE_RUN_ID;
      const convId = process.env.CATCAKE_CONVERSATION_ID;
      fetch(bridgeUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + bridgeToken },
        body: JSON.stringify({
          runId,
          conversationId: convId,
          requestId: 'req-q-1',
          questions: [
            { id: 'q1', header: '风格', question: '选一种', multiSelect: false, options: [{ label: '简洁' }, { label: '详细' }] },
            { id: 'q2', header: '格式', question: '可多选', multiSelect: true, options: [{ label: 'Markdown' }, { label: 'JSON' }] },
          ],
        }),
      }).then((r) => r.json()).then((ans) => {
        console.log(JSON.stringify({ type: 'final', reason: { kind: 'completed' }, text: 'answered:' + JSON.stringify(ans.answers) }));
      }).catch(() => {
        process.exitCode = 1;
      });
    }
  `);

  const qBridge = new DshQuestionBridgeServer({
    onQuestionRequest: (payload, signal) => runner.handleQuestionBridgeRequest(payload, signal),
  });
  const qInfo = await qBridge.start();
  context.after(async () => {
    await runner.cancelAll().catch(() => {});
    await qBridge.stop().catch(() => {});
  });
  runner.setQuestionBridge(qInfo);
  runner.setMaxLocalConcurrency(2);

  // Start background session B first so B is running
  await runner.send('bg-B');
  const archiveB = runner.state.archiveKey;

  // Create and switch to session A, then share A
  runner.newConversation();
  const archiveA = runner.state.archiveKey;
  const { bridge, getQrPayload } = createBridgeHarness(context, runner);
  await bridge.startSharing();
  const qr = getQrPayload();
  const creds = await pairDevice(bridge, qr.url, qr, 'Phone-A05');

  // Start A with ask_user_question
  const sendRes = await httpJson(`${qr.url}/messages`, {
    method: 'POST',
    token: creds.token,
    body: { archiveKey: archiveA, operationId: 'op-a05-send', prompt: 'ask-A' },
  });
  assert.equal(sendRes.status, 202);
  const runIdA = sendRes.json.runId;

  const deadline = Date.now() + 4000;
  while (!runner.getRunForArchiveKey(archiveA)?.state?.pendingQuestion && Date.now() < deadline) {
    await delay(20);
  }
  const stateQ = await httpJson(`${qr.url}/state`, { token: creds.token });
  assert.equal(stateQ.json.phase, 'question');
  assert.equal(stateQ.json.pendingQuestion.requestId, 'req-q-1');

  // Submit answers (single + multi + custom)
  const ansRes = await httpJson(`${qr.url}/answers`, {
    method: 'POST',
    token: creds.token,
    body: {
      archiveKey: archiveA,
      runId: runIdA,
      requestId: 'req-q-1',
      operationId: 'op-a05-ans-1',
      skipped: false,
      answers: [
        { id: 'q1', selected: ['简洁'] },
        { id: 'q2', selected: ['Markdown', 'JSON'], custom: '带摘要' },
      ],
    },
  });
  assert.equal(ansRes.status, 200);
  await runner.getRunForArchiveKey(archiveA)?.completion;
  assert.match(runner.state.messages.at(-1).text, /简洁.*Markdown.*JSON.*带摘要/);

  // Explicit skip + desktop-answered-first 409 conflict
  const sendSkip = await httpJson(`${qr.url}/messages`, {
    method: 'POST',
    token: creds.token,
    body: { archiveKey: archiveA, operationId: 'op-a05-send-skip', prompt: 'ask-A-skip' },
  });
  assert.equal(sendSkip.status, 202);
  const runIdSkip = sendSkip.json.runId;
  const dlSkip = Date.now() + 4000;
  while (!runner.getRunForArchiveKey(archiveA)?.state?.pendingQuestion && Date.now() < dlSkip) await delay(20);
  const skipRes = await httpJson(`${qr.url}/answers`, {
    method: 'POST',
    token: creds.token,
    body: { archiveKey: archiveA, runId: runIdSkip, requestId: 'req-q-1', operationId: 'op-a05-ans-skip', skipped: true, answers: [] },
  });
  assert.equal(skipRes.status, 200);
  await runner.getRunForArchiveKey(archiveA)?.completion;

  const sendConflict = await httpJson(`${qr.url}/messages`, {
    method: 'POST',
    token: creds.token,
    body: { archiveKey: archiveA, operationId: 'op-a05-send-conflict', prompt: 'ask-A-desktop-first' },
  });
  assert.equal(sendConflict.status, 202);
  const runIdConflict = sendConflict.json.runId;
  const dlConf = Date.now() + 4000;
  while (!runner.getRunForArchiveKey(archiveA)?.state?.pendingQuestion && Date.now() < dlConf) await delay(20);
  // Desktop answers first
  runner.answerPendingQuestion({ archiveKey: archiveA, requestId: 'req-q-1', skipped: true, answers: [] });
  const staleAnsRes = await httpJson(`${qr.url}/answers`, {
    method: 'POST',
    token: creds.token,
    body: { archiveKey: archiveA, runId: runIdConflict, requestId: 'req-q-1', operationId: 'op-a05-ans-stale', skipped: false, answers: [{ id: 'q1', selected: ['简洁'] }] },
  });
  assert.equal(staleAnsRes.status, 409);
  assert.equal(staleAnsRes.json.code, 'QUESTION_STALE');
  await runner.getRunForArchiveKey(archiveA)?.completion;

  // Stale runId cancel rejected, and cancelling a new run in A does not stop background B
  const staleCancel = await httpJson(`${qr.url}/cancel`, {
    method: 'POST',
    token: creds.token,
    body: { archiveKey: archiveA, runId: runIdA, operationId: 'op-a05-cancel-stale' },
  });
  assert.equal(staleCancel.status, 409);

  // Start another task in A and cancel it -> B must still be running!
  const send2 = await httpJson(`${qr.url}/messages`, {
    method: 'POST',
    token: creds.token,
    body: { archiveKey: archiveA, operationId: 'op-a05-send-2', prompt: 'bg-B-wait-in-A' },
  });
  assert.equal(send2.status, 202);
  const runIdA2 = send2.json.runId;
  const cancelA = await httpJson(`${qr.url}/cancel`, {
    method: 'POST',
    token: creds.token,
    body: { archiveKey: archiveA, runId: runIdA2, operationId: 'op-a05-cancel-2' },
  });
  assert.equal(cancelA.status, 202);
  await runner.getRunForArchiveKey(archiveA)?.completion;
  assert.ok(runner.getRunForArchiveKey(archiveB), 'Cancelling A must not cancel background run B');
  await runner.cancel(archiveB);
});

test('A06: unloadPending switch race blocked, operationId deduplicated/conflict-checked, and B switch pauses A', async (context) => {
  const { runner } = createRunnerFixture(context, `
    console.log(JSON.stringify({type:'final',reason:{kind:'completed'},text:'done:' + stdinText.trim()}));
  `);
  const { bridge, getQrPayload, setModelUnloadPromise } = createBridgeHarness(context, runner);
  runner.addMessage('user', 'seed-A');
  runner.save();
  const archiveA = runner.state.archiveKey;

  await bridge.startSharing();
  const qr = getQrPayload();
  const creds = await pairDevice(bridge, qr.url, qr, 'Phone-A06');

  // 1) Simulate model unloadPending while desktop switches to B before unload finishes
  let resolveUnload;
  setModelUnloadPromise(new Promise((r) => { resolveUnload = r; }));

  const inflightSend = httpJson(`${qr.url}/messages`, {
    method: 'POST',
    token: creds.token,
    body: { archiveKey: archiveA, operationId: 'op-race-1', prompt: 'should not hit B' },
  });
  await delay(30);
  runner.newConversation(); // Desktop switches to B (secret B!)
  runner.addMessage('user', 'PRIVATE_B_MESSAGE');
  const archiveB = runner.state.archiveKey;
  resolveUnload();

  const raceRes = await inflightSend;
  assert.equal(raceRes.status, 409);
  assert.equal(runner.state.archiveKey, archiveB);
  assert.equal(runner.state.messages.length, 1);

  // While on B, mobile cannot read B or send, and status is paused
  const readOnB = await httpJson(`${qr.url}/state`, { token: creds.token });
  assert.equal(readOnB.status, 409);
  assert.equal(JSON.stringify(readOnB).includes('PRIVATE_B_MESSAGE'), false);
  assert.equal(bridge.getStatus().paused, true);
  assert.equal(bridge.getStatus().canResume, false);

  // Returning to A does NOT auto-resume until desktop calls resumeSharing()
  runner.selectConversation(archiveA);
  assert.equal(bridge.getStatus().paused, true);
  assert.equal(bridge.getStatus().canResume, true);
  const beforeResume = await httpJson(`${qr.url}/state`, { token: creds.token });
  assert.equal(beforeResume.status, 409);

  bridge.resumeSharing();
  assert.equal(bridge.getStatus().paused, false);
  setModelUnloadPromise(null);

  // 2) Double-click / duplicate operationId returns cached receipt without starting 2nd run
  const [r1, r2] = await Promise.all([
    httpJson(`${qr.url}/messages`, {
      method: 'POST',
      token: creds.token,
      body: { archiveKey: archiveA, operationId: 'op-dedupe-1', prompt: 'once-only' },
    }),
    httpJson(`${qr.url}/messages`, {
      method: 'POST',
      token: creds.token,
      body: { archiveKey: archiveA, operationId: 'op-dedupe-1', prompt: 'once-only' },
    }),
  ]);
  assert.equal(r1.status, 202);
  assert.equal(r2.status, 202);
  assert.equal(r1.json.runId, r2.json.runId);
  await runner.completion;
  assert.equal(runner.state.messages.filter((m) => m.role === 'user' && m.text === 'once-only').length, 1);

  // Same operationId with different payload -> 409 conflict
  const conflictRes = await httpJson(`${qr.url}/messages`, {
    method: 'POST',
    token: creds.token,
    body: { archiveKey: archiveA, operationId: 'op-dedupe-1', prompt: 'different-prompt' },
  });
  assert.equal(conflictRes.status, 409);
  assert.equal(conflictRes.json.code, 'OPERATION_CONFLICT');
});

test('A09: synthetic secrets, thinking, internal paths, and non-shared B data never leak; approval state surfaced', async (context) => {
  const { runner } = createRunnerFixture(context, `
    console.log(JSON.stringify({type:'thinking',text:'SECRET_THINKING_TRACE'}));
    console.log(JSON.stringify({type:'tool_call',callId:'t1',tool:'web_search',input:{apiKey:'sk-secret-999999999999'}}));
    console.log(JSON.stringify({type:'tool_result',callId:'t1',status:'completed',output:'C:\\\\Users\\\\private\\\\secret.txt'}));
    console.log(JSON.stringify({type:'final',reason:{kind:'completed'},text:'safe reply'}));
  `);
  const { bridge, getQrPayload } = createBridgeHarness(context, runner);

  // Add synthetic unshared conversation B
  runner.addMessage('user', 'UNSHARED_B_SECRET_TITLE');
  const archiveB = runner.state.archiveKey;
  runner.newConversation();
  const archiveA = runner.state.archiveKey;

  await bridge.startSharing();
  const qr = getQrPayload();
  const creds = await pairDevice(bridge, qr.url, qr, 'Phone-A09');

  // Run A
  await httpJson(`${qr.url}/messages`, {
    method: 'POST',
    token: creds.token,
    body: { archiveKey: archiveA, operationId: 'op-a09', prompt: 'run check' },
  });
  await runner.completion;

  // Desktop approval pending state
  bridge.setDesktopApprovalPending(true);
  const approvalState = await httpJson(`${qr.url}/state`, { token: creds.token });
  assert.equal(approvalState.json.phase, 'approval_required');
  assert.equal(approvalState.json.desktopApprovalPending, true);
  bridge.setDesktopApprovalPending(false);

  const state = await httpJson(`${qr.url}/state`, { token: creds.token });
  const serialized = JSON.stringify(state.json);
  assert.equal(serialized.includes('SECRET_THINKING_TRACE'), false);
  assert.equal(serialized.includes('sk-secret-'), false);
  assert.equal(serialized.includes('UNSHARED_B_SECRET_TITLE'), false);
  assert.equal(serialized.includes(archiveB), false);
  assert.equal(serialized.includes('conversations'), false);
  assert.equal(serialized.includes('workspace'), false);

  // Error sanitization strips paths, stack traces, and tokens
  const sanitized = sanitizeMobileError(new Error('Failed at C:\\Users\\FixtureUser\\secret.json Bearer abcdefgh123456\n    at Object.<anonymous> (D:\\foo\\bar.js:10:2)'));
  assert.equal(sanitized.includes('FixtureUser'), false);
  assert.equal(sanitized.includes('abcdefgh123456'), false);
  assert.equal(sanitized.includes('bar.js'), false);

  // Deleting A revokes device and stops sharing
  runner.newConversation();
  runner.deleteConversation({ conversationId: archiveA, deleteWorkspace: false });
  await delay(50);
  assert.equal(bridge.getStatus().enabled, false);
});

test('Full conversation access (accessScope=all): list, desktop switch sync, mobile new & select, and live downgrade to single', async (context) => {
  const { runner } = createRunnerFixture(context, `
    console.log(JSON.stringify({type:'final',reason:{kind:'completed'},text:'full-access-reply:' + stdinText.trim()}));
  `);
  const { bridge, getQrPayload, pendingAttachments } = createBridgeHarness(context, runner);

  runner.addMessage('user', '会话A首发消息');
  const archiveA = runner.state.archiveKey;
  runner.newConversation();
  runner.addMessage('user', '会话B首发消息');
  const archiveB = runner.state.archiveKey;

  // Start in single mode first: /v1/conversations endpoints must reject with 403
  await bridge.startSharing({ accessScope: 'single' });
  const qr = getQrPayload();
  const creds = await pairDevice(bridge, qr.url, qr, 'Phone-Full');
  assert.equal(creds.accessScope, 'single');

  const forbiddenList = await httpJson(`${qr.url}/conversations`, { token: creds.token });
  assert.equal(forbiddenList.status, 403);
  assert.equal(forbiddenList.json.code, 'SCOPE_FORBIDDEN');

  const forbiddenNew = await httpJson(`${qr.url}/conversations/new`, {
    method: 'POST',
    token: creds.token,
    body: { operationId: 'op-new-denied' },
  });
  assert.equal(forbiddenNew.status, 403);
  assert.equal(forbiddenNew.json.code, 'SCOPE_FORBIDDEN');

  // Upgrade live to accessScope = 'all'
  const sse = connectSse(`${qr.url}/events`, creds.token);
  await sse.ready;
  bridge.setAccessScope('all');
  const upgradeSnap = await sse.waitFor((e) => e.event === 'snapshot' && e.data?.accessScope === 'all');
  assert.equal(upgradeSnap.data.archiveKey, archiveB);
  assert.ok(Array.isArray(upgradeSnap.data.conversations));
  assert.ok(upgradeSnap.data.conversations.some((c) => c.id === archiveA));
  assert.ok(upgradeSnap.data.conversations.some((c) => c.id === archiveB));
  assert.equal(JSON.stringify(upgradeSnap.data.conversations).includes('sessionId'), false);

  // Desktop switches back to A -> all-mode does NOT pause, instead broadcasts snapshot for A
  runner.selectConversation(archiveA);
  const switchedSnap = await sse.waitFor((e) => e.event === 'snapshot' && e.data?.archiveKey === archiveA);
  assert.equal(switchedSnap.data.messages[0].text, '会话A首发消息');
  assert.equal(bridge.getStatus().paused, false);

  // Mobile creates a brand-new conversation via POST /v1/conversations/new
  const newRes = await httpJson(`${qr.url}/conversations/new`, {
    method: 'POST',
    token: creds.token,
    body: { operationId: 'op-new-1' },
  });
  assert.equal(newRes.status, 200);
  assert.equal(newRes.json.accepted, true);
  const archiveC = newRes.json.archiveKey;
  assert.notEqual(archiveC, archiveA);
  assert.notEqual(archiveC, archiveB);
  assert.equal(runner.state.archiveKey, archiveC);
  assert.equal(pendingAttachments.size, 1); // Desktop attachments untouched

  // Idempotent retry on /conversations/new returns same archiveC without creating a 2nd conversation
  const newRetry = await httpJson(`${qr.url}/conversations/new`, {
    method: 'POST',
    token: creds.token,
    body: { operationId: 'op-new-1' },
  });
  assert.equal(newRetry.status, 200);
  assert.equal(newRetry.json.archiveKey, archiveC);

  // Send prompt in newly created conversation C
  const sendC = await httpJson(`${qr.url}/messages`, {
    method: 'POST',
    token: creds.token,
    body: { archiveKey: archiveC, operationId: 'op-msg-c', prompt: '你好新会话' },
  });
  assert.equal(sendC.status, 202);
  await runner.completion;
  assert.ok(runner.state.messages.some((m) => m.role === 'assistant' && m.text.includes('你好新会话')));

  // Mobile switches back to B via POST /v1/conversations/select
  const listRes = await httpJson(`${qr.url}/conversations`, { token: creds.token });
  assert.equal(listRes.status, 200);
  assert.ok(listRes.json.conversations.some((c) => c.id === archiveC));

  const selectRes = await httpJson(`${qr.url}/conversations/select`, {
    method: 'POST',
    token: creds.token,
    body: { archiveKey: archiveB, operationId: 'op-sel-b' },
  });
  assert.equal(selectRes.status, 200);
  assert.equal(selectRes.json.archiveKey, archiveB);
  assert.equal(runner.state.archiveKey, archiveB);

  // Live downgrade back to single stops exposing other conversations
  bridge.setAccessScope('single');
  const singleState = await httpJson(`${qr.url}/state`, { token: creds.token });
  assert.equal(singleState.status, 200);
  assert.equal(singleState.json.accessScope, 'single');
  assert.equal('conversations' in singleState.json, false);
  sse.close();
});

test('Over-Tailscale APK update endpoint enforces auth, works when paused, never leaks host paths, and streams exact SHA-256', async (context) => {
  const { runner } = createRunnerFixture(context, `
    console.log(JSON.stringify({type:'final',reason:{kind:'completed'},text:'ok'}));
  `);
  const apkDir = fs.mkdtempSync(path.join(os.tmpdir(), 'catcake-apk-dist-'));
  context.after(() => fs.rmSync(apkDir, { recursive: true, force: true }));

  const pubspecPath = path.join(apkDir, 'pubspec.yaml');

  const { bridge, getQrPayload } = createBridgeHarness(context, runner, {
    options: { apkDirectory: apkDir, mobilePubspecPath: pubspecPath },
  });
  assert.deepEqual(bridge.readMobilePubspecVersion(), { versionName: '', versionCode: 0 });
  fs.writeFileSync(pubspecPath, 'name: cat_pet_mobile\nversion: 0.1.0+34\n');
  runner.addMessage('user', 'seed');
  const archiveA = runner.state.archiveKey;

  await bridge.startSharing({ accessScope: 'single' });
  const qr = getQrPayload();
  const creds = await pairDevice(bridge, qr.url, qr, 'Phone-Update');

  // 1) Missing auth / invalid auth rejected
  const unauthMeta = await httpJson(`${qr.url}/app-update`);
  assert.equal(unauthMeta.status, 401);
  const badAuthApk = await httpJson(`${qr.url}/app-update/apk`, { token: 'wrong-token' });
  assert.equal(badAuthApk.status, 403);

  // 2) No APK present -> available: false, download returns 404 APK_NOT_FOUND
  const missingMeta = await httpJson(`${qr.url}/app-update`, { token: creds.token });
  assert.equal(missingMeta.status, 200);
  assert.equal(missingMeta.json.available, false);
  const missingApk = await httpJson(`${qr.url}/app-update/apk`, { token: creds.token });
  assert.equal(missingApk.status, 404);
  assert.equal(missingApk.json.code, 'APK_NOT_FOUND');

  // 3) Put app-release.apk (and app-debug.apk -> prefers release) in apkDir
  const payloadBytes = Buffer.from('PK\x03\x04SYNTHETIC_CATCAKE_APK_BINARY', 'binary');
  const expectedSha = require('node:crypto').createHash('sha256').update(payloadBytes).digest('hex');
  fs.writeFileSync(path.join(apkDir, 'app-debug.apk'), Buffer.from('DEBUG_APK'));
  fs.writeFileSync(path.join(apkDir, 'app-release.apk'), payloadBytes);

  // Switch desktop to B so single-session chat is paused -> update endpoints MUST remain accessible!
  runner.newConversation();
  assert.equal(bridge.getStatus().paused, true);

  const metaRes = await httpJson(`${qr.url}/app-update`, { token: creds.token });
  assert.equal(metaRes.status, 200);
  assert.equal(metaRes.json.available, true);
  assert.equal(metaRes.json.variant, 'release');
  assert.equal(metaRes.json.fileName, 'app-release.apk');
  assert.equal(metaRes.json.sizeBytes, payloadBytes.length);
  assert.equal(metaRes.json.sha256, expectedSha);
  assert.equal(metaRes.json.versionName, '0.1.0');
  assert.equal(metaRes.json.versionCode, 34);
  assert.equal('filePath' in metaRes.json, false);
  assert.equal(JSON.stringify(metaRes.json).includes(apkDir), false);

  // Verify binary download stream + headers match byte-for-byte
  const binRes = await fetch(`${qr.url}/app-update/apk`, {
    headers: { Authorization: `Bearer ${creds.token}` },
  });
  assert.equal(binRes.status, 200);
  assert.equal(binRes.headers.get('content-type'), 'application/vnd.android.package-archive');
  assert.equal(binRes.headers.get('x-apk-sha256'), expectedSha);
  const downloadedBuf = Buffer.from(await binRes.arrayBuffer());
  assert.deepEqual(downloadedBuf, payloadBytes);

  // Check getStatus().apkUpdate reflects discovered APK
  const status = bridge.getStatus();
  assert.equal(status.apkUpdate.available, true);
  assert.equal(status.apkUpdate.fileName, 'app-release.apk');
  assert.equal(runner.state.archiveKey !== archiveA, true);
});

test('0.5s telemetry SSE, rich all-scope endpoints (delete/memory/model/media), and single-scope privacy', async (t) => {
  const { EventEmitter } = require('node:events');
  const fs = require('node:fs');
  const os = require('node:os');
  const path = require('node:path');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'catcake-rich-test-'));
  const workDir = path.join(tmpDir, 'convA-work');
  fs.mkdirSync(workDir, { recursive: true });
  fs.writeFileSync(path.join(workDir, 'preview.png'), Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));

  const convs = new Map([
    [
      'convA',
      {
        id: 'convA',
        title: '主会话 A',
        updatedAt: 200,
        memoryMode: 'write',
        folderPath: workDir,
        folderIsolated: true,
        messages: [
          {
            id: 'm1',
            role: 'user',
            text: '检查表格和图片',
            quotes: [{ text: '上游结论', role: 'assistant', messageId: 'm0' }],
            references: [{ id: 'convB', title: '背景 B', messageCount: 2, preview: '摘要' }],
            time: 100,
          },
          {
            id: 'm2',
            role: 'assistant',
            thinking: '内部思考链仅在 all 模式对移动客户端可见',
            thinkingMs: 900,
            text: '| A | B |\n| --- | --- |\n| 1 | 2 |\n\n![img](preview.png)',
            time: 150,
          },
        ],
      },
    ],
    [
      'convB',
      {
        id: 'convB',
        title: '背景 B',
        updatedAt: 100,
        memoryMode: 'write',
        messages: [{ id: 'b1', role: 'user', text: '仅 B 内消息', time: 50 }],
      },
    ],
  ]);

  let currentKey = 'convA';
  let currentModel = {
    model: {
      name: 'qwen4-35B-A3B_basalt_mvfp4',
      isLocalManaged: true,
      phase: 'ready',
    },
    settings: {
      providerId: 'qwen4-local',
      modelId: 'qwen4-local',
      reasoningEffort: 'high',
      contextWindow: 131072,
    },
    providers: {
      activeProviderId: 'qwen4-local',
      activeModelId: 'qwen4-local',
      providers: [
        {
          id: 'qwen4-local',
          name: 'Local Basalt',
          kind: 'local-basalt',
          enabled: true,
          models: [
            {
              id: 'qwen4-local',
              displayName: 'qwen4-35B-A3B_basalt_mvfp4',
              enabled: true,
              thinking: true,
              contextOptions: [32768, 131072],
            },
          ],
        },
      ],
    },
  };

  const listeners = new Set();
  const emit = (ev) => {
    for (const fn of listeners) fn(ev);
  };

  const metricsA = {
    engineState: 'generating',
    tps: 44.2,
    avgTps: 40.1,
    contextTokens: 2048,
    contextWindow: 131072,
    step: 1,
  };

  const fakeRunner = Object.assign(new EventEmitter(), {
    contextWindow: 131072,
    compactionRatio: 0.8,
    get state() {
      return this.snapshot();
    },
    snapshot() {
      const c = convs.get(currentKey);
      metricsA.contextWindow = currentModel.settings.contextWindow;
      return {
        archiveKey: currentKey,
        title: c?.title || '新对话',
        messages: c?.messages || [],
        phase: 'streaming',
        viewBusy: true,
        memoryMode: c?.memoryMode || 'write',
        metrics: { ...metricsA },
        activeRuns: [{ archiveKey: currentKey, runId: 'run-tel', phase: 'streaming' }],
        liveThinking: '实时思考中',
      };
    },
    getRunForArchiveKey(k) {
      if (k !== currentKey) return null;
      const snap = this.snapshot();
      return {
        archiveKey: k,
        runId: 'run-tel',
        phase: 'streaming',
        finished: false,
        contextWindow: currentModel.settings.contextWindow,
        currentStep: 1,
        state: snap,
      };
    },
    listConversations() {
      return [...convs.values()].map((c) => ({
        id: c.id,
        title: c.title,
        updatedAt: c.updatedAt,
        messageCount: c.messages.length,
      }));
    },
    async selectConversation(k) {
      if (!convs.has(k)) throw new Error('not found');
      currentKey = k;
      fakeRunner.emit('state', this.snapshot());
      return { archiveKey: k };
    },
    async newConversation() {
      const id = `conv_${convs.size + 1}`;
      convs.set(id, { id, title: '新对话', updatedAt: Date.now(), memoryMode: 'write', messages: [] });
      currentKey = id;
      fakeRunner.emit('state', this.snapshot());
      return { archiveKey: id };
    },
    inspectConversationDelete(k) {
      const c = convs.get(k);
      if (!c) throw new Error('missing');
      return {
        archiveKey: k,
        title: c.title,
        messageCount: c.messages.length,
        busyRunning: false,
        folder: { isolated: Boolean(c.folderIsolated), exists: Boolean(c.folderPath), fileCount: 1, totalBytes: 8 },
      };
    },
    async deleteConversation(k) {
      convs.delete(k);
      if (currentKey === k) currentKey = [...convs.keys()][0] || 'convB';
      fakeRunner.emit('state', this.snapshot());
      return { deleted: k };
    },
    resolveWorkspaceForArchiveKey(k) {
      return convs.get(k)?.folderPath || workDir;
    },
    setMemoryMode(archiveKey, mode) {
      const c = convs.get(archiveKey) || convs.get(currentKey);
      if (c) c.memoryMode = mode;
      const snap = this.snapshot();
      fakeRunner.emit('state', snap);
      return snap;
    },
    send() { return 'run-tel'; },
    cancel() { return true; },
    answerPendingQuestion() {},
  });

  const { bridge, getQrPayload } = createBridgeHarness(t, fakeRunner, {
    getModelState: () => currentModel,
    updateModelConfig: (patch) => {
      currentModel = {
        ...currentModel,
        settings: { ...currentModel.settings, ...patch },
      };
      fakeRunner.emit('state', fakeRunner.snapshot());
      return currentModel;
    },
    options: {
      telemetryIntervalMs: 120,
    },
  });

  t.after(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  await bridge.startSharing({ accessScope: 'all' });
  const qr = getQrPayload();
  const base = qr.url;
  const pairJson = await pairDevice(bridge, base, qr, 'RichPixel');
  const headers = {
    Authorization: `Bearer ${pairJson.token}`,
    'Content-Type': 'application/json',
  };

  // Rich snapshot includes thinking, quotes, references, memoryMode, modelConfig & telemetry
  const stRes = await fetch(`${base}/state`, { headers });
  assert.equal(stRes.status, 200);
  const stJson = await stRes.json();
  assert.equal(stJson.accessScope, 'all');
  assert.equal(stJson.memoryMode, 'write');
  assert.equal(stJson.modelConfig.reasoningEffort, 'high');
  assert.equal(stJson.telemetry.tps, 44.2);
  assert.equal(stJson.messages[1].thinking.includes('内部思考链'), true);
  assert.equal(stJson.messages[0].quotes[0].text, '上游结论');

  // Verify periodic SSE telemetry event delivery using connectSse
  const sse = connectSse(`${base}/events`, pairJson.token);
  await sse.ready;
  const telEvt = await sse.waitFor((e) => e.event === 'telemetry', 2000);
  sse.close();
  assert.equal(telEvt.event, 'telemetry');
  assert.equal(telEvt.data.telemetry.tps, 44.2);

  // Media fetch works for workspace file & blocks path traversal
  const okMedia = await fetch(`${base}/media?archiveKey=convA&path=preview.png`, { headers });
  assert.equal(okMedia.status, 200);
  const badMedia = await fetch(`${base}/media?archiveKey=convA&path=../../etc/passwd`, { headers });
  assert.equal(badMedia.status >= 400 && badMedia.status < 500, true);

  // Memory mode + Model config + Delete endpoints
  const memRes = await fetch(`${base}/memory-mode`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ archiveKey: 'convA', mode: 'read', operationId: 'op-mem-1' }),
  });
  assert.equal(memRes.status, 200);
  assert.equal((await memRes.json()).snapshot.memoryMode, 'read');

  const modRes = await fetch(`${base}/model-config`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ reasoningEffort: 'medium', contextWindow: 32768, operationId: 'op-mod-1' }),
  });
  assert.equal(modRes.status, 200);
  assert.equal((await modRes.json()).snapshot.modelConfig.contextWindow, 32768);

  const infoRes = await fetch(`${base}/conversations/delete-info?archiveKey=convA`, { headers });
  assert.equal(infoRes.status, 200);
  assert.equal((await infoRes.json()).archiveKey, 'convA');

  const delRes = await fetch(`${base}/conversations/delete`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ archiveKey: 'convA', deleteWorkspace: false, operationId: 'op-del-1' }),
  });
  assert.equal(delRes.status, 200);

  // Switching to single scope immediately hides non-shared data & blocks model/conversation endpoints
  bridge.setAccessScope('single');
  const singleStateRes = await fetch(`${base}/state`, { headers });
  assert.equal(singleStateRes.status, 200);
  const singleState = await singleStateRes.json();
  assert.equal(singleState.accessScope, 'single');
  assert.equal(singleState.conversations, undefined);
  const blockedModel = await fetch(`${base}/model-config`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ reasoningEffort: 'low', operationId: 'op-mod-2' }),
  });
  assert.equal(blockedModel.status, 403);
});

test('Persistent credential survives desktop_quit restart with all-scope default and manual revoke clears it', async (t) => {
  const fs = require('node:fs');
  const os = require('node:os');
  const path = require('node:path');
  const { EventEmitter } = require('node:events');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'catcake-persist-auth-'));
  const authStorePath = path.join(tmpDir, 'mobile-bridge-auth.json');
  t.after(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  const makeRunner = (archiveKey, title) => Object.assign(new EventEmitter(), {
    state: { archiveKey, title, messages: [], phase: 'idle', viewBusy: false, memoryMode: 'write' },
    snapshot() { return { ...this.state }; },
    getRunForArchiveKey() { return null; },
    listConversations() {
      return [
        { id: archiveKey, title, updatedAt: 200, messageCount: 1 },
        { id: 'conv_extra', title: '另一个历史对话', updatedAt: 100, messageCount: 2 },
      ];
    },
    send() { return 'run-1'; },
    cancel() { return true; },
    answerPendingQuestion() {},
  });

  const { bridge: bridge1, getQrPayload: getQr1 } = createBridgeHarness(t, makeRunner('conv_1', '重启前会话'), {
    options: { authStorePath },
  });
  assert.equal(bridge1.accessScope, 'all');
  assert.equal(bridge1.shouldAutoStart(), false);

  await bridge1.startSharing();
  const qr1 = getQr1();
  const base1 = qr1.url;

  const cred = bridge1.issueDirectCredential({ deviceName: 'PersistentPixel' });
  assert.equal(cred.accessScope, 'all');
  assert.equal(cred.credentialUri.startsWith('catcake-cred://'), true);
  const rawDisk1 = fs.readFileSync(authStorePath, 'utf8');
  assert.equal(rawDisk1.includes(cred.token), false); // Never store plaintext token on disk!
  assert.equal(JSON.parse(rawDisk1).autoStart, true);

  // Stop with desktop_quit -> persisted auth stays intact & shouldAutoStart remains true
  await bridge1.stop({ reason: 'desktop_quit' });

  // Simulate brand-new desktop instance / version restart
  const { bridge: bridge2, getQrPayload: getQr2 } = createBridgeHarness(t, makeRunner('conv_2', '重启后新会话'), {
    options: { authStorePath },
  });
  assert.equal(bridge2.shouldAutoStart(), true);
  assert.equal(bridge2.accessScope, 'all');
  await bridge2.startSharing();
  const base2 = getQr2().url;

  // Previously issued credential connects directly without re-scanning QR and receives all conversations
  const stateRes = await fetch(`${base2}/state`, {
    headers: { Authorization: `Bearer ${cred.token}` },
  });
  assert.equal(stateRes.status, 200);
  const stateJson = await stateRes.json();
  assert.equal(stateJson.archiveKey, 'conv_2');
  assert.equal(stateJson.accessScope, 'all');
  assert.equal(stateJson.conversations.length, 2);

  // Manual revoke on Windows immediately rejects credential and disables auto-start
  bridge2.revokeDevice();
  assert.equal(bridge2.shouldAutoStart(), false);
  const revokedRes = await fetch(`${base2}/state`, {
    headers: { Authorization: `Bearer ${cred.token}` },
  });
  assert.equal(revokedRes.status, 401);
});
