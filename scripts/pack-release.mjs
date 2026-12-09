#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_ROOT = path.resolve(HERE, '..');

const INCLUDE_DIRS = ['server', 'shared', 'dist', 'bin', 'deploy'];
const INCLUDE_FILES = ['package.json', 'package-lock.json', 'LICENSE', 'README.md'];

const EXCLUDED_DIR_NAMES = new Set([
  '.git',
  '.alma-snapshots',
  'node_modules',
  'dev-dist',
  '.venv',
  '__pycache__',
  'test',
  'src',
  'docs',
  'packaging',
  'dist-packages',
]);

const EXCLUDED_FILE_RE =
  /(?:^|\/)(?:\.env(?:\..+)?|test-[^/]+\.sh|[^/]+\.(?:db|sqlite|sqlite-wal|sqlite-shm|crt|key|log|pyc|pyo|test\.ts|test\.mjs))$/i;

function assertSafeVersion(raw) {
  const v = String(raw ?? '').trim();
  if (!v || !/^[A-Za-z0-9._-]+$/.test(v) || v === '.' || v === '..' || v.includes('..')) {
    throw new Error(`Invalid release version: "${raw}"`);
  }
  return v;
}

function copyFilteredTree(srcDir, dstDir, relBase) {
  if (!fs.existsSync(srcDir)) return 0;
  const st = fs.lstatSync(srcDir);
  if (st.isSymbolicLink() || !st.isDirectory()) return 0;
  fs.mkdirSync(dstDir, { recursive: true });
  let copied = 0;
  const entries = fs
    .readdirSync(srcDir, { withFileTypes: true })
    .sort((a, b) => a.name.localeCompare(b.name, 'en'));

  for (const entry of entries) {
    if (entry.isSymbolicLink()) continue;
    if (entry.name.startsWith('.') && entry.name !== '.lectio-version') continue;
    const rel = relBase ? `${relBase}/${entry.name}` : entry.name;
    const srcPath = path.join(srcDir, entry.name);
    const dstPath = path.join(dstDir, entry.name);
    if (entry.isDirectory()) {
      if (EXCLUDED_DIR_NAMES.has(entry.name)) continue;
      copied += copyFilteredTree(srcPath, dstPath, rel);
    } else if (entry.isFile()) {
      if (EXCLUDED_FILE_RE.test(rel)) continue;
      fs.copyFileSync(srcPath, dstPath);
      const mode = fs.statSync(srcPath).mode & 0o777;
      fs.chmodSync(dstPath, mode & 0o111 ? 0o755 : 0o644);
      copied += 1;
    }
  }
  return copied;
}

function buildDeterministicTarGz(stageParent, rootDirName) {
  const tarArgs = [
    '--sort=name',
    '--mtime=@0',
    '--owner=0',
    '--group=0',
    '--numeric-owner',
    '-cf',
    '-',
    '-C',
    stageParent,
    rootDirName,
  ];
  const proc = spawnSync('tar', tarArgs, { maxBuffer: 256 * 1024 * 1024 });
  if (proc.status !== 0) {
    throw new Error(`tar failed: ${proc.stderr?.toString('utf8') || proc.error?.message || 'unknown error'}`);
  }
  const gz = zlib.gzipSync(proc.stdout, { level: 9 });
  if (gz.length >= 10) {
    gz[4] = 0;
    gz[5] = 0;
    gz[6] = 0;
    gz[7] = 0;
    gz[9] = 3;
  }
  return gz;
}

function updateSha256SumsFile(sumsPath, assetName, sha256) {
  const entries = new Map();
  if (fs.existsSync(sumsPath)) {
    for (const line of fs.readFileSync(sumsPath, 'utf8').split(/\r?\n/)) {
      const m = /^([0-9a-fA-F]{64})\s+\*?(.+)$/.exec(line.trim());
      if (m) entries.set(m[2].trim(), m[1].toLowerCase());
    }
  }
  entries.set(assetName, sha256);
  const sorted = [...entries.entries()]
    .sort(([a], [b]) => a.localeCompare(b, 'en'))
    .map(([name, digest]) => `${digest}  ${name}`);
  fs.writeFileSync(sumsPath, `${sorted.join('\n')}\n`, 'utf8');
}

export function packServerRelease(options = {}) {
  const rootDir = path.resolve(options.rootDir ?? DEFAULT_ROOT);
  const pkgPath = path.join(rootDir, 'package.json');
  const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
  const version = assertSafeVersion(options.version ?? pkg.version ?? '0.0.0');
  const outDir = path.resolve(options.outDir ?? path.join(rootDir, 'dist-release'));
  const skipBuild = Boolean(options.skipBuild);
  const allowMissingDist = Boolean(options.allowMissingDist);

  if (!skipBuild) {
    const build = spawnSync('npm', ['run', 'build'], { cwd: rootDir, stdio: 'inherit' });
    if (build.status !== 0) {
      throw new Error(`npm run build failed with exit code ${build.status ?? 1}`);
    }
  }

  if (!allowMissingDist && !fs.existsSync(path.join(rootDir, 'dist', 'index.html'))) {
    throw new Error('dist/index.html missing; run build first or omit --skip-build');
  }

  fs.mkdirSync(outDir, { recursive: true });
  const bundleRootName = `lectio-server-${version}`;
  const assetName = `${bundleRootName}.tar.gz`;
  const tmpStage = fs.mkdtempSync(path.join(os.tmpdir(), 'lectio-pack-'));

  try {
    const stageRoot = path.join(tmpStage, bundleRootName);
    fs.mkdirSync(stageRoot, { recursive: true });

    let fileCount = 0;
    for (const dirName of INCLUDE_DIRS) {
      fileCount += copyFilteredTree(path.join(rootDir, dirName), path.join(stageRoot, dirName), dirName);
    }
    for (const fileName of INCLUDE_FILES) {
      const src = path.join(rootDir, fileName);
      if (fs.existsSync(src) && !fs.lstatSync(src).isSymbolicLink() && fs.statSync(src).isFile()) {
        fs.copyFileSync(src, path.join(stageRoot, fileName));
        fs.chmodSync(path.join(stageRoot, fileName), 0o644);
        fileCount += 1;
      }
    }

    fs.writeFileSync(path.join(stageRoot, '.lectio-version'), `${version}\n`, { mode: 0o644 });
    fs.writeFileSync(path.join(stageRoot, 'VERSION'), `${version}\n`, { mode: 0o644 });
    fileCount += 2;

    const tarGzBuf = buildDeterministicTarGz(tmpStage, bundleRootName);
    const sha256 = crypto.createHash('sha256').update(tarGzBuf).digest('hex');

    const tarballPath = path.join(outDir, assetName);
    const sha256Path = `${tarballPath}.sha256`;
    const sumsPath = path.join(outDir, 'SHA256SUMS.txt');

    fs.writeFileSync(tarballPath, tarGzBuf, { mode: 0o644 });
    fs.writeFileSync(sha256Path, `${sha256}  ${assetName}\n`, { mode: 0o644 });
    updateSha256SumsFile(sumsPath, assetName, sha256);

    return {
      version,
      assetName,
      tarballPath,
      sha256Path,
      sumsPath,
      sha256,
      bytes: tarGzBuf.length,
      fileCount,
    };
  } finally {
    fs.rmSync(tmpStage, { recursive: true, force: true });
  }
}

function parseCliArgs(argv) {
  const opts = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--version') {
      opts.version = argv[++i];
    } else if (arg === '--out-dir') {
      opts.outDir = argv[++i];
    } else if (arg === '--root') {
      opts.rootDir = argv[++i];
    } else if (arg === '--skip-build') {
      opts.skipBuild = true;
    } else if (arg === '--allow-missing-dist') {
      opts.allowMissingDist = true;
    } else if (arg === '-h' || arg === '--help') {
      console.log(
        'Usage: node scripts/pack-release.mjs [--version <ver>] [--out-dir <dir>] [--root <dir>] [--skip-build] [--allow-missing-dist]',
      );
      process.exit(0);
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  return opts;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const result = packServerRelease(parseCliArgs(process.argv.slice(2)));
  console.log(JSON.stringify(result, null, 2));
}
