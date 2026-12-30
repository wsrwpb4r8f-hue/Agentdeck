import { describe, expect, it } from 'vitest';
import { allEnKeys, allZhKeys, makeT, missingKeys } from '../src/renderer/i18n';

describe('i18n zh / en parity (zero missing keys)', () => {
  it('has no zh keys missing in en and no en-only keys', () => {
    expect(missingKeys()).toEqual([]);
    expect(allEnKeys().filter((k) => !allZhKeys().includes(k))).toEqual([]);
    expect(allZhKeys().filter((k) => !allEnKeys().includes(k))).toEqual([]);
  });

  it('has no empty translations and supports {var} interpolation', () => {
    const tEn = makeT('en');
    const tZh = makeT('zh');
    for (const k of allZhKeys()) {
      expect(tEn(k).trim().length, `empty en: ${k}`).toBeGreaterThan(0);
      expect(tZh(k).trim().length, `empty zh: ${k}`).toBeGreaterThan(0);
    }
    expect(tEn('studio.retry.failed', { n: 3 })).toContain('3');
    expect(tZh('palette.account.open', { name: 'Muse' })).toContain('Muse');
    expect(tEn('does.not.exist')).toBe('does.not.exist');
  });
});
