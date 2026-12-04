import { isAllLogsSuppressed, isQuietLogs } from './config.ts';

export type LogLevel = 'info' | 'warn' | 'error';

function serializeError(err: unknown): Record<string, unknown> {
  if (err instanceof Error) {
    const out: Record<string, unknown> = {
      name: err.name,
      message: err.message,
    };
    const maybeCode = (err as NodeJS.ErrnoException).code;
    if (maybeCode !== undefined) out.code = maybeCode;
    if (err.stack) out.stack = err.stack;
    return out;
  }
  return { value: String(err) };
}

function safeJsonLine(payload: Record<string, unknown>): string {
  try {
    return JSON.stringify(payload);
  } catch {
    return JSON.stringify({
      ts: payload.ts,
      level: payload.level,
      scope: payload.scope,
      msg: payload.msg,
    });
  }
}

function emit(
  level: LogLevel,
  scope: string,
  message: string,
  meta?: Record<string, unknown>,
  err?: unknown,
): void {
  if (isAllLogsSuppressed()) return;
  if (level !== 'error' && isQuietLogs()) return;

  const entry: Record<string, unknown> = {
    ts: new Date().toISOString(),
    level,
    scope,
    msg: message,
  };
  if (meta && Object.keys(meta).length > 0) {
    entry.meta = meta;
  }
  if (err !== undefined) {
    entry.error = serializeError(err);
  }

  const line = `${safeJsonLine(entry)}\n`;
  if (level === 'info') {
    process.stdout.write(line);
  } else {
    process.stderr.write(line);
  }
}

export function logInfo(scope: string, message: string, meta?: Record<string, unknown>): void {
  emit('info', scope, message, meta);
}

export function logWarn(scope: string, message: string, meta?: Record<string, unknown>): void {
  emit('warn', scope, message, meta);
}

export function logError(
  scope: string,
  message: string,
  err?: unknown,
  meta?: Record<string, unknown>,
): void {
  emit('error', scope, message, meta, err);
}
