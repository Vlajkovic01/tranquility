# Tranquility

An Apollo Guidance Computer (AGC) emulator that runs the original Apollo 11
flight software in your browser.

Tranquility assembles the real source code that flew to the Moon in July 1969
(from [chrislgarry/Apollo-11](https://github.com/chrislgarry/Apollo-11)),
runs it on an emulated Block II AGC, and lets you work the DSKY, the
astronauts' display and keyboard, with your mouse or keyboard.

## What works (phase 1)

- **Assembler** for the original YUL/yaYUL source format. It turns
  `Luminary099` (the Lunar Module program) into a core rope that matches the
  flown rope **word for word** (36,640 words checked against the
  [Virtual AGC](https://www.ibiblio.org/apollo/) reference listing).
- **AGC emulator**: the full Block II instruction set, including extracodes,
  interrupts, editing registers, bank switching and superbanks; the timers
  TIME1–TIME6 and the scaler, with cycle-accurate instruction timing; the
  hardware watchdogs (night watchman, rupt lock, TC trap) and GOJAM restarts.
- **DSKY** in the browser: warning lamps, the green electroluminescent
  display (PROG, VERB, NOUN and three registers, with flashing), the keyboard,
  and a status bar with CPU state and simulation speed.

Things to try once it's running:

| Keys | What it does |
| --- | --- |
| `VERB 3 5 ENTR` | Lamp test: every lamp and every digit lights up |
| `VERB 1 6 NOUN 3 6 ENTR` | Mission clock: hours, minutes, hundredths of a second |
| `VERB 3 7 ENTR 0 0 ENTR` | Go to program 00 (idle) |
| `RSET` | Clear the RESTART and OPR ERR lamps |

Keyboard shortcuts: digits, `V` VERB, `N` NOUN, `+`/`-`, `Enter` ENTR,
`Backspace` CLR, `P` PRO, `R` RSET, `K` KEY REL.

## Running it

You need Node.js 22.18 or newer (it runs the TypeScript tools directly).

```bash
npm install
npm run dev      # assembles the rope and starts a local server
npm test         # assembler, boot and DSKY tests
npm run build    # static site in dist/
```

The site is plain static files, so `dist/` can be served from anywhere. The
CI workflow (`.github/workflows/ci.yml`) runs the tests and the build on every
push and pull request. Pushes to `main` are published with GitHub Pages only
when the tests pass, once Pages is set to use GitHub Actions in the repository
settings.

## How it fits together

```
agc-source/          original AGC source (public domain), see its README
src/asm/             assembler: source text -> core rope (36 banks x 1024 words)
src/agc/             the computer: CPU, memory, timers, interrupts, I/O channels
src/dsky/            DSKY logic (dsky.ts) and its browser view (view.ts)
src/main.ts          browser app: loads the rope, runs the clock, draws the DSKY
scripts/build-rope.ts  assembles agc-source/<program> into public/ropes/
test/                node --test suites
```

The CPU knows nothing about the DSKY or the spacecraft. Everything outside the
computer talks to it the way the real hardware did: through I/O channels,
counter registers (for example the PIPA accelerometers and the CDU angles)
and interrupt requests. New hardware models plug in the same way the DSKY does.

## Roadmap

1. **Phase 1 (done):** assembler, AGC emulator, DSKY, running Luminary099.
2. **Phase 2:** lunar landing physics (LM dynamics, descent engine, IMU and
   landing radar feeding the AGC's counters and channels) and a trajectory
   view, so programs P63–P66 can fly a landing.
3. **Phase 3:** Comanche055, the Command Module program, and the full
   Earth–Moon–Earth flight.

## Tests

- `test/assembler.test.ts`: Luminary099 assembles with no errors and matches
  the Virtual AGC reference rope (downloaded on first run and cached in
  `.cache/`).
- `test/emulator.test.ts`: Luminary099 boots and runs without hardware
  alarms; `V35E` lights every lamp and digit; `V16N36E` shows a clock that
  advances in step with simulated time.

## Credits

The AGC software was written at the MIT Instrumentation Laboratory for NASA and
is in the public domain. The transcription of the printed listings is the work
of the Virtual AGC project and its volunteers. Their yaYUL assembler and yaAGC
emulator were the reference for how the original assembler and the hardware
behave; Tranquility is a separate implementation in TypeScript.
