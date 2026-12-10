export interface RecallCand {
  id: string;
  recall: number;
  numId: number;
}

export interface UnseenCand {
  id: string;
  prio: number;
  created: number;
  numId: number;
}

export function isBetterRecall(a: RecallCand, b: RecallCand): boolean {
  return a.recall !== b.recall ? a.recall < b.recall : a.numId < b.numId;
}

export function isBetterUnseen(a: UnseenCand, b: UnseenCand): boolean {
  return a.prio !== b.prio
    ? a.prio > b.prio
    : a.created !== b.created
      ? a.created < b.created
      : a.numId < b.numId;
}

export function compareRecallAsc(a: RecallCand, b: RecallCand): number {
  return a.recall !== b.recall ? a.recall - b.recall : a.numId - b.numId;
}

export function compareUnseenAsc(a: UnseenCand, b: UnseenCand): number {
  return a.prio !== b.prio
    ? b.prio - a.prio
    : a.created !== b.created
      ? a.created - b.created
      : a.numId - b.numId;
}

export function pushTopK<T>(
  heap: T[],
  item: T,
  k: number,
  isBetter: (a: T, b: T) => boolean,
): void {
  if (!Number.isFinite(k) || k <= 0) return;
  const cap = Math.trunc(k);
  if (cap <= 0) return;
  if (heap.length < cap) {
    heap.push(item);
    let idx = heap.length - 1;
    while (idx > 0) {
      const parent = (idx - 1) >> 1;
      if (!isBetter(heap[parent]!, heap[idx]!)) break;
      const tmp = heap[parent]!;
      heap[parent] = heap[idx]!;
      heap[idx] = tmp;
      idx = parent;
    }
    return;
  }
  if (!isBetter(item, heap[0]!)) return;
  heap[0] = item;
  let idx = 0;
  const n = heap.length;
  while (true) {
    const left = idx * 2 + 1;
    const right = left + 1;
    let worst = idx;
    if (left < n && isBetter(heap[worst]!, heap[left]!)) worst = left;
    if (right < n && isBetter(heap[worst]!, heap[right]!)) worst = right;
    if (worst === idx) break;
    const tmp = heap[idx]!;
    heap[idx] = heap[worst]!;
    heap[worst] = tmp;
    idx = worst;
  }
}
