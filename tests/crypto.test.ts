import { describe, expect, it, beforeAll } from 'vitest';
beforeAll(() => {
  process.env.DATABASE_URL ||= 'postgresql://x/y';
  process.env.AUTH_SECRET ||= 'a'.repeat(40);
  process.env.ENCRYPTION_KEY ||= 'b'.repeat(40);
});
const { encrypt, decrypt, hashPassword, verifyPassword, idempotencyKey } = await import('@/lib/crypto');

describe('crypto', () => {
  it('encrypts and decrypts round-trip', () => {
    const secret = JSON.stringify({ creds: 'super-secret-session' });
    const enc = encrypt(secret);
    expect(enc).not.toContain('super-secret');
    expect(decrypt(enc)).toBe(secret);
  });
  it('produces different ciphertext each time (random IV)', () => {
    expect(encrypt('same')).not.toBe(encrypt('same'));
  });
  it('rejects tampered ciphertext', () => {
    const enc = encrypt('hello');
    const parts = enc.split(':');
    parts[3] = Buffer.from('tampered').toString('base64');
    expect(() => decrypt(parts.join(':'))).toThrow();
  });
  it('hashes and verifies passwords', () => {
    const h = hashPassword('Str0ng!Pass');
    expect(h).not.toContain('Str0ng');
    expect(verifyPassword('Str0ng!Pass', h)).toBe(true);
    expect(verifyPassword('wrong', h)).toBe(false);
  });
  it('idempotency keys are deterministic and unique per input', () => {
    expect(idempotencyKey('a', 'b')).toBe(idempotencyKey('a', 'b'));
    expect(idempotencyKey('a', 'b')).not.toBe(idempotencyKey('a', 'c'));
  });
});
