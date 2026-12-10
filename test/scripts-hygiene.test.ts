import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

const ROOT_DIR = path.resolve(import.meta.dirname, '..');

test('scripts directory contains no unreferenced historical wave scripts or dead bench-profile', () => {
  const entries = fs.readdirSync(path.join(ROOT_DIR, 'scripts'));
  const legacyWave = entries.filter((name) => /^browser-(h\d+|wave\d+)/.test(name));
  assert.deepEqual(legacyWave, []);
  assert.equal(fs.existsSync(path.join(ROOT_DIR, 'scripts', 'lib', 'bench-profile.ts')), false);
  assert.equal(fs.existsSync(path.join(ROOT_DIR, 'scripts', 'verify-interactive-journey.mjs')), true);
});
