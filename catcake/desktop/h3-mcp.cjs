'use strict';

const { randomInt } = require('node:crypto');
const { durationSchema, readRequestedDuration, validateDuration } = require('./h3-duration.cjs');

const RENDER_TIMEOUT_MS = 40 * 60_000;
const LONG_TAKE_TIMEOUT_MS = 6 * 60 * 60_000;
const videoTool = {
  name: 'render_video',
  description: '本机 MiniMax H3 生成 5 至 300 秒有声 MP4，默认 5 秒。超过 15 秒自动用 Multishot 连续生成，一次调用传总秒数。仅在用户要求生成视频时使用，不要执行命令、探测环境、找密钥或另行安装。失败后停止。',
  inputSchema: {
    type: 'object', required: ['prompt'], additionalProperties: false,
    properties: {
      prompt: { type: 'string', minLength: 1, maxLength: 3000, description: '主体、场景、动作和运镜。长片可用独占一行的 --- 分隔连续分镜，每段约 5 秒或更长。' },
      continuity: { type: 'string', enum: ['motion', 'identity'], description: '仅长片：motion 首尾帧衔接（默认），identity 角色与声音保持。' },
      sound: { type: 'string', maxLength: 300, description: '声音描述，可省略。' },
      orientation: { type: 'string', enum: ['landscape', 'portrait'], default: 'landscape' },
      durationSeconds: durationSchema,
      seed: { type: 'integer', minimum: 0, maximum: 4294967295 },
    },
  },
};

function isVideoRequest(text, history = []) {
  if (/(?:搜(?:索)?|查找|找|查询|检索|收集|参考|给我).{0,80}(?:提示词|prompts?\b)|(?:提示词|prompts?\b).{0,32}(?:搜(?:索)?|查询|检索)|(?:生成|制作|写).{0,30}视频(?:的)?提示词/i.test(text)) return false;
  if (/写代码|排查|修复|调试|配置文件|教程|脚本|(?:只写|只要|只给|仅写).{0,12}提示词|(?:不要|不用|不需要|别)(?:生成|生产|制作|渲染|用\s*(?:minimax\s*)?h3)|分析视频|下载视频|debug|implement/i.test(text)) return false;
  const requestsVideo = /(?:生成|生产|绘制|画|制作|做|渲染|文生|拍).{0,100}(?:视频|短片|动画)|(?:generate|make|render|create)\b.{0,100}\bvideo\b/is;
  const selectsLocalH3 = /(?:用|使用|跑|调用|use|run)\s*(?:本地\s*)?(?:minimax\s*)?h3\b|\bh3\b\s*(?:生成|渲染|跑一段)/i;
  if (requestsVideo.test(text) || selectsLocalH3.test(text)) return true;
  if (!isContinuation(text)) return false;
  for (const message of history.toReversed()) {
    if (!message || typeof message.text !== 'string') continue;
    if (message.tool === 'mcp__h3__render_video') return true;
    if (message.role === 'user' && !isContinuation(message.text)) return isVideoRequest(message.text);
  }
  return false;
}

function isContinuation(text) {
  if (/^(?:请|帮我)?(?:把时长|时长)?(?:改成|改为|换成|延长到|调整为|要)?\s*(?:\d+|[一二两三四五六七八九十半]+)\s*(?:分钟?|min|秒钟?|s)(?:的|吧|视频|再来一次)?[。！!\s]*$/i.test(text.trim())) return true;
  return /^(?:请|帮我)?(?:继续(?:生成|制作|渲染|做|跑)?|重新(?:生成|渲染)|再来一(?:次|个|段)|再试一次|重试|接着生成|刚才那个继续|(?:换|改)(?:成|为)?[横竖]屏|continue|retry)[吧啊。！!\s]*$/i.test(text.trim());
}

function planVideoTurn(text, history, previousVideoTask = false) {
  const lastError = history.at(-1);
  const exhausted = lastError?.role === 'error' && /CONTEXT_WINDOW_EXCEEDED|request exceeds the context window/i.test(lastError.text);
  const videoOnly = (previousVideoTask && isContinuation(text)) || isVideoRequest(text, history);
  const ambiguousRetry = isContinuation(text) && (videoOnly || !history.some(message => message.role === 'user'));
  if (exhausted && (ambiguousRetry || /^(?:继续|重新)生成视频[。！!\s]*$/.test(text))) {
    throw new Error('上轮上下文已满，无法安全续跑。请重新描述任务，例如“用本地 H3 生成一段纸船漂过湖面的视频”。原记录会保留。');
  }
  return { videoOnly, freshSession: exhausted };
}

function validateVideoArguments(parameters, requestedDuration) {
  const { prompt, sound = '', orientation = 'landscape', seed = randomInt(2 ** 32) } = parameters || {};
  if (typeof prompt !== 'string' || !prompt.trim() || prompt.length > 3000
    || typeof sound !== 'string' || sound.length > 300 || !['landscape', 'portrait'].includes(orientation)
    || !Number.isInteger(seed) || seed < 0 || seed > 4294967295
    || Object.keys(parameters).some(key => !Object.hasOwn(videoTool.inputSchema.properties, key))) {
    throw new Error('仅允许画面描述 prompt、声音 sound、横竖屏 orientation、秒数 durationSeconds、连续模式 continuity 和整数 seed。');
  }
  const { continuity = 'motion' } = parameters;
  if (!['motion', 'identity'].includes(continuity)) throw new Error('未知 H3 连续模式');
  const durationSeconds = validateDuration(requestedDuration ?? parameters.durationSeconds ?? durationSchema.default);
  return { prompt: prompt.trim(), sound: sound.trim(), orientation, seed, durationSeconds,
    ...(durationSeconds > 15 ? { continuity } : {}) };
}

// A render can run longer than the HTTP client's idle timeout. Keep the MCP
// stream alive without inventing progress or returning before the GPU is free.
function streamToolResult(requestId, execute) {
  const encoder = new TextEncoder();
  const disconnected = new AbortController();
  let heartbeat;
  const stream = new ReadableStream({
    start(controller) {
      const keepAlive = () => controller.enqueue(encoder.encode(': rendering\n\n'));
      keepAlive();
      heartbeat = setInterval(keepAlive, 15_000);
      // Return immediately so the bridge can drain heartbeats during rendering.
      const finish = result => {
        clearInterval(heartbeat);
        if (disconnected.signal.aborted || controller.desiredSize === null) return;
        const reply = JSON.stringify({ jsonrpc: '2.0', id: requestId, result });
        controller.enqueue(encoder.encode(`event: message\ndata: ${reply}\n\n`));
        controller.close();
      };
      void execute(disconnected.signal).then(
        output => finish({ content: [{ type: 'text', text: JSON.stringify(output) }] }),
        error => finish({ isError: true, content: [{ type: 'text', text: `H3 未完成：${error.message}。请停止，不要改用命令或云服务。` }] }),
      );
    },
    cancel() { clearInterval(heartbeat); disconnected.abort(); },
  });
  return new Response(stream, { headers: { 'Content-Type': 'text/event-stream' } });
}

function createVideoRoute(render, confirmCall, trace = () => {}, userText = '') {
  const requestedDuration = readRequestedDuration(userText);
  const lifetime = new AbortController();
  const pending = new Map();
  const discovery = { initialized: false, listed: false };
  return {
    name: '本地 MiniMax H3',
    discovery,
    toolCallTimeoutMs: LONG_TAKE_TIMEOUT_MS + 5 * 60_000,
    close() { lifetime.abort(); },
    request(options, signal) {
      if (options.method !== 'POST') return new Response(null, { status: 405 });
      const message = JSON.parse(options.body);
      const { method, params, id: requestId } = message;
      if (method === 'notifications/cancelled') pending.get(params?.requestId)?.abort();
      if (!Object.hasOwn(message, 'id')) return new Response(null, { status: 202 });
      const envelope = { jsonrpc: '2.0', id: requestId };
      if (method === 'initialize') {
        discovery.initialized = true;
        return Response.json({ ...envelope, result: {
          protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'h3', version: '1.0.0' },
        } });
      }
      if (method === 'ping') return Response.json({ ...envelope, result: {} });
      if (method === 'tools/list') {
        discovery.listed = true;
        return Response.json({ ...envelope, result: { tools: [videoTool] } });
      }
      if (method !== 'tools/call' || params?.name !== videoTool.name) {
        return Response.json({ ...envelope, error: { code: -32601, message: 'Unknown H3 method or tool' } });
      }
      return streamToolResult(requestId, async disconnected => {
        if (pending.size) throw new Error('本轮已有渲染任务');
        const controller = new AbortController();
        const taskSignal = AbortSignal.any([signal, controller.signal, lifetime.signal, disconnected]);
        taskSignal.throwIfAborted();
        pending.set(requestId, controller);
        try {
          const parameters = validateVideoArguments(params.arguments, requestedDuration);
          // The HTTP stream must already be open while the native dialog is pending.
          if (typeof confirmCall !== 'function') throw new Error('缺少桌面审批');
          trace('approval_requested');
          const cancelled = Promise.withResolvers();
          const abort = () => cancelled.reject(taskSignal.reason);
          taskSignal.addEventListener('abort', abort, { once: true });
          let approved;
          try {
            approved = await Promise.race([
              confirmCall('本地 MiniMax H3', videoTool.name, parameters, taskSignal), cancelled.promise,
            ]);
            taskSignal.throwIfAborted();
          } catch (error) {
            trace(taskSignal.aborted ? 'approval_cancelled' : 'approval_error');
            throw error;
          } finally {
            taskSignal.removeEventListener('abort', abort);
          }
          trace(approved ? 'approved' : 'declined');
          if (approved !== true) throw new Error('用户未允许本次调用');
          const timeout = parameters.durationSeconds > 15 ? LONG_TAKE_TIMEOUT_MS : RENDER_TIMEOUT_MS;
          return await render(parameters, AbortSignal.any([taskSignal, AbortSignal.timeout(timeout)]));
        } finally {
          pending.delete(requestId);
        }
      });
    },
  };
}

module.exports = { createVideoRoute, isVideoRequest, planVideoTurn };
