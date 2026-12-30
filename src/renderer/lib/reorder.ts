/**
 * v0.4 sidebar drag ordering helpers — pure functions so they can be unit tested without a DOM.
 *
 * The persisted order is a list of ids. Items missing from the list keep their original relative order
 * and are appended at the end; unknown ids in the list are ignored.
 */

export function applyOrder<T extends { id: string }>(items: T[], order: string[] | undefined | null): T[] {
  if (!order || order.length === 0) return [...items];
  const index = new Map<string, number>();
  order.forEach((id, i) => {
    if (!index.has(id)) index.set(id, i);
  });
  return items
    .map((item, originalIndex) => ({ item, originalIndex, rank: index.has(item.id) ? (index.get(item.id) as number) : Number.MAX_SAFE_INTEGER }))
    .sort((a, b) => a.rank - b.rank || a.originalIndex - b.originalIndex)
    .map((x) => x.item);
}

/** Move the item at `fromId` so that it sits before `toId` (or to the end when `toId` is null). */
export function reorderIds(currentIds: string[], fromId: string, toId: string | null): string[] {
  const ids = currentIds.filter(Boolean);
  if (!ids.includes(fromId)) return ids;
  const without = ids.filter((id) => id !== fromId);
  if (!toId) return [...without, fromId];
  const idx = without.indexOf(toId);
  if (idx < 0) return ids;
  return [...without.slice(0, idx), fromId, ...without.slice(idx)];
}

/** Full current order after a drag: starts from the visible (filtered) order + the persisted order. */
export function buildOrderAfterDrag(allItems: Array<{ id: string }>, persistedOrder: string[] | undefined, fromId: string, toId: string | null): string[] {
  const full = applyOrder(allItems, persistedOrder);
  return reorderIds(
    full.map((x) => x.id),
    fromId,
    toId,
  );
}
