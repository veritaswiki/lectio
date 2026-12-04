export interface ArchitectureAuditViolations {
  cycles: string[];
  layerBoundaries: string[];
  ioAndConfigSsot: string[];
  typeAndDepHygiene: string[];
  cssAndUiCraft: string[];
  orphanedFiles: string[];
  serverHygiene: string[];
  fileSizeRatchet: string[];
  privacyNoPii: string[];
}

export interface ArchitectureAuditResult {
  ok: boolean;
  summary: {
    scannedFiles: number;
    privacyScannedFiles: number;
    cssFiles: number;
    definedCssVars: number;
    maxFileLoc: number;
    maxNonAllowlistedFileLoc: number;
    totalViolations: number;
  };
  violations: ArchitectureAuditViolations;
}

export function runArchitectureAudit(rootDir?: string): ArchitectureAuditResult;
