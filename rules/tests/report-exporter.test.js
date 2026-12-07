import test from "node:test";
import assert from "node:assert/strict";

import { calculatePensionPlan } from "../engine/calculator.js";
import { buildComparisonReport, serializeComparisonReport } from "../engine/report-exporter.js";

import { policyConfig, fxConfig } from "./helpers/fixtures.js";



function calc(plan, overrides = {}) {
  return calculatePensionPlan({
    segments: plan.segments,
    policyConfig,
    currentAge: plan.settings.currentAge,
    retireAge: plan.settings.retireAge,
    inflationRatePercent: plan.settings.inflationRate,
    displayCurrency: plan.settings.displayCurrency,
    ratesToCNY: fxConfig.ratesToCNY,
    ...overrides
  });
}

test("对比报告生成：应包含 schema、diff 与各方案完整 metrics、warnings 及协定明细", () => {
  const planA = {
    name: "方案 A（纯国内）",
    settings: { currentAge: 35, retireAge: 63, inflationRate: 2, displayCurrency: "CNY" },
    segments: [
      { id: "a-1", profileKey: "CN_SH_2026", startYear: 2020, endYear: 2026, monthlySalary: 18000, wageGrowthRate: 0 }
    ]
  };

  const planB = {
    name: "方案 B（美英双边）",
    settings: { currentAge: 35, retireAge: 67, inflationRate: 2, displayCurrency: "CNY" },
    segments: [
      { id: "b-1", profileKey: "US_SSA_2026", startYear: 2020, endYear: 2024, monthlySalary: 8000, wageGrowthRate: 0 },
      { id: "b-2", profileKey: "UK_STATE_PENSION_2026", startYear: 2025, endYear: 2030, monthlySalary: 3500, wageGrowthRate: 0 }
    ]
  };

  const resultA = calc(planA);
  const resultB = calc(planB);

  const report = buildComparisonReport({
    activePlanKey: "B",
    planA,
    planB,
    resultA,
    resultB,
    exportedAt: "2026-12-06T13:34:00.000Z"
  });

  assert.equal(report.schema, "pension-calculator-comparison-report.v2");
  assert.equal(report.schemaVersion, 2);
  assert.deepEqual(report.policyOverrides, {}, "未传补丁时给空对象，导入端不需要判空");
  assert.equal(report.exportedAt, "2026-12-06T13:34:00.000Z");
  assert.equal(report.activePlanKey, "B");
  assert.equal(report.diff.sameDisplayCurrency, true);
  assert.equal(report.plans.A.name, "方案 A（纯国内）");
  assert.equal(report.plans.A.engineMode, "ledger");
  assert.equal(report.plans.B.segments.length, 2);
  assert.equal(report.plans.A.metrics.totalYears, 7);
  assert.equal(report.plans.B.metrics.totalYears, 11);
  assert.ok(Array.isArray(report.plans.B.totalization.matches));
  assert.ok(report.plans.B.totalization.matches.some((m) => m.agreementId === "US-GB"));
  assert.ok(report.plans.B.warnings.length >= 1);
  assert.equal(report.plans.B.items.length, 2);
});

test("账本模式报告记录 engineMode 与账本 items", () => {
  const plan = {
    name: "账本方案",
    settings: { currentAge: 35, retireAge: 63, inflationRate: 2, displayCurrency: "CNY" },
    segments: [
      { id: "a-1", profileKey: "CN_SH_2026", startYear: 2020, endYear: 2026, monthlySalary: 18000, wageGrowthRate: 4 }
    ]
  };
  const result = calc(plan, { engineMode: "ledger" });
  const report = buildComparisonReport({ planA: plan, resultA: result });

  assert.equal(report.plans.A.engineMode, "ledger");
  assert.equal(report.plans.A.items.length, 1);
  assert.ok(report.plans.A.items[0].ledgerKey, "账本模式的 items 应带 ledgerKey");

  const inferred = buildComparisonReport({
    planA: plan,
    resultA: { ...result, engineMode: undefined }
  });
  assert.equal(inferred.plans.A.engineMode, "ledger", "缺少 engineMode 时应按 ledgerKey 回推");
});

test("对比报告序列化：输出应为合法 JSON 字符串且与 buildComparisonReport 等价", () => {
  const planA = {
    name: "方案 A",
    settings: { currentAge: 35, retireAge: 65, inflationRate: 0, displayCurrency: "SGD" },
    segments: [
      { id: "s1", profileKey: "SG_CPF_2026_FRS", startYear: 2026, endYear: 2030, monthlySalary: 7500, wageGrowthRate: 0 }
    ]
  };
  const planB = {
    name: "方案 B",
    settings: { currentAge: 35, retireAge: 67, inflationRate: 0, displayCurrency: "EUR" },
    segments: [
      { id: "s2", profileKey: "DE_DRV_2026", startYear: 2026, endYear: 2030, monthlySalary: 4500, wageGrowthRate: 0 }
    ]
  };

  const resultA = calc(planA);
  const resultB = calc(planB);

  const options = {
    activePlanKey: "A",
    planA,
    planB,
    resultA,
    resultB,
    exportedAt: "2026-12-06T13:34:00.000Z"
  };

  const jsonText = serializeComparisonReport(options);
  const reparsed = JSON.parse(jsonText);

  assert.deepEqual(reparsed, buildComparisonReport(options));
  assert.equal(reparsed.schema, "pension-calculator-comparison-report.v2");
  assert.equal(reparsed.diff.sameDisplayCurrency, false);
  assert.equal(reparsed.diff.nominalMonthlyDiff, null);
  assert.equal(reparsed.diff.presentValueMonthlyDiff, null);
  assert.equal(reparsed.plans.A.metrics.displayCurrency, "SGD");
  assert.equal(reparsed.plans.B.metrics.displayCurrency, "EUR");
});

test("对比报告生成：非法 activePlanKey 应回落为 A，摘要字段在对空结果时保持安全默认值", () => {
  const report = buildComparisonReport({ activePlanKey: "X", planA: {}, planB: {}, resultA: {}, resultB: {} });

  assert.equal(report.activePlanKey, "A");
  assert.equal(report.plans.A.name, "");
  assert.deepEqual(report.plans.A.segments, []);
  assert.deepEqual(report.plans.A.warnings, []);
  assert.equal(report.plans.A.metrics.totalYears, 0);
  assert.equal(report.plans.A.metrics.displayCurrency, "CNY");
  assert.deepEqual(report.plans.A.totalization, { matches: [], summary: "", evaluations: [], notices: [] });
  assert.deepEqual(report.plans.A.timelineIssues, { overlaps: [], gaps: [], notices: [] });
  assert.equal(report.diff.sameDisplayCurrency, true);
});


test("对比报告 v2：携带覆盖补丁本体与规则库版本，且写入的是深拷贝", () => {
  const planA = {
    name: "方案 A（模拟上限）",
    settings: { currentAge: 35, retireAge: 65, inflationRate: 0, displayCurrency: "CNY" },
    segments: [{ id: "a-1", profileKey: "CN_SH_2026", startYear: 2026, endYear: 2030, monthlySalary: 20000, wageGrowthRate: 0 }]
  };
  const resultA = calc(planA);
  const resultB = calc(planA);
  const overrides = { CN_SH_2026: { params: { maxBase: 46000 }, scenarioNote: "放宽上限" } };
  const snapshot = JSON.stringify(overrides);

  const report = buildComparisonReport({
    planA, planB: planA, resultA, resultB,
    policyOverrides: overrides,
    baseConfigVersion: policyConfig.version,
    exportedAt: "2026-12-06T13:34:00.000Z"
  });

  assert.equal(report.schemaVersion, 2);
  assert.deepEqual(report.policyOverrides, overrides);
  assert.equal(report.baseConfigVersion, policyConfig.version);
  assert.equal(JSON.stringify(overrides), snapshot, "报告不应改写调用方的补丁对象");

  // 改报告里的补丁不影响调用方（深拷贝，不是同一个引用）
  report.policyOverrides.CN_SH_2026.params.maxBase = 1;
  assert.equal(overrides.CN_SH_2026.params.maxBase, 46000);
  assert.equal(JSON.stringify(overrides), snapshot);
});
