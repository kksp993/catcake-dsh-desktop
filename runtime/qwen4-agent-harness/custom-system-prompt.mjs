export const name = 'custom-system-prompt';
export const inject = ['systemPrompt'];

const localClock = new Intl.DateTimeFormat('zh-CN', {
  year: 'numeric', month: 'long', day: 'numeric', weekday: 'long',
  hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZoneName: 'longOffset',
});

export function apply(context, config = {}) {
  // Refresh the clock without rewriting the cached system prompt or the user's message.
  context.systemPrompt.context({
    name: 'catcake:local-time',
    order: 0,
    required: true,
    interpolate: false,
    text: () => `本机当前日期和时间：${localClock.format(Date.now())}。除非用户另有指定，今天、今年和倒计时均以此为准，按日历日期计算相差天数，不沿用历史对话中的估算。`,
  });

  if (!config || config.completeEnabled !== true) return;
  const text = typeof config.completeText === 'string' ? config.completeText : '';
  if (!text.trim()) return;

  context.systemPrompt.section({
    name: 'catcake:complete-system-prompt',
    order: 0,
    text,
    interpolate: config.interpolate === true,
    complete: true,
  });
}
