// Block II Apollo Guidance Computer.
//
// The emulator runs one memory cycle time (MCT, 11.72 µs) per call to
// `cycle()`. Instructions take one or more MCTs; the hardware timers
// (TIME1..TIME6), the scaler and the watchdog alarms advance on every MCT,
// exactly as on the real machine. Peripherals (the DSKY now, the IMU and the
// spacecraft in later phases) talk to the CPU only through I/O channels,
// counter registers and interrupt requests, so they can be added without
// touching this file.
//
// Behaviour follows the AGC hardware documentation (Blair-Smith's
// "AGC4 Memo #9", Savage & Drake's "AGC Information Series") and the Virtual
// AGC project's yaAGC emulator, which was the reference for edge cases.

import {
  AGC_M0, AGC_M1, AGC_P0, AGC_P1, addSP16, agc2cpu, agc2cpu2, cpu2agc, cpu2agc2, dabs, decentToSp,
  negateSP, odabs, overflowCorrected, signExtend, spToDecent, valueOverflowed,
} from './arith.ts';

/** MCTs per second: the AGC's 1.024 MHz clock divided by 12. */
export const MCT_PER_SECOND = Math.floor((1024000 + 6) / 12);

// Central and special registers (erasable addresses).
export const REG = {
  A: 0, L: 1, Q: 2, EB: 3, FB: 4, Z: 5, BB: 6, ZERO: 7,
  ARUPT: 0o10, LRUPT: 0o11, QRUPT: 0o12, ZRUPT: 0o15, BBRUPT: 0o16, BRUPT: 0o17,
  CYR: 0o20, SR: 0o21, CYL: 0o22, EDOP: 0o23,
  TIME2: 0o24, TIME1: 0o25, TIME3: 0o26, TIME4: 0o27, TIME5: 0o30, TIME6: 0o31,
  CDUX: 0o32, CDUY: 0o33, CDUZ: 0o34, OPTY: 0o35, OPTX: 0o36,
  PIPAX: 0o37, PIPAY: 0o40, PIPAZ: 0o41,
} as const;

/** Interrupt numbers; vector address is 04000 + 4 * n. */
export const RUPT = {
  T6: 1, T5: 2, T3: 3, T4: 4, KEY1: 5, KEY2: 6, UPLINK: 7, DOWNLINK: 8, RADAR: 9, HAND: 10,
} as const;

const REG16 = 3; // addresses below this are 16-bit registers (A, L, Q)
const SCALER_OVERFLOW = 80;
const SCALER_DIVIDER = 3;
const FIXED_BASE = 0o4000; // fixed memory starts here in the unified memory array

// Extra MCTs taken by each instruction, indexed by its top 5 bits.
const INSTRUCTION_TIMING = [0, 0, 0, 0, 1, 0, 0, 0, 2, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 2, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1];
const EXTRACODE_TIMING = [1, 1, 1, 1, 5, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 2, 2, 2, 2, 1, 1, 1, 1, 1, 0, 0, 0, 2, 2, 2, 2];

export const CH77 = { PARITY_FAIL: 0o1, TC_TRAP: 0o4, RUPT_LOCK: 0o10, NIGHT_WATCHMAN: 0o20 } as const;

export type ChannelListener = (channel: number, value: number) => void;

/** 1's-complement +1 for counters; returns true on overflow. */
function pinc(m: Int32Array, i: number): boolean {
  let v = m[i] & 0o77777;
  if (v === 0o37777) {
    m[i] = AGC_P0;
    return true;
  }
  v = (v + 1) & 0o77777;
  if (v === AGC_P0) v++;
  m[i] = v;
  return false;
}

export class Agc {
  /**
   * Unified memory: erasable words at 0..03777 (8 banks of 256), fixed words
   * from 04000 on (36 banks of 1024). Adjacent indices are adjacent words,
   * which double-precision instructions rely on.
   */
  readonly mem = new Int32Array(FIXED_BASE + 0o44 * 0o2000);
  /** I/O channels 0..0777 (15-bit values). */
  readonly channels = new Int32Array(0o1000);
  /** Pending interrupt requests, indexed by RUPT number. */
  readonly rupts = new Uint8Array(11);

  /** Total MCTs executed since power-on. */
  cycles = 0;
  restartLight = false;
  /** Number of GOJAM restarts (hardware alarms) since power-on. */
  restarts = 0;
  lastAlarm = '';

  private listeners: ChannelListener[] = [];
  private nextZ = 0;
  private extraCode = false;
  private indexValue = 0;
  private substituteInstruction = false;
  private inIsr = false;
  private allowInterrupt = true;
  private pendFlag = false;
  private pendDelay = 0;
  private extraDelay = 0;
  private scalerCounter = 0;
  private nightWatchman = false;
  private nightWatchmanTripped = false;
  private ruptLock = false;
  private noRupt = false;
  private tcTrap = false;
  private noTc = false;
  private tookBZF = false;
  private tookBZMF = false;
  private downlink = 0;
  private downruptTime = -1;
  private trap31A = false;
  private trap31B = false;
  private trap32 = false;
  private radarGateCounter = 0;
  /** Superbank bit and friends, as last written to channel 7. */
  private outputChannel7 = 0;

  constructor(rope: Uint16Array) {
    if (rope.length !== 0o44 * 0o2000) throw new Error('A core rope has 36 banks of 1024 words.');
    this.mem.set(rope, FIXED_BASE);
    this.reset();
  }

  /** Power-on state. */
  reset(): void {
    this.mem.fill(0, 0, FIXED_BASE);
    this.channels.fill(0);
    this.channels[0o30] = 0o37777;
    this.channels[0o31] = 0o77777;
    this.channels[0o32] = 0o77777;
    this.channels[0o33] = 0o77777;
    this.rupts.fill(0);
    this.mem[REG.Z] = 0o4000;
    this.cycles = 0;
    this.restarts = 0;
    this.restartLight = false;
    this.nextZ = 0;
    this.extraCode = false;
    this.indexValue = 0;
    this.substituteInstruction = false;
    this.inIsr = false;
    this.allowInterrupt = true;
    this.pendFlag = false;
    this.pendDelay = 0;
    this.extraDelay = 0;
    this.scalerCounter = 0;
    this.nightWatchman = this.nightWatchmanTripped = false;
    this.ruptLock = this.noRupt = this.tcTrap = this.noTc = false;
    this.tookBZF = this.tookBZMF = false;
    this.downlink = 0;
    this.downruptTime = -1;
    this.trap31A = this.trap31B = this.trap32 = false;
    this.radarGateCounter = 0;
    this.outputChannel7 = 0;
  }

  /** Be told about every value the CPU writes to an output channel. */
  onChannelWrite(listener: ChannelListener): void {
    this.listeners.push(listener);
  }

  get z(): number { return this.mem[REG.Z]; }
  get inInterrupt(): boolean { return this.inIsr; }
  get interruptsEnabled(): boolean { return this.allowInterrupt; }

  /** Write an input channel from outside the CPU (switches, keys, sensors). */
  setInput(channel: number, value: number): void {
    this.channels[channel] = value & 0o77777;
  }

  requestInterrupt(n: number): void {
    this.rupts[n] = 1;
  }

  /** Run `n` MCTs. */
  run(n: number): void {
    for (let i = 0; i < n; i++) this.cycle();
  }

  // ------------------------------------------------------------- channels

  private readIO(address: number): number {
    if (address === REG.L || address === REG.Q) return this.mem[address];
    return this.channels[address];
  }

  private writeIO(address: number, value: number): void {
    value &= 0o77777;
    if (address === REG.L || address === REG.Q) this.mem[address] = value;
    if ((address === 0o15 || address === 0o16) && value === 0o22) this.restartLight = false;
    else if (address === 0o33) value = (this.channels[address] & 0o76000) | (value & 0o1777);
    this.channels[address] = value;
  }

  /** An output by the CPU itself (WRITE, WAND, WOR, GOJAM). */
  private cpuWriteIO(address: number, value: number): void {
    if (address === 0o13) {
      // Arm the hand-controller traps; the arming bits can't be read back.
      if (value & 0o4000) this.trap31A = true;
      if (value & 0o10000) this.trap31B = true;
      if (value & 0o20000) this.trap32 = true;
      value &= 0o43777;
    }
    if (address === 0o33) {
      // Writing channel 33 resets its latched bits 11..15.
      this.channels[0o33] |= 0o76000;
      value = this.channels[0o33];
    } else if (address === 0o77) {
      value = this.nightWatchmanTripped ? CH77.NIGHT_WATCHMAN : 0;
    } else if (address === 0o11 && (value & 0o1000)) {
      this.restartLight = false;
    } else if (address === 7) {
      value &= 0o160;
      this.outputChannel7 = value;
    }
    this.writeIO(address, value);
    for (const l of this.listeners) l(address, value & 0o77777);
    // DOWNRUPT comes 20 ms after both downlink words have been loaded.
    if (address === 0o34) this.downlink |= 1;
    else if (address === 0o35) this.downlink |= 2;
    if (this.downlink === 3) {
      this.downruptTime = this.cycles + Math.floor(MCT_PER_SECOND / 50);
      this.downlink = 0;
    }
  }

  // --------------------------------------------------------------- memory

  /** Translate a 12-bit address into an index in `mem`, applying banking. */
  private find(address12: number): number {
    address12 &= 0o7777;
    if (address12 === 0o67) this.nightWatchman = false; // NEWJOB was looked at
    if (address12 < 0o1400) return address12;
    if (address12 < 0o2000) return ((this.mem[REG.EB] >> 8) & 7) * 0o400 + (address12 & 0o377);
    let bank: number;
    if (address12 < 0o4000) {
      bank = (this.mem[REG.FB] >> 10) & 0o37;
      if ((bank & 0o30) === 0o30 && (this.outputChannel7 & 0o100)) bank += 0o10;
    } else if (address12 < 0o6000) bank = 2;
    else bank = 3;
    return FIXED_BASE + bank * 0o2000 + (address12 & 0o1777);
  }

  /** Store into erasable memory, applying the editing registers. Fixed memory ignores writes. */
  private assign(p: number, value: number): void {
    if (p < 0 || p >= FIXED_BASE) return;
    if (p < 0o400) {
      switch (p) {
        case REG.Z: this.nextZ = value; break;
        case REG.CYR:
          value &= 0o77777;
          value = (value & 1) ? (value >> 1) | 0o40000 : value >> 1;
          break;
        case REG.SR:
          value &= 0o77777;
          value = (value & 0o40000) ? (value >> 1) | 0o40000 : value >> 1;
          break;
        case REG.CYL:
          value &= 0o77777;
          value = (value & 0o40000) ? (value << 1) + 1 : value << 1;
          break;
        case REG.EDOP:
          value = ((value & 0o77777) >> 7) & 0o177;
          break;
        case REG.ZERO: value = AGC_P0; break;
      }
      this.mem[p] = p >= REG16 ? value & 0o77777 : value & 0o177777;
    } else {
      this.mem[p] = value & 0o77777;
    }
  }

  /** Direct register write (the C "c(reg) = value" of the hardware docs). */
  private setReg(r: number, value: number): void {
    this.mem[r] = value & 0o177777;
  }

  // ----------------------------------------------------------- counters

  private counterOverflow(address10: number, sum: number): void {
    if (valueOverflowed(sum) === AGC_P0) return;
    if (address10 === REG.TIME1) pinc(this.mem, REG.TIME2);
    else if (address10 === REG.TIME5) this.rupts[RUPT.T5] = 1;
    else if (address10 === REG.TIME3) this.rupts[RUPT.T3] = 1;
    else if (address10 === REG.TIME4) this.rupts[RUPT.T4] = 1;
  }

  /** Diminish-increment of TIME6; returns true when it reached zero. */
  private dincTime6(): boolean {
    const v = this.mem[REG.TIME6] & 0o77777;
    if (v === AGC_P0 || v === AGC_M0) return true;
    if (v & 0o40000) this.mem[REG.TIME6] = addSP16(signExtend(v), signExtend(AGC_P1)) & 0o77777;
    else this.mem[REG.TIME6] = addSP16(signExtend(v), signExtend(AGC_M1)) & 0o77777;
    return false;
  }

  // ------------------------------------------------------------- the clock

  /** Advance the scaler; returns true if this MCT was used up by counters. */
  private tickScaler(): boolean {
    let busy = false;
    while (this.scalerCounter >= SCALER_OVERFLOW) {
      this.scalerCounter -= SCALER_OVERFLOW;
      let alarm = '';
      let s = this.channels[4] + 1;
      if (s === 0o40000) {
        s = 0;
        this.channels[3] = (this.channels[3] + 1) & 0o37777;
      }
      this.channels[4] = s;

      // Night watchman: NEWJOB (address 67) must be looked at every 1.28 s.
      if ((s & 0o7777) === 0o4000) {
        this.nightWatchman = true;
      } else if ((s & 0o7777) === 0) {
        if (this.nightWatchman) {
          alarm = 'Night watchman';
          this.channels[0o77] |= CH77.NIGHT_WATCHMAN;
          this.nightWatchmanTripped = true;
        } else {
          this.nightWatchmanTripped = false;
        }
      }
      // Rupt lock: neither stuck in nor kept out of interrupts for too long.
      if ((s & 0o777) === 0o400) {
        this.ruptLock = true;
        this.noRupt = true;
      } else if ((this.ruptLock || this.noRupt) && (s & 0o777) === 0o300) {
        alarm = 'Rupt lock';
        this.channels[0o77] |= CH77.RUPT_LOCK;
      }
      // TC trap: neither looping on TC alone nor never executing one.
      if ((s & 0o37) === 0o20) {
        this.tcTrap = true;
        this.noTc = true;
      } else if ((this.tcTrap || this.noTc) && (s & 0o37) === 0) {
        alarm = 'TC trap';
        this.channels[0o77] |= CH77.TC_TRAP;
      }

      // Timers, 100 Hz each, staggered across the 10 ms period.
      if ((s & 0o37) === 0o20) {
        this.extraDelay++;
        if (pinc(this.mem, REG.TIME1)) {
          this.extraDelay++;
          pinc(this.mem, REG.TIME2);
        }
        this.extraDelay++;
        if (pinc(this.mem, REG.TIME3)) this.rupts[RUPT.T3] = 1;
      }
      if ((s & 0o37) === 0) {
        this.extraDelay++;
        if (pinc(this.mem, REG.TIME5)) this.rupts[RUPT.T5] = 1;
        if (this.channels[0o13] & 0o10) this.radarGateCounter++;
      }
      if ((s & 0o37) === 0o10) {
        this.extraDelay++;
        if (pinc(this.mem, REG.TIME4)) this.rupts[RUPT.T4] = 1;
      }
      // TIME6 counts down at 1600 Hz while enabled by channel 13 bit 15.
      if ((this.channels[0o13] & 0o40000) && (s & 1)) {
        this.extraDelay++;
        if (this.dincTime6()) {
          this.rupts[RUPT.T6] = 1;
          this.cpuWriteIO(0o13, this.channels[0o13] & 0o37777);
        }
      }
      // Hand controller and thrust/translation traps.
      if (this.trap31A && (this.channels[0o31] & 0o77) !== 0o77) {
        this.trap31A = false;
        this.rupts[RUPT.HAND] = 1;
      }
      if (this.trap31B && (this.channels[0o31] & 0o7700) !== 0o7700) {
        this.trap31B = false;
        this.rupts[RUPT.HAND] = 1;
      }
      if (this.trap32 && (this.channels[0o32] & 0o1777) !== 0o1777) {
        this.trap32 = false;
        this.rupts[RUPT.HAND] = 1;
      }
      // Radar: a reading is ready 9 TIME5 ticks after it was requested.
      if (this.radarGateCounter === 9 && (s & 0o37) === 0o36) {
        this.radarGateCounter = 0;
        this.channels[0o13] &= ~0o10;
        this.rupts[RUPT.RADAR] = 1;
      }

      if (alarm) this.gojam(alarm);
      if (this.extraDelay) {
        this.extraDelay--;
        busy = true;
      }
    }
    return busy;
  }

  /** Hardware restart: what the AGC does on a watchdog alarm. */
  private gojam(reason: string): void {
    this.lastAlarm = reason;
    this.restarts++;
    this.extraDelay += 2;
    this.mem[REG.Q] = this.mem[REG.Z];
    this.mem[REG.Z] = 0o4000;
    this.inIsr = false;
    this.allowInterrupt = true;
    this.trap31A = this.trap31B = this.trap32 = false;
    this.rupts.fill(0);
    for (const ch of [0o5, 0o6, 0o10, 0o11, 0o12, 0o13, 0o14]) this.cpuWriteIO(ch, 0);
    this.channels[0o33] |= 0o2000;
    this.cpuWriteIO(0o34, 0);
    this.cpuWriteIO(0o35, 0);
    this.downruptTime = -1;
    this.indexValue = AGC_P0;
    this.extraCode = false;
    this.substituteInstruction = false;
    this.pendFlag = false;
    this.pendDelay = 0;
    this.tookBZF = this.tookBZMF = false;
    this.restartLight = true;
  }

  // ------------------------------------------------------------ execution

  /** Execute one memory cycle time. */
  cycle(): void {
    if (this.downruptTime >= 0 && this.cycles >= this.downruptTime) {
      this.rupts[RUPT.DOWNLINK] = 1;
      this.downruptTime = -1;
    }
    if (this.cycles === 0) this.restartLight = true;
    this.cycles++;
    this.scalerCounter += SCALER_DIVIDER;

    if (this.extraDelay) {
      this.extraDelay--;
      return;
    }
    if (this.pendFlag && this.pendDelay > 0) {
      this.pendDelay--;
      return;
    }
    if (this.tickScaler()) return;
    this.execute();
  }

  private execute(): void {
    const m = this.mem;
    let executedTC = false;
    let tcTransient = false;
    let justTookBZF = false;
    let justTookBZMF = false;
    let keepExtraCode = false;

    const currentEB = m[REG.EB];
    const currentFB = m[REG.FB];
    const currentBB = m[REG.BB];
    let acc = m[REG.A] & 0o177777;
    const overflow = valueOverflowed(acc) !== AGC_P0;
    const pc = m[REG.Z] & 0o7777;
    let where = this.find(pc);

    let instruction = this.substituteInstruction
      ? m[REG.BRUPT]
      : overflowCorrected(addSP16(signExtend(this.indexValue), signExtend(m[where])));
    instruction &= 0o77777;
    let ext = instruction >> 9;
    if (this.extraCode) ext |= 0o100;
    const quarterCode = instruction & ~0o1777;
    const a12 = instruction & 0o7777;
    const a10 = instruction & 0o1777;
    const a9 = instruction & 0o777;

    // Interrupts are taken between instructions, when nothing forbids it.
    if ((!this.inIsr && this.allowInterrupt && !this.extraCode && !this.pendFlag && !overflow &&
      instruction !== 3 && instruction !== 4 && instruction !== 6) || ext === 0o107) {
      let taken = false;
      for (let i = 1; i <= 10; i++) {
        if (this.rupts[i]) {
          this.rupts[i] = 0;
          this.nextZ = 0o4000 + 4 * i;
          taken = true;
          break;
        }
      }
      if (!taken && ext === 0o107) { // EDRUPT
        this.nextZ = 0;
        taken = true;
      }
      if (taken) {
        m[REG.ZRUPT] = pc + 1;
        m[REG.BRUPT] = instruction;
        this.extraCode = false;
        this.indexValue = AGC_P0;
        this.substituteInstruction = false;
        this.inIsr = true;
        this.extraDelay++;
        this.finish(currentEB, currentFB, currentBB, false, false, false, false, false);
        return;
      }
    }

    // Multi-MCT instructions wait out their extra cycles before acting.
    if (!this.pendFlag) {
      const t = (this.extraCode ? EXTRACODE_TIMING : INSTRUCTION_TIMING)[quarterCode >> 10];
      if (t) {
        this.pendFlag = true;
        this.pendDelay = t - 1;
        return;
      }
    } else {
      this.pendFlag = false;
    }

    this.indexValue = AGC_P0;
    this.substituteInstruction = false;
    this.nextZ = 1 + m[REG.Z];
    m[REG.Z] = this.nextZ;
    if (this.tookBZF && !(ext === 0 && a12 === 6)) tcTransient = true;

    switch (ext) {
      case 0o0: case 0o1: case 0o2: case 0o3: case 0o4: case 0o5: case 0o6: case 0o7: // TC
        if (a12 === 3) { // RELINT
          this.allowInterrupt = true;
          if (this.tookBZF || this.tookBZMF) tcTransient = true;
        } else if (a12 === 4) { // INHINT
          this.allowInterrupt = false;
          if (this.tookBZF || this.tookBZMF) tcTransient = true;
        } else if (a12 === 6) { // EXTEND
          this.extraCode = true;
          keepExtraCode = true;
        } else {
          if (a12 !== REG.Q) this.setReg(REG.Q, this.nextZ);
          this.nextZ = a12;
          executedTC = true;
        }
        break;

      case 0o10: case 0o11: { // CCS
        let operand: number;
        let k = 0;
        if (a10 < REG16) {
          k = m[a10] & 0o177777;
          operand = overflowCorrected(k);
          this.setReg(REG.A, odabs(k));
        } else {
          where = this.find(a10);
          operand = m[where] & 0o77777;
          this.setReg(REG.A, dabs(operand));
          this.assign(where, operand);
        }
        if (a10 < REG16 && valueOverflowed(k) === AGC_P1) this.nextZ += 0;
        else if (a10 < REG16 && valueOverflowed(k) === AGC_M1) this.nextZ += 2;
        else if (operand === AGC_P0) this.nextZ += 1;
        else if (operand === AGC_M0) this.nextZ += 3;
        else if (operand & 0o40000) this.nextZ += 2;
        break;
      }

      case 0o12: case 0o13: case 0o14: case 0o15: case 0o16: case 0o17: // TCF
        this.nextZ = a12;
        executedTC = true;
        break;

      case 0o20: case 0o21: { // DAS
        let lsw: number;
        let msw: number;
        if (a10 === REG.L) { // DDOUBL
          lsw = addSP16(m[REG.L] & 0o177777, m[REG.L] & 0o177777);
          msw = addSP16(acc, acc);
          if ((lsw & 0o140000) === 0o40000) msw = addSP16(msw, AGC_P1);
          else if ((lsw & 0o140000) === 0o100000) msw = addSP16(msw, signExtend(AGC_M1));
          lsw = overflowCorrected(lsw);
          this.setReg(REG.A, msw);
          this.setReg(REG.L, signExtend(lsw));
          break;
        }
        where = this.find(a10);
        lsw = addSP16(m[REG.L] & 0o177777, a10 < REG16 ? m[a10] & 0o177777 : signExtend(m[where]));
        msw = addSP16(acc, a10 < REG16 + 1 ? m[a10 - 1] & 0o177777 : signExtend(m[where - 1]));
        if ((lsw & 0o140000) === 0o40000) msw = addSP16(msw, AGC_P1);
        else if ((lsw & 0o140000) === 0o100000) msw = addSP16(msw, signExtend(AGC_M1));
        lsw = overflowCorrected(lsw);
        if ((msw & 0o140000) === 0o100000) this.setReg(REG.A, signExtend(AGC_M1));
        else if ((msw & 0o140000) === 0o40000) this.setReg(REG.A, AGC_P1);
        else this.setReg(REG.A, AGC_P0);
        this.setReg(REG.L, AGC_P0);
        if (a10 < REG16) this.setReg(a10, signExtend(lsw));
        else this.assign(where, lsw);
        if (a10 < REG16 + 1) this.setReg(a10 - 1, msw);
        else this.assign(where - 1, overflowCorrected(msw));
        break;
      }

      case 0o22: case 0o23: // LXCH
        if (a10 === REG.L) break;
        if (a10 === REG.ZERO) this.setReg(REG.L, AGC_P0);
        else if (a10 < REG16) {
          const t = m[REG.L];
          this.setReg(REG.L, m[a10]);
          this.setReg(a10, t);
        } else {
          where = this.find(a10);
          const t = m[where];
          this.assign(where, overflowCorrected(m[REG.L] & 0o177777));
          this.setReg(REG.L, signExtend(t));
        }
        break;

      case 0o24: case 0o25: { // INCR
        where = this.find(a10);
        if (a10 < REG16) this.setReg(a10, addSP16(AGC_P1, m[a10] & 0o177777));
        else {
          const sum = addSP16(AGC_P1, signExtend(m[where]));
          this.assign(where, overflowCorrected(sum));
          this.counterOverflow(a10, sum);
        }
        break;
      }

      case 0o26: case 0o27: // ADS
        where = this.find(a10);
        if (a10 === REG.A) acc = addSP16(acc, acc);
        else if (a10 < REG16) acc = addSP16(acc, m[a10] & 0o177777);
        else acc = addSP16(acc, signExtend(m[where]));
        this.setReg(REG.A, acc);
        if (a10 === REG.A) { /* already done */ } else if (a10 < REG16) this.setReg(a10, acc);
        else this.assign(where, overflowCorrected(acc));
        break;

      case 0o30: case 0o31: case 0o32: case 0o33: case 0o34: case 0o35: case 0o36: case 0o37: // CA
        if (a12 === REG.A) break;
        if (a12 < REG16) {
          this.setReg(REG.A, m[a12]);
          break;
        }
        where = this.find(a12);
        this.setReg(REG.A, signExtend(m[where]));
        this.assign(where, m[where]);
        break;

      case 0o40: case 0o41: case 0o42: case 0o43: case 0o44: case 0o45: case 0o46: case 0o47: // CS
        tcTransient = true;
        if (a12 === REG.A) {
          this.setReg(REG.A, ~acc);
          break;
        }
        if (a12 < REG16) {
          this.setReg(REG.A, ~m[a12]);
          break;
        }
        where = this.find(a12);
        this.setReg(REG.A, signExtend(negateSP(m[where])));
        this.assign(where, m[where]);
        break;

      case 0o50: case 0o51: // INDEX
        if (a10 === 0o17) {
          this.resume();
          break;
        }
        if (a10 < REG16) this.indexValue = overflowCorrected(m[a10] & 0o177777);
        else this.indexValue = m[this.find(a10)];
        break;

      case 0o150: case 0o151: case 0o152: case 0o153: case 0o154: case 0o155: case 0o156: case 0o157: // INDEX (extended)
        if (a12 === 0o17 << 1) {
          this.resume();
        } else {
          if (a12 < REG16) this.indexValue = overflowCorrected(m[a12] & 0o177777);
          else this.indexValue = m[this.find(a12)];
          keepExtraCode = true;
        }
        break;

      case 0o52: case 0o53: { // DXCH
        tcTransient = true;
        if (a10 === REG.L) {
          this.setReg(REG.L, signExtend(overflowCorrected(m[REG.L] & 0o177777)));
          break;
        }
        where = this.find(a10);
        if (a10 < REG16) {
          const t = m[a10];
          this.setReg(a10, m[REG.L]);
          this.setReg(REG.L, t);
        } else {
          const t = signExtend(m[where]);
          this.assign(where, overflowCorrected(m[REG.L] & 0o177777));
          this.setReg(REG.L, t);
        }
        this.setReg(REG.L, signExtend(overflowCorrected(m[REG.L] & 0o177777)));
        if (a10 < REG16 + 1) {
          const t = m[a10 - 1];
          this.setReg(a10 - 1, m[REG.A]);
          this.setReg(REG.A, t);
        } else {
          const t = signExtend(m[where - 1]);
          this.assign(where - 1, overflowCorrected(m[REG.A] & 0o177777));
          this.setReg(REG.A, t);
        }
        break;
      }

      case 0o54: case 0o55: // TS
        tcTransient = true;
        if (a10 === REG.A) { // OVSK
          if (overflow) this.nextZ += AGC_P1;
        } else if (a10 === REG.Z) { // TCAA
          this.nextZ = acc & 0o77777;
          if (overflow) this.setReg(REG.A, signExtend(valueOverflowed(acc)));
        } else {
          where = this.find(a10);
          if (a10 < REG16) this.setReg(a10, acc);
          else this.assign(where, overflowCorrected(acc));
          if (overflow) {
            this.setReg(REG.A, signExtend(valueOverflowed(acc)));
            this.nextZ += AGC_P1;
          }
        }
        break;

      case 0o56: case 0o57: // XCH
        tcTransient = true;
        if (a10 === REG.A) break;
        if (a10 < REG16) {
          this.setReg(REG.A, m[a10]);
          this.setReg(a10, acc);
          break;
        }
        where = this.find(a10);
        this.setReg(REG.A, signExtend(m[where]));
        this.assign(where, overflowCorrected(acc));
        break;

      case 0o60: case 0o61: case 0o62: case 0o63: case 0o64: case 0o65: case 0o66: case 0o67: // AD
        if (a12 === REG.A) acc = addSP16(acc, acc);
        else if (a12 < REG16) acc = addSP16(acc, m[a12] & 0o177777);
        else {
          where = this.find(a12);
          acc = addSP16(acc, signExtend(m[where]));
          this.assign(where, m[where]);
        }
        this.setReg(REG.A, acc);
        break;

      case 0o70: case 0o71: case 0o72: case 0o73: case 0o74: case 0o75: case 0o76: case 0o77: // MASK
        if (a12 < REG16) this.setReg(REG.A, acc & m[a12]);
        else {
          const a = overflowCorrected(acc);
          this.setReg(REG.A, signExtend(a & m[this.find(a12)]));
        }
        break;

      case 0o100: // READ
        if (a9 === REG.L || a9 === REG.Q) this.setReg(REG.A, m[a9]);
        else this.setReg(REG.A, signExtend(this.readIO(a9)));
        break;
      case 0o101: // WRITE
        if (a9 === REG.L || a9 === REG.Q) this.setReg(a9, acc);
        else this.cpuWriteIO(a9, overflowCorrected(acc));
        break;
      case 0o102: // RAND
        if (a9 === REG.L || a9 === REG.Q) this.setReg(REG.A, acc & m[a9]);
        else this.setReg(REG.A, signExtend(overflowCorrected(acc) & this.readIO(a9)));
        break;
      case 0o103: // WAND
        if (a9 === REG.L || a9 === REG.Q) {
          const v = acc & m[a9];
          this.setReg(a9, v);
          this.setReg(REG.A, v);
        } else {
          const v = overflowCorrected(acc) & this.readIO(a9);
          this.cpuWriteIO(a9, v);
          this.setReg(REG.A, signExtend(v));
        }
        break;
      case 0o104: // ROR
        if (a9 === REG.L || a9 === REG.Q) this.setReg(REG.A, acc | m[a9]);
        else this.setReg(REG.A, signExtend(overflowCorrected(acc) | this.readIO(a9)));
        break;
      case 0o105: // WOR
        if (a9 === REG.L || a9 === REG.Q) {
          const v = acc | m[a9];
          this.setReg(a9, v);
          this.setReg(REG.A, v);
        } else {
          const v = overflowCorrected(acc) | this.readIO(a9);
          this.cpuWriteIO(a9, v);
          this.setReg(REG.A, signExtend(v));
        }
        break;
      case 0o106: // RXOR
        if (a9 === REG.L || a9 === REG.Q) this.setReg(REG.A, acc ^ m[a9]);
        else this.setReg(REG.A, signExtend(overflowCorrected(acc) ^ this.readIO(a9)));
        break;
      case 0o107: // EDRUPT (handled as an interrupt above)
        break;

      case 0o110: case 0o111: // DV
        this.divide(acc, a10);
        break;

      case 0o112: case 0o113: case 0o114: case 0o115: case 0o116: case 0o117: // BZF
        if (acc === 0 || acc === 0o177777) {
          this.nextZ = a12;
          justTookBZF = true;
        }
        break;

      case 0o120: case 0o121: { // MSU
        where = this.find(a10);
        let ui: number;
        let uj: number;
        if (a10 < REG16) {
          ui = acc & 0o177777;
          uj = 0o177777 & ~m[a10];
        } else {
          ui = 0o77777 & overflowCorrected(acc);
          uj = 0o77777 & ~m[where];
        }
        let diff = ui + uj + 1;
        if (diff & 0o40000) {
          diff |= 0o100000;
          diff--;
        }
        if (a10 === REG.Q) this.setReg(REG.A, diff);
        else this.setReg(REG.A, signExtend(diff & 0o77777));
        if (a10 >= 0o20 && a10 <= 0o23) this.assign(where, m[where]);
        break;
      }

      case 0o122: case 0o123: // QXCH
        if (a10 === REG.Q) break;
        if (a10 === REG.ZERO) this.setReg(REG.Q, AGC_P0);
        else if (a10 < REG16) {
          const t = m[REG.Q];
          this.setReg(REG.Q, m[a10]);
          this.setReg(a10, t);
        } else {
          where = this.find(a10);
          const t = overflowCorrected(m[REG.Q] & 0o177777);
          this.setReg(REG.Q, signExtend(m[where]));
          this.assign(where, t);
        }
        break;

      case 0o124: case 0o125: { // AUG
        where = this.find(a10);
        const op = (a10 < REG16 ? m[a10] : signExtend(m[where])) & 0o177777;
        const inc = (op & 0o100000) ? signExtend(AGC_M1) : AGC_P1;
        const sum = addSP16(inc & 0o177777, op);
        if (a10 < REG16) this.setReg(a10, sum);
        else {
          this.assign(where, overflowCorrected(sum));
          this.counterOverflow(a10, sum);
        }
        break;
      }

      case 0o126: case 0o127: { // DIM
        where = this.find(a10);
        const op = (a10 < REG16 ? m[a10] : signExtend(m[where])) & 0o177777;
        if (op === AGC_P0 || op === signExtend(AGC_M0)) break;
        const inc = (op & 0o100000) ? AGC_P1 : signExtend(AGC_M1);
        const sum = addSP16(inc & 0o177777, op);
        if (a10 < REG16) this.setReg(a10, sum);
        else this.assign(where, overflowCorrected(sum));
        break;
      }

      case 0o130: case 0o131: case 0o132: case 0o133: case 0o134: case 0o135: case 0o136: case 0o137: // DCA
        if (a12 === REG.L) {
          this.setReg(REG.L, signExtend(overflowCorrected(m[REG.L] & 0o177777)));
          break;
        }
        where = this.find(a12);
        this.setReg(REG.L, a12 < REG16 ? m[a12] : signExtend(m[where]));
        this.setReg(REG.L, signExtend(overflowCorrected(m[REG.L])));
        this.setReg(REG.A, a12 < REG16 + 1 ? m[a12 - 1] : signExtend(m[where - 1]));
        if (a12 >= 0o20 && a12 <= 0o23) this.assign(where, m[where]);
        if (a12 >= 0o21 && a12 <= 0o24) this.assign(where - 1, m[where - 1]);
        break;

      case 0o140: case 0o141: case 0o142: case 0o143: case 0o144: case 0o145: case 0o146: case 0o147: // DCS
        if (a12 === REG.L) { // DCOM
          this.setReg(REG.A, ~acc);
          this.setReg(REG.L, ~m[REG.L]);
          this.setReg(REG.L, signExtend(overflowCorrected(m[REG.L])));
          break;
        }
        where = this.find(a12);
        this.setReg(REG.L, a12 < REG16 ? ~m[a12] : ~signExtend(m[where]));
        this.setReg(REG.L, signExtend(overflowCorrected(m[REG.L])));
        this.setReg(REG.A, a12 < REG16 + 1 ? ~m[a12 - 1] : ~signExtend(m[where - 1]));
        if (a12 >= 0o20 && a12 <= 0o23) this.assign(where, m[where]);
        if (a12 >= 0o21 && a12 <= 0o24) this.assign(where - 1, m[where - 1]);
        break;

      case 0o160: case 0o161: // SU
        if (a10 === REG.A) acc = signExtend(AGC_M0);
        else if (a10 < REG16) acc = addSP16(acc, 0o177777 & ~m[a10]);
        else {
          where = this.find(a10);
          acc = addSP16(acc, signExtend(negateSP(m[where])));
          this.assign(where, m[where]);
        }
        this.setReg(REG.A, acc);
        break;

      case 0o162: case 0o163: case 0o164: case 0o165: case 0o166: case 0o167: // BZMF
        if (acc === 0 || (acc & 0o100000)) {
          this.nextZ = a12;
          justTookBZMF = true;
        }
        break;

      case 0o170: case 0o171: case 0o172: case 0o173: case 0o174: case 0o175: case 0o176: case 0o177: // MP
        this.multiply(acc, a12);
        break;
    }

    this.finish(currentEB, currentFB, currentBB, keepExtraCode, executedTC, tcTransient, justTookBZF, justTookBZMF);
  }

  /** RESUME: return from an interrupt, re-executing the interrupted instruction. */
  private resume(): void {
    this.nextZ = this.mem[REG.ZRUPT] - 1;
    this.inIsr = false;
    this.substituteInstruction = true;
  }

  private finish(currentEB: number, currentFB: number, currentBB: number, keepExtraCode: boolean,
    executedTC: boolean, tcTransient: boolean, justTookBZF: boolean, justTookBZMF: boolean): void {
    const m = this.mem;
    m[REG.ZERO] = AGC_P0;
    this.outputChannel7 &= 0o160;
    this.channels[7] = this.outputChannel7;
    m[REG.Z] = this.substituteInstruction ? this.nextZ & 0o177777 : this.nextZ & 0o7777;
    if (!keepExtraCode) this.extraCode = false;
    // Keep EB, FB and BB consistent with whichever was written.
    if (currentBB !== m[REG.BB]) {
      m[REG.FB] = m[REG.BB] & 0o76000;
      m[REG.EB] = (m[REG.BB] & 7) << 8;
    } else if (currentEB !== m[REG.EB] || currentFB !== m[REG.FB]) {
      m[REG.BB] = (m[REG.FB] & 0o76000) | ((m[REG.EB] & 0o3400) >> 8);
    }
    m[REG.EB] &= 0o3400;
    m[REG.FB] &= 0o76000;
    m[REG.BB] &= 0o76007;
    m[REG.L] = signExtend(overflowCorrected(m[REG.L] & 0o177777));
    if (this.inIsr) this.noRupt = false;
    else this.ruptLock = false;
    if (executedTC || tcTransient) this.noTc = false;
    if (!executedTC) this.tcTrap = false;
    this.tookBZF = justTookBZF;
    this.tookBZMF = justTookBZMF;
  }

  private multiply(acc: number, a12: number): void {
    const m = this.mem;
    const where = this.find(a12);
    const op = overflowCorrected(acc);
    const other = a12 < REG16 ? overflowCorrected(m[a12] & 0o177777) : m[where] & 0o77777;
    let msw: number;
    let lsw: number;
    if (other === AGC_P0 || other === AGC_M0) {
      msw = lsw = AGC_P0;
    } else if (op === AGC_P0 || op === AGC_M0) {
      if ((op === AGC_P0 && (other & 0o40000)) || (op === AGC_M0 && !(other & 0o40000))) msw = lsw = AGC_M0;
      else msw = lsw = AGC_P0;
    } else {
      let product = cpu2agc2(agc2cpu(signExtend(op)) * agc2cpu(signExtend(other)));
      if (product & 0o2000000000) product |= 0o4000000000;
      [msw, lsw] = decentToSp(product);
    }
    this.setReg(REG.A, signExtend(msw));
    this.setReg(REG.L, signExtend(lsw));
  }

  private divide(acc: number, a10: number): void {
    const m = this.mem;
    let accPair0 = overflowCorrected(acc);
    let accPair1 = m[REG.L] & 0o177777;
    const dividend = spToDecent(accPair0, accPair1);
    [accPair0, accPair1] = decentToSp(dividend);
    const absA = accPair0 & 0o40000 ? 0o77777 & ~accPair0 : accPair0;
    const absL = accPair1 & 0o40000 ? 0o77777 & ~accPair1 : accPair1;
    const negDividend = (absA === 0 && (m[REG.L] & 0o100000)) || (absA !== 0 && (m[REG.A] & 0o100000));
    let div16: number;
    if (a10 === REG.A) {
      div16 = m[REG.A] & 0o177777;
      if ((m[REG.A] & 0o100000) === 0) div16 = 0o177777 & ~div16;
    } else if (a10 === REG.L) {
      div16 = m[REG.L] & 0o177777;
      if (negDividend) div16 = 0o177777 & ~div16;
      div16 = signExtend(overflowCorrected(addSP16(div16, 0o40000)));
    } else if (a10 === REG.Z) {
      div16 = m[REG.Z] & 0o177777;
      if (negDividend) div16 |= 0o100000;
    } else if (a10 < REG16) {
      div16 = m[a10] & 0o177777;
    } else {
      div16 = signExtend(m[this.find(a10)]);
    }
    const kOc = overflowCorrected(div16);
    const absK = kOc & 0o40000 ? 0o77777 & ~kOc : kOc;
    if (absA > absK || (absA === absK && absL !== AGC_P0) || valueOverflowed(div16) !== AGC_P0) {
      this.simulateDV(div16);
    } else if (absA === 0 && absL === 0) {
      let v: number;
      if ((m[REG.L] & 0o40000) === (kOc & 0o40000)) v = absK === 0 ? 0o37777 : AGC_P0;
      else v = absK === 0 ? (0o77777 & ~0o37777) : AGC_M0;
      this.setReg(REG.A, signExtend(v));
    } else if (absA === absK && absL === AGC_P0) {
      const v = accPair0 === kOc ? 0o37777 : (0o77777 & ~0o37777);
      this.setReg(REG.L, signExtend(accPair0));
      this.setReg(REG.A, signExtend(v));
    } else {
      const d = agc2cpu2(dividend);
      const divisor = agc2cpu(kOc);
      const q = Math.trunc(d / divisor);
      const r = d % divisor;
      this.setReg(REG.A, signExtend(cpu2agc(q)));
      if (r === 0) this.setReg(REG.L, d >= 0 ? AGC_P0 : signExtend(AGC_M0));
      else this.setReg(REG.L, signExtend(cpu2agc(r)));
    }
  }

  /** Bit-level model of the divide sequence, for the cases with nonsense results. */
  private simulateDV(divisor: number): void {
    const m = this.mem;
    let a = m[REG.A] & 0xffff;
    let l = m[REG.L] & 0xffff;
    let dividendSign = a & 0o100000;
    if (!dividendSign) a = ~a & 0xffff;
    if (a === 0o177777) dividendSign = l & 0o100000;
    if (dividendSign) l = ~l & 0xffff;
    l = addSP16(l, 0o40000);
    if (valueOverflowed(l) !== AGC_P1) a = addSP16(a, 1);
    let remainder = a;
    const divisorSign = divisor & 0o100000;
    if (divisorSign) divisor = ~divisor & 0xffff;
    const quotientSign = l & 0o100000;
    let quotient = (quotientSign | ((l & 0o37777) << 1) | (quotientSign >> 15)) & 0xffff;
    for (let i = 0; i < 14; i++) {
      quotient = (quotient << 1) & 0xffff;
      const rs = remainder & 0o100000;
      remainder = (rs | ((remainder & 0o37777) << 1)) & 0xffff;
      if ((quotient & 0o100000) === 0) remainder |= rs >> 15;
      const sum = addSP16(remainder, divisor);
      if (sum & 0o100000) {
        quotient |= 1;
        remainder = sum;
      }
    }
    a = quotientSign | (quotient & 0o77777);
    this.setReg(REG.A, dividendSign !== divisorSign ? ~a : a);
    this.setReg(REG.L, dividendSign ? remainder : ~remainder);
  }
}
