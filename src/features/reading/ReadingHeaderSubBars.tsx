import { Bold, Check, ChevronDown, ChevronUp, Code2, Heading2, Highlighter, Scissors, Search, X } from 'lucide-react';
import type { MouseEvent } from 'react';
import { ALL_POS_TAGS, POS_META } from '../../../shared/posTagger.ts';
import type { PosTag } from '../../../shared/types.ts';
import type { useWorkspaceCopy } from '../../lib/i18n.ts';
import type { BlockFormatAction } from '../editor/markdown.ts';
import type { SaveState } from '../editor/useAutosave.ts';
import { formatFindHitStatus, resolveSaveStateLabel } from './readingHeaderHelpers.ts';
import type { ReadingFindController } from './useReadingFind.ts';

type ReadCopy = ReturnType<typeof useWorkspaceCopy>['reading'];

const EDIT_FORMAT_TOOLS: ReadonlyArray<{
  action: BlockFormatAction;
  labelKey: 'editBarHeading' | 'editBarBold' | 'editBarCode' | 'editBarCloze';
  Icon: typeof Heading2;
  strokeWidth: number;
}> = [
  { action: 'heading', labelKey: 'editBarHeading', Icon: Heading2, strokeWidth: 1.8 },
  { action: 'bold', labelKey: 'editBarBold', Icon: Bold, strokeWidth: 1.85 },
  { action: 'code', labelKey: 'editBarCode', Icon: Code2, strokeWidth: 1.8 },
  { action: 'cloze', labelKey: 'editBarCloze', Icon: Scissors, strokeWidth: 1.8 },
];

const preventMouseDown = (e: MouseEvent) => e.preventDefault();

interface ReadingEditBarProps {
  readCopy: ReadCopy;
  saveState: SaveState;
  onEditorFormat?: (action: BlockFormatAction) => void;
  onEditorExtract?: () => void;
  onEditorDone?: () => void;
}

export function ReadingEditBar({ readCopy, saveState, onEditorFormat, onEditorExtract, onEditorDone }: ReadingEditBarProps) {
  return (
    <div className="blk-edit-bar" role="toolbar" aria-label={readCopy.editBarAria} data-block-editor-bar="true">
      <div className="blk-edit-bar-tools">
        {EDIT_FORMAT_TOOLS.map(({ action, labelKey, Icon, strokeWidth }) => (
          <button key={action} type="button" className="blk-edit-tool" onMouseDown={preventMouseDown} onClick={() => onEditorFormat?.(action)}>
            <Icon size={13} strokeWidth={strokeWidth} />
            <span>{readCopy[labelKey]}</span>
          </button>
        ))}
        {onEditorExtract && (
          <button type="button" className="blk-edit-tool" onMouseDown={preventMouseDown} onClick={onEditorExtract}>
            <Highlighter size={13} strokeWidth={1.8} />
            <span>{readCopy.editBarExtract}</span>
          </button>
        )}
      </div>
      <div className="blk-edit-bar-right">
        <span className={`save-badge num state-${saveState}`}>{resolveSaveStateLabel(saveState, readCopy)}</span>
        <button type="button" className="btn btn-sm btn-accent-solid blk-edit-done-btn" onMouseDown={preventMouseDown} onClick={() => onEditorDone?.()}>
          <Check size={13} strokeWidth={2} />
          <span>{readCopy.editBarDone}</span>
          <kbd className="mono">{readCopy.editBarEsc}</kbd>
        </button>
      </div>
    </div>
  );
}

interface PosLegendBarProps {
  state: string;
  enabledTags: readonly PosTag[];
  onToggleTag: (tag: PosTag) => void;
  onSelectAll: () => void;
}

export function PosLegendBar({ state, enabledTags, onToggleTag, onSelectAll }: PosLegendBarProps) {
  const enabledSet = new Set(enabledTags);
  return (
    <div className="pos-legend-bar" data-state={state} role="group" aria-label="词性下划线筛选">
      {ALL_POS_TAGS.map((tag) => {
        const meta = POS_META[tag];
        const active = enabledSet.has(tag);
        return (
          <button
            key={tag}
            type="button"
            className={`pos-legend-chip is-pos-${tag}${active ? ' is-on' : ''}`}
            aria-pressed={active}
            title={`${meta.short} ${meta.zh} (${meta.en}) · 点击切换显示`}
            onClick={() => onToggleTag(tag)}
          >
            <span className="pos-legend-sample">{meta.short}</span>
            <span>{meta.zh}</span>
          </button>
        );
      })}
      {enabledSet.has('verb') && (
        <span className="pos-legend-subkey" title="动词细分：vt. 及物动词为深绿实线，vi. 不及物动词为青绿虚线">
          <span className="pos-legend-sample is-vt">vt.</span>
          <span>及物</span>
          <span className="pos-legend-sep" aria-hidden="true">/</span>
          <span className="pos-legend-sample is-vi">vi.</span>
          <span>不及物</span>
        </span>
      )}
      {enabledTags.length < ALL_POS_TAGS.length && (
        <button type="button" className="pos-legend-reset" onClick={onSelectAll}>
          全选
        </button>
      )}
    </div>
  );
}

export function ReadingFindBar({ find }: { find: ReadingFindController }) {
  const noHits = find.result.hits.length === 0;
  return (
    <div className="doc-find-bar" data-state={find.presence.state} role="search" aria-label="文内即时检索">
      <Search size={13} strokeWidth={1.75} className="doc-find-ico" aria-hidden="true" />
      <input
        ref={find.inputRef}
        type="search"
        className="doc-find-input"
        value={find.query}
        placeholder="在本文内检索关键词（Enter 下一处 / ⇧Enter 上一处）…"
        aria-label="文内检索关键词"
        onChange={(e) => find.setQuery(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            find.stepHit(e.shiftKey ? -1 : 1);
          } else if (e.key === 'Escape') {
            e.preventDefault();
            find.closeFind();
          }
        }}
      />
      <span className="doc-find-count mono tabular-nums">
        {formatFindHitStatus(find.query, find.activeIdx, find.result.hits.length, find.result.totalMatches)}
      </span>
      <button type="button" className="icon-btn" disabled={noHits} aria-label="上一处命中" onClick={() => find.stepHit(-1)}>
        <ChevronUp size={14} strokeWidth={1.75} />
      </button>
      <button type="button" className="icon-btn" disabled={noHits} aria-label="下一处命中" onClick={() => find.stepHit(1)}>
        <ChevronDown size={14} strokeWidth={1.75} />
      </button>
      <button type="button" className="icon-btn" aria-label="关闭文内检索" onClick={find.closeFind}>
        <X size={14} strokeWidth={1.75} />
      </button>
    </div>
  );
}
