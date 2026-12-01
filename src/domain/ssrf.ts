import { lookup } from 'node:dns/promises';
import { BlockList, isIP } from 'node:net';
import { request as httpsRequest, type RequestOptions } from 'node:https';
import { problem } from './errors.js';

const blocked = new BlockList();
for (const [network, prefix] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16],
  ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16],
  ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4]
] as const) blocked.addSubnet(network, prefix, 'ipv4');
for (const [network, prefix] of [
  ['::', 96], ['::ffff:0:0', 96], ['64:ff9b::', 96], ['64:ff9b:1::', 48], ['100::', 64], ['2001::', 23],
  ['2001:db8::', 32], ['2002::', 16], ['fc00::', 7], ['fe80::', 10], ['ff00::', 8]
] as const) blocked.addSubnet(network, prefix, 'ipv6');

function isBlocked(address: string): boolean {
  const normalized = address.split('%')[0] ?? address;
  const version = isIP(normalized);
  return version === 0 || blocked.check(normalized, version === 4 ? 'ipv4' : 'ipv6');
}
async function publicAddresses(host: string): Promise<Array<{ address: string; family: number }>> {
  const literalFamily = isIP(host);
  const addresses = literalFamily ? [{ address: host, family: literalFamily }] : await lookup(host, { all: true, verbatim: true }).catch(() => []);
  if (!addresses.length || addresses.some(record => isBlocked(record.address))) throw problem(400, 'Unsafe URL', 'The feed must resolve only to public IP addresses.');
  return addresses;
}
function parseUrl(input: string): URL {
  let url: URL;
  try { url = new URL(input); } catch { throw problem(400, 'Invalid URL', 'The feed URL must be a valid absolute URL.'); }
  if (url.protocol !== 'https:' || url.username || url.password || (url.port && url.port !== '443')) {
    throw problem(400, 'Unsafe URL', 'Feed URLs must use HTTPS and cannot contain credentials or a non-standard port.');
  }
  const host = url.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (!host || host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local')) throw problem(400, 'Unsafe URL', 'The feed host is not publicly routable.');
  return url;
}
export async function validateExternalUrl(input: string): Promise<URL> {
  const url = parseUrl(input);
  await publicAddresses(url.hostname.replace(/^\[|\]$/g, ''));
  return url;
}
function fetchPinned(url: URL, address: { address: string; family: number }, timeoutMs: number): Promise<Response> {
  return new Promise((resolve, reject) => {
    let settled = false;
    const finishError = (error: unknown) => { if (!settled) { settled = true; reject(error); } };
    const pinnedLookup = ((_hostname, options, callback) => {
      if (options.all) callback(null, [address]);
      else callback(null, address.address, address.family);
    }) as NonNullable<RequestOptions['lookup']>;
    const request = httpsRequest(url, {
      method: 'GET',
      headers: { 'user-agent': 'StayLedger/1.0 calendar-sync', 'accept-encoding': 'identity', accept: 'text/calendar,text/plain;q=0.9,*/*;q=0.1' },
      lookup: pinnedLookup,
      signal: AbortSignal.timeout(timeoutMs)
    }, response => {
      const status = response.statusCode ?? 502;
      if (status >= 300 && status < 400) {
        response.resume();
        finishError(problem(400, 'Unsafe redirect', 'Feed redirects are not followed. Update the channel link to its final HTTPS URL.'));
        return;
      }
      if (Number(response.headers['content-length'] ?? 0) > 1_000_000) {
        response.destroy();
        finishError(problem(413, 'Feed too large', 'Calendar feeds must not exceed 1 MiB.'));
        return;
      }
      const chunks: Buffer[] = [];
      let total = 0;
      response.on('data', (chunk: Buffer | string) => {
        const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        total += bytes.byteLength;
        if (total > 1_000_000) {
          response.destroy();
          finishError(problem(413, 'Feed too large', 'Calendar feeds must not exceed 1 MiB.'));
          return;
        }
        chunks.push(bytes);
      });
      response.on('end', () => {
        if (settled) return;
        const headers = new Headers();
        for (const [name, value] of Object.entries(response.headers)) if (value !== undefined) headers.set(name, Array.isArray(value) ? value.join(', ') : String(value));
        settled = true;
        resolve(new Response(Buffer.concat(chunks, total), { status, headers }));
      });
      response.on('error', finishError);
    });
    request.on('error', finishError);
    request.end();
  });
}
export async function safeFetch(input: string, timeoutMs = 8_000): Promise<Response> {
  const url = parseUrl(input);
  const addresses = await publicAddresses(url.hostname.replace(/^\[|\]$/g, ''));
  return fetchPinned(url, addresses[0]!, timeoutMs);
}

