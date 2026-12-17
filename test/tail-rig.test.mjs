import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as THREE from '../catcake/desktop/renderer/vendor/three/three.module.min.js';
import { registry } from '../catcake/desktop/renderer/action-registry.js';
import { createMotionPlayer } from '../catcake/desktop/renderer/motion-player.js';
import { createTailRig, sampleTail } from '../catcake/desktop/renderer/motion-tail.js';
import { sampleSpriteArc } from '../catcake/desktop/renderer/motion-sprite.js';

// Read the shipped bind transforms without loading browser-only textures in Node.
function loadTailBones() {
  const bytes = readFileSync(new URL('../catcake/desktop/renderer/models/cake.glb', import.meta.url));
  const { nodes } = JSON.parse(bytes.subarray(20, 20 + bytes.readUInt32LE(12)));
  const root = new THREE.Group();
  const bones = [];
  let parent = root;
  let source = nodes.find(node => node.name === 'Root_M');
  for (const number of [1, 2, 3, 4]) {
    source = source.children.map(index => nodes[index]).find(node => node.name === `Tail_0${number}_JNT`);
    const bone = new THREE.Bone();
    bone.name = source.name;
    if (source.matrix) new THREE.Matrix4().fromArray(source.matrix).decompose(bone.position, bone.quaternion, bone.scale);
    if (source.translation) bone.position.fromArray(source.translation);
    if (source.rotation) bone.quaternion.fromArray(source.rotation);
    if (source.scale) bone.scale.fromArray(source.scale);
    parent.add(bone);
    parent = bone;
    bones.push(bone);
  }
  function snapshot() {
    return bones.map(bone => [...bone.position.toArray(), ...bone.quaternion.toArray(), ...bone.scale.toArray()]);
  }
  return { root, bones, snapshot };
}

const gestures = ['act-tail-tap', 'act-tail-sweep', 'act-tail-secret', 'act-tail-radar',
  'act-tail-scratch', 'act-tail-facepalm', 'act-question'];

const strokes = [
  { name: 'tap' }, { name: 'sweep' }, { name: 'secret' }, { name: 'radar' },
  { name: 'scratch' }, { name: 'facepalm' }, { name: 'question' },
  ...[0, 1].flatMap(horizontal => [0, 1].map(vertical => ({
    name: 'tap', pointer: { x: horizontal, y: vertical },
  }))),
];

test('the shaft extends without folding up mid-stroke or shifting the rounded contact point', () => {
  const { root, bones } = loadTailBones();
  const rig = createTailRig(THREE, root);
  const anchor = bones[0].position.clone();
  const tip = new THREE.Vector3();
  const target = new THREE.Vector3();
  const lastJoint = new THREE.Vector3();
  function measureLength() {
    root.updateMatrixWorld();
    rig.projectTip(tip);
    const capLength = tip.distanceTo(bones[3].getWorldPosition(lastJoint));
    return bones.slice(1).reduce((length, bone) => length + bone.position.length(), capLength);
  }
  const restingLength = measureLength();
  for (const { name, pointer } of strokes) {
    let maximumLength = restingLength;
    let previousLength = restingLength;
    for (let index = 0; index <= 500; index++) {
      const frame = sampleTail(name, index / 500, pointer);
      rig.apply(frame);
      const length = measureLength();
      assert.ok(anchor.equals(bones[0].position), `${name}: moving root`);
      assert.ok(Math.abs(length - previousLength) < restingLength * .03, `${name}: length jumped at ${index}`);
      if (frame.weight === 1) {
        assert.ok(length > restingLength * 1.1, `${name}: collapsed at ${index}`);
        target.fromArray(frame.points[3]).multiplyScalar(.001);
        assert.ok(tip.distanceTo(target) < 1e-8, `${name}: missed contact at ${index}`);
      }
      previousLength = length;
      maximumLength = Math.max(maximumLength, length);
      rig.restore();
    }
    assert.ok(maximumLength > restingLength * 1.4, `${name}: insufficient extension`);
  }
});

test('both sprite layouts retain their resting length through crossings and settle without snapping', () => {
  for (const illustrated of [false, true]) {
    const rest = sampleSpriteArc(sampleTail('tap', 0), illustrated);
    for (const { name, pointer } of strokes) {
      let previous = rest;
      for (let index = 1; index <= 500; index++) {
        const current = sampleSpriteArc(sampleTail(name, index / 500, pointer), illustrated);
        const travel = Math.hypot(current.tip.x - previous.tip.x, current.tip.y - previous.tip.y);
        assert.ok(current.length >= rest.length - 1e-6, `${name}: short tail at ${index}`);
        assert.ok(current.tip.x >= 50, `${name}: no space for the rounded tip at ${index}`);
        assert.ok(travel < 15, `${name}: abrupt tip motion at ${index}`);
        previous = current;
      }
      assert.deepEqual(previous, rest);
    }
    for (const progress of [.33, .49, .65]) {
      const contact = sampleSpriteArc(sampleTail('scratch', progress), illustrated);
      assert.ok(Math.hypot(contact.tip.x - 195, contact.tip.y - 130) < 10);
      assert.ok(contact.halfAngle > .35, 'scratch follows a curved path');
    }
  }
});

test('the real four-joint chain moves independently and returns to bind pose across frame rates', async () => {
  const { root, bones, snapshot } = loadTailBones();
  const bindPose = snapshot();
  const player = createMotionPlayer({ THREE, root, generation: 1, clips: {}, defaultEyePose: new Map() });
  const capabilities = player.capabilities();
  let playId = 0;
  root.updateMatrixWorld();
  const restingTip = player.getTailTip(new THREE.Vector3());
  for (const frameRate of [24, 60, 144]) {
    for (const actionId of gestures) {
      const recipe = registry.resolve(actionId, 'preview', capabilities);
      const fallback = registry.resolve(actionId, 'preview', { ...capabilities, backend: '2d' });
      assert.equal(fallback.tail, recipe.procedure.tail);
      const finished = player.start({ ...recipe, generation: 1 }, ++playId);
      let distance = 0;
      let maxHeight = 0;
      const previous = bones.map(bone => bone.quaternion.clone());
      const frameCount = Math.ceil(frameRate * recipe.procedure.durationMs / 1000);
      for (let frame = 0; frame <= frameCount; frame++) {
        player.update(1 / frameRate);
        root.updateMatrixWorld();
        const tip = player.getTailTip(new THREE.Vector3());
        distance = Math.max(distance, tip.distanceTo(restingTip));
        maxHeight = Math.max(maxHeight, tip.y);
        for (const [index, bone] of bones.entries()) {
          const change = previous[index].angleTo(bone.quaternion);
          assert.ok(change < 2.1, `${actionId} ${frameRate}fps frame ${frame}: ${bone.name} flipped by ${change}rad`);
          previous[index].copy(bone.quaternion);
        }
      }
      assert.equal((await finished).status, 'completed');
      assert.ok(distance > .0014, actionId);
      if (['scratch', 'facepalm'].includes(fallback.tail)) assert.ok(maxHeight > .0028, actionId);
      assert.deepEqual(snapshot(), bindPose, `${actionId} left a residual pose`);
    }
  }
  player.dispose();
});

test('cancelling and replaying a tail gesture restores the exact underlying mixer sample', async () => {
  const { root, bones, snapshot } = loadTailBones();
  const underlying = snapshot();
  const player = createMotionPlayer({ THREE, root, generation: 1, clips: {}, defaultEyePose: new Map() });
  const recipe = registry.resolve('act-tail-sweep', 'preview', player.capabilities());
  for (let playId = 1; playId <= 10; playId++) {
    bones[1].position.y = playId * .000001;
    const before = snapshot();
    const finished = player.start({ ...recipe, generation: 1 }, playId);
    player.update(.48);
    assert.notDeepEqual(snapshot(), before);
    assert.equal(player.cancel(playId - 1), false);
    assert.equal(player.cancel(playId, 'replaced'), true);
    assert.equal((await finished).status, 'cancelled');
    assert.deepEqual(snapshot(), before);
  }
  assert.notDeepEqual(snapshot(), underlying);
  player.dispose();
});

test('steering changes both taps without displacing anticipation or mutating the preview', () => {
  const left = { x: .25, y: .35 };
  const right = { x: .75, y: .7 };
  for (const progress of [.38, .7]) {
    const preview = sampleTail('tap', progress);
    const upperLeft = sampleTail('tap', progress, left).points.at(-1);
    const lowerRight = sampleTail('tap', progress, right).points.at(-1);
    assert.ok(upperLeft[0] < lowerRight[0] && upperLeft[1] > lowerRight[1]);
    assert.deepEqual(sampleTail('tap', progress), preview);
  }
  assert.deepEqual(sampleTail('tap', .22, left), sampleTail('tap', .22, right));
});
