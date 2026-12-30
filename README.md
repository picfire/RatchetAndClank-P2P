<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/title-dark.svg">
    <img src="assets/title-light.svg" alt="RatchetAndClank-P2P: Ratchet &amp; Clank in the browser, from the recovered C" height="62">
  </picture>
</p>

<p align="center">
  <img src="assets/gameplay.webp" width="720" alt="Ratchet double-jumping, running and swinging his wrench at two enemies on Veldin, played in a browser">
</p>

<p align="center">
  Ratchet &amp; Clank (2002, PlayStation 2), playing in a browser tab.<br>
  The game's own recovered C, compiled to WebAssembly. No emulator.
</p>

<p align="center">
  <a href="#play-it">Play it</a> ·
  <a href="#controls">Controls</a> ·
  <a href="#what-works">What works</a> ·
  <a href="#how-it-works">How it works</a> ·
  <a href="docs/README.md">Docs</a>
</p>

> [!WARNING]
> This repository does not include game data, executables, disc images, or proprietary toolchains.<br>
> A legitimately obtained copy of the **USA / NTSC-U** release (`SCUS_971.99`) is required.

| Title screen | Opening scene | Start page |
| :---: | :---: | :---: |
| <img src="assets/title-screen.webp" width="270" alt="The Ratchet &amp; Clank title screen over Ratchet's garage"> | <img src="assets/cutscene.webp" width="270" alt="Ratchet holding his wrench in the opening scene"> | <img src="assets/start-page.webp" width="270" alt="The start page, asking for a disc image, with the controls below"> |

<p align="center"><sub>Captured from this build in Chrome. The game and its artwork belong to their copyright holders.</sub></p>

## Play it

You need [Emscripten](https://emscripten.org), Node.js, Python 3, and an `.iso` of your own USA disc.

```sh
git clone https://github.com/picfire/RatchetAndClank-P2P.git
cd RatchetAndClank-P2P
# put your .iso in dumps/
make browser          # build the game: a few minutes the first time
make browser-serve    # serve it on this computer
```

Open <http://127.0.0.1:8777/>, choose your disc image, and play. The page reads the disc on your
computer and never uploads it, and Git ignores everything in `dumps/`.

## Controls

| Key | Button | In the game |
| :--- | :---: | :--- |
| <kbd>W</kbd> <kbd>A</kbd> <kbd>S</kbd> <kbd>D</kbd> or arrows | Left stick | Run |
| Mouse, or <kbd>I</kbd> <kbd>J</kbd> <kbd>K</kbd> <kbd>L</kbd> | Right stick | Camera. Click the picture first to use the mouse |
| <kbd>Space</kbd> or <kbd>X</kbd> | ✕ | Jump, and again in the air |
| <kbd>Z</kbd> | □ | Swing the wrench |
| <kbd>C</kbd> | ○ | Use the gadget in hand |
| <kbd>V</kbd> | △ | Hold to pick a gadget, tap to skip a HelpDesk tip |
| <kbd>Q</kbd> | L1 | Hold to look around |
| <kbd>E</kbd> | R1 | Crouch |
| <kbd>Enter</kbd> | START | Pause, or skip a movie |
| <kbd>F</kbd> | | Fullscreen |
| <kbd>P</kbd> | | Show the frame rate |

Gamepads work too.

## What works

You can start a new game and play around the first level, Veldin. It is not the whole game yet.

| Working | Not yet |
| :--- | :--- |
| Start-up, title screen and main menu | Every level after Veldin |
| Movies, with sound | Saving |
| Running, jumping, the wrench and the Bomb Glove | Sound effects |
| Enemies, HelpDesk tips and the HUD | Fog on the terrain and baked lighting |
| Music and voices | The pause screen: its picture is garbled, and ✕ inside it stops the game |
| Drawn at your screen's resolution, aiming for 60 fps | Bomb explosions, which show as a grey dome |
| | Two-player co-op |

If the game reaches code that is still missing, it stops and the page names the function. That name
is the useful part of a bug report.

## How it works

```mermaid
flowchart LR
  C["Recovered C<br>(src/)"] -- Emscripten --> W["Game code<br>(WebAssembly)"]
  I["Your disc image"] -- "read in the page" --> W
  P["Keyboard, mouse,<br>gamepad"] --> W
  W -- "models and terrain" --> G["WebGL"]
  W -- "sky, effects, HUD" --> G
  W -- "music and voices" --> A["Web Audio"]
```

- **The game decides, the browser draws.** Movement, cameras, enemies, menus and cutscenes are the
  original logic. This project writes the parts the console used to do: graphics, sound, movies,
  disc reads and the pad.
- **Nothing runs PlayStation 2 instructions.** The disc supplies data only.
- **Next** is finishing the first level, then two players on one machine, then peer-to-peer.

The stages, open problems and file map are in the
[native browser pipeline](docs/build/native-browser-pipeline.md). The day-by-day findings are in the
[history](docs/build/browser-port-history.md).

## Supported version

| Game                   | Platform      | Region       | Boot executable |
| ---------------------- | ------------- | ------------ | --------------- |
| Ratchet & Clank (2002) | PlayStation 2 | USA / NTSC-U | `SCUS_971.99`   |

Expected SHA-256 of the boot executable:

```text
e050581032e4bb3f20341307da5b69b76f1574910519155380ea771e55c3c0c9
```

Only this release is targeted; other releases and the PlayStation 3 remaster are not supported.

## The PS2 matching build

The recovered C still rebuilds the retail executable byte for byte; the browser
build does not change that. To set up the matching toolchain:

```sh
./setup.sh --iso /path/to/your-ratchet-and-clank-usa.iso
```

Windows, macOS and other options: [docs/build/building.md](docs/build/building.md#quick-setup).
Help with names, structs, data in C and docs: [CONTRIBUTING.md](CONTRIBUTING.md).
Keep the build matching retail. Do not submit game images, extracted game data,
or proprietary compiler binaries.

## Credits

- Based on the [Lombyte](https://github.com/lombyte-project/lombyte) matching decompilation of Ratchet & Clank (GPL-3.0). This repository is a modified version of it.
- [objdiff](https://github.com/encounter/objdiff) — object-level comparison.
- [splat](https://github.com/ethteck/splat) and [spimdisasm](https://github.com/Decompollaborate/spimdisasm) — executable splitting and disassembly.
- [Himuro](https://github.com/Mikompilation/Himuro) — PS2 decompilation research and reference EE-GCC toolchain work.
- [bordplate/RC1](https://github.com/bordplate/RC1) and [OpenRAC/rac1-decomp](https://github.com/OpenRAC/rac1-decomp) — reference for function logic.
- [re-rac/rerac](https://github.com/re-rac/rerac) — reference for symbols.
- [three.js](https://threejs.org) — WebGL rendering of the world.
- The PS2 reverse-engineering and decompilation communities for the tools and research that make projects like this possible.

## License

Repository code is distributed under the [GNU General Public License v3.0](LICENSE). Code reconstructed from third-party binaries belongs to its copyright holders; see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
