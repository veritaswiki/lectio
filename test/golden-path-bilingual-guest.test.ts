import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { runArchitectureAudit } from '../scripts/arch-discipline.mjs';
import { getGuestPreviewSnapshot } from '../server/domains/guestPreviewService.ts';
import { buildGuestPreviewWhiteboard } from '../src/features/whiteboard/whiteboardSeed.ts';
import {
  detectInitialLocale,
  resetUiLocaleCacheForTest,
  setUiLocale,
  toggleUiLocale,
} from '../src/lib/i18n.ts';

const CURRENT_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(CURRENT_DIR, '..');

function createMemoryStorage(): Storage {
  const store = new Map<string, string>();
  return {
    get length() {
      return store.size;
    },
    clear() {
      store.clear();
    },
    getItem(key: string) {
      return store.has(key) ? (store.get(key) ?? null) : null;
    },
    key(index: number) {
      return Array.from(store.keys())[index] ?? null;
    },
    removeItem(key: string) {
      store.delete(key);
    },
    setItem(key: string, value: string) {
      store.set(key, String(value));
    },
  };
}

function withBrowserLocaleEnv(
  language: string,
  storage: Storage,
  fn: () => void,
): void {
  const prevWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
  const prevNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');

  Object.defineProperty(globalThis, 'window', {
    value: { localStorage: storage },
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, 'navigator', {
    value: { language, languages: [language] },
    configurable: true,
    writable: true,
  });
  resetUiLocaleCacheForTest();

  try {
    fn();
  } finally {
    resetUiLocaleCacheForTest();
    if (prevWindow) {
      Object.defineProperty(globalThis, 'window', prevWindow);
    } else {
      delete (globalThis as Record<string, unknown>).window;
    }
    if (prevNavigator) {
      Object.defineProperty(globalThis, 'navigator', prevNavigator);
    } else {
      delete (globalThis as Record<string, unknown>).navigator;
    }
  }
}

test('detectInitialLocale maps browser languages and honors persisted overrides', () => {
  const cases: Array<[string, 'zh-CN' | 'en']> = [
    ['zh-CN', 'zh-CN'],
    ['zh-TW', 'zh-CN'],
    ['en-US', 'en'],
    ['fr-FR', 'en'],
  ];

  for (const [lang, expected] of cases) {
    const storage = createMemoryStorage();
    withBrowserLocaleEnv(lang, storage, () => {
      assert.equal(detectInitialLocale(), expected);
    });
  }

  const overrideStorage = createMemoryStorage();
  withBrowserLocaleEnv('zh-CN', overrideStorage, () => {
    setUiLocale('en');
    assert.equal(detectInitialLocale(), 'en');
    assert.equal(toggleUiLocale(), 'zh-CN');
    assert.equal(detectInitialLocale(), 'zh-CN');
  });

  const reverseStorage = createMemoryStorage();
  withBrowserLocaleEnv('en-US', reverseStorage, () => {
    setUiLocale('zh-CN');
    assert.equal(detectInitialLocale(), 'zh-CN');
    assert.equal(toggleUiLocale(), 'en');
    assert.equal(detectInitialLocale(), 'en');
  });
});

test('buildGuestPreviewWhiteboard builds read-only WhiteboardDetail from guest snapshot without network calls', () => {
  const prevFetch = Object.getOwnPropertyDescriptor(globalThis, 'fetch');
  Object.defineProperty(globalThis, 'fetch', {
    value: () => {
      throw new Error('Unexpected network request during guest preview whiteboard build');
    },
    configurable: true,
    writable: true,
  });

  try {
    const snapshot = getGuestPreviewSnapshot();
    const zhDetail = buildGuestPreviewWhiteboard(snapshot.topics, snapshot.notes, 'zh-CN');
    const enDetail = buildGuestPreviewWhiteboard(snapshot.topics, snapshot.notes, 'en');

    assert.equal(zhDetail.board.id, 'guest_wb_preview');
    assert.ok(zhDetail.items.length >= 3);
    assert.ok(zhDetail.sections.length >= 1);
    assert.ok(zhDetail.edges.length >= 2);
    assert.equal(enDetail.board.id, 'guest_wb_preview');
    assert.ok(enDetail.board.title.includes('Guest Preview'));
  } finally {
    if (prevFetch) {
      Object.defineProperty(globalThis, 'fetch', prevFetch);
    } else {
      delete (globalThis as Record<string, unknown>).fetch;
    }
  }
});

test('runArchitectureAudit skips .alma-snapshots even when containing synthetic PII strings', () => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'lectio-audit-alma-'));
  try {
    const snapshotDir = path.join(tempRoot, '.alma-snapshots');
    fs.mkdirSync(snapshotDir, { recursive: true });
    const syntheticEmail = ['synthetic-user', 'gmail.com'].join('@');
    const syntheticAccount = ['account_id', ': "', '0123456789abcdef'.repeat(2), '"'].join('');
    fs.writeFileSync(
      path.join(snapshotDir, 'fixture.txt'),
      [syntheticEmail, syntheticAccount].join('\n'),
      'utf8',
    );

    const auditResult = runArchitectureAudit(tempRoot);
    assert.deepEqual(auditResult.violations.privacyNoPii, []);
    assert.equal(auditResult.ok, true);
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});

test('docs/LAUNCH_GOLDEN_PATH.md covers storyboard, vault roundtrip, bilingual drafts, tiers, and zero PII or dead claims', () => {
  const docPath = path.join(REPO_ROOT, 'docs', 'LAUNCH_GOLDEN_PATH.md');
  assert.equal(fs.existsSync(docPath), true);

  const content = fs.readFileSync(docPath, 'utf8');
  const requiredSnippets = [
    '0:00–0:15',
    '0:15–0:35',
    '0:35–0:55',
    '0:55–1:15',
    '1:15–1:30',
    'https://app.lectio.wiki',
    'https://lectio.wiki',
    'https://github.com/veritaswiki/lectio/releases/latest',
    'topics/',
    'notes/',
    'Whiteboards/*.canvas',
    'JSON Canvas v1.0',
    'FSRS-6',
    'RWKV-7',
    'English Launch Draft',
    'Chinese Launch Draft',
    'Free Local-First',
    'Early-Bird Buyout License',
    'Hosted Multi-Device Sync',
  ];

  for (const snippet of requiredSnippets) {
    assert.ok(content.includes(snippet), `Missing required snippet: ${snippet}`);
  }

  const forbiddenPatterns = [
    new RegExp(['v0\\.3\\.0', 'Android', 'APK'].join('\\s+'), 'i'),
    new RegExp(['Lectio', '0\\.3\\.0', ''].join('-'), 'i'),
    new RegExp(['0\\.00px', 'inline', 'editing'].join('\\s+'), 'i'),
    new RegExp(['', 'Users', '[A-Za-z0-9._-]+', ''].join('\\/')),
    new RegExp(['', 'home', '[A-Za-z0-9._-]+', ''].join('\\/')),
    new RegExp(['127', '0', '0', '1'].join('\\.')) ,
    /[A-Za-z0-9._%+-]+@(?!example\.invalid\b)[A-Za-z0-9.-]+\.[A-Za-z]{2,}/,
  ];

  for (const pattern of forbiddenPatterns) {
    assert.equal(pattern.test(content), false, `Forbidden pattern matched: ${pattern}`);
  }
});
