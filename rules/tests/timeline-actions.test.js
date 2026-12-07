import test from "node:test";
import assert from "node:assert/strict";

import {
  shiftSegmentStartYear,
  removeSegmentAtIndex,
  insertGapDraftSegment,
  trimOverlappingSegmentEnd,
  splitOverlappingSegment,
  createDraftSegmentId
} from "../engine/timeline-actions.js";
import { calculatePensionPlan } from "../engine/calculator.js";
import { detectTimelineIssues } from "../engine/policy-resolver.js";
import { partitionCalculationAlerts, buildAlertBoxesHtml } from "../engine/alert-presenter.js";

import { policyConfig, fxConfig, assertUnchanged } from "./helpers/fixtures.js";


test("顺延分段起点：正常顺延应更新 startYear 并保持原数组不被修改", () => {
  const original = [
    { id: "s1", startYear: 2020, endYear: 2024, monthlySalary: 15000 },
    { id: "s2", startYear: 2024, endYear: 2028, monthlySalary: 18000 }
  ];

  const updated = shiftSegmentStartYear(original, 2, 2025);

  assert.equal(updated[1].startYear, 2025);
  assert.equal(updated[1].endYear, 2028);
  assert.equal(original[1].startYear, 2024, "原数组不应被就地修改");
  assert.notStrictEqual(updated[0], original[0]);
});

test("顺延分段起点：顺延后 startYear 超过原 endYear 时应同步提升 endYear", () => {
  const original = [
    { id: "s1", startYear: 2020, endYear: 2026, monthlySalary: 15000 },
    { id: "s2", startYear: 2025, endYear: 2025, monthlySalary: 18000 }
  ];

  const updated = shiftSegmentStartYear(original, 2, 2027);

  assert.equal(updated[1].startYear, 2027);
  assert.equal(updated[1].endYear, 2027);
});

test("顺延分段起点：越界索引或非法目标年份时应安全返回拷贝", () => {
  const original = [{ id: "s1", startYear: 2020, endYear: 2025, monthlySalary: 15000 }];

  const badIndex = shiftSegmentStartYear(original, 5, 2026);
  assert.deepEqual(badIndex, original);
  assert.notStrictEqual(badIndex, original);

  const badYear = shiftSegmentStartYear(original, 1, Number.NaN);
  assert.deepEqual(badYear, original);
});

test("删除重叠分段：应移除指定序号分段并保留其余分段顺序", () => {
  const original = [
    { id: "s1", startYear: 2020, endYear: 2024, monthlySalary: 15000 },
    { id: "s2", startYear: 2024, endYear: 2026, monthlySalary: 18000 },
    { id: "s3", startYear: 2027, endYear: 2030, monthlySalary: 20000 }
  ];

  const updated = removeSegmentAtIndex(original, 2);

  assert.equal(updated.length, 2);
  assert.deepEqual(
    updated.map((s) => s.id),
    ["s1", "s3"]
  );
  assert.equal(original.length, 3, "原数组不应被就地修改");
});

test("删除重叠分段：仅剩 1 段经历时不应删除导致列表为空", () => {
  const single = [{ id: "s1", startYear: 2020, endYear: 2025, monthlySalary: 15000 }];

  const result = removeSegmentAtIndex(single, 1);

  assert.equal(result.length, 1);
  assert.equal(result[0].id, "s1");
  assert.notStrictEqual(result, single);
});

test("插入缺口草稿分段：应按缺口起止年份生成草稿并按时间顺序插入", () => {
  const original = [
    {
      id: "s1",
      profileKey: "CN_SH_2026",
      startYear: 2020,
      endYear: 2024,
      monthlySalary: 16000,
      wageGrowthRate: 3
    },
    {
      id: "s2",
      profileKey: "SG_CPF_2026_FRS",
      startYear: 2027,
      endYear: 2030,
      monthlySalary: 7500,
      wageGrowthRate: 2
    }
  ];

  const { segments, insertedIndex } = insertGapDraftSegment(
    original,
    { firstSegment: 1, secondSegment: 2, gapStart: 2025, gapEnd: 2026, gapYears: 2 },
    { fallbackProfileKey: "CN_BJ_2026" }
  );

  assert.equal(insertedIndex, 2);
  assert.equal(segments.length, 3);
  assert.equal(segments[1].profileKey, "CN_SH_2026");
  assert.equal(segments[1].startYear, 2025);
  assert.equal(segments[1].endYear, 2026);
  assert.equal(segments[1].monthlySalary, 16000);
  assert.equal(segments[1].wageGrowthRate, 3);
  assert.ok(segments[1].id && segments[1].id !== "s1" && segments[1].id !== "s2");
  assert.equal(original.length, 2, "原数组不应被就地修改");
});

test("插入缺口草稿分段：缺口区间无效时应安全返回拷贝且 insertedIndex 为 -1", () => {
  const original = [{ id: "s1", profileKey: "CN_SH_2026", startYear: 2020, endYear: 2025, monthlySalary: 15000 }];

  const result = insertGapDraftSegment(original, { gapStart: 2028, gapEnd: 2026 });

  assert.equal(result.insertedIndex, -1);
  assert.deepEqual(result.segments, original);
  assert.notStrictEqual(result.segments, original);
});

test("插入缺口草稿分段：缺口位于末段之后时应追加到末尾并使用 fallbackProfileKey", () => {
  const original = [
    { id: "s1", profileKey: "CN_SH_2026", startYear: 2020, endYear: 2024, monthlySalary: 16000, wageGrowthRate: 3 }
  ];

  const { segments, insertedIndex } = insertGapDraftSegment(
    original,
    { firstSegment: 1, secondSegment: 0, gapStart: 2027, gapEnd: 2028 },
    { fallbackProfileKey: "CN_BJ_2026" }
  );

  assert.equal(insertedIndex, 2);
  assert.equal(segments.length, 2);
  assert.equal(segments[1].profileKey, "CN_SH_2026");
  assert.equal(segments[1].startYear, 2027);
  assert.equal(original.length, 1);
});

test("插入缺口草稿分段：缺省入参不应抛错", () => {
  const empty = insertGapDraftSegment();
  assert.equal(empty.insertedIndex, -1);
  assert.deepEqual(empty.segments, []);

  const onlyOneYear = insertGapDraftSegment(
    [{ profileKey: "", startYear: 2020, endYear: 2024 }],
    { gapStart: 2025, gapEnd: 2025 },
    { fallbackProfileKey: "CN_BJ_2026" }
  );
  assert.equal(onlyOneYear.insertedIndex, 2);
  assert.equal(onlyOneYear.segments.length, 2);
  assert.equal(onlyOneYear.segments[1].profileKey, "CN_BJ_2026");
  assert.equal(onlyOneYear.segments[1].monthlySalary, 15000);
  assert.equal(onlyOneYear.segments[1].wageGrowthRate, 0);
});

test("时间轴组合异常：同时存在重叠与缺口时应同时检出并渲染两类告警及缺口插入按钮", () => {
  // 第 1/2 段在 2023-2024 重叠；第 2/3 段之间留下 2027-2029 缺口
  const segments = [
    { id: "seg-1", profileKey: "CN_SH_2026", startYear: 2020, endYear: 2024, monthlySalary: 18000, wageGrowthRate: 0 },
    { id: "seg-2", profileKey: "SG_CPF_2026_FRS", startYear: 2023, endYear: 2026, monthlySalary: 7000, wageGrowthRate: 0 },
    { id: "seg-3", profileKey: "DE_DRV_2026", startYear: 2030, endYear: 2032, monthlySalary: 4500, wageGrowthRate: 0 }
  ];

  const result = calculatePensionPlan({
    segments,
    policyConfig,
    currentAge: 35,
    retireAge: 65,
    inflationRatePercent: 0,
    displayCurrency: "CNY",
    ratesToCNY: fxConfig.ratesToCNY
  });

  const { overlaps, gaps, notices } = result.timelineIssues;
  assert.equal(overlaps.length, 1, "应检出 1 处重叠");
  assert.deepEqual(
    { first: overlaps[0].firstSegment, second: overlaps[0].secondSegment, start: overlaps[0].overlapStart, end: overlaps[0].overlapEnd },
    { first: 1, second: 2, start: 2023, end: 2024 }
  );
  assert.equal(gaps.length, 1, "应检出 1 处缺口");
  assert.deepEqual(
    { first: gaps[0].firstSegment, second: gaps[0].secondSegment, start: gaps[0].gapStart, end: gaps[0].gapEnd, years: gaps[0].gapYears },
    { first: 2, second: 3, start: 2027, end: 2029, years: 3 }
  );
  assert.equal(notices.length, 2, "重叠与缺口各产生一条提醒");

  const { timelineNotices, otherWarnings } = partitionCalculationAlerts(result);
  assert.equal(timelineNotices.length, 2);
  assert.ok(timelineNotices.some((n) => n.includes("重叠")));
  assert.ok(timelineNotices.some((n) => n.includes("缺口")));
  assert.ok(
    otherWarnings.every((w) => !w.includes("重叠") && !w.includes("缺口")),
    "政策区间类告警不应混入时间轴提醒"
  );

  const { timelineHtml, warningsHtml } = buildAlertBoxesHtml({
    timelineNotices,
    otherWarnings,
    overlaps,
    gaps,
    segmentCount: segments.length
  });

  assert.ok(timelineHtml.includes("2023-2024"), "应体现重叠区间");
  assert.ok(timelineHtml.includes("2027-2029"), "应体现缺口区间");
  assert.ok(timelineHtml.includes('data-action="shift-start"'), "重叠应带顺延按钮");
  assert.ok(timelineHtml.includes('data-next-start="2025"'), "顺延目标应为重叠结束年 +1");
  assert.ok(timelineHtml.includes('data-action="insert-gap-draft"'), "缺口应带插入草稿按钮");
  assert.ok(timelineHtml.includes('data-gap-start="2027"') && timelineHtml.includes('data-gap-end="2029"'));
  assert.ok(timelineHtml.includes("插入 2027-2029 年 参保草稿分段"), "缺口按钮文案应包含缺口区间");
  assert.ok(warningsHtml.length > 0, "政策有效期告警应单独成框");
});

test("时间轴组合修复：在重叠+缺口序列中插入缺口草稿应保留重叠段且不改动入参", () => {
  const originalSegments = [
    { id: "seg-a", profileKey: "CN_SH_2026", startYear: 2020, endYear: 2024, monthlySalary: 18000, wageGrowthRate: 0 },
    { id: "seg-b", profileKey: "SG_CPF_2026_FRS", startYear: 2023, endYear: 2025, monthlySalary: 7500, wageGrowthRate: 0 },
    { id: "seg-c", profileKey: "DE_DRV_2026", startYear: 2029, endYear: 2032, monthlySalary: 4800, wageGrowthRate: 0 }
  ];

  const before = detectTimelineIssues(originalSegments);
  assert.equal(before.overlaps.length, 1);
  assert.equal(before.gaps.length, 1);
  const gap = before.gaps[0];

  const snapshot = JSON.stringify(originalSegments);
  const { segments: updated, insertedIndex } = insertGapDraftSegment(originalSegments, gap);

  assertUnchanged(originalSegments, snapshot, "原始数组不应被就地修改");
  assert.equal(updated.length, originalSegments.length + 1);
  assert.equal(insertedIndex, 3, "草稿应插在缺口后一段之前");

  const draft = updated[insertedIndex - 1];
  assert.equal(draft.startYear, 2026);
  assert.equal(draft.endYear, 2028);
  assert.equal(draft.profileKey, "SG_CPF_2026_FRS", "草稿应复用缺口前一段的 profileKey");
  assert.equal(draft.monthlySalary, 7500);
  assert.ok(!["seg-a", "seg-b", "seg-c"].includes(draft.id), "草稿必须使用新 id");

  assert.deepEqual(
    updated.filter((seg) => seg.id !== draft.id),
    originalSegments,
    "原有分段（含重叠的 seg-a / seg-b）应原样保留"
  );
  assert.notStrictEqual(updated[0], originalSegments[0], "返回的是浅拷贝元素");

  const after = detectTimelineIssues(updated);
  assert.equal(after.gaps.length, 0, "缺口应被草稿补齐");
  assert.equal(after.overlaps.length, 1, "重叠不应被插入操作误消或误改");
  assert.deepEqual(
    { first: after.overlaps[0].firstSegment, second: after.overlaps[0].secondSegment, start: after.overlaps[0].overlapStart, end: after.overlaps[0].overlapEnd },
    { first: 1, second: 2, start: 2023, end: 2024 }
  );
});

test("时间轴重叠裁剪：显式区间应裁剪目标分段边界且不修改原数组", () => {
  const source = [
    { id: "seg-1", profileKey: "CN_SH_2026", startYear: 2020, endYear: 2025, monthlySalary: 18000, wageGrowthRate: 0 },
    { id: "seg-2", profileKey: "SG_CPF_2026_FRS", startYear: 2024, endYear: 2028, monthlySalary: 7500, wageGrowthRate: 0 }
  ];

  const snapshot = JSON.stringify(source);
  const trimmed = trimOverlappingSegmentEnd(source, "seg-1", { startYear: 2020, endYear: 2023 });

  assertUnchanged(source, snapshot, "原数组不应被就地修改");
  assert.equal(trimmed.length, 2);
  assert.equal(trimmed[0].endYear, 2023);
  assert.equal(trimmed[0].startYear, 2020);
  assert.equal(trimmed[1].startYear, 2024, "未命中的分段应保持原样");
  assert.ok(trimmed[0].endYear < trimmed[1].startYear);
  assert.notStrictEqual(trimmed[0], source[0]);
});

test("时间轴重叠裁剪：非法区间、未知 id 或缺参时应安全返回拷贝", () => {
  const source = [
    { id: "seg-1", profileKey: "CN_SH_2026", startYear: 2020, endYear: 2025, monthlySalary: 18000 }
  ];

  const inverted = trimOverlappingSegmentEnd(source, "seg-1", { startYear: 2026, endYear: 2022 });
  assert.deepEqual(inverted, source);
  assert.notStrictEqual(inverted, source);

  const unknown = trimOverlappingSegmentEnd(source, "seg-x", { startYear: 2020, endYear: 2023 });
  assert.deepEqual(unknown, source, "未匹配到 id 不应改动任何分段");

  const missing = trimOverlappingSegmentEnd(source, "seg-1", {});
  assert.deepEqual(missing, source);

  const notInteger = trimOverlappingSegmentEnd(source, "seg-1", { startYear: 2020.5, endYear: 2023 });
  assert.deepEqual(notInteger, source);

  const empty = trimOverlappingSegmentEnd();
  assert.deepEqual(empty, []);
});

test("时间轴重叠裁剪：按重叠描述裁剪前序段尾部应消解重叠", () => {
  const source = [
    { id: "seg-1", profileKey: "CN_SH_2026", startYear: 2020, endYear: 2025, monthlySalary: 18000, wageGrowthRate: 0 },
    { id: "seg-2", profileKey: "SG_CPF_2026_FRS", startYear: 2024, endYear: 2028, monthlySalary: 7500, wageGrowthRate: 0 }
  ];
  const before = detectTimelineIssues(source);
  assert.equal(before.overlaps.length, 1);

  const trimmed = trimOverlappingSegmentEnd(source, before.overlaps[0], { side: "tail" });

  assert.equal(trimmed[0].startYear, 2020);
  assert.equal(trimmed[0].endYear, 2023, "前序段终点应收到 overlapStart - 1");
  assert.equal(trimmed[1].startYear, 2024, "后序段不应被改动");
  assert.equal(detectTimelineIssues(trimmed).overlaps.length, 0, "裁剪后不应再有重叠");
  assert.equal(detectTimelineIssues(trimmed).gaps.length, 0, "裁剪应贴边，不制造缺口");
});

test("时间轴重叠裁剪：按重叠描述裁剪后续段头部应消解重叠，退化情形返回拷贝", () => {
  const source = [
    { id: "seg-1", profileKey: "CN_SH_2026", startYear: 2020, endYear: 2025, monthlySalary: 18000, wageGrowthRate: 0 },
    { id: "seg-2", profileKey: "SG_CPF_2026_FRS", startYear: 2024, endYear: 2028, monthlySalary: 7500, wageGrowthRate: 0 }
  ];
  const overlap = detectTimelineIssues(source).overlaps[0];

  const trimmed = trimOverlappingSegmentEnd(source, overlap, { side: "head" });

  assert.equal(trimmed[1].startYear, 2026, "后序段起点应推到 overlapEnd + 1");
  assert.equal(trimmed[1].endYear, 2028);
  assert.equal(trimmed[0].endYear, 2025, "前序段不应被改动");
  assert.equal(detectTimelineIssues(trimmed).overlaps.length, 0);

  // 完全包含：后一段整体落在前一段内，裁头会得到 startYear > endYear，必须放弃
  const contained = [
    { id: "big", profileKey: "CN_SH_2026", startYear: 2020, endYear: 2030, monthlySalary: 18000, wageGrowthRate: 0 },
    { id: "small", profileKey: "SG_CPF_2026_FRS", startYear: 2022, endYear: 2024, monthlySalary: 7500, wageGrowthRate: 0 }
  ];
  const containedOverlap = detectTimelineIssues(contained).overlaps[0];
  const rejected = trimOverlappingSegmentEnd(contained, containedOverlap, { side: "head" });
  assert.deepEqual(rejected, contained, "无法消解的重叠应原样返回拷贝，不产生倒置区间");

  const badOverlap = trimOverlappingSegmentEnd(source, { firstSegment: 9, secondSegment: 9 });
  assert.deepEqual(badOverlap, source);
});

test("时间轴分段拆分：应按切分年份拆为两段连续经历并继承参数", () => {
  const source = [
    { id: "seg-jp", profileKey: "JP_TOKYO_KOSEI_2026", startYear: 2022, endYear: 2028, monthlySalary: 500000, wageGrowthRate: 2 }
  ];

  const snapshot = JSON.stringify(source);
  const split = splitOverlappingSegment(source, "seg-jp", 2026);

  assertUnchanged(source, snapshot, "原数组不应被就地修改");
  assert.equal(split.length, 2);
  assert.equal(split[0].id, "seg-jp");
  assert.equal(split[0].startYear, 2022);
  assert.equal(split[0].endYear, 2025);
  assert.equal(split[1].id, "seg-jp-part2");
  assert.equal(split[1].startYear, 2026);
  assert.equal(split[1].endYear, 2028);
  assert.equal(split[1].profileKey, "JP_TOKYO_KOSEI_2026");
  assert.equal(split[1].monthlySalary, 500000);
  assert.equal(split[1].wageGrowthRate, 2);
  assert.equal(split[0].startYear <= split[0].endYear, true);
  assert.equal(split[1].startYear, split[0].endYear + 1, "两段应首尾相接");
});

test("时间轴分段拆分：越界取值或未知 id 时返回拷贝，且不产生空段", () => {
  const source = [
    { id: "seg-jp", profileKey: "JP_TOKYO_KOSEI_2026", startYear: 2022, endYear: 2028, monthlySalary: 500000, wageGrowthRate: 0 }
  ];

  for (const year of [2019, 2022, 2029, 2025.5, "abc", undefined]) {
    const result = splitOverlappingSegment(source, "seg-jp", year);
    assert.equal(result.length, 1, `splitYear=${String(year)} 不应拆分`);
    assert.deepEqual(result, source);
    assert.notStrictEqual(result, source);
  }

  assert.deepEqual(splitOverlappingSegment(source, "seg-x", 2026), source);
  assert.deepEqual(splitOverlappingSegment(), []);
});

test("时间轴分段拆分：重复拆分同一分段时第二段 id 不应重复", () => {
  const source = [
    { id: "seg-jp", profileKey: "JP_TOKYO_KOSEI_2026", startYear: 2022, endYear: 2028, monthlySalary: 500000, wageGrowthRate: 2 }
  ];

  const once = splitOverlappingSegment(source, "seg-jp", 2024);
  const twice = splitOverlappingSegment(once, once[1].id, 2026);

  assert.equal(twice.length, 3);
  const ids = twice.map((seg) => seg.id);
  assert.equal(new Set(ids).size, ids.length, "id 必须唯一");
  assert.deepEqual(
    twice.map((seg) => [seg.startYear, seg.endYear]),
    [
      [2022, 2023],
      [2024, 2025],
      [2026, 2028]
    ]
  );
});

test("时间轴分段拆分：新 id 与既存 id 冲突时应继续换名保证唯一", () => {
  const source = [
    { id: "seg-a", profileKey: "CN_SH_2026", startYear: 2020, endYear: 2030, monthlySalary: 18000, wageGrowthRate: 0 },
    { id: "seg-a-part2", profileKey: "CN_SH_2026", startYear: 2031, endYear: 2032, monthlySalary: 18000, wageGrowthRate: 0 },
    { id: "seg-a-split-2025", profileKey: "CN_SH_2026", startYear: 2033, endYear: 2034, monthlySalary: 18000, wageGrowthRate: 0 },
    { id: "seg-a-part3", profileKey: "CN_SH_2026", startYear: 2035, endYear: 2036, monthlySalary: 18000, wageGrowthRate: 0 }
  ];

  const split = splitOverlappingSegment(source, "seg-a", 2025);

  assert.equal(split.length, source.length + 1);
  assert.deepEqual(
    split.slice(0, 2).map((seg) => [seg.id, seg.startYear, seg.endYear]),
    [
      ["seg-a", 2020, 2024],
      ["seg-a-part4", 2025, 2030]
    ],
    "part2 / split-2025 / part3 全被占用时应递增到 part4"
  );
  const ids = split.map((seg) => seg.id);
  assert.equal(new Set(ids).size, ids.length, "id 必须唯一");
});

test("插入缺口草稿分段：id 生成器缺省可注入，回退分支应在无 crypto 时产出 draft-时间戳-随机串", () => {
  // 直接注入 uuid=null 走回退分支，不再临时改写 globalThis.crypto（避免污染并行运行的其它用例）
  const fallbackId = createDraftSegmentId({ uuid: null });
  assert.match(String(fallbackId), /^draft-\d+-[0-9a-f]{1,8}$/, "应回退为 draft-时间戳-随机串");
  assert.equal(createDraftSegmentId({ uuid: () => "uuid-injected" }), "uuid-injected", "注入函数时应直接采用其返回值");
  assert.equal(typeof globalThis.crypto?.randomUUID, "function", "正常环境不应被改动");

  const { segments } = insertGapDraftSegment(
    [{ id: "s1", profileKey: "CN_SH_2026", startYear: 2020, endYear: 2024, monthlySalary: 16000 }],
    { firstSegment: 1, gapStart: 2025, gapEnd: 2026 },
    { createId: () => "draft-fixed-id" }
  );
  assert.equal(segments[1].id, "draft-fixed-id", "注入的 id 生成器应被直接采用");
});

test("插入缺口草稿分段：缺省未注入 id 生成器时仍用 crypto.randomUUID，且每次生成唯一", () => {
  const { segments } = insertGapDraftSegment(
    [{ id: "s1", profileKey: "CN_SH_2026", startYear: 2020, endYear: 2024, monthlySalary: 16000 }],
    { firstSegment: 1, gapStart: 2025, gapEnd: 2026 }
  );
  assert.match(String(segments[1].id), /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i, "缺省应使用 crypto.randomUUID 的 uuid 结构");
});

test("时间轴组合修复 - 先拆分后裁剪同一批分段应最终消解重叠且不改入参", () => {
  const segments = [
    { id: "x1", profileKey: "CN_SH_2026", startYear: 2020, endYear: 2027, monthlySalary: 20000, wageGrowthRate: 0 },
    { id: "x2", profileKey: "CN_SH_2026", startYear: 2024, endYear: 2029, monthlySalary: 20000, wageGrowthRate: 0 }
  ];
  const snapshot = JSON.stringify(segments);

  // 第一步：在 2026 年拆开 x2（2024-2025 与 2026-2029），重叠只留在 x1 与 x2 之间
  const split = splitOverlappingSegment(segments, "x2", 2026);
  assert.deepEqual(
    split.map((seg) => [seg.id, seg.startYear, seg.endYear]),
    [
      ["x1", 2020, 2027],
      ["x2", 2024, 2025],
      ["x2-part2", 2026, 2029]
    ]
  );

  // 第二步：在拆分结果上继续裁剪 x1 的终点到 2023，前后段变成 2020-2023 / 2024-2025 / 2026-2029
  const trimmed = trimOverlappingSegmentEnd(split, "x1", { startYear: 2020, endYear: 2023 });
  assert.deepEqual(
    trimmed.map((seg) => [seg.id, seg.startYear, seg.endYear]),
    [
      ["x1", 2020, 2023],
      ["x2", 2024, 2025],
      ["x2-part2", 2026, 2029]
    ]
  );

  // 连续切分后的相邻区间严格首尾相接，既无重叠也无缺口
  for (let i = 1; i < trimmed.length; i++) {
    assert.equal(trimmed[i].startYear, trimmed[i - 1].endYear + 1, `第 ${i} 段应紧接前一段`);
  }

  assertUnchanged(segments, snapshot, "原始分段不应被任何一步修改");
  assert.equal(split.length, 3);
  assert.equal(trimmed.length, 3);
});

test("时间轴容错 - 拆分后传入不存在的 segmentId 或空数组时应安全返回拷贝", () => {
  const segments = [
    { id: "y1", profileKey: "CN_SH_2026", startYear: 2020, endYear: 2023, monthlySalary: 20000, wageGrowthRate: 0 }
  ];
  const snapshot = JSON.stringify(segments);

  const unknown = trimOverlappingSegmentEnd(segments, "no-such-id", { startYear: 2000, endYear: 2001 });
  assert.deepEqual(unknown, segments, "未知 id 应原样返回");
  assert.notStrictEqual(unknown, segments, "但仍要是新数组，调用方改动不会污染入参");

  const splitUnknown = splitOverlappingSegment(segments, "no-such-id", 2021);
  assert.deepEqual(splitUnknown, segments);

  assert.deepEqual(trimOverlappingSegmentEnd([], "y1", { startYear: 2020, endYear: 2021 }), []);
  assert.deepEqual(splitOverlappingSegment([], "y1", 2021), []);
  assert.deepEqual(trimOverlappingSegmentEnd(null, "y1", {}), [], "非数组入参也应安全降级");
  assert.deepEqual(splitOverlappingSegment(undefined, "y1", 2021), []);

  assertUnchanged(segments, snapshot);
});

test("时间轴容错 - 重复 id、空元素与非法年份应各自降级，且不新增或丢失分段", () => {
  // 重复 id：只切首个命中项，派生 id 需避让已存在的同名 id
  const duplicated = [
    { id: "d", startYear: 2018, endYear: 2022 },
    { id: "d", startYear: 2022, endYear: 2026 }
  ];
  const duplicatedSnapshot = JSON.stringify(duplicated);
  const splitDup = splitOverlappingSegment(duplicated, "d", 2020);
  assert.deepEqual(
    splitDup.map((part) => [part.id, part.startYear, part.endYear]),
    [
      ["d", 2018, 2019],
      ["d-part2", 2020, 2022],
      ["d", 2022, 2026]
    ],
    "重复 id 时只切第一处，派生 id 用 -part2 避让"
  );
  assertUnchanged(duplicated, duplicatedSnapshot, "重复 id 场景同样不得修改入参");

  // 空元素混在数组里：不得抛错，也不得吞掉后续合法分段
  const withHole = [null, { id: "y1", startYear: 2020, endYear: 2023 }];
  const trimmedHole = trimOverlappingSegmentEnd(withHole, "y1", { startYear: 2020, endYear: 2020 });
  assert.equal(trimmedHole.length, 2, "空元素应原样占位，不新增也不减少条目");
  assert.deepEqual([trimmedHole[1].id, trimmedHole[1].startYear, trimmedHole[1].endYear], ["y1", 2020, 2020], "合法分段仍应被正常裁剪");
  const splitHole = splitOverlappingSegment(withHole, "y1", 2020);
  assert.equal(splitHole.length, 2);
  assert.deepEqual([splitHole[1].id, splitHole[1].startYear, splitHole[1].endYear], ["y1", 2020, 2023], "拆分年份等于起点年时属于非法切点，保持原段");

  // 非法切点 / 未知 side 都是静默 no-op：不抛错，但明确返回拷贝而非原引用
  const source = [{ id: "y1", startYear: 2020, endYear: 2023 }];
  const sourceSnapshot = JSON.stringify(source);
  for (const [label, result] of [
    ["NaN 切分年", splitOverlappingSegment(source, "y1", Number.NaN)],
    ["未知 side", trimOverlappingSegmentEnd(source, "y1", { side: "middle" })],
    ["越界索引顺延", shiftSegmentStartYear(source, 9, 2021)],
    ["越界索引删除", removeSegmentAtIndex(source, 9)]
  ]) {
    assert.equal(JSON.stringify(result), sourceSnapshot, `${label} 应原样返回`);
    assert.notStrictEqual(result, source, `${label} 仍应返回新数组`);
    assert.equal(JSON.stringify(result).includes("null"), false, `${label} 不得把年份变成 null/NaN`);
  }
  assertUnchanged(source, sourceSnapshot);
});


test("时间轴组合 - 同一分段连续三次拆分后再裁剪应保持顺序、id 链与连续性", () => {
  const original = [{ id: "x2", profileKey: "CN_SH_2026", startYear: 2020, endYear: 2030, monthlySalary: 20000, wageGrowthRate: 0 }];
  const snapshot = JSON.stringify(original);

  const first = splitOverlappingSegment(original, "x2", 2026);
  const second = splitOverlappingSegment(first, "x2-part2", 2028);
  const third = splitOverlappingSegment(second, "x2-part2-part2", 2029);

  assert.deepEqual(
    third.map((seg) => [seg.id, seg.startYear, seg.endYear]),
    [
      ["x2", 2020, 2025],
      ["x2-part2", 2026, 2027],
      ["x2-part2-part2", 2028, 2028],
      ["x2-part2-part2-part2", 2029, 2030]
    ],
    "每次拆分只切目标段，派生 id 在上一段 id 基础上继续追加 -part2"
  );

  // 每步结果都比上一步多一段，且各步都不改动更早的产物
  assert.equal(first.length, 2);
  assert.equal(second.length, 3);
  assert.equal(third.length, 4);
  assert.deepEqual(first.map((seg) => [seg.id, seg.startYear, seg.endYear]), [["x2", 2020, 2025], ["x2-part2", 2026, 2030]]);

  // 链条末端再裁剪首段终点：只影响目标段，其余段保持原位
  const trimmed = trimOverlappingSegmentEnd(third, "x2", { startYear: 2020, endYear: 2024 });
  assert.deepEqual(
    trimmed.map((seg) => [seg.id, seg.startYear, seg.endYear]),
    [
      ["x2", 2020, 2024],
      ["x2-part2", 2026, 2027],
      ["x2-part2-part2", 2028, 2028],
      ["x2-part2-part2-part2", 2029, 2030]
    ]
  );
  // 裁剪后首段与第二段之间出现 2025 年空档，其余相邻段仍首尾相接
  assert.equal(trimmed[1].startYear - trimmed[0].endYear, 2, "裁剪制造的空档是预期行为，不会被自动填补");
  for (let i = 2; i < trimmed.length; i += 1) {
    assert.equal(trimmed[i].startYear, trimmed[i - 1].endYear + 1, "未被裁剪的相邻段应保持首尾相接");
  }

  // 全程不可变
  assertUnchanged(original, snapshot, "原始分段不应被任何一步修改");
  assert.notStrictEqual(third[0], first[0], "每步都应产出新对象");
  // 幂等前提：对已不存在的旧 id 再拆一次应原样返回
  assert.deepEqual(splitOverlappingSegment(trimmed, "x2-part2-part2-part2", 2019), trimmed);
});
