import { join, isAbsolute } from 'node:path';
import { apply as connectMcp, Config } from '@deepseek-ai/dsh-mcp-client';

export const name = 'catcake-openskydive';
export const inject = ['tools', 'userQuestions'];

const prefix = 'mcp__openskydive__openskydive_';
const command = /^(?:(?:click|double) \d{1,5} \d{1,5}|scroll \d{1,5} \d{1,5} -?\d{1,4} -?\d{1,4}|press (?:#[1-9]\d{0,4}|enter|tab|backspace|escape|up|down|left|right)|type (?:#[1-9]\d{0,4} )?"[^"\\]+")$/u;

function validBatch(parameters) {
  const lines = parameters?.lines;
  return Array.isArray(lines) && Object.keys(parameters).length === 1 && lines.length > 0 && lines.length <= 5
    && lines.every(line => typeof line === 'string' && command.test(line) && !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(line));
}

export function createSkydiveGate(context, target) {
  let stopped = false;
  const deny = reason => ({ kind: 'deny', reason });
  return async (execution, next) => {
    if (!execution.name.startsWith('mcp__openskydive__')) return next();
    const { agent, signal, arguments: parameters } = execution;
    if (!agent || agent.session.header.origin === 'subagent' || execution.host || signal.aborted) {
      return deny('Open Skydive 仅限当前桌面主会话。');
    }
    if (execution.name === `${prefix}stop`) {
      stopped = true;
      return next();
    }
    if (stopped) return deny('Open Skydive 已停止。');
    const observe = execution.name === `${prefix}observe` && Object.keys(parameters ?? {}).length === 0;
    const act = execution.name === `${prefix}act` && validBatch(parameters);
    if (!observe && !act) {
      return deny('只允许读取指定应用，或一次提交 1–5 条简短后台指令。');
    }
    const detail = observe ? `读取 ${target} 的窗口截图和控件文字` : `${target} 后台指令：\n${parameters.lines.join('\n')}`;
    if (detail.length > 1800) return deny('指令过长，无法完整展示。');
    const approve = 'Allow once';
    const reject = 'Deny';
    const questionId = 'openskydive-call';
    const { answers } = await context.userQuestions.ask({ agent, signal, questions: [{
      id: questionId, question: '允许本次 Open Skydive 调用吗？', detail,
      options: [{ label: approve }, { label: reject }], intent: { kind: 'approval', approve, reject },
    }] });
    const [answer] = answers;
    if (stopped || signal.aborted || answers.length !== 1 || answer?.id !== questionId || answer.custom?.trim()
        || answer.selected?.length !== 1 || answer.selected[0] !== approve) {
      stopped = true;
      return deny('本轮 Open Skydive 已拒绝，不再重试。');
    }
    return next();
  };
}

export async function apply(context) {
  const { CATCAKE_SKYDIVE_ROOT: root, CATCAKE_SKYDIVE_TARGET: target } = process.env;
  if (process.platform !== 'win32' || process.arch !== 'x64' || process.env.CATCAKE_TOOL_POLICY !== 'skydive'
      || !process.env.CATCAKE_QUESTION_BRIDGE_TOKEN || !root || !isAbsolute(root) || !target) return;
  context.on('tools/pre-execute', createSkydiveGate(context, target), { global: true });
  await connectMcp(context, Config({
    serverName: 'openskydive', transport: 'stdio', cwd: root,
    command: join(root, 'brain', 'python', 'python.exe'),
    args: ['-I', '-B', join(import.meta.dirname, 'private_mcp.py'), target],
    startupTimeoutMs: 18000, toolCallTimeoutMs: 30000, failOnStartupError: false, reconnect: { enabled: false },
  }));
}
