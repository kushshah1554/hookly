import { lookup } from 'node:dns/promises';
import { BlockList, isIP, isIPv4 } from 'node:net';

// Addresses a webhook must never reach: private, loopback, link-local (incl. 169.254.169.254
// AWS metadata), CGNAT, multicast, reserved, and IPv6 equivalents.
const blocked = new BlockList();
for (const [net, prefix] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
] as const) {
  blocked.addSubnet(net, prefix, 'ipv4');
}
for (const [net, prefix] of [
  ['::', 128],
  ['::1', 128],
  ['64:ff9b::', 96], // NAT64 can map to private IPv4
  ['100::', 64],
  ['2001:db8::', 32],
  ['fc00::', 7],
  ['fe80::', 10],
  ['ff00::', 8],
] as const) {
  blocked.addSubnet(net, prefix, 'ipv6');
}

export function isBlockedAddress(address: string): boolean {
  // IPv4-mapped IPv6 (::ffff:10.0.0.1) is checked as the IPv4 address it wraps.
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(address)?.[1];
  if (mapped) return blocked.check(mapped, 'ipv4');
  return blocked.check(address, isIPv4(address) ? 'ipv4' : 'ipv6');
}

export type UrlCheck = { ok: true; url: string } | { ok: false; reason: string };

export type UrlPolicy = {
  allowHttp: boolean;
  /** Hostnames exempt from the private-address check, e.g. a local mock receiver. Dev only. */
  allowPrivateHosts?: string[];
};

/** Production: https only, no exemptions. Elsewhere: http allowed, plus ALLOW_PRIVATE_WEBHOOK_HOSTS. */
export function urlPolicyFromEnv(env: NodeJS.ProcessEnv = process.env): UrlPolicy {
  if (env.NODE_ENV === 'production') return { allowHttp: false, allowPrivateHosts: [] };
  const hosts = (env.ALLOW_PRIVATE_WEBHOOK_HOSTS ?? '')
    .split(',')
    .map((h) => h.trim().toLowerCase());
  return { allowHttp: true, allowPrivateHosts: hosts.filter(Boolean) };
}

/**
 * Validates a webhook URL and that every address its host resolves to is public.
 * The API checks on save and the worker again right before each send (DNS can change in between).
 * shortcut: fetch resolves DNS again after this check, so a very fast DNS rebind can still slip
 * through; pinning the checked IP needs a custom undici dispatcher.
 */
export async function checkWebhookUrl(raw: string, opts: UrlPolicy): Promise<UrlCheck> {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return { ok: false, reason: 'not a valid URL' };
  }
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && opts.allowHttp)) {
    return { ok: false, reason: opts.allowHttp ? 'must use http or https' : 'must use https' };
  }
  if (url.username || url.password) return { ok: false, reason: 'must not contain credentials' };

  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (opts.allowPrivateHosts?.includes(host.toLowerCase()))
    return { ok: true, url: url.toString() };
  let addresses: string[];
  if (isIP(host)) {
    addresses = [host];
  } else {
    try {
      addresses = (await lookup(host, { all: true, verbatim: true })).map((a) => a.address);
    } catch {
      return { ok: false, reason: 'hostname does not resolve' };
    }
  }
  if (addresses.some(isBlockedAddress)) {
    return { ok: false, reason: 'resolves to a private or reserved address' };
  }
  return { ok: true, url: url.toString() };
}
