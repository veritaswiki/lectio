import { BookMarked, Plus, Search } from 'lucide-react';
import { useMemo, useState } from 'react';
import type { Card, Extract, RevisionEntityType, Topic, TopicStatus } from '../../../shared/types.ts';
import { LibraryTree } from '../../app/LibraryTree.tsx';
import type { CardOpenMode } from '../../app/workspaceTypes.ts';
import { PromptDialog } from '../../ui/Dialog.tsx';
import { errorMessage, fmtCompactCount, fmtDue } from '../../ui/Formatters.ts';
import type { ToastFn } from '../../ui/Toast.tsx';

export type LibraryViewTab = 'tree' | 'queue';

export interface LibraryPanelProps {
  topics: Topic[];
  extracts?: readonly Extract[];
  cards?: Card[];
  queue: Topic[];
  activeTopicId: string | null;
  activeCardId?: string | null;
  activeHookTopicId?: string | null;
  onOpenTopic: (topicId: string) => void;
  onSelectCard?: (cardId: string, initialMode?: CardOpenMode) => void;
  onPracticeCard?: (card: Card) => void;
  onOpenHistory?: (entityType: RevisionEntityType, entityId: string, title: string) => void;
  onUndo?: () => Promise<void> | void;
  onRefreshSnapshot?: () => Promise<unknown>;
  onRefreshCards?: () => Promise<unknown>;
  onCreateTopic: (input: {
    title: string;
    body: string;
    parent_id?: string | null;
    is_folder?: boolean;
    is_concept?: boolean;
  }) => Promise<Topic>;
  onMoveTopic: (
    id: string,
    parentId: string | null,
    placement?: { beforeId?: string | null; afterId?: string | null },
  ) => Promise<void>;
  onRenameTopic: (id: string, title: string) => Promise<void>;
  onPatchTopic: (
    id: string,
    patch: { priority?: number; pinned?: number; is_concept?: number; status?: TopicStatus },
  ) => Promise<void>;
  onDuplicateTopic?: (id: string, asChild?: boolean) => Promise<Topic>;
  onSetHookTopic?: (topicId: string | null) => Promise<void>;
  onDeleteTopic: (id: string, opts?: { cascade?: boolean }) => Promise<void>;
  onReviewBranch: (id: string, title: string) => void;
  onRandomTestBranch?: (id: string, title: string) => void;
  toast: ToastFn;
}

export function LibraryPanel({
  topics,
  extracts,
  cards,
  queue,
  activeTopicId,
  activeCardId = null,
  activeHookTopicId = null,
  onOpenTopic,
  onSelectCard,
  onPracticeCard,
  onOpenHistory,
  onUndo,
  onRefreshSnapshot,
  onRefreshCards,
  onCreateTopic,
  onMoveTopic,
  onRenameTopic,
  onPatchTopic,
  onDuplicateTopic,
  onSetHookTopic,
  onDeleteTopic,
  onReviewBranch,
  onRandomTestBranch,
  toast,
}: LibraryPanelProps) {
  const [libraryTab, setLibraryTab] = useState<LibraryViewTab>('tree');
  const [toolsOpen, setToolsOpen] = useState(false);
  const [newDocPrompt, setNewDocPrompt] = useState(false);

  const activeHookTopic = useMemo(
    () => (activeHookTopicId ? topics.find((t) => t.id === activeHookTopicId) ?? null : null),
    [activeHookTopicId, topics],
  );

  return (
    <>
      <div className="library-panel" aria-label="资料库">
        <div className="lib-tabs-bar">
          <div className="lib-tabs" role="tablist" aria-label="资料库视图">
            <button
              type="button"
              role="tab"
              aria-selected={libraryTab === 'tree'}
              className={`lib-tab${libraryTab === 'tree' ? ' is-active' : ''}`}
              onClick={() => setLibraryTab('tree')}
            >
              全部
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={libraryTab === 'queue'}
              className={`lib-tab${libraryTab === 'queue' ? ' is-active' : ''}`}
              onClick={() => setLibraryTab('queue')}
            >
              待读
              {queue.length > 0 && (
                <span className="lib-tab-num num">{fmtCompactCount(queue.length)}</span>
              )}
            </button>
          </div>

          <div className="sidebar-sec-actions">
            <button
              type="button"
              className={`sidebar-mini-btn${toolsOpen ? ' is-on' : ''}`}
              title="搜索与排序"
              aria-label="切换目录搜索与排序"
              aria-pressed={toolsOpen}
              onClick={() => {
                if (libraryTab !== 'tree') setLibraryTab('tree');
                setToolsOpen((v) => !v);
              }}
            >
              <Search size={13} strokeWidth={1.75} />
            </button>
            <button
              type="button"
              className="sidebar-mini-btn"
              title={
                activeHookTopic
                  ? `新建阅读文档（将放入「${activeHookTopic.title}」）`
                  : '新建阅读文档'
              }
              aria-label="新建阅读文档"
              onClick={() => setNewDocPrompt(true)}
            >
              <Plus size={14} strokeWidth={1.75} />
            </button>
          </div>
        </div>

        {libraryTab === 'queue' ? (
          <div className="queue-list">
            {queue.length === 0 ? (
              <div className="tree-empty">今日待读文章已清空</div>
            ) : (
              <>
                <div className="queue-summary num">
                  <BookMarked size={12} strokeWidth={1.75} />
                  <span>待读 {fmtCompactCount(queue.length)} 篇</span>
                </div>
                {queue.map((t) => (
                  <button
                    key={t.id}
                    type="button"
                    className={`queue-row${t.id === activeTopicId ? ' is-active' : ''}`}
                    onClick={() => onOpenTopic(t.id)}
                  >
                    <span className="queue-title">{t.title}</span>
                    <span className="queue-meta num">{fmtDue(t.due_at)}</span>
                  </button>
                ))}
              </>
            )}
          </div>
        ) : (
          <LibraryTree
            topics={topics}
            extracts={extracts}
            cards={cards}
            activeTopicId={activeTopicId}
            activeCardId={activeCardId}
            activeHookTopicId={activeHookTopicId}
            toolsOpen={toolsOpen}
            onOpenTopic={onOpenTopic}
            onSelectCard={onSelectCard}
            onPracticeCard={onPracticeCard}
            onOpenHistory={onOpenHistory}
            onUndo={onUndo}
            onRefreshSnapshot={onRefreshSnapshot}
            onRefreshCards={onRefreshCards}
            onCreateTopic={onCreateTopic}
            onMoveTopic={onMoveTopic}
            onRenameTopic={onRenameTopic}
            onPatchTopic={onPatchTopic}
            onDuplicateTopic={onDuplicateTopic}
            onSetHookTopic={onSetHookTopic}
            onDeleteTopic={onDeleteTopic}
            onReviewBranch={onReviewBranch}
            onRandomTestBranch={onRandomTestBranch}
            toast={toast}
          />
        )}
      </div>

      <PromptDialog
        open={newDocPrompt}
        title="新建阅读文档"
        subtitle={
          activeHookTopic ? `将存放于「${activeHookTopic.title}」` : '创建于资料库根目录'
        }
        label="文档标题"
        placeholder="输入文章或章节标题…"
        confirmLabel="创建并打开"
        onClose={() => setNewDocPrompt(false)}
        onSubmit={(title) => {
          setNewDocPrompt(false);
          void onCreateTopic({
            title,
            body: `# ${title}\n\n在此开始写作或粘贴阅读材料…`,
            parent_id: activeHookTopic?.id ?? null,
          })
            .then((created) => {
              onOpenTopic(created.id);
              toast(
                activeHookTopic
                  ? `已放入「${activeHookTopic.title}」并打开`
                  : `已创建文档「${created.title}」`,
              );
            })
            .catch((err: unknown) => {
              toast(errorMessage(err, '创建文档失败'), true);
            });
        }}
      />
    </>
  );
}
