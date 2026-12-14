// The DSKY (display and keyboard), as seen from the AGC's I/O channels.
//
// The AGC drives the display through channel 010: each word selects one of
// twelve relay rows (bits 15-12) and sets two digits (bits 10-6 and 5-1)
// plus one sign or status bit (bit 11). Row 12 drives some warning lamps.
// Channel 011 drives the others (KEY REL, OPR ERR, COMP ACTY, ...).
// Keys reach the AGC as a 5-bit code in channel 015 plus a KEYRUPT1
// interrupt; PRO is a discrete in channel 032.
//
// This module has no browser code, so the tests can drive a DSKY too.

import { type Agc, MCT_PER_SECOND, RUPT } from '../agc/cpu.ts';

/** 5-bit relay code -> digit character. */
const RELAY_DIGITS: Record<number, string> = {
  0o00: ' ', 0o25: '0', 0o03: '1', 0o31: '2', 0o33: '3', 0o17: '4',
  0o36: '5', 0o34: '6', 0o23: '7', 0o35: '8', 0o37: '9',
};

export const KEY_CODES = {
  '0': 0o20, '1': 0o1, '2': 0o2, '3': 0o3, '4': 0o4, '5': 0o5, '6': 0o6, '7': 0o7, '8': 0o10, '9': 0o11,
  VERB: 0o21, NOUN: 0o37, '+': 0o32, '-': 0o33, CLR: 0o36, ENTR: 0o34, RSET: 0o22, 'KEY REL': 0o31,
} as const;
export type DskyKey = keyof typeof KEY_CODES | 'PRO';

export type LampName =
  | 'UPLINK ACTY' | 'NO ATT' | 'STBY' | 'KEY REL' | 'OPR ERR' | 'TEMP' | 'GIMBAL LOCK' | 'PROG'
  | 'RESTART' | 'TRACKER' | 'ALT' | 'VEL' | 'PRIO DISP' | 'NO DAP' | 'COMP ACTY';

export interface DisplayState {
  prog: string;
  verb: string;
  noun: string;
  /** Each register: sign ('+', '-' or ' ') followed by five digits. */
  r1: string;
  r2: string;
  r3: string;
  lamps: Record<LampName, boolean>;
}

/** One flash period is 1.28 s; lamps that flash are dark for its first quarter. */
const FLASH_STEP = 81920 / 3; // MCTs per quarter period

export class Dsky {
  readonly agc: Agc;
  /** Last word written to each relay row (1..12). */
  readonly rows = new Int32Array(16);
  private proReleaseAt = -1;

  constructor(agc: Agc) {
    this.agc = agc;
    agc.onChannelWrite((ch, value) => {
      if (ch === 0o10) this.rows[(value >> 11) & 0o17] = value;
    });
  }

  /** Press a key. PRO is held down for a quarter of a second. */
  press(key: DskyKey): void {
    if (key === 'PRO') {
      this.agc.setInput(0o32, this.agc.channels[0o32] & ~0o20000);
      this.proReleaseAt = this.agc.cycles + Math.floor(MCT_PER_SECOND / 4);
      return;
    }
    this.agc.setInput(0o15, KEY_CODES[key]);
    this.agc.requestInterrupt(RUPT.KEY1);
  }

  /** Call regularly (e.g. after each batch of cycles) to release PRO. */
  tick(): void {
    if (this.proReleaseAt >= 0 && this.agc.cycles >= this.proReleaseAt) {
      this.agc.setInput(0o32, this.agc.channels[0o32] | 0o20000);
      this.proReleaseAt = -1;
    }
  }

  private digits(row: number): [string, string] {
    const w = this.rows[row];
    return [RELAY_DIGITS[(w >> 5) & 0o37] ?? ' ', RELAY_DIGITS[w & 0o37] ?? ' '];
  }

  private sign(plusRow: number, minusRow: number): string {
    const plus = (this.rows[plusRow] & 0o2000) !== 0;
    const minus = (this.rows[minusRow] & 0o2000) !== 0;
    if (minus && !plus) return '-';
    if (plus && !minus) return '+';
    return ' ';
  }

  /** What the DSKY shows right now, including flashing. */
  read(): DisplayState {
    const ch11 = this.agc.channels[0o11];
    const lampRow = this.rows[0o14];
    const flashOff = Math.floor(this.agc.cycles / FLASH_STEP) % 4 === 0;
    const lightTest = (this.agc.channels[0o13] & 0o1000) !== 0;

    let [v1, v2] = this.digits(0o12);
    let [n1, n2] = this.digits(0o11);
    if ((ch11 & 0o40) && flashOff) v1 = v2 = n1 = n2 = ' ';
    const [p1, p2] = this.digits(0o13);
    const [, r1d1] = this.digits(0o10);
    const [r1d2, r1d3] = this.digits(7);
    const [r1d4, r1d5] = this.digits(6);
    const [r2d1, r2d2] = this.digits(5);
    const [r2d3, r2d4] = this.digits(4);
    const [r2d5, r3d1] = this.digits(3);
    const [r3d2, r3d3] = this.digits(2);
    const [r3d4, r3d5] = this.digits(1);

    return {
      prog: p1 + p2,
      verb: v1 + v2,
      noun: n1 + n2,
      r1: this.sign(7, 6) + r1d1 + r1d2 + r1d3 + r1d4 + r1d5,
      r2: this.sign(5, 4) + r2d1 + r2d2 + r2d3 + r2d4 + r2d5,
      r3: this.sign(2, 1) + r3d1 + r3d2 + r3d3 + r3d4 + r3d5,
      lamps: {
        'UPLINK ACTY': (ch11 & 0o4) !== 0,
        'NO ATT': (lampRow & 0o10) !== 0,
        'STBY': lightTest,
        'KEY REL': (ch11 & 0o20) !== 0 && !flashOff,
        'OPR ERR': (ch11 & 0o100) !== 0 && !flashOff,
        'TEMP': (ch11 & 0o10) !== 0 || (this.agc.channels[0o30] & 0o40000) !== 0,
        'GIMBAL LOCK': (lampRow & 0o40) !== 0,
        'PROG': (lampRow & 0o400) !== 0,
        'RESTART': this.agc.restartLight || lightTest,
        'TRACKER': (lampRow & 0o200) !== 0,
        'ALT': (lampRow & 0o20) !== 0,
        'VEL': (lampRow & 0o4) !== 0,
        'PRIO DISP': (lampRow & 0o1) !== 0,
        'NO DAP': (lampRow & 0o2) !== 0,
        'COMP ACTY': (ch11 & 0o2) !== 0,
      },
    };
  }
}
