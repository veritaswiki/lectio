import { lazy, Suspense, useRef } from 'react';
import type { Extract, Topic } from '../../../shared/types.ts';
import { api } from '../../api/client.ts';
import { ConfirmDialog, PromptDialog } from '../../ui/Dialog.tsx';
import { errorMessage } from '../../ui/Formatters.ts';
import type { ToastFn, ToastOptions } from '../../ui/Toast.tsx';

const BranchStatsDialog = lazy(() =>
  import('../../app/BranchStatsDialog.tsx').then((m) => ({ default: m.BranchStatsDialog })),
);
const ElementParametersDialog = lazy(() =>
  import('../../app/ElementParametersDialog.tsx').then((m) => ({
    default: m.ElementParametersDialog,
  })),
);
const ImageOcclusionDialog = lazy(() =>
  import('./ImageOcclusionDialog.tsx').then((m) => ({ default: m.ImageOcclusionDialog })),
);
const RsvpModal = lazy(() =>
  import('./RsvpModal.tsx').then((m) => ({ default: m.RsvpModal })),
);

export interface ReadingDialogsProps {
  topic: Topic | null;
  topics: Topic[];
  strippedProseText: string;

  annotateTarget: Extract | null;
  onCloseAnnotate: () => void;

  splitTarget: { text: string; blockIndex: number } | null;
  onCloseSplit: () => void;
  onBodyDraftChange: (nextBody: string) => void;
  onOpenTopic: (topicId: string) => void;

  deleteTarget: Extract | null;
  onCloseDelete: () => void;

  batchKnownTargets: string[] | null;
  onCloseBatchKnown: () => void;
  onExecuteBatchMarkKnown: (targets: string[]) => Promise<void> | void;

  confirmDoneOpen: boolean;
  onCloseConfirmDone: () => void;
  onConfirmDoneTopic: () => Promise<void> | void;

  occlusionOpen: boolean;
  onCloseOcclusion: () => void;

  rsvpOpen: boolean;
  onCloseRsvp: () => void;

  branchStatsOpen: boolean;
  onCloseBranchStats: () => void;
  onReviewBranch?: (topicId: string, title: string) => void;

  paramsOpen: boolean;
  onCloseParams: () => void;

  onRefreshSnapshot: () => Promise<unknown>;
  undoToastOpts: () => ToastOptions | undefined;
  toast: ToastFn;
}

export function ReadingDialogs({
  topic,
  topics,
  strippedProseText,
  annotateTarget,
  onCloseAnnotate,
  splitTarget,
  onCloseSplit,
  onBodyDraftChange,
  onOpenTopic,
  deleteTarget,
  onCloseDelete,
  batchKnownTargets,
  onCloseBatchKnown,
  onExecuteBatchMarkKnown,
  confirmDoneOpen,
  onCloseConfirmDone,
  onConfirmDoneTopic,
  occlusionOpen,
  onCloseOcclusion,
  rsvpOpen,
  onCloseRsvp,
  branchStatsOpen,
  onCloseBranchStats,
  onReviewBranch,
  paramsOpen,
  onCloseParams,
  onRefreshSnapshot,
  undoToastOpts,
  toast,
}: ReadingDialogsProps) {
  const lazyOpenedRef = useRef({
    occlusion: false,
    rsvp: false,
    branchStats: false,
    params: false,
  });
  if (occlusionOpen) lazyOpenedRef.current.occlusion = true;
  if (rsvpOpen) lazyOpenedRef.current.rsvp = true;
  if (branchStatsOpen) lazyOpenedRef.current.branchStats = true;
  if (paramsOpen) lazyOpenedRef.current.params = true;

  return (
    <>
      <PromptDialog
        open={annotateTarget !== null}
        title="添加摘录批注"
        subtitle="用自己的判断解释为什么留下这一句"
        label="批注内容"
        initial={annotateTarget?.note_annotation ?? ''}
        multiline
        confirmLabel="保存批注"
        onClose={onCloseAnnotate}
        onSubmit={(val) => {
          if (!annotateTarget) return;
          void api
            .updateExtract(annotateTarget.id, { note_annotation: val })
            .then(() => onRefreshSnapshot())
            .catch((err) => toast(errorMessage(err, '批注保存失败'), true));
        }}
      />

      <PromptDialog
        open={topic !== null && splitTarget !== null}
        title="拆分为独立阅读子文档"
        subtitle="所选正文将移入新建子文档，并在当前文档保留双链"
        label="子文档标题"
        initial={topic ? `${topic.title} · 拆节` : '拆节'}
        confirmLabel="确认拆分"
        onClose={onCloseSplit}
        onSubmit={(title) => {
          if (!topic || !splitTarget) return;
          void api
            .splitTopic(topic.id, {
              child_title: title,
              split_text: splitTarget.text,
              remove_from_parent: true,
            })
            .then(async (res) => {
              onBodyDraftChange(res.parent.body);
              await onRefreshSnapshot();
              toast(`已拆出子文档「${res.child.title}」`, undoToastOpts());
              onOpenTopic(res.child.id);
            })
            .catch((err) => toast(errorMessage(err, '拆分失败'), true));
        }}
      />

      <ConfirmDialog
        open={deleteTarget !== null}
        title="移除这条摘录？"
        message="原文与已生成的复习卡片均不受影响。"
        confirmLabel="移除"
        danger
        onClose={onCloseDelete}
        onConfirm={() => {
          if (!deleteTarget) return;
          void api
            .deleteExtract(deleteTarget.id)
            .then(async () => {
              await onRefreshSnapshot();
              toast('已移除该条摘录', undoToastOpts());
            })
            .catch((err) => toast(errorMessage(err, '移除失败'), true));
        }}
      />

      <ConfirmDialog
        open={batchKnownTargets !== null && topic !== null}
        title="批量标为已掌握？"
        message={`将本文剩余 ${batchKnownTargets?.length ?? 0} 个未见生词全部标为已掌握？之后可随时在词汇列表重新调整熟悉度。`}
        confirmLabel="全部标熟"
        onClose={onCloseBatchKnown}
        onConfirm={() => {
          const targets = batchKnownTargets;
          onCloseBatchKnown();
          if (targets) void onExecuteBatchMarkKnown(targets);
        }}
      />

      <ConfirmDialog
        open={confirmDoneOpen && topic !== null && !topic.is_folder}
        title="消化清空这篇文档？"
        message={`将清空「${topic?.title ?? ''}」已消化的正文内容并移出阅读队列。所有已摘录的子文档与卡片都会完整保留，事后也可通过撤销 (⌘Z) 恢复。`}
        confirmLabel="确认消化清空"
        danger
        onClose={onCloseConfirmDone}
        onConfirm={() => {
          void onConfirmDoneTopic();
        }}
      />

      {lazyOpenedRef.current.occlusion && (
        <Suspense fallback={null}>
          <ImageOcclusionDialog
            open={Boolean(topic && occlusionOpen)}
            topicId={topic?.id ?? null}
            defaultTitle={topic?.title ?? ''}
            onClose={onCloseOcclusion}
            onCreated={() => void onRefreshSnapshot()}
            toast={toast}
          />
        </Suspense>
      )}

      {lazyOpenedRef.current.rsvp && (
        <Suspense fallback={null}>
          <RsvpModal
            open={Boolean(topic && rsvpOpen)}
            title={topic?.title ?? ''}
            text={strippedProseText}
            onClose={onCloseRsvp}
          />
        </Suspense>
      )}

      {lazyOpenedRef.current.branchStats && (
        <Suspense fallback={null}>
          <BranchStatsDialog
            topicId={branchStatsOpen && topic ? topic.id : null}
            topicTitle={topic?.title}
            onClose={onCloseBranchStats}
            onReviewBranch={onReviewBranch}
            onMutated={onRefreshSnapshot}
            toast={toast}
          />
        </Suspense>
      )}

      {lazyOpenedRef.current.params && (
        <Suspense fallback={null}>
          <ElementParametersDialog
            target={paramsOpen && topic ? { kind: 'topic', topic } : null}
            topics={topics}
            onClose={onCloseParams}
            onMutated={onRefreshSnapshot}
            toast={toast}
          />
        </Suspense>
      )}
    </>
  );
}
