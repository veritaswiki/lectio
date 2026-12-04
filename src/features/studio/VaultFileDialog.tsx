import { ArrowUpRight, Check, Copy, FileText } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import type { VaultFileNode, VaultFilePreview } from '../../../shared/vaultTypes.ts';
import { api } from '../../api/client.ts';
import { Dialog } from '../../ui/Dialog.tsx';
import { errorMessage, fmtAgo, fmtBytes } from '../../ui/Formatters.ts';
import type { ToastFn } from '../../ui/Toast.tsx';

export interface VaultFileDialogProps {
  file: VaultFileNode | null;
  onClose: () => void;
  onOpenTopic?: (topicId: string) => void;
  onOpenNote?: (noteId: string) => void;
  toast: ToastFn;
}

function tierBadgeClass(tier: VaultFileNode['tier']): string {
  if (tier === 'L0' || tier === 'SCHEMA') return 'pill-topic';
  if (tier === 'L1') return 'pill-note';
  if (tier === 'RAW' || tier === 'LOG') return 'pill-card';
  return '';
}

export function VaultFileDialog({
  file,
  onClose,
  onOpenTopic,
  onOpenNote,
  toast,
}: VaultFileDialogProps) {
  const [preview, setPreview] = useState<VaultFilePreview | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState<'path' | 'content' | null>(null);

  useEffect(() => {
    if (!file) {
      setPreview(null);
      setError(null);
      setCopied(null);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setError(null);
    setPreview(null);
    void api
      .getVaultFile(file.rel_path)
      .then((res) => {
        if (!cancelled) setPreview(res);
      })
      .catch((err) => {
        if (!cancelled) setError(errorMessage(err, '读取 Vault 文件失败'));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [file]);

  const copyText = useCallback(
    async (kind: 'path' | 'content', text: string) => {
      try {
        await navigator.clipboard.writeText(text);
        setCopied(kind);
        toast(kind === 'path' ? '已复制相对路径' : '已复制文件内容');
        window.setTimeout(() => {
          setCopied((prev) => (prev === kind ? null : prev));
        }, 1600);
      } catch {
        toast('剪贴板写入失败', true);
      }
    },
    [toast],
  );

  const canJumpTopic =
    Boolean(file?.entity_id) &&
    (file?.kind === 'reading' || file?.kind === 'inbox') &&
    Boolean(onOpenTopic);
  const canJumpNote = Boolean(file?.entity_id) && file?.kind === 'note' && Boolean(onOpenNote);

  return (
    <Dialog
      open={Boolean(file)}
      title={preview?.title || file?.title || 'Vault 文件预览'}
      subtitle={file?.rel_path}
      size="lg"
      onClose={onClose}
      footer={
        <>
          {file && (
            <button
              type="button"
              className="btn"
              onClick={() => void copyText('path', file.rel_path)}
            >
              {copied === 'path' ? <Check size={14} /> : <Copy size={14} />}
              复制路径
            </button>
          )}
          {preview && (
            <button
              type="button"
              className="btn"
              onClick={() => void copyText('content', preview.content)}
            >
              {copied === 'content' ? <Check size={14} /> : <Copy size={14} />}
              复制内容
            </button>
          )}
          {canJumpTopic && file?.entity_id && (
            <button
              type="button"
              className="btn btn-solid"
              onClick={() => {
                onOpenTopic?.(file.entity_id!);
                onClose();
              }}
            >
              打开阅读原文 <ArrowUpRight size={14} />
            </button>
          )}
          {canJumpNote && file?.entity_id && (
            <button
              type="button"
              className="btn btn-solid"
              onClick={() => {
                onOpenNote?.(file.entity_id!);
                onClose();
              }}
            >
              打开原子笔记 <ArrowUpRight size={14} />
            </button>
          )}
          <button type="button" className="btn" onClick={onClose}>
            关闭
          </button>
        </>
      }
    >
      {file && (
        <div className="vault-dialog-meta">
          <span className={`vault-tier-cell mono ${tierBadgeClass(file.tier)}`}>{file.tier}</span>
          <span className="mono">{file.kind}</span>
          <span>·</span>
          <span className="mono">{fmtBytes(preview?.size_bytes ?? file.size_bytes)}</span>
          <span>·</span>
          <span>更新于 {fmtAgo(preview?.updated_at ?? file.updated_at)}</span>
        </div>
      )}

      {loading ? (
        <div className="vault-dialog-state">
          <FileText size={16} /> 正在读取文件内容…
        </div>
      ) : error ? (
        <div className="banner is-error">{error}</div>
      ) : preview ? (
        <pre className="vault-preview-pre">{preview.content || '（空文件）'}</pre>
      ) : null}
    </Dialog>
  );
}
