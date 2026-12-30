// The title screen's 3D scene (Ratchet's garage on Veldin at night) as a planet for the world
// renderer's level readers. transition_load_wad (src/game/transitions/transition_load_wad.c)
// decompresses the scene's WAD (disc table + 0x14E8) to the address at D_001940C0 + 0x14 and
// registers its parts from the header there (WadHeader, 0x88 bytes): tables are header-relative,
// models and pixels relative to `data` (header word 1), the same split as a level's planet header
// and planet core. This builds a planet header with each table in the slot the level readers use
// (terrain-geometry.mjs, tie-geometry.mjs, shrub-geometry.mjs, moby-geometry.mjs):
//   level slot (word)         title WadHeader field
//   0 / 1   uploads           x8 count, xC records (pixel source hdr + x0: textureImages)
//   2       terrain           x10 (data-relative)
//   6 / 7   moby classes      n18 / x1C (register_moby_class)
//   8 / 9   tie classes       n20 / x24 (register_object_render_class)
//   10 / 11 shrub classes     n28 / x2C (register_shrub_render_class)
//   12..19  texture tables    n30 / x34 terrain, n38 / x3C moby, n40 / x44 tie, n48 / x4C shrub
//   24      pixel base        x60 (data-relative)
// The WAD in memory has been patched in place by then (offsets turned into addresses, GS
// registers filled in), so the readers get a fresh copy decoded from the compressed stream the
// game read to hdr + 0x1000000, which nothing overwrites while the title runs.
// The tie and shrub placements are the block at data + x7C, laid out like a level gameplay file
// (initialize_level_render_state: ties at + 0x34, shrubs at + 0x3C).
export const TITLE_LOAD_STATE = 0x1940C0;
const HEADER_BYTES = 0x88;

// decompress(address): the WAD stream at that game address decoded into a new array, or null.
export function readTitlePlanet(view, decompress) {
  const hdr = view.getUint32(TITLE_LOAD_STATE + 0x14, true);
  if (!hdr || hdr + 0x1000000 + 8 > view.byteLength) return null;
  const all = decompress(hdr + 0x1000000);
  if (!all || all.length < HEADER_BYTES) return null;
  const av = new DataView(all.buffer, all.byteOffset, all.byteLength);
  const w = (o) => av.getUint32(o, true);
  const data = w(4);
  if (data < HEADER_BYTES || data >= all.length) return null;
  const header = all.slice();
  const hv = new DataView(header.buffer);
  const slots = [[0, 0x8], [1, 0xC], [2, 0x10], [6, 0x18], [7, 0x1C], [8, 0x20], [9, 0x24], [10, 0x28], [11, 0x2C],
    [12, 0x30], [13, 0x34], [14, 0x38], [15, 0x3C], [16, 0x40], [17, 0x44], [18, 0x48], [19, 0x4C], [24, 0x60]];
  const values = slots.map(([, field]) => w(field));
  for (let i = 0; i < HEADER_BYTES / 4; i++) hv.setUint32(i * 4, 0, true);
  slots.forEach(([slot], i) => hv.setUint32(slot * 4, values[i], true));
  return {
    name: 'title', header, core: all.subarray(data), textureImages: all.subarray(w(0)),
    gameplay: all.subarray(data + w(0x7C)), hdr, data: hdr + data,
  };
}
