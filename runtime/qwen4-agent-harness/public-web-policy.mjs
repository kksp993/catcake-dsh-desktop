import { assertFetchTargetAllowed } from 'dsh-union-search';

export const name = 'public-web-policy';
export const inject = ['tools'];

const BROWSER_PREFIX = 'mcp__browser__browser_';
const ALTERNATIVES = '改用公开关键词检索、可用的社区工具或其他来源；摘要不是正文，无法核实时请说明。';

function parsePageUrl(value) {
  if (typeof value !== 'string' || !URL.canParse(value)) return null;
  const address = new URL(value);
  if (!['http:', 'https:'].includes(address.protocol) || address.username || address.password) return null;
  address.hash = '';
  return address;
}

function deny(code, reason) {
  return { kind: 'deny', reason, info: { name: 'WebPolicyError', code } };
}

function identifyPageProblem(toolName, result) {
  if (result.isError) {
    const message = result.error.message;
    if (/^anti-bot challenge page detected/i.test(message)) return 'CHALLENGE';
    if (/^HTTP (403|429)\b/.test(message)) return 'DENIED';
    if (/^connection error: (aborted|timed out)/i.test(message)
        || /^WEB_FETCH_(CONNECTION_)?TIMEOUT$/.test(result.error.info?.code)) return 'TIMEOUT';
    return null;
  }
  if (toolName === 'web_fetch') {
    const { statusCode, body } = result.value;
    const html = body?.kind === 'html' ? body.content.slice(0, 8192) : '';
    if (/<title>\s*(?:Just a moment|请稍候)[.…]*\s*<\/title>/i.test(html) && /challenge-platform|cf_chl_opt/i.test(html)) return 'CHALLENGE';
    return [403, 429].includes(statusCode) ? 'DENIED' : null;
  }
  if (!toolName.startsWith(BROWSER_PREFIX)) return null;
  // Inspect Playwright's page metadata, not arbitrary mentions of 403 in the snapshot.
  const output = result.content.map(block => block.text || '').join('\n');
  const header = output.split(/^### Page\s*$/m)[1]?.split(/^### /m)[0] || '';
  const denied = /^- HTTP status: (403|429|503)\s*$/m.test(header);
  const waiting = /^- Page Title: (?:Just a moment|请稍候)[.…]*\s*$/im.test(header);
  if (waiting && (denied || /正在进行安全验证|verify you are human|checking your browser/i.test(output))) return 'CHALLENGE';
  return /^- HTTP status: (403|429)\s*$/m.test(header) ? 'DENIED' : null;
}

// One headless agent per turn. Do not persist URLs or share failures across conversations.
export function installWebPolicy(context) {
  const failedReads = new Set();
  let browserBlocked = false;

  context.on('tools/pre-execute', async (execution, next) => {
    const { name: toolName, arguments: parameters } = execution;
    if (toolName === `${BROWSER_PREFIX}wait_for` && browserBlocked) {
      return deny('CATCAKE_WEB_WAIT_SKIPPED', `当前网页受限，未等待。${ALTERNATIVES}`);
    }
    if (toolName !== 'web_fetch' && toolName !== 'advance_fetch') return next();
    const address = parsePageUrl(parameters?.url);
    if (!address) return deny('WEB_INVALID_URL', '仅支持不含凭据的 HTTP(S) 地址。');
    if (failedReads.has(`${toolName}:${address.href}`)) {
      return deny('CATCAKE_WEB_REPEAT', `本轮该工具读取此地址已超时或受限，不再重复请求。${ALTERNATIVES}`);
    }
    // DSH's native HTTP reader permits intranet hosts; Union already checks its own requests.
    if (toolName === 'web_fetch') {
      try {
        await assertFetchTargetAllowed(address, false);
      } catch (error) {
        if (/cannot resolve/i.test(error.message)) return deny('WEB_FETCH_DNS_FAILED', '无法解析网页地址。');
        return deny('WEB_BLOCKED_URL', '拒绝访问本机、内网或保留地址。');
      }
    }
    return next();
  });

  context.on('tools/post-execute', async (execution, result, next) => {
    const { name: toolName, arguments: parameters, signal } = execution;
    const browserAction = toolName.startsWith(BROWSER_PREFIX) ? toolName.slice(BROWSER_PREFIX.length) : '';
    const isRead = toolName === 'web_fetch' || toolName === 'advance_fetch';
    if (!isRead && !browserAction) return next();
    const decision = await next();
    if (signal.aborted || decision.kind !== 'accept' || decision.content || decision.value !== undefined) return decision;
    const problem = identifyPageProblem(toolName, result);
    if (browserAction && !result.isError && (problem || ['navigate', 'navigate_back', 'snapshot', 'tabs', 'close'].includes(browserAction))) {
      browserBlocked = Boolean(problem);
    }
    if (!problem) return decision;
    const address = isRead && parsePageUrl(parameters?.url);
    if (address) failedReads.add(`${toolName}:${address.href}`);
    const reason = { TIMEOUT: '读取超时', CHALLENGE: '网站安全验证', DENIED: '网站拒绝访问或限流' }[problem];
    const fallback = problem === 'TIMEOUT' && toolName === 'advance_fetch' && !failedReads.has(`web_fetch:${address?.href}`)
      ? '可用 web_fetch 尝试一次，或' : '';
    return {
      kind: 'block', info: { name: 'WebPolicyError', code: `CATCAKE_WEB_${problem}` },
      feedback: [{ type: 'text', text: `Error: ${reason}，未取得正文。不要重试同一工具或等待验证。${fallback}${ALTERNATIVES}` }],
    };
  });
}

export function apply(context) {
  context.on('agent/created', ({ agent }) => installWebPolicy(agent.ctx), { global: true });
}
