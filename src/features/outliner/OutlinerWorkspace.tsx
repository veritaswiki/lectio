import { Sparkles } from 'lucide-react';
import {
  useCallback,
  useEffect,
  useMemo,
  useReducer,
  useRef,
  type KeyboardEvent,
} from 'react';
import {
  flattenVisibleOutliner,
  getZoomBreadcrumb,
  parseMarkdownToOutliner,
  serializeOutlinerToMarkdown,
} from '../../../shared/outliner.ts';
import { extractWikiLinks } from '../../../shared/parser.ts';
import type { AtomicNote, Card, OutlinerNode, Topic } from '../../../shared/types.ts';
import { api } from '../../api/client.ts';
import type { ReviewScope } from '../../app/workspaceTypes.ts';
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
import { filterOutlinerTemplates } from './outlinerTypes.ts';

export interface OutlinerWorkspaceProps {
  docId: string;
  docTitle: string;
  docKind: 'note' | 'topic';
  initialMarkdown?: string;
  topics: readonly Topic[];
  notes: readonly AtomicNote[];
  cards: readonly Card[];
  onMarkdownSaved?: (markdown: string) => void;
  onStartScopedReview?: (scope: ReviewScope) => void;
  onRefreshSnapshot: () => Promise<unknown>;
  toast: ToastFn;
}

export function OutlinerWorkspace({
  docId,
  docTitle,
  docKind,
  initialMarkdown = '',
  topics,
  notes,
  cards,
  onMarkdownSaved,
  onStartScopedReview,
  onRefreshSnapshot,
  toast,
}: OutlinerWorkspaceProps) {
  const pinboard = usePinboard();
  const [state, dispatch] = useReducer(outlinerReducer, undefined, () =>
    createInitialOutlinerState(docId, parseMarkdownToOutliner(docId, initialMarkdown)),
  );
  const saveTimerRef = useRef<number | null>(null);
  const hydratingRef = useRef(true);

  useEffect(() => {
    let active = true;
    hydratingRef.current = true;
    void api
      .getOutlinerDoc(docId)
      .then((loaded) => {
        if (!active) return;
        const nodes =
          loaded.length > 0 ? loaded : parseMarkdownToOutliner(docId, initialMarkdown);
        dispatch({ type: 'LOAD_NODES', docId, nodes });
        hydratingRef.current = false;
      })
      .catch(() => {
        if (!active) return;
        dispatch({
          type: 'LOAD_NODES',
          docId,
          nodes: parseMarkdownToOutliner(docId, initialMarkdown),
        });
        hydratingRef.current = false;
      });
    return () => {
      active = false;
    };
  }, [docId, initialMarkdown]);

  const persistNodes = useCallback(
    async (nodesToSave: OutlinerNode[]) => {
      dispatch({ type: 'SET_SAVE_STATE', saveState: 'saving' });
      try {
        const res = await api.saveOutlinerDoc(docId, nodesToSave);
        onMarkdownSaved?.(serializeOutlinerToMarkdown(res.nodes));
        dispatch({ type: 'SET_SAVE_STATE', saveState: 'saved' });
        if (res.synced_cards_count > 0) void onRefreshSnapshot();
      } catch (err: unknown) {
        dispatch({ type: 'SET_SAVE_STATE', saveState: 'error' });
        toast(errorMessage(err, '保存大纲失败'), true);
      }
    },
    [docId, onMarkdownSaved, onRefreshSnapshot, toast],
  );

  useEffect(() => {
    if (hydratingRef.current || state.saveState !== 'dirty') return;
    if (saveTimerRef.current !== null) window.clearTimeout(saveTimerRef.current);
    const snapshotNodes =
      state.viewMode === 'prose'
        ? parseMarkdownToOutliner(state.docId, state.proseDraft)
        : state.nodes;
    saveTimerRef.current = window.setTimeout(() => {
      void persistNodes(snapshotNodes);
    }, 650);
    return () => {
      if (saveTimerRef.current !== null) window.clearTimeout(saveTimerRef.current);
    };
  }, [persistNodes, state.docId, state.nodes, state.proseDraft, state.saveState, state.viewMode]);

  const visibleItems = useMemo(
    () => flattenVisibleOutliner(state.nodes, state.zoomRootId),
    [state.nodes, state.zoomRootId],
  );
  const breadcrumb = useMemo(
    () => getZoomBreadcrumb(state.nodes, state.zoomRootId),
    [state.nodes, state.zoomRootId],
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
  const templateMatches = useMemo(
    () => (state.templatePicker ? filterOutlinerTemplates(state.templatePicker.query) : []),
    [state.templatePicker],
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
    [state.nodes, state.templatePicker, state.zoomRootId, templateMatches],
  );

  return (
    <section
      className={`ol-workspace${state.focusMode ? ' is-focus-mode' : ''}`}
      aria-label="双向大纲工作区"
    >
      <OutlinerToolbar
        docTitle={docTitle}
        breadcrumb={breadcrumb}
        zoomRootId={state.zoomRootId}
        viewMode={state.viewMode}
        focusMode={state.focusMode}
        saveState={state.saveState}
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
          {visibleItems.map((item) => (
            <OutlinerRow
              key={item.node.id}
              item={item}
              ancestorIds={ancestorsOf(item.node.id, item.depth)}
              focused={state.focusedNodeId === item.node.id}
              focusMode={state.focusMode}
              onFocus={(id) => dispatch({ type: 'FOCUS_NODE', nodeId: id })}
              onChangeText={(nodeId, text, caretOffset) =>
                dispatch({ type: 'UPDATE_TEXT', nodeId, text, caretOffset })
              }
              onKeyCommand={handleRowKeyCommand}
              onToggleCollapse={(nodeId) => dispatch({ type: 'TOGGLE_COLLAPSE', nodeId })}
              onZoom={(nodeId) => dispatch({ type: 'ZOOM_TO', nodeId })}
              onShiftPin={handleShiftPin}
            />
          ))}
        </div>
      )}

      {state.templatePicker !== null && templateMatches.length > 0 && (
        <div className="ol-template-pop" role="listbox" aria-label="模板选择">
          <div className="ol-template-head">
            <Sparkles size={12} strokeWidth={1.75} />
            <span>键入 ;; 触发模板（Enter 插入 · Esc 关闭）</span>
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

      <footer className="ol-footer mono">
        <span>Tab / ⇧Tab 缩进 · Enter 新建 · ⌘. 折叠 · ⇧Click 置顶到 Pinboard · ;; 模板</span>
        <span className="ol-footer-count tabular-nums">{state.nodes.length} 块</span>
      </footer>
    </section>
  );
}
