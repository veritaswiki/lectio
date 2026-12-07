import assert from 'node:assert/strict';
import http from 'node:http';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, it } from 'node:test';
import { StoreContext } from '../server/db/context.ts';
import { SCHEMA_VERSION } from '../server/db/migrations.ts';
import {
  listCachedPosForWords,
  lookupDictHintOnline,
  mergeDictResults,
  parseDictCnHtml,
  parseIcibaPayload,
  parseMyMemoryPayload,
  parseYoudaoPayload,
  readCachedDictHint,
} from '../server/domains/dictLookupService.ts';
import { createApiHandler } from '../server/router.ts';
import { SymbioteStore } from '../server/store.ts';
import {
  ALL_POS_STYLE_GROUPS,
  POS_STYLE_META,
  normalizePosShort,
  posShortToStyleGroup,
  posStyleGroupToCoreTag,
  segmentTextWithPosStyle,
} from '../shared/posTagger.ts';
import type { PosStyleGroup, PosTag, VocabWord } from '../shared/types.ts';
import {
  queryRow,
  queryRows,
  withTempDir,
  withTempStore,
  type NameRow,
  type PragmaUserVersionRow,
  type TableColumnRow,
} from './helpers.ts';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
  });
}

function htmlResponse(body: string, status = 200): Response {
  return new Response(body, {
    status,
    headers: { 'Content-Type': 'text/html; charset=utf-8' },
  });
}

describe('多源公开词典解析、SQLite 缓存、vocab_words.pos 与方案 A 词性工具', () => {
  it('词霸解析：保留 vt./vi./vt.& vi./n. 细分、音标、https 音频与词形变化', () => {
    const parsed = parseIcibaPayload(
      {
        message: {
          baesInfo: {
            word_name: 'sleep',
            exchange: {
              word_third: ['sleeps'],
              word_past: ['slept'],
              word_done: ['slept'],
              word_ing: ['sleeping'],
            },
            symbols: [
              {
                ph_en: 'sliːp',
                ph_am: 'sliːp',
                ph_en_mp3: 'http://res.iciba.com/uk/sleep.mp3',
                ph_am_mp3: 'http://res.iciba.com/us/sleep.mp3',
                ph_tts_mp3: 'http://res-tts.iciba.com/sleep.mp3',
                parts: [
                  { part: 'vi.', means: ['睡，睡觉', '处于休眠状态'] },
                  { part: 'vt.', means: ['为…提供床位；提供住宿'] },
                  { part: 'vt.& vi.', means: ['睡过；在睡眠中度过'] },
                  { part: 'n.', means: ['睡眠'] },
                ],
              },
            ],
          },
        },
      },
      'sleep',
    );

    assert.ok(parsed);
    assert.equal(parsed.headword, 'sleep');
    assert.equal(parsed.phoneticUk, '/sliːp/');
    assert.equal(parsed.phoneticUs, '/sliːp/');
    assert.equal(parsed.audioUkUrl, 'https://res.iciba.com/uk/sleep.mp3');
    assert.equal(parsed.audioUsUrl, 'https://res.iciba.com/us/sleep.mp3');
    assert.equal(parsed.audioUrl, 'https://res.iciba.com/us/sleep.mp3');
    assert.deepEqual(
      parsed.senses.map((sense) => ({ pos: sense.pos, group: sense.posGroup })),
      [
        { pos: 'vi.', group: 'verb_vi' },
        { pos: 'vt.', group: 'verb_vt' },
        { pos: 'v.', group: 'verb' },
        { pos: 'n.', group: 'noun' },
      ],
    );
    assert.deepEqual(parsed.senses[1]?.glosses, ['为…提供床位', '提供住宿']);
    assert.deepEqual(parsed.inflections, [
      { label: '第三人称单数', value: 'sleeps' },
      { label: '过去式', value: 'slept' },
      { label: '过去分词', value: 'slept' },
      { label: '现在分词', value: 'sleeping' },
    ]);

    const phraseFallback = parseIcibaPayload(
      {
        message: {
          baesInfo: {
            word_name: 'in the long run',
            translate_result: '从长远来看',
          },
        },
      },
      'in the long run',
    );
    assert.ok(phraseFallback);
    assert.equal(phraseFallback.senses[0]?.pos, 'phrase');
    assert.deepEqual(phraseFallback.senses[0]?.glosses, ['从长远来看']);
  });

  it('有道解析：分词性拆条、跳过纯人名条目、多词短语 web_trans 归入 phrase 且保留原音标语音参数', () => {
    const wordParsed = parseYoudaoPayload(
      {
        input: 'make',
        ec: {
          word: [
            {
              ukphone: 'meɪk',
              usphone: 'meɪk',
              ukspeech: 'make&type=1',
              usspeech: 'make&type=2',
              'return-phrase': { l: { i: 'make' } },
              wfs: [
                { wf: { name: '过去式', value: 'made' } },
                { wf: { name: '现在分词', value: 'making' } },
              ],
              trs: [
                { tr: [{ l: { i: ['vt. 制造；制定，拟定；（机器等）产生'] } }] },
                { tr: [{ l: { i: ['n. 品牌；构造'] } }] },
                { tr: [{ l: { i: ['【名】 （Make）（塞、南非）马克（人名）'] } }] },
              ],
            },
          ],
        },
      },
      'make',
    );

    assert.ok(wordParsed);
    assert.equal(wordParsed.audioUkUrl, 'https://dict.youdao.com/dictvoice?audio=make&type=1');
    assert.equal(wordParsed.audioUsUrl, 'https://dict.youdao.com/dictvoice?audio=make&type=2');
    assert.equal(wordParsed.senses.length, 2);
    assert.equal(wordParsed.senses[0]?.pos, 'vt.');
    assert.equal(wordParsed.senses[0]?.posGroup, 'verb_vt');
    assert.deepEqual(wordParsed.senses[0]?.glosses, ['制造', '制定，拟定', '（机器等）产生']);
    assert.ok(!wordParsed.senses.some((sense) => sense.glosses.some((g) => g.includes('马克'))));
    assert.equal(wordParsed.inflections?.length, 2);

    const phraseParsed = parseYoudaoPayload(
      {
        input: 'spaced repetition',
        ec: {
          word: [
            {
              usphone: 'speɪst ˌrepəˈtɪʃn',
              usspeech: 'spaced+repetition&type=2',
              'return-phrase': { l: { i: 'spaced repetition' } },
              trs: [{ tr: [{ l: { i: ['n. 间隔重复（又称分散重复）'] } }] }],
            },
          ],
        },
        web_trans: {
          'web-translation': [
            {
              '@same': 'true',
              key: 'spaced repetition',
              trans: [
                { value: '间隔重复' },
                { value: '间歇重复' },
                { value: '间格重复' },
                { value: '间隔复现' },
                { value: '第五条应截断' },
              ],
            },
          ],
        },
      },
      'spaced repetition',
    );

    assert.ok(phraseParsed);
    const phraseSense = phraseParsed.senses.find((sense) => sense.pos === 'phrase');
    assert.ok(phraseSense);
    assert.deepEqual(phraseSense.glosses, ['间隔重复', '间歇重复', '间格重复', '间隔复现']);
    assert.equal(phraseSense.items?.[0]?.source, '网络');

    const nameOnlyParsed = parseYoudaoPayload(
      {
        input: 'Ebbinghaus',
        ec: {
          word: [
            {
              'return-phrase': { l: { i: 'Ebbinghaus' } },
              trs: [{ tr: [{ l: { i: ['【名】 （Ebbinghaus）艾宾浩斯（人名）'] } }] }],
            },
          ],
        },
      },
      'Ebbinghaus',
    );
    assert.ok(nameOnlyParsed);
    assert.ok(nameOnlyParsed.senses[0]?.glosses[0]?.includes('艾宾浩斯'));
  });

  it('海词 HTML 与 MyMemory 兜底解析（多词短语/非英文语种、过滤报错与原文回显）', () => {
    const dictCn = parseDictCnHtml(
      `<html><body><span class='g b'>Define <span class='k'>resilience</span> :</span><span class='p'> [rɪ'zɪliəns]</span><br><div id="e">n.适应力；弹性<br>vi.弹回</div></body></html>`,
      'resilience',
    );
    assert.ok(dictCn);
    assert.equal(dictCn.headword, 'resilience');
    assert.equal(dictCn.phonetic, "/rɪ'zɪliəns/");
    assert.equal(dictCn.senses.length, 2);
    assert.equal(dictCn.senses[0]?.pos, 'n.');
    assert.deepEqual(dictCn.senses[0]?.glosses, ['适应力', '弹性']);
    assert.equal(dictCn.senses[1]?.pos, 'vi.');

    assert.equal(
      parseDictCnHtml(`<div id="e">Not Defined</div>`, 'xyzunknown'),
      null,
    );

    const frMemory = parseMyMemoryPayload(
      {
        responseData: { translatedText: '工作记忆', match: 0.96 },
        quotaFinished: false,
        responseStatus: 200,
        matches: [
          { translation: '工作记忆', match: 0.96 },
          { translation: '运作记忆', match: 0.88 },
          { translation: 'mémoire de travail', match: 0.95 },
          { translation: '低分候选', match: 0.3 },
        ],
      },
      'mémoire de travail',
    );
    assert.ok(frMemory);
    assert.equal(frMemory.senses[0]?.pos, 'phrase');
    assert.deepEqual(frMemory.senses[0]?.glosses, ['工作记忆', '运作记忆']);
    assert.equal(frMemory.senses[0]?.items?.[0]?.source, '翻译');

    assert.equal(
      parseMyMemoryPayload(
        {
          responseData: { translatedText: 'MYMEMORY WARNING: YOU USED ALL AVAILABLE FREE TRANSLATIONS' },
          quotaFinished: true,
          responseStatus: 200,
        },
        'test',
      ),
      null,
    );
    assert.equal(
      parseMyMemoryPayload(
        {
          responseData: { translatedText: 'spaced repetition' },
          quotaFinished: false,
          responseStatus: 200,
        },
        'spaced repetition',
      ),
      null,
    );
  });

  it('mergeDictResults 严格区分 vt./vi./v.、去重并遵守条数上限', () => {
    const merged = mergeDictResults(
      [
        {
          source: '词霸',
          headword: 'develop',
          phoneticUk: '/dɪˈveləp/',
          senses: [
            {
              pos: 'vt.',
              posGroup: 'verb_vt',
              glosses: ['开发', '研制', '养成', '冲印', '阐发', '培育'],
            },
            {
              pos: 'vi.',
              posGroup: 'verb_vi',
              glosses: ['发展', '成长', '显现', '患病'],
            },
          ],
        },
        {
          source: '有道',
          headword: 'develop',
          phoneticUs: '/dɪˈveləp/',
          senses: [
            {
              pos: 'vt.',
              posGroup: 'verb_vt',
              glosses: ['开发', '扩展', '形成', '推进', '建设', '强化', '超出上限第十一条'],
            },
            {
              pos: 'vt.& vi.',
              posGroup: 'verb',
              glosses: ['演变', '发育', '兴起', '展开'],
            },
          ],
        },
      ],
      { query: 'develop', lang: 'en' },
    );

    assert.ok(merged);
    assert.deepEqual(
      merged.senses?.map((sense) => sense.pos),
      ['vt.', 'vi.', 'v.'],
    );
    assert.equal(merged.senses?.[0]?.glosses.length, 10);
    assert.ok(merged.glosses.length <= 16);
    assert.equal(merged.pos, 'vt.');
    assert.deepEqual(merged.sources, ['词霸', '有道']);
  });

  it('外网超时与 500 优雅降级至内置离线词典，不抛错且正常清理 timer', async () => {
    await withTempDir(async (dir) => {
      const ctx = new StoreContext(dir);
      try {
        const serverErrorFetch: typeof fetch = async () => new Response('Server Error', { status: 500 });
        const fallback500 = await lookupDictHintOnline(ctx, 'retrievability', {
          fetchImpl: serverErrorFetch,
          timeoutMs: 120,
        });
        assert.ok(fallback500);
        assert.equal(fallback500.headword, 'retrievability');
        assert.ok(fallback500.glosses.some((g) => g.includes('可提取性')));
        assert.equal(fallback500.cached, false);
        assert.deepEqual(fallback500.sources, ['内置']);

        let abortedCount = 0;
        const timeoutFetch: typeof fetch = async (_input, init) =>
          new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener('abort', () => {
              abortedCount += 1;
              reject(new DOMException('Aborted', 'AbortError'));
            });
          });
        const fallbackTimeout = await lookupDictHintOnline(ctx, 'predicts', {
          fetchImpl: timeoutFetch,
          timeoutMs: 60,
        });
        assert.ok(fallbackTimeout);
        assert.equal(fallbackTimeout.headword, 'predict');
        assert.ok(abortedCount >= 2, '超时应触发 AbortController 中止所有在途请求');
      } finally {
        await ctx.close();
      }
    }, 'symbiote-dict-fallback-');
  });

  it('SQLite dict_cache 写入、二次查询零网络命中与过期缓存容灾回退', async () => {
    await withTempDir(async (dir) => {
      const ctx = new StoreContext(dir);
      try {
        let fetchCalls = 0;
        const urls: string[] = [];
        const mockFetch: typeof fetch = async (input) => {
          const url = String(input);
          fetchCalls += 1;
          urls.push(url);
          if (url.includes('dict-mobile.iciba.com')) {
            return jsonResponse({
              message: {
                baesInfo: {
                  word_name: 'arrive',
                  symbols: [
                    {
                      ph_en: 'əˈraɪv',
                      ph_am: 'əˈraɪv',
                      ph_am_mp3: 'http://res.iciba.com/arrive.mp3',
                      parts: [{ part: 'vi.', means: ['到达', '降临'] }],
                    },
                  ],
                },
              },
            });
          }
          if (url.includes('dict.youdao.com')) {
            return jsonResponse({
              input: 'arrive',
              ec: {
                word: [
                  {
                    usphone: 'əˈraɪv',
                    usspeech: 'arrive&type=2',
                    trs: [{ tr: [{ l: { i: ['vi. 抵达；发生'] } }] }],
                  },
                ],
              },
            });
          }
          return new Response('Not Found', { status: 404 });
        };

        const first = await lookupDictHintOnline(ctx, 'arrive', { fetchImpl: mockFetch });
        assert.ok(first);
        assert.equal(first.cached, false);
        assert.equal(first.pos, 'vi.');
        assert.equal(first.senses?.[0]?.posGroup, 'verb_vi');
        assert.equal(fetchCalls, 2);
        assert.ok(urls.every((u) => !u.includes('googleapis.com') && !u.includes('dictionaryapi.dev')));

        fetchCalls = 0;
        const second = await lookupDictHintOnline(ctx, 'Arrive', { fetchImpl: mockFetch });
        assert.ok(second);
        assert.equal(second.cached, true);
        assert.equal(second.pos, 'vi.');
        assert.equal(fetchCalls, 0, '二次查询命中 SQLite 缓存时 fetch 调用次数应为 0');

        const cachedDirect = readCachedDictHint(ctx, 'arrive', 'en');
        assert.ok(cachedDirect);
        assert.equal(cachedDirect.cached, true);
        assert.deepEqual(listCachedPosForWords(ctx, ['arrives', 'arrive', 'unknown'], 'en'), {
          arrive: 'vi.',
        });

        // 将缓存时间拨回 60 天前，验证外网全失败时自动回退到过期缓存
        ctx.execRun(
          'UPDATE dict_cache SET updated_at = ? WHERE lang = ? AND normalized = ?',
          Date.now() - 60 * 24 * 60 * 60 * 1000,
          'en',
          'arrive',
        );
        const failingFetch: typeof fetch = async () => new Response('Unavailable', { status: 503 });
        const staleFallback = await lookupDictHintOnline(ctx, 'arrive', { fetchImpl: failingFetch });
        assert.ok(staleFallback);
        assert.equal(staleFallback.cached, true);
        assert.equal(staleFallback.pos, 'vi.');

        // 主源均无释义时自动触发 MyMemory 兜底（非英文法语短语）
        const fallbackUrls: string[] = [];
        const nonEnFetch: typeof fetch = async (input) => {
          const url = String(input);
          fallbackUrls.push(url);
          if (url.includes('mymemory.translated.net')) {
            return jsonResponse({
              responseData: { translatedText: '长期记忆', match: 0.95 },
              quotaFinished: false,
              responseStatus: 200,
            });
          }
          return jsonResponse({});
        };
        const frResult = await lookupDictHintOnline(ctx, 'mémoire durable', {
          lang: 'fr',
          fetchImpl: nonEnFetch,
        });
        assert.ok(frResult);
        assert.equal(frResult.lang, 'fr');
        assert.ok(frResult.glosses.includes('长期记忆'));
        assert.ok(
          fallbackUrls.some((u) => u.includes('mymemory.translated.net') && u.includes('langpair=fr|zh-CN')),
        );
        assert.ok(!fallbackUrls.some((u) => u.includes('dict.cn')), '非英文词条不触发海词');

        // 英文单词在词霸与有道均无释义时自动触发海词备源
        const dictCnUrls: string[] = [];
        const enFallbackFetch: typeof fetch = async (input) => {
          const url = String(input);
          dictCnUrls.push(url);
          if (url.includes('apii.dict.cn')) {
            return htmlResponse(
              `<html><body><span class='k'>resilience</span><span class='p'> [rɪ'zɪliəns]</span><div id="e">n.适应力；弹性</div></body></html>`,
            );
          }
          return jsonResponse({});
        };
        const enFallback = await lookupDictHintOnline(ctx, 'resilience', {
          fetchImpl: enFallbackFetch,
        });
        assert.ok(enFallback);
        assert.equal(enFallback.pos, 'n.');
        assert.ok(enFallback.glosses.includes('适应力'));
        assert.ok(dictCnUrls.some((u) => u.includes('apii.dict.cn')));
      } finally {
        await ctx.close();
      }
    }, 'symbiote-dict-cache-');
  });

  it('迁移 v17、vocab_words.pos 持久化（含 HTTP 路由）与 listVocab 返回 dict_pos_map', async () => {
    await withTempDir(async (dir) => {
      const dbPath = path.join(dir, 'symbiote.db');
      const bootstrap = new SymbioteStore(dir);
      try {
        bootstrap.upsertVocab({ word: 'legacy', meaning: '遗留', status: 'learning' });
      } finally {
        await bootstrap.close();
      }

      const raw = new DatabaseSync(dbPath);
      try {
        raw.exec('DROP TABLE IF EXISTS dict_cache');
        raw.exec('ALTER TABLE vocab_words DROP COLUMN pos');
        raw.exec('PRAGMA user_version = 16');
      } finally {
        raw.close();
      }

      const store = new SymbioteStore(dir);
      try {
        const ver = queryRow<PragmaUserVersionRow>(store.db, 'PRAGMA user_version');
        assert.equal(Number(ver?.user_version), SCHEMA_VERSION);
        assert.ok(SCHEMA_VERSION >= 17);

        const tables = queryRows<NameRow>(
          store.db,
          "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'dict_cache'",
        );
        assert.equal(tables.length, 1);

        const vocabCols = queryRows<TableColumnRow>(store.db, 'PRAGMA table_info(vocab_words)');
        assert.ok(vocabCols.some((col) => col.name === 'pos'));

        const legacyWord = store.listVocab(null).words.find((w) => w.normalized === 'legacy');
        assert.equal(legacyWord?.pos, '');

        // upsertVocab 规范化写入 pos；二次更新未传 pos 保留原值；updateVocab 可更新 pos
        const topic = store.createTopic({
          title: 'POS Integration Topic',
          body: 'She consolidates ideas and arrives early to sleep well.',
        });
        const created = store.upsertVocab({
          word: 'consolidate',
          meaning: '巩固',
          pos: 'v.t.',
          status: 'learning',
          topic_id: topic.id,
        });
        assert.equal(created.pos, 'vt.');

        const keptPos = store.upsertVocab({
          word: 'consolidate',
          meaning: '加强巩固',
          topic_id: topic.id,
        });
        assert.equal(keptPos.pos, 'vt.', '未传 pos 时更新词条应保留原细分词性');

        const patched = store.updateVocab(created.id, { pos: 'vt.& vi.' });
        assert.equal(patched.pos, 'v.');

        const cleared = store.updateVocab(created.id, { pos: '' });
        assert.equal(cleared.pos, '', '传空字符串应清空 pos');

        // 通过 mock fetch 走 lookupVocabOnline 写入 dict_cache，再验证 listVocab 返回 dict_pos_map
        const mockFetch: typeof fetch = async (input) => {
          const url = String(input);
          if (url.includes('dict-mobile.iciba.com')) {
            return jsonResponse({
              message: {
                baesInfo: {
                  word_name: 'arrive',
                  symbols: [{ parts: [{ part: 'vi.', means: ['到达'] }] }],
                },
              },
            });
          }
          return jsonResponse({});
        };
        const onlineRes = await store.lookupVocabOnline('arrive', topic.id, null, {
          fetchImpl: mockFetch,
        });
        assert.equal(onlineRes.dict_hint?.pos, 'vi.');

        const vocabPayload = store.listVocab(topic.id);
        assert.equal(vocabPayload.dict_pos_map?.arrive, 'vi.');

        // 验证 HTTP POST /api/vocab 与 PATCH /api/vocab/:id 透传 pos
        const handler = createApiHandler(store);
        const server = http.createServer((req, res) => {
          void handler(req, res);
        });
        await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
        try {
          const addr = server.address();
          assert.ok(addr && typeof addr === 'object');
          const base = `http://127.0.0.1:${addr.port}`;

          const postRes = await fetch(`${base}/api/vocab`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              word: 'sleep',
              meaning: '睡觉',
              pos: 'v.i.',
              status: 'learning',
              topic_id: topic.id,
            }),
          });
          assert.equal(postRes.status, 201);
          const postJson = (await postRes.json()) as { ok: boolean; data: VocabWord };
          assert.equal(postJson.data.pos, 'vi.');

          const patchRes = await fetch(`${base}/api/vocab/${encodeURIComponent(postJson.data.id)}`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ pos: 'vt.' }),
          });
          assert.equal(patchRes.status, 200);
          const patchJson = (await patchRes.json()) as { ok: boolean; data: VocabWord };
          assert.equal(patchJson.data.pos, 'vt.');

          const clearRes = await fetch(`${base}/api/vocab/${encodeURIComponent(postJson.data.id)}`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ pos: '' }),
          });
          assert.equal(clearRes.status, 200);
          const clearJson = (await clearRes.json()) as { ok: boolean; data: VocabWord };
          assert.equal(clearJson.data.pos, '');

          // dict_cache 已命中 arrive，GET /api/vocab/lookup 走缓存零外网返回 200
          const lookupHttpRes = await fetch(
            `${base}/api/vocab/lookup?word=arrive&topic_id=${encodeURIComponent(topic.id)}`,
          );
          assert.equal(lookupHttpRes.status, 200);
          const lookupHttpJson = (await lookupHttpRes.json()) as {
            ok: boolean;
            data: { dict_hint?: { pos?: string; cached?: boolean } | null };
          };
          assert.equal(lookupHttpJson.ok, true);
          assert.equal(lookupHttpJson.data.dict_hint?.pos, 'vi.');
          assert.equal(lookupHttpJson.data.dict_hint?.cached, true);
        } finally {
          await new Promise<void>((resolve) => server.close(() => resolve()));
        }
      } finally {
        await store.close();
        assert.equal(store.rwkv.isAlive, false);
      }
    }, 'symbiote-v17-');
  });

  it('shared/posTagger 方案 A 映射、规范化与 segmentTextWithPosStyle 优先级覆盖', () => {
    assert.deepEqual(ALL_POS_STYLE_GROUPS, [
      'noun',
      'verb',
      'verb_vt',
      'verb_vi',
      'adj',
      'adv',
      'prep',
      'conj',
      'pron',
    ]);
    assert.equal(POS_STYLE_META.verb_vt.cssVar, '--pos-verb-vt');
    assert.equal(POS_STYLE_META.verb_vt.lineStyle, 'solid');
    assert.equal(POS_STYLE_META.verb_vi.cssVar, '--pos-verb-vi');
    assert.equal(POS_STYLE_META.verb_vi.lineStyle, 'dashed');

    assert.equal(normalizePosShort('vt.& vi.'), 'v.');
    assert.equal(normalizePosShort('vt. & vi.'), 'v.');
    assert.equal(normalizePosShort('vi.& vt.'), 'v.');
    assert.equal(normalizePosShort('vt./vi.'), 'v.');
    assert.equal(normalizePosShort('v.t. & v.i.'), 'v.');
    assert.equal(normalizePosShort('verb'), 'v.');
    assert.equal(normalizePosShort('v.t.'), 'vt.');
    assert.equal(normalizePosShort('vi'), 'vi.');
    assert.equal(normalizePosShort('pl.'), 'n.');
    assert.equal(normalizePosShort('a.'), 'adj.');
    assert.equal(normalizePosShort('ad.'), 'adv.');
    assert.equal(normalizePosShort('短语'), 'phrase');
    assert.equal(normalizePosShort('idiom'), 'phrase');
    assert.equal(normalizePosShort('modal'), 'modal');
    assert.equal(normalizePosShort('abbr.'), 'abbr.');
    assert.equal(normalizePosShort('【名】'), '');
    assert.equal(normalizePosShort(''), '');

    assert.equal(posShortToStyleGroup('vt.'), 'verb_vt');
    assert.equal(posShortToStyleGroup('vi.'), 'verb_vi');
    assert.equal(posShortToStyleGroup('vt.& vi.'), 'verb');
    assert.equal(posShortToStyleGroup('v.'), 'verb');
    assert.equal(posShortToStyleGroup('n.'), 'noun');
    assert.equal(posShortToStyleGroup('adj.'), 'adj');
    assert.equal(posShortToStyleGroup('adv.'), 'adv');
    assert.equal(posShortToStyleGroup('prep.'), 'prep');
    assert.equal(posShortToStyleGroup('conj.'), 'conj');
    assert.equal(posShortToStyleGroup('pron.'), 'pron');
    assert.equal(posShortToStyleGroup('phrase'), null);
    assert.equal(posShortToStyleGroup('abbr.'), null);

    assert.equal(posStyleGroupToCoreTag('verb_vt'), 'verb');
    assert.equal(posStyleGroupToCoreTag('verb_vi'), 'verb');
    assert.equal(posStyleGroupToCoreTag('noun'), 'noun');

    const overrides = new Map<string, PosStyleGroup>([
      ['consolidate', 'verb_vt'],
      ['arrive', 'verb_vi'],
    ]);
    const sentence = 'She consolidates notes and arrives early.';
    const styled = segmentTextWithPosStyle(sentence, undefined, overrides);
    assert.equal(styled.map((seg) => seg.text).join(''), sentence);

    const byWord = new Map(
      styled
        .filter((seg) => seg.kind === 'word')
        .map((seg) => [seg.text.toLowerCase(), { pos: seg.pos, posGroup: seg.posGroup }]),
    );
    assert.deepEqual(byWord.get('consolidates'), { pos: 'verb', posGroup: 'verb_vt' });
    assert.deepEqual(byWord.get('arrives'), { pos: 'verb', posGroup: 'verb_vi' });
    assert.deepEqual(byWord.get('she'), { pos: 'pron', posGroup: 'pron' });
    assert.deepEqual(byWord.get('and'), { pos: 'conj', posGroup: 'conj' });

    // 当 enabledTags 仅启用 verb 时，verb_vt 与 verb_vi 均生效，非动词归回 plain
    const onlyVerbs = segmentTextWithPosStyle(sentence, new Set<PosTag>(['verb']), overrides);
    const verbWords = onlyVerbs
      .filter((seg) => seg.kind === 'word')
      .map((seg) => [seg.text.toLowerCase(), seg.posGroup]);
    assert.deepEqual(verbWords, [
      ['consolidates', 'verb_vt'],
      ['arrives', 'verb_vi'],
    ]);

    // 当 enabledTags 不含 verb 时，即使命中 posOverrides 也不会高亮
    const noVerbs = segmentTextWithPosStyle(sentence, new Set<PosTag>(['noun']), overrides);
    assert.ok(!noVerbs.some((seg) => seg.kind === 'word' && seg.text.toLowerCase() === 'arrives'));
  });
});

// Keep import reference verified for TempStore helper smoke check
describe('SymbioteStore lookupVocabOnline 冒烟验证', () => {
  it('lookupVocab 同步签名保持兼容且优先读取 dict_cache', async () => {
    await withTempStore(
      async (store) => {
        const topic = store.createTopic({
          title: 'Cache Smoke',
          body: 'We observe how memory sleeps quietly.',
        });
        const mockFetch: typeof fetch = async (input) => {
          if (String(input).includes('dict-mobile.iciba.com')) {
            return jsonResponse({
              message: {
                baesInfo: {
                  word_name: 'sleep',
                  symbols: [{ parts: [{ part: 'vi.', means: ['睡觉'] }] }],
                },
              },
            });
          }
          return jsonResponse({});
        };

        await store.lookupVocabOnline('sleep', topic.id, null, { fetchImpl: mockFetch });
        const syncLookup = store.lookupVocab('sleep', topic.id);
        assert.equal(syncLookup.dict_hint?.cached, true);
        assert.equal(syncLookup.dict_hint?.pos, 'vi.');
      },
      { init: false },
    );
  });

  it('lookupVocabOnline 在原词未命中时回退尝试 found.lemma，且异常时不抛错', async () => {
    await withTempStore(
      async (store) => {
        const topic = store.createTopic({
          title: 'Lemma Fallback',
          body: 'She quibbles over minor details.',
        });
        store.upsertVocab({
          word: 'quibble',
          meaning: '吹毛求疵',
          pos: 'vi.',
          status: 'learning',
          topic_id: topic.id,
        });

        const queried: string[] = [];
        const mockFetch: typeof fetch = async (input) => {
          const url = String(input);
          queried.push(url);
          if (url.includes('word=quibble') && !url.includes('quibbles')) {
            return jsonResponse({
              message: {
                baesInfo: {
                  word_name: 'quibble',
                  symbols: [{ parts: [{ part: 'vi.', means: ['吹毛求疵', '诡辩'] }] }],
                },
              },
            });
          }
          return jsonResponse({});
        };

        const res = await store.lookupVocabOnline('quibbles', topic.id, null, {
          fetchImpl: mockFetch,
        });
        assert.equal(res.word?.lemma, 'quibble');
        assert.equal(res.dict_hint?.headword, 'quibble');
        assert.equal(res.dict_hint?.pos, 'vi.');
        assert.ok(queried.some((u) => u.includes('quibbles')));
        assert.ok(queried.some((u) => u.includes('word=quibble') && !u.includes('quibbles')));
      },
      { init: false },
    );
  });
});
