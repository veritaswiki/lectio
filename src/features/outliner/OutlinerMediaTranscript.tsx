import { Film, Headphones, Play } from 'lucide-react';
import { useMemo, useRef, useState } from 'react';
import {
  findNearestBlockForTimestamp,
  formatTimestamp,
  isSafeMediaUrl,
  parseInlineTimestamps,
} from '../../../shared/mediaSync.ts';
import type { OutlinerNode } from '../../../shared/types.ts';
import { truncate } from '../../ui/Formatters.ts';

export interface OutlinerMediaTranscriptProps {
  kind: 'video' | 'audio';
  url: string;
  childNodes: readonly OutlinerNode[];
  onFocusBlock?: (blockId: string) => void;
}

export function OutlinerMediaTranscript({
  kind,
  url,
  childNodes,
  onFocusBlock,
}: OutlinerMediaTranscriptProps) {
  const mediaRef = useRef<HTMLVideoElement | HTMLAudioElement | null>(null);
  const [currentSec, setCurrentSec] = useState(0);
  const safeUrl = useMemo(() => (isSafeMediaUrl(url) ? url.trim() : ''), [url]);

  const timestampedBlocks = useMemo(
    () =>
      childNodes
        .map((node) => ({
          node,
          timestamps: parseInlineTimestamps(node.text),
        }))
        .filter((entry) => entry.timestamps.length > 0),
    [childNodes],
  );

  const activeBlockId = useMemo(
    () => findNearestBlockForTimestamp(childNodes, currentSec),
    [childNodes, currentSec],
  );

  const seekTo = (sec: number, blockId?: string) => {
    setCurrentSec(sec);
    const el = mediaRef.current;
    if (el) {
      el.currentTime = sec;
      void el.play().catch(() => {});
    }
    if (blockId) onFocusBlock?.(blockId);
  };

  return (
    <div className="ol-widget-card ol-media-split" role="region" aria-label="音视频时间戳转录分栏">
      <div className="ol-media-pane">
        <div className="ol-widget-head">
          <span className="ol-widget-badge mono">
            {kind === 'video' ? <Film size={11} strokeWidth={1.75} /> : <Headphones size={11} strokeWidth={1.75} />}
            <span>{kind.toUpperCase()}</span>
          </span>
          <span className="ol-media-clock mono tabular-nums">{formatTimestamp(currentSec)}</span>
        </div>

        {safeUrl ? (
          kind === 'video' ? (
            <video
              ref={(node) => {
                mediaRef.current = node;
              }}
              className="ol-media-player"
              controls
              src={safeUrl}
              onTimeUpdate={(e) => setCurrentSec(e.currentTarget.currentTime)}
            />
          ) : (
            <audio
              ref={(node) => {
                mediaRef.current = node;
              }}
              className="ol-media-player"
              controls
              src={safeUrl}
              onTimeUpdate={(e) => setCurrentSec(e.currentTarget.currentTime)}
            />
          )
        ) : (
          <div className="ol-widget-empty">
            未绑定外部媒体 URL（可在子块中点击 [MM:SS] 时间戳进行离线联动跳转）
          </div>
        )}
      </div>

      <div className="ol-transcript-pane">
        <div className="ol-transcript-title mono">时间戳转录大纲 ({timestampedBlocks.length})</div>
        {timestampedBlocks.length === 0 ? (
          <div className="ol-widget-empty">在子块中输入 [00:15] 笔记内容 即可开启时间戳联动</div>
        ) : (
          <div className="ol-transcript-list">
            {timestampedBlocks.map(({ node, timestamps }) => {
              const isActive = activeBlockId === node.id;
              const firstTs = timestamps[0]!;
              return (
                <div
                  key={node.id}
                  className={`ol-transcript-row${isActive ? ' is-active-cue' : ''}`}
                >
                  <button
                    type="button"
                    className="ol-ts-chip mono tabular-nums"
                    onClick={() => seekTo(firstTs.sec, node.id)}
                    title={`跳转到 ${firstTs.label}`}
                  >
                    <Play size={10} strokeWidth={1.75} />
                    <span>{firstTs.label}</span>
                  </button>
                  <button
                    type="button"
                    className="ol-transcript-text"
                    onClick={() => seekTo(firstTs.sec, node.id)}
                  >
                    {truncate(node.text.replace(/\[\d{1,2}:\d{2}(?::\d{2})?\]/g, '').trim() || node.text, 96)}
                  </button>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
