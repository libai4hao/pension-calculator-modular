import test from "node:test";
import assert from "node:assert/strict";

import { applyPolicyOverrides, collectPolicyEffectiveYears, partitionSegmentsByPolicyBoundaries } from "../engine/policy-resolver.js";
import { calculatePensionPlan as calculatePlanCore } from "../engine/calculator.js";
import { buildComparisonDiff } from "../engine/comparison.js";

import { rawPolicyConfig, fxConfig, assertUnchanged } from "./helpers/fixtures.js";

// 本文件校验“先覆盖再切分”的 legacy 路径与逐段 items；显式固定 legacy。
const calculatePensionPlan = (input) => calculatePlanCore({ ...input, engineMode: "legacy" });



test("局部覆盖：仅修改指定字段且不污染原始 policyConfig", () => {
  const originalFrs = rawPolicyConfig.profiles.SG_CPF_2026_FRS.params.targetRetirementSum;
  const originalCurrency = rawPolicyConfig.profiles.SG_CPF_2026_FRS.currency;
  const originalSnapshot = JSON.stringify(rawPolicyConfig.profiles.SG_CPF_2026_FRS);

  const { policyConfig: overriddenConfig, appliedProfileKeys, unmatchedProfileKeys } =
    applyPolicyOverrides(rawPolicyConfig, {
      SG_CPF_2026_FRS: {
        params: { targetRetirementSum: originalFrs * 1.1 },
        scenarioNote: "模拟上调 10% 退休存款基准"
      }
    });

  assert.deepEqual(appliedProfileKeys, ["SG_CPF_2026_FRS"]);
  assert.deepEqual(unmatchedProfileKeys, []);
  assert.equal(
    overriddenConfig.profiles.SG_CPF_2026_FRS.params.targetRetirementSum,
    originalFrs * 1.1
  );
  assert.equal(overriddenConfig.profiles.SG_CPF_2026_FRS.currency, originalCurrency);

  // 原始配置逐字节不变（含嵌套 params）
  assertUnchanged(rawPolicyConfig.profiles.SG_CPF_2026_FRS, originalSnapshot);

  // 覆盖记录写入 profile，便于报告标注模拟口径
  const history = overriddenConfig.profiles.SG_CPF_2026_FRS.appliedOverrides;
  assert.equal(history.length, 1);
  assert.ok(history[0].fields.includes("params.targetRetirementSum"));
  assert.equal(history[0].scenarioNote, "模拟上调 10% 退休存款基准");
});

test("局部覆盖：可多次叠加，覆盖历史累计且不相互覆盖", () => {
  const once = applyPolicyOverrides(rawPolicyConfig, {
    CN_BJ_2026: { params: { maxBase: 40000 }, scenarioNote: "第一次" }
  }).policyConfig;

  const twice = applyPolicyOverrides(once, {
    CN_BJ_2026: { params: { maxBase: 42000 }, scenarioNote: "第二次" }
  }).policyConfig;

  assert.equal(twice.profiles.CN_BJ_2026.params.maxBase, 42000);
  // 第一次未提及的字段仍保留原值
  assert.equal(twice.profiles.CN_BJ_2026.params.minBase, 7270);
  assert.equal(twice.profiles.CN_BJ_2026.appliedOverrides.length, 2);
});

test("局部覆盖：未知 profileKey 应归入 unmatchedProfileKeys 而不报错", () => {
  const { appliedProfileKeys, unmatchedProfileKeys, policyConfig } = applyPolicyOverrides(
    rawPolicyConfig,
    { NON_EXISTENT_PROFILE_2030: { maxBase: 50000 } }
  );

  assert.deepEqual(appliedProfileKeys, []);
  assert.deepEqual(unmatchedProfileKeys, ["NON_EXISTENT_PROFILE_2030"]);
  assert.equal(Object.prototype.hasOwnProperty.call(policyConfig.profiles, "NON_EXISTENT_PROFILE_2030"), false);
  assert.equal(Object.keys(policyConfig.profiles).length, Object.keys(rawPolicyConfig.profiles).length);
});

test("局部覆盖：undefined 值不应抹除原配置，非法入参应安全降级", () => {
  const { policyConfig } = applyPolicyOverrides(rawPolicyConfig, {
    CN_BJ_2026: { params: { maxBase: undefined }, currency: undefined, note: "换一条说明" }
  });
  assert.equal(policyConfig.profiles.CN_BJ_2026.params.maxBase, 36348);
  assert.equal(policyConfig.profiles.CN_BJ_2026.currency, "CNY");
  assert.equal(policyConfig.profiles.CN_BJ_2026.note, "换一条说明");

  const empty = applyPolicyOverrides(undefined, null);
  assert.deepEqual(empty.policyConfig.profiles, {});
  assert.deepEqual(empty.appliedProfileKeys, []);
});

test("政策变动模拟：上调缴费基数上限应提升高薪参保段的测算结果", () => {
  const segments = [
    { profileKey: "CN_BJ_2026", startYear: 2026, endYear: 2026, monthlySalary: 80000, wageGrowthRate: 0 }
  ];
  const planInput = {
    segments,
    currentAge: 35,
    retireAge: 63,
    inflationRatePercent: 0,
    displayCurrency: "CNY",
    ratesToCNY: fxConfig.ratesToCNY
  };

  const baseline = calculatePensionPlan({ ...planInput, policyConfig: rawPolicyConfig });

  const { policyConfig: raisedCapConfig, appliedProfileKeys } = applyPolicyOverrides(rawPolicyConfig, {
    CN_BJ_2026: { params: { maxBase: 80000 }, scenarioNote: "取消/大幅上调月缴费基数上限模拟" }
  });
  assert.deepEqual(appliedProfileKeys, ["CN_BJ_2026"]);

  const simulated = calculatePensionPlan({ ...planInput, policyConfig: raisedCapConfig });

  assert.ok(
    simulated.totalDisplayMonthly > baseline.totalDisplayMonthly,
    `模拟结果应高于基准：${simulated.totalDisplayMonthly} vs ${baseline.totalDisplayMonthly}`
  );
  assert.equal(simulated.items[0].country, "CN");
});

test("政策变动模拟：把覆盖写错层级（顶层 maxBase 而非 params.maxBase）应不产生任何效果", () => {
  const segments = [
    { profileKey: "CN_BJ_2026", startYear: 2026, endYear: 2026, monthlySalary: 80000, wageGrowthRate: 0 }
  ];
  const planInput = {
    segments,
    currentAge: 35,
    retireAge: 63,
    inflationRatePercent: 0,
    displayCurrency: "CNY",
    ratesToCNY: fxConfig.ratesToCNY
  };

  const baseline = calculatePensionPlan({ ...planInput, policyConfig: rawPolicyConfig });
  const { policyConfig: wrongLayer } = applyPolicyOverrides(rawPolicyConfig, {
    CN_BJ_2026: { maxBase: 80000 }
  });
  const wrongResult = calculatePensionPlan({ ...planInput, policyConfig: wrongLayer });

  // 策略只读 profile.params，顶层字段被静默忽略——这层"静默失败"必须由测试钉死
  assert.equal(wrongResult.totalDisplayMonthly, baseline.totalDisplayMonthly);
});

test("政策变动模拟：上调新加坡退休存款档位应提升月领测算", () => {
  const planInput = {
    segments: [
      { profileKey: "SG_CPF_2026_FRS", startYear: 2026, endYear: 2035, monthlySalary: 7500, wageGrowthRate: 3.5 }
    ],
    currentAge: 35,
    retireAge: 65,
    inflationRatePercent: 0,
    displayCurrency: "SGD",
    ratesToCNY: fxConfig.ratesToCNY
  };

  const baseline = calculatePensionPlan({ ...planInput, policyConfig: rawPolicyConfig });
  const { policyConfig: raisedSum } = applyPolicyOverrides(rawPolicyConfig, {
    SG_CPF_2026_FRS: { params: { targetRetirementSum: 330600 }, scenarioNote: "模拟档位由 FRS 上调至 1.5 倍 FRS" }
  });
  const simulated = calculatePensionPlan({ ...planInput, policyConfig: raisedSum });

  assert.ok(simulated.totalDisplayMonthly > baseline.totalDisplayMonthly);
});

test("局部覆盖：多 profile 同时覆盖，互不影响且各自记录", () => {
  const { policyConfig, appliedProfileKeys } = applyPolicyOverrides(rawPolicyConfig, {
    CN_BJ_2026: { params: { maxBase: 40000 } },
    JP_TOKYO_KOSEI_2026: { params: { standardRemunerationCapMonthly: 700000 }, effectiveToYear: 2030 }
  });

  assert.deepEqual(appliedProfileKeys, ["CN_BJ_2026", "JP_TOKYO_KOSEI_2026"]);
  assert.equal(policyConfig.profiles.CN_BJ_2026.params.maxBase, 40000);
  assert.equal(policyConfig.profiles.JP_TOKYO_KOSEI_2026.params.standardRemunerationCapMonthly, 700000);
  assert.equal(policyConfig.profiles.JP_TOKYO_KOSEI_2026.effectiveToYear, 2030);
  // 未点名的 profile 不受影响
  assert.equal(policyConfig.profiles.CN_SH_2026.params.maxBase, rawPolicyConfig.profiles.CN_SH_2026.params.maxBase);
  assert.deepEqual(policyConfig.profiles.CN_SH_2026.appliedOverrides, undefined);
});

test("局部覆盖：嵌套对象逐层合并，数组整体替换而非拼接", () => {
  const base = {
    profiles: {
      MIX: {
        params: { a: 1, nested: { x: 1, y: 2 }, list: [1, 2, 3] }
      }
    }
  };
  const { policyConfig } = applyPolicyOverrides(base, {
    MIX: { params: { nested: { y: 20 }, list: [9] } }
  });

  assert.deepEqual(policyConfig.profiles.MIX.params, { a: 1, nested: { x: 1, y: 20 }, list: [9] });
  // 原对象各层均未被改动
  assert.deepEqual(base.profiles.MIX.params, { a: 1, nested: { x: 1, y: 2 }, list: [1, 2, 3] });
});

test("局部覆盖 - 多 profile 同时覆盖：多个目标各自生效，未覆盖 profile 与原始配置不受影响", () => {
  const rawSnapshot = JSON.stringify(rawPolicyConfig);

  const { policyConfig: nextConfig, appliedProfileKeys, unmatchedProfileKeys } = applyPolicyOverrides(
    rawPolicyConfig,
    {
      CN_BJ_2026: { params: { maxBase: 45000 }, scenarioNote: "北京基数上限上调情景" },
      JP_TOKYO_KOSEI_2026: { params: { standardRemunerationCapMonthly: 750000 }, scenarioNote: "东京标准报酬上限上调情景" }
    }
  );

  assert.deepEqual(appliedProfileKeys, ["CN_BJ_2026", "JP_TOKYO_KOSEI_2026"]);
  assert.deepEqual(unmatchedProfileKeys, []);
  assert.equal(nextConfig.profiles.CN_BJ_2026.params.maxBase, 45000);
  assert.equal(nextConfig.profiles.JP_TOKYO_KOSEI_2026.params.standardRemunerationCapMonthly, 750000);
  // 两个 profile 各自的覆盖记录互不串联
  assert.deepEqual(nextConfig.profiles.CN_BJ_2026.appliedOverrides[0].scenarioNote, "北京基数上限上调情景");
  assert.deepEqual(nextConfig.profiles.JP_TOKYO_KOSEI_2026.appliedOverrides[0].scenarioNote, "东京标准报酬上限上调情景");

  // 未点名的 profile 完全不变（含 params 与是否被写过覆盖记录）
  const originalShParams = JSON.stringify(rawPolicyConfig.profiles.CN_SH_2026.params);
  assertUnchanged(nextConfig.profiles.CN_SH_2026.params, originalShParams);
  assert.equal(nextConfig.profiles.CN_SH_2026.appliedOverrides, undefined);

  // 原始配置整体保持不变（不只是被点名的两个 profile）
  assertUnchanged(rawPolicyConfig, rawSnapshot, "传入的 policyConfig 不应被就地修改");
});

test("局部覆盖 - 顶层同名字段不进入 params：多 profile 场景下覆盖被记录但对测算无效", () => {
  const { policyConfig: nextConfig, appliedProfileKeys } = applyPolicyOverrides(rawPolicyConfig, {
    CN_BJ_2026: { maxBase: 45000 },
    JP_TOKYO_KOSEI_2026: { maxBase: 750000 }
  });

  // 覆盖被"接受"了，字段落在 profile 顶层
  assert.deepEqual(appliedProfileKeys, ["CN_BJ_2026", "JP_TOKYO_KOSEI_2026"]);
  assert.equal(nextConfig.profiles.CN_BJ_2026.maxBase, 45000);
  // 但策略只读 params，业务参数没变（静默无效，必须由测试钉死）
  assert.equal(nextConfig.profiles.CN_BJ_2026.params.maxBase, rawPolicyConfig.profiles.CN_BJ_2026.params.maxBase);
  assert.equal(
    nextConfig.profiles.JP_TOKYO_KOSEI_2026.params.standardRemunerationCapMonthly,
    rawPolicyConfig.profiles.JP_TOKYO_KOSEI_2026.params.standardRemunerationCapMonthly
  );
});

test("局部覆盖 - 空说明回退：scenarioNote 为空串/纯空白时仍记录字段，对比摘要回退展示字段名", () => {
  const { policyConfig: nextConfig } = applyPolicyOverrides(rawPolicyConfig, {
    CN_BJ_2026: { params: { minBase: 8000, maxBase: 40000 }, scenarioNote: "   " }
  });

  const overrides = nextConfig.profiles.CN_BJ_2026.appliedOverrides;
  assert.ok(Array.isArray(overrides));
  assert.equal(overrides.length, 1);
  assert.ok(overrides[0].fields.some((f) => f.startsWith("params.")));
  assert.ok(!overrides[0].fields.includes("scenarioNote"), "元数据键不应混入 fields");
  assert.equal(overrides[0].scenarioNote, "", "纯空白说明应被 trim 成空串");
  assert.equal(nextConfig.profiles.CN_BJ_2026.scenarioNote, undefined, "说明元数据不应写入 profile 字段");

  const diff = buildComparisonDiff(
    {
      displayCurrency: "CNY",
      totalDisplayMonthly: 4000,
      presentValueMonthly: 3000,
      totalYears: 10,
      items: [{ profileKey: "CN_BJ_2026", appliedOverrides: [] }]
    },
    {
      displayCurrency: "CNY",
      totalDisplayMonthly: 4300,
      presentValueMonthly: 3250,
      totalYears: 10,
      items: [{ profileKey: "CN_BJ_2026", appliedOverrides: overrides }]
    }
  );

  assert.deepEqual(diff.policyOverrides.B.appliedProfileKeys, ["CN_BJ_2026"]);
  const note = diff.policyOverrides.B.notes[0];
  assert.ok(note.includes("CN_BJ_2026"));
  assert.ok(note.includes("params"));
  // 元数据键 scenarioNote 不应出现在"覆盖字段"文案里
  assert.ok(!note.includes("scenarioNote"));
  assert.ok(diff.summary.includes("CN_BJ_2026"));

  // 为空串与缺失说明时同样回退
  for (const patch of [{ scenarioNote: "" }, {}]) {
    const res = applyPolicyOverrides(rawPolicyConfig, {
      CN_SH_2026: { params: { maxBase: 39000 }, ...patch }
    });
    const entry = res.policyConfig.profiles.CN_SH_2026.appliedOverrides[0];
    assert.ok(Array.isArray(entry.fields) && entry.fields.some((f) => f.startsWith("params.")));
    assert.equal(String(entry.scenarioNote || "").trim(), "");
  }
});



// ---- 跨年切分 × 局部政策覆盖 的联动 ----
const crossYearSegment = {
  id: "seg-sh-cross",
  profileKey: "CN_SH_2026",
  startYear: 2025,
  endYear: 2028,
  monthlySalary: 42000,
  wageGrowthRate: 3
};

test("跨年切分与局部覆盖联动 - 派生各子段继承 profileKey 并读取最新覆盖值", () => {
  const configSnapshot = JSON.stringify(rawPolicyConfig);
  const segmentSnapshot = JSON.stringify(crossYearSegment);

  // 1. 先按政策生效边界切分（CN_SH_2026 生效区间 2026-2026 → 边界 2026 / 2027）
  const partitioned = partitionSegmentsByPolicyBoundaries([crossYearSegment], rawPolicyConfig);

  assertUnchanged(crossYearSegment, segmentSnapshot, "原始分段不应被就地修改");
  assertUnchanged(rawPolicyConfig, configSnapshot, "切分不应污染原始 policyConfig");
  assert.equal(partitioned.length, 3, "2025-2028 跨越 2026、2027 两个边界，应切成 3 段");
  assert.deepEqual(
    partitioned.map((seg) => [seg.startYear, seg.endYear]),
    [
      [2025, 2025],
      [2026, 2026],
      [2027, 2028]
    ]
  );

  // 2. 再叠加局部覆盖：params 层深合并，只改上限、不动其他参数
  const { policyConfig: overriddenConfig, appliedProfileKeys } = applyPolicyOverrides(rawPolicyConfig, {
    CN_SH_2026: { params: { maxBase: 46000 }, scenarioNote: "跨年切分后上限上调情景" }
  });

  assertUnchanged(rawPolicyConfig, configSnapshot, "覆盖不应污染原始 policyConfig");
  assert.deepEqual(appliedProfileKeys, ["CN_SH_2026"]);

  const overriddenProfile = overriddenConfig.profiles.CN_SH_2026;
  assert.equal(overriddenProfile.params.maxBase, 46000);
  assert.equal(overriddenProfile.params.baseWageMonthly, 12577, "未覆盖的 params 字段应保留");
  assert.equal(overriddenProfile.params.personalAccountRate, 0.08, "未覆盖的 params 字段应保留");
  assert.equal(overriddenProfile.appliedOverrides.length, 1);
  assert.deepEqual(overriddenProfile.appliedOverrides[0].fields, ["params.maxBase"], "fields 记录叶子路径，直接能看出改的是哪一项");
  assert.equal(overriddenProfile.appliedOverrides[0].scenarioNote, "跨年切分后上限上调情景");

  // 3. 三个派生段都指向同一个 profileKey，通过覆盖后的配置都能读到新上限
  for (const seg of partitioned) {
    assert.equal(seg.profileKey, "CN_SH_2026");
    assert.equal(overriddenConfig.profiles[seg.profileKey].params.maxBase, 46000);
  }

  // 4. 真正跑一遍：覆盖生效后在切分测算里也生效（上限 37731 → 46000，月薪 42000 不再被截断）
  const base = { segments: [crossYearSegment], policyConfig: rawPolicyConfig, currentAge: 35, retireAge: 65, inflationRatePercent: 0, displayCurrency: "CNY", ratesToCNY: fxConfig.ratesToCNY, autoSplitByPolicy: true };
  const withoutOverride = calculatePensionPlan(base);
  const withOverride = calculatePensionPlan({ ...base, policyConfig: overriddenConfig });

  assert.equal(withoutOverride.workingSegments.length, 3);
  assert.equal(withOverride.workingSegments.length, 3, "覆盖不改变切分段数（生效年份未动）");
  assert.ok(Math.abs(withoutOverride.totalDisplayMonthly - 2501.41) < 0.01, `未覆盖应约 2501.41，实得 ${withoutOverride.totalDisplayMonthly}`);
  assert.ok(Math.abs(withOverride.totalDisplayMonthly - 2774.3) < 0.01, `覆盖上限后应约 2774.30，实得 ${withOverride.totalDisplayMonthly}`);
  assert.ok(withOverride.totalDisplayMonthly > withoutOverride.totalDisplayMonthly, "上限放开后月领应上升");
  assert.deepEqual(
    withOverride.items.map((item) => [item.startYear, item.endYear, item.sourceSegmentId]),
    [
      [2025, 2025, "seg-sh-cross"],
      [2026, 2026, "seg-sh-cross"],
      [2027, 2028, "seg-sh-cross"]
    ],
    "派生段的来源都指回原始分段"
  );
});

test("跨年切分与局部覆盖联动 - 覆盖改动生效年份时切分边界随之改变，先覆盖再切分才是正确顺序", () => {
  // 先切分、后覆盖：段数仍按原始生效区间切（3 段），覆盖后的新窗口不会回溯影响已切好的区间
  const splitFirst = partitionSegmentsByPolicyBoundaries([crossYearSegment], rawPolicyConfig);
  const { policyConfig: widened } = applyPolicyOverrides(rawPolicyConfig, {
    CN_SH_2026: { effectiveToYear: 2027, scenarioNote: "模拟政策有效期延长一年" }
  });
  assert.equal(splitFirst.length, 3);
  assert.equal(widened.profiles.CN_SH_2026.effectiveToYear, 2027);

  // 先覆盖、再切分：边界变成 2026 与 2028，各子段区间跟着变（2026-2027 合并为一段，2028 独立成段）
  const overriddenYears = collectPolicyEffectiveYears(widened, crossYearSegment);
  assert.deepEqual(overriddenYears, [2026, 2028], "覆盖生效区间后边界应取 from 与 to+1");
  const splitAfterOverride = partitionSegmentsByPolicyBoundaries([crossYearSegment], widened);
  assert.equal(splitAfterOverride.length, 3);
  assert.deepEqual(
    splitAfterOverride.map((seg) => [seg.startYear, seg.endYear]),
    [
      [2025, 2025],
      [2026, 2027],
      [2028, 2028]
    ]
  );
  assert.notDeepEqual(
    splitAfterOverride.map((seg) => [seg.startYear, seg.endYear]),
    splitFirst.map((seg) => [seg.startYear, seg.endYear]),
    "顺序会改变切分结果，因此接入时应先覆盖再切分"
  );
});

test("跨年切分与局部覆盖联动 - 覆盖值写在 profile 顶层（如 maxBase）不会进入 params，对测算无效", () => {
  const configSnapshot = JSON.stringify(rawPolicyConfig);
  const { policyConfig: flatConfig } = applyPolicyOverrides(rawPolicyConfig, {
    CN_SH_2026: { maxBase: 46000, scenarioNote: "误把参数写在顶层" }
  });

  assertUnchanged(rawPolicyConfig, configSnapshot);
  // 顶层字段被写进 profile，但引擎读的是 params.maxBase
  assert.equal(flatConfig.profiles.CN_SH_2026.maxBase, 46000);
  assert.equal(flatConfig.profiles.CN_SH_2026.params.maxBase, 37731, "params 内上限未被改动");
  // 覆盖痕迹仍会被记录，因此报告里会出现"已覆盖"却数值不变的迷惑情况
  assert.deepEqual(flatConfig.profiles.CN_SH_2026.appliedOverrides[0].fields, ["maxBase"]);

  const base = { segments: [crossYearSegment], policyConfig: rawPolicyConfig, currentAge: 35, retireAge: 65, inflationRatePercent: 0, displayCurrency: "CNY", ratesToCNY: fxConfig.ratesToCNY, autoSplitByPolicy: true };
  const plain = calculatePensionPlan(base);
  const flattened = calculatePensionPlan({ ...base, policyConfig: flatConfig });
  assert.equal(flattened.totalDisplayMonthly, plain.totalDisplayMonthly, "顶层 maxBase 对结果无任何影响");
  assert.deepEqual(
    flattened.workingSegments.map((seg) => [seg.startYear, seg.endYear]),
    plain.workingSegments.map((seg) => [seg.startYear, seg.endYear])
  );
});



test("局部覆盖 - 数值字段覆盖为 0 时应视为有效覆盖并真正生效", () => {
  const { policyConfig: zeroConfig } = applyPolicyOverrides(rawPolicyConfig, {
    CN_SH_2026: { params: { maxBase: 0 }, scenarioNote: "上限归零的极端情景" }
  });
  const { policyConfig: undefinedConfig } = applyPolicyOverrides(rawPolicyConfig, {
    CN_SH_2026: { params: { maxBase: undefined } }
  });

  // 0 是合法值：必须写进配置并留下记录；undefined 才表示"未提供"
  assert.equal(zeroConfig.profiles.CN_SH_2026.params.maxBase, 0);
  assert.equal(zeroConfig.profiles.CN_SH_2026.appliedOverrides.length, 1);
  assert.deepEqual(zeroConfig.profiles.CN_SH_2026.appliedOverrides[0].fields, ["params.maxBase"]);

  assert.equal(undefinedConfig.profiles.CN_SH_2026.params.maxBase, 37731, "undefined 不应抹掉原值");
  // 全是空值的 patch 不产生覆盖记录：配置没变，就不该出现"已覆盖"的说明
  assert.equal(undefinedConfig.profiles.CN_SH_2026.appliedOverrides, undefined);

  const segment = { id: "seg-zero-cap", profileKey: "CN_SH_2026", startYear: 2026, endYear: 2026, monthlySalary: 20000, wageGrowthRate: 0 };
  const base = { segments: [segment], currentAge: 30, retireAge: 65, inflationRatePercent: 2, displayCurrency: "CNY", ratesToCNY: fxConfig.ratesToCNY };

  const normal = calculatePensionPlan({ ...base, policyConfig: rawPolicyConfig });
  const zeroed = calculatePensionPlan({ ...base, policyConfig: zeroConfig });

  assert.equal(Number.isNaN(zeroed.totalDisplayMonthly), false, "上限归零也不应产生 NaN");
  assert.ok(zeroed.totalDisplayMonthly >= 0);
  assert.ok(zeroed.totalDisplayMonthly < normal.totalDisplayMonthly, "上限归零后月领应显著下降，说明 0 确实生效");
  assert.equal(Math.round(zeroed.totalDisplayMonthly * 1000) / 1000, 62.885);
  // 覆盖只影响目标字段，其他参数不变
  assert.equal(zeroConfig.profiles.CN_SH_2026.params.baseWageMonthly, 12577);
});


test("局部覆盖 - 零值字段（0）应写入并被记录，不被当作缺失丢弃", () => {
  const baseConfig = {
    profiles: {
      CN_SH_2026: { country: "CN", region: "SH", minBase: 7310, maxBase: 36549, wageGrowthRate: 3 }
    }
  };
  const snapshot = JSON.stringify(baseConfig);

  const { policyConfig: updated, appliedProfileKeys } = applyPolicyOverrides(baseConfig, {
    CN_SH_2026: { minBase: 0, wageGrowthRate: 0, scenarioNote: "零基数下限与零增长情景" }
  });

  assertUnchanged(baseConfig, snapshot, "原始配置不应被修改");
  assert.deepEqual(appliedProfileKeys, ["CN_SH_2026"]);
  assert.equal(updated.profiles.CN_SH_2026.minBase, 0, "0 是合法值，不能被 falsy 判断丢掉");
  assert.equal(updated.profiles.CN_SH_2026.wageGrowthRate, 0);
  assert.equal(updated.profiles.CN_SH_2026.maxBase, 36549, "未覆盖字段应保留原值");
  // 顶层字段覆盖时 fields 记的是字段名本身
  assert.deepEqual(updated.profiles.CN_SH_2026.appliedOverrides[0].fields, ["minBase", "wageGrowthRate"]);

  // 对照：不传字段与传 undefined 才是"未提供"，不会写入也不会记录
  const untouched = applyPolicyOverrides(baseConfig, { CN_SH_2026: { minBase: undefined } }).policyConfig;
  assert.equal(untouched.profiles.CN_SH_2026.minBase, 7310);

  // null 与 undefined 同属"未提供"：不写入、不凭空造对象，只记 ignoredFields 提示调用方
  const withNull = applyPolicyOverrides(baseConfig, { CN_SH_2026: { params: { minBase: null } } });
  assert.equal(withNull.policyConfig.profiles.CN_SH_2026.params, undefined, "不应凭空造出 params 对象");
  assert.equal(withNull.policyConfig.profiles.CN_SH_2026.minBase, 7310, "顶层原字段不受影响");
  assert.equal(withNull.policyConfig.profiles.CN_SH_2026.appliedOverrides, undefined, "没有实际写入就不产生覆盖记录");

  // 已有 params 时，null 同样被跳过并记录到 ignoredFields，绝不静默清零
  const realNull = applyPolicyOverrides(rawPolicyConfig, {
    CN_SH_2026: { params: { minBase: null, maxBase: 40000 } }
  });
  const cnAfterNull = realNull.policyConfig.profiles.CN_SH_2026;
  assert.equal(cnAfterNull.params.minBase, 7546, "null 不应抹掉/清零原下限");
  assert.equal(cnAfterNull.params.maxBase, 40000, "同一 patch 里的有效字段仍要生效");
  assert.deepEqual(cnAfterNull.appliedOverrides[0].fields, ["params.maxBase"]);
  assert.deepEqual(cnAfterNull.appliedOverrides[0].ignoredFields, ["params.minBase"]);

  // 显式 0 与 null 必须区分：0 清零，null 保留原值
  const realZero = applyPolicyOverrides(rawPolicyConfig, { CN_SH_2026: { params: { minBase: 0 } } });
  assert.equal(realZero.policyConfig.profiles.CN_SH_2026.params.minBase, 0);
  assert.equal(realZero.policyConfig.profiles.CN_SH_2026.appliedOverrides[0].ignoredFields, undefined);
});

test("局部覆盖 - 同一 profileKey 连续三轮应用时应保留历史顺序、每轮产物互不影响", () => {
  const initialSnapshot = JSON.stringify(rawPolicyConfig);

  const first = applyPolicyOverrides(rawPolicyConfig, {
    CN_BJ_2026: { params: { maxBase: 40000 }, scenarioNote: "第一轮调整上限" }
  });
  const firstSnapshot = JSON.stringify(first.policyConfig);

  const second = applyPolicyOverrides(first.policyConfig, {
    CN_BJ_2026: { params: { minBase: 8000 }, scenarioNote: "第二轮调整下限" }
  });
  const secondSnapshot = JSON.stringify(second.policyConfig);

  const third = applyPolicyOverrides(second.policyConfig, {
    CN_BJ_2026: { params: { maxBase: 42000 }, scenarioNote: "第三轮再调上限" }
  });

  // 三轮之后，原始配置与第一、二轮产物都不能被后续调用改动
  assertUnchanged(rawPolicyConfig, initialSnapshot, "原始配置不应被原地修改");
  assertUnchanged(first.policyConfig, firstSnapshot, "第一轮产物不应被第二轮修改");
  assertUnchanged(second.policyConfig, secondSnapshot, "第二轮产物不应被第三轮修改");

  assert.deepEqual(first.appliedProfileKeys, ["CN_BJ_2026"]);
  assert.deepEqual(second.appliedProfileKeys, ["CN_BJ_2026"]);
  assert.deepEqual(third.appliedProfileKeys, ["CN_BJ_2026"]);

  const finalProfile = third.policyConfig.profiles.CN_BJ_2026;
  assert.equal(finalProfile.params.maxBase, 42000, "第三轮覆盖应生效");
  assert.equal(finalProfile.params.minBase, 8000, "第二轮覆盖的值应保留，不被第三轮抹掉");

  // 历史记录按调用顺序累积，每轮的 fields 与 scenarioNote 各自成条
  assert.deepEqual(
    finalProfile.appliedOverrides.map((entry) => [entry.fields.join("+"), entry.scenarioNote]),
    [
      ["params.maxBase", "第一轮调整上限"],
      ["params.minBase", "第二轮调整下限"],
      ["params.maxBase", "第三轮再调上限"]
    ]
  );
  // 中间轮次只看到自己的记录，未来轮次不会回写历史
  assert.equal(first.policyConfig.profiles.CN_BJ_2026.appliedOverrides.length, 1);
  assert.equal(second.policyConfig.profiles.CN_BJ_2026.appliedOverrides.length, 2);

  // 三轮产物之间不共享 profile 对象引用
  assert.notStrictEqual(first.policyConfig.profiles.CN_BJ_2026, second.policyConfig.profiles.CN_BJ_2026);
  assert.notStrictEqual(second.policyConfig.profiles.CN_BJ_2026, finalProfile);
});


test("局部政策覆盖 - 传入 null 字段时应忽略并保持三方不可变，与显式 0 严格区分", () => {
  const baseConfig = {
    profiles: {
      CN_SH_2026: {
        country: "CN",
        region: "SH",
        currency: "CNY",
        effectiveFromYear: 2026,
        effectiveToYear: 2026,
        strategyId: "TWO_PILLAR_CN",
        params: { baseWageMonthly: 12577, minBase: 7546, maxBase: 37731 },
        note: "基准政策"
      }
    }
  };
  const configSnapshot = JSON.stringify(baseConfig);

  const nullOverrides = {
    CN_SH_2026: { params: { minBase: null, maxBase: null }, scenarioNote: null }
  };
  // 对照组：显式 0 才是真正的"清零"
  const zeroOverrides = {
    CN_SH_2026: { params: { minBase: 0, maxBase: 0 } }
  };
  const nullSnapshot = JSON.stringify(nullOverrides);
  const zeroSnapshot = JSON.stringify(zeroOverrides);

  const withNull = applyPolicyOverrides(baseConfig, nullOverrides);
  const withZero = applyPolicyOverrides(baseConfig, zeroOverrides);

  // 三方不可变：原配置、null 覆盖对象、0 覆盖对象
  assertUnchanged(baseConfig, configSnapshot, "原始 policyConfig 不应被修改");
  assertUnchanged(nullOverrides, nullSnapshot, "含 null 的覆盖对象不应被修改或重排");
  assertUnchanged(zeroOverrides, zeroSnapshot, "含 0 的覆盖对象不应被修改或重排");

  const nullProfile = withNull.policyConfig.profiles.CN_SH_2026;
  const zeroProfile = withZero.policyConfig.profiles.CN_SH_2026;

  // null 一律视为"未提供"：原值保留、类型不变、不产生 NaN
  assert.equal(nullProfile.params.minBase, 7546);
  assert.equal(nullProfile.params.maxBase, 37731);
  assert.equal(Number.isNaN(nullProfile.params.minBase), false);
  assert.equal(Number.isNaN(nullProfile.params.maxBase), false);
  assert.deepEqual(
    nullProfile.appliedOverrides,
    [{ fields: [], scenarioNote: "", ignoredFields: ["params.minBase", "params.maxBase"] }],
    "全 null 的 patch 不写入任何字段，但要留一条'空值被忽略'的记录供界面提示"
  );
  assert.deepEqual(withNull.appliedProfileKeys, ["CN_SH_2026"], "命中 profile 仍会被记录，便于调用方区分'未命中'与'空操作'");

  // 0 是真覆盖：写入、留痕，且没有 ignoredFields
  assert.equal(zeroProfile.params.minBase, 0);
  assert.equal(zeroProfile.params.maxBase, 0);
  assert.deepEqual(zeroProfile.appliedOverrides, [
      { fields: ["params.minBase", "params.maxBase"], scenarioNote: "" }
    ]);
  assert.equal(zeroProfile.appliedOverrides[0].ignoredFields, undefined);

  // null 与 0 的结果必须可区分
  assert.notEqual(nullProfile.params.minBase, zeroProfile.params.minBase);
  assert.notEqual(nullProfile.params.maxBase, zeroProfile.params.maxBase);
});

test("局部政策覆盖 - null 只跳过自己，同一 patch 里的有效字段照常生效且被记录", () => {
  const baseConfig = {
    profiles: {
      CN_SH_2026: {
        params: { minBase: 7546, maxBase: 37731 },
        note: "基准政策"
      }
    }
  };
  const configSnapshot = JSON.stringify(baseConfig);

  const mixed = applyPolicyOverrides(baseConfig, {
    CN_SH_2026: { params: { minBase: null, maxBase: 46000 }, scenarioNote: "只放宽上限" }
  });

  assertUnchanged(baseConfig, configSnapshot);
  const profile = mixed.policyConfig.profiles.CN_SH_2026;
  assert.equal(profile.params.minBase, 7546, "null 字段保留原值");
  assert.equal(profile.params.maxBase, 46000, "有效字段照常写入");
  assert.deepEqual(profile.appliedOverrides, [
    { fields: ["params.maxBase"], scenarioNote: "只放宽上限", ignoredFields: ["params.minBase"] }
  ]);

  // scenarioNote 为 null 时记为空白说明，不写入 profile 字段
  const noteNull = applyPolicyOverrides(baseConfig, {
    CN_SH_2026: { params: { maxBase: 40000 }, scenarioNote: null }
  });
  assert.equal(noteNull.policyConfig.profiles.CN_SH_2026.scenarioNote, undefined);
  assert.equal(noteNull.policyConfig.profiles.CN_SH_2026.appliedOverrides[0].scenarioNote, "");
});

test("局部政策覆盖 - null 覆盖不改变测算结果，0 覆盖才产生可观测的截断差异", () => {
  const segment = { id: "seg-null-vs-zero", profileKey: "CN_SH_2026", startYear: 2026, endYear: 2026, monthlySalary: 20000, wageGrowthRate: 0 };
  const base = { segments: [segment], currentAge: 30, retireAge: 65, inflationRatePercent: 2, displayCurrency: "CNY", ratesToCNY: fxConfig.ratesToCNY };

  const nullApplied = applyPolicyOverrides(rawPolicyConfig, {
    CN_SH_2026: { params: { minBase: null, maxBase: null } }
  }).policyConfig;
  const zeroApplied = applyPolicyOverrides(rawPolicyConfig, {
    CN_SH_2026: { params: { minBase: 0, maxBase: 0 } }
  }).policyConfig;

  const baseline = calculatePensionPlan({ ...base, policyConfig: rawPolicyConfig });
  const withNull = calculatePensionPlan({ ...base, policyConfig: nullApplied });
  const withZero = calculatePensionPlan({ ...base, policyConfig: zeroApplied });

  assert.equal(withNull.totalDisplayMonthly, baseline.totalDisplayMonthly, "null 覆盖不应改变任何金额");
  assert.equal(withNull.presentValueMonthly, baseline.presentValueMonthly);
  assert.equal(Number.isNaN(withNull.totalDisplayMonthly), false);
  assert.equal(Number.isFinite(withZero.totalDisplayMonthly), true, "0 覆盖也不应产生 NaN");
  assert.ok(withZero.totalDisplayMonthly < baseline.totalDisplayMonthly, "0 覆盖会真实截断，两者可区分");
});
