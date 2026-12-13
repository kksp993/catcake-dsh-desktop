import http from 'node:http';
import https from 'node:https';
import { randomUUID } from 'node:crypto';

export const name = 'user-questions-bridge';
export const inject = ['userQuestions'];

function postJson({ bridgeUrl, token, payload, signal }) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason || new Error('ask_user_question was aborted before sending'));
      return;
    }

    const url = new URL(bridgeUrl);
    const transport = url.protocol === 'https:' ? https : http;
    const bodyText = JSON.stringify(payload);
    let settled = false;

    const cleanup = () => {
      if (signal && onAbort) signal.removeEventListener('abort', onAbort);
    };

    const fail = (error) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(error);
    };

    const req = transport.request(
      {
        hostname: url.hostname,
        port: url.port || (url.protocol === 'https:' ? 443 : 80),
        path: `${url.pathname}${url.search}`,
        method: 'POST',
        timeout: 0,
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(bodyText),
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
      },
      (res) => {
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => {
          if (settled) return;
          settled = true;
          cleanup();
          const raw = Buffer.concat(chunks).toString('utf8');
          let parsed = null;
          try {
            parsed = raw ? JSON.parse(raw) : null;
          } catch (error) {
            reject(new Error(`Invalid question bridge JSON response: ${error.message}`));
            return;
          }
          if (res.statusCode < 200 || res.statusCode >= 300) {
            reject(new Error(parsed?.error || `Question bridge returned HTTP ${res.statusCode}`));
            return;
          }
          resolve(parsed);
        });
      },
    );

    req.setTimeout(0);
    req.on('error', (error) => {
      if (signal?.aborted) {
        fail(signal.reason || new Error('ask_user_question was aborted before the user answered'));
      } else {
        fail(error);
      }
    });

    const onAbort = () => {
      try {
        req.destroy(signal.reason || new Error('ask_user_question was aborted before the user answered'));
      } catch { /* ignore */ }
      fail(signal.reason || new Error('ask_user_question was aborted before the user answered'));
    };

    if (signal) signal.addEventListener('abort', onAbort, { once: true });
    req.end(bodyText);
  });
}

function normalizeAnswers(raw, questions) {
  const incoming = Array.isArray(raw?.answers) ? raw.answers : [];
  const byId = new Map();
  for (const item of incoming) {
    if (!item || typeof item !== 'object' || typeof item.id !== 'string') continue;
    const selected = Array.isArray(item.selected)
      ? item.selected.filter((label) => typeof label === 'string')
      : [];
    const custom = typeof item.custom === 'string' && item.custom.length > 0 ? item.custom : undefined;
    byId.set(item.id, {
      id: item.id,
      selected,
      ...(custom !== undefined ? { custom } : {}),
    });
  }
  return {
    answers: questions.map((question) => {
      const existing = byId.get(question.id);
      return existing || { id: question.id, selected: [] };
    }),
  };
}

export function apply(context) {
  context.on('user-questions/request', async (request, next) => {
    const bridgeUrl = String(process.env.CATCAKE_QUESTION_BRIDGE_URL || '').trim();
    if (!bridgeUrl) return next();

    const questions = Array.isArray(request?.questions) ? request.questions : [];
    const requestId = randomUUID();
    const payload = {
      requestId,
      runId: String(process.env.CATCAKE_RUN_ID || ''),
      conversationId: String(process.env.CATCAKE_CONVERSATION_ID || ''),
      sessionId: request?.agent?.session?.id ? String(request.agent.session.id) : '',
      wait: request?.wait || null,
      questions,
    };

    const result = await postJson({
      bridgeUrl,
      token: String(process.env.CATCAKE_QUESTION_BRIDGE_TOKEN || ''),
      payload,
      signal: request?.signal,
    });

    if (result?.cancelled === true) {
      throw new Error('ask_user_question was aborted before the user answered');
    }
    return normalizeAnswers(result, questions);
  });
}
