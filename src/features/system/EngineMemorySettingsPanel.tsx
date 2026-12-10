import {
  AlertTriangle,
  ChevronRight,
  Cpu,
  RefreshCw,
  Save,
  ShieldCheck,
} from 'lucide-react';
import { type ReactNode, useEffect, useState } from 'react';
import type { MiniGradeMode, UnifiedStreamMode } from '../../../shared/miniSystem.ts';
import type {
  HealthStatus,
  SchedulerMode,
  SyncStatusPayload,
  WorkspaceSnapshot,
} from '../../../shared/types.ts';
import { api } from '../../api/client.ts';
import type { CardsPerTopicOption } from '../../app/useReviewPrefs.ts';
import { useBiText } from '../../lib/i18n.ts';
import { errorMessage, fmtDuration, pct0 } from '../../ui/Formatters.ts';
import { UiSegmentedControl } from '../../ui/Primitives.tsx';
import { Stepper } from '../../ui/Stepper.tsx';
import type { ToastFn } from '../../ui/Toast.tsx';
import type { SettingsNumericPatch, SettingsSearchContext } from './settingsSearchIndex.ts';

export interface EngineMemorySettingsPanelProps {
  snapshot: WorkspaceSnapshot;
  rwkvEnabled: boolean;
  health: HealthStatus | null;
  healthLoading: boolean;
  syncStatus: SyncStatusPayload | null;
  onSyncStatusChange: (next: SyncStatusPayload) => void;
  onFetchHealth: () => Promise<void>;
  gradeMode: MiniGradeMode;
  onGradeModeChange: (next: MiniGradeMode) => void;
  streamMixMode: UnifiedStreamMode;
  onStreamMixModeChange: (next: UnifiedStreamMode) => void;
  cardsPerTopic: CardsPerTopicOption;
  onCardsPerTopicChange: (next: CardsPerTopicOption) => void;
  onRetentionChange?: (value: number) => void;
  onQueueSettingsPatch: (patch: SettingsNumericPatch) => void;
  onRefreshSnapshot: () => Promise<unknown>;
  onSnapshotReplace: (snap: WorkspaceSnapshot) => void;
  search: SettingsSearchContext;
  groupBanner?: ReactNode;
  toast: ToastFn;
}

const SCHEDULER_CARDS: ReadonlyArray<{
  mode: SchedulerMode;
  titleZh: string;
  titleEn: string;
  metaZh: string;
  metaEn: string;
  descZh: string;
  descEn: string;
}> = [
  { mode: 'rwkv-v1-5k', titleZh: 'RWKV V1 (5k)', titleEn: 'RWKV V1 (5k)', metaZh: '主力推荐 · 支持遗忘曲线', metaEn: 'Recommended · Curves', descZh: '适合长期积累的大词库，能同时估算当前回忆概率与未来遗忘曲线。', descEn: 'Best for large libraries, estimating live recall and future forgetting curves.' },
  { mode: 'rwkv-v1-100', titleZh: 'RWKV V1 (100)', titleEn: 'RWKV V1 (100)', metaZh: '适合初期词库 · 支持遗忘曲线', metaEn: 'Starter · Curves', descZh: '针对较短复习历史优化，适合刚开始积累卡片时快速估算记忆规律。', descEn: 'Optimized for shorter review histories during early library buildup.' },
  { mode: 'rwkv-v5o', titleZh: 'RWKV V5o', titleEn: 'RWKV V5o', metaZh: '极速响应 · 实时估算', metaEn: 'Fast · Real-Time', descZh: '侧重极速估算当前记忆概率，运算更快，并结合 FSRS 辅助绘制遗忘曲线。', descEn: 'Ultra-fast recall prediction paired with FSRS-assisted forgetting curves.' },
  { mode: 'fsrs-6', titleZh: 'FSRS-6 经典算法', titleEn: 'FSRS-6 Deterministic', metaZh: '内置默认 · 稳定零依赖', metaEn: 'Built-in · Zero-Dep', descZh: '经典高效的间隔重复算法，无需额外模型环境即可独立运行，稳定可靠。', descEn: 'Proven spaced-repetition scheduler running locally with zero external dependencies.' },
];

const BOOT_SOURCE_LABELS: Record<HealthStatus['engine_boot_source'], string> = {
  checkpoint: '从快速快照恢复',
  rebuild: '从历史记录重建',
  fsrs: 'FSRS-6 已就绪',
  'fsrs-fallback': '已自动改用 FSRS-6',
};

export function EngineMemorySettingsPanel({
  snapshot,
  rwkvEnabled,
  health,
  healthLoading,
  syncStatus,
  onSyncStatusChange,
  onFetchHealth,
  gradeMode,
  onGradeModeChange,
  streamMixMode,
  onStreamMixModeChange,
  cardsPerTopic,
  onCardsPerTopicChange,
  onRetentionChange,
  onQueueSettingsPatch,
  onRefreshSnapshot,
  onSnapshotReplace,
  search,
  groupBanner,
  toast,
}: EngineMemorySettingsPanelProps) {
  const { isSearching, matchedIds, showItem, hitClass } = search;
  const L = useBiText();
  const tel = snapshot.telemetry;
  const engine = snapshot.engine;
  const effectiveMode = engine.effective_mode ?? engine.active_mode;
  const requestedMode = engine.requested_mode ?? effectiveMode;
  const activeCard = SCHEDULER_CARDS.find((card) => card.mode === effectiveMode);
  const activeSchedulerTitle = activeCard ? L(activeCard.titleZh, activeCard.titleEn) : effectiveMode;

  const [engineAdvOpen, setEngineAdvOpen] = useState(false);
  const [retentionPct, setRetentionPct] = useState(() => Math.round(tel.target_retention * 100));
  const [busyAction, setBusyAction] = useState<string | null>(null);

  useEffect(() => {
    setRetentionPct(Math.round(tel.target_retention * 100));
  }, [tel.target_retention]);

  const handleUpdateScaleConfig = async (patch: {
    state_precision?: 'fp16' | 'fp32';
    active_window_limit?: number;
  }) => {
    try {
      const updated = await api.updateEngineScaleConfig(patch);
      onSyncStatusChange(updated);
      toast('已更新大词库性能设置');
    } catch (err: unknown) {
      toast(errorMessage(err, '更新性能设置失败'), true);
    }
  };

  const handleSwitchEngine = async (mode: SchedulerMode) => {
    if (busyAction) return;
    setBusyAction(`switch:${mode}`);
    try {
      const nextSnap = await api.switchEngine(mode);
      onSnapshotReplace(nextSnap);
      await onFetchHealth();
      toast(`记忆调度算法已切换为 ${mode}`);
    } catch (err: unknown) {
      toast(errorMessage(err, `切换至 ${mode} 失败（可能尚未安装对应模型文件或运行环境）`), true);
    } finally {
      setBusyAction(null);
    }
  };

  const handleCheckpoint = async () => {
    setBusyAction('checkpoint');
    try {
      const res = await api.saveCheckpoint();
      await Promise.all([onRefreshSnapshot(), onFetchHealth()]);
      toast(
        res.checkpoint_bytes > 0
          ? `已保存状态快照（${Math.round(res.checkpoint_bytes / 1024)} KB · ${res.latency_ms.toFixed(1)} ms）`
          : '当前使用 FSRS-6 算法，无需手动保存快照',
      );
    } catch (err: unknown) {
      toast(errorMessage(err, '保存状态快照失败'), true);
    } finally {
      setBusyAction(null);
    }
  };

  const handleRebuild = async () => {
    setBusyAction('rebuild');
    try {
      const res = await api.rebuildEngine();
      await Promise.all([onRefreshSnapshot(), onFetchHealth()]);
      toast(
        `已重新整理记忆状态：处理 ${res.retained_review_count} 条复习记录 · ${res.catalog_card_count} 张卡片（耗时 ${res.latency_ms.toFixed(0)} ms）`,
      );
    } catch (err: unknown) {
      toast(errorMessage(err, '重新整理记忆状态失败'), true);
    } finally {
      setBusyAction(null);
    }
  };

  const engineHasAdvMatch =
    matchedIds.has('engine.streamMix') ||
    matchedIds.has('engine.streamRatio') ||
    matchedIds.has('engine.memoryPrecision') ||
    matchedIds.has('engine.activeWindow') ||
    matchedIds.has('engine.diagnostics') ||
    matchedIds.has('engine.telemetry');

  const showBasic =
    showItem('engine.retention') ||
    showItem('engine.gradeMode') ||
    showItem('engine.scheduler');
  const showAdvanced = !isSearching || engineHasAdvMatch;

  return (
    <div className="settings-stack">
      {groupBanner}

      {!isSearching && !rwkvEnabled && (
        <div className="sys-reserved-banner" role="status">
          <ShieldCheck size={17} strokeWidth={1.75} />
          <div className="sys-degraded-body">
            <strong>{L('当前使用 FSRS-6 经典算法（RWKV 算法已预留）', 'Running FSRS-6 Deterministic Scheduler (RWKV Reserved)')}</strong>
            <p>{L('多用户模式默认采用轻量稳定的 FSRS-6 算法，你的全部历史复习记录都会完整保存；开通 RWKV 权限后可随时一键切换，学习进度不会丢失。', 'Hosted accounts default to fast, deterministic FSRS-6 with full review history preserved; switch to RWKV anytime once enabled.')}</p>
          </div>
        </div>
      )}

      {!isSearching && rwkvEnabled && engine.degraded && (
        <div className="sys-degraded-banner" role="status">
          <AlertTriangle size={17} strokeWidth={1.75} />
          <div className="sys-degraded-body">
            <strong>
              {L('已自动切换为 ', 'Fallback active: ')}<span className="mono">FSRS-6</span>
              {L(' 备用算法（原选：', ' (requested: ')}<span className="mono">{requestedMode}</span>{L('）', ')')}
            </strong>
            <p>
              {L('原因：', 'Reason: ')}{engine.degraded_reason || L('本地模型文件或运行环境尚未就绪', 'Local model weights or runtime not ready')}
              {L('。当前复习评分、排期与遗忘曲线均正常工作，不受影响。', '. Review grading, intervals, and curves continue normally.')}
            </p>
          </div>
        </div>
      )}

      {showBasic && (
        <section className="settings-group" aria-label={L('核心记忆调度设置', 'Memory & Scheduler')}>
          {showItem('engine.retention') && (
            <div className={`settings-row${hitClass('engine.retention')}`}>
              <div className="settings-row-info">
                <strong>{L('目标记忆保留率', 'Target Retention')}</strong>
                <small>{L('复习间隔按此目标自动计算，数值越高复习越密（推荐 90%）', 'Intervals scale automatically to meet this recall target (90% recommended)')}</small>
              </div>
              <Stepper
                label={L('目标记忆保留率', 'Target retention')}
                value={retentionPct}
                min={75}
                max={95}
                step={1}
                format={(v) => `${v}%`}
                onChange={(v) => {
                  setRetentionPct(v);
                  const nextRetention = Number((v / 100).toFixed(2));
                  onRetentionChange?.(nextRetention);
                  onQueueSettingsPatch({ target_retention: nextRetention });
                }}
              />
            </div>
          )}

          {showItem('engine.gradeMode') && (
            <div className={`settings-row${hitClass('engine.gradeMode')}`}>
              <div className="settings-row-info">
                <strong>{L('复习评分按钮', 'Review Grading Scale')}</strong>
                <small>{L('极简二档（没记住 / 记住了）更轻松；经典四档（重来 / 困难 / 良好 / 轻松）控制更精细', 'Binary (Again / Good) for low-friction flow; Classic (Again / Hard / Good / Easy) for fine control')}</small>
              </div>
              <UiSegmentedControl<MiniGradeMode>
                value={gradeMode}
                onValueChange={onGradeModeChange}
                aria-label={L('复习评分按钮', 'Review grading scale')}
                options={[
                  { value: 'binary', label: L('极简二档', 'Binary') },
                  { value: 'classic', label: L('经典四档', 'Classic 4-Grade') },
                ]}
              />
            </div>
          )}

          {showItem('engine.scheduler') && (
            <div className={`settings-subblock${hitClass('engine.scheduler')}`}>
              <div className="settings-subblock-head">
                <div>
                  <strong>{L('记忆调度算法', 'Scheduling Engine')}</strong>
                  <small>{L('选择安排复习间隔的算法，切换时全部历史复习记录都会完整保留', 'Choose the spaced-repetition algorithm; review logs stay fully intact across switches')}</small>
                </div>
                <span className="settings-inline-meta">{L('当前使用', 'Active')} · {activeSchedulerTitle}</span>
              </div>

              <div className="sys-mode-grid">
                {SCHEDULER_CARDS.map((item) => {
                  const isActive = effectiveMode === item.mode;
                  const isSwitching = busyAction === `switch:${item.mode}`;
                  const isReserved = !rwkvEnabled && item.mode !== 'fsrs-6';
                  return (
                    <button
                      key={item.mode}
                      type="button"
                      className={`sys-mode-card${isActive ? ' is-active' : ''}${isReserved ? ' is-reserved' : ''}`}
                      disabled={busyAction !== null || isReserved}
                      onClick={() => void handleSwitchEngine(item.mode)}
                    >
                      <div className="sys-mode-top">
                        <strong>{L(item.titleZh, item.titleEn)}</strong>
                        <span className={`sys-mode-state${isActive ? ' is-active' : ''}`}>
                          {isReserved ? L('已预留', 'Reserved') : isSwitching ? L('切换中…', 'Switching…') : isActive ? L('运行中', 'Active') : L('切换', 'Switch')}
                        </span>
                      </div>
                      <span className="sys-mode-badge">{L(item.metaZh, item.metaEn)}</span>
                      <p>{L(item.descZh, item.descEn)}</p>
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </section>
      )}

      {showAdvanced && (
        <details
          className="settings-advanced"
          open={isSearching ? engineHasAdvMatch : engineAdvOpen}
          onToggle={(e) => {
            if (!isSearching) setEngineAdvOpen(e.currentTarget.open);
          }}
        >
          <summary className="settings-advanced-summary">
            <ChevronRight size={15} strokeWidth={1.75} className="settings-advanced-chevron" />
            <span className="settings-advanced-title">{L('高级选项', 'Advanced Options')}</span>
            <span className="settings-advanced-caption">
              {L('复习队列内容、大词库性能、运行状态检查与今日统计', 'Stream mix, large-deck memory precision, health diagnostics & today stats')}
            </span>
          </summary>

          <div className="settings-advanced-body">
            {showItem('engine.streamMix') && (
              <div className={`settings-row${hitClass('engine.streamMix')}`}>
                <div className="settings-row-info">
                  <strong>复习队列内容</strong>
                  <small>默认只复习记忆卡片，减少切换干扰；也可把待读文章穿插进复习流程</small>
                </div>
                <UiSegmentedControl<UnifiedStreamMode>
                  value={streamMixMode}
                  onValueChange={onStreamMixModeChange}
                  aria-label="复习队列内容"
                  options={[
                    { value: 'cards', label: '纯卡片' },
                    { value: 'mixed', label: '混合复习' },
                    { value: 'topics', label: '纯阅读' },
                  ]}
                />
              </div>
            )}

            {streamMixMode === 'mixed' && showItem('engine.streamRatio') && (
              <div className={`settings-row${hitClass('engine.streamRatio')}`}>
                <div className="settings-row-info">
                  <strong>文章穿插频率</strong>
                  <small>每完成 N 张记忆卡片后，穿插 1 篇待读文章</small>
                </div>
                <UiSegmentedControl<'1' | '3' | '5' | '10'>
                  size="sm"
                  value={String(cardsPerTopic) as '1' | '3' | '5' | '10'}
                  onValueChange={(v) =>
                    onCardsPerTopicChange(Number(v) as CardsPerTopicOption)
                  }
                  aria-label="文章穿插频率"
                  options={[
                    { value: '1', label: '1:1' },
                    { value: '3', label: '3:1' },
                    { value: '5', label: '5:1' },
                    { value: '10', label: '10:1' },
                  ]}
                />
              </div>
            )}

            {showItem('engine.memoryPrecision') && (
              <div className={`settings-row${hitClass('engine.memoryPrecision')}`}>
                <div className="settings-row-info">
                  <strong>大词库内存优化</strong>
                  <small>省内存模式 (FP16) 可将记忆状态占用的内存减半，适合数万张以上的大词库</small>
                </div>
                <UiSegmentedControl<'fp16' | 'fp32'>
                  value={syncStatus?.state_precision ?? 'fp16'}
                  onValueChange={(v) => void handleUpdateScaleConfig({ state_precision: v })}
                  aria-label="大词库内存优化"
                  options={[
                    { value: 'fp16', label: '省内存模式 (FP16)' },
                    { value: 'fp32', label: '高精度模式 (FP32)' },
                  ]}
                />
              </div>
            )}

            {showItem('engine.activeWindow') && (
              <div className={`settings-row${hitClass('engine.activeWindow')}`}>
                <div className="settings-row-info">
                  <strong>单次调度最大计算卡片数</strong>
                  <small>刷新队列时优先为临近遗忘的前 N 张卡片做精细计算，其余稳固卡片按需推算</small>
                </div>
                <Stepper
                  label="单次调度最大计算卡片数"
                  value={syncStatus?.active_window_limit ?? 2500}
                  min={500}
                  max={20000}
                  step={500}
                  format={(v) => `${v} 卡`}
                  onChange={(v) => void handleUpdateScaleConfig({ active_window_limit: v })}
                />
              </div>
            )}

            {showItem('engine.diagnostics') && (
              <div className={`settings-subblock${hitClass('engine.diagnostics')}`}>
                <div className="settings-subblock-head">
                  <div>
                    <strong>运行状态检查与维护</strong>
                    <small>查看当前算法运行状态、数据存放路径，以及手动保存快照或重新整理状态</small>
                  </div>
                  <button
                    type="button"
                    className="btn btn-sm"
                    disabled={healthLoading}
                    onClick={() => void onFetchHealth()}
                  >
                    <RefreshCw size={12} strokeWidth={1.75} className={healthLoading ? 'spin' : ''} />{' '}
                    {healthLoading ? '检查中…' : '重新检查'}
                  </button>
                </div>

                <div className="settings-stat-strip is-4col mono">
                  <div className="settings-stat-cell">
                    <small>当前生效算法</small>
                    <strong>{health?.effective_mode ?? effectiveMode}</strong>
                  </div>
                  <div className="settings-stat-cell">
                    <small>数据格式版本</small>
                    <strong>v{health?.schema_version ?? '-'}</strong>
                  </div>
                  <div className="settings-stat-cell">
                    <small>后台计算进程</small>
                    <strong>{(health?.worker_alive ?? engine.worker_alive) ? '运行中' : '未启动'}</strong>
                  </div>
                  <div className="settings-stat-cell">
                    <small>启动加载方式</small>
                    <strong>{health ? BOOT_SOURCE_LABELS[health.engine_boot_source] : '-'}</strong>
                  </div>
                  <div className="settings-stat-cell">
                    <small>计算硬件</small>
                    <strong>{engine.gpu_predict_available ? 'GPU 加速' : 'CPU'}</strong>
                  </div>
                  <div className="settings-stat-cell">
                    <small>上次计算耗时</small>
                    <strong>{engine.last_latency_ms.toFixed(2)} ms</strong>
                  </div>
                  <div className="settings-stat-cell">
                    <small>已保存快照</small>
                    <strong>{health?.checkpoint_count ?? 0}</strong>
                  </div>
                  <div className="settings-stat-cell">
                    <small>本地文档数</small>
                    <strong>{health?.vault_file_count ?? engine.mirror_file_count}</strong>
                  </div>
                </div>

                <div className="sys-path-list mono">
                  <div>
                    <span>数据文件路径</span>
                    <code>{engine.db_path}</code>
                  </div>
                  <div>
                    <span>本地文档目录</span>
                    <code>{engine.mirror_dir}</code>
                  </div>
                </div>

                <div className="sys-action-bar">
                  {rwkvEnabled && (
                    <button
                      type="button"
                      className="btn btn-sm"
                      disabled={busyAction !== null}
                      onClick={() => void handleCheckpoint()}
                    >
                      <Save size={13} strokeWidth={1.75} />{' '}
                      {busyAction === 'checkpoint' ? '保存中…' : '保存状态快照'}
                    </button>
                  )}
                  <button
                    type="button"
                    className="btn btn-sm"
                    disabled={busyAction !== null}
                    onClick={() => void handleRebuild()}
                  >
                    <Cpu size={13} strokeWidth={1.75} />{' '}
                    {busyAction === 'rebuild' ? '整理中…' : '重新整理记忆状态'}
                  </button>
                </div>
              </div>
            )}

            {showItem('engine.telemetry') && (
              <div className={`settings-subblock${hitClass('engine.telemetry')}`}>
                <div className="settings-subblock-head">
                  <div>
                    <strong>今日学习统计</strong>
                    <small>仅供回顾今日学习进展，阅读与复习界面保持安静无打扰</small>
                  </div>
                </div>

                <div className="settings-stat-strip is-6col num">
                  <div className="settings-stat-cell">
                    <small>阅读制卡占比</small>
                    <strong>{pct0(tel.cards_from_reading_ratio)}</strong>
                  </div>
                  <div className="settings-stat-cell">
                    <small>今日阅读时长</small>
                    <strong>{fmtDuration(tel.today_dwell_ms)}</strong>
                  </div>
                  <div className="settings-stat-cell">
                    <small>今日阅读篇数</small>
                    <strong>{tel.today_topics_advanced}</strong>
                  </div>
                  <div className="settings-stat-cell">
                    <small>今日新增摘录</small>
                    <strong>{tel.today_extracts_created}</strong>
                  </div>
                  <div className="settings-stat-cell">
                    <small>今日新增卡片</small>
                    <strong>{tel.today_cards_created}</strong>
                  </div>
                  <div className="settings-stat-cell">
                    <small>今日完成复习</small>
                    <strong>{tel.today_reviews_completed}</strong>
                  </div>
                </div>
              </div>
            )}
          </div>
        </details>
      )}
    </div>
  );
}
