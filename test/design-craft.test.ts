import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fmtCompactCount, safeLabel, truncate } from '../src/ui/Formatters.ts';

function walkCssFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...walkCssFiles(full));
    } else if (entry.name.endsWith('.css')) {
      out.push(full);
    }
  }
  return out.sort();
}

test('fmtCompactCount handles zero, normal, large (9,999,999+), negative, and non-finite inputs', () => {
  assert.equal(fmtCompactCount(0), '0');
  assert.equal(fmtCompactCount(42), '42');
  assert.equal(fmtCompactCount(999), '999');
  assert.equal(fmtCompactCount(1000), '1k');
  assert.equal(fmtCompactCount(1250), '1.3k');
  assert.equal(fmtCompactCount(12400), '12k');
  assert.equal(fmtCompactCount(9999999), '10M');
  assert.equal(fmtCompactCount(1250000), '1.3M');
  assert.equal(fmtCompactCount(-1500), '-1.5k');
  assert.equal(fmtCompactCount(Number.NaN), '0');
  assert.equal(fmtCompactCount(null), '0');
  assert.equal(fmtCompactCount(undefined), '0');
});

test('safeLabel and truncate gracefully handle empty and 50+ char titles', () => {
  assert.equal(safeLabel('   ', '未命名文档'), '未命名文档');
  assert.equal(safeLabel(null), '未命名');
  assert.equal(safeLabel('  RWKV 记忆流  '), 'RWKV 记忆流');

  const longTitle = '这是一个超过五十个字符的极端超长标题测试用来验证截断逻辑不会撑爆卡片和侧边栏容器边界并保持排版优雅';
  const out = truncate(longTitle, 24);
  assert.ok(out.endsWith('…'));
  assert.ok(out.length <= 25);
});

test('CSS design engineering invariants hold across src/styles', () => {
  const stylesDir = path.resolve(process.cwd(), 'src/styles');
  const topLevelCssFiles = fs.readdirSync(stylesDir).filter((f) => f.endsWith('.css')).sort();
  assert.deepEqual(topLevelCssFiles, ['app.css', 'reading.css', 'tokens.css', 'view-transitions.css']);

  const modulesDir = path.join(stylesDir, 'modules');
  assert.ok(fs.existsSync(modulesDir) && fs.statSync(modulesDir).isDirectory(), 'src/styles/modules directory must exist');
  const moduleCssFiles = fs.readdirSync(modulesDir).filter((f) => f.endsWith('.css')).sort();
  assert.ok(moduleCssFiles.length > 0, 'src/styles/modules must contain modular .css files');

  const allCssFiles = walkCssFiles(stylesDir);
  const allCss = allCssFiles.map((f) => fs.readFileSync(f, 'utf8')).join('\n');
  const cssNoComments = allCss.replace(/\/\*[\s\S]*?\*\//g, '');

  // Zero !important
  assert.equal((cssNoComments.match(/!important/g) ?? []).length, 0, 'Must have 0 !important rules');

  // Strict font-family count <= 4
  const fontFamilyMatches = cssNoComments.match(/(^|[\s{;])font-family\s*:/gm) ?? [];
  assert.ok(fontFamilyMatches.length <= 4, `Expected <= 4 font-family rules, got ${fontFamilyMatches.length}`);

  // Zero font-weight changes on hover / active / selected / checked selectors
  const violations: string[] = [];
  for (const fullPath of allCssFiles) {
    const rel = path.relative(stylesDir, fullPath).replace(/\\/g, '/');
    const lines = fs.readFileSync(fullPath, 'utf8').split('\n');
    let sel = '';
    let inBlock = false;
    let buf = '';
    for (let i = 0; i < lines.length; i += 1) {
      const l = lines[i]!;
      if (!inBlock && l.includes('{')) {
        sel = `${buf} ${l.split('{')[0]}`.trim();
        inBlock = true;
        buf = '';
      } else if (!inBlock) {
        if (l.trim() && !l.trim().startsWith('/*') && !l.trim().startsWith('*')) {
          buf += ` ${l.trim()}`;
        }
        if (l.trim() === '') buf = '';
      }
      if (inBlock) {
        if (
          /font-weight\s*:/.test(l) &&
          /(:hover|:active|:focus|\.is-active|\.is-on|\.is-selected|\.is-current|\.is-open|\.is-hover|\.is-hot|\[data-selected|\[data-checked|\[aria-selected|\[aria-current)/.test(
            sel,
          )
        ) {
          violations.push(`${rel}:${i + 1} (${sel})`);
        }
        if (l.includes('}')) {
          inBlock = false;
          sel = '';
        }
      }
    }
  }
  assert.deepEqual(violations, [], `Found font-weight shifts on interactive states: ${violations.join(', ')}`);

  // Core craft tokens, z-index scale & mobile native rules
  const tokensCss = fs.readFileSync(path.join(stylesDir, 'tokens.css'), 'utf8');
  assert.ok(tokensCss.includes('tabular-nums'), 'Must enforce tabular-nums');
  assert.ok(tokensCss.includes('prefers-reduced-motion'), 'Must respect prefers-reduced-motion');
  assert.ok(tokensCss.includes('100dvh'), 'Must use 100dvh for mobile native height');
  assert.ok(tokensCss.includes('text-wrap: balance'), 'Headings must use text-wrap: balance');
  assert.ok(tokensCss.includes('text-wrap: pretty'), 'Prose must use text-wrap: pretty');
  assert.ok(tokensCss.includes('touch-action: manipulation'), 'Buttons must set touch-action: manipulation');
  assert.ok(tokensCss.includes('font-size: 16px'), 'Mobile inputs must prevent iOS zoom with >= 16px');
  for (const zTok of ['--z-drawer', '--z-float', '--z-scrim', '--z-modal', '--z-popover', '--z-toast']) {
    assert.ok(tokensCss.includes(`${zTok}:`), `tokens.css must define canonical ${zTok}`);
  }
});
