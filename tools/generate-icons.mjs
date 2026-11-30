#!/usr/bin/env node
/**
 * Reproducibly renders Night Train's self-authored monochrome locomotive icon.
 * It uses only Node built-ins: SVG remains the source artwork and a tiny raster
 * renderer exports PNG, Windows ICO, and Android mipmap variants.
 */
import { mkdirSync, existsSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateSync } from 'node:zlib';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const publicDir = resolve(root, 'public');
const GREY = [128, 128, 128, 255];
const BLACK = [0, 0, 0, 255];

const svg = `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" role="img" aria-labelledby="title">
  <title id="title">Night Train locomotive</title>
  <rect width="512" height="512" fill="#000000"/>
  <!-- Self-authored, flat side-view steam locomotive silhouette. -->
  <g fill="#808080">
    <path d="M62 360 L91 319 L91 221 L116 199 L116 160 L155 160 L155 190 L190 190 L190 155 L255 155 L255 118 L429 118 L429 154 L452 154 L452 362 Z"/>
    <rect x="137" y="204" width="204" height="137"/>
    <rect x="314" y="155" width="103" height="186"/>
    <rect x="302" y="101" width="133" height="34"/>
    <path d="M81 361 L55 405 L458 405 L458 361 Z"/>
    <circle cx="143" cy="389" r="58"/>
    <circle cx="270" cy="389" r="58"/>
    <circle cx="397" cy="389" r="58"/>
  </g>
  <g fill="#000000">
    <circle cx="143" cy="389" r="28"/>
    <circle cx="270" cy="389" r="28"/>
    <circle cx="397" cy="389" r="28"/>
    <rect x="337" y="180" width="54" height="71"/>
  </g>
</svg>
`;

function insideLocomotive(x, y) {
  const rect = (left, top, right, bottom) => x >= left && x <= right && y >= top && y <= bottom;
  const circle = (cx, cy, radius) => ((x - cx) ** 2) + ((y - cy) ** 2) <= radius ** 2;
  const polygon = (points) => {
    let inside = false;
    for (let index = 0, previous = points.length - 1; index < points.length; previous = index++) {
      const [xi, yi] = points[index];
      const [xj, yj] = points[previous];
      const intersects = ((yi > y) !== (yj > y)) && (x < ((xj - xi) * (y - yi) / (yj - yi)) + xi);
      if (intersects) inside = !inside;
    }
    return inside;
  };

  const body = polygon([[62, 360], [91, 319], [91, 221], [116, 199], [116, 160], [155, 160], [155, 190], [190, 190], [190, 155], [255, 155], [255, 118], [429, 118], [429, 154], [452, 154], [452, 362]])
    || rect(137, 204, 341, 341)
    || rect(314, 155, 417, 341)
    || rect(302, 101, 435, 135)
    || polygon([[81, 361], [55, 405], [458, 405], [458, 361]])
    || circle(143, 389, 58)
    || circle(270, 389, 58)
    || circle(397, 389, 58);
  if (!body) return false;
  const wheelHole = circle(143, 389, 28) || circle(270, 389, 28) || circle(397, 389, 28);
  const windowHole = rect(337, 180, 391, 251);
  return !(wheelHole || windowHole);
}

function renderPng(size) {
  const pixels = Buffer.alloc(size * size * 4);
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      // Four sample points keep diagonal silhouette edges readable at small mip sizes.
      let covered = 0;
      for (const sampleX of [0.25, 0.75]) {
        for (const sampleY of [0.25, 0.75]) {
          if (insideLocomotive(((x + sampleX) / size) * 512, ((y + sampleY) / size) * 512)) covered += 1;
        }
      }
      const offset = (y * size + x) * 4;
      if (covered === 0) {
        pixels.set(BLACK, offset);
      } else if (covered === 4) {
        pixels.set(GREY, offset);
      } else {
        const grey = Math.round((covered / 4) * GREY[0]);
        pixels.set([grey, grey, grey, 255], offset);
      }
    }
  }
  return pngFromPixels(size, size, pixels);
}

function pngFromPixels(width, height, pixels) {
  const rowSize = width * 4;
  const scanlines = Buffer.alloc((rowSize + 1) * height);
  for (let row = 0; row < height; row += 1) {
    const destination = row * (rowSize + 1);
    scanlines[destination] = 0;
    pixels.copy(scanlines, destination + 1, row * rowSize, (row + 1) * rowSize);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(scanlines, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

function crc32(buffer) {
  let value = 0xffffffff;
  for (const byte of buffer) {
    value ^= byte;
    for (let bit = 0; bit < 8; bit += 1) value = (value >>> 1) ^ (0xedb88320 & -(value & 1));
  }
  return (value ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const name = Buffer.from(type, 'ascii');
  const output = Buffer.alloc(12 + data.length);
  output.writeUInt32BE(data.length, 0);
  name.copy(output, 4);
  data.copy(output, 8);
  output.writeUInt32BE(crc32(Buffer.concat([name, data])), 8 + data.length);
  return output;
}

function icoFromPngs(images) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(images.length, 4);
  const entries = [];
  let offset = header.length + (images.length * 16);
  for (const { size, data } of images) {
    const entry = Buffer.alloc(16);
    entry[0] = size === 256 ? 0 : size;
    entry[1] = size === 256 ? 0 : size;
    entry[2] = 0;
    entry[3] = 0;
    entry.writeUInt16LE(1, 4);
    entry.writeUInt16LE(32, 6);
    entry.writeUInt32LE(data.length, 8);
    entry.writeUInt32LE(offset, 12);
    entries.push(entry);
    offset += data.length;
  }
  return Buffer.concat([header, ...entries, ...images.map(({ data }) => data)]);
}

function writeAndroidIcons() {
  const res = resolve(root, 'android', 'app', 'src', 'main', 'res');
  if (!existsSync(res)) return;
  const sizes = {
    'mipmap-mdpi': 48,
    'mipmap-hdpi': 72,
    'mipmap-xhdpi': 96,
    'mipmap-xxhdpi': 144,
    'mipmap-xxxhdpi': 192,
  };
  for (const [folder, size] of Object.entries(sizes)) {
    const destination = resolve(res, folder);
    mkdirSync(destination, { recursive: true });
    const image = renderPng(size);
    writeFileSync(resolve(destination, 'ic_launcher.png'), image);
    writeFileSync(resolve(destination, 'ic_launcher_round.png'), image);
    writeFileSync(resolve(destination, 'ic_launcher_foreground.png'), image);
  }
}

mkdirSync(publicDir, { recursive: true });
const pngs = [16, 32, 48, 256].map((size) => ({ size, data: renderPng(size) }));
writeFileSync(resolve(publicDir, 'icon.svg'), svg);
writeFileSync(resolve(publicDir, 'icon.png'), pngs.find((image) => image.size === 256).data);
writeFileSync(resolve(publicDir, 'icon.ico'), icoFromPngs(pngs));
writeAndroidIcons();
console.log('Generated Night Train SVG, PNG, ICO, and available Android mipmap icons.');
