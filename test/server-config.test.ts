import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
  getAuthMode,
  getCookieSecureMode,
  getDefaultDataDir,
  getParentPid,
  getPredictChunkSize,
  getPredictionCacheTtlMs,
  getPythonExecutable,
  getReadyFilePath,
  getRwkvPolicy,
  getServerHost,
  getServerPort,
  getSessionTtlMs,
  getStorePoolIdleMs,
  getStorePoolMaxActive,
  isAllLogsSuppressed,
  isQuietLogs,
  isTestEnv,
  MAX_CLIP_HTML_BYTES,
  MAX_EXTERNAL_BUNDLE_BYTES,
  MAX_FONT_BYTES,
  MAX_JSON_BYTES,
  MAX_MEDIA_BYTES,
  MAX_VAULT_IMPORT_JSON_BYTES,
  SQL_IN_CHUNK_SIZE,
  STATIC_CACHE_MAX_BYTES,
} from '../server/config.ts';
import { localDateKey, safeParseJson, startOfLocalDayMs } from '../server/db/rows.ts';
import { withTempDir } from './helpers.ts';

function withEnv(overrides: Record<string, string | undefined>, fn: () => void): void {
  const prev = new Map<string, string | undefined>();
  for (const [k, v] of Object.entries(overrides)) {
    prev.set(k, process.env[k]);
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  try {
    fn();
  } finally {
    for (const [k, v] of prev.entries()) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

describe('server/config.ts SSOT & server/db/rows.ts canonical helpers', () => {
  it('exposes canonical byte & SQL chunk limits', () => {
    assert.equal(MAX_JSON_BYTES, 4 * 1024 * 1024);
    assert.equal(MAX_VAULT_IMPORT_JSON_BYTES, 32 * 1024 * 1024);
    assert.equal(MAX_EXTERNAL_BUNDLE_BYTES, 16 * 1024 * 1024);
    assert.equal(MAX_MEDIA_BYTES, 50 * 1024 * 1024);
    assert.equal(MAX_FONT_BYTES, 20 * 1024 * 1024);
    assert.equal(MAX_CLIP_HTML_BYTES, 5 * 1024 * 1024);
    assert.equal(STATIC_CACHE_MAX_BYTES, 16 * 1024 * 1024);
    assert.equal(SQL_IN_CHUNK_SIZE, 400);
  });

  it('reads env variables with safe defaults and clamping', () => {
    withEnv(
      {
        LECTIO_HOST: undefined,
        LECTIO_PORT: undefined,
        LECTIO_READY_FILE: undefined,
        LECTIO_PARENT_PID: undefined,
        LECTIO_DATA_DIR: undefined,
        LECTIO_PREDICTION_CACHE_MS: undefined,
        LECTIO_PREDICT_CHUNK: undefined,
        SYMBIOTE_HOST: undefined,
        SYMBIOTE_PORT: undefined,
        SYMBIOTE_READY_FILE: undefined,
        SYMBIOTE_PARENT_PID: undefined,
        SYMBIOTE_DATA_DIR: undefined,
        SYMBIOTE_PREDICTION_CACHE_MS: undefined,
        SYMBIOTE_PREDICT_CHUNK: undefined,
      },
      () => {
        assert.equal(getServerHost(), '127.0.0.1');
        assert.equal(getServerPort(), 4318);
        assert.equal(getReadyFilePath(), null);
        assert.equal(getParentPid(), 0);
        assert.equal(getDefaultDataDir(), path.join(os.homedir(), 'Documents', 'Symbiote'));
        assert.equal(getPredictionCacheTtlMs(), 5000);
        assert.equal(getPredictChunkSize(), 4000);
      },
    );

    withEnv(
      {
        LECTIO_HOST: undefined,
        LECTIO_PORT: undefined,
        LECTIO_READY_FILE: undefined,
        LECTIO_PARENT_PID: undefined,
        LECTIO_DATA_DIR: undefined,
        LECTIO_PREDICTION_CACHE_MS: undefined,
        LECTIO_PREDICT_CHUNK: undefined,
        SYMBIOTE_HOST: '0.0.0.0',
        SYMBIOTE_PORT: '0',
        SYMBIOTE_READY_FILE: '  /tmp/ready.json  ',
        SYMBIOTE_PARENT_PID: '12345',
        SYMBIOTE_DATA_DIR: '  /tmp/symbiote-data  ',
        SYMBIOTE_PREDICTION_CACHE_MS: '200',
        SYMBIOTE_PREDICT_CHUNK: '100',
      },
      () => {
        assert.equal(getServerHost(), '0.0.0.0');
        assert.equal(getServerPort(), 0);
        assert.equal(getReadyFilePath(), '/tmp/ready.json');
        assert.equal(getParentPid(), 12345);
        assert.equal(getDefaultDataDir(), '/tmp/symbiote-data');
        assert.equal(getPredictionCacheTtlMs(), 1000);
        assert.equal(getPredictChunkSize(), 500);
      },
    );

    withEnv(
      {
        LECTIO_HOST: '127.0.0.2',
        LECTIO_PORT: '4499',
        LECTIO_READY_FILE: '  /tmp/lectio-ready.json  ',
        LECTIO_PARENT_PID: '54321',
        LECTIO_DATA_DIR: '  /tmp/lectio-data  ',
        LECTIO_PREDICTION_CACHE_MS: '8500',
        LECTIO_PREDICT_CHUNK: '2200',
        LECTIO_AUTH_MODE: 'invite',
        LECTIO_RWKV_POLICY: 'per-user',
        LECTIO_STORE_POOL_MAX: '24',
        LECTIO_STORE_POOL_IDLE_MS: '90000',
        LECTIO_SESSION_TTL_DAYS: '14',
        LECTIO_COOKIE_SECURE: 'always',
        SYMBIOTE_HOST: '0.0.0.0',
        SYMBIOTE_PORT: '4318',
        SYMBIOTE_READY_FILE: '/tmp/legacy-ready.json',
        SYMBIOTE_PARENT_PID: '11111',
        SYMBIOTE_DATA_DIR: '/tmp/legacy-data',
        SYMBIOTE_PREDICTION_CACHE_MS: '3000',
        SYMBIOTE_PREDICT_CHUNK: '1000',
        SYMBIOTE_AUTH_MODE: 'open',
        SYMBIOTE_RWKV_POLICY: 'disabled',
        SYMBIOTE_STORE_POOL_MAX: '8',
        SYMBIOTE_STORE_POOL_IDLE_MS: '60000',
        SYMBIOTE_SESSION_TTL_DAYS: '7',
        SYMBIOTE_COOKIE_SECURE: 'never',
      },
      () => {
        assert.equal(getServerHost(), '127.0.0.2');
        assert.equal(getServerPort(), 4499);
        assert.equal(getReadyFilePath(), '/tmp/lectio-ready.json');
        assert.equal(getParentPid(), 54321);
        assert.equal(getDefaultDataDir(), '/tmp/lectio-data');
        assert.equal(getPredictionCacheTtlMs(), 8500);
        assert.equal(getPredictChunkSize(), 2200);
        assert.equal(getAuthMode(), 'invite');
        assert.equal(getRwkvPolicy(), 'per-user');
        assert.equal(getStorePoolMaxActive(), 24);
        assert.equal(getStorePoolIdleMs(), 90000);
        assert.equal(getSessionTtlMs(), 14 * 24 * 60 * 60 * 1000);
        assert.equal(getCookieSecureMode(), 'always');
      },
    );

    withEnv(
      {
        LECTIO_DATA_DIR: '   ',
        SYMBIOTE_DATA_DIR: '/tmp/fallback-data',
        LECTIO_QUIET_LOGS: '0',
        SYMBIOTE_QUIET_LOGS: '1',
      },
      () => {
        assert.equal(getDefaultDataDir(), '/tmp/fallback-data');
        assert.equal(isAllLogsSuppressed(), false);
        assert.equal(isQuietLogs(), false);
      },
    );

    withEnv(
      {
        LECTIO_PORT: undefined,
        LECTIO_PARENT_PID: undefined,
        SYMBIOTE_PORT: 'not-a-number',
        SYMBIOTE_PARENT_PID: '-9',
      },
      () => {
        assert.equal(getServerPort(), 4318);
        assert.equal(getParentPid(), 0);
      },
    );
  });

  it('resolves log suppression and test env flags accurately', () => {
    assert.equal(isTestEnv(), true);
    withEnv({ SYMBIOTE_QUIET_LOGS: '1' }, () => {
      assert.equal(isAllLogsSuppressed(), true);
      assert.equal(isQuietLogs(), true);
    });
    withEnv({ SYMBIOTE_QUIET_LOGS: '0' }, () => {
      assert.equal(isAllLogsSuppressed(), false);
      assert.equal(isQuietLogs(), false);
    });
    withEnv({ SYMBIOTE_QUIET_LOGS: undefined }, () => {
      assert.equal(isAllLogsSuppressed(), false);
      assert.equal(isQuietLogs(), true);
    });
  });

  it('resolves python executable with SYMBIOTE_PYTHON -> .venv -> python3 fallback', async () => {
    await withTempDir(async (dir) => {
      const venvPy = path.join(dir, '.venv', 'bin', 'python');
      withEnv({ SYMBIOTE_PYTHON: undefined }, () => {
        assert.equal(getPythonExecutable(dir), 'python3');
      });

      fs.mkdirSync(path.dirname(venvPy), { recursive: true });
      fs.writeFileSync(venvPy, '');
      withEnv({ SYMBIOTE_PYTHON: undefined }, () => {
        assert.equal(getPythonExecutable(dir), venvPy);
      });

      const customPy = path.join(dir, 'custom-python');
      const lectioPy = path.join(dir, 'lectio-python');
      fs.writeFileSync(customPy, '');
      fs.writeFileSync(lectioPy, '');
      withEnv({ LECTIO_PYTHON: undefined, SYMBIOTE_PYTHON: customPy }, () => {
        assert.equal(getPythonExecutable(dir), customPy);
      });
      withEnv({ LECTIO_PYTHON: lectioPy, SYMBIOTE_PYTHON: customPy }, () => {
        assert.equal(getPythonExecutable(dir), lectioPy);
      });
    }, 'symbiote-config-py-');
  });

  it('provides safeParseJson, localDateKey, and startOfLocalDayMs', () => {
    assert.deepEqual(safeParseJson<{ a: number }>('{"a":1}', { a: 0 }), { a: 1 });
    assert.deepEqual(safeParseJson<{ a: number }>('{bad json', { a: 0 }), { a: 0 });
    assert.deepEqual(safeParseJson<string[]>(null, ['fallback']), ['fallback']);

    const sample = new Date(2026, 4, 7, 15, 42, 18, 999).getTime();
    assert.equal(localDateKey(sample), '2026-05-07');
    const dayStart = new Date(startOfLocalDayMs(sample));
    assert.equal(dayStart.getFullYear(), 2026);
    assert.equal(dayStart.getMonth(), 4);
    assert.equal(dayStart.getDate(), 7);
    assert.equal(dayStart.getHours(), 0);
    assert.equal(dayStart.getMinutes(), 0);
    assert.equal(dayStart.getSeconds(), 0);
    assert.equal(dayStart.getMilliseconds(), 0);
  });
});
