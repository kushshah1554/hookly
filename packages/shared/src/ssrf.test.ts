import { describe, expect, it } from 'vitest';
import { checkWebhookUrl, isBlockedAddress } from './ssrf.js';

describe('isBlockedAddress', () => {
  it.each([
    '127.0.0.1',
    '10.1.2.3',
    '172.16.0.1',
    '172.31.255.255',
    '192.168.1.1',
    '169.254.169.254',
    '100.64.0.1',
    '0.0.0.0',
    '224.0.0.1',
    '255.255.255.255',
    '::1',
    '::',
    'fe80::1',
    'fd00::1',
    '::ffff:127.0.0.1',
    '::ffff:169.254.169.254',
  ])('blocks %s', (ip) => expect(isBlockedAddress(ip)).toBe(true));

  it.each(['8.8.8.8', '1.1.1.1', '172.32.0.1', '2606:4700:4700::1111'])('allows %s', (ip) =>
    expect(isBlockedAddress(ip)).toBe(false),
  );
});

describe('checkWebhookUrl', () => {
  const prod = { allowHttp: false };
  const dev = { allowHttp: true };

  it('accepts a public https URL', async () => {
    expect(await checkWebhookUrl('https://1.1.1.1/hook', prod)).toEqual({
      ok: true,
      url: 'https://1.1.1.1/hook',
    });
  });

  it.each([
    ['http://169.254.169.254/latest/meta-data/', dev],
    ['http://localhost:3000/', dev],
    ['https://[::1]/', prod],
    ['https://10.0.0.5/', prod],
    ['http://0x7f000001/', dev], // hex form of 127.0.0.1, normalised by the URL parser
  ])('rejects private target %s', async (url, opts) => {
    expect(await checkWebhookUrl(url, opts)).toMatchObject({ ok: false });
  });

  it('requires https unless http is allowed', async () => {
    expect(await checkWebhookUrl('http://1.1.1.1/', prod)).toEqual({
      ok: false,
      reason: 'must use https',
    });
    expect((await checkWebhookUrl('http://1.1.1.1/', dev)).ok).toBe(true);
  });

  it.each(['not a url', 'ftp://1.1.1.1/', 'https://user:pw@1.1.1.1/'])(
    'rejects %s',
    async (url) => {
      expect((await checkWebhookUrl(url, dev)).ok).toBe(false);
    },
  );
});
