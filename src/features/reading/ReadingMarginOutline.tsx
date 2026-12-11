import { useMemo } from 'react';
import { findActiveOutlineBlockIndex } from './readingMarginHelpers.ts';

export interface ReadingMarginOutlineProps {
  sections: readonly {
    blockIndex: number;
    level: 1 | 2 | 3;
    number: string;
    title: string;
  }[];
  currentBlock: number;
  onJumpToBlock: (idx: number) => void;
}

export function ReadingMarginOutline({
  sections,
  currentBlock,
  onJumpToBlock,
}: ReadingMarginOutlineProps) {
  const activeBlock = useMemo(
    () => findActiveOutlineBlockIndex(sections, currentBlock),
    [sections, currentBlock],
  );

  return (
    <div className="margin-pane">
      {sections.length === 0 ? (
        <div className="margin-empty">
          <strong>本文暂无标题大纲</strong>
          <p>在任意段落输入 # / ## / ### 或使用 / 斜杠菜单插入标题即可生成结构大纲。</p>
        </div>
      ) : (
        <nav className="outline-nav" aria-label="文章章节大纲">
          {sections.map((sec) => (
            <button
              key={sec.blockIndex}
              type="button"
              className={`outline-item level-${sec.level}${sec.blockIndex === activeBlock ? ' is-active' : ''}`}
              onClick={() => onJumpToBlock(sec.blockIndex)}
            >
              <span className="outline-num mono">{sec.number}</span>
              <span className="outline-title">{sec.title}</span>
            </button>
          ))}
        </nav>
      )}
    </div>
  );
}
