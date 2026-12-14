// Opcode tables for the Block II AGC assembler.

/**
 * Interpretive (virtual machine) opcodes. `code` is the 7-bit opcode,
 * `operands` how many operand words follow, `nnnn` the extra bits merged into
 * constant operands of switch (low bits 01) and shift (low bits 02)
 * instructions, and `inc` whether each operand address is stored plus one.
 */
export interface InterpOp {
  code: number;
  operands: number;
  nnnn: number;
  inc: [number, number];
}

const I = (code: number, operands: number, nnnn = 0, inc: [number, number] = [0, 0]): InterpOp =>
  ({ code, operands, nnnn, inc });
const P: [number, number] = [1, 0];

export const INTERPRETIVE: Record<string, InterpOp> = {
  'ABS': I(0o130, 0), 'ABVAL': I(0o130, 0), 'ARCCOS': I(0o50, 0), 'ACOS': I(0o50, 0),
  'ARCSIN': I(0o40, 0), 'ASIN': I(0o40, 0),
  'AXC,1': I(0o16, 1), 'AXC,2': I(0o12, 1), 'AXT,1': I(0o6, 1), 'AXT,2': I(0o2, 1),
  'BDDV': I(0o111, 1, 0, P), 'BDDV*': I(0o113, 1, 0, P),
  'BDSU': I(0o155, 1, 0, P), 'BDSU*': I(0o157, 1, 0, P),
  'BHIZ': I(0o146, 1), 'BMN': I(0o136, 1),
  'BOFCLR': I(0o162, 2, 0o241), 'BOF': I(0o162, 2, 0o341), 'BOFF': I(0o162, 2, 0o341),
  'BOFINV': I(0o162, 2, 0o141), 'BOFSET': I(0o162, 2, 0o41), 'BON': I(0o162, 2, 0o301),
  'BONCLR': I(0o162, 2, 0o201), 'BONINV': I(0o162, 2, 0o101), 'BONSET': I(0o162, 2, 0o1),
  'BOV': I(0o176, 1), 'BOVB': I(0o172, 1), 'BPL': I(0o132, 1),
  'BVSU': I(0o131, 1, 0, P), 'BVSU*': I(0o133, 1, 0, P),
  'BZE': I(0o122, 1), 'CALL': I(0o152, 1), 'CALRB': I(0o152, 1),
  'CCALL': I(0o65, 2, 0, P), 'CCALL*': I(0o67, 2, 0, P),
  'CGOTO': I(0o21, 2, 0, P), 'CGOTO*': I(0o23, 2, 0, P),
  'CLEAR': I(0o162, 1, 0o261), 'CLR': I(0o162, 1, 0o261), 'CLRGO': I(0o162, 2, 0o221),
  'COS': I(0o30, 0), 'COSINE': I(0o30, 0),
  'DAD': I(0o161, 1, 0, P), 'DAD*': I(0o163, 1, 0, P), 'DCOMP': I(0o100, 0),
  'DDV': I(0o105, 1, 0, P), 'DDV*': I(0o107, 1, 0, P),
  'DLOAD': I(0o31, 1, 0, P), 'DLOAD*': I(0o33, 1, 0, P),
  'DMP': I(0o171, 1, 0, P), 'DMP*': I(0o173, 1, 0, P),
  'DMPR': I(0o101, 1, 0, P), 'DMPR*': I(0o103, 1, 0, P),
  'DOT': I(0o135, 1, 0, P), 'DOT*': I(0o137, 1, 0, P), 'DSQ': I(0o60, 0),
  'DSU': I(0o151, 1, 0, P), 'DSU*': I(0o153, 1, 0, P),
  'EXIT': I(0o0, 0), 'GOTO': I(0o126, 1), 'INCR,1': I(0o66, 1), 'INCR,2': I(0o62, 1),
  'INVERT': I(0o162, 1, 0o161), 'INVGO': I(0o162, 2, 0o121), 'ITA': I(0o156, 1), 'ITCQ': I(0o160, 0),
  'LXA,1': I(0o26, 1), 'LXA,2': I(0o22, 1), 'LXC,1': I(0o36, 1), 'LXC,2': I(0o32, 1),
  'MXV': I(0o55, 1, 0, P), 'MXV*': I(0o57, 1, 0, P), 'NORM': I(0o75, 1, 0, P), 'NORM*': I(0o77, 1, 0, P),
  'PDDL': I(0o51, 1, 0, P), 'PDDL*': I(0o53, 1, 0, P), 'PDVL': I(0o61, 1, 0, P), 'PDVL*': I(0o63, 1, 0, P),
  'PUSH': I(0o170, 0), 'ROUND': I(0o70, 0), 'RTB': I(0o142, 1), 'RVQ': I(0o160, 0),
  'SET': I(0o162, 1, 0o61), 'SETGO': I(0o162, 2, 0o21),
  'SETPD': I(0o175, 1, 0, P), 'SIGN': I(0o11, 1, 0, P), 'SIGN*': I(0o13, 1, 0, P),
  'SIN': I(0o20, 0), 'SINE': I(0o20, 0),
  'SL': I(0o115, 1, 0o20202, P), 'SL*': I(0o117, 1, 0o20202, P),
  'SLOAD': I(0o41, 1, 0, P), 'SLOAD*': I(0o43, 1, 0, P),
  'SL1': I(0o24, 0), 'SL1R': I(0o4, 0), 'SL2': I(0o64, 0), 'SL2R': I(0o44, 0),
  'SL3': I(0o124, 0), 'SL3R': I(0o104, 0), 'SL4': I(0o164, 0), 'SL4R': I(0o144, 0),
  'SLR': I(0o115, 1, 0o21202, P), 'SLR*': I(0o117, 1, 0o21202, P), 'SQRT': I(0o10, 0),
  'SR': I(0o115, 1, 0o20602, P), 'SR*': I(0o117, 1, 0o20602, P),
  'SR1': I(0o34, 0), 'SR1R': I(0o14, 0), 'SR2': I(0o74, 0), 'SR2R': I(0o54, 0),
  'SR3': I(0o134, 0), 'SR3R': I(0o114, 0), 'SR4': I(0o174, 0), 'SR4R': I(0o154, 0),
  'SRR': I(0o115, 1, 0o21602, P), 'SRR*': I(0o117, 1, 0o21602, P),
  'SSP': I(0o45, 2, 0, P), 'SSP*': I(0o47, 1, 0, P), 'STADR': I(0o150, 0), 'STQ': I(0o156, 1),
  'SXA,1': I(0o46, 1), 'SXA,2': I(0o42, 1), 'TAD': I(0o5, 1, 0, P), 'TAD*': I(0o7, 1, 0, P),
  'TIX,1': I(0o76, 1), 'TIX,2': I(0o72, 1), 'TLOAD': I(0o25, 1, 0, P), 'TLOAD*': I(0o27, 1, 0, P),
  'UNIT': I(0o120, 0), 'V/SC': I(0o35, 1, 0, P), 'V/SC*': I(0o37, 1, 0, P),
  'VAD': I(0o121, 1, 0, P), 'VAD*': I(0o123, 1, 0, P), 'VCOMP': I(0o100, 0), 'VDEF': I(0o110, 0),
  'VLOAD': I(0o1, 1, 0, P), 'VLOAD*': I(0o3, 1, 0, P),
  'VPROJ': I(0o145, 1, 0, P), 'VPROJ*': I(0o147, 1, 0, P),
  'VSL': I(0o115, 1, 0o20202, P), 'VSL*': I(0o117, 1, 0o20202, P),
  'VSL1': I(0o4, 0), 'VSL2': I(0o24, 0), 'VSL3': I(0o44, 0), 'VSL4': I(0o64, 0),
  'VSL5': I(0o104, 0), 'VSL6': I(0o124, 0), 'VSL7': I(0o144, 0), 'VSL8': I(0o164, 0),
  'VSQ': I(0o140, 0), 'VSR': I(0o115, 1, 0o20602, P), 'VSR*': I(0o117, 1, 0o20602, P),
  'VSR1': I(0o14, 0), 'VSR2': I(0o34, 0), 'VSR3': I(0o54, 0), 'VSR4': I(0o74, 0),
  'VSR5': I(0o114, 0), 'VSR6': I(0o134, 0), 'VSR7': I(0o154, 0), 'VSR8': I(0o174, 0),
  'VSU': I(0o125, 1, 0, P), 'VSU*': I(0o127, 1, 0, P),
  'VXM': I(0o71, 1, 0, P), 'VXM*': I(0o73, 1, 0, P), 'VXSC': I(0o15, 1, 0, P), 'VXSC*': I(0o17, 1, 0, P),
  'VXV': I(0o141, 1, 0, P), 'VXV*': I(0o143, 1, 0, P),
  'XAD,1': I(0o106, 1), 'XAD,2': I(0o102, 1), 'XCHX,1': I(0o56, 1), 'XCHX,2': I(0o52, 1),
  'XSU,1': I(0o116, 1), 'XSU,2': I(0o112, 1),
};

// Flags describing how a basic instruction's address field is formed.
export const F = {
  PC0: 1 << 0, PC1: 1 << 1, PC2: 1 << 2, PC3: 1 << 3, PC4: 1 << 4, PC5: 1 << 5, PC6: 1 << 6, PC7: 1 << 7,
  QC0: 1 << 8, QC1: 1 << 9, QC2: 1 << 10, QC3: 1 << 11, QCNOT0: 1 << 12,
  FIXED: 1 << 13, ERASABLE: 1 << 14, ENUMBER: 1 << 15, KPLUS1: 1 << 16, EXTENDED: 1 << 17,
};
export const PCMASK = F.PC0 | F.PC1 | F.PC2 | F.PC3 | F.PC4 | F.PC5 | F.PC6 | F.PC7;
export const QCMASK = F.QC0 | F.QC1 | F.QC2 | F.QC3;

/** Basic (machine) instructions: base opcode and address-field flags. */
export const BASIC: Record<string, [number, number]> = {
  'AD': [0o60000, F.ENUMBER],
  'ADS': [0o20000, F.QC3],
  'AUG': [0o20000, F.EXTENDED | F.QC2],
  'BZMF': [0o60000, F.EXTENDED | F.QCNOT0],
  'BZF': [0o10000, F.EXTENDED | F.QCNOT0],
  'CA': [0o30000, F.ENUMBER],
  'CAE': [0o30000, F.ERASABLE | F.ENUMBER],
  'CAF': [0o30000, F.FIXED | F.ENUMBER],
  'CCS': [0o10000, F.QC0 | F.ENUMBER],
  'CS': [0o40000, F.ENUMBER],
  'DAS': [0o20000, F.QC0 | F.KPLUS1],
  'DCA': [0o30000, F.EXTENDED | F.KPLUS1 | F.ENUMBER],
  'DCS': [0o40000, F.EXTENDED | F.KPLUS1 | F.ENUMBER],
  'DIM': [0o20000, F.EXTENDED | F.QC3],
  'DNCHAN': [0o34000, F.PC0 | F.ENUMBER],
  'DV': [0o10000, F.EXTENDED | F.QC0],
  'DXCH': [0o50000, F.QC1 | F.KPLUS1 | F.ENUMBER],
  'EDRUPT': [0o0, F.EXTENDED | F.PC7],
  'LXCH': [0o20000, F.QC1 | F.ENUMBER],
  'INCR': [0o20000, F.QC2],
  'MASK': [0o70000, 0],
  'MSK': [0o70000, 0],
  'MP': [0o70000, F.EXTENDED],
  'MSU': [0o20000, F.EXTENDED | F.QC0 | F.ENUMBER],
  'QXCH': [0o20000, F.EXTENDED | F.QC1 | F.ENUMBER],
  'RAND': [0o0, F.EXTENDED | F.PC2 | F.ENUMBER],
  'READ': [0o0, F.EXTENDED | F.PC0 | F.ENUMBER],
  'ROR': [0o0, F.EXTENDED | F.PC4 | F.ENUMBER],
  'RXOR': [0o0, F.EXTENDED | F.PC6 | F.ENUMBER],
  'SU': [0o60000, F.EXTENDED | F.QC0 | F.ENUMBER],
  'TC': [0o0, F.ENUMBER],
  'TCR': [0o0, F.ENUMBER],
  'TCF': [0o10000, F.QCNOT0 | F.ENUMBER],
  'TS': [0o50000, F.QC2 | F.ENUMBER],
  'WAND': [0o0, F.EXTENDED | F.PC3 | F.ENUMBER],
  'WOR': [0o0, F.EXTENDED | F.PC5 | F.ENUMBER],
  'WRITE': [0o0, F.EXTENDED | F.PC1 | F.ENUMBER],
  'XCH': [0o50000, F.QC3 | F.ENUMBER],
};

/** Instructions that are shorthand for another instruction and operand. */
export const ALIASES: Record<string, [string, string]> = {
  'COM': ['CS', 'A'], 'DCOM': ['DCS', 'A'], 'DDOUBL': ['DAS', 'A'], 'DOUBLE': ['AD', 'A'],
  'DTCB': ['DXCH', 'Z'], 'DTCF': ['DXCH', '$4'], 'EXTEND': ['TC', '$6'], 'INHINT': ['TC', '$4'],
  'OVSK': ['TS', 'A'], 'RELINT': ['TC', '$3'], 'RESUME': ['INDEX', '$17'], 'RETURN': ['TC', 'Q'],
  'SQUARE': ['MP', 'A'], 'TCAA': ['TS', 'Z'], 'XLQ': ['TC', 'L'], 'XXALQ': ['TC', 'A'],
  'ZL': ['LXCH', '$7'], 'ZQ': ['QXCH', '$7'],
};

/** Pseudo-ops that are accepted and ignored. */
export const NO_OPS = new Set(['BNKSUM', 'COUNT', 'COUNT*', 'MEMORY', 'SUBRO']);
