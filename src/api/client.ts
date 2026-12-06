import type { AssetUpload, SavedAsset, TopicPatch } from '../../shared/types.ts';
import { authAdminApi } from './authAdminApi.ts';
import { contentApi } from './contentApi.ts';
import { ApiHttpError, assetUrl, setUnauthorizedHandler } from './http.ts';
import { memoryApi } from './memoryApi.ts';
import { systemApi } from './systemApi.ts';
import { vocabApi } from './vocabApi.ts';
import { whiteboardApi } from './whiteboardApi.ts';

export type { AssetUpload, SavedAsset, TopicPatch };
export { ApiHttpError, assetUrl, setUnauthorizedHandler };

export const api = {
  ...contentApi,
  ...memoryApi,
  ...vocabApi,
  ...authAdminApi,
  ...systemApi,
  ...whiteboardApi,
};
