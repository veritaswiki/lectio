import { useCallback, useEffect, useMemo, useState } from 'react';
import { rebalancePlanSlots, type DailyPlanSlot } from '../../../shared/supermemo18.ts';
import type {
  CircadianProfile,
  ExamScheduleProjection,
  IncrementalTask,
  ReadingActivityPayload,
  SavedSubset,
  SleepLog,
  Topic,
} from '../../../shared/types.ts';
import { api } from '../../api/client.ts';
import type { ReviewScope } from '../../app/useStore.ts';
import { writeStorageJson } from '../../lib/storage.ts';
import { errorMessage } from '../../ui/Formatters.ts';
import { UiTabsBar } from '../../ui/Primitives.tsx';
import type { ToastFn } from '../../ui/Toast.tsx';
import {
  createDefaultPlanSlots,
  DAILY_PLAN_KEY_PREFIX,
  loadDailyPlan,
  PlannerDailyTab,
  pruneStaleDailyPlans,
} from './PlannerDailyTab.tsx';
import { PlannerRhythmTab } from './PlannerRhythmTab.tsx';
import { PlannerSubsetsTab } from './PlannerSubsetsTab.tsx';

type PlannerTab = 'plan' | 'rhythm' | 'subsets';

export interface PlannerStudioProps {
  topics: Topic[];
  onReviewBranch: (scope: ReviewScope) => void;
  onOpenTopic: (topicId: string) => void;
  onRefreshSnapshot: () => Promise<unknown>;
  toast: ToastFn;
}

export function PlannerStudio({
  topics,
  onReviewBranch,
  onOpenTopic,
  onRefreshSnapshot,
  toast,
}: PlannerStudioProps) {
  const [activeTab, setActiveTab] = useState<PlannerTab>('plan');
  const [activity, setActivity] = useState<ReadingActivityPayload | null>(null);
  const [exams, setExams] = useState<ExamScheduleProjection[]>([]);
  const [circadian, setCircadian] = useState<CircadianProfile | null>(null);
  const [sleepLogs, setSleepLogs] = useState<SleepLog[]>([]);
  const [tasks, setTasks] = useState<IncrementalTask[]>([]);
  const [savedSubsets, setSavedSubsets] = useState<SavedSubset[]>([]);
  const [protectTopPercent, setProtectTopPercent] = useState(30);

  // Proportional daily plan state persists across tab switches so running timer is never interrupted.
  const todayKey = useMemo(() => {
    const d = new Date();
    return `${DAILY_PLAN_KEY_PREFIX}${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  }, []);
  const [planBudgetMin, setPlanBudgetMin] = useState<number>(() => loadDailyPlan(todayKey).budgetMin);
  const [planSlots, setPlanSlots] = useState<DailyPlanSlot[]>(() => loadDailyPlan(todayKey).slots);
  const [activeSlotId, setActiveSlotId] = useState<string | null>(null);
  const [activeSlotSec, setActiveSlotSec] = useState(0);

  useEffect(() => {
    pruneStaleDailyPlans();
  }, []);

  useEffect(() => {
    writeStorageJson(todayKey, { budgetMin: planBudgetMin, slots: planSlots });
  }, [planBudgetMin, planSlots, todayKey]);

  useEffect(() => {
    if (!activeSlotId) return;
    const timer = window.setInterval(() => {
      setActiveSlotSec((sec) => sec + 1);
    }, 1000);
    return () => window.clearInterval(timer);
  }, [activeSlotId]);

  const loadAll = useCallback(async () => {
    try {
      const [act, ex, circ, logs, tks, subs] = await Promise.all([
        api.getReadingActivity(14),
        api.listExams(),
        api.getCircadianProfile(),
        api.listSleepLogs(),
        api.listTasks(),
        api.listSavedSubsets(),
      ]);
      setActivity(act);
      setExams(ex);
      setCircadian(circ);
      setSleepLogs(logs);
      setTasks(tks);
      setSavedSubsets(subs);
    } catch (err: unknown) {
      toast(errorMessage(err, '加载规划与节律数据失败'), true);
    }
  }, [toast]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const handleRunAutoQueue = async () => {
    try {
      const res = await api.runAutoQueue({ protect_top_percent: protectTopPercent });
      await onRefreshSnapshot();
      toast(
        `自动延迟完成：保护前 ${res.protect_top_percent}%（${res.protected_count} 篇），校准 ${res.a_factors_updated} 篇 A-Factor，后移 ${res.postponed_count} 篇低优过载材料`,
      );
    } catch (err: unknown) {
      toast(errorMessage(err, '队列治理失败'), true);
    }
  };

  const handlePlanBudgetChange = (nextBudget: number) => {
    setPlanBudgetMin(nextBudget);
    setPlanSlots((prev) => rebalancePlanSlots(prev, nextBudget));
  };

  const handleToggleSlotFixed = (slotId: string) => {
    setPlanSlots((prev) =>
      rebalancePlanSlots(
        prev.map((s) => (s.id === slotId ? { ...s, fixed: !s.fixed } : s)),
        planBudgetMin,
      ),
    );
  };

  const handleToggleSlotTimer = (slotId: string) => {
    if (activeSlotId === slotId) {
      const addedMin = Math.max(1, Math.round(activeSlotSec / 60));
      setPlanSlots((prev) =>
        prev.map((s) => (s.id === slotId ? { ...s, actualMin: s.actualMin + addedMin } : s)),
      );
      setActiveSlotId(null);
      setActiveSlotSec(0);
    } else {
      if (activeSlotId) {
        const addedMin = Math.round(activeSlotSec / 60);
        if (addedMin > 0) {
          setPlanSlots((prev) =>
            prev.map((s) => (s.id === activeSlotId ? { ...s, actualMin: s.actualMin + addedMin } : s)),
          );
        }
      }
      setActiveSlotId(slotId);
      setActiveSlotSec(0);
    }
  };

  const handleCompletePlanSlot = (slotId: string) => {
    const runningAdded = activeSlotId === slotId ? Math.max(1, Math.round(activeSlotSec / 60)) : 0;
    if (activeSlotId === slotId) {
      setActiveSlotId(null);
      setActiveSlotSec(0);
    }
    setPlanSlots((prev) => {
      const updated = prev.map((s) => {
        if (s.id !== slotId) return s;
        if (s.done) return { ...s, done: false };
        const recorded = s.actualMin + runningAdded;
        return {
          ...s,
          done: true,
          actualMin: recorded > 0 ? recorded : Math.max(5, Math.round(s.plannedMin * 0.8)),
        };
      });
      return rebalancePlanSlots(updated, planBudgetMin);
    });
    toast('已更新完成状态，剩余弹性时间块已按比例自动重平衡');
  };

  const handleResetPlan = () => {
    setActiveSlotId(null);
    setActiveSlotSec(0);
    setPlanSlots(rebalancePlanSlots(createDefaultPlanSlots(), planBudgetMin));
    toast('已重置今日时间块计划');
  };

  const openTasksCount = tasks.filter((t) => t.status === 'open').length;

  return (
    <div className="planner-shell is-flat">
      <div className="planner-subnav">
        <UiTabsBar<PlannerTab>
          value={activeTab}
          onValueChange={setActiveTab}
          aria-label="规划与节律子视图"
          variant="underline"
          className="planner-tabs"
          items={[
            { value: 'plan', label: '今日计划与队列', badge: openTasksCount > 0 ? openTasksCount : undefined },
            { value: 'rhythm', label: '备考与节律', badge: exams.length > 0 ? exams.length : undefined },
            { value: 'subsets', label: '智能子集', badge: savedSubsets.length > 0 ? savedSubsets.length : undefined },
          ]}
        />
      </div>

      {activeTab === 'plan' && (
        <PlannerDailyTab
          topics={topics}
          tasks={tasks}
          setTasks={setTasks}
          openTasksCount={openTasksCount}
          planBudgetMin={planBudgetMin}
          planSlots={planSlots}
          activeSlotId={activeSlotId}
          activeSlotSec={activeSlotSec}
          onPlanBudgetChange={handlePlanBudgetChange}
          onToggleSlotFixed={handleToggleSlotFixed}
          onToggleSlotTimer={handleToggleSlotTimer}
          onCompletePlanSlot={handleCompletePlanSlot}
          onResetPlan={handleResetPlan}
          protectTopPercent={protectTopPercent}
          onProtectTopPercentChange={setProtectTopPercent}
          onRunAutoQueue={handleRunAutoQueue}
          onOpenTopic={onOpenTopic}
          onRefreshSnapshot={onRefreshSnapshot}
          toast={toast}
        />
      )}

      {activeTab === 'rhythm' && (
        <PlannerRhythmTab
          activity={activity}
          topics={topics}
          exams={exams}
          setExams={setExams}
          circadian={circadian}
          setCircadian={setCircadian}
          sleepLogs={sleepLogs}
          setSleepLogs={setSleepLogs}
          onRunAutoQueue={handleRunAutoQueue}
          toast={toast}
        />
      )}

      {activeTab === 'subsets' && (
        <PlannerSubsetsTab
          savedSubsets={savedSubsets}
          setSavedSubsets={setSavedSubsets}
          onReviewBranch={onReviewBranch}
          onOpenTopic={onOpenTopic}
          toast={toast}
        />
      )}
    </div>
  );
}
