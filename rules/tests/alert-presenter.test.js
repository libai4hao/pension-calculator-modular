import test from "node:test";
import assert from "node:assert/strict";

import {
  partitionCalculationAlerts,
  linkifySegmentRefs,
  buildAlertBoxesHtml,
  buildTotalizationHtml,
  buildComparisonDiffHtml
} from "../engine/alert-presenter.js";
import { buildComparisonDiff } from "../engine/comparison.js";

test("告警渲染：时间轴提醒中的分段编号应生成带 data-segment-index 的可点击按钮", () => {
  const html = buildAlertBoxesHtml({
    timelineNotices: [
      "时间段重叠提示：第 1 段（2020-2024）与第 2 段（2024-2026）在 2024-2024 年存在重叠"
    ],
    otherWarnings: []
  });

  assert.ok(
    html.timelineHtml.includes('<button type="button" class="segment-jump-btn" data-segment-index="1"')
  );
  assert.ok(
    html.timelineHtml.includes('<button type="button" class="segment-jump-btn" data-segment-index="2"')
  );
  assert.equal(html.warningsHtml, "");
});

test("告警拆分：时间轴提醒与常规告警不重复，空值与非字符串被忽略", () => {
  const { timelineNotices, otherWarnings } = partitionCalculationAlerts({
    timelineIssues: { notices: ["跨年缺口提示：甲"] },
    warnings: ["跨年缺口提示：甲", "第 1 段：超出政策标注生效区间", "第 1 段：超出政策标注生效区间", "", null]
  });

  assert.deepEqual(timelineNotices, ["跨年缺口提示：甲"]);
  assert.deepEqual(otherWarnings, ["第 1 段：超出政策标注生效区间"]);
});

test("告警拆分：缺少 timelineIssues 时全部按常规告警处理", () => {
  const { timelineNotices, otherWarnings } = partitionCalculationAlerts({
    warnings: ["第 2 段：结束年份需大于等于开始年份"]
  });

  assert.deepEqual(timelineNotices, []);
  assert.deepEqual(otherWarnings, ["第 2 段：结束年份需大于等于开始年份"]);

  const html = buildAlertBoxesHtml({ timelineNotices, otherWarnings });
  assert.equal(html.timelineHtml, "");
  assert.ok(html.warningsHtml.includes("结束年份需大于等于开始年份"));
});

test("告警渲染：分段编号之外的文本保持不变（含“第 N 段”前后的年份说明）", () => {
  const out = linkifySegmentRefs("第 3 段（2031-2036）超出范围");
  assert.ok(out.includes('data-segment-index="3"'));
  assert.ok(out.includes("（2031-2036）超出范围"));
  assert.ok(!out.includes("data-segment-index=\"3\">第 3 段</button> 段"));
});

test("告警渲染：重叠提醒旁应生成顺延与删除重叠分段的快捷操作按钮", () => {
  const html = buildAlertBoxesHtml({
    timelineNotices: [
      "时间段重叠提示：第 1 段（2020-2024）与第 2 段（2024-2026）在 2024-2024 年存在重叠，请确认是否重复计入或跨国/兼职并行。"
    ],
    otherWarnings: [],
    overlaps: [
      { firstSegment: 1, secondSegment: 2, overlapStart: 2024, overlapEnd: 2024 }
    ],
    segmentCount: 3
  });

  assert.ok(
    html.timelineHtml.includes('data-action="shift-start" data-second-segment="2" data-next-start="2025"')
  );
  assert.ok(
    html.timelineHtml.includes('data-action="delete-second" data-second-segment="2"')
  );
});

test("告警渲染：仅剩 1 段经历时不应显示删除重叠分段按钮", () => {
  const html = buildAlertBoxesHtml({
    timelineNotices: [
      "时间段重叠提示：第 1 段（2020-2024）与第 2 段（2024-2026）在 2024-2024 年存在重叠，请确认是否重复计入或跨国/兼职并行。"
    ],
    otherWarnings: [],
    overlaps: [
      { firstSegment: 1, secondSegment: 2, overlapStart: 2024, overlapEnd: 2024 }
    ],
    segmentCount: 1
  });

  assert.ok(html.timelineHtml.includes('data-action="shift-start"'));
  assert.ok(!html.timelineHtml.includes('data-action="delete-second"'));
});

test("告警渲染：缺口提示没有对应 overlap 时不应出现快捷操作按钮", () => {
  const html = buildAlertBoxesHtml({
    timelineNotices: ["跨年缺口提示：第 1 段（2020-2024）与第 2 段（2026-2028）之间存在 1 年未覆盖区间（2025-2025 年）。"],
    otherWarnings: [],
    overlaps: [],
    segmentCount: 2
  });

  assert.ok(html.timelineHtml.includes("跨年缺口提示"));
  assert.ok(!html.timelineHtml.includes("overlap-action-btn"));
});

test("告警渲染：缺口提示应生成插入缺口草稿分段的按钮并携带区间参数", () => {
  const html = buildAlertBoxesHtml({
    timelineNotices: [
      "跨年缺口提示：第 1 段（2020-2024）与第 2 段（2027-2030）之间存在 2 年未覆盖区间（2025-2026 年）。"
    ],
    otherWarnings: [],
    overlaps: [],
    gaps: [{ firstSegment: 1, secondSegment: 2, gapStart: 2025, gapEnd: 2026, gapYears: 2 }],
    segmentCount: 2
  });

  assert.ok(
    html.timelineHtml.includes(
      'data-action="insert-gap-draft" data-gap-start="2025" data-gap-end="2026" data-first-segment="1" data-second-segment="2"'
    )
  );
  assert.ok(html.timelineHtml.includes("插入 2025-2026 年 草稿分段"));
});

test("协定卡片渲染：应按 totalization.matches 逐条生成卡片与对应状态徽章", () => {
  const html = buildTotalizationHtml({
    matches: [
      {
        agreementId: "US-GB",
        name: "美英社会保障总计协定（US-UK Totalization）",
        mode: "totalization",
        countries: { US: 5, GB: 6 },
        combinedYears: 11,
        requiredMinYears: { US: 1.5, GB: 1, combined: 10 },
        eligibleByTotalization: true,
        summary: "美英社会保障总计协定：US 5 年、GB 6 年，已达到协定累计参考门槛。"
      },
      {
        agreementId: "CN-DE",
        name: "中德社会保障协定（CN-DE Posting Exemption）",
        mode: "exemption_only",
        countries: { CN: 4, DE: 3 },
        combinedYears: 7,
        eligibleByTotalization: false,
        summary: "中德社会保障协定：CN 4 年、DE 3 年。主要用于跨境派驻期间免除双重缴费。"
      }
    ]
  });

  assert.ok(html.includes('data-agreement-id="US-GB"'));
  assert.ok(html.includes('data-agreement-id="CN-DE"'));
  assert.ok(html.includes("协定资格达标"));
  assert.ok(html.includes("派驻免缴提示"));
  assert.ok(html.includes("US: 5 年 / GB: 6 年"));
  assert.ok(html.includes("累计年限：11 年"));
  assert.ok(html.includes("参考合计门槛：10 年"));
  assert.ok(!html.includes("参考合计门槛：10 年</span><span>参考合计门槛"));
});

test("协定卡片渲染：无匹配协定且无摘要时应返回空字符串", () => {
  assert.equal(buildTotalizationHtml({ matches: [], summary: "" }), "");
  assert.equal(buildTotalizationHtml(undefined), "");
  assert.equal(buildTotalizationHtml({}), "");
});

test("协定卡片渲染：仅有 summary 无 matches 时降级为单张提示卡", () => {
  const html = buildTotalizationHtml({ matches: [], summary: "【CN-DE】中德协定：派驻免缴为主。" });
  assert.ok(html.includes("社保协定提示"));
  assert.ok(html.includes("派驻免缴为主"));
  assert.ok(!html.includes("data-agreement-id"));
});

test("协定卡片渲染：no_totalization 模式应渲染专属的“无总计协定”徽章且不展示合计门槛", () => {
  const html = buildTotalizationHtml({
    matches: [
      {
        agreementId: "SG-US",
        name: "新加坡 CPF 与美国社保衔接提示（SG-US No Totalization）",
        mode: "no_totalization",
        countries: { SG: 5, US: 6 },
        combinedYears: 11,
        eligibleByTotalization: false,
        summary: "【SG-US】新加坡 CPF 与美国社保衔接提示：SG 5 年、US 6 年。CPF 年限不合并计入美国社保资格门槛。"
      }
    ]
  });

  assert.ok(html.includes('data-agreement-id="SG-US"'));
  assert.ok(html.includes('class="totalization-badge muted"'));
  assert.ok(html.includes("无总计协定"));
  assert.ok(!html.includes("参考合计门槛"));
  assert.ok(html.includes("SG: 5 年 / US: 6 年"));
  assert.ok(html.includes("累计年限：11 年"));
  // 无总计协定不得被渲染成达标或未达门槛
  assert.ok(!html.includes("协定资格达标"));
  assert.ok(!html.includes("未达累计门槛"));
});

test("协定卡片渲染：三种 mode 徽章互不串色", () => {
  const html = buildTotalizationHtml({
    matches: [
      { agreementId: "US-GB", mode: "totalization", countries: { US: 5, GB: 6 }, combinedYears: 11, eligibleByTotalization: true, requiredMinYears: { combined: 10 }, summary: "美英" },
      { agreementId: "CN-DE", mode: "exemption_only", countries: { CN: 4, DE: 3 }, combinedYears: 7, eligibleByTotalization: false, summary: "中德" },
      { agreementId: "SG-US", mode: "no_totalization", countries: { SG: 5, US: 6 }, combinedYears: 11, eligibleByTotalization: false, summary: "新美" }
    ]
  });

  assert.ok(html.includes('class="totalization-badge ok"'));
  assert.ok(html.includes('class="totalization-badge info"'));
  assert.ok(html.includes('class="totalization-badge muted"'));
  assert.equal((html.match(/totalization-badge muted/g) || []).length, 1);
});

test("协定卡片渲染：混合 totalization、exemption_only 与 no_totalization 时应正确区分徽章与元信息", () => {
  const html = buildTotalizationHtml({
    matches: [
      {
        agreementId: "US-GB",
        name: "美英社会保障总计协定（US-UK Totalization）",
        mode: "totalization",
        countries: { US: 6, GB: 5 },
        combinedYears: 11,
        requiredMinYears: { US: 1.5, GB: 1, combined: 10 },
        eligibleByTotalization: true,
        summary: "美英社会保障总计协定：US 6 年、GB 5 年，已达到协定累计参考门槛。"
      },
      {
        agreementId: "DE-GB",
        name: "德英跨境社保协调规则（DE-UK Coordination）",
        mode: "totalization",
        countries: { DE: 3, GB: 4 },
        combinedYears: 7,
        requiredMinYears: { DE: 1, GB: 1, combined: 10 },
        eligibleByTotalization: false,
        summary: "德英跨境社保协调规则：DE 3 年、GB 4 年，未达到协定累计参考门槛。"
      },
      {
        agreementId: "JP-CN",
        name: "中日社会保障协定（JP-CN Posting Exemption）",
        mode: "exemption_only",
        countries: { JP: 4, CN: 5 },
        combinedYears: 9,
        eligibleByTotalization: false,
        summary: "中日社会保障协定：JP 4 年、CN 5 年。主要用于跨境派遣人员免除双重缴费。"
      },
      {
        agreementId: "SG-US",
        name: "新加坡 CPF 与美国社保衔接提示（SG-US No Totalization）",
        mode: "no_totalization",
        countries: { SG: 5, US: 6 },
        combinedYears: 11,
        eligibleByTotalization: false,
        summary: "新加坡 CPF 与美国社保衔接提示：SG 5 年、US 6 年。CPF 年限不合并计入美国社保资格门槛。"
      }
    ]
  });

  // 四张卡片按传入顺序输出
  const cardOrder = [
    ...html.matchAll(/<div class="totalization-card" data-agreement-id="([^"]+)">/g)
  ].map((m) => m[1]);
  assert.deepEqual(cardOrder, ["US-GB", "DE-GB", "JP-CN", "SG-US"]);

  // 各模式对应状态徽章
  assert.match(html, /data-agreement-id="US-GB"[\s\S]*?class="totalization-badge ok"[\s\S]*?协定资格达标/);
  assert.match(html, /data-agreement-id="DE-GB"[\s\S]*?class="totalization-badge warn"[\s\S]*?未达累计门槛/);
  assert.match(html, /data-agreement-id="JP-CN"[\s\S]*?class="totalization-badge info"[\s\S]*?派驻免缴提示/);
  assert.match(html, /data-agreement-id="SG-US"[\s\S]*?class="totalization-badge muted"[\s\S]*?无总计协定/);

  // 仅 totalization 模式应出现"参考合计门槛"
  const thresholdCount = (html.match(/参考合计门槛/g) || []).length;
  assert.equal(thresholdCount, 2);
});

test("对比差异渲染：应展示 diff.summary 与方案 A/B 双方政策覆盖说明", () => {
  const html = buildComparisonDiffHtml({
    summary:
      "名义月领差异 +950.50 CNY，折现月领差异 +700.25 CNY；累计参保年限差异 +2 年；方案 B 政策覆盖：假设 2027 年起月缴费基数上限上调至 45000 元",
    policyOverrides: {
      A: { appliedProfileKeys: [], notes: [] },
      B: {
        appliedProfileKeys: ["CN_BJ_2026"],
        notes: ["假设 2027 年起月缴费基数上限上调至 45000 元"]
      }
    }
  });

  assert.ok(html.includes('data-testid="comparison-diff-box"'));
  assert.ok(html.includes("名义月领差异 +950.50 CNY"));
  assert.ok(html.includes("使用基准规则（无政策覆盖）"));
  assert.ok(html.includes("[CN_BJ_2026] 假设 2027 年起月缴费基数上限上调至 45000 元"));
});

test("对比差异渲染：无摘要且无覆盖时返回空串；仅有覆盖时仍渲染两侧说明", () => {
  assert.equal(buildComparisonDiffHtml(undefined), "");
  assert.equal(buildComparisonDiffHtml({}), "");
  assert.equal(
    buildComparisonDiffHtml({ policyOverrides: { A: { appliedProfileKeys: [], notes: [] }, B: { appliedProfileKeys: [], notes: [] } } }),
    ""
  );

  const onlyOverrides = buildComparisonDiffHtml({
    policyOverrides: { A: { appliedProfileKeys: ["SG_CPF_2026_BRS"], notes: [] }, B: {} }
  });
  assert.ok(onlyOverrides.includes("[SG_CPF_2026_BRS] 已应用参数覆盖"));
  assert.ok(onlyOverrides.includes("方案 B：</strong>使用基准规则（无政策覆盖）"));
  assert.ok(!onlyOverrides.includes("comparison-diff-summary"));
});

test("对比差异渲染：覆盖说明需转义 HTML，避免注释内容注入标签", () => {
  const html = buildComparisonDiffHtml({
    summary: "<script>alert(1)</script>",
    policyOverrides: { A: {}, B: { appliedProfileKeys: ["A<b>"], notes: ["<img src=x onerror=1>"] } }
  });
  assert.ok(!html.includes("<script>"));
  assert.ok(!html.includes("<img src=x"));
  assert.ok(html.includes("&lt;script&gt;"));
});

test("告警渲染：重叠提示应生成裁剪前段与拆分后段的按钮并携带分段 id", () => {
  const segments = [
    { id: "seg-1", profileKey: "CN_SH_2026", startYear: 2020, endYear: 2025, monthlySalary: 18000 },
    { id: "seg-2", profileKey: "SG_CPF_2026_FRS", startYear: 2024, endYear: 2028, monthlySalary: 7500 }
  ];
  const html = buildAlertBoxesHtml({
    timelineNotices: [
      "时间段重叠提示：第 1 段（2020-2025）与第 2 段（2024-2028）在 2024-2025 年存在重叠，请确认是否重复计入或跨国/兼职并行。"
    ],
    overlaps: [{ firstSegment: 1, secondSegment: 2, overlapStart: 2024, overlapEnd: 2025 }],
    segmentCount: segments.length,
    segments
  });

  assert.ok(
    html.timelineHtml.includes(
      'data-action="trim-end" data-segment-id="seg-1" data-end-year="2023"'
    ),
    "裁剪按钮应指向重叠前一段，终点为 overlapStart - 1"
  );
  assert.ok(html.timelineHtml.includes("裁剪第 1 段至 2023 年"));
  assert.ok(
    html.timelineHtml.includes(
      'data-action="split-segment" data-segment-id="seg-2" data-split-year="2026"'
    ),
    "拆分按钮应指向重叠后一段，切分年份为 overlapEnd + 1"
  );
  assert.ok(html.timelineHtml.includes("在 2026 年拆分第 2 段"));
});

test("告警渲染：裁剪或拆分会产生非法区间时不渲染对应按钮", () => {
  // 前段只剩 1 年（2024-2025），裁剪到 overlapStart-1 = 2023 会倒置；后段到 2025 结束，切分点 2026 已越界
  const segments = [
    { id: "seg-1", profileKey: "CN_SH_2026", startYear: 2024, endYear: 2025, monthlySalary: 18000 },
    { id: "seg-2", profileKey: "SG_CPF_2026_FRS", startYear: 2024, endYear: 2025, monthlySalary: 7500 }
  ];
  const html = buildAlertBoxesHtml({
    timelineNotices: [
      "时间段重叠提示：第 1 段（2024-2025）与第 2 段（2024-2025）在 2024-2025 年存在重叠，请确认是否重复计入或跨国/兼职并行。"
    ],
    overlaps: [{ firstSegment: 1, secondSegment: 2, overlapStart: 2024, overlapEnd: 2025 }],
    segmentCount: segments.length,
    segments
  });

  assert.ok(!html.timelineHtml.includes('data-action="trim-end"'), "倒置区间不应出按钮");
  assert.ok(!html.timelineHtml.includes('data-action="split-segment"'), "越界切分点不应出按钮");
  assert.ok(html.timelineHtml.includes('data-action="shift-start"'), "顺延/删除按钮应保留");
});

test("告警渲染：缺少 segments 等分段信息时退回仅渲染顺延与删除按钮", () => {
  const html = buildAlertBoxesHtml({
    timelineNotices: [
      "时间段重叠提示：第 1 段（2020-2024）与第 2 段（2024-2026）在 2024-2024 年存在重叠，请确认是否重复计入或跨国/兼职并行。"
    ],
    overlaps: [{ firstSegment: 1, secondSegment: 2, overlapStart: 2024, overlapEnd: 2024 }],
    segmentCount: 2
  });

  assert.ok(!html.timelineHtml.includes('data-action="trim-end"'));
  assert.ok(!html.timelineHtml.includes('data-action="split-segment"'));
  assert.ok(html.timelineHtml.includes('data-action="shift-start"'));
});

test("告警渲染：分段 id 含特殊字符时应转义后再写入属性", () => {
  const segments = [
    { id: 'seg"1<x>', profileKey: "CN_SH_2026", startYear: 2020, endYear: 2025, monthlySalary: 18000 },
    { id: "seg-2", profileKey: "SG_CPF_2026_FRS", startYear: 2024, endYear: 2028, monthlySalary: 7500 }
  ];
  const html = buildAlertBoxesHtml({
    timelineNotices: [
      "时间段重叠提示：第 1 段（2020-2025）与第 2 段（2024-2028）在 2024-2025 年存在重叠，请确认是否重复计入或跨国/兼职并行。"
    ],
    overlaps: [{ firstSegment: 1, secondSegment: 2, overlapStart: 2024, overlapEnd: 2025 }],
    segmentCount: 2,
    segments
  });

  assert.ok(html.timelineHtml.includes('data-segment-id="seg&quot;1&lt;x&gt;"'));
  assert.ok(!html.timelineHtml.includes('data-segment-id="seg"1<x>"'));
});

test("重叠告警渲染：连续点击序列所依赖的按钮属性与文案应完整且顺序固定", () => {
  const segments = [
    { id: "seg-1", profileKey: "CN_SH_2026", startYear: 2020, endYear: 2025, monthlySalary: 18000 },
    { id: "seg-2", profileKey: "SG_CPF_2026_FRS", startYear: 2024, endYear: 2028, monthlySalary: 7500 }
  ];
  const html = buildAlertBoxesHtml({
    timelineNotices: [
      "时间段重叠提示：第 1 段（2020-2025）与第 2 段（2024-2028）在 2024-2025 年存在重叠，请确认是否重复计入或跨国/兼职并行。"
    ],
    overlaps: [{ firstSegment: 1, secondSegment: 2, overlapStart: 2024, overlapEnd: 2025 }],
    segmentCount: 2,
    segments
  });

  const trimBtn =
    '<button type="button" class="overlap-action-btn" data-action="trim-end" data-segment-id="seg-1" data-end-year="2023"';
  const splitBtn =
    '<button type="button" class="overlap-action-btn" data-action="split-segment" data-segment-id="seg-2" data-split-year="2026"';

  assert.ok(html.timelineHtml.includes(trimBtn), "裁剪按钮的类名与四个 data 属性必须齐全");
  assert.ok(html.timelineHtml.includes(">裁剪第 1 段至 2023 年</button>"), "裁剪按钮文案需自解释");
  assert.ok(html.timelineHtml.includes(splitBtn), "拆分按钮的类名与四个 data 属性必须齐全");
  assert.ok(html.timelineHtml.includes(">在 2026 年拆分第 2 段</button>"), "拆分按钮文案需自解释");
  assert.ok(
    html.timelineHtml.indexOf("trim-end") < html.timelineHtml.indexOf("split-segment"),
    "裁剪按钮应排在拆分按钮之前"
  );
  assert.ok(
    html.timelineHtml.indexOf("split-segment") < html.timelineHtml.indexOf("shift-start"),
    "新增按钮不应挤掉原有的顺延/删除按钮"
  );
});

test("重叠告警渲染：overlap 条目缺少分段序号或年份时不渲染任何操作按钮", () => {
  const html = buildAlertBoxesHtml({
    timelineNotices: [
      "时间段重叠提示：第 1 段（2020-2025）与第 2 段（2024-2028）在 2024-2025 年存在重叠，请确认是否重复计入或跨国/兼职并行。"
    ],
    overlaps: [{ message: "存在时间段重叠但缺少分段明细" }],
    gaps: [],
    segmentCount: 2
  });

  assert.ok(html.timelineHtml.includes("存在重叠"), "文字提醒本身仍应展示");
  assert.ok(!html.timelineHtml.includes("overlap-action-btn"), "缺少明细时不应出现任何快捷操作按钮");
  assert.equal(typeof html.timelineHtml, "string");
  assert.equal(html.warningsHtml, "");
});

test("重叠告警渲染：分段字段残缺（只给部分键）时应静默降级而不是抛错或输出半截参数", () => {
  // 文案能匹配上，但 overlap 缺 secondSegment、gap 的区间是倒置的，两条都应被防御分支拦掉
  const html = buildAlertBoxesHtml({
    timelineNotices: [
      "时间段重叠提示：第 1 段（2020-2025）与第 2 段（2024-2028）在 2024-2025 年存在重叠，请确认是否重复计入或跨国/兼职并行。",
      "跨年缺口提示：第 1 段（2020-2025）与第 2 段（2024-2028）之间存在 0 年未覆盖区间（2020-2019 年）。"
    ],
    overlaps: [{ firstSegment: 1, overlapStart: 2024, overlapEnd: 2025 }],
    gaps: [{ firstSegment: 1, secondSegment: 2, gapStart: 2020, gapEnd: 2019 }],
    segmentCount: 2,
    segments: [
      { id: "seg-1", profileKey: "CN_SH_2026", startYear: 2020, endYear: 2025, monthlySalary: 18000 },
      { id: "seg-2", profileKey: "SG_CPF_2026_FRS", startYear: 2024, endYear: 2028, monthlySalary: 7500 }
    ]
  });

  assert.ok(html.timelineHtml.includes("时间段重叠提示"));
  assert.ok(html.timelineHtml.includes("跨年缺口提示"));
  assert.ok(!html.timelineHtml.includes("overlap-action-btn"), "残缺数据不应产出任何按钮");
  assert.ok(!html.timelineHtml.includes("data-end-year=\"NaN\""));
  assert.ok(!html.timelineHtml.includes("data-split-year=\"NaN\""));
});

test("缺口告警渲染：单年缺口只显示一个年份，属性仍成对出现", () => {
  const html = buildAlertBoxesHtml({
    timelineNotices: [
      "跨年缺口提示：第 1 段（2020-2024）与第 2 段（2026-2030）之间存在 1 年未覆盖区间（2025-2025 年）。"
    ],
    gaps: [{ firstSegment: 1, secondSegment: 2, gapStart: 2025, gapEnd: 2025, gapYears: 1 }],
    segmentCount: 2
  });

  assert.ok(html.timelineHtml.includes("2025-2025 年"), "提醒文案原样保留");
  assert.ok(
    html.timelineHtml.includes(
      'data-action="insert-gap-draft" data-gap-start="2025" data-gap-end="2025" data-first-segment="1" data-second-segment="2"'
    ),
    "单年缺口的起止属性必须成对给出，不能只给起点"
  );
  assert.ok(html.timelineHtml.includes("插入 2025 年 草稿分段"), "单年缺口文案应只出现一次年份");
  assert.ok(html.timelineHtml.includes('title="插入 2025 年 参保草稿分段"'));
});

test("缺口告警渲染：缺口条目缺分段序号时回填默认值，字符串年份应归一化为数字", () => {
  const html = buildAlertBoxesHtml({
    timelineNotices: [
      "跨年缺口提示：第 1 段（2020-2024）与第 2 段（2028-2030）之间存在 3 年未覆盖区间（2025-2027 年）。"
    ],
    gaps: [{ gapStart: "2025", gapEnd: "2027" }],
    segmentCount: 2
  });

  assert.ok(
    html.timelineHtml.includes(
      'data-action="insert-gap-draft" data-gap-start="2025" data-gap-end="2027" data-first-segment="1" data-second-segment="0"'
    ),
    "缺 firstSegment/secondSegment 时应回填 1/0，字符串年份应归一化"
  );
  assert.ok(!html.timelineHtml.includes('data-first-segment=""'), "不应输出空属性值");
  assert.ok(html.timelineHtml.includes("插入 2025-2027 年 草稿分段"));
});

test("缺口告警渲染：缺起止年份或年份倒置时不输出插入按钮", () => {
  const missing = buildAlertBoxesHtml({
    timelineNotices: [
      "跨年缺口提示：第 1 段（2020-2024）与第 2 段（2026-2030）之间存在若干年未覆盖区间。"
    ],
    gaps: [{ firstSegment: 1, secondSegment: 2 }],
    segmentCount: 2
  });
  assert.ok(missing.timelineHtml.includes("存在若干年未覆盖区间"));
  assert.ok(!missing.timelineHtml.includes("insert-gap-draft"), "缺年份不应出按钮");

  const reversed = buildAlertBoxesHtml({
    timelineNotices: [
      "跨年缺口提示：第 1 段（2020-2030）与第 2 段（2027-2028）之间存在 0 年未覆盖区间（2030-2027 年）。"
    ],
    gaps: [{ firstSegment: 1, secondSegment: 2, gapStart: 2030, gapEnd: 2027, gapYears: 0 }],
    segmentCount: 2
  });
  assert.ok(reversed.timelineHtml.includes("（2030-2027 年）"));
  assert.ok(!reversed.timelineHtml.includes("insert-gap-draft"), "倒置年份不应出按钮");
  assert.ok(!reversed.timelineHtml.includes("data-gap-start="), "倒置时不应残留半截参数");
});

test("多告警并存渲染 - 两条重叠加一条缺口时各组按钮参数应各归各位", () => {
  const segments = [
    { id: "s1", startYear: 2020, endYear: 2021 },
    { id: "s2", startYear: 2021, endYear: 2025 },
    { id: "s3", startYear: 2024, endYear: 2027 },
    { id: "s4", startYear: 2025, endYear: 2028 },
    { id: "s5", startYear: 2030, endYear: 2032 },
    { id: "s6", startYear: 2031, endYear: 2034 }
  ];

  const { timelineHtml } = buildAlertBoxesHtml({
    timelineNotices: [
      "第 2 段与第 3 段在 2024-2025 年存在重叠，请调整起始或结束年份。",
      "第 5 段与第 6 段在 2031-2032 年存在重叠，请调整起始或结束年份。",
      "第 1 段与第 2 段之间存在未覆盖区间（2028-2029 年），可插入草稿分段补齐。"
    ],
    overlaps: [
      { firstSegment: 2, secondSegment: 3, overlapStart: 2024, overlapEnd: 2025 },
      { firstSegment: 5, secondSegment: 6, overlapStart: 2031, overlapEnd: 2032 }
    ],
    gaps: [{ firstSegment: 1, secondSegment: 2, gapStart: 2028, gapEnd: 2029 }],
    segmentCount: segments.length,
    segments
  });

  const items = timelineHtml.split("<li>").slice(1).map((chunk) => chunk.split("</li>")[0]);
  assert.equal(items.length, 3, "三条提醒应各占一个 li，不合并也不重复");

  // 第一条：第 2 / 3 段，裁剪终点 2023、拆分年份 2026
  assert.match(items[0], /data-segment-id="s2" data-end-year="2023"/);
  assert.match(items[0], /data-segment-id="s3" data-split-year="2026"/);
  assert.match(items[0], /data-second-segment="3" data-next-start="2026"/);
  assert.doesNotMatch(items[0], /2030|2033|insert-gap-draft/, "第一条不应混入其他告警的参数");

  // 第二条：第 5 / 6 段，裁剪终点 2030、拆分年份 2033
  assert.match(items[1], /data-segment-id="s5" data-end-year="2030"/);
  assert.match(items[1], /data-segment-id="s6" data-split-year="2033"/);
  assert.match(items[1], /data-second-segment="6" data-next-start="2033"/);
  assert.doesNotMatch(items[1], /2023|2026|insert-gap-draft/);

  // 第三条：缺口 2028-2029，只应有一颗插入按钮，且不得带重叠类的操作
  assert.match(items[2], /data-action="insert-gap-draft" data-gap-start="2028" data-gap-end="2029" data-first-segment="1" data-second-segment="2"/);
  assert.equal((items[2].match(/data-action=/g) || []).length, 1, "缺口条目不应同时渲染重叠操作按钮");
  assert.doesNotMatch(items[2], /trim-end|split-segment/);

  // 每条 li 里的 data-segment-id 都必须是真实存在的分段 id
  const ids = segments.map((seg) => seg.id);
  for (const id of timelineHtml.match(/data-segment-id="([^"]+)"/g).map((raw) => raw.slice(17, -1))) {
    assert.ok(ids.includes(id), `按钮引用的分段 id ${id} 应存在于分段列表`);
  }
});

test("对比渲染 - 方案间国别劳动起始年龄不同时应渲染差异区块与双方标识", () => {
  const resA = {
    displayCurrency: "CNY",
    totalDisplayMonthly: 1000,
    presentValueMonthly: 800,
    totalYears: 10,
    items: [
      { profileKey: "CN_SH_2026", laborStartAge: 22 },
      { profileKey: "SG_CPF_2026_FRS", laborStartAge: 21 }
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
  const html = buildComparisonDiffHtml(diff);

  assert.equal(html.includes('data-testid="comparison-diff-box"'), true);
  assert.equal(html.includes("国家/地区开始劳动年龄差异"), true);
  assert.equal(html.includes("comparison-labor-start-list"), true);
  // 每条差异带 profileKey 与 A/B 两侧取值
  assert.equal(html.includes('data-profile-key="CN_SH_2026"'), true);
  assert.equal(html.includes("方案 A 22 岁 → 方案 B 20 岁"), true);
  assert.equal(html.includes('data-profile-key="SG_CPF_2026_FRS"'), true);
  assert.equal(html.includes("方案 A 21 岁 → 方案 B 22 岁"), true);
  // 原有摘要与方案标识仍在，结构没被替换
  assert.match(html, /nominal|名义月领差异/);
  assert.equal(html.includes("方案 A："), true);
  assert.equal(html.includes("方案 B："), true);

  // 只有劳动年龄差异（没有摘要、没有覆盖）时也应渲染，不能返回空串
  const laborOnly = buildComparisonDiffHtml({ laborStartAgeDiffs: diff.laborStartAgeDiffs });
  assert.ok(laborOnly.length > 0);
  assert.equal(laborOnly.includes("国家/地区开始劳动年龄差异"), true);
  assert.equal(laborOnly.includes("data-testid=\"comparison-diff-box\""), true);

  // 两侧一致时不出差异区块；完全空 diff 仍返回空串
  const sameHtml = buildComparisonDiffHtml(
    buildComparisonDiff(resA, { ...resB, items: [{ profileKey: "CN_SH_2026", laborStartAge: 22 }] })
  );
  assert.equal(sameHtml.includes("comparison-labor-start-box"), false);
  assert.equal(buildComparisonDiffHtml({}), "");
});

test("告警渲染 - 国别劳动起始年龄提示应展示在常规告警区且不误出修复按钮", () => {
  const laborNotices = [
    "国家开始劳动年龄差异提示：DE 劳动起始年龄（20 岁）早于 CN 劳动起始年龄（22 岁）",
    "规则自检：CN_SH_2026 的劳动起始年龄 65 岁不早于退休年龄 65 岁（起算年 2056 ≥ 退休年 2056），缴费窗口为空，请检查规则配置。"
  ];

  const { timelineHtml, warningsHtml } = buildAlertBoxesHtml({ otherWarnings: laborNotices });

  assert.equal(warningsHtml.includes("国家开始劳动年龄差异提示"), true);
  assert.equal(warningsHtml.includes("DE 劳动起始年龄（20 岁）"), true);
  assert.equal(warningsHtml.includes("CN 劳动起始年龄（22 岁）"), true);
  assert.equal(warningsHtml.includes("规则自检"), true);
  // 只进常规告警区，时间轴区不应被凭空点亮
  assert.equal(timelineHtml, "");

  const combined = `${timelineHtml}${warningsHtml}`;
  for (const forbidden of ['data-action="trim-end"', 'data-action="split-segment"', 'data-action="insert-gap-draft"', 'data-action="shift-start"', 'data-action="delete-second"']) {
    assert.equal(combined.includes(forbidden), false, `不应出现 ${forbidden}`);
  }

  // 参数名是 otherWarnings：传 notices 会被忽略（报告里的写法不生效），这里固定该契约
  const withWrongParam = buildAlertBoxesHtml({ notices: laborNotices });
  assert.deepEqual(withWrongParam, { timelineHtml: "", warningsHtml: "" });

  // 与真正的时间轴告警并存时，两类内容互不串区
  const mixed = buildAlertBoxesHtml({
    timelineNotices: ["第 2 段与第 3 段在 2024-2025 年存在重叠，请调整起始或结束年份。"],
    overlaps: [{ firstSegment: 1, secondSegment: 2, overlapStart: 2024, overlapEnd: 2025 }],
    segmentCount: 3,
    segments: [{ id: "a", startYear: 2020, endYear: 2025 }, { id: "b", startYear: 2023, endYear: 2027 }, { id: "c", startYear: 2028, endYear: 2030 }],
    otherWarnings: [laborNotices[0]]
  });
  assert.equal(mixed.timelineHtml.includes("国家开始劳动年龄差异提示"), false, "劳动年龄提示不应进时间轴区");
  assert.equal(mixed.warningsHtml.includes("国家开始劳动年龄差异提示"), true);
  assert.equal(mixed.timelineHtml.includes('data-action="trim-end"'), true, "真实重叠仍应出修复按钮");
});



test("告警渲染 - 两条缺口加一条重叠时应各归各位，且提醒与告警文本需转义", () => {
  const segments = [
    { id: "s1", startYear: 2018, endYear: 2019 },
    { id: "s2", startYear: 2022, endYear: 2023 },
    { id: "s3", startYear: 2020, endYear: 2026 },
    { id: "s4", startYear: 2024, endYear: 2028 },
    { id: "s5", startYear: 2030, endYear: 2032 }
  ];

  const { timelineHtml, warningsHtml } = buildAlertBoxesHtml({
    timelineNotices: [
      "第 1 段与第 2 段之间存在未覆盖区间（2020-2021 年），可插入草稿分段补齐。",
      "第 3 段与第 4 段在 2024-2026 年存在重叠，请调整起始或结束年份。",
      "第 4 段与第 5 段之间存在未覆盖区间（2028-2029 年），可插入草稿分段补齐。"
    ],
    overlaps: [{ firstSegment: 3, secondSegment: 4, overlapStart: 2024, overlapEnd: 2026 }],
    gaps: [
      { firstSegment: 1, secondSegment: 2, gapStart: 2020, gapEnd: 2021 },
      { firstSegment: 4, secondSegment: 5, gapStart: 2028, gapEnd: 2029 }
    ],
    segmentCount: segments.length,
    segments,
    otherWarnings: ["第 2 段：缺少 USD 币种汇率，该段未计入合计。"]
  });

  const items = timelineHtml.split("<li>").slice(1).map((chunk) => chunk.split("</li>")[0]);
  assert.equal(items.length, 3, "三条提醒应按传入顺序各占一个 li");

  // 两个缺口各自只拿到自己的年份区间，不串用
  assert.match(items[0], /data-action="insert-gap-draft" data-gap-start="2020" data-gap-end="2021"/);
  assert.match(items[2], /data-action="insert-gap-draft" data-gap-start="2028" data-gap-end="2029"/);
  assert.equal(items[0].includes("2028"), false, "第一个缺口不应混入第二个缺口的年份");

  // 重叠项只出现在对应那一条，且带裁剪/拆分/顺延三组参数
  assert.match(items[1], /data-action="trim-end" data-segment-id="s3" data-end-year="2023"/);
  assert.match(items[1], /data-action="split-segment" data-segment-id="s4" data-split-year="2027"/);
  assert.match(items[1], /data-action="shift-start" data-second-segment="4" data-next-start="2027"/);
  assert.equal(items[1].includes("insert-gap-draft"), false, "重叠项不应挂缺口按钮");

  // 转义：文本中的尖括号不得成为活标签，但仍要保留"第 N 段"跳转按钮
  const malicious = buildAlertBoxesHtml({
    timelineNotices: ['第 2 段 <img src=x onerror="alert(1)"> 存在重叠 & 需处理'],
    otherWarnings: ['<script>alert("x")</script> 与 A & B']
  });
  assert.equal(malicious.timelineHtml.includes("<img"), false, "提醒文案中的标签必须被转义");
  assert.ok(malicious.timelineHtml.includes("&lt;img src=x onerror=&quot;alert(1)&quot;&gt;"));
  assert.ok(malicious.timelineHtml.includes("&amp;"), "& 需转义为实体");
  assert.ok(malicious.timelineHtml.includes('data-segment-index="2"'), "转义后仍应生成分段跳转按钮");
  assert.equal(malicious.warningsHtml.includes("<script>"), false, "常规告警文本同样必须转义");
  assert.ok(malicious.warningsHtml.includes("&lt;script&gt;"));
});


test("告警渲染 - 两条重叠加两条缺口共四条提醒时应各自携带独立动作且互不串扰", () => {
  const segments = [
    { id: "s1", startYear: 2018, endYear: 2022 },
    { id: "s2", startYear: 2021, endYear: 2025 },
    { id: "s3", startYear: 2027, endYear: 2028 },
    { id: "s4", startYear: 2027, endYear: 2030 },
    { id: "s5", startYear: 2032, endYear: 2034 }
  ];

  const { timelineHtml } = buildAlertBoxesHtml({
    timelineNotices: [
      "第 1 段与第 2 段在 2021-2022 年存在重叠，请调整起始或结束年份。",
      "第 3 段与第 4 段在 2027-2028 年存在重叠，请调整起始或结束年份。",
      "第 2 段与第 3 段之间存在未覆盖区间（2026-2026 年），可插入草稿分段补齐。",
      "第 4 段与第 5 段之间存在未覆盖区间（2031-2031 年），可插入草稿分段补齐。"
    ],
    overlaps: [
      { firstSegment: 1, secondSegment: 2, overlapStart: 2021, overlapEnd: 2022 },
      { firstSegment: 3, secondSegment: 4, overlapStart: 2027, overlapEnd: 2028 }
    ],
    gaps: [
      { firstSegment: 2, secondSegment: 3, gapStart: 2026, gapEnd: 2026 },
      { firstSegment: 4, secondSegment: 5, gapStart: 2031, gapEnd: 2031 }
    ],
    segmentCount: segments.length,
    segments
  });

  const items = timelineHtml.split("<li>").slice(1).map((chunk) => chunk.split("</li>")[0]);
  assert.equal(items.length, 4, "两条重叠 + 两条缺口应各占一个 li，顺序与入参一致");

  // 第一组重叠：裁剪第 1 段至 2020、拆分第 2 段于 2023、顺延第 2 段至 2023
  assert.match(items[0], /data-action="trim-end" data-segment-id="s1" data-end-year="2020"/);
  assert.match(items[0], /data-action="split-segment" data-segment-id="s2" data-split-year="2023"/);
  assert.match(items[0], /data-action="shift-start" data-second-segment="2" data-next-start="2023"/);

  // 第二组重叠：参数独立，不得复用第一组的段号或年份
  // 该组前序段本身从 2027 年开始，裁到 2026 会越过自身起点，无法裁剪 → 不应出现 trim 按钮
  assert.equal(items[1].includes('data-action="trim-end"'), false, "前序段起点晚于重叠起点时不应给出裁剪按钮");
  assert.match(items[1], /data-action="split-segment" data-segment-id="s4" data-split-year="2029"/);
  assert.match(items[1], /data-action="shift-start" data-second-segment="4" data-next-start="2029"/);
  assert.equal(items[1].includes("data-segment-id=\"s2\""), false, "第二条重叠不应引用第一组的段 id");

  // 两个缺口：单年缺口与多年缺口各自的区间，不串用
  assert.match(items[2], /data-action="insert-gap-draft" data-gap-start="2026" data-gap-end="2026" data-first-segment="2" data-second-segment="3"/);
  assert.match(items[3], /data-action="insert-gap-draft" data-gap-start="2031" data-gap-end="2031" data-first-segment="4" data-second-segment="5"/);
  assert.equal(items[2].includes("2031"), false, "第一个缺口不应出现第二个缺口的年份");
  assert.equal(items[3].includes("2026"), false, "第二个缺口不应出现第一个缺口的年份");

  // 类型互斥：重叠项不带缺口按钮，缺口项不带裁剪/拆分按钮
  assert.equal(items[0].includes("insert-gap-draft"), false);
  assert.equal(items[1].includes("insert-gap-draft"), false);
  assert.equal(items[2].includes("trim-end"), false);
  assert.equal(items[3].includes("split-segment"), false);

  // 单年缺口的按钮文案用"2026 年"而不是"2026-2026 年"
  assert.ok(items[2].includes("插入 2026 年 草稿分段"));
});

test("转义安全 - 覆盖说明、提醒文案与分段 id 中的引号尖括号需转义且不破坏属性结构", () => {
  const xssSnippet = `<script>alert("xss")</script> & 'single'`;

  // 1) 覆盖说明走 buildComparisonDiff 的 scenarioNote，最终进 summary → 渲染时转义
  const resA = {
    displayCurrency: "CNY",
    totalDisplayMonthly: 6000,
    presentValueMonthly: 4200,
    totalYears: 18,
    items: [{ profileKey: "CN_SH_2026", appliedOverrides: [{ fields: ["params"], scenarioNote: xssSnippet }] }]
  };
  const resB = { displayCurrency: "CNY", totalDisplayMonthly: 5000, presentValueMonthly: 3500, totalYears: 18, items: [] };
  const diff = buildComparisonDiff(resA, resB);
  const diffHtml = buildComparisonDiffHtml(diff);

  assert.equal(diffHtml.includes("<script>alert"), false, "覆盖说明中的 script 不得成为活标签");
  assert.ok(diffHtml.includes("&lt;script&gt;"));
  assert.ok(diffHtml.includes("&quot;xss&quot;"), "双引号需转义，避免提前闭合属性");
  assert.ok(diffHtml.includes("&#39;single&#39;"), "单引号需转义，防止单引号属性场景破口");
  assert.ok(diffHtml.includes("&amp;"), "& 需转义为实体");
  // 结构完整：摘要仍在一个 p 内，覆盖列表仍是自闭合的 ul
  assert.match(diffHtml, /^<div class="comparison-diff-box" data-testid="comparison-diff-box"><p class="comparison-diff-summary">[\s\S]*<\/p><ul class="comparison-override-list">/);
  assert.ok(diffHtml.endsWith("</ul></div>"));

  // 2) 时间轴提醒 + 常规告警中的同一片段
  const alerts = buildAlertBoxesHtml({
    timelineNotices: [`第 1 段与第 2 段存在重叠 ${xssSnippet}`],
    otherWarnings: [xssSnippet]
  });
  for (const html of [alerts.timelineHtml, alerts.warningsHtml]) {
    assert.equal(html.includes("<script>"), false);
    assert.equal(html.includes("onerror="), false);
    assert.ok(html.includes("&lt;script&gt;"));
    assert.ok(html.includes("&amp;"));
    assert.ok(html.includes("&#39;single&#39;"));
  }
  // 转义后仍生成定位按钮，说明 linkify 在转义之后执行、未被破坏
  assert.ok(alerts.timelineHtml.includes('data-segment-index="1"'));

  // 3) id 中的引号与尖括号不得把属性撑破
  const ids = buildAlertBoxesHtml({
    timelineNotices: ["第 1 段与第 2 段在 2021-2022 年存在重叠，请调整起始或结束年份。"],
    overlaps: [{ firstSegment: 1, secondSegment: 2, overlapStart: 2021, overlapEnd: 2022 }],
    segmentCount: 2,
    segments: [
      { id: 'a"1<b', startYear: 2018, endYear: 2022 },
      { id: "b'2>c", startYear: 2021, endYear: 2025 }
    ]
  });
  assert.ok(ids.timelineHtml.includes('data-segment-id="a&quot;1&lt;b"'), "id 中的双引号与尖括号需转义");
  assert.ok(ids.timelineHtml.includes('data-segment-id="b&#39;2&gt;c"'), "id 中的单引号需转义");
  // 每个属性段仍然被成对的双引号包住，没有游离的引号
  const attrChunks = ids.timelineHtml.match(/data-segment-id="[^"]*"/g) || [];
  assert.equal(attrChunks.length, 2);
  assert.equal(/data-segment-id="[^"]*"[^ >]/.test(ids.timelineHtml), false, "转义后不得在属性末尾留下游离字符");
});


test("协定卡片渲染 - 卡片上的国别年限与累计年限必须来自 totalization 聚合结果本身", () => {
  const totalization = {
    yearsByCountry: { DE: 6, US: 4 },
    evaluations: [
      { country: "DE", ownYears: 6, partnerYears: 4, combinedYears: 10, standaloneMinYears: 5, combinedMinYears: 10, standaloneQualified: true, agreementEligible: true, canTotalize: false, qualified: true },
      { country: "US", ownYears: 4, partnerYears: 6, combinedYears: 10, standaloneMinYears: 10, combinedMinYears: 10, standaloneQualified: false, agreementEligible: true, canTotalize: true, qualified: true }
    ],
    matches: [
      {
        agreementId: "US-DE",
        name: "美德社会保障总计协定（US-DE Totalization）",
        mode: "totalization",
        countries: { US: 4, DE: 6 },
        combinedYears: 10,
        requiredMinYears: { US: 1.5, DE: 1.5, combined: 10 },
        eligibleByTotalization: true,
        summary: "【US-DE】US 4 年、DE 6 年"
      }
    ],
    notices: [],
    summary: ""
  };

  const html = buildTotalizationHtml(totalization);

  // 卡片里的国别年限逐项等于聚合结果（不是渲染层另算一遍）
  for (const [country, years] of Object.entries(totalization.yearsByCountry)) {
    assert.ok(html.includes(`${country}: ${years} 年`), `卡片应显示 ${country}: ${years} 年`);
  }
  // 累计年限与达标结论同样取自 matches
  assert.ok(html.includes("累计年限：10 年"));
  assert.ok(html.includes("协定资格达标"));
  for (const ev of totalization.evaluations) {
    assert.equal(ev.ownYears, totalization.yearsByCountry[ev.country]);
    assert.equal(ev.combinedYears, totalization.matches[0].combinedYears);
  }
});
