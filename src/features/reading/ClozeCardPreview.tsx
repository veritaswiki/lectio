import { AlertTriangle, CheckCircle2, Eye } from 'lucide-react';
import { useMemo, useState } from 'react';
import { lintCardAgainst20Rules } from '../../../shared/supermemo18.ts';
import { buildClozePreviewSegments, type ComposerMode } from './clozeStudioLogic.ts';

export interface ClozeCardPreviewProps {
  mode: ComposerMode;
  clozeText: string;
  clozeIndices: readonly number[];
  activeClozeIndex: number | null;
  activeClozeAnswer: string;
  previewIdx: number;
  onSelectPreviewIdx: (idx: number) => void;
  qaFront: string;
  qaBack: string;
  sourceBreadcrumb: string;
  sourceReference?: string;
}

export function ClozeCardPreview(p: ClozeCardPreviewProps) {
  const [previewBack, setPreviewBack] = useState(false);

  const clozeSegments = useMemo(
    () =>
      p.mode === 'cloze' && p.activeClozeIndex !== null
        ? buildClozePreviewSegments(p.clozeText, p.activeClozeIndex, previewBack)
        : [],
    [p.activeClozeIndex, p.clozeText, p.mode, previewBack],
  );

  const lintReport = useMemo(
    () =>
      lintCardAgainst20Rules(
        p.mode === 'cloze'
          ? { front: p.clozeText, back: p.activeClozeAnswer, kind: 'cloze', contextBreadcrumb: p.sourceBreadcrumb }
          : { front: p.qaFront, back: p.qaBack, kind: 'qa', contextBreadcrumb: p.sourceBreadcrumb },
      ),
    [p.activeClozeAnswer, p.clozeText, p.mode, p.qaBack, p.qaFront, p.sourceBreadcrumb],
  );

  const showPreview = p.mode === 'cloze' ? p.activeClozeIndex !== null : Boolean(p.qaFront.trim() || p.qaBack.trim());
  const showLint =
    p.mode === 'cloze'
      ? p.clozeIndices.length > 0 || p.clozeText.trim().length >= 10
      : p.qaFront.trim().length >= 6 || p.qaBack.trim().length >= 4;
  const lintGrade = lintReport.score >= 82 ? 'good' : lintReport.score >= 58 ? 'mid' : 'warn';

  return (
    <>
      {showPreview && (
        <div className="card-studio-preview">
          <div className="card-studio-preview-head">
            <span className="card-studio-preview-title">
              <Eye size={11} strokeWidth={1.75} />
              预览 · {previewBack ? '背面答案' : '正面题面'}
            </span>
            <div className="card-studio-preview-ctrls">
              {p.mode === 'cloze' && p.clozeIndices.length > 1 && (
                <span className="card-studio-cswitch num">
                  {p.clozeIndices.map((idx) => (
                    <button
                      key={idx}
                      type="button"
                      className={`studio-c-btn${idx === p.previewIdx ? ' is-active' : ''}`}
                      onClick={() => p.onSelectPreviewIdx(idx)}
                    >
                      c{idx}
                    </button>
                  ))}
                </span>
              )}
              <button type="button" className="btn-link" onClick={() => setPreviewBack((v) => !v)}>
                {previewBack ? '看正面' : '翻看答案'}
              </button>
            </div>
          </div>
          <div className="card-studio-preview-body">
            {p.mode === 'cloze' ? (
              <p className="card-studio-preview-text">
                {clozeSegments.map((seg, idx) => (
                  <span key={idx} className={seg.kind === 'blank' ? 'studio-cloze-blank' : seg.kind === 'answer' ? 'studio-cloze-ans' : undefined}>
                    {seg.text}
                  </span>
                ))}
              </p>
            ) : (
              <p className="card-studio-preview-text">
                {previewBack ? p.qaBack.trim() || '（待填写背面答案）' : p.qaFront.trim() || '（待填写正面问题）'}
              </p>
            )}
            <div className="card-studio-preview-src">
              <span>{p.sourceBreadcrumb}</span>
              {p.sourceReference && <span> · {p.sourceReference}</span>}
            </div>
          </div>
        </div>
      )}

      {showLint && (
        <div className={`card-studio-lint is-grade-${lintGrade}`}>
          <div className="card-studio-lint-head">
            <span className="card-studio-lint-label">
              {lintReport.score >= 82 ? <CheckCircle2 size={12} strokeWidth={1.8} /> : <AlertTriangle size={12} strokeWidth={1.8} />}
              <span>制卡原则质检</span>
            </span>
            <span className="num card-studio-lint-score">
              {lintReport.score} 分 · {lintReport.grade}
            </span>
          </div>
          {lintReport.issues.length > 0 && (
            <ul className="card-studio-lint-list">
              {lintReport.issues.slice(0, 2).map((iss, idx) => (
                <li key={idx}>
                  <strong>原则 {iss.ruleNumber}（{iss.ruleTitle}）：</strong>
                  {iss.suggestion}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </>
  );
}
