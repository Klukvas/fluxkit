#!/usr/bin/env node
// Fork-only, font-free illustrations: placeholders until the client's photographs arrive.
// node scripts/generate-heisenberg-images.mjs         # writes seeds/assets/heisenberg/*.webp
// node scripts/generate-heisenberg-images.mjs --check # verifies files, dimensions and size budget
// Reuses the coffee renderer primitives and sharp from apps/api, without changing upstream drawings.
import { Buffer } from "node:buffer";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  Canvas,
  boxFaces,
  glassShade,
  random,
  round,
  seedOf,
  shadow,
  studio,
} from "./coffee-images/lib.mjs";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const assetsDir = resolve(repoRoot, "seeds/assets/heisenberg");
const sharp = createRequire(resolve(repoRoot, "apps/api/package.json"))("sharp");
const MAX_FILE_BYTES = 40_000;
const MAX_TOTAL_BYTES = 5 * MAX_FILE_BYTES;
const QUALITY = 74;
// scene and TINT are private in the upstream catalog; use its ice tint and studio composition here.
const TINT = { ice: "#dde8ef" };

function scene(draw, width = 1200, height = 1200) {
  const canvas = new Canvas(width, height);
  studio(canvas, TINT.ice, { floorY: height === 640 ? 0.78 : 0.7 });
  draw(canvas);
  const svg = canvas.toString();
  if (/<text\b|font-family|<image\b/i.test(svg)) {
    throw new Error("Ice placeholders must contain only drawn shapes, no text or embedded images.");
  }
  return { svg, width, height };
}

/** Three translucent faces and a broad reflection keep the ice intentionally illustrative. */
function iceSolid(canvas, x, y, width, height, depth) {
  const faces = boxFaces(x, y, width, height, depth);
  const front = canvas.linear([
    [0, "#ffffff", 0.7],
    [0.35, "#d7eaf2", 0.25],
    [1, "#9fc4d5", 0.5],
  ]);
  canvas.add(
    `<path d="${faces.side}" fill="#a4c9da" fill-opacity="0.48" stroke="#f5fcff" stroke-width="2"/>`,
    `<path d="${faces.top}" fill="#f5fcff" fill-opacity="0.78" stroke="#ffffff" stroke-width="2"/>`,
    `<path d="${faces.front}" fill="${front}" stroke="#f5fcff" stroke-width="2"/>`,
    `<path d="M${round(x + width * 0.12)} ${round(y + height * 0.12)} L${round(x + width * 0.32)} ${round(y + height * 0.12)} L${round(x + width * 0.14)} ${round(y + height * 0.88)} Z" fill="#ffffff" opacity="0.45"/>`,
  );
}

function bagContents(canvas, shape) {
  const rnd = random(seedOf(`heisenberg-${shape}`));
  const crushed = shape === "crushed";
  const columns = crushed ? 15 : shape === "large" ? 3 : 5;
  const rows = crushed ? 18 : shape === "large" ? 4 : 7;
  const stepX = 510 / columns;
  const stepY = 530 / rows;
  for (let row = 0; row < rows; row += 1) {
    for (let column = 0; column < columns; column += 1) {
      const x = 330 + column * stepX + (rnd() - 0.5) * stepX * 0.4;
      const y = 440 + row * stepY + (rnd() - 0.5) * stepY * 0.45;
      const size = stepX * (0.7 + rnd() * 0.25);
      if (crushed) {
        canvas.add(
          `<path d="M${round(x)} ${round(y)} l${round(size)} ${round(-size * 0.25)} l${round(size * 0.25)} ${round(size * 0.65)} l${round(-size * 0.6)} ${round(size * 0.5)} l${round(-size * 0.7)} ${round(-size * 0.2)} Z" fill="#f4fcff" fill-opacity="0.65" stroke="#b8d6e4" stroke-width="1.5"/>`,
        );
      } else {
        canvas.add(`<g transform="rotate(${round((rnd() - 0.5) * 24)} ${x} ${y})">`);
        iceSolid(canvas, x, y, size, size * 0.85, size * 0.4);
        canvas.add("</g>");
      }
    }
  }
}

/** The upstream iceBag always prints a brand, so this fork draws only clear film, folds and a heat seal. */
function plainIceBag(canvas, shape) {
  const outline = "M330 300 Q285 570 325 990 Q600 1055 875 990 Q915 570 870 300 Z";
  const clip = canvas.clip(`<path d="${outline}"/>`);
  shadow(canvas, 600, 1020, 330, 65, 0.65);
  canvas.add(
    `<path d="${outline}" fill="#c4dfea" fill-opacity="0.2" stroke="#acc8d5" stroke-width="2"/>`,
    `<g clip-path="${clip}">`,
  );
  bagContents(canvas, shape);
  canvas.add(
    "</g>",
    `<path d="${outline}" fill="${glassShade(canvas, "#ecf8fc")}" stroke="#ffffff" stroke-width="3"/>`,
    `<rect x="325" y="265" width="550" height="44" rx="5" fill="${glassShade(canvas)}" stroke="#c0d7e1" stroke-width="2"/>`,
    '<path d="M335 279 H865 M335 294 H865 M344 330 Q315 620 350 955 M856 330 Q885 620 850 955 M340 970 Q600 1005 860 970" fill="none" stroke="#ffffff" stroke-width="4" opacity="0.7"/>',
    '<path d="M350 960 L410 900 M850 960 L790 900" fill="none" stroke="#b2cedc" stroke-width="2" opacity="0.55"/>',
  );
}

function iceBlock(canvas) {
  shadow(canvas, 600, 970, 380, 70, 0.65);
  iceSolid(canvas, 280, 530, 530, 420, 260);
  canvas.add(
    '<path d="M350 590 L460 660 L415 790 M460 660 L570 630 M730 650 L660 760 L715 845" fill="none" stroke="#ffffff" stroke-width="3" opacity="0.45"/>',
    '<path d="M310 550 H790 V925" fill="none" stroke="#ffffff" stroke-width="5" opacity="0.65"/>',
  );
}

function bannerIce(canvas) {
  canvas.add('<g transform="translate(120 40) scale(0.5)">');
  plainIceBag(canvas, "cubes");
  canvas.add("</g>");
  shadow(canvas, 890, 530, 240, 35, 0.55);
  iceSolid(canvas, 700, 330, 240, 190, 150);
  iceSolid(canvas, 610, 470, 80, 65, 50);
  iceSolid(canvas, 1030, 445, 90, 80, 60);
}

const DRAWINGS = {
  "ice-cubes": () => scene((canvas) => plainIceBag(canvas, "cubes")),
  "ice-large-cubes": () => scene((canvas) => plainIceBag(canvas, "large")),
  "ice-crushed": () => scene((canvas) => plainIceBag(canvas, "crushed")),
  "ice-block": () => scene(iceBlock),
  "banner-ice": () => scene(bannerIce, 1280, 640),
};

async function check() {
  const problems = [];
  let total = 0;
  for (const [name, draw] of Object.entries(DRAWINGS)) {
    const file = resolve(assetsDir, `${name}.webp`);
    let bytes;
    try {
      bytes = await readFile(file);
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
      problems.push(`missing ${name}.webp`);
      continue;
    }
    total += bytes.length;
    if (bytes.length > MAX_FILE_BYTES) {
      problems.push(`${name}.webp is ${bytes.length} bytes (budget ${MAX_FILE_BYTES})`);
    }
    const { width, height } = draw();
    const metadata = await sharp(bytes).metadata();
    if (metadata.format !== "webp" || metadata.width !== width || metadata.height !== height) {
      problems.push(`${name}.webp must be WebP ${width} x ${height}`);
    }
  }
  if (total > MAX_TOTAL_BYTES) problems.push(`${total} bytes in total (budget ${MAX_TOTAL_BYTES})`);
  if (problems.length > 0) {
    throw new Error(`Heisenberg images in seeds/assets/heisenberg: ${problems.join("; ")}`);
  }
  process.stdout.write(
    `All ${Object.keys(DRAWINGS).length} heisenberg images verified, ${total} bytes in total.\n`,
  );
}

async function main() {
  if (process.argv.includes("--check")) {
    await check();
    return;
  }
  await mkdir(assetsDir, { recursive: true });
  for (const [name, draw] of Object.entries(DRAWINGS)) {
    const { svg } = draw();
    const bytes = await sharp(Buffer.from(svg))
      .webp({ quality: QUALITY, effort: 6, smartSubsample: true })
      .toBuffer();
    await writeFile(resolve(assetsDir, `${name}.webp`), bytes);
    process.stdout.write(`${name}.webp ${bytes.length} bytes\n`);
  }
  await check();
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
