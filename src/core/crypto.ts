import { createCipheriv, createDecipheriv, createHash, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { nowIso } from './util';

export interface ScryptParams {
  N: number;
  r: number;
  p: number;
  keyLen: number;
}

export interface EncryptedEnvelope {
  format: 'agentdeck-encrypted-v1';
  kdf: 'scrypt';
  kdfParams: ScryptParams & { salt: string };
  cipher: 'aes-256-gcm';
  iv: string;
  tag: string;
  data: string;
  createdAt: string;
}

export type CryptoErrorCode = 'BAD_INPUT' | 'BAD_PASSWORD' | 'INVALID_ENVELOPE';

export class CryptoError extends Error {
  code: CryptoErrorCode;
  constructor(code: CryptoErrorCode, message: string) {
    super(message);
    this.name = 'CryptoError';
    this.code = code;
  }
}

export const DEFAULT_KDF_PARAMS: ScryptParams = { N: 16384, r: 8, p: 1, keyLen: 32 };
const MAX_KDF_N = 1 << 20;
const MAX_MEM = 128 * 1024 * 1024;

function deriveKey(password: string, salt: Buffer, params: ScryptParams): Buffer {
  return scryptSync(password, salt, params.keyLen, { N: params.N, r: params.r, p: params.p, maxmem: MAX_MEM });
}

export function encryptString(plain: string, password: string, params: Partial<ScryptParams> = {}): EncryptedEnvelope {
  if (typeof plain !== 'string') throw new CryptoError('BAD_INPUT', '待加密内容必须是字符串');
  if (typeof password !== 'string' || password.length < 4) throw new CryptoError('BAD_INPUT', '加密口令至少需要 4 个字符');
  const kdf: ScryptParams = { ...DEFAULT_KDF_PARAMS, ...params };
  const salt = randomBytes(16);
  const iv = randomBytes(12);
  const key = deriveKey(password, salt, kdf);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return {
    format: 'agentdeck-encrypted-v1',
    kdf: 'scrypt',
    kdfParams: { ...kdf, salt: salt.toString('base64') },
    cipher: 'aes-256-gcm',
    iv: iv.toString('base64'),
    tag: tag.toString('base64'),
    data: encrypted.toString('base64'),
    createdAt: nowIso(),
  };
}

export function isEncryptedEnvelope(value: unknown): value is EncryptedEnvelope {
  if (!value || typeof value !== 'object') return false;
  const v = value as Record<string, unknown>;
  return (
    v.format === 'agentdeck-encrypted-v1' &&
    v.kdf === 'scrypt' &&
    v.cipher === 'aes-256-gcm' &&
    typeof v.data === 'string' &&
    typeof v.iv === 'string' &&
    typeof v.tag === 'string' &&
    !!v.kdfParams &&
    typeof (v.kdfParams as Record<string, unknown>).salt === 'string'
  );
}

function validateEnvelope(envelope: EncryptedEnvelope): void {
  if (!isEncryptedEnvelope(envelope)) throw new CryptoError('INVALID_ENVELOPE', '不是有效的 AgentDeck 加密备份文件');
  const p = envelope.kdfParams;
  for (const key of ['N', 'r', 'p', 'keyLen'] as const) {
    if (typeof (p as unknown as Record<string, unknown>)[key] !== 'number') {
      throw new CryptoError('INVALID_ENVELOPE', '加密文件缺少 KDF 参数');
    }
  }
  if (p.N < 1024 || p.N > MAX_KDF_N || p.r < 1 || p.r > 32 || p.p < 1 || p.p > 16 || p.keyLen !== 32) {
    throw new CryptoError('INVALID_ENVELOPE', '加密文件 KDF 参数超出安全范围');
  }
  const iv = Buffer.from(envelope.iv, 'base64');
  const tag = Buffer.from(envelope.tag, 'base64');
  const salt = Buffer.from(p.salt, 'base64');
  if (iv.length !== 12 || tag.length !== 16 || salt.length < 8) {
    throw new CryptoError('INVALID_ENVELOPE', '加密文件结构损坏');
  }
}

export function decryptString(envelope: EncryptedEnvelope, password: string): string {
  validateEnvelope(envelope);
  if (typeof password !== 'string' || password.length === 0) throw new CryptoError('BAD_PASSWORD', '请输入备份口令');
  const p = envelope.kdfParams;
  try {
    const key = deriveKey(password, Buffer.from(p.salt, 'base64'), { N: p.N, r: p.r, p: p.p, keyLen: p.keyLen });
    const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(envelope.iv, 'base64'));
    decipher.setAuthTag(Buffer.from(envelope.tag, 'base64'));
    const out = Buffer.concat([decipher.update(Buffer.from(envelope.data, 'base64')), decipher.final()]);
    return out.toString('utf8');
  } catch (err) {
    throw new CryptoError('BAD_PASSWORD', '备份口令错误，或文件已被篡改');
  }
}

export function encryptJson<T>(value: T, password: string): EncryptedEnvelope {
  return encryptString(JSON.stringify(value), password);
}

export function decryptJson<T>(envelope: EncryptedEnvelope, password: string): T {
  const text = decryptString(envelope, password);
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new CryptoError('INVALID_ENVELOPE', '解密后的内容不是有效 JSON');
  }
}

/** Constant-time comparison for bearer tokens of arbitrary length. */
export function timingSafeStringEqual(a: string, b: string): boolean {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const ha = createHash('sha256').update(a, 'utf8').digest();
  const hb = createHash('sha256').update(b, 'utf8').digest();
  return timingSafeEqual(ha, hb) && a.length === b.length;
}
