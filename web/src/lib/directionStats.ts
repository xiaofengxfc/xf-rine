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
  "5m": { trend: 0.1662, bands: [0.1662, 0.2972, 0.5098] },
  "15m": { trend: 0.1516, bands: [0.1516, 0.2763, 0.4972] },
  "1h": { trend: 0.1671, bands: [0.1671, 0.3064, 0.5277] },
  "4h": { trend: 0.1719, bands: [0.1719, 0.3097, 0.5344] },
  "1d": { trend: 0.2182, bands: [0.2182, 0.3682, 0.5794] },
  "all": { trend: 0.1674, bands: [0.1674, 0.3023, 0.5225] },
};

/** 口径 key（默认 all = 所有周期合并）→ 状态-强度 → 统计。键形如 "up-2" / "down-1"，另有只按状态的 "up" / "down" */
export const DIRECTION_STATS: Record<string, Record<string, DirectionCellStat>> = {
  "all": {
    "up": {"n":18460,"win":0.4748,"base":0.494,"excess":-0.0191,"z":-5.19,"q":1,"edgeAtr":0.016,"winByHorizon":[0.4757,0.4748,0.4744],"tier":0},
    "down": {"n":21756,"win":0.4825,"base":0.506,"excess":-0.0235,"z":-6.92,"q":1,"edgeAtr":0.049,"winByHorizon":[0.4904,0.4825,0.4883],"tier":0},
    "up-1": {"n":6049,"win":0.4776,"base":0.494,"excess":-0.0164,"z":-2.55,"q":1,"edgeAtr":-0.017,"winByHorizon":[0.4787,0.4776,0.4655],"tier":0},
    "up-2": {"n":6205,"win":0.4681,"base":0.494,"excess":-0.0259,"z":-4.07,"q":1,"edgeAtr":-0.013,"winByHorizon":[0.4755,0.4681,0.4781],"tier":0},
    "up-3": {"n":6206,"win":0.479,"base":0.494,"excess":-0.015,"z":-2.36,"q":1,"edgeAtr":0.077,"winByHorizon":[0.4729,0.479,0.4795],"tier":0},
    "down-1": {"n":7226,"win":0.4914,"base":0.506,"excess":-0.0146,"z":-2.47,"q":1,"edgeAtr":0.056,"winByHorizon":[0.4984,0.4914,0.5019],"tier":0},
    "down-2": {"n":7296,"win":0.4864,"base":0.506,"excess":-0.0196,"z":-3.34,"q":1,"edgeAtr":0.052,"winByHorizon":[0.49,0.4864,0.4917],"tier":0},
    "down-3": {"n":7234,"win":0.4697,"base":0.506,"excess":-0.0363,"z":-6.17,"q":1,"edgeAtr":0.037,"winByHorizon":[0.4828,0.4697,0.4713],"tier":0},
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
