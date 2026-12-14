// Address model used by the assembler.
//
// The AGC has a 12-bit S register. Erasable memory below 01400 and fixed
// memory 04000-07777 are reachable directly ("unbanked"); the rest of memory
// is reached through the EB / FB bank registers. The assembler also uses a
// linear "pseudo-address" for every location:
//   0..01377          unbanked erasable
//   01400..03777      banked erasable (0400 words per E-bank)
//   04000..07777      fixed-fixed (banks 2 and 3)
//   010000..0107777   banked fixed, 02000 words per F-bank, superbanks above
//
// Field widths mirror the hardware registers (SReg 12 bits, EB 3, FB 5).

export interface Addr {
  invalid: boolean;
  constant: boolean;
  address: boolean;
  sreg: number;
  erasable: boolean;
  fixed: boolean;
  unbanked: boolean;
  banked: boolean;
  eb: number;
  fb: number;
  sup: boolean;
  overflow: boolean;
  value: number;
}

export function blankAddr(): Addr {
  return {
    invalid: false, constant: false, address: false, sreg: 0, erasable: false,
    fixed: false, unbanked: false, banked: false, eb: 0, fb: 0, sup: false,
    overflow: false, value: 0,
  };
}

export function invalidAddr(): Addr {
  const a = blankAddr();
  a.invalid = true;
  return a;
}

export function cloneAddr(a: Addr): Addr {
  return { ...a };
}

export function sameAddr(a: Addr, b: Addr): boolean {
  return a.invalid === b.invalid && a.constant === b.constant && a.address === b.address &&
    a.sreg === b.sreg && a.erasable === b.erasable && a.fixed === b.fixed &&
    a.unbanked === b.unbanked && a.banked === b.banked && a.eb === b.eb && a.fb === b.fb &&
    a.sup === b.sup && a.overflow === b.overflow && a.value === b.value;
}

/** A central register such as Z or BB, addressed directly. */
export function registerAddr(n: number): Addr {
  const a = blankAddr();
  a.address = true;
  a.sreg = n;
  a.erasable = true;
  a.unbanked = true;
  a.value = n;
  return a;
}

/** Convert a linear pseudo-address into a full address. Returns null if out of range. */
export function pseudoToAddr(value: number): Addr | null {
  const a = blankAddr();
  if (value < 0 || value > 0o117777) return null;
  a.address = true;
  if (value <= 0o1377) {
    a.erasable = true;
    a.unbanked = true;
    a.sreg = value;
  } else if (value <= 0o3777) {
    a.erasable = true;
    a.banked = true;
    a.sreg = 0o1400 + (value & 0o377);
    a.eb = Math.floor(value / 0o400) & 7;
  } else if (value <= 0o7777) {
    a.fixed = true;
    a.unbanked = true;
    a.sreg = value;
  } else {
    a.fixed = true;
    a.banked = true;
    a.sreg = 0o2000 + (value & 0o1777);
    if (value < 0o110000) {
      a.fb = Math.floor((value - 0o10000) / 0o2000) & 0o37;
    } else {
      a.sup = true;
      a.fb = Math.floor((value - 0o30000) / 0o2000) & 0o37;
    }
  }
  a.value = value;
  return a;
}

/** Same as pseudoToAddr, but yields an invalid address instead of null. */
export function pseudoToStruct(value: number): Addr {
  return pseudoToAddr(value) ?? invalidAddr();
}

/**
 * Advance an address by `increment` words, flagging an overflow when the
 * result leaves the memory region (bank) it started in.
 */
export function incPc(old: Addr, increment: number): Addr {
  let bankIncrement: number;
  if (increment >= 0) {
    bankIncrement = 7 & (increment >> 12);
    increment &= 0o7777;
  } else {
    increment = -increment;
    bankIncrement = -(7 & (increment >> 12));
    increment = -(0o7777 & increment);
  }
  const p = cloneAddr(old);
  if (p.invalid) return p;
  if (p.constant) {
    if (p.value < 0) return p;
    if (p.value < 0o1400) {
      p.constant = false;
      p.address = true;
      p.erasable = true;
      p.fixed = false;
      p.banked = false;
      p.unbanked = true;
      p.eb = 0;
      p.fb = 0;
      p.sup = false;
      p.sreg = p.value & 0o7777;
    } else {
      return p;
    }
  }
  if (p.overflow) return p;
  const i = p.sreg + increment;
  p.sreg = i & 0o7777;
  if (p.erasable && p.banked) p.eb = (p.eb + bankIncrement) & 7;
  else if (p.fixed && p.banked) p.fb = (p.fb + bankIncrement) & 0o37;
  if (p.fixed && bankIncrement !== 0 && p.fb === 0) {
    p.constant = false;
    p.address = true;
    p.erasable = true;
    p.fixed = false;
    p.banked = false;
    p.unbanked = true;
    p.eb = 0;
    p.fb = 0;
    p.sup = false;
  }
  let min: number;
  let max: number;
  if (p.erasable) {
    if (p.unbanked) {
      min = 0;
      max = 0o1377;
    } else if (p.banked) {
      min = 0o1400;
      max = 0o1777;
      p.eb = (p.eb + bankIncrement) & 7;
    } else {
      p.invalid = true;
      return p;
    }
  } else if (p.fixed) {
    if (p.banked) {
      min = 0o2000;
      max = 0o3777;
      p.fb = (p.fb + bankIncrement) & 0o37;
    } else if (p.unbanked) {
      min = 0o4000;
      max = 0o7777;
    } else {
      p.invalid = true;
      return p;
    }
  } else {
    p.invalid = true;
    return p;
  }
  if (i < min) {
    p.overflow = true;
    p.sreg = min;
  } else if (i > max) {
    p.overflow = true;
    p.sreg = max;
  }
  if (p.unbanked) p.value = p.sreg;
  else if (p.erasable) p.value = (p.sreg - 0o1400) + 0o400 * p.eb;
  else {
    p.value = 0o10000 + (p.sreg - 0o2000) + 0o2000 * p.fb;
    if (p.sup && p.fb >= 0o30) p.value += 0o10 * 0o2000;
  }
  return p;
}

/**
 * Parse a number the way YUL does: digits 0-7 only means octal, a trailing
 * "D" or any digit 8/9 means decimal. Returns null if it is not a number.
 */
export function octOrDec(s: string): number | null {
  let k = 0;
  if (s[0] === '+' || s[0] === '-') k = 1;
  if (k >= s.length || s[k] === 'D') return null;
  if (/^[+-]?[0-7]+$/.test(s)) return parseInt(s, 8);
  const m = /^([+-]?)([0-9]+)(D?)$/.exec(s);
  if (m && (m[3] === 'D' || /[89]/.test(m[2]))) return parseInt(m[1] + m[2], 10);
  return null;
}
