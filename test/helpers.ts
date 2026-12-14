import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { assemble, type AssemblyResult } from '../src/asm/assembler.ts';

const cache = new Map<string, AssemblyResult>();

export function assembleProgram(name: string): AssemblyResult {
  let r = cache.get(name);
  if (!r) {
    const dir = join('agc-source', name);
    r = assemble('MAIN.agc', (f) => readFileSync(join(dir, f), 'utf8'));
    cache.set(name, r);
  }
  return r;
}

/**
 * Fetch a reference rope listing from the Virtual AGC project, cached in
 * .cache/. Returns null when it can't be downloaded (e.g. offline).
 */
export async function referenceListing(name: string): Promise<string | null> {
  const file = join('.cache', `${name}.binsource`);
  if (existsSync(file)) return readFileSync(file, 'utf8');
  const url = `https://raw.githubusercontent.com/virtualagc/virtualagc/master/${name}/${name}.binsource`;
  try {
    const res = await fetch(url);
    if (!res.ok) return null;
    const text = await res.text();
    mkdirSync('.cache', { recursive: true });
    writeFileSync(file, text);
    return text;
  } catch {
    return null;
  }
}
