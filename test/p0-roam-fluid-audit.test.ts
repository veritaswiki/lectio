import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { isOutlinerAuthError } from '../src/features/outliner/outlinerTypes.ts';

const ROOT = path.resolve(import.meta.dirname, '..');

function readRepo(relPath: string): string {
  return fs.readFileSync(path.join(ROOT, relPath), 'utf8');
}

describe('P0-1: Roam fluid single-column Daily Outliner & zero E-key modal gate', () => {
  it('converges DailyOutlinerView to single-column continuous flow with collapsed Stream/Backlinks footer', () => {
    const dailySrc = readRepo('src/features/outliner/DailyOutlinerView.tsx');
    const digestSrc = readRepo('src/features/outliner/DailyLivingDigest.tsx');

    assert.match(dailySrc, /className="daily-flow-shell"/);
    assert.doesNotMatch(dailySrc, /className="daily-rail/);
    assert.doesNotMatch(dailySrc, /daily-mobile-rail-bar/);

    const workspaceIdx = dailySrc.indexOf('<OutlinerWorkspace');
    const footerIdx = dailySrc.indexOf('<footer className="daily-day-footer">');
    const digestIdx = dailySrc.indexOf('<DailyLivingDigest');
    const refsIdx = dailySrc.indexOf('<DocReferencesSection');
    assert.ok(workspaceIdx > 0, 'OutlinerWorkspace must render in DailyOutlinerView');
    assert.ok(footerIdx > workspaceIdx, 'daily-day-footer must render after OutlinerWorkspace');
    assert.ok(digestIdx > footerIdx, 'DailyLivingDigest must live inside daily-day-footer');
    assert.ok(refsIdx > footerIdx, 'DocReferencesSection must live inside daily-day-footer');
    assert.match(digestSrc, /defaultOpen = false/);
  });

  it('enables click-to-edit in place without E-key mode or edit pencil button in OutlinerRow', () => {
    const rowSrc = readRepo('src/features/outliner/OutlinerRow.tsx');

    assert.doesNotMatch(rowSrc, /按 E 编辑/);
    assert.doesNotMatch(rowSrc, /ol-edit-btn/);
    assert.doesNotMatch(rowSrc, /e\.key === 'e'/);
    assert.doesNotMatch(rowSrc, /e\.key === 'E'/);
    assert.match(rowSrc, /ol-row-fluid/);
    assert.match(rowSrc, /enterEdit\(\)/);
    assert.match(rowSrc, /lockedHeightRef/);
  });
});

describe('P0-2: Zero persistent login error popup on Daily Outliner load', () => {
  it('identifies 401 and UNAUTHORIZED errors and suppresses error toast on guest load', () => {
    assert.equal(isOutlinerAuthError({ status: 401 }), true);
    assert.equal(isOutlinerAuthError({ code: 'UNAUTHORIZED' }), true);
    assert.equal(isOutlinerAuthError(new Error('请先登录或注册账号')), true);
    assert.equal(isOutlinerAuthError(new Error('Unauthorized')), true);
    assert.equal(isOutlinerAuthError('请先登录'), true);
    assert.equal(isOutlinerAuthError(new Error('Network timeout')), false);
    assert.equal(isOutlinerAuthError(null), false);

    const dailySrc = readRepo('src/features/outliner/DailyOutlinerView.tsx');
    const workspaceSrc = readRepo('src/features/outliner/OutlinerWorkspace.tsx');
    assert.match(dailySrc, /if \(!isOutlinerAuthError\(err\)\)/);
    assert.match(workspaceSrc, /if \(isOutlinerAuthError\(err\)\)/);
  });
});

describe('P0-3: Merged single-layer navigation, active alignment & mobile dock non-truncation', () => {
  it('eliminates duplicate second-layer nav pills and fixes active step mapping in GuestPreviewStrip', () => {
    const stripSrc = readRepo('src/app/GuestPreviewStrip.tsx');
    assert.match(stripSrc, /resolveHeaderAuthState/);
    assert.match(stripSrc, /headerAuth\.showStripSignIn/);
    assert.doesNotMatch(stripSrc, /guest-preview-step\b/);
    assert.match(stripSrc, /className="sr-only"/);
    assert.match(stripSrc, /export function resolveGuestPreviewStep\(/);
    assert.match(stripSrc, /if \(activeMode === 'read'\) return marginOpen \? 'extract' : 'read';/);
    assert.match(stripSrc, /return null;/);
  });

  it('stacks mobile floating-dock items vertically without text truncation', () => {
    const shellCss = readRepo('src/styles/shell.css');
    assert.match(shellCss, /\.floating-dock-item\{[^}]*flex-direction:column/);
    assert.match(shellCss, /\.floating-dock-label\{[^}]*overflow:visible/);
    assert.match(shellCss, /\.floating-dock-item\{[^}]*min-height:48px/);
  });
});

describe('P0-5: Read 68ch H1/prose baseline parity, balance & complete icon tooltips', () => {
  it('aligns doc-column-frame, doc-title, doc-title-input, blk h1, and mobile doc-prose to 68ch baseline', () => {
    const readingCss = readRepo('src/styles/reading.css');
    assert.match(readingCss, /\.doc-column-frame\{[^}]*var\(--measure,68ch\)[^}]*font-size:var\(--read-size,18px\)/);
    assert.match(readingCss, /\.doc-title\{[^}]*max-width:var\(--measure,68ch\)[^}]*text-wrap:balance/);
    assert.match(readingCss, /\.doc-title-input\{[^}]*max-width:var\(--measure,68ch\)[^}]*text-wrap:balance/);
    assert.match(readingCss, /\.blk h1\{[^}]*max-width:var\(--measure,68ch\)[^}]*text-wrap:balance/);
    assert.match(readingCss, /@media \(max-width:600px\)\{[^\n]*\.doc-header\{padding:20px 14px 6px\}[^\n]*\.doc-prose\{padding:0 14px 32px\}/);
  });

  it('provides title tooltips on 100% of button elements in ReadingHeaderBar.tsx', () => {
    const headerSrc = readRepo('src/features/reading/ReadingHeaderBar.tsx');
    const buttonTags = headerSrc.match(/<button\b[\s\S]*?>/g) ?? [];
    assert.ok(buttonTags.length >= 12, `expected >= 12 buttons in ReadingHeaderBar, found ${buttonTags.length}`);
    for (const tag of buttonTags) {
      assert.match(tag, /\btitle=/, `ReadingHeaderBar button missing title tooltip:\n${tag}`);
    }
  });
});

describe('CSS discipline & physical boundary guards', () => {
  it('stays within 5 CSS files, 195KB total budget, and 0 !important rules', () => {
    const stylesDir = path.join(ROOT, 'src/styles');
    const cssFiles = fs.readdirSync(stylesDir).filter((f) => f.endsWith('.css')).sort();
    assert.ok(cssFiles.length <= 5);
    const totalBytes = cssFiles.reduce((sum, f) => sum + fs.statSync(path.join(stylesDir, f)).size, 0);
    assert.ok(totalBytes <= 195 * 1024, `total CSS bytes ${totalBytes} exceeds 195KB`);
    for (const f of cssFiles) {
      const content = fs.readFileSync(path.join(stylesDir, f), 'utf8');
      assert.equal((content.match(/!important/g) ?? []).length, 0, `${f} must have 0 !important`);
    }
  });
});
