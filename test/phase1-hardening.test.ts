import assert from 'node:assert/strict';
import http from 'node:http';
import { describe, it } from 'node:test';
import { ValidationError } from '../server/errors.ts';
import { decodePathParam, optionalQueryNumber } from '../server/http/httpUtils.ts';
import { assertSafeExternalUrl } from '../server/vault/vaultClipAndExport.ts';
import { withTempStore } from './helpers.ts';

describe('Phase 1: 后端性能缓存、Singleflight 与安全加固', () => {
  it('assertSafeExternalUrl 拦截 IPv4/IPv6 内网、CGNAT 与 IPv6 映射本地地址', () => {
    const blocked = [
      'http://127.0.0.1:8080/secret',
      'http://localhost:3000/api',
      'http://169.254.169.254/latest/meta-data',
      'http://10.0.0.1/internal',
      'http://100.64.0.1/cgnat',
      'http://172.16.0.5/corp',
      'http://192.168.1.1/router',
      'http://[::1]/loopback',
      'http://[::ffff:127.0.0.1]/mapped',
      'http://[::ffff:169.254.169.254]/meta',
      'file:///etc/passwd',
    ];
    for (const url of blocked) {
      assert.throws(() => assertSafeExternalUrl(url, false), ValidationError, `应拦截 ${url}`);
    }
    assert.equal(assertSafeExternalUrl('https://example.com/article', false).hostname, 'example.com');
  });

  it('importVaultUrl 手动校验重定向链路，拦截 302 跳转至内网云元数据地址', async () => {
    const server = http.createServer((_req, res) => {
      res.writeHead(302, { Location: 'http://169.254.169.254/latest/meta-data/' });
      res.end();
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;

    try {
      await withTempStore(async (store) => {
        await assert.rejects(
          () =>
            store.importVaultUrl(
              { url: `http://127.0.0.1:${port}/redirect-to-metadata` },
              { allowLoopbackForTest: true },
            ),
          (err: unknown) => err instanceof ValidationError && err.message.includes('SSRF'),
        );
      });
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('decodePathParam 与 optionalQueryNumber 拦截非法编码与非有限数字', () => {
    assert.equal(decodePathParam('top_%E6%B5%8B%E8%AF%95'), 'top_测试');
    assert.throws(() => decodePathParam('%E0%A4%A', 'topic_id'), ValidationError);

    const url = new URL('http://localhost/api/stream?horizon_sec=999999999&bad=NaN');
    assert.equal(optionalQueryNumber(url, 'horizon_sec', { min: 0, max: 1000 }), 1000);
    assert.equal(optionalQueryNumber(url, 'missing'), undefined);
    assert.throws(() => optionalQueryNumber(url, 'bad'), ValidationError);
  });

  it('getMemoryAnalytics 命中修订缓存、合并并发 Singleflight 并在写入后精确失效', async () => {
    await withTempStore(async (store) => {
      await store.switchEngine('fsrs-6');
      const root = store.createTopic({ title: '根主题', body: '链接 [[子主题]]', priority: 80 });
      const child = store.createTopic({
        title: '子主题',
        body: '子内容',
        parent_id: root.id,
        priority: 70,
      });
      await store.createCard({ topic_id: child.id, kind: 'qa', front: 'Q1', back: 'A1' });

      // Concurrent calls coalesce via Singleflight and return identical cached payload reference
      const [a, b] = await Promise.all([
        store.getMemoryAnalytics({ days: 30, forecastDays: 14 }),
        store.getMemoryAnalytics({ days: 30, forecastDays: 14 }),
      ]);
      assert.strictEqual(a, b, '并发请求应由 Singleflight 合并为同一实例');
      const rootNode = a.remnote_tree.find((n) => n.id === root.id)!;
      assert.equal(rootNode.own_cards, 0);
      assert.equal(rootNode.total_cards, 1, 'O(N) 后序 DP 必须准确汇总子树卡片数');
      assert.equal(rootNode.outlinks_count, 1, '出链数必须与知识图谱一致');

      // Second read hits cache
      const c = await store.getMemoryAnalytics({ days: 30, forecastDays: 14 });
      assert.strictEqual(c, a, '修订未变时应直接命中 analyticsCache');

      // Writing a new card invalidates cache immediately
      await store.createCard({ topic_id: root.id, kind: 'qa', front: 'Q2', back: 'A2' });
      const afterWrite = await store.getMemoryAnalytics({ days: 30, forecastDays: 14 });
      assert.notStrictEqual(afterWrite, a, '写操作后缓存必须立即失效');
      assert.equal(afterWrite.remnote_tree.find((n) => n.id === root.id)?.total_cards, 2);
    });
  });
});
