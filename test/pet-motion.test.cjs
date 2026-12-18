'use strict';

const assert = require('node:assert/strict');
const { test, before } = require('node:test');

let registry, createRegistry, motionLibrary, createDirector, createWorkCycle, createMotionRuntime, createCssPlayer;
let THREE, prepareClips, createMotionPlayer, selectClip, createMeowSelector;

before(async () => {
  ({ registry, createRegistry } = await import('../catcake/desktop/renderer/action-registry.js'));
  ({ motionLibrary } = await import('../catcake/desktop/renderer/motion-library.js'));
  ({ createDirector, createWorkCycle } = await import('../catcake/desktop/renderer/action-director.js'));
  ({ createMotionRuntime } = await import('../catcake/desktop/renderer/motion-runtime.js'));
  ({ createCssPlayer } = await import('../catcake/desktop/renderer/motion-2d.js'));
  ({ prepareClips, createMotionPlayer, selectClip } = await import('../catcake/desktop/renderer/motion-player.js'));
  ({ createMeowSelector } = await import('../catcake/desktop/renderer/action-sound.js'));
  THREE = await import('../catcake/desktop/renderer/vendor/three/three.module.min.js');
});

const capabilities = { backend: '3d', ready: true, generation: 5, clipKeys: ['Jump', 'Landing', 'Hit', 'CloseEye'] };
const context = { configured: true, enabledActions: null, enabledIdles: null, capabilities };

test('an action can reuse CSS and procedure data without an entry in the director', () => {
  assert.deepEqual(registry.issues, []);
  assert.equal(registry.list('click').length, 15);
  assert.equal(registry.list('idle').length, 5);
  const custom = { ...registry.get('act-nod'), id: 'act-custom', triggers: ['click'] };
  const extended = createRegistry({ ...motionLibrary, actions: [...motionLibrary.actions, custom] });
  const director = createDirector({ registry: extended });
  const preferences = { ...context, enabledActions: ['act-custom'] };
  const { plan } = director.decide({ type: 'click' }, preferences);
  assert.equal(plan.actionId, custom.id);
  assert.equal(plan.procedure, motionLibrary.procedures['act-nod']);
  assert.deepEqual(extended.resolve(custom.id, 'preview', { ...capabilities, backend: '2d' }), { css: custom.css });
  assert.ok(Object.isFrozen(plan.procedure.tracks.rx));
});

test('bad curves, duplicate IDs and multi-channel lift tracks cannot corrupt other actions', () => {
  const library = structuredClone(motionLibrary);
  library.procedures['act-nod'].tracks.rx[1][0] = 0;
  library.procedures['act-lean'].tracks.rx[2][1] = Infinity;
  library.procedures['hop-lift'].tracks.sx = [[0, 1], [1, 1]];
  library.actions.push({ ...registry.get('act-tilt'), name: 'duplicate' });
  const checked = createRegistry(library);
  for (const invalid of ['act-hop', 'act-lean', 'act-nod']) assert.equal(checked.get(invalid), undefined);
  assert.equal(checked.get('act-tilt').name, registry.get('act-tilt').name);
  assert.ok(checked.issues.includes('Duplicate action: act-tilt'));
  assert.equal(checked.list('idle').length, 5);
});

test('an incomplete chain falls back as a whole, without switching away from 3D', () => {
  const incomplete = { ...capabilities, clipKeys: ['Jump'] };
  const fallback = registry.resolve('act-hop', 'click', incomplete);
  assert.deepEqual(fallback.clips, []);
  assert.equal(fallback.procedure, motionLibrary.procedures['act-hop']);
  const full = registry.resolve('act-hop', 'dsh.success', capabilities);
  assert.deepEqual(full.clips, ['Jump', 'Landing']);
  assert.deepEqual(Object.keys(full.procedure.tracks), ['py']);
  assert.equal(registry.resolve('idle-curl', 'idle', incomplete).expression, undefined);
  const poke = registry.resolve('act-recoil', 'social.poke', capabilities);
  assert.deepEqual(poke.clips, ['Hit']);
  assert.equal(poke.expression.holdMs, 2500);
  assert.deepEqual(registry.resolve('act-recoil', 'preview', capabilities).clips, []);
});

test('existing whitelists, empty pools, and default pools have distinct semantics', () => {
  const director = createDirector({ registry });
  const trigger = { type: 'dsh.start' };
  assert.equal(director.decide(trigger, context).plan.actionId, 'act-nod');
  for (const enabledActions of [[], ['act-duang', 'act-wiggle', 'act-hop', 'act-spin', 'act-tilt']]) {
    const preferences = { ...context, enabledActions };
    assert.equal(director.decide(trigger, preferences).reason, 'disabled');
    assert.ok(director.decide({ type: 'preview', id: 'act-nod' }, preferences).plan);
  }
  assert.equal(director.decide({ type: 'click', id: 'idle-curl' }, context).reason, 'invalid');
  assert.equal(director.decide({ type: 'preview', id: 'Jump' }, context).reason, 'invalid');
  assert.equal(director.decide({ type: 'idle' }, { ...context, enabledIdles: [] }).reason, 'disabled');
});

test('priorities and context gates discard rather than queue lower priority work', () => {
  const director = createDirector({ registry });
  const decide = (type, overrides) => director.decide({ type }, { ...context, ...overrides });
  const current = decide('social.poke').plan;
  assert.equal(decide('dsh.success', { current }).reason, 'priority');
  assert.equal(decide('social.message', { current }).reason, 'priority');
  assert.ok(decide('click', { current }).plan);
  assert.equal(decide('click', { gesture: 'rotate' }).reason, 'priority');
  assert.equal(decide('click', { configured: false }).reason, 'not-ready');
  assert.equal(decide('click', { hidden: true }).reason, 'hidden');
  assert.equal(decide('click', { frozen: true }).reason, 'frozen');
  assert.equal(decide('dsh.start', { dnd: true }).reason, 'suppressed');
  assert.equal(decide('social.poke', { reduced: true }).reason, 'suppressed');
  assert.ok(decide('click', { reduced: true, dnd: true }).plan);
  assert.equal(decide('idle', { busy: true, enabledIdles: ['idle-curl', 'idle-sleepy-nod'] }).reason, 'disabled');
});

test('cooldowns start only after commit, and preview does not extend them', () => {
  let now = 0;
  const director = createDirector({ registry, nowMs: () => now });
  const decide = () => director.decide({ type: 'dsh.start' }, context);
  assert.ok(decide().plan);
  director.commit(decide().plan);
  now = 699;
  assert.equal(decide().reason, 'cooldown');
  assert.ok(director.decide({ type: 'dsh.tool' }, context).plan);
  director.commit(director.decide({ type: 'preview', id: 'act-nod' }, context).plan);
  now = 700;
  assert.ok(decide().plan);
});

test('repetition limits do not silence a single enabled action', () => {
  const director = createDirector({ registry, random: () => 0 });
  function choose(type, preferences = context) {
    const { plan } = director.decide({ type }, preferences);
    director.commit(plan);
    return plan.actionId;
  }
  const first = choose('click');
  assert.equal(choose('click'), first);
  assert.notEqual(choose('click'), first);
  assert.notEqual(choose('idle'), choose('idle'));
  for (let count = 0; count < 4; count++) {
    assert.equal(choose('click', { ...context, enabledActions: [first] }), first);
  }
});

test('one busy cycle deduplicates work across conversations and ignores stale snapshots', () => {
  const observe = createWorkCycle();
  assert.equal(observe({ phase: 'starting', busy: true }, true).trigger, null);
  assert.equal(observe({ phase: 'starting', busy: true }).trigger, null);
  assert.equal(observe({ phase: 'idle', busy: false }, true), null);
  assert.equal(observe({ phase: 'tool', busy: true }).trigger, 'dsh.tool');
  assert.deepEqual(observe({ phase: 'completed', busy: true }), { busy: true, trigger: null });
  assert.equal(observe({ phase: 'tool', busy: true }).trigger, null);
  assert.deepEqual(observe({ phase: 'completed', busy: false }), { busy: false, trigger: null });
  assert.equal(observe({ phase: 'starting', busy: true }).trigger, 'dsh.start');
});

function makeFixture() {
  const root = new THREE.Group();
  const eye = new THREE.Bone();
  eye.name = 'Eye';
  root.add(eye);
  const vector = (name, values) => new THREE.VectorKeyframeTrack(name, [0, 0.5], values);
  const position = vector('Eye.position', [0, 0, 0, 0, 1, 0]);
  const body = vector('.position', [0, 0, 0, 1, 0, 0]);
  const source = {
    StandBy: new THREE.AnimationClip('stand', 1, [body]),
    Jump: new THREE.AnimationClip('jump', 0.5, [body, position]),
    Landing: new THREE.AnimationClip('land', 0.5, [body]),
    Blink: new THREE.AnimationClip('blink', 0.5, [position]),
    CloseEye: new THREE.AnimationClip('closed', 0, [new THREE.VectorKeyframeTrack('Eye.position', [0], [0, 2, 0])]),
  };
  return { root, eye, source };
}

test('only committed clicks bias early curiosity toward repeated taps, never preview or stale input', () => {
  let time = 0;
  const director = createDirector({ registry, nowMs: () => time, random: () => .5 });
  const enabledActions = ['act-tail-tap', 'act-question'];
  const choose = pointer => director.decide({ type: 'click', pointer }, { ...context, enabledActions }).plan;
  const preview = director.decide({ type: 'preview', id: 'act-question' }, context).plan;
  const click = director.decide({ type: 'click', id: 'act-duang' }, context).plan;
  director.commit(preview);
  director.commit(click);
  assert.equal(choose().actionId, 'act-question');
  director.commit(click);
  const pointer = { x: .27, y: .46 };
  assert.equal(choose(pointer).actionId, 'act-tail-tap');
  assert.deepEqual(choose(pointer).pointer, pointer);
  assert.equal(choose({ x: NaN, y: 10 }).pointer, undefined);
  time += 3000;
  assert.equal(choose().actionId, 'act-question');
});

test('search feedback replaces acknowledgements, but not local actions or other results', () => {
  const director = createDirector({ registry, nowMs: () => 0 });
  const decide = (type, current, patch) => director.decide({ type }, { ...context, current, ...patch });
  const radar = decide('dsh.search', decide('dsh.tool').plan).plan;
  assert.equal(radar.procedure.tail, 'radar');
  const question = decide('dsh.uncertain', radar).plan;
  assert.equal(question.procedure.tail, 'question');
  assert.equal(decide('dsh.search', question).reason, 'priority');
  assert.equal(decide('dsh.uncertain', decide('click').plan).reason, 'priority');
  assert.equal(decide('dsh.search-error', radar).plan.procedure.tail, 'facepalm');
  assert.equal(decide('dsh.search-error', question).reason, 'priority');
  assert.equal(decide('dsh.search', null, { dnd: true }).reason, 'suppressed');
  assert.equal(decide('dsh.uncertain', radar, { reduced: true }).reason, 'suppressed');
  assert.equal(decide('dsh.uncertain', radar, { enabledActions: ['act-tail-radar'] }).reason, 'disabled');
  director.commit(question);
  assert.equal(decide('dsh.uncertain', null).reason, 'cooldown');
});

test('the knock closes eyes on contact, and interruption cannot leave a scheduled close behind', async () => {
  const { root, eye, source } = makeFixture();
  const player = createMotionPlayer({ THREE, root, generation: 5, ...prepareClips(THREE, root, source) });
  const plan = { generation: 5, ...registry.resolve('act-tail-facepalm', 'preview', capabilities) };
  const previous = player.start(plan, 1);
  player.update(.5);
  assert.equal(eye.position.y, 0);
  player.cancel(1, 'replaced');
  assert.equal((await previous).status, 'cancelled');
  const next = player.start(plan, 2);
  player.update(.5);
  assert.equal(eye.position.y, 0);
  player.update(.16);
  assert.equal(eye.position.y, 2);
  player.update(1);
  assert.equal(eye.position.y, 0);
  player.update(.4);
  assert.equal((await next).status, 'completed');
  player.dispose();
});

test('clip selection and model preparation reject ambiguous names, empty clips and invalid bindings', () => {
  const { root, source } = makeFixture();
  assert.equal(selectClip([source.Jump], 'Jump', 'missing'), null);
  assert.equal(selectClip([source.Jump], 'alias'), source.Jump);
  assert.equal(selectClip([source.Jump, source.Jump], 'jump'), null);
  const invalid = name => new THREE.AnimationClip(name, 1, [new THREE.VectorKeyframeTrack(name, [0], [0, 0, 0])]);
  const prepared = prepareClips(THREE, root, {
    ...source, DefaultEye: new THREE.AnimationClip('empty', 0, []), Missing: invalid('Missing.position'),
    BadProperty: invalid('Eye.rotation'), BadSize: invalid('Eye.quaternion'), Indexed: invalid('Eye.position[x]'),
  });
  assert.deepEqual(Object.keys(prepared.clips), Object.keys(source));
  assert.equal(prepared.repaired, 1);
  assert.equal(prepared.clips.StandBy.tracks.length, 2);
  assert.equal(source.StandBy.tracks.length, 1);
  assert.equal(prepared.clips.CloseEye.duration, 0);
});

function makePlayer() {
  const { root, eye, source } = makeFixture();
  const player = createMotionPlayer({ THREE, root, generation: 5, random: () => 0.9, ...prepareClips(THREE, root, source) });
  return { player, eye };
}

test('restarting the same clip during fade cannot retire its new owner or strand the expression', async () => {
  const { player, eye } = makePlayer();
  const hop = { generation: 5, ...registry.resolve('act-hop', 'preview', player.capabilities()) };
  assert.throws(() => player.start({ ...hop, generation: 4 }, 1), /Stale/);
  player.setExpression('Blink', false);
  player.update(0.08);
  assert.ok(eye.position.y > 0);
  const previous = player.start(hop, 2);
  player.update(0.1);
  assert.ok(player.cancel(2, 'replaced'));
  const latest = player.start(hop, 3);
  assert.equal((await previous).status, 'cancelled');
  assert.equal(player.cancel(2, 'stale'), false);
  for (let frame = 0; frame < 5; frame++) player.update(0.05);
  assert.ok(player.update(0.03).py > 33);
  assert.equal(player.debugInfo().chainRunning, true);
  for (let frame = 0; frame < 24; frame++) player.update(0.05);
  assert.equal(player.debugInfo().playId, undefined);
  assert.equal((await latest).status, 'completed');
  assert.equal(player.debugInfo().standbyWeight, 1);
  assert.equal(eye.position.y, 0);
  player.dispose();
});

test('landing preserves its last eye sample and blends continuously into neutral standby', async () => {
  const { root, eye, source } = makeFixture();
  // End the landing away from rest so a one-frame snap cannot be hidden by a neutral last key.
  source.Landing.tracks.push(source.Jump.tracks[1]);
  const player = createMotionPlayer({ THREE, root, generation: 5, ...prepareClips(THREE, root, source) });
  const finished = player.start({ generation: 5, clips: ['Jump', 'Landing'] }, 1);
  for (let frame = 0; frame < 16; frame++) player.update(1 / 16);
  assert.equal((await finished).status, 'completed');
  assert.equal(eye.position.y, 1, 'the last frame still belongs to Landing');
  assert.equal(player.debugInfo().standbyWeight, 0);
  for (const expectedPosition of [0.75, 0.5, 0.25, 0, 0]) {
    player.update(1 / 16);
    assert.equal(eye.position.y, expectedPosition);
  }
  assert.equal(player.debugInfo().standbyWeight, 1);
  player.dispose();
});

test('blinks crossing clip release leave stable neutral eyes at multiple frame rates', async () => {
  for (const framesPerSecond of [24, 60, 144]) {
    const { player, eye } = makePlayer();
    const frameDuration = 1 / framesPerSecond;
    for (let round = 1; round <= 8; round++) {
      const finished = player.start({ generation: 5, clips: ['Jump'] }, round);
      let neutralFrames = 0;
      for (let frame = 0; frame < framesPerSecond * 1.5; frame++) {
        if (frame === Math.floor(framesPerSecond * 0.4)) player.setExpression('Blink', false);
        player.update(frameDuration);
        const sample = player.debugInfo();
        if (sample.standbyWeight !== 1 || sample.exprRunning || sample.chainRunning) continue;
        assert.equal(eye.position.y, 0, `${framesPerSecond} fps, round ${round}, frame ${frame}`);
        neutralFrames++;
      }
      assert.equal((await finished).status, 'completed');
      assert.equal(player.debugInfo().retiringCount, 0);
      assert.ok(neutralFrames > 1);
    }
    player.dispose();
  }
});

test('an expression temporarily overrides a moving bone without replacing the underlying sample', () => {
  const { player, eye } = makePlayer();
  player.start({ clips: ['Jump'], generation: 5 }, 1);
  player.update(0.2);
  player.setExpression('CloseEye');
  player.update(0.05);
  assert.equal(eye.position.y, 2);
  player.clearExpression();
  assert.ok(Math.abs(eye.position.y - 0.5) < 1e-6);
  player.dispose();
  assert.equal(eye.position.y, 0);
});

test('runtime cancellation is scoped by play ID, gesture, visibility and model generation', async testContext => {
  const { player } = makePlayer();
  const runtime = createMotionRuntime({
    director: createDirector({ registry }), player2d: createCssPlayer({}),
    player3d: { ...player, available: true, dragStart: () => player.dragPulse(true), dragEnd: player.stopWalking },
  });
  testContext.after(() => runtime.dispose());
  runtime.updateContext({ configured: true });
  const preview = () => runtime.dispatch({ type: 'preview', id: 'idle-curl' });
  const previous = preview();
  const latest = preview();
  assert.equal((await previous.finished).reason, 'replaced');
  assert.equal(runtime.snapshot().playId, latest.playId);
  runtime.setGesture('drag');
  assert.equal((await latest.finished).reason, 'drag');
  assert.equal(preview().reason, 'priority');
  runtime.updateContext({ hidden: true });
  runtime.setGesture('rotate');
  assert.equal(runtime.snapshot().gesture, null);
  runtime.updateContext({ hidden: false });
  const closing = preview();
  runtime.invalidate('cake');
  assert.equal((await closing.finished).reason, 'cake');
  runtime.dispose();
  assert.equal(preview().reason, 'unavailable');
});

test('stale CSS animation promises cannot remove a newer preview of the same class', async () => {
  const classes = new Set();
  const stage = { classList: { add: name => classes.add(name), remove: name => classes.delete(name) } };
  const first = Promise.withResolvers();
  const second = Promise.withResolvers();
  let active = first;
  const image = { getAnimations: () => [{ animationName: 'nod', finished: active.promise }] };
  const player = createCssPlayer({ stage, image });
  const plan = { css: registry.get('act-nod').css };
  const previous = player.start(plan, 1);
  player.cancel(1, 'replaced');
  active = second;
  const latest = player.start(plan, 2);
  first.reject(new Error('old CSS animation cancelled'));
  assert.equal((await previous).status, 'cancelled');
  assert.ok(classes.has('act-nod'));
  second.resolve();
  assert.equal((await latest).status, 'completed');
  assert.equal(classes.size, 0);
  assert.throws(() => player.start({ css: registry.get('act-hop').css }, 3), /Missing animation/);
  assert.equal(classes.size, 0);
});

test('action-to-meow mappings validate presets, silence unmapped actions, and avoid consecutive repeats', () => {
  assert.deepEqual(registry.get('act-wiggle').meows, ['preset3']);
  assert.deepEqual(registry.get('act-tail-secret').meows, ['preset2']);
  assert.deepEqual(registry.get('act-tail-tap').meows, ['preset6']);
  assert.deepEqual(registry.get('act-tail-facepalm').meows, ['preset1']);
  assert.deepEqual(registry.get('act-question').meows, ['preset1', 'preset4']);
  assert.deepEqual(registry.get('idle-stretch').meows, ['preset1']);
  assert.deepEqual(registry.get('idle-sleepy-nod').meows, ['preset7']);
  assert.deepEqual(registry.get('idle-curl').meows, ['preset7']);
  assert.equal(registry.get('act-duang').meows, undefined);

  const badLib = structuredClone(motionLibrary);
  badLib.actions.push({ ...registry.get('act-duang'), id: 'act-bad-meow', meows: ['preset9'] });
  const checked = createRegistry(badLib);
  assert.equal(checked.get('act-bad-meow'), undefined);
  assert.ok(checked.issues.includes('Invalid action: act-bad-meow'));

  const selector = createMeowSelector({ registry, random: () => 0 });
  assert.equal(selector.selectSrc({ actionId: 'act-wiggle', source: 'click' }), 'meows/meow3.m4a');
  assert.equal(selector.selectSrc({ actionId: 'idle-curl', source: 'idle' }), 'meows/meow7.m4a');
  assert.equal(selector.selectSrc({ actionId: 'act-duang', source: 'click' }), null);
  assert.equal(selector.selectSrc({ actionId: 'act-wiggle', source: 'click', soundEnabled: false }), null);

  const firstQuestion = selector.selectSrc({ actionId: 'act-question', source: 'click' });
  const secondQuestion = selector.selectSrc({ actionId: 'act-question', source: 'click' });
  assert.equal(firstQuestion, 'meows/meow1.m4a');
  assert.equal(secondQuestion, 'meows/meow4.m4a');
  assert.equal(selector.selectSrc({ actionId: 'act-question', source: 'click' }), 'meows/meow1.m4a');

  assert.equal(selector.selectSrc({ actionId: 'act-duang', source: 'click', meow: 'preset5' }), 'meows/meow5.m4a');
  assert.equal(selector.selectSrc({ actionId: 'idle-sway', source: 'idle', meow: 'preset5' }), null);
  assert.equal(
    selector.selectSrc({ actionId: 'act-duang', source: 'social.poke', meow: 'custom', customMeowFile: 'my meow.m4a' }),
    'meow://my%20meow.m4a',
  );
  assert.equal(
    selector.selectSrc({ actionId: 'act-question', source: 'dsh.uncertain', meow: 'custom', customMeowFile: 'my meow.m4a' }),
    null,
  );
});

test('motion runtime emits onActionStart only when an action actually starts', async testContext => {
  const { player } = makePlayer();
  const started = [];
  const runtime = createMotionRuntime({
    director: createDirector({ registry }),
    player2d: createCssPlayer({}),
    player3d: { ...player, available: true, dragStart: () => {}, dragEnd: () => {} },
    onActionStart: plan => started.push({ actionId: plan.actionId, source: plan.source }),
  });
  testContext.after(() => runtime.dispose());
  assert.equal(runtime.dispatch({ type: 'click', id: 'act-wiggle' }).accepted, false);
  assert.deepEqual(started, []);
  runtime.updateContext({ configured: true, dnd: true });
  assert.equal(runtime.dispatch({ type: 'dsh.uncertain' }).accepted, false);
  assert.deepEqual(started, []);
  assert.equal(runtime.dispatch({ type: 'click', id: 'act-wiggle' }).accepted, true);
  assert.deepEqual(started, [{ actionId: 'act-wiggle', source: 'click' }]);
});
