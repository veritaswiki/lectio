import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { runArchitectureAudit } from '../scripts/arch-discipline.mjs';
import { runPack3L1Audit } from '../scripts/check-pack3-l1.mjs';

test('Enforceable architecture invariants hold across shared/, src/, and server/', () => {
  const result = runArchitectureAudit(process.cwd());

  assert.deepEqual(
    result.violations.cycles,
    [],
    `Circular dependencies detected:\n${result.violations.cycles.join('\n')}`,
  );
  assert.deepEqual(
    result.violations.layerBoundaries,
    [],
    `Layer boundary violations detected:\n${result.violations.layerBoundaries.join('\n')}`,
  );
  assert.deepEqual(
    result.violations.ioAndConfigSsot,
    [],
    `IO / Config SSOT violations detected:\n${result.violations.ioAndConfigSsot.join('\n')}`,
  );
  assert.deepEqual(
    result.violations.typeAndDepHygiene,
    [],
    `Shared type / dependency hygiene violations detected:\n${result.violations.typeAndDepHygiene.join('\n')}`,
  );
  assert.deepEqual(
    result.violations.cssAndUiCraft,
    [],
    `CSS / UI craft violations detected:\n${result.violations.cssAndUiCraft.join('\n')}`,
  );
  assert.deepEqual(
    result.violations.orphanedFiles,
    [],
    `Orphaned source files detected:\n${result.violations.orphanedFiles.join('\n')}`,
  );
  assert.deepEqual(
    result.violations.serverHygiene,
    [],
    `Server / client hygiene violations detected:\n${result.violations.serverHygiene.join('\n')}`,
  );
  assert.deepEqual(
    result.violations.fileSizeRatchet,
    [],
    `File LOC ratchet violations detected:\n${result.violations.fileSizeRatchet.join('\n')}`,
  );
  assert.deepEqual(
    result.violations.privacyNoPii,
    [],
    `Zero-PII hygiene violations detected:\n${result.violations.privacyNoPii.join('\n')}`,
  );
  assert.ok(result.summary.maxNonAllowlistedFileLoc <= 800);
  assert.equal(result.ok, true);
});

test('Architecture audit catches synthetic orphan, raw .db.prepare(), stray console.*, and >800L violations', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lectio-arch-gate-'));
  try {
    fs.mkdirSync(path.join(tmpDir, 'server/domains'), { recursive: true });
    fs.mkdirSync(path.join(tmpDir, 'src/features'), { recursive: true });
    fs.mkdirSync(path.join(tmpDir, 'src/styles'), { recursive: true });

    fs.writeFileSync(
      path.join(tmpDir, 'server/standalone.ts'),
      `import { bad } from './domains/badService.ts';\nexport const run = () => bad();\n`,
    );
    fs.writeFileSync(
      path.join(tmpDir, 'server/domains/badService.ts'),
      `export function bad(ctx: any) {\n  console.log('leak');\n  return ctx.db.prepare('SELECT 1');\n}\n`,
    );
    fs.writeFileSync(
      path.join(tmpDir, 'src/features/orphan.ts'),
      `export const x = () => { console.debug('hi'); };\n` + '\n'.repeat(805),
    );
    fs.writeFileSync(
      path.join(tmpDir, 'leak.md'),
      `Contact owner@gmail.com or inspect /home/ctyun/secret and account_id: "0123456789abcdef0123456789abcdef"\n`,
    );

    const result = runArchitectureAudit(tmpDir);
    assert.equal(result.ok, false);
    assert.ok(
      result.violations.orphanedFiles.some((msg) => msg.includes('src/features/orphan.ts')),
      'should detect orphaned source file',
    );
    assert.ok(
      result.violations.serverHygiene.some((msg) => msg.includes('.db.prepare()')),
      'should detect raw .db.prepare() outside LRU statement cache',
    );
    assert.ok(
      result.violations.serverHygiene.some((msg) => msg.includes('console.log()')),
      'should detect raw console.log() in server/',
    );
    assert.ok(
      result.violations.serverHygiene.some((msg) => msg.includes('console.debug()')),
      'should detect stray console.debug() in src/',
    );
    assert.ok(
      result.violations.fileSizeRatchet.some((msg) => msg.includes('src/features/orphan.ts')),
      'should detect >800L file LOC ratchet violation',
    );
    assert.ok(
      result.violations.privacyNoPii.some((msg) => msg.includes('blocked personal email')),
      'should detect personal email domains',
    );
    assert.ok(
      result.violations.privacyNoPii.some((msg) => msg.includes('private host path')),
      'should detect private host paths',
    );
    assert.ok(
      result.violations.privacyNoPii.some((msg) => msg.includes('Cloudflare account_id')),
      'should detect hardcoded Cloudflare account_id',
    );
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Pack 3 L1 deterministic gate passes across src/ and engine/', () => {
  const result = runPack3L1Audit(process.cwd());
  assert.deepEqual(result.violations.jsxLeakedRender, []);
  assert.deepEqual(result.violations.deprecatedForwardRef, []);
  assert.deepEqual(result.violations.bareStartViewTransition, []);
  assert.deepEqual(result.violations.awaitInLoop, []);
  assert.deepEqual(result.violations.unsafeDangerousHtml, []);
  assert.deepEqual(result.violations.pythonEngineAst, []);
  assert.ok(result.summary.tsxFilesScanned > 0);
  assert.ok(result.summary.pyFilesScanned > 0);
  assert.equal(result.ok, true);
});

test('Pack 3 L1 gate catches synthetic React 19 and Python anti-patterns while honoring explicit loop exemptions', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lectio-pack3-l1-'));
  try {
    fs.mkdirSync(path.join(tmpDir, 'src/features'), { recursive: true });
    fs.mkdirSync(path.join(tmpDir, 'engine'), { recursive: true });

    fs.writeFileSync(
      path.join(tmpDir, 'src/features/BadComponent.tsx'),
      [
        "import React, { forwardRef } from 'react';",
        'export const Bad = forwardRef<HTMLDivElement, { items: string[]; html: string }>((props, ref) => {',
        '  const trigger = () => document.startViewTransition(() => {});',
        '  return (',
        '    <div ref={ref} onClick={trigger}>',
        '      {props.items.length && <span>leak</span>}',
        '      <div dangerouslySetInnerHTML={{ __html: props.html }} />',
        '    </div>',
        '  );',
        '});',
        'export async function badLoop(ids: string[]) {',
        '  for (const id of ids) {',
        '    await Promise.resolve(id);',
        '  }',
        '  // pack3-l1-allow: await-in-loop (sequential state machine)',
        '  for (const id of ids) {',
        '    await Promise.resolve(id);',
        '  }',
        '}',
      ].join('\n'),
    );

    fs.writeFileSync(
      path.join(tmpDir, 'engine/bad_mod.py'),
      [
        'import subprocess',
        'def run(cmd: str) -> None:',
        '    try:',
        '        eval(cmd)',
        '        subprocess.run(cmd, shell=True)',
        '    except:',
        '        pass',
      ].join('\n'),
    );

    const result = runPack3L1Audit(tmpDir);
    assert.equal(result.ok, false);
    assert.equal(result.violations.jsxLeakedRender.length, 1);
    assert.ok(result.violations.deprecatedForwardRef.length >= 2);
    assert.equal(result.violations.bareStartViewTransition.length, 1);
    assert.equal(result.violations.awaitInLoop.length, 1);
    assert.equal(result.violations.unsafeDangerousHtml.length, 1);
    assert.ok(
      result.violations.pythonEngineAst.some((msg) => msg.includes('from __future__ import annotations')),
    );
    assert.ok(result.violations.pythonEngineAst.some((msg) => msg.includes("eval()")));
    assert.ok(result.violations.pythonEngineAst.some((msg) => msg.includes('shell=True')));
    assert.ok(result.violations.pythonEngineAst.some((msg) => msg.includes("bare 'except:'")));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
