import { Agc, MCT_PER_SECOND } from './agc/cpu.ts';
import { Dsky } from './dsky/dsky.ts';
import { DskyView } from './dsky/view.ts';

const ROPE = 'Luminary099';

async function loadRope(name: string): Promise<Uint16Array> {
  const res = await fetch(`${import.meta.env.BASE_URL}ropes/${name}.bin`);
  if (!res.ok) throw new Error(`Could not load the ${name} core rope (${res.status}).`);
  return new Uint16Array(await res.arrayBuffer());
}

async function start(): Promise<void> {
  const statusEl = document.getElementById('status')!;
  statusEl.textContent = `Loading ${ROPE}…`;
  const agc = new Agc(await loadRope(ROPE));
  const dsky = new Dsky(agc);

  let speed = 1;
  let paused = false;
  let measured = 0; // simulated seconds per real second, smoothed
  let last = performance.now();

  const view = new DskyView(document.getElementById('dsky')!, (key) => dsky.press(key));
  view.bindKeyboard(window);

  // Status bar with its controls.
  statusEl.innerHTML = `
    <span class="cpu"></span>
    <span class="speed"></span>
    <label>Speed <select>
      <option value="0.5">0.5×</option><option value="1" selected>1×</option>
      <option value="2">2×</option><option value="5">5×</option><option value="10">10×</option>
    </select></label>
    <button type="button" class="pause">Pause</button>
    <button type="button" class="reset">Restart AGC</button>`;
  const cpuEl = statusEl.querySelector<HTMLElement>('.cpu')!;
  const speedEl = statusEl.querySelector<HTMLElement>('.speed')!;
  const pauseBtn = statusEl.querySelector<HTMLButtonElement>('.pause')!;
  statusEl.querySelector('select')!.addEventListener('change', (e) => {
    speed = Number((e.target as HTMLSelectElement).value);
  });
  pauseBtn.addEventListener('click', () => {
    paused = !paused;
    pauseBtn.textContent = paused ? 'Run' : 'Pause';
  });
  statusEl.querySelector('.reset')!.addEventListener('click', () => {
    agc.reset();
    dsky.rows.fill(0);
  });

  const frame = (now: number) => {
    const dt = Math.min(now - last, 100) / 1000; // don't try to catch up after a stall
    last = now;
    if (!paused) {
      const target = Math.round(dt * speed * MCT_PER_SECOND);
      const t0 = performance.now();
      let done = 0;
      // Stop early if the machine can't keep up, so the page stays responsive.
      while (done < target && performance.now() - t0 < 30) {
        const n = Math.min(2000, target - done);
        agc.run(n);
        dsky.tick();
        done += n;
      }
      const simSeconds = done / MCT_PER_SECOND;
      measured = dt > 0 ? measured * 0.9 + (simSeconds / dt) * 0.1 : measured;
    } else {
      measured = 0;
    }
    view.render(dsky.read());
    const fb = (agc.mem[4] >> 10) & 0o37;
    cpuEl.textContent = `CPU ${paused ? 'paused' : 'running'} · Z ${agc.z.toString(8).padStart(4, '0')}` +
      ` · bank ${fb.toString(8).padStart(2, '0')}` +
      (agc.inInterrupt ? ' · interrupt' : '') +
      (agc.restarts ? ` · restarts ${agc.restarts} (${agc.lastAlarm})` : '');
    speedEl.textContent = `Simulation ${(measured * 100).toFixed(0)}% of real time`;
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
}

start().catch((err) => {
  document.getElementById('status')!.textContent = String(err);
});
