import { Trash2 } from 'lucide-react';
import type { Topic, TopicStatus } from '../../shared/types.ts';
import { ConfirmDialog, Dialog, PromptDialog } from '../ui/Dialog.tsx';
import { errorMessage } from '../ui/Formatters.ts';
import type { ToastFn } from '../ui/Toast.tsx';
import { BranchStatsDialog } from './BranchStatsDialog.tsx';
import { ElementParametersDialog, type ElementParametersTarget } from './ElementParametersDialog.tsx';
import { MoveElementDialog, type MoveElementTarget } from './MoveElementDialog.tsx';
import type { LibraryNode } from './treeModel.ts';

export interface LibraryTreeDialogsProps {
  topics: Topic[];
  statsNode: LibraryNode | null;
  moveTarget: MoveElementTarget | null;
  paramsTarget: ElementParametersTarget | null;
  newDocParent: string | null | undefined;
  newFolderParent: string | null | undefined;
  priorityNode: LibraryNode | null;
  doneConfirmNode: LibraryNode | null;
  deleteCardNode: LibraryNode | null;
  deleteNode: LibraryNode | null;
  deleteHasDescendants: boolean;
  deleteBusy: boolean;
  onCloseStats: () => void;
  onCloseMove: () => void;
  onCloseParams: () => void;
  onCloseNewDoc: () => void;
  onCloseNewFolder: () => void;
  onClosePriority: () => void;
  onCloseDoneConfirm: () => void;
  onCloseDeleteCard: () => void;
  onCloseDeleteNode: () => void;
  onReviewBranch: (id: string, title: string) => void;
  onRandomTestBranch?: (id: string, title: string) => void;
  onRefreshTreeData: () => Promise<void>;
  onMoveFromDialog: (target: MoveElementTarget, destinationParentId: string | null) => Promise<void>;
  onCreateTopic: (input: {
    title: string;
    body: string;
    parent_id?: string | null;
    is_folder?: boolean;
    is_concept?: boolean;
  }) => Promise<Topic>;
  onOpenTopic: (topicId: string) => void;
  onExpandParent: (parentId: string) => void;
  onPatchTopic: (
    id: string,
    patch: { priority?: number; pinned?: number; is_concept?: number; status?: TopicStatus },
  ) => Promise<void>;
  onExecuteDone: (node: LibraryNode) => void;
  onExecuteDeleteCard: () => Promise<void>;
  onExecuteDeleteNode: (cascade: boolean) => Promise<void>;
  toast: ToastFn;
}

export function LibraryTreeDialogs({
  topics,
  statsNode,
  moveTarget,
  paramsTarget,
  newDocParent,
  newFolderParent,
  priorityNode,
  doneConfirmNode,
  deleteCardNode,
  deleteNode,
  deleteHasDescendants,
  deleteBusy,
  onCloseStats,
  onCloseMove,
  onCloseParams,
  onCloseNewDoc,
  onCloseNewFolder,
  onClosePriority,
  onCloseDoneConfirm,
  onCloseDeleteCard,
  onCloseDeleteNode,
  onReviewBranch,
  onRandomTestBranch,
  onRefreshTreeData,
  onMoveFromDialog,
  onCreateTopic,
  onOpenTopic,
  onExpandParent,
  onPatchTopic,
  onExecuteDone,
  onExecuteDeleteCard,
  onExecuteDeleteNode,
  toast,
}: LibraryTreeDialogsProps) {
  return (
    <>
      <BranchStatsDialog
        topicId={statsNode?.id ?? null}
        topicTitle={statsNode?.title}
        onClose={onCloseStats}
        onReviewBranch={onReviewBranch}
        onRandomTestBranch={onRandomTestBranch}
        onMutated={onRefreshTreeData}
        toast={toast}
      />

      <MoveElementDialog
        target={moveTarget}
        topics={topics}
        onMove={onMoveFromDialog}
        onClose={onCloseMove}
      />

      <ElementParametersDialog
        target={paramsTarget}
        topics={topics}
        onClose={onCloseParams}
        onMutated={onRefreshTreeData}
        toast={toast}
      />

      <PromptDialog
        open={newDocParent !== undefined}
        title="新建阅读文档"
        label="文档标题"
        placeholder="输入标题"
        confirmLabel="新建并打开"
        onClose={onCloseNewDoc}
        onSubmit={(title) => {
          const parentId = newDocParent ?? null;
          void onCreateTopic({ title, body: '', parent_id: parentId })
            .then((t) => {
              if (parentId) onExpandParent(parentId);
              onOpenTopic(t.id);
            })
            .catch((err) => toast(errorMessage(err, '创建失败'), true));
        }}
      />

      <PromptDialog
        open={newFolderParent !== undefined}
        title="新建文件夹"
        label="文件夹名称"
        placeholder="输入文件夹名"
        confirmLabel="创建"
        onClose={onCloseNewFolder}
        onSubmit={(title) => {
          const parentId = newFolderParent ?? null;
          void onCreateTopic({ title, body: '', parent_id: parentId, is_folder: true })
            .then(() => {
              if (parentId) onExpandParent(parentId);
            })
            .catch((err) => toast(errorMessage(err, '创建失败'), true));
        }}
      />

      <PromptDialog
        open={priorityNode !== null}
        title="调整优先级"
        subtitle="范围 0–100，数值越高越靠前"
        label="优先级"
        initial={priorityNode ? String(priorityNode.topic.priority) : '75'}
        confirmLabel="保存"
        onClose={onClosePriority}
        onSubmit={(val) => {
          if (!priorityNode) return;
          void onPatchTopic(priorityNode.id, {
            priority: Math.min(100, Math.max(0, Math.round(Number(val) || 75))),
          });
        }}
      />

      <ConfirmDialog
        open={doneConfirmNode !== null}
        title="消化清空这篇文档？"
        message={`将清空「${doneConfirmNode?.title ?? ''}」已消化的正文内容并移出待读队列。所有已摘录的子文档与卡片都会完整保留，事后也可通过撤销 (⌘Z) 恢复。`}
        confirmLabel="确认消化清空"
        danger
        onClose={onCloseDoneConfirm}
        onConfirm={() => {
          const target = doneConfirmNode;
          onCloseDoneConfirm();
          if (target) onExecuteDone(target);
        }}
      />

      <ConfirmDialog
        open={deleteCardNode !== null}
        title="删除这张卡片？"
        message={`卡片「${deleteCardNode?.title ?? ''}」将移入垃圾箱，随时可通过撤销或垃圾箱恢复。`}
        confirmLabel={deleteBusy ? '删除中…' : '删除卡片'}
        danger
        onClose={onCloseDeleteCard}
        onConfirm={() => void onExecuteDeleteCard()}
      />

      {deleteHasDescendants && deleteNode ? (
        <Dialog
          open
          onClose={onCloseDeleteNode}
          title={`删除「${deleteNode.title}」`}
          subtitle="该节点下包含子文档、子摘录或子文件夹"
          size="sm"
        >
          <div className="sm-params-body">
            <p className="muted-sm">
              你可以仅移除此节点并把下级内容上移至父级，或者 <strong>删除整个分支</strong> 一并移入垃圾箱。
            </p>
            <div className="sm-params-foot">
              <button
                type="button"
                className="btn btn-sm"
                disabled={deleteBusy}
                onClick={onCloseDeleteNode}
              >
                取消
              </button>
              <div className="sm-params-foot-right">
                <button
                  type="button"
                  className="btn btn-sm"
                  disabled={deleteBusy}
                  onClick={() => void onExecuteDeleteNode(false)}
                >
                  仅删本节点（子级上移）
                </button>
                <button
                  type="button"
                  className="btn btn-sm btn-danger-solid"
                  disabled={deleteBusy}
                  onClick={() => void onExecuteDeleteNode(true)}
                >
                  <Trash2 size={12} strokeWidth={1.75} />
                  <span>{deleteBusy ? '删除中…' : '删除整个分支'}</span>
                </button>
              </div>
            </div>
          </div>
        </Dialog>
      ) : (
        <ConfirmDialog
          open={deleteNode !== null}
          title={`删除「${deleteNode?.title ?? ''}」？`}
          message="该节点将移入垃圾箱，随时可通过撤销或垃圾箱恢复。"
          confirmLabel="删除"
          danger
          onClose={onCloseDeleteNode}
          onConfirm={() => void onExecuteDeleteNode(false)}
        />
      )}
    </>
  );
}
