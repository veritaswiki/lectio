import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const SRC_DIR = path.join(ROOT, 'src');
const MAX_CSS_FILES = 5;
const MAX_CSS_BYTES = 195 * 1024;

const MODIFIED_TSX_FILES = [
  'DailyOutlinerView.tsx',
  'OutlinerToolbar.tsx',
  'OutlinerWorkspace.tsx',
  'OutlinerRow.tsx',
  'ReviewCardCanvas.tsx',
  'ReadingHeaderBar.tsx',
  'GuestPreviewStrip.tsx',
  'DocReferencesSection.tsx',
  'AppSecondaryWorkspaces.tsx',
] as const;

interface CssRuleBlock {
  selector: string;
  body: string;
  media: string | null;
}

function walkFiles(dir: string, predicate: (filePath: string) => boolean): string[] {
  const results: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkFiles(full, predicate));
    } else if (entry.isFile() && predicate(full)) {
      results.push(full);
    }
  }
  return results.sort();
}

function readSourceByBasename(basename: string): string {
  const matches = walkFiles(SRC_DIR, (p) => path.basename(p) === basename);
  assert.equal(matches.length, 1, `Expected 1 file named ${basename} under src/, found ${matches.length}`);
  return fs.readFileSync(matches[0]!, 'utf8');
}

function stripCssComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, '');
}

function normalizeSelector(selector: string): string {
  return selector.replace(/\s+/g, ' ').trim();
}

function splitSelectors(header: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < header.length; i += 1) {
    const ch = header[i];
    if (ch === '(' || ch === '[') depth += 1;
    else if (ch === ')' || ch === ']') depth = Math.max(0, depth - 1);
    else if (ch === ',' && depth === 0) {
      parts.push(normalizeSelector(header.slice(start, i)));
      start = i + 1;
    }
  }
  parts.push(normalizeSelector(header.slice(start)));
  return parts.filter(Boolean);
}

function parseCssBlocks(rawCss: string, media: string | null = null): CssRuleBlock[] {
  const css = stripCssComments(rawCss);
  const rules: CssRuleBlock[] = [];
  let i = 0;
  while (i < css.length) {
    const openIdx = css.indexOf('{', i);
    if (openIdx === -1) break;
    const header = css.slice(i, openIdx).trim();
    let depth = 1;
    let j = openIdx + 1;
    while (j < css.length && depth > 0) {
      if (css[j] === '{') depth += 1;
      else if (css[j] === '}') depth -= 1;
      j += 1;
    }
    const inner = css.slice(openIdx + 1, j - 1);
    if (header.startsWith('@media')) {
      const nextMedia = media ? `${media} and ${header}` : header;
      rules.push(...parseCssBlocks(inner, nextMedia));
    } else if (header.startsWith('@supports') || header.startsWith('@container') || header.startsWith('@layer')) {
      rules.push(...parseCssBlocks(inner, media));
    } else if (!header.startsWith('@')) {
      for (const selector of splitSelectors(header)) {
        rules.push({ selector, body: inner, media });
      }
    }
    i = j;
  }
  return rules;
}

function findJsxTagEnd(source: string, startIdx: number): number {
  let braceDepth = 0;
  let quote: string | null = null;
  for (let i = startIdx; i < source.length; i += 1) {
    const ch = source[i];
    if (quote) {
      if (ch === '\\') {
        i += 1;
      } else if (ch === quote) {
        quote = null;
      }
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      quote = ch;
    } else if (ch === '{') {
      braceDepth += 1;
    } else if (ch === '}') {
      braceDepth = Math.max(0, braceDepth - 1);
    } else if (ch === '>' && braceDepth === 0) {
      return i;
    }
  }
  return -1;
}

function findJsxOpeningTags(source: string, tagName: string): string[] {
  const tags: string[] = [];
  const pattern = new RegExp(`<${tagName}(?=[\\s/>])`, 'g');
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(source)) !== null) {
    const endIdx = findJsxTagEnd(source, match.index);
    if (endIdx !== -1) {
      tags.push(source.slice(match.index, endIdx + 1));
    }
  }
  return tags;
}

function extractCallArguments(source: string, fnName: string): string[] {
  const calls: string[] = [];
  const pattern = new RegExp(`\\b${fnName}\\s*\\(`, 'g');
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(source)) !== null) {
    let depth = 1;
    let i = match.index + match[0].length;
    const argStart = i;
    while (i < source.length && depth > 0) {
      if (source[i] === '(') depth += 1;
      else if (source[i] === ')') depth -= 1;
      i += 1;
    }
    calls.push(source.slice(argStart, i - 1));
  }
  return calls;
}

function assertCallGuarded(source: string, callPattern: RegExp, guardPatterns: RegExp[], label: string): void {
  const flags = callPattern.flags.includes('g') ? callPattern.flags : `${callPattern.flags}g`;
  const globalPattern = new RegExp(callPattern.source, flags);
  const matches = [...source.matchAll(globalPattern)];
  assert.ok(matches.length >= 1, `Expected at least one call matching ${callPattern} in ${label}`);
  for (const match of matches) {
    const idx = match.index ?? 0;
    const hookStart = Math.max(
      source.lastIndexOf('useEffect(', idx),
      source.lastIndexOf('useCallback(', idx),
    );
    const windowStart = hookStart >= 0 ? hookStart : Math.max(0, idx - 2200);
    const windowText = source.slice(windowStart, idx + match[0].length);
    for (const guard of guardPatterns) {
      assert.match(windowText, guard, `Call ${match[0]} in ${label} must be guarded by ${guard}`);
    }
  }
}

describe('P0/P1 Outliner invariants', () => {
  it('enforces single H1 in DailyOutlinerView and hides breadcrumb nav when zoomRootId is null', () => {
    const dailySrc = readSourceByBasename('DailyOutlinerView.tsx');
    const h1Tags = findJsxOpeningTags(dailySrc, 'h1');
    const h2Tags = findJsxOpeningTags(dailySrc, 'h2');
    assert.equal(h1Tags.length, 1, 'DailyOutlinerView.tsx must render exactly one conditional <h1>');
    assert.ok(h2Tags.length >= 1, 'DailyOutlinerView.tsx must render <h2> for idx > 0');
    const h1Idx = dailySrc.indexOf(h1Tags[0]!);
    const guardWindow = dailySrc.slice(Math.max(0, h1Idx - 240), h1Idx);
    assert.match(guardWindow, /idx\s*===\s*0/, '<h1> must be gated on idx === 0');

    const toolbarSrc = readSourceByBasename('OutlinerToolbar.tsx');
    const breadcrumbNavs = findJsxOpeningTags(toolbarSrc, 'nav').filter((tag) => /\bol-breadcrumb\b/.test(tag));
    assert.ok(breadcrumbNavs.length >= 1, 'OutlinerToolbar.tsx must render nav.ol-breadcrumb when zoomed');
    for (const navTag of breadcrumbNavs) {
      const navIdx = toolbarSrc.indexOf(navTag);
      const navGuard = toolbarSrc.slice(Math.max(0, navIdx - 260), navIdx);
      assert.match(
        navGuard,
        /zoomRootId\s*!==\s*null\s*&&/,
        'nav.ol-breadcrumb must not render when zoomRootId === null',
      );
    }
  });

  it('consolidates toolbar controls into UiPopover overflow and listens for lectio:outliner-action', () => {
    const toolbarSrc = readSourceByBasename('OutlinerToolbar.tsx');
    assert.doesNotMatch(toolbarSrc, /\bUiSegmentedControl\b/);
    assert.ok(findJsxOpeningTags(toolbarSrc, 'UiPopover').length >= 1, 'OutlinerToolbar.tsx must use UiPopover');

    const workspaceSrc = readSourceByBasename('OutlinerWorkspace.tsx');
    assert.match(workspaceSrc, /addEventListener\(\s*['"]lectio:outliner-action['"]/);
    assert.match(workspaceSrc, /removeEventListener\(\s*['"]lectio:outliner-action['"]/);
  });

  it('removes ol-footer and footerHint from OutlinerWorkspace', () => {
    const workspaceSrc = readSourceByBasename('OutlinerWorkspace.tsx');
    assert.doesNotMatch(workspaceSrc, /\bol-footer\b/);
    assert.doesNotMatch(workspaceSrc, /\bfooterHint\b/);
    assert.doesNotMatch(workspaceSrc, /press\s+e\s+to\s+edit/i);
  });

  it('eliminates section horizontal divider borders in shell.css', () => {
    const targetSelectors = new Set([
      '.daily-flow-bar',
      '.daily-flow-day',
      '.daily-day-footer',
      '.ol-workspace-fluid .ol-toolbar',
    ]);
    const rules = parseCssBlocks(readSourceByBasename('shell.css'));
    for (const rule of rules) {
      if (!targetSelectors.has(rule.selector)) continue;
      for (const decl of rule.body.split(';').map((d) => d.trim()).filter(Boolean)) {
        const match = /^(border-top|border-bottom)\s*:\s*(.+)$/i.exec(decl);
        if (!match) continue;
        const val = match[2]!.trim().toLowerCase();
        assert.ok(
          val === 'none' || val === '0' || val === '0px',
          `${rule.selector} must not declare horizontal divider ${decl}`,
        );
      }
    }
  });

  it('enables direct click-to-edit on .ol-rich-display with non-collapsed selection guard', () => {
    const rowSrc = readSourceByBasename('OutlinerRow.tsx');
    const richIdx = rowSrc.indexOf('ol-rich-display');
    assert.ok(richIdx !== -1, 'OutlinerRow.tsx must render .ol-rich-display');
    const tagStart = rowSrc.lastIndexOf('<', richIdx);
    const tagEnd = findJsxTagEnd(rowSrc, tagStart);
    assert.ok(tagStart !== -1 && tagEnd !== -1);
    const openingTag = rowSrc.slice(tagStart, tagEnd + 1);
    assert.match(openingTag, /\bonClick\s*=/, '.ol-rich-display must bind onClick');
    assert.match(openingTag, /\benterEdit\s*\(/, '.ol-rich-display onClick must call enterEdit()');
    assert.match(openingTag, /getSelection\s*\(/, '.ol-rich-display onClick must inspect selection');
    assert.match(openingTag, /\bisCollapsed\b/, '.ol-rich-display onClick must guard non-collapsed selection');
  });
});

describe('P0/P1 Review stage invariants', () => {
  it('applies is-stage-centered to .mem-flashcard and .mem-empty-card in ReviewCardCanvas', () => {
    const src = readSourceByBasename('ReviewCardCanvas.tsx');
    const containers = [
      ...findJsxOpeningTags(src, 'div'),
      ...findJsxOpeningTags(src, 'article'),
    ];
    const flashcard = containers.find((t) => /\bmem-flashcard\b/.test(t));
    const emptyCard = containers.find((t) => /\bmem-empty-card\b/.test(t));
    assert.ok(flashcard, 'ReviewCardCanvas.tsx must render .mem-flashcard');
    assert.ok(emptyCard, 'ReviewCardCanvas.tsx must render .mem-empty-card');
    assert.match(flashcard, /\bis-stage-centered\b/);
    assert.match(emptyCard, /\bis-stage-centered\b/);
  });

  it('overrides .mem-stage-main .mem-card-stage and centers .mem-flashcard.is-stage-centered in shell.css', () => {
    const rules = parseCssBlocks(readSourceByBasename('shell.css'));
    const stageRules = rules.filter((r) => r.selector === '.mem-stage-main .mem-card-stage');
    assert.ok(stageRules.length >= 1, 'shell.css must override .mem-stage-main .mem-card-stage');
    assert.ok(
      stageRules.some((r) => /justify-content\s*:\s*flex-start/i.test(r.body)),
      '.mem-stage-main .mem-card-stage must set justify-content: flex-start',
    );

    const centeredRules = rules.filter(
      (r) =>
        r.selector === '.mem-card-stage .mem-flashcard.is-stage-centered' ||
        r.selector === '.mem-flashcard.is-stage-centered',
    );
    assert.ok(centeredRules.length >= 1, 'shell.css must style .mem-card-stage .mem-flashcard.is-stage-centered');
    const combinedBody = centeredRules.map((r) => r.body).join(';');
    assert.match(combinedBody, /margin\s*:\s*[^;]*\bauto\b/i);
  });
});

describe('P0/P1 Read mobile and Guest Strip invariants', () => {
  it('strips leading tilde in ReadingHeaderBar and keeps title on every button', () => {
    const src = readSourceByBasename('ReadingHeaderBar.tsx');
    assert.match(src, /\.replace\(\s*\/\^~/);
    const buttons = findJsxOpeningTags(src, 'button');
    assert.ok(buttons.length > 0, 'ReadingHeaderBar.tsx must render at least one <button>');
    for (const buttonTag of buttons) {
      assert.match(buttonTag, /\btitle\s*=/, `Missing title attribute on button: ${buttonTag.slice(0, 120)}`);
    }
  });

  it('prevents Advance Round clipping in reading.css on <= 600px viewports', () => {
    const rules = parseCssBlocks(readSourceByBasename('reading.css'));
    const mobileMetaRules = rules.filter(
      (r) => r.selector === '.doc-meta-row' && r.media !== null && /max-width\s*:\s*(?:600|[1-5]\d\d)px/i.test(r.media),
    );
    assert.ok(mobileMetaRules.length >= 1, 'reading.css must define mobile .doc-meta-row rule');
    const mobileMetaBody = mobileMetaRules.map((r) => r.body).join(';');
    assert.match(mobileMetaBody, /height\s*:\s*auto/i);
    assert.match(mobileMetaBody, /overflow\s*:\s*visible/i);

    const advanceBtnRules = rules.filter((r) => r.selector === '.doc-advance-btn');
    assert.ok(advanceBtnRules.length >= 1, 'reading.css must style .doc-advance-btn');
    assert.ok(advanceBtnRules.some((r) => /flex-shrink\s*:\s*0\b/i.test(r.body)));
  });

  it('keeps GuestPreviewStrip single-line with nowrap and mobile compact label hiding', () => {
    const stripSrc = readSourceByBasename('GuestPreviewStrip.tsx');
    assert.match(stripSrc, /\bguest-preview-row\b/);
    assert.match(stripSrc, /\bguest-preview-link-label\b/);

    const rules = parseCssBlocks(readSourceByBasename('shell.css'));
    const rowRules = rules.filter((r) => r.selector === '.guest-preview-row');
    assert.ok(rowRules.length >= 1, 'shell.css must define .guest-preview-row');
    assert.ok(rowRules.some((r) => /flex-wrap\s*:\s*nowrap/i.test(r.body)));

    const mobileLabelRules = rules.filter(
      (r) => r.selector === '.guest-preview-link-label' && r.media !== null && /max-width\s*:/i.test(r.media),
    );
    assert.ok(mobileLabelRules.some((r) => /display\s*:\s*none/i.test(r.body)));
  });
});

describe('P0/P1 Guest 401 elimination invariants', () => {
  it('skips api.getDailyBundle in DailyOutlinerView when isGuestMode is true', () => {
    const src = readSourceByBasename('DailyOutlinerView.tsx');
    assertCallGuarded(src, /\bapi\.getDailyBundle\s*\(/, [/\bisGuestMode\b/], 'DailyOutlinerView.tsx');
  });

  it('skips api.getOutlinerDoc and api.getBlockRefCounts in OutlinerWorkspace when isGuestDoc is true', () => {
    const src = readSourceByBasename('OutlinerWorkspace.tsx');
    assertCallGuarded(src, /\bapi\s*\.\s*getOutlinerDoc\s*\(/, [/\bisGuestDoc(?:Ref\.current)?\b/], 'OutlinerWorkspace.tsx');
    assertCallGuarded(src, /\bapi\s*\.\s*getBlockRefCounts\s*\(/, [/\bisGuestDoc\b/], 'OutlinerWorkspace.tsx');
  });

  it('skips api.getDocReferences in DocReferencesSection for guest_, virtual_daily_, or guestPreview', () => {
    const src = readSourceByBasename('DocReferencesSection.tsx');
    assertCallGuarded(
      src,
      /\bapi\.getDocReferences\s*\(/,
      [/\bguestPreview\b/, /guest_/, /virtual_daily_/],
      'DocReferencesSection.tsx',
    );
  });

  it('forwards guestPreview from useReviewSession to useReviewAuxEffects and skips private review fetches', () => {
    const sessionSrc = readSourceByBasename('useReviewSession.ts');
    const auxCalls = extractCallArguments(sessionSrc, 'useReviewAuxEffects');
    assert.ok(auxCalls.length >= 1, 'useReviewSession.ts must call useReviewAuxEffects');
    assert.ok(
      auxCalls.some((args) => /\bguestPreview\b/.test(args)),
      'useReviewSession.ts must pass guestPreview to useReviewAuxEffects',
    );

    const auxSrc = readSourceByBasename('useReviewAuxEffects.ts');
    assertCallGuarded(auxSrc, /\bapi\s*\.\s*getTopic\s*\(/, [/\bguestPreview\b/], 'useReviewAuxEffects.ts');
    assertCallGuarded(auxSrc, /\bapi\s*\.\s*getCardCurve\s*\(/, [/\bguestPreview\b/], 'useReviewAuxEffects.ts');
    assertCallGuarded(auxSrc, /\bapi\s*\.\s*getCardRatingPreview\s*\(/, [/\bguestPreview\b/], 'useReviewAuxEffects.ts');
  });

  it('passes guestPreview={store.isGuestPreview} to DailyOutlinerView in AppSecondaryWorkspaces', () => {
    const src = readSourceByBasename('AppSecondaryWorkspaces.tsx');
    const tags = findJsxOpeningTags(src, 'DailyOutlinerView');
    assert.ok(tags.length >= 1, 'AppSecondaryWorkspaces.tsx must render <DailyOutlinerView>');
    assert.ok(
      tags.some((tag) => /\bguestPreview\s*=\s*\{\s*store\.isGuestPreview\s*\}/.test(tag)),
      '<DailyOutlinerView> must receive guestPreview={store.isGuestPreview}',
    );
  });
});

describe('Physical and quality guards', () => {
  it('keeps CSS within <= 5 files, <= 195KB total, and 0 !important declarations', () => {
    const cssFiles = walkFiles(SRC_DIR, (p) => p.endsWith('.css'));
    assert.ok(cssFiles.length > 0 && cssFiles.length <= MAX_CSS_FILES, `Expected 1..${MAX_CSS_FILES} CSS files, found ${cssFiles.length}`);

    let totalBytes = 0;
    for (const filePath of cssFiles) {
      const content = fs.readFileSync(filePath, 'utf8');
      totalBytes += Buffer.byteLength(content, 'utf8');
      const stripped = stripCssComments(content);
      assert.doesNotMatch(stripped, /!important/i, `Forbidden !important in ${path.relative(ROOT, filePath)}`);
    }
    assert.ok(totalBytes <= MAX_CSS_BYTES, `Total CSS size ${totalBytes} exceeds ${MAX_CSS_BYTES} bytes`);
  });

  it('enforces zero forwardRef usage across modified TSX files', () => {
    for (const filename of MODIFIED_TSX_FILES) {
      const src = readSourceByBasename(filename);
      assert.doesNotMatch(src, /\bforwardRef\b/, `Forbidden forwardRef in ${filename}`);
    }
  });
});
