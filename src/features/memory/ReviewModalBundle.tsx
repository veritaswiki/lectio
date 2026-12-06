import { lazy, Suspense, useRef, useState } from 'react';
import type { QueueFormationStrategy } from '../../../shared/miniSystem.ts';
import type { Card, Topic } from '../../../shared/types.ts';
import {
  ElementParametersDialog,
  type ElementParametersTarget,
} from '../../app/ElementParametersDialog.tsx';
import { MoveElementDialog, type MoveElementTarget } from '../../app/MoveElementDialog.tsx';
import { ConfirmDialog } from '../../ui/Dialog.tsx';
import type { ToastFn } from '../../ui/Toast.tsx';
import { QueueFormationDialog } from './QueueFormationDialog.tsx';
import type { FormationDialogState } from './reviewUtils.ts';

const LeechTriageDialog = lazy(() =>
  import('./LeechTriageDialog.tsx').then((m) => ({ default: m.LeechTriageDialog })),
);
const CardEditDialog = lazy(() =>
  import('./CardEditDialog.tsx').then((m) => ({ default: m.CardEditDialog })),
);

export function useReviewDialogState() {
  const [formationDialog, setFormationDialog] = useState<FormationDialogState>({
    open: false,
    tab: 'formation',
  });
  const [paramsTarget, setParamsTarget] = useState<ElementParametersTarget | null>(null);
  const [moveTarget, setMoveTarget] = useState<MoveElementTarget | null>(null);
  const [editingCard, setEditingCard] = useState<Card | null>(null);
  const [triageCard, setTriageCard] = useState<Card | null>(null);
  const [confirmResetOpen, setConfirmResetOpen] = useState(false);
  const [confirmCutDrillsOpen, setConfirmCutDrillsOpen] = useState(false);
  const [confirmDoneTopic, setConfirmDoneTopic] = useState<Topic | null>(null);
  const [customScheduleDays, setCustomScheduleDays] = useState(7);

  return {
    formationDialog,
    setFormationDialog,
    paramsTarget,
    setParamsTarget,
    moveTarget,
    setMoveTarget,
    editingCard,
    setEditingCard,
    triageCard,
    setTriageCard,
    confirmResetOpen,
    setConfirmResetOpen,
    confirmCutDrillsOpen,
    setConfirmCutDrillsOpen,
    confirmDoneTopic,
    setConfirmDoneTopic,
    customScheduleDays,
    setCustomScheduleDays,
  };
}

export type ReviewDialogState = ReturnType<typeof useReviewDialogState>;

export interface ReviewModalBundleProps {
  dialogs: ReviewDialogState;
  baseQueue: Card[];
  topics: Topic[];
  formationStrategy: QueueFormationStrategy;
  snoozing: boolean;
  sessionDrillCount: number;
  onChangeStrategy: (next: QueueFormationStrategy) => void;
  onJumpToCard: (card: Card) => void;
  onExecuteMercySpread: (days: number) => Promise<void>;
  onParamsMutated: () => Promise<void>;
  onMoveElement: (target: MoveElementTarget, destinationParentId: string | null) => Promise<void>;
  onCardEdited: (updated: Card) => void;
  onTriageResolved: () => Promise<void>;
  onConfirmReset: () => Promise<void>;
  onConfirmCutDrills: () => void;
  onConfirmDoneTopic: (topic: Topic) => Promise<void>;
  toast: ToastFn;
}

export function ReviewModalBundle({
  dialogs,
  baseQueue,
  topics,
  formationStrategy,
  snoozing,
  sessionDrillCount,
  onChangeStrategy,
  onJumpToCard,
  onExecuteMercySpread,
  onParamsMutated,
  onMoveElement,
  onCardEdited,
  onTriageResolved,
  onConfirmReset,
  onConfirmCutDrills,
  onConfirmDoneTopic,
  toast,
}: ReviewModalBundleProps) {
  const {
    formationDialog,
    setFormationDialog,
    paramsTarget,
    setParamsTarget,
    moveTarget,
    setMoveTarget,
    editingCard,
    setEditingCard,
    triageCard,
    setTriageCard,
    confirmResetOpen,
    setConfirmResetOpen,
    confirmCutDrillsOpen,
    setConfirmCutDrillsOpen,
    confirmDoneTopic,
    setConfirmDoneTopic,
  } = dialogs;

  const editDialogOpenedRef = useRef(false);
  if (editingCard) editDialogOpenedRef.current = true;
  const triageDialogOpenedRef = useRef(false);
  if (triageCard) triageDialogOpenedRef.current = true;

  return (
    <>
      <QueueFormationDialog
        open={formationDialog.open}
        initialTab={formationDialog.tab}
        cards={baseQueue}
        topics={topics}
        strategy={formationStrategy}
        mercyBusy={snoozing}
        onChangeStrategy={onChangeStrategy}
        onJumpToCard={onJumpToCard}
        onExecuteMercySpread={onExecuteMercySpread}
        onClose={() => setFormationDialog((prev) => ({ ...prev, open: false }))}
      />

      <ElementParametersDialog
        target={paramsTarget}
        topics={topics}
        onClose={() => setParamsTarget(null)}
        onMutated={onParamsMutated}
        toast={toast}
      />

      <MoveElementDialog
        target={moveTarget}
        topics={topics}
        onMove={onMoveElement}
        onClose={() => setMoveTarget(null)}
      />

      {editDialogOpenedRef.current && (
        <Suspense fallback={null}>
          <CardEditDialog
            card={editingCard}
            onClose={() => setEditingCard(null)}
            onSaved={onCardEdited}
            toast={toast}
          />
        </Suspense>
      )}

      {triageDialogOpenedRef.current && (
        <Suspense fallback={null}>
          <LeechTriageDialog
            card={triageCard}
            onClose={() => setTriageCard(null)}
            onResolved={onTriageResolved}
            toast={toast}
          />
        </Suspense>
      )}

      <ConfirmDialog
        open={confirmResetOpen}
        danger
        title="重置此卡片的记忆履历？"
        confirmLabel="确认重置"
        message="将清空此卡片的全部复习稳定度与间隔记录，使其重新作为新卡开始学习。"
        onConfirm={onConfirmReset}
        onClose={() => setConfirmResetOpen(false)}
      />

      <ConfirmDialog
        open={confirmCutDrillsOpen}
        danger
        title="清空本轮错题巩固队列？"
        confirmLabel="确认清空"
        message={
          <>
            将清空当前 <strong>{sessionDrillCount}</strong> 张待巩固错题并返回实时记忆流（不会影响卡片的长期记忆调度记录）。
          </>
        }
        onConfirm={onConfirmCutDrills}
        onClose={() => setConfirmCutDrillsOpen(false)}
      />

      <ConfirmDialog
        open={Boolean(confirmDoneTopic)}
        danger
        title="清空已消化正文并移出队列？"
        confirmLabel="确认消化清空"
        message={
          confirmDoneTopic
            ? `将清空「${confirmDoneTopic.title}」的原文正文并将其移出阅读队列；其下级摘录与卡片会完整保留。操作后可通过 ⌘Z 撤销。`
            : ''
        }
        onConfirm={async () => {
          if (confirmDoneTopic) {
            await onConfirmDoneTopic(confirmDoneTopic);
          }
        }}
        onClose={() => setConfirmDoneTopic(null)}
      />
    </>
  );
}
