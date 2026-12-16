// Regenerates the binary fixtures in this directory. Run: bun tests/fixtures/make.ts
// The outputs are committed; re-running is only needed to change them.
import { writeFileSync } from "node:fs";
import { deflateSync } from "node:zlib";
import sharp from "sharp";

const dir = new URL("./", import.meta.url).pathname;

const avatarSvg = (from: string, to: string) => `<svg xmlns="http://www.w3.org/2000/svg" width="128" height="128">
  <defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${from}"/><stop offset="1" stop-color="${to}"/></linearGradient></defs>
  <rect width="128" height="128" fill="url(#g)"/>
  <circle cx="64" cy="52" r="24" fill="#ffffff" fill-opacity="0.9"/>
  <rect x="28" y="84" width="72" height="44" rx="22" fill="#ffffff" fill-opacity="0.9"/>
</svg>`;

// 128px PNG avatar.
await sharp(Buffer.from(avatarSvg("#ff7a59", "#7a3cff"))).png({ palette: true, colours: 64 }).toFile(`${dir}avatar.png`);
// 128px WebP avatar.
await sharp(Buffer.from(avatarSvg("#20c997", "#0b5ed7"))).webp({ quality: 70 }).toFile(`${dir}avatar.webp`);

// 3-frame animated GIF, 64px, 200 ms per frame.
const frame = (color: string) =>
  sharp({ create: { width: 64, height: 64, channels: 4, background: color } })
    .composite([{ input: Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><circle cx="32" cy="32" r="18" fill="#fff"/></svg>`) }])
    .png()
    .toBuffer();
const frames = await Promise.all(["#e53935", "#43a047", "#1e88e5"].map(frame));
await sharp(frames, { join: { animated: true } }).gif({ delay: [200, 200, 200], loop: 0 }).toFile(`${dir}anim.gif`);

// Small background image (JPEG).
await sharp(
  Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="300" height="170">
  <defs><linearGradient id="s" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#2a6fdb"/><stop offset="1" stop-color="#f7b267"/></linearGradient></defs>
  <rect width="300" height="170" fill="url(#s)"/>
  <circle cx="230" cy="60" r="28" fill="#fff4c2"/>
  <path d="M0 170 L80 90 L150 150 L210 100 L300 170 Z" fill="#2d3a3a"/>
</svg>`),
)
  .jpeg({ quality: 70 })
  .toFile(`${dir}background.jpg`);

// Decompression bomb: a valid PNG whose header says 30000x30000 (900 Mpx) but is ~100 bytes.
writeFileSync(`${dir}bomb.png`, bombPng(30000, 30000));

function bombPng(width: number, height: number): Buffer {
  const chunk = (type: string, data: Buffer) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(body));
    return Buffer.concat([len, body, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 1; // bit depth
  ihdr[9] = 0; // greyscale
  // One filter byte + 1-bit row, for the first few rows only; the rest is "missing".
  const rows = Buffer.alloc((1 + Math.ceil(width / 8)) * 4);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(rows, { level: 9 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

function crc32(buf: Buffer): number {
  let c = ~0;
  for (const byte of buf) {
    c ^= byte;
    for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ 0xedb88320 : c >>> 1;
  }
  return ~c >>> 0;
}

console.log("fixtures written to", dir);
