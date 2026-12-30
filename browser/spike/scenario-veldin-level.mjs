// Scenario for run-closure.mjs: Veldin's original level start-up, as four calls in the order the
// game makes them:
//   initialize_level_runtime()             boot: resident archive, resident classes, moby pool
//   init_stash(); init_level_runtime_state()   first steps of run_level_main_loop
//   load_level_assets_and_gameplay(1, 0)   level archive, classes, textures, then gameplay
// Needs RNC_ISO_PATH, --elf and --level 0. Link with all four roots (see ROOTS).
//
// Real: the boot ELF image, the disc table and level header (copied from the disc the way the
// original readers leave them), the three level archives, and every loader line that runs.
// The archives are placed where src/game/service_level_archive_load.c places them: stacked down
// from 0x1FF8000, each rounded up to 4 KiB (gameplay archive, then the ship-variant level archive,
// then the shared level file), with the same three pointers set.
// Staged by hand, standing in for startup code not run here: the work-buffer pointers in
// D_L00_00173E00. Those buffers live above the 32 MiB RAM image, so they are NOT the console's
// addresses.
import { closeSync, openAsBlob, openSync, readFileSync, readSync, writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { IsoReader, SECTOR_BYTES } from '../iso-reader.mjs';
import { initializeDiscTable } from '../disc-loader.mjs';
import { parseVif, readChain, summarize } from './display-list.mjs';

const DISC_TABLE = 0x00137B80;
const LEVEL_HEADER = 0x0013A4E0; // disc_table + 0x2960: the 0x2434 bytes read_file_entry_with_retry copies
const LEVEL_HEADER_BYTES = 0x2434;
const LEVEL_ROOT = 0x0015EE4C; // [0] shared level file, [1] gameplay archive, [2] level archive (D_0015EE54)
const ARCHIVE_TOP = 0x01FF8000; // D_1FF8000
const SHARED_ARCHIVE = 0x2968; // disc_table offsets of {sector, size} pairs
const GAMEPLAY_ARCHIVE = 0x2970;
const LEVEL_ARCHIVES = 0x12C8;
const LEVEL_LOAD = 0x00173E00; // D_L00_00173E00 buffer descriptor
export const BUFFERS = Object.freeze({
  header: 0x02100000, // +0x04: core header, later the decoded gameplay header
  scratch0: 0x07000000, // +0x00
  scratchC: 0x07400000, // +0x0C
  scratch10: 0x07800000, // +0x10
  assets: 0x04000000, // +0x14: decompressed level assets
  gameplay: 0x06000000, // +0x18: gameplay arena (moby table and what follows)
  scratch1C: 0x07C00000, // +0x1C
});
// Up to 0x12002000: the EE hardware registers (0x10000000-0x1000FFFF: timers, DMA, VIF, GIF, IPU)
// and the GS privileged registers (0x12000000-0x12001FFF) are plain memory here, so a register
// address held in a literal or in game data (sceDmaGetChan's channel table) reaches the same
// bytes. Writes are kept and reads return the last write; nothing models the hardware.
const MEMORY_BYTES = 0x12002000;
const MAIN_HEAP = 0x001940C0; // D_001940C0: +0x14 is the buffer initialize_level_runtime unpacks into
const RESIDENT_BUFFER = 0x08000000;
export const ROOTS = ['FUN_00230f60', 'FUN_00232d00', 'FUN_L00_0023d028', 'FUN_L00_00244110', 'FUN_L00_00245c28', 'FUN_0012da28'];
// --frames N: after the level program loads, run the original run_level_main_loop (ROOTS[4]),
// which itself calls init_stash, init_level_runtime_state and the load, for N frames.
// --boot: run the game from main (run_game_main_loop, 0x12d9d8, what crt0 calls) for --frames
// frames: startlevel's boot screens, the intro movie and the title and main menu
// (transition_do_transition), with nothing staged by hand but the disc and the ELF image.
const BOOT = process.argv.includes('--boot');
const BOOT_ROOT = 'FUN_0012d9d8';
const framesIndex = process.argv.indexOf('--frames');
const FRAMES = framesIndex > 0 ? Number(process.argv[framesIndex + 1]) : 0;
const archives = {};

const stats = { decompress: [], sectorReads: 0, sectorsRead: 0 };
let decoder = null;
let disc = null;

const load = (name) => readFile(new URL(`../../build/browser/${name}.wasm`, import.meta.url))
  .then((bytes) => WebAssembly.instantiate(bytes, {}))
  .then(({ instance }) => { instance.exports._initialize?.(); return instance.exports; });

export function services(context) {
  // fast_decompress(source, destination): the console routine is assembly-only. Decode the WAD
  // at `source` with the existing native decoder (browser/wad.c) and return the decoded size.
  const decompress = (source, destination) => {
      const bytes = context.bytes();
      if (bytes[source] !== 0x57 || bytes[source + 1] !== 0x41 || bytes[source + 2] !== 0x44) {
        throw new Error(`fast_decompress: no WAD stream at 0x${source.toString(16)}`);
      }
      const length = context.view().getUint32(source + 3, true);
      if (length <= 0 || length > decoder.wad_input_capacity()) throw new Error(`fast_decompress: bad WAD size ${length}`);
      decoder.wad_reset();
      new Uint8Array(decoder.memory.buffer, decoder.wad_input_address(), length).set(bytes.subarray(source, source + length));
      const size = decoder.wad_decode(length, decoder.wad_output_capacity());
      if (size <= 0 || decoder.wad_ready() !== 1 || decoder.wad_guards_valid() !== 1) {
        throw new Error(`fast_decompress: decode failed (${size})`);
      }
      context.bytes().set(new Uint8Array(decoder.memory.buffer, decoder.wad_output_address(), size), destination);
      decoder.wad_reset();
      stats.decompress.push({ source, destination, length, size });
      stageCollision(destination);
      return size;
  };
  // The decoded level assets hold the static collision mesh. Copy it into the collision module's
  // own checked storage (browser/collision.c) as soon as the assets are decoded, so the original
  // code's first ground probe (initialize_hero) has a world to query. The range is the one the
  // game page uses: asset header word 0x14 up to the texture payload at word 0x60.
  const stageCollision = (destination) => {
    const view = context.view();
    // Boot code uses the same descriptor for the resident archive before the level program loads.
    if (!stats.levelProgram || destination !== view.getUint32(LEVEL_LOAD + 0x14, true)) return; // not the level assets
    const header = view.getUint32(LEVEL_LOAD + 0x04, true);
    const start = view.getUint32(header + 0x14, true);
    const end = view.getUint32(header + 0x60, true);
    const { runtime_collision_reset: reset, runtime_collision_stage_address: stage,
      runtime_collision_capacity: capacity, runtime_collision_load: loadMesh } = context.exports;
    if (!loadMesh) throw new Error('the collision module is not linked');
    if (!(start > 0 && end > start && end - start <= capacity())) throw new Error(`collision range ${start}-${end} is not usable`);
    reset();
    context.bytes().copyWithin(stage(), destination + start, destination + end);
    const result = loadMesh(end - start);
    if (result < 0) throw new Error(`collision mesh rejected (${result})`);
    stats.collision = { bytes: end - start, cells: context.exports.runtime_collision_cells(), faces: context.exports.runtime_collision_faces() };
  };
  return {
    FUN_L00_0024d8d0: decompress, // the level program's copy
    FUN_0020b618: decompress, // decompress_wad, the boot program's copy
    // The disc: sceCdRead in services.c lands here. Returns 1, the SDK's "command accepted".
    host_disc_read(sector, count, destination) {
      if (sector < 0 || count <= 0 || destination + count * SECTOR_BYTES > context.memory.buffer.byteLength) {
        throw new Error(`disc read of ${count} sectors at ${sector} into 0x${destination.toString(16)} is out of range`);
      }
      const got = readSync(disc, context.bytes(), destination, count * SECTOR_BYTES, sector * SECTOR_BYTES);
      if (got !== count * SECTOR_BYTES) throw new Error('short disc read');
      stats.sectorReads += 1;
      stats.sectorsRead += count;
      return 1;
    },
  };
}

// Output-only work with no consumer in this build yet. Reported as NOT DONE on every run.
export { deferredFunctions as deferred } from '../deferred-functions.mjs';

export async function setup(context) {
  const isoPath = process.env.RNC_ISO_PATH;
  if (!isoPath) throw new Error('Set RNC_ISO_PATH to the local USA disc image.');
  const pages = (MEMORY_BYTES - context.memory.buffer.byteLength) / 65536;
  if (pages > 0) context.memory.grow(Math.ceil(pages));
  disc = openSync(isoPath, 'r');
  const runtime = await load('runtime');
  decoder = await load('planet-wad');
  runtime.runtime_init();
  if (BOOT) {
    console.log('boot: running main (run_game_main_loop) from the ELF image; nothing staged');
    // The sky's two scratchpad buffers, held in data (D_00160408 in the boot program; see the level
    // program's copy below): console scratchpad addresses; the scratchpad is at 0xF0000 here.
    const bootView = context.view();
    for (const at of [0x160408, 0x16040C]) {
      const value = bootView.getUint32(at, true);
      if ((value & 0xFFFFC000) === 0x70000000) bootView.setUint32(at, 0xF0000 + (value & 0x3FFF), true);
    }
    return { sequence: [{ symbol: BOOT_ROOT, args: [], frames: FRAMES || 60 }] };
  }
  const reader = new IsoReader(await openAsBlob(isoPath));
  await reader.open();
  await initializeDiscTable(runtime, reader);

  // The disc table exactly as the original loader left it in the runtime module.
  const table = new Uint8Array(runtime.memory.buffer, runtime.runtime_disc_table_address(), runtime.runtime_disc_table_size());
  context.bytes().set(table, DISC_TABLE);
  // The level header: what read_file_entry_with_retry(0) copies from the level's extent.
  const headerSector = runtime.runtime_disc_level_header_sector(0);
  readSync(disc, context.bytes(), LEVEL_HEADER, LEVEL_HEADER_BYTES, headerSector * SECTOR_BYTES);
  // service_level_archive_load's layout, for ship variant 0 (level_archives[0 + 1]).
  const view = context.view();
  const extent = (offset) => ({ sector: view.getInt32(DISC_TABLE + offset, true), sectors: view.getInt32(DISC_TABLE + offset + 4, true) });
  const align = (sectors) => ((sectors << 11) + 0xFFF) & 0xFFFFF000;
  let cursor = ARCHIVE_TOP;
  for (const [name, offset] of [['gameplay', GAMEPLAY_ARCHIVE], ['level', LEVEL_ARCHIVES + 8], ['shared', SHARED_ARCHIVE]]) {
    const { sector, sectors } = extent(offset);
    if (sector <= 0 || sectors <= 0 || sectors > 16384) throw new Error(`disc table has no ${name} archive`);
    cursor -= align(sectors);
    if (readSync(disc, context.bytes(), cursor, sectors * SECTOR_BYTES, sector * SECTOR_BYTES) !== sectors * SECTOR_BYTES) {
      throw new Error(`short read of the ${name} archive`);
    }
    archives[name] = { address: cursor, sector, sectors };
  }
  view.setUint32(LEVEL_ROOT, archives.shared.address, true);
  view.setUint32(LEVEL_ROOT + 4, archives.gameplay.address, true);
  view.setUint32(LEVEL_ROOT + 8, archives.level.address, true);
  view.setUint32(LEVEL_LOAD + 0x00, BUFFERS.scratch0, true);
  view.setUint32(LEVEL_LOAD + 0x04, BUFFERS.header, true);
  view.setUint32(LEVEL_LOAD + 0x0C, BUFFERS.scratchC, true);
  view.setUint32(LEVEL_LOAD + 0x10, BUFFERS.scratch10, true);
  view.setUint32(LEVEL_LOAD + 0x14, BUFFERS.assets, true);
  view.setUint32(LEVEL_LOAD + 0x18, BUFFERS.gameplay, true);
  view.setUint32(LEVEL_LOAD + 0x1C, BUFFERS.scratch1C, true);
  view.setUint32(MAIN_HEAP + 0x14, RESIDENT_BUFFER, true); // set by boot code not run here
  for (const [name, { address, sector, sectors }] of Object.entries(archives)) {
    console.log(`  ${name} archive: ${sectors} sectors from ${sector} at 0x${address.toString(16)}`);
  }
  console.log(`staged Veldin: disc table ${table.length} bytes, level header from sector ${headerSector}`);
  return { sequence: [
    // Boot's sound start-up (init_once): the 989snd command buffers and the two SIF binds.
    ...(FRAMES ? [{ symbol: ROOTS[5], args: [] }] : []),
    { symbol: ROOTS[0], args: [] },
    // The console now loads the level program over 0x15EF00 and up, replacing the boot program's
    // game code and data there (class tables included). Without this, the three resident classes
    // registered by call 1 stay in the level's class table, pointing at overwritten memory.
    { host: (run) => {
      run.loadLevelProgram();
      stats.levelProgram = true;
      // The loaded handler tables hold console code addresses; put the compiled C tables there.
      if (!run.exports.spike_install_level_tables) throw new Error('level handler tables are not linked');
      run.exports.spike_install_level_tables();
      // The sky's two scratchpad buffers (D_00160408, the level copy at 0x1604C8 by gp pairing) are
      // console scratchpad addresses held in data; the scratchpad is at 0xF0000 here.
      const view = run.view();
      for (const at of [0x1604C8, 0x1604CC]) {
        const value = view.getUint32(at, true);
        if ((value & 0xFFFFC000) === 0x70000000) view.setUint32(at, 0xF0000 + (value & 0x3FFF), true);
      }
    }, label: 'level program data reloaded (the console loads the level program here)' },
    ...(FRAMES ? [{ symbol: ROOTS[4], args: [], frames: FRAMES }] : [
      { symbol: ROOTS[1], args: [] },
      { symbol: ROOTS[2], args: [] },
      { symbol: ROOTS[3], args: [1, 0] }, // full load, nothing kept from a previous level
    ]),
  ] };
}

// --boot with --handover level: the boot program has loaded the level program (parse_bin) and the
// runner moved RAM into the level module. What the load means in this build, as in the staged
// sequence above: the loaded handler tables hold console code addresses (the compiled C tables go
// there), and the level copy of the sky's scratchpad pointers is translated.
export function onHandover(context, level) {
  stats.levelProgram = true;
  if (!context.exports.spike_install_level_tables) throw new Error('level handler tables are not linked');
  context.exports.spike_install_level_tables();
  // The vsync interrupt handler (count_vsync: it polls the pads) keeps running across the jump.
  context.exports.spike_resume_after_handover?.(context.previousVblankRuns > 0 ? 1 : 0, context.previousCdCallback ?? 0);
  const view = context.view();
  for (const at of [0x1604C8, 0x1604CC]) {
    const value = view.getUint32(at, true);
    if ((value & 0xFFFFC000) === 0x70000000) view.setUint32(at, 0xF0000 + (value & 0x3FFF), true);
  }
  console.log(`hand-over to level ${level}: RAM copied, handler tables installed`);
}

export async function report(context) {
  if (process.env.TITLE_PLANET) {
    const { readTitlePlanet } = await import('../title-planet.mjs');
    const tg = await import('../terrain-geometry.mjs'), ti = await import('../tie-geometry.mjs'), sh = await import('../shrub-geometry.mjs'), mg = await import('../moby-geometry.mjs');
    const { readFileSync: rf } = await import('node:fs');
    const dec = (await WebAssembly.instantiate(rf(new URL('../../build/browser/planet-wad.wasm', import.meta.url)), {})).instance.exports;
    const decompress = (src) => { const b = new Uint8Array(context.memory?.buffer ?? context.view().buffer), len = context.view().getUint32(src + 3, true); dec.wad_reset(); new Uint8Array(dec.memory.buffer, dec.wad_input_address(), len).set(b.subarray(src, src + len)); const n = dec.wad_decode(len, dec.wad_output_capacity()); return n > 0 ? new Uint8Array(dec.memory.buffer, dec.wad_output_address(), n).slice() : null; };
    const v = context.view(), p = readTitlePlanet(v, decompress);
    const tryit = (label, f) => { try { const r = f(); console.log('TITLE', label, r); } catch (e) { console.log('TITLE', label, 'FAILED', e.message); } };
    { const h = v.getUint32(0x1940C0 + 0x14, true), src = h + 0x1000000; console.log('TITLE source', src.toString(16), String.fromCharCode(v.getUint8(src), v.getUint8(src + 1), v.getUint8(src + 2)), v.getUint32(src + 3, true)); }
    console.log('TITLE planet', p && { hdr: p.hdr.toString(16), bytes: p.header.length, core: p.core.length, words: Array.from(new Uint32Array(p.header.buffer, 0, 26)).map((x) => x.toString(16)).join(' ') });
    if (p) {
      tryit('terrain', () => { const t = tg.readTerrainGeometry(p); return `${t.batches.length} batches, ${t.batches.reduce((n, b) => n + b.positions.length / 9, 0)} tris`; });
      tryit('terrain textures', () => tg.readTerrainTextures(p).length);
      tryit('tie textures', () => tg.readTieTextures(p).length);
      tryit('shrub textures', () => tg.readShrubTextures(p).length);
      tryit('moby textures', () => tg.readMobyTextures(p).length);
      tryit('tie classes', () => ti.readTieClasses(p, []).size);
      tryit('tie instances', () => ti.readTieInstances(p.gameplay).length);
      tryit('shrub classes', () => sh.readShrubClasses(p, []).size);
      tryit('shrub instances', () => sh.readShrubInstances(p.gameplay).length);
      tryit('shrub tints', () => { const h = new Map(); for (const i of sh.readShrubInstances(p.gameplay)) { const k = i.tint.join(','); h.set(k, (h.get(k) ?? 0) + 1); } return [...h].sort((a, b) => b[1] - a[1]).slice(0, 8).map(([k, n]) => k + ' x' + n).join('  '); });
      const hv = new DataView(p.header.buffer), n = hv.getUint32(24, true), t = hv.getUint32(28, true);
      const ids = Array.from({ length: n }, (_, i) => hv.getUint32(t + 32 * i + 4, true));
      tryit('moby classes', () => ids.map((id) => { try { return id + ':' + mg.readMobyGeometry(p, id).triangles; } catch (e) { return id + ':' + e.message.slice(0, 30); } }).join(', '));
      for (const id of ids) { const m = mg.readMobyClass(p, id); const v2 = m.view; console.log('CLASSPK', id, 'counts +4..+7', [4, 5, 6, 7].map((o) => v2.getUint8(m.base + o)).join(','), 'header', Array.from({ length: 18 }, (_, i) => v2.getUint32(m.base + 4 * i, true).toString(16)).join(' ')); }
      for (const id of [530, 0]) for (const grp of [0, 1]) { try { const g2 = mg.readMobyGeometry(p, id, grp); let lo = [1e9, 1e9, 1e9], hi = [-1e9, -1e9, -1e9]; for (const b of g2.batches) for (let i = 0; i < b.positions.length; i += 3) for (let k = 0; k < 3; k++) { lo[k] = Math.min(lo[k], b.positions[i + k]); hi[k] = Math.max(hi[k], b.positions[i + k]); }
        console.log('GROUP class', id, 'group', grp, 'tris', g2.triangles, 'materials', g2.batches.map((b) => b.material).join(','), 'lo', lo.map((x) => x.toFixed(2)).join(','), 'hi', hi.map((x) => x.toFixed(2)).join(',')); } catch (e) { console.log('GROUP class', id, 'group', grp, 'FAILED', e.message); } }
      if (process.env.SHIP_PARTS) { const g = mg.readMobyGeometry(p, 530);
        for (const b of g.batches) { let lo = [1e9, 1e9, 1e9], hi = [-1e9, -1e9, -1e9]; const jh = new Map();
          for (let i = 0; i < b.positions.length; i += 3) for (let k = 0; k < 3; k++) { lo[k] = Math.min(lo[k], b.positions[i + k]); hi[k] = Math.max(hi[k], b.positions[i + k]); }
          for (let i = 0; i < b.joints.length; i += 4) { const key = b.weights[i + 1] ? 'blend' : b.joints[i]; jh.set(key, (jh.get(key) ?? 0) + 1); }
          const per = new Map(); for (let i = 0, v = 0; i < b.positions.length; i += 3, v++) { const j = b.weights[v * 4 + 1] ? 'blend' : b.joints[v * 4]; const e = per.get(j) ?? { n: 0, lo: [1e9, 1e9, 1e9], hi: [-1e9, -1e9, -1e9] }; e.n++; for (let k = 0; k < 3; k++) { e.lo[k] = Math.min(e.lo[k], b.positions[i + k]); e.hi[k] = Math.max(e.hi[k], b.positions[i + k]); } per.set(j, e); }
          for (const [j, e] of [...per].sort((x, y) => y[1].n - x[1].n)) console.log('SHIPJ', j, e.n, e.lo.map((x) => x.toFixed(2)).join(','), '..', e.hi.map((x) => x.toFixed(2)).join(','));
          { const P = b.positions, d = (i, j) => Math.hypot(P[i] - P[j], P[i + 1] - P[j + 1], P[i + 2] - P[j + 2]); const hist = [0, 0, 0, 0]; const ex = [];
            for (let t = 0; t < P.length; t += 9) { const m = Math.max(d(t, t + 3), d(t + 3, t + 6), d(t, t + 6)); hist[m < 0.5 ? 0 : m < 1 ? 1 : m < 2 ? 2 : 3]++; if (m >= 1 && ex.length < 6) ex.push(t / 9 + ':' + m.toFixed(2) + '@' + [P[t], P[t + 1], P[t + 2]].map((x) => x.toFixed(2)).join(',')); }
            console.log('SHIPEDGE <0.5/<1/<2/>=2', hist.join('/'), ex.join('  ')); }
          console.log('SHIP material', b.material, 'texture', g.textures[b.material], 'tris', b.positions.length / 9, 'lo', lo.map((x) => x.toFixed(2)).join(','), 'hi', hi.map((x) => x.toFixed(2)).join(','), 'joints', [...jh].sort((x, y) => y[1] - x[1]).slice(0, 8).map(([k, n]) => k + ':' + n).join(' ')); } }
      const begin = v.getUint32(0x15FF18, true); const live = [];
      for (let m = begin; begin && m < begin + 0x100 * 300; m += 0x100) { const st = v.getUint8(m + 0x20); if (st === 0xFF) break; live.push(`${v.getInt16(m + 0xA6, true)}/${st}/${v.getUint16(m + 0x34, true).toString(16)}`); }
      console.log('TITLE mobys', begin.toString(16), live.join(' '));
      console.log('TITLE camera', Array.from({ length: 4 }, (_, i) => v.getFloat32(0x186F40 + 0x140 + 4 * i, true).toFixed(2)).join(' '));
    }
  }
  if (process.env.MOVIE_TABLE) {
    const v = context.view(), starts = new Set(readFileSync(process.env.MOVIE_TABLE, 'utf8').trim().split('\n').map((l) => +l.split(' ')[0]));
    const hits = [];
    for (let off = 0; off < 0x2B00; off += 4) { const sec = v.getInt32(DISC_TABLE + off, true), size = v.getInt32(DISC_TABLE + off + 4, true); if (starts.has(sec) && size > 0) hits.push(`+0x${off.toString(16)} sector ${sec} size ${size}`); }
    console.log('MOVIE TABLE:\n' + hits.join('\n'));
  }
  if (process.env.HERO_ITEMS) {
    const v = context.view(), hero = 0x13F350;
    console.log(`moby table: begin 0x${v.getUint32(0x15FFD8, true).toString(16)} end 0x${v.getUint32(0x15FFDC, true).toString(16)} words around: ${[0x15FFD0, 0x15FFD4, 0x15FFD8, 0x15FFDC, 0x15FFE0, 0x15FFE4, 0x15FFE8].map((a) => '0x' + a.toString(16) + '=' + v.getUint32(a, true).toString(16)).join(' ')}`);
    for (let i = 0; i < 7; i++) {
      const at = hero + 0x1090 + i * 0x50, moby = v.getUint32(at, true);
      const info = moby ? `class ${v.getInt16(moby + 0xA6, true)} state ${v.getInt8(moby + 0x20)} flags 0x${v.getUint16(moby + 0x34, true).toString(16)} occl ${v.getUint8(moby + 0x36)}/${v.getUint8(moby + 0x37)} pos ${[0x10, 0x14, 0x18].map((o) => v.getFloat32(moby + o, true).toFixed(1))}` : '';
      console.log(`hero item slot ${i}: moby 0x${moby.toString(16)} moby2 0x${v.getUint32(at + 4, true).toString(16)} ${info} words ${[0x20, 0x24, 0x28, 0x2c].map((o) => v.getInt32(at + o, true)).join(' ')}`);
    }
  }
  if (process.env.MOBY_NEAR) {
    const v = context.view(), f = (a) => +v.getFloat32(a, true).toFixed(2); const b = v.getUint32(0x15FFD8, true), e = v.getUint32(0x15FFDC, true);
    let hx = 0, hy = 0, hz = 0;
    for (let m = b; m < e; m += 0x100) if (v.getInt16(m + 0xA6, true) === 0) { hx = f(m + 0x10); hy = f(m + 0x14); hz = f(m + 0x18); break; }
    for (let m = b; m < b + 0x100 * 2048; m += 0x100) {
      if (v.getUint8(m + 0x20) === 0xFF) break;
      const d = Math.hypot(f(m + 0x10) - hx, f(m + 0x14) - hy, f(m + 0x18) - hz);
      if (d > 12) continue;
      console.log(`near hero: slot ${(m - b) / 256} class ${v.getInt16(m + 0xA6, true)} state ${v.getInt8(m + 0x20)} flags 0x${v.getUint16(m + 0x34, true).toString(16)} occl ${v.getUint8(m + 0x36)}/${v.getUint8(m + 0x37)} d ${d.toFixed(2)} pos ${f(m + 0x10)},${f(m + 0x14)},${f(m + 0x18)} scale ${f(m + 0x2c)} pclass 0x${v.getUint32(m + 0x24, true).toString(16)}`);
    }
  }
  if (process.env.MOBY_CULL) {
    const v = context.view(); const b = v.getUint32(0x15FFD8, true), e = v.getUint32(0x15FFDC, true);
    const table = Array.from({ length: 128 }, (_, i) => v.getUint8(0x173D00 + i));
    let live = 0, flagged = 0, occluded = 0; const byClass = {};
    for (let m = b; m < e; m += 0x100) {
      if (v.getInt8(m + 0x20) < 0) continue; live++;
      const cls = v.getInt16(m + 0xA6, true), fl = v.getUint16(m + 0x34, true);
      const occ = (table[v.getUint8(m + 0x37) & 127] & v.getUint8(m + 0x36)) === 0;
      if (fl & 0x81) flagged++; else if (occ) occluded++;
      const k = byClass[cls] ??= { n: 0, flagged: 0, occluded: 0 }; k.n++; if (fl & 0x81) k.flagged++; else if (occ) k.occluded++;
    }
    console.log(`moby culling: live ${live}, hidden by flags 0x81 ${flagged}, occluded ${occluded}; table nonzero ${table.filter(Boolean).length}/128`);
    console.log('by class (hidden ones):', JSON.stringify(Object.entries(byClass).filter(([, k]) => k.flagged || k.occluded).slice(0, 30)));
  }
  if (process.env.MOBY_DUMP) {
    const v = context.view(), f = (a) => +v.getFloat32(a, true).toFixed(2);
    const b = v.getUint32(0x15FFD8, true), e = v.getUint32(0x15FFDC, true); let shown = 0;
    for (let m = b; m < e && shown < 14; m += 0x100) {
      if (v.getUint8(m + 0x20) === 0xFF) continue;
      const coll = v.getUint32(m + 0x94, true); if (!coll) continue; shown++;
      console.log(`moby 0x${m.toString(16)} class ${v.getInt16(m + 0xA6, true)} state ${v.getUint8(m + 0x20)} bs [${[0, 4, 8, 12].map((o) => f(m + o))}] pos [${[0x10, 0x14, 0x18].map((o) => f(m + o))}] scale ${f(m + 0x2c)} flags34 0x${v.getUint16(m + 0x34, true).toString(16)} coll 0x${coll.toString(16)} a4 ${v.getInt8(m + 0xa4)} 9c ${v.getInt32(m + 0x9c, true)}`);
    }
    console.log(`search stamp ${v.getInt32(0x173e50, true)} grid cell sample ${[0, 4, 8].map((o) => v.getUint32(0x19B7E0 + 0x2000 + o, true).toString(16))}`);
  }
  if (process.env.HUD_DUMP) {
    const v = context.view();
    for (let i = 0; i < 13; i++) { const e = 0x17DC50 + i * 0x90; console.log(`hud ${i}: key 0x${v.getInt32(e + 0x64, true).toString(16)} fn ${v.getUint32(e + 0x10, true)} next_id 0x${v.getInt32(e + 0x20, true).toString(16)} next_fn ${v.getUint32(e + 0x30, true)} update ${v.getUint32(e + 0x14, true)} pending ${v.getInt32(e + 0x68, true)} t6C ${v.getInt32(e + 0x6C, true)}`); }
  }
  const word = (name) => context.exports[name] ? context.view().getUint32(context.exports[name].value, true) : '?';
  console.log(`sphere queries ${word('spike_sphere_queries')}, mobys found ${word('spike_sphere_hits')}; layer poses ${word('rnc_layer_pose_calls')}, with NaN ${word('rnc_layer_pose_nan')}; bad collision segments ${word('spike_collision_bad_segments')}`);
  console.log(`local pose evaluations (level 0x254b58): ${context.exports.spike_local_pose_calls ? context.view().getUint32(context.exports.spike_local_pose_calls.value, true) : '?'}`);
  if (BOOT) { // the boot program's front end (its own addresses)
    const v = context.view();
    const modes = { 0: 'title (press start)', 3: 'main menu', 4: 'freeze' };
    const mode = v.getInt32(0x15F604, true);
    const mc = (o) => v.getInt32(0x13D290 + o, true);
    console.log(`memory card: state 0x${mc(0xD4).toString(16)} sub ${mc(0xD8)} pending ${mc(0xDC)} err 0x${mc(0xE4).toString(16)} busy ${mc(0xCC)} cmd ${mc(0xB8)} result ${mc(0xBC)} calls ${context.exports.spike_mc_calls?.() ?? '?'}`);
    console.log(`boot front end: game_mode ${mode} (${modes[mode] ?? '?'}), menu_system.state 0x${v.getInt32(0x1D5BF0, true).toString(16)}, menu page 0x${v.getUint32(0x1D5BF4, true).toString(16)}; pad reads ${context.exports.spike_pad_reads?.() ?? '?'}, movies ${context.exports.spike_movies_played?.() ?? '?'}, IOP modules ${context.exports.spike_iop_modules?.() ?? '?'}`);
  }
  if (context.exports.spike_world_passes) {
    console.log(`world rendering passes handed to the browser renderer: tfrag ${context.exports.spike_world_passes(0)}, tie ${context.exports.spike_world_passes(1)}, shrub ${context.exports.spike_world_passes(2)}, glow sprites ${context.exports.spike_world_passes(3)}; scratchpad DMA transfers ${context.exports.spike_spr_transfers?.() ?? '?'}`);
  }
  const chain = context.exports.spike_vif1_chain_address?.() ?? 0;
  if (process.env.SPIKE_DUMP) { // EE RAM (0 .. 32 MiB) and the last chain address, for offline display-list work
    writeFileSync(process.env.SPIKE_DUMP, context.bytes().subarray(0, 0x02000000));
    writeFileSync(`${process.env.SPIKE_DUMP}.json`, JSON.stringify({ chain, gs: Array.from({ length: context.exports.spike_gs_upload_count?.() ?? 0 }, (_, i) => context.exports.spike_gs_upload_address(i)) }));
  }
  if (chain) { // the last VU1 display list the game sent (display-list.mjs)
    try {
      const records = parseVif(readChain(context.bytes(), chain));
      const { counts, directBytes } = summarize(records);
      console.log(`last display list at 0x${chain.toString(16)}: ${records.length} VIF codes ${JSON.stringify(counts)}, ${directBytes} bytes of DIRECT GIF data`);
    } catch (error) {
      console.log(`last display list at 0x${chain.toString(16)}: unreadable (${error.message})`);
    }
  }
  if (process.env.SPIKE_SOUND_DEBUG) { // queued 989snd command callbacks (snd_stream_buffers, D_0015ECB0)
    const v = context.view();
    for (let b = 0; b < 2; b++) {
      const list = v.getUint32(0x15ECB0 + 4 * b, true), counts = v.getUint32(0x15ECA0 + 4 * b, true);
      const n = Math.min(v.getInt32(counts, true), 8);
      const entries = []; for (let i = 0; i < n; i++) entries.push(`fn 0x${v.getUint32(list + 16 * i, true).toString(16)} arg 0x${v.getUint32(list + 16 * i + 8, true).toString(16)}`);
      console.log(`sound batch ${b}: ${v.getInt32(counts, true)} commands; ${entries.join('; ')}`);
    }
  }
  const runaway = context.exports.rnc_animation_runaway?.value;
  if (runaway !== undefined && context.view().getUint32(runaway, true)) {
    const v = context.view(), w = (i) => v.getUint32(runaway + 4 * i, true), f = (i) => v.getFloat32(runaway + 4 * i, true);
    const moby = w(0);
    console.log(`animation step did not converge: moby 0x${moby.toString(16)} class ${v.getInt16(moby + 0xA6, true)} ` +
      `seq ${w(1)}/${w(2)} frame ${w(3)} anim_time ${f(4)} duration ${f(5)} anim_speed ${v.getFloat32(moby + 0x58, true)} ` +
      `pclass 0x${v.getUint32(moby + 0x24, true).toString(16)} update 0x${v.getUint32(moby + 0x74, true).toString(16)}`);
  }
  if (FRAMES) { // where the original main loop is (run_level_main_loop.c)
    const view = context.view();
    console.log(`main loop: ${view.getInt32(0x15F3F8, true)} passes (D_L00_0015F3F8), mode ${view.getInt32(0x15F5C4, true)} ` +
      `(D_L00_0015F5C4; 6 = gameplay), disc read state ${view.getInt16(0x1516D0 + 8, true)} (music_stream_state.read_state; 0 idle), ` +
      `vsyncs ${context.exports.spike_vsync_waits?.() ?? '?'}, VIF1 display lists sent ${context.exports.spike_vif1_chain_sends?.() ?? '?'}, ` +
      `sound batches answered ${context.exports.spike_sound_batches?.() ?? '?'} (${context.exports.spike_sound_commands?.() ?? "?"} commands, ${context.exports.spike_sound_stream_starts?.() ?? "?"} streams, none played)`);
  }
  const uploads = context.exports.spike_gs_upload_count?.() ?? 0;
  if (uploads) {
    const view = context.view();
    const formats = {};
    let pixels = 0;
    for (let index = 0; index < uploads; index += 1) {
      const at = context.exports.spike_gs_upload_address(index);
      const psm = view.getInt32(at + 8, true);
      formats[psm] = (formats[psm] ?? 0) + 1;
      if (psm === 0x13) pixels += view.getInt32(at + 20, true) * view.getInt32(at + 24, true);
    }
    console.log(`texture store: ${uploads} uploads recorded (${JSON.stringify(formats)} by GS format, ${pixels} indexed pixels), overflow ${context.exports.spike_gs_upload_overflow()}`);
  }
  for (const call of stats.decompress) {
    console.log(`fast_decompress: ${call.length} -> ${call.size} bytes at 0x${call.destination.toString(16)}`);
  }
  if (stats.collision) console.log(`collision mesh: ${stats.collision.bytes} bytes, ${stats.collision.cells} cells, ${stats.collision.faces} faces`);
  const unverified = context.exports.spike_collision_unverified?.() ?? 0;
  if (unverified) console.log(`NOT VERIFIED - ${unverified} collision queries passed a mask, ignored moby or option whose retail meaning is unknown; answered from the static world only`);
  console.log(`disc reads: ${stats.sectorReads} (${stats.sectorsRead} sectors)`);
  if (disc !== null) closeSync(disc);
}
