import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseBinsource } from '../src/asm/binsource.ts';
import { assembleProgram, referenceListing } from './helpers.ts';

test('Luminary099 assembles without errors', () => {
  const r = assembleProgram('Luminary099');
  assert.deepEqual(r.errors, []);
});

test('Luminary099 matches the reference rope word for word', async (t) => {
  const text = await referenceListing('Luminary099');
  if (!text) {
    t.skip('reference listing could not be downloaded');
    return;
  }
  const ref = parseBinsource(text).words;
  const rope = assembleProgram('Luminary099').rope;
  const diffs: string[] = [];
  let compared = 0;
  for (let i = 0; i < ref.length; i++) {
    if (ref[i] < 0) continue;
    compared++;
    if (ref[i] !== rope[i]) {
      diffs.push(`bank ${(i >> 10).toString(8)} offset ${(i & 0o1777).toString(8)}: ` +
        `expected ${ref[i].toString(8)}, got ${rope[i].toString(8)}`);
    }
  }
  assert.ok(compared > 36000, `only ${compared} words compared`);
  assert.deepEqual(diffs.slice(0, 20), []);
});
