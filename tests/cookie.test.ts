import { describe, expect, it } from 'vitest';
import { CookieError, parseCookieImport, sanitizeCookiesForExport, toElectronCookie } from '../src/core/cookie';

describe('cookie import parsing & validation', () => {
  it('parses Chrome-extension JSON array and normalizes fields', () => {
    const json = JSON.stringify([
      { name: 'session', value: 'abc', domain: '.chatgpt.com', path: '/', secure: true, httpOnly: true, sameSite: 'no_restriction', expirationDate: 1900000000 },
      { name: 'cf', value: 'xyz', domain: 'chatgpt.com', sameSite: 'lax' },
      { name: 'bad name', value: 'x', domain: 'chatgpt.com' },
      { name: 'crlf', value: 'a\nb', domain: 'chatgpt.com' },
    ]);
    const res = parseCookieImport(json);
    expect(res.format).toBe('json-array');
    expect(res.cookies).toHaveLength(2);
    expect(res.rejected).toBe(2);
    expect(res.cookies[0]).toMatchObject({ name: 'session', domain: 'chatgpt.com', secure: true, httpOnly: true, sameSite: 'no_restriction', expirationDate: 1900000000 });
    expect(res.cookies[1]).toMatchObject({ name: 'cf', path: '/', secure: false, httpOnly: false, sameSite: 'lax' });
  });

  it('parses Playwright storageState JSON', () => {
    const json = JSON.stringify({ cookies: [{ name: 'a', value: '1', domain: 'muse.ai', path: '/', secure: true, sameSite: 'None' }], origins: [] });
    const res = parseCookieImport(json);
    expect(res.format).toBe('json-storage-state');
    expect(res.cookies[0].sameSite).toBe('no_restriction');
  });

  it('parses Netscape cookies.txt including #HttpOnly_ lines', () => {
    const txt = [
      '# Netscape HTTP Cookie File',
      '.chatgpt.com\tTRUE\t/\tTRUE\t1900000000\t__Secure-next-auth\tsecret-value',
      '#HttpOnly_.openai.com\tTRUE\t/\tTRUE\t0\tsession\tabc',
      'bad line without tabs',
    ].join('\n');
    const res = parseCookieImport(txt);
    expect(res.format).toBe('netscape');
    expect(res.cookies).toHaveLength(2);
    expect(res.cookies[0]).toMatchObject({ name: '__Secure-next-auth', value: 'secret-value', domain: 'chatgpt.com', secure: true, expirationDate: 1900000000 });
    expect(res.cookies[1]).toMatchObject({ name: 'session', domain: 'openai.com', httpOnly: true });
    expect(res.cookies[1].expirationDate).toBeUndefined();
    expect(res.rejected).toBe(1);
  });

  it('parses a raw Cookie header with default domain and a JSON name/value map', () => {
    const res = parseCookieImport('a=1; b=2; broken', { defaultDomain: 'https://chat.deepseek.com/' });
    expect(res.format).toBe('header');
    expect(res.cookies.map((c) => [c.name, c.value, c.domain])).toEqual([
      ['a', '1', 'chat.deepseek.com'],
      ['b', '2', 'chat.deepseek.com'],
    ]);
    expect(res.rejected).toBe(1);
    expect(() => parseCookieImport('a=1')).toThrowError(CookieError);
    const map = parseCookieImport(JSON.stringify({ a: '1', b: '2' }), { defaultDomain: 'kimi.com' });
    expect(map.format).toBe('json-map');
    expect(map.cookies).toHaveLength(2);
    expect(() => parseCookieImport(JSON.stringify({ a: '1' }))).toThrowError(CookieError);
  });

  it('filters cookies outside allowedDomains (and counts them)', () => {
    const json = JSON.stringify([
      { name: 'ok', value: '1', domain: '.muse.ai' },
      { name: 'sub', value: '1', domain: 'accounts.meta.com' },
      { name: 'other', value: '1', domain: 'evil.example.com' },
    ]);
    const res = parseCookieImport(json, { allowedDomains: ['muse.ai', 'meta.com'] });
    expect(res.cookies.map((c) => c.name)).toEqual(['ok', 'sub']);
    expect(res.filtered).toBe(1);
    expect(res.rejected).toBe(1);
  });

  it('deduplicates by domain+path+name (last wins) and caps sizes', () => {
    const json = JSON.stringify([
      { name: 'x', value: 'old', domain: 'muse.ai', path: '/' },
      { name: 'x', value: 'new', domain: 'muse.ai', path: '/' },
      { name: 'big', value: 'a'.repeat(9000), domain: 'muse.ai' },
    ]);
    const res = parseCookieImport(json);
    expect(res.cookies).toHaveLength(1);
    expect(res.cookies[0].value).toBe('new');
    expect(res.rejected).toBe(1);
  });

  it('rejects empty input and invalid JSON', () => {
    expect(() => parseCookieImport('   ')).toThrowError(CookieError);
    expect(() => parseCookieImport('[{"name": ')).toThrowError(CookieError);
  });

  it('builds Electron cookie details with a url and exports sanitized JSON', () => {
    const res = parseCookieImport(JSON.stringify([{ name: 'k', value: 'v', domain: '.muse.ai', path: '/app', secure: true, httpOnly: true, expirationDate: 123 }]));
    const details = toElectronCookie(res.cookies[0]);
    expect(details.url).toBe('https://muse.ai/app');
    expect(details).toMatchObject({ name: 'k', value: 'v', path: '/app', secure: true, httpOnly: true, expirationDate: 123 });
    const exported = sanitizeCookiesForExport([
      { name: 'a', value: '1', domain: '.muse.ai', path: '/', secure: true, httpOnly: true, sameSite: 'lax', session: true },
      { name: 'b', value: '2', domain: '.muse.ai', expirationDate: 999 },
      { bad: true } as never,
    ]);
    expect(exported).toHaveLength(2);
    expect(exported[0]).toMatchObject({ name: 'a', value: '1', domain: '.muse.ai', sameSite: 'lax', secure: true });
    expect(exported[1]).toMatchObject({ name: 'b', expirationDate: 999 });
  });
});
