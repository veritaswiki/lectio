#!/usr/bin/env node
/**
 * JEV 隔离实验台。
 *
 * 1. 用 SQLite VACUUM INTO 从生产库取一致性快照（含 WAL 中尚未 checkpoint 的帧）；
 * 2. 复制 assets / checkpoints / mirror 到临时数据目录；
 * 3. 在随机回环端口启动独立 Symbiote 服务；
 * 4. 用 scripts/jev-scenario.mjs 在真实浏览器里读、改、摘录、制卡、复习；
 * 5. 退出时停掉临时服务，保留临时目录和报告供复查。
 *
 * 生产数据目录绝不写入业务变更；所有写操作只落在临时副本。
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import {
  ensureLoopbackNoProxy,
  startEphemeralServer,
  stopChildProcess,
} from './lib/ephemeral-server.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const PROD_DATA =
  process.env.SYMBIOTE_SOURCE_DATA || path.join(os.homedir(), 'Documents', 'Symbiote');

const { values: cli } = parseArgs({
  args: process.argv.slice(2),
  strict: false,
  options: {
    'out-dir': { type: 'string' },
  },
});

const outDirArg = typeof cli['out-dir'] === 'string' ? cli['out-dir'] : null;
const RUN_DIR =
  outDirArg || fs.mkdtempSync(path.join(os.tmpdir(), `symbiote-jev-lab-${Date.now()}-`));
const DATA_DIR = path.join(RUN_DIR, 'data');
const REPORT = path.join(RUN_DIR, 'report.json');
const SERVER_LOG = path.join(RUN_DIR, 'server.log');

/**
 * @param {string} source
 * @param {string} target
 */
function copyIfExists(source, target) {
  if (!fs.existsSync(source)) return;
  fs.cpSync(source, target, { recursive: true, force: true });
}

function snapshotDatabase() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const source = path.join(PROD_DATA, 'symbiote.db');
  const target = path.join(DATA_DIR, 'symbiote.db');
  if (!fs.existsSync(source)) throw new Error(`找不到生产库：${source}`);
  /*
   * 与 scripts/backup-data.mjs 一致：不能用 { readOnly: true } 打开 WAL 模式主库，
   * 否则 SQLite 跳过未 checkpoint 的 WAL 帧，快照会漏掉最新提交的数据。
   * 这里仅执行 VACUUM INTO 导出到临时目录，绝不修改 source。
   */
  const db = new DatabaseSync(source);
  try {
    const escaped = target.replaceAll("'", "''");
    db.exec(`VACUUM INTO '${escaped}'`);
  } finally {
    db.close();
  }
  for (const name of ['assets', 'checkpoints', 'mirror']) {
    copyIfExists(path.join(PROD_DATA, name), path.join(DATA_DIR, name));
  }
  return target;
}

async function main() {
  ensureLoopbackNoProxy(process.env);
  console.log(`JEV lab → ${RUN_DIR}`);
  console.log(`生产数据（只读快照源）：${PROD_DATA}`);
  fs.mkdirSync(RUN_DIR, { recursive: true });
  const targetDb = snapshotDatabase();
  console.log(`一致性快照：${targetDb}`);

  const ephemeral = await startEphemeralServer({
    rootDir: ROOT,
    dataDir: DATA_DIR,
    logFile: SERVER_LOG,
    requireWorker: true,
    removeDataDirOnStop: false,
  });

  /** @type {import('node:child_process').ChildProcess | null} */
  let scenario = null;
  try {
    const { baseUrl, health } = ephemeral;
    console.log(
      `临时服务：${baseUrl} · schema ${health.schema_version} · worker ${health.worker_alive}`,
    );

    scenario = spawn(
      process.execPath,
      [
        path.join(HERE, 'jev-scenario.mjs'),
        '--mode',
        'mutate',
        '--base-url',
        baseUrl,
        '--out',
        REPORT,
      ],
      {
        cwd: ROOT,
        env: ensureLoopbackNoProxy({ ...process.env, SYMBIOTE_JEV_LAB: '1' }),
        stdio: 'inherit',
      },
    );
    const exitCode = await new Promise((resolve) => scenario.once('exit', resolve));
    if (exitCode !== 0) {
      throw new Error(`JEV 场景失败，exit=${exitCode}`);
    }
    console.log(`报告：${REPORT}`);
    console.log(`服务日志：${SERVER_LOG}`);
    console.log(`临时数据保留在：${RUN_DIR}`);
  } finally {
    await stopChildProcess(scenario);
    await ephemeral.stop();
  }
}

main().catch((error) => {
  console.error(`JEV lab 失败：${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
});
