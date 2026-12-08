import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { describe, it } from 'node:test';
import { ValidationError } from '../server/errors.ts';
import { SymbioteStore } from '../server/store.ts';
import {
  assertSafeExternalUrl,
  isPrivateOrBlockedIp,
} from '../server/vault/vaultClipAndExport.ts';
import { parseExternalVaultMarkdown } from '../server/vault/vaultFormat.ts';
import { withTempDir } from './helpers.ts';

describe('Wave 6 — SSRF Fail-Closed Guard & Local-First Forward Compatibility', () => {
  it('blocks non-http protocols, credentials-in-URL, loopback, RFC1918, link-local, ULA, zone-ID, and IPv6-mapped/compat/6to4/NAT64 bypasses', () => {
    const blockedUrls = [
      'file:///etc/passwd',
      'ftp://example.com/a.txt',
      'javascript:alert(1)',
      'http://user:pass@example.com/secret',
      'http://127.0.0.1:8080/admin',
      'http://localhost:3000/healthz',
      'http://sub.localhost/api',
      'http://printer.local/',
      'http://0.0.0.0/',
      'http://[::1]/',
      'http://[fe80::1%25eth0]/',
      'http://[::ffff:127.0.0.1]/',
      'http://[::ffff:7f00:1]/',
      'http://[0:0:0:0:0:ffff:127.0.0.1]/',
      'http://169.254.169.254/latest/meta-data/',
      'http://10.0.0.1/',
      'http://172.16.0.1/',
      'http://192.168.1.1/',
      'http://100.64.0.1/',
      'http://[fc00::1]/',
      'http://[fd12:3456::1]/',
    ];
    for (const url of blockedUrls) {
      assert.throws(
        () => assertSafeExternalUrl(url, false),
        (err) => err instanceof ValidationError,
        `Expected ValidationError for blocked URL: ${url}`,
      );
    }

    const blockedIps = [
      '::127.0.0.1',
      '0000:0000:0000:0000:0000:ffff:7f00:0001',
      '2002:7f00:0001::',
      '64:ff9b::169.254.169.254',
      'fe80::1%eth0',
    ];
    for (const ip of blockedIps) {
      assert.equal(isPrivateOrBlockedIp(ip, false), true, `Expected blocked IP: ${ip}`);
    }

    // Positive guard: public IP and public HTTPS URL remain allowed
    assert.equal(isPrivateOrBlockedIp('93.184.216.34', false), false);
    const ok = assertSafeExternalUrl('https://example.com/article', false);
    assert.equal(ok.hostname, 'example.com');
  });

  it('blocks redirect-hop SSRF to cloud metadata (169.254.169.254) fail-closed', async () => {
    await withTempDir(async (dir) => {
      const store = new SymbioteStore(dir);
      const server = http.createServer((_req, res) => {
        res.statusCode = 302;
        res.setHeader('Location', 'http://169.254.169.254/latest/meta-data/');
        res.end();
      });
      try {
        await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
        const addr = server.address();
        assert.ok(addr && typeof addr === 'object');
        await assert.rejects(
          () =>
            store.importVaultUrl(
              { url: `http://127.0.0.1:${addr.port}/redirect` },
              { allowLoopbackForTest: true },
            ),
          (err) => err instanceof ValidationError && err.message.includes('SSRF'),
        );
      } finally {
        server.close();
        await store.close();
      }
    });
  });

  it('tolerates unknown future frontmatter & prevents prototype pollution while preserving [[links]], ((uid)), and #tags', async () => {
    const rawMd = [
      '---',
      'id: "nte_future_1"',
      'type: "note"',
      'title: "Mixed Version Note"',
      'future_v9_flag: "enabled"',
      'future_nested:',
      '  weight: 42',
      '__proto__: "polluted"',
      'constructor: "polluted"',
      '---',
      '',
      '# Mixed Version Note',
      '',
      'Preserves [[Target Concept]], ((blk_ref_1)), and #localfirst.',
      '',
    ].join('\n');

    const parsed = parseExternalVaultMarkdown(rawMd, 'Fallback', null);
    assert.equal(parsed.meta.id, 'nte_future_1');
    assert.equal(parsed.meta.future_v9_flag, 'enabled');
    assert.equal(({} as Record<string, unknown>).polluted, undefined);
    assert.ok(parsed.body.includes('[[Target Concept]]'));
    assert.ok(parsed.body.includes('((blk_ref_1))'));
    assert.ok(parsed.body.includes('#localfirst'));

    await withTempDir(async (dir) => {
      const store = new SymbioteStore(dir);
      try {
        const { note } = await store.createNote({
          title: 'Sync Invariant Note',
          body: 'Initial [[LinkA]] ((blk_1)) #tagA',
          tags: 'tagA',
        });
        await store.syncVaultNow({ pullExternal: false });

        // Inject unknown future frontmatter fields into the synced markdown file on disk
        const notesDir = path.join(store.vaultDir, 'notes');
        const mdFile = fs.readdirSync(notesDir).find((f) => f.endsWith('.md') && f !== '_overview.md');
        assert.ok(mdFile, 'Synced markdown note must exist');
        const fullPath = path.join(notesDir, mdFile);
        const orig = fs.readFileSync(fullPath, 'utf8');
        const upgraded = orig.replace('---\n\n', 'future_client_v99: "compat-ok"\n---\n\n');
        fs.writeFileSync(fullPath, upgraded, 'utf8');

        const pullRes = await store.syncVaultNow({ pullExternal: true });
        assert.ok(pullRes);
        const notes = store.listNotes();
        const reloaded = notes.find((n) => n.id === note.id);
        assert.ok(reloaded, 'Note ID must remain deterministic across mixed-version pull');
        assert.ok(reloaded.body.includes('[[LinkA]]'));
        assert.ok(reloaded.body.includes('((blk_1))'));
        assert.ok(reloaded.body.includes('#tagA'));

        const roam = store.exportRoamJson();
        assert.ok(roam.pages.length > 0);
        const roamPage = roam.pages.find((p) => p.uid === note.id);
        assert.ok(roamPage);
      } finally {
        await store.close();
      }
    });
  });
});
