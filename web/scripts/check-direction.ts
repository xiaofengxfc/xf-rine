/**
 * 离线体检：行情方向（web/src/lib/direction.ts + 生成的 directionStats.ts）。
 *
 * 这块逻辑没有「画得对不对」这种肉眼可见的错，错了只会在界面上安静地给出一个错的状态。
 * 所以把四件事钉住：
 *
 *   1. 因果性 —— 第 i 根的状态只能用到 i 之前的数据。整段算和只算前缀必须逐位相同；
 *      错了的话，回看历史时状态会「自己变」，那是最难发现的一种错。
 *   2. 极端行情认得出来 —— 单边上涨必须给上涨、ADX 顶满；来回磨必须给震荡。
 *   3. 分档骨架 —— 标定边界单调，分数越高强度不降。
 *   4. 统计表自洽 —— excess = win − base、tier 的门槛、样本元数据。
 *      这张表是脚本生成的，界面直接照抄，它自相矛盾就等于界面上写着错数字。
 *
 * 用法：pnpm check:direction
 */
import {
  ADX_PERIOD, ATR_PERIOD, ER_WINDOW, EXIT_RATIO, SCORE_SMOOTH, ZONE_WINDOW,
  buildDirection, classify, calibrationOf, factorChips, flipPoints, latestReading, readingAt, reasonOf,
  scoreSeries, smoothScore, stateLabel, stateOf, statOf,
} from '../src/lib/direction.ts';
import { DIRECTION_CALIBRATION, DIRECTION_SAMPLE, DIRECTION_STATS } from '../src/lib/directionStats.ts';
import type { Bar } from '../src/lib/api.ts';

const BASE = 1_700_000_000;
const STEP = 60;

/** 线性推进的假 K 线：close 从 start 每根走 step，影线固定 */
function ramp(n: number, start: number, step: number): Bar[] {
  return Array.from({ length: n }, (_, i) => {
    const close = start + i * step;
    return {
      time: BASE + i * STEP,
      open: close - step / 2,
      high: Math.max(close, close - step / 2) + 0.2,
      low: Math.min(close, close - step / 2) - 0.2,
      close,
      volume: 1,
    };
  });
}

/** 确定性伪随机（不用 Math.random：同一份数据每次跑结果要一样） */
function lcg(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

/** 带噪声的行情：用来测因果性，EMA / ATR / 效率比都有非平凡的值 */
function noisy(n: number, start: number, drift: number): Bar[] {
  const rnd = lcg(20261213);
  let close = start;
  return Array.from({ length: n }, (_, i) => {
    close += drift + (rnd() - 0.5) * 2;
    return {
      time: BASE + i * STEP,
      open: close - (rnd() - 0.5),
      high: close + rnd(),
      low: close - rnd(),
      close,
      volume: 1,
    };
  });
}

/** 来回磨：在 100 上下摆，没有方向 */
function chop(n: number): Bar[] {
  const rnd = lcg(7);
  return Array.from({ length: n }, (_, i) => {
    const close = 100 + (i % 2 === 0 ? 0.05 : -0.05) + (rnd() - 0.5) * 0.02;
    return {
      time: BASE + i * STEP,
      open: close,
      high: close + 0.06,
      low: close - 0.06,
      close,
      volume: 1,
    };
  });
}

let failed = 0;
let total = 0;
function ok(name: string, cond: boolean, detail = ''): void {
  total += 1;
  if (!cond) failed += 1;
  console.log(`${cond ? 'ok  ' : 'FAIL'} ${name}${cond || !detail ? '' : '\n     ' + detail}`);
}
function near(name: string, got: number, want: number, eps = 1e-9): void {
  ok(name, Math.abs(got - want) <= eps, `得到 ${got}，期望 ${want}（±${eps}）`);
}

// ---- 1. 因果性：整段算与只算前缀，逐根相同 ----
// 补历史时会整段重算；只要有一项指标偷看了未来，回看历史的状态就会跟着变
{
  const all = noisy(420, 100, 0.15);
  const full = buildDirection(all, '1h');
  const prefix = buildDirection(all.slice(0, 300), '1h');
  let mismatch = -1;
  for (let i = 0; i < 300; i += 1) {
    const a = readingAt(full, i)!;
    const b = readingAt(prefix, i)!;
    if (a.state !== b.state || a.strength !== b.strength || a.score !== b.score) { mismatch = i; break; }
  }
  ok('因果性：前缀算与整段算逐根一致', mismatch === -1,
    mismatch >= 0 ? `第 ${mismatch} 根开始不同` : '');
}

// ---- 2. 极端行情 ----
{
  const up = latestReading(buildDirection(ramp(200, 100, 0.5), '1h'))!;
  ok('单边上涨 → 上涨趋势', up.state === 'up', `得到 ${up.state}（score ${up.score.toFixed(2)}）`);
  ok('单边上涨 → 强度顶档', up.strength === 3, `得到 ${up.strength}`);
  ok('单边上涨 → ADX 接近 100', up.factors.adx > 90, `得到 ${up.factors.adx.toFixed(1)}`);
  ok('单边上涨 → DI 偏多', up.factors.di > 0.9, `得到 ${up.factors.di.toFixed(3)}`);
  ok('单边上涨 → 效率比接近 1', up.factors.er > 0.9, `得到 ${up.factors.er.toFixed(3)}`);

  const down = latestReading(buildDirection(ramp(200, 200, -0.5), '1h'))!;
  ok('单边下跌 → 下跌趋势', down.state === 'down', `得到 ${down.state}（score ${down.score.toFixed(2)}）`);
  ok('单边下跌 → DI 偏空', down.factors.di < -0.9, `得到 ${down.factors.di.toFixed(3)}`);

  const flat = buildDirection(chop(300), '1h');
  let rangeBars = 0;
  for (let i = ATR_PERIOD + ADX_PERIOD; i < flat.bars.length; i += 1) {
    if (readingAt(flat, i)!.state === 'range') rangeBars += 1;
  }
  const share = rangeBars / (flat.bars.length - ATR_PERIOD - ADX_PERIOD);
  ok('来回磨 → 绝大多数判成震荡', share > 0.8, `震荡占比 ${(share * 100).toFixed(1)}%`);
}

// ---- 3. 取值域 ----
{
  const s = scoreSeries(noisy(500, 100, 0.05));
  let bad = '';
  for (let i = 0; i < s.score.length; i += 1) {
    if (!Number.isFinite(s.score[i]!)) { bad = `第 ${i} 根 score 非有限`; break; }
    if (Math.abs(s.score[i]!) > 1.0000001) { bad = `第 ${i} 根 |score| > 1`; break; }
    if (s.er[i]! < -1.0000001 || s.er[i]! > 1.0000001) { bad = `第 ${i} 根效率比越界`; break; }
    if (s.zone[i]! < -1e-6 || s.zone[i]! > 1.000001) { bad = `第 ${i} 根区间位置越界`; break; }
    if (s.adx[i]! < 0 || s.adx[i]! > 100.000001) { bad = `第 ${i} 根 ADX 越界`; break; }
  }
  ok('取值域：score/效率比/区间/ADX 都在范围内', bad === '', bad);
}

// ---- 4. 分档骨架 ----
{
  const intervals = ['5m', '15m', '1h', '4h', '1d', 'all'];
  let bad = '';
  for (const iv of intervals) {
    const cal = calibrationOf(iv);
    if (!(cal.trend > 0)) { bad = iv + ' 的 trend 不是正数'; break; }
    if (cal.bands[0] !== cal.trend) { bad = iv + ' 的 bands[0] 与 trend 不一致'; break; }
    if (!(cal.bands[1] >= cal.bands[0] && cal.bands[2] >= cal.bands[1])) { bad = iv + ' 的强度分界不单调'; break; }
  }
  ok('标定：六个周期都在、边界单调', bad === '', bad);

  ok('分数 0 → 震荡且强度 0', JSON.stringify(classify(0, '1h')) === JSON.stringify({ state: 'range', strength: 0 }));
  const cal = calibrationOf('1h');
  ok('刚过门槛 → 强度 1', classify(cal.trend + 1e-6, '1h').strength === 1,
    JSON.stringify(classify(cal.trend + 1e-6, '1h')));
  ok('门槛之上仍是同一边', classify(-(cal.trend + 1e-6), '1h').state === 'down');

  // 强度单调：|score| 越大，强度不能反而变小
  const steps = [0, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 1];
  let mono = true;
  let prev = -1;
  for (const s of steps) {
    const st = classify(cal.trend + (1 - cal.trend) * s, '1h').strength;
    if (st < prev) mono = false;
    prev = st;
  }
  ok('强度随 |score| 单调不降', mono);
}

// ---- 5. 文案不留 NaN ----
{
  const r = latestReading(buildDirection(noisy(400, 100, 0.02), '1d'))!;
  const chips = factorChips(r);
  const bad = chips.find((c) => /NaN|Infinity/.test(c.value) || /NaN|Infinity/.test(c.title));
  ok('依据小格没有 NaN / Infinity', !bad, bad ? bad.key + ' = ' + bad.value : '');
  ok('依据小格是五项', chips.length === 5, String(chips.length));
  ok('状态文案非空', stateLabel(r.state).length > 0 && reasonOf(r).length > 0);
}

// ---- 5b. 迟滞状态机 ----
// 这里直接喂分数给 stateOf（绕过平滑），验的是「什么时候进、什么时候出、什么时候翻」
{
  const cal = { trend: 0.2, bands: [0.2, 0.4, 0.6] as [number, number, number] };
  const st = (arr: number[]) => Array.from(stateOf(Float32Array.from(arr), cal).state);

  const s = st([0.19, 0.21, 0.15, 0.13]);
  ok('门槛以下不进趋势', s[0] === 0, String(s[0]));
  ok('越过门槛才进趋势', s[1] === 1, String(s[1]));
  ok('同向回落到 0.75× 门槛仍算趋势', s[2] === 1, String(s[2]));
  ok('掉到 0.65× 门槛才回震荡', s[3] === 0, String(s[3]));

  const flip = st([0.3, 0.16, -0.16, -0.21]);
  ok('反向不越过门槛不在半路掉头', flip[1] === 1 && flip[2] === 1, JSON.stringify(flip));
  ok('反向越过门槛才翻', flip[3] === 2, JSON.stringify(flip));

  const run = Array.from(stateOf(Float32Array.from([0.3, 0.3, 0.3]), cal).run);
  ok('段长从 1 开始逐根累加', run[0] === 1 && run[2] === 3, JSON.stringify(run));

  // 门槛附近来回抖：只按门槛判会一根一翻，带迟滞就不动 —— 这正是它存在的理由
  const n = 400;
  const osc = new Float32Array(n);
  for (let i = 0; i < n; i += 1) osc[i] = cal.trend * (i % 2 ? 1.05 : 0.95);
  const count = (arr: ArrayLike<number>) => {
    let c = 0;
    for (let i = 1; i < arr.length; i += 1) if (arr[i] !== arr[i - 1]) c += 1;
    return c;
  };
  const withHyst = stateOf(osc, cal).state;
  const plain = new Uint8Array(n);
  for (let i = 0; i < n; i += 1) {
    const a = Math.abs(osc[i]!);
    plain[i] = a >= cal.trend ? (osc[i]! > 0 ? 1 : 2) : 0;
  }
  ok('门槛附近抖动时带迟滞不跟着翻', count(withHyst) <= 2 && count(plain) > n / 2,
    `迟滞 ${count(withHyst)} 次 vs 只按门槛 ${count(plain)} 次`);

  // 平滑是因果的：粗看前缀一致（buildDirection 已经整体验过，这里守 score 这一层）
  const a1 = smoothScore(Float32Array.from([0.1, 0.9, -0.4, 0.2]));
  const a2 = smoothScore(Float32Array.from([0.1, 0.9]));
  ok('平滑只看过去：前两根的值不随后面的数据改变', a1[0] === a2[0] && a1[1] === a2[1],
    `${Array.from(a1)} vs ${Array.from(a2)}`);
}

// ---- 5c. 翻转点（图上标记用的那一列）----
{
  const series = buildDirection(noisy(600, 100, 0.12), '1h');
  const flips = flipPoints(series);

  let transitions = 0;
  for (let i = 1; i < series.state.length; i += 1) if (series.state[i] !== series.state[i - 1]) transitions += 1;
  ok('翻转点数量等于状态转移次数', flips.length === transitions, `${flips.length} vs ${transitions}`);

  const wrong = flips.find((f) => {
    const next = series.state[f.index]!;
    const want = next === 1 ? 'up' : next === 2 ? 'down' : 'end';
    return f.kind !== want || series.bars[f.index]!.time !== f.time;
  });
  ok('翻转点的种类与时间都对得上那一根', !wrong,
    wrong ? `第 ${wrong.index} 根：${wrong.kind}` : '');

  // 相邻两根不同才算；第 0 根不是「变化」
  ok('第一根不算翻转', !flips.some((f) => f.index === 0));
  ok('翻转点按时间升序且不重复', flips.every((f, i) => i === 0 || f.index > flips[i - 1]!.index));

  // 单边行情：开头在震荡（历史还没攒够），越过门槛进上涨 —— 只该有这一个标记
  const rampFlips = flipPoints(buildDirection(ramp(200, 100, 0.5), '1h'));
  ok('单边行情只在开头标一次「进入上涨」',
    rampFlips.length === 1 && rampFlips[0]!.kind === 'up',
    JSON.stringify(rampFlips.map((f) => f.kind)));
}

{
  const sample = DIRECTION_SAMPLE;
  const measured = sample.source !== 'placeholder';
  ok('样本元数据自洽', !measured || (sample.bars > 0 && sample.from !== '' && sample.to !== '' && (sample.folds ?? 0) >= 2),
    JSON.stringify({ bars: sample.bars, folds: sample.folds }));

  const known = new Set(['up', 'down', 'up-1', 'up-2', 'up-3', 'down-1', 'down-2', 'down-3']);
  const tables = Object.entries(DIRECTION_STATS);
  ok('统计表按周期齐备（每个样本周期 + all）',
    !measured || (sample.intervals.every((iv) => Boolean(DIRECTION_STATS[iv])) && Boolean(DIRECTION_STATS.all)),
    sample.intervals.filter((iv) => !DIRECTION_STATS[iv]).join(',') || '缺 all');

  let bad = '';
  for (const [tableKey, table] of tables) {
    const badKey = Object.keys(table).find((k) => !known.has(k));
    if (badKey) { bad = `${tableKey}: 未知键 ${badKey}`; break; }
    for (const [key, st] of Object.entries(table)) {
      // 表里的数按 4 位小数落盘，两边各舍一次最多差 1e-4，容差放在这之上
      if (Math.abs(st.excess - (st.win - st.base)) > 2e-4) { bad = `${tableKey}/${key} excess ≠ win − base`; break; }
      if (!(st.q >= 0 && st.q <= 1)) { bad = `${tableKey}/${key} q 越界`; break; }
      if (!(st.win >= 0 && st.win <= 1 && st.base >= 0 && st.base <= 1)) { bad = `${tableKey}/${key} win/base 越界`; break; }
      if (st.winByHorizon.length !== sample.horizons.length) { bad = `${tableKey}/${key} winByHorizon 长度不对`; break; }
      if (st.tier > 0) {
        const pass = st.n >= sample.minSamples && st.excess >= sample.minExcess && st.q <= sample.fdr;
        if (!pass) { bad = `${tableKey}/${key} 标了 tier 但没过门槛`; break; }
      }
    }
    if (bad) break;
  }
  ok('所有周期表：恒等式、取值范围、tier 门槛', bad === '', bad);

  // 界面按「状态-强度」取数，再退回只看状态；每个周期都必须读到自己那张表
  if (measured && tables.length > 0) {
    let missing = '';
    for (const [tableKey, table] of tables) {
      for (const state of ['up', 'down'] as const) {
        for (const w of [1, 2, 3] as const) {
          const has = Boolean(table[state + '-' + w] ?? table[state]);
          if (!has) missing = tableKey + ':' + state + '-' + w;
        }
      }
    }
    ok('每一档都能取到实测（不够时退回只看状态）', missing === '', missing);

    let wrongInterval = '';
    for (const iv of sample.intervals) {
      if (!DIRECTION_STATS[iv]) continue;
      for (const state of ['up', 'down'] as const) {
        for (const w of [1, 2, 3] as const) {
          const got = statOf(state, w, iv);
          const want = DIRECTION_STATS[iv]![state + '-' + w] ?? DIRECTION_STATS[iv]![state] ?? null;
          if (got !== want) { wrongInterval = `${iv} ${state}-${w}`; break; }
        }
        if (wrongInterval) break;
      }
      if (wrongInterval) break;
    }
    ok('statOf 按周期取表，不会串到别的周期或 all', wrongInterval === '', wrongInterval);

    // 没统计过的周期（30m / 8h 之类）才退回 all
    const fallbackGot = statOf('up', 1, '30m');
    const fallbackWant = DIRECTION_STATS.all?.['up-1'] ?? DIRECTION_STATS.all?.up ?? null;
    ok('未统计周期退回 all 合并表', fallbackGot === fallbackWant);

    ok('标定表按样本里的周期齐备',
      sample.intervals.every((iv) => Boolean(DIRECTION_CALIBRATION[iv])),
      sample.intervals.filter((iv) => !DIRECTION_CALIBRATION[iv]).join(','));
  }
}

// ---- 7. 参数别被改坏 ----
ok('窗口与迟滞参数没变（改了要重跑 stats:direction）',
  ER_WINDOW === 20 && ZONE_WINDOW === 20 && ATR_PERIOD === 14 && ADX_PERIOD === 14
  && SCORE_SMOOTH === 5 && EXIT_RATIO === 0.7,
  `ER ${ER_WINDOW} / ZONE ${ZONE_WINDOW} / ATR ${ATR_PERIOD} / ADX ${ADX_PERIOD} / 平滑 ${SCORE_SMOOTH} / 迟滞 ${EXIT_RATIO}`);

console.log(`\n${total - failed}/${total} 通过`);
if (failed > 0) process.exit(1);
