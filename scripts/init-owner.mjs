#!/usr/bin/env node
/**
 * Lectio Owner 引导初始化脚本（本机运维专用）。
 *
 * 用途：
 * - 在开启多用户认证（LECTIO_AUTH_MODE / SYMBIOTE_AUTH_MODE=open / invite / single）之前，
 *   于服务器本机创建首个 Owner 账号，并安全接管根目录现有历史数据（`.`）。
 * - 公网注册用户永远只会被隔离到 `users/<id>/`，绝不会接触根目录历史数据。
 *
 * 用法：
 *   LECTIO_DATA_DIR=/path/to/lectio-data npm run auth:init-owner -- --username myname
 *   # 或交互式输入用户名、可选邮箱与隐藏回显的密码
 */
import readline from 'node:readline';
import { AuthStore } from '../server/auth/authStore.ts';
import { getDefaultDataDir } from '../server/config.ts';

function parseArgs(argv) {
  const out = {
    username: '',
    displayName: '',
    email: '',
    password: '',
    dataDir: '',
    noClaimRoot: false,
    help: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') out.help = true;
    else if (arg === '--username' || arg === '-u') out.username = argv[++i] ?? '';
    else if (arg === '--display-name' || arg === '-n') out.displayName = argv[++i] ?? '';
    else if (arg === '--email' || arg === '-e') out.email = argv[++i] ?? '';
    else if (arg === '--password' || arg === '-p') out.password = argv[++i] ?? '';
    else if (arg === '--data-dir' || arg === '-d') out.dataDir = argv[++i] ?? '';
    else if (arg === '--no-claim-root') out.noClaimRoot = true;
  }
  return out;
}

function askLine(promptText) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    rl.question(promptText, (answer) => {
      rl.close();
      resolve(answer);
    });
  });
}

function askHidden(promptText) {
  return new Promise((resolve, reject) => {
    if (!process.stdin.isTTY) {
      askLine(promptText).then(resolve, reject);
      return;
    }
    process.stdout.write(promptText);
    const stdin = process.stdin;
    const prevRaw = stdin.isRaw;
    stdin.setRawMode(true);
    stdin.resume();
    let value = '';
    const onData = (chunk) => {
      const text = chunk.toString('utf8');
      for (const ch of text) {
        if (ch === '\r' || ch === '\n') {
          stdin.setRawMode(Boolean(prevRaw));
          stdin.pause();
          stdin.removeListener('data', onData);
          process.stdout.write('\n');
          resolve(value);
          return;
        }
        if (ch === '\u0003') {
          stdin.setRawMode(Boolean(prevRaw));
          stdin.pause();
          stdin.removeListener('data', onData);
          process.stdout.write('\n');
          reject(new Error('已取消'));
          return;
        }
        if (ch === '\u007f' || ch === '\b') {
          if (value.length > 0) value = value.slice(0, -1);
          continue;
        }
        value += ch;
      }
    };
    stdin.on('data', onData);
  });
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    console.log(`Lectio Owner 初始化脚本

用法:
  npm run auth:init-owner -- [--username <name>] [--email <email>] [--display-name <name>] [--data-dir <dir>] [--no-claim-root]

说明:
  - 默认读取 LECTIO_DATA_DIR，未设置时回退 SYMBIOTE_DATA_DIR（当前解析为: ${getDefaultDataDir()}）。
  - 默认将根目录现有数据（symbiote.db + Vault）绑定到该 Owner 账号。
  - 为避免密码进入 shell 历史记录，推荐留空 --password 以交互隐藏输入。`);
    return;
  }

  const rootDir = args.dataDir || getDefaultDataDir();
  const username = (args.username || (await askLine('Owner 用户名（3-32位小写字母/数字/_/-）: '))).trim();
  const displayName = (
    args.displayName ||
    (process.stdin.isTTY ? await askLine(`显示名称（留空默认 ${username}）: `) : '')
  ).trim();
  const email = (
    args.email ||
    (process.stdin.isTTY ? await askLine('绑定邮箱（可选，直接回车跳过，后期可补充）: ') : '')
  ).trim();

  let password = args.password;
  if (!password) {
    password = await askHidden('登录密码（至少 8 位）: ');
    const confirm = await askHidden('再次确认密码: ');
    if (password !== confirm) {
      throw new Error('两次输入的密码不一致');
    }
  }

  const authStore = new AuthStore(rootDir);
  try {
    const owner = authStore.bootstrapOwner({
      username,
      password,
      display_name: displayName || undefined,
      email: email || null,
      claimRootDataDir: !args.noClaimRoot,
    });
    console.log(`\nOwner 账号创建成功！`);
    console.log(`  用户 ID    : ${owner.id}`);
    console.log(`  用户名     : ${owner.username}`);
    console.log(`  显示名称   : ${owner.display_name}`);
    console.log(`  预留邮箱   : ${owner.email ?? '(未填写，可随时在设置中绑定)'}`);
    console.log(`  数据目录   : ${authStore.resolveUserDataDir(owner)} (${owner.data_dir_rel})`);
    console.log(`  认证数据库 : ${authStore.dbPath}`);
  } finally {
    authStore.close();
  }
}

main().catch((err) => {
  console.error(`[init-owner] 失败: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
