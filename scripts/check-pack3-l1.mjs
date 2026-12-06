#!/usr/bin/env node
/**
 * Lectio Pack 3 L1 Deterministic Gate (React 19 + Python Ruff/ty AST Baseline)
 *
 * Zero-network, zero-new-dependency static gate powered by TypeScript's compiler
 * AST/TypeChecker and Python's built-in `ast` module. Enforces:
 *  1. No JSX numeric leaked render (`{count && <El />}` / `{arr.length && <El />}`)
 *  2. No deprecated `React.forwardRef` / `forwardRef(` (React 19 passes `ref` as a prop)
 *  3. No bare `document.startViewTransition(` outside guarded progressive-enhancement helpers
 *  4. No unexempted `await` inside loops (`// pack3-l1-allow: await-in-loop` for sequential state machines)
 *  5. No unsanitized `dangerouslySetInnerHTML` (only `src/ui/RichRenderers.tsx` KaTeX `trust: false` or explicit allow)
 *  6. Python `engine/` AST hygiene (`from __future__ import annotations`, no `eval`/`exec`/`shell=True`/bare `except:`)
 */

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');

const TS_EXTS = new Set(['.ts', '.tsx']);
const NUMERIC_IDENT_RE =
  /(^|\.)(length|size|count|total|index|idx|reps|lapses|offset|limit)$|(Count|Length|Total|Index|At|Ms|Sec)$/;

function walkFiles(dir, exts) {
  if (!fs.existsSync(dir)) return [];
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === '__pycache__' || entry.name === '.git') {
      continue;
    }
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...walkFiles(full, exts));
    } else if (!exts || exts.has(path.extname(entry.name))) {
      out.push(full);
    }
  }
  return out.sort();
}

function lineOf(sf, node) {
  return sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
}

function hasAllowDirective(sourceText, line1Based, ruleId) {
  const lines = sourceText.split('\n');
  const start = Math.max(0, line1Based - 3);
  const end = Math.min(lines.length, line1Based);
  for (let i = start; i < end; i += 1) {
    if (lines[i].includes(`pack3-l1-allow: ${ruleId}`)) {
      return true;
    }
  }
  return false;
}

function unwrapParens(node) {
  let cur = node;
  while (ts.isParenthesizedExpression(cur)) cur = cur.expression;
  return cur;
}

function isDefinitelyBooleanExpr(node) {
  const expr = unwrapParens(node);
  if (expr.kind === ts.SyntaxKind.TrueKeyword || expr.kind === ts.SyntaxKind.FalseKeyword) {
    return true;
  }
  if (ts.isPrefixUnaryExpression(expr) && expr.operator === ts.SyntaxKind.ExclamationToken) {
    return true;
  }
  if (ts.isCallExpression(expr) && expr.expression.getText() === 'Boolean') {
    return true;
  }
  if (ts.isBinaryExpression(expr)) {
    const op = expr.operatorToken.kind;
    if (
      op === ts.SyntaxKind.EqualsEqualsToken ||
      op === ts.SyntaxKind.ExclamationEqualsToken ||
      op === ts.SyntaxKind.EqualsEqualsEqualsToken ||
      op === ts.SyntaxKind.ExclamationEqualsEqualsToken ||
      op === ts.SyntaxKind.LessThanToken ||
      op === ts.SyntaxKind.LessThanEqualsToken ||
      op === ts.SyntaxKind.GreaterThanToken ||
      op === ts.SyntaxKind.GreaterThanEqualsToken ||
      op === ts.SyntaxKind.InKeyword ||
      op === ts.SyntaxKind.InstanceOfKeyword
    ) {
      return true;
    }
  }
  return false;
}

function isNumericLeakType(type) {
  if (!type) return false;
  if (type.flags & ts.TypeFlags.NumberLike) return true;
  if (type.isUnion()) {
    const members = type.types;
    // Exclude ReactNode-like unions (string | number | boolean | ReactElement | ...)
    const hasString = members.some((m) => Boolean(m.flags & ts.TypeFlags.StringLike));
    const hasBoolean = members.some((m) => Boolean(m.flags & ts.TypeFlags.BooleanLike));
    if (hasString && hasBoolean) return false;
    return members.some((m) => Boolean(m.flags & ts.TypeFlags.NumberLike));
  }
  return false;
}

function isHeuristicNumericExpr(node, sf) {
  const expr = unwrapParens(node);
  if (isDefinitelyBooleanExpr(expr)) return false;
  if (ts.isNumericLiteral(expr)) return true;
  if (ts.isPropertyAccessExpression(expr) && expr.name.text === 'length') return true;
  if (ts.isIdentifier(expr) && NUMERIC_IDENT_RE.test(expr.text)) return true;
  if (ts.isPropertyAccessExpression(expr) && NUMERIC_IDENT_RE.test(expr.getText(sf))) return true;
  return false;
}

function createOptionalTypeChecker(rootDir, tsFiles) {
  const tsconfigPath = path.join(rootDir, 'tsconfig.json');
  if (!fs.existsSync(tsconfigPath)) return null;
  const configFile = ts.readConfigFile(tsconfigPath, ts.sys.readFile);
  if (configFile.error) return null;
  const parsed = ts.parseJsonConfigFileContent(configFile.config, ts.sys, rootDir);
  const program = ts.createProgram(parsed.fileNames.length > 0 ? parsed.fileNames : tsFiles, {
    ...parsed.options,
    noEmit: true,
  });
  return { program, checker: program.getTypeChecker() };
}

function runPythonEngineCheck(rootDir) {
  const engineDir = path.join(rootDir, 'engine');
  const pyFiles = walkFiles(engineDir, new Set(['.py']));
  if (pyFiles.length === 0) {
    return { pyFilesScanned: 0, mode: 'ast', violations: [] };
  }

  const pyScript = `
import ast, json, pathlib, sys

root = pathlib.Path(sys.argv[1])
engine_dir = root / "engine"
violations = []

for path in sorted(engine_dir.rglob("*.py")):
    if "__pycache__" in path.parts:
        continue
    rel = path.relative_to(root).as_posix()
    text = path.read_text(encoding="utf-8")
    try:
        tree = ast.parse(text, filename=rel)
    except SyntaxError as exc:
        violations.append(f"{rel}:{exc.lineno}: syntax error: {exc.msg}")
        continue

    has_future = any(
        isinstance(n, ast.ImportFrom)
        and n.module == "__future__"
        and any(a.name == "annotations" for a in n.names)
        for n in tree.body
    )
    if not has_future:
        violations.append(f"{rel}:1: missing 'from __future__ import annotations'")

    for node in ast.walk(tree):
        if isinstance(node, ast.Call):
            if isinstance(node.func, ast.Name) and node.func.id in ("eval", "exec"):
                violations.append(f"{rel}:{node.lineno}: forbidden builtin '{node.func.id}()'")
            for kw in node.keywords:
                if kw.arg == "shell" and isinstance(kw.value, ast.Constant) and kw.value.value is True:
                    violations.append(f"{rel}:{node.lineno}: forbidden 'shell=True'")
        if isinstance(node, ast.ExceptHandler) and node.type is None:
            violations.append(f"{rel}:{node.lineno}: forbidden bare 'except:'")

print(json.dumps(violations))
`;

  const proc = spawnSync('python3', ['-B', '-c', pyScript, rootDir], {
    encoding: 'utf8',
  });
  if (proc.status !== 0) {
    return {
      pyFilesScanned: pyFiles.length,
      mode: 'ast',
      violations: [`python3 AST check failed: ${(proc.stderr || proc.stdout || '').trim()}`],
    };
  }

  let violations = [];
  try {
    violations = JSON.parse(proc.stdout.trim() || '[]');
  } catch (err) {
    violations = [`Failed to parse python AST check output: ${String(err)}`];
  }

  let mode = 'ast';
  const ruffProbe = spawnSync('ruff', ['--version'], { encoding: 'utf8' });
  const pyprojectPath = path.join(engineDir, 'pyproject.toml');
  if (ruffProbe.status === 0 && fs.existsSync(pyprojectPath)) {
    mode = 'ruff+ast';
    const ruffRun = spawnSync('ruff', ['check', '--config', pyprojectPath, engineDir], {
      encoding: 'utf8',
    });
    if (ruffRun.status !== 0) {
      const lines = (ruffRun.stdout || ruffRun.stderr || '')
        .split('\n')
        .map((l) => l.trim())
        .filter(Boolean);
      violations.push(...lines.slice(0, 20));
    }
  }

  return { pyFilesScanned: pyFiles.length, mode, violations };
}

export function runPack3L1Audit(rootDir = ROOT) {
  const srcDir = path.join(rootDir, 'src');
  const tsFiles = walkFiles(srcDir, TS_EXTS);
  const tsxFiles = tsFiles.filter((f) => f.endsWith('.tsx'));

  const violations = {
    jsxLeakedRender: [],
    deprecatedForwardRef: [],
    bareStartViewTransition: [],
    awaitInLoop: [],
    unsafeDangerousHtml: [],
    pythonEngineAst: [],
  };

  const tsCtx = createOptionalTypeChecker(rootDir, tsFiles);

  for (const absPath of tsFiles) {
    const rel = path.relative(rootDir, absPath).split(path.sep).join('/');
    const text = fs.readFileSync(absPath, 'utf8');
    const sf =
      tsCtx?.program.getSourceFile(absPath) ??
      ts.createSourceFile(
        absPath,
        text,
        ts.ScriptTarget.Latest,
        true,
        absPath.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
      );

    const hasTrustedKatex =
      rel === 'src/ui/RichRenderers.tsx' &&
      text.includes('katex.renderToString') &&
      /trust\s*:\s*false/.test(text);

    function visit(node, loopDepth, loopExempt) {
      // 1. Deprecated React.forwardRef import
      if (
        ts.isImportDeclaration(node) &&
        ts.isStringLiteral(node.moduleSpecifier) &&
        node.moduleSpecifier.text === 'react' &&
        node.importClause?.namedBindings &&
        ts.isNamedImports(node.importClause.namedBindings)
      ) {
        for (const el of node.importClause.namedBindings.elements) {
          const origName = el.propertyName?.text ?? el.name.text;
          if (origName === 'forwardRef') {
            violations.deprecatedForwardRef.push(
              `${rel}:${lineOf(sf, el)}: deprecated React 'forwardRef' import (pass ref as a normal prop in React 19)`,
            );
          }
        }
      }

      // 2. Deprecated forwardRef(...) call & bare document.startViewTransition(...)
      if (ts.isCallExpression(node)) {
        const callee = node.expression;
        const calleeText = callee.getText(sf);
        if (
          (ts.isIdentifier(callee) && callee.text === 'forwardRef') ||
          (ts.isPropertyAccessExpression(callee) && callee.name.text === 'forwardRef')
        ) {
          violations.deprecatedForwardRef.push(
            `${rel}:${lineOf(sf, node)}: deprecated '${calleeText}()' call (pass ref as a normal prop in React 19)`,
          );
        }
        if (
          ts.isPropertyAccessExpression(callee) &&
          callee.name.text === 'startViewTransition'
        ) {
          const ln = lineOf(sf, node);
          if (!hasAllowDirective(text, ln, 'start-view-transition')) {
            violations.bareStartViewTransition.push(
              `${rel}:${ln}: bare '${calleeText}()' call (use progressive-enhancement wrapper or React <ViewTransition>)`,
            );
          }
        }
      }

      // 3. JSX numeric leaked render: {numericExpr && <...>}
      if (ts.isJsxExpression(node) && node.expression) {
        const expr = unwrapParens(node.expression);
        if (
          ts.isBinaryExpression(expr) &&
          expr.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken
        ) {
          const operands = [];
          let cur = expr.left;
          while (
            ts.isBinaryExpression(cur) &&
            cur.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken
          ) {
            operands.push(cur.right);
            cur = cur.left;
          }
          operands.push(cur);
          for (const op of operands) {
            if (isDefinitelyBooleanExpr(op)) continue;
            const ln = lineOf(sf, op);
            if (hasAllowDirective(text, ln, 'jsx-leaked-render')) continue;
            let isLeak = false;
            if (tsCtx?.program.getSourceFile(absPath)) {
              const t = tsCtx.checker.getTypeAtLocation(op);
              if (t && !(t.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown))) {
                isLeak = isNumericLeakType(t);
              } else {
                isLeak = isHeuristicNumericExpr(op, sf);
              }
            } else {
              isLeak = isHeuristicNumericExpr(op, sf);
            }
            if (isLeak) {
              violations.jsxLeakedRender.push(
                `${rel}:${ln}: potential JSX numeric leaked render in '{${op.getText(sf)} && ...}' (coerce to boolean or use '> 0' / '!= null')`,
              );
            }
          }
        }
      }

      // 4. Unsanitized dangerouslySetInnerHTML
      if (ts.isJsxAttribute(node) && node.name.getText(sf) === 'dangerouslySetInnerHTML') {
        const ln = lineOf(sf, node);
        if (!hasTrustedKatex && !hasAllowDirective(text, ln, 'dangerously-set-inner-html')) {
          violations.unsafeDangerousHtml.push(
            `${rel}:${ln}: unsanitized 'dangerouslySetInnerHTML' outside trusted KaTeX renderer`,
          );
        }
      }

      // 5. await inside loops
      const isLoop =
        ts.isForStatement(node) ||
        ts.isForOfStatement(node) ||
        ts.isForInStatement(node) ||
        ts.isWhileStatement(node) ||
        ts.isDoStatement(node);
      const isFnBoundary = ts.isFunctionLike(node);

      let nextLoopDepth = loopDepth;
      let nextLoopExempt = loopExempt;
      if (isFnBoundary) {
        nextLoopDepth = 0;
        nextLoopExempt = false;
      } else if (isLoop) {
        nextLoopDepth = loopDepth + 1;
        nextLoopExempt =
          loopExempt || hasAllowDirective(text, lineOf(sf, node), 'await-in-loop');
      }

      if (ts.isAwaitExpression(node) && loopDepth > 0 && !loopExempt) {
        const ln = lineOf(sf, node);
        if (!hasAllowDirective(text, ln, 'await-in-loop')) {
          violations.awaitInLoop.push(
            `${rel}:${ln}: sequential 'await' inside loop (parallelize with Promise.all or add '// pack3-l1-allow: await-in-loop')`,
          );
        }
      }

      ts.forEachChild(node, (child) => visit(child, nextLoopDepth, nextLoopExempt));
    }

    visit(sf, 0, false);
  }

  const pyResult = runPythonEngineCheck(rootDir);
  violations.pythonEngineAst = pyResult.violations;

  const totalViolations = Object.values(violations).reduce((sum, list) => sum + list.length, 0);
  return {
    ok: totalViolations === 0,
    summary: {
      tsFilesScanned: tsFiles.length,
      tsxFilesScanned: tsxFiles.length,
      pyFilesScanned: pyResult.pyFilesScanned,
      pythonCheckerMode: pyResult.mode,
    },
    violations,
  };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const result = runPack3L1Audit(ROOT);
  console.log('Lectio Pack 3 L1 Deterministic Gate (React 19 + Python Ruff/ty)');
  console.log(
    `  Scanned frontend files   : ${result.summary.tsFilesScanned} (${result.summary.tsxFilesScanned} .tsx)`,
  );
  console.log(
    `  Scanned Python files     : ${result.summary.pyFilesScanned} (mode: ${result.summary.pythonCheckerMode})`,
  );
  console.log(`  JSX numeric leaked render: ${result.violations.jsxLeakedRender.length}`);
  console.log(`  Deprecated forwardRef    : ${result.violations.deprecatedForwardRef.length}`);
  console.log(`  Bare startViewTransition : ${result.violations.bareStartViewTransition.length}`);
  console.log(`  Await-in-loop violations : ${result.violations.awaitInLoop.length}`);
  console.log(`  Unsafe dangerouslySetHTML: ${result.violations.unsafeDangerousHtml.length}`);
  console.log(`  Python engine AST/Ruff   : ${result.violations.pythonEngineAst.length}`);

  if (!result.ok) {
    console.error('\nFAIL: Pack 3 L1 deterministic gate violations detected:');
    for (const [bucket, items] of Object.entries(result.violations)) {
      for (const item of items) {
        console.error(`  - [${bucket}] ${item}`);
      }
    }
    process.exit(1);
  }

  console.log('\nPASS: All Pack 3 L1 deterministic gate checks passed.');
}
