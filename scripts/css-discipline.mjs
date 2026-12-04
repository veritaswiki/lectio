#!/usr/bin/env node
/**
 * Lectio CSS & UI Discipline Audit
 *
 * Enforces:
 * 1. Only 3 CSS files in src/styles/ (tokens.css, app.css, reading.css)
 * 2. Total CSS LOC ceiling ratchet (<= 14,500 lines across src/styles/)
 * 3. 0 `!important` rules in src/styles/
 * 4. <= 4 `font-family:` CSS property declarations (ignoring comments)
 * 5. 0 `<input type="range">` occurrences in src/
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const STYLES_DIR = path.join(ROOT, 'src', 'styles');
const SRC_DIR = path.join(ROOT, 'src');

const EXPECTED_CSS_FILES = ['app.css', 'reading.css', 'tokens.css'];
const MAX_TOTAL_CSS_LINES = 14_500;

/** Strip CSS block comments while preserving line count. */
function stripCssComments(text) {
  return text.replace(/\/\*[\s\S]*?\*\//g, (match) => match.replace(/[^\n]/g, ' '));
}

function countLines(text) {
  if (text.length === 0) return 0;
  return text.split('\n').length - (text.endsWith('\n') ? 1 : 0);
}

function walkFiles(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...walkFiles(full));
    } else {
      out.push(full);
    }
  }
  return out;
}

const failures = [];

// 1. Only 3 CSS files in src/styles/
const styleEntries = fs.readdirSync(STYLES_DIR).sort();
if (
  styleEntries.length !== EXPECTED_CSS_FILES.length ||
  styleEntries.some((f, i) => f !== EXPECTED_CSS_FILES[i])
) {
  failures.push(
    `Expected exact CSS files [${EXPECTED_CSS_FILES.join(', ')}] in src/styles/, found [${styleEntries.join(', ')}]`,
  );
}

// 2. Total CSS LOC ceiling ratchet, 3. 0 `!important` & 4. <= 4 `font-family:` declarations
let importantHits = [];
let fontFamilyHits = [];
let totalCssLines = 0;
const perFileCssLines = [];

for (const file of styleEntries) {
  if (!file.endsWith('.css')) continue;
  const full = path.join(STYLES_DIR, file);
  const raw = fs.readFileSync(full, 'utf8');
  const fileLineCount = countLines(raw);
  totalCssLines += fileLineCount;
  perFileCssLines.push(`${file} ${fileLineCount}`);

  const cleaned = stripCssComments(raw);
  const lines = cleaned.split('\n');
  lines.forEach((line, idx) => {
    const lineNo = idx + 1;
    if (/!\s*important\b/i.test(line)) {
      importantHits.push(`src/styles/${file}:${lineNo}: ${line.trim()}`);
    }
    if (/(^|[;{\s])font-family\s*:/i.test(line)) {
      fontFamilyHits.push(`src/styles/${file}:${lineNo}: ${line.trim()}`);
    }
  });
}

if (totalCssLines > MAX_TOTAL_CSS_LINES) {
  failures.push(
    `Total CSS LOC (${totalCssLines}) exceeds ceiling ratchet (${MAX_TOTAL_CSS_LINES}): ${perFileCssLines.join(', ')}`,
  );
}

if (importantHits.length > 0) {
  failures.push(`Found ${importantHits.length} !important rule(s):\n  ${importantHits.join('\n  ')}`);
}

if (fontFamilyHits.length > 4) {
  failures.push(
    `Found ${fontFamilyHits.length} font-family declarations (max 4):\n  ${fontFamilyHits.join('\n  ')}`,
  );
}

// 5. 0 `<input type="range">` occurrences in src/
const rangeHits = [];
for (const full of walkFiles(SRC_DIR)) {
  if (!/\.(tsx?|jsx?|html|css)$/i.test(full)) continue;
  const content = fs.readFileSync(full, 'utf8');
  const lines = content.split('\n');
  lines.forEach((line, idx) => {
    if (/<input\b[^>]*type\s*=\s*["']range["']/i.test(line) || /\btype\s*=\s*["']range["']/i.test(line)) {
      rangeHits.push(`${path.relative(ROOT, full)}:${idx + 1}: ${line.trim()}`);
    }
  });
}

if (rangeHits.length > 0) {
  failures.push(`Found ${rangeHits.length} range input occurrence(s) in src/:\n  ${rangeHits.join('\n  ')}`);
}

console.log('Lectio CSS & UI Discipline Audit');
console.log(`  CSS files in src/styles/ : ${styleEntries.length} (${styleEntries.join(', ')})`);
console.log(`  Total CSS LOC            : ${totalCssLines} / ${MAX_TOTAL_CSS_LINES} max (${perFileCssLines.join(', ')})`);
console.log(`  !important rules         : ${importantHits.length}`);
console.log(`  font-family declarations : ${fontFamilyHits.length} / 4 max`);
console.log(`  <input type="range">     : ${rangeHits.length}`);

if (failures.length > 0) {
  console.error('\nCSS Discipline Audit FAILED:');
  for (const msg of failures) console.error(`  ✗ ${msg}`);
  process.exit(1);
}

console.log('\nPASS: All CSS & UI discipline checks passed.');
