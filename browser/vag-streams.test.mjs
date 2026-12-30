import assert from 'node:assert/strict';
import { test } from 'node:test';
import { VagStreams } from './vag-streams.mjs';

const PAUSED = 1, LOOP = 4, MUSIC = 1;
const RATE = 44100, bytesFor = (seconds) => Math.ceil(seconds * RATE / 28) * 16;
const request = (location, { flags = 0x20, queue = 0, volume = 0x400, group = MUSIC } = {}) => [location, 0, volume << 16, 0, group, queue, flags];

function setup() {
  let now = 0;
  const heard = [];
  const output = { start: (handle, segment, options, onStarted) => { heard.push(['start', handle, segment.location, options.paused]); onStarted(0); } };
  for (const name of ['queue', 'setPaused', 'setGain', 'stop']) output[name] = (handle, value) => heard.push([name, handle, value?.location ?? value]);
  const streams = new VagStreams({ clock: () => now, output });
  return { streams, heard, wait: (seconds) => { now += seconds; }, alive: (h) => streams.command(0x19, [h]) === h };
}

test('a track queued behind another starts when it ends, on the same handle', () => {
  const { streams, heard, wait, alive } = setup();
  const intro = streams.play(request(100), bytesFor(8), RATE);
  assert.equal(streams.play(request(200, { queue: intro, flags: 0x20 | LOOP }), bytesFor(120), RATE), 1);
  assert.deepEqual(heard.map(([what]) => what), ['start', 'queue'], 'only one stream starts');
  wait(9);
  assert.ok(alive(intro));
  assert.equal(streams.streams.get(intro).segments[0].location, 200);
  wait(1000);
  assert.ok(alive(intro), 'the body loops');
  assert.equal(streams.command(0x32, [intro]), 0, 'a looping stream has no time left to report');
});

test('a paused stream holds its position, and one started paused waits', () => {
  const { streams, wait, alive } = setup();
  const handle = streams.play(request(100, { flags: 0x20 | PAUSED }), bytesFor(5), RATE);
  wait(60);
  assert.ok(alive(handle));
  streams.command(0x2E, [handle]);
  wait(2);
  streams.command(0x2D, [handle]);
  wait(60);
  assert.ok(Math.abs(streams.command(0x32, [handle]) - 3 * 1024) < 4);
  streams.command(0x17, [1 << MUSIC]);
  wait(3.1);
  assert.equal(streams.command(0x19, [handle]), 0);
});

test('a fade answers the handle, so the game keeps track of the stream', () => {
  const { streams, heard } = setup();
  const handle = streams.play(request(100), bytesFor(5), RATE);
  assert.equal(streams.command(0x21, [handle, 5, 0x200, 0]), handle);
  const [, , gain] = heard.at(-1);
  assert.ok(gain > 0.24 && gain < 0.26, `half volume is a quarter of the level (${gain})`);
  assert.equal(streams.command(0x21, [handle + 1, 5, 0x200, 0]), 0);
});
