import test from "node:test";
import assert from "node:assert/strict";

import {
  buildLedgers,
  getRegionGroup,
  resolveProfileForYear,
  splitSegmentPreservingSalaryPath
} from "../engine/ledger.js";
import { approxEqual, assertUnchanged, loadPolicyConfig, policyConfig } from "./helpers/fixtures.js";

const cnSegment = {
  id: "cn-sh",
  profileKey: "CN_SH_2026",
  startYear: 2020,
  endYear: 2030,
  monthlySalary: 10000,
  wageGrowthRate: 4
};

const yearsOf = (ledger) => ledger.years.map((record) => ({
  year: record.year,
  months: record.months,
  monthlyEarnings: record.monthlyEarnings,
  annualEarnings: record.annualEarnings,
  paramProfileKey: record.paramProfileKey
}));

test("getRegionGroup：CN 按城市，SG/JP/GB 按国家", () => {
  assert.equal(getRegionGroup(policyConfig.profiles.CN_SH_2026, "CN_SH_2026"), "CN_SH");
  assert.equal(getRegionGroup(policyConfig.profiles.CN_BJ_2026, "CN_BJ_2026"), "CN_BJ");
  assert.equal(getRegionGroup(policyConfig.profiles.SG_CPF_2026_BRS, "SG_CPF_2026_BRS"), "SG");
  assert.equal(getRegionGroup(policyConfig.profiles.JP_TOKYO_KOSEI_2026, "JP_TOKYO_KOSEI_2026"), "JP");
  assert.equal(getRegionGroup(policyConfig.profiles.UK_STATE_PENSION_2026, "UK_STATE_PENSION_2026"), "GB");
});

test("splitSegmentPreservingSalaryPath：后一段起薪按增长率续算，非法切分点报错", () => {
  const [part1, part2] = splitSegmentPreservingSalaryPath(cnSegment, 2027);

  assert.equal(part1.endYear, 2026);
  assert.equal(part2.startYear, 2027);
  approxEqual(part2.monthlySalary, 10000 * Math.pow(1.04, 7), 0.01, "后一段起薪应按 4% 续算 7 年");

  assert.throws(() => splitSegmentPreservingSalaryPath(cnSegment, 2020), RangeError);
  assert.throws(() => splitSegmentPreservingSalaryPath(cnSegment, 2031), RangeError);
});

test("buildLedgers：单段展开为一条城市账本，年度记录从 startYear 开始", () => {
  const { ledgers, warnings } = buildLedgers([cnSegment], policyConfig);

  assert.equal(ledgers.length, 1);
  const ledger = ledgers[0];
  assert.equal(ledger.key, "CN|TWO_PILLAR_CN|CN_SH");
  assert.equal(ledger.country, "CN");
  assert.equal(ledger.schemeId, "TWO_PILLAR_CN");
  assert.equal(ledger.regionGroup, "CN_SH");
  assert.equal(ledger.regionLabel, "中国 · 上海");
  assert.equal(ledger.careerStartYear, 2020);
  assert.equal(ledger.lastYear, 2030);
  assert.equal(ledger.years.length, 11);
  assert.equal(ledger.totalMonths, 132);
  assert.equal(ledger.totalYears, 11);
  assert.equal(ledger.qualifyingYears, 11);
  assert.equal(ledger.primaryProfileKey, "CN_SH_2026");
  assert.equal(ledger.years[0].monthlyEarnings, 10000);
  approxEqual(ledger.years[10].monthlyEarnings, 10000 * Math.pow(1.04, 10), 1e-9);

  assert.ok(
    warnings.some((warning) => warning.code === "POLICY_YEAR_FALLBACK" && warning.years.length === 10),
    "2026 年之外的年份应聚合成一条政策区间回退告警"
  );
});

test("同城切分不变性：2020-2030 在 2027 切分后，年度收入序列与单段一致", () => {
  const one = buildLedgers([cnSegment], policyConfig).ledgers[0];
  const [part1, part2] = splitSegmentPreservingSalaryPath(cnSegment, 2027);
  const { ledgers } = buildLedgers([part1, part2], policyConfig);

  assert.equal(ledgers.length, 1);
  const split = ledgers[0];
  assert.equal(split.key, one.key);
  assert.equal(split.totalMonths, one.totalMonths);

  const oneYears = yearsOf(one);
  const splitYears = yearsOf(split);
  assert.equal(splitYears.length, oneYears.length);
  for (let index = 0; index < oneYears.length; index += 1) {
    assert.equal(splitYears[index].year, oneYears[index].year);
    assert.equal(splitYears[index].months, oneYears[index].months);
    approxEqual(splitYears[index].monthlyEarnings, oneYears[index].monthlyEarnings, 0.02, `第 ${index} 年收入应一致`);
  }
});

test("CN 跨城分账：上海 6 年 + 北京 6 年得到两条账本，各自 6 年", () => {
  const segments = [
    { id: "sh", profileKey: "CN_SH_2026", startYear: 2010, endYear: 2015, monthlySalary: 10000, wageGrowthRate: 0 },
    { id: "bj", profileKey: "CN_BJ_2026", startYear: 2016, endYear: 2021, monthlySalary: 10000, wageGrowthRate: 0 }
  ];
  const { ledgers } = buildLedgers(segments, policyConfig);

  assert.equal(ledgers.length, 2);
  const shanghai = ledgers.find((ledger) => ledger.regionGroup === "CN_SH");
  const beijing = ledgers.find((ledger) => ledger.regionGroup === "CN_BJ");
  assert.equal(shanghai.totalYears, 6);
  assert.equal(beijing.totalYears, 6);
  assert.equal(shanghai.years.length, 6);
  assert.equal(beijing.years.length, 6);
});

test("同城同年重叠：月数上限 12，年收入求和，月收入加权平均，并产生告警", () => {
  const segments = [
    { id: "a", profileKey: "CN_SH_2026", startYear: 2020, endYear: 2025, monthlySalary: 10000, wageGrowthRate: 0 },
    { id: "b", profileKey: "CN_SH_2026", startYear: 2024, endYear: 2027, monthlySalary: 10000, wageGrowthRate: 0 }
  ];
  const { ledgers } = buildLedgers(segments, policyConfig);

  assert.equal(ledgers.length, 1);
  const ledger = ledgers[0];
  const record = ledger.years.find((item) => item.year === 2024);

  assert.equal(record.months, 12);
  assert.equal(record.rawMonths, 24);
  assert.equal(record.monthlyEarnings, 10000);
  assert.equal(record.annualEarnings, 240000);
  assert.ok(record.warnings.some((warning) => warning.code === "SAME_YEAR_OVERLAP"));
  assert.equal(ledger.totalMonths, 96);
});

test("政策年度：CN_SH_2027 生效后，2027 年记录应使用新档案", () => {
  const custom = loadPolicyConfig();
  custom.profiles.CN_SH_2027 = {
    ...custom.profiles.CN_SH_2026,
    label: "中国上海 - 2027 年度职工养老规则",
    effectiveFromYear: 2027,
    effectiveToYear: 2027
  };

  const { ledgers, warnings } = buildLedgers(
    [{ ...cnSegment, startYear: 2026, endYear: 2027 }],
    custom
  );
  const ledger = ledgers[0];
  const year2026 = ledger.years.find((record) => record.year === 2026);
  const year2027 = ledger.years.find((record) => record.year === 2027);

  assert.equal(year2026.paramProfileKey, "CN_SH_2026");
  assert.equal(year2027.paramProfileKey, "CN_SH_2027");
  assert.equal(warnings.some((warning) => warning.code === "POLICY_YEAR_FALLBACK"), false);
});

test("JP 东京与全国同属 JP 账本，但各年使用各自档案", () => {
  const segments = [
    { id: "jp", profileKey: "JP_KOSEI_2026", startYear: 2020, endYear: 2021, monthlySalary: 300000, wageGrowthRate: 0 },
    { id: "tokyo", profileKey: "JP_TOKYO_KOSEI_2026", startYear: 2022, endYear: 2023, monthlySalary: 300000, wageGrowthRate: 0 }
  ];
  const { ledgers } = buildLedgers(segments, policyConfig);

  assert.equal(ledgers.length, 1);
  const ledger = ledgers[0];
  assert.equal(ledger.regionGroup, "JP");
  assert.equal(ledger.years[0].paramProfileKey, "JP_KOSEI_2026");
  assert.equal(ledger.years[1].paramProfileKey, "JP_KOSEI_2026");
  assert.equal(ledger.years[2].paramProfileKey, "JP_TOKYO_KOSEI_2026");
  assert.equal(ledger.years[3].paramProfileKey, "JP_TOKYO_KOSEI_2026");
});

test("SG BRS/FRS 混用：同一账本保留各年档案，并提示档位冲突", () => {
  const segments = [
    { id: "frs", profileKey: "SG_CPF_2026_FRS", startYear: 2020, endYear: 2021, monthlySalary: 7500, wageGrowthRate: 0 },
    { id: "brs", profileKey: "SG_CPF_2026_BRS", startYear: 2022, endYear: 2023, monthlySalary: 7500, wageGrowthRate: 0 }
  ];
  const { ledgers } = buildLedgers(segments, policyConfig);

  assert.equal(ledgers.length, 1);
  const ledger = ledgers[0];
  assert.equal(ledger.regionGroup, "SG");
  assert.equal(ledger.years[0].paramProfileKey, "SG_CPF_2026_FRS");
  assert.equal(ledger.years[2].paramProfileKey, "SG_CPF_2026_BRS");
  assert.ok(ledger.warnings.some((warning) => warning.code === "SG_TIER_CONFLICT"));
});

test("未知档案与非法分段：只告警并跳过，不产生账本", () => {
  const unknown = buildLedgers([{ ...cnSegment, profileKey: "XX_FAKE" }], policyConfig);
  assert.equal(unknown.ledgers.length, 0);
  assert.equal(unknown.warnings[0].code, "UNKNOWN_PROFILE");

  const invalid = buildLedgers([{ ...cnSegment, endYear: 2019 }], policyConfig);
  assert.equal(invalid.ledgers.length, 0);
  assert.equal(invalid.warnings[0].code, "INVALID_SEGMENT");
});

test("合并顺序无关：打乱分段顺序后账本年度序列不变", () => {
  const segments = [
    { id: "a", profileKey: "CN_SH_2026", startYear: 2020, endYear: 2022, monthlySalary: 10000, wageGrowthRate: 4 },
    { id: "b", profileKey: "CN_SH_2026", startYear: 2023, endYear: 2025, monthlySalary: 11248.64, wageGrowthRate: 4 }
  ];
  const forward = buildLedgers(segments, policyConfig).ledgers;
  const reverse = buildLedgers([...segments].reverse(), policyConfig).ledgers;

  assert.deepEqual(yearsOf(forward[0]), yearsOf(reverse[0]));
});

test("buildLedgers 不修改入参", () => {
  const segments = [
    { ...cnSegment },
    { id: "bj", profileKey: "CN_BJ_2026", startYear: 2016, endYear: 2021, monthlySalary: 9000, wageGrowthRate: 3 }
  ];
  const snapshot = JSON.stringify(segments);

  buildLedgers(segments, policyConfig);

  assertUnchanged(segments, snapshot);
});

test("同一账本币种不一致时直接报错", () => {
  const custom = loadPolicyConfig();
  custom.profiles.XX_A_2026 = {
    label: "A",
    country: "XX",
    region: "XX",
    regionGroup: "XX",
    currency: "CNY",
    effectiveFromYear: 2026,
    effectiveToYear: 2026,
    strategyId: "S",
    params: {}
  };
  custom.profiles.XX_B_2026 = {
    ...custom.profiles.XX_A_2026,
    label: "B",
    currency: "USD"
  };

  assert.throws(
    () => buildLedgers([
      { id: "a", profileKey: "XX_A_2026", startYear: 2026, endYear: 2026, monthlySalary: 1000, wageGrowthRate: 0 },
      { id: "b", profileKey: "XX_B_2026", startYear: 2026, endYear: 2026, monthlySalary: 1000, wageGrowthRate: 0 }
    ], custom),
    /币种不一致/
  );
});

test("空输入返回空账本", () => {
  assert.deepEqual(buildLedgers([], policyConfig), { ledgers: [], warnings: [] });
});

test("同城多段增长率不一致：取最早一段并告警", () => {
  const segments = [
    { id: "a", profileKey: "CN_SH_2026", startYear: 2020, endYear: 2022, monthlySalary: 10000, wageGrowthRate: 4 },
    { id: "b", profileKey: "CN_SH_2026", startYear: 2023, endYear: 2025, monthlySalary: 12000, wageGrowthRate: 0 }
  ];
  const ledger = buildLedgers(segments, policyConfig).ledgers[0];

  assert.equal(ledger.wageGrowthRate, 4);
  assert.ok(ledger.warnings.some((warning) => warning.code === "GROWTH_RATE_CONFLICT"));
});

test("resolveProfileForYear：优先分段自己的档案，其次取最新，最后回退", () => {
  const custom = loadPolicyConfig();
  custom.profiles.CN_SH_2027 = {
    ...custom.profiles.CN_SH_2026,
    effectiveFromYear: 2027,
    effectiveToYear: 2027
  };

  const preferred = resolveProfileForYear(custom.profiles.CN_SH_2026, 2027, custom, {
    profileKey: "CN_SH_2026",
    regionGroup: "CN_SH"
  });
  assert.equal(preferred.key, "CN_SH_2027");
  assert.equal(preferred.warning, null);

  const fallback = resolveProfileForYear(custom.profiles.CN_SH_2026, 2028, custom, {
    profileKey: "CN_SH_2026",
    regionGroup: "CN_SH"
  });
  assert.equal(fallback.key, "CN_SH_2026");
  assert.match(fallback.warning, /超出/);
});

test("getRegionGroup 回退：CN 用 profileKey 去年度，其他国家用 country", () => {
  assert.equal(getRegionGroup({ country: "CN" }, "CN_SH_2027"), "CN_SH");
  assert.equal(getRegionGroup({ country: "US" }, "US_SSA_2027"), "US");
  assert.equal(getRegionGroup(null), null);
});

test("splitSegmentPreservingSalaryPath：非法分段与非法数值都报错", () => {
  assert.throws(
    () => splitSegmentPreservingSalaryPath({ startYear: 2030, endYear: 2020, monthlySalary: 10000, wageGrowthRate: 0 }, 2025),
    TypeError
  );
  assert.throws(
    () => splitSegmentPreservingSalaryPath({ ...cnSegment, monthlySalary: "abc" }, 2027),
    TypeError
  );
});

test("buildLedgers：非法月收入告警并跳过", () => {
  const result = buildLedgers([{ ...cnSegment, monthlySalary: "abc" }], policyConfig);
  assert.equal(result.ledgers.length, 0);
  assert.equal(result.warnings[0].code, "INVALID_SEGMENT");
});

test("buildLedgers：同一 profile 的 appliedOverrides 去重后带到账本", () => {
  const custom = loadPolicyConfig();
  custom.profiles.CN_SH_2026.appliedOverrides = [
    { profileKey: "CN_SH_2026", fields: ["minBase"], values: { minBase: 7546 } }
  ];

  const { ledgers } = buildLedgers(
    [{ ...cnSegment, startYear: 2026, endYear: 2027 }],
    custom
  );

  assert.equal(ledgers[0].appliedOverrides.length, 1);
  assert.deepEqual(ledgers[0].appliedOverrides[0].fields, ["minBase"]);
});

test("resolveProfileForYear：同一年命中多个档案且分段档案不在其中时告警", () => {
  const custom = loadPolicyConfig();
  custom.profiles.CN_SH_2027 = {
    ...custom.profiles.CN_SH_2026,
    effectiveFromYear: 2027,
    effectiveToYear: 2027
  };
  custom.profiles.CN_SH_2027_ALT = {
    ...custom.profiles.CN_SH_2026,
    label: "上海 2027 备选",
    effectiveFromYear: 2027,
    effectiveToYear: 2027
  };

  const resolved = resolveProfileForYear(custom.profiles.CN_SH_2026, 2027, custom, {
    profileKey: "CN_SH_2026",
    regionGroup: "CN_SH"
  });

  assert.match(resolved.warning, /命中 2 个/);
});
