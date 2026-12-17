/**
 * 行情方向的实测统计与状态标定。**这个文件是脚本生成的，别手改。**
 *
 * 生成命令：pnpm stats:direction（脚本在 web/scripts/direction-stats.ts）
 * 数据源：Gate 永续公开 K 线（api.gateio.ws）
 * 样本：BTC_USDT / ETH_USDT / DOGE_USDT / SOL_USDT，周期 5m / 15m / 1h / 4h / 1d，每个周期各一张表，另有 all 合并表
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

/**
 * 口径 key（周期名，另有 all = 所有周期合并）→ 状态-强度 → 统计。
 * 键形如 "up-2" / "down-1"，另有只按状态的 "up" / "down"。
 * 周期表由本周期 K 线单独算出（q 也在本周期 8 格内做 BH）；界面按当前周期取表，
 * 缺失的周期才退回 all。
 */
export const DIRECTION_STATS: Record<string, Record<string, DirectionCellStat>> = {
  "5m": {
    "up": {"n":5297,"win":0.4825,"base":0.4884,"excess":-0.0058,"z":-0.84,"q":0.9144,"edgeAtr":0.017,"winByHorizon":[0.4778,0.4825,0.4872],"tier":0},
    "down": {"n":5095,"win":0.5172,"base":0.5116,"excess":0.0056,"z":0.8,"q":0.568,"edgeAtr":0.087,"winByHorizon":[0.5158,0.5172,0.5156],"tier":0},
    "up-1": {"n":1791,"win":0.5014,"base":0.4884,"excess":0.0131,"z":1.1,"q":0.5441,"edgeAtr":0.037,"winByHorizon":[0.4866,0.5014,0.5105],"tier":0},
    "up-2": {"n":1738,"win":0.4785,"base":0.4884,"excess":-0.0099,"z":-0.82,"q":0.9144,"edgeAtr":0.003,"winByHorizon":[0.488,0.4785,0.4712],"tier":0},
    "up-3": {"n":1768,"win":0.4675,"base":0.4884,"excess":-0.0208,"z":-1.74,"q":0.9595,"edgeAtr":0.011,"winByHorizon":[0.4589,0.4675,0.4795],"tier":0},
    "down-1": {"n":1905,"win":0.5127,"base":0.5116,"excess":0.0011,"z":0.09,"q":0.9144,"edgeAtr":0.048,"winByHorizon":[0.5254,0.5127,0.504],"tier":0},
    "down-2": {"n":1417,"win":0.5332,"base":0.5116,"excess":0.0215,"z":1.61,"q":0.4267,"edgeAtr":0.145,"winByHorizon":[0.5256,0.5332,0.539],"tier":0},
    "down-3": {"n":1773,"win":0.5094,"base":0.5116,"excess":-0.0022,"z":-0.19,"q":0.9144,"edgeAtr":0.084,"winByHorizon":[0.4977,0.5094,0.5097],"tier":0},
  },
  "15m": {
    "up": {"n":4293,"win":0.4684,"base":0.4829,"excess":-0.0145,"z":-1.89,"q":1,"edgeAtr":-0.055,"winByHorizon":[0.4759,0.4684,0.4651],"tier":0},
    "down": {"n":5796,"win":0.4878,"base":0.5171,"excess":-0.0292,"z":-4.44,"q":1,"edgeAtr":0.056,"winByHorizon":[0.502,0.4878,0.488],"tier":0},
    "up-1": {"n":1647,"win":0.4444,"base":0.4829,"excess":-0.0385,"z":-3.12,"q":1,"edgeAtr":-0.13,"winByHorizon":[0.4745,0.4444,0.43],"tier":0},
    "up-2": {"n":1313,"win":0.4911,"base":0.4829,"excess":0.0082,"z":0.59,"q":1,"edgeAtr":-0.014,"winByHorizon":[0.4751,0.4911,0.5],"tier":0},
    "up-3": {"n":1333,"win":0.4759,"base":0.4829,"excess":-0.007,"z":-0.51,"q":1,"edgeAtr":-0.003,"winByHorizon":[0.4784,0.4759,0.4744],"tier":0},
    "down-1": {"n":2184,"win":0.5037,"base":0.5171,"excess":-0.0134,"z":-1.25,"q":1,"edgeAtr":0.066,"winByHorizon":[0.5164,0.5037,0.5046],"tier":0},
    "down-2": {"n":1828,"win":0.4884,"base":0.5171,"excess":-0.0287,"z":-2.44,"q":1,"edgeAtr":0.09,"winByHorizon":[0.4959,0.4884,0.4841],"tier":0},
    "down-3": {"n":1784,"win":0.4679,"base":0.5171,"excess":-0.0491,"z":-4.15,"q":1,"edgeAtr":0.008,"winByHorizon":[0.4907,0.4679,0.4716],"tier":0},
  },
  "1h": {
    "up": {"n":4468,"win":0.4844,"base":0.5035,"excess":-0.0191,"z":-2.55,"q":1,"edgeAtr":0.022,"winByHorizon":[0.4809,0.4844,0.4939],"tier":0},
    "down": {"n":5186,"win":0.461,"base":0.4965,"excess":-0.0355,"z":-5.1,"q":1,"edgeAtr":-0.014,"winByHorizon":[0.4801,0.461,0.4614],"tier":0},
    "up-1": {"n":1784,"win":0.4899,"base":0.5035,"excess":-0.0136,"z":-1.15,"q":1,"edgeAtr":-0.078,"winByHorizon":[0.4751,0.4899,0.4933],"tier":0},
    "up-2": {"n":1403,"win":0.4725,"base":0.5035,"excess":-0.031,"z":-2.32,"q":1,"edgeAtr":0.104,"winByHorizon":[0.4756,0.4725,0.5021],"tier":0},
    "up-3": {"n":1281,"win":0.4898,"base":0.5035,"excess":-0.0137,"z":-0.98,"q":1,"edgeAtr":0.07,"winByHorizon":[0.4945,0.4898,0.4859],"tier":0},
    "down-1": {"n":1985,"win":0.4681,"base":0.4965,"excess":-0.0284,"z":-2.52,"q":1,"edgeAtr":0.009,"winByHorizon":[0.4714,0.4681,0.4866],"tier":0},
    "down-2": {"n":1634,"win":0.4598,"base":0.4965,"excess":-0.0367,"z":-2.96,"q":1,"edgeAtr":-0.026,"winByHorizon":[0.488,0.4598,0.4494],"tier":0},
    "down-3": {"n":1567,"win":0.4533,"base":0.4965,"excess":-0.0432,"z":-3.42,"q":1,"edgeAtr":-0.032,"winByHorizon":[0.483,0.4533,0.4421],"tier":0},
  },
  "4h": {
    "up": {"n":4116,"win":0.4612,"base":0.4981,"excess":-0.0369,"z":-4.74,"q":1,"edgeAtr":0.002,"winByHorizon":[0.4758,0.4612,0.4524],"tier":0},
    "down": {"n":5687,"win":0.4685,"base":0.5019,"excess":-0.0333,"z":-5.03,"q":1,"edgeAtr":0.026,"winByHorizon":[0.4851,0.4685,0.4724],"tier":0},
    "up-1": {"n":1601,"win":0.4462,"base":0.4981,"excess":-0.0519,"z":-4.15,"q":1,"edgeAtr":-0.044,"winByHorizon":[0.4738,0.4462,0.4469],"tier":0},
    "up-2": {"n":1151,"win":0.4338,"base":0.4981,"excess":-0.0643,"z":-4.36,"q":1,"edgeAtr":-0.047,"winByHorizon":[0.4573,0.4338,0.4287],"tier":0},
    "up-3": {"n":1364,"win":0.5018,"base":0.4981,"excess":0.0037,"z":0.27,"q":1,"edgeAtr":0.097,"winByHorizon":[0.4938,0.5018,0.4787],"tier":0},
    "down-1": {"n":2109,"win":0.4668,"base":0.5019,"excess":-0.0351,"z":-3.22,"q":1,"edgeAtr":0.005,"winByHorizon":[0.4872,0.4668,0.4713],"tier":0},
    "down-2": {"n":1831,"win":0.4746,"base":0.5019,"excess":-0.0273,"z":-2.33,"q":1,"edgeAtr":0.058,"winByHorizon":[0.4869,0.4746,0.4839],"tier":0},
    "down-3": {"n":1747,"win":0.4642,"base":0.5019,"excess":-0.0376,"z":-3.15,"q":1,"edgeAtr":0.017,"winByHorizon":[0.4808,0.4642,0.4616],"tier":0},
  },
  "1d": {
    "up": {"n":1381,"win":0.5119,"base":0.5035,"excess":0.0084,"z":0.63,"q":0.4256,"edgeAtr":0.128,"winByHorizon":[0.5007,0.5119,0.5054],"tier":0},
    "down": {"n":1619,"win":0.5263,"base":0.4965,"excess":0.0298,"z":2.4,"q":0.033,"edgeAtr":0.109,"winByHorizon":[0.517,0.5263,0.551],"tier":2},
    "up-1": {"n":494,"win":0.5081,"base":0.5035,"excess":0.0046,"z":0.2,"q":0.5596,"edgeAtr":0.123,"winByHorizon":[0.4807,0.5081,0.5182],"tier":0},
    "up-2": {"n":425,"win":0.4871,"base":0.5035,"excess":-0.0165,"z":-0.68,"q":0.7516,"edgeAtr":0.021,"winByHorizon":[0.5012,0.4871,0.4565],"tier":0},
    "up-3": {"n":462,"win":0.539,"base":0.5035,"excess":0.0354,"z":1.52,"q":0.1704,"edgeAtr":0.232,"winByHorizon":[0.5216,0.539,0.5368],"tier":0},
    "down-1": {"n":635,"win":0.5228,"base":0.4965,"excess":0.0264,"z":1.33,"q":0.1838,"edgeAtr":0.055,"winByHorizon":[0.4968,0.5228,0.5386],"tier":0},
    "down-2": {"n":569,"win":0.5606,"base":0.4965,"excess":0.0642,"z":3.06,"q":0.0088,"edgeAtr":0.193,"winByHorizon":[0.5466,0.5606,0.5923],"tier":3},
    "down-3": {"n":415,"win":0.4843,"base":0.4965,"excess":-0.0121,"z":-0.49,"q":0.7516,"edgeAtr":0.078,"winByHorizon":[0.5072,0.4843,0.5133],"tier":0},
  },
  "all": {
    "up": {"n":19555,"win":0.4775,"base":0.494,"excess":-0.0165,"z":-4.61,"q":1,"edgeAtr":0.007,"winByHorizon":[0.4793,0.4775,0.4778],"tier":0},
    "down": {"n":23383,"win":0.4862,"base":0.506,"excess":-0.0198,"z":-6.04,"q":1,"edgeAtr":0.043,"winByHorizon":[0.497,0.4862,0.4886],"tier":0},
    "up-1": {"n":7317,"win":0.4741,"base":0.494,"excess":-0.0199,"z":-3.39,"q":1,"edgeAtr":-0.041,"winByHorizon":[0.4779,0.4741,0.4747],"tier":0},
    "up-2": {"n":6030,"win":0.4719,"base":0.494,"excess":-0.0221,"z":-3.42,"q":1,"edgeAtr":0.015,"winByHorizon":[0.4773,0.4719,0.4755],"tier":0},
    "up-3": {"n":6208,"win":0.4868,"base":0.494,"excess":-0.0072,"z":-1.13,"q":1,"edgeAtr":0.056,"winByHorizon":[0.4829,0.4868,0.4838],"tier":0},
    "down-1": {"n":8818,"win":0.4901,"base":0.506,"excess":-0.0159,"z":-2.97,"q":1,"edgeAtr":0.034,"winByHorizon":[0.4997,0.4901,0.4949],"tier":0},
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
