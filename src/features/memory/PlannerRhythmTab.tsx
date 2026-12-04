import { CalendarClock, Moon, Plus, Trash2, Zap } from 'lucide-react';
import { useState, type CSSProperties, type Dispatch, type SetStateAction } from 'react';
import { DAY_MS } from '../../../shared/constants.ts';
import type {
  CircadianProfile,
  ExamScheduleProjection,
  ReadingActivityPayload,
  SleepLog,
  Topic,
} from '../../../shared/types.ts';
import { api } from '../../api/client.ts';
import { ConfirmDialog } from '../../ui/Dialog.tsx';
import { errorMessage } from '../../ui/Formatters.ts';
import { Stepper } from '../../ui/Stepper.tsx';
import type { ToastFn } from '../../ui/Toast.tsx';

export interface PlannerRhythmTabProps {
  activity: ReadingActivityPayload | null;
  topics: Topic[];
  exams: ExamScheduleProjection[];
  setExams: Dispatch<SetStateAction<ExamScheduleProjection[]>>;
  circadian: CircadianProfile | null;
  setCircadian: Dispatch<SetStateAction<CircadianProfile | null>>;
  sleepLogs: SleepLog[];
  setSleepLogs: Dispatch<SetStateAction<SleepLog[]>>;
  onRunAutoQueue: () => Promise<void>;
  toast: ToastFn;
}

export function PlannerRhythmTab({
  activity,
  topics,
  exams,
  setExams,
  circadian,
  setCircadian,
  sleepLogs,
  setSleepLogs,
  onRunAutoQueue,
  toast,
}: PlannerRhythmTabProps) {
  const [deleteExamTarget, setDeleteExamTarget] = useState<ExamScheduleProjection | null>(null);
  const [examTitle, setExamTitle] = useState('');
  const [examDaysAhead, setExamDaysAhead] = useState(21);
  const [examScopeId, setExamScopeId] = useState('');
  const [sleepHours, setSleepHours] = useState(7.5);
  const [wakeHour, setWakeHour] = useState(7);
  const [sleepQuality, setSleepQuality] = useState(4);

  const handleCreateExam = async () => {
    if (!examTitle.trim()) return;
    try {
      const proj = await api.createExam({
        title: examTitle.trim(),
        exam_date_ms: Date.now() + examDaysAhead * DAY_MS,
        scope_topic_id: examScopeId || null,
        target_retention: 0.93,
      });
      setExams((prev) => [...prev, proj].sort((a, b) => a.days_remaining - b.days_remaining));
      setExamTitle('');
      toast(`已创建考试倒计时「${proj.plan.title}」`);
    } catch (err: unknown) {
      toast(errorMessage(err, '创建考试计划失败'), true);
    }
  };

  const handleLogSleep = async () => {
    const now = new Date();
    const wake = new Date(now.getFullYear(), now.getMonth(), now.getDate(), wakeHour, 0, 0).getTime();
    const sleepStart = wake - sleepHours * 3_600_000;
    try {
      await api.createSleepLog({
        sleep_start_ms: sleepStart,
        wake_end_ms: wake,
        quality: sleepQuality,
      });
      const [circ, logs] = await Promise.all([api.getCircadianProfile(), api.listSleepLogs()]);
      setCircadian(circ);
      setSleepLogs(logs);
      toast('已记录睡眠周期并重算昼夜节律曲线');
    } catch (err: unknown) {
      toast(errorMessage(err, '记录睡眠失败'), true);
    }
  };

  const maxActivityScore = Math.max(
    1,
    ...(activity?.days.map((d) => d.dwell_minutes + d.reviews_completed * 2 + d.extracts_created * 4) ?? [1]),
  );

  return (
    <div className="planner-tab-stack">
      {/* 1. 14-day Reading & Vocab Activity */}
      <section className="planner-flat-section" aria-label="近 14 日渐进阅读与复习活跃度">
        <div className="planner-flat-head">
          <div className="planner-flat-title">
            <h3>近 14 日渐进阅读与复习活跃度</h3>
            {activity && (
              <p className="planner-meta-line mono tabular-nums">
                <span>阅读 {activity.total_dwell_minutes} min</span>
                <span>·</span>
                <span>推进 {activity.total_topics_advanced} 篇</span>
                <span>·</span>
                <span>摘录 {activity.total_extracts_created}</span>
                <span>·</span>
                <span>
                  已知词 {activity.known_words_count} / 短语 {activity.phrase_count}
                </span>
              </p>
            )}
          </div>
          <button type="button" className="btn btn-sm" onClick={() => void onRunAutoQueue()}>
            <Zap size={13} strokeWidth={1.75} />
            <span>一键队列治理</span>
          </button>
        </div>

        {activity && (
          <>
            <div className="planner-chart-flat" aria-label="14日渐进阅读柱状图">
              <svg viewBox="0 0 560 120" className="planner-svg">
                {activity.days.map((d, idx) => {
                  const score = d.dwell_minutes + d.reviews_completed * 2 + d.extracts_created * 4;
                  const h = Math.max(4, Math.round((score / maxActivityScore) * 84));
                  const x = idx * 39 + 10;
                  const y = 94 - h;
                  return (
                    <g key={d.date}>
                      <title>
                        {`${d.date}: 阅读 ${d.dwell_minutes}m · 推进 ${d.topics_advanced} · 摘录 ${d.extracts_created} · 复习 ${d.reviews_completed}`}
                      </title>
                      <rect
                        x={x}
                        y={y}
                        width={24}
                        height={h}
                        rx={4}
                        fill={score > 0 ? 'var(--accent)' : 'var(--border)'}
                        fillOpacity={score > 0 ? 0.85 : 1}
                      />
                      <text
                        x={x + 12}
                        y={112}
                        textAnchor="middle"
                        fill="var(--ink-3)"
                        fontSize="9"
                      >
                        {d.label}
                      </text>
                    </g>
                  );
                })}
              </svg>
            </div>

            <div className="planner-cefr-bar">
              <div className="planner-cefr-meta">
                <span className="planner-cefr-level mono">CEFR {activity.cefr_level}</span>
                <span className="adv-muted num">
                  已知词 {activity.known_words_count} / 下阶段目标 {activity.cefr_next_target}（学习中 {activity.learning_words_count}）
                </span>
              </div>
              <div className="planner-progress-track">
                <div
                  className="planner-progress-fill"
                  style={{ '--progress': String(Math.max(0.04, activity.cefr_progress)) } as CSSProperties}
                />
              </div>
            </div>
          </>
        )}
      </section>

      {/* 2. Exam Countdown Scheduler */}
      <section className="planner-flat-section" aria-label="考试倒计时调度">
        <div className="planner-flat-head">
          <div className="planner-flat-title">
            <h3>考试倒计时调度</h3>
            <p className="adv-muted">设定目标日期后，自动反推每日新卡与复习配额</p>
          </div>
          <CalendarClock size={16} strokeWidth={1.75} className="adv-muted" />
        </div>

        <div className="planner-inline-form">
          <input
            type="text"
            className="adv-input"
            value={examTitle}
            onChange={(e) => setExamTitle(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.nativeEvent.isComposing && examTitle.trim()) {
                e.preventDefault();
                void handleCreateExam();
              }
            }}
            placeholder="考试名称（如：系统架构师 / 雅思阅读）"
          />
          <div className="adv-control-row">
            <div className="planner-field">
              <span className="planner-field-lbl">距今(天)</span>
              <Stepper
                label="距今(天)"
                value={examDaysAhead}
                min={1}
                max={365}
                step={1}
                onChange={setExamDaysAhead}
              />
            </div>
            <select
              className="adv-select"
              value={examScopeId}
              onChange={(e) => setExamScopeId(e.target.value)}
            >
              <option value="">全库范围</option>
              {topics
                .filter((t) => !t.is_folder)
                .slice(0, 30)
                .map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.title}
                  </option>
                ))}
            </select>
            <button
              type="button"
              className="btn btn-sm btn-solid"
              disabled={!examTitle.trim()}
              onClick={() => void handleCreateExam()}
            >
              <Plus size={13} strokeWidth={1.75} />
              <span>创建计划</span>
            </button>
          </div>
        </div>

        {exams.length === 0 ? (
          <div className="adv-empty-mini">
            暂未设定考试倒计时。创建后将在此实时计算备考就绪度与每日配额。
          </div>
        ) : (
          <div className="planner-hairline-list">
            {exams.map((ex) => (
              <div key={ex.plan.id} className="planner-hairline-row planner-exam-flat-row">
                <div className="planner-task-main">
                  <div className="adv-list-item-title">{ex.plan.title}</div>
                  <div className="planner-meta-line mono tabular-nums">
                    <span>剩 {ex.days_remaining} 天</span>
                    <span>·</span>
                    <span>就绪度 {Math.round(ex.readiness_score * 100)}%</span>
                    <span>·</span>
                    <span>每日复习 {ex.recommended_daily_reviews}</span>
                    <span>·</span>
                    <span>每日新卡 {ex.recommended_daily_new}</span>
                    <span>·</span>
                    <span>覆盖 {ex.scoped_cards} 卡</span>
                  </div>
                </div>
                <button
                  type="button"
                  className="icon-btn is-danger"
                  aria-label="删除考试计划"
                  onClick={() => setDeleteExamTarget(ex)}
                >
                  <Trash2 size={13} strokeWidth={1.75} />
                </button>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* 3. Circadian Rhythm & SleepChart */}
      <section className="planner-flat-section" aria-label="昼夜节律与最佳学习窗口">
        <div className="planner-flat-head">
          <div className="planner-flat-title">
            <h3>昼夜节律与最佳学习窗口</h3>
            {circadian && (
              <p className="planner-meta-line mono tabular-nums">
                <span>
                  <Moon size={12} strokeWidth={1.75} /> 最佳时段 {circadian.peak_window_label}
                </span>
                {sleepLogs.length > 0 && (
                  <>
                    <span>·</span>
                    <span>已采集 {sleepLogs.length} 条样本</span>
                    <span>·</span>
                    <span>均值 {circadian.avg_sleep_hours ?? 7.5}h</span>
                  </>
                )}
              </p>
            )}
          </div>
        </div>

        <div className="adv-control-row planner-sleep-form">
          <div className="planner-field">
            <span className="planner-field-lbl">睡眠(h)</span>
            <Stepper
              label="睡眠(h)"
              value={sleepHours}
              min={3}
              max={12}
              step={0.5}
              onChange={setSleepHours}
            />
          </div>
          <div className="planner-field">
            <span className="planner-field-lbl">起床(时)</span>
            <Stepper
              label="起床(时)"
              value={wakeHour}
              min={4}
              max={13}
              step={1}
              onChange={setWakeHour}
            />
          </div>
          <div className="planner-field">
            <span className="planner-field-lbl">质量</span>
            <Stepper
              label="质量(1-5)"
              value={sleepQuality}
              min={1}
              max={5}
              step={1}
              onChange={setSleepQuality}
            />
          </div>
          <button type="button" className="btn btn-sm btn-solid" onClick={() => void handleLogSleep()}>
            记录作息
          </button>
        </div>

        {circadian && (
          <div className="planner-chart-flat" aria-label="24小时昼夜节律曲线">
            <svg viewBox="0 0 576 115" className="planner-svg">
              <polyline
                fill="none"
                stroke="var(--accent)"
                strokeWidth="2"
                points={circadian.hourly
                  .map((b, i) => `${i * 24 + 12},${94 - Math.round(b.alertness * 78)}`)
                  .join(' ')}
              />
              {circadian.hourly.map((b, i) => {
                const cx = i * 24 + 12;
                const cy = 94 - Math.round(b.alertness * 78);
                const isPeak = circadian.peak_hours.includes(b.hour);
                return (
                  <g key={b.hour}>
                    <title>
                      {`${String(b.hour).padStart(2, '0')}:00 警觉度 ${Math.round(b.alertness * 100)}%${b.review_count ? ` · 历史复习 ${b.review_count} 次` : ''}`}
                    </title>
                    <circle
                      cx={cx}
                      cy={cy}
                      r={isPeak ? 4 : 2.2}
                      fill={isPeak ? 'var(--accent)' : 'var(--ink-3)'}
                    />
                    {b.hour % 3 === 0 && (
                      <text x={cx} y={110} textAnchor="middle" fill="var(--ink-2)" fontSize="9">
                        {`${b.hour}h`}
                      </text>
                    )}
                  </g>
                );
              })}
            </svg>
          </div>
        )}
      </section>

      <ConfirmDialog
        open={Boolean(deleteExamTarget)}
        title="删除考试计划"
        message={
          deleteExamTarget ? (
            <>
              确定要删除考试计划「<strong>{deleteExamTarget.plan.title}</strong>」吗？删除后将停止该考试的倒计时与每日复习配额计算。
            </>
          ) : null
        }
        confirmLabel="确认删除"
        danger
        onConfirm={async () => {
          if (!deleteExamTarget) return;
          const targetId = deleteExamTarget.plan.id;
          try {
            await api.deleteExam(targetId);
            setExams((prev) => prev.filter((x) => x.plan.id !== targetId));
            toast('已删除考试计划');
          } catch (err: unknown) {
            toast(errorMessage(err, '删除考试计划失败'), true);
          }
        }}
        onClose={() => setDeleteExamTarget(null)}
      />
    </div>
  );
}
