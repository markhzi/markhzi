// Draws every card twice (light and dark) into profile/cards/ and writes README.md.
// All the content comes from profile/config.json and profile/data/github.json.
import { createHash } from 'node:crypto';
import { mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import * as simpleIcons from 'simple-icons';
import subsetFont from 'subset-font';

const here = (path) => new URL(path, import.meta.url);
const config = JSON.parse(await readFile(here('./config.json'), 'utf8'));
const FULL = 1280;

// ---------------------------------------------------------------- helpers

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const n = (v) => String(Math.round(v * 100) / 100);
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const plural = (count, word) => `${count.toLocaleString('en-US')} ${word}${count === 1 ? '' : 's'}`;
const sum = (list) => list.reduce((a, b) => a + b, 0);

// Seeded, so the same config always draws the same card and the daily run only commits real changes.
function random(seed) {
  let a = createHash('sha1').update(seed).digest().readUInt32LE(0);
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function mix(a, b, t) {
  const rgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  const [x, y] = [rgb(a), rgb(b)];
  return '#' + x.map((v, i) => Math.round(v + (y[i] - v) * t).toString(16).padStart(2, '0')).join('');
}

// JetBrains Mono: every character is 0.6em wide, so text can be measured without a browser.
const textWidth = (s, size) => [...s].length * size * 0.6;

function wrap(text, size, width, firstWidth = width) {
  const lines = [''];
  for (const word of text.split(/\s+/)) {
    const line = lines.at(-1);
    const next = line ? `${line} ${word}` : word;
    if (line && textWidth(next, size) > (lines.length === 1 ? firstWidth : width)) lines.push(word);
    else lines[lines.length - 1] = next;
  }
  return lines;
}

const require = createRequire(import.meta.url);
const fontFiles = {};
async function fontFace(weight, chars) {
  const all = [...chars];
  const groups = [
    ['latin', all.filter((c) => c.codePointAt(0) < 0x100 || /[\u2000-\u206f]/.test(c))],
    ['vietnamese', all.filter((c) => /[\u0102\u0103\u0110\u0111\u0128\u0129\u0168\u0169\u01a0\u01a1\u01af\u01b0\u1ea0-\u1ef9]/.test(c))],
  ];
  let css = '';
  for (const [subset, list] of groups) {
    if (!list.length) continue;
    const file = `@fontsource/jetbrains-mono/files/jetbrains-mono-${subset}-${weight}-normal.woff2`;
    fontFiles[file] ??= await readFile(require.resolve(file));
    const font = await subsetFont(fontFiles[file], list.sort().join(''), { targetFormat: 'woff2' });
    const range = groups.filter((g) => g[1].length).length > 1
      ? `;unicode-range:${list.map((c) => 'U+' + c.codePointAt(0).toString(16)).join(',')}` : '';
    css += `@font-face{font-family:JBM;font-weight:${weight};src:url(data:font/woff2;base64,${font.toString('base64')}) format("woff2")${range}}`;
  }
  return css;
}

// ---------------------------------------------------------------- icons

// A simple line icon for logos that simple-icons does not have.
const LINE_ICON = '<rect x="2.5" y="2.5" width="19" height="19" rx="3.5"/><path d="M9.5 8.5 6 12l3.5 3.5M14.5 8.5 18 12l-3.5 3.5"/>';

function icon(slug, x, y, size, colour) {
  const logo = simpleIcons['si' + slug[0].toUpperCase() + slug.slice(1)];
  const place = `transform="translate(${n(x)} ${n(y)}) scale(${n(size / 24)})"`;
  return logo
    ? `<path ${place} fill="${colour}" d="${logo.path}"/>`
    : `<g ${place} fill="none" stroke="${colour}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${LINE_ICON}</g>`;
}

// ---------------------------------------------------------------- card

// Each card is one loop: build, hold, clear. Keyframes are written per start time, so the whole
// card shares one clock. Without animation (reduced motion) the plain markup is the finished card.
class Card {
  constructor({ file, width, height, alt, theme, loop = 12, build = 3 }) {
    Object.assign(this, { file, width, height, alt, theme, loop, build });
    this.c = config.colours[theme];
    this.body = [];
    this.defs = [];
    this.chars = { 400: new Set(), 700: new Set() };
    this.frames = new Map();
    this.widths = new Set();
  }

  add(markup) {
    this.body.push(markup);
  }

  keyframes(key, stops, ease = 'ease-out') {
    if (!this.frames.has(key)) {
      const name = 'a' + this.frames.size.toString(36);
      const css = stops.map(([times, rule]) => `${times.map((t) => n(clamp((t / this.loop) * 100, 0, 100)) + '%').join(',')}{${rule}}`).join('');
      this.frames.set(key, { name, css: `@keyframes ${name}{${css}}.${name}{animation:${name} ${this.loop}s ${ease} infinite}` });
    }
    return this.frames.get(key).name;
  }

  // Returns the class that brings something in at `start` seconds and takes it away at the end of the loop.
  anim(kind, start) {
    const t = Math.round(start * 20) / 20;
    const out = this.loop - 1.3 + 0.7 * clamp(t / this.build, 0, 1);
    const end = [out + 0.3, this.loop];
    const both = (from, to, length) => [[[0, t], from], [[t + length, out], to], [end, 'opacity:0']];
    const stops = {
      pop: () => [
        [[0, t], 'opacity:0;stroke-width:0'],
        [[t + 0.18], 'opacity:1;stroke-width:calc(var(--w)*1.4)'],
        [[t + 0.36, out], 'opacity:1;stroke-width:var(--w)'],
        [end, 'opacity:0;stroke-width:0'],
      ],
      fade: () => both('opacity:0', 'opacity:1', 0.35),
      rise: () => [[[0, t], 'opacity:0;transform:translateY(10px)'], [[t + 0.35, out], 'opacity:1;transform:none'], [end, 'opacity:0;transform:none']],
      flip: () => [
        [[0, t], 'opacity:0;transform:scaleX(0)'],
        [[t + 0.3], 'opacity:1;transform:scaleX(1.06)'],
        [[t + 0.42, out], 'opacity:1;transform:scaleX(1)'],
        [end, 'opacity:0;transform:scaleX(0)'],
      ],
    }[kind]();
    return this.keyframes(kind + t, stops);
  }

  text(x, y, value, { size = 20, bold = false, fill = this.c.text, anchor = 'start', cls } = {}) {
    const weight = bold ? 700 : 400;
    for (const ch of value) this.chars[weight].add(ch);
    this.add(`<text x="${n(x)}" y="${n(y)}" font-size="${size}"${bold ? ' font-weight="700"' : ''}${anchor === 'start' ? '' : ` text-anchor="${anchor}"`} fill="${fill}"${cls ? ` class="${cls}"` : ''}>${esc(value)}</text>`);
  }

  // Squares that share a colour and a start time become one path, which keeps 2,000 squares cheap to
  // animate. The rounded corners come from the stroke, so growing the stroke makes each square pop.
  squares(list, { radius } = {}) {
    const groups = new Map();
    for (const s of list) {
      const r = radius ?? Math.max(1, Math.round(s.size * 0.2 * 2) / 2);
      const cls = s.t === undefined ? s.cls ?? '' : this.anim('pop', s.t);
      const key = [s.fill, cls, r].join('|');
      if (!groups.has(key)) groups.set(key, { fill: s.fill, cls, w: r * 2, d: '' });
      const inner = s.size - r * 2;
      groups.get(key).d += `M${n(s.x + r)} ${n(s.y + r)}h${n(inner)}v${n(inner)}h${n(-inner)}z`;
    }
    for (const g of groups.values()) {
      this.widths.add(g.w);
      this.add(`<path class="w${String(g.w).replace('.', '_')}${g.cls ? ' ' + g.cls : ''}" fill="${g.fill}" stroke="${g.fill}" stroke-width="${g.w}" d="${g.d}"/>`);
    }
  }

  title(value) {
    this.text(40, 56, value, { size: 26, bold: true });
  }

  pill(right, y, value) {
    const width = textWidth(value, 16) + 24;
    this.add(`<rect x="${n(right - width)}" y="${y}" width="${n(width)}" height="30" rx="6" fill="none" stroke="${this.c.muted}" stroke-opacity=".55" stroke-width="1.5"/>`);
    this.text(right - width / 2, y + 20.5, value, { size: 16, fill: this.c.muted, anchor: 'middle' });
  }

  async svg() {
    const { width: w, height: h } = this;
    let css = '';
    for (const weight of [400, 700]) if (this.chars[weight].size) css += await fontFace(weight, this.chars[weight]);
    css += 'text{font-family:JBM,ui-monospace,Menlo,Consolas,monospace;white-space:pre}.flip{transform-box:fill-box;transform-origin:center}';
    for (const v of this.widths) css += `.w${String(v).replace('.', '_')}{--w:${v}px;stroke-linejoin:round}`;
    css += `@media (prefers-reduced-motion:no-preference){${[...this.frames.values()].map((f) => f.css).join('')}}`;
    return [
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" role="img" aria-label="${esc(this.alt)}">`,
      `<style>${css}</style>`,
      this.defs.length ? `<defs>${this.defs.join('')}</defs>` : '',
      `<rect x="1" y="1" width="${w - 2}" height="${h - 2}" rx="14" fill="${this.c.card}" stroke="${this.c.border}" stroke-width="2"/>`,
      ...this.body,
      '</svg>',
    ].filter(Boolean).join('\n') + '\n';
  }
}

// ---------------------------------------------------------------- data

function sampleData() {
  const rnd = random('sample');
  const end = new Date();
  const days = [];
  for (let i = 364 + end.getUTCDay(); i >= 0; i--) {
    const date = new Date(end - i * 864e5).toISOString().slice(0, 10);
    const count = i > 40 && i < 62 ? 1 + Math.floor(rnd() * 9) : rnd() < 0.4 ? 0 : Math.floor(rnd() * 12);
    days.push({ date, count, level: Math.min(4, Math.ceil(count / 3)) });
  }
  return {
    sample: true,
    calendar: { total: sum(days.map((d) => d.count)), days },
  };
}

async function loadData() {
  try {
    return JSON.parse(await readFile(here('./data/github.json'), 'utf8'));
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    console.log('No profile/data/github.json, so the streak card uses sample data.');
    return sampleData();
  }
}

function streaks(days) {
  let longest = { length: 0 };
  let run = 0;
  days.forEach((d, i) => {
    run = d.count ? run + 1 : 0;
    if (run > longest.length) longest = { length: run, from: i - run + 1, to: i };
  });
  // Today may still be empty without ending the streak.
  let to = days.length - 1;
  if (to >= 0 && !days[to].count) to--;
  let from = to;
  while (from >= 0 && days[from].count) from--;
  return { longest, current: { length: to - from, from: from + 1, to } };
}

const date = (iso) => new Date(iso + 'T00:00:00Z').toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });

// ---------------------------------------------------------------- photo

const GRID = 40;

// Returns 40x40 brightness values from 0 to 1, or null where the plain background is.
async function readPhoto() {
  const { file, crop, outline } = config.photo;
  const { data } = await sharp(fileURLToPath(here(`./${file}`)))
    .extract({ left: crop.x, top: crop.y, width: crop.size, height: crop.size })
    .resize(GRID, GRID, { kernel: 'lanczos3' })
    .greyscale()
    .raw()
    .toBuffer({ resolveWithObject: true });

  const inside = (x, y) => {
    let hit = false;
    for (let i = 0, j = outline.length - 1; i < outline.length; j = i++) {
      const [xi, yi] = outline[i];
      const [xj, yj] = outline[j];
      if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) hit = !hit;
    }
    return hit;
  };
  const cell = crop.size / GRID;
  const channels = data.length / (GRID * GRID);
  const values = [];
  for (let i = 0; i < GRID * GRID; i++) {
    const x = crop.x + ((i % GRID) + 0.5) * cell;
    const y = crop.y + (Math.floor(i / GRID) + 0.5) * cell;
    values.push(!outline?.length || inside(x, y) ? data[i * channels] / 255 : null);
  }

  // Stretch the contrast: half a plain stretch, half by rank, so all 7 shades get used.
  const sorted = values.filter((v) => v !== null).sort((a, b) => a - b);
  const lo = sorted[Math.floor(sorted.length * 0.02)];
  const hi = sorted[Math.floor(sorted.length * 0.98)];
  return values.map((v) => {
    if (v === null) return null;
    const rank = sorted.findIndex((s) => s >= v) / sorted.length;
    return 0.5 * clamp((v - lo) / (hi - lo), 0, 1) + 0.5 * rank;
  });
}

// ---------------------------------------------------------------- pixel font

const PIXELS = {
  A: '01110 10001 10001 11111 10001 10001 10001', B: '11110 10001 10001 11110 10001 10001 11110',
  C: '01110 10001 10000 10000 10000 10001 01110', D: '11110 10001 10001 10001 10001 10001 11110',
  E: '11111 10000 10000 11110 10000 10000 11111', F: '11111 10000 10000 11110 10000 10000 10000',
  G: '01110 10001 10000 10111 10001 10001 01110', H: '10001 10001 10001 11111 10001 10001 10001',
  I: '01110 00100 00100 00100 00100 00100 01110', J: '00111 00010 00010 00010 00010 10010 01100',
  K: '10001 10010 10100 11000 10100 10010 10001', L: '10000 10000 10000 10000 10000 10000 11111',
  M: '10001 11011 10101 10101 10001 10001 10001', N: '10001 11001 10101 10101 10011 10001 10001',
  O: '01110 10001 10001 10001 10001 10001 01110', P: '11110 10001 10001 11110 10000 10000 10000',
  Q: '01110 10001 10001 10001 10101 10010 01101', R: '11110 10001 10001 11110 10100 10010 10001',
  S: '01111 10000 10000 01110 00001 00001 11110', T: '11111 00100 00100 00100 00100 00100 00100',
  U: '10001 10001 10001 10001 10001 10001 01110', V: '10001 10001 10001 10001 10001 01010 00100',
  W: '10001 10001 10001 10101 10101 11011 10001', X: '10001 10001 01010 00100 01010 10001 10001',
  Y: '10001 10001 01010 00100 00100 00100 00100', Z: '11111 00001 00010 00100 01000 10000 11111',
  0: '01110 10001 10011 10101 11001 10001 01110', 1: '00100 01100 00100 00100 00100 00100 01110',
  2: '01110 10001 00001 00110 01000 10000 11111', 3: '11110 00001 00001 01110 00001 00001 11110',
  4: '00010 00110 01010 10010 11111 00010 00010', 5: '11111 10000 11110 00001 00001 10001 01110',
  6: '01110 10000 10000 11110 10001 10001 01110', 7: '11111 00001 00010 00100 01000 01000 01000',
  8: '01110 10001 10001 01110 10001 10001 01110', 9: '01110 10001 10001 01111 00001 00001 01110',
  '-': '00000 00000 00000 11111 00000 00000 00000', ' ': '00000 00000 00000 00000 00000 00000 00000',
};

// ---------------------------------------------------------------- cards

const photo = await readPhoto();
const data = await loadData();
const cards = [];
const card = (options, draw) => cards.push({ ...options, draw });
const sampleLabel = (c) => data.sample && c.pill(c.width - 40, 34, 'Sample data');

// 1. Header
card({ file: 'header', width: FULL, height: 420, loop: 14, build: 4, alt: `${config.name}. ${config.role} ${config.location}` }, (c) => {
  const sq = c.c.squares;
  const rnd = random('header');

  // Photo: 7 shades between the first and last accent. In the light theme dark hair gets the
  // strongest red, in the dark theme bright skin does.
  const shades = Array.from({ length: 7 }, (_, i) => {
    const p = 0.55 + (i / 6) * 3.45;
    const k = Math.min(3, Math.floor(p));
    return mix(sq[k], sq[k + 1], p - k);
  });
  const pitch = 9;
  const [left, top] = [30, 30];
  const face = [];
  const empty = [];
  photo.forEach((v, i) => {
    const [col, row] = [i % GRID, Math.floor(i / GRID)];
    const spot = { x: left + col * pitch, y: top + row * pitch, size: 7.5 };
    empty.push({ ...spot, fill: sq[0] });
    if (v === null) return;
    const level = Math.min(6, Math.floor((c.theme === 'light' ? 1 - v : v) * 7));
    const distance = Math.hypot(col - 19.5, row - 21) / 26;
    face.push({ ...spot, fill: shades[level], t: 0.1 + distance * 1.7 + rnd() * 0.25 });
  });
  c.squares(empty);
  c.squares(face);

  // Name
  const letters = [...config.name.toUpperCase()].map((ch) => (PIXELS[ch] ?? PIXELS[' ']).split(' '));
  const nameCols = letters.length * 6 - 1;
  const cols = Math.max(31, nameCols + 4);
  const step = 806 / cols;
  const rows = 9;
  const size = step * 0.8;
  const [gx, gy] = [434, 30 + (234 - rows * step) / 2];
  const startCol = Math.floor((cols - nameCols) / 2);
  const lit = (col, row) => {
    const x = col - startCol;
    return x >= 0 && x < nameCols && row >= 1 && row <= 7 && x % 6 < 5 && letters[Math.floor(x / 6)][row - 1][x % 6] === '1';
  };
  const base = [];
  const noise = new Map();
  const name = [];
  let clip = '';
  for (let col = 0; col < cols; col++) {
    for (let row = 0; row < rows; row++) {
      const spot = { x: gx + col * step, y: gy + row * step, size };
      base.push({ ...spot, fill: sq[0] });
      const level = Math.floor(rnd() * 7) - 2;
      if (level > 0) {
        if (!noise.has(col)) noise.set(col, []);
        noise.get(col).push({ ...spot, fill: sq[level] });
      }
      if (lit(col, row)) {
        name.push({ ...spot, fill: c.theme === 'dark' ? (rnd() < 0.3 ? sq[3] : sq[4]) : rnd() < 0.3 ? sq[4] : sq[3], t: 1.6 + (col / cols) * 1.7 + rnd() * 0.1 });
        const r = size * 0.2;
        clip += `M${n(spot.x + r)} ${n(spot.y)}h${n(size - 2 * r)}q${n(r)} 0 ${n(r)} ${n(r)}v${n(size - 2 * r)}q0 ${n(r)} ${n(-r)} ${n(r)}h${n(2 * r - size)}q${n(-r)} 0 ${n(-r)} ${n(-r)}v${n(2 * r - size)}q0 ${n(-r)} ${n(r)} ${n(-r)}z`;
      }
    }
  }
  c.squares(base);
  for (const [col, list] of noise) {
    const on = 0.1 + (col / cols) * 0.7;
    const off = 1.5 + (col / cols) * 1.7;
    const cls = c.keyframes('noise' + col, [[[0, on], 'opacity:0'], [[on + 0.25, off], 'opacity:1'], [[off + 0.3, c.loop], 'opacity:0']]);
    c.add('<g opacity="0" class="' + cls + '">');
    c.squares(list);
    c.add('</g>');
  }
  c.squares(name);

  // Soft light, twice per loop
  c.defs.push(
    `<clipPath id="name"><path d="${clip}"/></clipPath>`,
    '<linearGradient id="light"><stop offset="0" stop-color="#fff" stop-opacity="0"/><stop offset=".5" stop-color="#fff" stop-opacity=".6"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></linearGradient>',
  );
  const from = 'opacity:0;transform:translateX(0)';
  const sweep = c.keyframes('sweep', [
    [[0, 3.8], from], [[3.81], 'opacity:1;transform:translateX(0)'], [[5.4], 'opacity:1;transform:translateX(1010px)'],
    [[5.41, 8.4], from], [[8.41], 'opacity:1;transform:translateX(0)'], [[10], 'opacity:1;transform:translateX(1010px)'], [[10.01, c.loop], from],
  ], 'linear');
  c.add(`<g clip-path="url(#name)"><rect x="${gx - 200}" y="${n(gy)}" width="200" height="${n(rows * step)}" fill="url(#light)" opacity="0" class="${sweep}"/></g>`);

  const lines = wrap(config.role, 24, 806);
  lines.forEach((line, i) => c.text(gx, 308 + i * 33, line, { size: 24, bold: true, cls: c.anim('rise', 2.6 + i * 0.15) }));
  const y = 308 + lines.length * 33 + 10;
  const pin = ['01110', '11111', '11011', '11011', '11111', '01110', '00100'];
  c.squares(pin.flatMap((row, r) => [...row].map((v, k) => v === '1' && { x: gx + k * 3.6, y: y - 19 + r * 3.6, size: 3.2, fill: sq[3], t: 3 + r * 0.05 }).filter(Boolean)), { radius: 0.5 });
  c.text(gx + 32, y, config.location, { size: 22, fill: c.c.muted, cls: c.anim('rise', 3) });
});

// 2. About: work experience as a git log
{
  const size = 22;
  const char = size * 0.6;
  const [hashX, titleX, datesX] = [96, 96 + 9 * char, FULL - 40];
  const head = '(HEAD -> main) ';
  const width = datesX - (Math.max(...config.about.map((a) => a.dates.length)) + 2) * char - titleX;
  let y = 116;
  const commits = config.about.map((entry, i) => {
    const title = wrap(entry.title, size, width, i ? width : width - head.length * char);
    const company = wrap(entry.company, size, width);
    const hash = createHash('sha1').update(entry.title + entry.company + entry.dates).digest('hex').slice(0, 7);
    const commit = { title, company, dates: entry.dates, y, hash };
    y += (title.length + company.length) * 32 + 24;
    return commit;
  });
  const alt = 'Work experience, newest first: ' + config.about.map((a) => `${a.title}, ${a.company} (${a.dates})`).join('; ');
  card({ file: 'about', width: FULL, height: y - 12, build: 3.4, alt }, (c) => {
    const sq = c.c.squares;
    c.title('$ git log --graph');
    const [first, last] = [commits[0].y - 8, commits.at(-1).y - 8];
    const start = (at) => 0.2 + ((at - first) / Math.max(1, last - first)) * 2.6;
    const line = [];
    commits.slice(1).forEach((k, i) => {
      const [from, to] = [commits[i].y - 8 + 17, k.y - 8 - 17];
      const steps = Math.round((to - from) / 9);
      for (let j = 0; j <= steps; j++) {
        const at = from + ((to - from) * j) / steps;
        line.push({ x: 56, y: at - 3, size: 6, fill: sq[2], t: start(at) });
      }
    });
    c.squares(line);
    commits.forEach((k, i) => {
      const t = start(k.y - 8);
      c.squares([{ x: 49, y: k.y - 18, size: 20, fill: i ? sq[3] : sq[4], t }]);
      const cls = c.anim('rise', t + 0.1);
      c.text(hashX, k.y, k.hash, { size, fill: c.theme === 'dark' ? sq[4] : sq[3], cls });
      if (!i) c.text(titleX, k.y, head.trim(), { size, bold: true, fill: c.theme === 'dark' ? sq[4] : sq[3], cls });
      k.title.forEach((text, l) => c.text(titleX + (!i && !l ? head.length * char : 0), k.y + l * 32, text, { size, bold: true, cls }));
      k.company.forEach((text, l) => c.text(titleX, k.y + (k.title.length + l) * 32, text, { size, fill: c.c.muted, cls }));
      c.text(datesX, k.y, k.dates, { size, fill: c.c.muted, anchor: 'end', cls });
    });
  });
}

// 3. Stack
{
  const gap = 16;
  const tile = (FULL - 80 - 7 * gap) / 8;
  const rows = Math.ceil(config.stack.length / 8);
  card({ file: 'stack', width: FULL, height: 84 + rows * (tile + gap) + 24, alt: `Stack: ${config.stack.map((s) => s.name).join(', ')}` }, (c) => {
    c.title('Stack');
    config.stack.forEach((item, i) => {
      const [x, y] = [40 + (i % 8) * (tile + gap), 84 + Math.floor(i / 8) * (tile + gap)];
      c.add(`<rect x="${x}" y="${y}" width="${tile}" height="${tile}" rx="12" fill="none" stroke="${c.c.border}" stroke-width="2"/>`);
      c.add(`<g class="flip ${c.anim('flip', 0.15 + i * 0.13)}">`);
      c.add(`<rect x="${x}" y="${y}" width="${tile}" height="${tile}" rx="12" fill="${c.c.squares[0]}"/>`);
      const lines = wrap(item.name, 18, tile - 12);
      const top = y + (tile - 48 - 14 - lines.length * 21) / 2;
      c.add(icon(item.icon, x + tile / 2 - 24, top, 48, c.c.text));
      lines.forEach((line, l) => c.text(x + tile / 2, top + 48 + 29 + l * 21, line, { size: 18, anchor: 'middle' }));
      c.add('</g>');
    });
  });
}

// 4. Streak
{
  const { days, total } = data.calendar;
  const { longest, current } = streaks(days);
  const span = (s) => (s.length ? `${date(days[s.from].date)} – ${date(days[s.to].date)}` : 'None right now');
  const alt = `${data.sample ? 'Sample data. ' : ''}Past year: ${plural(total, 'contribution')}. Current streak: ${plural(current.length, 'day')}. Longest streak: ${plural(longest.length, 'day')}${longest.length ? `, ${span(longest)}` : ''}`;
  card({ file: 'streak', width: FULL, height: 312, loop: 14, build: 5, alt }, (c) => {
    const sq = c.c.squares;
    c.title('Contributions');
    sampleLabel(c);
    const step = 16;
    const [gx, gy] = [88, 122];
    const offset = new Date(days[0].date + 'T00:00:00Z').getUTCDay();
    const spot = (i) => ({ col: Math.floor((i + offset) / 7), row: (i + offset) % 7 });
    const place = (i) => ({ x: gx + spot(i).col * step, y: gy + spot(i).row * step, size: 13 });
    ['Mon', 'Wed', 'Fri'].forEach((d, i) => c.text(40, gy + 27 + i * 32, d, { size: 15, fill: c.c.muted }));
    let lastCol = -9;
    let lastMonth = '';
    days.forEach((d, i) => {
      const month = d.date.slice(0, 7);
      if (month === lastMonth) return;
      const { col } = spot(i);
      const partial = i === 0 && Number(d.date.slice(8)) > 14; // leave room for the next month
      if (!partial && col - lastCol >= 3 && col < 51) {
        c.text(gx + col * step, gy - 12, new Date(d.date + 'T00:00:00Z').toLocaleDateString('en-GB', { month: 'short', timeZone: 'UTC' }).slice(0, 3), { size: 15, fill: c.c.muted });
        lastCol = col;
      }
      lastMonth = month;
    });
    c.squares(days.map((_, i) => ({ ...place(i), fill: sq[0] })));
    c.squares(days.map((d, i) => ({ ...place(i), fill: sq[d.level], t: 0.1 + (spot(i).col / 53) * 1.5 + spot(i).row * 0.03, level: d.level })).filter((s) => s.level));

    // Longest streak, one day at a time
    const each = Math.min(0.14, 2.6 / Math.max(1, longest.length));
    for (let k = 0; k < longest.length; k++) {
      const p = place(longest.from + k);
      const cls = c.anim('fade', 2.2 + k * each);
      c.add(`<rect class="${cls}" x="${n(p.x - 0.5)}" y="${n(p.y - 0.5)}" width="14" height="14" rx="3" fill="${sq[4]}" stroke="${c.c.text}" stroke-width="2"/>`);
    }

    const ly = gy + 7 * step + 28;
    c.text(gx, ly, 'Less', { size: 15, fill: c.c.muted });
    c.squares(sq.map((fill, i) => ({ x: gx + 46 + i * step, y: ly - 12, size: 13, fill })));
    c.text(gx + 46 + 5 * step + 8, ly, 'More', { size: 15, fill: c.c.muted });
    if (longest.length) {
      c.add(`<rect x="${gx + 206}" y="${ly - 12.5}" width="14" height="14" rx="3" fill="${sq[4]}" stroke="${c.c.text}" stroke-width="2"/>`);
      c.text(gx + 230, ly, 'Longest streak', { size: 15, fill: c.c.muted });
    }

    const x = 976;
    const block = (i, number, label, dates, t) => {
      const y = (data.sample ? 104 : 74) + i * (data.sample ? 74 : 82);
      c.text(x, y, number, { size: 34, bold: true, fill: i === 2 ? (c.theme === 'dark' ? sq[4] : sq[3]) : c.c.text, cls: c.anim('rise', t) });
      c.text(x + textWidth(number, 34) + 12, y, label, { size: 18, cls: c.anim('rise', t) });
      c.text(x, y + 26, dates, { size: 16, fill: c.c.muted, cls: c.anim('rise', t) });
    };
    block(0, total.toLocaleString('en-US'), 'contributions', `${date(days[0].date)} – ${date(days.at(-1).date)}`, 0.6);
    block(1, `${current.length}d`, 'current streak', span(current), 1.2);
    block(2, `${longest.length}d`, 'longest streak', span(longest), 2.2);
  });
}

// 5. Footer
card({ file: 'footer', width: FULL, height: 172, build: 4, alt: 'git push origin main: Everything up-to-date' }, (c) => {
  const sq = c.c.squares;
  c.text(40, 54, '$', { size: 24, fill: c.theme === 'dark' ? sq[4] : sq[3], bold: true });
  c.text(68.8, 54, 'git push origin main', { size: 24, bold: true });
  const bar = Array.from({ length: 60 }, (_, i) => ({ x: 40 + i * 20.07, y: 78, size: 16, i }));
  c.squares(bar.map((s) => ({ ...s, fill: sq[0] })));
  c.squares(bar.map((s) => ({ ...s, fill: sq[1 + Math.floor((s.i / 60) * 4)], t: 0.3 + s.i * 0.055 })));
  c.text(40, 138, 'Everything up-to-date', { size: 24, fill: c.c.muted, cls: c.anim('rise', 3.8) });
});

// ---------------------------------------------------------------- output

await mkdir(here('./cards/'), { recursive: true });
const wanted = new Set();
for (const { draw, ...options } of cards) {
  for (const theme of ['light', 'dark']) {
    const c = new Card({ ...options, theme });
    draw(c);
    const file = `${options.file}-${theme}.svg`;
    wanted.add(file);
    await writeFile(here(`./cards/${file}`), await c.svg());
  }
}
for (const file of await readdir(here('./cards/'))) if (file.endsWith('.svg') && !wanted.has(file)) await rm(here(`./cards/${file}`));

const picture = ({ file, alt }) =>
  `<p align="center">
  <picture><source media="(prefers-color-scheme: dark)" srcset="profile/cards/${file}-dark.svg"><img src="profile/cards/${file}-light.svg" width="100%" alt="${esc(alt)}"></picture>
</p>`;

await writeFile(
  here('../README.md'),
  ['<!-- Made by profile/render.mjs. Edit profile/config.json, not this file. -->', ...cards.map(picture)].join('\n\n') + '\n',
);
console.log(`Drew ${wanted.size} cards and README.md.`);
