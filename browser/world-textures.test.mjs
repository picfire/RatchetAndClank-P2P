import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { test } from 'node:test';

// three.js is installed beside the built page (make browser), not in the repository.
registerHooks({ resolve: (name, context, next) => next(name === 'three' ? new URL('../build/browser/node_modules/three/build/three.module.js', import.meta.url).href : name, context) });
const { clampedAxes, spreadEdgeColour } = await import('./world-renderer.mjs');

test('a cut-out texel takes the colour of the solid texel beside it and stays cut out', () => {
  const rgba = new Uint8Array([200, 100, 50, 255, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
  const out = spreadEdgeColour({ rgba, width: 4, height: 1 });
  assert.deepEqual([...out.subarray(4, 8)], [200, 100, 50, 0]);
  assert.deepEqual([...out.subarray(0, 4)], [200, 100, 50, 255]);
});

test('only the axis that stays on the texture is clamped', () => {
  assert.deepEqual(clampedAxes([0, 0, 1, 3]), [true, false]);
});
