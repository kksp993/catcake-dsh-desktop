'use strict';

// Only accept the local web_search header, never persist provider text or snippets.
function readSearchSummary(result) {
  if (typeof result !== 'string') return null;
  const [heading, ...lines] = result.slice(0, 24000).split(/\r?\n/, 21);
  const total = /^Search results: (\d{1,2})$/.exec(heading);
  if (!total) return null;
  const queries = [];
  for (const line of lines) {
    if (!line.startsWith('"')) break;
    const separator = line.lastIndexOf('": ');
    if (separator < 1) return null;
    let query;
    try {
      query = JSON.parse(line.slice(0, separator + 1));
    } catch {
      return null;
    }
    if (typeof query !== 'string' || query.length > 300) return null;
    const weak = line.endsWith(' (weak match)');
    const metrics = line.slice(separator + 3).replace(/ \(weak match\)$/, '');
    const attempts = [];
    for (const metric of metrics.split(', ')) {
      const match = /^([a-z0-9_-]{1,40})=(ok|empty|failed|timeout|unavailable|cutoff)\/(\d{1,3})\/(\d{1,8})ms$/.exec(metric);
      if (!match) return null;
      const [, engine, status, count, durationMs] = match;
      attempts.push({ engine, status, count: Number(count), durationMs: Number(durationMs) });
    }
    queries.push({ query, attempts, weak });
  }
  return queries.length ? { count: Number(total[1]), queries } : null;
}

function searchReaction({ count, queries }) {
  const allFailed = queries.every(query => query.attempts.every(attempt =>
    ['failed', 'timeout', 'unavailable'].includes(attempt.status)));
  if (allFailed) return 'dsh.search-error';
  const weakCount = queries.filter(query => query.weak).length;
  return count === 0 || weakCount > queries.length / 2 ? 'dsh.uncertain' : undefined;
}

function formatSearchSummary({ count, queries }) {
  const attempts = queries.flatMap(query => query.attempts);
  const failed = attempts.filter(attempt => ['failed', 'timeout', 'unavailable'].includes(attempt.status)).length;
  if (failed === attempts.length) return '所有检索请求失败或超时';
  const details = [`${count} 条来源`];
  if (failed) details.push(`${failed} 次请求未成功`);
  if (queries.some(query => query.weak)) details.push('部分匹配较弱');
  return details.join('，');
}

// Only expose fixed descriptions, never raw network errors, page text or MCP parameters.
const WEB_FAILURES = new Map([
  ['CATCAKE_WEB_CHALLENGE', '网站安全验证，未取得正文'],
  ['CATCAKE_WEB_DENIED', '网站拒绝访问或限流'],
  ['CATCAKE_WEB_TIMEOUT', '读取超时'],
  ['CATCAKE_WEB_REPEAT', '已跳过重复请求'],
  ['CATCAKE_WEB_WAIT_SKIPPED', '网页受限，已跳过等待'],
  ['WEB_BLOCKED_URL', '地址不允许访问'],
  ['WEB_FETCH_DNS_FAILED', '域名解析失败'],
  ['WEB_FETCH_TIMEOUT', '读取超时'],
  ['WEB_FETCH_CONNECTION_TIMEOUT', '连接超时'],
  ['WEB_PROVIDER_CONFIGURED_MISSING', '网页服务未注册'],
]);

function describeWebFailure(tool, event) {
  if (event.status !== 'error') return '';
  if (!['web_fetch', 'advance_fetch'].includes(tool) && !tool.startsWith('mcp__browser__')) return '';
  if (tool === 'mcp__browser__browser_wait_for' && /TimeoutError: Timeout \d+ms exceeded/.test(event.result)) return '等待超时';
  return WEB_FAILURES.get(event.error?.code) || '';
}

module.exports = { readSearchSummary, formatSearchSummary, describeWebFailure, searchReaction };
