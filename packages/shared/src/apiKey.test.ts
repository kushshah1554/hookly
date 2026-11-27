import { describe, expect, it } from 'vitest';
import { apiKeyMatchesHash, generateApiKey, hashApiKey, isWellFormedApiKey } from './apiKey.js';

describe('generateApiKey', () => {
  it('returns an hk_ key with 32 random bytes, its prefix, and its hash', () => {
    const { key, prefix, hash } = generateApiKey();
    expect(isWellFormedApiKey(key)).toBe(true);
    expect(prefix).toBe(key.slice(0, 8));
    expect(hash).toBe(hashApiKey(key));
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
  });

  it('never repeats a key', () => {
    expect(generateApiKey().key).not.toBe(generateApiKey().key);
  });
});

describe('apiKeyMatchesHash', () => {
  it('accepts the right key and rejects others', () => {
    const { key, hash } = generateApiKey();
    expect(apiKeyMatchesHash(key, hash)).toBe(true);
    expect(apiKeyMatchesHash(generateApiKey().key, hash)).toBe(false);
  });

  it('rejects a malformed stored hash without throwing', () => {
    expect(apiKeyMatchesHash(generateApiKey().key, 'abc')).toBe(false);
  });
});

describe('isWellFormedApiKey', () => {
  it.each(['', 'hk_short', `sk_${'a'.repeat(43)}`, `hk_${'a'.repeat(44)}`])('rejects %j', (k) => {
    expect(isWellFormedApiKey(k)).toBe(false);
  });
});
