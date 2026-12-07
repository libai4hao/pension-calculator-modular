import test from "node:test";
import assert from "node:assert/strict";

import { calculatePensionPlan as calculatePlanCore } from "../engine/calculator.js";
import { evaluateTotalization, BILATERAL_AGREEMENTS } from "../engine/totalization.js";

import { policyConfig, fxConfig, assertUnchanged, runPlan as runPlanCore, round2 } from "./helpers/fixtures.js";

// 本文件按 legacy 的逐段 items 与切分行为构造多国断言；显式固定 legacy。
const calculatePensionPlan = (input) => calculatePlanCore({ ...input, engineMode: "legacy" });
const runPlan = (segments, overrides = {}) => runPlanCore(segments, { engineMode: "legacy", ...overrides });



test("跨国多段与协定规则 - 单国未满独立门槛但合计达协定门槛时应完成多币种测算", () => {
  const segments = [
    { id: "seg-us", profileKey: "US_SSA_2026", startYear: 2020, endYear: 2023, monthlySalary: 3000, wageGrowthRate: 2 },
    { id: "seg-de", profileKey: "DE_DRV_2026", startYear: 2024, endYear: 2029, monthlySalary: 4500, wageGrowthRate: 2 }
  ];
  const snapshot = JSON.stringify(segments);

  const res = runPlan(segments);

  assertUnchanged(segments, snapshot, "原始分段不应被就地修改");
  assert.equal(res.totalYears, 10, "4 年 + 6 年，累计年限应为 10");

  // 多币种：两段原币不同，各自换算后相加
  assert.deepEqual(
    res.items.map((item) => [item.profileKey, item.currency, item.years]),
    [
      ["US_SSA_2026", "USD", 4],
      ["DE_DRV_2026", "EUR", 6]
    ]
  );
  assert.ok(round2(res.items[0].displayMonthly) > 0);
  assert.ok(round2(res.items[1].displayMonthly) > 0);
  assert.equal(round2(res.totalDisplayMonthly), 4083.25, "美元段 + 欧元段换算后合计约 4083.25 CNY");

  // 现值：按距退休年数折现，口径为 totalDisplayMonthly / (1+通胀)^年数
  assert.equal(res.yearsToRetire, 33);
  assert.equal(round2(res.presentValueMonthly), round2(res.totalDisplayMonthly / Math.pow(1.02, 33)));
  assert.equal(round2(res.presentValueMonthly), 2124.23);

  // 协定：US 4 年 < 独立门槛 10 年，但本国 ≥ 1.5 年且合计 10 年 ≥ 10 年 → 合并认定资格
  assert.deepEqual(res.totalization.yearsByCountry, { US: 4, DE: 6 });
  const usEval = res.totalization.evaluations.find((e) => e.country === "US");
  assert.equal(usEval.standaloneQualified, false);
  assert.equal(usEval.canTotalize, true);
  assert.equal(usEval.qualified, true);
  assert.equal(usEval.combinedYears, 10);

  const usDe = res.totalization.matches.find((m) => m.agreementId === "US-DE");
  assert.equal(usDe.mode, "totalization");
  assert.equal(usDe.combinedYears, 10);
  assert.equal(usDe.eligibleByTotalization, true);
  assert.match(usDe.summary, /已达到协定累计参考门槛/);

  const usNotice = res.totalization.notices.find((n) => n.includes("【US】"));
  assert.match(usNotice, /可合并认定资格/);
  assert.match(res.totalization.summary, /US-DE/);
});

test("协定规则边界 - 累计年限仍不足门槛时不产生 NaN 或负值并给出未达标提示", () => {
  const segments = [
    { id: "seg-us-short", profileKey: "US_SSA_2026", startYear: 2020, endYear: 2020, monthlySalary: 3000, wageGrowthRate: 0 },
    { id: "seg-jp-short", profileKey: "JP_TOKYO_KOSEI_2026", startYear: 2021, endYear: 2023, monthlySalary: 400000, wageGrowthRate: 0 }
  ];

  const res = runPlan(segments);

  assert.equal(res.totalYears, 4);
  assert.equal(Number.isNaN(res.totalDisplayMonthly), false);
  assert.equal(Number.isNaN(res.presentValueMonthly), false);
  assert.ok(Number.isFinite(res.totalDisplayMonthly));
  assert.ok(Number.isFinite(res.presentValueMonthly));
  assert.ok(res.totalDisplayMonthly >= 0, "名义月领不应为负数");
  assert.ok(res.presentValueMonthly >= 0, "折现月领不应为负数");
  assert.equal(res.items.every((item) => Number.isFinite(item.displayMonthly)), true, "每段换算金额都应是有限数");

  // 两国都未达门槛：US 1 年 < 1.5 年本国门槛，JP 3 年 < 10 年独立门槛
  for (const evaluation of res.totalization.evaluations) {
    assert.equal(evaluation.qualified, false, `${evaluation.country} 不应被判为达标`);
    assert.equal(evaluation.canTotalize, false);
  }
  const usJp = res.totalization.matches.find((m) => m.agreementId === "US-JP");
  assert.equal(usJp.eligibleByTotalization, false);
  assert.match(usJp.summary, /未达到协定累计参考门槛/);
  assert.equal(
    res.totalization.notices.filter((n) => n.includes("暂未满足")).length,
    2,
    "US 与 JP 各应给出一条未达标提示"
  );
});

test("协定规则边界 - 引擎不接受 totalizationAgreements 参数，未知/空协定配置不影响结果结构", () => {
  const segments = [
    { id: "seg-us-9", profileKey: "US_SSA_2026", startYear: 2020, endYear: 2028, monthlySalary: 3000, wageGrowthRate: 2 },
    { id: "seg-de-3", profileKey: "DE_DRV_2026", startYear: 2029, endYear: 2031, monthlySalary: 4500, wageGrowthRate: 2 }
  ];

  const plain = runPlan(segments);
  const withEmpty = runPlan(segments, { totalizationAgreements: {} });
  const withUnknownKey = runPlan(segments, { totalizationAgreements: { XX_YY: { enabled: true, minCombinedYears: 5 } } });
  const withAbsurdThreshold = runPlan(segments, { totalizationAgreements: { "US-DE": { enabled: true, minCombinedYears: 999 } } });

  // 协定规则表是模块内常量，入参里的协定配置会被忽略——四者数值应完全一致
  for (const [name, result] of [
    ["空协定表", withEmpty],
    ["未知协定键", withUnknownKey],
    ["把 US-DE 门槛调到 999", withAbsurdThreshold]
  ]) {
    assert.equal(result.totalDisplayMonthly, plain.totalDisplayMonthly, `${name} 不应改变月领合计`);
    assert.deepEqual(result.totalization, plain.totalization, `${name} 不应改变协定评估结果`);
  }

  // 空输入：结构完整、不抛错
  const empty = evaluateTotalization([]);
  assert.deepEqual(empty.yearsByCountry, {});
  assert.deepEqual(empty.evaluations, []);
  assert.deepEqual(empty.matches, []);
  assert.deepEqual(empty.notices, []);
  assert.equal(empty.summary, "");

  // 未知国家：未达默认门槛时走"未匹配已配置双边协定"分支，不误判达标
  const unknownItems = [{ country: "XX", years: 3, profileKey: "XX_TEST" }];
  const itemsSnapshot = JSON.stringify(unknownItems);
  const unknown = evaluateTotalization(unknownItems);
  assertUnchanged(unknownItems, itemsSnapshot, "评估不应修改传入的明细");
  assert.deepEqual(unknown.yearsByCountry, { XX: 3 });
  assert.equal(unknown.evaluations[0].agreementName, null);
  assert.equal(unknown.evaluations[0].agreementMode, null);
  assert.equal(unknown.evaluations[0].standaloneQualified, false, "3 年 < 默认独立门槛 10 年");
  assert.equal(unknown.evaluations[0].qualified, false, "没有协定可合并时不应被判达标");
  assert.deepEqual(unknown.matches, [], "XX 不在任何协定对中");
  assert.match(unknown.notices[0], /未匹配已配置双边协定/);

  // 同一未知国家满 10 年时改走独立达标分支，不出现"未匹配"提示
  const unknownLong = evaluateTotalization([{ country: "XX", years: 20 }]);
  assert.equal(unknownLong.evaluations[0].qualified, true);
  assert.match(unknownLong.notices[0], /已达到独立申请最低门槛/);

  // 规则表本身仍覆盖了 totalization / exemption_only / no_totalization 三种模式
  const modes = new Set(BILATERAL_AGREEMENTS.map((ag) => ag.mode));
  assert.deepEqual([...modes].sort(), ["exemption_only", "no_totalization", "totalization"]);
  const cnPairs = BILATERAL_AGREEMENTS.filter((ag) => ag.pair.includes("CN"));
  assert.deepEqual(cnPairs.map((ag) => [ag.pair.join("-"), ag.mode]).sort(), [["CN-DE", "exemption_only"], ["JP-CN", "exemption_only"]].sort(),
    "中国当前只有免缴类协定，没有可合并年限的总计协定");
});

test("跨国协定与政策切分联动 - 跨国某段跨越政策生效年份时先切分再完整测算并正确归属国家", () => {
  const segments = [
    { id: "seg-cn-cross", profileKey: "CN_SH_2026", startYear: 2025, endYear: 2028, monthlySalary: 22000, wageGrowthRate: 3 },
    { id: "seg-sg-after", profileKey: "SG_CPF_2026_FRS", startYear: 2029, endYear: 2033, monthlySalary: 7500, wageGrowthRate: 2 }
  ];
  const snapshot = JSON.stringify(segments);

  const res = runPlan(segments, { autoSplitByPolicy: true });

  assertUnchanged(segments, snapshot);
  // CN 段边界为 2026 / 2027（生效区间 2026-2026 的 from 与 to+1），切成 3 段；SG 段不跨界，共 4 段
  assert.deepEqual(
    res.workingSegments.map((seg) => [seg.startYear, seg.endYear]),
    [
      [2025, 2025],
      [2026, 2026],
      [2027, 2028],
      [2029, 2033]
    ]
  );
  assert.equal(res.workingSegments.length, 4);
  assert.deepEqual(res.items.map((item) => item.sourceSegmentId), [
    "seg-cn-cross",
    "seg-cn-cross",
    "seg-cn-cross",
    "seg-sg-after"
  ]);

  // 切分后按国家归集：CN 3 个子段合计 4 年、SG 5 年，总数不丢
  assert.deepEqual(res.totalization.yearsByCountry, { CN: 4, SG: 5 });
  assert.equal(res.totalYears, 9);

  // CN-SG 不在协定表内，不应凭空产生合并资格
  assert.deepEqual(res.totalization.matches, []);
  assert.equal(
    res.totalization.notices.filter((n) => n.includes("未匹配已配置双边协定")).length,
    2
  );

  assert.equal(Number.isFinite(res.totalDisplayMonthly), true);
  assert.equal(round2(res.totalDisplayMonthly), 8701.72);
  assert.equal(round2(res.presentValueMonthly), round2(res.totalDisplayMonthly / Math.pow(1.02, 33)));
});

test("协定规则口径 - 单国网格与协定卡片共用同一份合计门槛，不再给出相反结论", () => {
  // US 4 年 + DE 3 年 = 合计 7 年：低于 US-DE 协定的 combinedMinYears(10)，也低于 DE 的独立门槛(5)之外的合并要求
  const segments = [
    { id: "seg-us-4", profileKey: "US_SSA_2026", startYear: 2020, endYear: 2023, monthlySalary: 4000, wageGrowthRate: 0 },
    { id: "seg-de-3", profileKey: "DE_DRV_2026", startYear: 2024, endYear: 2026, monthlySalary: 4500, wageGrowthRate: 0 }
  ];

  const res = runPlan(segments, { inflationRatePercent: 0 });
  const deEval = res.totalization.evaluations.find((e) => e.country === "DE");
  const usDe = res.totalization.matches.find((m) => m.agreementId === "US-DE");

  assert.equal(res.totalization.yearsByCountry.DE, 3);
  assert.equal(deEval.standaloneMinYears, 5);
  assert.equal(deEval.combinedYears, 7);
  // 单国网格引用协定卡片的合计门槛：7 < 10，不认定合并达标
  assert.equal(deEval.combinedMinYears, 10);
  assert.equal(deEval.agreementEligible, false);
  assert.equal(deEval.canTotalize, false);
  assert.equal(deEval.qualified, false);
  // 协定卡片：同一份数据按 combinedMinYears(10) 判定，结论同为未达门槛
  assert.deepEqual(usDe.requiredMinYears, { US: 1.5, DE: 1.5, combined: 10 });
  assert.equal(usDe.eligibleByTotalization, false);
  assert.match(res.totalization.notices.find((n) => n.includes("【DE】")), /暂未满足独立门槛/);
  assert.match(usDe.summary, /未达到协定累计参考门槛/);
  assert.ok(res.totalDisplayMonthly > 0);
});

test("协定口径 - 中德免缴型协定不合并年限：合计金额等于两段独立之和，累计字段仍按本国年限", () => {
  const cnSegment = { id: "seg-cn-5", profileKey: "CN_SH_2026", startYear: 2020, endYear: 2024, monthlySalary: 20000, wageGrowthRate: 3 };
  const deSegment = { id: "seg-de-6", profileKey: "DE_DRV_2026", startYear: 2024, endYear: 2029, monthlySalary: 4500, wageGrowthRate: 2 };

  const both = runPlan([cnSegment, deSegment]);
  const onlyCn = runPlan([cnSegment]);
  const onlyDe = runPlan([deSegment]);

  // 年限按国别原样统计，不因协定而合并成"CN 11 年"
  // 两段在 2024 重叠：totalYears 按并集算 10 年，totalYearsSum 逐段相加为 11 年
  assert.equal(both.totalYears, 10);
  assert.equal(both.totalYearsSum, 11);
  assert.deepEqual(both.totalization.yearsByCountry, { CN: 5, DE: 6 });

  // CN-DE 是 exemption_only：卡片明确"不合并计发"，资格判定恒为 false
  const cnDe = both.totalization.matches.find((m) => m.agreementId === "CN-DE");
  assert.equal(cnDe.mode, "exemption_only");
  assert.equal(cnDe.eligibleByTotalization, false);
  assert.match(cnDe.summary, /不将两国参保年限合并计发/);

  // 关键数值口径：combinedYears 等于本国年限本身（5 / 6），不是 5+6
  const cnEval = both.totalization.evaluations.find((e) => e.country === "CN");
  const deEval = both.totalization.evaluations.find((e) => e.country === "DE");
  assert.equal(cnEval.combinedYears, 5);
  assert.equal(deEval.combinedYears, 6);
  assert.equal(cnEval.qualified, false, "5 年低于 CN 独立门槛 10 年");
  assert.equal(deEval.qualified, false, "6 年低于 DE 独立门槛 10 年");

  // 金额不做任何"协定加成"或"免重复参保扣减"：合计严格等于两段单独测算之和
  assert.equal(round2(onlyCn.totalDisplayMonthly), 1996.57);
  assert.equal(round2(onlyDe.totalDisplayMonthly), 2099.38);
  assert.equal(round2(both.totalDisplayMonthly), 4095.95);
  assert.equal(
    round2(onlyCn.totalDisplayMonthly + onlyDe.totalDisplayMonthly),
    round2(both.totalDisplayMonthly),
    "免缴型协定下合计金额必须等于分段独立之和，不能出现重复计发或额外扣减"
  );
  // 现值同样逐段折现后相加：等于合计名义月领按 2% 折现 33 年（65 - 32）
  assert.equal(round2(both.presentValueMonthly), 2130.83);
  assert.equal(round2(onlyCn.presentValueMonthly + onlyDe.presentValueMonthly), round2(both.presentValueMonthly));
  assert.equal(round2(both.totalDisplayMonthly / Math.pow(1.02, 33)), round2(both.presentValueMonthly));

  // notices 中两侧都应带出协定名与"不合并"说明
  for (const country of ["【CN】", "【DE】"]) {
    const notice = both.totalization.notices.find((n) => n.includes(country));
    assert.ok(notice, `${country} 应有协定提示`);
    assert.match(notice, /CN-DE/);
    assert.match(notice, /不将两国参保年限合并计发/);
  }
});


// ---------------------------------------------------------------------------
// 单国网格（evaluations）与协定卡片（matches）的聚合口径一致性
//
// 说明：报告里的 result.countryBreakdown / byCountry / countryGrid / totalizationSummary
// 均不存在；真实结构是 result.totalization.{yearsByCountry, evaluations, matches}。
// 页面上的"单国网格"读 evaluations，"协定卡片"读 matches，两者共用同一份 yearsByCountry，
// 且 evaluations 的合并门槛直接引用 matches —— 这里把这条链路逐项钉住。
// ---------------------------------------------------------------------------

const GRID_SEGMENTS = [
  { id: "seg-grid-de-1", profileKey: "DE_DRV_2026", startYear: 2024, endYear: 2026, monthlySalary: 4500, wageGrowthRate: 2 },
  { id: "seg-grid-de-2", profileKey: "DE_DRV_2026", startYear: 2027, endYear: 2029, monthlySalary: 4800, wageGrowthRate: 2 },
  { id: "seg-grid-us-1", profileKey: "US_SSA_2026", startYear: 2024, endYear: 2027, monthlySalary: 6000, wageGrowthRate: 2 },
  { id: "seg-grid-cn-1", profileKey: "CN_SH_2026", startYear: 2030, endYear: 2038, monthlySalary: 24000, wageGrowthRate: 3 }
];

test("合并口径一致性 - 单国网格与协定卡片应对同源参保统计保持一致口径", () => {
  const segmentsSnapshot = JSON.stringify(GRID_SEGMENTS);
  const configSnapshot = JSON.stringify(policyConfig);

  const result = runPlan(GRID_SEGMENTS, { currentAge: 34 });

  // 输入不可变
  assertUnchanged(GRID_SEGMENTS, segmentsSnapshot, "segments 不应被原地修改");
  assertUnchanged(policyConfig, configSnapshot, "policyConfig 不应被原地修改");

  assert.equal(Number.isFinite(result.totalDisplayMonthly), true);
  assert.equal(Number.isFinite(result.presentValueMonthly), true);

  // 只有一套聚合面：结果对象里不存在并行的按国家汇总字段
  for (const ghost of ["countryBreakdown", "byCountry", "countryGrid", "totalizationSummary", "agreementSummary"]) {
    assert.equal(ghost in result, false, `不应存在与 totalization 并行的 ${ghost} 聚合面`);
  }
  assert.deepEqual(Object.keys(result.totalization), ["yearsByCountry", "evaluations", "notices", "matches", "summary"]);

  const { yearsByCountry, evaluations, matches } = result.totalization;

  // 国别年限 = 逐段 items 按国家求和（同一份 items，不是另一套汇总）
  const summedFromItems = {};
  for (const item of result.items) {
    summedFromItems[item.country] = (summedFromItems[item.country] || 0) + item.years;
  }
  assert.deepEqual(summedFromItems, yearsByCountry);
  assert.deepEqual(yearsByCountry, { DE: 6, US: 4, CN: 9 }, "同国多段应合并为 6 年");
  assert.deepEqual(
    result.items.filter((i) => i.country === "DE").map((i) => i.years),
    [3, 3],
    "两个 DE 分段各自仍是 3 年，只有聚合层合并"
  );

  // 金额同样只有一处：items 汇总必须严格等于 totalDisplayMonthly
  assert.equal(
    round2(result.items.reduce((sum, item) => sum + (item.displayMonthly ?? 0), 0)),
    round2(result.totalDisplayMonthly)
  );

  // 逐国对齐：网格字段全部可由 matches + yearsByCountry 复算出来
  for (const ev of evaluations) {
    const ownFromYears = yearsByCountry[ev.country];
    assert.equal(ev.ownYears, ownFromYears, `${ev.country} 网格年限应等于国别年限`);

    const match = matches.find((m) => m.name === ev.agreementName);
    if (!match) {
      // 无协定时：合并年限就是本国年限，且不参与任何合并
      assert.equal(ev.partnerYears, 0);
      assert.equal(ev.combinedYears, ev.ownYears);
      assert.equal(ev.agreementEligible, false);
      assert.equal(ev.canTotalize, false);
      continue;
    }

    const partnerCountries = Object.keys(match.countries).filter((c) => c !== ev.country);
    const partnerExpected = partnerCountries.reduce((sum, c) => sum + match.countries[c], 0);

    if (match.mode !== "totalization") {
      // 免缴型 / 无总计协定：只在卡片上提示，绝不并入合并年限
      assert.equal(match.eligibleByTotalization, false);
      assert.equal(ev.partnerYears, 0, `${ev.country} 的免缴/无总计协定不应贡献伙伴年限`);
      assert.equal(ev.combinedYears, ev.ownYears);
      assert.equal(ev.agreementEligible, false);
      assert.equal(ev.combinedMinYears, ev.standaloneMinYears, "不合并时门槛回退为独立门槛参考值");
      continue;
    }

    assert.equal(ev.partnerYears, partnerExpected, `${ev.country} 伙伴年限应等于协定卡片里的对方国年限`);
    assert.equal(ev.combinedYears, match.combinedYears, `${ev.country} 合并年限应与协定卡片一致`);
    assert.equal(ev.agreementEligible, match.eligibleByTotalization, `${ev.country} 合并资格应与协定卡片一致`);
    assert.equal(ev.combinedMinYears, match.requiredMinYears.combined, `${ev.country} 合并门槛应引用协定卡片`);
  }

  // 具体场景：DE 6 年独立达标、US 4 年靠协定合并达标、CN 9 年无总计协定且未达 10 年
  const de = evaluations.find((e) => e.country === "DE");
  const us = evaluations.find((e) => e.country === "US");
  const cn = evaluations.find((e) => e.country === "CN");

  assert.equal(de.combinedYears, 10);
  assert.equal(de.standaloneQualified, true, "DE 6 年 ≥ 独立门槛 5 年");
  assert.equal(de.canTotalize, false, "已独立达标，无需再标合并认定");
  assert.equal(de.qualified, true);

  assert.equal(us.standaloneQualified, false, "US 4 年 < 独立门槛 10 年");
  assert.equal(us.canTotalize, true, "US 4 年经 US-DE 合并 10 年达标");
  assert.equal(us.qualified, true);

  assert.equal(cn.ownYears, 9);
  assert.equal(cn.agreementMode, "exemption_only", "CN 只有免缴型协定");
  assert.equal(cn.agreementEligible, false, "免缴型协定恒不合并年限");
  assert.equal(cn.canTotalize, false);
  assert.equal(cn.qualified, false, "CN 9 年 < 10 年参考门槛");

  // 协定卡片侧：US-DE 合计 10 年达标，CN-DE 只提示免缴、不参与合并
  const usDe = matches.find((m) => m.agreementId === "US-DE");
  const cnDe = matches.find((m) => m.agreementId === "CN-DE");
  assert.equal(usDe.combinedYears, 10);
  assert.equal(usDe.eligibleByTotalization, true);
  assert.deepEqual(usDe.countries, { US: 4, DE: 6 });
  assert.equal(cnDe.mode, "exemption_only");
  assert.equal(cnDe.eligibleByTotalization, false);
  assert.equal("requiredMinYears" in cnDe, false, "免缴型协定不产出合并门槛字段");

  // 网格用的年限与卡片用的年限来自同一份 yearsByCountry
  for (const match of matches) {
    for (const [country, years] of Object.entries(match.countries)) {
      assert.equal(years, yearsByCountry[country], `协定卡片里 ${country} 的年限应等于国别年限`);
    }
  }
});

test("合并口径一致性 - 同一方案重复测算与聚合不应改写输入（含嵌套分段）", () => {
  const segments = GRID_SEGMENTS.map((seg) => ({ ...seg }));
  const segmentsSnapshot = JSON.stringify(segments);

  const first = runPlan(segments, { currentAge: 34 });
  const second = runPlan(segments, { currentAge: 34 });

  assertUnchanged(segments, segmentsSnapshot);
  assert.deepEqual(second.totalization.yearsByCountry, first.totalization.yearsByCountry);
  assert.deepEqual(second.totalization.evaluations, first.totalization.evaluations);
  assert.deepEqual(second.totalization.matches, first.totalization.matches);
  assert.equal(second.totalYears, first.totalYears);
});
