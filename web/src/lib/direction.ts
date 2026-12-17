/**
 * 行情方向：回答「现在大概是什么状态」，不回答「下一步往哪走」。
 *
 * 为什么不是预测器：开源世界里做「指方向」的项目分三类 —— 指标原语（ADX、SuperTrend、
 * Ichimoku 之类，只给零件）、状态分类（HMM / KMeans 对收益率与波动率聚类）、复合看板
 * （十几个指标加权成 0~100 分）。没有一个是把「方向」当预测卖、还能拿出可复现的样本外
 * 胜率的；成熟用法全部是**条件化** —— 用状态决定要不要交易、用哪套参数、仓位多大。
 * 本模块沿用这个定位。
 *
 * 这个仓库对「形状预测方向」已经否定过一次：70456 根真实 K 线里，25 个经典形态没有一个
 * 在 BH 校正后有正的方向增量（见 README「行情方向」一节）。所以这里只做三件事：
 *
 *   1. 给状态：上涨趋势 / 下跌趋势 / 震荡，外加 1~3 档强度；
 *   2. 把依据全摆出来（均线偏离、均线斜率、ADX 与 DI 倾斜、路径效率比、区间位置），
 *      每个数都能自己复核 —— 不给人「黑箱说涨」的错觉；
 *   3. 把实测摊在同一个界面里：这个标签在历史上出现后，接下来 1/3/5 根真往那边走的比例，
 *      对比「同样方向随便挑一根」的基准。数字由 pnpm stats:direction 生成到
 *      ./directionStats.ts，界面只负责照抄，不做美化。
 *
 * 口径（和统计脚本同一套，改一处必须改两处）：
 *   · 五个计分分量先各自归一化到 −1~1（tanh 或比例），再加权成 score；
 *   · score 乘上 ADX 闸门 —— ADX 20 以下趋势强度算半个，30 以上满额。
 *     没有闸门的话，横盘里 DI 的小倾斜也会被判成「上涨趋势」；
 *   · 状态边界不写死：按本周期历史 |score| 的分位标定（directionStats.ts 里的
 *     DIRECTION_CALIBRATION），否则 5m 和 1d 的同一个阈值根本不是一个意思；
 *   · 区间位置（zone）只显示，不进 score：贴着区间高点不等于看涨，它说明的是位置不是方向。
 */
import type { Bar } from './api.ts';
import {
  DIRECTION_CALIBRATION,
  DIRECTION_STATS,
  type DirectionCalibration,
  type DirectionCellStat,
} from './directionStats.ts';

/** 快线周期。60 的慢线不进评分：两条均线的一致性已经由 ADX 的闸门和 DI 表达，再加一条只是重复 */
export const EMA_FAST = 20;
export const ADX_PERIOD = 14;
export const ATR_PERIOD = 14;
/** 效率比的窗口：20 根，和均线快线同长，两处说的都是「最近这一段」 */
export const ER_WINDOW = 20;
/** 区间位置的窗口 */
export const ZONE_WINDOW = 20;
/** 斜率取几根之前的 EMA：5 根正好压掉单根的抖动，又不至于迟钝 */
export const SLOPE_LOOKBACK = 5;

/**
 * score 的平滑周期与迟滞系数 —— 这两个参数是「状态别乱翻」的全部手段。
 *
 * 实测（BTC/ETH/DOGE/SOL × 5m/1h/4h，各 8000 根）：不平滑、按根独立判定的写法，
 * 每千根要翻 118~128 次，一段「趋势」的中位长度只有 4~5 根 —— 那不是方向，是噪声。
 * 加上 EMA(5) 平滑和 0.7 的迟滞之后：每千根 55~62 次、段长中位 14~16 根，
 * 趋势覆盖仍有一半的根，方向正确率没有变差（48.5% 上下，和改之前同一水平）。
 */
export const SCORE_SMOOTH = 5;
/** 同向力度掉到「进入门槛 × 这个系数」以下才退回震荡；反向则必须重新越过门槛 */
export const EXIT_RATIO = 0.7;

/** ADX 到这里算「趋势满额」，低于 ADX_GATE_LOW 只算半个 */
const ADX_GATE_LOW = 20;
const ADX_GATE_FULL = 30;

export type DirectionState = 'up' | 'down' | 'range';
export type DirectionStrength = 0 | 1 | 2 | 3;

export interface DirectionFactors {
  /** (收盘 − EMA20) / ATR：正数 = 价格在快线上方几个 ATR */
  ema: number;
  /** EMA20 五根的斜率 / ATR */
  slope: number;
  /** ADX(14)，0~100。只表示趋势强弱，不表示方向 */
  adx: number;
  /** (DI+ − DI−) / (DI+ + DI−)，−1~1。方向倾斜 */
  di: number;
  /** 有号效率比：净位移 / 路径总长，−1~1。接近 ±1 表示走得直 */
  er: number;
  /** 收盘在最近 20 根高低点之间的位置，0~1。只显示，不进 score */
  zone: number;
}

export interface DirectionReading {
  state: DirectionState;
  /** 0 = 震荡。趋势状态下 1 最弱、3 最强 */
  strength: DirectionStrength;
  /** −1~1，正数偏多。只用来分档，不对外当概率 */
  score: number;
  /** 这个状态已经持续了几根（含当前这根）。震荡也数 */
  run: number;
  factors: DirectionFactors;
}

/** 一串 K 线逐根的分量。数组下标和传进来的 bars 一一对应 */
export interface DirectionSeries {
  bars: Bar[];
  interval?: string;
  score: Float32Array;
  /** 0 = 震荡，1 = 上涨，2 = 下跌 */
  state: Uint8Array;
  strength: Uint8Array;
  /** 这一根所在的状态已经持续了几根（含这一根）。迟滞之后段长才有意义 */
  run: Uint16Array;
  factors: {
    ema: Float32Array;
    slope: Float32Array;
    adx: Float32Array;
    di: Float32Array;
    er: Float32Array;
    zone: Float32Array;
  };
}

const STATE_UP = 1;
const STATE_DOWN = 2;
export const STATE_BY_CODE: DirectionState[] = ['range', 'up', 'down'];

function emaOf(closes: Float64Array, span: number): Float64Array {
  const out = new Float64Array(closes.length);
  if (closes.length === 0) return out;
  const k = 2 / (span + 1);
  let prev = closes[0]!;
  out[0] = prev;
  for (let i = 1; i < closes.length; i += 1) {
    prev = closes[i]! * k + prev * (1 - k);
    out[i] = prev;
  }
  return out;
}

/**
 * Wilder 平滑的 ATR（和 ADX 同一套平滑系数）。
 *
 * 前 period 根凑不满一个窗口，用第一根的真实波幅顶着 —— 留 NaN 的话，
 * 下游所有 tanh 都会变成 NaN，整条状态带全空，还查不出原因。
 */
function atrOf(bars: Bar[], period: number): Float64Array {  const n = bars.length;
  const out = new Float64Array(n);
  if (n === 0) return out;
  let sum = 0;
  for (let i = 0; i < n; i += 1) {
    const b = bars[i]!;
    const p = bars[i - 1];
    const tr = p
      ? Math.max(b.high - b.low, Math.abs(b.high - p.close), Math.abs(b.low - p.close))
      : b.high - b.low;
    if (i < period) {
      sum += tr;
      out[i] = i === period - 1 ? sum / period : tr;
    } else {
      out[i] = (out[i - 1]! * (period - 1) + tr) / period;
    }
  }
  return out;
}

/** 脚本算「几倍 ATR」的收益时要用同一套 ATR，别各算各的 —— 口径一分叉，表就对不上图 */
export function atrSeries(bars: Bar[], period = ATR_PERIOD): Float64Array {
  return atrOf(bars, period);
}

/** ADX 与两条 DI。返回的都是 0~100 的量纲 */
function adxOf(bars: Bar[], period: number): { adx: Float64Array; diPlus: Float64Array; diMinus: Float64Array } {
  const n = bars.length;
  const adx = new Float64Array(n);
  const diPlus = new Float64Array(n);
  const diMinus = new Float64Array(n);
  if (n === 0) return { adx, diPlus, diMinus };

  let trSum = 0;
  let plusSum = 0;
  let minusSum = 0;
  for (let i = 1; i < n; i += 1) {
    const b = bars[i]!;
    const p = bars[i - 1]!;
    const up = b.high - p.high;
    const down = p.low - b.low;
    const dmPlus = up > down && up > 0 ? up : 0;
    const dmMinus = down > up && down > 0 ? down : 0;
    const tr = Math.max(b.high - b.low, Math.abs(b.high - p.close), Math.abs(b.low - p.close));

    if (i <= period) {
      trSum += tr;
      plusSum += dmPlus;
      minusSum += dmMinus;
    } else {
      // Wilder 的累加式平滑：先减掉 1/period，再加新值
      trSum = trSum - trSum / period + tr;
      plusSum = plusSum - plusSum / period + dmPlus;
      minusSum = minusSum - minusSum / period + dmMinus;
    }
    if (i >= period && trSum > 0) {
      const dp = (100 * plusSum) / trSum;
      const dm = (100 * minusSum) / trSum;
      diPlus[i] = dp;
      diMinus[i] = dm;
      const sum = dp + dm;
      const dx = sum > 0 ? (100 * Math.abs(dp - dm)) / sum : 0;
      // Wilder 的 ADX：第一个 DX 直接当种子，之后按 (period−1)/period 递推
      adx[i] = i === period ? dx : (adx[i - 1]! * (period - 1) + dx) / period;
    } else if (i > 0) {
      // 窗口没凑满：沿用上一行的值（第一行就是 0），别留 NaN
      adx[i] = adx[i - 1]!;
      diPlus[i] = diPlus[i - 1]!;
      diMinus[i] = diMinus[i - 1]!;
    }
  }
  return { adx, diPlus, diMinus };
}

/** 有号效率比：净位移 / 路径总长。横盘里来回磨 → 接近 0，单边 → 接近 ±1 */
function erOf(closes: Float64Array, window: number): Float32Array {
  const n = closes.length;
  const out = new Float32Array(n);
  let path = 0;
  for (let i = 1; i < n; i += 1) {
    path += Math.abs(closes[i]! - closes[i - 1]!);
    if (i > window) path -= Math.abs(closes[i - window]! - closes[i - window - 1]!);
    if (i < window) continue;
    const net = closes[i]! - closes[i - window]!;
    out[i] = path > 0 ? net / path : 0;
  }
  return out;
}

function zoneOf(bars: Bar[], window: number): Float32Array {
  const n = bars.length;
  const out = new Float32Array(n);
  for (let i = 0; i < n; i += 1) {
    const from = Math.max(0, i - window + 1);
    let hi = -Infinity;
    let lo = Infinity;
    for (let j = from; j <= i; j += 1) {
      const b = bars[j]!;
      if (b.high > hi) hi = b.high;
      if (b.low < lo) lo = b.low;
    }
    out[i] = hi > lo ? (bars[i]!.close - lo) / (hi - lo) : 0.5;
  }
  return out;
}

/** ADX 闸门：20 以下按比例压，30 以上满额。没有它，横盘里的 DI 小倾斜会被当成趋势 */
function gateOf(adx: number): number {
  if (!Number.isFinite(adx)) return 0;
  if (adx <= ADX_GATE_LOW) return Math.max(0, adx / ADX_GATE_LOW) * 0.5;
  if (adx >= ADX_GATE_FULL) return 1;
  return 0.5 + (0.5 * (adx - ADX_GATE_LOW)) / (ADX_GATE_FULL - ADX_GATE_LOW);
}

/** 逐根算六个分量和 score。纯函数，不看标定表 —— 标定只负责「分数怎么切成状态」 */
export function scoreSeries(bars: Bar[]): DirectionSeries['factors'] & { score: Float32Array } {
  const n = bars.length;
  const closes = new Float64Array(n);
  for (let i = 0; i < n; i += 1) closes[i] = bars[i]!.close;

  const emaFast = emaOf(closes, EMA_FAST);
  const atr = atrOf(bars, ATR_PERIOD);
  const { adx, diPlus, diMinus } = adxOf(bars, ADX_PERIOD);
  const er = erOf(closes, ER_WINDOW);
  const zone = zoneOf(bars, ZONE_WINDOW);

  const score = new Float32Array(n);
  const fEma = new Float32Array(n);
  const fSlope = new Float32Array(n);
  const fAdx = new Float32Array(n);
  const fDi = new Float32Array(n);

  for (let i = 0; i < n; i += 1) {
    const a = atr[i]!;
    const price = closes[i]!;
    const dev = a > 0 ? (price - emaFast[i]!) / a : 0;
    const back = Math.max(0, i - SLOPE_LOOKBACK);
    const slope = a > 0 ? (emaFast[i]! - emaFast[back]!) / a : 0;
    const dp = diPlus[i]!;
    const dm = diMinus[i]!;
    const diSum = dp + dm;
    const di = diSum > 0 ? (dp - dm) / diSum : 0;

    fEma[i] = dev;
    fSlope[i] = slope;
    fAdx[i] = adx[i]!;
    fDi[i] = di;

    const emaC = Math.tanh(dev / 1.5);
    const slopeC = Math.tanh(slope / 0.8);
    const raw = 0.55 * (0.6 * emaC + 0.4 * slopeC) + 0.3 * di + 0.15 * er[i]!;
    score[i] = gateOf(adx[i]!) * raw;
  }

  return { score, ema: fEma, slope: fSlope, adx: fAdx, di: fDi, er, zone };
}

/** 标定表里没有这个周期时的兜底（新增周期、离线自检都会走到） */
const FALLBACK_CALIBRATION: DirectionCalibration = { trend: 0.2, bands: [0.2, 0.35, 0.55] };

export function calibrationOf(interval?: string): DirectionCalibration {
  const cal = interval ? DIRECTION_CALIBRATION[interval] : undefined;
  return cal ?? DIRECTION_CALIBRATION.all ?? FALLBACK_CALIBRATION;
}

export function classify(score: number, interval?: string): { state: DirectionState; strength: DirectionStrength } {
  const cal = calibrationOf(interval);
  const a = Math.abs(score);
  if (!(a >= cal.trend)) return { state: 'range', strength: 0 };
  const strength: DirectionStrength = a >= cal.bands[2] ? 3 : a >= cal.bands[1] ? 2 : 1;
  return { state: score > 0 ? 'up' : 'down', strength };
}

/** score 的 EMA 平滑，因果（只用过去）。span ≤ 1 时原样返回 */
export function smoothScore(score: Float32Array, span = SCORE_SMOOTH): Float32Array {
  if (span <= 1) return score;
  const out = new Float32Array(score.length);
  const k = 2 / (span + 1);
  let prev = 0;
  for (let i = 0; i < score.length; i += 1) {
    prev = i === 0 ? score[0]! : score[i]! * k + prev * (1 - k);
    out[i] = prev;
  }
  return out;
}

export function buildDirection(bars: Bar[], interval?: string): DirectionSeries {
  const f = scoreSeries(bars);
  const { state, strength, run, score } = stateSeries(f.score, interval);
  return {
    bars,
    interval,
    score,
    state,
    strength,
    run,
    factors: { ema: f.ema, slope: f.slope, adx: f.adx, di: f.di, er: f.er, zone: f.zone },
  };
}

/**
 * 一串分 → 一串状态。**界面和统计脚本都必须走这一个入口**：
 * 判定逻辑写两份的话，选项卡上的实测数字和界面上显示的状态就不是一回事了。
 *
 * 迟滞规则（causal，只看当前和过去）：
 *   · 震荡 → 趋势：|score| 越过门槛才进；
 *   · 趋势 → 反向：同样要越过门槛（不在半路直接掉头）；
 *   · 趋势 → 震荡：同向力度掉到门槛 × EXIT_RATIO 以下才退出。
 *     只在跨过门槛的那一刻判定的话，分数在门槛附近来回擦就会连着翻。
 */
export function stateOf(score: Float32Array, cal: DirectionCalibration): {
  state: Uint8Array; strength: Uint8Array; run: Uint16Array;
} {
  const n = score.length;
  const state = new Uint8Array(n);
  const strength = new Uint8Array(n);
  const run = new Uint16Array(n);
  let cur = 0;
  let len = 0;
  for (let i = 0; i < n; i += 1) {
    const v = score[i]!;
    const a = Math.abs(v);
    const dir = v > 0 ? STATE_UP : STATE_DOWN;
    let next = cur;
    if (cur === 0) {
      if (a >= cal.trend) next = dir;
    } else if (dir !== cur) {
      if (a >= cal.trend) next = dir;
    } else if (a < cal.trend * EXIT_RATIO) {
      next = 0;
    }
    if (next !== cur) { cur = next; len = 0; }
    len = Math.min(65535, len + 1);
    state[i] = cur;
    run[i] = len;
    strength[i] = cur === 0 ? 0 : a >= cal.bands[2] ? 3 : a >= cal.bands[1] ? 2 : 1;
  }
  return { state, strength, run };
}

export function stateSeries(
  score: Float32Array,
  interval?: string,
  /** 统计脚本在重算标定时要传进来，否则它会读到上一版写进文件里的门槛 */
  calOverride?: DirectionCalibration,
): {
  state: Uint8Array; strength: Uint8Array; run: Uint16Array; score: Float32Array;
} {
  const cal = calOverride ?? calibrationOf(interval);
  const sm = smoothScore(score);
  const { state, strength, run } = stateOf(sm, cal);
  return { state, strength, run, score: sm };
}

export function readingAt(series: DirectionSeries, index: number): DirectionReading | null {
  if (index < 0 || index >= series.bars.length) return null;
  const code = series.state[index]!;
  return {
    state: STATE_BY_CODE[code] ?? 'range',
    strength: (series.strength[index] ?? 0) as DirectionStrength,
    score: series.score[index]!,
    run: series.run[index] ?? 0,
    factors: {
      ema: series.factors.ema[index]!,
      slope: series.factors.slope[index]!,
      adx: series.factors.adx[index]!,
      di: series.factors.di[index]!,
      er: series.factors.er[index]!,
      zone: series.factors.zone[index]!,
    },
  };
}

export function latestReading(series: DirectionSeries): DirectionReading | null {
  return readingAt(series, series.bars.length - 1);
}

export type FlipKind = 'up' | 'down' | 'end';

/** 一个状态变化点：第 index 根变成了 kind 说的状态 */
export interface FlipPoint {
  index: number;
  time: number;
  kind: FlipKind;
}

/**
 * 状态变化点，画图上的标记用。
 *
 * 只认「与上一根不同」：震荡→趋势、趋势→震荡、趋势→反向。
 * 第一根不算（它没有「上一根」，不是变化）。直接多↔空的翻转在迟滞之后很罕见，
 * 但这里照常输出 —— 它是真实发生的状态变化，只是不值得单列一种标记。
 */
export function flipPoints(series: DirectionSeries): FlipPoint[] {
  const out: FlipPoint[] = [];
  for (let i = 1; i < series.state.length; i += 1) {
    const next = series.state[i]!;
    if (next === series.state[i - 1]) continue;
    out.push({ index: i, time: series.bars[i]!.time, kind: next === 1 ? 'up' : next === 2 ? 'down' : 'end' });
  }
  return out;
}

export function stateLabel(state: DirectionState): string {
  return state === 'up' ? '上涨趋势' : state === 'down' ? '下跌趋势' : '震荡';
}

/**
 * 这一格（状态 + 强度）的实测统计。**按当前周期取表**，不是所有周期合并。
 *
 * 先找本周期表；没有这个周期的表（没统计过的周期）才退回 all 合并表。
 * 本周期表里先找「状态-强度」，没有再退回「只看状态」：强度档的样本会少一截，
 * 早期样本不足时不给整行空着，给同方向合并后的那一行。
 * 周期表存在但这一格都没有时返回 null，不拿合并表冒充周期自己的数字。
 */
export function statOf(
  state: DirectionState,
  strength: DirectionStrength,
  interval?: string,
): DirectionCellStat | null {
  if (state === 'range') return null;
  const table = (interval ? DIRECTION_STATS[interval] : undefined) ?? DIRECTION_STATS.all;
  if (!table) return null;
  return table[state + '-' + strength] ?? table[state] ?? null;
}

/** 依据那一排小格：值怎么读、往哪边偏。界面只管排版 */
export interface FactorChip {
  key: string;
  label: string;
  value: string;
  /** 这一项自己偏向哪边：1 偏多，-1 偏空，0 中性 */
  tone: -1 | 0 | 1;
  title: string;
}

const pct = (v: number) => (v * 100).toFixed(0) + '%';
const fix = (v: number, digits = 2) => (v >= 0 ? '+' : '') + v.toFixed(digits);

export function factorChips(r: DirectionReading): FactorChip[] {
  const f = r.factors;
  const diTone: -1 | 0 | 1 = Math.abs(f.di) < 0.1 ? 0 : f.di > 0 ? 1 : -1;
  return [
    {
      key: 'ema', label: '均线', value: fix(f.ema) + ' ATR', tone: Math.abs(f.ema) < 0.2 ? 0 : f.ema > 0 ? 1 : -1,
      title: '收盘价相对 EMA20 的距离，按 ATR 换算。正数 = 价格在快线上方',
    },
    {
      key: 'slope', label: '斜率', value: fix(f.slope) + ' ATR', tone: Math.abs(f.slope) < 0.2 ? 0 : f.slope > 0 ? 1 : -1,
      title: 'EMA20 最近 ' + SLOPE_LOOKBACK + ' 根的斜率，按 ATR 换算',
    },
    {
      key: 'adx', label: 'ADX', value: f.adx.toFixed(0) + ' · DI ' + pct(0.5 + f.di / 2) + '/' + pct(0.5 - f.di / 2),
      tone: diTone,
      title: 'ADX 只表示趋势强弱（20 以下算弱），方向看两条 DI 谁大。这里写成 DI 占比',
    },
    {
      key: 'er', label: '效率比', value: fix(f.er), tone: Math.abs(f.er) < 0.2 ? 0 : f.er > 0 ? 1 : -1,
      title: '净位移 ÷ 路径总长（' + ER_WINDOW + ' 根）。接近 ±1 是走得直，接近 0 是来回磨',
    },
    {
      key: 'zone', label: '区间', value: pct(f.zone), tone: 0,
      title: '收盘在最近 ' + ZONE_WINDOW + ' 根高低点之间的位置。只说明位置，不说明方向',
    },
  ];
}

/** 一句能贴在标题上的人话，说明「为什么是这个状态」 */
export function reasonOf(r: DirectionReading): string {
  if (r.state === 'range') {
    return '均线斜率与 DI 没有同向倾斜，ADX ' + r.factors.adx.toFixed(0) + ' 也没到趋势区';
  }
  const side = r.state === 'up' ? '多' : '空';
  return '价格 ' + fix(r.factors.ema) + ' ATR、斜率 ' + fix(r.factors.slope)
    + ' ATR、DI 偏' + side + '，ADX ' + r.factors.adx.toFixed(0);
}
