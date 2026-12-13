/**
 * 方向状态的实测统计与状态标定。
 *
 * 这个脚本回答一个问题：**当界面说「上涨趋势」的时候，接下来真的更容易涨吗？**
 * 界面里那句「实测 / 基准」就是从这里来的。它同时也是状态边界的标定来源 ——
 * 分档阈值不写死，按本周期 |score| 的历史分位切，否则 5m 和 1d 的同一个数值
 * 根本不是一回事（这条教训写在 patterns 时代的 TREND_SENSITIVITY 上，这里沿用）。
 *
 * 为什么要闭环：拿同一段数据既标定边界又验边界，会凭空多出发现。所以沿用滚动多折：
 *
 *   折 1: [----- 训练 -----][- 测试 -]
 *   折 2: [-------- 训练 -------][- 测试 -]
 *   折 3: [----------- 训练 ----------][- 测试 -]
 *
 * 每一折只在训练段上判「哪些格子有增量」（跑 BH 校正），在之后的测试段上验。
 * 入表的数字全部来自各折测试段合并 —— 选的时候没见过的数据。
 *
 * 用法：
 *   pnpm stats:direction                       # 4 个合约 × 5 个周期，从 Gate 拉
 *   pnpm stats:direction --intervals 5m,1h
 *   pnpm stats:direction --refresh             # 忽略本地缓存，重新拉
 *   pnpm stats:direction --dir <目录>          # 离线：读已有 JSON
 *   pnpm stats:direction --folds 4             # 折数（默认 3）
 *   pnpm stats:direction --no-walk             # 不分折，退回全样本（只能对照，不入表）
 *
 * 产物：web/src/lib/directionStats.ts（整份覆盖，别手改）。
 *
 * 口径：
 *   · 状态在第 i 根收盘确认，收益从第 i 根收盘算起，持有 h 根，h ∈ {1,3,5}，主口径 3；
 *   · 收益按方向对齐（上涨按做多、下跌按做空），再除以当根 ATR/收盘价换成「几倍 ATR」；
 *   · 平局（收益正好为 0）两侧都不计，「正确率」的分母只数有方向的样本；
 *   · 基准按方向分开算：上涨格子比「随便挑一根做多」，下跌格子比「随便挑一根做空」；
 *     混着算会得到恒等于 50% 的基准，牛市里所有看涨格子都会显得很准；
 *   · 多重检验校正：Benjamini-Hochberg，在每一折的训练段内部做，假发现率 10%。
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Bar } from '../src/lib/api.ts';
import {
  ADX_PERIOD, ATR_PERIOD, SCORE_SMOOTH,
  atrSeries, scoreSeries, smoothScore, stateSeries,
} from '../src/lib/direction.ts';
import {
  EDGE_CLAMP, FDR, HORIZONS, MIN_EXCESS, MIN_SAMPLES, PRIMARY, TIER2_Q, TIER3_Q, WARMUP,
  feedCells, newBase, newCell, rowsOf, tierOf, windows,
  type Base, type Cell, type Market, type Row,
} from './direction-eval.ts';
import { fetchGate, normalize } from './direction-data.ts';

/** 上/下各占多少根，其余是震荡。0.29 → 上涨 29% / 下跌 29% / 震荡 42% */
const TREND_SHARE = 0.29;

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

interface Options {
  symbols: string[];
  intervals: string[];
  bars: number;
  refresh: boolean;
  dir: string | null;
  out: string;
  cache: string;
  folds: number;
  walk: boolean;
}

function parseArgs(argv: string[]): Options {
  const opt: Options = {
    symbols: ['BTC_USDT', 'ETH_USDT', 'DOGE_USDT', 'SOL_USDT'],
    intervals: ['5m', '15m', '1h', '4h', '1d'],
    bars: 8000,
    refresh: false,
    dir: null,
    out: join(ROOT, 'web/src/lib/directionStats.ts'),
    cache: join(ROOT, '.scratch/direction-stats-cache'),
    folds: 3,
    walk: true,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i]!;
    const next = () => argv[++i] ?? '';
    if (a === '--symbols') opt.symbols = next().split(',').map((s) => s.trim()).filter(Boolean);
    else if (a === '--intervals') opt.intervals = next().split(',').map((s) => s.trim()).filter(Boolean);
    else if (a === '--bars') opt.bars = Math.max(500, Number(next()) || 8000);
    else if (a === '--refresh') opt.refresh = true;
    else if (a === '--dir') opt.dir = next();
    else if (a === '--out') opt.out = next();
    else if (a === '--cache') opt.cache = next();
    else if (a === '--folds') opt.folds = Math.max(2, Math.min(6, Number(next()) || 3));
    else if (a === '--no-walk') opt.walk = false;
    else throw new Error('不认识的参数：' + a);
  }
  return opt;
}

interface Series { contract: string; interval: string; bars: Bar[] }

async function collect(opt: Options): Promise<Series[]> {
  if (!opt.dir) mkdirSync(opt.cache, { recursive: true });
  const out: Series[] = [];
  for (const interval of opt.intervals) {
    for (const contract of opt.symbols) {
      const cacheFile = join(opt.cache, contract + '_' + interval + '.json');
      let bars: Bar[] = [];
      if (opt.dir) {
        const file = join(opt.dir, contract + '_' + interval + '.json');
        if (!existsSync(file)) continue;
        bars = normalize(JSON.parse(readFileSync(file, 'utf8'))).slice(-opt.bars);
      } else if (!opt.refresh && existsSync(cacheFile)) {
        bars = normalize(JSON.parse(readFileSync(cacheFile, 'utf8'))).slice(-opt.bars);
      } else {
        process.stdout.write('拉取 ' + contract + ' ' + interval + ' … ');
        bars = await fetchGate(contract, interval, opt.bars);
        writeFileSync(cacheFile, JSON.stringify(bars));
        console.log(bars.length + ' 根');
      }
      if (bars.length < WARMUP + HORIZONS[HORIZONS.length - 1]! + 10) continue;
      out.push({ contract, interval, bars });
    }
  }
  return out;
}

// ---------- 标定 ----------
const quantile = (sorted: number[], p: number): number =>
  sorted.length === 0 ? 0 : sorted[Math.min(sorted.length - 1, Math.max(0, Math.floor(p * sorted.length)))]!;

interface Calibration { trend: number; bands: [number, number, number] }

/**
 * 按 |score| 的分位切状态边界。
 *
 * 目标分布：上涨占 TREND_SHARE、下跌占 TREND_SHARE，剩下的是震荡。所以趋势门槛取
 * |score| 的 (1 − 2×TREND_SHARE) 分位。强度 1/2/3 再把「有趋势的那一半」等分。
 * 这是**分布标定**，不是挑出来的最优阈值 —— 挑阈值就是又一轮既选又验。
 */
function calibrate(values: number[]): Calibration {
  const abs = values.map(Math.abs).filter((v) => Number.isFinite(v)).sort((a, b) => a - b);
  if (abs.length < 100) return { trend: 0.2, bands: [0.2, 0.35, 0.55] };
  const trend = Math.max(1e-6, quantile(abs, 1 - 2 * TREND_SHARE));
  const active = abs.filter((v) => v >= trend);
  const b2 = Math.max(trend, quantile(active, 1 / 3));
  const b3 = Math.max(b2, quantile(active, 2 / 3));
  return { trend, bands: [trend, b2, b3] };
}

/**
 * 把一段 K 线算成「逐根状态」。
 *
 * 判定走 direction.ts 的 stateSeries —— 平滑和迟滞都在那里，脚本再写一份的话，
 * 表里的数字和界面上的状态就不是一回事了。cal 传进去是因为这一轮刚算出来的门槛
 * 还没写进文件，不传就会读到上一版。
 */
function prepare(s: Series, cal: Calibration, score: Float32Array): Market {
  const atr = atrSeries(s.bars, ATR_PERIOD);
  const n = s.bars.length;
  const closes = new Float64Array(n);
  for (let i = 0; i < n; i += 1) closes[i] = s.bars[i]!.close;
  const { state, strength } = stateSeries(score, s.interval, cal);
  return { s, score, state, strength, atr, closes };
}


// ---------- 主流程 ----------
async function main(): Promise<void> {
  const opt = parseArgs(process.argv.slice(2));
  const series = await collect(opt);
  if (series.length === 0) throw new Error('一根 K 线都没拿到，检查 --symbols / --intervals / --dir');

  const totalBars = series.reduce((n, s) => n + s.bars.length, 0);
  const firstTime = Math.min(...series.map((s) => s.bars[0]!.time));
  const lastTime = Math.max(...series.map((s) => s.bars[s.bars.length - 1]!.time));
  const iso = (t: number) => new Date(t * 1000).toISOString().slice(0, 16).replace('T', ' ');

  // 1) 标定：先按周期各算一份，再并成一份 all。
  //    分位数取的是**平滑之后**的 |score| —— 状态就是按平滑后的分判的，
  //    拿原始分数定门槛会让实际趋势覆盖和承诺的 29%/29% 差出一截。
  const pooled = new Map<string, number[]>();
  const pooledAll: number[] = [];
  const scored = new Map<Series, Float32Array>();
  for (const s of series) {
    const sm = smoothScore(scoreSeries(s.bars).score);
    scored.set(s, sm);
    for (let i = WARMUP; i < sm.length; i += 1) {
      const v = sm[i]!;
      if (!Number.isFinite(v)) continue;
      let arr = pooled.get(s.interval);
      if (!arr) { arr = []; pooled.set(s.interval, arr); }
      arr.push(v);
      pooledAll.push(v);
    }
  }
  const calibration = new Map<string, Calibration>();
  for (const [interval, values] of pooled) calibration.set(interval, calibrate(values));
  calibration.set('all', calibrate(pooledAll));

  // 2) 计数：每折训练段选、测试段验
  const testCells = new Map<string, Cell>();
  const testBase = newBase();
  const folds = opt.walk && opt.folds >= 2 ? opt.folds : 0;
  const reports: { fold: number; trainBars: number; testBars: number; picked: number; trainExcess: number; testExcess: number; detail: string }[] = [];

  // 每个周期用自己那一份标定：5m 和 1d 的同一个 score 不是一个意思
  const markets: Market[] = series.map((s) => prepare(s, calibration.get(s.interval)!, scored.get(s)!));

  if (folds >= 2) {
    for (let f = 0; f < folds; f += 1) {
      const trainCells = new Map<string, Cell>();
      const trainBase = newBase();
      let trainBars = 0;
      let testBars = 0;
      const testPerFold = new Map<string, Cell>();
      const testBasePerFold = newBase();

      for (const m of markets) {
        const n = m.s.bars.length;
        const win = windows(n, folds)[f];
        if (!win) continue;
        feedCells(trainCells, trainBase, m, 0, win.trainEnd, win.trainEnd);
        feedCells(testPerFold, testBasePerFold, m, win.trainEnd, win.testEnd, win.testEnd);
        trainBars += win.trainEnd;
        testBars += win.testEnd - win.trainEnd;
      }
      if (testBars === 0) continue;

      const trainRows = rowsOf(trainCells, trainBase);
      const picked = trainRows.filter((r) => tierOf(r) >= 1);
      // 测试段只保留训练段选中的那几格 —— 这才是「选完再用没见过的那段验」
      const pickedKeys = new Set(picked.map((r) => r.key));
      for (const [key, cell] of testPerFold) {
        if (pickedKeys.size > 0 && !pickedKeys.has(key)) continue;
        let acc = testCells.get(key);
        if (!acc) { acc = newCell(cell.dir); testCells.set(key, acc); }
        acc.n += cell.n;
        for (let k = 0; k < HORIZONS.length; k += 1) {
          acc.decided[k]! += cell.decided[k]!;
          acc.wins[k]! += cell.wins[k]!;
          acc.edges[k]! += cell.edges[k]!;
        }
      }
      for (let k = 0; k < HORIZONS.length; k += 1) {
        testBase.longWins[k]! += testBasePerFold.longWins[k]!;
        testBase.longDecided[k]! += testBasePerFold.longDecided[k]!;
        testBase.shortWins[k]! += testBasePerFold.shortWins[k]!;
        testBase.shortDecided[k]! += testBasePerFold.shortDecided[k]!;
      }

      const testRows = rowsOf(testPerFold, testBasePerFold, false);
      const pickedTestRows = testRows.filter((r) => pickedKeys.has(r.key));
      const weighted = (rs: Row[]): number => {
        const n = rs.reduce((a, r) => a + r.cell.n, 0);
        return n > 0 ? rs.reduce((a, r) => a + r.excess * r.cell.n, 0) / n : 0;
      };
      reports.push({
        fold: f + 1,
        trainBars,
        testBars,
        picked: picked.length,
        trainExcess: weighted(picked),
        testExcess: weighted(pickedTestRows),
        detail: picked.length ? picked.map((r) => r.key).join(',') : '无',
      });
    }
  } else {
    // 不分折：全样本，既选又验，只能当对照
    for (const m of markets) feedCells(testCells, testBase, m, 0, m.s.bars.length, m.s.bars.length);
  }

  const rows = rowsOf(testCells, testBase);
  const passed = rows.filter((r) => tierOf(r) >= 1);

  // 3) 写文件
  const lines: string[] = [];
  lines.push('/**');
  lines.push(' * 行情方向的实测统计与状态标定。**这个文件是脚本生成的，别手改。**');
  lines.push(' *');
  lines.push(' * 生成命令：pnpm stats:direction（脚本在 web/scripts/direction-stats.ts）');
  lines.push(' * 数据源：Gate 永续公开 K 线（' + (opt.dir ? '离线目录 ' + opt.dir : 'api.gateio.ws') + '）');
  lines.push(' * 样本：' + opt.symbols.join(' / ') + '，周期 ' + opt.intervals.join(' / ') + '，统计按全部周期合并');
  lines.push(' * 区间：' + iso(firstTime) + ' ~ ' + iso(lastTime) + ' UTC，共 ' + totalBars + ' 根');
  lines.push(' *');
  if (folds >= 2) {
    lines.push(' * **这份表是折外结果。** ' + folds + ' 折滚动：每折只在训练段上判「哪些格子有增量」，');
    lines.push(' * 在之后的测试段上验，下面列的是各折测试段合并后的表现。');
  } else {
    lines.push(' * 警告：这次没分折（--no-walk），下面是全样本结果，**既选又验**，只能用于对照。');
  }
  lines.push(' *');
  lines.push(' * 口径：状态在第 i 根收盘确认，持有 ' + HORIZONS.join('/') + ' 根（主口径 ' + PRIMARY + '）；');
  lines.push(' * 收益按方向对齐后除以当根 ATR/收盘价；平局不计入分母。base 是同一样本里');
  lines.push(' * 「随便挑一根、按同一方向做」的正确率，excess = win − base 才是这个格子的增量。');
  lines.push(' * q 是 Benjamini-Hochberg 校正后的假发现率，tier 0 = 样本不足或校正后没有增量。');
  lines.push(' *');
  lines.push(' * 状态边界（DIRECTION_CALIBRATION）也在这里：按 |score| 的历史分位切，');
  lines.push(' * 目标分布是上涨 ' + Math.round(TREND_SHARE * 100) + '% / 下跌 ' + Math.round(TREND_SHARE * 100) + '% / 其余震荡。');
  lines.push(' * 这是分布标定，不是挑出来的最优阈值。');
  lines.push(' *');
  lines.push(' * 分位数取的是 score 过 EMA(' + SCORE_SMOOTH + ') 平滑之后的值，状态判定还带迟滞（见 direction.ts）：');
  lines.push(' * 不平滑、按根独立判定时每千根要翻 120 次左右，一段趋势中位只有 4~5 根，纯噪声。');
  lines.push(' */');
  lines.push('');
  lines.push('export interface DirectionCalibration {');
  lines.push('  /** |score| 超过它才算趋势。按本周期历史分位标定 */');
  lines.push('  trend: number;');
  lines.push('  /** 强度 1 / 2 / 3 的分界，第一项等于 trend */');
  lines.push('  bands: [number, number, number];');
  lines.push('}');
  lines.push('');
  lines.push('export interface DirectionCellStat {');
  lines.push('  /** 这一格在折外测试段里出现的根数 */');
  lines.push('  n: number;');
  lines.push('  /** 方向正确率（主口径持有 ' + PRIMARY + ' 根） */');
  lines.push('  win: number;');
  lines.push('  /** 同一样本、同方向的基准正确率 */');
  lines.push('  base: number;');
  lines.push('  /** win − base */');
  lines.push('  excess: number;');
  lines.push('  /** 单尾 z */');
  lines.push('  z: number;');
  lines.push('  /** BH 校正后的假发现率 */');
  lines.push('  q: number;');
  lines.push('  /** 以 ATR 为单位的平均方向收益（主口径，单笔夹在 ±' + EDGE_CLAMP + ' 以内） */');
  lines.push('  edgeAtr: number;');
  lines.push('  /** 各持有期的正确率，按 HORIZONS 顺序 */');
  lines.push('  winByHorizon: number[];');
  lines.push('  tier: 0 | 1 | 2 | 3;');
  lines.push('}');
  lines.push('');
  lines.push('/** 周期 → 状态边界。all 是所有周期合并的一份，也是缺失时的兜底 */');
  lines.push('export const DIRECTION_CALIBRATION: Record<string, DirectionCalibration> = {');
  for (const [interval, cal] of calibration) {
    lines.push('  ' + JSON.stringify(interval) + ': { trend: ' + Number(cal.trend.toFixed(4))
      + ', bands: [' + cal.bands.map((b) => Number(b.toFixed(4))).join(', ') + '] },');
  }
  lines.push('};');
  lines.push('');
  lines.push('/** 口径 key（默认 all = 所有周期合并）→ 状态-强度 → 统计。键形如 "up-2" / "down-1"，另有只按状态的 "up" / "down" */');
  lines.push('export const DIRECTION_STATS: Record<string, Record<string, DirectionCellStat>> = {');
  lines.push('  "all": {');
  const order = ['up', 'down', 'up-1', 'up-2', 'up-3', 'down-1', 'down-2', 'down-3'];
  const sorted = [...rows].sort((a, b) => order.indexOf(a.key) - order.indexOf(b.key));
  for (const row of sorted) {
    const rec = {
      n: row.cell.n,
      win: Number(row.win.toFixed(4)),
      base: Number(row.base.toFixed(4)),
      excess: Number(row.excess.toFixed(4)),
      z: Number(row.z.toFixed(2)),
      q: Number(row.q.toFixed(4)),
      edgeAtr: Number(row.edgeAtr.toFixed(3)),
      winByHorizon: row.winByHorizon.map((v) => Number(v.toFixed(4))),
      tier: tierOf(row),
    };
    lines.push('    ' + JSON.stringify(row.key) + ': ' + JSON.stringify(rec) + ',');
  }
  lines.push('  },');
  lines.push('};');
  lines.push('');
  lines.push('/** 生成时用的样本和折法，界面和自检都从这里读口径 */');
  lines.push('export const DIRECTION_SAMPLE = ' + JSON.stringify({
    symbols: opt.symbols,
    intervals: opt.intervals,
    bars: totalBars,
    from: iso(firstTime),
    to: iso(lastTime),
    horizons: [...HORIZONS],
    primaryHorizon: PRIMARY,
    minSamples: MIN_SAMPLES,
    minExcess: MIN_EXCESS,
    fdr: FDR,
    folds: folds >= 2 ? folds : null,
    source: opt.dir ? 'dir:' + opt.dir : 'gate-futures',
    trendShare: TREND_SHARE,
  }, null, 2) + ';');
  lines.push('');
  writeFileSync(opt.out, lines.join('\n'));

  // 4) 报告
  console.log('\n标定（|score| 分位切分）');
  console.log('周期\ttrend\t强度1/2/3');
  for (const [interval, cal] of calibration) {
    console.log([interval, cal.trend.toFixed(4), cal.bands.map((b) => b.toFixed(3)).join(' / ')].join('\t'));
  }
  console.log('\nkey\tn\twin%\tbase%\texcess\tz\tq\tedgeAtr\ttier');
  for (const row of sorted) {
    console.log([row.key, String(row.cell.n), (row.win * 100).toFixed(1), (row.base * 100).toFixed(1),
      (row.excess * 100).toFixed(1) + 'pp', row.z.toFixed(2), row.q.toFixed(3),
      row.edgeAtr.toFixed(2), String(tierOf(row))].join('\t'));
  }
  if (reports.length > 0) {
    console.log('\n折\t训练根数\t测试根数\t训练选中\t训练段增量\t测试段增量\t选中');
    for (const r of reports) {
      console.log([String(r.fold), String(r.trainBars), String(r.testBars), String(r.picked),
        (r.trainExcess * 100).toFixed(2) + 'pp', (r.testExcess * 100).toFixed(2) + 'pp',
        r.detail].join('\t'));
    }
  }
  console.log('\n过门槛的格子：' + (passed.length ? passed.map((r) => r.key + '(' + tierOf(r) + ')').join(', ') : '无（一个都没有）'));
  console.log('写入 ' + opt.out);
  console.log('样本 ' + totalBars + ' 根，' + iso(firstTime) + ' ~ ' + iso(lastTime) + ' UTC');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});