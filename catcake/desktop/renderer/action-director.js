const priorities = Object.freeze({
  click: 40, preview: 40, 'social.poke': 30, 'social.message': 30,
  'dsh.start': 20, 'dsh.tool': 20, 'dsh.success': 20, idle: 10,
  'dsh.search': 20, 'dsh.uncertain': 20, 'dsh.search-error': 20,
});

// A result can arrive while the radar is still rising. More specific feedback
// can replace a generic acknowledgement, never the reverse or a local gesture.
function canReplacePeer(source, previousSource) {
  if (source === 'click' || source === 'preview') return true;
  if (source === 'dsh.search') return ['dsh.start', 'dsh.tool'].includes(previousSource);
  return ['dsh.uncertain', 'dsh.search-error'].includes(source) &&
    ['dsh.start', 'dsh.tool', 'dsh.search'].includes(previousSource);
}

export function createDirector({ registry, nowMs = () => performance.now(), random = Math.random }) {
  const cooldowns = new Map();
  const history = new Map();
  let lastClick = -Infinity;
  let clickCount = 0;
  const recentClicks = time => time - lastClick < 2600 ? clickCount : 0;

  /** @param {import('./motion-contracts').MotionEvent} event
   *  @param {import('./motion-contracts').MotionContext} context */
  function decide(event, context) {
    const source = event?.type;
    if (!Object.hasOwn(priorities, source)) return { reason: 'invalid' };
    const priority = priorities[source];
    const preview = source === 'preview';
    const explicit = preview || (source === 'click' && event.id !== undefined);
    const action = explicit && registry.get(event.id);
    if (explicit && (!action || (!preview && action.pool !== 'click'))) return { reason: 'invalid' };
    const { capabilities, current } = context;
    if (context.hidden) return { reason: 'hidden' };
    if (context.frozen) return { reason: 'frozen' };
    if (!context.configured || !capabilities.ready) return { reason: 'not-ready' };
    if ((priority < 40 && context.reduced) || (context.dnd && (priority === 20 || priority === 30))) return { reason: 'suppressed' };
    if (context.gesture || (current && (priority < current.priority ||
        (priority === current.priority && !canReplacePeer(source, current.source))))) {
      return { reason: 'priority' };
    }
    let options = explicit ? [action] : registry.candidates(source);
    if (!preview) {
      options = options.filter(candidate => {
        const enabled = candidate.pool === 'click' ? context.enabledActions : context.enabledIdles;
        return (!Array.isArray(enabled) || enabled.includes(candidate.id)) && !(context.busy && candidate.restful);
      });
      if (!options.length) return { reason: 'disabled' };
      const time = nowMs();
      options = options.filter(candidate => !cooldowns.has(candidate.id) || cooldowns.get(candidate.id) <= time);
      if (!options.length) return { reason: 'cooldown' };
    }
    options = options.map(candidate => ({ candidate, recipe: registry.resolve(candidate.id, source, capabilities) }))
      .filter(option => option.recipe);
    if (!options.length) return { reason: 'unavailable' };
    const previous = history.get(source);
    if (options.length > 1 && previous && previous.count >= (source === 'idle' ? 1 : 2)) {
      options = options.filter(option => option.candidate.id !== previous.actionId);
    }
    let selected = options[0];
    if (options.length > 1) {
      const repeated = recentClicks(nowMs()) >= 2;
      function weight({ candidate }) {
        if (source !== 'click') return candidate.weight;
        if (candidate.clickBias === 'curious') return candidate.weight * (repeated ? .4 : 3);
        if (candidate.clickBias === 'repeated') return candidate.weight * (repeated ? 6 : .35);
        return candidate.weight;
      }
      let roll = random() * options.reduce((sum, option) => sum + weight(option), 0);
      for (const option of options) {
        selected = option;
        roll -= weight(option);
        if (roll < 0) break;
      }
    }
    const plan = { actionId: selected.candidate.id, source, priority, backend: capabilities.backend,
      generation: capabilities.generation, ...selected.recipe };
    if (source === 'click' && event.pointer && (plan.tail ?? plan.procedure?.tail) === 'tap') {
      const { x, y } = event.pointer;
      if ([x, y].every(value => Number.isFinite(value) && value >= 0 && value <= 1)) plan.pointer = { x, y };
    }
    return { plan };
  }

  function commit({ source, actionId }) {
    if (source === 'preview') return;
    const previous = history.get(source);
    history.set(source, { actionId, count: previous?.actionId === actionId ? previous.count + 1 : 1 });
    const time = nowMs();
    if (source === 'click') {
      clickCount = recentClicks(time) + 1;
      lastClick = time;
    }
    cooldowns.set(actionId, time + registry.get(actionId).cooldownMs);
  }

  return { decide, commit, reset() { cooldowns.clear(); history.clear(); clickCount = 0; } };
}

// Phase snapshots can refer to another conversation. Only the separate finished event announces success.
export function createWorkCycle() {
  const seen = new Set();
  let receivedPush = false;
  return function observe({ phase, busy }, initial = false) {
    if (initial && receivedPush) return null;
    if (!initial) receivedPush = true;
    if (!busy) seen.clear();
    const trigger = phase === 'starting' ? 'dsh.start' : phase === 'tool' ? 'dsh.tool' : null;
    const first = busy && trigger && !seen.has(trigger);
    if (first) seen.add(trigger);
    return { busy: Boolean(busy), trigger: first && !initial ? trigger : null };
  };
}
