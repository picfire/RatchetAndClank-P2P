import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readMobyAnimationRig } from './moby-animation.mjs';

// One class with two joints: the second rests at z = 1024 but was built at x = 2048 (the wrench's
// case: built extended and lying down, resting collapsed and upright).
function planetWith(inverseBind) {
  const header = new Uint8Array(64), h = new DataView(header.buffer), core = new Uint8Array(0x400), c = new DataView(core.buffer);
  h.setUint32(24, 1, true); h.setUint32(28, 32, true); h.setUint32(32, 16, true); h.setUint32(36, 71, true);
  const base = 16, matrices = 0x100, rests = 0x200;
  c.setUint32(base, 0x80, true); core[base + 8] = 2;
  c.setUint32(base + 0x14, matrices, true); c.setUint32(base + 0x18, rests, true); c.setFloat32(base + 0x24, 1, true);
  [[1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0], inverseBind].forEach((matrix, joint) =>
    matrix.forEach((value, i) => c.setFloat32(base + matrices + joint * 64 + i * 4, value, true)));
  c.setFloat32(base + rests + 16 + 8, 1024, true);
  return { header, core };
}
const place = (m, [x, y, z]) => [0, 1, 2].map((i) => m[i] * x + m[4 + i] * y + m[8 + i] * z + m[12 + i]);

test('vertices reach their joint through the stored bind matrix, not the rest position', () => {
  const rig = readMobyAnimationRig(planetWith([0, 0, 1, 7, 0, 1, 0, 7, -1, 0, 0, 7, 0, 0, -2048, 1e29]), 71);
  assert.deepEqual([...rig.bindPositions.subarray(3)], [0, 0, 1]);
  assert.deepEqual(place(rig.inverseBinds.subarray(16), [2, 0, 0]).map((v) => v + 0), [0, 0, 0]);
  assert.deepEqual(place(rig.inverseBinds.subarray(16), [3, 0, 0]).map((v) => v + 0), [0, 0, 1]);
});

test('a joint built at zero size puts its vertices on the joint', () => {
  const rig = readMobyAnimationRig(planetWith([1e12, 0, 0, 0, 0, 1e12, 0, 0, 0, 0, 1e12, 0, 0, 0, 0, 1]), 71);
  assert.deepEqual(place(rig.inverseBinds.subarray(16), [5, 6, 7]), [0, 0, 0]);
});
