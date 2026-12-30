import { describe, expect, it } from 'vitest';
import { applyOrder, buildOrderAfterDrag, reorderIds } from '../src/renderer/lib/reorder';

describe('sidebar drag ordering helpers', () => {
  it('applyOrder keeps unknown-order items in their original relative order and appends them', () => {
    const items = [{ id: 'a' }, { id: 'b' }, { id: 'c' }];
    expect(applyOrder(items, ['c', 'a'])).toEqual([{ id: 'c' }, { id: 'a' }, { id: 'b' }]);
    expect(applyOrder(items, [])).toEqual(items);
    expect(applyOrder(items, undefined)).toEqual(items);
    // duplicated ids in the persisted order are deduped by first occurrence
    expect(applyOrder(items, ['c', 'c', 'a'])).toEqual([{ id: 'c' }, { id: 'a' }, { id: 'b' }]);
    // unknown ids in the order list are ignored
    expect(applyOrder(items, ['x', 'b'])).toEqual([{ id: 'b' }, { id: 'a' }, { id: 'c' }]);
  });

  it('reorderIds moves an item before a target (or to the end)', () => {
    expect(reorderIds(['a', 'b', 'c', 'd'], 'a', 'c')).toEqual(['b', 'a', 'c', 'd']);
    expect(reorderIds(['a', 'b', 'c'], 'c', 'a')).toEqual(['c', 'a', 'b']);
    expect(reorderIds(['a', 'b', 'c'], 'a', null)).toEqual(['b', 'c', 'a']);
    // moving to its own position is a no-op
    expect(reorderIds(['a', 'b', 'c'], 'b', 'b')).toEqual(['a', 'b', 'c']);
    // unknown id is a no-op
    expect(reorderIds(['a', 'b'], 'x', 'a')).toEqual(['a', 'b']);
  });

  it('buildOrderAfterDrag merges the visible (filtered) order with the persisted order', () => {
    const all = [{ id: 'a' }, { id: 'b' }, { id: 'c' }, { id: 'd' }];
    expect(buildOrderAfterDrag(all, ['c', 'a'], 'a', 'd')).toEqual(['c', 'b', 'a', 'd']); // drop ON d = take d's place
    expect(buildOrderAfterDrag(all, undefined, 'b', 'a')).toEqual(['b', 'a', 'c', 'd']);
  });
});
