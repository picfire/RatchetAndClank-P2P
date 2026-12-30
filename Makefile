# RatchetAndClank-P2P — Ratchet & Clank (PS2, USA): matching decompilation and native browser port
#
# The boot ELF is recompiled and must match retail byte-for-byte (full-ELF
# SHA gate); `make overlays` proves the level overlay C function by function.
# `make iso` patches the ELF into a copy of your legally owned disc image,
# leaving the raw game data untouched.
#
# Setup: put a legally owned disc dump in dumps/ (e.g. dumps/game.iso) and
# install the toolchain (docs/build/building.md). Then run `make elf`.

.DEFAULT_GOAL := check
.PHONY: elf iso clean-iso check progress overlays format lint
.PHONY: browser browser-serve browser-test browser-tools browser-page

EMCC ?= emcc
EMCC_VERSION ?= 6.0.13-git
NODE ?= node
PORT ?= 8777
B := build/browser
WASM := --no-entry -sSTANDALONE_WASM=1 -sFILESYSTEM=0 -sERROR_ON_UNDEFINED_SYMBOLS=1
STRICT := -Wall -Wextra -Werror

# The game's own code. Rebuilt when a source changes; takes about two minutes.
PROGRAM_SOURCES := $(shell find src include browser/include browser/spike -type f -not -name '*.pyc') $(wildcard browser/*.c)
PAGE_FILES := browser/index.html $(filter-out %.test.mjs,$(wildcard browser/*.mjs))
MODULES := $(addprefix $(B)/,wad.wasm planet-wad.wasm runtime.wasm gs-raster.wasm mpeg2.wasm)

browser: browser-page ## Build the browser game from your disc image in dumps/
	@echo "Built. Now run: make browser-serve"

browser-serve: ## Serve the built game at http://127.0.0.1:8777/
	python3 browser/serve.py $(PORT)

browser-test: $(MODULES) $(B)/collision.wasm $(B)/node_modules/three ## Test the browser code; set RNC_ISO_PATH to include the checks that read the disc
	$(NODE) --test browser/*.test.mjs

browser-tools:
	@for tool in $(EMCC) $(NODE) npm python3; do command -v $$tool >/dev/null 2>&1 || { echo "$$tool is required (docs/build/native-browser-pipeline.md)" >&2; exit 1; }; done
	@version="$$($(EMCC) --version | sed -n '1s/.* //p')"; test "$$version" = "$(EMCC_VERSION)" || echo "note: tested with emcc $(EMCC_VERSION), found $$version"

build/disc/SCUS_971.99: | browser-tools
	python3 browser/extract.py

build/spike/programs.stamp: build/disc/SCUS_971.99 $(PROGRAM_SOURCES)
	browser/spike/compile-all.sh
	browser/spike/link-closure.sh FUN_0012d9d8 boot
	browser/spike/link-closure.sh FUN_00230f60,FUN_00232d00,FUN_L00_0023d028,FUN_L00_00244110,FUN_L00_00245c28,FUN_0012da28 level
	@touch $@

# Only what the page needs, so nothing left from an older build is served.
browser-page: build/spike/programs.stamp $(MODULES) $(B)/node_modules/three
	@rm -f $(B)/*.mjs $(B)/*.html
	@mkdir -p $(B)/spike
	cp $(PAGE_FILES) $(B)/
	cp browser/spike/display-list.mjs $(B)/spike/
	cp build/spike/boot.wasm $(B)/boot.wasm
	cp build/spike/level.wasm $(B)/level-program.wasm

$(B)/node_modules/three:
	@mkdir -p $(B)
	npm install --prefix $(B) --no-save --ignore-scripts --package-lock=false three@0.180.0

$(B):
	@mkdir -p $@

$(B)/wad.wasm: browser/wad.c | $(B)
	$(EMCC) -O2 $(STRICT) $< $(WASM) -sINITIAL_MEMORY=33554432 \
	  -sEXPORTED_FUNCTIONS='["_wad_reset","_wad_guards_valid","_wad_input_address","_wad_input_capacity","_wad_output_address","_wad_output_capacity","_wad_output_size","_wad_ready","_wad_decode"]' -o $@

# The same decoder with room for a whole planet.
$(B)/planet-wad.wasm: browser/wad.c | $(B)
	$(EMCC) -O2 $(STRICT) -DINPUT_LIMIT=16777216 -DOUTPUT_LIMIT=33554432 $< $(WASM) -sINITIAL_MEMORY=67108864 \
	  -sEXPORTED_FUNCTIONS='["_wad_reset","_wad_guards_valid","_wad_input_address","_wad_input_capacity","_wad_output_address","_wad_output_capacity","_wad_output_size","_wad_ready","_wad_decode"]' -o $@

$(B)/runtime.wasm: browser/runtime.c browser/runtime.h browser/disc.c browser/sky.c browser/count_vsync.c | $(B)
	$(EMCC) -O2 $(STRICT) -Wno-deprecated-non-prototype -Iinclude \
	  -c src/game/clear_scene_state_buffers.c -o $(B)/scene-reset.o
	$(EMCC) -O2 $(STRICT) -Wno-incompatible-pointer-types -Wno-unknown-attributes -Iinclude \
	  -c src/streaming/load_disc_sectors_into_global_buffer.c -o $(B)/disc-loader.o
	$(EMCC) -O2 $(STRICT) -Wno-incompatible-pointer-types -Wno-unknown-attributes -Iinclude \
	  -c src/streaming/read_file_entry_with_retry.c -o $(B)/level-header-reader.o
	$(EMCC) -O2 $(STRICT) -Iinclude $(B)/scene-reset.o $(B)/disc-loader.o $(B)/level-header-reader.o \
	  browser/count_vsync.c browser/runtime.c browser/disc.c src/world/loaders/relocate_sky_definition.c browser/sky.c $(WASM) \
	  -sEXPORTED_FUNCTIONS='["_runtime_init","_runtime_reset_scene","_runtime_guards_valid","_runtime_buffer_address","_runtime_buffer_size","_runtime_fill","_runtime_step","_runtime_frame_count","_runtime_time","_runtime_disc_reset","_runtime_disc_guards_valid","_runtime_disc_stage_address","_runtime_disc_stage_size","_runtime_disc_table_address","_runtime_disc_table_size","_runtime_disc_load","_runtime_disc_ready","_runtime_disc_entry_sector","_runtime_disc_entry_count","_runtime_disc_service_calls","_runtime_disc_level_header_sector","_runtime_disc_level_header_load","_runtime_disc_level_header_ready","_runtime_disc_level_slot_sector","_runtime_disc_level_slot_count","_runtime_disc_music_track_sector","_runtime_sky_reset","_runtime_sky_guards_valid","_runtime_sky_stage_address","_runtime_sky_capacity","_runtime_sky_ready","_runtime_sky_load"]' -o $@
	@rm -f $(B)/scene-reset.o $(B)/disc-loader.o $(B)/level-header-reader.o

$(B)/gs-raster.wasm: browser/gs-raster.c | $(B)
	$(EMCC) -O3 -mnontrapping-fptoint -msimd128 --profiling-funcs $(STRICT) $< $(WASM) -sINITIAL_MEMORY=33554432 \
	  -sEXPORTED_FUNCTIONS='["_gs_table","_gs_read_pixel","_gs_write_pixel","_gs_upload","_gs_draw","_gs_framebuffer","_gs_clut","_gs_memory","_gs_upload_buffer","_gs_out","_gs_state_address","_gs_lodk_address","_gs_vertices_address","_gs_transfer_address","_gs_pixel_count","_gs_blit_rgba","_gs_blit_z","_gs_overlay","_gs_overlay_begin","_gs_overlay_end"]' -o $@

$(B)/mpeg2.wasm: browser/mpeg2.c | $(B)
	$(EMCC) -O3 $(STRICT) $< $(WASM) -sINITIAL_MEMORY=134217728 \
	  -sEXPORTED_FUNCTIONS='["_mpeg2_input","_mpeg2_input_capacity","_mpeg2_output","_mpeg2_start","_mpeg2_next","_mpeg2_error"]' -o $@

# For the tests: the game links the same file into its level program.
$(B)/collision.wasm: browser/collision.c | $(B)
	$(EMCC) -O2 $(STRICT) -Ibrowser/include -Iinclude $< src/world/collision/probe_ground_height.c $(WASM) -sINITIAL_MEMORY=16777216 \
	  -sEXPORTED_FUNCTIONS='["_runtime_collision_reset","_runtime_collision_stage_address","_runtime_collision_capacity","_runtime_collision_load","_runtime_collision_guards_valid","_runtime_collision_cells","_runtime_collision_faces","_runtime_collision_segment","_runtime_collision_capsule","_runtime_collision_hit_position","_runtime_collision_hit_fraction","_runtime_collision_hit_material","_runtime_collision_hit_point","_runtime_collision_hit_normal","_runtime_collision_ground_height"]' -o $@

check: ## Run the public CI checks locally (tests, script parse, progress report)
	python3 scripts/test_public_tools.py -v
	python3 -m py_compile scripts/*.py scripts/lib/*.py
	python3 scripts/progress-report.py
	python3 scripts/progress-map.py
	@# Struct layout checks (src/check/*_layout_check.c), compiled with the EE compiler when present.
	@cc=tools/compilers/game-compiler; if [ -x $$cc/cc1 ]; then \
	  for f in $$(find src/check -name '*_layout_check.c' | sort); do \
	    $$cc/cpp -Iinclude $$f | $$cc/cc1 -quiet -o /dev/null || exit 1; done; \
	  echo "layout checks: OK"; else echo "layout checks: skipped (no $$cc)"; fi

format: ## Format the C sources the human-first way (scripts/format.py)
	python3 scripts/format.py

lint: ## Lint browser JavaScript and spell-check browser comments and maintained docs
	npm run lint

progress: ## After `make elf`: measure C_FUZZY and preview the report and map in build/progress/
	.venv/bin/python scripts/progress-report.py --workspace build/baseline
	.venv/bin/python scripts/progress-map.py

elf: ## Rebuild the boot ELF byte-for-byte (full baseline + SHA gate)
	scripts/verify-baseline.sh
	@ls -l build/baseline/config/us/build/SCUS_971.99

overlays: ## Build src/overlays and prove every overlay function in C against retail (docs/build/overlays.md)
	.venv/bin/python configure.py --overlays
	.venv/bin/python scripts/overlay-check.py

iso: elf ## Patch the rebuilt boot ELF into a copy of the disc image
	@iso="$$(ls dumps/*.iso 2>/dev/null | head -1)"; \
	test -n "$$iso" || { echo "no dumps/*.iso found; place a legally owned dump in dumps/" >&2; exit 1; }; \
	python3 scripts/rebuild-iso.py --iso "$$iso"

clean-iso:
	@rm -f "build/Ratchet & Clank (USA) - rebuilt.iso"
