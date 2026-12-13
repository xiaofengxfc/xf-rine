/**
 * 留出币种验证：把开发时没用过的币拿来跑同一套口径。
 *
 * 为什么要有这个：统计表是在 BTC / ETH / DOGE / SOL 上算的，哪怕全是折外数字，
 * 「结论只在四个币上成立」这个可能始终存在。这里换成 8 个从没参与过的币，
 * **门槛直接用仓库里已生成的 DIRECTION_CALIBRATION，不重新调参、不重新选格子**，
 * 只回答一个问题：那组负增量是普遍现象，还是这四个币的特例。
 *
 * 与 stats 的区别：不分折（这里不选任何东西，只做测量），所以 q 只用于看强度，
 * 结论看的是「增量符号是否一致」。
 *
 * 用法：
 *   pnpm stats:direction-holdout                       # 默认 8 个留出币 × 5 个周期
 *   pnpm stats:direction-holdout --symbols XRP_USDT,BNB_USDT
 *   pnpm stats:direction-holdout --refresh             # 忽略缓存重新拉
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ATR_PERIOD, atrSeries, buildDirection } from '../src/lib/direction.ts';
import type { Bar } from '../src/lib/api.ts';
import {
  HORIZONS, PRIMARY, feedCells, newBase, rowsOf, tierOf, type Market,
} from './direction-eval.ts';
import { fetchGate, normalize } from './direction-data.ts';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');

interface Options {
  symbols: string[];
  intervals: string[];
  bars: number;
  refresh: boolean;
  cache: string;
}
const opt: Options = {
  // 开发时用的是 BTC / ETH / DOGE / SOL，这里一个都不重复
  symbols: ['AVAX_USDT', 'LINK_USDT', 'ADA_USDT', 'DOT_USDT', 'XRP_USDT', 'BNB_USDT', 'LTC_USDT', 'BCH_USDT'],
  intervals: ['5m', '15m', '1h', '4h', '1d'],
  bars: 6000,
  refresh: false,
  cache: join(ROOT, '.scratch/direction-holdout-cache'),
};

const argv = process.argv.slice(2);
for (let i = 0; i < argv.length; i += 1) {
  const a = argv[i]!;
  const next = () => argv[++i] ?? '';
  if (a === '--symbols') opt.symbols = next().split(',').map((s) => s.trim()).filter(Boolean);
  else if (a === '--intervals') opt.intervals = next().split(',').map((s) => s.trim()).filter(Boolean);
  else if (a === '--bars') opt.bars = Math.max(500, Number(next()) || 6000);
  else if (a === '--refresh') opt.refresh = true;
  else if (a === '--cache') opt.cache = next();
  else throw new Error('不认识的参数：' + a);
}

mkdirSync(opt.cache, { recursive: true });

interface Series { contract: string; interval: string; bars: Bar[] }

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
for (const iv of opt.intervals) {
  for (const sym of opt.symbols) {
    try {
      const bars = await load(sym, iv);
      if (bars.length > 300) series.push({ contract: sym, interval: iv, bars });
    } catch (err) {
      console.warn('跳过 ' + sym + ' ' + iv + '：' + (err as Error).message);
    }
  }
}
if (series.length === 0) throw new Error('一根 K 线都没拿到');

const cells = new Map();
const base = newBase();
let totalBars = 0;
let firstTime = Infinity;
let lastTime = 0;

for (const s of series) {
  const n = s.bars.length;
  const direction = buildDirection(s.bars, s.interval);
  const closes = new Float64Array(n);
  for (let i = 0; i < n; i += 1) closes[i] = s.bars[i]!.close;
  const market: Market = {
    s: { contract: s.contract, interval: s.interval, bars: s.bars },
    score: direction.score,
    state: direction.state,
    strength: direction.strength,
    atr: atrSeries(s.bars, ATR_PERIOD),
    closes,
  };
  // ATR 由 feedCells 内部算，这里只补它要用的收盘价
  feedCells(cells, base, market, 0, n, n);
  totalBars += n;
  firstTime = Math.min(firstTime, s.bars[0]!.time);
  lastTime = Math.max(lastTime, s.bars[n - 1]!.time);
}

const rows = rowsOf(cells, base);
const order = ['up', 'down', 'up-1', 'up-2', 'up-3', 'down-1', 'down-2', 'down-3'];
const sorted = [...rows].sort((a, b) => order.indexOf(a.key) - order.indexOf(b.key));

const iso = (t: number) => new Date(t * 1000).toISOString().slice(0, 16).replace('T', ' ');
console.log('\n留出币种：' + opt.symbols.join(' / '));
console.log('周期：' + opt.intervals.join(' / ') + '，' + series.length + ' 条序列，' + totalBars + ' 根，' + iso(firstTime) + ' ~ ' + iso(lastTime) + ' UTC');
console.log('\nkey\tn\twin%\tbase%\texcess\tz\tq\ttier');
for (const row of sorted) {
  console.log([
    row.key, String(row.cell.n),
    (row.win * 100).toFixed(1), (row.base * 100).toFixed(1),
    (row.excess * 100).toFixed(1) + 'pp', row.z.toFixed(2), row.q.toFixed(3), String(tierOf(row)),
  ].join('\t'));
}

const trendRows = sorted.filter((r) => r.cell.n >= 100);
const negatives = trendRows.filter((r) => r.excess < 0).length;
const positives = trendRows.filter((r) => r.excess > 0).length;
console.log('\n增量符号：负 ' + negatives + ' 格 / 正 ' + positives + ' 格');
const suspicious = trendRows.filter((r) => r.excess > 0.02 && r.z > 2);
if (suspicious.length > 0) {
  console.log('注意：留出样本上出现正增量且 z>2 的格子 —— ' + suspicious.map((r) => r.key + ' ' + (r.excess * 100).toFixed(1) + 'pp').join('、'));
  console.log('      这和开发样本上的负结果不一致，值得单独核查（别急着当信号，先看是不是某个币独占）。');
} else {
  console.log('结论：留出样本上没有一个格子跑出正增量 —— 开发样本上的负结果不是那四个币的特例。');
}
console.log('\n口径：状态用仓库里已生成的标定（不重新调参），收益 ' + HORIZONS.join('/') + ' 根（主口径 ' + PRIMARY + '），基准按方向分开算。');
