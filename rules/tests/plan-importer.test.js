import test from "node:test";
import assert from "node:assert/strict";

import { normalizeImportedPlan, importPlanOrReport } from "../engine/plan-importer.js";
import { applyPolicyOverrides } from "../engine/policy-resolver.js";
import { calculatePensionPlan } from "../engine/calculator.js";

import { policyConfig, fxConfig, assertUnchanged } from "./helpers/fixtures.js";


test("合法方案 JSON：应正确解析 settings 与 segments 并保留有效字段", () => {
  const raw = JSON.stringify({
    schema: "pension-calculator-plan.v1",
    settings: {
      currentAge: 38,
      retireAge: 65,
      inflationRate: 1.5,
      displayCurrency: "SGD"
    },
    segments: [
      {
        id: "seg-custom-1",
        profileKey: "SG_CPF_2026_FRS",
        startYear: 2026,
        endYear: 2032,
        monthlySalary: 7800,
        wageGrowthRate: 3.2
      }
    ]
  });

  const result = normalizeImportedPlan(raw, policyConfig.profiles, "CN_SH_2026");
  assert.equal(result.settings.currentAge, 38);
  assert.equal(result.settings.displayCurrency, "SGD");
  assert.equal(result.segments.length, 1);
  assert.deepEqual(result.segments[0], {
    id: "seg-custom-1",
    profileKey: "SG_CPF_2026_FRS",
    startYear: 2026,
    endYear: 2032,
    monthlySalary: 7800,
    wageGrowthRate: 3.2
  });
});

test("字段回退：未知 profileKey、缺失 id 或缺失 wageGrowthRate 时应安全回退", () => {
  const raw = JSON.stringify({
    segments: [
      {
        profileKey: "UNKNOWN_REGION_2099",
        startYear: 2026,
        endYear: 2030,
        monthlySalary: 15000
      }
    ]
  });

  const result = normalizeImportedPlan(raw, policyConfig.profiles, "CN_BJ_2026");
  assert.equal(result.segments.length, 1);
  assert.equal(result.segments[0].profileKey, "CN_BJ_2026");
  assert.equal(result.segments[0].wageGrowthRate, 0);
  assert.ok(typeof result.segments[0].id === "string" && result.segments[0].id.length > 0);
  assert.deepEqual(result.settings, {});
});

test("兼容多方案对比报告结构：应能提取 activePlanKey 对应方案的 settings 与 segments", () => {
  const raw = JSON.stringify({
    schema: "pension-calculator-comparison-report.v1",
    activePlanKey: "B",
    plans: {
      A: {
        settings: { retireAge: 60 },
        segments: [{ profileKey: "CN_SH_2026", startYear: 2026, endYear: 2027, monthlySalary: 12000 }]
      },
      B: {
        settings: { retireAge: 66 },
        segments: [{ profileKey: "DE_DRV_2026", startYear: 2026, endYear: 2029, monthlySalary: 4500 }]
      }
    }
  });

  const result = normalizeImportedPlan(raw, policyConfig.profiles, "CN_SH_2026");
  assert.equal(result.settings.retireAge, 66);
  assert.equal(result.segments[0].profileKey, "DE_DRV_2026");
  assert.equal(result.segments[0].endYear, 2029);
});

test("非法格式场景：损坏的 JSON、非对象根节点或空 segments 应抛出错误", () => {
  assert.throws(
    () => normalizeImportedPlan("{ invalid json", policyConfig.profiles),
    (err) => err instanceof Error && err.message.includes("非法 JSON 格式")
  );

  assert.throws(
    () => normalizeImportedPlan("[1, 2, 3]", policyConfig.profiles),
    (err) => err instanceof Error && err.message.includes("JSON 对象")
  );

  // segments 缺失（不是数组）才是结构错误；空数组自本轮起作为合法"空方案"接受
  assert.throws(
    () => normalizeImportedPlan(JSON.stringify({ name: "无分段字段" }), policyConfig.profiles),
    (err) => err instanceof Error && err.message.includes("segments 数组")
  );
  assert.deepEqual(normalizeImportedPlan(JSON.stringify({ segments: [] }), policyConfig.profiles).segments, []);
});

test("缺失核心字段场景：缺少 startYear、endYear、monthlySalary 或非数字值时应抛出错误", () => {
  assert.throws(
    () =>
      normalizeImportedPlan(
        JSON.stringify({
          segments: [{ profileKey: "CN_SH_2026", endYear: 2030, monthlySalary: 15000 }]
        }),
        policyConfig.profiles
      ),
    (err) => err instanceof Error && err.message.includes("缺少起止年份或月收入字段")
  );

  assert.throws(
    () =>
      normalizeImportedPlan(
        JSON.stringify({
          segments: [
            {
              profileKey: "CN_SH_2026",
              startYear: "abc",
              endYear: 2030,
              monthlySalary: 15000
            }
          ]
        }),
        policyConfig.profiles
      ),
    (err) => err instanceof Error && err.message.includes("非合法数值")
  );
});

test("对比报告导入：无 activePlanKey 时回退方案 A，且不恢复方案 B（当前限制）", () => {
  const report = {
    schema: "pension-calculator-comparison-report.v1",
    plans: {
      A: {
        name: "方案 A",
        settings: { currentAge: 35, retireAge: 63 },
        segments: [{ profileKey: "CN_SH_2026", startYear: 2020, endYear: 2026, monthlySalary: 18000, wageGrowthRate: 4 }]
      },
      B: {
        name: "方案 B",
        settings: { currentAge: 35, retireAge: 65 },
        segments: [{ profileKey: "SG_CPF_2026_FRS", startYear: 2026, endYear: 2030, monthlySalary: 7500 }]
      }
    }
  };

  const res = normalizeImportedPlan(report, policyConfig.profiles);
  assert.equal(res.settings.retireAge, 63);
  assert.equal(res.segments.length, 1);
  assert.equal(res.segments[0].profileKey, "CN_SH_2026");
  // 现状：只返回单一方案，B 方案与覆盖信息不恢复（README/PRD 已列为已知限制）
  assert.equal(res.segments[0].startYear, 2020);
});

test("导入容错：重复分段 id 原样保留（不去重），settings 非法值原样透传", () => {
  const withDupIds = {
    settings: { currentAge: "abc" },
    segments: [
      { id: "dup", profileKey: "CN_SH_2026", startYear: 2020, endYear: 2024, monthlySalary: 18000 },
      { id: "dup", profileKey: "CN_SH_2026", startYear: 2025, endYear: 2026, monthlySalary: 18500 }
    ]
  };
  const res = normalizeImportedPlan(withDupIds, policyConfig.profiles);
  assert.deepEqual(res.segments.map((s) => s.id), ["dup", "dup"]);
  // settings 不做数值校验，调用方负责兜底
  assert.equal(res.settings.currentAge, "abc");
});

test("导入异常 - 非法 JSON：应返回结构化失败结果且不抛异常", () => {
  const cases = ["", "   ", "{ invalid json }", "{\"name\": \"方案 A\", \"segments\": [}", "not-json-at-all"];
  for (const raw of cases) {
    let res;
    assert.doesNotThrow(() => {
      res = importPlanOrReport(raw);
    });
    assert.equal(res.ok, false);
    assert.equal(res.errorCode, "INVALID_JSON");
    assert.equal(typeof res.error, "string");
    assert.ok(res.error.length > 0);
    assert.equal(res.data, null);
  }
});

test("导入异常 - 非法根类型与缺字段：应给出明确错误码", () => {
  const invalidRoots = [
    JSON.stringify(null),
    JSON.stringify([]),
    JSON.stringify("plain-string"),
    JSON.stringify(12345)
  ];
  for (const payload of invalidRoots) {
    const res = importPlanOrReport(payload);
    assert.equal(res.ok, false);
    assert.equal(res.errorCode, "INVALID_SCHEMA");
    assert.ok(res.error.length > 0);
  }

  const missingFields = [
    JSON.stringify({ name: "缺少 segments 的方案" }),
    JSON.stringify({ schema: "pension-calculator-comparison-report.v1", plans: { A: { name: "只有方案 A" } } }),
    JSON.stringify({ segments: [{ startYear: 2026, endYear: 2030 }] }),
    JSON.stringify({ segments: [{ startYear: "2026", endYear: 2030, monthlySalary: "abc" }] }),
    JSON.stringify({ segments: [null] })
  ];
  for (const payload of missingFields) {
    const res = importPlanOrReport(payload);
    assert.equal(res.ok, false);
    assert.equal(res.errorCode, "MISSING_REQUIRED_FIELDS", `应给出缺字段错误：${payload}`);
    assert.ok(res.error.length > 0);
  }
});

test("导入异常 - schema 版本不兼容：应拒绝并区分错误码", () => {
  const unsupported = [
    "pension-calculator-comparison-report.v0",
    "pension-calculator-comparison-report.v99",
    "pension-calculator-comparison-report.vNext"
  ];
  for (const schema of unsupported) {
    const res = importPlanOrReport(JSON.stringify({ schema, plans: { A: { segments: [] } } }));
    assert.equal(res.ok, false);
    assert.ok(["UNSUPPORTED_VERSION", "SCHEMA_MISMATCH"].includes(res.errorCode));
    assert.ok(res.error.length > 0);
  }
  assert.equal(
    importPlanOrReport(JSON.stringify({ schema: "pension-calculator-comparison-report.v99", plans: {} })).errorCode,
    "UNSUPPORTED_VERSION"
  );

  const wrongSystem = importPlanOrReport(JSON.stringify({ schema: "unknown-other-system.v1", segments: [] }));
  assert.equal(wrongSystem.ok, false);
  assert.equal(wrongSystem.errorCode, "SCHEMA_MISMATCH");

  const badFormat = importPlanOrReport(JSON.stringify({ schema: "invalid-version-string", segments: [] }));
  assert.equal(badFormat.ok, false);
  assert.equal(badFormat.errorCode, "SCHEMA_MISMATCH");
});

test("导入成功路径：缺 profileKey 时回退默认规则，返回 ok=true 与 data", () => {
  const res = importPlanOrReport(
    JSON.stringify({ segments: [{ startYear: 2026, endYear: 2030, monthlySalary: 15000 }] }),
    policyConfig.profiles
  );
  assert.equal(res.ok, true);
  assert.equal(res.error, null);
  assert.equal(res.errorCode, null);
  assert.equal(res.data.segments.length, 1);
  assert.equal(res.data.segments[0].profileKey, "CN_SH_2026");
});

test("导入正常路径 - 合法单方案：应正确恢复方案名称、设置参数与参保分段", () => {
  const payload = JSON.stringify({
    name: "上海+新加坡双段规划",
    settings: { currentAge: 32, retireAge: 65, inflationRate: 2.5, displayCurrency: "CNY" },
    segments: [
      { id: "seg-cn-1", profileKey: "CN_SH_2026", startYear: 2020, endYear: 2026, monthlySalary: 22000, wageGrowthRate: 4 },
      { id: "seg-sg-2", profileKey: "SG_CPF_2026_FRS", startYear: 2027, endYear: 2035, monthlySalary: 8500, wageGrowthRate: 3 }
    ]
  });

  const res = importPlanOrReport(payload, policyConfig.profiles);
  assert.equal(res.ok, true);
  assert.equal(res.error, null);
  assert.ok(res.data);

  const restored = res.data;
  assert.equal(restored.name, "上海+新加坡双段规划");
  assert.equal(restored.settings.currentAge, 32);
  assert.equal(restored.settings.retireAge, 65);
  assert.equal(restored.settings.inflationRate, 2.5);
  assert.equal(restored.settings.displayCurrency, "CNY");
  assert.equal(restored.segments.length, 2);
  assert.deepEqual(restored.segments.map((s) => s.profileKey), ["CN_SH_2026", "SG_CPF_2026_FRS"]);
  assert.deepEqual(restored.segments.map((s) => s.id), ["seg-cn-1", "seg-sg-2"]);
  assert.equal(restored.segments[1].monthlySalary, 8500);
});

test("导入正常路径 - 完整 v1 对比报告：应同时恢复方案 A / B 与 activePlanKey", () => {
  const payload = JSON.stringify({
    schema: "pension-calculator-comparison-report.v1",
    exportedAt: "2026-12-06T13:34:00.000Z",
    activePlanKey: "B",
    diff: { sameDisplayCurrency: true, nominalMonthlyDiff: 1200, presentValueMonthlyDiff: 850, totalYearsDiff: 3, summary: "方案 B 预计月领更高" },
    plans: {
      A: {
        name: "基准方案 A",
        settings: { currentAge: 35, retireAge: 63, inflationRate: 2, displayCurrency: "CNY" },
        segments: [
          { id: "a-seg-1", profileKey: "CN_BJ_2026", startYear: 2020, endYear: 2029, monthlySalary: 20000, wageGrowthRate: 3 }
        ]
      },
      B: {
        name: "跨国对比方案 B",
        settings: { currentAge: 35, retireAge: 67, inflationRate: 2, displayCurrency: "SGD" },
        segments: [
          { id: "b-seg-1", profileKey: "US_SSA_2026", startYear: 2020, endYear: 2025, monthlySalary: 9000, wageGrowthRate: 3 },
          { id: "b-seg-2", profileKey: "JP_TOKYO_KOSEI_2026", startYear: 2026, endYear: 2032, monthlySalary: 600000, wageGrowthRate: 2 }
        ]
      }
    }
  });

  const res = importPlanOrReport(payload, policyConfig.profiles);
  assert.equal(res.ok, true);
  assert.ok(res.data.plans, "对比报告应返回 plans 结构");

  const { A, B } = res.data.plans;
  assert.equal(res.data.activePlanKey, "B");

  assert.equal(A.name, "基准方案 A");
  assert.equal(A.segments.length, 1);
  assert.equal(A.segments[0].profileKey, "CN_BJ_2026");
  assert.equal(A.settings.retireAge, 63);

  assert.equal(B.name, "跨国对比方案 B");
  assert.equal(B.segments.length, 2);
  assert.deepEqual(B.segments.map((s) => s.profileKey), ["US_SSA_2026", "JP_TOKYO_KOSEI_2026"]);
  assert.deepEqual(B.segments.map((s) => s.id), ["b-seg-1", "b-seg-2"]);
  assert.equal(B.settings.retireAge, 67);
  assert.equal(B.settings.displayCurrency, "SGD");

  // 顶层 settings/segments 指向激活方案 B，方便单方案调用方直接使用
  assert.equal(res.data.settings.retireAge, 67);
  assert.equal(res.data.segments.length, 2);
});

test("导入正常路径 - v1 报告缺少 activePlanKey 时默认激活方案 A", () => {
  const payload = JSON.stringify({
    schema: "pension-calculator-comparison-report.v1",
    plans: {
      A: { name: "A", segments: [{ profileKey: "CN_SH_2026", startYear: 2026, endYear: 2030, monthlySalary: 18000 }] },
      B: { name: "B", segments: [{ profileKey: "CN_BJ_2026", startYear: 2026, endYear: 2030, monthlySalary: 19000 }] }
    }
  });
  const res = importPlanOrReport(payload, policyConfig.profiles);
  assert.equal(res.ok, true);
  assert.equal(res.data.activePlanKey, "A");
  assert.equal(res.data.name, "A");
  assert.equal(res.data.plans.B.name, "B");
});

test("导入容错：方案名含 HTML 特殊字符与超大金额时应原样保留", () => {
  const raw = {
    name: "<b>高薪 & 跨境</b> 方案",
    settings: { currentAge: 35, retireAge: 65 },
    segments: [
      { id: "seg-big", profileKey: "CN_SH_2026", startYear: 2026, endYear: 2026, monthlySalary: 1e12, wageGrowthRate: 0 }
    ]
  };
  const snapshot = JSON.stringify(raw);

  const result = importPlanOrReport(raw, policyConfig.profiles);

  assert.equal(result.ok, true);
  assertUnchanged(raw, snapshot, "导入不应修改入参");
  assert.equal(result.data.name, "<b>高薪 & 跨境</b> 方案", "方案名不应被转义或截断（转义交给渲染层）");
  assert.equal(result.data.segments[0].monthlySalary, 1000000000000, "超大金额应按数字原样保留，不得变成字符串或精度丢失");
  assert.equal(Number.isFinite(result.data.segments[0].monthlySalary), true);

  // 空 segments 现在是合法"空方案"（本轮起允许），缺失 segments 字段仍然拒绝
  const emptyResult = importPlanOrReport({ name: "空方案", settings: {}, segments: [] }, policyConfig.profiles);
  assert.equal(emptyResult.ok, true);
  assert.deepEqual(emptyResult.data.segments, []);
  const missingResult = importPlanOrReport({ name: "无分段字段", settings: {} }, policyConfig.profiles);
  assert.equal(missingResult.ok, false);
  assert.equal(missingResult.errorCode, "MISSING_REQUIRED_FIELDS");
  assert.equal(missingResult.data, null);
});


test("导入 - segments 为空数组的合法空方案应正常恢复且保持不可变", () => {
  const payload = {
    name: "空分段起步方案",
    settings: { currentAge: 28, retireAge: 65, inflationRatePercent: 2, displayCurrency: "CNY" },
    segments: []
  };
  const rawJson = JSON.stringify(payload);
  const objectSnapshot = JSON.stringify(payload);

  // 两种入参都支持：JSON 文本与已解析对象
  const fromText = importPlanOrReport(rawJson, policyConfig.profiles);
  const fromObject = importPlanOrReport(payload, policyConfig.profiles);

  assert.equal(rawJson, JSON.stringify(payload), "入参字符串不应被改写");
  assertUnchanged(payload, objectSnapshot, "入参对象不应被修改");

  for (const [label, result] of [["JSON 文本", fromText], ["已解析对象", fromObject]]) {
    assert.equal(result.ok, true, `${label}：空方案应被接受`);
    assert.equal(result.errorCode, null);
    assert.equal(result.data.name, "空分段起步方案", `${label}：方案名应保留`);
    assert.deepEqual(result.data.segments, [], `${label}：分段应保持空数组`);
    assert.deepEqual(result.data.settings, payload.settings, `${label}：settings 应原样保留`);
  }

  // 空方案进入引擎后应安全返回 0 年 0 元，而不是 NaN 或抛错
  const calc = calculatePensionPlan({
    segments: fromText.data.segments,
    policyConfig,
    currentAge: 28,
    retireAge: 65,
    inflationRatePercent: 2,
    displayCurrency: "CNY",
    ratesToCNY: fxConfig.ratesToCNY
  });
  assert.equal(calc.totalYears, 0);
  assert.equal(calc.totalDisplayMonthly, 0);
  assert.equal(calc.presentValueMonthly, 0);
  assert.deepEqual(calc.items, []);

  // 真正缺字段（segments 不是数组）仍被拒绝，避免把"忘了写"当"空方案"
  const missing = importPlanOrReport({ name: "无分段字段" }, policyConfig.profiles);
  assert.equal(missing.ok, false);
  assert.equal(missing.errorCode, "MISSING_REQUIRED_FIELDS");
});

test("导入 - 对比报告缺失、为空或非法 activePlanKey 时应稳定回落到方案 A", () => {
  const segment = { id: "seg-a-1", profileKey: "CN_SH_2026", startYear: 2024, endYear: 2028, monthlySalary: 20000, wageGrowthRate: 3 };
  const report = {
    schema: "pension-calculator-comparison-report.v1",
    plans: {
      A: { name: "方案 A（基准）", settings: { currentAge: 32, retireAge: 65 }, segments: [segment] },
      B: { name: "方案 B（延迟退休）", settings: { currentAge: 32, retireAge: 67 }, segments: [{ ...segment, id: "seg-b-1" }] }
    }
  };
  const snapshot = JSON.stringify(report);

  const noKey = importPlanOrReport(report, policyConfig.profiles);
  assertUnchanged(report, snapshot, "报告对象不应被修改");
  assert.equal(noKey.ok, true);
  assert.equal(noKey.data.activePlanKey, "A", "缺 activePlanKey 时默认激活方案 A");
  assert.deepEqual(Object.keys(noKey.data.plans).sort(), ["A", "B"], "两个方案都应保留");
  // 顶层 settings/segments 指向激活方案，兼容单方案调用方
  assert.equal(noKey.data.segments[0].id, "seg-a-1");
  assert.equal(noKey.data.settings.retireAge, 65);

  for (const badKey of ["", null, "Z", 0]) {
    const res = importPlanOrReport({ ...report, activePlanKey: badKey }, policyConfig.profiles);
    assert.equal(res.ok, true, `activePlanKey=${String(badKey)} 时仍应导入成功`);
    assert.equal(res.data.activePlanKey, "A", `activePlanKey=${String(badKey)} 应回落到 A`);
  }

  // 合法键 B 时按其激活，顶层字段随之切换
  const withB = importPlanOrReport({ ...report, activePlanKey: "B" }, policyConfig.profiles);
  assert.equal(withB.data.activePlanKey, "B");
  assert.equal(withB.data.segments[0].id, "seg-b-1");
  assert.equal(withB.data.settings.retireAge, 67);

  // 只有 A 没有 B 的报告（单侧方案）也能恢复
  const onlyA = importPlanOrReport({ plans: { A: report.plans.A } }, policyConfig.profiles);
  assert.equal(onlyA.ok, true);
  assert.equal(onlyA.data.activePlanKey, "A");
  assert.deepEqual(Object.keys(onlyA.data.plans), ["A"]);
});



test("报告 v2 导入：应带回覆盖补丁与规则库版本，非法补丁条目被丢弃且输入不可变", () => {
  const report = {
    schema: "pension-calculator-comparison-report.v2",
    schemaVersion: 2,
    baseConfigVersion: policyConfig.version,
    activePlanKey: "B",
    policyOverrides: {
      CN_SH_2026: { params: { maxBase: 46000 }, scenarioNote: "放宽上限" },
      SG_CPF_2026_FRS: "不是对象",
      DE_DRV_2026: null
    },
    plans: {
      A: {
        name: "方案 A",
        settings: { currentAge: 35, retireAge: 65, inflationRate: 2, displayCurrency: "CNY" },
        segments: [{ profileKey: "CN_SH_2026", startYear: 2026, endYear: 2030, monthlySalary: 20000, wageGrowthRate: 0 }]
      },
      B: {
        name: "方案 B",
        settings: { currentAge: 35, retireAge: 65, inflationRate: 2, displayCurrency: "CNY" },
        segments: [{ profileKey: "CN_SH_2026", startYear: 2026, endYear: 2030, monthlySalary: 20000, wageGrowthRate: 0 }]
      }
    }
  };
  const snapshot = JSON.stringify(report);

  const res = importPlanOrReport(report, policyConfig.profiles);
  assert.equal(res.ok, true);
  assert.equal(res.data.schemaVersion, 2);
  assert.equal(res.data.baseConfigVersion, policyConfig.version);
  assert.deepEqual(res.data.policyOverrides, {
    CN_SH_2026: { params: { maxBase: 46000 }, scenarioNote: "放宽上限" }
  });
  assertUnchanged(report, snapshot, "导入不应改写报告对象");

  // 补丁能直接喂给 applyPolicyOverrides 复现模拟口径
  const applied = applyPolicyOverrides(policyConfig, res.data.policyOverrides);
  assert.equal(applied.policyConfig.profiles.CN_SH_2026.params.maxBase, 46000);
  assert.deepEqual(applied.appliedProfileKeys, ["CN_SH_2026"]);
});

test("报告 v1 旧文件仍可导入：补丁为空、版本号回落为 1；v3 仍拒绝", () => {
  const v1 = {
    schema: "pension-calculator-comparison-report.v1",
    activePlanKey: "A",
    plans: {
      A: {
        name: "旧报告",
        settings: { currentAge: 35, retireAge: 65, inflationRate: 2, displayCurrency: "CNY" },
        segments: [{ profileKey: "CN_SH_2026", startYear: 2026, endYear: 2030, monthlySalary: 20000, wageGrowthRate: 0 }]
      }
    }
  };
  const res = importPlanOrReport(v1, policyConfig.profiles);
  assert.equal(res.ok, true);
  assert.equal(res.data.schemaVersion, 1);
  assert.deepEqual(res.data.policyOverrides, {});
  assert.equal(res.data.baseConfigVersion, null);

  const v3 = importPlanOrReport(
    JSON.stringify({ schema: "pension-calculator-comparison-report.v3", plans: { A: { segments: [] } } }),
    policyConfig.profiles
  );
  assert.equal(v3.ok, false);
  assert.equal(v3.errorCode, "UNSUPPORTED_VERSION");
});
