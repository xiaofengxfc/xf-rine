/**
 * 按周期分层测试：把 5 个周期拆开各算一份，回答「是不是只有某个周期在拖后腿」，
 * 或者「某个短周期其实有效」。
 *
 * 正式统计表把 5 个周期并成一张表，原因是分周期后样本变薄；但合并的口径有个盲区：
 * 同一个负增量可能是 5m 很强、1d 没信号互相抵消出来的。所以这里拆开重算。
 *
 * 比 stats:direction 多一道校验：标定边界不是拿全样本算的，而是每折只用训练段重标
 * （refit）。否则阈值见过测试段，严格说还是有一点偷看未来。
 * 同时打印 fixed（用界面正在用的标定）与 refit（每折用训练段重标）两种口径对照：
 * 两种都跑出来，才不是拿「重标的方式」解释结果。
 *
 * 用法：
 *   pnpm stats:direction-interval
 *   pnpm stats:direction-interval --intervals 5m,1h --folds 4
 *   pnpm stats:direction-interval --refresh    # 忽略缓存重新拉
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Bar } from '../src/lib/api.ts';
import { calibrationOf, scoreSeries, smoothScore } from '../src/lib/direction.ts';
import {
  HORIZONS, PRIMARY, WARMUP, calibrate, feedCells, newBase, newCell, prepareMarket, rowsOf, tierOf, windows,
  type Base, type Calibration, type Cell, type Market, type Row, type Series,
} from './direction-eval.ts';
import { fetchGate, normalize } from './direction-data.ts';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');

interface Options {
  symbols: string[];
  intervals: string[];
  bars: number;
  folds: number;
  refresh: boolean;
  cache: string;
}

const opt: Options = {
  symbols: ['BTC_USDT', 'ETH_USDT', 'DOGE_USDT', 'SOL_USDT'],
  intervals: ['5m', '15m', '1h', '4h', '1d'],
  bars: 8000,
  folds: 3,
  refresh: false,
  cache: join(ROOT, '.scratch/direction-stats-cache'),
};

const argv = process.argv.slice(2);
for (let i = 0; i < argv.length; i += 1) {
  const a = argv[i]!;
  const next = () => argv[++i] ?? '';
  if (a === '--symbols') opt.symbols = next().split(',').map((s) => s.trim()).filter(Boolean);
  else if (a === '--intervals') opt.intervals = next().split(',').map((s) => s.trim()).filter(Boolean);
  else if (a === '--bars') opt.bars = Math.max(500, Number(next()) || 8000);
  else if (a === '--folds') opt.folds = Math.max(2, Math.min(6, Number(next()) || 3));
  else if (a === '--refresh') opt.refresh = true;
  else if (a === '--cache') opt.cache = next();
  else throw new Error('不认识的参数：' + a);
}

mkdirSync(opt.cache, { recursive: true });

async function load(contract: string, interval: string): Promise<Bar[]> {
  const file = join(opt.cache, contract + '_' + interval + '.json');
  if (!opt.refresh && existsSync(file)) {
    return normalize(JSON.parse(readFileSync(file, 'utf8'))).slice(-opt.bars);
  }
  process.stdout.write('拉取 ' + contract + ' ' + interval + ' … ');
  const bars = await fetchGate(contract, interval, opt.bars);
  writeFileSync(file, JSON.stringify(bars));
  console.log(bars.length + ' 根');
  return bars;
}

const series: Series[] = [];
for (const interval of opt.intervals) {
  for (const symbol of opt.symbols) {
    try {
      const bars = await load(symbol, interval);
      if (bars.length >= WARMUP + HORIZONS[HORIZONS.length - 1]! + 10) {
        series.push({ contract: symbol, interval, bars });
      }
    } catch (err) {
      console.warn('跳过 ' + symbol + ' ' + interval + '：' + (err as Error).message);
    }
  }
}
if (series.length === 0) throw new Error('一根 K 线都没拿到');

const mergeCell = (target: Map<string, Cell>, key: string, src: Cell): void => {
  let acc = target.get(key);
  if (!acc) { acc = newCell(src.dir); target.set(key, acc); }
  acc.n += src.n;
  for (let k = 0; k < HORIZONS.length; k += 1) {
    acc.decided[k]! += src.decided[k]!;
    acc.wins[k]! += src.wins[k]!;
    acc.edges[k]! += src.edges[k]!;
  }
};

const mergeBase = (to: Base, from: Base): void => {
  for (let k = 0; k < HORIZONS.length; k += 1) {
    to.longWins[k]! += from.longWins[k]!;
    to.longDecided[k]! += from.longDecided[k]!;
    to.shortWins[k]! += from.shortWins[k]!;
    to.shortDecided[k]! += from.shortDecided[k]!;
  }
};

/** 一折重标：只用训练段的平滑分数 */
function refitCalibration(intervalSeries: Series[], trainEnds: number[]): Calibration {
  const values: number[] = [];
  intervalSeries.forEach((s, idx) => {
    const trainEnd = trainEnds[idx]!;
    const sm = smoothScore(scoreSeries(s.bars).score);
    for (let i = WARMUP; i < Math.min(trainEnd, sm.length); i += 1) {
      const v = sm[i]!;
      if (Number.isFinite(v)) values.push(v);
    }
  });
  return calibrate(values);
}

interface ModeResult {
  rows: Row[];
  testBars: number;
}

function evaluateInterval(intervalSeries: Series[], folds: number, refit: boolean): ModeResult {
  const testCells = new Map<string, Cell>();
  const testBase = newBase();
  let testBars = 0;

  for (let f = 0; f < folds; f += 1) {
    const perFold = new Map<string, Cell>();
    const perFoldBase = newBase();
    let foldTestBars = 0;

    // 每折的标定：refit 用本折训练段重算；fixed 用界面正在用的那份
    let cal: Calibration | null = null;
    if (refit) {
      const ends = intervalSeries.map((s) => windows(s.bars.length, folds)[f]?.trainEnd ?? WARMUP);
      cal = refitCalibration(intervalSeries, ends);
    }

    for (const s of intervalSeries) {
      const n = s.bars.length;
      const win = windows(n, folds)[f];
      if (!win) continue;
      const market: Market = prepareMarket(s, cal ?? calibrationOf(intervalSeries[0]!.interval));
      feedCells(perFold, perFoldBase, market, win.trainEnd, win.testEnd, win.testEnd);
      foldTestBars += win.testEnd - win.trainEnd;
    }
    if (foldTestBars === 0) continue;

    for (const [key, cell] of perFold) mergeCell(testCells, key, cell);
    mergeBase(testBase, perFoldBase);
    testBars += foldTestBars;
  }

  return { rows: rowsOf(testCells, testBase), testBars };
}

const order = ['up', 'down', 'up-1', 'up-2', 'up-3', 'down-1', 'down-2', 'down-3'];
const byInterval = new Map<string, Series[]>();
for (const s of series) {
  let arr = byInterval.get(s.interval);
  if (!arr) { arr = []; byInterval.set(s.interval, arr); }
  arr.push(s);
}

console.log(`\n按周期分层（每周期 ${opt.symbols.length} 币，${opt.folds} 折测试段合并；fixed = 用界面标定，refit = 每折用训练段重标）`);
console.log('周期\t口径\tkey\tn\twin%\tbase%\texcess\tz\tq\ttier');

let anyPositive = 0;
let totalCells = 0;
const allByMode: Record<'fixed' | 'refit', Row[]> = { fixed: [], refit: [] };

for (const interval of opt.intervals) {
  const list = byInterval.get(interval);
  if (!list) continue;
  for (const refit of [false, true]) {
    const mode = refit ? 'refit' : 'fixed';
    const { rows } = evaluateInterval(list, opt.folds, refit);
    const sorted = [...rows].sort((a, b) => order.indexOf(a.key) - order.indexOf(b.key));
    allByMode[mode].push(...sorted);
    for (const row of sorted) {
      if (row.key === 'up' || row.key === 'down') {
        totalCells += 1;
        if (row.excess > 0) anyPositive += 1;
      }
      console.log([
        interval, mode, row.key, String(row.cell.n),
        (row.win * 100).toFixed(1), (row.base * 100).toFixed(1),
        (row.excess * 100).toFixed(1) + 'pp', row.z.toFixed(2), row.q.toFixed(3), String(tierOf(row)),
      ].join('\t'));
    }
  }
}

/** 把每个周期的 q 再按「一共看了这么多个格子」校正一遍 */
function globalBh(rows: Row[]): void {
  const byP = [...rows].sort((a, b) => a.p - b.p);
  const m = byP.length;
  let running = 1;
  for (let i = byP.length - 1; i >= 0; i -= 1) {
    const r = byP[i]!;
    running = Math.min(running, (r.p * m) / (i + 1));
    r.q = running;
  }
}

console.log('\n全局多重校正（把 5 个周期 × 8 个格子当成一起测的 ' + (allByMode.refit.length) + ' 个假设）');
for (const mode of ['fixed', 'refit'] as const) {
  const rows = allByMode[mode];
  globalBh(rows);
  const hits = rows.filter((r) => tierOf(r) >= 1);
  const near = rows.filter((r) => tierOf(r) === 0 && r.excess > 0 && r.z > 2)
    .map((r) => `${r.key}@${(r.excess * 100).toFixed(1)}pp(z=${r.z.toFixed(2)},q=${r.q.toFixed(3)})`);
  console.log(mode + '：过全局门槛 ' + (hits.length
    ? hits.map((r) => `${r.key} ${(r.excess * 100).toFixed(1)}pp z=${r.z.toFixed(2)} q=${r.q.toFixed(3)} tier${tierOf(r)}`).join('；')
    : '无') + (near.length ? '；未过但 z>2：' + near.join('、') : ''));
}

console.log(`\n汇总：${totalCells} 个「状态 × 周期 × 口径」组合里，正增量 ${anyPositive} 个`);
console.log('口径：状态按本周期标定，持有 ' + HORIZONS.join('/') + ' 根（主口径 ' + PRIMARY + '），基准按方向分开算；');
console.log('      refit 口径每折只用训练段重标，fixed 口径用仓库里已生成的 DIRECTION_CALIBRATION。');
