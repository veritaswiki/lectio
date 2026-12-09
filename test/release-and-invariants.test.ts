import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { runArchitectureAudit } from '../scripts/arch-discipline.mjs';
// @ts-expect-error JS release packer script has no .d.ts declaration
import { packServerRelease } from '../scripts/pack-release.mjs';
import { AuthStore } from '../server/auth/authStore.ts';
import { StorePool } from '../server/auth/storePool.ts';
import type { StoreContext } from '../server/db/context.ts';
import { createApiHandler, createMultiUserApiHandler } from '../server/router.ts';
import { SymbioteStore } from '../server/store.ts';
import { writeVaultTextIfChanged } from '../server/vault/vaultIndexes.ts';
import { syncVaultNow } from '../server/vault/vaultSync.ts';

function getStoreCtx(store: SymbioteStore): StoreContext {
  return (store as unknown as { ctx: StoreContext }).ctx;
}

async function listenHandler(
  handler: (req: http.IncomingMessage, res: http.ServerResponse) => Promise<boolean>,
): Promise<{ server: http.Server; baseUrl: string }> {
  const server = http.createServer(async (req, res) => {
    const handled = await handler(req, res);
    if (!handled) {
      res.writeHead(404);
      res.end('not found');
    }
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  assert.ok(addr && typeof addr === 'object');
  return { server, baseUrl: `http://127.0.0.1:${addr.port}` };
}

test('packServerRelease produces deterministic checksummed tarball excluding dev/user-data/symlinks', () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'lectio-pack-test-'));
  try {
    const proj = path.join(tmpRoot, 'proj');
    const out1 = path.join(tmpRoot, 'out1');
    const out2 = path.join(tmpRoot, 'out2');
    for (const rel of ['dist', 'server', 'shared', 'engine', 'deploy', '.git', 'data', 'test', 'src']) {
      fs.mkdirSync(path.join(proj, rel), { recursive: true });
    }
    fs.writeFileSync(path.join(proj, 'package.json'), JSON.stringify({ name: 'lectio', version: '1.2.3' }));
    fs.writeFileSync(path.join(proj, 'package-lock.json'), '{"lockfileVersion":3}\n');
    fs.writeFileSync(path.join(proj, 'dist/index.html'), '<!doctype html><title>Lectio</title>\n');
    fs.writeFileSync(path.join(proj, 'server/standalone.ts'), 'export const ok = true;\n');
    fs.writeFileSync(path.join(proj, 'shared/runtimeMode.ts'), 'export const mode = "local";\n');
    fs.writeFileSync(path.join(proj, 'engine/worker.py'), 'print("ok")\n');
    fs.writeFileSync(path.join(proj, 'deploy/lectio-update.sh'), '#!/usr/bin/env bash\n');
    fs.writeFileSync(path.join(proj, '.git/HEAD'), 'ref: refs/heads/main\n');
    fs.writeFileSync(path.join(proj, '.env'), 'SECRET=1\n');
    fs.writeFileSync(path.join(proj, 'data/symbiote.db'), 'sqlite-data');
    fs.writeFileSync(path.join(proj, 'server/leak.sqlite'), 'sqlite-data');
    fs.writeFileSync(path.join(proj, 'server/tls.key'), 'private-key');
    fs.writeFileSync(path.join(proj, 'test/dummy.test.ts'), 'export {};\n');
    fs.writeFileSync(path.join(proj, 'src/main.tsx'), 'export {};\n');
    const outsideSecret = path.join(tmpRoot, 'outside.txt');
    fs.writeFileSync(outsideSecret, 'top-secret');
    fs.symlinkSync(outsideSecret, path.join(proj, 'server/escape-link.ts'));

    const res1 = packServerRelease({ rootDir: proj, outDir: out1, version: '1.2.3', skipBuild: true });
    const res2 = packServerRelease({ rootDir: proj, outDir: out2, version: '1.2.3', skipBuild: true });

    assert.equal(res1.assetName, 'lectio-server-1.2.3.tar.gz');
    assert.equal(res1.sha256, res2.sha256, 'two consecutive packs must be byte-identical');
    const actualSha = crypto
      .createHash('sha256')
      .update(fs.readFileSync(res1.tarballPath))
      .digest('hex');
    assert.equal(res1.sha256, actualSha);
    assert.equal(
      fs.readFileSync(res1.sha256Path, 'utf8').trim(),
      `${actualSha}  lectio-server-1.2.3.tar.gz`,
    );
    assert.equal(
      fs.readFileSync(res1.sumsPath, 'utf8').trim(),
      `${actualSha}  lectio-server-1.2.3.tar.gz`,
    );

    const listing = execFileSync('tar', ['-tzf', res1.tarballPath], { encoding: 'utf8' })
      .trim()
      .split('\n');
    assert.ok(listing.includes('lectio-server-1.2.3/dist/index.html'));
    assert.ok(listing.includes('lectio-server-1.2.3/server/standalone.ts'));
    assert.ok(listing.includes('lectio-server-1.2.3/shared/runtimeMode.ts'));
    assert.ok(listing.includes('lectio-server-1.2.3/deploy/lectio-update.sh'));
    assert.ok(listing.includes('lectio-server-1.2.3/package.json'));
    assert.ok(listing.includes('lectio-server-1.2.3/.lectio-version'));
    for (const forbidden of ['.git', '.env', 'symbiote.db', 'leak.sqlite', 'tls.key', 'escape-link', '/test/', '/src/']) {
      assert.equal(
        listing.some((entry) => entry.includes(forbidden)),
        false,
        `tarball must exclude ${forbidden}`,
      );
    }
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('deploy/test-lectio-update.sh passes offline atomic update, checksum, symlink, and rollback suite', () => {
  const scriptPath = path.resolve(process.cwd(), 'deploy/test-lectio-update.sh');
  const out = execFileSync(scriptPath, [], {
    cwd: process.cwd(),
    encoding: 'utf8',
    timeout: 45_000,
  });
  assert.match(out, /ALL 7 LECTIO DEPLOY SANDBOX TESTS PASSED/);
});

test('GET /api/health exposes minimal non-PII runtime metadata in local and hosted modes', async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'lectio-health-meta-'));
  const localDir = path.join(tmpRoot, 'local');
  const hostedDir = path.join(tmpRoot, 'hosted');
  const localStore = new SymbioteStore(localDir);
  await localStore.init();
  const localSrv = await listenHandler(createApiHandler(localStore));

  const authStore = new AuthStore(hostedDir);
  const storePool = new StorePool({ authStore, rwkvPolicy: 'disabled' });
  const hostedSrv = await listenHandler(
    createMultiUserApiHandler({ authStore, storePool, authMode: 'open', rwkvPolicy: 'disabled' }),
  );

  try {
    const localRes = await fetch(`${localSrv.baseUrl}/api/health`);
    assert.equal(localRes.status, 200);
    const localEnvelope = (await localRes.json()) as { ok: boolean; data: Record<string, unknown> };
    assert.equal(localEnvelope.ok, true);
    const localBody = localEnvelope.data;
    assert.equal(localBody.alive, true);
    assert.equal(localBody.deployment_mode, 'local');
    assert.ok(localBody.runtime_channel === 'dev' || localBody.runtime_channel === 'release');
    assert.equal(typeof localBody.app_version, 'string');
    assert.ok((localBody.app_version as string).length > 0);

    const hostedRes = await fetch(`${hostedSrv.baseUrl}/api/health`);
    assert.equal(hostedRes.status, 200);
    const hostedEnvelope = (await hostedRes.json()) as { ok: boolean; data: Record<string, unknown> };
    assert.equal(hostedEnvelope.ok, true);
    const hostedBody = hostedEnvelope.data;
    assert.equal(hostedBody.alive, true);
    assert.equal(hostedBody.deployment_mode, 'hosted');
    assert.equal(hostedBody.auth_mode, 'open');
    assert.ok(hostedBody.runtime_channel === 'dev' || hostedBody.runtime_channel === 'release');
    assert.equal(typeof hostedBody.app_version, 'string');
    assert.equal(hostedBody.data_dir, undefined);
  } finally {
    await new Promise<void>((r) => localSrv.server.close(() => r()));
    await new Promise<void>((r) => hostedSrv.server.close(() => r()));
    await localStore.close();
    await storePool.closeAll();
    authStore.close();
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('Invariant I5 clears stale outliner_blocks on completeTopicDone, restoreRevision, splitTopic, and deleteTopic', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lectio-i5-test-'));
  const store = new SymbioteStore(tmpDir);
  await store.init();
  const ctx = getStoreCtx(store);
  try {
    const insertOutliner = (docId: string) => {
      ctx.execRun(
        `INSERT INTO outliner_blocks (id, doc_id, parent_id, ord, text, collapsed, aliases, updated_at)
         VALUES (?, ?, NULL, 0, 'stale projection', 0, '', ?)`,
        `ob_${docId}_${Math.random().toString(36).slice(2, 8)}`,
        docId,
        Date.now(),
      );
    };
    const countOutliner = (docId: string): number =>
      Number(
        ctx.queryGet<{ c: number }>('SELECT COUNT(*) AS c FROM outliner_blocks WHERE doc_id = ?', docId)?.c ??
          0,
      );

    const t1 = store.createTopic({ title: 'Topic One', body: 'Original body text\n\nSecond paragraph to split' });
    store.updateTopic(t1.id, { body: 'Edited body text\n\nSecond paragraph to split' });
    const { revisions } = store.listRevisions('topic', t1.id);
    assert.ok(revisions.length > 0);
    insertOutliner(t1.id);
    assert.equal(countOutliner(t1.id), 1);
    store.restoreRevision(revisions[0]!.id);
    assert.equal(countOutliner(t1.id), 0, 'restoreRevision must invalidate outliner_blocks');

    insertOutliner(t1.id);
    const splitRes = store.splitTopic(t1.id, {
      child_title: 'Split Child',
      split_text: 'Second paragraph to split',
      remove_from_parent: true,
    });
    assert.equal(countOutliner(t1.id), 0, 'splitTopic must invalidate parent outliner_blocks');
    assert.equal(splitRes.child.parent_id, t1.id);

    insertOutliner(splitRes.child.id);
    store.completeTopicDone(splitRes.child.id);
    assert.equal(countOutliner(splitRes.child.id), 0, 'completeTopicDone must invalidate outliner_blocks');

    insertOutliner(t1.id);
    insertOutliner(splitRes.child.id);
    store.deleteTopic(t1.id, { cascade: true });
    assert.equal(countOutliner(t1.id), 0, 'deleteTopic cascade must invalidate root outliner_blocks');
    assert.equal(countOutliner(splitRes.child.id), 0, 'deleteTopic cascade must invalidate child outliner_blocks');
  } finally {
    await store.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Vault sync enforces fail-closed symlink rejection on writes and reads', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lectio-vault-guard-'));
  const outsideDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lectio-outside-'));
  const store = new SymbioteStore(tmpDir);
  await store.init();
  const ctx = getStoreCtx(store);
  try {
    const outsideFile = path.join(outsideDir, 'secret.md');
    fs.writeFileSync(outsideFile, '---\ntype: topic\nid: top_escape\ntitle: Escape\n---\n\nSecret body\n');

    const topicsDir = path.join(ctx.vaultDir, 'topics');
    fs.mkdirSync(topicsDir, { recursive: true });
    const symlinkTarget = path.join(topicsDir, 'escape.md');
    fs.symlinkSync(outsideFile, symlinkTarget);

    assert.throws(
      () => writeVaultTextIfChanged(symlinkTarget, 'overwrite attempt'),
      /symbolic link/i,
      'writeVaultTextIfChanged must reject writing through a symlink',
    );
    assert.ok(fs.readFileSync(outsideFile, 'utf8').includes('Secret body'));

    await syncVaultNow(ctx);
    const imported = ctx.queryGet<{ id: string }>('SELECT id FROM topics WHERE id = ?', 'top_escape');
    assert.equal(imported, undefined, 'syncVaultNow must ignore symlinked markdown files');

    const normalFile = path.join(topicsDir, 'atomic-check.md');
    const cache = new Map();
    assert.equal(writeVaultTextIfChanged(normalFile, 'hello atomic', cache).wrote, true);
    assert.equal(writeVaultTextIfChanged(normalFile, 'hello atomic', cache).wrote, false);
    assert.equal(fs.readFileSync(normalFile, 'utf8'), 'hello atomic');
    const leftovers = fs.readdirSync(topicsDir).filter((n) => n.includes('.tmp'));
    assert.deepEqual(leftovers, []);
  } finally {
    await store.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
    fs.rmSync(outsideDir, { recursive: true, force: true });
  }
});

test('Full-repo production .ts/.tsx file LOC ratchet stays <= 650 LOC', () => {
  const result = runArchitectureAudit(process.cwd());
  assert.equal(result.ok, true);
  assert.ok(
    result.summary.maxFileLoc <= 650,
    `Expected maxFileLoc <= 650, got ${result.summary.maxFileLoc}`,
  );
  assert.ok(
    result.summary.maxNonAllowlistedFileLoc <= 650,
    `Expected maxNonAllowlistedFileLoc <= 650, got ${result.summary.maxNonAllowlistedFileLoc}`,
  );
});
