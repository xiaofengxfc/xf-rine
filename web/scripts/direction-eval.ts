/**
 * 方向统计的内核：把「逐根状态」+ K 线喂成「每格胜率 / 增量 / z / q」。
 *
 * 从这里抽出来，是为了让对照测试（正对照 / 空对照 / 置换）和真正生成统计表的那个脚本
 * 跑同一份代码 —— 两套实现各测各的，测出来的「没问题」不能算数。
 */
import type { Bar } from '../src/lib/api.ts';
import {
  ADX_PERIOD, ATR_PERIOD, EMA_FAST, ER_WINDOW, SLOPE_LOOKBACK,
  atrSeries, scoreSeries, smoothScore, stateOf,
} from '../src/lib/direction.ts';

/** 均线、ADX、效率比都要往回看，前这么多根不出信号（feedCells 跳过它们） */
export const WARMUP = Math.max(EMA_FAST, ADX_PERIOD, ER_WINDOW) + SLOPE_LOOKBACK;

export const HORIZONS = [1, 3, 5] as const;
export const PRIMARY = 3;
export const MIN_SAMPLES = 100;
export const MIN_EXCESS = 0.02;
export const FDR = 0.1;
export const TIER3_Q = 0.01;
export const TIER2_Q = 0.05;
/** 单笔收益的夹子，防止一根插针把均值拉爆 */
export const EDGE_CLAMP = 10;
/** 上/下各占多少根，其余是震荡。0.29 → 上涨 29% / 下跌 29% / 震荡 42% */
export const TREND_SHARE = 0.29;

// ---------- 标定 ----------
const quantile = (sorted: number[], p: number): number =>
  sorted.length === 0 ? 0 : sorted[Math.min(sorted.length - 1, Math.max(0, Math.floor(p * sorted.length)))]!;

export interface Calibration { trend: number; bands: [number, number, number] }

/**
 * 按 |score| 的分位切状态边界。
 *
 * 目标分布：上涨占 TREND_SHARE、下跌占 TREND_SHARE，剩下的是震荡。所以趋势门槛取
 * |score| 的 (1 − 2×TREND_SHARE) 分位。强度 1/2/3 再把「有趋势的那一半」等分。
 * 这是**分布标定**，不是挑出来的最优阈值 —— 挑阈值就是又一轮既选又验。
 */
export function calibrate(values: number[]): Calibration {
  const abs = values.map(Math.abs).filter((v) => Number.isFinite(v)).sort((a, b) => a - b);
  if (abs.length < 100) return { trend: 0.2, bands: [0.2, 0.35, 0.55] };
  const trend = Math.max(1e-6, quantile(abs, 1 - 2 * TREND_SHARE));
  const active = abs.filter((v) => v >= trend);
  const b2 = Math.max(trend, quantile(active, 1 / 3));
  const b3 = Math.max(b2, quantile(active, 2 / 3));
  return { trend, bands: [trend, b2, b3] };
}

// ---------- 计数 ----------
export interface Cell {
  n: number;
  decided: number[];
  wins: number[];
  edges: number[];
  dir: 1 | -1;
}
export const newCell = (dir: 1 | -1): Cell => ({
  n: 0,
  decided: HORIZONS.map(() => 0),
  wins: HORIZONS.map(() => 0),
  edges: HORIZONS.map(() => 0),
  dir,
});

export interface Base {
  longWins: number[]; longDecided: number[];
  shortWins: number[]; shortDecided: number[];
}
export const newBase = (): Base => ({
  longWins: HORIZONS.map(() => 0), longDecided: HORIZONS.map(() => 0),
  shortWins: HORIZONS.map(() => 0), shortDecided: HORIZONS.map(() => 0),
});

export interface Series { contract: string; interval: string; bars: Bar[] }

export interface Market {
  s: Series;
  score: Float32Array;
  state: Uint8Array;
  strength: Uint8Array;
  atr: Float64Array;
  closes: Float64Array;
}

/**
 * 把一段 K 线算成「逐根状态」。
 *
 * 和界面同一个入口：scoreSeries → smoothScore → stateOf。
 * 之前统计脚本先把平滑后的分传进 stateSeries，而 stateSeries 里又会平滑一次，
 * 结果是统计表用的是双重平滑后的状态、界面用的是单次 —— 表里的数和界面上的状态对不上。
 * 这里只平滑一次，两边就一致了。
 */
export function prepareMarket(s: Series, cal: Calibration): Market {
  const raw = scoreSeries(s.bars).score;
  const sm = smoothScore(raw);
  const { state, strength } = stateOf(sm, cal);
  const atr = atrSeries(s.bars, ATR_PERIOD);
  const n = s.bars.length;
  const closes = new Float64Array(n);
  for (let i = 0; i < n; i += 1) closes[i] = s.bars[i]!.close;
  return { s, score: sm, state, strength, atr, closes };
}

/**
 * 把 [from, to) 这一段喂进计数里。horizonEnd 是收益允许看到的最远下标 ——
 * 训练段必须传训练段末尾，否则边界那几根会用测试段的价格算收益，那就算偷看未来。
 */
export function feedCells(
  cells: Map<string, Cell>,
  base: Base,
  m: Market,
  from: number,
  to: number,
  horizonEnd: number,
): void {
  const n = m.s.bars.length;
  const hi = Math.min(to, n);
  const limit = Math.min(horizonEnd, n);
  const maxH = HORIZONS[HORIZONS.length - 1]!;
  const lo = Math.max(WARMUP, from);

  for (let i = lo; i < hi; i += 1) {
    if (i + maxH >= limit) break;
    const close = m.closes[i]!;
    if (!(close > 0)) continue;
    const atrPct = m.atr[i]! / close;

    // 基准：这一段里每一根都算「随便做多 / 随便做空」各自对不对
    for (let k = 0; k < HORIZONS.length; k += 1) {
      const h = HORIZONS[k]!;
      const r = (m.closes[i + h]! - close) / close;
      if (r > 0) { base.longWins[k] += 1; base.longDecided[k] += 1; base.shortDecided[k] += 1; }
      else if (r < 0) { base.shortWins[k] += 1; base.longDecided[k] += 1; base.shortDecided[k] += 1; }
    }

    const st = m.state[i]!;
    if (st === 0) continue;
    const w = m.strength[i]!;
    const dir: 1 | -1 = st === 1 ? 1 : -1;
    const keys = [st === 1 ? 'up' : 'down', (st === 1 ? 'up' : 'down') + '-' + w];
    for (const key of keys) {
      let cell = cells.get(key);
      if (!cell) { cell = newCell(dir); cells.set(key, cell); }
      cell.n += 1;
      for (let k = 0; k < HORIZONS.length; k += 1) {
        const h = HORIZONS[k]!;
        const signed = (dir * (m.closes[i + h]! - close)) / close;
        if (signed === 0) continue;
        cell.decided[k]! += 1;
        if (signed > 0) cell.wins[k]! += 1;
        if (atrPct > 0) {
          const atrUnits = signed / atrPct;
          cell.edges[k]! += Math.max(-EDGE_CLAMP, Math.min(EDGE_CLAMP, atrUnits));
        }
      }
    }
  }
}

// ---------- 统计 ----------
function erf(x: number): number {
  const sign = x < 0 ? -1 : 1;
  const ax = Math.abs(x);
  const t = 1 / (1 + 0.3275911 * ax);
  const y = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-ax * ax);
  return sign * y;
}
export const pRight = (z: number): number => 0.5 * (1 - erf(z / Math.SQRT2));

export interface Row {
  key: string;
  cell: Cell;
  win: number;
  base: number;
  excess: number;
  z: number;
  p: number;
  q: number;
  edgeAtr: number;
  winByHorizon: number[];
}

export const baseOf = (base: Base, dir: 1 | -1): number[] =>
  HORIZONS.map((_, k) => {
    const d = dir === 1 ? base.longDecided[k]! : base.shortDecided[k]!;
    const w = dir === 1 ? base.longWins[k]! : base.shortWins[k]!;
    return d > 0 ? w / d : NaN;
  });

export function rowsOf(cells: Map<string, Cell>, base: Base, applyFdr = true): Row[] {
  const primaryIdx = HORIZONS.indexOf(PRIMARY);
  const longs = baseOf(base, 1);
  const shorts = baseOf(base, -1);
  const rows: Row[] = [];
  for (const [key, cell] of cells) {
    const b = (cell.dir === 1 ? longs : shorts)[primaryIdx]!;
    if (!Number.isFinite(b)) continue;
    const decided = cell.decided[primaryIdx]!;
    const win = decided > 0 ? cell.wins[primaryIdx]! / decided : 0;
    const z = decided > 0 && b > 0 && b < 1 ? (win - b) / Math.sqrt((b * (1 - b)) / decided) : 0;
    rows.push({
      key, cell, win, base: b,
      excess: win - b,
      z,
      p: pRight(z),
      q: 1,
      edgeAtr: cell.decided[primaryIdx]! > 0 ? cell.edges[primaryIdx]! / cell.decided[primaryIdx]! : 0,
      winByHorizon: HORIZONS.map((_, k) => (cell.decided[k]! > 0 ? cell.wins[k]! / cell.decided[k]! : 0)),
    });
  }
  if (applyFdr && rows.length > 0) {
    const byP = [...rows].sort((a, b) => a.p - b.p);
    const m = byP.length;
    let running = 1;
    for (let i = byP.length - 1; i >= 0; i -= 1) {
      const r = byP[i]!;
      running = Math.min(running, (r.p * m) / (i + 1));
      r.q = running;
    }
  }
  return rows;
}

export function tierOf(row: Row): 0 | 1 | 2 | 3 {
  if (row.cell.n < MIN_SAMPLES || row.excess < MIN_EXCESS) return 0;
  if (row.q <= TIER3_Q) return 3;
  if (row.q <= TIER2_Q) return 2;
  if (row.q <= FDR) return 1;
  return 0;
}

export interface Window { trainEnd: number; testEnd: number }

export function windows(n: number, folds: number): Window[] {
  const list: Window[] = [];
  const first = Math.floor(n / 2);
  const step = Math.floor((n - first) / folds);
  if (step < 100) return [];
  for (let f = 0; f < folds; f += 1) {
    const trainEnd = first + step * f;
    const testEnd = Math.min(n, trainEnd + step);
    if (testEnd - trainEnd < 50) continue;
    list.push({ trainEnd, testEnd });
  }
  return list;
}