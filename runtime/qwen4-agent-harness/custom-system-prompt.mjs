export const name = 'custom-system-prompt';
export const inject = ['systemPrompt'];

export function apply(context, config = {}) {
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
