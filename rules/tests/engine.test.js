import test from "node:test";
import assert from "node:assert/strict";

import { checkYearCoverage, resolvePolicyProfile } from "../engine/policy-resolver.js";
import { STRATEGIES, runStrategy } from "../engine/strategies.js";
import {
  calculatePensionPlan as calculatePlanCore,
  convertCurrency,
  countUnionYears,
  mergeRatesToCNY,
  prepareCalculationSegments
} from "../engine/calculator.js";

import { policyConfig, fxConfig, assertUnchanged, approxEqual, runPlan, round2 } from "./helpers/fixtures.js";

// 本文件多数用例锁定 legacy 口径；显式传 legacy，避免默认切到 ledger 后断言失真。
// 默认引擎行为由文件末尾的“默认引擎”用例单独覆盖。
const calculatePensionPlan = (input) => calculatePlanCore({ ...input, engineMode: "legacy" });

test("US_SSA_2026：月薪超过 2026 社安上限（$184,500/年 = $15,375/月）时应正确截断", () => {
  const profile = policyConfig.profiles.US_SSA_2026;
  const context = { retireAge: 67, divisorMap: policyConfig.divisorByRetireAge };

  const segOverCap = {
    startYear: 2026,
    endYear: 2026,
    monthlySalary: 30000,
    wageGrowthRate: 0
  };
  const segAtCap = {
    startYear: 2026,
    endYear: 2026,
    monthlySalary: 15375,
    wageGrowthRate: 0
  };

  const resOver = runStrategy("US_SSA_2026", segOverCap, profile, context);
  const resAtCap = runStrategy("US_SSA_2026", segAtCap, profile, context);

  assert.equal(resOver.years, 1);
  approxEqual(resOver.monthly, resAtCap.monthly, 1e-6, "超过上限的月薪应被截断到 $15,375/月");
});

test("US_SSA_2026：三段弯曲点（$1,286 / $7,749）与退休年龄调整系数校验", () => {
  const profile = policyConfig.profiles.US_SSA_2026;
  const expectedPia = 1286 * 0.9 + (7749 - 1286) * 0.32 + (9000 - 7749) * 0.15;

  const seg35Years = {
    startYear: 2026,
    endYear: 2060,
    monthlySalary: 9000,
    wageGrowthRate: 0
  };

  const atFra = runStrategy("US_SSA_2026", seg35Years, profile, {
    retireAge: 67,
    divisorMap: policyConfig.divisorByRetireAge
  });
  approxEqual(atFra.monthly, expectedPia, 1e-4, "FRA=67 且满 35 年时应等于三段弯曲点 PIA");

  const early65 = runStrategy("US_SSA_2026", seg35Years, profile, {
    retireAge: 65,
    divisorMap: policyConfig.divisorByRetireAge
  });
  approxEqual(
    early65.monthly,
    expectedPia * (1 - 2 * 0.0667),
    1e-4,
    "提前 2 年领取应按策略扣减系数计算"
  );

  const delayed69 = runStrategy("US_SSA_2026", seg35Years, profile, {
    retireAge: 69,
    divisorMap: policyConfig.divisorByRetireAge
  });
  approxEqual(
    delayed69.monthly,
    expectedPia * (1 + 2 * 0.08),
    1e-4,
    "延后 2 年领取应按策略上浮系数计算"
  );
});

test("JP_KOSEI_2026：标准报酬月額上限（650,000 日元）截断与 5.481/1000 乘率校验", () => {
  const profile = policyConfig.profiles.JP_KOSEI_2026;
  const context = { retireAge: 65, divisorMap: policyConfig.divisorByRetireAge };

  const segHigh = {
    startYear: 2026,
    endYear: 2035,
    monthlySalary: 900000,
    wageGrowthRate: 0
  };
  const segCap = {
    startYear: 2026,
    endYear: 2035,
    monthlySalary: 650000,
    wageGrowthRate: 0
  };

  const resHigh = runStrategy("JP_KOSEI_2026", segHigh, profile, context);
  const resCap = runStrategy("JP_KOSEI_2026", segCap, profile, context);
  const expectedMonthly = (650000 * (5.481 / 1000) * 120) / 12;

  assert.equal(resHigh.years, 10);
  approxEqual(resHigh.monthly, expectedMonthly, 1e-6, "超过 650,000 日元应截断");
  approxEqual(resCap.monthly, expectedMonthly, 1e-6, "等于 650,000 日元时结果应一致");
});

test("现有策略与总算引擎：CN_SH_2026 上下限截断、SG_CPF_2026 上限截断、汇率折算", () => {
  const cnProf = policyConfig.profiles.CN_SH_2026;
  const cnLow = runStrategy(
    "TWO_PILLAR_CN",
    { startYear: 2026, endYear: 2026, monthlySalary: 3000, wageGrowthRate: 0 },
    cnProf,
    { retireAge: 60, divisorMap: policyConfig.divisorByRetireAge }
  );
  const cnAtMin = runStrategy(
    "TWO_PILLAR_CN",
    { startYear: 2026, endYear: 2026, monthlySalary: 7546, wageGrowthRate: 0 },
    cnProf,
    { retireAge: 60, divisorMap: policyConfig.divisorByRetireAge }
  );
  approxEqual(cnLow.monthly, cnAtMin.monthly, 1e-6, "低于上海下限 7,546 元应按 7,546 元计算");

  const cnHigh = runStrategy(
    "TWO_PILLAR_CN",
    { startYear: 2026, endYear: 2026, monthlySalary: 80000, wageGrowthRate: 0 },
    cnProf,
    { retireAge: 60, divisorMap: policyConfig.divisorByRetireAge }
  );
  const cnAtMax = runStrategy(
    "TWO_PILLAR_CN",
    { startYear: 2026, endYear: 2026, monthlySalary: 37731, wageGrowthRate: 0 },
    cnProf,
    { retireAge: 60, divisorMap: policyConfig.divisorByRetireAge }
  );
  approxEqual(cnHigh.monthly, cnAtMax.monthly, 1e-6, "高于上海上限 37,731 元应按 37,731 元计算");

  const sgProf = policyConfig.profiles.SG_CPF_2026_FRS;
  const sgOver = runStrategy(
    "SG_CPF_2026",
    { startYear: 2026, endYear: 2026, monthlySalary: 15000, wageGrowthRate: 0 },
    sgProf,
    { retireAge: 65, divisorMap: policyConfig.divisorByRetireAge }
  );
  const sgCap = runStrategy(
    "SG_CPF_2026",
    { startYear: 2026, endYear: 2026, monthlySalary: 8000, wageGrowthRate: 0 },
    sgProf,
    { retireAge: 65, divisorMap: policyConfig.divisorByRetireAge }
  );
  approxEqual(sgOver.monthly, sgCap.monthly, 1e-6, "新加坡 2026 月薪超过 S$8,000 应截断");

  const rates = fxConfig.ratesToCNY;
  const usdToJpy = convertCurrency(100, "USD", "JPY", rates);
  approxEqual(usdToJpy, 15000, 1e-6, "跨非 CNY 币种折算（USD -> JPY）应正确");

  const plan = calculatePensionPlan({
    segments: [
      { profileKey: "US_SSA_2026", startYear: 2026, endYear: 2026, monthlySalary: 10000, wageGrowthRate: 0 },
      { profileKey: "JP_KOSEI_2026", startYear: 2026, endYear: 2026, monthlySalary: 500000, wageGrowthRate: 0 }
    ],
    policyConfig,
    currentAge: 40,
    retireAge: 65,
    inflationRatePercent: 0,
    displayCurrency: "CNY",
    ratesToCNY: rates
  });

  const expectedTotalCny =
    plan.items[0].nativeMonthly * rates.USD + plan.items[1].nativeMonthly * rates.JPY;

  // 两段都落在 2026 这一年：totalYears 按年份并集只计 1 年，
  // 而 totalYearsSum（逐段相加）仍是 2 年——跨国并行参保时两国各自记一年，但日历上只覆盖 1 年。
  assert.equal(plan.totalYears, 1);
  assert.equal(plan.totalYearsSum, 2);
  approxEqual(plan.totalDisplayMonthly, expectedTotalCny, 1e-4, "多段跨国月领折算 CNY 合计应准确");
  approxEqual(plan.presentValueMonthly, expectedTotalCny, 1e-4, "通胀率为 0% 时购买力现值应等于名义月领");
});

test("边界与异常：无效年份区间应标记无效且不产生负年限或负月领", () => {
  const profile = policyConfig.profiles.CN_SH_2026;
  const coverage = checkYearCoverage(2030, 2026, profile);
  assert.equal(coverage.valid, false);
  assert.ok(coverage.warning.includes("结束年份需大于等于开始年份"));

  const segResult = runStrategy(
    "TWO_PILLAR_CN",
    { startYear: 2030, endYear: 2026, monthlySalary: 20000, wageGrowthRate: 0 },
    profile,
    { retireAge: 60, divisorMap: policyConfig.divisorByRetireAge }
  );
  assert.equal(segResult.years, 0);
  assert.equal(segResult.monthly, 0);

  const plan = calculatePensionPlan({
    segments: [
      { profileKey: "CN_SH_2026", startYear: 2030, endYear: 2026, monthlySalary: 20000, wageGrowthRate: 0 },
      { profileKey: "US_SSA_2026", startYear: 2026, endYear: 2028, monthlySalary: 8000, wageGrowthRate: 0 }
    ],
    policyConfig,
    currentAge: 35,
    retireAge: 65,
    inflationRatePercent: 0,
    displayCurrency: "CNY",
    ratesToCNY: fxConfig.ratesToCNY
  });
  assert.equal(plan.totalYears, 3);
  assert.ok(plan.warnings.some((w) => w.includes("结束年份需大于等于开始年份")));
});

test("边界与异常：调用未注册的策略 ID 时应抛出明确错误", () => {
  const profile = policyConfig.profiles.CN_SH_2026;
  const segment = { startYear: 2026, endYear: 2026, monthlySalary: 15000, wageGrowthRate: 0 };
  const context = { retireAge: 60, divisorMap: policyConfig.divisorByRetireAge };

  assert.throws(
    () => runStrategy("NON_EXISTENT_STRATEGY_2026", segment, profile, context),
    (err) => {
      assert.ok(err instanceof Error);
      assert.ok(err.message.includes("未注册的计算策略"));
      return true;
    }
  );
});

test("跨国参保年限累计：多国多段经历应正确汇总总年限", () => {
  const plan = calculatePensionPlan({
    segments: [
      { profileKey: "CN_SH_2026", startYear: 2020, endYear: 2025, monthlySalary: 15000, wageGrowthRate: 0 }, // 6 年
      { profileKey: "SG_CPF_2026_FRS", startYear: 2026, endYear: 2030, monthlySalary: 7000, wageGrowthRate: 0 }, // 5 年
      { profileKey: "DE_DRV_2026", startYear: 2031, endYear: 2034, monthlySalary: 4500, wageGrowthRate: 0 } // 4 年
    ],
    policyConfig,
    currentAge: 32,
    retireAge: 65,
    inflationRatePercent: 0,
    displayCurrency: "CNY",
    ratesToCNY: fxConfig.ratesToCNY
  });

  assert.equal(plan.items[0].years, 6);
  assert.equal(plan.items[1].years, 5);
  assert.equal(plan.items[2].years, 4);
  assert.equal(plan.totalYears, 15);
});

test("跨国社保协定：合并 6 年未达协定合计门槛 10 年时，单国网格与协定卡片口径一致（均不达标）", () => {
  const plan = calculatePensionPlan({
    segments: [
      { profileKey: "DE_DRV_2026", startYear: 2026, endYear: 2028, monthlySalary: 4500, wageGrowthRate: 0 }, // DE 3 年（<5 年，但 >=1.5 年）
      { profileKey: "US_SSA_2026", startYear: 2029, endYear: 2031, monthlySalary: 9000, wageGrowthRate: 0 }  // US 3 年，合计 6 年 < 协定 10 年
    ],
    policyConfig,
    currentAge: 35,
    retireAge: 67,
    inflationRatePercent: 0,
    displayCurrency: "CNY",
    ratesToCNY: fxConfig.ratesToCNY
  });

  const deEval = plan.totalization.evaluations.find((e) => e.country === "DE");
  const usEval = plan.totalization.evaluations.find((e) => e.country === "US");
  const usDe = plan.totalization.matches.find((m) => m.agreementId === "US-DE");

  // 合并门槛只看协定合计门槛（10 年）：6 年不够，单国网格与协定卡片结论必须一致
  assert.equal(deEval.combinedYears, 6);
  assert.equal(deEval.combinedMinYears, 10, "单国评估应引用协定的合计门槛，而不是本国独立门槛 5 年");
  assert.equal(deEval.standaloneQualified, false);
  assert.equal(deEval.agreementEligible, false);
  assert.equal(deEval.canTotalize, false);
  assert.equal(deEval.qualified, false);
  assert.equal(usDe.eligibleByTotalization, false, "协定卡片同样判定未达门槛");

  assert.equal(usEval.standaloneQualified, false);
  assert.equal(usEval.canTotalize, false);
  assert.equal(usEval.combinedYears, 6);
  assert.equal(usEval.qualified, false);

  assert.ok(plan.totalization.notices.some((n) => n.includes("10 年")));
});

test("跨国社保协定：两国均达到独立领取门槛时触发双边待遇分别计发提示", () => {
  const plan = calculatePensionPlan({
    segments: [
      { profileKey: "DE_DRV_2026", startYear: 2026, endYear: 2031, monthlySalary: 4500, wageGrowthRate: 0 }, // DE 6 年（>=5 年）
      { profileKey: "US_SSA_2026", startYear: 2032, endYear: 2042, monthlySalary: 9000, wageGrowthRate: 0 }  // US 11 年（>=10 年）
    ],
    policyConfig,
    currentAge: 30,
    retireAge: 67,
    inflationRatePercent: 0,
    displayCurrency: "CNY",
    ratesToCNY: fxConfig.ratesToCNY
  });

  const deEval = plan.totalization.evaluations.find((e) => e.country === "DE");
  const usEval = plan.totalization.evaluations.find((e) => e.country === "US");

  assert.equal(deEval.standaloneQualified, true);
  assert.equal(usEval.standaloneQualified, true);
  assert.ok(plan.totalization.notices.some((n) => n.includes("双边/多边待遇提示")));
});

test("规则完整性：rules/policies.json 每个 profile 应包含合法的 strategyId、currency 与 params", () => {
  const profiles = policyConfig.profiles;
  assert.ok(profiles && typeof profiles === "object", "profiles 应为非空对象");

  const entries = Object.entries(profiles);
  assert.ok(entries.length > 0, "profiles 至少应包含一个政策配置");

  for (const [profileKey, profile] of entries) {
    assert.ok(
      profile && typeof profile === "object",
      `${profileKey} 应为对象`
    );
    assert.ok(
      typeof profile.strategyId === "string" && profile.strategyId.trim().length > 0,
      `${profileKey} 缺少非空字符串字段 strategyId`
    );
    assert.ok(
      Object.prototype.hasOwnProperty.call(STRATEGIES, profile.strategyId),
      `${profileKey} 的 strategyId（${profile.strategyId}）未在 STRATEGIES 中注册`
    );
    assert.ok(
      typeof profile.currency === "string" && profile.currency.trim().length > 0,
      `${profileKey} 缺少非空字符串字段 currency`
    );
    assert.ok(
      profile.params && typeof profile.params === "object" && !Array.isArray(profile.params),
      `${profileKey} 缺少对象字段 params`
    );
  }
});

test("CN_GZ_2026 与 CN_SZ_2026：2026.7 基数上下限（5,521 / 27,603）截断与计发基数差异校验", () => {
  const ctx = { retireAge: 60, divisorMap: policyConfig.divisorByRetireAge };
  const gzProf = policyConfig.profiles.CN_GZ_2026;
  const szProf = policyConfig.profiles.CN_SZ_2026;

  // 低于下限 5,521 应按 5,521 计算
  const gzLow = runStrategy(
    "TWO_PILLAR_CN",
    { startYear: 2026, endYear: 2026, monthlySalary: 3000, wageGrowthRate: 0 },
    gzProf,
    ctx
  );
  const gzAtMin = runStrategy(
    "TWO_PILLAR_CN",
    { startYear: 2026, endYear: 2026, monthlySalary: 5521, wageGrowthRate: 0 },
    gzProf,
    ctx
  );
  approxEqual(gzLow.monthly, gzAtMin.monthly, 1e-6, "广州低于 5,521 元应按 5,521 元截断");

  // 高于上限 27,603 应按 27,603 计算
  const szHigh = runStrategy(
    "TWO_PILLAR_CN",
    { startYear: 2026, endYear: 2026, monthlySalary: 60000, wageGrowthRate: 0 },
    szProf,
    ctx
  );
  const szAtMax = runStrategy(
    "TWO_PILLAR_CN",
    { startYear: 2026, endYear: 2026, monthlySalary: 27603, wageGrowthRate: 0 },
    szProf,
    ctx
  );
  approxEqual(szHigh.monthly, szAtMax.monthly, 1e-6, "深圳高于 27,603 元应按 27,603 元截断");

  // 相同参保条件下，深圳计发基数（11,293）高于广州（9,493），估算月领应更高
  const gzNormal = runStrategy(
    "TWO_PILLAR_CN",
    { startYear: 2026, endYear: 2035, monthlySalary: 12000, wageGrowthRate: 0 },
    gzProf,
    ctx
  );
  const szNormal = runStrategy(
    "TWO_PILLAR_CN",
    { startYear: 2026, endYear: 2035, monthlySalary: 12000, wageGrowthRate: 0 },
    szProf,
    ctx
  );
  assert.ok(szNormal.monthly > gzNormal.monthly, "同条件深圳计发基数更高，月领应大于广州");
});

test("UK_STATE_PENSION_2026：不足 10 年、按比例折算与满 35 年封顶校验", () => {
  const ukProf = policyConfig.profiles.UK_STATE_PENSION_2026;
  const ctx = { retireAge: 67, divisorMap: policyConfig.divisorByRetireAge };

  const under10 = runStrategy(
    "UK_STATE_PENSION_2026",
    { startYear: 2026, endYear: 2033, monthlySalary: 3000, wageGrowthRate: 0 }, // 8 年 < 10 年
    ukProf,
    ctx
  );
  assert.equal(under10.years, 8);
  assert.equal(under10.monthly, 0);

  const full35 = runStrategy(
    "UK_STATE_PENSION_2026",
    { startYear: 2026, endYear: 2060, monthlySalary: 3000, wageGrowthRate: 0 }, // 35 年
    ukProf,
    ctx
  );
  const over35 = runStrategy(
    "UK_STATE_PENSION_2026",
    { startYear: 2026, endYear: 2065, monthlySalary: 3000, wageGrowthRate: 0 }, // 40 年应封顶于 35 年
    ukProf,
    ctx
  );

  const expectedFullMonthly = (241.3 * 52) / 12;
  approxEqual(full35.monthly, expectedFullMonthly, 1e-6, "满 35 年应按 £241.30/周折算全额月领");
  approxEqual(over35.monthly, expectedFullMonthly, 1e-6, "超过 35 年应封顶于全额月领");
});

test("币种配置一致性：rules/policies.json 每个 profile 的 currency 应存在于 rules/fx-defaults.json", () => {
  const profiles = policyConfig.profiles || {};
  const ratesToCNY = fxConfig.ratesToCNY || {};

  assert.ok(Object.keys(profiles).length > 0, "profiles 应为非空对象");
  assert.ok(Object.keys(ratesToCNY).length > 0, "fx-defaults.json 的 ratesToCNY 应为非空对象");

  for (const [profileKey, profile] of Object.entries(profiles)) {
    const currency = profile?.currency;
    assert.ok(
      typeof currency === "string" && currency.trim().length > 0,
      `${profileKey} 缺少有效的 currency 字段`
    );
    assert.ok(
      Object.prototype.hasOwnProperty.call(ratesToCNY, currency),
      `${profileKey} 使用的币种 ${currency} 未在 rules/fx-defaults.json 的 ratesToCNY 中配置`
    );
    assert.ok(
      typeof ratesToCNY[currency] === "number" && Number.isFinite(ratesToCNY[currency]) && ratesToCNY[currency] > 0,
      `币种 ${currency} 在 rules/fx-defaults.json 中的汇率应为正数，实际为 ${ratesToCNY[currency]}`
    );
  }
});

test("时间轴检测：相邻分段无重叠无缺口时应无时间轴告警", () => {
  const plan = calculatePensionPlan({
    segments: [
      { profileKey: "CN_SH_2026", startYear: 2020, endYear: 2025, monthlySalary: 15000, wageGrowthRate: 0 },
      { profileKey: "CN_SZ_2026", startYear: 2026, endYear: 2030, monthlySalary: 18000, wageGrowthRate: 0 }
    ],
    policyConfig,
    currentAge: 32,
    retireAge: 63,
    inflationRatePercent: 0,
    displayCurrency: "CNY",
    ratesToCNY: fxConfig.ratesToCNY
  });

  assert.equal(plan.timelineIssues.overlaps.length, 0);
  assert.equal(plan.timelineIssues.gaps.length, 0);
  assert.equal(plan.timelineIssues.notices.length, 0);
});

test("时间轴检测：存在时间段重叠或跨年缺口时应返回对应提示信息", () => {
  const plan = calculatePensionPlan({
    segments: [
      { profileKey: "CN_SH_2026", startYear: 2020, endYear: 2024, monthlySalary: 15000, wageGrowthRate: 0 },
      { profileKey: "SG_CPF_2026_FRS", startYear: 2024, endYear: 2026, monthlySalary: 7000, wageGrowthRate: 0 }, // 2024 年重叠
      { profileKey: "DE_DRV_2026", startYear: 2029, endYear: 2032, monthlySalary: 4500, wageGrowthRate: 0 } // 2027-2028 为 2 年缺口
    ],
    policyConfig,
    currentAge: 35,
    retireAge: 67,
    inflationRatePercent: 0,
    displayCurrency: "CNY",
    ratesToCNY: fxConfig.ratesToCNY
  });

  assert.equal(plan.timelineIssues.overlaps.length, 1);
  assert.equal(plan.timelineIssues.overlaps[0].overlapStart, 2024);
  assert.equal(plan.timelineIssues.overlaps[0].overlapEnd, 2024);

  assert.equal(plan.timelineIssues.gaps.length, 1);
  assert.equal(plan.timelineIssues.gaps[0].gapStart, 2027);
  assert.equal(plan.timelineIssues.gaps[0].gapEnd, 2028);
  assert.equal(plan.timelineIssues.gaps[0].gapYears, 2);

  assert.ok(plan.warnings.some((w) => w.includes("时间段重叠提示")));
  assert.ok(plan.warnings.some((w) => w.includes("跨年缺口提示")));
});
test("规则完整性校验：所有 policy profile 的 strategyId 均已注册且起止年份有效", () => {
  const profiles = policyConfig.profiles || {};
  const keys = Object.keys(profiles);
  assert.ok(keys.length > 0, "profiles 应为非空对象");

  for (const [key, profile] of Object.entries(profiles)) {
    assert.ok(
      typeof profile.strategyId === "string" && profile.strategyId.trim().length > 0,
      `${key} 缺少有效的 strategyId`
    );
    assert.ok(
      Object.prototype.hasOwnProperty.call(STRATEGIES, profile.strategyId) &&
        typeof STRATEGIES[profile.strategyId] === "function",
      `${key} 的 strategyId "${profile.strategyId}" 未在 STRATEGIES 中注册`
    );

    const fromYear = Number(profile.effectiveFromYear);
    const toYear = Number(profile.effectiveToYear);
    assert.ok(
      Number.isInteger(fromYear) && Number.isInteger(toYear),
      `${key} 的 effectiveFromYear (${profile.effectiveFromYear}) 与 effectiveToYear (${profile.effectiveToYear}) 应为整数年份`
    );
    assert.ok(
      fromYear <= toYear,
      `${key} 的生效起止年份无效：effectiveFromYear (${fromYear}) 大于 effectiveToYear (${toYear})`
    );

    // 校验生效区间内边界年份不触发有效期告警
    const resolved = resolvePolicyProfile(key, profiles);
    const inRange = checkYearCoverage(fromYear, toYear, resolved);
    assert.equal(inRange.warning, null, `${key} 在有效区间 [${fromYear}, ${toYear}] 内不应产生告警`);

    // 校验超出有效区间时能正确返回有效期提示
    const beforeRange = checkYearCoverage(fromYear - 1, fromYear, resolved);
    assert.ok(
      typeof beforeRange.warning === "string" && beforeRange.warning.length > 0,
      `${key} 早于生效年份 ${fromYear} 时应返回告警`
    );

    const afterRange = checkYearCoverage(toYear, toYear + 1, resolved);
    assert.ok(
      typeof afterRange.warning === "string" && afterRange.warning.length > 0,
      `${key} 晚于截止年份 ${toYear} 时应返回告警`
    );
  }
});

test("新加坡 2026 CPF 档位：BRS < FRS < ERS 且月领测算随退休存款档位递增", () => {
  const brsProfile = policyConfig.profiles.SG_CPF_2026_BRS;
  const frsProfile = policyConfig.profiles.SG_CPF_2026_FRS;
  const ersProfile = policyConfig.profiles.SG_CPF_2026_ERS;

  assert.ok(brsProfile, "应存在 SG_CPF_2026_BRS");
  assert.ok(ersProfile, "应存在 SG_CPF_2026_ERS");
  assert.equal(brsProfile.retirementSum ?? brsProfile.params.targetRetirementSum, 110200);
  assert.equal(ersProfile.retirementSum ?? ersProfile.params.targetRetirementSum, 440800);
  assert.ok(brsProfile.params.targetRetirementSum < frsProfile.params.targetRetirementSum);
  assert.ok(frsProfile.params.targetRetirementSum < ersProfile.params.targetRetirementSum);

  const baseInput = {
    currentAge: 35,
    retireAge: 65,
    inflationRatePercent: 0,
    displayCurrency: "SGD",
    ratesToCNY: fxConfig.ratesToCNY
  };

  const build = (profileKey) =>
    calculatePensionPlan({
      ...baseInput,
      policyConfig,
      segments: [
        { profileKey, startYear: 2026, endYear: 2035, monthlySalary: 8000, wageGrowthRate: 0 }
      ]
    });

  const planBrs = build("SG_CPF_2026_BRS");
  const planFrs = build("SG_CPF_2026_FRS");
  const planErs = build("SG_CPF_2026_ERS");

  assert.ok(planBrs.totalDisplayMonthly < planFrs.totalDisplayMonthly);
  assert.ok(planFrs.totalDisplayMonthly < planErs.totalDisplayMonthly);

  // BRS 上限为 FRS 的一半（S$890），FRS 封顶于 S$1,780，ERS 按实际积累（S$2,713.61）测算
  approxEqual(planBrs.items[0].nativeMonthly, 890, 1e-6, "BRS 档位月领应为 FRS 参考月领的一半");
  approxEqual(planFrs.items[0].nativeMonthly, 1780, 1e-6, "FRS 档位月领不应超过 FRS 参考月领");
  approxEqual(planErs.items[0].nativeMonthly, (336000 / 220400) * 1780, 1e-6, "ERS 档位应按实际积累测算");
});

test("北京 2026 规则：基数上下限配置完整且可正常参与测算", () => {
  const bj = policyConfig.profiles.CN_BJ_2026;
  assert.ok(bj, "应存在 CN_BJ_2026");
  assert.equal(bj.country, "CN");
  assert.equal(bj.currency, "CNY");
  assert.equal(bj.params.minBase, 7270);
  assert.equal(bj.params.maxBase, 36348);
  assert.ok(bj.params.maxBase > bj.params.minBase);

  const plan = calculatePensionPlan({
    segments: [
      { profileKey: "CN_BJ_2026", startYear: 2026, endYear: 2030, monthlySalary: 20000, wageGrowthRate: 0 }
    ],
    policyConfig,
    currentAge: 35,
    retireAge: 63,
    inflationRatePercent: 0,
    displayCurrency: "CNY",
    ratesToCNY: fxConfig.ratesToCNY
  });

  assert.equal(plan.items.length, 1);
  assert.equal(plan.items[0].country, "CN");
  assert.equal(plan.items[0].years, 5);
  assert.ok(plan.totalDisplayMonthly > 0);
});

test("东京 2026 规则：厚生年金配置完整且高薪上限截断生效", () => {
  const tokyo = policyConfig.profiles.JP_TOKYO_KOSEI_2026;
  assert.ok(tokyo, "应存在 JP_TOKYO_KOSEI_2026");
  assert.equal(tokyo.country, "JP");
  assert.equal(tokyo.currency, "JPY");
  assert.equal(tokyo.params.standardRemunerationFloorMonthly, 88000);
  assert.equal(tokyo.params.standardRemunerationCapMonthly, 650000);
  approxEqual(tokyo.params.contributionRateTotal, 0.183, 1e-9, "厚生年金总费率应为 18.3%");

  const baseInput = {
    policyConfig,
    currentAge: 35,
    retireAge: 65,
    inflationRatePercent: 0,
    displayCurrency: "JPY",
    ratesToCNY: fxConfig.ratesToCNY
  };

  const normalPlan = calculatePensionPlan({
    ...baseInput,
    segments: [
      { profileKey: "JP_TOKYO_KOSEI_2026", startYear: 2026, endYear: 2030, monthlySalary: 500000, wageGrowthRate: 0 }
    ]
  });

  const cappedPlan = calculatePensionPlan({
    ...baseInput,
    segments: [
      { profileKey: "JP_TOKYO_KOSEI_2026", startYear: 2026, endYear: 2030, monthlySalary: 1200000, wageGrowthRate: 0 }
    ]
  });

  assert.ok(normalPlan.totalDisplayMonthly > 0);
  assert.ok(cappedPlan.totalDisplayMonthly > normalPlan.totalDisplayMonthly);

  // 月薪 1,200,000 与月薪 650,000 应完全等价（标准报酬月额封顶）
  const atCapPlan = calculatePensionPlan({
    ...baseInput,
    segments: [
      { profileKey: "JP_TOKYO_KOSEI_2026", startYear: 2026, endYear: 2030, monthlySalary: 650000, wageGrowthRate: 0 }
    ]
  });
  approxEqual(
    cappedPlan.items[0].nativeMonthly,
    atCapPlan.items[0].nativeMonthly,
    1e-6,
    "超过 650,000 日元的部分应被截断"
  );
});

test("极端输入：零薪资与负薪资均按基数下限兜底，且不产生金额异常", () => {
  const input = {
    policyConfig,
    currentAge: 35,
    retireAge: 63,
    inflationRatePercent: 0,
    displayCurrency: "CNY",
    ratesToCNY: fxConfig.ratesToCNY
  };
  const zero = calculatePensionPlan({
    ...input,
    segments: [{ profileKey: "CN_SH_2026", startYear: 2026, endYear: 2026, monthlySalary: 0, wageGrowthRate: 0 }]
  });
  const negative = calculatePensionPlan({
    ...input,
    segments: [{ profileKey: "CN_SH_2026", startYear: 2026, endYear: 2026, monthlySalary: -5000, wageGrowthRate: 0 }]
  });

  assert.equal(zero.totalYears, 1);
  assert.ok(zero.totalDisplayMonthly > 0);
  // 现状：负薪资被 minBase 静默兜底，与 0 薪资结果完全一致，没有告警
  assert.equal(negative.totalDisplayMonthly, zero.totalDisplayMonthly);
  assert.equal(negative.warnings.length, 0);
});

test("极端输入：起止年份倒置时应计 0 年并给出告警，空分段应安全返回零值", () => {
  const input = {
    policyConfig,
    currentAge: 35,
    retireAge: 63,
    inflationRatePercent: 0,
    displayCurrency: "CNY",
    ratesToCNY: fxConfig.ratesToCNY
  };
  const reversed = calculatePensionPlan({
    ...input,
    segments: [{ profileKey: "CN_SH_2026", startYear: 2030, endYear: 2026, monthlySalary: 10000, wageGrowthRate: 0 }]
  });
  assert.equal(reversed.totalYears, 0);
  assert.equal(reversed.totalDisplayMonthly, 0);
  assert.equal(Number.isNaN(reversed.totalDisplayMonthly), false);
  assert.equal(Number.isFinite(reversed.presentValueMonthly), true, "倒置区间不应把现值算成 NaN");
  assert.ok(reversed.warnings.some((w) => w.includes("起止年份无效")));

  const empty = calculatePensionPlan({ ...input, segments: [] });
  assert.equal(empty.totalYears, 0);
  assert.equal(empty.totalDisplayMonthly, 0);
  assert.equal(empty.items.length, 0);
  assert.equal(Number.isNaN(empty.totalDisplayMonthly), false);
  assert.equal(Number.isFinite(empty.presentValueMonthly), true, "空分段应返回有限的零值而不是 NaN");
});

test("极端输入：缺失币种汇率时应跳过该段折算、给出告警且不静默按 1:1 计入", () => {
  const jpOnly = calculatePensionPlan({
    policyConfig,
    segments: [{ profileKey: "JP_KOSEI_2026", startYear: 2026, endYear: 2026, monthlySalary: 300000, wageGrowthRate: 0 }],
    currentAge: 35,
    retireAge: 65,
    inflationRatePercent: 0,
    displayCurrency: "CNY",
    ratesToCNY: { CNY: 1 } // 故意不含 JPY
  });

  // 300000 × 5.481‰ × 12 个月 / 12 = 1644.3 JPY，原币金额保留
  assert.equal(Number(jpOnly.items[0].nativeMonthly.toFixed(2)), 1644.3);
  assert.equal(Number.isFinite(jpOnly.items[0].nativeMonthly), true, "原币金额不应因缺汇率变成 NaN");
  // 不再静默当作 1644.3 CNY 计入合计
  assert.equal(jpOnly.items[0].displayMonthly, null);
  assert.equal(jpOnly.totalDisplayMonthly, 0);
  assert.equal(Number.isFinite(jpOnly.presentValueMonthly), true, "缺汇率不应让现值变成 NaN");
  assert.ok(jpOnly.warnings.some((w) => w.includes("缺少 JPY 币种汇率")));
  // 参保年限属于客观记录，仍应计入
  assert.equal(jpOnly.totalYears, 1);
});

test("极端输入：displayCurrency 自身缺汇率时，仅影响需要换算的段，同币种段仍计入", () => {
  const res = calculatePensionPlan({
    policyConfig,
    segments: [
      { profileKey: "JP_KOSEI_2026", startYear: 2026, endYear: 2026, monthlySalary: 300000, wageGrowthRate: 0 },
      { profileKey: "CN_SH_2026", startYear: 2026, endYear: 2026, monthlySalary: 18000, wageGrowthRate: 0 }
    ],
    currentAge: 35,
    retireAge: 65,
    inflationRatePercent: 0,
    displayCurrency: "CNY",
    ratesToCNY: { CNY: 1 }
  });

  assert.equal(res.items[0].displayMonthly, null);
  assert.ok(res.items[1].displayMonthly > 0);
  assert.equal(Number(res.totalDisplayMonthly.toFixed(2)), Number(res.items[1].displayMonthly.toFixed(2)));
  assert.equal(res.warnings.filter((w) => w.includes("缺少")).length, 1);
});

test("边界测试 - 零薪资：不应产生 NaN，原币与折现结果均为有限非负数", () => {
  const res = calculatePensionPlan({
    segments: [
      { profileKey: "CN_SH_2026", startYear: 2026, endYear: 2030, monthlySalary: 0, wageGrowthRate: 5 }
    ],
    policyConfig,
    currentAge: 35,
    retireAge: 63,
    inflationRatePercent: 2,
    displayCurrency: "CNY",
    ratesToCNY: fxConfig.ratesToCNY
  });

  assert.equal(Number.isNaN(res.totalDisplayMonthly), false);
  assert.equal(Number.isNaN(res.presentValueMonthly), false);
  assert.ok(res.totalDisplayMonthly >= 0);
  assert.ok(res.presentValueMonthly >= 0);
  assert.equal(res.totalYears, 5);
  // 工资增长率为正也不能把 0 薪资算成负数或 NaN
  assert.equal(Number.isFinite(res.items[0].nativeMonthly), true);
});

test("边界测试 - 超长年限：45 年跨度跨数十年缴费时数值应保持有限且年限正确", () => {
  const res = calculatePensionPlan({
    segments: [
      { profileKey: "US_SSA_2026", startYear: 2020, endYear: 2065, monthlySalary: 9500, wageGrowthRate: 3 }
    ],
    policyConfig,
    currentAge: 22,
    retireAge: 70,
    inflationRatePercent: 2.5,
    displayCurrency: "USD",
    ratesToCNY: fxConfig.ratesToCNY
  });

  assert.equal(Number.isFinite(res.totalDisplayMonthly), true);
  assert.equal(Number.isFinite(res.presentValueMonthly), true);
  assert.ok(res.totalYears >= 45);
  // 46 年缴费（2020-2065 含首尾）应远高于短年限方案，且折现后仍为正
  assert.ok(res.presentValueMonthly > 0);
  assert.ok(res.presentValueMonthly < res.totalDisplayMonthly);
});

test("政策边界切分接入 - 默认关闭时跨年经历保持单段，金额与既有口径一致", () => {
  const sourceSegments = [
    { id: "seg-cross-2027", profileKey: "CN_SH_2026", startYear: 2025, endYear: 2028, monthlySalary: 20000, wageGrowthRate: 0 }
  ];
  const snapshot = JSON.stringify(sourceSegments);

  const res = calculatePensionPlan({
    segments: sourceSegments,
    policyConfig,
    currentAge: 35,
    retireAge: 65,
    inflationRatePercent: 0,
    displayCurrency: "CNY",
    ratesToCNY: fxConfig.ratesToCNY
  });

  assertUnchanged(sourceSegments, snapshot, "原始分段不应被就地修改");
  assert.equal(res.items.length, 1, "默认不切分");
  assert.deepEqual([res.items[0].startYear, res.items[0].endYear], [2025, 2028]);
  assert.equal(res.totalYears, 4);
  assert.equal(Number(res.totalDisplayMonthly.toFixed(2)), 1470.7);
  // 未切分时也带上溯源字段，便于 UI 与报告统一处理
  assert.equal(res.workingSegments.length, 1);
  assert.equal(res.workingSegments[0].sourceSegmentId, "seg-cross-2027");
  assert.equal(res.items[0].sourceSegmentId, "seg-cross-2027");
  assert.equal(res.items[0].splitFromPolicyYear, null);
});

test("政策边界切分接入 - 显式开启时按政策生效年份切分参与测算，并保留溯源信息", () => {
  const sourceSegments = [
    { id: "seg-cross-2027", profileKey: "CN_SH_2026", startYear: 2025, endYear: 2028, monthlySalary: 20000, wageGrowthRate: 0 }
  ];
  const snapshot = JSON.stringify(sourceSegments);

  const res = calculatePensionPlan({
    segments: sourceSegments,
    policyConfig,
    currentAge: 35,
    retireAge: 65,
    inflationRatePercent: 0,
    displayCurrency: "CNY",
    ratesToCNY: fxConfig.ratesToCNY,
    autoSplitByPolicy: true
  });

  assertUnchanged(sourceSegments, snapshot, "原始分段不应被就地修改");
  assert.equal(Number.isNaN(res.totalDisplayMonthly), false);
  assert.equal(Number.isNaN(res.presentValueMonthly), false);
  assert.ok(Array.isArray(res.workingSegments));
  // CN_SH_2026 生效区间 2026-2026 → 边界 2026、2027，因此切成三段
  assert.deepEqual(
    res.workingSegments.map((seg) => [seg.startYear, seg.endYear]),
    [
      [2025, 2025],
      [2026, 2026],
      [2027, 2028]
    ]
  );
  assert.equal(res.totalYears, 4, "切分不应改变累计年限");
  assert.ok(
    res.workingSegments.every((seg) => seg.sourceSegmentId === "seg-cross-2027"),
    "所有子段都应指回原分段"
  );
  assert.equal(res.workingSegments[0].splitFromPolicyYear, undefined);
  assert.equal(res.workingSegments[1].splitFromPolicyYear, 2026);
  assert.equal(res.workingSegments[2].splitFromPolicyYear, 2027);
  // 已知缺陷：切分会重置工资增长与记账复利，金额随之下降（详见 README 已知限制）
  assert.equal(Number(res.totalDisplayMonthly.toFixed(2)), 1440.62);
  assert.ok(res.totalDisplayMonthly < 1470.7, "切分后金额下降属于已知缺陷，不应被当成等值操作");
});

test("prepareCalculationSegments - 不修改入参、补齐溯源字段，空输入返回空数组", () => {
  const source = [
    { id: "a", profileKey: "CN_SH_2026", startYear: 2022, endYear: 2028, monthlySalary: 10000, wageGrowthRate: 0 },
    { id: "b", profileKey: "CN_SH_2026", startYear: 2029, endYear: 2030, monthlySalary: 12000, wageGrowthRate: 0, sourceSegmentId: "origin-b" }
  ];
  const snapshot = JSON.stringify(source);

  const plain = prepareCalculationSegments(source, policyConfig);
  assertUnchanged(source, snapshot);
  assert.equal(plain.length, 2);
  assert.equal(plain[0].sourceSegmentId, "a");
  assert.equal(plain[1].sourceSegmentId, "origin-b", "已有的溯源字段应保留");
  assert.notStrictEqual(plain[0], source[0]);

  const split = prepareCalculationSegments(source, policyConfig, { autoSplitByPolicy: true });
  assert.ok(split.length > 2, "开启后应切分出更多子段");
  assertUnchanged(source, snapshot);
  assert.ok(split.every((seg) => typeof seg.sourceSegmentId === "string"));

  assert.deepEqual(prepareCalculationSegments([], policyConfig), []);
  assert.deepEqual(prepareCalculationSegments(null, policyConfig), []);
  // 没有规则配置时开启开关也不应报错
  assert.equal(prepareCalculationSegments(source, null, { autoSplitByPolicy: true }).length, 2);
});

test("切分后时间轴 - 连续经历跨多个边界切分不应新增缺口或重叠", () => {
  const res = calculatePensionPlan({
    segments: [{ id: "c", profileKey: "CN_SH_2026", startYear: 2020, endYear: 2032, monthlySalary: 20000, wageGrowthRate: 0 }],
    policyConfig,
    currentAge: 35,
    retireAge: 65,
    inflationRatePercent: 0,
    displayCurrency: "CNY",
    ratesToCNY: fxConfig.ratesToCNY,
    autoSplitByPolicy: true
  });

  assert.deepEqual(
    res.workingSegments.map((seg) => [seg.startYear, seg.endYear]),
    [
      [2020, 2025],
      [2026, 2026],
      [2027, 2032]
    ]
  );
  assert.equal(res.timelineIssues.gaps.length, 0, "切分不应制造缺口");
  assert.equal(res.timelineIssues.overlaps.length, 0, "切分不应制造重叠");
  assert.equal(res.totalYears, 13, "总年限应等于原区间长度");
});

test("切分后时间轴 - 原始经历自带缺口时仍精确报告该缺口，不被切分填平也不新增重叠", () => {
  const res = calculatePensionPlan({
    segments: [
      { id: "g1", profileKey: "CN_SH_2026", startYear: 2020, endYear: 2028, monthlySalary: 20000, wageGrowthRate: 0 },
      { id: "g2", profileKey: "CN_SH_2026", startYear: 2031, endYear: 2033, monthlySalary: 20000, wageGrowthRate: 0 }
    ],
    policyConfig,
    currentAge: 35,
    retireAge: 65,
    inflationRatePercent: 0,
    displayCurrency: "CNY",
    ratesToCNY: fxConfig.ratesToCNY,
    autoSplitByPolicy: true
  });

  assert.equal(res.workingSegments.length, 4, "第一段被切成三段，第二段不跨越边界");
  assert.equal(res.timelineIssues.gaps.length, 1, "原有缺口应保留且只有一处");
  assert.deepEqual(
    [res.timelineIssues.gaps[0].gapStart, res.timelineIssues.gaps[0].gapEnd],
    [2029, 2030],
    "缺口应仍为 2029-2030，切分不得吞掉或扩宽它"
  );
  assert.equal(res.timelineIssues.overlaps.length, 0);
  assert.equal(res.totalYears, 12, "缺口年份不计入年限");
});

test("切分后时间轴 - 原始经历自带重叠时重叠仍被检出，且不因切分而扩大", () => {
  const res = calculatePensionPlan({
    segments: [
      { id: "o1", profileKey: "CN_SH_2026", startYear: 2023, endYear: 2025, monthlySalary: 20000, wageGrowthRate: 0 },
      { id: "o2", profileKey: "CN_SH_2026", startYear: 2024, endYear: 2027, monthlySalary: 20000, wageGrowthRate: 0 }
    ],
    policyConfig,
    currentAge: 35,
    retireAge: 65,
    inflationRatePercent: 0,
    displayCurrency: "CNY",
    ratesToCNY: fxConfig.ratesToCNY,
    autoSplitByPolicy: true
  });

  assert.deepEqual(
    res.workingSegments.map((seg) => [seg.startYear, seg.endYear]),
    [
      [2023, 2025],
      [2024, 2025],
      [2026, 2026],
      [2027, 2027]
    ]
  );
  assert.equal(res.timelineIssues.overlaps.length, 1);
  assert.deepEqual(
    [res.timelineIssues.overlaps[0].overlapStart, res.timelineIssues.overlaps[0].overlapEnd],
    [2024, 2025],
    "重叠区间应保持原样"
  );
  assert.equal(res.timelineIssues.gaps.length, 0, "切分不应把重叠的相邻段变成缺口");
});

test("政策边界切分与时间轴校验 - 连续跨年切分后 gaps 与 overlaps 均为空且提醒不增", () => {
  const segments = [
    { id: "seg-continuous-split", profileKey: "CN_SH_2026", startYear: 2024, endYear: 2030, monthlySalary: 22000, wageGrowthRate: 3 }
  ];
  const snapshot = JSON.stringify(segments);

  const res = calculatePensionPlan({
    segments,
    policyConfig,
    currentAge: 34,
    retireAge: 65,
    inflationRatePercent: 2,
    displayCurrency: "CNY",
    ratesToCNY: fxConfig.ratesToCNY,
    autoSplitByPolicy: true
  });

  assertUnchanged(segments, snapshot, "原分段不应被就地修改");
  assert.deepEqual(
    res.workingSegments.map((seg) => [seg.startYear, seg.endYear]),
    [
      [2024, 2025],
      [2026, 2026],
      [2027, 2030]
    ],
    "确实发生了切分，否则下面的断言会空过"
  );
  assert.equal(res.timelineIssues.gaps.length, 0, "连续跨年切分后不应出现时间轴缺口");
  assert.equal(res.timelineIssues.overlaps.length, 0, "连续跨年切分后不应出现时间段重叠");
  assert.equal(res.timelineIssues.notices.length, 0, "两类问题都不存在时也不应产生提醒文案");
  assert.equal(res.totalYears, 7, "切分不改变总年限");
  assert.equal(Number.isFinite(res.totalDisplayMonthly), true);
});

test("政策边界切分与时间轴校验 - 既有缺口叠加跨年切分时缺口计数不变、重叠仍为零", () => {
  // 2024-2027 跨越 2026 边界被切分；2028 为缺口年；2029-2031 恢复
  const segments = [
    { id: "seg-before-gap", profileKey: "CN_SH_2026", startYear: 2024, endYear: 2027, monthlySalary: 20000, wageGrowthRate: 2 },
    { id: "seg-after-gap", profileKey: "CN_SH_2026", startYear: 2029, endYear: 2031, monthlySalary: 24000, wageGrowthRate: 2 }
  ];

  const off = calculatePensionPlan({
    segments,
    policyConfig,
    currentAge: 35,
    retireAge: 65,
    inflationRatePercent: 2,
    displayCurrency: "CNY",
    ratesToCNY: fxConfig.ratesToCNY
  });
  const on = calculatePensionPlan({
    segments,
    policyConfig,
    currentAge: 35,
    retireAge: 65,
    inflationRatePercent: 2,
    displayCurrency: "CNY",
    ratesToCNY: fxConfig.ratesToCNY,
    autoSplitByPolicy: true
  });

  assert.equal(on.workingSegments.length, 4, "第一段应被切成三段，第二段不跨越边界");
  assert.equal(on.timelineIssues.gaps.length, 1, "切分后应保留原有的 1 处时间轴缺口（2028 年）");
  assert.deepEqual(
    [on.timelineIssues.gaps[0].gapStart, on.timelineIssues.gaps[0].gapEnd],
    [2028, 2028],
    "缺口应精确为 2028 这一年，既不被填平也不被扩宽"
  );
  assert.equal(on.timelineIssues.overlaps.length, 0, "切分后不应新增时间段重叠");

  // 切分前后诊断结论一致：只比区间与条数，序号会随切分改变（见下一条测试）
  const shape = (issues) => ({
    gaps: issues.gaps.map((g) => [g.gapStart, g.gapEnd]),
    overlaps: issues.overlaps.map((o) => [o.overlapStart, o.overlapEnd])
  });
  assert.deepEqual(shape(on.timelineIssues), shape(off.timelineIssues), "切分不应改变缺口/重叠的区间");
  assert.equal(on.timelineIssues.notices.length, off.timelineIssues.notices.length);
  assert.equal(on.totalYears, off.totalYears, "切分不应改变累计年限");
});

test("政策边界切分与时间轴校验 - 切分后 gaps 的分段序号指向 workingSegments，与原始分段序号不一致", () => {
  const segments = [
    { id: "seg-before-gap", profileKey: "CN_SH_2026", startYear: 2024, endYear: 2027, monthlySalary: 20000, wageGrowthRate: 2 },
    { id: "seg-after-gap", profileKey: "CN_SH_2026", startYear: 2029, endYear: 2031, monthlySalary: 24000, wageGrowthRate: 2 }
  ];
  const base = {
    segments,
    policyConfig,
    currentAge: 35,
    retireAge: 65,
    inflationRatePercent: 2,
    displayCurrency: "CNY",
    ratesToCNY: fxConfig.ratesToCNY
  };

  const off = calculatePensionPlan(base);
  const on = calculatePensionPlan({ ...base, autoSplitByPolicy: true });

  // 未切分：缺口发生在第 1 段与第 2 段之间，序号与用户看到的分段一致
  assert.equal(off.timelineIssues.gaps[0].firstSegment, 1);
  assert.equal(off.timelineIssues.gaps[0].secondSegment, 2);
  // 切分后：第一段被拆成三段，缺口变成第 3 段与第 4 段之间——序号指向 workingSegments 而非用户的分段列表
  assert.equal(on.timelineIssues.gaps[0].firstSegment, 3);
  assert.equal(on.timelineIssues.gaps[0].secondSegment, 4);
  assert.equal(on.workingSegments.length, 4);
  assert.equal(segments.length, 2, "原始分段仍是 2 段");
  // 结论：开启切分后，告警里的「第 N 段」与定位按钮指向的是切分后的序号，
  // 若直接接到当前按 segments 渲染的 UI 上会定位到错误行，接线前需要映射回 sourceSegmentId。
});

test("政策边界切分与时间轴校验 - 三种时间轴形态在切分前后诊断结论均一致", () => {
  const scenarios = {
    连续: [{ id: "c", profileKey: "CN_SH_2026", startYear: 2020, endYear: 2032, monthlySalary: 20000, wageGrowthRate: 0 }],
    缺口: [
      { id: "g1", profileKey: "CN_SH_2026", startYear: 2020, endYear: 2028, monthlySalary: 20000, wageGrowthRate: 0 },
      { id: "g2", profileKey: "CN_SH_2026", startYear: 2031, endYear: 2033, monthlySalary: 20000, wageGrowthRate: 0 }
    ],
    重叠: [
      { id: "o1", profileKey: "CN_SH_2026", startYear: 2023, endYear: 2025, monthlySalary: 20000, wageGrowthRate: 0 },
      { id: "o2", profileKey: "CN_SH_2026", startYear: 2024, endYear: 2027, monthlySalary: 20000, wageGrowthRate: 0 }
    ]
  };

  for (const [name, segments] of Object.entries(scenarios)) {
    const base = {
      segments,
      policyConfig,
      currentAge: 35,
      retireAge: 65,
      inflationRatePercent: 0,
      displayCurrency: "CNY",
      ratesToCNY: fxConfig.ratesToCNY
    };
    const off = calculatePensionPlan(base);
    const on = calculatePensionPlan({ ...base, autoSplitByPolicy: true });

    assert.deepEqual(
      on.timelineIssues.gaps.map((g) => [g.gapStart, g.gapEnd]),
      off.timelineIssues.gaps.map((g) => [g.gapStart, g.gapEnd]),
      `${name}：缺口区间不应因切分而变化`
    );
    assert.deepEqual(
      on.timelineIssues.overlaps.map((o) => [o.overlapStart, o.overlapEnd]),
      off.timelineIssues.overlaps.map((o) => [o.overlapStart, o.overlapEnd]),
      `${name}：重叠区间不应因切分而变化`
    );
    assert.equal(on.timelineIssues.notices.length, off.timelineIssues.notices.length, `${name}：通知条数应一致`);
    assert.ok(on.workingSegments.length >= off.workingSegments.length, `${name}：切分只能细分不能合并`);
  }
});

test("边界测试 - 已退休或超龄（currentAge >= retireAge）时折现年数为 0，现值等于名义月领", () => {
  const segments = [
    { id: "seg-cn-retired", profileKey: "CN_SH_2026", startYear: 2020, endYear: 2030, monthlySalary: 20000, wageGrowthRate: 0 }
  ];
  const base = { segments, policyConfig, currentAge: 68, retireAge: 65, inflationRatePercent: 2, displayCurrency: "CNY", ratesToCNY: fxConfig.ratesToCNY };

  const res = calculatePensionPlan(base);

  assert.equal(res.yearsToRetire, 0, "已超龄时距退休年数应夹到 0，不应为负数");
  assert.equal(Number.isFinite(res.totalDisplayMonthly), true);
  assert.equal(res.presentValueMonthly, res.totalDisplayMonthly, "折现年数为 0 时现值应等于名义值");
  assert.ok(res.presentValueMonthly > 0);

  // 通胀率再高也不能把现值变成 0、负数或 NaN
  const withHighInflation = calculatePensionPlan({ ...base, inflationRatePercent: 50 });
  assert.equal(withHighInflation.yearsToRetire, 0);
  assert.equal(withHighInflation.presentValueMonthly, withHighInflation.totalDisplayMonthly);

  // 同年龄、正常退休年龄（65）时折现年数仍为正，说明夹 0 只发生在超龄场景
  const normal = calculatePensionPlan({ ...base, currentAge: 40 });
  assert.equal(normal.yearsToRetire, 25);
  assert.ok(normal.presentValueMonthly < normal.totalDisplayMonthly);
});

test("边界测试 - 单年分段（startYear === endYear）按 1 年计，且不产生 NaN", () => {
  const singleYear = calculatePensionPlan({
    segments: [{ id: "seg-one-year", profileKey: "CN_SH_2026", startYear: 2026, endYear: 2026, monthlySalary: 20000, wageGrowthRate: 0 }],
    policyConfig,
    currentAge: 35,
    retireAge: 65,
    inflationRatePercent: 0,
    displayCurrency: "CNY",
    ratesToCNY: fxConfig.ratesToCNY
  });

  assert.equal(singleYear.totalYears, 1, "单年分段应计 1 年而不是 0 年");
  assert.equal(singleYear.items[0].years, 1);
  assert.equal(Math.round(singleYear.items[0].nativeMonthly * 100) / 100, 358.69);
  assert.equal(singleYear.presentValueMonthly, singleYear.totalDisplayMonthly, "0 通胀时现值等于名义值");

  // 相邻两个单年分段累计 2 年，且不产生时间轴告警
  const twoYears = calculatePensionPlan({
    segments: [
      { id: "seg-2026", profileKey: "CN_SH_2026", startYear: 2026, endYear: 2026, monthlySalary: 20000, wageGrowthRate: 0 },
      { id: "seg-2027", profileKey: "CN_SH_2026", startYear: 2027, endYear: 2027, monthlySalary: 20000, wageGrowthRate: 0 }
    ],
    policyConfig,
    currentAge: 35,
    retireAge: 65,
    inflationRatePercent: 0,
    displayCurrency: "CNY",
    ratesToCNY: fxConfig.ratesToCNY
  });
  assert.equal(twoYears.totalYears, 2);
  assert.equal(twoYears.timelineIssues.gaps.length, 0);
  assert.equal(twoYears.timelineIssues.overlaps.length, 0);
});

test("边界测试 - 高通胀（8%）叠加跨币种时逐段换算与折现口径应严格一致", () => {
  const segments = [
    { id: "seg-us", profileKey: "US_SSA_2026", startYear: 2020, endYear: 2023, monthlySalary: 3000, wageGrowthRate: 2 },
    { id: "seg-de", profileKey: "DE_DRV_2026", startYear: 2024, endYear: 2029, monthlySalary: 4500, wageGrowthRate: 2 }
  ];

  const res = calculatePensionPlan({
    segments,
    policyConfig,
    currentAge: 40,
    retireAge: 65,
    inflationRatePercent: 8,
    displayCurrency: "CNY",
    ratesToCNY: fxConfig.ratesToCNY
  });

  assert.equal(res.yearsToRetire, 25);
  // 合计等于各段换算后之和（逐段换算再求和，不是先求和再换算）
  const sumOfItems = res.items.reduce((sum, item) => sum + item.displayMonthly, 0);
  assert.equal(Math.abs(sumOfItems - res.totalDisplayMonthly) < 1e-9, true);
  assert.equal(Math.round(res.totalDisplayMonthly * 10000) / 10000, 4083.2545);
  // 现值口径固定为 total / (1+通胀)^年数，8% 与 25 年组合下不得出现精度漂移
  assert.equal(Math.round(res.presentValueMonthly * 10000) / 10000, 596.2283);
  assert.equal(
    Math.abs(res.presentValueMonthly - res.totalDisplayMonthly / Math.pow(1.08, 25)) < 1e-9,
    true
  );
  assert.ok(res.presentValueMonthly > 0 && res.presentValueMonthly < res.totalDisplayMonthly);
});

test("年龄边界 - currentAge 恰等于 retireAge 时折现年数为 0，且 64 / 65 / 70 岁三段对照平滑", () => {
  const segments = [
    { id: "seg-retire-boundary", profileKey: "CN_SH_2026", startYear: 2015, endYear: 2025, monthlySalary: 20000, wageGrowthRate: 2 }
  ];
  const base = { segments, policyConfig, retireAge: 65, inflationRatePercent: 2, displayCurrency: "CNY", ratesToCNY: fxConfig.ratesToCNY };

  const beforeRetire = calculatePensionPlan({ ...base, currentAge: 64 });
  const atRetireAge = calculatePensionPlan({ ...base, currentAge: 65 });
  const pastRetireAge = calculatePensionPlan({ ...base, currentAge: 70 });

  // 恰恰等于退休年龄这一格最容易出现 -0 / 除零，单独固定
  assert.equal(beforeRetire.yearsToRetire, 1);
  assert.equal(atRetireAge.yearsToRetire, 0);
  assert.equal(pastRetireAge.yearsToRetire, 0, "超龄应夹到 0，不得为负数");

  assert.equal(Number.isFinite(atRetireAge.presentValueMonthly), true);
  assert.equal(atRetireAge.presentValueMonthly, atRetireAge.totalDisplayMonthly);
  assert.equal(pastRetireAge.presentValueMonthly, pastRetireAge.totalDisplayMonthly);

  // 三段的名义月领完全相同（年龄只影响折现），现值随折现年数递减到与名义值相等
  assert.equal(beforeRetire.totalDisplayMonthly, atRetireAge.totalDisplayMonthly);
  assert.equal(atRetireAge.totalDisplayMonthly, pastRetireAge.totalDisplayMonthly);
  assert.equal(Math.round(atRetireAge.totalDisplayMonthly * 10000) / 10000, 4855.1142);
  assert.equal(Math.round(beforeRetire.presentValueMonthly * 10000) / 10000, 4759.9159);
  assert.ok(beforeRetire.presentValueMonthly < atRetireAge.presentValueMonthly);
  assert.equal(atRetireAge.totalYears, 11);

  // 2015-2025 超出 CN_SH_2026 标注生效区间(2026-2026)，应保留提示而不是静默套用
  assert.equal(atRetireAge.warnings.some((w) => w.includes("超出政策标注生效区间")), true);
  assert.equal(Number.isNaN(atRetireAge.totalDisplayMonthly), false);
});

test("劳动起始年龄边界 - laborStartAge 等于或大于 retireAge 时不抛异常、数值有限且输入不可变", () => {
  const segments = [
    { id: "seg-labor-vs-retire", profileKey: "CN_SH_2026", startYear: 2024, endYear: 2028, monthlySalary: 20000, wageGrowthRate: 2 }
  ];
  const segmentsSnapshot = JSON.stringify(segments);

  const buildConfig = (age) => ({
    ...policyConfig,
    defaultLaborStartAge: age,
    laborStartAgeByCountry: { CN: age },
    profiles: {
      ...policyConfig.profiles,
      CN_SH_2026: { ...policyConfig.profiles.CN_SH_2026, laborStartAge: age }
    }
  });

  const equalAgeConfig = buildConfig(65);
  const greaterAgeConfig = buildConfig(68);
  const equalConfigSnapshot = JSON.stringify(equalAgeConfig);
  const greaterConfigSnapshot = JSON.stringify(greaterAgeConfig);

  const base = { segments, currentAge: 35, currentYear: 2026, retireAge: 65, inflationRatePercent: 2, displayCurrency: "CNY", ratesToCNY: fxConfig.ratesToCNY };
  const atBoundary = calculatePensionPlan({ ...base, policyConfig: equalAgeConfig });
  const exceeding = calculatePensionPlan({ ...base, policyConfig: greaterAgeConfig });

  assertUnchanged(segments, segmentsSnapshot, "分段不应被修改");
  assertUnchanged(equalAgeConfig, equalConfigSnapshot, "配置不应被修改");
  assertUnchanged(greaterAgeConfig, greaterConfigSnapshot);

  for (const [label, res, age, laborStartYear] of [
    ["等于退休年龄", atBoundary, 65, 2056],
    ["大于退休年龄", exceeding, 68, 2059]
  ]) {
    assert.equal(Number.isNaN(res.totalDisplayMonthly), false, `${label}：名义月领不应为 NaN`);
    assert.equal(Number.isNaN(res.presentValueMonthly), false, `${label}：现值不应为 NaN`);
    assert.equal(Number.isFinite(res.totalDisplayMonthly), true, `${label}：名义月领应为有限数`);
    assert.equal(Number.isFinite(res.presentValueMonthly), true, `${label}：现值应为有限数`);
    assert.equal(res.totalDisplayMonthly > 0 && res.totalDisplayMonthly < Infinity, true);
    // 出生年 1991 + laborStartAge，起算年已越过退休年 2056
    assert.equal(res.birthYear, 1991);
    assert.equal(res.items[0].laborStartAge, age);
    assert.equal(res.items[0].laborStartYear, laborStartYear);
  }

  // 规则自检：缴费窗口为空的配置应被单独指出，而不是静默给出一个正常数字
  assert.equal(
    atBoundary.warnings.some((w) => w.includes("不早于退休年龄 65 岁（起算年 2056 ≥ 退休年 2056）")),
    true
  );
  assert.equal(
    exceeding.warnings.some((w) => w.includes("不早于退休年龄 65 岁（起算年 2059 ≥ 退休年 2056）")),
    true
  );
  // 每段都会命中"起始年早于劳动起始年"，提示与年限口径都不裁剪
  assert.equal(atBoundary.laborStartAgeIssues.length, 1);
  assert.equal(atBoundary.laborStartAgeIssues[0].laborStartAge, 65);
  assert.equal(atBoundary.totalYears, 5);
  assert.equal(Math.round(atBoundary.totalDisplayMonthly * 100) / 100, 1947.99);

  // 不传 currentYear 时不做任何起算校验（报告原写法即此路径），同样不能崩
  const noYear = calculatePensionPlan({ ...base, currentYear: undefined, policyConfig: greaterAgeConfig });
  assert.equal(noYear.birthYear, null);
  assert.deepEqual(noYear.laborStartAgeIssues, []);
  assert.equal(noYear.warnings.some((w) => w.includes("规则自检")), false);
  assert.equal(Number.isFinite(noYear.totalDisplayMonthly), true);
  assert.equal(noYear.totalDisplayMonthly, exceeding.totalDisplayMonthly, "校验不参与计算，金额应一致");
});

test("劳动起始年龄边界 - 跨国多段中某国 laborStartAge 越界时其他合法分段仍正常计入", () => {
  const mixedConfig = {
    ...policyConfig,
    laborStartAgeByCountry: { CN: 66, SG: 22 },
    profiles: {
      ...policyConfig.profiles,
      CN_SH_2026: { ...policyConfig.profiles.CN_SH_2026, laborStartAge: 66 },
      SG_CPF_2026_FRS: { ...policyConfig.profiles.SG_CPF_2026_FRS, laborStartAge: 22 }
    }
  };
  const segments = [
    { id: "seg-cn-high-start", profileKey: "CN_SH_2026", startYear: 2024, endYear: 2026, monthlySalary: 20000, wageGrowthRate: 2 },
    { id: "seg-sg-normal-start", profileKey: "SG_CPF_2026_FRS", startYear: 2027, endYear: 2032, monthlySalary: 8000, wageGrowthRate: 2 }
  ];
  const configSnapshot = JSON.stringify(mixedConfig);
  const segmentsSnapshot = JSON.stringify(segments);

  const res = calculatePensionPlan({
    segments,
    policyConfig: mixedConfig,
    currentAge: 32,
    currentYear: 2026,
    retireAge: 65,
    inflationRatePercent: 2,
    displayCurrency: "CNY",
    ratesToCNY: fxConfig.ratesToCNY
  });

  assertUnchanged(mixedConfig, configSnapshot);
  assertUnchanged(segments, segmentsSnapshot);

  assert.equal(Number.isNaN(res.totalDisplayMonthly), false);
  assert.equal(Number.isNaN(res.presentValueMonthly), false);
  assert.equal(Number.isFinite(res.totalDisplayMonthly), true);
  assert.equal(Number.isFinite(res.presentValueMonthly), true);

  // 出生年 1994：CN 起算年 2060 已越过退休年 2059，SG 起算年 2016 正常
  assert.equal(res.birthYear, 1994);
  assert.deepEqual(
    res.items.map((item) => [item.profileKey, item.laborStartAge, item.laborStartYear, item.years]),
    [
      ["CN_SH_2026", 66, 2060, 3],
      ["SG_CPF_2026_FRS", 22, 2016, 6]
    ]
  );
  // 只有越界的 CN 段产生起算提示，SG 段不受牵连
  assert.equal(res.laborStartAgeIssues.length, 1);
  assert.equal(res.laborStartAgeIssues[0].profileKey, "CN_SH_2026");
  assert.equal(res.warnings.filter((w) => w.includes("早于该国劳动起始年")).length, 1, "只有 CN 段命中早于劳动起始年");
  assert.equal(res.warnings.some((w) => w.includes("SG_CPF_2026_FRS 的劳动起始年龄")), false);
  // 合法分段照常计入：总年限 9 年，金额为两段之和
  assert.equal(res.totalYears, 9);
  assert.equal(Number.isFinite(res.items[1].displayMonthly), true);
  assert.ok(res.items[1].displayMonthly > 0);
  assert.equal(Math.round(res.totalDisplayMonthly * 100) / 100, 9913.51);
});


test("政策切分开关 - 不传 autoSplitByPolicy 与显式 false 完全等价，显式 true 才切分", () => {
  const input = {
    segments: [
      { id: "x1", profileKey: "CN_SH_2026", startYear: 2020, endYear: 2030, monthlySalary: 20000, wageGrowthRate: 3 }
    ],
    policyConfig: policyConfig,
    currentAge: 35,
    retireAge: 65,
    inflationRatePercent: 2,
    displayCurrency: "CNY",
    ratesToCNY: fxConfig.ratesToCNY
  };

  const byDefault = calculatePensionPlan(input);
  const explicitOff = calculatePensionPlan({ ...input, autoSplitByPolicy: false });
  const explicitOn = calculatePensionPlan({ ...input, autoSplitByPolicy: true });

  // 默认值是 false：不传与显式 false 必须逐字节一致，否则页面数字会随参数写法漂移
  assert.equal(JSON.stringify(byDefault), JSON.stringify(explicitOff), "默认行为应等价于显式 false");
  assert.equal(byDefault.items.length, 1);
  assert.equal(byDefault.items[0].splitFromPolicyYear, null);
  assert.equal(Number(byDefault.totalDisplayMonthly.toFixed(2)), 5161.47);

  // 显式开启后才按 2026 生效年边界切成 3 段
  assert.equal(explicitOn.items.length, 3);
  assert.deepEqual(
    explicitOn.items.map((item) => [item.startYear, item.endYear]),
    [[2020, 2025], [2026, 2026], [2027, 2030]]
  );
  assert.deepEqual(explicitOn.items.map((item) => item.splitFromPolicyYear), [null, 2026, 2027]);
  assert.equal(Number(explicitOn.totalDisplayMonthly.toFixed(2)), 4374.74);

  // 切分不改总年限，只改"每段重置工资增长与复利"的口径，金额差即由此产生
  assert.equal(byDefault.totalYears, 11);
  assert.equal(explicitOn.totalYears, 11);
  assert.equal(Number((byDefault.totalDisplayMonthly - explicitOn.totalDisplayMonthly).toFixed(2)), 786.73);

  // 底层入口同样默认关闭
  assert.equal(prepareCalculationSegments(input.segments, policyConfig).length, 1);
  assert.equal(prepareCalculationSegments(input.segments, policyConfig)[0].sourceSegmentId, "x1");
  assert.equal(prepareCalculationSegments(input.segments, policyConfig, { autoSplitByPolicy: true }).length, 3);
});


test("边界测试 - 极端通胀（25/45/50/100%）叠加四币种展示时应保持有限数值与严格折现口径", () => {
  const segments = [
    { id: "seg-inflation-fx-1", profileKey: "CN_SH_2026", startYear: 2024, endYear: 2034, monthlySalary: 25000, wageGrowthRate: 4 },
    { id: "seg-inflation-fx-2", profileKey: "SG_CPF_2026_FRS", startYear: 2035, endYear: 2044, monthlySalary: 8500, wageGrowthRate: 3 }
  ];
  const segmentsSnapshot = JSON.stringify(segments);
  const policySnapshot = JSON.stringify(policyConfig);
  const highPrecisionRates = { ...fxConfig.ratesToCNY, USD: 7.234567, EUR: 7.891234, JPY: 0.048123, SGD: 5.387654 };
  const ratesSnapshot = JSON.stringify(highPrecisionRates);

  const run = (inflationRatePercent, displayCurrency) =>
    calculatePensionPlan({
      segments,
      policyConfig,
      currentAge: 30,
      retireAge: 65,
      inflationRatePercent,
      displayCurrency,
      ratesToCNY: highPrecisionRates
    });

  const close = (actual, expected, tolerance = 1e-9) => Math.abs(actual - expected) <= tolerance * Math.max(1, Math.abs(expected));

  // 1) 通胀阶梯：名义月领与通胀无关，现值必须严格等于 total / (1+i)^35 且逐级递减
  const ladder = [2, 25, 45, 50, 100].map((rate) => ({ rate, res: run(rate, "USD") }));
  for (const { rate, res } of ladder) {
    assert.equal(Number.isFinite(res.totalDisplayMonthly), true, `${rate}% 名义月领应为有限数`);
    assert.equal(Number.isFinite(res.presentValueMonthly), true, `${rate}% 现值应为有限数`);
    assert.equal(Number.isNaN(res.presentValueMonthly), false, `${rate}% 现值不得为 NaN`);
    assert.ok(res.presentValueMonthly > 0, `${rate}% 现值应为正数（不得下溢成 0 或负数）`);
    assert.ok(res.presentValueMonthly <= res.totalDisplayMonthly, `${rate}% 现值不得超过名义月领`);
    assert.ok(
      close(res.presentValueMonthly, res.totalDisplayMonthly / Math.pow(1 + rate / 100, 35)),
      `${rate}% 现值应严格等于 total / (1+i)^35，实测 ${res.presentValueMonthly}`
    );
    assert.equal(res.yearsToRetire, 35);
  }
  // 名义月领在整条阶梯上完全一致（通胀只作用于折现）
  const nominal = ladder[0].res.totalDisplayMonthly;
  for (const { res } of ladder) {
    assert.ok(close(res.totalDisplayMonthly, nominal), "通胀率不应改变名义月领");
  }
  for (let i = 1; i < ladder.length; i += 1) {
    assert.ok(
      ladder[i].res.presentValueMonthly < ladder[i - 1].res.presentValueMonthly,
      `${ladder[i].rate}% 的现值应低于 ${ladder[i - 1].rate}%`
    );
  }

  // 2) 四币种展示：同一 45% 通胀下结果两两不同，且与 CNY 口径按汇率严格互算
  const byCurrency = {};
  for (const currency of ["CNY", "USD", "EUR", "JPY", "SGD"]) {
    const res = run(45, currency);
    assert.equal(Number.isFinite(res.totalDisplayMonthly), true, `${currency} 名义月领应为有限数`);
    assert.equal(Number.isFinite(res.presentValueMonthly), true, `${currency} 现值应为有限数`);
    byCurrency[currency] = res;
  }
  const currencies = Object.keys(byCurrency);
  for (let i = 0; i < currencies.length; i += 1) {
    for (let j = i + 1; j < currencies.length; j += 1) {
      assert.notEqual(
        byCurrency[currencies[i]].totalDisplayMonthly,
        byCurrency[currencies[j]].totalDisplayMonthly,
        `${currencies[i]} 与 ${currencies[j]} 的展示金额不应相同`
      );
    }
  }
  for (const currency of currencies) {
    if (currency === "CNY") continue;
    const expectedCny = byCurrency[currency].totalDisplayMonthly * highPrecisionRates[currency];
    assert.ok(
      close(expectedCny, byCurrency.CNY.totalDisplayMonthly, 1e-9),
      `${currency} → CNY 应按 ratesToCNY 精确互算：${expectedCny} vs ${byCurrency.CNY.totalDisplayMonthly}`
    );
  }
  assert.ok(close(byCurrency.CNY.totalDisplayMonthly, 16222.7014, 1e-6), "CNY 名义月领锚点");
  assert.ok(close(byCurrency.JPY.totalDisplayMonthly, 337109.1030, 1e-5), "JPY 名义月领锚点（小汇率放大数值）");

  // 3) 高精度汇率：第六位小数变化应带来成比例且可观测的差异，而不是被四舍五入吃掉
  const lowPrecisionCoarse = calculatePensionPlan({
    segments, policyConfig, currentAge: 30, retireAge: 65, inflationRatePercent: 2, displayCurrency: "USD",
    ratesToCNY: { ...fxConfig.ratesToCNY, USD: 7.2345 }
  });
  const highPrecisionFine = calculatePensionPlan({
    segments, policyConfig, currentAge: 30, retireAge: 65, inflationRatePercent: 2, displayCurrency: "USD",
    ratesToCNY: { ...fxConfig.ratesToCNY, USD: 7.234567 }
  });
  assert.notEqual(lowPrecisionCoarse.totalDisplayMonthly, highPrecisionFine.totalDisplayMonthly, "汇率精度差应体现在结果上");
  // ratesToCNY 的语义是「1 单位外币 = X 人民币」，因此展示金额与汇率成反比：
  // 汇率调高 → 同样的人民币换算成更少的外币。方向写反是这块最容易犯的错，这里直接钉住。
  assert.ok(
    highPrecisionFine.totalDisplayMonthly < lowPrecisionCoarse.totalDisplayMonthly,
    "USD 汇率调高时以美元展示的金额应下降"
  );
  assert.ok(
    close(highPrecisionFine.totalDisplayMonthly / lowPrecisionCoarse.totalDisplayMonthly, 7.2345 / 7.234567, 1e-9),
    "金额应与汇率成严格反比"
  );

  // 4) 输入不可变：分段、规则配置、汇率表全部保持快照
  assertUnchanged(segments, segmentsSnapshot, "segments 不应被测算修改");
  assertUnchanged(policyConfig, policySnapshot, "policyConfig 不应被测算修改");
  assertUnchanged(highPrecisionRates, ratesSnapshot, "ratesToCNY 不应被测算修改");
});



test("协定累计 - 达标与未达标金额差完全来自参保年限，协定本身不加成金额", () => {
  // US-DE 是 totalization 型协定（combinedMinYears 10）；CN 没有任何可合并年限的协定，
  // 所以"累计达标"只能用 US + DE 构造，用 CN 段永远凑不出达标情形。
  const usSegment = { id: "seg-us-4", profileKey: "US_SSA_2026", startYear: 2020, endYear: 2023, monthlySalary: 4000, wageGrowthRate: 0 };
  const de6Segment = { id: "seg-de-6", profileKey: "DE_DRV_2026", startYear: 2024, endYear: 2029, monthlySalary: 4500, wageGrowthRate: 0 };
  const de3Segment = { id: "seg-de-3", profileKey: "DE_DRV_2026", startYear: 2024, endYear: 2026, monthlySalary: 4500, wageGrowthRate: 0 };

  const segmentsSnapshot = JSON.stringify([usSegment, de6Segment, de3Segment]);
  const configSnapshot = JSON.stringify(policyConfig);

  // 通胀置 0，让现值等于名义值，焦点放在"协定是否影响金额"上
  const qualified = runPlan([usSegment, de6Segment], { inflationRatePercent: 0 });
  const unqualified = runPlan([usSegment, de3Segment], { inflationRatePercent: 0 });
  const usOnly = runPlan([usSegment], { inflationRatePercent: 0 });
  const de6Only = runPlan([de6Segment], { inflationRatePercent: 0 });
  const de3Only = runPlan([de3Segment], { inflationRatePercent: 0 });

  // 输入不可变
  assertUnchanged([usSegment, de6Segment, de3Segment], segmentsSnapshot, "分段不应被测算修改");
  assertUnchanged(policyConfig, configSnapshot, "policyConfig 不应被测算修改");

  // 有限性：两个场景都必须是有限正值，协定未达标不能让金额变 NaN 或负数
  for (const [label, res] of [["达标", qualified], ["未达标", unqualified]]) {
    assert.equal(Number.isFinite(res.totalDisplayMonthly), true, `${label}：名义月领应为有限数`);
    assert.equal(Number.isFinite(res.presentValueMonthly), true, `${label}：现值应为有限数`);
    assert.ok(res.totalDisplayMonthly > 0, `${label}：名义月领应为正数`);
  }

  // 资格判定确实区分开：达标 true / 未达标 false，且 combinedYears 分别为 10 / 7
  const qMatch = qualified.totalization.matches.find((m) => m.agreementId === "US-DE");
  const uMatch = unqualified.totalization.matches.find((m) => m.agreementId === "US-DE");
  assert.equal(qMatch.eligibleByTotalization, true);
  assert.equal(uMatch.eligibleByTotalization, false);
  assert.equal(qualified.totalization.evaluations.find((e) => e.country === "DE").combinedYears, 10);
  assert.equal(unqualified.totalization.evaluations.find((e) => e.country === "DE").combinedYears, 7);

  // 具体数值锚点
  assert.equal(round2(qualified.totalDisplayMonthly), 4635.66);
  assert.equal(round2(unqualified.totalDisplayMonthly), 3601.39);
  assert.equal(qualified.totalYears, 10);
  assert.equal(unqualified.totalYears, 7);

  // 关键口径：金额是可加的。达标场景 = US 段 + DE 6 年段各自独立测算之和，
  // 协定"累计"只作用于资格判定，不会给金额加成——若哪天有人把协定接进金额，这条会立刻失败。
  assert.equal(round2(usOnly.totalDisplayMonthly + de6Only.totalDisplayMonthly), round2(qualified.totalDisplayMonthly));
  assert.equal(round2(usOnly.totalDisplayMonthly + de3Only.totalDisplayMonthly), round2(unqualified.totalDisplayMonthly));
  assert.equal(round2(qualified.presentValueMonthly), round2(qualified.totalDisplayMonthly), "0 通胀时现值应等于名义月领");

  // 两场景的差额应恰好等于"多出来的 3 年德国参保"这笔钱，而不是任何协定加成
  assert.equal(
    round2(qualified.totalDisplayMonthly - unqualified.totalDisplayMonthly),
    round2(de6Only.totalDisplayMonthly - de3Only.totalDisplayMonthly),
    "达标与未达标的金额差必须完全由参保年限差解释"
  );
  assert.equal(round2(qualified.totalDisplayMonthly - unqualified.totalDisplayMonthly), 1034.27);
});


// ---------------------------------------------------------------------------
// 参保总年限：重叠年份按并集去重（totalYears）与逐段相加（totalYearsSum）两条口径
// ---------------------------------------------------------------------------

test("countUnionYears：乱序、重叠、包含与非法区间只按年份并集计数，且不修改入参", () => {
  const segments = [
    { id: "u-3", startYear: 2029, endYear: 2030 },
    { id: "u-1", startYear: 2024, endYear: 2026 },
    { id: "u-2", startYear: 2026, endYear: 2028 },
    { id: "u-bad-1", startYear: "abc", endYear: 2021 },
    { id: "u-bad-2", startYear: 2035, endYear: 2030 },
    { id: "u-bad-3", startYear: 2040 },
    { id: "u-bad-4", startYear: 2029.5, endYear: 2030 }
  ];
  const snapshot = JSON.stringify(segments);

  // 2024-2026 与 2026-2028 在 2026 重叠、2029-2030 与前者不连续 → 2024-2030 共 7 年
  assert.equal(countUnionYears(segments), 7);
  assert.equal(countUnionYears([]), 0);
  assert.equal(countUnionYears(undefined), 0);
  assertUnchanged(segments, snapshot);
});

test("参保总年限 - 重叠年份应在 totalYears 中去重累加且保持输入不可变", () => {
  const overlappingSegments = [
    {
      id: "seg-overlap-years-1",
      profileKey: "CN_SH_2026",
      startYear: 2024,
      endYear: 2028,
      monthlySalary: 20000,
      wageGrowthRate: 3
    },
    {
      id: "seg-overlap-years-2",
      profileKey: "SG_CPF_2026_FRS",
      startYear: 2026,
      endYear: 2030,
      monthlySalary: 7500,
      wageGrowthRate: 2
    }
  ];
  const segmentsSnapshot = JSON.stringify(overlappingSegments);
  const configSnapshot = JSON.stringify(policyConfig);

  const result = runPlan(overlappingSegments, { currentAge: 30 });

  assertUnchanged(overlappingSegments, segmentsSnapshot, "分段数组不应被原地修改");
  assertUnchanged(policyConfig, configSnapshot, "规则配置不应被原地修改");

  // 并集：2024-2030 共 7 年，而不是 5 + 5 = 10 年
  assert.equal(result.totalYears, 7, "重叠年份应按并集去重统计，避免重复累加");
  assert.equal(result.totalYearsSum, 10, "逐段相加口径保留为 10 年，用于对照排查");
  assert.equal(result.timelineIssues.overlaps.length, 1);
  assert.equal(result.timelineIssues.overlaps[0].overlapStart, 2026);
  assert.equal(result.timelineIssues.overlaps[0].overlapEnd, 2028);
  assert.equal(Number.isFinite(result.totalDisplayMonthly), true);
  approxEqual(result.totalDisplayMonthly, 9124.04, 1e-2, "月领合计不应受年限去重影响");
});

test("参保总年限 - 长跨度分段包含多个短分段时，并集年限等于长段本身而非各段相加", () => {
  const segments = [
    { id: "seg-union-long", profileKey: "CN_SH_2026", startYear: 2022, endYear: 2030, monthlySalary: 22000, wageGrowthRate: 3 },
    { id: "seg-union-inner-1", profileKey: "SG_CPF_2026_FRS", startYear: 2024, endYear: 2025, monthlySalary: 7000, wageGrowthRate: 2 },
    { id: "seg-union-inner-2", profileKey: "SG_CPF_2026_FRS", startYear: 2027, endYear: 2028, monthlySalary: 7000, wageGrowthRate: 2 }
  ];
  const snapshot = JSON.stringify(segments);

  const result = runPlan(segments, { currentAge: 30 });

  assertUnchanged(segments, snapshot);
  assert.equal(result.totalYears, 9, "2022-2030 的 9 年覆盖内嵌两段不应再加 4 年");
  assert.equal(result.totalYearsSum, 13);
  assert.equal(result.timelineIssues.overlaps.length, 2, "长段与两个内嵌短段的重叠都应被检出");
  assert.deepEqual(result.timelineIssues.gaps, [], "内嵌短段不应产生假缺口");
});

// ---------------------------------------------------------------------------
// 汇率解析：打底合并、非法值降级
// ---------------------------------------------------------------------------

test("mergeRatesToCNY：以打底表合并局部覆盖、剔除非法汇率、强制 CNY = 1，且不修改入参", () => {
  const baseRates = { USD: 7.2, EUR: 7.8, SGD: 5.35 };
  const overrideRates = { SGD: 5.8, EUR: 0, JPY: -1, GBP: Number.NaN, KRW: "x" };
  const baseSnapshot = JSON.stringify(baseRates);
  const overrideSnapshot = JSON.stringify(overrideRates);

  const merged = mergeRatesToCNY(baseRates, overrideRates);

  assert.deepEqual(merged, { CNY: 1, USD: 7.2, SGD: 5.8 }, "只有合法覆盖生效，其余币种回退到打底表");
  assertUnchanged(baseRates, baseSnapshot, "打底汇率表不应被覆盖写入");
  assertUnchanged(overrideRates, overrideSnapshot, "覆盖对象不应被修改");
  assert.deepEqual(mergeRatesToCNY(), { CNY: 1 });
  assert.deepEqual(mergeRatesToCNY({ CNY: 9.9 }), { CNY: 1 }, "基准币种恒为 1，不接受外部改写");
});

test("汇率解析 - 局部覆盖只影响被覆盖币种，其余币种仍按打底汇率折算", () => {
  const segments = [
    { id: "seg-fx-multi", profileKey: "SG_CPF_2026_FRS", startYear: 2025, endYear: 2028, monthlySalary: 7000, wageGrowthRate: 2 }
  ];
  const baseRates = { CNY: 1, SGD: 5.35, USD: 7.2 };
  const overrideRates = { SGD: 5.8 };
  const baseSnapshot = JSON.stringify(baseRates);
  const overrideSnapshot = JSON.stringify(overrideRates);

  const byBase = runPlan(segments, { ratesToCNY: mergeRatesToCNY(baseRates) });
  const byOverride = runPlan(segments, { ratesToCNY: mergeRatesToCNY(baseRates, overrideRates) });

  assertUnchanged(baseRates, baseSnapshot);
  assertUnchanged(overrideRates, overrideSnapshot);
  approxEqual(byBase.totalDisplayMonthly, 5235.72, 1e-2, "打底 SGD 5.35 的 CNY 合计");
  approxEqual(byOverride.totalDisplayMonthly, 5676.10, 1e-2, "覆盖 SGD 5.8 后应整体上浮");
  assert.ok(byOverride.totalDisplayMonthly > byBase.totalDisplayMonthly);
});

test("汇率安全降级 - 缺失或非正数汇率时返回有限数值并给出提示，不产生 NaN/Infinity", () => {
  const segments = [
    { id: "seg-fx-bad", profileKey: "SG_CPF_2026_FRS", startYear: 2025, endYear: 2028, monthlySalary: 7000, wageGrowthRate: 2 }
  ];
  const snapshot = JSON.stringify(segments);
  const invalidRates = { CNY: 1, SGD: 0 };
  const invalidSnapshot = JSON.stringify(invalidRates);

  const zeroRate = runPlan(segments, { ratesToCNY: invalidRates });
  const negRate = runPlan(segments, { ratesToCNY: { CNY: 1, SGD: -6.5 } });
  const nanRate = runPlan(segments, { ratesToCNY: { CNY: 1, SGD: Number.NaN } });
  const noRates = runPlan(segments, { ratesToCNY: undefined });
  const unknownDisplay = runPlan(segments, { ratesToCNY: { CNY: 1, SGD: 5.35 }, displayCurrency: "UNKNOWN_CCY" });

  assertUnchanged(segments, snapshot);
  assertUnchanged(invalidRates, invalidSnapshot, "非法汇率对象不应被改写（例如被补上兜底值）");

  for (const res of [zeroRate, negRate, nanRate, noRates, unknownDisplay]) {
    assert.equal(Number.isFinite(res.totalDisplayMonthly), true);
    assert.equal(Number.isFinite(res.presentValueMonthly), true);
    assert.equal(Number.isNaN(res.totalDisplayMonthly), false);
    assert.equal(Number.isNaN(res.presentValueMonthly), false);
  }

  // 缺汇率不再静默按 1:1 折算：该段不计入合计，并明确提示
  assert.equal(zeroRate.totalDisplayMonthly, 0);
  assert.equal(zeroRate.items[0].displayMonthly, null);
  assert.match(zeroRate.warnings.join("\n"), /缺少 SGD 币种汇率/);
  assert.equal(unknownDisplay.totalDisplayMonthly, 0);
  assert.match(unknownDisplay.warnings.join("\n"), /缺少 UNKNOWN_CCY 币种汇率/);
});

test("默认引擎：不传 engineMode 时应走 ledger", () => {
  const segments = [
    {
      id: "default-ledger",
      profileKey: "CN_SH_2026",
      startYear: 2020,
      endYear: 2026,
      monthlySalary: 18000,
      wageGrowthRate: 4
    }
  ];
  const base = {
    segments,
    policyConfig,
    currentAge: 35,
    retireAge: 63,
    inflationRatePercent: 2,
    displayCurrency: "CNY",
    ratesToCNY: fxConfig.ratesToCNY
  };

  const byDefault = calculatePlanCore(base);
  const explicitLedger = calculatePlanCore({ ...base, engineMode: "ledger" });

  assert.equal(byDefault.engineMode, "ledger");
  assert.ok(byDefault.items[0].ledgerKey, "默认结果应带账本行");
  assert.deepEqual(byDefault.items, explicitLedger.items);
  assert.equal(byDefault.totalDisplayMonthly, explicitLedger.totalDisplayMonthly);
});
