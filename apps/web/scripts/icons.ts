// Draws the reply guy (the app's mascot) into every icon the web app ships: the favicon (SVG and a
// 32 px PNG), the install icons, the maskable icon, the iOS home-screen icon and the notification
// badge. The sprite below is the source of truth; run `pnpm --filter @reply-guy/web icons` after
// changing it.

import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { deflateSync } from "node:zlib";

// 32 wide, 22 tall. o outline, g gloss, h highlight, w body, s shade, d deep shade, e dots, f feet;
// the gun is grey: M light, m mid, k dark.
const SPRITE = [
  "....oooooooooooooooooo..........",
  "..ooghhhhhhhhhhhhhhhhsoo........",
  ".ohgwwwwwwwwwwwwwwwwwwwso.......",
  "ohwwwwwwwwwwwwwwwwwwwwwwso......",
  "ohwwwwwwwwwwwwwwwwwwwwwwso......",
  "ohwwwwwwwwwwwwwwwwwwwwwwso......",
  "ohwwwwwwwwwwwwwwwwwwwwwwso......",
  "ohwwwwheeswheeswheeswwwwso......",
  "ohwwwwheeswheeswheeswwwwsooooooo",
  "ohwwwwwwwwwwwwwwwwwwwwwwsoMMMMMo",
  "ohwwwwwwwwwwwwwwwwwwwwwwsomooooo",
  "ohwwwwwwwwwwwwwwwwwwwwwwsomko...",
  "ohwwwwwwwwwwwwwwwwwwwwwwsoooo...",
  ".ohwwwwwwwwwwwwwwwwwwwwso.......",
  "..oohhhhhhhhhssssssssdoo........",
  "....ohwsoooooooooooooo..........",
  "....ohso.owso..owso.............",
  "....oho..owso..owso.............",
  "....oo...owso..owso.............",
  ".........owso..owso.............",
  ".........offfo.offfo............",
  ".........ooooo.ooooo............",
];

type RGB = [number, number, number];
const hex = (h: string): RGB => {
  const n = Number.parseInt(h.slice(1), 16);
  return [n >> 16, (n >> 8) & 255, n & 255];
};
const mix = (from: RGB, to: RGB, t: number): RGB =>
  from.map((v, i) => Math.round(v + ((to[i] as number) - v) * t)) as RGB;

const BODY = hex("#dcebea");
const WHITE: RGB = [255, 255, 255];
const DARK: RGB = [16, 22, 28];
const COLORS: Record<string, RGB> = {
  o: [0, 0, 0],
  g: WHITE,
  h: mix(BODY, WHITE, 0.6),
  w: BODY,
  s: mix(BODY, DARK, 0.28),
  d: mix(BODY, DARK, 0.5),
  e: mix(BODY, DARK, 0.85),
  f: mix(BODY, DARK, 0.5),
  M: hex("#d3d7db"),
  m: hex("#8f969d"),
  k: hex("#4b5157"),
};
const GROUND = hex("#111417"); // the app's background, behind icons that cannot be transparent

const W = SPRITE[0]?.length ?? 0;
const H = SPRITE.length;

// One square icon: the sprite scaled by whole pixels and centred, on a ground or transparent.
// `silhouette` paints every pixel white, for notification badges (only their alpha is used).
function draw(
  size: number,
  scale: number,
  opts: { ground?: RGB; silhouette?: boolean } = {},
) {
  const rgba = new Uint8Array(size * size * 4);
  if (opts.ground) {
    for (let i = 0; i < size * size; i++)
      rgba.set([...opts.ground, 255], i * 4);
  }
  const left = Math.floor((size - W * scale) / 2);
  const top = Math.floor((size - H * scale) / 2);
  SPRITE.forEach((row, y) => {
    [...row].forEach((ch, x) => {
      const c = COLORS[ch];
      if (!c) return;
      const px = opts.silhouette ? WHITE : c;
      for (let dy = 0; dy < scale; dy++) {
        for (let dx = 0; dx < scale; dx++) {
          rgba.set(
            [...px, 255],
            ((top + y * scale + dy) * size + left + x * scale + dx) * 4,
          );
        }
      }
    });
  });
  return png(size, rgba);
}

function png(size: number, rgba: Uint8Array) {
  const raw = Buffer.alloc((size * 4 + 1) * size);
  for (let y = 0; y < size; y++) {
    raw[y * (size * 4 + 1)] = 0;
    raw.set(
      rgba.subarray(y * size * 4, (y + 1) * size * 4),
      y * (size * 4 + 1) + 1,
    );
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr.set([8, 6, 0, 0, 0], 8);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(raw, { level: 9 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

const CRC = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function chunk(type: string, data: Buffer) {
  const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  let c = 0xffffffff;
  for (const b of body) c = (CRC[(c ^ b) & 255] as number) ^ (c >>> 8);
  const out = Buffer.alloc(body.length + 8);
  out.writeUInt32BE(data.length, 0);
  body.copy(out, 4);
  out.writeUInt32BE((c ^ 0xffffffff) >>> 0, body.length + 4);
  return out;
}

// The favicon as crisp SVG: one rect per run of same-coloured pixels.
function svg() {
  const rects: string[] = [];
  SPRITE.forEach((row, y) => {
    let x = 0;
    while (x < W) {
      const ch = row[x] as string;
      let end = x + 1;
      while (end < W && row[end] === ch) end++;
      const c = COLORS[ch];
      if (c)
        rects.push(
          `<rect x="${x}" y="${y}" width="${end - x}" height="1" fill="rgb(${c.join(",")})"/>`,
        );
      x = end;
    }
  });
  const pad = (W - H) / 2;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 ${-pad} ${W} ${W}" shape-rendering="crispEdges">${rects.join("")}</svg>\n`;
}

const pub = join(dirname(fileURLToPath(import.meta.url)), "..", "public");
mkdirSync(join(pub, "icons"), { recursive: true });
const out: Record<string, Buffer | string> = {
  "favicon.svg": svg(),
  "icons/favicon-32.png": draw(32, 1),
  "icons/icon-192.png": draw(192, 5),
  "icons/icon-512.png": draw(512, 14),
  // Maskable: launchers crop to a shape, so the sprite stays inside the central safe circle.
  "icons/icon-maskable-512.png": draw(512, 10, { ground: GROUND }),
  // iOS fills transparency with black and rounds the corners itself.
  "icons/apple-touch-icon.png": draw(180, 5, { ground: GROUND }),
  "icons/badge-96.png": draw(96, 3, { silhouette: true }),
};
for (const [file, data] of Object.entries(out)) {
  writeFileSync(join(pub, file), data);
  console.log(`wrote public/${file}`);
}
