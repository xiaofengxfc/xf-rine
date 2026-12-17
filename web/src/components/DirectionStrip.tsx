import {
  factorChips,
  reasonOf,
  stateLabel,
  type DirectionReading,
} from '../lib/direction.ts';
import { DIRECTION_SAMPLE, type DirectionCellStat } from '../lib/directionStats.ts';

interface Props {
  /** 当前这一根（最新）的读数 */
  reading: DirectionReading | null;
  /** 周期。分档边界是按周期标定的，标题里要写明白 */
  interval?: string;
  /** 这一格（状态 + 强度）的实测统计 */
  stat: DirectionCellStat | null;
}

const DOTS = [1, 2, 3] as const;

const signed = (v: number, digits = 1): string => (v >= 0 ? '+' : '') + v.toFixed(digits);

/**
 * 行情方向条。
 *
 * 三件事排在一行里，顺序就是「结论 → 依据 → 实测」：
 *   1. 状态：上涨趋势 / 下跌趋势 / 震荡，带 1~3 档强度；
 *   2. 依据：五个分量各自的值，每个都能在图上复核，不给黑箱结论；
 *   3. 实测：这一格在历史上出现后，接下来 3 根真往那边走的比例，对比「同方向随便挑一根」。
 *
 * 第 3 段是这个组件的重点。GitHub 上「指方向」的项目没有一个能拿出可复现的样本外胜率，
 * 这个仓库自己也在 7 万根 K 线上证伪过 25 个经典形态 —— 所以这里必须把实测摆在同一个
 * 视野里：数字不高于基准时，界面上直接写「未过 BH 校正」，不让人把状态当成买卖信号。
 */
export default function DirectionStrip({ reading, interval, stat }: Props) {
  if (!reading) return null;
  const chips = factorChips(reading);
  const sample = DIRECTION_SAMPLE;
  const measured = sample.source !== 'placeholder' && sample.bars > 0;

  const statLine = (() => {
    if (!measured) return '暂无实测样本 · 跑 pnpm stats:direction 生成';
    // 震荡没有方向可测：统计表里只有「看涨 / 看跌」的格子，这里不编一个数字出来
    if (reading.state === 'range') return '震荡不分方向 · 不参与方向统计';
    if (!stat) return '这一档暂无实测样本';
    /*
     * 原来这里写「未过 BH 校正」，被读成「没测」—— 其实测了，只是这点差距被
     * 多重检验校正压掉了。所以按结论说话：比基准低 / 差异不显著 / 高于基准。
     * 校正方法留在 title 里，给想知道口径的人。
     */
    const verdict = stat.excess < 0 ? '比基准低' : stat.tier > 0 ? '高于基准' : '差异不显著';
    return '实测 ' + sample.primaryHorizon + ' 根走对 ' + Math.round(stat.win * 100) + '%'
      + ' · 同向基准 ' + Math.round(stat.base * 100) + '%'
      + ' · ' + signed(stat.excess * 100) + 'pp · n=' + stat.n + ' · ' + verdict;
  })();

  return (
    <div className="dir-strip">
      <span className="dir-label">方向{interval ? ' · ' + interval : ''}</span>
      <span className={'dir-state ' + reading.state} title={reasonOf(reading)}>
        {stateLabel(reading.state)}
        {reading.state !== 'range' && (
          <span className="dir-dots" aria-hidden="true">
            {DOTS.map((n) => <i key={n} className={n <= reading.strength ? 'on' : ''} />)}
          </span>
        )}
      </span>
      {/*
        持续多少根：加了迟滞后一段状态的中位长度是十几根，这个数字才读得懂 ——
        刚翻过来的第 1 根和已经走了 40 根，可信度显然不一样。
      */}
      <span className="dir-chip tone-flat" title="这个状态已经连续多少根（含当前这根）">
        <span className="dir-k">持续</span>
        <span className="dir-v">{reading.run} 根</span>
      </span>
      {/*
        实测紧跟在状态后面：这一行放不下时是横向滚动的，
        滚出去的应该是右边那几个依据数值，而不是「这一档准不准」这句。
      */}
      <span
        className={'dir-stat' + (stat && stat.tier > 0 ? ' edge' : '')}
        title={measured
          ? '当前周期' + (interval ? ' ' + interval + ' ' : '') + '自己的折外结果（不是所有周期合并）。\n'
            + '样本 ' + sample.symbols.join('/') + '，' + sample.from + ' ~ ' + sample.to + ' UTC，'
            + sample.folds + ' 折折外结果。\n'
            + 'n 是这一档在折外测试段里出现的根数（选参数时没见过的那部分数据）。\n'
            + '比的是「这一档出现之后」和「随便挑一根、按同方向做」，差值为负就是还没随机准。\n'
            + '本周期八个格子是一起比的，用 Benjamini-Hochberg 控制误报率 —— 所以「差异不显著」'
            + '不等于没测，而是这点差距可能只是运气。'
          : '还没跑统计脚本'}
      >
        {statLine}
      </span>
      {chips.map((c) => (
        <span
          key={c.key}
          className={'dir-chip ' + (c.tone === 1 ? 'tone-up' : c.tone === -1 ? 'tone-down' : 'tone-flat')}
          title={c.title}
        >
          <span className="dir-k">{c.label}</span>
          <span className="dir-v">{c.value}</span>
        </span>
      ))}
    </div>
  );
}
