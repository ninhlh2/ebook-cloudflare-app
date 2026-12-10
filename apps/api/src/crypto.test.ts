import { describe, expect, it } from 'vitest';
import { md5Hex, pbkdf2, randomHex, timingSafeEqualHex } from './crypto';

describe('crypto compatibility', () => {
  it('creates and verifies a stable PBKDF2 hash', async () => {
    const salt = randomHex(16);
    const first = await pbkdf2('Production-Test-123', salt, 1000);
    const second = await pbkdf2('Production-Test-123', salt, 1000);
    expect(timingSafeEqualHex(first, second)).toBe(true);
  });

  it('hashes known MD5 vector for KOSync document compatibility', () => {
    expect(md5Hex('')).toBe('d41d8cd98f00b204e9800998ecf8427e');
  });
});
