// Control points in the supplied rig's Root_M space, in thousandths of a model unit.
// First three points are the child joints; the last one is the centre of the soft tip.
const rest = [[-1.28,.51,1.22],[-1.42,.45,1.74],[-1.91,.4,2.19],[-2.32,.44,2.39]];
const ready = [[-1.48,.64,1.32],[-2.04,.87,1.86],[-2.38,1.63,1.91],[-2.22,2.1,1.83]];
const upright = [[-1.55,.76,1.31],[-2.17,1.44,1.7],[-2.37,2.58,1.64],[-2.17,3.04,1.65]];
const curl = [[-1.52,.71,1.31],[-2.2,1.25,1.77],[-2.21,2.32,1.85],[-1.78,2.57,1.96]];
const tap = [[-1.24,.63,1.43],[-.97,.92,2.31],[-.12,1.12,2.68],[.36,.99,2.72]];
const fan = [[-1.18,.66,1.51],[-.61,.85,2.38],[.58,1.02,2.6],[1.04,1.23,2.54]];
const salute = [[-1.49,.9,1.4],[-1.89,1.94,1.84],[-1.4,3.01,1.86],[-.99,3.27,1.73]];
const scratch = [[-1.55,.84,1.41],[-1.97,1.79,1.88],[-1.52,2.62,1.8],[-1.04,2.73,1.61]];
const knock = [[-1.48,.92,1.46],[-1.54,2.01,2.02],[-.74,2.68,1.99],[-.24,2.67,1.91]];
const cover = [[-1.33,.89,1.47],[-1.08,1.63,2.29],[-.08,1.78,2.45],[.38,1.58,2.48]];
const outward = [[-1.61,.75,1.21],[-2.28,1.37,1.58],[-2.61,2.45,1.51],[-2.58,2.95,1.55]];

const sequences = Object.freeze({
  tap: [[0,rest],[.22,upright],[.26,upright],[.38,tap],[.43,tap],[.56,ready],[.68,tap],[.73,tap],[.86,ready],[1,rest]],
  sweep: [[0,rest],[.16,ready],[.31,fan],[.38,fan],[.54,ready],[.55,ready],[.7,fan],[.76,fan],[.9,ready],[1,rest]],
  secret: [[0,rest],[.19,ready],[.31,curl],[.4,upright],[.5,curl],[.6,upright],[.69,curl],[.79,upright],[.9,ready],[1,rest]],
  radar: [[0,rest],[.13,ready],[.27,outward],[.47,salute],[.65,outward],[.78,upright],[.85,upright],[1,rest]],
  scratch: [[0,rest],[.15,ready],[.26,salute],[.33,scratch],[.41,salute],[.49,scratch],[.57,salute],[.65,scratch],[.73,salute],[.87,ready],[1,rest]],
  facepalm: [[0,rest],[.13,ready],[.26,salute],[.32,knock],[.38,knock],[.5,cover],[.77,cover],[.87,tap],[1,rest]],
  question: [[0,rest],[.14,rest],[.29,ready],[.41,curl],[.52,ready],[.7,ready],[.82,curl],[1,rest]],
});

export const isTailMotion = name => Object.hasOwn(sequences, name);

const smoothStep = fraction => fraction * fraction * (3 - 2 * fraction);

// Distribute the extra reach along the shaft; keep the tip round and the
// root planted. These are fractions of the current beat, not frame delays.
const jointLead = [.48, .32, .16, 0];
const arcInfluence = [.08, .38, .8, 1];
const steeringInfluence = [.12, .56, .97, 1];
const tipLength = .48;

export function sampleTail(name, progress, pointer) {
  progress = Math.min(1, Math.max(0, progress));
  const sequence = sequences[name];
  const index = sequence.findIndex(([time], position) => position > 0 && time >= progress);
  const [start, from] = sequence[index - 1];
  const [stop, to] = sequence[index];
  const fraction = (progress - start) / (stop - start);
  const eased = smoothStep(fraction);
  const steering = pointer && (from === tap || to === tap);
  const horizontal = steering ? Math.max(-1, Math.min(.82, (pointer.x - .5) * 3.4)) : 0;
  const vertical = steering ? Math.max(-.26, Math.min(1.15, (.68 - pointer.y) * 4)) : 0;

  // A straight cross-body lerp folds the tip back into the root. Lift the
  // middle of long strokes according to travel, without moving contact poses.
  const startX = from[3][0] + (from === tap ? horizontal : 0);
  const endX = to[3][0] + (to === tap ? horizontal : 0);
  const arcHeight = Math.max(0, Math.abs(endX - startX) - 1) * (to === rest ? .64 : .46);
  const points = from.map((point, joint) => {
    const phase = smoothStep(fraction + jointLead[joint] * fraction * (1 - fraction));
    const position = point.map((value, axis) => value + (to[joint][axis] - value) * phase);
    const strike = (from === tap ? 1 - phase : 0) + (to === tap ? phase : 0);
    position[0] += steeringInfluence[joint] * horizontal * strike;
    position[1] += steeringInfluence[joint] * vertical * strike + arcInfluence[joint] * arcHeight * 4 * phase * (1 - phase);
    return position;
  });
  // Solve back from the contact point. Tail_04 carries the rounded cap, so
  // any difference in reach belongs in the shaft, not in the cap or its FX.
  const wrist = points[2];
  const tip = points[3];
  const distance = Math.hypot(wrist[0] - tip[0], wrist[1] - tip[1], wrist[2] - tip[2]);
  if (distance > 0) {
    for (let axis = 0; axis < 3; axis++) {
      wrist[axis] = tip[axis] + (wrist[axis] - tip[axis]) * tipLength / distance;
    }
  }
  const weight = from === rest ? (to === rest ? 0 : eased) : to === rest ? 1 - eased : 1;
  // Flat artwork has a different resting angle. Give it the extended end of
  // the beat so it can blend from its own rest pose on the same clock.
  const extendedPose = from === rest ? to : to === rest ? from : null;
  const transitionTip = extendedPose ? extendedPose[3].slice() : null;
  return { name, progress, points, weight, transitionTip };
}

// Only the four tail joints are owned here. Restore the underlying mixer sample before
// its next update or before starting a different clip, including on cached models.
export function createTailRig(THREE, root) {
  const bones = [1, 2, 3, 4].map(number => root.getObjectByName(`Tail_0${number}_JNT`));
  if (!bones.every((bone, index) => bone?.isBone && (!index || bone.parent === bones[index - 1]))) return null;
  const joints = bones.map(bone => ({
    bone, originalPosition: bone.position.clone(), originalRotation: bone.quaternion.clone(),
    bindRotation: bone.quaternion.clone(),
    bindAxis: new THREE.Vector3(1, 0, 0).applyQuaternion(bone.quaternion),
  }));
  const direction = new THREE.Vector3();
  const target = new THREE.Vector3();
  const previous = new THREE.Vector3();
  const childOffset = new THREE.Vector3();
  const rotation = new THREE.Quaternion();
  const parentInverse = new THREE.Quaternion();
  const tip = new THREE.Vector3(tipLength * .001, 0, 0);
  let applied = false;

  function restore() {
    if (!applied) return;
    for (const joint of joints) {
      joint.bone.position.copy(joint.originalPosition);
      joint.bone.quaternion.copy(joint.originalRotation);
    }
    applied = false;
  }

  function apply({ points, weight }) {
    if (!weight) return;
    parentInverse.identity();
    previous.copy(bones[0].position);
    let segmentLength = 0;
    for (const [index, joint] of joints.entries()) {
      const { bone, originalPosition, originalRotation, bindRotation, bindAxis } = joint;
      originalPosition.copy(bone.position);
      originalRotation.copy(bone.quaternion);
      // The bind chain runs along local +X. Stretch only the joint spacing, not
      // the mesh thickness or the inherited scale of the following segments.
      if (index) bone.position.lerp(childOffset.set(segmentLength, 0, 0), weight);
      target.fromArray(points[index]).multiplyScalar(.001);
      segmentLength = target.distanceTo(previous);
      // Transport the parent's roll instead of turning each bone independently
      // from the bind pose (the tip can point almost exactly backwards).
      direction.subVectors(target, previous).normalize().applyQuaternion(parentInverse);
      rotation.setFromUnitVectors(bindAxis, direction).multiply(bindRotation);
      bone.quaternion.slerp(rotation, weight);
      parentInverse.premultiply(rotation.invert());
      previous.copy(target);
    }
    applied = true;
  }

  return { apply, restore, projectTip: output => output.copy(tip).applyMatrix4(bones[3].matrixWorld) };
}
