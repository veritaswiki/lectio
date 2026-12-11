import { RotateCcw } from 'lucide-react';
import { lazy, Suspense, useRef } from 'react';
import type { AtomicNote, Card, RevisionEntityType, Topic, WorkspaceSnapshot } from '../../shared/types.ts';
import type { RecentVisitItem } from '../lib/moduleEnhancements.ts';
import type { ToastFn } from '../ui/Toast.tsx';
import type { PaletteTab } from './CommandPalette.tsx';
import type { UseAppCommandsOptions } from './useAppCommands.ts';
import type { LayoutConfig, LayoutPresetId } from './useLayoutConfig.ts';
import type { MarginTab, WorkspaceMode } from './workspaceTypes.ts';

interface ConnectedCommandPaletteProps {
  open: boolean;
  initialTab: PaletteTab;
  activeMode?: WorkspaceMode;
  onClose: () => void;
  onNavigate: (mode: WorkspaceMode) => void;
  commandOptions: UseAppCommandsOptions;
  recentVisits: readonly RecentVisitItem[];
  topics: readonly Topic[];
  notes: readonly AtomicNote[];
  cards: readonly Card[];
  onOpenTopic: (id: string) => void;
  onOpenNote: (id: string) => void;
  onOpenCard: (id: string) => void;
}

interface WorkspaceLayoutDialogProps {
  open: boolean;
  onClose: () => void;
  layout: LayoutConfig;
  onUpdateLayout: (patch: Partial<LayoutConfig>) => void;
  onReorderMarginTabs: (from: MarginTab, to: MarginTab) => void;
  onApplyPreset: (preset: LayoutPresetId) => void;
  onResetLayout: () => void;
  toast: ToastFn;
}

const loadCommandPalette = () =>
  Promise.all([import('./CommandPalette.tsx'), import('./useAppCommands.ts')]).then(
    ([{ CommandPalette }, { useAppCommands }]) => ({
      default: function ConnectedCommandPalette({
        commandOptions,
        ...paletteProps
      }: ConnectedCommandPaletteProps) {
        const commands = useAppCommands(commandOptions);
        return <CommandPalette {...paletteProps} commands={commands} />;
      },
    }),
  );
const loadWorkspaceLayoutDialog = () =>
  Promise.all([import('../ui/Dialog.tsx'), import('./WorkspaceLayoutPanel.tsx')]).then(
    ([{ Dialog }, { WorkspaceLayoutPanel }]) => ({
      default: function WorkspaceLayoutDialog({
        open,
        onClose,
        layout,
        onUpdateLayout,
        onReorderMarginTabs,
        onApplyPreset,
        onResetLayout,
        toast,
      }: WorkspaceLayoutDialogProps) {
        return (
          <Dialog
            open={open}
            title="自定义工作台布局"
            subtitle="研读栏支持按住标题栏自由拖拽停靠（左 / 右 / 底 / 悬浮），配置自动持久化到本地。"
            size="lg"
            onClose={onClose}
            footer={
              <>
                <button
                  type="button"
                  className="btn"
                  onClick={() => {
                    onResetLayout();
                    toast('已重置为默认无侧栏学习流布局');
                  }}
                >
                  <RotateCcw size={13} strokeWidth={1.75} /> 恢复默认布局
                </button>
                <button type="button" className="btn btn-solid" onClick={onClose}>
                  完成
                </button>
              </>
            }
          >
            <WorkspaceLayoutPanel
              compact
              layout={layout}
              onUpdate={onUpdateLayout}
              onReorderMarginTabs={onReorderMarginTabs}
              onApplyPreset={(preset) => {
                onApplyPreset(preset);
                toast('已切换工作区布局预设');
              }}
            />
          </Dialog>
        );
      },
    }),
  );
const loadQuickCaptureModal = () =>
  import('./QuickCaptureModal.tsx').then((m) => ({ default: m.QuickCaptureModal }));
const loadTrashDialog = () =>
  import('../features/system/TrashDialog.tsx').then((m) => ({ default: m.TrashDialog }));
const loadKnowledgeGraphModal = () =>
  import('../features/graph/KnowledgeGraphModal.tsx').then((m) => ({
    default: m.KnowledgeGraphModal,
  }));
const loadRevisionHistoryDialog = () =>
  import('../features/system/RevisionHistoryDialog.tsx').then((m) => ({
    default: m.RevisionHistoryDialog,
  }));

const CommandPalette = lazy(loadCommandPalette);
const WorkspaceLayoutDialog = lazy(loadWorkspaceLayoutDialog);
const QuickCaptureModal = lazy(loadQuickCaptureModal);
const TrashDialog = lazy(loadTrashDialog);
const KnowledgeGraphModal = lazy(loadKnowledgeGraphModal);
const RevisionHistoryDialog = lazy(loadRevisionHistoryDialog);

const prefetchedModals = new Set<string>();

function prefetchModalOnce(key: string, loader: () => Promise<unknown>): void {
  if (prefetchedModals.has(key)) return;
  prefetchedModals.add(key);
  void loader().catch(() => {
    prefetchedModals.delete(key);
  });
}

export function prefetchCommandPalette(): void {
  prefetchModalOnce('palette', loadCommandPalette);
}

export function prefetchQuickCaptureModal(): void {
  prefetchModalOnce('capture', loadQuickCaptureModal);
}

export function prefetchTrashDialog(): void {
  prefetchModalOnce('trash', loadTrashDialog);
}

export interface RevisionHistoryTarget {
  entityType: RevisionEntityType;
  entityId: string;
  title: string;
}

export interface AppModalsProps {
  customizerOpen: boolean;
  onCloseCustomizer: () => void;
  layout: LayoutConfig;
  onUpdateLayout: (patch: Partial<LayoutConfig>) => void;
  onReorderMarginTabs: (from: MarginTab, to: MarginTab) => void;
  onApplyPreset: (preset: LayoutPresetId) => void;
  onResetLayout: () => void;

  paletteOpen: boolean;
  paletteTab: PaletteTab;
  activeMode?: WorkspaceMode;
  onClosePalette: () => void;
  onNavigate: (mode: WorkspaceMode) => void;
  commandOptions: UseAppCommandsOptions;
  recentVisits: readonly RecentVisitItem[];
  onOpenTopic: (id: string) => void;
  onOpenNote: (id: string) => void;
  onOpenCard: (id: string) => void;

  captureOpen: boolean;
  onCloseCapture: () => void;
  topics: Topic[];
  activeHookTopicId: string | null;
  onRefreshSnapshot: () => Promise<unknown>;

  trashOpen: boolean;
  onCloseTrash: () => void;
  onApplySnapshot: (snap: WorkspaceSnapshot) => void;
  onUndo: () => Promise<void> | void;

  historyTarget: RevisionHistoryTarget | null;
  onCloseHistory: () => void;
  graphOpen: boolean;
  onCloseGraph: () => void;
  notes: AtomicNote[];
  cards: Card[];
  onOpenWhiteboard: (boardId: string) => void;

  toast: ToastFn;
}

export function AppModals({
  customizerOpen,
  onCloseCustomizer,
  layout,
  onUpdateLayout,
  onReorderMarginTabs,
  onApplyPreset,
  onResetLayout,
  paletteOpen,
  paletteTab,
  activeMode,
  onClosePalette,
  onNavigate,
  commandOptions,
  recentVisits,
  onOpenTopic,
  onOpenNote,
  onOpenCard,
  captureOpen,
  onCloseCapture,
  topics,
  activeHookTopicId,
  onRefreshSnapshot,
  trashOpen,
  onCloseTrash,
  onApplySnapshot,
  onUndo,
  historyTarget,
  onCloseHistory,
  graphOpen,
  onCloseGraph,
  notes,
  cards,
  onOpenWhiteboard,
  toast,
}: AppModalsProps) {
  const openedRef = useRef({
    customizer: false,
    palette: false,
    capture: false,
    trash: false,
    history: false,
    graph: false,
  });
  const lastHistoryTargetRef = useRef<RevisionHistoryTarget | null>(null);
  if (customizerOpen) openedRef.current.customizer = true;
  if (paletteOpen) openedRef.current.palette = true;
  if (captureOpen) openedRef.current.capture = true;
  if (trashOpen) openedRef.current.trash = true;
  if (graphOpen) openedRef.current.graph = true;
  if (historyTarget) {
    openedRef.current.history = true;
    lastHistoryTargetRef.current = historyTarget;
  }

  return (
    <>
      {openedRef.current.customizer && (
        <Suspense fallback={null}>
          <WorkspaceLayoutDialog
            open={customizerOpen}
            onClose={onCloseCustomizer}
            layout={layout}
            onUpdateLayout={onUpdateLayout}
            onReorderMarginTabs={onReorderMarginTabs}
            onApplyPreset={onApplyPreset}
            onResetLayout={onResetLayout}
            toast={toast}
          />
        </Suspense>
      )}

      {openedRef.current.palette && (
        <Suspense fallback={null}>
          <CommandPalette
            open={paletteOpen}
            initialTab={paletteTab}
            activeMode={activeMode}
            onClose={onClosePalette}
            onNavigate={onNavigate}
            commandOptions={commandOptions}
            recentVisits={recentVisits}
            topics={topics}
            notes={notes}
            cards={cards}
            onOpenTopic={onOpenTopic}
            onOpenNote={onOpenNote}
            onOpenCard={onOpenCard}
          />
        </Suspense>
      )}

      {openedRef.current.capture && (
        <Suspense fallback={null}>
          <QuickCaptureModal
            open={captureOpen}
            topics={topics}
            activeHookTopicId={activeHookTopicId}
            onClose={onCloseCapture}
            onMutated={onRefreshSnapshot}
            onOpenTopic={onOpenTopic}
            onOpenNote={onOpenNote}
            toast={toast}
          />
        </Suspense>
      )}

      {openedRef.current.trash && (
        <Suspense fallback={null}>
          <TrashDialog
            open={trashOpen}
            onClose={onCloseTrash}
            onRestored={onApplySnapshot}
            onMutated={onRefreshSnapshot}
            onUndo={onUndo}
            toast={toast}
          />
        </Suspense>
      )}

      {openedRef.current.history && lastHistoryTargetRef.current && (
        <Suspense fallback={null}>
          <RevisionHistoryDialog
            open={Boolean(historyTarget)}
            onClose={onCloseHistory}
            entityType={(historyTarget ?? lastHistoryTargetRef.current).entityType}
            entityId={(historyTarget ?? lastHistoryTargetRef.current).entityId}
            title={(historyTarget ?? lastHistoryTargetRef.current).title}
            onRestored={onApplySnapshot}
            onUndo={onUndo}
            toast={toast}
          />
        </Suspense>
      )}
      {openedRef.current.graph && (
        <Suspense fallback={null}>
          <KnowledgeGraphModal
            open={graphOpen}
            onClose={onCloseGraph}
            topics={topics}
            notes={notes}
            cards={cards}
            onOpenTopic={onOpenTopic}
            onOpenNote={onOpenNote}
            onOpenWhiteboard={onOpenWhiteboard}
            toast={toast}
          />
        </Suspense>
      )}
    </>
  );
}
