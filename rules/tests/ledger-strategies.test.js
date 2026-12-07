import test from "node:test";
import assert from "node:assert/strict";

import { calculatePensionPlan } from "../engine/calculator.js";
import { buildLedgers, splitSegmentPreservingSalaryPath } from "../engine/ledger.js";
import { LEDGER_STRATEGIES, legacySegmentToLedger, runLedgerStrategy } from "../engine/ledger-strategies.js";
import { runStrategy } from "../engine/strategies.js";
import { approxEqual, loadPolicyConfig, policyConfig, runPlan } from "./helpers/fixtures.js";

const divisorMap = policyConfig.divisorByRetireAge;

const cnSegment = {
  id: "cn",
  profileKey: "CN_SH_2026",
  startYear: 2020,
  endYear: 2039,
  monthlySalary: 10000,
  wageGrowthRate: 4
};

const usSegment = {
  id: "us",
  profileKey: "US_SSA_2026",
  startYear: 2000,
  endYear: 2019,
  monthlySalary: 4000,
  wageGrowthRate: 0
};

const defaultSegments = [
  { id: "cn", profileKey: "CN_SH_2026", startYear: 2020, endYear: 2026, monthlySalary: 18000, wageGrowthRate: 4 },
  { id: "sg", profileKey: "SG_CPF_2026_FRS", startYear: 2026, endYear: 2030, monthlySalary: 7500, wageGrowthRate: 3.5 },
  { id: "de", profileKey: "DE_DRV_2026", startYear: 2031, endYear: 2036, monthlySalary: 4600, wageGrowthRate: 2.5 }
];

test("CN 账本单段：20 年结果与 legacy 逐段策略一致", () => {
  const ledger = legacySegmentToLedger(cnSegment, policyConfig);
  const legacy = runStrategy("TWO_PILLAR_CN", cnSegment, policyConfig.profiles.CN_SH_2026, {
    retireAge: 63,
    divisorMap
  });
  const result = runLedgerStrategy("TWO_PILLAR_CN", ledger, {
    retireAge: 63,
    divisorMap,
    profiles: policyConfig.profiles
  });

  approxEqual(result.monthly, legacy.monthly, 1e-6, "CN 单段账本应复现 legacy 金额");
  assert.equal(result.qualification.minYears, 15);
});

test("CN 账本切分不变性：20 年 vs 2×10 年金额一致，legacy 仍有差异", () => {
  const [part1, part2] = splitSegmentPreservingSalaryPath(cnSegment, 2030);
  const splitLedger = buildLedgers([part1, part2], policyConfig).ledgers[0];
  const oneLedger = buildLedgers([cnSegment], policyConfig).ledgers[0];

  const one = runLedgerStrategy("TWO_PILLAR_CN", oneLedger, {
    retireAge: 63,
    divisorMap,
    profiles: policyConfig.profiles
  });
  const split = runLedgerStrategy("TWO_PILLAR_CN", splitLedger, {
    retireAge: 63,
    divisorMap,
    profiles: policyConfig.profiles
  });

  approxEqual(split.monthly, one.monthly, 0.01, "同城切分前后金额应一致");

  const legacyOne = runStrategy("TWO_PILLAR_CN", cnSegment, policyConfig.profiles.CN_SH_2026, { retireAge: 63, divisorMap });
  const legacySplit =
    runStrategy("TWO_PILLAR_CN", part1, policyConfig.profiles.CN_SH_2026, { retireAge: 63, divisorMap }).monthly +
    runStrategy("TWO_PILLAR_CN", part2, policyConfig.profiles.CN_SH_2026, { retireAge: 63, divisorMap }).monthly;
  assert.ok(Math.abs(legacySplit - legacyOne.monthly) > 1, "legacy 拆段应仍有可见差异，用来证明测试有效");
});

test("US 账本单段与切分：20 年与 2×10 年一致，且等于 67 岁旧口径", () => {
  const [part1, part2] = splitSegmentPreservingSalaryPath(usSegment, 2010);
  const oneLedger = buildLedgers([usSegment], policyConfig).ledgers[0];
  const splitLedger = buildLedgers([part1, part2], policyConfig).ledgers[0];

  const one = runLedgerStrategy("US_SSA_2026", oneLedger, {
    retireAge: 67,
    profiles: policyConfig.profiles
  });
  const split = runLedgerStrategy("US_SSA_2026", splitLedger, {
    retireAge: 67,
    profiles: policyConfig.profiles
  });
  const legacy = runStrategy("US_SSA_2026", usSegment, policyConfig.profiles.US_SSA_2026, { retireAge: 67 });

  approxEqual(one.monthly, 1477.31, 0.01, "20 年 × 4000 的 PIA 应为 1477.31");
  approxEqual(split.monthly, one.monthly, 1e-6, "US 切分前后金额应一致");
  approxEqual(one.monthly, legacy.monthly, 1e-6, "US 单段账本应复现 legacy 金额");
});

test("US 超过 35 年取 top-35：剔除低收入年份后 AIME 高于全期平均", () => {
  const segments = [
    { id: "low", profileKey: "US_SSA_2026", startYear: 2000, endYear: 2004, monthlySalary: 1000, wageGrowthRate: 0 },
    { id: "high", profileKey: "US_SSA_2026", startYear: 2005, endYear: 2039, monthlySalary: 5000, wageGrowthRate: 0 }
  ];
  const ledger = buildLedgers(segments, policyConfig).ledgers[0];
  const result = runLedgerStrategy("US_SSA_2026", ledger, {
    retireAge: 67,
    profiles: policyConfig.profiles
  });

  assert.equal(result.diagnostics[0].topYearsUsed, 35);
  approxEqual(result.diagnostics[0].aime, 5000, 1e-6, "top-35 应只保留 5000 月薪的年份");

  // 全期 40 年平均是 4500，PIA 会明显更低；用来证明 top-35 真的生效
  const allYearsAime = (5 * 1000 + 35 * 5000) / 40;
  assert.ok(result.diagnostics[0].aime > allYearsAime + 1);
});

test("ledger 模式默认方案 A：总额与 legacy 一致（11944.27），CN/SG/DE 全部走账本", () => {
  const legacy = runPlan(defaultSegments, { currentAge: 35, retireAge: 63 });
  const ledger = runPlan(defaultSegments, { currentAge: 35, retireAge: 63, engineMode: "ledger" });

  approxEqual(ledger.totalDisplayMonthly, 11944.27, 0.01, "默认方案 A 的 ledger 总额应保持锚点");
  approxEqual(ledger.totalDisplayMonthly, legacy.totalDisplayMonthly, 1e-9, "两种模式总额应一致");
  assert.equal(ledger.totalYears, 17);
  assert.equal(ledger.totalYearsSum, 18);
  assert.equal(ledger.items.length, 3);
  assert.equal(ledger.ledgerQualifications.length, 3);
  assert.equal(ledger.ledgerQualifications.filter((entry) => entry.supported).length, 3);
  assert.equal(ledger.ledgerQualifications.find((entry) => entry.country === "CN").qualified, false);
});

test("ledger 模式 CN 跨城：上海 6 年 + 北京 6 年各自 6 年、各自不达 15 年", () => {
  const segments = [
    { id: "sh", profileKey: "CN_SH_2026", startYear: 2010, endYear: 2015, monthlySalary: 10000, wageGrowthRate: 0 },
    { id: "bj", profileKey: "CN_BJ_2026", startYear: 2016, endYear: 2021, monthlySalary: 10000, wageGrowthRate: 0 }
  ];
  const result = runPlan(segments, { currentAge: 35, retireAge: 63, engineMode: "ledger" });

  assert.equal(result.totalYears, 12);
  assert.equal(result.ledgerQualifications.length, 2);
  for (const entry of result.ledgerQualifications) {
    assert.equal(entry.years, 6);
    assert.equal(entry.minYears, 15);
    assert.equal(entry.qualified, false);
  }
  assert.equal(result.totalization.yearsByCountry.CN, 12);
  const cnEvaluations = result.totalization.evaluations.filter((entry) => entry.country === "CN");
  assert.equal(cnEvaluations.length, 2);
  for (const evaluation of cnEvaluations) {
    assert.equal(evaluation.ownYears, 6);
    assert.equal(evaluation.standaloneMinYears, 15);
    assert.equal(evaluation.qualified, false);
  }
  assert.ok(result.warnings.some((warning) => warning.includes("全国合计 12 年不代表任一城市")));
});

test("账本策略缺 profile 时使用安全默认值", () => {
  const cnLedger = buildLedgers([cnSegment], policyConfig).ledgers[0];
  const cn = runLedgerStrategy("TWO_PILLAR_CN", cnLedger, { retireAge: 63, divisorMap });
  assert.equal(cn.monthly, 0);
  assert.equal(cn.qualification.minYears, 15);

  const usLedger = buildLedgers([usSegment], policyConfig).ledgers[0];
  const us = runLedgerStrategy("US_SSA_2026", usLedger, {});
  assert.ok(us.monthly > 0);
  assert.equal(us.diagnostics[0].ageFactor, 1);
  assert.equal(us.diagnostics[0].annualCap, 184500);
});

test("UK 账本：12 年与 2×6 年一致，40 年封顶 1045.63", () => {
  const segment = {
    id: "uk",
    profileKey: "UK_STATE_PENSION_2026",
    startYear: 2020,
    endYear: 2031,
    monthlySalary: 3000,
    wageGrowthRate: 0
  };
  const one = buildLedgers([segment], policyConfig).ledgers[0];
  const [part1, part2] = splitSegmentPreservingSalaryPath(segment, 2026);
  const split = buildLedgers([part1, part2], policyConfig).ledgers[0];
  const profile = policyConfig.profiles.UK_STATE_PENSION_2026;

  const oneResult = runLedgerStrategy("UK_STATE_PENSION_2026", one, { retireAge: 67, profiles: policyConfig.profiles });
  const splitResult = runLedgerStrategy("UK_STATE_PENSION_2026", split, { retireAge: 67, profiles: policyConfig.profiles });
  const legacy = runStrategy("UK_STATE_PENSION_2026", segment, profile, { retireAge: 67 });

  approxEqual(oneResult.monthly, legacy.monthly, 1e-9, "UK 单段账本应复现 legacy");
  approxEqual(splitResult.monthly, oneResult.monthly, 1e-9, "UK 12 年与 2×6 年应一致");
  approxEqual(oneResult.monthly, 358.5, 0.01, "12 年应约为满额的 12/35");

  const longSegment = { ...segment, startYear: 2000, endYear: 2039 };
  const longLedger = buildLedgers([longSegment], policyConfig).ledgers[0];
  const long = runLedgerStrategy("UK_STATE_PENSION_2026", longLedger, { profiles: policyConfig.profiles });
  approxEqual(long.monthly, 1045.63, 0.01, "40 年应封顶在满额");
});

test("SG 账本：20 年与 2×10 年一致，FRS 封顶 1780、BRS 减半", () => {
  const base = {
    id: "sg",
    profileKey: "SG_CPF_2026_FRS",
    startYear: 2020,
    endYear: 2039,
    monthlySalary: 7500,
    wageGrowthRate: 0
  };
  const one = buildLedgers([base], policyConfig).ledgers[0];
  const [part1, part2] = splitSegmentPreservingSalaryPath(base, 2030);
  const split = buildLedgers([part1, part2], policyConfig).ledgers[0];

  const oneResult = runLedgerStrategy("SG_CPF_2026", one, { retireAge: 65, profiles: policyConfig.profiles });
  const splitResult = runLedgerStrategy("SG_CPF_2026", split, { retireAge: 65, profiles: policyConfig.profiles });
  approxEqual(oneResult.monthly, 1780, 1e-9, "FRS 档位 20 年应封顶在 1780");
  approxEqual(splitResult.monthly, oneResult.monthly, 1e-9, "SG 20 年与 2×10 年应一致");

  const brsLedger = buildLedgers([{ ...base, profileKey: "SG_CPF_2026_BRS" }], policyConfig).ledgers[0];
  const brs = runLedgerStrategy("SG_CPF_2026", brsLedger, { retireAge: 65, profiles: policyConfig.profiles });
  approxEqual(brs.monthly, 890, 1e-9, "BRS 档位应封顶在 890");
});

test("DE 账本：6 年与 2×3 年一致，积分可加", () => {
  const segment = {
    id: "de",
    profileKey: "DE_DRV_2026",
    startYear: 2020,
    endYear: 2025,
    monthlySalary: 4600,
    wageGrowthRate: 2.5
  };
  const one = buildLedgers([segment], policyConfig).ledgers[0];
  const [part1, part2] = splitSegmentPreservingSalaryPath(segment, 2023);
  const split = buildLedgers([part1, part2], policyConfig).ledgers[0];

  const oneResult = runLedgerStrategy("DE_POINTS_2026", one, { profiles: policyConfig.profiles });
  const splitResult = runLedgerStrategy("DE_POINTS_2026", split, { profiles: policyConfig.profiles });
  const legacy = runStrategy("DE_POINTS_2026", segment, policyConfig.profiles.DE_DRV_2026, {});

  approxEqual(oneResult.monthly, legacy.monthly, 1e-9, "DE 单段账本应复现 legacy");
  approxEqual(splitResult.monthly, oneResult.monthly, 0.01, "DE 6 年与 2×3 年应一致");
});

test("JP 账本：10 年与 2×5 年一致，floor 生效", () => {
  const segment = {
    id: "jp",
    profileKey: "JP_KOSEI_2026",
    startYear: 2020,
    endYear: 2029,
    monthlySalary: 300000,
    wageGrowthRate: 3
  };
  const one = buildLedgers([segment], policyConfig).ledgers[0];
  const [part1, part2] = splitSegmentPreservingSalaryPath(segment, 2025);
  const split = buildLedgers([part1, part2], policyConfig).ledgers[0];

  const oneResult = runLedgerStrategy("JP_KOSEI_2026", one, { profiles: policyConfig.profiles });
  const splitResult = runLedgerStrategy("JP_KOSEI_2026", split, { profiles: policyConfig.profiles });
  const legacy = runStrategy("JP_KOSEI_2026", segment, policyConfig.profiles.JP_KOSEI_2026, {});

  approxEqual(oneResult.monthly, legacy.monthly, 1e-9, "JP 单段账本应复现 legacy");
  approxEqual(splitResult.monthly, oneResult.monthly, 0.01, "JP 10 年与 2×5 年应一致");

  const custom = loadPolicyConfig();
  custom.profiles.JP_KOSEI_2026.params.standardRemunerationFloorMonthly = 88000;
  const lowSalary = { ...segment, startYear: 2026, endYear: 2026, monthlySalary: 50000, wageGrowthRate: 0 };
  const lowLedger = buildLedgers([lowSalary], custom).ledgers[0];
  const low = runLedgerStrategy("JP_KOSEI_2026", lowLedger, { profiles: custom.profiles });
  approxEqual(low.monthly, (88000 * 5.481) / 1000, 1e-9, "低于 floor 的报酬应按 floor 计");
});

test("UK/SG/DE/JP 空账本：返回 0 且不抛错", () => {
  const uk = runLedgerStrategy("UK_STATE_PENSION_2026", { years: [] }, { profiles: policyConfig.profiles });
  assert.equal(uk.monthly, 0);
  assert.equal(uk.qualification.qualified, false);

  for (const strategyId of ["SG_CPF_2026", "DE_POINTS_2026", "JP_KOSEI_2026"]) {
    assert.deepEqual(runLedgerStrategy(strategyId, { years: [] }, { profiles: policyConfig.profiles }), {
      years: 0,
      monthly: 0,
      diagnostics: [],
      qualification: null
    });
  }
});

test("UK 不足 10 年：月额为 0", () => {
  const segment = {
    id: "uk-short",
    profileKey: "UK_STATE_PENSION_2026",
    startYear: 2020,
    endYear: 2025,
    monthlySalary: 3000,
    wageGrowthRate: 0
  };
  const ledger = buildLedgers([segment], policyConfig).ledgers[0];
  const result = runLedgerStrategy("UK_STATE_PENSION_2026", ledger, { profiles: policyConfig.profiles });

  assert.equal(result.years, 6);
  assert.equal(result.monthly, 0);
  assert.equal(result.qualification.qualified, false);
});

test("SG 混档取主档并标记冲突；70 岁领取有延迟系数", () => {
  const segments = [
    { id: "frs", profileKey: "SG_CPF_2026_FRS", startYear: 2020, endYear: 2021, monthlySalary: 7500, wageGrowthRate: 0 },
    { id: "brs", profileKey: "SG_CPF_2026_BRS", startYear: 2022, endYear: 2022, monthlySalary: 7500, wageGrowthRate: 0 }
  ];
  const mixed = buildLedgers(segments, policyConfig).ledgers[0];
  const mixedResult = runLedgerStrategy("SG_CPF_2026", mixed, { retireAge: 65, profiles: policyConfig.profiles });

  assert.equal(mixed.primaryProfileKey, "SG_CPF_2026_FRS");
  assert.equal(mixedResult.diagnostics[0].tierConflict, true);

  const long = buildLedgers([{
    id: "sg-long",
    profileKey: "SG_CPF_2026_FRS",
    startYear: 2020,
    endYear: 2039,
    monthlySalary: 7500,
    wageGrowthRate: 0
  }], policyConfig).ledgers[0];
  const at70 = runLedgerStrategy("SG_CPF_2026", long, { retireAge: 70, profiles: policyConfig.profiles });
  approxEqual(at70.monthly, 1780 * 1.3, 1e-9, "70 岁领取应按 6%/年延迟加成");
});

test("DE 年度缴费上限与 JP 标准报酬上限生效", () => {
  const custom = loadPolicyConfig();
  custom.profiles.DE_DRV_2026.params.contributionCeilingAnnual = 30000;
  const deLedger = buildLedgers([{
    id: "de-cap",
    profileKey: "DE_DRV_2026",
    startYear: 2026,
    endYear: 2026,
    monthlySalary: 4000,
    wageGrowthRate: 0
  }], custom).ledgers[0];
  const de = runLedgerStrategy("DE_POINTS_2026", deLedger, { profiles: custom.profiles });
  approxEqual(de.diagnostics[0].totalPoints, 30000 / 51948, 1e-4, "超过缴费上限的年度收入应截断");

  const jpLedger = buildLedgers([{
    id: "jp-cap",
    profileKey: "JP_KOSEI_2026",
    startYear: 2026,
    endYear: 2026,
    monthlySalary: 1000000,
    wageGrowthRate: 0
  }], policyConfig).ledgers[0];
  const jp = runLedgerStrategy("JP_KOSEI_2026", jpLedger, { profiles: policyConfig.profiles });
  approxEqual(jp.monthly, (650000 * 5.481) / 1000, 1e-9, "超过标准报酬上限应按 650,000 计");
});

test("ledger 模式政策切分开关不改变金额", () => {
  const off = runPlan([{ ...cnSegment }], { engineMode: "ledger", autoSplitByPolicy: false });
  const on = runPlan([{ ...cnSegment }], { engineMode: "ledger", autoSplitByPolicy: true });

  approxEqual(on.totalDisplayMonthly, off.totalDisplayMonthly, 1e-9, "账本模式下切分不应影响合计月领");
  assert.equal(on.totalYears, off.totalYears);
  assert.equal(on.items.length, off.items.length, "同一城市仍应只生成一份账本行");
});

test("ledger 模式未注册账本策略：明确报错", () => {
  const custom = loadPolicyConfig();
  custom.profiles.XX_FAKE_2026 = {
    label: "Fake",
    country: "XX",
    region: "XX",
    regionGroup: "XX",
    currency: "CNY",
    effectiveFromYear: 2026,
    effectiveToYear: 2026,
    strategyId: "FAKE_STRATEGY",
    params: {}
  };

  assert.throws(
    () => calculatePensionPlan({
      segments: [{ profileKey: "XX_FAKE_2026", startYear: 2026, endYear: 2026, monthlySalary: 1000, wageGrowthRate: 0 }],
      policyConfig: custom,
      ratesToCNY: {},
      currentAge: 35,
      retireAge: 63,
      inflationRatePercent: 2,
      displayCurrency: "CNY",
      engineMode: "ledger"
    }),
    /暂不支持策略 FAKE_STRATEGY/
  );
});

test("ledger 模式非法 engineMode 直接报错", () => {
  assert.throws(
    () => calculatePensionPlan({
      segments: defaultSegments,
      policyConfig,
      ratesToCNY: {},
      currentAge: 35,
      retireAge: 63,
      inflationRatePercent: 2,
      displayCurrency: "CNY",
      engineMode: "EVIL"
    }),
    /未知的 engineMode/
  );
});

test("空账本与未注册策略：返回 0 或明确报错", () => {
  assert.deepEqual(runLedgerStrategy("TWO_PILLAR_CN", { years: [] }), {
    years: 0,
    monthly: 0,
    diagnostics: [],
    qualification: null
  });
  assert.deepEqual(runLedgerStrategy("US_SSA_2026", { years: [] }), {
    years: 0,
    monthly: 0,
    diagnostics: [],
    qualification: null
  });
  assert.throws(() => runLedgerStrategy("NOT_A_STRATEGY", { years: [] }), /未注册的账本计算策略/);
  assert.equal(legacySegmentToLedger({ profileKey: "XX_FAKE", startYear: 2026, endYear: 2026, monthlySalary: 1000 }, policyConfig), null);
});

test("CN 缺口年：同城两段之间只计息，账本记录 gapYears", () => {
  const segments = [
    { id: "a", profileKey: "CN_SH_2026", startYear: 2020, endYear: 2022, monthlySalary: 10000, wageGrowthRate: 4 },
    { id: "b", profileKey: "CN_SH_2026", startYear: 2026, endYear: 2028, monthlySalary: 11248.64, wageGrowthRate: 4 }
  ];
  const ledger = buildLedgers(segments, policyConfig).ledgers[0];
  const result = runLedgerStrategy("TWO_PILLAR_CN", ledger, {
    retireAge: 63,
    divisorMap,
    profiles: policyConfig.profiles
  });

  assert.equal(result.diagnostics[0].gapYears, 3);
  assert.ok(result.diagnostics[0].accountBalance > 0);
});

test("US 提前/延迟退休：年龄系数分别小于和大于 1", () => {
  const ledger = buildLedgers([usSegment], policyConfig).ledgers[0];
  const at62 = runLedgerStrategy("US_SSA_2026", ledger, { retireAge: 62, profiles: policyConfig.profiles });
  const at67 = runLedgerStrategy("US_SSA_2026", ledger, { retireAge: 67, profiles: policyConfig.profiles });
  const at70 = runLedgerStrategy("US_SSA_2026", ledger, { retireAge: 70, profiles: policyConfig.profiles });

  assert.ok(at62.monthly < at67.monthly);
  assert.ok(at70.monthly > at67.monthly);
  assert.ok(at62.diagnostics[0].ageFactor < 1);
  assert.ok(at70.diagnostics[0].ageFactor > 1);
});

test("ledger 模式：缺汇率时账本金额排除但年限保留", () => {
  const result = runPlan([usSegment], {
    currentAge: 35,
    retireAge: 63,
    engineMode: "ledger",
    displayCurrency: "CNY",
    ratesToCNY: { CNY: 1 }
  });

  assert.equal(result.items[0].displayMonthly, null);
  assert.equal(result.items[0].years, 20);
  assert.equal(result.totalDisplayMonthly, 0);
  assert.ok(result.warnings.some((warning) => warning.includes("缺少 USD 币种汇率")));
});

test("ledger 模式：同城同年重叠产生 12 个月上限告警", () => {
  const segments = [
    { id: "a", profileKey: "CN_SH_2026", startYear: 2024, endYear: 2026, monthlySalary: 10000, wageGrowthRate: 0 },
    { id: "b", profileKey: "CN_SH_2026", startYear: 2024, endYear: 2025, monthlySalary: 10000, wageGrowthRate: 0 }
  ];
  const result = runPlan(segments, { currentAge: 35, retireAge: 63, engineMode: "ledger" });

  assert.ok(result.warnings.some((warning) => warning.includes("超过 12，已按 12 计")));
});

test("六制度缺 profiles：使用安全默认值且不抛错", () => {
  const cases = [
    ["TWO_PILLAR_CN", { id: "cn", profileKey: "CN_SH_2026", startYear: 2020, endYear: 2026, monthlySalary: 10000, wageGrowthRate: 4 }],
    ["US_SSA_2026", { id: "us", profileKey: "US_SSA_2026", startYear: 2010, endYear: 2026, monthlySalary: 4000, wageGrowthRate: 0 }],
    ["UK_STATE_PENSION_2026", { id: "uk", profileKey: "UK_STATE_PENSION_2026", startYear: 2010, endYear: 2026, monthlySalary: 3000, wageGrowthRate: 0 }],
    ["SG_CPF_2026", { id: "sg", profileKey: "SG_CPF_2026_FRS", startYear: 2010, endYear: 2026, monthlySalary: 7500, wageGrowthRate: 0 }],
    ["DE_POINTS_2026", { id: "de", profileKey: "DE_DRV_2026", startYear: 2010, endYear: 2026, monthlySalary: 4600, wageGrowthRate: 2.5 }],
    ["JP_KOSEI_2026", { id: "jp", profileKey: "JP_KOSEI_2026", startYear: 2010, endYear: 2026, monthlySalary: 300000, wageGrowthRate: 3 }]
  ];

  for (const [strategyId, segment] of cases) {
    const ledger = buildLedgers([segment], policyConfig).ledgers[0];
    const result = runLedgerStrategy(strategyId, ledger, { profiles: {}, retireAge: 65, divisorMap });
    assert.ok(Number.isFinite(result.monthly), `${strategyId} 应返回有限金额`);
    assert.ok(result.qualification, `${strategyId} 应返回门槛结论`);
  }
});

test("单段适配器：未知 profile 无法建账本时返回 null", () => {
  const result = legacySegmentToLedger(
    { id: "unknown", profileKey: "NOT_A_PROFILE", startYear: 2020, endYear: 2026, monthlySalary: 1000, wageGrowthRate: 0 },
    policyConfig
  );
  assert.equal(result, null);
});

test("ledger 模式：劳动起始年校验按原始分段执行", () => {
  const result = runPlan(
    [{ id: "early", profileKey: "CN_SH_2026", startYear: 2000, endYear: 2005, monthlySalary: 10000, wageGrowthRate: 0 }],
    { currentYear: 2026, currentAge: 35, retireAge: 20, engineMode: "ledger" }
  );

  assert.equal(result.laborStartAgeIssues.length, 1);
  assert.ok(result.warnings.some((warning) => warning.includes("早于该国劳动起始年")));
  assert.ok(result.warnings.some((warning) => warning.includes("规则自检")));
});

test("政策依据数据：六个账本策略均有 legalBasis / exceptions / modelAssumption", () => {
  const basis = policyConfig.qualificationBasisByStrategy;
  assert.ok(basis, "policies.json 缺少 qualificationBasisByStrategy");

  for (const strategyId of Object.keys(LEDGER_STRATEGIES)) {
    assert.ok(basis[strategyId], `${strategyId} 缺少政策依据`);
    for (const field of ["legalBasis", "exceptions", "modelAssumption"]) {
      assert.equal(typeof basis[strategyId][field], "string", `${strategyId}.${field} 应为字符串`);
      assert.ok(basis[strategyId][field].trim().length > 0, `${strategyId}.${field} 不应为空`);
    }
  }
});
