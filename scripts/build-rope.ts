// Assemble the AGC programs in agc-source/ into core rope images that the
// browser app loads. Output: public/ropes/<Program>.bin, 36 banks x 1024
// words, each word a little-endian uint16, banks in order 0..43 (octal).
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { assemble } from '../src/asm/assembler.ts';

const programs = process.argv.slice(2).length ? process.argv.slice(2) : ['Luminary099'];
mkdirSync('public/ropes', { recursive: true });
for (const name of programs) {
  const dir = join('agc-source', name);
  const t0 = performance.now();
  const res = assemble('MAIN.agc', (f) => readFileSync(join(dir, f), 'utf8'));
  for (const e of res.errors) console.error(`${name}: ${e}`);
  if (res.errors.length) process.exitCode = 1;
  const bytes = new Uint8Array(res.rope.buffer, res.rope.byteOffset, res.rope.byteLength);
  writeFileSync(join('public/ropes', `${name}.bin`), bytes);
  console.log(`${name}: ${res.passes} passes, ${Math.round(performance.now() - t0)} ms -> public/ropes/${name}.bin`);
}
