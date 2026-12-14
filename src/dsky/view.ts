// Browser rendering of the DSKY: warning lamps on the left, the
// electroluminescent display on the right and the keyboard below.

import type { DisplayState, DskyKey, LampName } from './dsky.ts';

const LAMPS: (LampName | '')[] = [
  'UPLINK ACTY', 'TEMP',
  'NO ATT', 'GIMBAL LOCK',
  'STBY', 'PROG',
  'KEY REL', 'RESTART',
  'OPR ERR', 'TRACKER',
  'PRIO DISP', 'ALT',
  'NO DAP', 'VEL',
];

// Keyboard: [label, key, column, row span start]. Outer columns hold two
// tall keys, the five inner columns three keys each, as on the real DSKY.
const KEYS: [string, DskyKey, number, number, number][] = [
  ['VERB', 'VERB', 1, 2, 3], ['NOUN', 'NOUN', 1, 5, 3],
  ['+', '+', 2, 1, 2], ['−', '-', 2, 3, 2], ['0', '0', 2, 5, 2],
  ['7', '7', 3, 1, 2], ['4', '4', 3, 3, 2], ['1', '1', 3, 5, 2],
  ['8', '8', 4, 1, 2], ['5', '5', 4, 3, 2], ['2', '2', 4, 5, 2],
  ['9', '9', 5, 1, 2], ['6', '6', 5, 3, 2], ['3', '3', 5, 5, 2],
  ['CLR', 'CLR', 6, 1, 2], ['PRO', 'PRO', 6, 3, 2], ['KEY REL', 'KEY REL', 6, 5, 2],
  ['ENTR', 'ENTR', 7, 2, 3], ['RSET', 'RSET', 7, 5, 3],
];

const KEYBOARD_MAP: Record<string, DskyKey> = {
  v: 'VERB', n: 'NOUN', '+': '+', '=': '+', '-': '-', Enter: 'ENTR', e: 'ENTR',
  Backspace: 'CLR', c: 'CLR', p: 'PRO', r: 'RSET', k: 'KEY REL',
};

export class DskyView {
  private lampEls = new Map<string, HTMLElement>();
  private fields = new Map<string, HTMLElement>();
  private onKey: (key: DskyKey) => void;

  constructor(root: HTMLElement, onKey: (key: DskyKey) => void) {
    this.onKey = onKey;
    root.innerHTML = `
      <div class="panel">
        <div class="lamps"></div>
        <div class="display">
          <div class="cell comp"><span class="label">COMP<br>ACTY</span></div>
          <div class="cell"><span class="label">PROG</span><span class="digits" data-f="prog"></span></div>
          <div class="cell"><span class="label">VERB</span><span class="digits" data-f="verb"></span></div>
          <div class="cell"><span class="label">NOUN</span><span class="digits" data-f="noun"></span></div>
          <div class="reg"><span class="digits" data-f="r1"></span></div>
          <div class="reg"><span class="digits" data-f="r2"></span></div>
          <div class="reg"><span class="digits" data-f="r3"></span></div>
        </div>
      </div>
      <div class="keys"></div>`;
    const lamps = root.querySelector('.lamps')!;
    for (const name of LAMPS) {
      const el = document.createElement('div');
      el.className = 'lamp' + (name === 'TEMP' || name === 'GIMBAL LOCK' || name === 'PROG' || name === 'RESTART' ||
        name === 'TRACKER' || name === 'ALT' || name === 'VEL' ? ' amber' : '');
      el.innerHTML = name.replace(' ', '<br>');
      lamps.appendChild(el);
      if (name) this.lampEls.set(name, el);
    }
    this.lampEls.set('COMP ACTY', root.querySelector('.comp .label')!);
    for (const el of root.querySelectorAll<HTMLElement>('[data-f]')) this.fields.set(el.dataset.f!, el);
    const keys = root.querySelector('.keys')!;
    for (const [label, key, col, row, span] of KEYS) {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = label;
      b.style.gridColumn = String(col);
      b.style.gridRow = `${row} / span ${span}`;
      b.addEventListener('click', () => this.onKey(key));
      keys.appendChild(b);
    }
  }

  bindKeyboard(target: Window): void {
    target.addEventListener('keydown', (e) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.target instanceof HTMLElement && /^(INPUT|SELECT|TEXTAREA)$/.test(e.target.tagName)) return;
      const key: DskyKey | undefined = /^[0-9]$/.test(e.key) ? (e.key as DskyKey) : KEYBOARD_MAP[e.key] ?? KEYBOARD_MAP[e.key.toLowerCase()];
      if (key) {
        e.preventDefault();
        this.onKey(key);
      }
    });
  }

  render(d: DisplayState): void {
    for (const [name, el] of this.lampEls) el.classList.toggle('on', d.lamps[name as LampName]);
    for (const f of ['prog', 'verb', 'noun', 'r1', 'r2', 'r3'] as const) {
      const el = this.fields.get(f)!;
      const text = d[f].replace(/ /g, ' '); // keep digit positions when blank
      if (el.textContent !== text) el.textContent = text;
    }
  }
}
