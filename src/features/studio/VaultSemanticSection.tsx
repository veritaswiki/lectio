import { Link2, Sparkles } from 'lucide-react';
import { useCallback, useState } from 'react';
import type { SemanticInsightsPayload } from '../../../shared/types.ts';
import { api } from '../../api/client.ts';
import { errorMessage } from '../../ui/Formatters.ts';
import type { ToastFn } from '../../ui/Toast.tsx';

export interface VaultSemanticSectionProps {
  searchHitCls: string;
  onOpenTopic: (topicId: string) => void;
  onOpenNote: (noteId: string) => void;
  toast: ToastFn;
}

export function VaultSemanticSection({
  searchHitCls,
  onOpenTopic,
  onOpenNote,
  toast,
}: VaultSemanticSectionProps) {
  const [semanticInsights, setSemanticInsights] = useState<SemanticInsightsPayload | null>(null);
  const [semanticLoading, setSemanticLoading] = useState(false);

  const loadSemanticInsights = useCallback(async () => {
    setSemanticLoading(true);
    try {
      const data = await api.getSemanticInsights();
      setSemanticInsights(data);
    } catch (err) {
      toast(errorMessage(err, '扫描相似内容关联失败'), true);
    } finally {
      setSemanticLoading(false);
    }
  }, [toast]);

  return (
    <section className={`settings-subblock${searchHitCls}`} aria-label="相似内容关联推荐">
      <div className="settings-subblock-head">
        <div>
          <strong>相似内容关联推荐</strong>
          <small>自动找出主题相近、但尚未互相链接的文章与笔记，方便你用 [[双链]] 把它们串起来。</small>
        </div>
        <button
          type="button"
          className="btn btn-sm"
          disabled={semanticLoading}
          onClick={() => void loadSemanticInsights()}
        >
          <Sparkles size={13} strokeWidth={1.75} />
          <span>
            {semanticLoading ? '扫描中…' : semanticInsights ? '重新扫描' : '扫描相似内容'}
          </span>
        </button>
      </div>

      {semanticInsights &&
        (semanticInsights.concept_links.length === 0 ? (
          <div className="vault-empty">当前相关度较高的文章和笔记都已建立链接，暂无新的推荐。</div>
        ) : (
          <div className="settings-flat-list">
            {semanticInsights.concept_links.slice(0, 8).map((link) => (
              <div
                key={`${link.source_id}-${link.target_id}`}
                className="settings-flat-item"
              >
                <div className="settings-flat-item-main">
                  <div className="settings-flat-title-line">
                    <span className="settings-inline-meta mono">
                      {Math.round(link.similarity * 100)}%
                    </span>
                    <strong>{link.source_title}</strong>
                    <Link2 size={12} strokeWidth={1.75} />
                    <strong>{link.target_title}</strong>
                  </div>
                  {link.shared_terms.length > 0 && (
                    <div className="settings-inline-meta mono">
                      共同关键词：{link.shared_terms.slice(0, 6).join(' · ')}
                    </div>
                  )}
                </div>
                <div className="settings-flat-item-actions">
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() =>
                      void navigator.clipboard
                        ?.writeText(`[[${link.target_title}]]`)
                        .then(() => toast(`已复制双链 [[${link.target_title}]]`))
                    }
                  >
                    复制双链
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() =>
                      link.source_kind === 'note'
                        ? onOpenNote(link.source_id)
                        : onOpenTopic(link.source_id)
                    }
                  >
                    打开文章
                  </button>
                </div>
              </div>
            ))}
          </div>
        ))}
    </section>
  );
}
