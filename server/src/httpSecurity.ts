import { isIP } from 'node:net';

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1']);

/** Treat only parsed loopback addresses as local, including IPv4-mapped socket addresses. */
export function isLoopbackAddress(address: string): boolean {
  const ip = address.toLowerCase();
  if (ip === '::1') return true;
  const ipv4 = ip.startsWith('::ffff:') ? ip.slice(7) : ip;
  return isIP(ipv4) === 4 && ipv4.startsWith('127.');
}

/**
 * 请求是不是本机页面发来的。
 *
 * 只认回环地址上的源：桌面窗口、本机浏览器、开发时的 Vite 代理都在这里。
 * 这个端口后面是下单、平仓、改密钥 —— 别的源发来的写请求一律不给过。
 */
export function isLocalOrigin(origin: string): boolean {
  if (!origin || origin === 'null') return false;
  let url: URL;
  try { url = new URL(origin); } catch { return false; }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return false;
  return LOOPBACK_HOSTS.has(url.hostname.toLowerCase().replace(/^\[|\]$/g, ''));
}
