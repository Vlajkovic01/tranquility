// A YUL-compatible assembler for Block II AGC source code.
//
// It reads the original Apollo source files (the format used in the
// chrislgarry/Apollo-11 repository: tab-separated label / operator / operand
// fields, `#` comments and `$FILE.agc` include lines) and produces a "core
// rope": 36 fixed-memory banks of 1024 15-bit words, including the bank
// checksum ("bugger") words the original assembler added.
//
// Assembly runs in passes. Each pass walks the whole program, defining labels
// as it meets them; forward references are resolved in later passes. When a
// pass changes no symbol, a final pass writes the object code.

import {
  type Addr, blankAddr, cloneAddr, incPc, invalidAddr, octOrDec, pseudoToAddr,
  pseudoToStruct, registerAddr, sameAddr,
} from './address.ts';
import { ALIASES, BASIC, F, INTERPRETIVE, type InterpOp, NO_OPS, PCMASK, QCMASK } from './tables.ts';

export const NUM_BANKS = 0o44;
export const BANK_SIZE = 0o2000;
const ILLEGAL = -1;

export interface AssemblyResult {
  /** Fixed memory, indexed bank * 1024 + offset (banks in natural order 0..043). */
  rope: Uint16Array;
  /** Number of words used in each bank before checksums were added. */
  bankUsage: number[];
  symbols: Map<string, Addr>;
  errors: string[];
  passes: number;
}

export type FileReader = (name: string) => string;

interface EBank { oneshot: boolean; current: Addr; last: Addr }
interface SBank { oneshot: boolean; current: number; last: number }

interface Input {
  pc: Addr;
  label: string;
  falseLabel: string;
  operator: string;
  operand: string;
  mod1: string;
  mod2: string;
  extra: string;
  alias: string;
  extend: number;
  indexValid: boolean;
  ebank: EBank;
  sbank: SBank;
}

interface Output {
  pc: Addr;
  numWords: number;
  words: [number, number];
  ebank: EBank;
  sbank: SBank;
  extend: number;
  indexValid: boolean;
  equals: boolean;
  error: string;
}

type Parser = (inp: Input, out: Output) => void;

interface PseudoOp {
  parse: Parser;
  adder?: number;
  xmask?: number;
  adder2?: number;
  xmask2?: number;
  /** May stand in for an interpretive operand (e.g. a CADR after CALL). */
  pinch?: boolean;
}

const cloneE = (e: EBank): EBank => ({ oneshot: e.oneshot, current: cloneAddr(e.current), last: cloneAddr(e.last) });
const cloneS = (s: SBank): SBank => ({ ...s });

/** AGC one's-complement addition of two 15-bit words. */
export function onesAdd(n1: number, n2: number): number {
  const toNative = (n: number) => (n & 0o40000 ? -(~n & 0o37777) : n & 0o37777);
  let sum = toNative(n1) + toNative(n2);
  if (sum > 16383) sum = sum - 16384 + 1;
  else if (sum < -16383) sum = sum + 16384 - 1;
  return sum >= 0 ? sum : 0o77777 & ~-sum;
}

function isFalseLabel(s: string): boolean {
  return /^[+-][0-9]+D?$/.test(s);
}

/** Strip a trailing ",1" or ",2" (index register selector); returns 0, 1 or 2. */
function parseComma(inp: Input): number {
  const strip = (s: string): [string, number] => {
    if (s.length < 3) return [s, 0];
    if (s.endsWith(',1')) return [s.slice(0, -2), 1];
    if (s.endsWith(',2')) return [s.slice(0, -2), 2];
    return [s, 0];
  };
  if (inp.mod1) {
    const [s, n] = strip(inp.mod1);
    inp.mod1 = s;
    return n;
  }
  if (inp.operand) {
    const [s, n] = strip(inp.operand);
    inp.operand = s;
    return n;
  }
  return 0;
}

/** C strtod: the longest leading prefix that is a number. */
function strtod(s: string): number {
  const m = /^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?/.exec(s);
  return m ? parseFloat(m[0]) : 0;
}

function scaleFactor(s: string): number {
  if (!s) return 1;
  const n = parseInt(s.slice(1), 10) || 0;
  if (s[0] === 'E') return Math.pow(10, n);
  if (s[0] === 'B') return Math.pow(2, n);
  return 1;
}

const fuzzedIsInt = (x: number) => {
  const f = Math.abs(x % 1);
  return f < 1e-10 || f > 1 - 1e-10;
};

export class Assembler {
  private readFile: FileReader;
  private symbols = new Map<string, Addr>();
  private used = new Array<number>(NUM_BANKS).fill(0);
  private priorUsed = new Array<number>(NUM_BANKS).fill(0);
  private objectCode = new Int32Array(NUM_BANKS * BANK_SIZE);
  private written = new Uint8Array(NUM_BANKS * BANK_SIZE);
  /** Source location of each word written in the final pass ("file:line"). */
  readonly wordSource = new Map<number, string>();
  private currentRaw = '';
  private errors: string[] = [];
  private writeOutput = false;
  private changed = 0;

  // Interpretive-operand bookkeeping, carried from line to line.
  private numIO = 0;
  private rawNumIO = 0;
  private nnnn = [0, 0, 0, 0];
  private switchInc = [0, 0, 0, 0];
  private opcodeOffset = 0;
  private argType = 0;
  private stadrInvert = 0;

  private where = '';
  private pseudo: Record<string, PseudoOp>;

  constructor(readFile: FileReader) {
    this.readFile = readFile;
    const p = (parse: Parser, extra: Partial<PseudoOp> = {}): PseudoOp => ({ parse, ...extra });
    const ecadr = this.parseECADR.bind(this);
    const genadr = this.parseGENADR.bind(this);
    const cadr2 = this.parse2CADR.bind(this);
    const basic = (name: string) => (inp: Input, out: Output) => {
      const [op, flags] = BASIC[name];
      this.parseGeneral(inp, out, op, flags);
    };
    this.pseudo = {
      '-1DNADR': p(ecadr, { xmask: 0o77777 }),
      '-2DNADR': p(ecadr, { adder: 0o4000, xmask: 0o77777 }),
      '-3DNADR': p(ecadr, { adder: 0o10000, xmask: 0o77777 }),
      '-4DNADR': p(ecadr, { adder: 0o14000, xmask: 0o77777 }),
      '-5DNADR': p(ecadr, { adder: 0o20000, xmask: 0o77777 }),
      '-6DNADR': p(ecadr, { adder: 0o24000, xmask: 0o77777 }),
      '-2CADR': p(cadr2, { xmask: 0o77777, xmask2: 0o77777 }),
      '-CCS': p(basic('CCS'), { xmask: 0o77777 }),
      '-DNCHAN': p(basic('DNCHAN'), { xmask: 0o77777 }),
      '-DNPTR': p(genadr, { adder: 0o30000, xmask: 0o77777 }),
      '-GENADR': p(genadr, { xmask: 0o77777 }),
      '=': p(this.parseEQUALS.bind(this)),
      '=ECADR': p(() => { /* no effect */ }),
      '=MINUS': p(this.parseEqMinus.bind(this)),
      '1DNADR': p(ecadr),
      '2DNADR': p(ecadr, { adder: 0o4000 }),
      '3DNADR': p(ecadr, { adder: 0o10000 }),
      '4DNADR': p(ecadr, { adder: 0o14000 }),
      '5DNADR': p(ecadr, { adder: 0o20000 }),
      '6DNADR': p(ecadr, { adder: 0o24000 }),
      '2BCADR': p(cadr2),
      '2CADR': p(cadr2),
      '2DEC': p(this.parse2DEC.bind(this)),
      '2DEC*': p(this.parse2DEC.bind(this)),
      '2FCADR': p(this.parse2FCADR.bind(this)),
      '2OCT': p(this.parse2OCT.bind(this)),
      'ADRES': p(genadr),
      'BANK': p(this.parseBANK.bind(this)),
      'BLOCK': p(this.parseBLOCK.bind(this)),
      'BBCON': p((i, o) => this.parseBBCON(false, i, o)),
      'BBCON*': p((i, o) => this.parseBBCON(true, i, o)),
      'CADR': p(this.parseCADR.bind(this), { pinch: true }),
      'CHECK=': p((_i, o) => { o.pc = cloneAddr(_i.pc); }),
      'DEC': p(this.parseDEC.bind(this), { pinch: true }),
      'DEC*': p(this.parseDEC.bind(this)),
      'DNPTR': p(genadr, { adder: 0o30000 }),
      'EBANK=': p(this.parseEBANKEquals.bind(this)),
      'ECADR': p(ecadr, { pinch: true }),
      'EQUALS': p(this.parseEQUALS.bind(this)),
      'ERASE': p(this.parseERASE.bind(this)),
      'FCADR': p(this.parseCADR.bind(this), { pinch: true }),
      'GENADR': p(genadr),
      'INDEX': p(this.parseINDEX.bind(this)),
      'NDX': p(this.parseINDEX.bind(this)),
      'MM': p(this.parseDEC.bind(this)),
      'NV': p(this.parseVN.bind(this), { pinch: true }),
      'OCT': p(this.parseOCT.bind(this), { pinch: true }),
      'OCTAL': p(this.parseOCT.bind(this), { pinch: true }),
      'REMADR': p(genadr),
      'SBANK=': p(this.parseSBANKEquals.bind(this)),
      'SECSIZ': p(this.parseSECSIZ.bind(this)),
      'SETLOC': p(this.parseSETLOC.bind(this)),
      'STCALL': p((i, o) => this.parseStore(i, o, 0o34000, 1, 0)),
      'STODL': p((i, o) => this.parseStore(i, o, 0o14000, 1, 1)),
      'STODL*': p((i, o) => this.parseStore(i, o, 0o14000, 1, 1), { adder: 0o4000 }),
      'STORE': p((i, o) => this.parseStore(i, o, 0, 0, 0)),
      'STOVL': p((i, o) => this.parseStore(i, o, 0o24000, 1, 1)),
      'STOVL*': p((i, o) => this.parseStore(i, o, 0o24000, 1, 1), { adder: 0o4000 }),
      'VN': p(this.parseVN.bind(this), { pinch: true }),
    };
    for (const name of Object.keys(BASIC)) {
      if (!this.pseudo[name]) this.pseudo[name] = p(basic(name));
    }
  }

  private isParser(name: string): boolean {
    return name in this.pseudo || name in ALIASES || NO_OPS.has(name);
  }

  private isPinch(name: string): boolean {
    return !!this.pseudo[name]?.pinch;
  }

  // ---------------------------------------------------------------- symbols

  private getSymbol(name: string): Addr | undefined {
    return this.symbols.get(name);
  }

  private setSymbol(name: string, value: Addr): void {
    const old = this.symbols.get(name);
    if (!old) return; // not found by the label scan
    if (!sameAddr(old, value)) this.changed++;
    this.symbols.set(name, cloneAddr(value));
  }

  /** Look up `operand` (a symbol or a relative number) plus a numeric offset. */
  private fetchSymbolPlusOffset(pc: Addr, operand: string, mod1: string): Addr | null {
    if (operand === '') return cloneAddr(pc);
    const n = octOrDec(operand);
    if (n !== null) return incPc(pc, n);
    const sym = this.getSymbol(operand);
    if (!sym) return null;
    const off = octOrDec(mod1);
    if (off !== null) return pseudoToStruct(sym.value + off);
    return cloneAddr(sym);
  }

  // ------------------------------------------------------------ main driver

  assemble(mainFile: string, maxPasses = 20): AssemblyResult {
    this.scanLabels(mainFile);
    const reg = (name: string, n: number) => this.symbols.set(name, registerAddr(n));
    reg('$3', 3); reg('$4', 4); reg('$5', 5); reg('$6', 6); reg('$7', 7); reg('$17', 0o17);
    let passes = 0;
    for (; passes < maxPasses; passes++) {
      this.changed = 0;
      this.pass(mainFile);
      if (this.changed === 0) break;
    }
    this.errors = [];
    this.writeOutput = true;
    this.pass(mainFile);
    passes++;
    const unresolved = [...this.symbols].filter(([, v]) => v.invalid).map(([k]) => k);
    if (unresolved.length) this.errors.push(`Unresolved symbols: ${unresolved.slice(0, 20).join(' ')}`);
    const bankUsage = this.used.slice();
    this.addChecksums();
    const rope = new Uint16Array(NUM_BANKS * BANK_SIZE);
    for (let i = 0; i < rope.length; i++) rope[i] = this.objectCode[i] & 0o77777;
    return { rope, bankUsage, symbols: this.symbols, errors: this.errors, passes };
  }

  /** Expand tabs to 8-column stops and drop the comment; returns the code part. */
  private static clean(raw: string): string {
    let s = '';
    for (const ch of raw.replace(/\r?\n$/, '')) {
      if (ch === '\t') s += ' '.repeat(8 - (s.length % 8));
      else s += ch;
    }
    const hash = s.indexOf('#');
    return hash >= 0 ? s.slice(0, hash) : s;
  }

  private *lines(file: string): Generator<[string, string, number]> {
    const text = this.readFile(file);
    const all = text.split('\n');
    for (let n = 0; n < all.length; n++) {
      const raw = all[n];
      if (n === all.length - 1 && raw === '') break;
      if (raw.startsWith('$')) {
        const inc = raw.slice(1).trim().split(/\s+/)[0];
        yield [`$${inc}`, file, n + 1];
        yield* this.lines(inc);
        continue;
      }
      yield [raw, file, n + 1];
    }
  }

  /** First pass: collect every label so later passes know which names exist. */
  private scanLabels(mainFile: string): void {
    for (const [raw] of this.lines(mainFile)) {
      if (raw.startsWith('$')) continue;
      const s = Assembler.clean(raw);
      if (s && !/\s/.test(s[0])) {
        const label = s.split(/\s+/)[0];
        if (!this.symbols.has(label)) this.symbols.set(label, invalidAddr());
      }
    }
  }

  private pass(mainFile: string): void {
    this.priorUsed = this.used.slice();
    this.used.fill(0);
    this.objectCode.fill(0);
    this.written.fill(0);
    this.stadrInvert = 0;
    let out: Output = {
      pc: invalidAddr(), numWords: 0, words: [0, 0],
      ebank: { oneshot: false, current: invalidAddr(), last: invalidAddr() },
      sbank: { oneshot: false, current: 0, last: 0 },
      extend: 0, indexValid: false, equals: false, error: '',
    };
    for (const [raw, file, lineNo] of this.lines(mainFile)) {
      this.where = `${file}:${lineNo}`;
      this.currentRaw = raw;
      out = this.line(raw, out);
    }
  }

  private newOutput(inp: Input): Output {
    return {
      pc: invalidAddr(), numWords: 0, words: [0, 0], ebank: cloneE(inp.ebank), sbank: cloneS(inp.sbank),
      extend: 0, indexValid: false, equals: false, error: '',
    };
  }

  /** Assemble one source line, given the state left by the previous line. */
  private line(raw: string, prev: Output): Output {
    this.opcodeOffset = 0;
    this.argType = 0;
    let pinchHitting = false;
    const inp: Input = {
      pc: cloneAddr(prev.pc), label: '', falseLabel: '', operator: '', operand: '', mod1: '', mod2: '',
      extra: '', alias: '', extend: prev.extend, indexValid: prev.indexValid,
      ebank: cloneE(prev.ebank), sbank: cloneS(prev.sbank),
    };
    let out = this.newOutput(inp);

    if (raw.startsWith('$')) {
      out.pc = cloneAddr(inp.pc);
      return out;
    }
    const s = Assembler.clean(raw);
    const fields = s.trim() ? s.trim().split(/\s+/).slice(0, 6) : [];
    const nf = fields.length;
    if (nf >= 1) {
      const col = s.indexOf(fields[0]);
      let i = 0;
      let skipOperator = false;
      if (col === 0) inp.label = fields[i++];
      else if (isFalseLabel(fields[0]) && col < 16) {
        // yaYUL requires col < 8; the Apollo-11 repository's copies of the
        // source sometimes indent these with a tab, so accept up to column 16.
        if (nf === 1) skipOperator = true;
        else inp.falseLabel = fields[i++];
      } else if (col < 8) i++;

      if (!skipOperator) {
        const f = fields[i] ?? '';
        // An interpretive opcode is only recognised as such in column 17.
        const atOpColumn = f !== '' && s.length >= 16 && s.startsWith(f, 16);
        const iMatch = atOpColumn ? INTERPRETIVE[f] : undefined;
        const match = f !== '' && this.isParser(f);
        if (this.numIO && !iMatch && !match) {
          inp.operator = '';
        } else if (match && this.numIO && i + 1 >= nf) {
          // e.g. a label that happens to be named like an opcode, used as an operand
          inp.operator = '';
        } else if (match && this.isPinch(f) && this.numIO) {
          this.numIO--;
          pinchHitting = true;
          if (i < nf) inp.operator = fields[i++];
        } else {
          this.numIO = 0;
          if (i < nf) inp.operator = fields[i++];
        }
      }
      if (i < nf) inp.operand = fields[i++];
      if (i < nf) inp.mod1 = fields[i++];
      if (i < nf) inp.mod2 = fields[i++];
      if (i < nf) inp.extra = fields[i];
    }

    if (inp.operand === '' && inp.operator === 'TC') inp.operand = '-0';

    if (inp.operator === '' && !this.numIO) {
      out.pc = cloneAddr(inp.pc);
      out.extend = inp.extend;
      out.indexValid = inp.indexValid;
    } else {
      out = this.assembleOperator(inp, out, pinchHitting);
    }

    // Post-processing common to every line.
    if (this.stadrInvert && out.numWords > 0) {
      if (this.stadrInvert === 1) out.words[0] = 0o77777 & ~out.words[0];
      this.stadrInvert--;
    }
    this.updateBankCounts(out.pc);
    if (out.pc.fb >= 0o30 && out.pc.fb <= 0o37 && out.numWords > 0) {
      out.sbank.current = out.pc.sup ? 4 : 3;
    }
    if (inp.label && !out.equals && inp.operator !== 'MEMORY' && inp.operator !== 'CHECK=') {
      this.setSymbol(inp.label, inp.pc);
    }
    if (out.error && this.writeOutput) this.errors.push(`${this.where}: ${out.error}`);
    if (this.writeOutput && out.numWords > 0 && out.words[0] !== ILLEGAL) {
      const pc = inp.pc;
      if (!pc.invalid && pc.address && pc.fixed) {
        let bank: number;
        if (pc.banked) {
          bank = pc.fb;
          if (bank >= 0o20 && pc.sup) bank += 0o10;
        } else {
          bank = Math.floor(pc.sreg / 0o2000);
        }
        for (let k = 0; k < out.numWords; k++) {
          const idx = bank * BANK_SIZE + ((pc.sreg + k) & 0o1777);
          this.objectCode[idx] = out.words[k] & 0o77777;
          this.written[idx] = 1;
          this.wordSource.set(idx, `${this.where}  ${this.currentRaw.trim()}`);
        }
      }
    }
    return out;
  }

  private assembleOperator(inp: Input, out: Output, pinchHitting: boolean): Output {
    if (inp.operator === 'NOOP' && !this.numIO) {
      if (inp.pc.erasable) {
        inp.operator = 'CA';
        inp.operand = 'A';
      } else {
        inp.operator = 'TCF';
        inp.operand = '+1';
      }
      inp.alias = 'NOOP';
    }
    for (;;) {
      const iMatch = INTERPRETIVE[inp.operator];
      if (iMatch) {
        this.interpretiveOpcode(inp, out, iMatch);
        return out;
      }
      if (this.numIO && !pinchHitting) {
        if (inp.operator === '' && inp.operand === '') {
          out.pc = cloneAddr(inp.pc);
          return out;
        }
        if (inp.operator === '' && inp.operand !== '') {
          out.numWords = 1;
          this.interpretiveOperand(inp, out);
          this.numIO--;
          return out;
        }
        out.error = 'Missing interpretive operands.';
        out.numWords = 1;
        out.words[0] = 0;
        this.numIO = 0;
        out.pc = incPc(inp.pc, 1);
        return out;
      }

      const alias = ALIASES[inp.operator];
      if (alias) {
        inp.alias = inp.operator;
        inp.operator = alias[0];
        inp.operand = alias[1];
        inp.mod1 = inp.mod2 = '';
        continue;
      }
      if (NO_OPS.has(inp.operator)) {
        out.pc = cloneAddr(inp.pc);
        return out;
      }
      const op = this.pseudo[inp.operator];
      if (!op) {
        const numOp = octOrDec(inp.operator);
        if (numOp !== null) {
          // A raw numeric opcode, e.g. "5  FOO".
          let value = octOrDec(inp.operand);
          if (value === null) {
            const k = this.fetchSymbolPlusOffset(inp.pc, inp.operand, inp.mod1);
            if (!k) out.error = `Undefined symbol "${inp.operand}".`;
            value = k ? k.sreg : 0;
          }
          let flags = 0;
          if ((!inp.extend && numOp === 2 && (value & 0o6000) === 0) ||
            (!inp.extend && numOp === 5 && (value & 0o6000) === 0o2000) ||
            (inp.extend && (numOp === 4 || numOp === 5))) flags |= F.KPLUS1;
          this.parseGeneral(inp, out, numOp << 12, flags);
          out.words[0] = 0o77777 & (out.words[0] + this.opcodeOffset);
          out.ebank.oneshot = false;
          out.sbank.oneshot = false;
          return out;
        }
        out.pc = incPc(inp.pc, 1);
        out.error = `Unrecognized opcode/pseudo-op "${inp.operator}".`;
        return out;
      }

      op.parse(inp, out);
      const before = out.words[0];
      let w = 0o77777 & (out.words[0] + this.opcodeOffset);
      if ((w & 0o40000) && !(before & 0o40000)) w--;
      if (before === ILLEGAL) w = ILLEGAL;
      else w = (w + (op.adder ?? 0)) ^ (op.xmask ?? 0);
      out.words[0] = w;
      out.words[1] = (out.words[1] + (op.adder2 ?? 0)) ^ (op.xmask2 ?? 0);
      const isBank = op.parse === this.pseudo['BBCON'].parse || op.parse === this.pseudo['BBCON*'].parse ||
        inp.operator === '2CADR' || inp.operator === '2BCADR' || inp.operator === '-2CADR';
      if (inp.ebank.oneshot && isBank) out.ebank.current = cloneAddr(inp.ebank.last);
      if (inp.sbank.oneshot && isBank) out.sbank.current = inp.sbank.last;
      if (inp.operator !== 'EBANK=') out.ebank.oneshot = false;
      if (inp.operator !== 'SBANK=') out.sbank.oneshot = false;
      return out;
    }
  }

  // ------------------------------------------------------- interpretive code

  private interpretiveOpcode(inp: Input, out: Output, op1: InterpOp): void {
    if (inp.operator === 'STADR' || inp.operand === 'STADR') this.stadrInvert = 2;
    this.numIO = 0;
    let op2: InterpOp | undefined;
    if (inp.operand) {
      op2 = INTERPRETIVE[inp.operand];
      if (!op2) out.error = `Unrecognized interpretive opcode "${inp.operand}".`;
    }
    const queue = (op: InterpOp) => {
      if (!op.operands) return;
      this.switchInc[this.numIO] = op.inc[0];
      this.nnnn[this.numIO++] = op.nnnn;
      if (op.operands > 1) {
        this.switchInc[this.numIO] = op.inc[1];
        this.nnnn[this.numIO++] = 0;
      }
    };
    queue(op1);
    if (op2) queue(op2);
    this.rawNumIO = this.numIO;
    let w = 0o177 & (op1.code + 1);
    if (op2) w |= 0o37600 & ((op2.code + 1) << 7);
    out.numWords = 1;
    out.words[0] = 0o77777 & ~w;
    out.pc = incPc(inp.pc, 1);
  }

  private interpretiveOperand(inp: Input, out: Output): void {
    this.argType = parseComma(inp);
    out.pc = incPc(inp.pc, 1);
    out.numWords = 1;
    out.words[0] = 0;
    let k: Addr | null;
    const n = octOrDec(inp.operand);
    if (n !== null) {
      if (inp.operand[0] === '+' || inp.operand[0] === '-') k = incPc(inp.pc, n);
      else {
        k = blankAddr();
        k.constant = true;
        k.value = n;
      }
    } else {
      k = this.fetchSymbolPlusOffset(inp.pc, inp.operand, '');
    }
    if (!k || k.invalid) {
      out.error = `Interpretive operand "${inp.operand}" not resolved.`;
      return;
    }
    let mod = 0;
    if (inp.mod1) {
      const m = octOrDec(inp.mod1 + inp.mod2);
      if (m === null) {
        out.error = `Bad offset "${inp.mod1}".`;
        return;
      }
      mod = m;
    }
    this.opcodeOffset = mod;
    const slot = this.rawNumIO - this.numIO;
    let word = 0;
    for (;;) {
      if (k.constant) {
        const i = this.nnnn[slot];
        if ((i & 3) === 1) {
          word = (((Math.trunc(k.value / 15)) & 0o77) << 8) | (k.value % 15);
          word |= 0o360 & i;
        } else if ((i & 3) === 2) {
          word = k.value | (i & ~3);
        } else {
          let v = k.value + this.opcodeOffset;
          if (v < 0) v--;
          v &= 0o77777;
          this.opcodeOffset = 0;
          if (v & 0o40000) {
            word = v;
          } else {
            const a = pseudoToAddr(v);
            if (!a || !a.address) {
              out.error = 'Bad interpretive operand.';
              return;
            }
            k = a;
            continue;
          }
        }
      } else if (k.address && k.erasable) {
        word = k.banked ? 0o400 * k.eb + (k.sreg - 0o1400) : k.sreg;
      } else if (k.address && k.fixed) {
        word = k.banked ? 0o2000 * k.fb + (k.sreg - 0o2000) : k.sreg;
      }
      break;
    }
    word += this.opcodeOffset;
    if (this.switchInc[slot]) {
      word = (word + 1) & 0o37777;
      if (this.argType === 2) word = 0o77777 & ~word;
    }
    out.words[0] = word;
  }

  /** STORE, STODL, STOVL, STCALL: a store to erasable, plus a following operand. */
  private parseStore(inp: Input, out: Output, opcode: number, operands: number, inc: number): void {
    this.argType = parseComma(inp);
    if (operands) {
      this.switchInc[0] = inc;
      this.nnnn[0] = 0;
      this.rawNumIO = this.numIO = 1;
    } else {
      this.numIO = 0;
    }
    opcode += 0o4000 * this.argType;
    out.pc = incPc(inp.pc, 1);
    out.numWords = 1;
    out.words[0] = opcode;
    let k: Addr | null;
    const n = octOrDec(inp.operand);
    if (n !== null && inp.operand[0] !== '+' && inp.operand[0] !== '-') {
      k = pseudoToStruct(n);
      const off = octOrDec(inp.mod1);
      if (off !== null) this.opcodeOffset = off;
    } else if (n !== null && inp.mod1 === '') {
      k = incPc(inp.pc, n);
    } else {
      k = this.fetchSymbolPlusOffset(inp.pc, inp.operand, inp.mod1);
      if (!k) {
        out.error = `Undefined symbol "${inp.operand}".`;
        return;
      }
      if (k.constant) k = pseudoToStruct(k.value);
    }
    if (k.invalid || k.overflow || !k.address) return;
    if (k.constant) k = pseudoToStruct(k.value);
    k = incPc(k, 1);
    let i: number;
    if (!k.erasable) {
      i = 0;
      out.error = 'The address is not in erasable memory.';
    } else {
      i = k.banked ? 0o400 * k.eb + (k.sreg - 0o1400) : k.sreg;
    }
    out.words[0] = opcode | i;
  }

  // ------------------------------------------------------ basic instructions

  private parseGeneral(inp: Input, out: Output, opcode: number, flags: number): void {
    const args = inp.mod1 + inp.mod2;
    out.pc = incPc(inp.pc, 1);
    out.numWords = 1;
    if (flags & F.PC1) opcode |= 0o1000;
    else if (flags & F.PC2) opcode |= 0o2000;
    else if (flags & F.PC3) opcode |= 0o3000;
    else if (flags & F.PC4) opcode |= 0o4000;
    else if (flags & F.PC5) opcode |= 0o5000;
    else if (flags & F.PC6) opcode |= 0o6000;
    else if (flags & F.PC7) opcode |= 0o7000;
    else if (flags & F.QC1) opcode |= 0o2000;
    else if (flags & F.QC2) opcode |= 0o4000;
    else if (flags & F.QC3) opcode |= 0o6000;
    out.words[0] = opcode;
    if (flags & F.QCNOT0) out.words[0] |= 0o6000;

    let k: Addr | null;
    const n = octOrDec(inp.operand);
    const signed = inp.operand[0] === '+' || inp.operand[0] === '-';
    if (n !== null && (flags & F.ENUMBER) && !signed) {
      k = pseudoToStruct(n);
      const off = octOrDec(args);
      if (off !== null) this.opcodeOffset = off;
    } else if (n !== null) {
      k = signed ? incPc(inp.pc, n) : pseudoToStruct(n);
      if (args) {
        const off = octOrDec(args);
        if (off !== null) this.opcodeOffset = off;
      }
    } else {
      k = this.fetchSymbolPlusOffset(inp.pc, inp.operand, args);
      if (!k) out.error = `Undefined symbol "${inp.operand}".`;
    }

    if (k && !k.invalid && !k.overflow && (k.address || k.constant)) {
      let kk = k;
      if (kk.constant) kk = pseudoToStruct(kk.value);
      if (flags & F.KPLUS1) kk = incPc(kk, 1);
      let i = kk.sreg;
      if (!inp.indexValid) {
        if ((flags & F.FIXED) && !kk.fixed) i &= ~0o7000;
        else if ((flags & F.ERASABLE) && !kk.erasable) i &= ~0o7600;
        if (flags & PCMASK) {
          if ((i & 0o7000) !== 0 && (i & 0o7000) !== (opcode & 0o7000)) i &= ~0o7000;
        } else if (flags & QCMASK) {
          if ((i & 0o6000) !== 0 && (i & 0o6000) !== (opcode & 0o6000)) i &= ~0o6000;
        } else if (flags & F.QCNOT0) {
          if ((kk.sreg & 0o6000) === 0) i |= 0o6000;
        }
      }
      out.words[0] = opcode | i;
    }
    out.extend = 0;
    if (opcode === 0 && !(flags & F.EXTENDED) && k && !k.invalid &&
      (k.constant || (k.erasable && k.unbanked)) && k.sreg === 6) {
      out.extend = inp.alias ? 1 : 2;
    }
    out.indexValid = false;
  }

  private parseINDEX(inp: Input, out: Output): void {
    out.extend = inp.extend;
    out.pc = incPc(inp.pc, 1);
    out.numWords = 1;
    out.indexValid = true;
    const OPCODE = 0o50000;
    let k: Addr | null;
    const n = octOrDec(inp.operand);
    if (n !== null) {
      k = (inp.operand[0] === '+' || inp.operand[0] === '-') ? incPc(inp.pc, n) : pseudoToStruct(n);
      if (inp.mod1) {
        const off = octOrDec(inp.mod1);
        if (off !== null) this.opcodeOffset = off;
      }
    } else {
      k = this.fetchSymbolPlusOffset(inp.pc, inp.operand, inp.mod1);
      if (!k) {
        out.words[0] = OPCODE;
        out.error = `Undefined symbol "${inp.operand}".`;
        return;
      }
    }
    let sreg = k.sreg;
    if (!k.address && !k.constant) sreg = 0;
    if ((inp.extend && sreg > 0o7777) || (!inp.extend && sreg > 0o1777)) sreg = 0;
    out.words[0] = OPCODE + (k.constant ? k.value : sreg);
    if (out.words[0] === 0o50017) out.indexValid = false;
  }

  // ------------------------------------------------------- location control

  private parseSETLOC(inp: Input, out: Output): void {
    out.pc = cloneAddr(inp.pc);
    out.extend = inp.extend;
    const n = octOrDec(inp.operand);
    if (n !== null) {
      if (inp.operand[0] === '+' || inp.operand[0] === '-') out.pc = incPc(out.pc, n);
      else out.pc = pseudoToStruct(n);
    } else {
      const sym = this.getSymbol(inp.operand);
      out.pc = sym ? cloneAddr(sym) : invalidAddr();
    }
    const off = octOrDec(inp.mod1);
    if (off !== null) out.pc = incPc(out.pc, off);
    inp.pc = cloneAddr(out.pc);
    if (!out.pc.invalid && out.pc.erasable) {
      out.ebank.current = cloneAddr(out.pc);
      out.ebank.last = cloneAddr(out.pc);
      out.ebank.oneshot = false;
    }
  }

  private parseBANK(inp: Input, out: Output): void {
    out.extend = inp.extend;
    if (!inp.operand) {
      out.pc = cloneAddr(inp.pc);
      const pc = out.pc;
      if (pc.invalid || !pc.address || !pc.fixed) return;
      if (pc.banked) {
        const b = pc.fb + 0o10 * (pc.sup ? 1 : 0);
        pc.sreg = 0o2000 + this.used[b];
        pc.value = 0o10000 + b * 0o2000 + this.used[b];
      } else if (pc.value >= 0o4000 && pc.value <= 0o5777) {
        pc.sreg = 0o4000 + this.used[2];
        pc.value = pc.sreg;
      } else if (pc.value >= 0o6000 && pc.value <= 0o7777) {
        pc.sreg = 0o6000 + this.used[3];
        pc.value = pc.sreg;
      }
      return;
    }
    const v = octOrDec(inp.operand);
    if (v !== null && v >= 0 && v <= 0o43) {
      const pc = blankAddr();
      pc.address = true;
      pc.sreg = 0o2000;
      pc.fixed = true;
      pc.banked = true;
      if (v >= 0o40) {
        pc.sup = true;
        pc.fb = v - 0o10;
      } else {
        pc.fb = v;
      }
      pc.value = (v === 2 || v === 3) ? v * 0o2000 : 0o10000 + v * 0o2000;
      pc.value += this.used[v];
      pc.sreg += this.used[v];
      out.pc = pc;
    } else {
      out.pc = invalidAddr();
      out.error = 'Bad BANK.';
    }
    inp.pc = cloneAddr(out.pc);
  }

  private parseBLOCK(inp: Input, out: Output): void {
    const v = octOrDec(inp.operand);
    if (v === 0 || v === 2 || v === 3) {
      const used = this.used[v] + v * 0o2000;
      const pc = blankAddr();
      pc.address = true;
      pc.sreg = used & 0o7777;
      if (v === 0) pc.erasable = true;
      else pc.fixed = true;
      pc.unbanked = true;
      pc.value = used;
      out.pc = pc;
      if (v === 0) out.ebank.current = cloneAddr(pc);
    } else {
      out.pc = invalidAddr();
    }
    inp.pc = cloneAddr(out.pc);
  }

  private parseSECSIZ(inp: Input, out: Output): void {
    out.pc = cloneAddr(inp.pc);
    out.extend = inp.extend;
    out.indexValid = inp.indexValid;
    const size = parseInt(inp.operand, 8);
    const pc = inp.pc;
    if (!size || pc.invalid || !pc.address || !pc.fixed || pc.overflow) return;
    let count = 0;
    let bank = 0;
    if (pc.banked) {
      count = pc.sreg - 0o2000;
      bank = pc.fb + (pc.sup ? 0o10 : 0);
    } else if (pc.sreg >= 0o4000 && pc.sreg < 0o6000) {
      count = pc.sreg - 0o4000;
      bank = 2;
    } else if (pc.sreg >= 0o6000 && pc.sreg < 0o10000) {
      count = pc.sreg - 0o6000;
      bank = 3;
    } else return;
    const newSize = Math.min(count + size, 0o2000);
    if (newSize > this.used[bank]) this.used[bank] = newSize;
  }

  private updateBankCounts(pc: Addr): void {
    if (pc.invalid || !pc.address || !pc.fixed || pc.overflow) return;
    let count = 0;
    let bank = 0;
    if (pc.banked) {
      count = pc.sreg - 0o2000;
      bank = pc.fb + (pc.sup ? 0o10 : 0);
    } else if (pc.unbanked) {
      if (pc.sreg >= 0o4000 && pc.sreg < 0o6000) {
        count = pc.sreg - 0o4000;
        bank = 2;
      } else if (pc.sreg >= 0o6000 && pc.sreg < 0o10000) {
        count = pc.sreg - 0o6000;
        bank = 3;
      } else return;
    }
    if (count > this.used[bank]) this.used[bank] = count;
  }

  private parseERASE(inp: Input, out: Output): void {
    out.pc = incPc(inp.pc, 1);
    const v = octOrDec(inp.operand);
    if (v === null || v < 0) return;
    if (inp.mod1 === '-') {
      // "ERASE start - end": a fixed range, treated like EQUALS.
      const v2 = (octOrDec(inp.mod2) ?? -1) + 1;
      if (v2 > v) {
        inp.pc = pseudoToStruct(v);
        out.pc = pseudoToStruct(v2);
      }
      this.parseEQUALS(inp, out);
      return;
    }
    out.pc = incPc(inp.pc, 1 + v);
  }

  private parseEQUALS(inp: Input, out: Output): void {
    out.pc = cloneAddr(inp.pc);
    out.numWords = 0;
    out.equals = true;
    if (!inp.label) return;
    if (inp.operand === '' && inp.mod1 === '') {
      this.setSymbol(inp.label, inp.pc);
      return;
    }
    const n = octOrDec(inp.operand);
    let value: Addr;
    if (n === null) {
      let mod = inp.mod1;
      if (inp.mod1 === '+' || inp.mod1 === '-') mod = inp.mod1 + inp.mod2;
      const k = this.fetchSymbolPlusOffset(inp.pc, inp.operand, mod);
      if (!k) {
        out.error = `Symbol "${inp.operand}" undefined.`;
        return;
      }
      value = k;
    } else if (inp.operand[0] === '+' || inp.operand[0] === '-') {
      value = incPc(inp.pc, n);
    } else {
      const v = Math.max(-16383, Math.min(32767, n));
      value = blankAddr();
      value.constant = true;
      value.value = v;
      const seg = pseudoToAddr(v);
      if (seg) {
        value = seg;
        value.constant = !(inp.operator === 'ERASE' || (v >= 0o2000 && inp.operator === 'EQUALS'));
      }
    }
    this.setSymbol(inp.label, value);
  }

  private parseEqMinus(inp: Input, out: Output): void {
    out.pc = cloneAddr(inp.pc);
    out.equals = true;
    if (!inp.label || !inp.operand) return;
    const k = this.fetchSymbolPlusOffset(inp.pc, inp.operand, inp.mod1);
    if (!k) return;
    const v = blankAddr();
    v.constant = true;
    v.sreg = k.sreg;
    v.value = k.sreg - inp.pc.sreg;
    this.setSymbol(inp.label, v);
  }

  private parseEBANKEquals(inp: Input, out: Output): void {
    out.extend = inp.extend;
    out.indexValid = inp.indexValid;
    out.pc = cloneAddr(inp.pc);
    let a: Addr | null;
    const n = octOrDec(inp.operand);
    if (n !== null) {
      if (n < 0o10 || n > 0o3777) return;
      a = pseudoToStruct(n);
    } else {
      a = this.fetchSymbolPlusOffset(inp.pc, inp.operand, '');
      if (!a) return;
      a = incPc(a, this.opcodeOffset);
    }
    if (a.invalid || !a.erasable || a.sreg > 0o1777) return;
    out.ebank.last = cloneAddr(out.ebank.current);
    out.ebank.current = a;
    out.ebank.oneshot = true;
  }

  private parseSBANKEquals(inp: Input, out: Output): void {
    out.pc = cloneAddr(inp.pc);
    if (!inp.operand) return;
    let a: Addr | null;
    const n = octOrDec(inp.operand);
    if (n !== null) a = pseudoToStruct(n);
    else {
      a = this.fetchSymbolPlusOffset(inp.pc, inp.operand, '');
      if (!a) return;
      a = incPc(a, this.opcodeOffset);
    }
    if (a.invalid || !a.fixed || a.sreg < 0o2000 || a.sreg > 0o3777) return;
    if (a.fb >= 0o30 && a.fb <= 0o37) {
      out.sbank.last = out.sbank.current;
      out.sbank.current = a.sup ? 4 : 3;
    } else {
      out.sbank.current = 0;
      return;
    }
    out.sbank.oneshot = true;
  }

  // ----------------------------------------------------------- data words

  private parseOCT(inp: Input, out: Output): void {
    out.pc = incPc(inp.pc, 1);
    out.numWords = 1;
    out.words[0] = ILLEGAL;
    const m = /^([+-]?)([0-7]+)$/.exec(inp.operand);
    if (!m) {
      out.error = `Bad octal "${inp.operand}".`;
      return;
    }
    let v = parseInt(m[2], 8) & 0o77777;
    if (m[1] === '-') v = 0o77777 & ~v;
    out.words[0] = v;
  }

  private parse2OCT(inp: Input, out: Output): void {
    out.pc = incPc(inp.pc, 2);
    out.numWords = 2;
    out.words[0] = ILLEGAL;
    const m = /^([+-]?)([0-7]+)$/.exec(inp.operand);
    if (!m) return;
    const v1 = parseInt(m[2], 8);
    const v2 = /^[0-7]+/.exec(inp.mod1);
    let v = v2 ? ((v1 & 0o77777) * 0o100000 + (parseInt(v2[0], 8) & 0o77777)) : (v1 & 0o7777777777);
    v &= 0o7777777777;
    if (m[1] === '-') v = ~v;
    out.words[0] = 0o77777 & (v >> 15);
    out.words[1] = 0o77777 & v;
  }

  private parseDEC(inp: Input, out: Output): void {
    out.pc = incPc(inp.pc, 1);
    out.numWords = 1;
    out.words[0] = ILLEGAL;
    if (!inp.operand) return;
    let x: number;
    if (inp.operand[0] === 'E' || inp.operand[0] === 'B') {
      x = scaleFactor(inp.operand) * scaleFactor(inp.mod1);
    } else {
      x = strtod(inp.operand) * scaleFactor(inp.mod1) * scaleFactor(inp.mod2);
    }
    let sign = false;
    if (inp.operand[0] === '-') {
      sign = true;
      x = -x;
    }
    let value: number;
    if (fuzzedIsInt(x)) value = Math.trunc(x);
    else {
      if (x >= 1) {
        out.error = 'DEC fraction out of range.';
        return;
      }
      value = 0;
      for (let i = 0; i < 14; i++) {
        value <<= 1;
        if (x >= 0.5) {
          value++;
          x -= 0.5;
        }
        x *= 2;
      }
      if (x >= 0.5 && value < 0x3fff) value++;
    }
    if (sign) value = 0x7fff & ~value;
    out.words[0] = value;
  }

  private parse2DEC(inp: Input, out: Output): void {
    out.pc = incPc(inp.pc, 2);
    out.numWords = 2;
    out.words[0] = ILLEGAL;
    out.words[1] = ILLEGAL;
    if (!inp.operand) return;
    let val: number;
    let m1: string;
    let m2: string;
    let operand = inp.operand;
    if (operand[0] === 'E' || operand[0] === 'B') {
      val = 1;
      m1 = operand;
      m2 = inp.mod1;
    } else {
      const e = operand.indexOf('E');
      const b = operand.indexOf('B');
      if (e >= 0 || b >= 0) {
        m1 = '';
        m2 = '';
        if (e >= 0 && b >= 0) {
          if (e < b) {
            m2 = operand.slice(b);
            m1 = operand.slice(e, b);
          } else {
            m1 = operand.slice(e);
            m2 = operand.slice(b, e);
          }
          operand = operand.slice(0, Math.min(e, b));
        } else if (e >= 0) {
          m1 = operand.slice(e);
          operand = operand.slice(0, e);
        } else {
          m1 = operand.slice(b);
          operand = operand.slice(0, b);
        }
        val = strtod(operand);
      } else {
        if (inp.mod1 === 'E' || inp.mod1 === 'B') {
          m1 = inp.mod1 + inp.mod2;
          m2 = inp.extra;
        } else {
          m1 = inp.mod1;
          m2 = inp.mod2 + inp.extra;
        }
        val = strtod(operand);
      }
    }
    let x = val * scaleFactor(m1) * scaleFactor(m2);
    let sign = false;
    if (inp.operand[0] === '-') {
      sign = true;
      x = -x;
    }
    let value: number;
    if (fuzzedIsInt(x)) value = Math.trunc(x);
    else {
      if (x >= 1) {
        out.error = '2DEC fraction out of range.';
        return;
      }
      value = 0;
      for (let i = 0; i < 28; i++) {
        value <<= 1;
        if (x >= 0.5) {
          value++;
          x -= 0.5;
        }
        x *= 2;
      }
      if (x >= 0.5 && value < 0x0fffffff) value++;
    }
    let lo = value & 0x3fff;
    let hi = (value >> 14) & 0x3fff;
    if (sign) {
      hi = ~hi & 0x7fff;
      lo = ~lo & 0x7fff;
    }
    out.words[0] = hi;
    out.words[1] = lo;
  }

  private parseVN(inp: Input, out: Output): void {
    out.pc = incPc(inp.pc, 1);
    out.numWords = 1;
    out.words[0] = ILLEGAL;
    if (!/^\d+$/.test(inp.operand)) return;
    const v = parseInt(inp.operand, 10);
    out.words[0] = (v % 100) | (Math.trunc(v / 100) << 7);
  }

  // ------------------------------------------------------ address constants

  private parseCADR(inp: Input, out: Output): void {
    out.pc = incPc(inp.pc, 1);
    out.numWords = 1;
    out.words[0] = 0;
    const n = octOrDec(inp.operand);
    let a: Addr | null;
    if (n !== null && inp.mod1 === '') a = pseudoToStruct(n);
    else a = this.fetchSymbolPlusOffset(inp.pc, inp.operand, inp.mod1 + inp.mod2);
    if (!a) {
      out.error = `Undefined symbol "${inp.operand}".`;
      return;
    }
    if (a.invalid || !a.address) return;
    if (!a.fixed || !a.banked) {
      out.error = 'CADR destination not in banked fixed memory.';
      return;
    }
    let v = a.value;
    if (a.sup && a.fb >= 0o30) v -= 0o10 * 0o2000;
    if (v < 0o10000 || v > 0o107777) {
      out.error = 'CADR destination out of range.';
      return;
    }
    out.words[0] = v - 0o10000;
  }

  private parseGENADR(inp: Input, out: Output): void {
    out.pc = incPc(inp.pc, 1);
    out.numWords = 1;
    const n = octOrDec(inp.operand);
    let a: Addr | null;
    if (n !== null && inp.mod1 === '') a = incPc(inp.pc, n);
    else a = this.fetchSymbolPlusOffset(inp.pc, inp.operand, inp.mod1);
    if (!a) {
      out.words[0] = 0;
      out.error = `Undefined symbol "${inp.operand}".`;
      return;
    }
    if (a.invalid) return;
    if (a.constant) a = pseudoToStruct(a.value);
    if (!a.address) return;
    out.words[0] = a.sreg;
  }

  private parseECADR(inp: Input, out: Output): void {
    out.pc = incPc(inp.pc, 1);
    out.numWords = 1;
    out.words[0] = 0;
    const n = octOrDec(inp.operand);
    let a: Addr | null;
    if (n !== null && inp.mod1 === '') a = incPc(inp.pc, n);
    else a = this.fetchSymbolPlusOffset(inp.pc, inp.operand, inp.mod1);
    if (!a || a.invalid) return;
    if (a.constant && !a.address) {
      if (a.value < 0o1400) {
        a.constant = false;
        a.address = true;
        a.erasable = true;
        a.banked = false;
        a.sreg = a.value;
      } else if (a.value < 0o4000) {
        a.constant = false;
        a.address = true;
        a.erasable = true;
        a.banked = true;
        a.eb = Math.floor(a.value / 0o400) & 7;
        a.sreg = (a.value % 0o400) + 0o1400;
      }
    }
    if (!a.address || !a.erasable || a.value < 0 || a.value > 0o3777) return;
    out.words[0] = a.value;
  }

  private parse2FCADR(inp: Input, out: Output): void {
    out.pc = incPc(inp.pc, 2);
    out.numWords = 2;
    out.words[0] = 0;
    const a = this.fetchSymbolPlusOffset(inp.pc, inp.operand, inp.mod1);
    if (!a || a.invalid || !a.address || !a.fixed) return;
    if (a.sreg >= 0o2000 && a.sreg <= 0o3777) {
      out.words[0] = (a.fb << 10) | (a.sreg - 0o2000);
      out.words[1] = a.sreg;
    } else if (a.sreg >= 0o4000 && a.sreg <= 0o7777) {
      out.words[0] = a.sreg;
      out.words[1] = a.sreg;
    }
  }

  private ebankOf(e: EBank): number {
    return (e.current.sreg >= 0 && e.current.sreg < 0o1400) ? Math.floor(e.current.sreg / 0o400) : e.current.eb;
  }

  private parseBBCON(star: boolean, inp: Input, out: Output): void {
    out.pc = incPc(inp.pc, 1);
    out.numWords = 1;
    out.words[0] = 0;
    let a: Addr | null;
    const n = octOrDec(inp.operand);
    if ((n !== null && inp.mod1 === '') || star) {
      a = incPc(inp.pc, n ?? 0);
    } else {
      a = this.fetchSymbolPlusOffset(inp.pc, inp.operand, inp.mod1);
    }
    if (star) {
      // The bank of the last non-empty fixed bank.
      let bank = 0o43;
      let highest = 0;
      for (; bank >= 0; bank--) {
        highest = this.priorUsed[bank];
        if (highest > 0) break;
      }
      a = blankAddr();
      a.address = true;
      a.banked = true;
      a.fixed = true;
      a.fb = bank >= 0o40 ? bank - 0o10 : bank;
      a.sup = bank >= 0o40;
      a.sreg = (0o4000 + highest) & 0o7777;
    }
    if (!a || a.invalid || !a.address || !a.fixed || a.sreg < 0o2000 || a.sreg > 0o7777) return;
    let v = a.banked ? a.fb : Math.floor(a.sreg / 0o2000);
    v = (v << 10) | this.ebankOf(inp.ebank);
    if (a.fb >= 0o30 && a.fb <= 0o37) v |= (a.sup ? 4 : 3) << 4;
    else v |= inp.sbank.current << 4;
    out.words[0] = v;
  }

  private parse2CADR(inp: Input, out: Output): void {
    out.pc = incPc(inp.pc, 2);
    out.numWords = 2;
    out.words[0] = 0;
    out.words[1] = 0;
    const a = this.fetchSymbolPlusOffset(inp.pc, inp.operand, inp.mod1);
    if (!a) {
      out.error = `Undefined symbol "${inp.operand}".`;
      return;
    }
    if (a.invalid || !a.address) return;
    out.words[0] = a.sreg;
    let w1 = this.ebankOf(inp.ebank);
    if (a.sreg >= 0o2000) {
      if (a.sreg > 0o7777) return;
      w1 |= (a.sreg < 0o4000 ? a.fb : Math.floor(a.sreg / 0o2000)) << 10;
    }
    if (a.fb >= 0o30 && a.fb <= 0o37) w1 |= (a.sup ? 4 : 3) << 4;
    else w1 |= inp.sbank.current << 4;
    out.words[1] = w1;
  }

  // ------------------------------------------------------------- checksums

  /**
   * Fill the end of each used bank as the original YUL assembler did: up to
   * two "TC self" words, then a checksum word chosen so that the one's
   * complement sum of the bank equals plus or minus its bank number.
   */
  private addChecksums(): void {
    for (let bank = 0; bank < NUM_BANKS; bank++) {
      let value = this.used[bank];
      if (value <= 0) continue;
      const offset = bank === 2 ? 0o4000 : bank === 3 ? 0o6000 : 0o2000;
      const base = bank * BANK_SIZE;
      const free = (v: number) => !this.written[base + v];
      if (value < 0o1776) {
        if (!free(value)) continue;
        this.objectCode[base + value] = value + offset;
        value++;
      }
      if (value < 0o1777) {
        if (!free(value)) continue;
        this.objectCode[base + value] = value + offset;
        value++;
      }
      if (value < 0o2000 && free(value)) {
        let sum = 0;
        for (let k = 0; k < value; k++) sum = onesAdd(sum, this.objectCode[base + k] & 0o77777);
        const bugger = (sum & 0o40000) === 0
          ? onesAdd(bank, 0o77777 & ~sum)
          : onesAdd(0o77777 & ~bank, 0o77777 & ~sum);
        this.objectCode[base + value] = bugger;
      }
    }
  }
}

/** Assemble a program given a function that returns each source file's text. */
export function assemble(mainFile: string, readFile: FileReader): AssemblyResult {
  return new Assembler(readFile).assemble(mainFile);
}
