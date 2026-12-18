import { motionLibrary } from './motion-library.js';
import { isTailMotion } from './motion-tail.js';

const triggers = new Set(['click', 'idle', 'social.poke', 'social.message', 'dsh.start', 'dsh.tool', 'dsh.success',
  'dsh.search', 'dsh.uncertain', 'dsh.search-error']);
const validId = /^(act|idle)-[a-z0-9]+(?:-[a-z0-9]+)*$/;
const validMeow = /^preset[1-7]$/;
const positive = value => Number.isFinite(value) && value > 0;

function validCurve(channel, curve) {
  if (!/^(?:p[xy]|[rs][xyz])$/.test(channel) || !Array.isArray(curve) || curve.length < 2) return false;
  if (curve[0]?.[0] !== 0 || curve.at(-1)?.[0] !== 1) return false;
  const neutral = channel.startsWith('s') ? 1 : 0;
  return curve.every((point, index) => {
    if (!Array.isArray(point) || point.length !== 2) return false;
    const [time, value] = point;
    if (!Number.isFinite(time) || !Number.isFinite(value) || (index && time <= curve[index - 1][0])) return false;
    if (neutral && value <= 0) return false;
    if (index && index < curve.length - 1) return true;
    return channel.startsWith('r') ? value % 360 === 0 : value === neutral;
  });
}

function validRecipe(recipe, procedures) {
  const { body, expression } = recipe || {};
  if (expression && (expression.key !== 'CloseEye' || (expression.holdMs !== 'body' && !positive(expression.holdMs)))) return false;
  if (expression?.startMs !== undefined && (!Number.isFinite(expression.startMs) || expression.startMs < 0 ||
      body?.kind !== 'proc' || expression.startMs >= procedures.get(body.procedure)?.durationMs)) return false;
  if (body?.kind === 'proc') return procedures.has(body.procedure);
  if (!Array.isArray(body?.clips) || !body.clips.length || !body.clips.every(key =>
    typeof key === 'string' && /^[\w-]+$/.test(key) && !['StandBy', 'Blink', 'CloseEye', 'DefaultEye'].includes(key))) return false;
  if (body.kind === 'clips') return body.fallbackProc === undefined || procedures.has(body.fallbackProc);
  const lift = procedures.get(body.lift);
  return body.kind === 'combo' && procedures.has(body.fallbackProc) && !!lift && !lift.tail && Object.keys(lift.tracks).join() === 'py';
}

function validAction(action, procedures) {
  if (typeof action?.id !== 'string' || action.id.length > 32 || !validId.test(action.id)) return false;
  const pool = action.id.startsWith('act-') ? 'click' : 'idle';
  return action.pool === pool && typeof action.name === 'string' && action.name.trim() &&
    (action.clickBias === undefined || ['curious', 'repeated'].includes(action.clickBias)) &&
    Array.isArray(action.triggers) && action.triggers.includes(pool) && action.triggers.every(trigger => triggers.has(trigger)) &&
    (action.meows === undefined || (Array.isArray(action.meows) && action.meows.every(meow => typeof meow === 'string' && validMeow.test(meow)))) &&
    positive(action.weight) && Number.isFinite(action.cooldownMs) && action.cooldownMs >= 0 &&
    validId.test(action.css?.className) && typeof action.css.animationName === 'string' && /^[\w-]+$/.test(action.css.animationName) &&
    validRecipe(action.recipe, procedures) && Object.entries(action.overrides || {}).every(([trigger, recipe]) =>
      action.triggers.includes(trigger) && validRecipe(recipe, procedures));
}

function freezeData(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    Object.values(value).forEach(freezeData);
  }
  return value;
}

/** @param {import('./motion-contracts').MotionLibrary} library */
export function createRegistry(library) {
  if (library?.version !== 1 || !Array.isArray(library.actions)) throw new Error('Invalid motion library version or actions');
  const issues = [];
  const actions = new Map();
  const procedures = new Map();
  for (const [name, procedure] of Object.entries(library.procedures || {})) {
    const tracks = Object.entries(procedure?.tracks || {});
    if (positive(procedure?.durationMs) && (procedure.tail === undefined || isTailMotion(procedure.tail)) &&
        tracks.length && tracks.every(([channel, curve]) => validCurve(channel, curve))) {
      procedures.set(name, freezeData(procedure));
    } else issues.push(`Invalid procedure: ${name}`);
  }
  for (const action of library.actions) {
    if (!validAction(action, procedures)) issues.push(`Invalid action: ${action?.id}`);
    else if (actions.has(action.id)) issues.push(`Duplicate action: ${action.id}`);
    else actions.set(action.id, freezeData(action));
  }

  function resolve(actionId, trigger, capabilities) {
    const action = actions.get(actionId);
    if (!action || !capabilities.ready || (trigger !== 'preview' && !action.triggers.includes(trigger))) return null;
    const { body, expression } = action.overrides?.[trigger] || action.recipe;
    if (capabilities.backend === '2d') {
      const tail = procedures.get(body.procedure)?.tail;
      return tail ? { css: action.css, tail } : { css: action.css };
    }
    const hasClip = key => capabilities.clipKeys.includes(key);
    const fullChain = body.clips?.every(hasClip);
    const procedure = procedures.get(body.kind === 'proc' ? body.procedure : fullChain ? body.lift : body.fallbackProc);
    if (!fullChain && !procedure) return null;
    return { clips: fullChain ? body.clips : [], procedure, expression: expression && hasClip(expression.key) ? expression : undefined };
  }
  return Object.freeze({
    issues: Object.freeze(issues), resolve,
    get: actionId => actions.get(actionId),
    list: pool => [...actions.values()].filter(action => action.pool === pool),
    candidates: trigger => [...actions.values()].filter(action => action.triggers.includes(trigger)),
  });
}

export const registry = createRegistry(motionLibrary);
if (registry.issues.length) console.warn('[motion]', registry.issues);
