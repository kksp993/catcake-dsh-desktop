export function createMotionRuntime({ director, player3d, player2d, random = Math.random, diagnose = () => {}, onActionStart = () => {} }) {
  const context = {
    configured: false, gesture: null, hidden: false, frozen: false, busy: false,
    reduced: false, dnd: false, enabledActions: null, enabledIdles: null,
  };
  let serial = 0;
  let current = null;
  let disposed = false;
  let idleTimer;

  function cancel(playId, reason = 'cancelled') {
    if (!current || current.playId !== playId) return false;
    const { player } = current;
    current = null;
    return player.cancel(playId, reason);
  }

  /** @returns {import('./motion-contracts').DispatchResult} */
  function dispatch(event) {
    if (disposed) return { accepted: false, reason: 'unavailable' };
    const player = player3d?.available ? player3d : player2d;
    const { plan, reason } = director.decide(event, { ...context, current: current?.plan, capabilities: player.capabilities() });
    if (!plan) return { accepted: false, reason };
    if (current) cancel(current.playId, 'replaced');
    const playId = ++serial;
    let playback;
    try {
      playback = player.start(plan, playId);
    } catch (error) {
      diagnose('action.failed', { playId, message: error.message });
      return { accepted: false, reason: 'unavailable' };
    }
    current = { plan, player, playId };
    director.commit(plan);
    diagnose('action.start', { playId, name: plan.actionId, source: plan.source });
    onActionStart(plan);
    const finished = playback.catch(error => ({ playId, status: 'failed', reason: error.message })).then(result => {
      if (current?.playId === playId) current = null;
      diagnose('action.end', { ...result, name: plan.actionId });
      return result;
    });
    return { accepted: true, playId, actionId: plan.actionId, finished };
  }

  function setGesture(gesture) {
    if (gesture === context.gesture || disposed) return;
    if (gesture && (context.hidden || context.frozen)) return;
    if (context.gesture === 'drag') player3d?.dragEnd();
    context.gesture = gesture;
    if (gesture && current) cancel(current.playId, gesture);
    if (gesture === 'drag' && player3d?.available) player3d.dragStart();
  }

  function scheduleIdle() {
    clearTimeout(idleTimer);
    if (disposed || !context.configured || context.hidden || context.frozen || context.reduced ||
        context.enabledIdles?.length === 0) return;
    idleTimer = setTimeout(() => {
      if (!current) dispatch({ type: 'idle' });
      scheduleIdle();
    }, 9000 + random() * 13000);
  }

  function updateContext(patch) {
    if (disposed) return;
    const changed = Object.keys(patch).some(key => patch[key] !== context[key]);
    if (!changed) return;
    Object.assign(context, patch);
    if (context.hidden || context.frozen) {
      setGesture(null);
      if (current) cancel(current.playId, context.hidden ? 'hidden' : 'frozen');
    } else if (current && current.plan.source !== 'preview') {
      const { actionId, source, priority } = current.plan;
      const pool = actionId.startsWith('idle-') ? context.enabledIdles : context.enabledActions;
      if ((context.busy && source === 'idle') || (context.reduced && priority < 40) ||
          (context.dnd && (priority === 20 || priority === 30)) || (Array.isArray(pool) && !pool.includes(actionId))) {
        cancel(current.playId, 'context');
      }
    }
    scheduleIdle();
  }

  function invalidate(reason) {
    setGesture(null);
    if (current) cancel(current.playId, reason);
    director.reset();
  }

  return {
    dispatch, cancel, setGesture, updateContext, invalidate,
    dragPulse() { if (context.gesture === 'drag') player3d?.dragPulse(); },
    snapshot: () => ({ playId: current?.playId, actionId: current?.plan.actionId, source: current?.plan.source,
      busy: context.busy, gesture: context.gesture, configured: context.configured, hidden: context.hidden, frozen: context.frozen }),
    dispose() {
      if (disposed) return;
      invalidate('disposed');
      disposed = true;
      clearTimeout(idleTimer);
      player3d?.dispose();
      player2d.dispose();
    },
  };
}
