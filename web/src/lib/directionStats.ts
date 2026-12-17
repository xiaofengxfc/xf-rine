/**
 * 行情方向的实测统计与状态标定。**这个文件是脚本生成的，别手改。**
 *
 * 生成命令：pnpm stats:direction（脚本在 web/scripts/direction-stats.ts）
 * 数据源：Gate 永续公开 K 线（api.gateio.ws）
 * 样本：BTC_USDT / ETH_USDT / DOGE_USDT / SOL_USDT，周期 5m / 15m / 1h / 4h / 1d，统计按全部周期合并
 * 区间：2019-11-18 00:00 ~ 2026-12-13 10:05 UTC，共 137740 根
 *
 * **这份表是折外结果。** 3 折滚动：每折只在训练段上判「哪些格子有增量」，
 * 在之后的测试段上验，下面列的是各折测试段合并后的表现。
 *
 * 口径：状态在第 i 根收盘确认，持有 1/3/5 根（主口径 3）；
 * 收益按方向对齐后除以当根 ATR/收盘价；平局不计入分母。base 是同一样本里
 * 「随便挑一根、按同一方向做」的正确率，excess = win − base 才是这个格子的增量。
 * q 是 Benjamini-Hochberg 校正后的假发现率，tier 0 = 样本不足或校正后没有增量。
 *
 * 状态边界（DIRECTION_CALIBRATION）也在这里：按 |score| 的历史分位切，
 * 目标分布是上涨 29% / 下跌 29% / 其余震荡。
 * 这是分布标定，不是挑出来的最优阈值。
 *
 * 分位数取的是 score 过 EMA(5) 平滑之后的值，状态判定还带迟滞（见 direction.ts）：
 * 不平滑、按根独立判定时每千根要翻 120 次左右，一段趋势中位只有 4~5 根，纯噪声。
 */

export interface DirectionCalibration {
  /** |score| 超过它才算趋势。按本周期历史分位标定 */
  trend: number;
  /** 强度 1 / 2 / 3 的分界，第一项等于 trend */
  bands: [number, number, number];
}

export interface DirectionCellStat {
  /** 这一格在折外测试段里出现的根数 */
  n: number;
  /** 方向正确率（主口径持有 3 根） */
  win: number;
  /** 同一样本、同方向的基准正确率 */
  base: number;
  /** win − base */
  excess: number;
  /** 单尾 z */
  z: number;
  /** BH 校正后的假发现率 */
  q: number;
  /** 以 ATR 为单位的平均方向收益（主口径，单笔夹在 ±10 以内） */
  edgeAtr: number;
  /** 各持有期的正确率，按 HORIZONS 顺序 */
  winByHorizon: number[];
  tier: 0 | 1 | 2 | 3;
}

/** 周期 → 状态边界。all 是所有周期合并的一份，也是缺失时的兜底 */
export const DIRECTION_CALIBRATION: Record<string, DirectionCalibration> = {
  "5m": { trend: 0.1514, bands: [0.1514, 0.2779, 0.4797] },
  "15m": { trend: 0.1408, bands: [0.1408, 0.2559, 0.4678] },
  "1h": { trend: 0.1533, bands: [0.1533, 0.284, 0.5001] },
  "4h": { trend: 0.1565, bands: [0.1565, 0.2899, 0.5051] },
  "1d": { trend: 0.2034, bands: [0.2034, 0.3532, 0.5488] },
  "all": { trend: 0.1532, bands: [0.1532, 0.2824, 0.4936] },
};

/** 口径 key（默认 all = 所有周期合并）→ 状态-强度 → 统计。键形如 "up-2" / "down-1"，另有只按状态的 "up" / "down" */
export const DIRECTION_STATS: Record<string, Record<string, DirectionCellStat>> = {
  "all": {
    "up": {"n":19556,"win":0.4775,"base":0.494,"excess":-0.0165,"z":-4.6,"q":1,"edgeAtr":0.007,"winByHorizon":[0.4793,0.4775,0.4779],"tier":0},
    "down": {"n":23382,"win":0.4862,"base":0.506,"excess":-0.0198,"z":-6.04,"q":1,"edgeAtr":0.043,"winByHorizon":[0.497,0.4862,0.4887],"tier":0},
    "up-1": {"n":7318,"win":0.4742,"base":0.494,"excess":-0.0198,"z":-3.38,"q":1,"edgeAtr":-0.041,"winByHorizon":[0.4779,0.4742,0.4747],"tier":0},
    "up-2": {"n":6030,"win":0.4719,"base":0.494,"excess":-0.0221,"z":-3.42,"q":1,"edgeAtr":0.015,"winByHorizon":[0.4773,0.4719,0.4755],"tier":0},
    "up-3": {"n":6208,"win":0.4868,"base":0.494,"excess":-0.0072,"z":-1.13,"q":1,"edgeAtr":0.056,"winByHorizon":[0.4829,0.4868,0.4838],"tier":0},
    "down-1": {"n":8817,"win":0.4902,"base":0.506,"excess":-0.0158,"z":-2.96,"q":1,"edgeAtr":0.034,"winByHorizon":[0.4997,0.4902,0.4949],"tier":0},
    "down-2": {"n":7279,"win":0.4928,"base":0.506,"excess":-0.0132,"z":-2.25,"q":1,"edgeAtr":0.074,"winByHorizon":[0.5015,0.4928,0.4953],"tier":0},
    "down-3": {"n":7286,"win":0.4749,"base":0.506,"excess":-0.0312,"z":-5.31,"q":1,"edgeAtr":0.024,"winByHorizon":[0.4893,0.4749,0.4745],"tier":0},
  },
};

/** 生成时用的样本和折法，界面和自检都从这里读口径 */
export const DIRECTION_SAMPLE = {
  "symbols": [
    "BTC_USDT",
    "ETH_USDT",
    "DOGE_USDT",
    "SOL_USDT"
  ],
  "intervals": [
    "5m",
    "15m",
    "1h",
    "4h",
    "1d"
  ],
  "bars": 137740,
  "from": "2019-11-18 00:00",
  "to": "2026-12-13 10:05",
  "horizons": [
    1,
    3,
    5
  ],
  "primaryHorizon": 3,
  "minSamples": 100,
  "minExcess": 0.02,
  "fdr": 0.1,
  "folds": 3,
  "source": "gate-futures",
  "trendShare": 0.29
};
