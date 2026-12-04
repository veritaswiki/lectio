import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { findTopicByWikiTitle, normalizeWikiTitle } from '../shared/wiki.ts';
import { makeTopic } from './helpers.ts';

describe('双链标题解析', () => {
  it('去掉编号、空格与间隔符后保持同一把钥匙', () => {
    assert.equal(
      normalizeWikiTitle('01-工具一-行为预判与动力学总览'),
      normalizeWikiTitle('工具一 · 行为预判与动力学总览'),
    );
  });

  it('精确命中真实文档，而不是猜同义词', () => {
    const topics = [
      makeTopic('a', '工具一 · 行为预判与动力学总览', { body_loaded: true }),
      makeTopic('b', '工具三 · 俄狄浦斯期（一生人际关系的缩影）', { body_loaded: true }),
    ];
    assert.equal(findTopicByWikiTitle(topics, '01-工具一-行为预判与动力学总览')?.id, 'a');
  });

  it('短链接可以用前缀指向完整标题', () => {
    const topics = [
      makeTopic('b', '工具三 · 俄狄浦斯期（一生人际关系的缩影）', { body_loaded: true }),
    ];
    assert.equal(findTopicByWikiTitle(topics, '03-工具三-俄狄浦斯期')?.id, 'b');
  });

  it('找不到时返回 null，交给界面提示', () => {
    const topics = [makeTopic('a', '工具一 · 行为预判与动力学总览', { body_loaded: true })];
    assert.equal(findTopicByWikiTitle(topics, '11-数据库-工具与概念索引'), null);
  });
});
