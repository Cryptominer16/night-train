# Night Train

<p align="center">
  <img src="public/icon.svg" width="128" alt="Night Train's self-authored grey locomotive icon on black" />
</p>

A local-first 2D railway-dispatch game built with TypeScript and Canvas 2D. It runs in the browser and packages for Windows through Electron and Android through Capacitor.

> This is an independent, unofficial project. It is not affiliated with, endorsed by, or sponsored by J10 or any original game publisher.

## Features

- Fixed-timestep train physics with throttle, braking, reversing, articulated carriages, curve warnings, derailments, and recovery.
- An interconnected eight-region rail world with smooth spline tracks, switches, route preview, stations, elevated crossings, passengers, economy, and progression.
- OLED-black Canvas renderer with detailed rail/sleeper mode and seamless schematic overview mode.
- Procedural Web Audio for rails, braking, switches, passenger chimes, crashes, and results.
- Windows Phone Metro-inspired UI with keyboard, mouse, touch, pinch-zoom, EN/DE localization, shop, free ride, stats, help, and persistence.
- Offline-capable Electron Windows and Capacitor Android packaging.

## Development

```bash
npm install
npm run dev
```

### Verification

```bash
npm test
npm run build
npm run test:e2e
```

The Playwright visual smoke test checks detailed gameplay, switch highlighting, and the schematic overview map.

## Packaging

### Windows

```bash
npm run build:win
```

Creates a portable executable in `release/`.

### Android

Install the repository-local JDK and Android SDK once:

```bash
./tools/install-android-toolchain.sh
```

Then build the debug APK:

```bash
npm run build:android
```

The APK is written to `android/app/build/outputs/apk/debug/app-debug.apk`.

## Controls

| Input | Action |
| --- | --- |
| `W` / Up | Increase throttle |
| `S` / Down | Brake or reverse |
| `B` / Shift | Emergency brake |
| Space / `E` | Toggle the next highlighted switch |
| Mouse wheel / `+` / `-` | Zoom |
| `M` / Tab | Toggle the overview map |
| `P` / Escape | Pause or return |
| Touch throttle / switch controls | Drive on mobile |

## Repository rights notice

This repository contains independently written TypeScript code, procedural audio, and self-authored vector/raster icon artwork. It does not include original game code, binary assets, audio, or the supplied reference screenshots. The reference material remains local and is excluded from Git.

The project currently has no open-source license. Visibility on GitHub does not grant reuse rights. Add an explicit license only after choosing the terms you want to grant.

Before commercial distribution, obtain appropriate legal advice and any rights needed for the name, visual presentation, or other potentially protected elements.
