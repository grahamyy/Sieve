// Smart-wallet trades kept on disk, one per line, so the look-back window survives restarts.
import { readFileSync, appendFileSync, writeFileSync, renameSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

const lines = (rows) => rows.map((r) => `${JSON.stringify(r)}\n`).join('');

export class TradeLog {
  constructor(file) { this.file = file; }

  read() {
    let raw = '';
    try { raw = readFileSync(this.file, 'utf8'); } catch (e) {
      if (e.code !== 'ENOENT') console.error(`[trades] cannot read history: ${e.message}`);
    }
    // A line cut off by a restart is skipped, not fatal.
    return raw.split('\n').flatMap((line) => {
      try { return line ? [JSON.parse(line)] : []; } catch { return []; }
    });
  }

  // Losing history is better than stopping the scanner, so write errors are only logged.
  write(fn) {
    try { mkdirSync(dirname(this.file), { recursive: true }); fn(); } catch (e) {
      console.error(`[trades] cannot save history: ${e.message}`);
    }
  }

  append(rows) {
    if (rows.length) this.write(() => appendFileSync(this.file, lines(rows)));
  }

  rewrite(rows) {
    this.write(() => {
      writeFileSync(`${this.file}.tmp`, lines(rows));
      renameSync(`${this.file}.tmp`, this.file);
    });
  }
}
