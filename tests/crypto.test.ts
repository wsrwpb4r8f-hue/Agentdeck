import { describe, expect, it } from 'vitest';
import { CryptoError, decryptJson, encryptJson, encryptString, decryptString, timingSafeStringEqual } from '../src/core/crypto';

describe('AES-256-GCM backup crypto', () => {
  it('round-trips JSON with scrypt + AES-256-GCM', () => {
    const secret = { hello: '世界', key: 'sk-test-123', nested: [1, 2, 3] };
    const env = encryptJson(secret, 'correct horse battery');
    expect(env.format).toBe('agentdeck-encrypted-v1');
    expect(env.kdf).toBe('scrypt');
    expect(env.cipher).toBe('aes-256-gcm');
    expect(env.kdfParams.N).toBeGreaterThanOrEqual(1024);
    expect(env.kdfParams.keyLen).toBe(32);
    expect(JSON.stringify(env)).not.toContain('sk-test-123');
    expect(decryptJson(env, 'correct horse battery')).toEqual(secret);
  });

  it('uses a fresh random salt/iv for every encryption', () => {
    const a = encryptString('same input', 'password');
    const b = encryptString('same input', 'password');
    expect(a.iv).not.toBe(b.iv);
    expect(a.kdfParams.salt).not.toBe(b.kdfParams.salt);
    expect(a.data).not.toBe(b.data);
  });

  it('rejects wrong password', () => {
    const env = encryptString('top secret', 'password-1');
    expect(() => decryptString(env, 'password-2')).toThrowError(CryptoError);
    try {
      decryptString(env, 'password-2');
    } catch (e) {
      expect((e as CryptoError).code).toBe('BAD_PASSWORD');
    }
  });

  it('detects tampered ciphertext or auth tag', () => {
    const env = encryptString('top secret', 'password-1');
    const dataBuf = Buffer.from(env.data, 'base64');
    dataBuf[0] ^= 0xff;
    expect(() => decryptString({ ...env, data: dataBuf.toString('base64') }, 'password-1')).toThrowError(CryptoError);
    const tagBuf = Buffer.from(env.tag, 'base64');
    tagBuf[0] ^= 0xff;
    expect(() => decryptString({ ...env, tag: tagBuf.toString('base64') }, 'password-1')).toThrowError(CryptoError);
  });

  it('validates input and envelope safety limits', () => {
    expect(() => encryptString('x', 'abc')).toThrowError(CryptoError);
    const env = encryptString('x', 'password');
    expect(() => decryptString({ ...env, kdfParams: { ...env.kdfParams, N: 1 << 23 } }, 'password')).toThrowError(CryptoError);
    expect(() => decryptString({ ...env, iv: 'AAAA' }, 'password')).toThrowError(CryptoError);
    expect(() => decryptString({ ...env, format: 'nope' as never }, 'password')).toThrowError(CryptoError);
  });

  it('compares tokens in a length-safe constant-time way', () => {
    expect(timingSafeStringEqual('abc123', 'abc123')).toBe(true);
    expect(timingSafeStringEqual('abc123', 'abc124')).toBe(false);
    expect(timingSafeStringEqual('abc123', 'abc1234')).toBe(false);
    expect(timingSafeStringEqual('', '')).toBe(true);
  });
});
