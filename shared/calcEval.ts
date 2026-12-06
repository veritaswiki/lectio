/**
 * Pure recursive-descent safe arithmetic evaluator for `{{[[calc: ...]]}}`.
 * Strictly forbids `eval`, `new Function`, and arbitrary JS identifiers.
 * Grammar:
 *   Expr    -> Term (('+' | '-') Term)*
 *   Term    -> Unary (('*' | '/' | '%') Unary)*
 *   Unary   -> ('+' | '-') Unary | Primary
 *   Primary -> NUMBER | '(' Expr ')'
 */

export type CalcResult =
  | { ok: true; value: number; formatted: string }
  | { ok: false; error: string };

type Token =
  | { kind: 'num'; value: number }
  | { kind: 'op'; value: '+' | '-' | '*' | '/' | '%' }
  | { kind: 'lparen' }
  | { kind: 'rparen' };

const MAX_EXPR_LENGTH = 256;
const MAX_DEPTH = 48;

function tokenize(input: string): { ok: true; tokens: Token[] } | { ok: false; error: string } {
  const src = input.trim();
  if (!src) return { ok: false, error: '空表达式' };
  if (src.length > MAX_EXPR_LENGTH) return { ok: false, error: '表达式过长' };

  const tokens: Token[] = [];
  let i = 0;

  while (i < src.length) {
    const ch = src[i]!;
    if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r') {
      i += 1;
      continue;
    }
    if (ch === '+' || ch === '-' || ch === '*' || ch === '/' || ch === '%') {
      tokens.push({ kind: 'op', value: ch });
      i += 1;
      continue;
    }
    if (ch === '(') {
      tokens.push({ kind: 'lparen' });
      i += 1;
      continue;
    }
    if (ch === ')') {
      tokens.push({ kind: 'rparen' });
      i += 1;
      continue;
    }
    if ((ch >= '0' && ch <= '9') || ch === '.') {
      const start = i;
      let dots = 0;
      while (i < src.length) {
        const c = src[i]!;
        if (c >= '0' && c <= '9') {
          i += 1;
        } else if (c === '.') {
          dots += 1;
          if (dots > 1) return { ok: false, error: '非法小数点语法' };
          i += 1;
        } else {
          break;
        }
      }
      const rawNum = src.slice(start, i);
      if (rawNum === '.') return { ok: false, error: '非法数字语法' };
      const val = Number(rawNum);
      if (!Number.isFinite(val)) return { ok: false, error: '数值溢出' };
      tokens.push({ kind: 'num', value: val });
      continue;
    }
    return { ok: false, error: `非法字符: ${ch}` };
  }

  return { ok: true, tokens };
}

function formatCalcNumber(value: number): string {
  if (Object.is(value, -0)) return '0';
  const rounded = Number(value.toPrecision(12));
  return String(Object.is(rounded, -0) ? 0 : rounded);
}

export function evaluateSafeCalc(expression: string): CalcResult {
  const lexed = tokenize(expression);
  if (!lexed.ok) return lexed;

  const { tokens } = lexed;
  let pos = 0;
  let depth = 0;

  const peek = (): Token | undefined => tokens[pos];
  const consume = (): Token | undefined => {
    const t = tokens[pos];
    pos += 1;
    return t;
  };

  function parseExpr(): number {
    let left = parseTerm();
    while (true) {
      const tok = peek();
      if (tok?.kind === 'op' && (tok.value === '+' || tok.value === '-')) {
        consume();
        const right = parseTerm();
        left = tok.value === '+' ? left + right : left - right;
        if (!Number.isFinite(left)) throw new Error('计算结果溢出');
      } else {
        break;
      }
    }
    return left;
  }

  function parseTerm(): number {
    let left = parseUnary();
    while (true) {
      const tok = peek();
      if (tok?.kind === 'op' && (tok.value === '*' || tok.value === '/' || tok.value === '%')) {
        consume();
        const right = parseUnary();
        if (tok.value === '*') {
          left = left * right;
        } else if (tok.value === '/') {
          if (right === 0) throw new Error('除零错误');
          left = left / right;
        } else {
          if (right === 0) throw new Error('取模除零错误');
          left = left % right;
        }
        if (!Number.isFinite(left)) throw new Error('计算结果溢出');
      } else {
        break;
      }
    }
    return left;
  }

  function parseUnary(): number {
    depth += 1;
    if (depth > MAX_DEPTH) throw new Error('表达式嵌套过深');
    try {
      const tok = peek();
      if (tok?.kind === 'op' && (tok.value === '+' || tok.value === '-')) {
        consume();
        const val = parseUnary();
        return tok.value === '-' ? -val : val;
      }
      return parsePrimary();
    } finally {
      depth -= 1;
    }
  }

  function parsePrimary(): number {
    const tok = peek();
    if (!tok) throw new Error('表达式不完整');
    if (tok.kind === 'num') {
      consume();
      return tok.value;
    }
    if (tok.kind === 'lparen') {
      consume();
      const val = parseExpr();
      const closing = peek();
      if (!closing || closing.kind !== 'rparen') {
        throw new Error('缺少右括号');
      }
      consume();
      return val;
    }
    throw new Error('非法算术语法');
  }

  try {
    const rawValue = parseExpr();
    if (pos < tokens.length) {
      return { ok: false, error: '存在多余符号或非法语法' };
    }
    const normalized = Number(rawValue.toPrecision(12));
    const safeVal = Object.is(normalized, -0) ? 0 : normalized;
    return { ok: true, value: safeVal, formatted: formatCalcNumber(safeVal) };
  } catch (err: unknown) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : '非法算术语法',
    };
  }
}
