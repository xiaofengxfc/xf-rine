/**
 * 方向统计的取数：Gate 永续 K 线的三种形状（Gate 对象 / Binance 数组 / 本地缓存文件）
 * 统一成 Bar[]，外加分页拉取。
 *
 * 统计脚本和留出币种验证都走这一份 —— 两个脚本各写一份的话，
 * 「同样的样本」这句话就不成立了。
 */
import type { Bar } from '../src/lib/api.ts';

// ---------- 取数（Gate 对象、Binance 数组、本脚本缓存三种形状都认） ----------
export type RawGate = { t: number; o: string; h: string; l: string; c: string; v: number | string };

export function normalize(raw: unknown): Bar[] {
  const out: Bar[] = [];
  for (const r of raw as unknown[]) {
    if (Array.isArray(r)) {
      if (r.length < 5) continue;
      out.push({
        time: Math.floor(Number(r[0]) / 1000),
        open: Number(r[1]), high: Number(r[2]), low: Number(r[3]), close: Number(r[4]),
        volume: Number(r[5] ?? 0),
      });
      continue;
    }
    const c = r as RawGate & { open?: number; time?: number };
    if (!c || (c.o === undefined && c.open === undefined)) continue;
    out.push(c.o !== undefined
      ? { time: Number(c.t), open: Number(c.o), high: Number(c.h), low: Number(c.l), close: Number(c.c), volume: Number(c.v ?? 0) }
      : { time: Number(c.time), open: Number(c.open), high: Number(c.high), low: Number(c.low), close: Number(c.close), volume: Number(c.volume ?? 0) });
  }
  out.sort((a, b) => a.time - b.time);
  return out.filter((b, i) => i === 0 || b.time !== out[i - 1]!.time);
}

export async function fetchGate(contract: string, interval: string, want: number): Promise<Bar[]> {
  let bars: Bar[] = [];
  let guard = 0;
  while (bars.length < want && guard < 8) {
    guard += 1;
    const oldest = bars[0]?.time;
    const url = 'https://api.gateio.ws/api/v4/futures/usdt/candlesticks'
      + '?contract=' + encodeURIComponent(contract) + '&interval=' + interval + '&limit=2000'
      + (oldest ? '&to=' + oldest : '');
    let ok = false;
    for (let attempt = 0; attempt < 3 && !ok; attempt += 1) {
      try {
        const res = await fetch(url, { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(30_000) });
        if (!res.ok) throw new Error('HTTP ' + res.status);
        const page = normalize(await res.json());
        if (page.length === 0) { ok = true; break; }
        const seen = new Set(bars.map((b) => b.time));
        bars = [...page.filter((b) => !seen.has(b.time)), ...bars].sort((a, b) => a.time - b.time);
        ok = true;
      } catch (err) {
        if (attempt === 2) throw err;
        await new Promise((r) => setTimeout(r, 400));
      }
    }
    if (!ok) break;
  }
  return bars.slice(-want);
}
