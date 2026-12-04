#!/usr/bin/env node
/**
 * Lectio 数据快照：SQLite 用 VACUUM INTO 取一致性副本，镜像与资产原样复制，
 * 最后校验备份库并原子写入 manifest.json。运行期间服务不需要停机。
 *
 * 打包约束：packaging/mygo/build.sh 仅单独复制本文件到桌面安装包内，
 * 必须保持 100% 自包含（仅导入 node:* 内置模块，禁止任何相对导入）。
 *
 * 用法：
 *   node scripts/backup-data.mjs [--data-dir DIR] [--backup-dir DIR] [--keep-days N] [--prune]
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { parseArgs } from 'node:util';

/**
 * @typedef {Object} CliOptions
 * @property {string} [dataDir]
 * @property {string} [backupDir]
 * @property {string} [keepDays]
 * @property {boolean} prune
 */

/**
 * @typedef {Object} BackupFileEntry
 * @property {string} path
 * @property {number} bytes
 * @property {string} sha256
 */

/**
 * @typedef {Object} BackupManifest
 * @property {string} created_at
 * @property {string} source
 * @property {string} snapshot
 * @property {number} schema_version
 * @property {string} integrity_check
 * @property {Record<string, number>} table_counts
 * @property {BackupFileEntry[]} files
 */

/**
 * @param {string[]} argv
 * @returns {CliOptions}
 */
function parseCliArgs(argv) {
  const { values } = parseArgs({
    args: argv,
    strict: false,
    options: {
      'data-dir': { type: 'string' },
      'backup-dir': { type: 'string' },
      'keep-days': { type: 'string' },
      prune: { type: 'boolean', default: false },
    },
  });

  for (const key of /** @type {const} */ (['data-dir', 'backup-dir', 'keep-days'])) {
    const val = values[key];
    if (typeof val === 'boolean' || (typeof val === 'string' && val.startsWith('--'))) {
      throw new Error(`参数 --${key} 缺少值`);
    }
  }

  return {
    dataDir: typeof values['data-dir'] === 'string' ? values['data-dir'] : undefined,
    backupDir: typeof values['backup-dir'] === 'string' ? values['backup-dir'] : undefined,
    keepDays: typeof values['keep-days'] === 'string' ? values['keep-days'] : undefined,
    prune: Boolean(values.prune),
  };
}

/** @param {Date} [date] */
function timestamp(date = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  const ymd = [date.getFullYear(), pad(date.getMonth() + 1), pad(date.getDate())].join('-');
  const hms = [pad(date.getHours()), pad(date.getMinutes()), pad(date.getSeconds())].join('');
  return `${ymd}_${hms}`;
}

/** @param {string} file */
function sha256(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

/**
 * @param {string} root
 * @param {string} [relative]
 * @returns {string[]}
 */
function walkFiles(root, relative = '') {
  if (!fs.existsSync(root)) return [];
  const entries = fs.readdirSync(path.join(root, relative), { withFileTypes: true });
  /** @type {string[]} */
  const files = [];
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    const rel = path.join(relative, entry.name);
    if (entry.isDirectory()) files.push(...walkFiles(root, rel));
    else if (entry.isFile()) files.push(rel);
  }
  return files;
}

/**
 * @param {string} source
 * @param {string} target
 */
function copyIfPresent(source, target) {
  if (!fs.existsSync(source)) return;
  fs.cpSync(source, target, { recursive: true, preserveTimestamps: true });
}

/** @param {string} value */
function sqlLiteral(value) {
  return `'${String(value).replaceAll("'", "''")}'`;
}

/** @param {string} ident */
function sqlIdent(ident) {
  return `"${String(ident).replaceAll('"', '""')}"`;
}

/**
 * @param {string} backupRoot
 * @param {string} stamp
 */
function uniqueSnapshotDir(backupRoot, stamp) {
  let candidate = path.join(backupRoot, `lectio-${stamp}`);
  let suffix = 1;
  while (fs.existsSync(candidate)) {
    candidate = path.join(backupRoot, `lectio-${stamp}-${suffix}`);
    suffix += 1;
  }
  return candidate;
}

/**
 * 原子写入 JSON 文件（先写同目录临时文件，再 rename 替换）。
 * @param {string} filePath
 * @param {unknown} data
 */
function writeJsonAtomic(filePath, data) {
  const tempPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  const content = `${JSON.stringify(data, null, 2)}\n`;
  fs.writeFileSync(tempPath, content, { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(tempPath, filePath);
}

/**
 * @param {string} backupRoot
 * @param {number} keepDays
 * @returns {string[]}
 */
function pruneOldBackups(backupRoot, keepDays) {
  if (!Number.isFinite(keepDays) || keepDays < 1) {
    throw new Error('--keep-days 必须是 >= 1 的数字');
  }
  const cutoff = Date.now() - keepDays * 24 * 60 * 60 * 1000;
  /** @type {string[]} */
  const removed = [];
  for (const entry of fs.readdirSync(backupRoot, { withFileTypes: true })) {
    if (!entry.isDirectory() || !/^(?:lectio|symbiote)-\d{4}-\d{2}-\d{2}_\d{6}(?:-\d+)?$/.test(entry.name)) {
      continue;
    }
    const full = path.join(backupRoot, entry.name);
    if (fs.statSync(full).mtimeMs < cutoff) {
      fs.rmSync(full, { recursive: true, force: true });
      removed.push(entry.name);
    }
  }
  return removed;
}

/**
 * 校验备份 SQLite 库完整性并统计各表行数。
 * @param {string} backupDb
 */
function verifyBackupDatabase(backupDb) {
  const check = new DatabaseSync(backupDb, { readOnly: true });
  /** @type {Record<string, number>} */
  const counts = {};
  try {
    const integrityRow = /** @type {{ integrity_check?: string } | undefined} */ (
      check.prepare('PRAGMA integrity_check').get()
    );
    const versionRow = /** @type {{ user_version?: number } | undefined} */ (
      check.prepare('PRAGMA user_version').get()
    );
    const integrity = String(integrityRow?.integrity_check ?? '');
    const schemaVersion = Number(versionRow?.user_version ?? 0);
    if (integrity !== 'ok') {
      throw new Error(`备份库完整性校验失败：${integrity}`);
    }
    const tables = /** @type {Array<{ name: string }>} */ (
      check.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all()
    );
    for (const { name } of tables) {
      const countRow = /** @type {{ c?: number } | undefined} */ (
        check.prepare(`SELECT count(*) AS c FROM ${sqlIdent(name)}`).get()
      );
      counts[name] = Number(countRow?.c ?? 0);
    }
    return { integrity, schemaVersion, counts };
  } finally {
    check.close();
  }
}

function main() {
  const opts = parseCliArgs(process.argv.slice(2));
  const dataDir = path.resolve(
    opts.dataDir ??
      process.env.LECTIO_DATA_DIR ??
      process.env.SYMBIOTE_DATA_DIR ??
      path.join(os.homedir(), 'Documents', 'Symbiote'),
  );
  const backupRoot = path.resolve(
    opts.backupDir ??
      process.env.LECTIO_BACKUP_DIR ??
      process.env.SYMBIOTE_BACKUP_DIR ??
      path.join(os.homedir(), 'Documents', 'Symbiote-backups'),
  );
  const keepDays = Number(
    opts.keepDays ??
      process.env.LECTIO_BACKUP_KEEP_DAYS ??
      process.env.SYMBIOTE_BACKUP_KEEP_DAYS ??
      14,
  );
  const dbPath = path.join(dataDir, 'symbiote.db');
  const authDbPath = path.join(dataDir, 'auth.sqlite');
  const hasRootDb = fs.existsSync(dbPath);
  const hasAuthDb = fs.existsSync(authDbPath);

  if (!hasRootDb && !hasAuthDb) {
    throw new Error(`找不到 SQLite 数据库：${dbPath}`);
  }
  if (backupRoot === dataDir || backupRoot.startsWith(dataDir + path.sep)) {
    throw new Error('备份目录不能放在数据目录内部');
  }

  fs.mkdirSync(backupRoot, { recursive: true, mode: 0o700 });
  const snapshotDir = uniqueSnapshotDir(backupRoot, timestamp());
  fs.mkdirSync(snapshotDir, { mode: 0o700 });

  /**
   * 使用 VACUUM INTO 导出 WAL 一致性只读副本，绝不修改主库。
   * @param {string} srcDb
   * @param {string} dstDb
   */
  const vacuumSqlite = (srcDb, dstDb) => {
    fs.mkdirSync(path.dirname(dstDb), { recursive: true, mode: 0o700 });
    const db = new DatabaseSync(srcDb);
    try {
      db.exec(`VACUUM INTO ${sqlLiteral(dstDb)}`);
    } finally {
      db.close();
    }
  };

  let integrity = 'ok';
  let schemaVersion = 0;
  /** @type {Record<string, number>} */
  let counts = {};

  if (hasRootDb) {
    const backupDb = path.join(snapshotDir, 'symbiote.db');
    vacuumSqlite(dbPath, backupDb);
    const verified = verifyBackupDatabase(backupDb);
    integrity = verified.integrity;
    schemaVersion = verified.schemaVersion;
    counts = verified.counts;
  }

  if (hasAuthDb) {
    const backupAuthDb = path.join(snapshotDir, 'auth.sqlite');
    vacuumSqlite(authDbPath, backupAuthDb);
    const verifiedAuth = verifyBackupDatabase(backupAuthDb);
    if (!hasRootDb) {
      integrity = verifiedAuth.integrity;
      schemaVersion = verifiedAuth.schemaVersion;
      counts = verifiedAuth.counts;
    }
  }

  for (const dirName of ['Vault', 'mirror', 'assets', 'fonts', 'checkpoints']) {
    copyIfPresent(path.join(dataDir, dirName), path.join(snapshotDir, dirName));
  }

  const usersDir = path.join(dataDir, 'users');
  let backedUpUsers = 0;
  if (fs.existsSync(usersDir)) {
    for (const entry of fs.readdirSync(usersDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const srcUserDir = path.join(usersDir, entry.name);
      const dstUserDir = path.join(snapshotDir, 'users', entry.name);
      fs.mkdirSync(dstUserDir, { recursive: true, mode: 0o700 });
      const srcUserDb = path.join(srcUserDir, 'symbiote.db');
      if (fs.existsSync(srcUserDb)) {
        const dstUserDb = path.join(dstUserDir, 'symbiote.db');
        vacuumSqlite(srcUserDb, dstUserDb);
        verifyBackupDatabase(dstUserDb);
      }
      for (const dirName of ['Vault', 'mirror', 'assets', 'fonts', 'checkpoints']) {
        copyIfPresent(path.join(srcUserDir, dirName), path.join(dstUserDir, dirName));
      }
      backedUpUsers += 1;
    }
  }

  /** @type {BackupFileEntry[]} */
  const files = walkFiles(snapshotDir).map((rel) => {
    const full = path.join(snapshotDir, rel);
    const stat = fs.statSync(full);
    return { path: rel, bytes: stat.size, sha256: sha256(full) };
  });

  /** @type {BackupManifest} */
  const manifest = {
    created_at: new Date().toISOString(),
    source: dataDir,
    snapshot: snapshotDir,
    schema_version: schemaVersion,
    integrity_check: integrity,
    table_counts: counts,
    files,
  };
  writeJsonAtomic(path.join(snapshotDir, 'manifest.json'), manifest);

  const removed = opts.prune ? pruneOldBackups(backupRoot, keepDays) : [];
  console.log(
    JSON.stringify(
      {
        ok: true,
        snapshot: snapshotDir,
        bytes: files.reduce((sum, file) => sum + file.bytes, 0),
        files: files.length,
        schema_version: schemaVersion,
        table_counts: counts,
        auth_backed_up: hasAuthDb,
        isolated_users_backed_up: backedUpUsers,
        kept_days: keepDays,
        pruned: removed,
      },
      null,
      2,
    ),
  );
}

try {
  main();
} catch (error) {
  console.error(`[lectio-backup] ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}
