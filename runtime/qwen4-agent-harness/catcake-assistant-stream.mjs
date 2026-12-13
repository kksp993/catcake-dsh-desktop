export const name = 'catcake-assistant-stream';

const MAX_PREVIEW_CHARACTERS = 64000;
const FLUSH_INTERVAL_MS = 50;

export function apply(context) {
  if (process.env.CATCAKE_DESKTOP_STREAM !== '1') return;

  let owner;
  let attempt;
  let pendingText = '';
  let sentCharacters = 0;
  let timer;

  const write = (event) => process.stdout.write(`${JSON.stringify({ type: 'catcake_assistant_live', ...event })}\n`);
  const flush = () => {
    clearTimeout(timer);
    timer = undefined;
    if (!pendingText || !attempt) return;
    write({ phase: 'text', attempt, text: pendingText });
    pendingText = '';
  };

  context.on('agent/assistant-stream', ({ agent, frame }) => {
    if (agent.session.header.origin === 'subagent' || (owner && agent !== owner)) return;
    if (frame.type === 'start') {
      owner = agent;
      flush();
      attempt = frame.attemptId;
      sentCharacters = 0;
      write({ phase: 'start', attempt });
      return;
    }
    if (!attempt || frame.attemptId !== attempt) return;
    if (frame.type === 'end') {
      const committed = frame.outcome.kind === 'committed' && frame.outcome.eventType === 'assistant/message';
      if (!committed) pendingText = '';
      flush();
      write({ phase: 'end', attempt, committed });
      attempt = undefined;
      return;
    }
    if (frame.type !== 'chunk' || frame.chunk.type !== 'text-delta') return;
    const remaining = MAX_PREVIEW_CHARACTERS - sentCharacters;
    if (remaining <= 0) return;
    const text = frame.chunk.text.slice(0, remaining);
    if (!text) return;
    sentCharacters += text.length;
    pendingText += text;
    if (pendingText.length >= 2048) flush();
    else if (!timer) timer = setTimeout(flush, FLUSH_INTERVAL_MS);
  }, { global: true });

  context.effect(() => () => clearTimeout(timer));
}
