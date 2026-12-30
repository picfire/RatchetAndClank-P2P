import assert from 'node:assert/strict';
import { openAsBlob } from 'node:fs';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { IsoReader } from './iso-reader.mjs';
import { initializePlanetCollision, loadPlanetCore, VELDIN_ARCHIVE } from './level-loader.mjs';
import { readMobyGeometry } from './moby-geometry.mjs';

async function native(name = 'collision') {
  const module = await WebAssembly.compile(await readFile(new URL(`../build/browser/${name}.wasm`, import.meta.url)));
  assert.equal(WebAssembly.Module.imports(module).length, 0);
  const api = (await WebAssembly.instantiate(module, {})).exports;
  api._initialize();
  return api;
}

function close(actual, expected) { assert.ok(Math.abs(actual - expected) < 0.00002, `${actual} != ${expected}`); }

function stage(api, bytes) {
  api.runtime_collision_reset();
  new Uint8Array(api.memory.buffer, api.runtime_collision_stage_address(), bytes.length).set(bytes);
  return api.runtime_collision_load(bytes.length);
}

function fixture(wall = false) {
  const bytes = new Uint8Array(128), view = new DataView(bytes.buffer);
  view.setUint32(0, 64, true);
  view.setUint16(66, 1, true);
  view.setUint16(68, 2, true);
  view.setUint16(74, 1, true);
  view.setUint32(76, 16, true);
  view.setUint16(82, 1, true);
  view.setUint32(84, (32 << 8) | 2, true);
  view.setUint16(96, 1, true);
  bytes[98] = 4;
  bytes[99] = 1;
  const positions = wall
    ? [[0, -16, -64], [0, 16, -64], [0, 16, 64], [0, -16, 64]]
    : [[-16, -16, 0], [16, -16, 0], [16, 16, 0], [-16, 16, 0]];
  positions.forEach((point, index) => view.setUint32(100 + index * 4,
    (point[0] & 1023) | ((point[1] & 1023) << 10) | ((point[2] & 4095) << 20), true));
  bytes.set([3, 2, 1, 7, 0], 116);
  return bytes;
}

test('native capsules and spheres resolve floors, walls, edges, and separation', async () => {
  const api = await native();
  assert.equal(stage(api, fixture()), 1);
  for (const [posX, posY] of [[1.25, 1.25], [2.75, 2.75], [1.25, 2.75], [2.75, 1.25]]) {
    assert.equal(api.runtime_collision_capsule(posX, posY, 2.25, 1, 0.5), 1);
    close(api.runtime_collision_hit_position(2), 2.50001);
    close(api.runtime_collision_hit_normal(2), 1);
    assert.equal(api.runtime_collision_hit_material(), 7);
  }
  assert.equal(api.runtime_collision_capsule(2, 2, 2.6, 1, 0.5), 0);
  assert.equal(api.runtime_collision_hit_material(), -1);
  assert.equal(api.runtime_collision_capsule(2, 2, 1.75, 0, 0.5), 1);
  close(api.runtime_collision_hit_position(2), 1.49999);
  assert.equal(api.runtime_collision_capsule(3.2, 3.2, 2.2, 0, 0.5), 1);
  close(Math.hypot(...[0, 1, 2].map(axis => api.runtime_collision_hit_normal(axis))), 1);
  assert.equal(api.runtime_collision_capsule(4, 4, 2.2, 1, 0.5), 0);
  assert.equal(api.runtime_collision_capsule(2, 2, 2, 1, NaN), -2);
  assert.equal(api.runtime_collision_segment(2, 2, 10, 2, 2, -10), 1);
  close(api.runtime_collision_hit_point(2), 2);
  assert.equal(stage(api, fixture(true)), 1);
  assert.equal(api.runtime_collision_capsule(2.25, 2, 1.5, 1, 0.5), 1);
  close(api.runtime_collision_hit_position(0), 2.50001);
  close(api.runtime_collision_hit_normal(0), 1);
});

test('real Veldin assets drive native collision and the hero model', { skip: !process.env.RNC_ISO_PATH }, async () => {
  const reader = new IsoReader(await openAsBlob(process.env.RNC_ISO_PATH));
  await reader.open();
  const planet = await loadPlanetCore(reader, await native('planet-wad'), VELDIN_ARCHIVE);
  const api = await native();
  assert.equal(initializePlanetCollision(planet, api).cells, 5783);
  assert.equal(api.runtime_collision_segment(100, 180, 90, 100, 180, 0), 1);
  assert.equal(api.runtime_collision_guards_valid(), 1);
  const geometry = readMobyGeometry(planet), joints = new Set();
  assert.equal(geometry.triangles, 6856);
  for (const batch of geometry.batches) {
    assert.equal(batch.joints.length, batch.positions.length / 3 * 4);
    assert.equal(batch.weights.length, batch.joints.length);
    for (let vertex = 0; vertex < batch.weights.length; vertex += 4) {
      assert.ok(Math.abs(batch.weights.subarray(vertex, vertex + 4).reduce((sum, weight) => sum + weight, 0) - 1) < 0.000001);
      for (let influence = 0; influence < 4; influence++) {
        assert.ok(batch.joints[vertex + influence] < 111);
        if (batch.weights[vertex + influence] > 0) joints.add(batch.joints[vertex + influence]);
      }
    }
  }
  assert.equal(joints.size, 107);
});
