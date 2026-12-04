/**
 * 数据安全域公共门面（快照引擎 / 全局撤销重做 / 回收站 / 实体版本历史）。
 * 保持向后兼容的统一导出契约，真实实现按无环 DAG 拆分于四个高内聚子模块：
 *   snapshotEngine -> undoService -> { trashService, revisionService } -> safetyService
 */

export {
  applyTableTransition,
  captureCardFullSnapshot,
  captureNoteFullSnapshot,
  captureRowsByColumn,
  captureSingleTableSnapshot,
  captureTopicScopeSnapshot,
  captureWikiLinks,
  createEmptySnapshot,
  mergeSnapshots,
  type RowRecord,
  type SnapshotTableName,
  type TableSnapshot,
} from './snapshotEngine.ts';

export {
  getUndoHistory,
  isUndoSuppressed,
  markTopReviewUndoJournalUndone,
  recordUndoAction,
  redoLastAction,
  undoLastAction,
  withUndoSuppressed,
  withUndoSuppressedAsync,
} from './undoService.ts';

export {
  countTrash,
  emptyTrash,
  insertTrashRecord,
  listTrash,
  purgeTrashItem,
  restoreTrashItem,
  softDeleteEntity,
} from './trashService.ts';

export {
  listRevisions,
  recordRevision,
  restoreRevision,
} from './revisionService.ts';
