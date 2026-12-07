import test from "node:test";
import assert from "node:assert/strict";

import { calculatePensionPlan } from "../engine/calculator.js";
import { BILATERAL_AGREEMENTS, evaluateTotalization } from "../engine/totalization.js";

import { policyConfig, fxConfig } from "./helpers/fixtures.js";



test("协定配置完整性：BILATERAL_AGREEMENTS 每条规则应包含合法 id、pair 与 mode", () => {
  assert.ok(Array.isArray(BILATERAL_AGREEMENTS) && BILATERAL_AGREEMENTS.length >= 4);

  for (const ag of BILATERAL_AGREEMENTS) {
    assert.ok(typeof ag.id === "string" && ag.id.length > 0);
    assert.ok(Array.isArray(ag.pair) && ag.pair.length === 2);
    assert.ok(ag.pair[0] !== ag.pair[1], `${ag.id} 的 pair 应为两个不同国家代码`);
    assert.ok(["totalization", "exemption_only", "no_totalization"].includes(ag.mode), `${ag.id} 的 mode 非法`);
  }
});

test("美英协定（US-GB）：US 与 GB 参保年限合计达到门槛时应判定协定资格达标", () => {
  const res = calculatePensionPlan({
    segments: [
      { profileKey: "US_SSA_2026", startYear: 2020, endYear: 2024, monthlySalary: 8000, wageGrowthRate: 0 }, // 5 年
      { profileKey: "UK_STATE_PENSION_2026", startYear: 2025, endYear: 2030, monthlySalary: 3500, wageGrowthRate: 0 } // 6 年，合计 11 年
    ],
    policyConfig,
    currentAge: 40,
    retireAge: 67,
    inflationRatePercent: 0,
    displayCurrency: "USD",
    ratesToCNY: fxConfig.ratesToCNY
  });

  const usGb = res.totalization.matches.find((m) => m.agreementId === "US-GB");
  assert.ok(usGb, "应匹配 US-GB 协定");
  assert.equal(usGb.combinedYears, 11);
  assert.equal(usGb.eligibleByTotalization, true);
  assert.ok(res.totalization.summary.includes("US-GB"));
});

test("德英协定（DE-GB）：年限未达累计 10 年门槛时应标记未达标", () => {
  const res = evaluateTotalization([
    { country: "DE", years: 3 },
    { country: "GB", years: 4 }
  ]);

  const deGb = res.matches.find((m) => m.agreementId === "DE-GB");
  assert.ok(deGb, "应匹配 DE-GB 协定");
  assert.equal(deGb.combinedYears, 7);
  assert.equal(deGb.eligibleByTotalization, false);
});

test("中德协定（CN-DE）：应识别为派驻免缴为主且不将年限合并计发养老金", () => {
  const res = evaluateTotalization([
    { country: "CN", years: 6 },
    { country: "DE", years: 5 }
  ]);

  const cnDe = res.matches.find((m) => m.agreementId === "CN-DE");
  assert.ok(cnDe, "应匹配 CN-DE 协定");
  assert.equal(cnDe.mode, "exemption_only");
  assert.equal(cnDe.eligibleByTotalization, false);
  assert.ok(cnDe.summary.includes("不将两国参保年限合并计发养老金"));
});

test("中日协定（JP-CN）：应识别为派驻免缴为主且不合并参保年限计发养老金", () => {
  const res = calculatePensionPlan({
    segments: [
      { profileKey: "CN_SH_2026", startYear: 2020, endYear: 2024, monthlySalary: 18000, wageGrowthRate: 0 }, // 5 年
      { profileKey: "JP_KOSEI_2026", startYear: 2025, endYear: 2028, monthlySalary: 420000, wageGrowthRate: 0 } // 4 年
    ],
    policyConfig,
    currentAge: 35,
    retireAge: 65,
    inflationRatePercent: 0,
    displayCurrency: "CNY",
    ratesToCNY: fxConfig.ratesToCNY
  });

  const jpCn = res.totalization.matches.find((m) => m.agreementId === "JP-CN");
  assert.ok(jpCn, "应匹配 JP-CN 协定");
  assert.equal(jpCn.mode, "exemption_only");
  assert.equal(jpCn.eligibleByTotalization, false);
  assert.ok(jpCn.summary.includes("不包含合并参保年限计发养老金的总计条款"));
});

test("美日协定（US-JP）：合计达到 10 年门槛时应标记协定资格达标", () => {
  const res = evaluateTotalization([
    { country: "US", years: 4 },
    { country: "JP", years: 6 }
  ]);

  const usJp = res.matches.find((m) => m.agreementId === "US-JP");
  assert.ok(usJp, "应匹配 US-JP 协定");
  assert.equal(usJp.mode, "totalization");
  assert.equal(usJp.combinedYears, 10);
  assert.equal(usJp.eligibleByTotalization, true);
});

test("美日协定（US-JP）：合计不足 10 年或单国为 0 年时不应判定达标", () => {
  const short = evaluateTotalization([
    { country: "US", years: 3 },
    { country: "JP", years: 4 }
  ]);
  assert.equal(short.matches.find((m) => m.agreementId === "US-JP").eligibleByTotalization, false);

  const singleSide = evaluateTotalization([{ country: "JP", years: 12 }]);
  assert.equal(singleSide.matches.length, 0);
});

test("中德 / 中日两条免缴协定并存时应各自成立且互不合并年限", () => {
  const res = evaluateTotalization([
    { country: "CN", years: 6 },
    { country: "DE", years: 3 },
    { country: "JP", years: 2 }
  ]);

  const cnDe = res.matches.find((m) => m.agreementId === "CN-DE");
  const jpCn = res.matches.find((m) => m.agreementId === "JP-CN");
  assert.ok(cnDe && jpCn, "应同时命中 CN-DE 与 JP-CN");
  assert.equal(cnDe.combinedYears, 9);
  assert.equal(jpCn.combinedYears, 8);
  assert.equal(cnDe.eligibleByTotalization, false);
  assert.equal(jpCn.eligibleByTotalization, false);
  // 三国并存时还会命中 DE-JP（德日总计协定），此处只校验两条免缴协定各自成立
  assert.ok(res.matches.some((m) => m.agreementId === "DE-JP"), "应额外命中 DE-JP");
  assert.deepEqual(
    res.matches.map((m) => m.agreementId).sort(),
    ["CN-DE", "DE-JP", "JP-CN"]
  );
});

test("协定匹配：仅单国参保或存在第三国时不应误命中未涉及国家的协定", () => {
  const onlyOne = evaluateTotalization([{ country: "US", years: 12 }]);
  assert.equal(onlyOne.matches.length, 0);
  assert.equal(onlyOne.summary, "");

  const cnsg = evaluateTotalization([
    { country: "CN", years: 7 },
    { country: "SG", years: 5 }
  ]);
  assert.equal(cnsg.matches.length, 0);
  assert.ok(cnsg.summary === "");
});

test("新加坡-美国（SG-US）与新加坡-英国（SG-GB）：应提示无总计协定且不累计资格年限", () => {
  const sgUs = evaluateTotalization([
    { country: "SG", years: 5 },
    { country: "US", years: 6 }
  ]);
  const usMatch = sgUs.matches.find((m) => m.agreementId === "SG-US");
  assert.ok(usMatch, "应匹配 SG-US 提示规则");
  assert.equal(usMatch.mode, "no_totalization");
  assert.equal(usMatch.eligibleByTotalization, false);
  assert.equal(usMatch.combinedYears, 11);
  assert.ok(usMatch.summary.includes("无总计协定"));
  assert.ok(usMatch.summary.startsWith("【SG-US】"));

  const sgGb = evaluateTotalization([
    { country: "SG", years: 4 },
    { country: "GB", years: 7 }
  ]);
  const gbMatch = sgGb.matches.find((m) => m.agreementId === "SG-GB");
  assert.ok(gbMatch, "应匹配 SG-GB 提示规则");
  assert.equal(gbMatch.mode, "no_totalization");
  assert.equal(gbMatch.eligibleByTotalization, false);
  // 结论不因合计 11 年而误判为达标
  assert.equal(sgGb.matches.filter((m) => m.agreementId === "SG-GB")[0].eligibleByTotalization, false);
});

test("新印（SG-IN）：应识别为跨境免缴衔接且不合并计发", () => {
  const res = evaluateTotalization([
    { country: "SG", years: 3 },
    { country: "IN", years: 4 }
  ]);
  const sgIn = res.matches.find((m) => m.agreementId === "SG-IN");
  assert.ok(sgIn, "应匹配 SG-IN");
  assert.equal(sgIn.mode, "exemption_only");
  assert.equal(sgIn.eligibleByTotalization, false);
  assert.ok(sgIn.summary.includes("不将两国参保年限合并计发养老金"));
});

test("德日协定（DE-JP）：合并参保年限达到 10 年门槛时应标记协定资格达标", () => {
  const res = calculatePensionPlan({
    segments: [
      { profileKey: "DE_DRV_2026", startYear: 2020, endYear: 2024, monthlySalary: 4500, wageGrowthRate: 0 }, // 5 年
      { profileKey: "JP_TOKYO_KOSEI_2026", startYear: 2025, endYear: 2029, monthlySalary: 500000, wageGrowthRate: 0 } // 5 年，合计 10 年
    ],
    policyConfig,
    currentAge: 35,
    retireAge: 67,
    inflationRatePercent: 0,
    displayCurrency: "EUR",
    ratesToCNY: fxConfig.ratesToCNY
  });

  const deJp = res.totalization.matches.find((m) => m.agreementId === "DE-JP");
  assert.ok(deJp, "应匹配 DE-JP 协定");
  assert.equal(deJp.mode, "totalization");
  assert.equal(deJp.combinedYears, 10);
  assert.equal(deJp.eligibleByTotalization, true);
  assert.equal(deJp.requiredMinYears.combined, 10);
  // 10 年恰好达标，9 年不应达标
  const short = evaluateTotalization([
    { country: "DE", years: 4 },
    { country: "JP", years: 5 }
  ]);
  assert.equal(short.matches.find((m) => m.agreementId === "DE-JP").eligibleByTotalization, false);
});
