// Run: node scripts/make-icons.ts web/public
// Draws the board icon (orange sun over two cream lines, on ink) as PNG, no dependency.
import { deflateSync } from "node:zlib";
import { writeFileSync } from "node:fs";
const crcTable = new Uint32Array(256).map((_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc = (b: Buffer) => { let c = 0xffffffff; for (const x of b) c = crcTable[(c ^ x) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
const chunk = (type: string, data: Buffer) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type), data]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([len, td, c]); };
const hex = (h: string) => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];
const INK = hex("#221E1B"), ORANGE = hex("#D35E36"), CREAM = hex("#F2E6CF"), MUSTARD = hex("#E6AE45");
function draw(size: number, rounded: boolean): Buffer {
  const raw = Buffer.alloc((size * 4 + 1) * size);
  const S = 4; // supersampling
  for (let y = 0; y < size; y++) {
    raw[y * (size * 4 + 1)] = 0;
    for (let x = 0; x < size; x++) {
      let acc = [0, 0, 0, 0];
      for (let sy = 0; sy < S; sy++) for (let sx = 0; sx < S; sx++) {
        const u = (x + (sx + 0.5) / S) / size, v = (y + (sy + 0.5) / S) / size;
        let col: number[] | null = INK;
        if (rounded) { const r = 0.2, dx = Math.max(r - u, 0, u - (1 - r)), dy = Math.max(r - v, 0, v - (1 - r)); if (dx * dx + dy * dy > r * r) col = null; }
        if (col) {
          if ((u - 0.5) ** 2 + (v - 0.42) ** 2 < 0.2 ** 2) col = ORANGE;
          if (v > 0.66 && v < 0.705 && u > 0.26 && u < 0.74) col = CREAM;
          if (v > 0.75 && v < 0.795 && u > 0.26 && u < 0.58) col = CREAM;
          if (v > 0.75 && v < 0.795 && u > 0.62 && u < 0.74) col = MUSTARD;
        }
        if (col) { acc[0] += col[0]; acc[1] += col[1]; acc[2] += col[2]; acc[3] += 255; }
      }
      const o = y * (size * 4 + 1) + 1 + x * 4;
      const n = S * S, a = acc[3] / n;
      for (let i = 0; i < 3; i++) raw[o + i] = a ? Math.round(acc[i] / (acc[3] / 255)) : 0;
      raw[o + 3] = Math.round(a);
    }
  }
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4); ihdr[8] = 8; ihdr[9] = 6;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}
const out = process.argv[2];
writeFileSync(`${out}/icon-192.png`, draw(192, true));
writeFileSync(`${out}/icon-512.png`, draw(512, true));
writeFileSync(`${out}/icon-maskable-512.png`, draw(512, false));
writeFileSync(`${out}/favicon-64.png`, draw(64, true));
