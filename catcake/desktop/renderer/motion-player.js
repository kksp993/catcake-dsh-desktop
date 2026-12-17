import { createTailRig, sampleTail } from './motion-tail.js';

// Scene-local bindings and animation time. No wall-clock timers or global mixer callbacks.
export function selectClip(clips, key, explicitName) {
  const matches = clips.filter(clip => clip.name === (explicitName ?? key));
  if (matches.length === 1) return matches[0];
  return explicitName === undefined && clips.length === 1 ? clips[0] : null;
}

export function prepareClips(THREE, root, source) {
  const clips = Object.create(null);
  const defaultEyePose = new Map();
  const covered = new Set();
  for (const [key, clip] of Object.entries(source)) {
    if (!clip?.tracks?.length || !Number.isFinite(clip.duration) || clip.duration < 0 ||
        (!clip.duration && key !== 'CloseEye')) continue;
    const bindings = [];
    try {
      if (!clip.validate()) continue;
      for (const track of clip.tracks) {
        const binding = new THREE.PropertyBinding(root, track.name);
        const property = binding.parsedPath.propertyName;
        const width = property === 'quaternion' ? 4 : 3;
        if (!binding.node || binding.parsedPath.objectName || binding.parsedPath.propertyIndex !== undefined ||
            !['quaternion', 'position', 'scale'].includes(property) ||
            !binding.node[property] || track.getValueSize() !== width ||
            !track.times.every(Number.isFinite) || !track.values.every(Number.isFinite)) break;
        binding.bind();
        bindings.push(binding);
      }
    } catch { continue; }
    if (bindings.length !== clip.tracks.length) continue;
    clips[key] = clip;
    for (const { node, parsedPath } of bindings) {
      if (key === 'StandBy' && parsedPath.propertyName === 'position') covered.add(node);
      if ((key === 'Blink' || key === 'CloseEye') && !defaultEyePose.has(node)) {
        defaultEyePose.set(node, { position: node.position.clone(), quaternion: node.quaternion.clone(), scale: node.scale.clone() });
      }
    }
  }
  // A new action can otherwise cache a half-blink as its original position. Keep the shared GLB immutable.
  const repairedEyes = [];
  if (clips.StandBy) {
    const { name, duration, tracks } = clips.StandBy;
    const patched = tracks.slice();
    for (const [node, pose] of defaultEyePose) {
      if (covered.has(node)) continue;
      const value = pose.position.toArray();
      patched.push(new THREE.VectorKeyframeTrack(`${node.name}.position`, [0, duration], [...value, ...value]));
      repairedEyes.push({ node, position: pose.position });
    }
    if (repairedEyes.length) clips.StandBy = new THREE.AnimationClip(name, duration, patched);
  }
  return { clips, defaultEyePose, repairedEyes, repaired: repairedEyes.length };
}

export const restPose = Object.freeze({ px: 0, py: 0, rx: 0, ry: 0, rz: 0, sx: 1, sy: 1, sz: 1 });

function sampleCurve(curve, progress) {
  for (let index = 1; index < curve.length; index++) {
    const [stop, target] = curve[index];
    if (progress > stop) continue;
    const [start, initial] = curve[index - 1];
    const fraction = (progress - start) / (stop - start);
    const eased = fraction < 0.5 ? 2 * fraction ** 2 : 1 - 2 * (1 - fraction) ** 2;
    return initial + (target - initial) * eased;
  }
  return curve.at(-1)[1];
}

export function sampleMotion({ tracks }, progress) {
  const transform = { ...restPose };
  for (const channel in tracks) {
    const value = sampleCurve(tracks[channel], progress);
    transform[channel] = channel.startsWith('r') ? value * Math.PI / 180 : value;
  }
  if (!tracks.sz) transform.sz = transform.sx;
  return transform;
}

export function createMotionPlayer({ THREE, root, clips, defaultEyePose, repairedEyes = [], generation, random = Math.random }) {
  const mixer = new THREE.AnimationMixer(root);
  const tailRig = createTailRig(THREE, root);
  const retiring = new Map();
  const standby = clips.StandBy ? mixer.clipAction(clips.StandBy) : null;
  const clipKeys = Object.freeze(Object.keys(clips));
  let sampledStandbyWeight = 0;
  let disposed = false;
  let current = null;
  let expression = null;
  let walking = null;
  let lastPulse = 0;
  let nextBlink = 3 + random() * 4;

  function restoreEyes() {
    for (const [node, pose] of defaultEyePose) {
      node.position.copy(pose.position);
      node.scale.copy(pose.scale);
      node.quaternion.copy(pose.quaternion);
    }
  }
  restoreEyes();
  standby?.play();

  // PropertyMixer caches the previous sample and can skip unchanged values. Undo the
  // expression layer before it samples or captures an original pose for a new action.
  function removeExpressionOverlay() {
    if (!expression?.applied) return;
    for (const track of expression.tracks) track.binding.setValue(track.underlying, 0);
    expression.applied = false;
  }

  function clearExpression() {
    removeExpressionOverlay();
    expression = null;
  }

  function setExpression(key, hold = true, owner = null) {
    if (disposed || !['Blink', 'CloseEye'].includes(key) || !clips[key]) return;
    clearExpression();
    const clip = clips[key];
    const tracks = clip.tracks.map(track => {
      const binding = new THREE.PropertyBinding(root, track.name);
      binding.bind();
      return { binding, interpolant: track.createInterpolant(), underlying: new Array(track.getValueSize()) };
    });
    expression = { owner, clip, tracks, elapsed: 0, hold };
  }

  function applyExpression(delta) {
    if (mixer.time >= nextBlink) {
      nextBlink = mixer.time + 3 + random() * 4;
      if (!expression) setExpression('Blink', false);
    }
    if (!expression) return;
    expression.elapsed += delta;
    const time = Math.min(expression.elapsed, expression.clip.duration);
    if (!expression.hold && expression.elapsed >= expression.clip.duration) {
      clearExpression();
      return;
    }
    for (const track of expression.tracks) {
      track.binding.getValue(track.underlying, 0);
      track.binding.setValue(track.interpolant.evaluate(time), 0);
    }
    expression.applied = true;
  }

  function retire(action, duration) {
    if (!action) return;
    action.setEffectiveWeight(action.getEffectiveWeight()).fadeOut(duration);
    retiring.set(action, mixer.time + duration);
  }

  function playSegment(clip, duration, loop = false) {
    tailRig?.restore();
    removeExpressionOverlay();
    const action = mixer.clipAction(clip);
    // clipAction reuses the object: a new owner invalidates the previous fade-out.
    retiring.delete(action);
    action.reset().setEffectiveWeight(1).setLoop(loop ? THREE.LoopRepeat : THREE.LoopOnce, loop ? Infinity : 1);
    action.clampWhenFinished = !loop;
    return action.fadeIn(duration).play();
  }

  function resumeStandby() {
    if (standby && !walking) standby.reset().setEffectiveWeight(1).fadeIn(0.25).play();
  }

  function settle(status, reason) {
    if (!current) return;
    const run = current;
    current = null;
    tailRig?.restore();
    if (expression?.owner === run.playId) clearExpression();
    if (!run.bodyDone) {
      retire(run.segment, 0.15);
      if (reason !== 'replaced' && (reason !== 'drag' || !clips.Move)) resumeStandby();
    }
    run.finish({ playId: run.playId, status, reason });
  }

  function cancel(playId, reason) {
    if (!current || current.playId !== playId) return false;
    settle('cancelled', reason);
    return true;
  }

  function start(plan, playId) {
    if (disposed || plan.generation !== generation || current || !plan.clips.every(key => clips[key]?.duration > 0)) {
      throw new Error('Stale model or unavailable clip');
    }
    const chain = plan.clips.map(key => clips[key]);
    const duration = chain.length ? chain.reduce((total, clip) => total + clip.duration, 0) : plan.procedure.durationMs / 1000;
    const hold = plan.expression?.holdMs;
    const expressionStart = (plan.expression?.startMs ?? 0) / 1000;
    const holdSeconds = hold === 'body' ? duration : expressionStart + (hold || 0) / 1000;
    const segment = chain.length ? playSegment(chain[0], 0.15) : null;
    if (standby?.enabled) standby.setEffectiveWeight(standby.getEffectiveWeight()).fadeOut(segment ? 0.15 : 0.25);
    if (plan.expression && !expressionStart) setExpression(plan.expression.key, true, playId);
    return new Promise(finish => {
      current = { playId, finish, segment, chain, index: 0, procedure: plan.procedure,
        pointer: plan.pointer, expressionStart, delayedExpression: expressionStart ? plan.expression.key : null,
        duration, elapsed: 0, holdSeconds, bodyDone: false };
    });
  }

  function stopWalking() {
    if (!walking) return;
    retire(walking, 0.2);
    walking = null;
    if (!current) resumeStandby();
  }

  function dragPulse(first = false) {
    lastPulse = mixer.time;
    if (disposed || walking || !clips.Move) return;
    standby?.fadeOut(0.15);
    const intro = first && clips.MoveAS;
    walking = playSegment(intro || clips.Move, 0.15, !intro);
  }

  // LoopOnce + clampWhenFinished pauses on the last frame. Advance once, *after* mixer.update,
  // so no event listener can mutate the mixer's active list while it is being iterated.
  function advance(delta) {
    tailRig?.restore();
    removeExpressionOverlay();
    mixer.update(delta);
    // resumeStandby() sets the action weight to 1 before its first fade sample.
    // Report the weight that produced this frame, not the next action's settings.
    sampledStandbyWeight = standby?.getEffectiveWeight() ?? 0;
    for (const [action, deadline] of retiring) {
      if (mixer.time < deadline) continue;
      action.stop();
      retiring.delete(action);
      // Releasing a binding can restore its saved position. Only correct missing
      // standby channels once the last outgoing clip has actually stopped.
      if (!retiring.size && !current?.segment && !walking) {
        for (const { node, position } of repairedEyes) node.position.copy(position);
      }
    }
    if (walking && mixer.time - lastPulse > 0.35) stopWalking();
    if (walking?.paused) {
      retire(walking, 0.12);
      walking = playSegment(clips.Move, 0.12, true);
    }
    let transform = restPose;
    const run = current;
    if (run) {
      run.elapsed += delta;
      if (run.delayedExpression && run.elapsed >= run.expressionStart) {
        if (run.elapsed < run.holdSeconds) setExpression(run.delayedExpression, true, run.playId);
        run.delayedExpression = null;
      }
      if (run.segment?.paused) {
        const next = run.chain[++run.index];
        retire(run.segment, next ? 0.12 : 0.25);
        run.segment = next ? playSegment(next, 0.12) : null;
      }
      if (run.procedure && run.elapsed < run.duration) {
        const progress = run.elapsed / run.duration;
        transform = sampleMotion(run.procedure, progress);
        if (run.procedure.tail) {
          transform.tail = sampleTail(run.procedure.tail, progress, run.pointer);
          tailRig?.apply(transform.tail);
        }
      }
      if (!run.bodyDone && !run.segment && run.elapsed >= run.duration) {
        run.bodyDone = true;
        resumeStandby();
      }
      if (run.elapsed >= run.holdSeconds) {
        if (expression?.owner === run.playId) clearExpression();
        if (run.bodyDone) settle('completed');
      }
    }
    applyExpression(delta);
    return transform;
  }

  function reset(reason) {
    settle('cancelled', reason);
    clearExpression();
    walking = null;
    retiring.clear();
    mixer.stopAllAction();
    sampledStandbyWeight = 0;
    restoreEyes();
    if (!disposed) standby?.reset().setEffectiveWeight(1).play();
  }

  function debugInfo() {
    let eyeMaxOffset = 0;
    for (const [node, pose] of defaultEyePose) eyeMaxOffset = Math.max(eyeMaxOffset, node.position.distanceTo(pose.position));
    return {
      playId: current?.playId, chainRunning: !!current?.segment, procRunning: !!current?.procedure && !current.bodyDone,
      tailBound: !!tailRig, tailMotion: current?.procedure?.tail ?? null,
      progress: current ? Math.min(1, current.elapsed / current.duration) : 0,
      eyeMaxOffset: Number(eyeMaxOffset.toFixed(8)), moving: !!walking,
      exprRunning: !!expression, exprHold: !!expression?.hold, exprClip: expression?.clip.name ?? null,
      exprWeight: expression ? 1 : 0, exprEnabled: !!expression, exprPaused: false,
      exprDuration: expression?.clip.duration || 0, exprTime: expression ? Math.min(expression.elapsed, expression.clip.duration) : 0,
      standbyRunning: !!standby?.isRunning(), standbyWeight: sampledStandbyWeight, retiringCount: retiring.size,
    };
  }

  return {
    start, cancel, reset, debugInfo, setExpression, clearExpression, dragPulse, stopWalking,
    getTailTip: output => tailRig?.projectTip(output),
    capabilities: () => ({ backend: '3d', ready: !disposed, generation, clipKeys }),
    update(delta) {
      if (disposed) return restPose;
      try { return advance(delta); } catch (error) {
        settle('failed', error.message);
        reset('failed');
        console.error('[motion]', error);
        return restPose;
      }
    },
    dispose() {
      disposed = true;
      reset('disposed');
      mixer.uncacheRoot(root);
    },
  };
}
