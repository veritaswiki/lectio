import { Link2, Sparkles } from 'lucide-react';
import {
  useCallback,
  useEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent as ReactMouseEvent,
} from 'react';
import {
  flattenVisibleOutliner,
  getZoomBreadcrumb,
  parseMarkdownToOutliner,
  serializeOutlinerToMarkdown,
  type OutlinerTreeItem,
} from '../../../shared/outliner.ts';
import { extractWikiLinks } from '../../../shared/parser.ts';
import type { AtomicNote, Card, OutlinerNode, Topic } from '../../../shared/types.ts';
import { api } from '../../api/client.ts';
import type { ReviewScope } from '../../app/workspaceTypes.ts';
import { useWorkspaceCopy } from '../../lib/i18n.ts';
import { ContextMenu, type ContextMenuEntry } from '../../ui/ContextMenu.tsx';
import { shouldPreserveNativeContextMenuEvent } from '../../ui/contextMenuModel.ts';
import { errorMessage, truncate } from '../../ui/Formatters.ts';
import type { ToastFn } from '../../ui/Toast.tsx';
import { usePinboard } from '../pinboard/PinboardContext.tsx';
import {
  createInitialOutlinerState,
  extractOutlinerAttributes,
  matchBranchCards,
  outlinerReducer,
} from './outlinerMachine.ts';
import { OutlinerRow } from './OutlinerRow.tsx';
import { OutlinerToolbar } from './OutlinerToolbar.tsx';
import { extractRoamTemplatesFromNotes, filterOutlinerTemplates, isOutlinerAuthError } from './outlinerTypes.ts';
import { sendOutlinerItemToWhiteboard } from './outlinerWhiteboardSync.ts';

export interface OutlinerWorkspaceProps {
  docId: string;
  docTitle: string;
  docKind: 'note' | 'topic';
  initialMarkdown?: string;
  initialNodes?: OutlinerNode[];
  initialRefCounts?: Record<string, number>;
  skipInitialFetch?: boolean;
  isVirtualDoc?: boolean;
  onMaterializeDoc?: () => Promise<string | null>;
  topics: readonly Topic[];
  notes: readonly AtomicNote[];
  cards: readonly Card[];
  onMarkdownSaved?: (markdown: string) => void;
  onStartScopedReview?: (scope: ReviewScope) => void;
  onOpenWhiteboard?: (boardId: string) => void;
  onRefreshSnapshot: () => Promise<unknown>;
  toast: ToastFn;
}

export function OutlinerWorkspace({
  docId,
  docTitle,
  docKind,
  initialMarkdown = '',
  initialNodes,
  initialRefCounts,
  skipInitialFetch = false,
  isVirtualDoc = false,
  onMaterializeDoc,
  topics,
  notes,
  cards,
  onMarkdownSaved,
  onStartScopedReview,
  onOpenWhiteboard,
  onRefreshSnapshot,
  toast,
}: OutlinerWorkspaceProps) {
  const olCopy = useWorkspaceCopy().outliner;
  const pinboard = usePinboard();
  const [state, dispatch] = useReducer(outlinerReducer, undefined, () =>
    createInitialOutlinerState(
      docId,
      initialNodes && initialNodes.length > 0 ? initialNodes : parseMarkdownToOutliner(docId, initialMarkdown),
    ),
  );
  const [refCounts, setRefCounts] = useState<Record<string, number>>(() => initialRefCounts ?? {});
  const [blockRefHits, setBlockRefHits] = useState<OutlinerNode[]>([]);
  const [rowMenu, setRowMenu] = useState<{ item: OutlinerTreeItem; x: number; y: number } | null>(null);
  const saveTimerRef = useRef<number | null>(null);
  const hydratingRef = useRef(true);
  const ctrlCChordAtRef = useRef<number>(0);
  const initialMarkdownRef = useRef(initialMarkdown);
  initialMarkdownRef.current = initialMarkdown;
  const initialNodesRef = useRef(initialNodes);
  initialNodesRef.current = initialNodes;
  const initialRefCountsRef = useRef(initialRefCounts);
  initialRefCountsRef.current = initialRefCounts;
  const skipInitialFetchRef = useRef(skipInitialFetch);
  skipInitialFetchRef.current = skipInitialFetch;
  const activeDocIdRef = useRef(docId);
  activeDocIdRef.current = docId;

  const refreshRefCounts = useCallback(async (targetDocId: string) => {
    try {
      const counts = await api.getBlockRefCounts(targetDocId);
      if (activeDocIdRef.current === targetDocId) setRefCounts(counts);
    } catch {
      if (activeDocIdRef.current === targetDocId) setRefCounts({});
    }
  }, []);

  useEffect(() => {
    if (skipInitialFetchRef.current) {
      const preset = initialNodesRef.current;
      const nodes =
        preset && preset.length > 0
          ? preset
          : parseMarkdownToOutliner(docId, initialMarkdownRef.current);
      dispatch({ type: 'LOAD_NODES', docId, nodes });
      setRefCounts(initialRefCountsRef.current ?? {});
      hydratingRef.current = false;
      return;
    }
    let active = true;
    hydratingRef.current = true;
    void api
      .getOutlinerDoc(docId)
      .then((loaded) => {
        if (!active) return;
        const nodes =
          loaded.length > 0 ? loaded : parseMarkdownToOutliner(docId, initialMarkdownRef.current);
        dispatch({ type: 'LOAD_NODES', docId, nodes });
        hydratingRef.current = false;
        void refreshRefCounts(docId);
      })
      .catch(() => {
        if (!active) return;
        dispatch({
          type: 'LOAD_NODES',
          docId,
          nodes: parseMarkdownToOutliner(docId, initialMarkdownRef.current),
        });
        hydratingRef.current = false;
      });
    return () => {
      active = false;
    };
  }, [docId, refreshRefCounts]);

  const persistNodes = useCallback(
    async (nodesToSave: OutlinerNode[]) => {
      let targetDocId = docId;
      dispatch({ type: 'SET_SAVE_STATE', saveState: 'saving' });
      try {
        if (isVirtualDoc && onMaterializeDoc) {
          const realId = await onMaterializeDoc();
          if (!realId) {
            dispatch({ type: 'SET_SAVE_STATE', saveState: 'error' });
            return;
          }
          targetDocId = realId;
          activeDocIdRef.current = realId;
        }
        const normalizedNodes = nodesToSave.map((n) =>
          n.doc_id === targetDocId ? n : { ...n, doc_id: targetDocId },
        );
        const res = await api.saveOutlinerDoc(targetDocId, normalizedNodes);
        if (activeDocIdRef.current === targetDocId) {
          onMarkdownSaved?.(serializeOutlinerToMarkdown(res.nodes));
          dispatch({ type: 'SET_SAVE_STATE', saveState: 'saved' });
          void refreshRefCounts(targetDocId);
        }
        if (res.synced_cards_count > 0 || isVirtualDoc) void onRefreshSnapshot();
      } catch (err: unknown) {
        if (activeDocIdRef.current === targetDocId) {
          if (isOutlinerAuthError(err)) {
            dispatch({ type: 'SET_SAVE_STATE', saveState: 'idle' });
            return;
          }
          dispatch({ type: 'SET_SAVE_STATE', saveState: 'error' });
          toast(errorMessage(err, '保存大纲失败'), true);
        }
      }
    },
    [docId, isVirtualDoc, onMarkdownSaved, onMaterializeDoc, onRefreshSnapshot, refreshRefCounts, toast],
  );

  useEffect(() => {
    if (hydratingRef.current || state.saveState !== 'dirty') return;
    if (saveTimerRef.current !== null) window.clearTimeout(saveTimerRef.current);
    const snapshotNodes =
      state.viewMode === 'prose'
        ? parseMarkdownToOutliner(state.docId, state.proseDraft)
        : state.nodes;
    saveTimerRef.current = window.setTimeout(() => {
      saveTimerRef.current = null;
      void persistNodes(snapshotNodes);
    }, 650);
    return () => {
      if (saveTimerRef.current !== null) {
        window.clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
      }
    };
  }, [persistNodes, state.docId, state.nodes, state.proseDraft, state.saveState, state.viewMode]);

  useEffect(() => {
    if (!state.blockRefPicker) {
      setBlockRefHits([]);
      return;
    }
    const q = state.blockRefPicker.query.trim();
    const excludeId = state.blockRefPicker.nodeId;
    const localMatches = state.nodes
      .filter((n) => n.id !== excludeId && n.text.trim().length > 0 && (!q || n.text.toLowerCase().includes(q.toLowerCase())))
      .slice(0, 6);
    setBlockRefHits(localMatches);

    let active = true;
    const timer = window.setTimeout(() => {
      void api
        .searchOutlinerBlocks(q)
        .then((remote) => {
          if (!active) return;
          const seen = new Set(localMatches.map((m) => m.id));
          const merged = [...localMatches];
          for (const item of remote) {
            if (item.id === excludeId || seen.has(item.id) || !item.text.trim()) continue;
            seen.add(item.id);
            merged.push(item);
            if (merged.length >= 10) break;
          }
          setBlockRefHits(merged);
        })
        .catch(() => {});
    }, 120);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [state.blockRefPicker, state.nodes]);

  const visibleItems = useMemo(
    () => flattenVisibleOutliner(state.nodes, state.zoomRootId),
    [state.nodes, state.zoomRootId],
  );
  const breadcrumb = useMemo(
    () => getZoomBreadcrumb(state.nodes, state.zoomRootId),
    [state.nodes, state.zoomRootId],
  );
  const localBlocksById = useMemo(
    () => new Map(state.nodes.map((n) => [n.id, n])),
    [state.nodes],
  );
  const parentById = useMemo(
    () => new Map(state.nodes.map((n) => [n.id, n.parent_id])),
    [state.nodes],
  );
  const ancestorsOf = useCallback(
    (nodeId: string, depth: number): string[] => {
      const ids: string[] = [];
      let cur = parentById.get(nodeId) ?? null;
      while (cur && ids.length < depth) {
        ids.unshift(cur);
        cur = parentById.get(cur) ?? null;
      }
      return ids;
    },
    [parentById],
  );

  const detectedAttrs = useMemo(() => extractOutlinerAttributes(state.nodes), [state.nodes]);
  const roamNoteTemplates = useMemo(() => extractRoamTemplatesFromNotes(notes), [notes]);
  const templateMatches = useMemo(
    () =>
      state.templatePicker
        ? filterOutlinerTemplates(state.templatePicker.query, roamNoteTemplates)
        : [],
    [roamNoteTemplates, state.templatePicker],
  );

  const handleShiftPin = useCallback(
    (_nodeId: string, text: string) => {
      if (!pinboard?.enabled) return;
      const wikiTargets = extractWikiLinks(text);
      if (wikiTargets.length > 0) {
        const targetTitle = wikiTargets[0]!.toLowerCase();
        const hitNote = notes.find((n) => n.title.trim().toLowerCase() === targetTitle);
        if (hitNote) {
          pinboard.pinItem({ kind: 'note', id: hitNote.id }, hitNote.title);
          return;
        }
        const hitTopic = topics.find((t) => t.title.trim().toLowerCase() === targetTitle);
        if (hitTopic) {
          pinboard.pinItem({ kind: 'topic', id: hitTopic.id }, hitTopic.title);
          return;
        }
      }
      pinboard.pinItem({ kind: docKind, id: docId }, docTitle);
    },
    [docId, docKind, docTitle, notes, pinboard, topics],
  );

  const handleSendToWhiteboard = useCallback(
    async (nodeId: string, text: string) => {
      try {
        const res = await sendOutlinerItemToWhiteboard({
          text,
          docId,
          docKind,
          docTitle,
          blockId: nodeId,
        });
        toast(`已发送到白板「${res.boardTitle}」`, {
          action: onOpenWhiteboard
            ? { label: '打开白板', onClick: () => onOpenWhiteboard(res.boardId) }
            : undefined,
        });
      } catch (err: unknown) {
        toast(errorMessage(err, '发送到白板失败'), true);
      }
    },
    [docId, docKind, docTitle, onOpenWhiteboard, toast],
  );

  const handleOpenBlockRefs = useCallback(
    async (blockId: string) => {
      try {
        const summary = await api.getBlockRefs(blockId);
        if (summary.incoming.length === 0) {
          toast('当前块暂无其他引用处');
          return;
        }
        if (pinboard?.enabled) {
          const targets = summary.incoming.map((entry) => ({
            kind: entry.source_doc_kind,
            id: entry.source_doc_id,
          }));
          pinboard.pinBatch(targets);
          toast(`已在 Pinboard 打开 ${summary.incoming.length} 处块引用来源`);
        } else {
          toast(`此块被引用 ${summary.total_count} 次`);
        }
      } catch (err: unknown) {
        toast(errorMessage(err, '读取块引用列表失败'), true);
      }
    },
    [pinboard, toast],
  );

  const handleSyncAttrsToTagDb = useCallback(async () => {
    if (detectedAttrs.length === 0) return;
    try {
      const schemas = await api.listTagSchemas();
      const targetName = docKind === 'note' ? 'DailyMeta' : 'ReadingMeta';
      let schema = schemas.find((s) => s.tag_name.toLowerCase() === targetName.toLowerCase());
      if (!schema) {
        schema = await api.createTagSchema({
          tag_name: targetName,
          description: '从大纲 Key:: Val 属性自动同步的结构化标签表',
          columns: detectedAttrs.map((a) => ({
            key: a.key,
            label: a.key,
            type: 'text',
            is_card_back: a.hasCloze,
          })),
        });
      }
      const values: Record<string, string> = {};
      for (const a of detectedAttrs) values[a.key] = a.plainValue;
      await api.upsertTagRow(schema.id, { title: docTitle, entity_id: docId, values });
      toast(`已同步 ${detectedAttrs.length} 项属性到 #${schema.tag_name} 标签库`);
    } catch (err: unknown) {
      toast(errorMessage(err, '同步属性到标签库失败'), true);
    }
  }, [detectedAttrs, docId, docKind, docTitle, toast]);

  const handleReviewZoomBranch = useCallback(() => {
    if (!onStartScopedReview) return;
    const zoomNode = state.zoomRootId ? state.nodes.find((n) => n.id === state.zoomRootId) : null;
    const branchTitle = zoomNode ? truncate(zoomNode.text || docTitle, 32) : docTitle;
    const matched = matchBranchCards(state.nodes, state.zoomRootId, docId, cards);
    onStartScopedReview({
      id: state.zoomRootId ?? docId,
      title: branchTitle,
      kind: 'branch',
      cardIds: matched.map((c) => c.id),
      topicIds: docKind === 'topic' ? [docId] : undefined,
    });
  }, [cards, docId, docKind, docTitle, onStartScopedReview, state.nodes, state.zoomRootId]);

  const handleRowKeyCommand = useCallback(
    (e: KeyboardEvent<HTMLTextAreaElement>, nodeId: string, text: string) => {
      if (e.ctrlKey && !e.metaKey && !e.altKey) {
        const keyLower = e.key.toLowerCase();
        if (keyLower === 'c' && e.currentTarget.selectionStart === e.currentTarget.selectionEnd) {
          ctrlCChordAtRef.current = Date.now();
        } else if (keyLower === 'l' && Date.now() - ctrlCChordAtRef.current <= 1200) {
          e.preventDefault();
          ctrlCChordAtRef.current = 0;
          dispatch({ type: 'CYCLE_NAMESPACE_MODE' });
          toast('已切换命名空间路径显示模式 (Ctrl+C Ctrl+L)');
          return;
        } else if (e.key === ',') {
          e.preventDefault();
          dispatch({ type: 'CYCLE_BLOCK_VERSION', nodeId });
          toast('已切换块级多版本 (Ctrl+,)');
          return;
        }
      }

      if (state.blockRefPicker && state.blockRefPicker.nodeId === nodeId) {
        if (e.key === 'Escape') {
          e.preventDefault();
          dispatch({ type: 'CLOSE_BLOCK_REF_PICKER' });
          return;
        }
        if (e.key === 'Enter' && blockRefHits.length > 0) {
          e.preventDefault();
          dispatch({
            type: 'INSERT_BLOCK_REF',
            nodeId,
            targetBlockId: blockRefHits[0]!.id,
            asEmbed: e.shiftKey,
          });
          return;
        }
      }

      if (state.templatePicker && state.templatePicker.nodeId === nodeId) {
        if (e.key === 'Escape') {
          e.preventDefault();
          dispatch({ type: 'CLOSE_TEMPLATE_PICKER' });
          return;
        }
        if (e.key === 'Enter' && templateMatches.length > 0) {
          e.preventDefault();
          dispatch({ type: 'APPLY_TEMPLATE', nodeId, template: templateMatches[0]! });
          return;
        }
      }

      if (e.key === 'Escape') {
        e.preventDefault();
        dispatch({ type: 'STOP_EDIT_NODE' });
        return;
      }
      if (e.key === 'Tab') {
        e.preventDefault();
        dispatch({ type: e.shiftKey ? 'OUTDENT_NODE' : 'INDENT_NODE', nodeId });
      } else if (e.key === 'Enter') {
        e.preventDefault();
        dispatch({ type: 'INSERT_AFTER', nodeId });
      } else if (e.key === 'Backspace' && text.length === 0) {
        e.preventDefault();
        dispatch({ type: 'DELETE_EMPTY_NODE', nodeId });
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        if (e.altKey) dispatch({ type: 'MOVE_SIBLING', nodeId, delta: -1 });
        else dispatch({ type: 'MOVE_FOCUS', delta: -1 });
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        if (e.altKey) dispatch({ type: 'MOVE_SIBLING', nodeId, delta: 1 });
        else dispatch({ type: 'MOVE_FOCUS', delta: 1 });
      } else if ((e.metaKey || e.ctrlKey) && e.key === '.') {
        e.preventDefault();
        dispatch({ type: 'TOGGLE_COLLAPSE', nodeId });
      } else if (e.key === 'Escape' && state.zoomRootId) {
        e.preventDefault();
        const zoomNode = state.nodes.find((n) => n.id === state.zoomRootId);
        dispatch({ type: 'ZOOM_TO', nodeId: zoomNode?.parent_id ?? null });
      }
    },
    [blockRefHits, state.blockRefPicker, state.nodes, state.templatePicker, state.zoomRootId, templateMatches, toast],
  );

  const handleRowContextMenu = useCallback(
    (e: ReactMouseEvent<HTMLDivElement>, item: OutlinerTreeItem) => {
      if (shouldPreserveNativeContextMenuEvent(e, { container: e.currentTarget })) return;
      e.preventDefault();
      e.stopPropagation();
      dispatch({ type: 'FOCUS_NODE', nodeId: item.node.id });
      setRowMenu({ item, x: e.clientX, y: e.clientY });
    },
    [],
  );

  const rowMenuEntries = useMemo<ContextMenuEntry[]>(() => {
    if (!rowMenu) return [];
    const { item } = rowMenu;
    const node = item.node;
    const refCount = refCounts[node.id] ?? 0;
    const entries: ContextMenuEntry[] = [
      { kind: 'group', id: 'ol-edit-g', label: '编辑与聚焦' },
      { kind: 'item', id: 'ol-edit', label: '编辑此块', shortcut: 'E', action: () => dispatch({ type: 'START_EDIT_NODE', nodeId: node.id }) },
      { kind: 'item', id: 'ol-zoom', label: '聚焦此分支', action: () => dispatch({ type: 'ZOOM_TO', nodeId: node.id }) },
    ];
    if (item.hasChildren) {
      entries.push({
        kind: 'item',
        id: 'ol-collapse',
        label: node.collapsed ? '展开子节点' : '折叠子节点',
        action: () => dispatch({ type: 'TOGGLE_COLLAPSE', nodeId: node.id }),
      });
    }
    entries.push(
      { kind: 'sep', id: 'ol-sep-collab' },
      { kind: 'group', id: 'ol-collab-g', label: '协作与引用' },
      { kind: 'item', id: 'ol-wb', label: '发送到空间白板', action: () => void handleSendToWhiteboard(node.id, node.text) },
      { kind: 'item', id: 'ol-pin', label: '置顶到右侧分屏', action: () => handleShiftPin(node.id, node.text) },
    );
    if (refCount > 0) {
      entries.push({
        kind: 'item',
        id: 'ol-refs',
        label: `查看 ${refCount} 处块引用`,
        action: () => void handleOpenBlockRefs(node.id),
      });
    }
    return entries;
  }, [handleOpenBlockRefs, handleSendToWhiteboard, handleShiftPin, refCounts, rowMenu]);

  return (
    <section
      className={`ol-workspace ol-workspace-fluid${state.focusMode ? ' is-focus-mode' : ''}`}
      aria-label="双向大纲工作区"
    >
      <OutlinerToolbar
        docTitle={docTitle}
        breadcrumb={breadcrumb}
        zoomRootId={state.zoomRootId}
        viewMode={state.viewMode}
        hideViewModeToggle={docKind === 'topic'}
        focusMode={state.focusMode}
        saveState={state.saveState}
        isVirtualDoc={isVirtualDoc}
        attrCount={detectedAttrs.length}
        canUndo={state.undoStack.length > 0}
        canReviewBranch={Boolean(onStartScopedReview)}
        onZoomTo={(nodeId) => dispatch({ type: 'ZOOM_TO', nodeId })}
        onReviewBranch={handleReviewZoomBranch}
        onSyncAttrs={() => void handleSyncAttrsToTagDb()}
        onViewModeChange={(mode) => dispatch({ type: 'SET_VIEW_MODE', mode })}
        onToggleFocusMode={() => dispatch({ type: 'TOGGLE_FOCUS_MODE' })}
        onUndo={() => dispatch({ type: 'UNDO' })}
      />

      {state.viewMode === 'prose' ? (
        <div className="ol-prose-wrap">
          <textarea
            className="ol-prose-editor"
            value={state.proseDraft}
            aria-label="Markdown 长文编辑"
            placeholder="在此以标准 Markdown 书写，切回「大纲」模式无损保留层级缩进…"
            onChange={(e) => dispatch({ type: 'UPDATE_PROSE', markdown: e.target.value })}
          />
        </div>
      ) : (
        <div className="ol-tree" role="tree" aria-label="嵌套大纲节点列表">
          {visibleItems.map((item) => {
            const vTrack = state.blockVersions[item.node.id];
            const versionLabel = vTrack ? `v${vTrack.index + 1}/${vTrack.versions.length}` : null;
            return (
              <OutlinerRow
                key={item.node.id}
                item={item}
                ancestorIds={ancestorsOf(item.node.id, item.depth)}
                focused={state.focusedNodeId === item.node.id}
                editing={state.editingNodeId === item.node.id}
                focusMode={state.focusMode}
                namespaceMode={state.namespaceMode}
                refCount={refCounts[item.node.id] ?? 0}
                versionLabel={versionLabel}
                localBlocksById={localBlocksById}
                allNodes={state.nodes}
                onStartScopedReview={onStartScopedReview}
                onFocus={(id) => dispatch({ type: 'FOCUS_NODE', nodeId: id })}
                onStartEdit={(id) => dispatch({ type: 'START_EDIT_NODE', nodeId: id })}
                onStopEdit={() => dispatch({ type: 'STOP_EDIT_NODE' })}
                onChangeText={(nodeId, text, caretOffset) =>
                  dispatch({ type: 'UPDATE_TEXT', nodeId, text, caretOffset })
                }
                onKeyCommand={handleRowKeyCommand}
                onToggleCollapse={(nodeId) => dispatch({ type: 'TOGGLE_COLLAPSE', nodeId })}
                onZoom={(nodeId) => dispatch({ type: 'ZOOM_TO', nodeId })}
                onShiftPin={handleShiftPin}
                onSendToWhiteboard={(id, txt) => void handleSendToWhiteboard(id, txt)}
                onOpenBlockRefs={(blockId) => void handleOpenBlockRefs(blockId)}
                onContextMenuRow={handleRowContextMenu}
                onLocalBlockUpdated={(blockId, nextText) =>
                  dispatch({ type: 'UPDATE_TEXT', nodeId: blockId, text: nextText })
                }
                toast={toast}
              />
            );
          })}
        </div>
      )}

      {state.blockRefPicker !== null && (
        <div className="ol-template-pop" role="listbox" aria-label="块引用实时补全">
          <div className="ol-template-head">
            <Link2 size={12} strokeWidth={1.75} />
            <span>块引用补全（Enter 插入引用 · ⇧Enter 插入活嵌入 · Esc 关闭）</span>
          </div>
          {blockRefHits.length === 0 ? (
            <div className="ol-refs-empty">未找到匹配块，继续输入关键词…</div>
          ) : (
            blockRefHits.map((blk) => (
              <div key={blk.id} className="ol-blockref-opt-row">
                <button
                  type="button"
                  role="option"
                  className="ol-template-opt"
                  onClick={() =>
                    dispatch({
                      type: 'INSERT_BLOCK_REF',
                      nodeId: state.blockRefPicker!.nodeId,
                      targetBlockId: blk.id,
                    })
                  }
                >
                  <span>{truncate(blk.text, 56)}</span>
                  <span className="mono ol-template-meta">{blk.id.slice(-8)}</span>
                </button>
                <button
                  type="button"
                  className="ol-embed-insert-btn mono"
                  title="以活嵌入形式插入"
                  onClick={() =>
                    dispatch({
                      type: 'INSERT_BLOCK_REF',
                      nodeId: state.blockRefPicker!.nodeId,
                      targetBlockId: blk.id,
                      asEmbed: true,
                    })
                  }
                >
                  嵌入
                </button>
              </div>
            ))
          )}
        </div>
      )}

      {state.templatePicker !== null && templateMatches.length > 0 && (
        <div className="ol-template-pop" role="listbox" aria-label="模板选择">
          <div className="ol-template-head">
            <Sparkles size={12} strokeWidth={1.75} />
            <span>模板插槽（Enter 插入 · Esc 关闭）</span>
          </div>
          {templateMatches.map((tpl) => (
            <button
              key={tpl.id}
              type="button"
              role="option"
              className="ol-template-opt"
              onClick={() =>
                dispatch({
                  type: 'APPLY_TEMPLATE',
                  nodeId: state.templatePicker!.nodeId,
                  template: tpl,
                })
              }
            >
              <span>{tpl.label}</span>
              <span className="mono ol-template-meta">{tpl.lines.length} 行</span>
            </button>
          ))}
        </div>
      )}

      <ContextMenu
        open={Boolean(rowMenu)}
        x={rowMenu?.x ?? 0}
        y={rowMenu?.y ?? 0}
        entries={rowMenuEntries}
        ariaLabel="大纲块上下文菜单"
        onClose={() => setRowMenu(null)}
      />

      <footer className="ol-footer mono">
        <span>{olCopy.footerHint}</span>
        <span className="ol-footer-count tabular-nums">{olCopy.footerBlocks(state.nodes.length)}</span>
      </footer>
    </section>
  );
}
