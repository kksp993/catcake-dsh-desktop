'use strict';

const http = require('node:http');
const { randomUUID } = require('node:crypto');

const MAX_QUESTION_BODY_BYTES = 1024 * 1024;

class DshQuestionBridgeServer {
  constructor({ onQuestionRequest } = {}) {
    this.onQuestionRequest = typeof onQuestionRequest === 'function' ? onQuestionRequest : null;
    this.token = randomUUID();
    this.server = null;
    this.url = '';
  }

  async start() {
    if (this.server) return { url: this.url, token: this.token };
    this.server = http.createServer((req, res) => {
      void this.handleHttpRequest(req, res);
    });
    this.server.requestTimeout = 0;
    this.server.headersTimeout = 60000;
    this.server.keepAliveTimeout = 0;

    await new Promise((resolve, reject) => {
      const onError = (err) => {
        this.server?.off('listening', onListening);
        reject(err);
      };
      const onListening = () => {
        this.server?.off('error', onError);
        const addr = this.server.address();
        this.url = `http://127.0.0.1:${addr.port}/question`;
        resolve();
      };
      this.server.once('error', onError);
      this.server.once('listening', onListening);
      this.server.listen(0, '127.0.0.1');
    });
    return { url: this.url, token: this.token };
  }

  async handleHttpRequest(req, res) {
    const sendJson = (statusCode, body) => {
      if (res.writableEnded || res.destroyed) return;
      const text = JSON.stringify(body);
      res.writeHead(statusCode, {
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Length': Buffer.byteLength(text),
      });
      res.end(text);
    };

    try {
      const reqUrl = new URL(req.url || '/', 'http://127.0.0.1');
      if (req.method !== 'POST' || reqUrl.pathname !== '/question') {
        sendJson(404, { error: 'Not found' });
        return;
      }
      const authHeader = String(req.headers.authorization || '');
      if (authHeader !== `Bearer ${this.token}`) {
        sendJson(401, { error: 'Unauthorized question bridge request' });
        return;
      }

      const chunks = [];
      let totalBytes = 0;
      for await (const chunk of req) {
        totalBytes += chunk.length;
        if (totalBytes > MAX_QUESTION_BODY_BYTES) {
          sendJson(413, { error: 'Question payload too large' });
          return;
        }
        chunks.push(chunk);
      }

      let payload = null;
      try {
        payload = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      } catch (error) {
        sendJson(400, { error: `Invalid JSON: ${error.message}` });
        return;
      }

      if (!this.onQuestionRequest) {
        sendJson(503, { error: 'No desktop question handler registered' });
        return;
      }

      const abortController = new AbortController();
      const onClose = () => {
        if (!res.writableEnded) {
          abortController.abort(new Error('Question bridge client closed connection'));
        }
      };
      req.once('aborted', onClose);
      res.once('close', onClose);

      try {
        const result = await this.onQuestionRequest(payload, abortController.signal);
        if (!abortController.signal.aborted) {
          sendJson(200, result || { answers: [] });
        }
      } catch (error) {
        if (!abortController.signal.aborted) {
          const message = String(error?.message || error || 'Question failed');
          const status = error?.statusCode || 500;
          sendJson(status, { error: message });
        }
      } finally {
        req.off('aborted', onClose);
        res.off('close', onClose);
      }
    } catch (error) {
      sendJson(500, { error: String(error?.message || error) });
    }
  }

  async stop() {
    if (!this.server) return;
    const srv = this.server;
    this.server = null;
    this.url = '';
    await new Promise((resolve) => {
      try {
        srv.close(() => resolve());
        srv.closeAllConnections?.();
      } catch {
        resolve();
      }
    });
  }
}

module.exports = { DshQuestionBridgeServer };
