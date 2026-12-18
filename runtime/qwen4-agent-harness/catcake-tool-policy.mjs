import { createHash } from 'node:crypto';

export const name = 'catcake-tool-policy';
export const inject = ['tools'];

const VIDEO_TOOL = 'mcp__h3__render_video';
const VIDEO_ALLOWLIST = new Set([VIDEO_TOOL, 'ask_user_question']);
const QQ_SEARCH = 'mcp__qq__search_messages';
const QQ_ALLOWLIST = new Set([QQ_SEARCH]);
const SLIPWING_ALLOWLIST = new Set(['mcp__slipwing__workflow_guide', 'mcp__slipwing__workflow_run']);
const SKYDIVE_ALLOWLIST = new Set(['observe', 'act', 'stop'].map(operation => `mcp__openskydive__openskydive_${operation}`));
const VIDEO_STEP_LIMIT = 6;
const GENERAL_STEP_LIMIT = 96;
const FAILURE_LIMIT = 3;

function fingerprint(name, parameters) {
  const canonical = JSON.stringify(parameters, (_key, value) => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]]));
  });
  return createHash('sha256').update(name).update('\0').update(canonical).digest('hex');
}

function permissionTarget(parameters) {
  const target = parameters?.url ?? parameters?.args?.url ?? parameters?.path ?? parameters?.file_path;
  if (typeof target !== 'string' || !target) return null;
  try {
    const address = new URL(target);
    if (!['http:', 'https:'].includes(address.protocol)) return target;
    const host = ['localhost', '127.0.0.1', '[::1]'].includes(address.hostname) ? 'loopback' : address.hostname;
    return `${host}:${address.port || (address.protocol === 'https:' ? '443' : '80')}`;
  } catch {
    return target;
  }
}

// Per agent, not per archive: a new user turn must be able to retry a fixed tool.
export function createFailureTracker() {
  const calls = new Map();
  const failures = new Map();
  const denials = new Map();
  return event => {
    if (event.type === 'tool/call') {
      const { callId, name, arguments: rawArguments } = event.data;
      let parameters;
      try { parameters = JSON.parse(rawArguments); } catch { parameters = rawArguments || ''; }
      calls.set(callId, { name, key: fingerprint(name, parameters), target: permissionTarget(parameters) });
      return;
    }
    if (event.type !== 'tool/result') return;
    const { message, error } = event.data;
    const call = calls.get(message.toolCallId);
    if (!call) return;
    calls.delete(message.toolCallId);
    if (!message.isError) {
      failures.delete(call.key);
      return;
    }
    if (call.name === VIDEO_TOOL) return 'h3_failed';
    const attempts = (failures.get(call.key) || 0) + 1;
    failures.set(call.key, attempts);
    const reason = [error?.code, error?.reason, ...message.content.map(part => part.text || '')].join(' ');
    if (call.target && /loopback\/private\/reserved|permission.denied|access.denied|EACCES|EPERM|forbidden|拒绝访问|无权访问|权限不足/i.test(reason)) {
      const count = (denials.get(call.target) || 0) + 1;
      denials.set(call.target, count);
      if (count >= FAILURE_LIMIT) return 'target_denied';
    }
    if (attempts >= FAILURE_LIMIT) return 'repeated_failure';
  };
}

export function apply(context) {
  const mode = process.env.CATCAKE_TOOL_POLICY;
  if (!['video', 'general', 'qq', 'slipwing', 'skydive'].includes(mode)) return;
  const videoOnly = mode === 'video';
  const qqOnly = mode === 'qq';
  const desktopTools = mode === 'skydive' ? SKYDIVE_ALLOWLIST : mode === 'slipwing' ? SLIPWING_ALLOWLIST : null;
  const allowed = qqOnly ? QQ_ALLOWLIST : videoOnly ? VIDEO_ALLOWLIST : desktopTools;
  const trace = payload => process.stdout.write(`${JSON.stringify({ type: 'catcake_tool_policy', mode, ...payload })}\n`);
  context.on('agent/created', ({ agent }) => {
    const scopedTools = agent.ctx.tools;
    const getVisibleToolNames = () => scopedTools.getAll(agent).map(tool => tool.name);
    if (allowed) {
      scopedTools.restrict({ allow: getVisibleToolNames().filter(tool => allowed.has(tool)) });
    }
    const trackFailure = createFailureTracker();
    let blocked;
    let steps = 0;
    let renderRequested = false;
    scopedTools.guard(execution => {
      if (blocked || (allowed && !allowed.has(execution.name))) return 'Blocked by CatCake tool policy.';
      if (execution.name === VIDEO_TOOL) {
        if (renderRequested) return 'Only one video render per turn is allowed.';
        renderRequested = true;
      }
    });
    agent.ctx.on('session/event', (session, event) => {
      if (session !== agent.session) return;
      if (event.type === 'request/header') {
        trace({ phase: 'request', tools: (event.data.header.tools || []).map(tool => tool.name) });
      }
      blocked ??= trackFailure(event);
    });
    agent.ctx.on('agent/pre-step', async (proposal, next) => {
      if (proposal.agent !== agent) return next();
      steps += 1;
      if (qqOnly) {
        const visible = getVisibleToolNames();
        if (visible.length !== 1 || visible[0] !== QQ_SEARCH) blocked = 'qq_unavailable';
        else if (steps > 5) blocked = 'qq_step_limit';
      } else if (videoOnly) {
        const visible = getVisibleToolNames();
        if (!visible.includes(VIDEO_TOOL)) blocked = 'h3_unavailable';
        else if (visible.some(tool => !VIDEO_ALLOWLIST.has(tool))) blocked = 'unexpected_tools';
        else if (steps > VIDEO_STEP_LIMIT) blocked = 'video_step_limit';
      } else if (desktopTools) {
        const visible = getVisibleToolNames();
        if (visible.length !== desktopTools.size || visible.some(tool => !desktopTools.has(tool))) {
          blocked = `${mode}_unavailable`;
        } else if (steps > GENERAL_STEP_LIMIT) blocked = 'step_limit';
      } else if (steps > GENERAL_STEP_LIMIT) blocked = 'step_limit';
      if (!blocked) return next();
      // Refuse the next inference, not the running process: DSH can close and flush its turn.
      trace({ phase: 'blocked', reason: blocked, step: proposal.step });
      return { kind: 'reject' };
    });
  }, { global: true });
}
