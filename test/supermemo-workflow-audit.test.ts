import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { describe, it } from 'node:test';
import { createApiHandler } from '../server/router.ts';
import { listValidMoveTargets } from '../shared/knowledgeTree.ts';
import { buildLibraryTree, visibleLibraryRows } from '../src/app/treeModel.ts';
import { parseBlock } from '../src/features/editor/markdown.ts';
import { withTempStore } from './helpers.ts';

async function invokeApi(
  handler: ReturnType<typeof createApiHandler>,
  method: string,
  urlPath: string,
  body?: unknown,
): Promise<{ status: number; json: Record<string, unknown> }> {
  const payload = body !== undefined ? JSON.stringify(body) : '';
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      handler(req, res).catch((err) => {
        res.statusCode = 500;
        res.end(JSON.stringify({ ok: false, error: String(err) }));
      });
    });
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      if (!addr || typeof addr === 'string') {
        server.close();
        reject(new Error('failed to bind ephemeral port'));
        return;
      }
      const req = http.request(
        {
          hostname: '127.0.0.1',
          port: addr.port,
          path: urlPath,
          method,
          headers: payload
            ? {
                'Content-Type': 'application/json',
                'Content-Length': Buffer.byteLength(payload),
              }
            : undefined,
        },
        (res) => {
          const chunks: Buffer[] = [];
          res.on('data', (c) => chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c)));
          res.on('end', () => {
            server.close();
            try {
              const json = JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>;
              resolve({ status: res.statusCode ?? 0, json });
            } catch (e) {
              reject(e);
            }
          });
        },
      );
      req.on('error', (err) => {
        server.close();
        reject(err);
      });
      if (payload) req.write(payload);
      req.end();
    });
  });
}

describe('SuperMemo 语雀工作流迁移与 Phase 1 审计验证', () => {
  it('树形摘录 (Alt+X / Shift+Alt+X) 生成子主题并继承出处与优先级，侧边摘录支持一键升级', async () => {
    await withTempStore(
      async (store) => {
        store.setSetting('scheduler_mode', 'fsrs-6');
        const parent = store.createTopic({
          title: 'SuperMemo 渐进阅读核心原理',
          body: '第一段：渐进阅读的核心是把长文按优先级逐步拆解为摘录子主题，再蒸馏成最小信息挖空卡。\n\n第二段：不要试图一次读完所有材料，而是交给优先级队列调度。',
          reference: 'Piotr Wozniak · SuperMemo Help',
          priority: 72,
          a_factor: 1.9,
        });

        const res = await store.createExtract({
          topic_id: parent.id,
          text: '渐进阅读的核心是把长文按优先级逐步拆解为摘录子主题。',
          note_annotation: '核心定义',
          as_child_topic: true,
        });

        assert.ok(res.child_topic, '应生成挂在父主题下的子主题');
        assert.equal(res.child_topic.parent_id, parent.id);
        assert.equal(res.child_topic.priority, 77);
        assert.equal(res.child_topic.reference, 'Piotr Wozniak · SuperMemo Help');
        assert.equal(res.extract.status, 'promoted');

        const plainExt = await store.createExtract({
          topic_id: parent.id,
          text: '不要试图一次读完所有材料，而是交给优先级队列调度。',
        });
        assert.equal(plainExt.child_topic, undefined);
        assert.equal(plainExt.extract.status, 'active');

        const promoted = store.promoteExtractToTopic(plainExt.extract.id);
        assert.equal(promoted.extract.status, 'promoted');
        assert.equal(promoted.child_topic.parent_id, parent.id);
        assert.equal(promoted.child_topic.priority, 77);
      },
      { init: false, prefix: 'symbiote-sm-extract-' },
    );
  });

  it('知识树复制 (Alt+D)、分支统计 (Alt+B) 与概念组 Hook 默认挂接点', async () => {
    await withTempStore(
      async (store) => {
        store.setSetting('scheduler_mode', 'fsrs-6');
        const concept = store.createTopic({
          title: '认知心理学概念组',
          body: '核心入口概念',
          is_concept: true,
          priority: 85,
        });
        store.updateSettings({ active_hook_topic_id: concept.id });

        const hooked = store.createTopic({
          title: '工作记忆容量',
          body: '米勒定律指出工作记忆大约容纳 7±2 个组块。',
          use_hook: true,
          priority: 80,
        });
        assert.equal(hooked.parent_id, concept.id, '开启 use_hook 时应自动挂入当前 Hook 概念节点');

        const dupChild = store.duplicateTopic(hooked.id, { as_child: true });
        assert.equal(dupChild.parent_id, hooked.id);
        assert.ok(dupChild.title.includes('副本'));

        store.updateTopic(dupChild.id, { status: 'done' });
        await store.createCard({
          topic_id: hooked.id,
          kind: 'cloze',
          front: '工作记忆大约容纳 {{c1::7±2}} 个组块。',
        });

        const stats = store.getTopicBranchStats(concept.id);
        assert.equal(stats.total_nodes, 3);
        assert.equal(stats.doc_count, 3);
        assert.equal(stats.concept_count, 1);
        assert.equal(stats.open_docs, 2);
        assert.equal(stats.done_docs, 1);
        assert.equal(stats.total_cards, 1);
        assert.equal(stats.unseen_cards, 1);
      },
      { init: false, prefix: 'symbiote-sm-branch-' },
    );
  });

  it('递归 CTE 环检测、摘要快照免正文投影、批量制卡与非法路径参数 400 防护', async () => {
    await withTempStore(
      async (store) => {
        store.setSetting('scheduler_mode', 'fsrs-6');
        const a = store.createTopic({ title: '根主题', body: '长正文内容 ABCDEFGHIJK' });
        const b = store.createTopic({ title: '子主题', body: '子正文', parent_id: a.id });
        const c = store.createTopic({ title: '孙主题', body: '孙正文', parent_id: b.id });

        assert.throws(() => store.moveTopic(a.id, { parent_id: c.id }), /不能移动到自己的子树里/);

        const summarySnap = await store.getSnapshot({ includeBodies: false });
        const foundA = summarySnap.topics.find((t) => t.id === a.id)!;
        assert.equal(foundA.body, '');
        assert.equal(foundA.body_loaded, false);

        const fullSnap = await store.getSnapshot({ includeBodies: true });
        const fullA = fullSnap.topics.find((t) => t.id === a.id)!;
        assert.ok(fullA.body.includes('长正文内容'));

        const handler = createApiHandler(store);
        const badPath = await invokeApi(handler, 'GET', '/api/topics/%E0%A4%A');
        assert.equal(badPath.status, 400);
        assert.equal(badPath.json.ok, false);

        const statsRes = await invokeApi(handler, 'GET', `/api/topics/${a.id}/branch-stats`);
        assert.equal(statsRes.status, 200);
        assert.equal((statsRes.json.data as { total_nodes: number }).total_nodes, 3);
      },
      { init: false, prefix: 'symbiote-sm-audit-' },
    );
  });

  it('SuperMemo Done! (清文保子卡) 与知识树级联删除分支 (cascade=1) 端到端验证', async () => {
    await withTempStore(
      async (store) => {
        store.setSetting('scheduler_mode', 'fsrs-6');
        const root = store.createTopic({
          title: '父文章',
          body: '这是一段很长的原始阅读材料，消化完毕后应当通过 Done! 清空。',
          priority: 80,
        });
        const child = store.createTopic({
          title: '子摘录',
          body: '提炼出来的核心观点。',
          parent_id: root.id,
        });
        const grand = store.createTopic({
          title: '孙节点',
          body: '更深层的子主题。',
          parent_id: child.id,
        });
        await store.createCard({
          topic_id: root.id,
          kind: 'cloze',
          front: '核心原则是 {{c1::渐进蒸馏}}。',
        });
        await store.createCard({
          topic_id: grand.id,
          kind: 'qa',
          front: '什么是 Done!？',
          back: '移出队列并清空正文，保留子主题与卡片。',
        });

        // 1. Done! clears root body & marks done, while keeping children and cards intact
        const handler = createApiHandler(store);
        const doneRes = await invokeApi(handler, 'POST', `/api/topics/${root.id}/done`);
        assert.equal(doneRes.status, 200);
        const doneData = doneRes.json.data as {
          topic: { status: string; body: string };
          preserved_children: number;
          preserved_cards: number;
        };
        assert.equal(doneData.topic.status, 'done');
        assert.equal(doneData.topic.body, '');
        assert.equal(doneData.preserved_children, 1);
        assert.equal(doneData.preserved_cards, 1);
        assert.ok(store.getTopic(child.id), '子主题应完整保留');
        assert.ok(store.getTopic(grand.id), '孙主题应完整保留');
        const branchIds = new Set([root.id, child.id, grand.id]);
        const cardsAfterDone = await invokeApi(handler, 'GET', '/api/cards');
        assert.equal(cardsAfterDone.status, 200);
        const branchCardsAfterDone = (cardsAfterDone.json.data as Array<{ topic_id: string | null }>).filter(
          (c) => c.topic_id !== null && branchIds.has(c.topic_id),
        );
        assert.equal(branchCardsAfterDone.length, 2, '所有子卡片应完整保留');

        // 2. Cascade delete removes root + all descendants + all attached cards
        const delRes = await invokeApi(handler, 'DELETE', `/api/topics/${root.id}?cascade=1`);
        assert.equal(delRes.status, 200);
        const delData = delRes.json.data as { deleted: string; deleted_count: number };
        assert.equal(delData.deleted, root.id);
        assert.equal(delData.deleted_count, 3);
        assert.equal(store.getTopic(root.id), null);
        assert.equal(store.getTopic(child.id), null);
        assert.equal(store.getTopic(grand.id), null);
        const cardsAfterDel = await invokeApi(handler, 'GET', '/api/cards');
        assert.equal(cardsAfterDel.status, 200);
        const branchCardsAfterDel = (cardsAfterDel.json.data as Array<{ topic_id: string | null }>).filter(
          (c) => c.topic_id !== null && branchIds.has(c.topic_id),
        );
        assert.equal(branchCardsAfterDel.length, 0, '分支内全部卡片应级联清除');
      },
      { init: false, prefix: 'symbiote-sm-done-cascade-' },
    );
  });

  it('无限层级知识树：15 层混合嵌套无深度上限，分支最大深度与可移动目标保持精确树序', async () => {
    await withTempStore(
      async (store) => {
        store.setSetting('scheduler_mode', 'fsrs-6');
        const chainIds: string[] = [];
        let parentId: string | null = null;

        // Build a 15-level deep chain mixing folders, concepts, and topics-under-topics
        for (let level = 0; level < 15; level += 1) {
          const created = store.createTopic({
            title: `深度节点 L${level}`,
            body: level % 3 === 0 ? '' : `第 ${level} 层正文内容`,
            parent_id: parentId,
            is_folder: level === 0 || level === 5,
            is_concept: level === 2 || level === 9,
            priority: 85 - level,
          });
          chainIds.push(created.id);
          parentId = created.id;
        }
        const siblingRoot = store.createTopic({
          title: '平级参照分支',
          body: '用于验证合法移动目标列表',
          priority: 60,
        });

        const rootId = chainIds[0]!;
        const stats = store.getTopicBranchStats(rootId);
        assert.equal(stats.total_nodes, 15);
        assert.equal(stats.max_depth, 14, '15 层链路相对深度应精确为 14（无深度截断）');
        assert.equal(stats.folder_count, 2);
        assert.equal(stats.concept_count, 2);

        const snap = await store.getSnapshot({ includeBodies: false });
        const tree = buildLibraryTree(snap.topics, 'manual');
        const allExpanded = new Set(snap.topics.map((t) => t.id));
        const rows = visibleLibraryRows(tree, allExpanded);
        for (let level = 0; level < 15; level += 1) {
          const row = rows.find((r) => r.node.id === chainIds[level]);
          assert.ok(row, `应能渲染第 ${level} 层节点`);
          assert.equal(row.depth, level, `第 ${level} 层节点 depth 应精确等于 ${level}`);
        }

        // Moving L3 must forbid L3..L14, while allowing Root, L0..L2, and siblingRoot
        const targets = listValidMoveTargets(snap.topics, chainIds[3]!);
        const targetIds = new Set(targets.map((t) => t.id));
        assert.ok(targetIds.has(null), '应包含根目录');
        assert.ok(targetIds.has(chainIds[0]!), '应包含祖先 L0');
        assert.ok(targetIds.has(chainIds[2]!), '应包含父节点 L2');
        assert.ok(targetIds.has(siblingRoot.id), '应包含平级参照分支');
        for (let level = 3; level < 15; level += 1) {
          assert.ok(!targetIds.has(chainIds[level]!), `不得将节点移入自身或后代 L${level}`);
        }
        const l2Target = targets.find((t) => t.id === chainIds[2]!);
        assert.equal(l2Target?.depth, 3);
        assert.ok(l2Target?.pathLabel.includes('深度节点 L0 / 深度节点 L1 / 深度节点 L2'));
      },
      { init: false, prefix: 'symbiote-sm-infinite-' },
    );
  });

  it('块编辑器无限层级缩进：12 层嵌套无序列表与待办列表解析不截断', () => {
    const bulletLines = Array.from({ length: 12 }, (_, idx) => `${'  '.repeat(idx)}- 第 ${idx + 1} 层要点`).join('\n');
    const parsedBullet = parseBlock(bulletLines);
    assert.equal(parsedBullet.kind, 'ul');
    assert.equal(parsedBullet.listItems?.length, 12);
    assert.equal(parsedBullet.listItems?.[11]?.depth, 11, '12 层列表 depth 应保留 11，不得截断为 6');

    const todoLines = Array.from({ length: 12 }, (_, idx) => `${'  '.repeat(idx)}- [ ] 第 ${idx + 1} 层待办`).join('\n');
    const parsedTodo = parseBlock(todoLines);
    assert.equal(parsedTodo.kind, 'todo');
    assert.equal(parsedTodo.todoItems?.length, 12);
    assert.equal(parsedTodo.todoItems?.[11]?.depth, 11, '12 层待办 depth 应保留 11，不得截断为 6');
  });

  it('SuperMemo Process Branch (POST /api/topics/:id/branch-action) 全量分支治理动作端到端验证', async () => {
    await withTempStore(
      async (store) => {
        store.setSetting('scheduler_mode', 'fsrs-6');
        const root = store.createTopic({ title: '治理根分支', body: '根正文', priority: 50 });
        const child = store.createTopic({ title: '子主题 A', body: '子正文 A', parent_id: root.id, priority: 50 });
        const grand = store.createTopic({ title: '孙主题 B', body: '孙正文 B', parent_id: child.id, priority: 50 });
        const created = await store.createCard({
          topic_id: grand.id,
          kind: 'cloze',
          front: 'Process branch 支持 {{c1::递归批量调度}}。',
        });
        const card = created.cards[0]!;
        await store.submitReview({ card_id: card.id, rating: 3, duration_ms: 1200 });
        const handler = createApiHandler(store);

        // 1. Spread reprioritize 90 -> 30
        const spreadRes = await invokeApi(handler, 'POST', `/api/topics/${root.id}/branch-action`, {
          action: 'reprioritize',
          mode: 'spread',
          start_priority: 90,
          end_priority: 30,
        });
        assert.equal(spreadRes.status, 200, JSON.stringify(spreadRes.json));
        assert.equal(store.getTopic(root.id)?.priority, 90);
        assert.equal(store.getTopic(child.id)?.priority, 60);
        assert.equal(store.getTopic(grand.id)?.priority, 30);

        // 2. Uniform reprioritize 70
        const uniformRes = await invokeApi(handler, 'POST', `/api/topics/${root.id}/branch-action`, {
          action: 'reprioritize',
          mode: 'uniform',
          start_priority: 70,
        });
        assert.equal(uniformRes.status, 200, JSON.stringify(uniformRes.json));
        assert.equal(store.getTopic(root.id)?.priority, 70);
        assert.equal(store.getTopic(grand.id)?.priority, 70);

        // 3. Postpone open docs + branch cards
        const nowBefore = Date.now();
        const postponeRes = await invokeApi(handler, 'POST', `/api/topics/${root.id}/branch-action`, {
          action: 'postpone',
          days: 7,
          spread: true,
          include_cards: true,
        });
        assert.equal(postponeRes.status, 200, JSON.stringify(postponeRes.json));
        assert.ok((store.getTopic(grand.id)?.due_at ?? 0) > nowBefore + 5 * 86_400_000);
        const cardsAfterPostpone = (await invokeApi(handler, 'GET', '/api/cards')).json.data as Array<{
          id: string;
          snoozed_until: number;
          reps: number;
        }>;
        const snoozedCard = cardsAfterPostpone.find((c) => c.id === card.id)!;
        assert.ok(snoozedCard.snoozed_until > nowBefore);

        // 4. Advance docs + cards to due now
        const advanceRes = await invokeApi(handler, 'POST', `/api/topics/${root.id}/branch-action`, {
          action: 'advance',
          include_cards: true,
        });
        assert.equal(advanceRes.status, 200);
        assert.ok((store.getTopic(grand.id)?.due_at ?? Infinity) <= Date.now() + 1000);

        // 5. Dismiss & Restore
        const dismissRes = await invokeApi(handler, 'POST', `/api/topics/${root.id}/branch-action`, {
          action: 'dismiss',
        });
        assert.equal(dismissRes.status, 200);
        assert.equal(store.getTopic(root.id)?.status, 'done');
        assert.equal(store.getTopic(grand.id)?.status, 'done');

        const restoreRes = await invokeApi(handler, 'POST', `/api/topics/${root.id}/branch-action`, {
          action: 'restore',
        });
        assert.equal(restoreRes.status, 200);
        assert.equal(store.getTopic(root.id)?.status, 'open');
        assert.equal(store.getTopic(grand.id)?.status, 'open');

        // 6. Reset branch cards
        const resetRes = await invokeApi(handler, 'POST', `/api/topics/${root.id}/branch-action`, {
          action: 'reset_cards',
        });
        assert.equal(resetRes.status, 200);
        const cardsAfterReset = (await invokeApi(handler, 'GET', '/api/cards')).json.data as Array<{
          id: string;
          reps: number;
          lapses: number;
        }>;
        const resetCard = cardsAfterReset.find((c) => c.id === card.id)!;
        assert.equal(resetCard.reps, 0);
        assert.equal(resetCard.lapses, 0);
      },
      { init: false, prefix: 'symbiote-sm-process-branch-' },
    );
  });

  it('Vault 同步深度主题嵌套回拉：非文件夹父主题下的新文件正确挂入原主题而不生成重复空目录', async () => {
    await withTempStore(
      async (store) => {
        store.setSetting('scheduler_mode', 'fsrs-6');
        const topicA = store.createTopic({
          title: '神经记忆主干',
          body: '这是一个有正文内容的父主题（is_folder = 0）。',
        });
        store.createTopic({
          title: '已有子节点',
          body: '挂在父主题下的子主题。',
          parent_id: topicA.id,
        });
        await store.syncVaultNow({ pullExternal: false });

        const externalDir = path.join(store.vaultDir, 'reading', '神经记忆主干');
        fs.mkdirSync(externalDir, { recursive: true });
        fs.writeFileSync(
          path.join(externalDir, '外部新摘录.md'),
          '# 外部新摘录\n\n通过外部编辑器放入深层主题目录的新文件。\n',
          'utf8',
        );

        await store.syncVaultNow({ pullExternal: true });
        const snap = await store.getSnapshot({ includeBodies: false });
        const sameNameParents = snap.topics.filter((t) => t.title === '神经记忆主干');
        assert.equal(sameNameParents.length, 1, '不应新建同名幽灵文件夹');
        const pulled = snap.topics.find((t) => t.title === '外部新摘录');
        assert.ok(pulled, '外部新文件应成功回拉为新主题');
        assert.equal(pulled.parent_id, topicA.id, '应直接挂在已有非文件夹父主题下');
      },
      { init: false, prefix: 'symbiote-sm-vault-deep-' },
    );
  });
});
