import { randomBytes, randomUUID } from 'node:crypto';

export function nowIso(): string {
  return new Date().toISOString();
}

export function shortId(prefix = ''): string {
  const id = randomUUID().replace(/-/g, '').slice(0, 12);
  return prefix ? `${prefix}${id}` : id;
}

export function randomToken(bytes = 32): string {
  return randomBytes(bytes).toString('hex');
}

export function clamp(n: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, n));
}

export function safeJsonParse<T = unknown>(text: string): T | null {
  try {
    return JSON.parse(text) as T;
  } catch {
    return null;
  }
}
