import { useMemo, type MouseEvent, type ReactNode } from 'react';
import { formatTextNamespaces } from '../../../shared/blockRefs.ts';
import {
  parseOutlinerHeading,
  tokenizeOutlinerInlineMarkdown,
  type OutlinerInlineToken,
} from '../../../shared/outlinerMarkdown.ts';
import type { NamespaceDisplayMode, OutlinerNode } from '../../../shared/types.ts';
import type { ToastFn } from '../../ui/Toast.tsx';
import { usePinboard } from '../pinboard/PinboardContext.tsx';
import { OutlinerRefChip } from './OutlinerBlockEmbed.tsx';
import { sliceOutlinerPreviewSegments, type ParsedBlockRef } from './outlinerRowHelpers.ts';

export interface OutlinerRowPreviewProps {
  nodeId: string;
  text: string;
  namespaceMode: NamespaceDisplayMode;
  refTokens: readonly ParsedBlockRef[];
  localBlocksById: ReadonlyMap<string, OutlinerNode>;
  onFocus: (nodeId: string) => void;
  onZoom: (nodeId: string) => void;
  toast?: ToastFn;
}

export function OutlinerRowPreview({
  nodeId,
  text,
  namespaceMode,
  refTokens,
  localBlocksById,
  onFocus,
  onZoom,
  toast,
}: OutlinerRowPreviewProps) {
  const pinboard = usePinboard();

  const content = useMemo<ReactNode[]>(() => {
    const handleLinkAction = (e: MouseEvent<HTMLButtonElement>, kind: 'wiki' | 'tag', value: string) => {
      if (e.shiftKey && pinboard?.enabled) {
        e.preventDefault();
        e.stopPropagation();
        void pinboard.pinByLinkTarget({ kind, value });
        return;
      }
      e.stopPropagation();
      onFocus(nodeId);
    };

    const renderInlineTokens = (tokens: readonly OutlinerInlineToken[], keyPrefix: string): ReactNode[] =>
      tokens.map((tok, idx) => {
        const key = `${keyPrefix}-${idx}`;
        switch (tok.type) {
          case 'text':
            return <span key={key}>{tok.value}</span>;
          case 'code':
            return <code key={key} className="ol-md-code mono">{tok.value}</code>;
          case 'strong':
            return <strong key={key} className="ol-md-strong">{renderInlineTokens(tok.children, `${key}-b`)}</strong>;
          case 'em':
            return <em key={key} className="ol-md-em">{renderInlineTokens(tok.children, `${key}-i`)}</em>;
          case 'del':
            return <del key={key} className="ol-md-del">{renderInlineTokens(tok.children, `${key}-d`)}</del>;
          case 'link':
            return tok.href ? (
              <a
                key={key}
                className="ol-md-link"
                href={tok.href}
                target="_blank"
                rel="noopener noreferrer"
                onClick={(e) => e.stopPropagation()}
              >
                {tok.label}
              </a>
            ) : (
              <span key={key} className="ol-md-link-plain">{tok.label}</span>
            );
          case 'cloze':
            return (
              <mark
                key={key}
                className="ol-md-cloze"
                title={tok.hint ? `挖空提示：${tok.hint}` : '挖空卡片关键词'}
              >
                {tok.answer}
              </mark>
            );
          case 'wiki':
            return (
              <button
                key={key}
                type="button"
                className="ol-inline-link"
                title={`Shift+Click 在右侧分屏对照打开 ${tok.target}`}
                onClick={(e) => handleLinkAction(e, 'wiki', tok.target)}
              >
                {tok.target}
              </button>
            );
          case 'tag':
            return (
              <button
                key={key}
                type="button"
                className="ol-inline-tag mono"
                title={`Shift+Click 在右侧分屏对照打开 #${tok.name}`}
                onClick={(e) => handleLinkAction(e, 'tag', tok.name)}
              >
                {`#${tok.name}`}
              </button>
            );
        }
      });

    const heading = parseOutlinerHeading(text);
    const contentStart = heading ? text.length - heading.content.length : 0;
    const parts: ReactNode[] = [];
    for (const slice of sliceOutlinerPreviewSegments(text, refTokens, contentStart)) {
      if (slice.kind === 'plain') {
        const formatted = formatTextNamespaces(slice.text, namespaceMode);
        parts.push(...renderInlineTokens(tokenizeOutlinerInlineMarkdown(formatted), slice.key));
      } else {
        parts.push(
          <OutlinerRefChip
            key={slice.key}
            targetId={slice.targetId}
            localBlocksById={localBlocksById}
            onJumpToLocalBlock={onZoom}
            toast={toast}
          />,
        );
      }
    }
    if (parts.length === 0) {
      return [<span key="empty-ph" className="ol-empty-placeholder">空白块（按 E 编辑）</span>];
    }
    if (heading) {
      return [<span key="heading-wrap" className={`ol-md-heading is-h${heading.level}`}>{parts}</span>];
    }
    return parts;
  }, [localBlocksById, namespaceMode, nodeId, onFocus, onZoom, pinboard, refTokens, text, toast]);

  return <>{content}</>;
}
