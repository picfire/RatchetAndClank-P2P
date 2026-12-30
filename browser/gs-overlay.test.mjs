import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { GsRenderer } from './gs-renderer.mjs';

// A full-width triangle over a frame buffer of known colour, as the game's effects are drawn.
async function draw({ alpha, blend }) {
  await GsRenderer.loadNative(await readFile(new URL('../build/browser/gs-raster.wasm', import.meta.url)));
  const gs = new GsRenderer();
  gs.write(0x4C, 8n << 16n); // FRAME_1: page 0, 512 pixels wide, 32-bit
  gs.write(0x40, 511n << 16n | 415n << 48n);
  gs.write(0x42, blend);
  gs.beginOverlay();
  gs.write(0x00, BigInt(3 | (blend === null ? 0 : 1 << 6)));
  gs.write(0x01, 200n | 100n << 8n | 40n << 16n | BigInt(alpha) << 24n);
  for (const [x, y] of [[0, 0], [1000, 0], [0, 1000]]) gs.write(0x05, BigInt(x * 16) | BigInt(y * 16) << 16n);
  return [...gs.overlay().subarray(0, 4)];
}
const OVER = 0b01000100n, ADD = 0b01001000n; // (Cs - Cd) As + Cd; (Cs - 0) As + Cd

test('glass keeps how much of the world shows through it', async () => {
  const [r, g, b, a] = await draw({ alpha: 64, blend: OVER });
  assert.deepEqual([r, g, b], [100, 50, 20]);
  assert.ok(Math.abs(a - 128) <= 1);
});

test('added light covers nothing', async () => {
  assert.deepEqual(await draw({ alpha: 64, blend: ADD }), [100, 50, 20, 0]);
});
