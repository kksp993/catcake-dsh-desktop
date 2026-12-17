import assert from 'node:assert/strict';
import { test } from 'node:test';
import { installWebPolicy } from '../runtime/qwen4-agent-harness/public-web-policy.mjs';
import markdown from '../catcake/desktop/renderer/markdown.js';
import { describeWebFailure } from '../catcake/desktop/dsh-search-summary.cjs';

const { formatToolCallSummary } = markdown;
const browser = 'mcp__browser__browser_';
const address = 'https://example.org/topic?id=1';

function createTurn() {
  const hooks = new Map();
  installWebPolicy({ on: (event, callback) => hooks.set(event, callback) });
  const controller = new AbortController();
  const execution = (name, parameters) => ({ name, arguments: parameters, signal: controller.signal });
  return {
    cancel: () => controller.abort(),
    before: (name, parameters) => hooks.get('tools/pre-execute')(execution(name, parameters), () => ({ kind: 'allow' })),
    after: (name, result, parameters = { url: address }) => hooks.get('tools/post-execute')(
      execution(name, parameters), result, () => ({ kind: 'accept' }),
    ),
  };
}

test('timeouts suppress only the same reader and URL for the current turn', async () => {
  const turn = createTurn();
  const timeout = { isError: true, error: { message: 'connection error: aborted' } };
  const failed = await turn.after('advance_fetch', timeout);
  assert.equal(failed.info.code, 'CATCAKE_WEB_TIMEOUT');
  assert.match(failed.feedback[0].text, /web_fetch/);
  const retry = await turn.before('advance_fetch', { url: `${address}#reply`, maxChars: 8000 });
  assert.equal(retry.info.code, 'CATCAKE_WEB_REPEAT');
  assert.equal((await turn.before('advance_fetch', { url: `${address}2` })).kind, 'allow');
  assert.equal((await createTurn().before('advance_fetch', { url: address })).kind, 'allow');
  const publicLiteral = { url: 'https://1.1.1.1/' };
  await turn.after('advance_fetch', timeout, publicLiteral);
  assert.equal((await turn.before('web_fetch', publicLiteral)).kind, 'allow');
  turn.cancel();
  assert.equal((await turn.after('advance_fetch', timeout)).kind, 'accept');
});

test('native HTTP non-success and verification pages are not presented as article content', async () => {
  const turn = createTurn();
  const denied = await turn.after('web_fetch', { isError: false, value: { statusCode: 403 } });
  assert.equal(denied.info.code, 'CATCAKE_WEB_DENIED');
  assert.equal((await turn.before('web_fetch', { url: address })).info.code, 'CATCAKE_WEB_REPEAT');
  const body = { kind: 'html', content: '<title>Just a moment...</title><script src="/challenge-platform/abc"></script>' };
  const challenge = await turn.after('web_fetch', { isError: false, value: { statusCode: 200, body } });
  assert.equal(challenge.info.code, 'CATCAKE_WEB_CHALLENGE');
  assert.equal((await turn.before('web_fetch', { url: 'http://[::1]/' })).info.code, 'WEB_BLOCKED_URL');
  assert.equal((await turn.before('web_fetch', { url: 'https://user:token@example.org/' })).kind, 'deny');
});

test('Playwright 403 blocks waits, not navigation or a later normal snapshot', async () => {
  const turn = createTurn();
  const page = text => ({ isError: false, content: [{ type: 'text', text }] });
  const verification = page('### Ran Playwright code\n...\n### Page\n- Page Title: 请稍候…\n- HTTP status: 403\n### Snapshot\n正在进行安全验证');
  const navigate = `${browser}navigate`;
  const failed = await turn.after(navigate, verification);
  assert.equal(failed.info.code, 'CATCAKE_WEB_CHALLENGE');
  assert.match(describeWebFailure(navigate, { status: 'error', error: failed.info }), /安全验证/);
  const wait = `${browser}wait_for`;
  assert.equal((await turn.before(wait, { text: 'unseen', time: 15 })).info.code, 'CATCAKE_WEB_WAIT_SKIPPED');
  assert.equal((await turn.before(navigate, { url: 'https://example.com/' })).kind, 'allow');
  const normal = page('### Page\n- HTTP status: 200\n### Snapshot\n- HTTP status: 403\n');
  assert.equal((await turn.after(`${browser}snapshot`, normal)).kind, 'accept');
  assert.equal((await turn.before(wait, { time: 1 })).kind, 'allow');
});

test('web tool labels omit secrets and distinguish waiting from typing and CUA', () => {
  assert.deepEqual(formatToolCallSummary('advance_fetch', { url: `${address}&key=secret` }), {
    label: '深度读取网页', target: 'example.org/topic', known: true,
  });
  assert.equal(formatToolCallSummary(`${browser}snapshot`).label, '读取页面快照');
  assert.equal(formatToolCallSummary(`${browser}wait_for`, { text: 'author' }).label, '等待网页文字');
  assert.equal(formatToolCallSummary(`${browser}type`, { text: 'secret' }).target, '');
  assert.equal(formatToolCallSummary('cua_run_code').label, '电脑操作 (CUA)');
});
