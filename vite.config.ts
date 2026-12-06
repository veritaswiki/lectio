import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import ts from 'typescript';
import { defineConfig, type Plugin } from 'vite';
import { VitePWA } from 'vite-plugin-pwa';
import { createApiHandler } from './server/router.ts';
import { SymbioteStore } from './server/store.ts';

interface BootSliceSpec {
  virtualId: string;
  resolvedId: string;
  sourceFile: string;
  importPathRe: RegExp;
  importPathHint: string;
  exportedSymbols: ReadonlySet<string>;
  extractSymbols: ReadonlySet<string>;
  preambleImports?: string;
}

const PARSER_FILE = fileURLToPath(new URL('./shared/parser.ts', import.meta.url));
const CONSTANTS_FILE = fileURLToPath(new URL('./shared/constants.ts', import.meta.url));
const VOCAB_FILE = fileURLToPath(new URL('./shared/vocab.ts', import.meta.url));

const BOOT_SLICES: readonly BootSliceSpec[] = [
  {
    virtualId: 'virtual:lectio-pos-meta',
    resolvedId: '\0virtual:lectio-pos-meta',
    sourceFile: fileURLToPath(new URL('./shared/posTagger.ts', import.meta.url)),
    importPathHint: 'shared/posTagger',
    importPathRe:
      /import\s*\{([^}]+)\}\s*from\s*(['"])([^'"]*shared\/posTagger(?:\.ts)?)\2/g,
    exportedSymbols: new Set([
      'ALL_POS_TAGS',
      'POS_META',
      'ALL_POS_STYLE_GROUPS',
      'POS_STYLE_META',
    ]),
    extractSymbols: new Set([
      'ALL_POS_TAGS',
      'POS_META',
      'ALL_POS_STYLE_GROUPS',
      'POS_STYLE_META',
    ]),
  },
  {
    virtualId: 'virtual:lectio-tree-label',
    resolvedId: '\0virtual:lectio-tree-label',
    sourceFile: fileURLToPath(new URL('./src/app/treeFormatting.ts', import.meta.url)),
    importPathHint: 'treeModel',
    importPathRe:
      /import\s*\{([^}]+)\}\s*from\s*(['"])([^'"]*treeModel(?:\.ts)?)\2/g,
    exportedSymbols: new Set(['formatCardTreeLabel']),
    extractSymbols: new Set(['stripInlineMarkup', 'stripClozeMarkup', 'formatCardTreeLabel']),
    preambleImports: `import { ANKI_CLOZE_RE, normalizeClozeSyntax } from ${JSON.stringify(PARSER_FILE)};\n`,
  },
  {
    virtualId: 'virtual:lectio-i1-coverage',
    resolvedId: '\0virtual:lectio-i1-coverage',
    sourceFile: fileURLToPath(new URL('./shared/cognitiveComprehension.ts', import.meta.url)),
    importPathHint: 'cognitiveScheduler',
    importPathRe:
      /import\s*\{([^}]+)\}\s*from\s*(['"])([^'"]*shared\/cognitiveScheduler(?:\.ts)?)\2/g,
    exportedSymbols: new Set(['analyzeComprehensionCoverage']),
    extractSymbols: new Set([
      'NOISE_AND_BRAND_TOKENS',
      'URL_STRIP_RE',
      'ENGLISH_LEXICAL_RE',
      'normalizeStatusLookup',
      'analyzeComprehensionCoverage',
    ]),
    preambleImports: `import { clampNumber } from ${JSON.stringify(CONSTANTS_FILE)};\nimport { isStopword, stripMarkdownForVocab } from ${JSON.stringify(VOCAB_FILE)};\n`,
  },
];

function extractBootSliceSource(spec: BootSliceSpec): string {
  const raw = fs.readFileSync(spec.sourceFile, 'utf8');
  const sf = ts.createSourceFile(spec.sourceFile, raw, ts.ScriptTarget.ES2022, true, ts.ScriptKind.TS);
  const snippets: string[] = [];
  const found = new Set<string>();
  for (const stmt of sf.statements) {
    if (ts.isVariableStatement(stmt)) {
      const decls = stmt.declarationList.declarations;
      const names = decls
        .filter((d) => ts.isIdentifier(d.name))
        .map((d) => (d.name as ts.Identifier).text);
      if (names.length > 0 && names.every((n) => spec.extractSymbols.has(n))) {
        for (const n of names) found.add(n);
        snippets.push(raw.slice(stmt.getStart(sf), stmt.getEnd()));
      }
    } else if (ts.isFunctionDeclaration(stmt) && stmt.name && spec.extractSymbols.has(stmt.name.text)) {
      found.add(stmt.name.text);
      snippets.push(raw.slice(stmt.getStart(sf), stmt.getEnd()));
    }
  }
  for (const required of spec.exportedSymbols) {
    if (!found.has(required)) {
      throw new Error(`[lectio-split-boot-slices] Missing expected export "${required}" in ${spec.sourceFile}`);
    }
  }
  const transpiled = ts.transpileModule(snippets.join('\n\n'), {
    compilerOptions: {
      module: ts.ModuleKind.ESNext,
      target: ts.ScriptTarget.ES2022,
    },
  });
  return `${spec.preambleImports ?? ''}${transpiled.outputText}`;
}

/**
 * Decouple lightweight boot-path helpers (POS label metadata, card tree label formatter,
 * i+1 coverage analyzer) from heavier lazy modules (posTagger + vocabDict, full LibraryTree
 * model, full cognitive memory scheduler) at production build time via TypeScript AST
 * extraction — keeping canonical single-source-of-truth files untouched while eliminating
 * ~55 KB of unused lazy-module code from the initial entry bundle.
 */
function splitBootSlicesPlugin(): Plugin {
  const byVirtual = new Map(BOOT_SLICES.map((s) => [s.virtualId, s]));
  const byResolved = new Map(BOOT_SLICES.map((s) => [s.resolvedId, s]));
  return {
    name: 'lectio-split-boot-slices',
    apply: 'build',
    resolveId(source) {
      return byVirtual.get(source)?.resolvedId ?? null;
    },
    load(id) {
      const spec = byResolved.get(id);
      if (!spec) return null;
      this.addWatchFile(spec.sourceFile);
      return extractBootSliceSource(spec);
    },
    transform(code, id) {
      const normalized = id.replace(/\\/g, '/');
      if (!normalized.includes('/src/')) return null;
      let next = code;
      let changed = false;
      for (const spec of BOOT_SLICES) {
        if (!next.includes(spec.importPathHint)) continue;
        spec.importPathRe.lastIndex = 0;
        next = next.replace(spec.importPathRe, (full, rawSpecifiers: string, quote: string) => {
          const names = rawSpecifiers
            .split(',')
            .map((part) => part.trim())
            .filter(Boolean)
            .map((part) => part.split(/\s+as\s+/)[0]!.trim());
          if (names.length === 0 || !names.every((name) => spec.exportedSymbols.has(name))) {
            return full;
          }
          changed = true;
          return `import {${rawSpecifiers}} from ${quote}${spec.virtualId}${quote}`;
        });
      }
      return changed ? { code: next, map: null } : null;
    },
  };
}

function lectioApiPlugin(): Plugin {
  let store: SymbioteStore | null = null;
  return {
    name: 'lectio-api-middleware',
    configureServer(server) {
      const activeStore = new SymbioteStore();
      store = activeStore;
      const handler = createApiHandler(activeStore);
      server.middlewares.use(async (req, res, next) => {
        if (req.url?.startsWith('/api/')) {
          try {
            const handled = await handler(req, res);
            if (handled) return;
          } catch (err) {
            next(err);
            return;
          }
        }
        next();
      });
      server.httpServer?.once('close', () => {
        const closing = store;
        store = null;
        closing?.close().catch(() => {});
      });
    },
  };
}

/**
 * Strip legacy .ttf and .woff fallbacks from KaTeX CSS, keeping .woff2 only (supported by 99.8%+ browsers).
 * Cuts ~1.1 MB and 40 redundant font files from dist/assets with zero visual difference.
 */
function stripLegacyKatexFontsPlugin(): Plugin {
  return {
    name: 'lectio-strip-legacy-katex-fonts',
    enforce: 'pre',
    transform(code, id) {
      if (!id.replace(/\\/g, '/').endsWith('katex/dist/katex.min.css')) return null;
      const slim = code.replace(
        /,url\([^)]+\.(?:woff|ttf)\)\s*format\(["'](?:woff|truetype)["']\)/g,
        '',
      );
      return { code: slim, map: null };
    },
  };
}

export default defineConfig({
  plugins: [
    react(),
    splitBootSlicesPlugin(),
    lectioApiPlugin(),
    stripLegacyKatexFontsPlugin(),
    VitePWA({
      registerType: 'autoUpdate',
      includeAssets: ['icon.svg', 'apple-touch-icon.png', 'pwa-192x192.png', 'pwa-512x512.png', 'pwa-maskable-512x512.png'],
      manifest: {
        id: '/',
        name: 'Lectio · 渐进阅读与神经记忆工作台',
        short_name: 'Lectio',
        description: '融合渐进阅读、神经间隔重复调度、双链笔记与语境词库的一体化离线优先工作台。',
        start_url: '/',
        display: 'standalone',
        background_color: '#F8F6F1',
        theme_color: '#080E17',
        icons: [
          { src: 'pwa-192x192.png', sizes: '192x192', type: 'image/png' },
          { src: 'pwa-512x512.png', sizes: '512x512', type: 'image/png' },
          { src: 'pwa-maskable-512x512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        ],
      },
      workbox: {
        maximumFileSizeToCacheInBytes: 4 * 1024 * 1024,
        globPatterns: ['**/*.{js,css,html,ico,png,svg}'],
        globIgnores: [
          '**/fonts/lxgw-wenkai/**',
          '**/assets/vendor-katex*',
          '**/assets/KaTeX_*',
          '**/assets/vendor-cmdk*',
          '**/assets/posTagger*',
          '**/assets/vocabDict*',
          '**/assets/RemNoteTopology*',
          '**/assets/MemoryObservatory*',
          '**/assets/ImageOcclusionDialog*',
          '**/assets/RsvpModal*',
        ],
        navigateFallbackDenylist: [/^\/api\//, /^\/cdn-cgi\//],
        runtimeCaching: [
          {
            urlPattern:
              /\/assets\/(?:vendor-katex|KaTeX_|vendor-cmdk|posTagger|vocabDict|RemNoteTopology|MemoryObservatory|ImageOcclusionDialog|RsvpModal).*/i,
            handler: 'CacheFirst',
            options: {
              cacheName: 'lectio-heavy-modules',
              expiration: { maxEntries: 96, maxAgeSeconds: 60 * 60 * 24 * 365 },
            },
          },
          {
            urlPattern: /\/fonts\/lxgw-wenkai\/.*/i,
            handler: 'CacheFirst',
            options: {
              cacheName: 'lectio-lxgw-wenkai',
              expiration: { maxEntries: 120, maxAgeSeconds: 60 * 60 * 24 * 365 },
            },
          },
          {
            urlPattern: /\/api\/fonts\/[^/]+\/file$/i,
            handler: 'CacheFirst',
            options: {
              cacheName: 'lectio-custom-fonts',
              expiration: { maxEntries: 24, maxAgeSeconds: 60 * 60 * 24 * 365 },
            },
          },
          {
            urlPattern: /^https:\/\/fonts\.(?:googleapis|gstatic)\.com\/.*/i,
            handler: 'CacheFirst',
            options: {
              cacheName: 'lectio-fonts',
              expiration: { maxEntries: 12, maxAgeSeconds: 60 * 60 * 24 * 365 },
            },
          },
        ],
      },
      devOptions: {
        enabled: true,
        suppressWarnings: true,
      },
    }),
  ],
  build: {
    target: 'es2022',
    minify: 'esbuild',
    cssMinify: true,
    cssCodeSplit: true,
    modulePreload: {
      polyfill: true,
      resolveDependencies(_filename, deps, context) {
        if (context.hostType !== 'html') return deps;
        return deps.filter(
          (dep) =>
            !/(?:^|\/)(?:vendor-katex|vendor-cmdk|vocabDict|posTagger|KaTeX_)[^/]*\.(?:js|css)$/i.test(
              dep,
            ),
        );
      },
    },
    rollupOptions: {
      output: {
        manualChunks(id) {
          const normalized = id.replace(/\\/g, '/');
          const pkgMatch = normalized.match(
            /\/node_modules\/(?:\.pnpm\/[^/]+\/node_modules\/)?(@[^/]+\/[^/]+|[^/]+)\//,
          );
          if (!pkgMatch) return undefined;
          const pkg = pkgMatch[1];
          if (pkg === 'katex') return 'vendor-katex';
          if (pkg === 'cmdk') return 'vendor-cmdk';
          if (pkg === 'lucide-react') return 'vendor-icons';
          if (pkg === 'react' || pkg === 'react-dom' || pkg === 'scheduler') {
            return 'vendor-react';
          }
          return undefined;
        },
      },
    },
  },
  server: {
    host: '127.0.0.1',
    port: 5173,
  },
});
