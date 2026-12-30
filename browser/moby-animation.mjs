import { readMobyClass } from './moby-geometry.mjs';

const MAX_INVERSE_BIND = 1e4;

// The skeleton of any moby class: joint parents and rest translations (class header + 24), and the
// inverse bind matrices (class header + 20, 64 bytes per joint), as column-major arrays. A vertex is
// stored in the pose the model was built in, which the rest translations do not describe: the
// wrench was built extended and lying along x, and rests collapsed and upright. The fourth word of
// each row holds other joint data. A joint built at zero size has no inverse (its stored values reach
// 1e12); its vertices are put on the joint.
function readRig(model, what) {
  const { base, view, range, jointCount } = model;
  const translations = range(base + view.getUint32(base + 24, true), jointCount * 16);
  const matrices = range(model.skeleton, jointCount * 64);
  const unit = model.scale / 1024;
  const parents = [], bindPositions = new Float32Array(jointCount * 3), inverseBinds = new Float32Array(jointCount * 16);
  for (let joint = 0; joint < jointCount; joint++) {
    const matrix = inverseBinds.subarray(joint * 16, joint * 16 + 16);
    for (let row = 0; row < 4; row++) {
      for (let axis = 0; axis < 3; axis++) {
        matrix[row * 4 + axis] = view.getFloat32(matrices + joint * 64 + row * 16 + axis * 4, true) * (row === 3 ? unit : 1);
      }
    }
    if (!matrix.every((value) => Math.abs(value) < MAX_INVERSE_BIND)) matrix.fill(0);
    matrix[15] = 1;
  }
  for (let joint = 0; joint < jointCount; joint++) {
    const record = translations + joint * 16;
    const parent = view.getUint16(record + 12, true) / 64;
    if (!Number.isInteger(parent) || joint > 0 && parent >= joint) throw new Error(`Invalid ${what} joint parent.`);
    parents.push(joint === 0 ? -1 : parent);
    for (let axis = 0; axis < 3; axis++) {
      const position = view.getFloat32(record + axis * 4, true) * unit;
      if (!Number.isFinite(position) || Math.abs(position) > 10) throw new Error(`Invalid ${what} bind translation.`);
      bindPositions[joint * 3 + axis] = position;
    }
  }
  return { parents, bindPositions, inverseBinds };
}

// A moby class's skeleton, or null when it has none. The game's own pose code moves it
// (moby-joint-matrices.c).
export function readMobyAnimationRig(planet, classId) {
  const model = readMobyClass(planet, classId);
  if (!model.jointCount) return null;
  const { parents, bindPositions, inverseBinds } = readRig(model, `class ${classId}`);
  return { jointCount: model.jointCount, parents, bindPositions, inverseBinds };
}
