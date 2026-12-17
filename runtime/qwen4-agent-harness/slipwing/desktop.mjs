import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { promisify } from 'node:util';
import { apply as connectMcp, Config } from '@deepseek-ai/dsh-mcp-client';
import manifest from './package.json' with { type: 'json' };

export const name = 'catcake-slipwing';
export const inject = ['tools', 'userQuestions'];

const prefix = 'mcp__slipwing__';
const guide = `${prefix}workflow_guide`;
const run = `${prefix}workflow_run`;
const allowedArguments = new Set(['script', 'args', 'mode', 'browser', 'allow_input', 'allow_final', 'detach', 'timeout_ms']);

// Slipwing 0.5.1 executes the script in Node, outside DSH's CUA permission model.
// Keep this gate until upstream can broker per-call consent with the desktop.
async function confirmWorkflow(context, execution, next) {
  const { agent, signal, arguments: parameters } = execution;
  const deny = reason => ({ kind: 'deny', reason });
  if (!agent || agent.session.header.origin === 'subagent' || execution.host || signal.aborted) {
    return deny('Slipwing 仅限桌面主会话。');
  }
  if (execution.name === guide) return next();
  if (execution.name !== run || typeof parameters?.script !== 'string'
      || Object.keys(parameters).some(key => !allowedArguments.has(key))
      || (parameters.mode ?? 'background') !== 'background' || (parameters.browser ?? 'clean') !== 'clean'
      || parameters.allow_input || parameters.allow_final || parameters.detach) {
    return deny('仅开放 Slipwing 后台单次脚本，不开放真实输入、提交授权、个人浏览器或常驻任务。');
  }
  const detail = JSON.stringify(parameters, null, 2);
  if (detail.length > 2000 || /[\p{Cf}\p{Zl}\p{Zp}]/u.test(detail)) {
    return deny('无法完整展示脚本，请缩短参数或去除不可见字符。');
  }
  const questionId = 'slipwing-run';
  const approve = 'Allow once';
  const reject = 'Deny';
  const { answers } = await context.userQuestions.ask({ agent, signal, questions: [{
    id: questionId, question: '允许在本机执行这一次 Slipwing 脚本吗？', detail,
    options: [{ label: approve }, { label: reject }], intent: { kind: 'approval', approve, reject },
  }] });
  const [answer] = answers;
  if (signal.aborted || answers.length !== 1 || answer?.id !== questionId || answer.custom?.trim()
      || answer.selected?.length !== 1 || answer.selected[0] !== approve) {
    return deny('未授权本次 Slipwing 脚本，请停止，不要改用其他工具重试。');
  }
  return next();
}

export async function apply(context) {
  const home = process.env.CATCAKE_SLIPWING_HOME;
  if (process.platform !== 'win32' || process.arch !== 'x64' || process.env.CATCAKE_DESKTOP_CUA !== '1'
      || !['general', 'slipwing'].includes(process.env.CATCAKE_TOOL_POLICY) || !process.env.CATCAKE_QUESTION_BRIDGE_TOKEN
      || !home || !isAbsolute(home)) return;
  const directory = join(import.meta.dirname, 'node_modules', 'slipwing');
  const workflow = join(directory, 'bin', 'workflow.js');
  const environment = { AGENT_DESKTOP_HOME: home, AGENT_BROWSER_NAMESPACE: randomUUID() };
  try {
    const installed = JSON.parse(readFileSync(join(directory, 'package.json'), 'utf8'));
    if (installed.version !== manifest.dependencies.slipwing || !existsSync(workflow)) {
      context.logger.warn('Slipwing 未安装或版本不匹配，已跳过。');
      return;
    }
    // 0.5.1's MCP tempFile creates the state root before the CLI can set its private DACL.
    // Drop the read-only prefs call once `mcp` runs initializeStateDir itself.
    await promisify(execFile)(process.execPath, [workflow, 'prefs'], {
      windowsHide: true, timeout: 10000, env: { ...environment, SystemRoot: process.env.SystemRoot },
    });
  } catch {
    context.logger.warn('Slipwing 不可用或无法初始化私有目录，已跳过。');
    return;
  }

  context.on('agent/created', ({ agent }) => {
    const denied = agent.ctx.tools.getAll(agent).map(tool => tool.name).filter(tool =>
      tool.startsWith(prefix) && (agent.session.header.origin === 'subagent' || (tool !== guide && tool !== run)));
    if (denied.length) agent.ctx.tools.restrict({ deny: denied });
  }, { global: true });
  context.on('tools/pre-execute', (execution, next) => execution.name.startsWith(prefix)
    ? confirmWorkflow(context, execution, next) : next(), { global: true });

  await connectMcp(context, Config({
    serverName: 'slipwing', transport: 'stdio', command: process.execPath, args: [workflow, 'mcp'],
    cwd: process.cwd(), env: environment,
    startupTimeoutMs: 15000, toolCallTimeoutMs: 130000, failOnStartupError: false, reconnect: { enabled: false },
  }));
}
