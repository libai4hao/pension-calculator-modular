import test from "node:test";
import assert from "node:assert/strict";

import { calculatePensionPlan } from "../engine/calculator.js";
import { buildLedgers, splitSegmentPreservingSalaryPath } from "../engine/ledger.js";
import { legacySegmentToLedger, runLedgerStrategy } from "../engine/ledger-strategies.js";
import { runStrategy } from "../engine/strategies.js";
import { approxEqual, policyConfig, runPlan } from "./helpers/fixtures.js";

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

test("ledger 模式默认方案 A：总额与 legacy 一致（11944.27），DE/SG 回退 legacy", () => {
  const legacy = runPlan(defaultSegments, { currentAge: 35, retireAge: 63 });
  const ledger = runPlan(defaultSegments, { currentAge: 35, retireAge: 63, engineMode: "ledger" });

  approxEqual(ledger.totalDisplayMonthly, 11944.27, 0.01, "默认方案 A 的 ledger 总额应保持锚点");
  approxEqual(ledger.totalDisplayMonthly, legacy.totalDisplayMonthly, 1e-9, "两种模式总额应一致");
  assert.equal(ledger.totalYears, 17);
  assert.equal(ledger.totalYearsSum, 18);
  assert.equal(ledger.items.length, 3);
  assert.equal(ledger.ledgerQualifications.length, 3);
  assert.equal(ledger.ledgerQualifications.filter((entry) => entry.supported).length, 1);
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

test("ledger 模式：劳动起始年校验按原始分段执行", () => {
  const result = runPlan(
    [{ id: "early", profileKey: "CN_SH_2026", startYear: 2000, endYear: 2005, monthlySalary: 10000, wageGrowthRate: 0 }],
    { currentYear: 2026, currentAge: 35, retireAge: 20, engineMode: "ledger" }
  );

  assert.equal(result.laborStartAgeIssues.length, 1);
  assert.ok(result.warnings.some((warning) => warning.includes("早于该国劳动起始年")));
  assert.ok(result.warnings.some((warning) => warning.includes("规则自检")));
});
