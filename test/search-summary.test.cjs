const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readSearchSummary, formatSearchSummary } = require('../catcake/desktop/dsh-search-summary.cjs');

test('the desktop reads actual search output without archiving snippets or raw errors', async () => {
  const { apply } = await import('../runtime/qwen4-agent-harness/parallel-web-search.mjs');
  let tool;
  apply({
    tools: { register(value) { tool = value; } },
    web: { async search({ engine, query }) {
      if (engine === 'ddg') throw new Error('sensitive error');
      return { sources: [{ url: 'https://example.org/', title: query, snippet: 'untrusted snippet' }] };
    } },
  });
  const queries = ['quoted "alias": topic', 'second phrase'];
  const output = await tool.execute({ queries }, { signal: new AbortController().signal });
  const summary = readSearchSummary(output);
  assert.deepEqual(summary.queries.map(item => item.query), queries);
  assert.deepEqual(summary.queries[0].attempts.map(item => item.status), ['ok', 'failed']);
  assert.equal(summary.count, 1);
  assert.doesNotMatch(JSON.stringify(summary), /sensitive|untrusted|example.org/);
  assert.equal(formatSearchSummary(summary), '1 条来源，2 次请求未成功');
  assert.equal(readSearchSummary('other tool output\n' + output), null);
});
