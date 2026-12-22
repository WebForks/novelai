// Draws the app icon (an open book with a spark, in the app's navy, cream accent and user-text blue) and writes every size the
// web app manifest and the favicon need. The outputs are committed, so builds don't run this; run `node scripts/make-icons.mjs`
// after changing the drawing. sharp comes with Next.
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";

const NAVY = "#0e0f21", CREAM = "#f5f3c2", BLUE = "#9cdcff";
const root = path.resolve(import.meta.dirname, "..");

// Drawn on a 512 grid around its centre (256, 256).
const book = `<g transform="translate(0 18)">
  <path d="M246 186 C206 160 148 152 100 160 L100 352 C148 344 206 352 246 378 Z" fill="${CREAM}"/>
  <path d="M266 186 C306 160 364 152 412 160 L412 352 C364 344 306 352 266 378 Z" fill="${CREAM}"/>
  <path d="M130 210 C166 204 198 210 220 222 M130 250 C166 244 198 250 220 262 M130 290 C166 284 198 290 220 302 M292 222 C314 210 346 204 382 210 M292 262 C314 250 340 245 360 247" stroke="${NAVY}" stroke-width="9" stroke-linecap="round" fill="none"/>
  <path d="M256 56 C260 82 270 92 296 96 C270 100 260 110 256 136 C252 110 242 100 216 96 C242 92 252 82 256 56 Z" fill="${BLUE}"/>
</g>`;

// "any" icons sit on a rounded square. Launchers crop "maskable" ones to their own shape, so those fill the square and keep the
// drawing inside the central circle every mask leaves visible (40% of the size as radius): scaled to 0.9, its farthest point is
// about 165 of the 205 units that circle allows.
function svg({ maskable }) {
  const background = maskable ? `<rect width="512" height="512" fill="${NAVY}"/>` : `<rect width="512" height="512" rx="112" fill="${NAVY}"/>`;
  const scale = maskable ? 0.9 : 1.04;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" width="512" height="512">${background}<g transform="translate(256 256) scale(${scale}) translate(-256 -256)">${book}</g></svg>\n`;
}

const icons = path.join(root, "public", "icons");
await mkdir(icons, { recursive: true });
const any = svg({ maskable: false }), maskable = svg({ maskable: true });
await writeFile(path.join(icons, "icon.svg"), any);
await writeFile(path.join(root, "src", "app", "icon.svg"), any);
for (const size of [192, 512]) {
  await sharp(Buffer.from(any)).resize(size, size).png({ compressionLevel: 9 }).toFile(path.join(icons, `icon-${size}.png`));
  await sharp(Buffer.from(maskable)).resize(size, size).png({ compressionLevel: 9 }).toFile(path.join(icons, `maskable-${size}.png`));
}
console.log("Wrote public/icons/{icon.svg,icon-192.png,icon-512.png,maskable-192.png,maskable-512.png} and src/app/icon.svg");
