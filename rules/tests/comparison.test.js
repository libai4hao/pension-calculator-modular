import test from "node:test";
import assert from "node:assert/strict";

import { calculatePensionPlan as calculatePlanCore } from "../engine/calculator.js";
import { buildComparisonDiff } from "../engine/comparison.js";

import { policyConfig, fxConfig, assertUnchanged, approxEqual } from "./helpers/fixtures.js";

// 对比器本身与引擎无关；本文件仍按 legacy 逐段结果构造断言，显式固定 legacy。
const calculatePensionPlan = (input) => calculatePlanCore({ ...input, engineMode: "legacy" });



test("多方案对比（同币种 CNY）：应正确计算年限差、名义月领差与购买力现值差", () => {
  const resA = calculatePensionPlan({
    segments: [
      { profileKey: "CN_SH_2026", startYear: 2020, endYear: 2026, monthlySalary: 18000, wageGrowthRate: 0 }
    ],
    policyConfig,
    currentAge: 35,
    retireAge: 60,
    inflationRatePercent: 2,
    displayCurrency: "CNY",
    ratesToCNY: fxConfig.ratesToCNY
  });

  const resB = calculatePensionPlan({
    segments: [
      { profileKey: "CN_SH_2026", startYear: 2020, endYear: 2029, monthlySalary: 18000, wageGrowthRate: 0 }
    ],
    policyConfig,
    currentAge: 35,
    retireAge: 63,
    inflationRatePercent: 2,
    displayCurrency: "CNY",
    ratesToCNY: fxConfig.ratesToCNY
  });

  const diff = buildComparisonDiff(resA, resB);

  assert.equal(diff.sameDisplayCurrency, true);
  assert.equal(diff.currency, "CNY");
  assert.equal(diff.yearsDiff, 3);
  assert.equal(diff.yearsToRetireDiff, 3);
  assert.equal(diff.note, "差额口径为：方案 B 减 方案 A");

  const expectedNominalDiff = Number((resB.totalDisplayMonthly - resA.totalDisplayMonthly).toFixed(2));
  const expectedPvDiff = Number((resB.presentValueMonthly - resA.presentValueMonthly).toFixed(2));

  approxEqual(diff.nominalMonthlyDiff, expectedNominalDiff, 1e-2, "同币种名义月领差额应与两方案结果差一致");
  approxEqual(diff.presentValueMonthlyDiff, expectedPvDiff, 1e-2, "同币种购买力现值差额应与两方案结果差一致");
});

test("多方案对比（跨币种）：方案 A 与方案 B 展示币种不同时金额差额应置空并给出提示", () => {
  const resA = calculatePensionPlan({
    segments: [
      { profileKey: "SG_CPF_2026_FRS", startYear: 2026, endYear: 2030, monthlySalary: 7500, wageGrowthRate: 0 }
    ],
    policyConfig,
    currentAge: 35,
    retireAge: 65,
    inflationRatePercent: 2,
    displayCurrency: "SGD",
    ratesToCNY: fxConfig.ratesToCNY
  });

  const resB = calculatePensionPlan({
    segments: [
      { profileKey: "DE_DRV_2026", startYear: 2026, endYear: 2032, monthlySalary: 4600, wageGrowthRate: 0 }
    ],
    policyConfig,
    currentAge: 35,
    retireAge: 67,
    inflationRatePercent: 2,
    displayCurrency: "EUR",
    ratesToCNY: fxConfig.ratesToCNY
  });

  const diff = buildComparisonDiff(resA, resB);

  assert.equal(diff.sameDisplayCurrency, false);
  assert.deepEqual(diff.currencies, { planA: "SGD", planB: "EUR" });
  assert.equal(diff.nominalMonthlyDiff, null);
  assert.equal(diff.presentValueMonthlyDiff, null);
  assert.equal(diff.yearsDiff, 2);
  assert.equal(diff.yearsToRetireDiff, 2);
  assert.ok(diff.note.includes("展示币种不同"));
});

test("多方案对比：两套完全相同方案对比时差额应为 0", () => {
  const input = {
    segments: [
      { profileKey: "US_SSA_2026", startYear: 2026, endYear: 2030, monthlySalary: 9000, wageGrowthRate: 0 }
    ],
    policyConfig,
    currentAge: 40,
    retireAge: 67,
    inflationRatePercent: 1.5,
    displayCurrency: "USD",
    ratesToCNY: fxConfig.ratesToCNY
  };

  const resA = calculatePensionPlan(input);
  const resB = calculatePensionPlan(input);
  const diff = buildComparisonDiff(resA, resB);

  assert.equal(diff.sameDisplayCurrency, true);
  assert.equal(diff.currency, "USD");
  assert.equal(diff.yearsDiff, 0);
  assert.equal(diff.yearsToRetireDiff, 0);
  assert.equal(diff.nominalMonthlyDiff, 0);
  assert.equal(diff.presentValueMonthlyDiff, 0);
});

test("对比差异：结合政策覆盖说明输出月领、年限差异与覆盖摘要", () => {
  const resultA = {
    displayCurrency: "CNY",
    totalDisplayMonthly: 4200,
    presentValueMonthly: 3100,
    totalYears: 10,
    items: [{ profileKey: "CN_BJ_2026", appliedOverrides: [] }]
  };

  const resultB = {
    displayCurrency: "CNY",
    totalDisplayMonthly: 5150.5,
    presentValueMonthly: 3800.25,
    totalYears: 12,
    items: [
      {
        profileKey: "CN_BJ_2026",
        appliedOverrides: [
          {
            fields: ["params", "scenarioNote"],
            scenarioNote: "假设 2027 年起月缴费基数上限上调至 45000 元"
          }
        ]
      }
    ]
  };

  const diff = buildComparisonDiff(resultA, resultB);

  assert.equal(diff.sameDisplayCurrency, true);
  assert.equal(diff.nominalMonthlyDiff, 950.5);
  assert.equal(diff.presentValueMonthlyDiff, 700.25);
  assert.equal(diff.totalYearsDiff, 2);
  assert.deepEqual(diff.policyOverrides.A.appliedProfileKeys, []);
  assert.deepEqual(diff.policyOverrides.A.notes, []);
  assert.deepEqual(diff.policyOverrides.B.appliedProfileKeys, ["CN_BJ_2026"]);
  assert.deepEqual(diff.policyOverrides.B.notes, ["假设 2027 年起月缴费基数上限上调至 45000 元"]);
  assert.ok(diff.summary.includes("+950.50 CNY"));
  assert.ok(diff.summary.includes("+2 年"));
  assert.ok(diff.summary.includes("方案 B 政策覆盖：假设 2027 年起月缴费基数上限上调至 45000 元"));
});

test("对比差异：支持通过 options 显式传入政策覆盖元数据，并与自动扫描结果去重", () => {
  const diff = buildComparisonDiff(
    { displayCurrency: "SGD", totalDisplayMonthly: 1500, presentValueMonthly: 1200, totalYears: 8 },
    {
      displayCurrency: "SGD",
      totalDisplayMonthly: 1850,
      presentValueMonthly: 1480,
      totalYears: 8,
      items: [
        {
          profileKey: "SG_CPF_2026_FRS",
          appliedOverrides: [{ fields: ["params"], scenarioNote: "模拟 ERS 档位等效退休存款水平" }]
        }
      ]
    },
    {
      overrideMetaB: {
        appliedProfileKeys: ["SG_CPF_2026_FRS"],
        notes: ["模拟 ERS 档位等效退休存款水平"]
      }
    }
  );

  assert.equal(diff.nominalMonthlyDiff, 350);
  assert.equal(diff.totalYearsDiff, 0);
  assert.deepEqual(diff.policyOverrides.B.appliedProfileKeys, ["SG_CPF_2026_FRS"]);
  // 同一句说明只出现一次（Set 去重）
  assert.deepEqual(diff.policyOverrides.B.notes, ["模拟 ERS 档位等效退休存款水平"]);
  assert.equal((diff.summary.match(/模拟 ERS 档位等效退休存款水平/g) || []).length, 1);
});

test("对比差异：无覆盖信息时 policyOverrides 为空且 summary 仍可用；自无 scenarioNote 时回退为字段列表", () => {
  const plain = buildComparisonDiff(
    { displayCurrency: "CNY", totalDisplayMonthly: 100, presentValueMonthly: 80, totalYears: 5 },
    { displayCurrency: "CNY", totalDisplayMonthly: 140, presentValueMonthly: 100, totalYears: 6 }
  );
  assert.deepEqual(plain.policyOverrides.A, { appliedProfileKeys: [], notes: [] });
  assert.deepEqual(plain.policyOverrides.B, { appliedProfileKeys: [], notes: [] });
  assert.ok(!plain.summary.includes("政策覆盖"));

  const fallback = buildComparisonDiff(
    { displayCurrency: "CNY", totalDisplayMonthly: 100, presentValueMonthly: 80, totalYears: 5 },
    {
      displayCurrency: "CNY",
      totalDisplayMonthly: 140,
      presentValueMonthly: 100,
      totalYears: 6,
      items: [{ profileKey: "CN_GZ_2026", appliedOverrides: [{ fields: ["params", "effectiveToYear"] }] }]
    }
  );
  assert.deepEqual(fallback.policyOverrides.B.appliedProfileKeys, ["CN_GZ_2026"]);
  assert.deepEqual(fallback.policyOverrides.B.notes, ["CN_GZ_2026 覆盖字段：params, effectiveToYear"]);
});

test("对比差异：币种不同时应保留年限差异与覆盖说明，金额差额仍为 null", () => {
  const diff = buildComparisonDiff(
    { displayCurrency: "CNY", totalDisplayMonthly: 100, totalYears: 5 },
    {
      displayCurrency: "EUR",
      totalDisplayMonthly: 200,
      totalYears: 7,
      items: [{ profileKey: "DE_DRV_2026", appliedOverrides: [{ fields: ["params"], scenarioNote: "模拟缴费率上调" }] }]
    }
  );
  assert.equal(diff.sameDisplayCurrency, false);
  assert.equal(diff.nominalMonthlyDiff, null);
  assert.equal(diff.totalYearsDiff, 2);
  assert.ok(diff.summary.includes("展示币种不同"));
  assert.ok(diff.summary.includes("方案 B 政策覆盖：模拟缴费率上调"));
});

test("对比差异：仅方案 A 有政策覆盖时摘要只列 A 侧，B 侧保持空说明", () => {
  const resA = {
    totalDisplayMonthly: 1000,
    presentValueMonthly: 800,
    totalYears: 10,
    displayCurrency: "CNY",
    items: [{ profileKey: "CN_SH_2026", appliedOverrides: [{ fields: ["params"], scenarioNote: "A 侧上调上限" }] }]
  };
  const resB = {
    totalDisplayMonthly: 900,
    presentValueMonthly: 700,
    totalYears: 8,
    displayCurrency: "CNY",
    items: [{ profileKey: "CN_SH_2026" }]
  };

  const diff = buildComparisonDiff(resA, resB);

  assert.equal(diff.sameDisplayCurrency, true);
  assert.equal(diff.nominalMonthlyDiff, -100);
  assert.equal(diff.yearsDiff, -2);
  assert.deepEqual(diff.policyOverrides.A.appliedProfileKeys, ["CN_SH_2026"]);
  assert.deepEqual(diff.policyOverrides.A.notes, ["A 侧上调上限"]);
  assert.deepEqual(diff.policyOverrides.B.appliedProfileKeys, [], "B 侧没有覆盖时应为空数组而不是 undefined");
  assert.deepEqual(diff.policyOverrides.B.notes, []);
  assert.match(diff.summary, /方案 A 政策覆盖：A 侧上调上限/);
  assert.doesNotMatch(diff.summary, /方案 B 政策覆盖/, "B 侧无覆盖时不应出现空的 B 侧说明");

  // 双方都无覆盖时摘要里不出现任何"政策覆盖"字样
  const noOverrides = buildComparisonDiff(
    { totalDisplayMonthly: 1, presentValueMonthly: 1, totalYears: 1, displayCurrency: "CNY", items: [{ profileKey: "CN_SH_2026" }] },
    { totalDisplayMonthly: 2, presentValueMonthly: 2, totalYears: 2, displayCurrency: "CNY", items: [{ profileKey: "CN_SH_2026" }] }
  );
  assert.doesNotMatch(noOverrides.summary, /政策覆盖/);
  assert.deepEqual(noOverrides.policyOverrides.A.notes, []);
  assert.deepEqual(noOverrides.policyOverrides.B.notes, []);
});

test("对比差异：应汇总方案间国别开始劳动年龄差异，缺失或相等时不产生噪声", () => {
  const resA = {
    displayCurrency: "CNY",
    totalDisplayMonthly: 1000,
    presentValueMonthly: 800,
    totalYears: 10,
    items: [
      { profileKey: "SG_CPF_2026_FRS", laborStartAge: 21 },
      { profileKey: "CN_SH_2026", laborStartAge: 22 }
    ]
  };
  const resB = {
    displayCurrency: "CNY",
    totalDisplayMonthly: 1200,
    presentValueMonthly: 900,
    totalYears: 12,
    items: [
      { profileKey: "CN_SH_2026", laborStartAge: 20 },
      { profileKey: "SG_CPF_2026_FRS", laborStartAge: 22 }
    ]
  };

  const diff = buildComparisonDiff(resA, resB);
  assert.deepEqual(diff.laborStartAgeDiffs, [
    { profileKey: "CN_SH_2026", country: "CN", label: "中国", planA: 22, planB: 20 },
    { profileKey: "SG_CPF_2026_FRS", country: "SG", label: "新加坡", planA: 21, planB: 22 }
  ], "应按 profileKey 升序输出两侧取值");

  // 传递关系：A→B 的差值方向与 summary 的「B 减 A」口径一致，不额外改动 summary 文本
  assert.equal(diff.summary.includes("国家/地区开始劳动年龄差异：中国 22→20 岁、新加坡 21→22 岁"), true, "劳龄差异应追加在摘要末尾");

  // 两侧一致 → 空数组
  const same = buildComparisonDiff(resA, {
    ...resB,
    items: [{ profileKey: "CN_SH_2026", laborStartAge: 22 }, { profileKey: "SG_CPF_2026_FRS", laborStartAge: 21 }]
  });
  assert.deepEqual(same.laborStartAgeDiffs, []);

  // 一侧未解析出数值（未配置 laborStartAge 的旧结果）→ 跳过，不报"22 → undefined"
  const partial = buildComparisonDiff(resA, { ...resB, items: [{ profileKey: "CN_SH_2026" }] });
  assert.deepEqual(partial.laborStartAgeDiffs, []);

  // 跨币种分支同样带上该字段，结构保持一致
  const crossCurrency = buildComparisonDiff(resA, { ...resB, displayCurrency: "USD" });
  assert.equal(crossCurrency.sameDisplayCurrency, false);
  assert.deepEqual(crossCurrency.laborStartAgeDiffs, diff.laborStartAgeDiffs);
});


test("对比差异 - 各国劳动起始年龄不同时摘要应写出差异明细，且金额与年限差额仍有限", () => {
  // 注意：buildComparisonDiff 的入参是 calculatePensionPlan 的「结果」，不是带 policyConfig 的方案定义；
  // 方案定义里的 laborStartAgeByCountry 根本不会被读取，真正被比较的是 items[].laborStartAge（解析后的值）
  const resA = {
    displayCurrency: "CNY",
    totalDisplayMonthly: 6200,
    presentValueMonthly: 4100,
    totalYears: 25,
    items: [
      { profileKey: "CN_SH_2026", country: "CN", laborStartAge: 22 },
      { profileKey: "SG_CPF_2026_FRS", country: "SG", laborStartAge: 21 }
    ]
  };
  const resB = {
    displayCurrency: "CNY",
    totalDisplayMonthly: 6750,
    presentValueMonthly: 4480,
    totalYears: 27,
    items: [
      { profileKey: "CN_SH_2026", country: "CN", laborStartAge: 20 },
      { profileKey: "SG_CPF_2026_FRS", country: "SG", laborStartAge: 22 }
    ]
  };
  const snapshotA = JSON.stringify(resA);
  const snapshotB = JSON.stringify(resB);

  const diff = buildComparisonDiff(resA, resB);

  assertUnchanged(resA, snapshotA, "方案 A 结果不应被修改");
  assertUnchanged(resB, snapshotB, "方案 B 结果不应被修改");

  assert.deepEqual(diff.laborStartAgeDiffs, [
    { profileKey: "CN_SH_2026", country: "CN", label: "中国", planA: 22, planB: 20 },
    { profileKey: "SG_CPF_2026_FRS", country: "SG", label: "新加坡", planA: 21, planB: 22 }
  ]);
  assert.equal(
    diff.summary.includes("国家/地区开始劳动年龄差异：中国 22→20 岁、新加坡 21→22 岁"),
    true,
    "摘要应体现每个 profile 的劳龄变化"
  );
  // 金额与年限差额不受劳龄差异影响，仍是有限数值
  assert.equal(diff.nominalMonthlyDiff, 550);
  assert.equal(diff.presentValueMonthlyDiff, 380);
  assert.equal(diff.yearsDiff, 2);
  for (const value of [diff.nominalMonthlyDiff, diff.presentValueMonthlyDiff, diff.yearsDiff]) {
    assert.equal(Number.isFinite(value), true);
  }
  assert.match(diff.summary, /名义月领差异 \+550\.00 CNY/);
});

test("对比差异 - 各国劳动起始年龄一致（或单侧未配置）时摘要不得出现劳龄差异", () => {
  const sharedItems = [
    { profileKey: "CN_SH_2026", laborStartAge: 22 },
    { profileKey: "DE_DRV_2026", laborStartAge: 20 }
  ];
  const resA = { displayCurrency: "CNY", totalDisplayMonthly: 5500, presentValueMonthly: 3800, totalYears: 20, items: sharedItems };
  const resB = { displayCurrency: "CNY", totalDisplayMonthly: 5500, presentValueMonthly: 3800, totalYears: 20, items: structuredClone(sharedItems) };

  const diff = buildComparisonDiff(resA, resB);
  assert.deepEqual(diff.laborStartAgeDiffs, []);
  assert.equal(diff.summary.includes("劳动"), false, "两边一致时不应出现任何劳龄相关文案");
  assert.doesNotMatch(diff.summary, /laborStartAge/);
  assert.equal(diff.nominalMonthlyDiff, 0);
  assert.equal(diff.yearsDiff, 0);
  // 输入不被修改
  assert.deepEqual(resA.items, sharedItems);
  assert.deepEqual(resB.items, sharedItems);

  // 单侧未配置 laborStartAge（旧结果）时同样不报差异，避免"22 → undefined"
  const legacy = buildComparisonDiff(resA, { ...resB, items: [{ profileKey: "CN_SH_2026" }, { profileKey: "DE_DRV_2026" }] });
  assert.deepEqual(legacy.laborStartAgeDiffs, []);
  assert.equal(legacy.summary.includes("劳动"), false);
});

test("对比差异 - 方案 A/B 展示币种不同（CNY vs USD）时应输出跨币种摘要、不做金额相减且不改动输入", () => {
  const buildResult = (laborStartAge, displayCurrency) =>
    calculatePensionPlan({
      segments: [
        { profileKey: "CN_SH_2026", startYear: 2026, endYear: 2032, monthlySalary: 20000, wageGrowthRate: 3, laborStartAge }
      ],
      policyConfig,
      currentAge: 30,
      retireAge: 63,
      inflationRatePercent: 2,
      displayCurrency,
      ratesToCNY: fxConfig.ratesToCNY
    });

  const resA = buildResult(20, "CNY");
  const resB = buildResult(22, "USD");
  const snapshotA = JSON.stringify(resA);
  const snapshotB = JSON.stringify(resB);

  const diff = buildComparisonDiff(resA, resB);

  // 输入不可变性：结果对象仍带 items / workingSegments，对比不得原地写入任何字段
  assertUnchanged(resA, snapshotA, "方案 A 的结果对象不应被对比改写");
  assertUnchanged(resB, snapshotB, "方案 B 的结果对象不应被对比改写");

  assert.equal(diff.sameDisplayCurrency, false);
  assert.deepEqual(diff.currencies, { planA: "CNY", planB: "USD" });

  // 金额差额必须严格为 null（不是 0、不是 NaN）：跨币种数字没有可比口径
  assert.strictEqual(diff.nominalMonthlyDiff, null);
  assert.strictEqual(diff.presentValueMonthlyDiff, null);

  // 年限与劳龄不受币种影响，照常给出
  assert.equal(diff.yearsDiff, 0);
  assert.equal(diff.totalYearsDiff, 0);
  assert.equal(diff.yearsToRetireDiff, 0);
  assert.deepEqual(diff.laborStartAgeDiffs, [
    { profileKey: "CN_SH_2026", country: "CN", label: "中国", planA: 20, planB: 22 }
  ]);

  assert.ok(diff.summary.includes("展示币种不同"), "摘要应点明币种不同");
  assert.ok(diff.summary.includes("A: CNY / B: USD"), "摘要应带上两侧币种代码");
  assert.ok(diff.summary.includes("中国 20→22 岁"), "跨币种分支同样应追加劳龄差异");
  assert.ok(diff.note.includes("未直接计算金额差额"));

  // 安全字符检查：不得把 null / undefined / NaN 拼进用户可见文案
  for (const text of [diff.summary, diff.note]) {
    assert.ok(!/NaN|undefined|Infinity|\[object Object\]/.test(text), `文案不应含占位垃圾：${text}`);
  }
  // 摘要里不应出现被跨币种相减后的金额文本
  assert.ok(!diff.summary.includes(resA.totalDisplayMonthly.toFixed(2)), "跨币种摘要不应出现方案 A 的金额");
  assert.ok(!diff.summary.includes(resB.totalDisplayMonthly.toFixed(2)), "跨币种摘要不应出现方案 B 的金额");

  // 正向/反向对称：交换两侧只改变币种标注与劳龄方向，不改变"金额置空"的判定
  const reversed = buildComparisonDiff(resB, resA);
  assert.deepEqual(reversed.currencies, { planA: "USD", planB: "CNY" });
  assert.strictEqual(reversed.nominalMonthlyDiff, null);
  assert.deepEqual(reversed.laborStartAgeDiffs, [
    { profileKey: "CN_SH_2026", country: "CN", label: "中国", planA: 22, planB: 20 }
  ]);
});

test("对比差异 - 精简结果对象（无 items / 无现值字段）跨币种时仍应安全返回，且字段名须为 nominalMonthlyDiff", () => {
  const resA = { displayCurrency: "CNY", totalDisplayMonthly: 6400, totalYears: 24 };
  const resB = { displayCurrency: "EUR", totalDisplayMonthly: 1150, totalYears: 26 };
  const snapshotA = JSON.stringify(resA);
  const snapshotB = JSON.stringify(resB);

  const diff = buildComparisonDiff(resA, resB);

  assertUnchanged(resA, snapshotA);
  assertUnchanged(resB, snapshotB);

  assert.equal(diff.sameDisplayCurrency, false);
  assert.strictEqual(diff.nominalMonthlyDiff, null);
  assert.strictEqual(diff.presentValueMonthlyDiff, null);
  assert.equal(diff.yearsDiff, 2);
  assert.ok(diff.summary.includes("+2 年"), "缺 yearsToRetire / items 时年限差异仍应给出");
  assert.deepEqual(diff.policyOverrides, { A: { appliedProfileKeys: [], notes: [] }, B: { appliedProfileKeys: [], notes: [] } });
  assert.deepEqual(diff.laborStartAgeDiffs, []);

  // 字段名契约：报告里写的 monthlyDiff / presentValueDiff / yearsDiff 三个名字只有一个真实存在，
  // 用 `diff.monthlyDiff ?? 0` 断言会永远是 0，属于假绿，必须按真实字段名断言
  assert.strictEqual(diff.monthlyDiff, undefined);
  assert.strictEqual(diff.presentValueDiff, undefined);
  assert.equal(typeof diff.yearsDiff, "number");

  // 键集合固定，防止后续重构悄悄改名或新增未渲染字段
  assert.deepEqual(
    Object.keys(diff).sort(),
    [
      "currencies",
      "laborStartAgeDiffs",
      "nominalMonthlyDiff",
      "note",
      "policyOverrides",
      "presentValueMonthlyDiff",
      "sameDisplayCurrency",
      "summary",
      "totalYearsDiff",
      "yearsDiff",
      "yearsToRetireDiff"
    ],
    "跨币种分支的返回字段集合应与实现一致"
  );
  assert.ok(!/NaN|undefined|Infinity/.test(JSON.stringify(diff)));
});

test("对比差异 - 开始劳动年龄差异必须以 policies.json 配置为真源（同一分段、不同配置口径）", () => {
  const segments = [
    { id: "seg-labor-cn", profileKey: "CN_SH_2026", startYear: 2026, endYear: 2030, monthlySalary: 20000, wageGrowthRate: 3 }
  ];
  const base = {
    segments,
    currentAge: 30,
    currentYear: 2026,
    retireAge: 65,
    inflationRatePercent: 2,
    displayCurrency: "CNY",
    ratesToCNY: fxConfig.ratesToCNY
  };

  const strippedConfig = structuredClone(policyConfig);
  delete strippedConfig.defaultLaborStartAge;
  // 国别兜底表也要一并剥掉，否则回退会停在 country 层（16）而不是 fallback（18）
  delete strippedConfig.laborStartAgeByCountry;
  for (const profile of Object.values(strippedConfig.profiles)) {
    delete profile.laborStartAge;
  }
  const strippedSnapshot = JSON.stringify(strippedConfig);
  const configSnapshot = JSON.stringify(policyConfig);

  const resA = calculatePensionPlan({ ...base, policyConfig });
  const resB = calculatePensionPlan({ ...base, policyConfig: strippedConfig });
  const diff = buildComparisonDiff(resA, resB);

  assertUnchanged(policyConfig, configSnapshot);
  assertUnchanged(strippedConfig, strippedSnapshot);

  // 方案 A 取配置里的 20 岁，方案 B 未配置回退 18 岁
  assert.equal(resA.items[0].laborStartAge, 20);
  assert.equal(resA.items[0].laborStartAgeSource, "profile");
  assert.equal(resB.items[0].laborStartAge, 18);
  assert.equal(resB.items[0].laborStartAgeSource, "fallback");
  assert.deepEqual(diff.laborStartAgeDiffs, [
    { profileKey: "CN_SH_2026", country: "CN", label: "中国", planA: 20, planB: 18 }
  ]);
  assert.match(diff.summary, /中国 20→18 岁/);

  // 两侧配置一致时不产生差异条目
  const same = buildComparisonDiff(resA, calculatePensionPlan({ ...base, policyConfig }));
  assert.deepEqual(same.laborStartAgeDiffs, []);
  assert.equal(same.summary.includes("国家/地区开始劳动年龄差异"), false);
});

test("方案对比差异 - 两方案 laborStartAge 不同（20 vs 26）时应检出差异、写进摘要且三方输入不可变", () => {
  const planA = {
    segments: [{ id: "seg-comp-labor-a", profileKey: "CN_SH_2026", startYear: 2024, endYear: 2034, monthlySalary: 22000, wageGrowthRate: 0 }],
    policyConfig,
    currentAge: 30,
    retireAge: 60,
    currentYear: 2026,
    inflationRatePercent: 2,
    displayCurrency: "CNY",
    ratesToCNY: fxConfig.ratesToCNY,
    laborStartAge: 20
  };
  const planB = { ...planA, laborStartAge: 26, segments: [{ ...planA.segments[0], id: "seg-comp-labor-b" }] };

  const planASnapshot = JSON.stringify(planA);
  const planBSnapshot = JSON.stringify(planB);
  const configSnapshot = JSON.stringify(policyConfig);
  const ratesSnapshot = JSON.stringify(fxConfig.ratesToCNY);

  const resA = calculatePensionPlan(planA);
  const resB = calculatePensionPlan(planB);
  const diff = buildComparisonDiff(resA, resB);

  // 输入不可变：方案 A / 方案 B / 政策配置 / 汇率
  assertUnchanged(planA, planASnapshot, "方案 A 不应被对比过程改写");
  assertUnchanged(planB, planBSnapshot, "方案 B 不应被对比过程改写");
  assertUnchanged(policyConfig, configSnapshot, "政策配置不应被对比过程改写");
  assertUnchanged(fxConfig.ratesToCNY, ratesSnapshot, "汇率表不应被对比过程改写");

  // 差异检出：数值来自方案级设置，来源标记为 plan
  assert.equal(resA.items[0].laborStartAge, 20);
  assert.equal(resB.items[0].laborStartAge, 26);
  assert.equal(resA.items[0].laborStartAgeSource, "plan");
  assert.equal(resB.items[0].laborStartAgeSource, "plan");
  assert.deepEqual(diff.laborStartAgeDiffs, [
    { profileKey: "CN_SH_2026", country: "CN", label: "中国", planA: 20, planB: 26 }
  ]);
  assert.ok(diff.summary.includes("20→26 岁"), `摘要应写出劳龄差异，实际：${diff.summary}`);

  // 差异只做标注，不裁剪年限：金额差额仍为 0，且没有 NaN / undefined 泄漏
  assert.equal(diff.yearsDiff, 0);
  assert.equal(diff.nominalMonthlyDiff, 0);
  assert.equal(diff.presentValueMonthlyDiff, 0);
  const serialized = JSON.stringify(diff);
  assert.equal(serialized.includes("NaN"), false);
  assert.equal(serialized.includes("undefined"), false);
});

test("方案对比差异 - 劳龄差异与'起算年早于劳动起始年'告警可并存，且不因差异刷出 NaN", () => {
  const base = {
    segments: [{ profileKey: "CN_SH_2026", startYear: 2020, endYear: 2024, monthlySalary: 18000, wageGrowthRate: 0 }],
    policyConfig,
    currentAge: 40,
    retireAge: 60,
    currentYear: 2026, // 出生年 = 2026 - 40 = 1986，起算年 2020 落在两个劳龄之间，用于区分"告警/不告警"
    inflationRatePercent: 2,
    displayCurrency: "CNY",
    ratesToCNY: fxConfig.ratesToCNY
  };

  // 起算年 2020、出生年 1986：26 岁对应 2012（不告警），40 岁对应 2026（告警）
  const resA = calculatePensionPlan({ ...base, laborStartAge: 26 });
  const resB = calculatePensionPlan({ ...base, laborStartAge: 40 });

  assert.equal(resA.laborStartAgeIssues.length, 0);
  assert.equal(resB.laborStartAgeIssues.length, 1);
  assert.equal(resB.laborStartAgeIssues[0].laborStartAge, 40);
  assert.equal(resB.laborStartAgeIssues[0].laborStartYear, 2026);
  assert.ok(resB.warnings.some((w) => w.includes("早于该国劳动起始年")));

  const diff = buildComparisonDiff(resA, resB);
  assert.deepEqual(diff.laborStartAgeDiffs, [
    { profileKey: "CN_SH_2026", country: "CN", label: "中国", planA: 26, planB: 40 }
  ]);
  assert.equal(JSON.stringify(diff).includes("NaN"), false);
  assert.equal(Number.isFinite(diff.nominalMonthlyDiff), true);
});
