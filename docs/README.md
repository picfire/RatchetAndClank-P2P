# Docs

This fork runs Ratchet & Clank in the browser by compiling the recovered C to
WebAssembly, with two-player P2P co-op as the later goal. What works and what is
open: [native browser pipeline](build/native-browser-pipeline.md).

Three folders: `build/` (setup, building, progress), `contributing/` (how to
clean up C) and `game/` (notes on how parts of the game work).

Start with [build/building.md](build/building.md), then
[CONTRIBUTING.md](../CONTRIBUTING.md).

| Page                                                                     | Read it when                                   |
| :----------------------------------------------------------------------- | :--------------------------------------------- |
| [build/building.md](build/building.md)                                   | setting up the toolchain, `make` targets       |
| [build/native-browser-pipeline.md](build/native-browser-pipeline.md)     | building or changing the browser game          |
| [build/browser-port-history.md](build/browser-port-history.md)           | looking up how the browser port got here       |
| [build/browser-mission-catalog.md](build/browser-mission-catalog.md)     | the mission labels on the disc                 |
| [build/overlays.md](build/overlays.md)                                   | working on level code                          |
| [build/progress.md](build/progress.md)                                   | what C_EXACT, C_FUZZY and the map count        |
| [contributing/code-cleanup.md](contributing/code-cleanup.md)             | naming, structs, data, moving files            |
| [contributing/commit-messages.md](contributing/commit-messages.md)       | writing a commit message                       |
| [contributing/decompilation-tips.md](contributing/decompilation-tips.md) | getting a function to match                    |
| [game/audio-voices.md](game/audio-voices.md)                             | sound voice allocation                         |
| [game/engine-source-layout.md](game/engine-source-layout.md)             | the original engine's source files and modules |
| [game/menu-stream-buffers.md](game/menu-stream-buffers.md)               | the menu stream buffer pool                    |
| [game/moby-selector-scratch-path.md](game/moby-selector-scratch-path.md) | the moby selector to scratch transform         |
| [game/occlusion.md](game/occlusion.md)                                   | the visibility mask                            |
| [game/point-lights.md](game/point-lights.md)                             | point-light links to ties, tfrags and shrubs   |
| [game/stash.md](game/stash.md)                                           | IOP stash transfers                            |
| [game/vu1-chain.md](game/vu1-chain.md)                                   | VU1 packets and the VIF1 DMA path              |
