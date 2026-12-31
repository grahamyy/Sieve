// Draws the home screen icon (a sieve with one green dot) as a PNG.
import { deflateSync } from 'node:zlib';

const table = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc = (buf) => (buf.reduce((c, b) => table[(c ^ b) & 255] ^ (c >>> 8), 0xffffffff) ^ 0xffffffff) >>> 0;
const u32 = (n) => { const b = Buffer.alloc(4); b.writeUInt32BE(n); return b; };
const chunk = (type, data) => {
  const body = Buffer.concat([Buffer.from(type), data]);
  return Buffer.concat([u32(data.length), body, u32(crc(body))]);
};

function colour(x, y) {
  const r = Math.hypot(x, y);
  if (r < 0.05) return [79, 209, 161];
  if (r > 0.318 && r < 0.362) return [232, 238, 242];
  const gap = 0.112;
  const dot = Math.hypot(x - Math.round(x / gap) * gap, y - Math.round(y / gap) * gap);
  return r < 0.27 && dot < 0.027 ? [39, 49, 58] : [13, 17, 20];
}

export function icon(size) {
  const raw = Buffer.alloc(size * (size * 3 + 1));
  for (let y = 0, i = 0; y < size; y++) {
    i++;
    for (let x = 0; x < size; x++, i += 3) raw.set(colour((x + 0.5) / size - 0.5, (y + 0.5) / size - 0.5), i);
  }
  const header = Buffer.concat([u32(size), u32(size), Buffer.from([8, 2, 0, 0, 0])]);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', header), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
