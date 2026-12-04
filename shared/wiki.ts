/**
 * 双链标题归一化与目标查找（前后端同构）。
 *
 * MOC 里写的是 `[[01-工具一-行为预判与动力学总览]]`，文档树里的真标题是
 * `工具一 · 行为预判与动力学总览`。只去掉编号与分隔符，保留文字本身。
 */
export function normalizeWikiTitle(raw: string): string {
  return raw
    .trim()
    .replace(/^\d{1,3}\s*[-–—.、_)）]*\s*/, '')
    .replace(/[\s·・\-–—_/\\()[\]{}"'“”‘’.,，。:：;；!?！？|]+/g, '')
    .toLowerCase();
}

/** 在文档集合里找双链目标：先归一化精确命中，再允许长前缀/包含匹配。 */
export function findTopicByWikiTitle<T extends { title: string }>(topics: readonly T[], raw: string): T | null {
  const needle = normalizeWikiTitle(raw);
  if (!needle) return null;

  let prefix: T | null = null;
  for (const topic of topics) {
    const normalized = normalizeWikiTitle(topic.title);
    if (normalized === needle) return topic;
    if (!prefix && needle.length >= 4 && normalized.startsWith(needle)) prefix = topic;
  }
  if (prefix) return prefix;

  for (const topic of topics) {
    const normalized = normalizeWikiTitle(topic.title);
    if (needle.length >= 4 && normalized.includes(needle)) return topic;
  }
  return null;
}
