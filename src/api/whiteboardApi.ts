import type {
  WhiteboardBatchRequest,
  WhiteboardDetail,
  WhiteboardItemKind,
  WhiteboardRefSummary,
  WhiteboardSummary,
} from '../../shared/types.ts';
import { deleteRequest, patchJson, postJson, request } from './http.ts';

export const whiteboardApi = {
  listWhiteboards: () => request<{ boards: WhiteboardSummary[] }>('/api/whiteboards'),

  getWhiteboard: (boardId: string) =>
    request<WhiteboardDetail>(`/api/whiteboards/${encodeURIComponent(boardId)}`),

  createWhiteboard: (input: { title: string; parent_id?: string | null }) =>
    postJson<WhiteboardDetail>('/api/whiteboards', input),

  updateWhiteboard: (
    boardId: string,
    patch: {
      title?: string;
      parent_id?: string | null;
      viewport_x?: number;
      viewport_y?: number;
      viewport_zoom?: number;
    },
  ) => patchJson<WhiteboardSummary>(`/api/whiteboards/${encodeURIComponent(boardId)}`, patch),

  deleteWhiteboard: (boardId: string) =>
    deleteRequest<{ deleted: boolean; id: string }>(`/api/whiteboards/${encodeURIComponent(boardId)}`),

  applyWhiteboardBatch: (boardId: string, batch: WhiteboardBatchRequest) =>
    postJson<WhiteboardDetail>(`/api/whiteboards/${encodeURIComponent(boardId)}/batch`, batch),

  listWhiteboardsForRef: (kind: WhiteboardItemKind, refId: string) =>
    request<{ boards: WhiteboardRefSummary[] }>(
      `/api/whiteboards/by-ref?kind=${encodeURIComponent(kind)}&ref_id=${encodeURIComponent(refId)}`,
    ),
};
