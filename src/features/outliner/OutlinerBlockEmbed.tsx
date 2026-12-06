import { AlertTriangle, CornerDownRight, LayoutDashboard, Link2, Pin } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { MAX_EMBED_DEPTH, parseBlockRefs } from '../../../shared/blockRefs.ts';
import type { OutlinerNode } from '../../../shared/types.ts';
import { api } from '../../api/client.ts';
import { errorMessage, truncate } from '../../ui/Formatters.ts';
import type { ToastFn } from '../../ui/Toast.tsx';
import { usePinboard } from '../pinboard/PinboardContext.tsx';
import { sendOutlinerItemToWhiteboard } from './outlinerWhiteboardSync.ts';

export interface OutlinerRefChipProps {
  targetId: string;
  localBlocksById: ReadonlyMap<string, OutlinerNode>;
  onJumpToLocalBlock?: (blockId: string) => void;
  toast?: ToastFn;
}

export function OutlinerRefChip({
  targetId,
  localBlocksById,
  onJumpToLocalBlock,
  toast,
}: OutlinerRefChipProps) {
  const pinboard = usePinboard();
  const localHit = localBlocksById.get(targetId) ?? null;
  const [remoteBlock, setRemoteBlock] = useState<OutlinerNode | null>(null);
  const [missing, setMissing] = useState(false);

  useEffect(() => {
    if (localHit) return;
    let active = true;
    void api
      .getOutlinerBlock(targetId)
      .then((blk) => {
        if (active) {
          setRemoteBlock(blk);
          setMissing(false);
        }
      })
      .catch(() => {
        if (active) setMissing(true);
      });
    return () => {
      active = false;
    };
  }, [localHit, targetId]);

  const resolved = localHit ?? remoteBlock;
  const label = resolved
    ? truncate(resolved.text || targetId, 48)
    : missing
      ? `未找到块 ${targetId}`
      : `((${targetId}))`;

  const handleClick = (shiftKey: boolean) => {
    if (shiftKey && pinboard?.enabled) {
      void pinboard.pinByLinkTarget({ kind: 'block', value: targetId });
      return;
    }
    if (localHit && onJumpToLocalBlock) {
      onJumpToLocalBlock(localHit.id);
      return;
    }
    if (resolved && pinboard?.enabled) {
      pinboard.pinItem({ kind: 'note', id: resolved.doc_id }, truncate(resolved.text || targetId, 24));
      return;
    }
    toast?.(resolved ? `块引用预览：${truncate(resolved.text, 64)}` : `未找到目标块 ${targetId}`, !resolved);
  };

  return (
    <button
      type="button"
      className={`ol-ref-chip${missing ? ' is-missing' : ''}`}
      title={resolved ? `点击预览或跳转源块：${resolved.text}` : `未解析块引用 ((${targetId}))`}
      onClick={(e) => {
        e.stopPropagation();
        handleClick(e.shiftKey);
      }}
    >
      <Link2 size={11} strokeWidth={1.75} aria-hidden="true" />
      <span>{label}</span>
    </button>
  );
}

export interface OutlinerBlockEmbedProps {
  sourceBlockId: string;
  targetId: string;
  embedChain: readonly string[];
  localBlocksById: ReadonlyMap<string, OutlinerNode>;
  onLocalBlockUpdated?: (blockId: string, text: string) => void;
  toast?: ToastFn;
}

export function OutlinerBlockEmbed({
  sourceBlockId,
  targetId,
  embedChain,
  localBlocksById,
  onLocalBlockUpdated,
  toast,
}: OutlinerBlockEmbedProps) {
  const pinboard = usePinboard();
  const nextChain = embedChain.includes(sourceBlockId)
    ? [...embedChain]
    : [...embedChain, sourceBlockId];
  const isCycle = nextChain.includes(targetId) || nextChain.length >= MAX_EMBED_DEPTH;

  const localHit = localBlocksById.get(targetId) ?? null;
  const [block, setBlock] = useState<OutlinerNode | null>(localHit);
  const [draft, setDraft] = useState<string>(localHit?.text ?? '');
  const [saveStatus, setSaveStatus] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle');
  const [loadError, setLoadError] = useState<string | null>(null);
  const timerRef = useRef<number | null>(null);

  useEffect(() => {
    if (isCycle) return;
    if (localHit) {
      setBlock(localHit);
      setDraft(localHit.text);
      setLoadError(null);
      return;
    }
    let active = true;
    void api
      .getOutlinerBlock(targetId)
      .then((blk) => {
        if (!active) return;
        setBlock(blk);
        setDraft(blk.text);
        setLoadError(null);
      })
      .catch(() => {
        if (active) setLoadError(`目标块 ${targetId} 不存在或已删除`);
      });
    return () => {
      active = false;
    };
  }, [isCycle, localHit, targetId]);

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    };
  }, []);

  const persistLiveEdit = useCallback(
    (nextText: string) => {
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
      setSaveStatus('saving');
      timerRef.current = window.setTimeout(() => {
        void api
          .updateOutlinerBlockText(targetId, nextText)
          .then((updated) => {
            setBlock(updated);
            onLocalBlockUpdated?.(targetId, updated.text);
            setSaveStatus('saved');
          })
          .catch((err: unknown) => {
            setSaveStatus('error');
            toast?.(errorMessage(err, '活嵌入块保存失败'), true);
          });
      }, 450);
    },
    [onLocalBlockUpdated, targetId, toast],
  );

  if (isCycle) {
    return (
      <div className="ol-embed-box is-cycle" role="alert">
        <AlertTriangle size={13} strokeWidth={1.8} aria-hidden="true" />
        <span>
          循环嵌入已 fail-closed 拦截：{nextChain.join(' → ')} → {targetId}
        </span>
      </div>
    );
  }

  if (loadError) {
    return (
      <div className="ol-embed-box is-missing">
        <CornerDownRight size={12} strokeWidth={1.75} aria-hidden="true" />
        <span>{loadError}</span>
      </div>
    );
  }

  const nestedEmbeds = parseBlockRefs(draft).filter((t) => t.refType === 'embed');

  return (
    <div className="ol-embed-box" onClick={(e) => e.stopPropagation()}>
      <div className="ol-embed-head">
        <span className="ol-embed-badge mono">
          <CornerDownRight size={11} strokeWidth={1.8} aria-hidden="true" />
          活嵌入 · {targetId.slice(-8)}
        </span>
        <div className="ol-embed-actions">
          {saveStatus === 'saving' && <span className="ol-embed-status mono">同步中…</span>}
          {saveStatus === 'saved' && <span className="ol-embed-status mono">已回写</span>}
          {block && (
            <button
              type="button"
              className="ol-embed-pin"
              title="发送到空间白板生成活体同步卡片"
              aria-label="发送嵌入块到白板"
              onClick={() => {
                void sendOutlinerItemToWhiteboard({
                  text: draft || block.text,
                  docId: block.doc_id,
                  docKind: 'note',
                  docTitle: truncate(draft || targetId, 24),
                  blockId: block.id,
                })
                  .then((res) => toast?.(`已发送到白板「${res.boardTitle}」`))
                  .catch((err: unknown) => toast?.(errorMessage(err, '发送到白板失败'), true));
              }}
            >
              <LayoutDashboard size={11} strokeWidth={1.75} />
            </button>
          )}
          {block && pinboard?.enabled && (
            <button
              type="button"
              className="ol-embed-pin"
              title="在右侧分屏打开嵌入源文档"
              onClick={() =>
                pinboard.pinItem({ kind: 'note', id: block.doc_id }, truncate(draft || targetId, 24))
              }
            >
              <Pin size={11} strokeWidth={1.75} />
            </button>
          )}
        </div>
      </div>

      <textarea
        rows={1}
        className="ol-embed-input"
        value={draft}
        aria-label={`活嵌入块 ${targetId}`}
        onChange={(e) => {
          const val = e.target.value;
          setDraft(val);
          persistLiveEdit(val);
        }}
      />

      {nestedEmbeds.length > 0 && (
        <div className="ol-embed-nested">
          {nestedEmbeds.map((tok, idx) => (
            <OutlinerBlockEmbed
              key={`${targetId}-nest-${tok.targetId}-${idx}`}
              sourceBlockId={targetId}
              targetId={tok.targetId}
              embedChain={[...nextChain, targetId]}
              localBlocksById={localBlocksById}
              onLocalBlockUpdated={onLocalBlockUpdated}
              toast={toast}
            />
          ))}
        </div>
      )}
    </div>
  );
}
