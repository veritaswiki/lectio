import { SCHEDULER_MODES } from '../shared/constants.ts';
import type { ReviewRating, SchedulerMode } from '../shared/types.ts';

export class AppError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(message: string, status = 400, code = 'BAD_REQUEST') {
    super(message);
    this.name = new.target.name;
    this.status = status;
    this.code = code;
  }
}

export class ValidationError extends AppError {
  constructor(message: string, code = 'VALIDATION_ERROR') {
    super(message, 400, code);
  }
}

export class UnauthorizedError extends AppError {
  constructor(message = '请先登录', code = 'UNAUTHORIZED') {
    super(message, 401, code);
  }
}

export class ForbiddenError extends AppError {
  constructor(message: string, code = 'FORBIDDEN') {
    super(message, 403, code);
  }
}

export class NotFoundError extends AppError {
  constructor(message: string, code = 'NOT_FOUND') {
    super(message, 404, code);
  }
}

export class ConflictError extends AppError {
  constructor(message: string, code = 'CONFLICT') {
    super(message, 409, code);
  }
}

export class PayloadTooLargeError extends AppError {
  constructor(message: string, code = 'PAYLOAD_TOO_LARGE') {
    super(message, 413, code);
  }
}

export class TooManyRequestsError extends AppError {
  constructor(message = '请求过于频繁，请稍后再试', code = 'RATE_LIMITED') {
    super(message, 429, code);
  }
}

export class EngineError extends AppError {
  constructor(message: string, code = 'ENGINE_ERROR') {
    super(message, 503, code);
  }
}

const VALID_SCHEDULER_MODES = new Set<SchedulerMode>(SCHEDULER_MODES);

export function assertSchedulerMode(value: unknown): SchedulerMode {
  if (typeof value === 'string' && VALID_SCHEDULER_MODES.has(value as SchedulerMode)) {
    return value as SchedulerMode;
  }
  throw new ValidationError(`无效的调度模式: ${String(value)}`);
}

export function assertReviewRating(value: unknown): ReviewRating {
  const num = typeof value === 'number' ? value : Number(value);
  if (num === 1 || num === 2 || num === 3 || num === 4) {
    return num;
  }
  throw new ValidationError(`无效的复习评分 (需为 1..4): ${String(value)}`);
}

export function assertNonEmptyString(value: unknown, fieldName = '字段'): string {
  if (typeof value !== 'string') {
    throw new ValidationError(`${fieldName}不能为空`);
  }
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    throw new ValidationError(`${fieldName}不能为空`);
  }
  return trimmed;
}
