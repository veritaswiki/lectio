import {
  clampNumber,
  clampRetention,
  DAY_MS,
} from '../../shared/constants.ts';
import type {
  Card,
  CardKind,
  CardRatingPreview,
  CardRatingPreviewItem,
  KnowledgeGraphEdge,
  KnowledgeGraphNode,
  MemoryAnalyticsPayload,
  RemNoteTreeNode,
  ReviewRating,
  Sm19QueueItem,
} from '../../shared/types.ts';
import type { StoreContext } from '../db/context.ts';
import { localDateKey, startOfLocalDayMs, type CardRow } from '../db/rows.ts';
import { NotFoundError } from '../errors.ts';
import {
  buildFsrsCurve,
  createFsrsEngine,
  evaluateFsrsReview,
  fsrsMemoryStateOf,
} from '../scheduler/fsrsAdapter.ts';
import { effectiveRecall, listCardsWithLiveRecall } from './cardsService.ts';
import { buildLinkIndex } from './linksAndSearch.ts';
import {
  ANALYTICS_RATINGS,
  classifyCardMaturity,
  computeCardPhaseSpaceStats,
  computeCollectionCurvePoints,
  computeIntervalHistogram,
  computeMemoryPower,
  computeReviewActivityAndHeatmap,
  computeWorkloadForecast,
  roundFixed,
  type ReviewAnalyticsRecord,
} from './memoryAnalyticsMath.ts';
import { listNotes } from './notesService.ts';
import { CURVE_HORIZONS } from './streamAndCurve.ts';
import { listTopics } from './topicsService.ts';

const MAX_COLLECTION_RWKV_SAMPLE = 200;
const ANALYTICS_CACHE_TTL_MS = 5000;

interface ExtractDateRow {
  created_at: number;
}

interface CardScheduledRow {
  id: string;
  scheduled_days: number;
}

export function getCardRatingPreview(
  ctx: StoreContext,
  cardId: string,
  targetRetentionInput?: number,
): CardRatingPreview {
  const row = ctx.queryGet<CardRow>('SELECT * FROM cards WHERE id = ?', cardId);
  if (!row) throw new NotFoundError(`Card not found: ${cardId}`);

  const targetRetention =
    targetRetentionInput !== undefined
      ? clampRetention(targetRetentionInput, ctx.targetRetention)
      : ctx.targetRetention;
  const now = Date.now();
  const fsrsEngine =
    Math.abs(targetRetention - ctx.targetRetention) < 1e-6
      ? ctx.engine.fsrsEngine
      : createFsrsEngine(targetRetention);

  const options = {} as Record<ReviewRating, CardRatingPreviewItem>;
  for (const rating of ANALYTICS_RATINGS) {
    const outcome = evaluateFsrsReview(fsrsEngine, row, rating, now);
    const nextCard = outcome.card;
    const dueMs = nextCard.due.getTime();
    const deltaDays = Math.max(0, (dueMs - now) / DAY_MS);
    const scheduledDays = Math.max(Number(nextCard.scheduled_days ?? 0), deltaDays);
    const curve = buildFsrsCurve(
      fsrsEngine,
      {
        reps: Math.max(1, Number(nextCard.reps ?? 1)),
        stability: Number(nextCard.stability ?? 1),
        difficulty: Number(nextCard.difficulty ?? 5),
        state: Number(nextCard.state ?? 2),
      },
      CURVE_HORIZONS,
      targetRetention,
    );
    options[rating] = {
      rating,
      scheduled_days: roundFixed(scheduledDays, 4),
      next_due_at: dueMs,
      next_stability: roundFixed(Number(nextCard.stability ?? 1), 3),
      next_difficulty: roundFixed(Number(nextCard.difficulty ?? 5), 3),
      next_state: Number(nextCard.state ?? 0),
      curve_points: curve.points.map((point) => ({
        horizon_sec: point.horizon_sec,
        label: point.label,
        prob: point.fsrs_prob,
      })),
    };
  }

  return {
    card_id: String(row.id),
    target_retention: targetRetention,
    evaluated_at: now,
    options,
  };
}

export async function getMemoryAnalytics(
  ctx: StoreContext,
  opts?: {
    targetRetention?: number;
    days?: number;
    forecastDays?: number;
  },
): Promise<MemoryAnalyticsPayload> {
  const targetRetention =
    opts?.targetRetention !== undefined
      ? clampRetention(opts.targetRetention, ctx.targetRetention)
      : ctx.targetRetention;
  const heatmapDays = Math.round(clampNumber(opts?.days ?? 112, 14, 365));
  const forecastDays = Math.round(clampNumber(opts?.forecastDays ?? 30, 7, 90));
  const revision = ctx.dataRevision();
  const effectiveMode = ctx.engine.getEffectiveMode();
  const cacheKey = `${revision}|${ctx.predictionEpoch}|${effectiveMode}|${targetRetention.toFixed(4)}|${heatmapDays}|${forecastDays}`;

  const cached = ctx.analyticsCache;
  if (cached && cached.key === cacheKey && Date.now() - cached.at < ANALYTICS_CACHE_TTL_MS) {
    return cached.payload;
  }

  return ctx.singleflight(`analytics:${cacheKey}`, async () => {
    const recheck = ctx.analyticsCache;
    if (recheck && recheck.key === cacheKey && Date.now() - recheck.at < ANALYTICS_CACHE_TTL_MS) {
      return recheck.payload;
    }
    const payload = await computeMemoryAnalytics(
      ctx,
      targetRetention,
      heatmapDays,
      forecastDays,
      effectiveMode,
    );
    ctx.analyticsCache = { key: cacheKey, at: Date.now(), payload };
    return payload;
  });
}

async function computeMemoryAnalytics(
  ctx: StoreContext,
  targetRetention: number,
  heatmapDays: number,
  forecastDays: number,
  effectiveMode: ReturnType<StoreContext['engine']['getEffectiveMode']>,
): Promise<MemoryAnalyticsPayload> {
  const now = Date.now();
  const todayStart = startOfLocalDayMs(now);

  const fsrsEngine =
    Math.abs(targetRetention - ctx.targetRetention) < 1e-6
      ? ctx.engine.fsrsEngine
      : createFsrsEngine(targetRetention);

  const allCards = await listCardsWithLiveRecall(ctx, now);
  const getRecall = (card: Card): number | null => effectiveRecall(ctx, card);
  const scheduledDaysMap = new Map<string, number>();
  for (const row of ctx.queryAll<CardScheduledRow>('SELECT id, scheduled_days FROM cards')) {
    scheduledDaysMap.set(String(row.id), Number(row.scheduled_days ?? 0));
  }

  const reviewRows = ctx.queryAll<ReviewAnalyticsRecord>(
    'SELECT rating, duration_ms, state_before, reviewed_at FROM review_log ORDER BY reviewed_at ASC',
  );
  const extractCreatedAtList = ctx
    .queryAll<ExtractDateRow>('SELECT created_at FROM extracts')
    .map((row) => Number(row.created_at ?? 0));

  // 1. Card Maturity, Summary & S-R-D Phase Space
  const phaseSpace = computeCardPhaseSpaceStats({
    allCards,
    scheduledDaysMap,
    getRecall,
    now,
    targetRetention,
  });

  // 2 & 3. Rating Breakdown, True Retention, Study Time, Heatmap & Streaks
  const activity = computeReviewActivityAndHeatmap({
    reviewRows,
    extractCreatedAtList,
    now,
    todayStart,
    heatmapDays,
    toDateKey: localDateKey,
  });

  // 4. Future Due Workload Forecast
  const forecast = computeWorkloadForecast({
    allCards,
    scheduledDaysMap,
    getRecall,
    projectIntervalDays: (card) => {
      const memState = fsrsMemoryStateOf(
        fsrsEngine,
        Number(card.stability),
        Number(card.difficulty ?? 5),
        Number(card.state ?? 2),
      );
      return fsrsEngine.model.nextInterval(memState, targetRetention);
    },
    todayStart,
    forecastDays,
    targetRetention,
    toDateKey: localDateKey,
  });

  // 5. Interval / Stability Histogram
  const { seenActiveCards, intervalHistogram } = computeIntervalHistogram({
    allCards,
    scheduledDaysMap,
    getRecall,
  });

  // 6. Collection Aggregate Forgetting Curve (FSRS Interquartile Band + Parallel Live RWKV Mean)
  const supportsRwkvAggregate = effectiveMode !== 'fsrs-6' && seenActiveCards.length > 0;
  const rwkvSampleIds = supportsRwkvAggregate
    ? seenActiveCards.slice(0, MAX_COLLECTION_RWKV_SAMPLE).map((card) => card.numeric_id)
    : [];

  const seenFsrsStates = seenActiveCards.map((card) =>
    fsrsMemoryStateOf(
      fsrsEngine,
      Number(card.stability ?? 1),
      Number(card.difficulty ?? 5),
      Number(card.state ?? 2),
    ),
  );

  const rwkvHorizonMeans: Array<number | null> =
    supportsRwkvAggregate && rwkvSampleIds.length > 0
      ? await Promise.all(
          CURVE_HORIZONS.map(async (horizon) => {
            try {
              const pred = await ctx.engine.predictAll(now + horizon.sec * 1000, rwkvSampleIds);
              let sum = 0;
              let cnt = 0;
              for (const val of Object.values(pred.predictions)) {
                if (typeof val === 'number' && Number.isFinite(val)) {
                  sum += val;
                  cnt += 1;
                }
              }
              return cnt > 0 ? roundFixed(sum / cnt, 4) : null;
            } catch {
              return null;
            }
          }),
        )
      : CURVE_HORIZONS.map(() => null);

  const collectionPoints = computeCollectionCurvePoints({
    horizons: CURVE_HORIZONS,
    evaluateFsrsProbsForHorizonDays: (horizonDays) => {
      const vals: number[] = [];
      for (const memState of seenFsrsStates) {
        const prob = fsrsEngine.model.forgettingCurve(memState, horizonDays);
        if (Number.isFinite(prob)) vals.push(prob);
      }
      return vals;
    },
    rwkvHorizonMeans,
  });

  // 7. SuperMemo 19 Priority Queue + RemNote Concept Tree + Bidirectional Knowledge Graph
  const linkIndex = buildLinkIndex(ctx);
  const topics = listTopics(ctx, linkIndex);
  const notes = listNotes(ctx, linkIndex);

  const cardsByTopic = new Map<string, Card[]>();
  const cardsByNote = new Map<string, Card[]>();
  for (const card of allCards) {
    if (card.topic_id) {
      const list = cardsByTopic.get(card.topic_id) ?? [];
      list.push(card);
      cardsByTopic.set(card.topic_id, list);
    }
    if (card.note_id) {
      const list = cardsByNote.get(card.note_id) ?? [];
      list.push(card);
      cardsByNote.set(card.note_id, list);
    }
  }

  const sm19Queue: Sm19QueueItem[] = topics
    .filter((topic) => !topic.is_folder && topic.status !== 'archived')
    .map((topic) => {
      const topicCards = cardsByTopic.get(topic.id) ?? [];
      const power = computeMemoryPower(topicCards, getRecall);
      return {
        id: topic.id,
        parent_id: topic.parent_id,
        title: topic.title,
        priority: topic.priority,
        a_factor: topic.a_factor,
        interval_days: topic.interval_days,
        due_at: topic.due_at,
        is_due: topic.status === 'open' && topic.due_at <= now,
        review_count: topic.review_count,
        dwell_ms: topic.dwell_ms,
        extract_count: topic.extract_count,
        card_count: topicCards.length,
        avg_recall: power.avgRecall,
      };
    })
    .sort((a, b) => {
      if (a.is_due !== b.is_due) return a.is_due ? -1 : 1;
      if (a.priority !== b.priority) return b.priority - a.priority;
      return a.due_at - b.due_at;
    });

  // Build topic descendant map & O(N) memoized bottom-up subtree rollups
  const childTopicMap = new Map<string, string[]>();
  const topicById = new Map<string, (typeof topics)[number]>();
  for (const topic of topics) {
    topicById.set(topic.id, topic);
    if (topic.parent_id) {
      const children = childTopicMap.get(topic.parent_id) ?? [];
      children.push(topic.id);
      childTopicMap.set(topic.parent_id, children);
    }
  }

  interface SubtreeRollup {
    totalCards: number;
    activeCards: number;
    seenCards: number;
    unseenCards: number;
    urgentCards: number;
    matureCards: number;
    extractCount: number;
    recallSum: number;
    stabilitySum: number;
    scoreSum: number;
    kinds: Record<CardKind, number>;
  }

  const LOG1P_30 = Math.log1p(30);
  const rollupCache = new Map<string, SubtreeRollup>();
  const visiting = new Set<string>();

  const computeSubtreeRollup = (topicId: string): SubtreeRollup => {
    const cached = rollupCache.get(topicId);
    if (cached) return cached;

    const topic = topicById.get(topicId);
    const ownCards = cardsByTopic.get(topicId) ?? [];
    const agg: SubtreeRollup = {
      totalCards: ownCards.length,
      activeCards: 0,
      seenCards: 0,
      unseenCards: 0,
      urgentCards: 0,
      matureCards: 0,
      extractCount: topic?.extract_count ?? 0,
      recallSum: 0,
      stabilitySum: 0,
      scoreSum: 0,
      kinds: { cloze: 0, qa: 0, concept: 0, vocab: 0, occlusion: 0 },
    };

    for (const card of ownCards) {
      agg.kinds[card.kind] = (agg.kinds[card.kind] ?? 0) + 1;
      if (card.suspended) continue;
      agg.activeCards += 1;
      if (card.reps === 0) {
        agg.unseenCards += 1;
      } else {
        agg.seenCards += 1;
        const recallRaw = getRecall(card);
        const recall = recallRaw ?? 0.5;
        const stability = Math.max(0.1, card.stability ?? 1);
        agg.recallSum += recall;
        agg.stabilitySum += stability;
        agg.scoreSum += recall * 0.72 + Math.min(1, Math.log1p(stability) / LOG1P_30) * 0.28;

        if (card.snoozed_until <= now && recallRaw !== null && recallRaw < targetRetention) {
          agg.urgentCards += 1;
        }
        if (classifyCardMaturity(card, scheduledDaysMap.get(card.id) ?? 0) === 'mature') {
          agg.matureCards += 1;
        }
      }
    }

    visiting.add(topicId);
    const children = childTopicMap.get(topicId);
    if (children) {
      for (const childId of children) {
        if (visiting.has(childId)) continue;
        const child = computeSubtreeRollup(childId);
        agg.totalCards += child.totalCards;
        agg.activeCards += child.activeCards;
        agg.seenCards += child.seenCards;
        agg.unseenCards += child.unseenCards;
        agg.urgentCards += child.urgentCards;
        agg.matureCards += child.matureCards;
        agg.extractCount += child.extractCount;
        agg.recallSum += child.recallSum;
        agg.stabilitySum += child.stabilitySum;
        agg.scoreSum += child.scoreSum;
        agg.kinds.cloze += child.kinds.cloze;
        agg.kinds.qa += child.kinds.qa;
        agg.kinds.concept += child.kinds.concept;
        agg.kinds.vocab += child.kinds.vocab;
        agg.kinds.occlusion += child.kinds.occlusion;
      }
    }
    visiting.delete(topicId);
    rollupCache.set(topicId, agg);
    return agg;
  };

  const topicResolvedOutLinks = new Map<string, string[]>();
  const remnoteTree: RemNoteTreeNode[] = [];
  for (const topic of topics) {
    const rollup = computeSubtreeRollup(topic.id);
    const ownCards = cardsByTopic.get(topic.id) ?? [];

    let memoryPower: number | null = null;
    let avgRecall: number | null = null;
    let avgStability: number | null = null;
    if (rollup.activeCards > 0) {
      if (rollup.seenCards === 0) {
        memoryPower = 0;
      } else {
        const coverageWeight = rollup.seenCards / rollup.activeCards;
        const rawPower = (rollup.scoreSum / rollup.seenCards) * (0.35 + 0.65 * coverageWeight) * 100;
        memoryPower = Math.round(clampNumber(rawPower, 0, 100));
        avgRecall = roundFixed(rollup.recallSum / rollup.seenCards, 4);
        avgStability = roundFixed(rollup.stabilitySum / rollup.seenCards, 2);
      }
    }

    const dstIds: string[] = [];
    if (!topic.is_folder) {
      for (const item of linkIndex.linksOutFor(topic.body)) {
        if (item.dst_id !== null) dstIds.push(item.dst_id);
      }
    }
    topicResolvedOutLinks.set(topic.id, dstIds);
    const inLinks = topic.links_in ?? linkIndex.linksInFor(topic.id);

    remnoteTree.push({
      id: topic.id,
      parent_id: topic.parent_id,
      title: topic.title,
      is_folder: Boolean(topic.is_folder),
      node_type: 'topic',
      priority: topic.priority,
      own_cards: ownCards.length,
      total_cards: rollup.totalCards,
      unseen_cards: rollup.unseenCards,
      urgent_cards: rollup.urgentCards,
      mature_cards: rollup.matureCards,
      extract_count: rollup.extractCount,
      memory_power: memoryPower,
      avg_recall: avgRecall,
      avg_stability: avgStability,
      backlinks_count: inLinks.length,
      outlinks_count: dstIds.length,
      kinds: { ...rollup.kinds },
    });
  }

  for (const note of notes) {
    const noteCards = cardsByNote.get(note.id) ?? [];
    const power = computeMemoryPower(noteCards, getRecall);
    const kinds: Record<CardKind, number> = { cloze: 0, qa: 0, concept: 0, vocab: 0, occlusion: 0 };
    let noteUnseen = 0;
    let noteUrgent = 0;
    let noteMature = 0;
    for (const card of noteCards) {
      kinds[card.kind] = (kinds[card.kind] ?? 0) + 1;
      if (card.suspended) continue;
      if (card.reps === 0) noteUnseen += 1;
      else {
        const recall = getRecall(card);
        if (card.snoozed_until <= now && recall !== null && recall < targetRetention) {
          noteUrgent += 1;
        }
        if (classifyCardMaturity(card, scheduledDaysMap.get(card.id) ?? 0) === 'mature') {
          noteMature += 1;
        }
      }
    }
    remnoteTree.push({
      id: note.id,
      parent_id: note.topic_id,
      title: note.title,
      is_folder: false,
      node_type: 'note',
      priority: 60,
      own_cards: noteCards.length,
      total_cards: noteCards.length,
      unseen_cards: noteUnseen,
      urgent_cards: noteUrgent,
      mature_cards: noteMature,
      extract_count: 0,
      memory_power: power.memoryPower,
      avg_recall: power.avgRecall,
      avg_stability: power.avgStability,
      backlinks_count: note.links_in.length,
      outlinks_count: note.links_out.filter((item) => item.dst_id !== null).length,
      kinds,
    });
  }

  const nodeIds = new Set<string>();
  const graphNodes: KnowledgeGraphNode[] = [];
  const edgeKeySet = new Set<string>();
  const graphEdges: KnowledgeGraphEdge[] = [];

  const addEdge = (source: string, target: string, kind: 'wiki_link' | 'hierarchy') => {
    if (!source || !target || source === target) return;
    if (!nodeIds.has(source) || !nodeIds.has(target)) return;
    const key = `${kind}:${source}->${target}`;
    if (edgeKeySet.has(key)) return;
    edgeKeySet.add(key);
    graphEdges.push({ source, target, kind });
  };

  for (const item of remnoteTree) {
    nodeIds.add(item.id);
    graphNodes.push({
      id: item.id,
      title: item.title,
      kind: item.node_type === 'note' ? 'note' : item.is_folder ? 'folder' : 'topic',
      parent_id: item.parent_id,
      card_count: item.own_cards,
      extract_count: item.extract_count,
      memory_power: item.memory_power,
      avg_recall: item.avg_recall,
      priority: item.priority,
      degree: 0,
    });
  }

  for (const topic of topics) {
    if (topic.parent_id) addEdge(topic.parent_id, topic.id, 'hierarchy');
    const dstIds = topicResolvedOutLinks.get(topic.id);
    if (dstIds) {
      for (const dstId of dstIds) addEdge(topic.id, dstId, 'wiki_link');
    }
  }
  for (const note of notes) {
    if (note.topic_id) addEdge(note.topic_id, note.id, 'hierarchy');
    for (const link of note.links_out) {
      if (link.dst_id) addEdge(note.id, link.dst_id, 'wiki_link');
    }
  }

  const degreeCount = new Map<string, number>();
  for (const edge of graphEdges) {
    degreeCount.set(edge.source, (degreeCount.get(edge.source) ?? 0) + 1);
    degreeCount.set(edge.target, (degreeCount.get(edge.target) ?? 0) + 1);
  }
  for (const node of graphNodes) {
    node.degree = degreeCount.get(node.id) ?? 0;
  }

  return {
    generated_at: now,
    summary: {
      engine_mode: effectiveMode,
      engine_degraded: ctx.engine.isDegraded(),
      target_retention: targetRetention,
      forgetting_index_target: roundFixed(1 - targetRetention, 4),
      observed_forgetting_index: activity.observedForgettingIndex,
      true_retention: activity.trueRetention,
      total_cards: allCards.length,
      active_cards: phaseSpace.activeCount,
      unseen_cards: phaseSpace.unseenCount,
      learning_cards: phaseSpace.learningCount,
      young_cards: phaseSpace.youngCount,
      mature_cards: phaseSpace.matureCount,
      suspended_cards: phaseSpace.suspendedCount,
      snoozed_cards: phaseSpace.snoozedCount,
      leech_cards: phaseSpace.leechCount,
      urgent_cards: phaseSpace.urgentCount,
      due_now_cards: phaseSpace.urgentCount + phaseSpace.unseenCount,
      avg_retrievability: phaseSpace.avgRetrievability,
      avg_stability_days: phaseSpace.avgStability,
      median_stability_days: phaseSpace.medianStability,
      avg_difficulty: phaseSpace.avgDifficulty,
      daily_burden: phaseSpace.dailyBurden,
      total_reviews: activity.totalReviews,
      reviews_last_30d: activity.reviewsLast30d,
      avg_review_duration_ms:
        activity.totalReviews > 0 ? Math.round(activity.totalStudyMs / activity.totalReviews) : null,
      total_study_ms: activity.totalStudyMs,
      streak_days: activity.currentStreak,
      longest_streak_days: activity.longestStreak,
      active_days_total: activity.activeDaysTotal,
      cards_by_kind: phaseSpace.cardsByKind,
    },
    heatmap: activity.heatmap,
    forecast,
    rating_breakdown: activity.ratingBreakdown,
    interval_histogram: intervalHistogram,
    srd_points: phaseSpace.srdPoints,
    collection_curve: {
      sample_size: seenActiveCards.length,
      supports_rwkv: supportsRwkvAggregate,
      points: collectionPoints,
    },
    sm19_queue: sm19Queue,
    remnote_tree: remnoteTree,
    knowledge_graph: {
      nodes: graphNodes,
      edges: graphEdges,
    },
  };
}
