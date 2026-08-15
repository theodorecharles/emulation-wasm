# Emulation WASM

`emulation-wasm` is the console-emulation monorepo for NES, SNES,
PlayStation, and PlayStation 2 browser builds. Each system has a locked Docker
image identity, while `emulation-wasm` is the unified selector image.

The full name is deliberate. `emu-wasm` is shorter, but ambiguous;
`emulation-wasm` describes the repository cleanly and leaves names such as
`nes-wasm` available for the images people actually deploy.

This starts from maintained native emulator cores. It does not import another
browser emulator frontend, JavaScript UI, or prebuilt WebAssembly artifact.
The shared page, launcher, PWA, provisioning flow, persistence, responsive
canvas, fullscreen behavior, and controller connection surface come from
[`wasm-game-framework`](https://github.com/theodorecharles/wasm-game-framework).
This repository owns only console policy, native host seams, validation, and
controller mappings.

## Core choices

- NES uses [Nestopia JG](https://gitlab.com/jgemu/nestopia), an actively
  maintained Nestopia core with a small C ABI.
- SNES uses [bsnes-jg](https://gitlab.com/jgemu/bsnes), a current,
  cycle-accurate bsnes fork with the same native core ABI.
- PlayStation uses the [Mednafen JG port](https://gitlab.com/jgemu/mednafen),
  keeping the mature Mednafen PS1 core behind that ABI.
- PlayStation 2 uses [Play!](https://github.com/jpd002/Play-). Its portable
  native core is a better WebAssembly starting point than PCSX2's JIT-centric
  desktop architecture. The existing Play! browser UI and Emscripten host are
  excluded; this project will provide its own host and framework adapter.

The Jolly Good API is used as a native core boundary, not as a browser
frontend. Its versioned frame/audio/input/state interface lets the first three
systems share one Emscripten host without sharing emulator internals.

Exact repositories, tags, commits, build paths, and license files are recorded
in [source-lock.json](source-lock.json). See [docs/CORE_AUDIT.md](docs/CORE_AUDIT.md)
for the decision record, [docs/PS2_FEASIBILITY.md](docs/PS2_FEASIBILITY.md) for
the PS2 release gates, and [RUNBOOK.md](RUNBOOK.md) for milestone order.

## Runtime contract

The launch card owns controller discovery and the explicit Connect action.
The framework polls the browser Gamepad API and persists the chosen device
profile. The adapter owns the mapping from normalized physical controls to the
emulated console. Console adapters use `custom` mode and write directly to the
native virtual-pad state; they do not synthesize keyboard events.

Save RAM, memory cards, save states, emulator settings, and controller mapping
overrides live under a variant-scoped persistent filesystem. Restore completes
before a core starts, writes are debounced and periodic, and page-hide triggers
a final flush. ROM, disc-image, and firmware storage is separate from mutable
save data.

No ROM, disc image, firmware image, memory card, or save file is tracked or
included in a container image. Framework 0.9 now provides fixed firmware
provisioning plus a private selectable media library. Cartridge or disc entries
are installed atomically into `/data`, only the selected entry is cached by the
browser, and the same downstream validator runs on server upload and browser
restore. PS2 remains fail closed because multi-gigabyte media needs a range-
backed native filesystem rather than whole-file browser caching.

## Build state

The repository currently provides reproducible source locks, the variant and
image contracts, adapter-owned controller profiles, persistence paths, source
fetching, build gates, and contract tests. It intentionally refuses to publish
placeholder images.

Nestopia JG and bsnes-jg have both compiled from their locked native source to
Emscripten static archives. That proves the core/toolchain boundary for NES and
SNES; it does not claim a browser runtime. The PS1 audit reaches native
Emscripten compilation but still needs pinned Emscripten builds of FLAC,
Zstandard, and LZO plus a PS1-only source target. PS2 still needs its new native
host, random-access disc transport, and browser renderer seam.

A variant becomes image-buildable only after its native host produces both
`emulator.js` and `emulator.wasm`. The framework lock is finalized at 0.9.1,
commit `68bfbd1dbc0104084c7760e486b7437d4c7bb90e`.

```bash
npm test
npm run fetch:sources

# Reproduce the native archive milestones:
VARIANT=nes EMSDK_DIR=/path/to/emsdk npm run build:core
VARIANT=snes EMSDK_DIR=/path/to/emsdk npm run build:core

# After the native host milestone:
VARIANT=nes EMSDK_DIR=/path/to/emsdk ./scripts/build-web.sh
DOCKER_TAG=dev ./scripts/build-images.sh
```

Do not submit this browser integration or its patches to any upstream core
project.

## Projects

| System | Status | Docker image |
| --- | --- | --- |
| NES / Famicom | **Still in development** | `nes-wasm` |
| SNES / Super Famicom | **Still in development** | `snes-wasm` |
| PlayStation | **Still in development** | `ps1-wasm` |
| PlayStation 2 | **Still in development** | `ps2-wasm` |
