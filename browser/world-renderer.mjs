// The level's static world (terrain, ties, shrubs) drawn with WebGL for the game's world pass.
// On the console these are VU1 microprograms fed by tfrag_proc / tie_proc / shrub_proc; here
// services.c hands the pass to the host (spike_world_pass) and this module draws the same
// geometry, decoded from the level files (terrain-geometry.mjs, tie-geometry.mjs,
// shrub-geometry.mjs), with the game's own camera read from memory each frame. The picture goes
// into the GS frame buffer at that point of the frame (GsRenderer.blitWorld), behind what the game
// draws afterwards.
//
// The projection is the one the game's own quad routine uses (fast_draw_quad_real, ee-helpers.c),
// for a world point p:
//   p' = (p - camera) * G.z            camera = view block + 0x140, G = D_00160B20
//   v  = x*V0 + y*V1 + z*V2 + V3       V = view block + 0x40 .. 0x70 (rows)
//   pixel = v.xy * (B.x / v.w) + offset.xy - XYOFFSET / 16
//                                      B = D_00160B30, offset = screen block + 0x1A0
// v.w is negative in front of the camera. As a clip-space matrix (clip.w = -v.w):
//   clip.x = -(B/256) v.x - ((off.x - xo - 256)/256) v.w
//   clip.y =  (B/208) v.y + ((off.y - yo - 208)/208) v.w
//   clip.z =  standard perspective depth in d = -v.w (near / far below)
// Checked against the game: Veldin's terrain projected this way covers the ground the frame's
// fog and sky leave for it, around the GS-drawn dome (docs/build/native-browser-pipeline.md).
import * as THREE from 'three';
import { loadPlanetCore, VELDIN_ARCHIVE } from './level-loader.mjs';
import { readTerrainGeometry, readTerrainTextures, readShrubTextures, readTieTextures } from './terrain-geometry.mjs';
import { readShrubClasses, readShrubInstances } from './shrub-geometry.mjs';
import { readTieClasses, readTieInstances } from './tie-geometry.mjs';
import { loadLevelGameplay, VELDIN_LEVEL } from './gameplay-loader.mjs';
import { initializeDiscTable } from './disc-loader.mjs';
import { readMobyGeometry, UNTEXTURED_MATERIAL } from './moby-geometry.mjs';
import { readMobyAnimationRig } from './moby-animation.mjs';
import { readMobyTextures } from './terrain-geometry.mjs';

// Level 0 addresses of the executable's camera blocks (build/spike/exe-data-l00.json).
// occl_visibility (D_00193FC0) in level 0's memory: 128 bytes, one per occlusion group.
const OCCLUSION_TABLE = 0x173D00;
export const VELDIN_CAMERA = Object.freeze({ viewBlock: 0x166C80, screenBlock: 0x16CA40, g: 0x160BE0, b: 0x160BF0 });
// The level's moby table: [D_L00_0015FFD8, D_L00_0015FFDC), 0x100-byte records.
export const VELDIN_MOBYS = Object.freeze({ begin: 0x15FFD8, end: 0x15FFDC, stride: 0x100 });
// Where a world's game state is: the camera blocks, the moby table, occl_visibility and the gadget
// class tables (class_resource_ids, compressed_class_resources, class_material_maps). A level
// program keeps the executable's data at its own addresses (exe-data-map.py); the boot program,
// which runs the title screen, at the executable's.
export const VELDIN_ADDRESSES = Object.freeze({ camera: VELDIN_CAMERA, mobys: VELDIN_MOBYS, occlusion: OCCLUSION_TABLE,
  classResources: { ids: 0x1AFBC0, streams: 0x1AFC20, materials: 0x1AFCE0 } });
export const BOOT_ADDRESSES = Object.freeze({
  camera: Object.freeze({ viewBlock: 0x186F40, screenBlock: 0x18CD00, g: 0x160B20, b: 0x160B30 }),
  mobys: Object.freeze({ begin: 0x15FF18, end: 0x15FF1C, stride: 0x100 }), occlusion: 0x193FC0, classResources: null });
const NEAR = 0.01, FAR = 400;

// Cut-out texels carry no useful colour (mostly black), which filtering would draw as a dark or
// ragged line along every leaf and cable: they take the colour of the solid texels beside them.
const CUT_OUT = 26; // alpha the material's alphaTest (0.1) rejects
export function spreadEdgeColour({ rgba, width, height }) {
  let source = rgba;
  for (let pass = 0; pass < 2; pass++) {
    const out = source.slice();
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const at = (y * width + x) * 4;
        if (rgba[at + 3] >= CUT_OUT) continue;
        let r = 0, g = 0, b = 0, n = 0;
        for (let dy = -1; dy <= 1; dy++) {
          for (let dx = -1; dx <= 1; dx++) {
            const nx = x + dx, ny = y + dy;
            if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
            const from = (ny * width + nx) * 4;
            if (rgba[from + 3] < CUT_OUT && source === rgba) continue;
            if (source !== rgba && source[from] === rgba[from] && source[from + 1] === rgba[from + 1] && source[from + 2] === rgba[from + 2] && rgba[from + 3] < CUT_OUT) continue;
            r += source[from]; g += source[from + 1]; b += source[from + 2]; n++;
          }
        }
        if (n) { out[at] = r / n; out[at + 1] = g / n; out[at + 2] = b / n; }
      }
    }
    source = out;
  }
  return source;
}

// Whether a part's coordinates stay on the texture along each axis. Then its border must not be
// filtered with the opposite side (a cut-out there would eat the part's edge).
export function clampedAxes(uvs) {
  const inside = [true, true];
  for (let i = 0; i < uvs.length; i++) if (uvs[i] < -0.01 || uvs[i] > 1.01) inside[i & 1] = false;
  return inside;
}

function texture(image, [clampS, clampT]) {
  image.edges ??= image.rgba.some((value, i) => (i & 3) === 3 && value < CUT_OUT) ? spreadEdgeColour(image) : image.rgba;
  const t = new THREE.DataTexture(image.edges, image.width, image.height, THREE.RGBAFormat);
  t.wrapS = clampS ? THREE.ClampToEdgeWrapping : THREE.RepeatWrapping;
  t.wrapT = clampT ? THREE.ClampToEdgeWrapping : THREE.RepeatWrapping;
  t.magFilter = THREE.LinearFilter;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  t.generateMipmaps = true;
  t.needsUpdate = true;
  return t;
}

export class WorldRenderer {
  // Loads Veldin's world from the disc. modules: { runtime, wad, planetWad } (instantiated exports).
  static async load(reader, modules, canvas = null) {
    const world = new WorldRenderer(512, 416, canvas);
    const planet = await loadPlanetCore(reader, modules.planetWad, VELDIN_ARCHIVE);
    world.addTerrain(planet);
    world.planet = planet;
    world.mobyImages = readMobyTextures(planet);
    if (modules.runtime.runtime_disc_ready?.() !== 1) await initializeDiscTable(modules.runtime, reader, undefined, modules.wad);
    const gameplay = await loadLevelGameplay(modules.runtime, reader, modules.wad, VELDIN_LEVEL);
    world.addScenery(readTieClasses(planet, []), readTieInstances(gameplay.bytes), readTieTextures(planet));
    world.addScenery(readShrubClasses(planet, []), readShrubInstances(gameplay.bytes), readShrubTextures(planet));
    return world;
  }

  // The title screen's scene (title-planet.mjs: the planet and its placements), for the boot
  // program's addresses.
  static fromTitle(planet, canvas = null) {
    const world = new WorldRenderer(512, 416, canvas, BOOT_ADDRESSES);
    world.addTerrain(planet);
    world.planet = planet;
    world.mobyImages = readMobyTextures(planet);
    world.addScenery(readTieClasses(planet, []), readTieInstances(planet.gameplay), readTieTextures(planet));
    world.addScenery(readShrubClasses(planet, []), readShrubInstances(planet.gameplay), readShrubTextures(planet));
    return world;
  }

  // Releases the GPU resources; the display canvas is left to the next world.
  dispose() {
    this.scene.traverse((o) => { o.geometry?.dispose(); (Array.isArray(o.material) ? o.material : [o.material]).forEach((m) => { m?.map?.dispose(); m?.dispose(); }); });
    this.target.dispose(); this.depthTarget?.dispose(); this.packTarget?.dispose();
    this.renderer.dispose();
  }

  // width x height: the GS frame the projection maps to (512 x 416). With a display canvas the world
  // is drawn there at that canvas's own size (the page's resolution, antialiased); without one it
  // is drawn off screen at the GS size for render() to return.
  constructor(width, height, displayCanvas = null, addresses = VELDIN_ADDRESSES) {
    this.width = width; this.height = height;
    this.at = addresses;
    this.display = displayCanvas;
    const canvas = displayCanvas ?? (typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(width, height) : document.createElement('canvas'));
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: !!displayCanvas, alpha: true, premultipliedAlpha: true }); // antialiased edges are blended with the clear colour, so they come out premultiplied
    this.renderer.outputColorSpace = THREE.LinearSRGBColorSpace; // GS values out as they are
    this.renderer.setClearColor(0x000000, 0);
    this.target = new THREE.WebGLRenderTarget(width, height, { depthBuffer: true });
    this.scene = new THREE.Scene();
    this.camera = new THREE.Camera();
    this.camera.matrixAutoUpdate = false;
    this.pixels = new Uint8Array(width * height * 4);
    this.triangles = 0;
  }

  material(image, uvs, vertexColors = false) {
    return new THREE.MeshBasicMaterial({ map: texture(image, clampedAxes(uvs)), vertexColors, side: THREE.DoubleSide, alphaTest: 0.1 });
  }

  addTerrain(planet) {
    const terrain = readTerrainGeometry(planet);
    const images = readTerrainTextures(planet);
    for (const batch of terrain.batches) {
      const image = images[batch.material];
      if (!image) continue;
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute('position', new THREE.BufferAttribute(batch.positions, 3));
      geometry.setAttribute('color', new THREE.BufferAttribute(batch.colours, 3));
      geometry.setAttribute('uv', new THREE.BufferAttribute(batch.uvs, 2));
      const mesh = new THREE.Mesh(geometry, this.material(image, batch.uvs, true));
      mesh.frustumCulled = false;
      this.scene.add(mesh);
      this.triangles += batch.positions.length / 9;
    }
  }

  // Ties and shrubs: per class, instanced over the gameplay file's placements (as the old viewer
  // did: the instance rows with the class scale).
  addScenery(classes, instances, images) {
    const byClass = new Map();
    for (const instance of instances) {
      if (!byClass.has(instance.classId)) byClass.set(instance.classId, []);
      byClass.get(instance.classId).push(instance);
    }
    const materials = new Map();
    const matrix = new THREE.Matrix4(), scale = new THREE.Matrix4();
    for (const [classId, placed] of byClass) {
      const sceneryClass = classes.get(classId);
      if (!sceneryClass) continue;
      for (const batch of sceneryClass.batches) {
        const image = images[batch.texture];
        if (!image) continue;
        const key = `${batch.texture}:${clampedAxes(batch.uvs)}`;
        if (!materials.has(key)) materials.set(key, this.material(image, batch.uvs));
        const geometry = new THREE.BufferGeometry();
        geometry.setAttribute('position', new THREE.BufferAttribute(batch.positions, 3));
        geometry.setAttribute('uv', new THREE.BufferAttribute(batch.uvs, 2));
        const mesh = new THREE.InstancedMesh(geometry, materials.get(key), placed.length);
        placed.forEach((instance, index) => {
          matrix.fromArray(instance.matrix);
          matrix.elements[3] = matrix.elements[7] = matrix.elements[11] = 0;
          matrix.elements[15] = 1;
          scale.makeScale(sceneryClass.scale, sceneryClass.scale, sceneryClass.scale);
          mesh.setMatrixAt(index, matrix.multiply(scale));
          // A shrub's placement tint (shrub-geometry.mjs): the GS modulates by it, 0x80 = x1.0.
          if (instance.tint) mesh.setColorAt(index, new THREE.Color(...instance.tint.map((c) => c / 128)));
        });
        mesh.instanceMatrix.needsUpdate = true;
        if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
        mesh.frustumCulled = false;
        this.scene.add(mesh);
        this.triangles += batch.positions.length / 9 * placed.length;
      }
    }
  }

  // Mobys, from the game's own moby table each frame (see the header): class (+0xA6, `oclass` in
  // include/rnc/mobys/moby.h; +0xAA is the moby's slot number, not its class), state
  // (+0x20, < 0 = inactive), position (+0x10), scale (+0x2C), basis rows (+0xC0..+0xE0), and the
  // joint matrices the game's pose code computes (matrices(moby) -> joint count, matrix(j) ->
  // 16 floats). A skinned class's bone j gets
  //   position * basis * (scale / class scale) * [joint rotation rows | translation * class scale / 1024]
  // (decoded vertices carry the class scale / 1024; transform_scaled_vertex_batch applies
  // scale / 1024, the basis and the position to the game's joint-space points). Classes the
  // decoders cannot read, and untextured parts, are left out.
  syncMobys(view, matrices) {
    this.mobyClasses ??= new Map();
    this.mobyInstances ??= new Map();
    this.mobyGroup ??= (() => { const g = new THREE.Group(); this.scene.add(g); return g; })();
    // The moby list ends at the first moby whose state is 0xFF, as the game's draw pass walks it
    // (moby_proc 0x212518; dead mobys are 0xFE and skipped). The pointer at VELDIN_MOBYS.end only
    // covers the mobys placed with the level: those created later (the wrench in the hero's
    // hand, thrown bombs, spawned enemies) come after it.
    const begin = view.getUint32(this.at.mobys.begin, true);
    if (!begin) return;
    const end = begin + 0x100 * 2048;
    const seen = new Set();
    // Why the hero (class 0) is or is not drawn this frame, for the page's reports.
    this.heroStatus = 'not in the moby table';
    for (let m = begin; m < end; m += this.at.mobys.stride) {
      if (view.getUint8(m + 0x20) === 0xFF) break;
      // The gameplay hero is the first class-0 moby (slot 0); cutscenes add their own copy later.
      const hero = m === begin && view.getInt16(m + 0xA6, true) === 0;
      if (view.getInt8(m + 0x20) < 0) { if (hero) this.heroStatus = `state ${view.getInt8(m + 0x20)}`; continue; }
      const classId = view.getInt16(m + 0xA6, true);
      if (classId < 0) continue;
      // The game's own draw pass (moby_proc, 0x211808, at 0x211b70-0x211bd8) skips a moby whose
      // flags (+0x34) have 0x01 or 0x80 set (hidden: bolts inside unbroken crates, among others),
      // and one its occlusion test rejects: occl_visibility[+0x37] & +0x36 == 0, the table being
      // the camera's current zone (D_00193FC0, level 0 0x173d00, built by update_occlusion).
      const flags = view.getUint16(m + 0x34, true);
      if (flags & 0x81) { if (hero) this.heroStatus = `hidden by the game (flags 0x${flags.toString(16)})`; continue; }
      if ((view.getUint8(this.at.occlusion + (view.getUint8(m + 0x37) & 127)) & view.getUint8(m + 0x36)) === 0) {
        if (hero) this.heroStatus = 'occluded by the game';
        continue;
      }
      const cls = this.mobyClass(classId, view, m);
      if (!cls) { if (hero) this.heroStatus = 'class model not decoded'; continue; }
      if (hero) this.heroStatus = 'drawn';
      const key = `${m}:${classId}`;
      let inst = this.mobyInstances.get(key);
      if (!inst) { inst = this.makeMobyInstance(cls); this.mobyInstances.set(key, inst); this.mobyGroup.add(inst.group); }
      seen.add(key);
      inst.group.visible = true;
      const f = (o) => view.getFloat32(m + o, true);
      const scale = f(0x2C);
      const world = new THREE.Matrix4().set(
        f(0xC0), f(0xD0), f(0xE0), f(0x10),
        f(0xC4), f(0xD4), f(0xE4), f(0x14),
        f(0xC8), f(0xD8), f(0xE8), f(0x18),
        0, 0, 0, 1);
      const ratio = scale / cls.scale;
      world.multiply(new THREE.Matrix4().makeScale(ratio, ratio, ratio));
      if (!inst.bones) { inst.group.matrix.copy(world); continue; }
      const joints = matrices.count(m);
      if (joints !== inst.bones.length) {
        inst.group.visible = false;
        if (hero) this.heroStatus = `joint count ${joints} (pose code) vs ${inst.bones.length} (model); class header 0x${view.getUint32(m + 0x24, true).toString(16)}`;
        continue;
      }
      const k = cls.scale / 1024;
      for (let j = 0; j < joints; j++) {
        const r = matrices.matrix(j);
        const local = new THREE.Matrix4().set(
          r[0], r[4], r[8], r[12] * k,
          r[1], r[5], r[9], r[13] * k,
          r[2], r[6], r[10], r[14] * k,
          0, 0, 0, 1);
        inst.bones[j].matrixWorld.multiplyMatrices(world, local);
      }
    }
    for (const [key, inst] of this.mobyInstances) if (!seen.has(key)) inst.group.visible = false;
  }

  // A class the level file lists without model data (gadgets such as the wrench, item 8, class
  // 71) is loaded by the game at run time (select_world_object_resource_tables) and read here
  // from memory: the class header at moby + 0x24. In memory the game has turned its offsets into
  // addresses: the header words at +0x00, +0x10, +0x14, +0x18, +0x1C, +0x20, +0x28 and, in each
  // 16-byte draw packet record, the words at +0 and +8 (found by comparing the hero's class in
  // memory with its copy in the level file: 208 words, all address = offset + class address).
  // They are turned back into offsets in a copy, which the level-file decoders then read as a
  // one-class planet; the texture list stays the level header's entry for the class.
  memoryPlanet(classId, view, address) {
    // Preferred: the class as the level stores it. A gadget class is one of the level's
    // compressed class resources (class_resource_ids, compressed_class_resources and
    // class_material_maps: level 0 0x1afbc0 / 0x1afc20 / 0x1afce0, 0x18 entries), which
    // select_world_object_resource_tables decompresses and prepare_resident_class_render_data
    // then patches in place (addresses, GS texture registers). The decompressed copy is the file
    // form, and its 16-byte material map stands for the level header's texture list.
    const tables = this.at.classResources;
    if (this.decompressCopy && tables) {
      for (let i = 0; i < 0x18; i++) {
        if (view.getInt32(tables.ids + 4 * i, true) !== classId) continue;
        const data = this.decompressCopy(view.getUint32(tables.streams + 4 * i, true));
        if (!data) break;
        const PAD = 16, core = new Uint8Array(PAD + data.length);
        core.set(data, PAD);
        const header = new Uint8Array(64), hv = new DataView(header.buffer);
        hv.setUint32(24, 1, true); hv.setUint32(28, 32, true); hv.setUint32(32, PAD, true); hv.setUint32(36, classId, true);
        header.set(new Uint8Array(view.buffer, view.byteOffset + tables.materials + 16 * i, 16), 48);
        return { ...this.planet, header, core };
      }
    }
    const entryTextures = (() => {
      const h = this.planet.header, hv = new DataView(h.buffer, h.byteOffset, h.byteLength);
      const n = hv.getUint32(24, true), t = hv.getUint32(28, true);
      for (let i = 0; i < n; i++) if (hv.getUint32(t + i * 32 + 4, true) === classId) return h.slice(t + i * 32 + 16, t + i * 32 + 32);
      return null;
    })();
    if (!entryTextures || !address || address >= view.byteLength) return null;
    const PAD = 16, SIZE = Math.min(0x80000, view.byteLength - address);
    const core = new Uint8Array(PAD + SIZE);
    core.set(new Uint8Array(view.buffer, view.byteOffset + address, SIZE), PAD);
    const cv = new DataView(core.buffer);
    const unrelocate = (at) => {
      const value = cv.getUint32(PAD + at, true);
      if (value >= address && value < address + SIZE) cv.setUint32(PAD + at, value - address + PAD, true);
    };
    for (const at of [0x00, 0x10, 0x14, 0x18, 0x1C, 0x20, 0x28]) unrelocate(at);
    const packets = cv.getUint32(PAD, true) - PAD;
    const records = cv.getUint8(PAD + 4) + cv.getUint8(PAD + 5) + cv.getUint8(PAD + 6);
    for (let r = 0; r < records && packets + 16 * r + 12 <= SIZE; r++) { unrelocate(packets + 16 * r); unrelocate(packets + 16 * r + 8); }
    const header = new Uint8Array(32 + 32);
    const hv = new DataView(header.buffer);
    hv.setUint32(24, 1, true); hv.setUint32(28, 32, true);
    hv.setUint32(32, PAD, true); hv.setUint32(36, classId, true);
    header.set(entryTextures, 48);
    return { ...this.planet, header, core };
  }

  mobyClass(classId, view = null, moby = 0) {
    if (this.mobyClasses.has(classId)) return this.mobyClasses.get(classId);
    let cls;
    try {
      let source = this.planet, model;
      try { model = readMobyGeometry(source, classId); } catch (error) {
        if (!view || !moby || !/no planet model data/.test(error.message)) throw error;
        source = this.memoryPlanet(classId, view, view.getUint32(moby + 0x24, true));
        if (!source) throw error;
        model = readMobyGeometry(source, classId);
      }
      let rig = null;
      try { rig = readMobyAnimationRig(source, classId); } catch { rig = null; }
      const batches = model.batches.filter((b) => b.material !== UNTEXTURED_MATERIAL && this.mobyImages[model.textures[b.material]]);
      cls = { model, rig, scale: model.scale, batches, materials: new Map() };
    } catch { cls = null; }
    this.mobyClasses.set(classId, cls);
    return cls;
  }

  makeMobyInstance(cls) {
    const group = new THREE.Group();
    group.matrixAutoUpdate = false;
    let bones = null, skeleton = null;
    if (cls.rig) {
      bones = Array.from({ length: cls.rig.jointCount }, () => new THREE.Bone());
      skeleton = new THREE.Skeleton(bones, bones.map((_, j) => new THREE.Matrix4().fromArray(cls.rig.inverseBinds, j * 16)));
      for (const b of bones) { b.matrixAutoUpdate = false; b.matrixWorldAutoUpdate = false; }
    }
    for (const batch of cls.batches) {
      const textureIndex = cls.model.textures[batch.material];
      const key = `${textureIndex}:${clampedAxes(batch.uvs)}`;
      if (!cls.materials.has(key)) cls.materials.set(key, this.material(this.mobyImages[textureIndex], batch.uvs));
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute('position', new THREE.BufferAttribute(batch.positions, 3));
      geometry.setAttribute('uv', new THREE.BufferAttribute(batch.uvs, 2));
      let mesh;
      if (skeleton) {
        geometry.setAttribute('skinIndex', new THREE.BufferAttribute(batch.joints, 4));
        geometry.setAttribute('skinWeight', new THREE.BufferAttribute(batch.weights, 4));
        mesh = new THREE.SkinnedMesh(geometry, cls.materials.get(key));
        mesh.bind(skeleton, new THREE.Matrix4());
        mesh.matrixAutoUpdate = false;
      } else {
        mesh = new THREE.Mesh(geometry, cls.materials.get(key));
      }
      mesh.frustumCulled = false;
      group.add(mesh);
    }
    return { group, bones };
  }

  // The clip matrix for the game's current camera (see the header). view: DataView of EE memory.
  updateCamera(view, xyoffset, at = this.at.camera) {
    const f = (address) => view.getFloat32(address, true);
    const V = Array.from({ length: 16 }, (_, i) => f(at.viewBlock + 0x40 + 4 * i));
    const c = [0, 1, 2].map((i) => f(at.viewBlock + 0x140 + 4 * i));
    const g = f(at.g + 8), B = f(at.b);
    const ox = f(at.screenBlock + 0x1A0), oy = f(at.screenBlock + 0x1A4);
    const xo = Number(xyoffset & 0xFFFFn) / 16, yo = Number((xyoffset >> 32n) & 0xFFFFn) / 16;
    // World-to-v rows: v_k = sum_j V[4j + k] * g * (p_j - c_j) + V[12 + k].
    const row = (k) => [g * V[k], g * V[4 + k], g * V[8 + k], V[12 + k] - g * (V[k] * c[0] + V[4 + k] * c[1] + V[8 + k] * c[2])];
    const vx = row(0), vy = row(1), vw = row(3);
    const kx = (ox - xo - this.width / 2) / (this.width / 2), ky = (oy - yo - this.height / 2) / (this.height / 2);
    const cx = vx.map((a, i) => -(B / (this.width / 2)) * a - kx * vw[i]);
    const cy = vy.map((a, i) => (B / (this.height / 2)) * a + ky * vw[i]);
    const zA = (FAR + NEAR) / (FAR - NEAR), zB = (2 * FAR * NEAR) / (FAR - NEAR);
    const cz = vw.map((a, i) => -zA * a - (i === 3 ? zB : 0));
    const cw = vw.map((a) => -a);
    const m = new THREE.Matrix4().set(...cx, ...cy, ...cz, ...cw);
    this.camera.projectionMatrix.copy(m);
    this.camera.projectionMatrixInverse.copy(m).invert();
  }

  // The world's depth in the GS's own units, at the GS size, for the game's Z buffer (gs-renderer
  // blitZ): RGBA rows bottom-up, the 24-bit GS depth in r | g << 8 | b << 16, a = 255 where world
  // geometry covers the pixel. The game's 3D effects compute XYZF z = B * v.z / v.w + offset.z
  // (fast_draw_quad_real: Q = D_00160B30.x / v.w, screen offset at screen block + 0x1A8), kept
  // modulo 2^24 by the Z24 buffer. The view's z column is a multiple Kz of its w column, so
  // v.z = Kz (v.w - V15) + V14 and z = B Kz + offset.z + B (V14 - Kz V15) / v.w: affine in 1 / v.w,
  // as WebGL's depth d = (zA + 1) / 2 + zB / (2 v.w) is. Each pixel's GS depth follows from d.
  gsDepth(view, at = this.at.camera) {
    if (!this.depthTarget) {
      this.depthTarget = new THREE.WebGLRenderTarget(this.width, this.height, { depthBuffer: true });
      this.depthTarget.depthTexture = new THREE.DepthTexture(this.width, this.height, THREE.UnsignedIntType);
      this.packTarget = new THREE.WebGLRenderTarget(this.width, this.height, { depthBuffer: false });
      this.packMaterial = new THREE.ShaderMaterial({
        uniforms: { depth: { value: this.depthTarget.depthTexture }, toGs: { value: new THREE.Vector4() } },
        vertexShader: 'varying vec2 at; void main() { at = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }',
        fragmentShader: `precision highp float; uniform sampler2D depth; uniform vec4 toGs; varying vec2 at;
          void main() {
            float d = texture2D(depth, at).x;
            if (d >= 1.0) { gl_FragColor = vec4(0.0); return; }
            // d -> 1 / v.w -> the GS depth (above), kept modulo 2^24.
            float n = mod(floor(toGs.x + toGs.y * (2.0 * d - 1.0 - toGs.z) / toGs.w + 0.5), 16777216.0);
            float hi = floor(n / 65536.0), mid = floor((n - hi * 65536.0) / 256.0), lo = n - hi * 65536.0 - mid * 256.0;
            gl_FragColor = vec4(lo / 255.0, mid / 255.0, hi / 255.0, 1.0);
          }`,
      });
      this.packScene = new THREE.Scene();
      const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.packMaterial);
      quad.frustumCulled = false; // a full-screen pass; the game's camera would cull it
      this.packScene.add(quad);
    }
    // Rendered now, read back asynchronously (a synchronous readPixels waits for the whole GPU
    // frame); the depth returned is the last one that has arrived, at most a frame or two old,
    // converted with the camera it was rendered with.
    const f = (address) => view.getFloat32(address, true);
    const V = Array.from({ length: 16 }, (_, i) => f(at.viewBlock + 0x40 + 4 * i));
    if (!this.depthPending) {
      const B = f(at.b), Kz = (V[2] * V[3] + V[6] * V[7] + V[10] * V[11]) / (V[3] * V[3] + V[7] * V[7] + V[11] * V[11]);
      this.packMaterial.uniforms.toGs.value.set(B * Kz + f(at.screenBlock + 0x1A8), B * (V[14] - Kz * V[15]),
        (FAR + NEAR) / (FAR - NEAR), (2 * FAR * NEAR) / (FAR - NEAR));
      this.renderer.setRenderTarget(this.depthTarget);
      this.renderer.clear();
      this.renderer.render(this.scene, this.camera);
      this.renderer.setRenderTarget(this.packTarget);
      this.renderer.render(this.packScene, this.camera);
      this.renderer.setRenderTarget(null);
      const buffer = new Uint8Array(this.width * this.height * 4);
      this.depthPending = this.renderer.readRenderTargetPixelsAsync(this.packTarget, 0, 0, this.width, this.height, buffer)
        .then(() => { this.depthReady = buffer; this.depthPending = null; }, () => { this.depthPending = null; });
    }
    if (!this.depthReady) return null;
    const ready = this.depthReady;
    this.depthReady = null;
    return ready;
  }

  // Draws the world for the game's current camera; returns RGBA rows bottom-up.
  // Draws the world into the display canvas at its current size (drawDisplay) ...
  drawDisplay(view, xyoffset, matrices = null) {
    const c = this.display;
    // The display's pixel density, capped (pixelRatioCap, default 1.5): a Retina screen in
    // fullscreen would otherwise mean a 5K-wide antialiased render every frame.
    const ratio = Math.min(globalThis.devicePixelRatio || 1, this.pixelRatioCap ?? 1.5);
    const w = Math.max(1, Math.round(c.clientWidth * ratio));
    const h = Math.max(1, Math.round(c.clientHeight * ratio));
    if (c.width !== w || c.height !== h) this.renderer.setSize(w, h, false);
    this.updateCamera(view, xyoffset);
    if (matrices && this.planet) this.syncMobys(view, matrices);
    this.renderer.setRenderTarget(null);
    this.renderer.clear();
    this.renderer.render(this.scene, this.camera);
  }

  // ... or off screen at the GS size, returning RGBA rows bottom-up.
  render(view, xyoffset, matrices = null) {
    this.updateCamera(view, xyoffset);
    if (matrices && this.planet) this.syncMobys(view, matrices);
    this.renderer.setRenderTarget(this.target);
    this.renderer.clear();
    this.renderer.render(this.scene, this.camera);
    this.renderer.readRenderTargetPixels(this.target, 0, 0, this.width, this.height, this.pixels);
    this.renderer.setRenderTarget(null);
    return this.pixels;
  }
}
