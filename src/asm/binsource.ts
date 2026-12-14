// Parser for the ".binsource" rope listings published by the Virtual AGC
// project: "BANK=n" headers (octal), then 8 octal words per line, "@" for
// unused words and ";" comments. Used only to check our assembler output.

export interface RopeListing {
  /** Word values, indexed bank * 1024 + offset; -1 where the listing has "@". */
  words: Int32Array;
}

export function parseBinsource(text: string): RopeListing {
  const words = new Int32Array(0o44 * 0o2000).fill(-1);
  let bank = -1;
  let off = 0;
  for (const raw of text.split('\n')) {
    const line = raw.replace(/;.*/, '').trim();
    if (!line) continue;
    const m = /^BANK=([0-7]+)/.exec(line);
    if (m) {
      bank = parseInt(m[1], 8);
      off = 0;
      continue;
    }
    if (bank < 0) continue;
    for (const tok of line.split(/\s+/)) {
      if (tok !== '@') words[bank * 0o2000 + off] = parseInt(tok, 8);
      off++;
    }
  }
  return { words };
}
