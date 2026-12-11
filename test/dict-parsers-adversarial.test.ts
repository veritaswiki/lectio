import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  parseDictCnHtml,
  parseIcibaPayload,
  parseMyMemoryPayload,
  parseYoudaoPayload,
} from '../server/domains/dictParsers.ts';

function buildNestedArray(depth: number, leaf: unknown): unknown {
  let cur: unknown = leaf;
  for (let i = 0; i < depth; i += 1) cur = [cur];
  return cur;
}

describe('dictParsers adversarial coverage', () => {
  it('parseIcibaPayload handles message.baesInfo, root baesInfo, bare symbols, entities, audio sanitization, and exchange dedup', () => {
    const res = parseIcibaPayload(
      {
        message: {
          baesInfo: {
            word_name: 'resilience',
            symbols: [
              {
                ph_en: 'r&#618;&apos;z&#618;li&#601;ns',
                ph_am: 'r&#618;&#x2c8;z&#618;lj&#601;ns',
                ph_en_mp3: '//res.iciba.com/audio/uk.mp3',
                ph_am_mp3: 'http://res.iciba.com/audio/us.mp3',
                parts: [{ part: 'n.', means: ['弹性', { word_mean: '恢复力' }, { mean: '复原力' }] }],
              },
            ],
            exchange: {
              word_pl: ['resiliences', 'resiliences'],
              word_past: 'resiled',
            },
          },
        },
      },
      'resilience',
    );
    assert.ok(res);
    assert.equal(res.headword, 'resilience');
    assert.equal(res.audioUkUrl, 'https://res.iciba.com/audio/uk.mp3');
    assert.equal(res.audioUsUrl, 'https://res.iciba.com/audio/us.mp3');
    assert.ok(!res.phoneticUk?.includes('&#618;'));
    assert.deepEqual(res.senses[0]?.glosses, ['弹性', '恢复力', '复原力']);
    assert.deepEqual(res.inflections, [
      { label: '过去式', value: 'resiled' },
      { label: '复数', value: 'resiliences' },
    ]);

    const unsafeAudio = parseIcibaPayload({
      symbols: [
        {
          ph_en_mp3: 'javascript:alert(1)',
          ph_am_mp3: 'ftp://example.com/a.mp3',
          ph_tts_mp3: 'https://res.iciba.com/bad\r\n.mp3',
          parts: [{ part: 'n.', means: ['守卫'] }],
        },
      ],
    }, 'guard');
    assert.ok(unsafeAudio);
    assert.equal(unsafeAudio.audioUrl, undefined);
    assert.equal(unsafeAudio.audioUkUrl, undefined);
    assert.equal(unsafeAudio.audioUsUrl, undefined);

    const phraseRes = parseIcibaPayload({ baesInfo: { translate_result: '顺便说一下' } }, 'by the way');
    assert.ok(phraseRes);
    assert.equal(phraseRes.senses[0]?.pos, 'phrase');

    for (const bad of [null, undefined, '', 42, true, [], {}]) {
      assert.equal(parseIcibaPayload(bad, 'x'), null);
    }
  });

  it('parseYoudaoPayload handles deep nesting without stack overflow, human-name fallback, web_trans cap, and audio scheme rejection', () => {
    const deepPayload = {
      ec: {
        word: [
          {
            ukspeech: 'hello&type=1',
            usspeech: 'javascript:alert(1)',
            speech: 'bad\u0000speech',
            trs: [
              { tr: [{ l: { i: buildNestedArray(32, { '#text': '深层释义' }) } }] },
              { pos: 'n.', tran: '安全释义' },
            ],
          },
        ],
      },
    };
    const deepRes = parseYoudaoPayload(deepPayload, 'deep');
    assert.ok(deepRes);
    assert.equal(deepRes.audioUkUrl, 'https://dict.youdao.com/dictvoice?audio=hello&type=1');
    assert.equal(deepRes.audioUsUrl, undefined);
    assert.ok(deepRes.senses.some((s) => s.glosses.includes('安全释义')));

    const mixed = parseYoudaoPayload({
      ec: { word: [{ trs: [{ pos: 'n.', tran: '【名】格林（人名）' }, { pos: 'adj.', tran: '绿色的' }] }] },
    }, 'green');
    assert.ok(mixed);
    assert.ok(mixed.senses.every((s) => !s.glosses.some((g) => g.includes('人名'))));

    const nameOnly = parseYoudaoPayload({
      ec: { word: [{ trs: [{ pos: 'n.', tran: '【名】史密斯（人名）' }] }] },
    }, 'smith');
    assert.ok(nameOnly);
    assert.equal(nameOnly.senses[0]?.pos, 'n.');
    assert.ok(nameOnly.senses[0]?.glosses[0]?.includes('史密斯'));

    const over64 = '超长释义'.repeat(20);
    const webRes = parseYoudaoPayload({
      web_trans: {
        'web-translation': [
          {
            '@same': 'true',
            trans: [
              { value: '一' },
              { value: '一' },
              { value: over64 },
              { value: '二' },
              { value: '三' },
              { value: '四' },
              { value: '五' },
            ],
          },
        ],
      },
    }, 'test');
    assert.ok(webRes);
    assert.deepEqual(webRes.senses[0]?.glosses, ['一', '二', '三', '四']);
  });

  it('parseDictCnHtml extracts headword/phonetic/POS, strips tags, filters not-found, and handles invalid inputs', () => {
    const html =
      '<span class="k">benchmark</span><span class="p">[&#x2c8;bent&#643;]</span>' +
      '<div id="e">vt. &amp; vi. <i>测试</i><br/>adj. <b>基准的</b><br>not defined</div>';
    const res = parseDictCnHtml(html, 'benchmark');
    assert.ok(res);
    assert.equal(res.headword, 'benchmark');
    assert.ok(res.phonetic && !res.phonetic.includes('&#x2c8;'));
    assert.equal(res.senses.length, 2);
    assert.ok(res.senses.every((s) => !s.glosses.some((g) => /not defined/i.test(g))));

    const phrase = parseDictCnHtml('<span class="k">in general</span><div id="e">总的来说</div>', 'in general');
    assert.ok(phrase);
    assert.equal(phrase.senses[0]?.pos, 'phrase');

    assert.equal(parseDictCnHtml('<div id="e">对不起，没有找到</div>', 'x'), null);
    assert.equal(parseDictCnHtml('', 'x'), null);
    assert.equal(parseDictCnHtml('<div>no id e</div>', 'x'), null);
  });

  it('parseMyMemoryPayload enforces quota/status, filters errors/non-CJK/echoes/long/low-score, and caps at 4', () => {
    assert.equal(parseMyMemoryPayload({ quotaFinished: true, responseStatus: 200, responseData: { translatedText: '你好' } }, 'hello'), null);
    assert.equal(parseMyMemoryPayload({ responseStatus: 429, responseData: { translatedText: '你好' } }, 'hello'), null);

    const filtered = parseMyMemoryPayload(
      {
        responseStatus: 200,
        responseData: { translatedText: 'MYMEMORY WARNING: QUOTA EXCEEDED' },
        matches: [
          { translation: 'plain ascii', match: 0.99 },
          { translation: 'hello', match: 0.99 },
          { translation: '超长文本'.repeat(25), match: 0.99 },
          { translation: '低分', match: 0.69 },
          { translation: '一', match: 0.7 },
          { translation: '一', match: 0.8 },
          { translation: '二', match: 0.85 },
          { translation: '三', match: 0.9 },
          { translation: '四', match: 0.95 },
          { translation: '五', match: 0.99 },
        ],
      },
      'hello',
    );
    assert.ok(filtered);
    assert.deepEqual(filtered.senses[0]?.glosses, ['一', '二', '三', '四']);
  });
});
