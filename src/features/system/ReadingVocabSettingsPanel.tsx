import { ChevronRight, GripVertical, RotateCcw } from 'lucide-react';
import {
  type CSSProperties,
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useState,
} from 'react';
import { ALL_POS_TAGS, POS_META } from '../../../shared/posTagger.ts';
import type { PosTag, WorkspaceSnapshot } from '../../../shared/types.ts';
import { api } from '../../api/client.ts';
import {
  SIDEBAR_WIDTH_MAX,
  SIDEBAR_WIDTH_MIN,
  type LayoutConfig,
  type LayoutPresetId,
  type MarginDock,
} from '../../app/useLayoutConfig.ts';
import type { ReadingInteractionMode, ReadingPrefs } from '../../app/useReadingPrefs.ts';
import type { MarginTab } from '../../app/workspaceTypes.ts';
import { useBiText } from '../../lib/i18n.ts';
import { errorMessage } from '../../ui/Formatters.ts';
import { UiSegmentedControl, UiSwitch } from '../../ui/Primitives.tsx';
import { Stepper } from '../../ui/Stepper.tsx';
import type { ToastFn } from '../../ui/Toast.tsx';
import type { SettingsNumericPatch, SettingsSearchContext } from './settingsSearchIndex.ts';

export interface ReadingVocabSettingsPanelProps {
  snapshot: WorkspaceSnapshot;
  layout: LayoutConfig;
  onUpdateLayout: (patch: Partial<LayoutConfig>) => void;
  onReorderMarginTabs: (from: MarginTab, to: MarginTab) => void;
  onApplyLayoutPreset: (preset: LayoutPresetId) => void;
  onResetLayout: () => void;
  readingPrefs: ReadingPrefs;
  onUpdateReadingPrefs: (patch: Partial<ReadingPrefs>) => void;
  onQueueSettingsPatch: (patch: SettingsNumericPatch) => void;
  onRefreshSnapshot: () => Promise<unknown>;
  expandAdvancedInitially?: boolean;
  search: SettingsSearchContext;
  groupBanner?: ReactNode;
  toast: ToastFn;
}

const WORKSPACE_PRESETS: ReadonlyArray<{
  id: LayoutPresetId;
  title: string;
  desc: string;
}> = [
  { id: 'standard', title: '标准精读', desc: '居中正文 · 右侧研读栏' },
  { id: 'focus', title: '沉浸宽屏', desc: '纯正文单栏 · 隐藏研读栏' },
  { id: 'language', title: '双语习词', desc: '词汇置顶 · 右侧加宽' },
  { id: 'research', title: '上下分屏', desc: '正文在上 · 底部研读栏' },
  { id: 'floating', title: '悬浮研读', desc: '研读栏可自由拖动悬浮' },
  { id: 'mirrored', title: '左栏研读', desc: '研读栏放在正文左侧' },
];

const MARGIN_TAB_LABELS: Record<MarginTab, string> = {
  extracts: '摘录与挖空',
  vocab: '文章生词',
  note: '阅读笔记',
  outline: '章节目录',
};

const POS_COLOR_VAR: Record<PosTag, string> = {
  noun: 'var(--pos-noun)',
  verb: 'var(--pos-verb)',
  adj: 'var(--pos-adj)',
  adv: 'var(--pos-adv)',
  prep: 'var(--pos-prep)',
  conj: 'var(--pos-conj)',
  pron: 'var(--pos-pron)',
};

export function ReadingVocabSettingsPanel({
  snapshot,
  layout,
  onUpdateLayout,
  onReorderMarginTabs,
  onApplyLayoutPreset,
  onResetLayout,
  readingPrefs,
  onUpdateReadingPrefs,
  onQueueSettingsPatch,
  onRefreshSnapshot,
  expandAdvancedInitially = false,
  search,
  groupBanner,
  toast,
}: ReadingVocabSettingsPanelProps) {
  const { isSearching, matchedIds, showItem, hitClass } = search;
  const L = useBiText();
  const tel = snapshot.telemetry;

  const [readingAdvOpen, setReadingAdvOpen] = useState(expandAdvancedInitially);
  const [readingBudget, setReadingBudget] = useState(() => tel.daily_reading_budget);
  const [busyAction, setBusyAction] = useState<'hook' | 'mercy' | null>(null);
  const [dragMarginTab, setDragMarginTab] = useState<MarginTab | null>(null);

  useEffect(() => {
    if (expandAdvancedInitially) {
      setReadingAdvOpen(true);
    }
  }, [expandAdvancedInitially]);

  useEffect(() => {
    setReadingBudget(tel.daily_reading_budget);
  }, [tel.daily_reading_budget]);

  const hookOptions = useMemo(() => {
    const activeTopics = snapshot.topics.filter((t) => t.status !== 'archived');
    const folders = activeTopics
      .filter((t) => t.is_folder)
      .sort((a, b) => a.title.localeCompare(b.title, 'zh-CN'));
    const docs = activeTopics
      .filter((t) => !t.is_folder)
      .sort((a, b) => a.title.localeCompare(b.title, 'zh-CN'));
    return [...folders, ...docs];
  }, [snapshot.topics]);

  const handleActiveHookChange = useCallback(
    async (topicId: string) => {
      setBusyAction('hook');
      try {
        await api.updateSettings({ active_hook_topic_id: topicId || null });
        await onRefreshSnapshot();
        const found = hookOptions.find((t) => t.id === topicId);
        toast(
          found ? `已将新内容默认存放位置设为「${found.title}」` : '已重置为默认存放在根目录',
        );
      } catch (err: unknown) {
        toast(errorMessage(err, '更新默认存放位置失败'), true);
      } finally {
        setBusyAction(null);
      }
    },
    [hookOptions, onRefreshSnapshot, toast],
  );

  const handleReadingMercy = useCallback(async () => {
    setBusyAction('mercy');
    try {
      const res = await api.runReadingMercy();
      await onRefreshSnapshot();
      toast(
        res.postponed_count === 0
          ? '今日待读文章未超出目标，无需顺延'
          : `已顺延 ${res.postponed_count} 篇低优先级积压文章`,
      );
    } catch (err: unknown) {
      toast(errorMessage(err, '顺延积压文章失败'), true);
    } finally {
      setBusyAction(null);
    }
  }, [onRefreshSnapshot, toast]);

  const handleTogglePosTag = (tag: PosTag) => {
    const exists = readingPrefs.posEnabledTags.includes(tag);
    const nextTags = exists
      ? readingPrefs.posEnabledTags.filter((t) => t !== tag)
      : [...readingPrefs.posEnabledTags, tag];
    onUpdateReadingPrefs({ posEnabledTags: nextTags });
  };

  const readingHasLayoutMatch =
    matchedIds.has('reading.sidebar') ||
    matchedIds.has('reading.layoutPresets') ||
    matchedIds.has('reading.marginDock') ||
    matchedIds.has('reading.marginOrder');
  const readingHasAdvMatch =
    matchedIds.has('reading.pos') ||
    matchedIds.has('reading.scrollPct') ||
    matchedIds.has('reading.activeHook') ||
    matchedIds.has('reading.mercy') ||
    readingHasLayoutMatch;

  const showBasic =
    showItem('reading.interaction') ||
    showItem('reading.unseenVocab') ||
    showItem('reading.ttsRate') ||
    showItem('reading.budget');
  const showAdvanced = !isSearching || readingHasAdvMatch;

  return (
    <div className="settings-stack">
      {groupBanner}

      {showBasic && (
        <section className="settings-group" aria-label={L('基础阅读与习词设置', 'Reading & Lexicon')}>
          {showItem('reading.interaction') && (
            <div className={`settings-row${hitClass('reading.interaction')}`}>
              <div className="settings-row-info">
                <strong>{L('阅读页点击方式', 'Reading Click Behavior')}</strong>
                <small>{L('智能点选：点高亮词直接查词，点正文进入编辑；编辑优先：单击直接编辑，按住 ⌥/⌘ 点击查词', 'Smart Click: click highlighted words to look up, body to edit; Edit-First: click to edit, hold ⌥/⌘ for lookup')}</small>
              </div>
              <UiSegmentedControl<ReadingInteractionMode>
                value={readingPrefs.interactionMode}
                onValueChange={(mode) => onUpdateReadingPrefs({ interactionMode: mode })}
                aria-label={L('阅读页点击方式', 'Reading click behavior')}
                options={[
                  { value: 'unified', label: L('智能点选', 'Smart Click') },
                  { value: 'edit-first', label: L('编辑优先', 'Edit First') },
                ]}
              />
            </div>
          )}

          {showItem('reading.unseenVocab') && (
            <div className={`settings-row${hitClass('reading.unseenVocab')}`}>
              <div className="settings-row-info">
                <strong>{L('自动标出生词', 'Highlight Unseen Words')}</strong>
                <small>{L('打开文章时轻柔标出尚未加入词库的生词（阅读时按 L 随时开关）', 'Softly underline words not yet in your lexicon (press L while reading to toggle)')}</small>
              </div>
              <UiSwitch
                checked={readingPrefs.showUnseenVocab}
                onCheckedChange={(checked) => onUpdateReadingPrefs({ showUnseenVocab: checked })}
                aria-label={L('自动标出生词', 'Highlight unseen words')}
              />
            </div>
          )}

          {showItem('reading.ttsRate') && (
            <div className={`settings-row${hitClass('reading.ttsRate')}`}>
              <div className="settings-row-info">
                <strong>{L('默认朗读语速', 'Default Speech Rate')}</strong>
                <small>{L('朗读文章段落与单词发音时使用的倍速', 'Playback speed for paragraph and word pronunciation')}</small>
              </div>
              <UiSegmentedControl<'1' | '1.25' | '1.5'>
                value={String(readingPrefs.defaultTtsRate) as '1' | '1.25' | '1.5'}
                onValueChange={(val) => onUpdateReadingPrefs({ defaultTtsRate: Number(val) as 1 | 1.25 | 1.5 })}
                aria-label={L('默认朗读语速', 'Default speech rate')}
                options={[{ value: '1', label: '1.0×' }, { value: '1.25', label: '1.25×' }, { value: '1.5', label: '1.5×' }]}
              />
            </div>
          )}

          {showItem('reading.budget') && (
            <div className={`settings-row${hitClass('reading.budget')}`}>
              <div className="settings-row-info">
                <strong>{L('每日阅读目标', 'Daily Reading Goal')}</strong>
                <small>{L('每天计划阅读的文章篇数，帮你控制待读数量', 'Target number of documents to advance each day')}</small>
              </div>
              <Stepper
                label={L('每日阅读目标', 'Daily reading goal')}
                value={readingBudget}
                min={1}
                max={50}
                step={1}
                format={(v) => L(`${v} 篇`, `${v} docs`)}
                onChange={(v) => {
                  setReadingBudget(v);
                  onQueueSettingsPatch({ daily_reading_budget: v });
                }}
              />
            </div>
          )}
        </section>
      )}

      {showAdvanced && (
        <details
          className="settings-advanced"
          open={isSearching ? readingHasAdvMatch : readingAdvOpen}
          onToggle={(e) => {
            if (!isSearching) setReadingAdvOpen(e.currentTarget.open);
          }}
        >
          <summary className="settings-advanced-summary">
            <ChevronRight size={15} strokeWidth={1.75} className="settings-advanced-chevron" />
            <span className="settings-advanced-title">{L('高级选项', 'Advanced Options')}</span>
            <span className="settings-advanced-caption">
              {L('英文词性标注、阅读进度、默认存放位置、顺延积压与边栏布局', 'Part-of-speech underlines, reading progress, default hook, mercy postpone & layout')}
            </span>
          </summary>

          <div className="settings-advanced-body">
            {showItem('reading.pos') && (
              <div className={`settings-subblock${hitClass('reading.pos')}`}>
                <div className="settings-row is-compact">
                  <div className="settings-row-info">
                    <strong>英文词性彩色下划线</strong>
                    <small>阅读英文句子时按词性显示彩色下划线，帮助理清句子结构</small>
                  </div>
                  <UiSwitch
                    checked={readingPrefs.posHighlightEnabled}
                    onCheckedChange={(checked) =>
                      onUpdateReadingPrefs({ posHighlightEnabled: checked })
                    }
                    aria-label="启用英文词性彩色下划线"
                  />
                </div>

                <div className="settings-pos-grid" role="group" aria-label="选择显示的英文词性类别">
                  {ALL_POS_TAGS.map((tag) => {
                    const meta = POS_META[tag];
                    const active = readingPrefs.posEnabledTags.includes(tag);
                    return (
                      <button
                        key={tag}
                        type="button"
                        aria-pressed={active}
                        className={`settings-pos-chip${active ? ' is-active' : ''}`}
                        style={
                          {
                            borderBottomColor: active ? POS_COLOR_VAR[tag] : undefined,
                          } as CSSProperties
                        }
                        onClick={() => handleTogglePosTag(tag)}
                      >
                        <span className="mono">{meta.short}</span>
                        <span>{meta.zh}</span>
                      </button>
                    );
                  })}
                  {readingPrefs.posEnabledTags.length < ALL_POS_TAGS.length && (
                    <button
                      type="button"
                      className="btn-link"
                      onClick={() =>
                        onUpdateReadingPrefs({ posEnabledTags: [...ALL_POS_TAGS] })
                      }
                    >
                      全选
                    </button>
                  )}
                </div>
              </div>
            )}

            {showItem('reading.scrollPct') && (
              <div className={`settings-row${hitClass('reading.scrollPct')}`}>
                <div className="settings-row-info">
                  <strong>显示阅读进度百分比</strong>
                  <small>在文章信息栏中显示已读百分比（顶部细进度条会始终保留）</small>
                </div>
                <UiSwitch
                  checked={readingPrefs.showScrollProgressPct}
                  onCheckedChange={(checked) =>
                    onUpdateReadingPrefs({ showScrollProgressPct: checked })
                  }
                  aria-label="显示阅读进度百分比"
                />
              </div>
            )}

            {showItem('reading.activeHook') && (
              <div className={`settings-row${hitClass('reading.activeHook')}`}>
                <div className="settings-row-info">
                  <strong>新内容默认存放位置</strong>
                  <small>快速收录文章或从摘录新建文档时，默认保存到这里</small>
                </div>
                <select
                  className="adv-select settings-select"
                  aria-label="新内容默认存放位置"
                  disabled={busyAction === 'hook'}
                  value={tel.active_hook_topic_id ?? ''}
                  onChange={(e) => void handleActiveHookChange(e.target.value)}
                >
                  <option value="">根目录（默认）</option>
                  {hookOptions.map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.is_folder ? `文件夹 · ${item.title}` : item.title}
                    </option>
                  ))}
                </select>
              </div>
            )}

            {showItem('reading.mercy') && (
              <div className={`settings-row${hitClass('reading.mercy')}`}>
                <div className="settings-row-info">
                  <strong>一键顺延积压文章</strong>
                  <small>把超出每日阅读目标、优先级较低的待读文章往后顺延几天</small>
                </div>
                <button
                  type="button"
                  className="btn btn-sm"
                  disabled={busyAction !== null}
                  onClick={() => void handleReadingMercy()}
                >
                  {busyAction === 'mercy' ? '顺延中…' : '立即顺延'}
                </button>
              </div>
            )}

            {(!isSearching || readingHasLayoutMatch) && (
              <div className={isSearching ? undefined : 'settings-subblock'}>
                {!isSearching && (
                  <div className="settings-subblock-head">
                    <div>
                      <strong>工作区边栏与研读栏布局</strong>
                      <small>
                        设置左侧书库边栏的固定方式，以及阅读页研读栏的位置、尺寸与标签顺序
                      </small>
                    </div>
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() => {
                        const prevLayout: LayoutConfig = {
                          ...layout,
                          marginFloatRect: { ...layout.marginFloatRect },
                          marginTabOrder: [...layout.marginTabOrder],
                        };
                        onResetLayout();
                        toast('已恢复默认工作区边栏布局', {
                          action: {
                            label: '撤销',
                            onClick: () => {
                              onUpdateLayout(prevLayout);
                              toast('已还原先前的工作区布局');
                            },
                          },
                        });
                      }}
                    >
                      <RotateCcw size={12} strokeWidth={1.75} /> 恢复默认布局
                    </button>
                  </div>
                )}

                {showItem('reading.sidebar') && (
                  <div className={`settings-row is-compact${hitClass('reading.sidebar')}`}>
                    <div className="settings-row-info">
                      <strong>左侧资料库边栏</strong>
                      <small>关闭固定后，鼠标移到屏幕左边缘或按 ⌘\ 可随时呼出</small>
                    </div>
                    <div className="settings-row-ctrl">
                      <label className="switch-field">
                        <span>常驻固定</span>
                        <UiSwitch
                          checked={layout.sidebarPinned}
                          onCheckedChange={(checked) =>
                            onUpdateLayout({
                              sidebarPinned: checked,
                              sidebarOpen: checked,
                            })
                          }
                          aria-label="左侧资料库常驻固定"
                        />
                      </label>
                      <Stepper
                        label="左侧栏宽度"
                        value={layout.sidebarWidth}
                        min={SIDEBAR_WIDTH_MIN}
                        max={SIDEBAR_WIDTH_MAX}
                        step={12}
                        format={(v) => `${v}px`}
                        onChange={(v) => onUpdateLayout({ sidebarWidth: v })}
                      />
                    </div>
                  </div>
                )}

                {showItem('reading.layoutPresets') && (
                  <div className={`settings-row is-compact is-stack-sm${hitClass('reading.layoutPresets')}`}>
                    <div className="settings-row-info">
                      <strong>研读栏布局预设</strong>
                      <small>一键切换阅读页研读栏的摆放方式（阅读时按 ⌘. 随时显隐）</small>
                    </div>
                    <div className="settings-preset-grid-compact">
                      {WORKSPACE_PRESETS.map((p) => {
                        const isActive =
                          (p.id === 'standard' &&
                            layout.marginOpen &&
                            layout.marginDock === 'right' &&
                            layout.marginTabOrder[0] !== 'vocab') ||
                          (p.id === 'focus' && !layout.marginOpen) ||
                          (p.id === 'language' &&
                            layout.marginOpen &&
                            layout.marginDock === 'right' &&
                            layout.marginTabOrder[0] === 'vocab') ||
                          (p.id === 'research' && layout.marginOpen && layout.marginDock === 'bottom') ||
                          (p.id === 'floating' && layout.marginOpen && layout.marginDock === 'float') ||
                          (p.id === 'mirrored' && layout.marginOpen && layout.marginDock === 'left');
                        return (
                          <button
                            key={p.id}
                            type="button"
                            aria-pressed={isActive}
                            className={`settings-preset-btn${isActive ? ' is-active' : ''}`}
                            onClick={() => {
                              onApplyLayoutPreset(p.id);
                              toast(`已切换至「${p.title}」布局预设`);
                            }}
                          >
                            <strong>{p.title}</strong>
                            <span>{p.desc}</span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}

                {showItem('reading.marginDock') && (
                  <div className={`settings-row is-compact${hitClass('reading.marginDock')}`}>
                    <div className="settings-row-info">
                      <strong>研读栏默认展开与停靠位置</strong>
                      <small>默认收起减少干扰，阅读时可从右侧或按 ⌘. 随时展开</small>
                    </div>
                    <div className="settings-row-ctrl">
                      <label className="switch-field">
                        <span>默认展开</span>
                        <UiSwitch
                          checked={layout.marginOpen}
                          onCheckedChange={(checked) => onUpdateLayout({ marginOpen: checked })}
                          aria-label="默认展开研读栏"
                        />
                      </label>
                      <UiSegmentedControl<MarginDock>
                        size="sm"
                        value={layout.marginDock}
                        onValueChange={(dock) => onUpdateLayout({ marginDock: dock })}
                        aria-label="研读栏停靠位置"
                        options={[
                          { value: 'right', label: '右侧' },
                          { value: 'left', label: '左侧' },
                          { value: 'bottom', label: '底部' },
                          { value: 'float', label: '悬浮' },
                        ]}
                      />
                      {layout.marginDock === 'bottom' ? (
                        <Stepper
                          value={layout.marginHeight}
                          min={180}
                          max={480}
                          step={20}
                          format={(v) => `${v}px`}
                          label="底部研读栏高度"
                          onChange={(v) => onUpdateLayout({ marginHeight: v })}
                        />
                      ) : (
                        <Stepper
                          value={layout.marginWidth}
                          min={280}
                          max={560}
                          step={16}
                          format={(v) => `${v}px`}
                          label="研读栏宽度"
                          onChange={(v) => onUpdateLayout({ marginWidth: v })}
                        />
                      )}
                    </div>
                  </div>
                )}

                {showItem('reading.marginOrder') && (
                  <div className={`settings-row is-compact${hitClass('reading.marginOrder')}`}>
                    <div className="settings-row-info">
                      <strong>研读栏标签顺序</strong>
                      <small>拖拽调整摘录、生词、笔记与目录的排列次序</small>
                    </div>
                    <div className="customizer-drag-list">
                      {layout.marginTabOrder.map((tabId) => (
                        <div
                          key={tabId}
                          className="customizer-drag-item"
                          draggable
                          onDragStart={() => setDragMarginTab(tabId)}
                          onDragOver={(e) => {
                            e.preventDefault();
                            if (dragMarginTab && dragMarginTab !== tabId) {
                              onReorderMarginTabs(dragMarginTab, tabId);
                            }
                          }}
                          onDragEnd={() => setDragMarginTab(null)}
                        >
                          <GripVertical size={13} strokeWidth={1.75} className="drag-grip-ico" />
                          <span>{MARGIN_TAB_LABELS[tabId]}</span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
        </details>
      )}
    </div>
  );
}
