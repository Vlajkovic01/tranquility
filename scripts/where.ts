// Debug helper: print the source line that produced given rope words.
// Usage: node scripts/where.ts <srcDir> <bank>:<addr> ...   (octal)
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Assembler, BANK_SIZE } from '../src/asm/assembler.ts';
const [dir, ...locs] = process.argv.slice(2);
const a = new Assembler((n) => readFileSync(join(dir, n), 'utf8'));
const r = a.assemble('MAIN.agc');
for (const l of locs) {
  const [b, addr] = l.split(':').map((x) => parseInt(x, 8));
  const idx = b * BANK_SIZE + (addr & 0o1777);
  for (let k = idx - 2; k <= idx + 2; k++) {
    console.log(`${k === idx ? '>' : ' '} ${(k & 0o1777).toString(8)} ${r.rope[k].toString(8).padStart(5, '0')} ${a.wordSource.get(k) ?? ''}`);
  }
  console.log();
}
