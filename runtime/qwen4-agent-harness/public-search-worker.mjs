import { parentPort, workerData } from 'node:worker_threads';
import { classifyFailure, searchBing, searchDdgHtml, searchDdgLite, searchSo360, setActiveFollow } from 'dsh-union-search';

// The public scrapers retry even after abort. One disposable worker per batch
// lets the caller stop their sockets and timers without terminating DSH.
const providers = new Map([
  ['bing', searchBing], ['ddg', searchDdgHtml], ['ddg-lite', searchDdgLite],
  ['so360', searchSo360],
]);
const { query, limit, settings, proxyFollow } = workerData;
if (proxyFollow) setActiveFollow(proxyFollow);
parentPort.on('message', async engine => {
  try {
    const result = await providers.get(engine)(query, limit, settings);
    parentPort.postMessage({ engine, sources: result.sources });
  } catch (error) {
    const { class: failureClass, rateLimited } = classifyFailure(error);
    parentPort.postMessage({ engine, failureClass, rateLimited });
  }
});
