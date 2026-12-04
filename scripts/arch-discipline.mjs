#!/usr/bin/env node
/**
 * Lectio Enforceable Architecture Discipline Gate (TypeScript AST-powered)
 *
 * Uses the TypeScript compiler AST (`typescript` in devDependencies) for
 * bypass-proof static verification across shared/, src/, server/, and src/styles/:
 *  1. Zero circular dependencies across shared/, src/, server/
 *  2. Strict layer DAG boundaries (shared, src/lib, src/ui, src/api, src/features/editor, server/domains, src <-> server)
 *  3. IO & Config Single Source of Truth (process.env, localStorage/sessionStorage, fetch, confirm/alert/prompt)
 *  4. Shared Type SSOT across all shared/*.ts modules & zero unused runtime dependencies in package.json
 *  5. CSS & UI craft invariants (zero undefined CSS vars, zero raw vh units, zero narrow ToastFn drifts)
 *  6. Orphaned source file guard (0 unimported .ts/.tsx files outside explicit entrypoints)
 *  7. Server & client hygiene guard (0 raw .db.prepare() outside LRU statement caches, 0 stray console.*)
 *  8. Max file LOC ratchet (<= 800L for all .ts/.tsx files; bounded allowlist for irreducible registries)
 *  9. Zero-PII & open-source hygiene guard (0 personal emails, local user paths, private domains/IPs, or personal seeds)
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const CODE_EXTS = new Set(['.ts', '.tsx', '.js', '.mjs', '.cjs']);
const TS_EXTS = new Set(['.ts', '.tsx']);

const MAX_FILE_LOC = 800;
const FILE_LOC_ALLOWLIST = new Map([
  // Irreducible canonical shared domain type registry (1,208L)
  ['shared/types.ts', 1220],
]);

const ENTRYPOINT_ALLOWLIST = new Set([
  'src/main.tsx',
  'src/vite-env.d.ts',
  'server/standalone.ts',
  'server/index.ts',
]);

const DB_PREPARE_ALLOWLIST = new Set([
  'server/db/context.ts',
  'server/auth/authStore.ts',
]);

function isStrictNoRawPrepareScope(rel) {
  return (
    rel.startsWith('server/domains/') ||
    rel.startsWith('server/vault/') ||
    rel.startsWith('server/http/') ||
    (rel.startsWith('server/auth/') && rel !== 'server/auth/authStore.ts') ||
    rel === 'server/db/wikiLinks.ts'
  );
}

const SERVER_CONSOLE_ALLOWLIST = new Set([
  'server/standalone.ts',
  'server/logger.ts',
]);

const SERVER_FORBIDDEN_CONSOLE_METHODS = new Set(['log', 'warn', 'error', 'debug', 'info']);
const SRC_FORBIDDEN_CONSOLE_METHODS = new Set(['log', 'debug']);

const PRIVACY_SKIP_DIRS = new Set([
  '.git',
  'node_modules',
  'dist',
  'dev-dist',
  '.venv',
  '.wrangler',
  '__pycache__',
  'resources',
  'build',
  'dist-packages',
]);

const PRIVACY_SKIP_FILES = new Set([
  'package-lock.json',
  'bun.lock',
  'orca.yaml',
  '.worktreeinclude',
  'scripts/arch-discipline.mjs',
  'test/architecture.test.ts',
]);

const PRIVACY_BINARY_EXTS = new Set([
  '.png',
  '.jpg',
  '.jpeg',
  '.gif',
  '.webp',
  '.ico',
  '.woff',
  '.woff2',
  '.ttf',
  '.eot',
  '.zip',
  '.gz',
  '.tar',
  '.pdf',
  '.mp4',
  '.webm',
  '.safetensors',
  '.db',
  '.sqlite',
  '.bin',
  '.crt',
  '.key',
]);

const SAFE_EMAIL_DOMAINS = new Set([
  'example.com',
  'example.org',
  'example.net',
  'lectio.wiki',
  'lectio.test',
  'users.noreply.github.com',
]);

const BLOCKED_PERSONAL_EMAIL_DOMAINS = new Set([
  'gmail.com',
  'protonmail.com',
  'proton.me',
  'qq.com',
  '163.com',
  'icloud.com',
  'outlook.com',
  'hotmail.com',
]);

const EMAIL_RE = /\b([A-Za-z0-9._%+-]+)@([A-Za-z0-9.-]+\.[A-Za-z]{2,})\b/g;
const ACCOUNT_ID_ASSIGN_RE = /\baccount_id\b\s*[:=]\s*["']([0-9a-f]{32})["']/gi;
const PRIVACY_FORBIDDEN_PATTERNS = [
  { label: 'private host path', re: /\/home\/ctyun\b|\/Users\/f\//i },
  { label: 'private tailnet hostname', re: /\btail3aaf3f\.ts\.net\b|\b0caahegd\b/i },
  { label: 'private legacy domain', re: /\bveritas\.wiki\b/i },
  { label: 'private infrastructure IP', re: /\b(?:100\.82\.99\.89|100\.100\.31\.120|100\.96\.37\.28|43\.155\.162\.152|14\.103\.101\.136)\b/ },
  { label: 'private tunnel id', re: /\bd933b990-30b7-40b0-a6cd-1748356357f2\b/i },
  { label: 'private personal seed corpus', re: /精神动力学工具箱|人格透视镜/ },
];

function isSafeEmailDomain(domain) {
  return (
    SAFE_EMAIL_DOMAINS.has(domain) ||
    domain.endsWith('.example.com') ||
    domain.endsWith('.example.org') ||
    domain.endsWith('.example.net') ||
    domain.endsWith('.lectio.wiki') ||
    domain.endsWith('.test') ||
    domain.endsWith('.invalid')
  );
}

function isBlockedPersonalEmailDomain(domain) {
  return (
    BLOCKED_PERSONAL_EMAIL_DOMAINS.has(domain) ||
    /\.edu(?:\.[a-z]{2})?$/i.test(domain)
  );
}

function walkPrivacyFiles(rootDir, dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (PRIVACY_SKIP_DIRS.has(entry.name) || entry.name.startsWith('dist-')) continue;
    const full = path.join(dir, entry.name);
    if (entry.isSymbolicLink()) continue;
    if (entry.isDirectory()) {
      walkPrivacyFiles(rootDir, full, out);
    } else {
      const rel = toRel(rootDir, full);
      if (PRIVACY_SKIP_FILES.has(rel)) continue;
      if (PRIVACY_BINARY_EXTS.has(path.extname(entry.name).toLowerCase())) continue;
      out.push(full);
    }
  }
  return out;
}

function countLines(text) {
  if (text.length === 0) return 0;
  return text.split('\n').length - (text.endsWith('\n') ? 1 : 0);
}

function walkFiles(dir, exts, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (
      entry.name.startsWith('.') ||
      entry.name === 'node_modules' ||
      entry.name === 'dist' ||
      entry.name === 'dev-dist'
    ) {
      continue;
    }
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walkFiles(full, exts, out);
    } else if (exts.has(path.extname(entry.name))) {
      out.push(full);
    }
  }
  return out;
}

function toRel(rootDir, absPath) {
  return path.relative(rootDir, absPath).split(path.sep).join('/');
}

function scriptKindFor(filePath) {
  const ext = path.extname(filePath);
  if (ext === '.tsx') return ts.ScriptKind.TSX;
  if (ext === '.ts') return ts.ScriptKind.TS;
  return ts.ScriptKind.JS;
}

function parseSourceFile(filePath, code) {
  return ts.createSourceFile(filePath, code, ts.ScriptTarget.Latest, true, scriptKindFor(filePath));
}

function resolveRelativeImport(rootDir, fromFile, spec) {
  const base = path.resolve(path.dirname(fromFile), spec);
  const candidates = [
    base,
    `${base}.ts`,
    `${base}.tsx`,
    `${base}.js`,
    `${base}.mjs`,
    path.join(base, 'index.ts'),
    path.join(base, 'index.tsx'),
  ];
  for (const c of candidates) {
    if (fs.existsSync(c) && fs.statSync(c).isFile()) {
      return toRel(rootDir, c);
    }
  }
  return null;
}

function findCycles(graph) {
  const state = new Map();
  const stack = [];
  const cycles = [];
  const seenKeys = new Set();

  function dfs(node) {
    state.set(node, 1);
    stack.push(node);
    for (const next of graph.get(node) ?? []) {
      const st = state.get(next) ?? 0;
      if (st === 1) {
        const idx = stack.indexOf(next);
        const rawCycle = stack.slice(idx);
        const minNode = [...rawCycle].sort()[0];
        const minIdx = rawCycle.indexOf(minNode);
        const canonical = [...rawCycle.slice(minIdx), ...rawCycle.slice(0, minIdx), minNode];
        const key = canonical.join(' -> ');
        if (!seenKeys.has(key)) {
          seenKeys.add(key);
          cycles.push(key);
        }
      } else if (st === 0) {
        dfs(next);
      }
    }
    stack.pop();
    state.set(node, 2);
  }

  for (const node of [...graph.keys()].sort()) {
    if ((state.get(node) ?? 0) === 0) dfs(node);
  }
  return cycles;
}

function hasExportModifier(node) {
  return Boolean(node.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword));
}

function extractRelativeSpecs(sf) {
  const specs = [];
  function visit(node) {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      specs.push(node.moduleSpecifier.text);
    } else if (
      ts.isExportDeclaration(node) &&
      node.moduleSpecifier &&
      ts.isStringLiteral(node.moduleSpecifier)
    ) {
      specs.push(node.moduleSpecifier.text);
    } else if (
      ts.isCallExpression(node) &&
      node.expression.kind === ts.SyntaxKind.ImportKeyword &&
      node.arguments.length >= 1 &&
      ts.isStringLiteral(node.arguments[0])
    ) {
      specs.push(node.arguments[0].text);
    } else if (
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === 'require' &&
      node.arguments.length >= 1 &&
      ts.isStringLiteral(node.arguments[0])
    ) {
      specs.push(node.arguments[0].text);
    }
    ts.forEachChild(node, visit);
  }
  visit(sf);
  return specs;
}

function inspectAst(sf, rel) {
  const imports = [];
  const exportedTypes = [];
  const definedCssVars = [];
  const ioViolations = [];
  const craftViolations = [];
  const hygieneViolations = [];

  const isServer = rel.startsWith('server/');
  const isSrc = rel.startsWith('src/');

  function visit(node) {
    // 1. Static & dynamic imports / re-exports
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      imports.push(node.moduleSpecifier.text);
    } else if (
      ts.isExportDeclaration(node) &&
      node.moduleSpecifier &&
      ts.isStringLiteral(node.moduleSpecifier)
    ) {
      imports.push(node.moduleSpecifier.text);
    } else if (
      ts.isCallExpression(node) &&
      node.expression.kind === ts.SyntaxKind.ImportKeyword &&
      node.arguments.length >= 1 &&
      ts.isStringLiteral(node.arguments[0])
    ) {
      imports.push(node.arguments[0].text);
    }

    // 2. Exported interface / type declarations (supporting generics)
    if (
      (ts.isInterfaceDeclaration(node) || ts.isTypeAliasDeclaration(node)) &&
      hasExportModifier(node)
    ) {
      exportedTypes.push(node.name.text);
    }

    // 3. Server process.env SSOT & Server Hygiene Guard
    if (isServer) {
      if (
        rel !== 'server/config.ts' &&
        ts.isPropertyAccessExpression(node) &&
        ts.isIdentifier(node.expression) &&
        node.expression.text === 'process' &&
        node.name.text === 'env'
      ) {
        ioViolations.push(`process.env outside server/config.ts: ${rel}`);
      }

      if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
        const expr = node.expression;

        // Zero raw .db.prepare(...) outside LRU statement caches (and zero db.prepare(...) in domains/auth/wikiLinks/vault/http)
        if (!DB_PREPARE_ALLOWLIST.has(rel) && expr.name.text === 'prepare') {
          const receiver = expr.expression;
          const isMemberDbPrepare =
            ts.isPropertyAccessExpression(receiver) && receiver.name.text === 'db';
          const isBareDbPrepare =
            isStrictNoRawPrepareScope(rel) && ts.isIdentifier(receiver) && receiver.text === 'db';
          if (isMemberDbPrepare || isBareDbPrepare) {
            hygieneViolations.push(
              `raw .db.prepare() outside LRU statement cache (use ctx.stmt/getCachedStatement): ${rel}`,
            );
          }
        }

        // Zero raw console.* outside server/standalone.ts startup banner & server/logger.ts
        if (
          !SERVER_CONSOLE_ALLOWLIST.has(rel) &&
          ts.isIdentifier(expr.expression) &&
          expr.expression.text === 'console' &&
          SERVER_FORBIDDEN_CONSOLE_METHODS.has(expr.name.text)
        ) {
          hygieneViolations.push(
            `raw console.${expr.name.text}() in server/ (use server/logger.ts): ${rel}`,
          );
        }
      }
    }

    // 4. Frontend IO, Storage, Native Dialog SSOT & Client Console Hygiene
    if (isSrc) {
      // Raw fetch() outside src/api/http.ts
      if (rel !== 'src/api/http.ts' && ts.isCallExpression(node)) {
        const expr = node.expression;
        const isDirectFetch = ts.isIdentifier(expr) && expr.text === 'fetch';
        const isGlobalFetch =
          ts.isPropertyAccessExpression(expr) &&
          ts.isIdentifier(expr.expression) &&
          (expr.expression.text === 'window' || expr.expression.text === 'globalThis') &&
          expr.name.text === 'fetch';
        if (isDirectFetch || isGlobalFetch) {
          ioViolations.push(`raw fetch() outside src/api/http.ts: ${rel}`);
        }
      }

      // Direct localStorage / sessionStorage outside src/lib/storage.ts
      if (rel !== 'src/lib/storage.ts') {
        const isStorageIdent =
          ts.isIdentifier(node) &&
          (node.text === 'localStorage' || node.text === 'sessionStorage') &&
          !(ts.isPropertyAssignment(node.parent) && node.parent.name === node) &&
          !(ts.isPropertySignature(node.parent) && node.parent.name === node);
        if (isStorageIdent) {
          ioViolations.push(`direct Web Storage access outside src/lib/storage.ts: ${rel}`);
        }
      }

      // Native confirm/alert/prompt dialogs (bare or window./globalThis.) & stray console.log/debug
      if (ts.isCallExpression(node)) {
        const expr = node.expression;
        const isBareDialog =
          ts.isIdentifier(expr) &&
          (expr.text === 'confirm' || expr.text === 'alert' || expr.text === 'prompt');
        const isWindowDialog =
          ts.isPropertyAccessExpression(expr) &&
          ts.isIdentifier(expr.expression) &&
          (expr.expression.text === 'window' || expr.expression.text === 'globalThis') &&
          (expr.name.text === 'confirm' || expr.name.text === 'alert' || expr.name.text === 'prompt');
        if (isBareDialog || isWindowDialog) {
          ioViolations.push(`native browser dialog forbidden in src/: ${rel}`);
        }

        if (
          ts.isPropertyAccessExpression(expr) &&
          ts.isIdentifier(expr.expression) &&
          expr.expression.text === 'console' &&
          SRC_FORBIDDEN_CONSOLE_METHODS.has(expr.name.text)
        ) {
          hygieneViolations.push(`stray console.${expr.name.text}() forbidden in src/: ${rel}`);
        }
      }

      // Narrow toast prop signature check (toast?: (msg: string, isError?: boolean) => void)
      if (
        rel !== 'src/ui/Toast.tsx' &&
        ts.isPropertySignature(node) &&
        ts.isIdentifier(node.name) &&
        node.name.text === 'toast' &&
        node.type &&
        ts.isFunctionTypeNode(node.type) &&
        node.type.parameters.length === 2
      ) {
        const p2 = node.type.parameters[1];
        if (
          ts.isIdentifier(p2.name) &&
          p2.name.text === 'isError' &&
          p2.type?.kind === ts.SyntaxKind.BooleanKeyword
        ) {
          craftViolations.push(`narrow toast prop signature (use ToastFn): ${rel}`);
        }
      }

      // CSS custom property definitions in TSX/TS: ONLY property assignments ({ '--foo': ... }) or setProperty('--foo', ...)
      if (ts.isPropertyAssignment(node) && ts.isStringLiteral(node.name) && node.name.text.startsWith('--')) {
        definedCssVars.push(node.name.text);
      } else if (
        ts.isCallExpression(node) &&
        ts.isPropertyAccessExpression(node.expression) &&
        node.expression.name.text === 'setProperty' &&
        node.arguments.length >= 2 &&
        ts.isStringLiteral(node.arguments[0]) &&
        node.arguments[0].text.startsWith('--')
      ) {
        definedCssVars.push(node.arguments[0].text);
      }
    }

    ts.forEachChild(node, visit);
  }

  visit(sf);

  return {
    imports,
    exportedTypes,
    definedCssVars,
    ioViolations: [...new Set(ioViolations)],
    craftViolations: [...new Set(craftViolations)],
    hygieneViolations: [...new Set(hygieneViolations)],
  };
}

export function runArchitectureAudit(rootDir = process.cwd()) {
  const violations = {
    cycles: [],
    layerBoundaries: [],
    ioAndConfigSsot: [],
    typeAndDepHygiene: [],
    cssAndUiCraft: [],
    orphanedFiles: [],
    serverHygiene: [],
    fileSizeRatchet: [],
    privacyNoPii: [],
  };

  const sharedFiles = walkFiles(path.join(rootDir, 'shared'), CODE_EXTS);
  const srcFiles = walkFiles(path.join(rootDir, 'src'), CODE_EXTS);
  const serverFiles = walkFiles(path.join(rootDir, 'server'), CODE_EXTS);
  const allCodeFiles = [...sharedFiles, ...srcFiles, ...serverFiles];

  const fileContents = new Map();
  const astResults = new Map();
  for (const f of allCodeFiles) {
    const rel = toRel(rootDir, f);
    const code = fs.readFileSync(f, 'utf8');
    fileContents.set(rel, code);
    astResults.set(rel, inspectAst(parseSourceFile(f, code), rel));
  }

  // 1 & 2. Dependency Graph, Cycles, Strict Layer DAG & Hygiene
  const graph = new Map();
  const inboundTargets = new Set();
  for (const f of allCodeFiles) {
    const rel = toRel(rootDir, f);
    const { imports, ioViolations, craftViolations, hygieneViolations } = astResults.get(rel);
    violations.ioAndConfigSsot.push(...ioViolations);
    violations.cssAndUiCraft.push(...craftViolations);
    violations.serverHygiene.push(...hygieneViolations);

    const targets = [];
    for (const spec of imports) {
      if (rel.startsWith('shared/') && !spec.startsWith('.')) {
        violations.layerBoundaries.push(`shared/ external import forbidden: ${rel} -> ${spec}`);
        continue;
      }
      if (!spec.startsWith('.')) continue;

      const target = resolveRelativeImport(rootDir, f, spec);
      if (!target) continue;
      targets.push(target);
      inboundTargets.add(target);

      if (rel.startsWith('shared/') && !target.startsWith('shared/')) {
        violations.layerBoundaries.push(`shared/ must stay self-contained: ${rel} -> ${target}`);
      }
      if (rel.startsWith('src/') && target.startsWith('server/')) {
        violations.layerBoundaries.push(`src/ cannot import server/: ${rel} -> ${target}`);
      }
      if (rel.startsWith('server/') && target.startsWith('src/')) {
        violations.layerBoundaries.push(`server/ cannot import src/: ${rel} -> ${target}`);
      }
      if (
        rel.startsWith('src/lib/') &&
        (target.startsWith('src/app/') ||
          target.startsWith('src/features/') ||
          target.startsWith('src/ui/'))
      ) {
        violations.layerBoundaries.push(`src/lib/ cannot import upward: ${rel} -> ${target}`);
      }
      if (
        rel.startsWith('src/ui/') &&
        (target.startsWith('src/app/') ||
          target.startsWith('src/features/') ||
          target.startsWith('src/api/'))
      ) {
        violations.layerBoundaries.push(`src/ui/ cannot import upward: ${rel} -> ${target}`);
      }
      if (
        rel.startsWith('src/api/') &&
        (target.startsWith('src/app/') ||
          target.startsWith('src/features/') ||
          target.startsWith('src/ui/'))
      ) {
        violations.layerBoundaries.push(`src/api/ cannot import upward: ${rel} -> ${target}`);
      }
      if (rel.startsWith('server/domains/') && target.startsWith('server/http/')) {
        violations.layerBoundaries.push(`server/domains/ cannot import server/http/: ${rel} -> ${target}`);
      }
      if (rel.startsWith('src/features/editor/') && target.startsWith('src/features/reading/')) {
        violations.layerBoundaries.push(
          `src/features/editor/ cannot import src/features/reading/: ${rel} -> ${target}`,
        );
      }
    }

    graph.set(rel, targets);
  }

  violations.cycles.push(...findCycles(graph));

  // 4. Shared Type SSOT across ALL shared/*.ts modules & Unused Runtime Dependencies
  const sharedExportedTypes = new Map();
  for (const f of sharedFiles) {
    const rel = toRel(rootDir, f);
    for (const typeName of astResults.get(rel).exportedTypes) {
      sharedExportedTypes.set(typeName, rel);
    }
  }
  for (const f of [...srcFiles, ...serverFiles]) {
    const rel = toRel(rootDir, f);
    for (const typeName of astResults.get(rel).exportedTypes) {
      const canonicalFile = sharedExportedTypes.get(typeName);
      if (canonicalFile) {
        violations.typeAndDepHygiene.push(
          `duplicate exported type "${typeName}" already defined in ${canonicalFile}: ${rel}`,
        );
      }
    }
  }

  const pkgPath = path.join(rootDir, 'package.json');
  if (fs.existsSync(pkgPath)) {
    const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
    const runtimeDeps = Object.keys(pkg.dependencies ?? {}).filter(
      (name) => !name.startsWith('@types/') && !name.startsWith('vite-plugin-'),
    );
    const searchFiles = [
      ...allCodeFiles,
      ...walkFiles(path.join(rootDir, 'scripts'), CODE_EXTS),
      path.join(rootDir, 'vite.config.ts'),
      path.join(rootDir, 'index.html'),
    ].filter((p) => fs.existsSync(p));
    const corpus = searchFiles.map((p) => fs.readFileSync(p, 'utf8')).join('\n');
    for (const dep of runtimeDeps) {
      const escaped = dep.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const importRe = new RegExp(`['"]${escaped}(?:\\/[^'"]*)?['"]`);
      if (!importRe.test(corpus)) {
        violations.typeAndDepHygiene.push(`unused runtime dependency in package.json: ${dep}`);
      }
    }
  }

  // 5. CSS Custom Properties & Raw vh Unit Check
  const stylesDir = path.join(rootDir, 'src/styles');
  const cssFiles = walkFiles(stylesDir, new Set(['.css']));
  const definedVars = new Set();

  for (const f of cssFiles) {
    const text = fs.readFileSync(f, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    for (const m of text.matchAll(/(--[a-zA-Z0-9_-]+)\s*:/g)) {
      definedVars.add(m[1]);
    }
    const rawVhMatches = text.match(/\b\d+(?:\.\d+)?vh\b/g) ?? [];
    if (rawVhMatches.length > 0) {
      violations.cssAndUiCraft.push(
        `raw vh unit (use dvh) in ${toRel(rootDir, f)}: ${rawVhMatches.join(', ')}`,
      );
    }
  }

  for (const f of srcFiles) {
    const rel = toRel(rootDir, f);
    for (const v of astResults.get(rel).definedCssVars) {
      definedVars.add(v);
    }
  }

  const varUseRe = /var\(\s*(--[a-zA-Z0-9_-]+)\s*\)/g;
  for (const f of cssFiles) {
    const rel = toRel(rootDir, f);
    const text = fs.readFileSync(f, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    const seen = new Set();
    for (const m of text.matchAll(varUseRe)) {
      const name = m[1];
      if (!definedVars.has(name) && !seen.has(name)) {
        seen.add(name);
        violations.cssAndUiCraft.push(`undefined CSS variable ${name} in ${rel}`);
      }
    }
  }
  for (const f of srcFiles) {
    const rel = toRel(rootDir, f);
    const text = fileContents.get(rel);
    const seen = new Set();
    for (const m of text.matchAll(varUseRe)) {
      const name = m[1];
      if (!definedVars.has(name) && !seen.has(name)) {
        seen.add(name);
        violations.cssAndUiCraft.push(`undefined CSS variable ${name} in ${rel}`);
      }
    }
  }

  // 6. Orphaned Source File Guard (zero inbound imports across repo)
  const externalImporters = [
    ...walkFiles(path.join(rootDir, 'test'), CODE_EXTS),
    ...walkFiles(path.join(rootDir, 'scripts'), CODE_EXTS),
    ...walkFiles(path.join(rootDir, 'bin'), CODE_EXTS),
    path.join(rootDir, 'vite.config.ts'),
  ].filter((p) => fs.existsSync(p));

  for (const extFile of externalImporters) {
    const code = fs.readFileSync(extFile, 'utf8');
    const specs = extractRelativeSpecs(parseSourceFile(extFile, code));
    for (const spec of specs) {
      if (!spec.startsWith('.')) continue;
      const target = resolveRelativeImport(rootDir, extFile, spec);
      if (target) inboundTargets.add(target);
    }
  }

  const indexHtmlPath = path.join(rootDir, 'index.html');
  if (fs.existsSync(indexHtmlPath)) {
    const html = fs.readFileSync(indexHtmlPath, 'utf8');
    for (const m of html.matchAll(/(?:src|href)=["']\/?([^"']+\.(?:tsx?|jsx?|mjs))["']/g)) {
      const candidate = m[1].replace(/^\//, '');
      const abs = path.join(rootDir, candidate);
      if (fs.existsSync(abs) && fs.statSync(abs).isFile()) {
        inboundTargets.add(toRel(rootDir, abs));
      }
    }
  }

  for (const f of allCodeFiles) {
    if (!TS_EXTS.has(path.extname(f))) continue;
    const rel = toRel(rootDir, f);
    if (!ENTRYPOINT_ALLOWLIST.has(rel) && !inboundTargets.has(rel)) {
      violations.orphanedFiles.push(`orphaned source file (0 inbound imports): ${rel}`);
    }
  }

  // 7. Max File LOC Ratchet (<= 1,000L; explicit bounded allowlist for irreducible registries)
  let maxFileLoc = 0;
  let maxNonAllowlistedFileLoc = 0;
  for (const f of allCodeFiles) {
    if (!TS_EXTS.has(path.extname(f))) continue;
    const rel = toRel(rootDir, f);
    const lines = countLines(fileContents.get(rel));
    if (lines > maxFileLoc) maxFileLoc = lines;
    const allowlistedMax = FILE_LOC_ALLOWLIST.get(rel);
    if (allowlistedMax === undefined && lines > maxNonAllowlistedFileLoc) {
      maxNonAllowlistedFileLoc = lines;
    }
    const ceiling = allowlistedMax ?? MAX_FILE_LOC;
    if (lines > ceiling) {
      violations.fileSizeRatchet.push(
        `${rel}: ${lines} lines exceeds file LOC ratchet (${ceiling}L max)`,
      );
    }
  }

  // 8. Zero-PII & Open-Source Hygiene Guard
  const privacyFiles = walkPrivacyFiles(rootDir, rootDir);
  for (const absPath of privacyFiles) {
    const rel = toRel(rootDir, absPath);
    if (rel.startsWith('packaging/mygo/seed/')) {
      violations.privacyNoPii.push(`personal desktop seed directory must not be committed: ${rel}`);
      continue;
    }
    const text = fs.readFileSync(absPath, 'utf8');
    for (const match of text.matchAll(EMAIL_RE)) {
      const fullEmail = match[0].toLowerCase();
      const domain = match[2].toLowerCase();
      if (isSafeEmailDomain(domain)) continue;
      if (isBlockedPersonalEmailDomain(domain)) {
        violations.privacyNoPii.push(
          `${rel} contains blocked personal email domain "${fullEmail}" (use example.com or lectio.wiki)`,
        );
      }
    }
    for (const match of text.matchAll(ACCOUNT_ID_ASSIGN_RE)) {
      violations.privacyNoPii.push(
        `${rel} contains hardcoded 32-hex Cloudflare account_id (${match[1].slice(0, 6)}...)`,
      );
    }
    for (const rule of PRIVACY_FORBIDDEN_PATTERNS) {
      if (rule.re.test(text)) {
        violations.privacyNoPii.push(`${rel} contains forbidden ${rule.label}`);
      }
    }
  }

  const totalViolations = Object.values(violations).reduce((sum, list) => sum + list.length, 0);
  return {
    ok: totalViolations === 0,
    summary: {
      scannedFiles: allCodeFiles.length,
      privacyScannedFiles: privacyFiles.length,
      cssFiles: cssFiles.length,
      definedCssVars: definedVars.size,
      maxFileLoc,
      maxNonAllowlistedFileLoc,
      totalViolations,
    },
    violations,
  };
}

const isDirectCli =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isDirectCli) {
  const result = runArchitectureAudit(process.cwd());
  console.log('Lectio Enforceable Architecture Audit (TypeScript AST)');
  console.log(`  Scanned TS/JS files      : ${result.summary.scannedFiles}`);
  console.log(`  CSS files checked        : ${result.summary.cssFiles} (${result.summary.definedCssVars} tokens/vars)`);
  console.log(
    `  Max file LOC             : ${result.summary.maxNonAllowlistedFileLoc}L / ${MAX_FILE_LOC}L (overall max ${result.summary.maxFileLoc}L)`,
  );
  console.log(`  Circular dependencies    : ${result.violations.cycles.length}`);
  console.log(`  Layer boundary errors    : ${result.violations.layerBoundaries.length}`);
  console.log(`  IO / Config SSOT errors  : ${result.violations.ioAndConfigSsot.length}`);
  console.log(`  Type / Dep hygiene errors: ${result.violations.typeAndDepHygiene.length}`);
  console.log(`  CSS / UI craft errors    : ${result.violations.cssAndUiCraft.length}`);
  console.log(`  Orphaned source files    : ${result.violations.orphanedFiles.length}`);
  console.log(`  Server/Client hygiene    : ${result.violations.serverHygiene.length}`);
  console.log(`  File LOC ratchet errors  : ${result.violations.fileSizeRatchet.length}`);
  console.log(
    `  Zero-PII hygiene errors  : ${result.violations.privacyNoPii.length} (${result.summary.privacyScannedFiles} files scanned)`,
  );

  if (!result.ok) {
    console.error('\nFAIL: Architecture discipline violations found:');
    for (const [group, list] of Object.entries(result.violations)) {
      for (const item of list) {
        console.error(`  [${group}] ${item}`);
      }
    }
    process.exit(1);
  }
  console.log('\nPASS: All architecture discipline checks passed.');
}
