/**
 * 方向统计的对照测试：证明「八个格子全负」不是统计机器坏了。
 *
 * 为什么需要这个：一组全负的结果有两种解释 —— 状态真的没有方向信息，或者这套统计
 * 本身认不出任何东西（口径写错、基准算错、折法把信号折没了）。光看全负分不出是哪一种。
 * 所以喂三种行情进去：
 *
 *   1. **正对照**：人造「进入上涨之后 3 根必涨、进入下跌之后 3 根必跌」的行情。
 *      统计必须报出正增量并且过门槛 —— 认不出来，说明机器坏了，全负的结果就不能信。
 *   2. **空对照**：同一份行情，状态标签随机。统计必须什么都选不出来。
 *   3. **置换检验**（有本地缓存时才跑）：把真实状态标签打乱 200 次，得到「随机标签能拿到
 *      的增量分布」；真实增量必须落在它的 95 分位以下 —— 也就是「没有跑赢随机」。
 *      这正是界面上那句「比基准低」的统计依据。
 *
 * 用法：pnpm check:direction-harness（已接进 check:all）
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ATR_PERIOD, buildDirection, atrSeries, calibrationOf } from '../src/lib/direction.ts';
import type { Bar } from '../src/lib/api.ts';
import {
  EDGE_CLAMP, HORIZONS, feedCells, newBase, newCell, prepareMarket, rowsOf, tierOf, type Market,
} from './direction-eval.ts';

let failed = 0;
let total = 0;
function ok(name: string, cond: boolean, detail = ''): void {
  total += 1;
  if (!cond) failed += 1;
  console.log(`${cond ? 'ok  ' : 'FAIL'} ${name}${cond || !detail ? '' : '\n     ' + detail}`);
}

/** 确定性伪随机 */
function lcg(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

/**
 * 人造行情：每 3 根一组，轮流「涨 1.2% / 跌 1.2% / 基本平」，并在每组第一根上打上状态标签。
 * 组不重叠，所以每组第一根的 3 根前向收益正好是这一组的涨跌。
 */
function planted(blocks: number): { bars: Bar[]; state: Uint8Array; closes: Float64Array } {
  const bars: Bar[] = [];
  const state = new Uint8Array(blocks * 3);
  let close = 100;
  for (let b = 0; b < blocks; b += 1) {
    const kind = b % 3 === 0 ? 1 : b % 3 === 1 ? 2 : 0;
    const drift = kind === 1 ? 0.012 : kind === 2 ? -0.012 : 0.0002;
    state[b * 3] = kind;
    for (let k = 0; k < 3; k += 1) {
      const open = close;
      close *= 1 + drift;
      bars.push({
        time: 1_700_000_000 + (b * 3 + k) * 60,
        open,
        high: Math.max(open, close) + close * 0.001,
        low: Math.min(open, close) - close * 0.001,
        close,
        volume: 1,
      });
    }
  }
  const closes = new Float64Array(bars.length);
  for (let i = 0; i < bars.length; i += 1) closes[i] = bars[i]!.close;
  return { bars, state, closes };
}

function market(bars: Bar[], closes: Float64Array, state: Uint8Array): Market {
  const strength = new Uint8Array(state.length);
  for (let i = 0; i < state.length; i += 1) strength[i] = state[i] ? 2 : 0;
  return {
    s: { contract: 'SYNTH', interval: '1h', bars },
    score: new Float32Array(state.length),
    state,
    strength,
    atr: atrSeries(bars, ATR_PERIOD),
    closes,
  };
}

const evaluate = (m: Market, from: number, to: number) => {
  const cells = new Map();
  const base = newBase();
  feedCells(cells, base, m, from, to, m.s.bars.length);
  return rowsOf(cells, base);
};

// ---- 0. 统计入口与界面逐根一致 ----
// 统计脚本曾经把平滑后的分数再传给 stateSeries（它内部又会平滑一次），
// 结果表里的状态是双重平滑、界面是单次平滑 —— 这条测试把这两条路钉在同一个结果上。
{
  const rnd = lcg(314159);
  const bars: Bar[] = [];
  let close = 100;
  for (let i = 0; i < 700; i += 1) {
    close += (rnd() - 0.5) * 1.2 + Math.sin(i / 23) * 0.2;
    bars.push({
      time: 1_700_000_000 + i * 3600,
      open: close - (rnd() - 0.5) * 0.4,
      high: close + rnd() * 0.6,
      low: close - rnd() * 0.6,
      close,
      volume: 1,
    });
  }
  const ui = buildDirection(bars, '1h');
  const stats = prepareMarket({ contract: 'CONSISTENCY', interval: '1h', bars }, calibrationOf('1h'));
  let mismatch = -1;
  for (let i = 0; i < bars.length; i += 1) {
    if (ui.state[i] !== stats.state[i] || ui.strength[i] !== stats.strength[i]) { mismatch = i; break; }
  }
  ok('统计入口与界面判定逐根一致（只平滑一次）', mismatch === -1,
    mismatch >= 0 ? `第 ${mismatch} 根：界面 ${ui.state[mismatch]}/${ui.strength[mismatch]}，统计 ${stats.state[mismatch]}/${stats.strength[mismatch]}` : '');
}

// ---- 1. 正对照：钉死的信号必须被认出来 ----
{
  const { bars, state, closes } = planted(1200);
  const rows = evaluate(market(bars, closes, state), 20, bars.length);
  const up = rows.find((r) => r.key === 'up');
  const down = rows.find((r) => r.key === 'down');
  ok('正对照：上涨状态的增量被认出来', Boolean(up) && up!.excess > 0.4,
    up ? `excess ${(up.excess * 100).toFixed(1)}pp` : '没产出 up 这一格');
  ok('正对照：下跌状态的增量被认出来', Boolean(down) && down!.excess > 0.4,
    down ? `excess ${(down.excess * 100).toFixed(1)}pp` : '没产出 down 这一格');
  ok('正对照：两个方向都过门槛（tier ≥ 1）', Boolean(up && down) && tierOf(up!) >= 1 && tierOf(down!) >= 1,
    up && down ? `tier ${tierOf(up)} / ${tierOf(down)}` : '');
}

// ---- 2. 空对照：随机标签什么都选不出来 ----
{
  const { bars, state: plantedState, closes } = planted(1200);
  const rnd = lcg(20261213);
  const state = new Uint8Array(plantedState.length);
  for (let i = 0; i < state.length; i += 1) {
    // 标签和价格无关，但保持「约三成时间有方向」的密度
    state[i] = rnd() > 0.7 ? 1 : rnd() > 0.5 ? 2 : 0;
  }
  const rows = evaluate(market(bars, closes, state), 20, bars.length);
  const worst = rows.reduce((acc, r) => (Math.abs(r.excess) > Math.abs(acc) ? r.excess : acc), 0);
  const passed = rows.filter((r) => tierOf(r) >= 1);
  ok('空对照：随机标签的增量都在噪声范围内', Math.abs(worst) < 0.03, `最大 |excess| ${(Math.abs(worst) * 100).toFixed(1)}pp`);
  ok('空对照：没有一个格子过门槛', passed.length === 0, passed.map((r) => r.key).join(',') || '无');
}

// ---- 3. 置换检验：真实状态没有跑赢「随机标签」（有缓存时才跑）----
{
  const cache = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '.scratch', 'direction-stats-cache', 'BTC_USDT_1h.json');
  if (!existsSync(cache)) {
    console.log('跳过 置换检验：本机没有 .scratch/direction-stats-cache（跑一次 pnpm stats:direction 就有）');
  } else {
    const bars = (JSON.parse(readFileSync(cache, 'utf8')) as Bar[]).slice(-4000);
    const series = buildDirection(bars, '1h');
    const closes = new Float64Array(bars.length);
    for (let i = 0; i < bars.length; i += 1) closes[i] = bars[i]!.close;

    const real = evaluate(market(bars, closes, series.state), 200, bars.length);
    const realUp = real.find((r) => r.key === 'up');
    ok('置换检验：真实状态产出 up 这一格', Boolean(realUp));

    if (realUp) {
      const rnd = lcg(424242);
      const shuffled = new Float32Array(200);
      const work = new Uint8Array(series.state.length);
      for (let k = 0; k < 200; k += 1) {
        work.set(series.state);
        // Fisher-Yates：只打乱时间位置，保持标签分布不变
        for (let i = work.length - 1; i > 0; i -= 1) {
          const j = Math.floor(rnd() * (i + 1));
          const tmp = work[i]!;
          work[i] = work[j]!;
          work[j] = tmp;
        }
        const rows = evaluate(market(bars, closes, work), 200, bars.length);
        shuffled[k] = rows.find((r) => r.key === 'up')?.excess ?? 0;
      }
      const sorted = Array.from(shuffled).sort((a, b) => a - b);
      const q95 = sorted[Math.floor(0.95 * sorted.length)]!;
      const median = sorted[Math.floor(0.5 * sorted.length)]!;
      console.log(`    真实 ${(realUp.excess * 100).toFixed(2)}pp · 随机中位 ${(median * 100).toFixed(2)}pp · 95 分位 ${(q95 * 100).toFixed(2)}pp · 随机范围 ${(sorted[0]! * 100).toFixed(2)}~${(sorted[sorted.length - 1]! * 100).toFixed(2)}pp`);
      ok('置换检验：真实增量不高于随机标签的 95 分位',
        realUp.excess <= q95,
        `真实 ${(realUp.excess * 100).toFixed(2)}pp，随机中位 ${(median * 100).toFixed(2)}pp，95 分位 ${(q95 * 100).toFixed(2)}pp`);
    }
  }
}

console.log(`\n${total - failed}/${total} 通过`);
if (failed > 0) process.exit(1);
