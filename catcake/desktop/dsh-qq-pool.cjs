'use strict';

const { QqSourceError, withTulpa } = require('./dsh-qq-source.cjs');

const RECENT_LIMIT = 20;
const REFRESH_INTERVAL = 5 * 60_000;

// Tulpa owns the searchable records. Persist only a rolling set of references and a
// separate ingestion watermark. A digest cursor must never move on a refresh.
async function readRecentReferences(source, group, previous) {
  if (previous) {
    const page = await source.readGroup({ id: group.id, cursor: previous.cursor }, 64000, RECENT_LIMIT);
    if (!page.more) {
      const arrivals = page.messages.map(message => message.id).reverse();
      return {
        cursor: page.cursor, hits: [...arrivals, ...previous.hits].slice(0, RECENT_LIMIT),
        added: arrivals.length, checked: Date.now(),
      };
    }
  }

  // Seed or catch up after a large backlog without replaying an entire account.
  const latest = await source.readRecent(group, { limit: RECENT_LIMIT });
  if (latest.messages.length !== Math.min(RECENT_LIMIT, latest.total)
      || (previous && latest.snapshot < previous.cursor)) {
    throw new QqSourceError('最近消息页不完整，未更新进度。');
  }
  const hits = latest.messages.map(message => message.id);
  return { cursor: latest.snapshot, hits, added: null, checked: Date.now() };
}

async function refreshPool(connectors, saved, signal) {
  const next = {};
  let failed = 0;
  await withTulpa(connectors, saved, signal, async source => {
    for (const group of saved.groups) {
      signal.throwIfAborted();
      const previous = saved.pool?.[group.id];
      try {
        next[group.id] = await readRecentReferences(source, group, previous);
      } catch (error) {
        signal.throwIfAborted();
        if (previous) next[group.id] = previous;
        failed += 1;
      }
    }
  });
  signal.throwIfAborted();
  if (failed === saved.groups.length) throw new QqSourceError('消息池刷新失败，请检查 Tulpa 和群授权。原进度未变。');
  return { pool: next, failed };
}

function poolView(saved) {
  const groups = (saved?.groups || []).map(({ id }) => {
    const entry = saved.pool?.[id];
    return { id, hits: entry?.hits || [], added: entry?.added, checked: entry?.checked };
  });
  return { automatic: saved?.autoRefresh === true, groups };
}

module.exports = { refreshPool, poolView, REFRESH_INTERVAL };
