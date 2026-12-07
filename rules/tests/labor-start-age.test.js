import test from "node:test";
import assert from "node:assert/strict";

import { calculatePensionPlan as calculatePlanCore } from "../engine/calculator.js";
import { resolveLaborStartAge } from "../engine/policy-resolver.js";

import { policyConfig, fxConfig, assertUnchanged } from "./helpers/fixtures.js";

// 劳龄校验按原始分段逐条执行，断言依赖 legacy 的逐段 items；显式固定 legacy。
const calculatePensionPlan = (input) => calculatePlanCore({ ...input, engineMode: "legacy" });

/** 真实配置的副本，但剥掉所有 laborStartAge 相关字段——用于测试回退链 */
function withoutLaborAges(config = policyConfig) {
  const clone = structuredClone(config);
  delete clone.defaultLaborStartAge;
  delete clone.laborStartAgeBasis;
  delete clone.laborStartAgeByCountry;
  for (const profile of Object.values(clone.profiles)) {
    delete profile.laborStartAge;
  }
  return clone;
}

const PLAN_BASE = {
  currentAge: 30,
  currentYear: 2026,
  retireAge: 65,
  inflationRatePercent: 2,
  displayCurrency: "CNY",
  ratesToCNY: fxConfig.ratesToCNY
};

test("劳动起始年龄解析：按 分段 → profile → 国别 → 全局默认 → 18 的顺序逐级回退", () => {
  // 合成配置：只保留回退链本身，不依赖 policies.json 的具体数值
  const chainConfig = {
    ...withoutLaborAges(),
    defaultLaborStartAge: 19,
    laborStartAgeByCountry: { CN: 22, DE: 20, SG: 21 },
    profiles: {
      ...withoutLaborAges().profiles,
      DE_DRV_2026: { ...withoutLaborAges().profiles.DE_DRV_2026, laborStartAge: 20 }
    }
  };

  // 分段显式声明优先级最高
  assert.deepEqual(resolveLaborStartAge({ profileKey: "CN_SH_2026", laborStartAge: 24 }, chainConfig), {
    laborStartAge: 24,
    source: "segment"
  });
  // profile 级配置优先于国别表
  assert.deepEqual(resolveLaborStartAge({ profileKey: "DE_DRV_2026" }, chainConfig), {
    laborStartAge: 20,
    source: "profile"
  });
  // 无 profile 级配置时取国别表
  assert.deepEqual(resolveLaborStartAge({ profileKey: "CN_SH_2026" }, chainConfig), {
    laborStartAge: 22,
    source: "country"
  });
  // 国别表无该国时落到全局默认
  assert.deepEqual(resolveLaborStartAge({ profileKey: "GB_UK_2026" }, { ...chainConfig, profiles: {} }), {
    laborStartAge: 19,
    source: "default"
  });
  // 全部缺失时回退 18
  const bareConfig = withoutLaborAges();
  assert.deepEqual(resolveLaborStartAge({ profileKey: "CN_SH_2026" }, bareConfig), {
    laborStartAge: 18,
    source: "fallback"
  });
  assert.deepEqual(resolveLaborStartAge({}, {}), { laborStartAge: 18, source: "fallback" });

  // 非法值（字符串、NaN、Infinity、负数）一律视为未配置，继续向下回退
  assert.equal(resolveLaborStartAge({ profileKey: "CN_SH_2026", laborStartAge: "24" }, chainConfig).source, "country");
  assert.equal(resolveLaborStartAge({ profileKey: "CN_SH_2026", laborStartAge: Number.NaN }, chainConfig).laborStartAge, 22);
  assert.equal(resolveLaborStartAge({ profileKey: "CN_SH_2026", laborStartAge: Infinity }, chainConfig).laborStartAge, 22);
  assert.equal(resolveLaborStartAge({ profileKey: "CN_SH_2026", laborStartAge: -1 }, chainConfig).laborStartAge, 22);
  // fallbackAge 可定制
  assert.equal(resolveLaborStartAge({}, {}, { fallbackAge: 16 }).laborStartAge, 16);

  // 纯函数：不修改入参与配置
  const segment = { profileKey: "CN_SH_2026" };
  const configSnapshot = JSON.stringify(chainConfig);
  const segmentSnapshot = JSON.stringify(segment);
  resolveLaborStartAge(segment, chainConfig);
  assertUnchanged(segment, segmentSnapshot);
  assertUnchanged(chainConfig, configSnapshot);
});

test("劳动起始年龄以 policies.json 为真源：每个 profile 都有显式值，来源为 profile 而非默认", () => {
  // 估算的"首次实际缴费年龄"，不是法定最低就业年龄（后者见 legalMinWorkingAgeByCountry）
  const expectedByCountry = { CN: 20, SG: 19, DE: 17, US: 19, JP: 22, GB: 18 };

  assert.equal(policyConfig.defaultLaborStartAge, 18, "统一默认值固定为 18 岁");
  assert.match(policyConfig.laborStartAgeBasis, /ILO C138/);
  assert.match(policyConfig.laborStartAgeBasis, /不裁剪参保年限/);
  assert.match(policyConfig.laborStartAgeBasis, /首次实际缴费年龄/);
  assert.deepEqual(policyConfig.legalMinWorkingAgeByCountry, { CN: 16, SG: 13, DE: 15, US: 14, JP: 15, GB: 16 });

  for (const [profileKey, profile] of Object.entries(policyConfig.profiles)) {
    const resolved = resolveLaborStartAge({ profileKey }, policyConfig);
    assert.equal(resolved.source, "profile", `${profileKey} 应显式配置 laborStartAge`);
    assert.equal(resolved.laborStartAge, expectedByCountry[profile.country], `${profileKey} 应取 ${profile.country} 的法定最低就业年龄`);
    assert.equal(profile.laborStartAge, resolved.laborStartAge);
  }

  // 12 个 profile 覆盖 6 个国家，配置与国别基准一一对应
  const countries = new Set(Object.values(policyConfig.profiles).map((p) => p.country));
  assert.deepEqual([...countries].sort(), ["CN", "DE", "GB", "JP", "SG", "US"]);
});

test("国别开始劳动年龄：三段跨国经历各自解析所属国别年龄，测算完整且入参不变", () => {
  const segments = [
    { id: "seg-cn", profileKey: "CN_SH_2026", startYear: 2022, endYear: 2026, monthlySalary: 20000, wageGrowthRate: 3 },
    { id: "seg-de", profileKey: "DE_DRV_2026", startYear: 2027, endYear: 2031, monthlySalary: 4600, wageGrowthRate: 2 },
    { id: "seg-sg", profileKey: "SG_CPF_2026_FRS", startYear: 2032, endYear: 2036, monthlySalary: 8200, wageGrowthRate: 2 }
  ];
  const configSnapshot = JSON.stringify(policyConfig);
  const segmentsSnapshot = JSON.stringify(segments);

  const res = calculatePensionPlan({ ...PLAN_BASE, segments, policyConfig });

  assertUnchanged(policyConfig, configSnapshot, "配置不应被修改");
  assertUnchanged(segments, segmentsSnapshot, "分段不应被修改");

  assert.equal(res.birthYear, 1996, "出生年 = currentYear - currentAge");
  assert.deepEqual(
    res.items.map((item) => [item.profileKey, item.laborStartAge, item.laborStartAgeSource, item.laborStartYear]),
    [
      ["CN_SH_2026", 20, "profile", 2016],
      ["DE_DRV_2026", 17, "profile", 2013],
      ["SG_CPF_2026_FRS", 19, "profile", 2015]
    ],
    "每段应按各自配置解析劳动起始年龄与起算年"
  );

  assert.deepEqual(res.laborStartAgeIssues, [], "三段起始年均晚于各自劳动起始年，不应产生提示");
  assert.equal(res.totalYears, 15);
  assert.equal(Math.round(res.totalDisplayMonthly * 100) / 100, 11106.39);
  assert.equal(Number.isFinite(res.presentValueMonthly), true);
});

test("劳动起始年龄边界：分段起算早于该国劳动起始年时记录提示但不裁剪年限、不改金额", () => {
  const segments = [
    { id: "seg-early", profileKey: "CN_SH_2026", startYear: 2010, endYear: 2014, monthlySalary: 20000, wageGrowthRate: 2 }
  ];
  const base = { ...PLAN_BASE, segments };

  const withLabor = calculatePensionPlan({ ...base, policyConfig });
  const withoutLabor = calculatePensionPlan({ ...base, policyConfig: withoutLaborAges() });

  assert.equal(withLabor.birthYear, 1996);
  assert.equal(withLabor.items[0].laborStartYear, 2016, "1996 + 20");
  assert.equal(withLabor.laborStartAgeIssues.length, 1);

  const issue = withLabor.laborStartAgeIssues[0];
  assert.equal(issue.index, 1);
  assert.equal(issue.sourceSegmentId, "seg-early");
  assert.equal(issue.startYear, 2010);
  assert.equal(issue.laborStartYear, 2016);
  assert.equal(issue.laborStartAge, 20);
  assert.equal(issue.laborStartAgeSource, "profile");
  assert.match(issue.message, /早于该国劳动起始年 2016/);
  assert.match(issue.message, /未做裁剪/);
  assert.equal(withLabor.warnings.some((w) => w.includes("早于该国劳动起始年")), true);

  // 只提示不动数：年限仍按原区间，金额与未配置劳动起始年龄时逐位相同
  assert.equal(withLabor.totalYears, 5);
  assert.equal(withLabor.totalDisplayMonthly, withoutLabor.totalDisplayMonthly);
  assert.equal(withLabor.presentValueMonthly, withoutLabor.presentValueMonthly);
  assert.equal(Number.isNaN(withLabor.totalDisplayMonthly), false);
});

test("劳动起始年龄边界：缺省 currentYear 时不做起算校验，不影响任何测算数值", () => {
  const segments = [
    { id: "seg-early", profileKey: "CN_SH_2026", startYear: 2010, endYear: 2014, monthlySalary: 20000, wageGrowthRate: 2 }
  ];
  const base = { ...PLAN_BASE, segments, policyConfig };
  delete base.currentYear;

  for (const currentYear of [undefined, null]) {
    const res = calculatePensionPlan(currentYear === undefined ? base : { ...base, currentYear });
    assert.equal(res.birthYear, null, "没有 currentYear 就不应臆造出生年");
    assert.equal(res.items[0].laborStartYear, null);
    assert.deepEqual(res.laborStartAgeIssues, []);
    assert.equal(res.warnings.some((w) => w.includes("劳动起始年")), false);
  }

  // 无论是否传 currentYear，金额与年限都必须一致（校验不参与计算）
  const withYear = calculatePensionPlan({ ...base, currentYear: 2026 });
  const withoutYear = calculatePensionPlan(base);
  assert.equal(withYear.totalDisplayMonthly, withoutYear.totalDisplayMonthly);
  assert.equal(withYear.totalYears, withoutYear.totalYears);
  // 劳动起始年龄本身仍然照常解析并暴露，便于 UI 展示口径
  assert.equal(withoutYear.items[0].laborStartAge, 20);
  assert.equal(withoutYear.items[0].laborStartAgeSource, "profile");
});

test("劳动起始年龄回退：配置里完全没有年龄时按全局默认 18 处理，缺默认值再回退内置 18", () => {
  const segments = [
    { id: "seg-jp-fallback", profileKey: "JP_TOKYO_KOSEI_2026", startYear: 2023, endYear: 2028, monthlySalary: 500000, wageGrowthRate: 2 }
  ];

  const defaultOnly = calculatePensionPlan({
    ...PLAN_BASE,
    policyConfig: { ...withoutLaborAges(), defaultLaborStartAge: 19 },
    segments
  });
  assert.equal(defaultOnly.items[0].laborStartAge, 19);
  assert.equal(defaultOnly.items[0].laborStartAgeSource, "default");
  assert.equal(defaultOnly.items[0].laborStartYear, 2015, "出生年 1996 + 19");

  const bare = calculatePensionPlan({ ...PLAN_BASE, policyConfig: withoutLaborAges(), segments });
  assert.equal(bare.items[0].laborStartAge, 18, "全部缺失时回退 18");
  assert.equal(bare.items[0].laborStartAgeSource, "fallback");
  assert.equal(bare.items[0].laborStartYear, 2014, "出生年 1996 + 18");
  assert.deepEqual(bare.laborStartAgeIssues, [], "2023 年起始晚于 2014 年，不应提示");
  assert.equal(Number.isNaN(bare.totalDisplayMonthly), false);
  assert.ok(bare.totalDisplayMonthly > 0);
});

test("劳动起始年龄解析：方案级取值优先，且允许早于或晚于 profile 的值", () => {
  const segments = [{ profileKey: "CN_SH_2026", startYear: 2026, endYear: 2030, monthlySalary: 12000, wageGrowthRate: 0 }];

  // profile 是 20：方案给 14（更早）也照样生效，不做"只能更晚"的限制
  const earlier = calculatePensionPlan({ ...PLAN_BASE, segments, policyConfig, laborStartAge: 14 });
  assert.equal(earlier.items[0].laborStartAge, 14);
  assert.equal(earlier.items[0].laborStartAgeSource, "plan");

  const later = calculatePensionPlan({ ...PLAN_BASE, segments, policyConfig, laborStartAge: 20 });
  assert.equal(later.items[0].laborStartAge, 20);
  assert.equal(later.items[0].laborStartAgeSource, "plan");

  // 分段显式值仍然压过方案级
  const withSegment = calculatePensionPlan({
    ...PLAN_BASE,
    segments: [{ ...segments[0], laborStartAge: 22 }],
    policyConfig,
    laborStartAge: 14
  });
  assert.equal(withSegment.items[0].laborStartAge, 22);
  assert.equal(withSegment.items[0].laborStartAgeSource, "segment");
});

test("劳动起始年龄解析：方案级取值非法时不生效，回落 profile / 国别表", () => {
  const segments = [{ profileKey: "CN_SH_2026", startYear: 2026, endYear: 2030, monthlySalary: 12000, wageGrowthRate: 0 }];

  for (const bad of [null, undefined, "", "20", Number.NaN, -1, Infinity]) {
    const res = calculatePensionPlan({ ...PLAN_BASE, segments, policyConfig, laborStartAge: bad });
    assert.equal(res.items[0].laborStartAge, 20, `方案级 ${String(bad)} 应被忽略，回落 profile 的 20`);
    assert.equal(res.items[0].laborStartAgeSource, "profile");
  }

  // 国别兜底表已进 policies.json：剥掉 profile 的值后应由 country 层接住，取值保持一致
  const countryOnly = withoutLaborAges();
  countryOnly.laborStartAgeByCountry = policyConfig.laborStartAgeByCountry;
  const res = calculatePensionPlan({ ...PLAN_BASE, segments, policyConfig: countryOnly });
  assert.equal(res.items[0].laborStartAge, 20);
  assert.equal(res.items[0].laborStartAgeSource, "country");
});
