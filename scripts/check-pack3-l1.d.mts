export interface Pack3L1AuditResult {
  ok: boolean;
  summary: {
    tsFilesScanned: number;
    tsxFilesScanned: number;
    pyFilesScanned: number;
    pythonCheckerMode: 'ruff+ast' | 'ast';
  };
  violations: {
    jsxLeakedRender: string[];
    deprecatedForwardRef: string[];
    bareStartViewTransition: string[];
    awaitInLoop: string[];
    unsafeDangerousHtml: string[];
    pythonEngineAst: string[];
  };
}

export function runPack3L1Audit(rootDir?: string): Pack3L1AuditResult;
