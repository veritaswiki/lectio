import { CalendarDays, Pin } from 'lucide-react';
import { useMemo, useState } from 'react';
import { parseNoteInlineCards } from '../../../shared/parser.ts';
import type { AtomicNote, Topic } from '../../../shared/types.ts';
import { api } from '../../api/client.ts';
import { errorMessage } from '../../ui/Formatters.ts';
import { UiSegmentedControl } from '../../ui/Primitives.tsx';
import type { ToastFn } from '../../ui/Toast.tsx';
import { usePinboard } from '../pinboard/PinboardContext.tsx';

export type MarginNoteMode = 'new' | 'edit' | 'append';

export interface MarginNoteSynthTabProps {
  topic: Topic;
  notes: AtomicNote[];
  synthMode: MarginNoteMode;
  onSynthModeChange: (next: MarginNoteMode) => void;
  noteTitle: string;
  onNoteTitleChange: (next: string) => void;
  noteTags: string;
  onNoteTagsChange: (next: string) => void;
  targetNoteId: string;
  onTargetNoteIdChange: (next: string) => void;
  noteBody: string;
  onNoteBodyChange: (next: string) => void;
  onMutated: () => Promise<unknown>;
  onOpenNoteInStudio: (noteId: string) => void;
  toast: ToastFn;
}

export function MarginNoteSynthTab({
  topic,
  notes,
  synthMode,
  onSynthModeChange,
  noteTitle,
  onNoteTitleChange,
  noteTags,
  onNoteTagsChange,
  targetNoteId,
  onTargetNoteIdChange,
  noteBody,
  onNoteBodyChange,
  onMutated,
  onOpenNoteInStudio,
  toast,
}: MarginNoteSynthTabProps) {
  const pinboard = usePinboard();
  const [synthBusy, setSynthBusy] = useState(false);

  const inlineCardsCount = useMemo(
    () => parseNoteInlineCards('preview', noteBody).length,
    [noteBody],
  );

  const effectiveSynthMode: MarginNoteMode = notes.length > 0 ? synthMode : 'new';

  const submitSynthNote = async () => {
    const body = noteBody.trim();
    if (!body) return;
    setSynthBusy(true);
    try {
      if (effectiveSynthMode === 'new') {
        const res = await api.createNote({
          title: noteTitle.trim() || `${topic.title} · 笔记`,
          body,
          topic_id: topic.id,
          tags: noteTags.trim(),
        });
        toast(
          res.synced_cards.length > 0
            ? `已新建笔记并同步 ${res.synced_cards.length} 张记忆卡`
            : `已新建原子笔记「${res.note.title}」`,
          {
            action: {
              label: '编辑笔记',
              onClick: () => onOpenNoteInStudio(res.note.id),
            },
          },
        );
        onNoteBodyChange('');
        onNoteTitleChange('');
        await onMutated();
      } else if (effectiveSynthMode === 'edit') {
        const target = notes.find((n) => n.id === targetNoteId);
        if (!target) {
          toast('请先选择要编辑的原子笔记', true);
          return;
        }
        const res = await api.updateNote(target.id, {
          title: noteTitle.trim() || target.title,
          tags: noteTags.trim(),
          body,
          reason: `在「${topic.title}」研读边栏编辑`,
        });
        toast(
          res.synced_cards.length > 0
            ? `已保存「${res.note.title}」并同步 ${res.synced_cards.length} 张卡`
            : `已保存「${res.note.title}」`,
        );
        await onMutated();
      } else {
        const target = notes.find((n) => n.id === targetNoteId);
        if (!target) {
          toast('请先选择目标原子笔记', true);
          return;
        }
        const merged = `${target.body.trimEnd()}\n\n${body}`;
        const res = await api.updateNote(target.id, {
          body: merged,
          reason: `从「${topic.title}」侧写合并`,
        });
        toast(
          res.synced_cards.length > 0
            ? `已合并到「${target.title}」，含 ${res.synced_cards.length} 张卡`
            : `已合并到「${target.title}」`,
        );
        onNoteBodyChange('');
        await onMutated();
      }
    } catch (err: unknown) {
      toast(errorMessage(err, '笔记保存失败'), true);
    } finally {
      setSynthBusy(false);
    }
  };

  const handleModeSwitch = (next: MarginNoteMode) => {
    onSynthModeChange(next);
    if (next === 'edit') {
      const target = notes.find((n) => n.id === targetNoteId) ?? notes[0];
      if (target) {
        onTargetNoteIdChange(target.id);
        onNoteTitleChange(target.title);
        onNoteTagsChange(target.tags);
        onNoteBodyChange(target.body);
      }
    } else if (next === 'new' && synthMode === 'edit') {
      onNoteTitleChange(`${topic.title} · 随记`);
      onNoteTagsChange('');
      onNoteBodyChange('');
    }
  };

  const handleSelectTargetNote = (id: string) => {
    onTargetNoteIdChange(id);
    if (effectiveSynthMode === 'edit') {
      const hit = notes.find((n) => n.id === id);
      if (hit) {
        onNoteTitleChange(hit.title);
        onNoteTagsChange(hit.tags);
        onNoteBodyChange(hit.body);
      }
    }
  };

  const selectedNote = notes.find((n) => n.id === targetNoteId) ?? null;

  return (
    <div className="margin-pane note-synth">
      {pinboard?.enabled && (
        <div className="pin-synth-actions">
          {effectiveSynthMode !== 'new' && selectedNote && (
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => pinboard.pinItem({ kind: 'note', id: selectedNote.id }, selectedNote.title)}
            >
              <Pin size={12} strokeWidth={1.75} />
              <span>浮窗边读边写</span>
            </button>
          )}
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => void pinboard.pinDailyNote()}
          >
            <CalendarDays size={12} strokeWidth={1.75} />
            <span>置顶今日日记</span>
          </button>
        </div>
      )}
      {notes.length > 0 && (
        <UiSegmentedControl<MarginNoteMode>
          value={effectiveSynthMode}
          onValueChange={handleModeSwitch}
          aria-label="笔记写入方式"
          fullWidth
          options={[
            { value: 'new', label: '新建' },
            { value: 'edit', label: '编辑' },
            { value: 'append', label: '追加' },
          ]}
        />
      )}

      {(effectiveSynthMode === 'edit' || effectiveSynthMode === 'append') && (
        <div className="field-stack">
          <label htmlFor="synth-target">选择原子笔记</label>
          <select
            id="synth-target"
            className="select-in"
            value={targetNoteId}
            onChange={(e) => handleSelectTargetNote(e.target.value)}
          >
            {notes.map((n) => (
              <option key={n.id} value={n.id}>
                {n.title}
              </option>
            ))}
          </select>
        </div>
      )}

      {(effectiveSynthMode === 'new' || effectiveSynthMode === 'edit') && (
        <div className="form-stack">
          <div className="field-stack">
            <label htmlFor="synth-title">笔记标题</label>
            <input
              id="synth-title"
              className="text-in"
              value={noteTitle}
              onChange={(e) => onNoteTitleChange(e.target.value)}
              placeholder="提炼一个可复用的概念标题…"
            />
          </div>
          <div className="field-stack">
            <label htmlFor="synth-tags">标签（逗号分隔）</label>
            <input
              id="synth-tags"
              className="text-in"
              value={noteTags}
              onChange={(e) => onNoteTagsChange(e.target.value)}
              placeholder="例如：记忆模型, 心理学"
            />
          </div>
        </div>
      )}

      <div className="field-stack">
        <label htmlFor="synth-body">
          {effectiveSynthMode === 'edit'
            ? '笔记正文（支持 :: / >> / {{}} / [[双链]]）'
            : '侧写内容（支持 :: / >> / {{}} / [[双链]]）'}
        </label>
        <textarea
          id="synth-body"
          className="textarea-in synth-textarea"
          value={noteBody}
          onChange={(e) => onNoteBodyChange(e.target.value)}
          onKeyDown={(e) => {
            if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
              e.preventDefault();
              if (
                noteBody.trim() &&
                !synthBusy &&
                !(effectiveSynthMode !== 'new' && !targetNoteId)
              ) {
                void submitSynthNote();
              }
            }
          }}
          placeholder={'用自己的话重写结论：\n核心概念 :: 精确定义\n关键问题 >> 核心机制\n或用 {{挖空}} 随时生卡…'}
        />
      </div>

      <div className="synth-foot">
        {inlineCardsCount > 0 ? (
          <span className="mono synth-preview">
            预计同步 {inlineCardsCount} 张卡片
          </span>
        ) : (
          <span className="muted-sm mono">⌘↵ 保存</span>
        )}
        <button
          type="button"
          className="btn btn-solid"
          disabled={!noteBody.trim() || synthBusy || (effectiveSynthMode !== 'new' && !targetNoteId)}
          onClick={() => void submitSynthNote()}
        >
          {synthBusy
            ? '写入中…'
            : effectiveSynthMode === 'new'
              ? '保存笔记并同步卡片'
              : effectiveSynthMode === 'edit'
                ? '保存修改并同步卡片'
                : '合并写入笔记'}
        </button>
      </div>
    </div>
  );
}
