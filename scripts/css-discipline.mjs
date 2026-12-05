#!/usr/bin/env node
/**
 * Lectio CSS & UI Discipline Audit
 *
 * Enforces:
 * 1. Top-level src/styles/ contains only expected entrypoints + modules/ directory,
 *    and src/styles/modules/ contains only .css files
 * 2. Per-file CSS LOC ceiling ratchet (<= 1,000 lines) and total CSS LOC ceiling (<= 13,800 lines)
 * 3. 0 `!important` rules in src/styles/
 * 4. <= 4 `font-family:` CSS property declarations (ignoring comments)
 * 5. 0 `<input type="range">` occurrences in src/
 * 6. 0 duplicate top-level CSS selectors within any stylesheet
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const STYLES_DIR = path.join(ROOT, 'src', 'styles');
const MODULES_DIR = path.join(STYLES_DIR, 'modules');
const SRC_DIR = path.join(ROOT, 'src');

const EXPECTED_TOP_LEVEL_STYLE_ENTRIES = [
  'app.css',
  'modules',
  'reading.css',
  'tokens.css',
  'view-transitions.css',
];
const MAX_SINGLE_CSS_FILE_LINES = 1_000;
const MAX_TOTAL_CSS_LINES = 13_800;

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

/** Extract top-level CSS selectors (depth 0 -> 1, ignoring @-rules) for duplicate detection. */
function findDuplicateTopLevelSelectors(cleanedCss, fileLabel) {
  const seen = new Map();
  const dupes = [];
  let depth = 0;
  let buf = '';
  let line = 1;
  let selLine = 1;
  for (let i = 0; i < cleanedCss.length; i += 1) {
    const ch = cleanedCss[i];
    if (ch === '\n') {
      line += 1;
      if (depth === 0) buf += ' ';
      continue;
    }
    if (ch === '{') {
      if (depth === 0) {
        const selector = buf.replace(/\s+/g, ' ').trim();
        if (selector && !selector.startsWith('@')) {
          const prevLine = seen.get(selector);
          if (prevLine !== undefined) {
            dupes.push(`${fileLabel}:${selLine} duplicates :${prevLine} -> ${selector}`);
          } else {
            seen.set(selector, selLine);
          }
        }
        buf = '';
      }
      depth += 1;
      continue;
    }
    if (ch === '}') {
      depth = Math.max(0, depth - 1);
      if (depth === 0) {
        buf = '';
        selLine = line;
      }
      continue;
    }
    if (depth === 0) {
      if (ch === ';') {
        buf = '';
        selLine = line;
      } else {
        if (buf.trim() === '' && !/\s/.test(ch)) selLine = line;
        buf += ch;
      }
    }
  }
  return dupes;
}

const failures = [];

// 1. Top-level src/styles/ entries & src/styles/modules/ validation
const styleEntries = fs.readdirSync(STYLES_DIR).sort();
if (
  styleEntries.length !== EXPECTED_TOP_LEVEL_STYLE_ENTRIES.length ||
  styleEntries.some((f, i) => f !== EXPECTED_TOP_LEVEL_STYLE_ENTRIES[i])
) {
  failures.push(
    `Expected exact entries [${EXPECTED_TOP_LEVEL_STYLE_ENTRIES.join(', ')}] in src/styles/, found [${styleEntries.join(', ')}]`,
  );
}

if (!fs.existsSync(MODULES_DIR) || !fs.statSync(MODULES_DIR).isDirectory()) {
  failures.push('Expected directory src/styles/modules/ to exist');
} else {
  const moduleEntries = fs.readdirSync(MODULES_DIR, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
  const nonCssModules = moduleEntries.filter((e) => !e.isFile() || !e.name.endsWith('.css')).map((e) => e.name);
  if (nonCssModules.length > 0) {
    failures.push(`src/styles/modules/ must contain only .css files, found non-CSS entries: [${nonCssModules.join(', ')}]`);
  }
  if (moduleEntries.length === 0) {
    failures.push('Expected modular .css files inside src/styles/modules/, found none');
  }
}

// Recursively discover all .css files under src/styles/
const allCssFiles = walkFiles(STYLES_DIR)
  .filter((full) => full.endsWith('.css'))
  .sort();

// 2. Per-file & Total CSS LOC ceiling ratchets, 3. 0 `!important`, 4. <= 4 `font-family:`, 6. 0 duplicate top-level selectors
let importantHits = [];
let fontFamilyHits = [];
let duplicateSelectorHits = [];
let oversizedFileHits = [];
let totalCssLines = 0;
let maxSingleFileLines = 0;
let maxSingleFileRel = '';
const perFileCssLines = [];

for (const full of allCssFiles) {
  const relFromStyles = path.relative(STYLES_DIR, full).replace(/\\/g, '/');
  const relFromRoot = `src/styles/${relFromStyles}`;
  const raw = fs.readFileSync(full, 'utf8');
  const fileLineCount = countLines(raw);
  totalCssLines += fileLineCount;
  perFileCssLines.push(`${relFromStyles} ${fileLineCount}`);
  if (fileLineCount > maxSingleFileLines) {
    maxSingleFileLines = fileLineCount;
    maxSingleFileRel = relFromStyles;
  }
  if (fileLineCount > MAX_SINGLE_CSS_FILE_LINES) {
    oversizedFileHits.push(`${relFromRoot} (${fileLineCount} lines > ${MAX_SINGLE_CSS_FILE_LINES} max)`);
  }

  const cleaned = stripCssComments(raw);
  duplicateSelectorHits.push(...findDuplicateTopLevelSelectors(cleaned, relFromRoot));
  const lines = cleaned.split('\n');
  lines.forEach((line, idx) => {
    const lineNo = idx + 1;
    if (/!\s*important\b/i.test(line)) {
      importantHits.push(`${relFromRoot}:${lineNo}: ${line.trim()}`);
    }
    if (/(^|[;{\s])font-family\s*:/i.test(line)) {
      fontFamilyHits.push(`${relFromRoot}:${lineNo}: ${line.trim()}`);
    }
  });
}

if (oversizedFileHits.length > 0) {
  failures.push(
    `Found ${oversizedFileHits.length} CSS file(s) exceeding single-file LOC ceiling (${MAX_SINGLE_CSS_FILE_LINES}):\n  ${oversizedFileHits.join('\n  ')}`,
  );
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

if (duplicateSelectorHits.length > 0) {
  failures.push(
    `Found ${duplicateSelectorHits.length} duplicate top-level CSS selector(s):\n  ${duplicateSelectorHits.join('\n  ')}`,
  );
}

console.log('Lectio CSS & UI Discipline Audit');
console.log(`  Top-level src/styles/    : ${styleEntries.length} (${styleEntries.join(', ')})`);
console.log(`  Total CSS files discovered: ${allCssFiles.length}`);
console.log(`  Max single CSS file LOC  : ${maxSingleFileLines} / ${MAX_SINGLE_CSS_FILE_LINES} max (${maxSingleFileRel})`);
console.log(`  Total CSS LOC            : ${totalCssLines} / ${MAX_TOTAL_CSS_LINES} max`);
console.log(`  !important rules         : ${importantHits.length}`);
console.log(`  font-family declarations : ${fontFamilyHits.length} / 4 max`);
console.log(`  <input type="range">     : ${rangeHits.length}`);
console.log(`  Duplicate top selectors  : ${duplicateSelectorHits.length}`);

if (failures.length > 0) {
  console.error('\nCSS Discipline Audit FAILED:');
  for (const msg of failures) console.error(`  ✗ ${msg}`);
  process.exit(1);
}

console.log('\nPASS: All CSS & UI discipline checks passed.');
