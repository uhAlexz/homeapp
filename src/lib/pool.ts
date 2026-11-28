/**
 * Run `fn` over `items` with at most `concurrency` in flight, preserving input
 * order in the returned results. The first rejection propagates (remaining
 * workers stop picking up new items); callers that want per-item failures
 * should catch inside `fn` and return a result object instead.
 */
export async function runPool<T, R>(
  items: readonly T[],
  concurrency: number,
  fn: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < items.length) {
      const i = next++;
      results[i] = await fn(items[i], i);
    }
  };
  const workers = Array.from({ length: Math.min(Math.max(1, concurrency), items.length) }, worker);
  await Promise.all(workers);
  return results;
}
