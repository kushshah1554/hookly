import { describe, expect, it } from 'vitest';
import { generateApiKey, hashApiKey } from './apiKey.js';

describe('generateApiKey', () => {
  it('returns an hk_ key with 32 random bytes, its prefix, and its hash', () => {
    const { key, prefix, hash } = generateApiKey();
    expect(key).toMatch(/^hk_[A-Za-z0-9_-]{43}$/);
    expect(prefix).toBe(key.slice(0, 8));
    expect(hash).toBe(hashApiKey(key));
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
  });

  it('never repeats a key', () => {
    expect(generateApiKey().key).not.toBe(generateApiKey().key);
  });
});
