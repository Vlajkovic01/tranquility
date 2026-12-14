import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Agc, MCT_PER_SECOND } from '../src/agc/cpu.ts';
import { Dsky, type DskyKey } from '../src/dsky/dsky.ts';
import { assembleProgram } from './helpers.ts';

function boot() {
  const agc = new Agc(assembleProgram('Luminary099').rope);
  const dsky = new Dsky(agc);
  const run = (seconds: number) => {
    const end = agc.cycles + Math.round(seconds * MCT_PER_SECOND);
    while (agc.cycles < end) {
      agc.run(1000);
      dsky.tick();
    }
  };
  const type = (...keys: DskyKey[]) => {
    for (const k of keys) {
      dsky.press(k);
      run(0.25);
    }
  };
  return { agc, dsky, run, type };
}

/** Seconds shown by V16N36 (R1 hours, R2 minutes, R3 hundredths of a second). */
function shownTime(d: { r1: string; r2: string; r3: string }): number {
  return Number(d.r1) * 3600 + Number(d.r2) * 60 + Number(d.r3) / 100;
}

test('Luminary099 boots and keeps running without hardware alarms', () => {
  const { agc, run } = boot();
  run(5);
  assert.equal(agc.restarts, 0, `restarted: ${agc.lastAlarm}`);
  // The interrupt-driven clock (TIME1/TIME2) is counting in hundredths of a second.
  const centiseconds = agc.mem[0o24] * 0o40000 + agc.mem[0o25];
  assert.ok(centiseconds >= 490 && centiseconds <= 510, `clock reads ${centiseconds}`);
});

test('V35E lights every lamp and shows 8 in every digit', () => {
  const { agc, dsky, run, type } = boot();
  run(2);
  type('VERB', '3', '5', 'ENTR');
  run(1);
  const d = dsky.read();
  assert.equal(d.prog, '88');
  assert.equal(d.r1, '+88888');
  assert.equal(d.r2, '+88888');
  assert.equal(d.r3, '+88888');
  for (const lamp of ['UPLINK ACTY', 'NO ATT', 'STBY', 'TEMP', 'GIMBAL LOCK', 'PROG', 'RESTART', 'TRACKER', 'ALT', 'VEL'] as const) {
    assert.ok(d.lamps[lamp], `${lamp} should be lit`);
  }
  // VERB and NOUN flash during the test; look at them while lit.
  run(0.5);
  const later = dsky.read();
  assert.ok(later.verb === '88' || d.verb === '88');
  assert.equal(agc.restarts, 0);
});

test('V16N36E shows the mission clock, and it advances', () => {
  const { agc, dsky, run, type } = boot();
  run(2);
  type('VERB', '1', '6', 'NOUN', '3', '6', 'ENTR');
  run(1);
  const first = dsky.read();
  assert.equal(first.verb, '16');
  assert.equal(first.noun, '36');
  run(3);
  const second = dsky.read();
  const dt = shownTime(second) - shownTime(first);
  assert.ok(dt > 2.5 && dt < 3.5, `clock moved ${dt} s in 3 s (${first.r3} -> ${second.r3})`);
  assert.equal(agc.restarts, 0);
});
