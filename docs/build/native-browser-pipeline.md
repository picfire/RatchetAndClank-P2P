# Native Browser Pipeline

Recovered Ratchet & Clank C, compiled to WebAssembly and run in the browser with the player's own
USA disc image, then two-player peer-to-peer co-op. This page is the current state, the build and
the gates. How it got here, pass by pass, is in the [browser port history](browser-port-history.md).

## Status

| Stage | State |
| --- | --- |
| 0. Agree on scope | Done |
| 1. Compile and execute original C | Done. 2,401 of 2,422 recovered files compile |
| 2. Load local assets safely | Done |
| 3. Portable game runtime | Boot, title, main menu and Veldin run the game's own code |
| 4. Render an actual level | Veldin runs with movement, collision and the game's camera. Fog on terrain and baked lighting are missing |
| 5. Finish the single-player slice | **Current.** See the open problems below |
| 6. Local co-op | Not started |
| 7. Peer-to-peer networking | Not started |

Of the game's levels, only Veldin (level 0) has been built or run.

### Open problems

- **No sound effects.** Music, voice and movie sound play. Sound banks and driver command 0x11 are
  not implemented.
- **The pause screen** draws garbage colours, and ✕ inside it stops the game
  (`compute_local_pose`, called from `load_hand_gadget`). START resumes normally.
- **Bomb explosions** are drawn as a solid grey dome.
- **Terrain fog and baked lighting** are not drawn.
- **Saving** does not work, and no other level loads.
- **Unreached code.** Functions the game has not needed yet are left out or trap. The page names the
  function that stopped the game.
- `run_level_main_loop` calls 0x267898, the level copy of 0x2170c8, which the source names
  `register_audio_stream_callback`. The name looks wrong. Not fixed.

## Build and run

Needs [Emscripten](https://emscripten.org) (6.0.13-git is the tested version), Node.js, Python 3,
and the USA disc image in `dumps/`.

| Command | What it does |
| --- | --- |
| `make browser` | Builds the game into `build/browser`. A few minutes from nothing, seconds after a page change |
| `make browser-serve` | Serves it at <http://127.0.0.1:8777/>. `PORT=9000` picks another port |
| `make browser-test` | Runs the browser tests. Set `RNC_ISO_PATH` to include the checks that read the disc |

`make browser` works in this order:

1. [`extract.py`](../../browser/extract.py) copies the boot executable and level 0's program out of
   the disc image into `build/disc/` and checks their SHA-256. Only their data is used.
2. [`compile-all.sh`](../../browser/spike/compile-all.sh) compiles a normalized copy of `src/`. The
   recovered sources are not modified: [`normalize-sources.py`](../../browser/spike/normalize-sources.py)
   writes the copy, with the corrections listed in
   [`source-fixes.json`](../../browser/spike/source-fixes.json).
3. [`link-closure.sh`](../../browser/spike/link-closure.sh) links two programs, as on the disc: the
   boot program and Veldin's.
4. The page modules and three.js are copied beside them.

`browser/spike/` began as an experiment and kept the name; it is the program build.

## Where things are

| Part | Files |
| --- | --- |
| Page and controls | [`index.html`](../../browser/index.html), [`page.mjs`](../../browser/page.mjs) |
| Console services: pad, timing, disc, memory card, movies | [`boot-runtime.mjs`](../../browser/boot-runtime.mjs), [`services.c`](../../browser/spike/services.c) |
| 2D, sky, effects and HUD (what the game sends to the GS) | [`gs-raster.c`](../../browser/gs-raster.c), [`gs-renderer.mjs`](../../browser/gs-renderer.mjs), [`front-layer.mjs`](../../browser/front-layer.mjs) |
| World and characters in WebGL | [`world-renderer.mjs`](../../browser/world-renderer.mjs) |
| Music and voice streams | [`vag-streams.mjs`](../../browser/vag-streams.mjs), [`ps2-adpcm.mjs`](../../browser/ps2-adpcm.mjs) |
| Movies | [`pss.mjs`](../../browser/pss.mjs), [`mpeg2.c`](../../browser/mpeg2.c) |

The mission labels read from the disc are in the [mission catalog](browser-mission-catalog.md).

## Architecture

Recovered game C -> WebAssembly game code -> browser platform adapters.
Game assets come from a user-selected local USA disc image. Rendering uses a
native browser graphics backend; audio, input, storage, and file access use
browser APIs. Co-op is added to the game before WebRTC networking is added.

No PS2 emulation, MIPS instruction execution, replacement mini-game, or remote
game streaming. The ISO supplies data, not machine code for an emulator.
PS2 assembly routines needed by the port require equivalent portable source.

This is a substantial source port, not a compiler flag that makes the whole
game portable. Preserve the existing PS2 build as a separate reference path.

## Execution rules

- Select one stage and a small source-owned behavior to implement.
- Name its expected behavior and cheapest failing check before editing.
- Implement and run that check before widening scope.
- Record the command, result, remaining dependencies, and next step on this page.
- Do not advance on placeholder output, silent no-op hardware stubs, or
  unresolved symbols hidden by permissive linker options.
- If a gate is blocked, report the exact blocker. Do not switch to emulation.
- Install toolchains only with user permission; pin versions once selected.
- Do not promise dates or playability before measuring actual execution.

## Stages and gates

### 0. Agree On Scope

Deliverable: this pipeline and repository instructions.

Gate: native C-to-WebAssembly, local game assets, and no emulation are recorded.

### 1. Compile And Execute Original C

Deliverable: a separate reproducible browser build target and a small automated
smoke test compiling a real recovered C function, not a JavaScript rewrite.
Start with [approach_value.c](../../src/math/interpolation/approach_value.c).
Its dependency on `absolute_float` needs a tested portable implementation;
PS2 symbol labels and aliases must be checked against the selected compiler.

Gate: build a real `.wasm` module and execute it in a browser. Test increasing,
decreasing, clamping, and already-at-target behavior. Build failures and missing
dependencies must fail clearly. This gate proves toolchain reuse, not gameplay.

### 2. Load Local Assets Safely

Deliverable: local file selection, bounded ISO sector reads, supported-executable
checksum validation, and an asset catalog based on the actual disc formats.
Use the existing [streaming source](../../src/streaming) and extraction tools as
references, not an invented asset format. Read slices, not the entire ISO into
WebAssembly memory. Keep user-owned data out of tracked files and web uploads.

Gate: compare selected files and sectors with an independent reader. Reject
truncated, unsupported, or out-of-range data; verify cancellation and failures.
Loading an ISO is not booting the game.

### 3. Establish A Portable Game Runtime

Deliverable: port a dependency-bounded portion of the original startup/update
path. Resolve fixed-address globals, pointer assumptions, data relocation,
allocation, timing, and level-overlay symbols with explicit native C ownership.
Replace necessary PS2 assembly with tested C; compile level code as native
WebAssembly code rather than executing extracted MIPS overlays.

Gate: the selected original initialization and update slice executes repeatedly
with checked memory access and verified state. Inventory unresolved dependencies
explicitly. Do not claim full startup until its actual call path executes.

### 4. Render An Actual Level

Deliverable: decode real level assets and replace the relevant PS2 rendering
passes with a browser graphics backend. Convert required VU behavior into native
source or shaders; do not build a PS2 instruction interpreter. Integrate the
original world loading, collision, hero update, camera, and browser input paths.

Gate: one real level supports visible movement and collision with a working
camera. Verify textures, framing, resizing, and frame-time measurements with
browser screenshots and execution checks. A static model viewer does not pass.

### 5. Finish The Single-Player Vertical Slice

Deliverable: the selected level's required audio, HUD, combat, pickups, save
behavior, death/restart, and level transition services using the original logic.

Gate: demonstrate the selected level's core loop and a transition or reload;
record browser/device performance, remaining gaps, and repeatable test steps.

### 6. Implement Local Co-op

Deliverable: two independent hero contexts and inputs. Audit single-player
globals; define camera, shared world ownership, damage, death/revival, pickups,
cutscenes, saving, and level-transition behavior before replicating them.

Gate: two local players move and interact independently in the same real level.
Test both players dying, simultaneous interactions, and transition handling.
Do not treat a second controller as a second character.

### 7. Add Peer-To-Peer Networking

Deliverable: WebRTC transport, signaling, host-authoritative simulation, guest
inputs, snapshots, entity/event identities, version checks, and disconnect
handling. Choose prediction/interpolation based on measured gameplay needs.
Validate bounded messages and reject invalid state. No ISO or asset transfer.

Gate: two separate machines play the same level with independent characters;
test latency, packet loss, reconnects, and incompatible builds. Test separate
networks and document signaling and any TURN-relay requirements. A VS Code
HTTP tunnel shares the site; it does not replace these networking services.
