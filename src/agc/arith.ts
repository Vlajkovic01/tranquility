// One's-complement arithmetic helpers for the AGC.
//
// Memory words are 15 bits: a sign bit (bit 15, 040000) and 14 magnitude
// bits, with negative numbers stored as the bitwise complement. The A, L
// and Q registers are 16 bits wide: bit 16 (0100000) is the true sign and
// bit 15 shows overflow when it differs from bit 16.

export const AGC_P0 = 0;
export const AGC_M0 = 0o77777;
export const AGC_P1 = 1;
export const AGC_M1 = 0o77776;

/** Widen a 15-bit word to the 16-bit register format. */
export function signExtend(w: number): number {
  return (w & 0o77777) | ((w << 1) & 0o100000);
}

/** Narrow a 16-bit register value to 15 bits, keeping the true sign. */
export function overflowCorrected(v: number): number {
  return (v & 0o37777) | ((v >> 1) & 0o40000);
}

/** Add two 16-bit values with end-around carry; the result may hold overflow. */
export function addSP16(a: number, b: number): number {
  let sum = a + b;
  if (sum & 0o200000) {
    sum += AGC_P1;
    sum &= 0o177777;
  }
  return sum;
}

/** +1, -1 or +0 depending on the overflow state of a 16-bit value. */
export function valueOverflowed(v: number): number {
  switch (v & 0o140000) {
    case 0o40000: return AGC_P1;
    case 0o100000: return AGC_M1;
    default: return AGC_P0;
  }
}

export function negateSP(v: number): number {
  return 0o77777 & ~v;
}

/** Diminished absolute value of a 15-bit word (used by CCS). */
export function dabs(v: number): number {
  if (v & 0o40000) v = 0o37777 & ~v;
  return v > 1 ? v - 1 : AGC_P0;
}

/** Diminished absolute value of a 16-bit register. */
export function odabs(v: number): number {
  if (v & 0o100000) v = 0o177777 & ~v;
  return v > 1 ? v - 1 : AGC_P0;
}

export function agc2cpu(v: number): number {
  return (v & 0o40000) ? -(0o37777 & ~v) : 0o37777 & v;
}

export function cpu2agc(v: number): number {
  return v < 0 ? 0o77777 & ~(-v) : 0o77777 & v;
}

/** Double precision in the 29-bit form produced by spToDecent. */
export function agc2cpu2(v: number): number {
  return (v & 0o2000000000) ? -(0o1777777777 & ~v) : 0o1777777777 & v;
}

export function cpu2agc2(v: number): number {
  return v < 0 ? 0o3777777777 & ~(0o1777777777 & -v) : 0o1777777777 & v;
}

/**
 * Join a double-precision pair (most significant word first) into one
 * 29-bit one's-complement number with a single sign, sign-extended to bit 30.
 * Words of different sign are reconciled first. `lsb` may be a 16-bit
 * register value; only a 15-bit -0 counts as a zero there.
 */
export function spToDecent(msb: number, lsb: number): number {
  if (msb === AGC_P0 || msb === AGC_M0) {
    let v = signExtend(lsb);
    if (v & 0o100000) v |= ~0o177777;
    return 0o7777777777 & v;
  }
  if ((lsb & 0o40000) !== (msb & 0o40000)) {
    if (lsb === AGC_P0 || lsb === AGC_M0) {
      lsb = (msb & 0o40000) ? AGC_M0 : AGC_P0;
    } else {
      const complement = (msb & 0o40000) !== 0;
      if (complement) {
        msb = 0o77777 & ~msb;
        lsb = 0o77777 & ~lsb;
      }
      msb--;
      lsb = (lsb + 0o40000 + AGC_P1) & 0o77777;
      if (complement) {
        msb = 0o77777 & ~msb;
        lsb = 0o77777 & ~lsb;
      }
    }
  }
  let v = (0o3777740000 & (msb << 14)) | (0o37777 & lsb);
  if (v & 0o2000000000) v |= 0o4000000000;
  return v;
}

/** Split a value from spToDecent back into [most, least] significant words. */
export function decentToSp(d: number): [number, number] {
  let lsb = 0o37777 & d;
  if (d & 0o4000000000) lsb |= 0o40000;
  const msb = overflowCorrected(0o177777 & (d >> 14));
  return [msb, lsb];
}
