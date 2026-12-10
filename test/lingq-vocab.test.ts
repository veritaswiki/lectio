import assert from 'node:assert/strict';
import http from 'node:http';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, it } from 'node:test';
import { createApiHandler } from '../server/router.ts';
import { SymbioteStore } from '../server/store.ts';
import type { VocabLookup, VocabPayload, VocabWord } from '../shared/types.ts';
import {
  VOCAB_LEVEL_LABEL,
  buildClozeFront,
  computeCoverage,
  detectLanguage,
  findSentence,
  segmentWords,
  selectionWord,
  speechLangTag,
  stripMarkdownForVocab,
  tokenizeLearnableWords,
} from '../shared/vocab.ts';
import { analyzeMorphology, lookupOfflineDict, stemEnglish } from '../shared/vocabDict.ts';
import {
  queryRow,
  withTempDir,
  withTempStore,
  type PragmaUserVersionRow,
} from './helpers.ts';

describe('LingQ 1–5 熟悉度、多语种分词、离线词典与批量标熟', () => {
  it('Schema v10 迁移：老 v9 库平滑补齐 level 列（known -> 5，其余 -> 1）且幂等', async () => {
    await withTempDir(async (dir) => {
      const dbPath = path.join(dir, 'symbiote.db');
      const initStore = new SymbioteStore(dir);
      let wKnown: VocabWord;
      let wLearning: VocabWord;
      let wNew: VocabWord;
      try {
        wKnown = initStore.upsertVocab({ word: 'retention', status: 'known' });
        wLearning = initStore.upsertVocab({ word: 'retrievability', status: 'learning' });
        wNew = initStore.upsertVocab({ word: 'ephemeral', status: 'new' });
      } finally {
        await initStore.close();
      }

      const raw = new DatabaseSync(dbPath);
      try {
        raw.exec('ALTER TABLE vocab_words DROP COLUMN level');
        raw.exec('PRAGMA user_version = 9');
      } finally {
        raw.close();
      }

      const upgraded = new SymbioteStore(dir);
      try {
        const ver = queryRow<PragmaUserVersionRow>(upgraded.db, 'PRAGMA user_version');
        assert.ok(Number(ver?.user_version) >= 10, '迁移后 user_version 至少应推进到 10');

        const all = upgraded.listVocab(null).words;
        assert.equal(all.find((w) => w.id === wKnown.id)?.level, 5);
        assert.equal(all.find((w) => w.id === wLearning.id)?.level, 1);
        assert.equal(all.find((w) => w.id === wNew.id)?.level, 1);
      } finally {
        await upgraded.close();
        assert.equal(upgraded.rwkv.isAlive, false);
      }
    }, 'symbiote-v10-');
  });

  it('熟悉度 1..5 与四态 status 双向联动同步（learning 1..4 <-> known 5 <-> ignored）', async () => {
    assert.equal(VOCAB_LEVEL_LABEL[1], '1 · 新词');
    assert.equal(VOCAB_LEVEL_LABEL[5], '✓ 已认识');

    await withTempStore(
      (store) => {
        const w1 = store.upsertVocab({ word: 'consolidation', level: 2 });
        assert.equal(w1.status, 'learning');
        assert.equal(w1.level, 2);
        assert.equal(w1.lang, 'en');

        const w3 = store.updateVocab(w1.id, { level: 3 });
        assert.equal(w3.status, 'learning');
        assert.equal(w3.level, 3);

        // 只改释义且传 status='learning'（不带 level）应保留已有 3 级
        const wKeep3 = store.updateVocab(w1.id, { status: 'learning', meaning: '记忆巩固' });
        assert.equal(wKeep3.level, 3);
        assert.equal(wKeep3.meaning, '记忆巩固');

        // level=5 自动升级为 known
        const w5 = store.updateVocab(w1.id, { level: 5 });
        assert.equal(w5.status, 'known');
        assert.equal(w5.level, 5);

        // 从 known 退回 learning（不带 level）重置到 1 级，而不是卡在 5
        const wBack = store.updateVocab(w1.id, { status: 'learning' });
        assert.equal(wBack.status, 'learning');
        assert.equal(wBack.level, 1);

        // 只传 status='known' 自动同步 level=5
        const wKnownByStatus = store.updateVocab(w1.id, { status: 'known' });
        assert.equal(wKnownByStatus.level, 5);

        // 显式 ignored 不被 level 1..4 强行改写为 learning
        const wIgnored = store.upsertVocab({ word: 'whereas', status: 'ignored', level: 2 });
        assert.equal(wIgnored.status, 'ignored');
        assert.equal(wIgnored.level, 2);
      },
      { init: false },
    );
  });

  it('Intl.Segmenter 多语种分词（en / ja / ko / fr / ru / 中英混排）与 Phrase LingQ 短语识别', () => {
    assert.equal(detectLanguage('The forgetting curve decays over time.'), 'en');
    assert.equal(detectLanguage('ephemeral'), 'en');
    assert.equal(detectLanguage('間隔反復で記憶の定着率を高める。'), 'ja');
    assert.equal(detectLanguage('간격 반복 학습은 기억력을 높여줍니다.'), 'ko');
    assert.equal(detectLanguage("L'apprentissage consolide la mémoire."), 'fr');
    assert.equal(detectLanguage('¿Cómo funciona la memoria?'), 'es');
    assert.equal(detectLanguage('Das Gedächtnis überwindet die Zeit.'), 'de');
    assert.equal(detectLanguage('Интервальное повторение укрепляет память.'), 'ru');
    assert.equal(detectLanguage('渐进阅读让记忆自然生长。'), 'zh');

    assert.equal(speechLangTag('ja'), 'ja-JP');
    assert.equal(speechLangTag('fr'), 'fr-FR');
    assert.equal(speechLangTag('ko'), 'ko-KR');
    assert.equal(speechLangTag('zh'), 'zh-CN');

    const jaTokens = segmentWords('間隔反復で記憶を2026年に強化する', 'ja');
    const jaNorms = jaTokens.map((t) => t.normalized);
    assert.ok(jaNorms.includes('記憶'), '日语分词应切出汉字词「記憶」');
    assert.ok(!jaNorms.includes('2026'), '纯数字应被过滤');

    const koTokens = segmentWords('간격 반복 학습은 기억력을 높여줍니다.');
    assert.ok(koTokens.length >= 4);

    const frTokens = segmentWords('La mémoire à court-terme fonctionne.');
    assert.ok(frTokens.some((t) => t.normalized === 'mémoire'));
    assert.ok(frTokens.some((t) => t.normalized === 'court-terme'));

    // 中英混排默认不把母语汉字当生词，只提取外语词；开启 includeCjk 时保留中文词
    const mixed = '渐进阅读（Incremental Reading）由 Piotr Woźniak 在 SuperMemo 中提出。';
    const foreignOnly = tokenizeLearnableWords(mixed).map((t) => t.normalized);
    assert.deepEqual(foreignOnly, ['incremental', 'reading', 'piotr', 'woźniak', 'supermemo']);
    const withCjk = tokenizeLearnableWords(mixed, { includeCjk: true }).map((t) => t.normalized);
    assert.ok(withCjk.some((t) => /[\u4e00-\u9fff]/.test(t)));

    // Phrase LingQ：支持 2–5 个欧洲词与 <=16 字中日韩短语，拒绝 >5 词或带句号整句
    assert.equal(selectionWord('spaced repetition'), 'spaced repetition');
    assert.equal(selectionWord('minimum information principle'), 'minimum information principle');
    assert.equal(selectionWord('continuous time memory stream model'), 'continuous time memory stream model');
    assert.equal(selectionWord('la mémoire de travail'), 'la mémoire de travail');
    assert.equal(selectionWord('間隔反復学習'), '間隔反復学習');
    assert.equal(selectionWord('one two three four five six'), null);
    assert.equal(selectionWord('We kept reading!'), null);

    // 多语种挖空：日文无空格、法文变音大小写、英语词边界保护（避免误伤 rapid 里的 id）
    assert.equal(
      buildClozeFront('間隔反復で記憶の定着率を高める。', '記憶'),
      '間隔反復で{{c1::記憶}}の定着率を高める。',
    );
    assert.equal(
      buildClozeFront('La Mémoire à long terme persiste.', 'la mémoire'),
      '{{c1::la mémoire}} à long terme persiste.',
    );
    assert.equal(
      buildClozeFront('A rapid id impulse surfaced.', 'id'),
      'A rapid {{c1::id}} impulse surfaced.',
    );
  });

  it('内置离线词典：精确命中、词干还原（predicting -> predict 等）与未登录词缀拆解', () => {
    assert.equal(stemEnglish('predicting')[0], 'predict');
    assert.equal(stemEnglish('mechanisms')[0], 'mechanism');
    assert.equal(stemEnglish('memories')[0], 'memory');
    assert.equal(stemEnglish('studied')[0], 'study');
    assert.deepEqual(stemEnglish('spaced').slice(0, 2), ['space', 'spaced']);
    assert.deepEqual(stemEnglish('retrievability').slice(0, 2), ['retrievable', 'retrieve']);
    assert.equal(stemEnglish('stopped')[0], 'stop');
    assert.equal(stemEnglish('went')[0], 'go');
    assert.equal(stemEnglish('thought')[0], 'think');
    assert.equal(stemEnglish('built')[0], 'build');
    assert.equal(stemEnglish('written')[0], 'write');
    assert.equal(stemEnglish('spoken')[0], 'speak');
    assert.equal(stemEnglish('known')[0], 'know');
    assert.equal(stemEnglish('taken')[0], 'take');
    assert.equal(stemEnglish('driven')[0], 'drive');

    const exact = lookupOfflineDict('retrievability');
    assert.ok(exact);
    assert.equal(exact.headword, 'retrievability');
    assert.ok(exact.glosses.some((g) => g.includes('可提取性')));

    const stemmed = lookupOfflineDict('Predicting');
    assert.ok(stemmed);
    assert.equal(stemmed.headword, 'predict');
    assert.ok(stemmed.glosses.some((g) => g.includes('预测')));
    assert.match(stemmed.morphNote ?? '', /词形还原自 predict/);

    const frHit = lookupOfflineDict('mémoire');
    assert.equal(frHit?.lang, 'fr');
    assert.ok(frHit?.glosses.includes('记忆'));

    const jaHit = lookupOfflineDict('学習');
    assert.equal(jaHit?.lang, 'ja');

    // 词典未收录的学术复合词仍能给出前缀 + 词根 + 后缀提示
    const morphText = analyzeMorphology('reconfigurability');
    assert.ok(morphText && morphText.includes('re-') && morphText.includes('-ability'));
    const unknownAcademic = lookupOfflineDict('reconfigurability');
    assert.ok(unknownAcademic);
    assert.equal(unknownAcademic.pos, 'n.');
    assert.match(unknownAcademic.morphNote ?? '', /词形拆解：re-.*-ability/);

    assert.equal(lookupOfflineDict('xyzzyplugh'), null);
  });

  it('batchMarkVocabKnown 与 HTTP 路由：翻页批量标熟跳过 learning/ignored，并附带离线词典提示', async () => {
    await withTempStore(
      async (store) => {
        const topic = store.createTopic({
          title: 'LingQ Paging Lesson',
          body: 'Spaced repetition predicts memory retention and cognitive stability.',
        });

        // 先把 repetition 设为 learning(level 3)，cognitive 设为 ignored，memory 设为 new
        const wLearning = store.upsertVocab({
          word: 'repetition',
          meaning: '重复',
          level: 3,
          topic_id: topic.id,
        });
        const wIgnored = store.upsertVocab({
          word: 'cognitive',
          status: 'ignored',
          topic_id: topic.id,
        });
        store.upsertVocab({ word: 'memory', status: 'new', topic_id: topic.id });

        // 验证 lookup 与 candidates 均自动挂载离线词典 dict_hint，且 stats 含 unseen_tokens
        const beforeList = store.listVocab(topic.id);
        assert.ok((beforeList.stats.unseen_tokens ?? 0) >= 4);
        const predCand = beforeList.candidates.find((c) => c.normalized === 'predicts');
        assert.equal(predCand?.dict_hint?.headword, 'predict');

        const handler = createApiHandler(store);
        const server = http.createServer((req, res) => {
          void handler(req, res);
        });
        await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));

        try {
          const addr = server.address();
          assert.ok(addr && typeof addr === 'object');
          const base = `http://127.0.0.1:${addr.port}`;

          const lookupRes = await fetch(
            `${base}/api/vocab/lookup?word=${encodeURIComponent('predicts')}&topic_id=${encodeURIComponent(topic.id)}`,
          );
          const lookupJson = (await lookupRes.json()) as { ok: boolean; data: VocabLookup };
          assert.equal(lookupJson.ok, true);
          assert.equal(lookupJson.data.dict_hint?.headword, 'predict');

          const batchRes = await fetch(`${base}/api/vocab/batch-known`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              words: [
                'Spaced',
                'spaced',
                'repetition',
                'predicts',
                'memory',
                'retention',
                'and',
                'cognitive',
                'stability',
                '',
                '1234',
              ],
              topic_id: topic.id,
            }),
          });
          assert.equal(batchRes.status, 200);
          const batchJson = (await batchRes.json()) as {
            ok: boolean;
            data: { marked_count: number; payload: VocabPayload };
          };
          assert.equal(batchJson.ok, true);
          // Spaced, predicts, memory(new->known), retention, and, stability 共 6 个被标为 known；repetition(learning) 与 cognitive(ignored) 不被覆盖
          assert.equal(batchJson.data.marked_count, 6);

          const byNorm = new Map<string, VocabWord>(
            batchJson.data.payload.words.map((w) => [w.normalized, w]),
          );
          assert.equal(byNorm.get('repetition')?.id, wLearning.id);
          assert.equal(byNorm.get('repetition')?.status, 'learning');
          assert.equal(byNorm.get('repetition')?.level, 3, 'learning(level 3) 绝不能被翻页覆盖');
          assert.equal(byNorm.get('repetition')?.meaning, '重复');

          assert.equal(byNorm.get('cognitive')?.id, wIgnored.id);
          assert.equal(byNorm.get('cognitive')?.status, 'ignored', 'ignored 词条不被翻页覆盖');

          for (const k of ['spaced', 'predicts', 'memory', 'retention', 'and', 'stability']) {
            assert.equal(byNorm.get(k)?.status, 'known', `${k} 应被标为 known`);
            assert.equal(byNorm.get(k)?.level, 5, `${k} level 应为 5`);
          }
          assert.equal(batchJson.data.payload.stats.unseen_tokens, 0);
          assert.equal(batchJson.data.payload.stats.known_tokens, 6);
          assert.equal(batchJson.data.payload.stats.learning_tokens, 1);

          // 再次对同批词调用应返回 marked_count = 0（幂等）
          const second = store.batchMarkVocabKnown({
            words: ['spaced', 'repetition', 'retention'],
            topic_id: topic.id,
          });
          assert.equal(second.marked_count, 0);

          const cov = computeCoverage(topic.body, (n) => byNorm.get(n)?.status ?? null);
          assert.equal(cov.unseen_tokens, 0);
        } finally {
          await new Promise<void>((resolve) => server.close(() => resolve()));
        }
      },
      { init: false },
    );
  });

  it('Markdown 剥离、跨加粗短语例句与制卡、topic 词表隔离与功能词覆盖率口径一致', async () => {
    assert.equal(
      stripMarkdownForVocab('A **memory** trace uses `cloze` and [links](https://example.com/a.png).'),
      'A memory trace uses cloze and links.',
    );
    assert.equal(
      findSentence('A **memory** trace persists across sessions.', 'memory trace'),
      'A memory trace persists across sessions.',
    );

    await withTempStore(
      async (store) => {
        const topicEn = store.createTopic({
          title: 'Markdown 跨节点语境',
          body: 'A **memory** trace strengthens with `spaced-repetition` practice.',
        });
        const topicJa = store.createTopic({
          title: '日文隔离文档',
          body: '間隔反復で記憶の定着率を高める。',
        });

        const lookupPhrase = store.lookupVocab('memory trace', topicEn.id);
        assert.equal(
          lookupPhrase.sentence,
          'A memory trace strengthens with spaced-repetition practice.',
        );

        const savedPhrase = store.upsertVocab({
          word: 'memory trace',
          meaning: '记忆痕迹',
          status: 'learning',
          level: 2,
          topic_id: topicEn.id,
        });
        const cardRes = await store.createVocabCard(savedPhrase.id, {
          topic_id: topicEn.id,
          meaning: '记忆痕迹',
        });
        assert.equal(
          cardRes.card.front,
          'A {{c1::memory trace}} strengthens with spaced-repetition practice.',
        );

        // 其他文档的 learning 词不得泄漏到日文文档的 topic_id 词表
        const jaVocab = store.listVocab(topicJa.id);
        assert.ok(
          !jaVocab.words.some((w) => w.normalized === 'memory trace'),
          'topic_id 查询不应泄漏其他文档的 learning 词',
        );

        // 批量标熟仅传非功能词即可使覆盖率达到 100%（不把 a / with 写入全局词库）
        const topicSimple = store.createTopic({
          title: '功能词覆盖率一致性',
          body: 'A zephyr and the quartz shimmer with light.',
        });
        const res = store.batchMarkVocabKnown({
          words: ['zephyr', 'quartz', 'shimmer', 'light'],
          topic_id: topicSimple.id,
        });
        assert.equal(res.marked_count, 4);
        assert.equal(res.payload.stats.unseen_tokens, 0);
        assert.equal(res.payload.stats.coverage, 1);
        const globalNorms = new Set(store.listVocab(null).words.map((w) => w.normalized));
        assert.ok(!globalNorms.has('a') && !globalNorms.has('the') && !globalNorms.has('and'));

        // N1 回归：同名标题不截断为裸壳，重复词按 block_uid 取对应段落上下文
        const topicDup = store.createTopic({
          title: '重复词与同名标题回归',
          body: [
            '# Memory Trace',
            '',
            'First paragraph: the lantern glimmers over silent water.',
            '',
            'Second paragraph: the **memory** trace and iron lantern guide recall.',
          ].join('\n'),
        });
        const loadedDup = store.getTopic(topicDup.id);
        assert.ok(loadedDup && loadedDup.blocks && loadedDup.blocks.length >= 3);
        const secondParaUid = loadedDup!.blocks![2]!.uid;

        // 即使未传 block_uid，同名标题 "# Memory Trace" 也不应压过正文完整句
        const headingSkipped = store.lookupVocab('memory trace', topicDup.id);
        assert.equal(
          headingSkipped.sentence,
          'Second paragraph: the memory trace and iron lantern guide recall.',
        );

        // 传第二段 block_uid 查重复词 lantern，返回第二段例句而非第一段
        const secondLantern = store.lookupVocab('lantern', topicDup.id, secondParaUid);
        assert.equal(
          secondLantern.sentence,
          'Second paragraph: the memory trace and iron lantern guide recall.',
        );
        assert.equal(secondLantern.block_uid, secondParaUid);

        // 仅传 block_uid 制卡（不传 sentence）也应从该块抽取上下文
        const savedLantern = store.upsertVocab({
          word: 'lantern',
          meaning: '提灯',
          status: 'learning',
          level: 1,
          topic_id: topicDup.id,
          block_uid: secondParaUid,
        });
        const lanternCard = await store.createVocabCard(savedLantern.id, {
          topic_id: topicDup.id,
          block_uid: secondParaUid,
          meaning: '提灯',
        });
        assert.equal(
          lanternCard.card.front,
          'Second paragraph: the memory trace and iron {{c1::lantern}} guide recall.',
        );
      },
      { init: false },
    );
  });
});
