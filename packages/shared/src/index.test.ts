import { describe, expect, it } from 'vitest';
import { SIGNATURE_HEADER } from './index.js';

describe('shared', () => {
  it('exports the signature header name', () => {
    expect(SIGNATURE_HEADER).toBe('x-hookly-signature');
  });
});
