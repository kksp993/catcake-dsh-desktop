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

function formatSearchSummary({ count, queries }) {
  const attempts = queries.flatMap(query => query.attempts);
  const failed = attempts.filter(attempt => ['failed', 'timeout', 'unavailable'].includes(attempt.status)).length;
  if (failed === attempts.length) return '所有检索请求失败或超时';
  const details = [`${count} 条来源`];
  if (failed) details.push(`${failed} 次请求未成功`);
  if (queries.some(query => query.weak)) details.push('部分匹配较弱');
  return details.join('，');
}

module.exports = { readSearchSummary, formatSearchSummary };
