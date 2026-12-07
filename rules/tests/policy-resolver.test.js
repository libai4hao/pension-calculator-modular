import test from "node:test";
import assert from "node:assert/strict";

import {
  collectPolicyEffectiveYears,
  detectTimelineIssues,
  splitSegmentByPolicyEffectiveYears,
  partitionSegmentsByPolicyBoundaries
} from "../engine/policy-resolver.js";

import { realPolicyConfig, assertUnchanged } from "./helpers/fixtures.js";

// 真实字段是 effectiveFromYear / effectiveToYear（闭区间），没有 effectiveYear / revisions / policyReforms
const mockPolicyConfig = {
  profiles: {
    CN_SH_2026: {
      country: "CN",
      region: "中国 · 上海",
      currency: "CNY",
      effectiveFromYear: 2026,
      effectiveToYear: 2026,
      strategyId: "TWO_PILLAR_CN",
      params: { minBase: 7546, maxBase: 37731 }
    },
    // 同一地区的时间序列：应参与边界收集
    CN_SH_2029: {
      country: "CN",
      region: "中国 · 上海",
      currency: "CNY",
      effectiveFromYear: 2029,
      effectiveToYear: 2029,
      strategyId: "TWO_PILLAR_CN",
      params: {}
    },
    // 同国家不同地区：不应参与上海分段的边界收集
    CN_BJ_2026: {
      country: "CN",
      region: "中国 · 北京",
      currency: "CNY",
      effectiveFromYear: 2026,
      effectiveToYear: 2031,
      strategyId: "TWO_PILLAR_CN",
      params: {}
    }
  }
};

const baseSegment = {
  id: "seg-cn-1",
  profileKey: "CN_SH_2026",
  startYear: 2022,
  endYear: 2028,
  monthlySalary: 25000,
  wageGrowthRate: 4
};

test("政策边界收集：取生效首年与结束年 +1，且不吸收同国不同地区的边界", () => {
  const years = collectPolicyEffectiveYears(mockPolicyConfig, baseSegment);
  // CN_SH_2026 → 2026、2027；CN_SH_2029 → 2029、2030；北京 2026-2031 → 2026、2032 不参与
  assert.deepEqual(years, [2026, 2027, 2029, 2030]);
  assert.ok(!years.includes(2032), "同国不同地区的结束边界不应被吸收");

  assert.deepEqual(collectPolicyEffectiveYears(mockPolicyConfig, { profileKey: "UNKNOWN" }), []);
  assert.deepEqual(collectPolicyEffectiveYears(null, baseSegment), []);
  assert.deepEqual(collectPolicyEffectiveYears(mockPolicyConfig, null), []);
});

test("跨年切分 - 单段跨越多个政策生效年份时应按升序拆分且首尾相接", () => {
  const source = { ...baseSegment };
  const snapshot = JSON.stringify(source);

  const parts = splitSegmentByPolicyEffectiveYears(source, mockPolicyConfig);

  assertUnchanged(source, snapshot, "原对象不应被就地修改");
  assert.deepEqual(
    parts.map((part) => [part.startYear, part.endYear]),
    [
      [2022, 2025],
      [2026, 2026],
      [2027, 2028]
    ],
    "2022-2028 在 2026、2027 处切开，2029/2030 已越过终点应忽略"
  );
  assert.equal(parts[0].id, "seg-cn-1", "首段沿用原 id");
  assert.equal(parts[1].id, "seg-cn-1-eff-2026");
  assert.equal(parts[2].id, "seg-cn-1-eff-2027");

  // 首段不带拆分标记，派生段带起始年标记，便于界面标注来源
  assert.equal(Object.prototype.hasOwnProperty.call(parts[0], "splitFromPolicyYear"), false);
  assert.equal(parts[1].splitFromPolicyYear, 2026);
  assert.equal(parts[2].splitFromPolicyYear, 2027);

  for (const part of parts) {
    assert.equal(part.profileKey, "CN_SH_2026");
    assert.equal(part.monthlySalary, 25000);
    assert.equal(part.wageGrowthRate, 4);
    assert.ok(part.startYear <= part.endYear, "不应产生倒置子段");
  }
  for (let i = 1; i < parts.length; i += 1) {
    assert.equal(parts[i].startYear, parts[i - 1].endYear + 1, "子段必须首尾相接、无空档");
  }
  assert.notStrictEqual(parts[0], source, "首段也必须是新对象");
});

test("跨年切分 - 边界恰等于起点或超出终点时不产生空段", () => {
  const segment = {
    id: "seg-boundary",
    profileKey: "CN_SH_2026",
    startYear: 2026,
    endYear: 2028,
    monthlySalary: 20000,
    wageGrowthRate: 0
  };

  // 2026 等于起点（不切），2027 在内部，2035 越界
  const parts = splitSegmentByPolicyEffectiveYears(segment, mockPolicyConfig, [2026, 2027, 2035]);

  assert.deepEqual(
    parts.map((part) => [part.startYear, part.endYear]),
    [
      [2026, 2026],
      [2027, 2028]
    ]
  );
  assert.equal(parts[0].id, "seg-boundary");
  assert.equal(parts[1].id, "seg-boundary-eff-2027");

  // 切分点恰好等于终点：末段退化为单年，不应产生 [x, x-1]
  const tail = splitSegmentByPolicyEffectiveYears(segment, mockPolicyConfig, [2028]);
  assert.deepEqual(
    tail.map((part) => [part.startYear, part.endYear]),
    [
      [2026, 2027],
      [2028, 2028]
    ]
  );
});

test("跨年切分 - 无匹配边界、单年经历或非法区间时安全返回原分段拷贝", () => {
  const noMatch = { id: "seg-no-split", profileKey: "UNKNOWN_PROFILE", startYear: 2021, endYear: 2024, monthlySalary: 15000, wageGrowthRate: 0 };
  const single = splitSegmentByPolicyEffectiveYears(noMatch, mockPolicyConfig);
  assert.equal(single.length, 1);
  assert.deepEqual(single[0], noMatch);
  assert.notStrictEqual(single[0], noMatch);

  const oneYear = splitSegmentByPolicyEffectiveYears({ ...baseSegment, startYear: 2026, endYear: 2026 }, mockPolicyConfig);
  assert.equal(oneYear.length, 1);
  assert.deepEqual([oneYear[0].startYear, oneYear[0].endYear], [2026, 2026]);

  // 倒置区间：原样返回单段，不修正、不抛错（由 checkYearCoverage 负责告警）
  const inverted = { id: "seg-invalid", profileKey: "CN_SH_2026", startYear: 2028, endYear: 2024, monthlySalary: 15000, wageGrowthRate: 0 };
  const invertedParts = splitSegmentByPolicyEffectiveYears(inverted, mockPolicyConfig);
  assert.equal(invertedParts.length, 1);
  assert.deepEqual([invertedParts[0].startYear, invertedParts[0].endYear], [2028, 2024]);

  assert.deepEqual(splitSegmentByPolicyEffectiveYears(null, mockPolicyConfig), []);
  assert.deepEqual(splitSegmentByPolicyEffectiveYears(undefined, mockPolicyConfig), []);
});

test("跨年切分 - 无 profileKey 时以 profileKey 兜底拼 id，不与原 id 混淆", () => {
  const segment = { profileKey: "CN_SH_2026", startYear: 2022, endYear: 2028, monthlySalary: 10000, wageGrowthRate: 0 };

  const parts = splitSegmentByPolicyEffectiveYears(segment, mockPolicyConfig);

  assert.equal(parts[0].id, undefined, "无 id 时首段也不应凭空生成 id");
  assert.equal(parts[1].id, "CN_SH_2026-eff-2026");
  assert.equal(parts[2].id, "CN_SH_2026-eff-2027");
});

test("批量切分 - 保持原数组不可变、按序展开，且派生 id 冲突时退让", () => {
  const segments = [
    { id: "s1", profileKey: "CN_SH_2026", startYear: 2024, endYear: 2026, monthlySalary: 20000, wageGrowthRate: 0 },
    // 故意占用 s1 派生段会得到的 id
    { id: "s1-eff-2026", profileKey: "UNKNOWN_PROFILE", startYear: 2027, endYear: 2029, monthlySalary: 10000, wageGrowthRate: 0 }
  ];
  const snapshot = JSON.stringify(segments);

  const partitioned = partitionSegmentsByPolicyBoundaries(segments, mockPolicyConfig);

  assertUnchanged(segments, snapshot, "原数组与元素不应被就地修改");
  assert.equal(segments.length, 2);
  assert.deepEqual(
    partitioned.map((part) => [part.id, part.startYear, part.endYear]),
    [
      ["s1", 2024, 2025],
      ["s1-eff-2026-2", 2026, 2026],
      ["s1-eff-2026", 2027, 2029]
    ]
  );
  const ids = partitioned.map((part) => part.id);
  assert.equal(new Set(ids).size, ids.length, "id 必须唯一");
  assert.deepEqual(partitionSegmentsByPolicyBoundaries(null, mockPolicyConfig), []);
});

test("批量切分 - 真实 policies.json 下上海 2020-2030 段应切出政策窗口内外的三段", () => {
  const segments = [
    { id: "real-seg", profileKey: "CN_SH_2026", startYear: 2020, endYear: 2030, monthlySalary: 18000, wageGrowthRate: 4 }
  ];
  const snapshot = JSON.stringify(realPolicyConfig);

  const partitioned = partitionSegmentsByPolicyBoundaries(segments, realPolicyConfig);

  // CN_SH_2026 生效区间 2026-2026 → 边界 2026、2027
  assert.deepEqual(
    partitioned.map((part) => [part.startYear, part.endYear]),
    [
      [2020, 2025],
      [2026, 2026],
      [2027, 2030]
    ]
  );
  assertUnchanged(realPolicyConfig, snapshot, "不应修改真实规则配置");
  assert.equal(partitioned.reduce((sum, part) => sum + (part.endYear - part.startYear + 1), 0), 11, "切分不应丢失或重复年份");
});

function assertContiguousWithoutGapsOrOverlaps(segments, label = "切分结果") {
  for (let i = 0; i < segments.length; i += 1) {
    const curr = segments[i];
    assert.ok(
      Number.isInteger(curr.startYear) && Number.isInteger(curr.endYear) && curr.startYear <= curr.endYear,
      `${label} 第 ${i} 段年份区间应有效：${curr.startYear}-${curr.endYear}`
    );
    if (i > 0) {
      const prev = segments[i - 1];
      assert.ok(
        prev.endYear < curr.startYear,
        `${label} 第 ${i} 段起点 (${curr.startYear}) 不应早于第 ${i - 1} 段终点 (${prev.endYear})`
      );
      assert.equal(
        curr.startYear - prev.endYear,
        1,
        `${label} 第 ${i} 段起点 (${curr.startYear}) 应紧接第 ${i - 1} 段终点 (${prev.endYear})，不得留缺口`
      );
    }
  }
}

test("时间轴连续性 - 跨多个边界切分后子段严格首尾相接、无缺口无重叠", () => {
  const segment = { id: "seg-continuous", profileKey: "CN_SH_2026", startYear: 2021, endYear: 2030, monthlySalary: 24000, wageGrowthRate: 3 };

  const parts = splitSegmentByPolicyEffectiveYears(segment, mockPolicyConfig, [2024, 2026, 2028]);

  assert.equal(parts.length, 4);
  assert.deepEqual(
    parts.map((part) => [part.startYear, part.endYear]),
    [
      [2021, 2023],
      [2024, 2025],
      [2026, 2027],
      [2028, 2030]
    ]
  );
  assertContiguousWithoutGapsOrOverlaps(parts);
  // 切分不应改变总覆盖年份
  const covered = parts.reduce((sum, part) => sum + part.endYear - part.startYear + 1, 0);
  assert.equal(covered, 10);
});

test("时间轴连续性 - 批量切分：各原分段块内部连续，原有缺口不被填平", () => {
  const segments = [
    { id: "seg-early", profileKey: "CN_SH_2026", startYear: 2022, endYear: 2026, monthlySalary: 20000, wageGrowthRate: 2 },
    // 2027 为故意保留的缺口年
    { id: "seg-later", profileKey: "CN_SH_2026", startYear: 2028, endYear: 2031, monthlySalary: 28000, wageGrowthRate: 3 }
  ];
  const snapshot = JSON.stringify(segments);

  const partitioned = partitionSegmentsByPolicyBoundaries(segments, mockPolicyConfig);

  assertUnchanged(segments, snapshot, "原数组不应被就地修改");
  const earlyParts = partitioned.filter((part) => String(part.id).startsWith("seg-early"));
  const laterParts = partitioned.filter((part) => String(part.id).startsWith("seg-later"));

  assert.deepEqual(
    earlyParts.map((part) => [part.startYear, part.endYear]),
    [
      [2022, 2025],
      [2026, 2026]
    ]
  );
  assert.deepEqual(
    laterParts.map((part) => [part.startYear, part.endYear]),
    [
      [2028, 2028],
      [2029, 2029],
      [2030, 2031]
    ]
  );
  assertContiguousWithoutGapsOrOverlaps(earlyParts, "seg-early");
  assertContiguousWithoutGapsOrOverlaps(laterParts, "seg-later");

  // block 之间只应保留 2027 这一个缺口年，且不得出现重叠
  for (let i = 1; i < partitioned.length; i += 1) {
    assert.ok(
      partitioned[i - 1].endYear < partitioned[i].startYear,
      `第 ${i} 段与第 ${i - 1} 段不应重叠`
    );
  }
  assert.equal(earlyParts[earlyParts.length - 1].endYear, 2026);
  assert.equal(laterParts[0].startYear, 2028);
  assert.equal(laterParts[0].startYear - earlyParts[earlyParts.length - 1].endYear, 2, "缺口宽度应保持 1 年（2027）");
});

test("时间轴连续性 - 批量切分保持输入顺序，不会重排或跨段合并", () => {
  const shuffled = [
    { id: "seg-b", profileKey: "CN_SH_2026", startYear: 2026, endYear: 2028, monthlySalary: 10000, wageGrowthRate: 0 },
    { id: "seg-a", profileKey: "CN_SH_2026", startYear: 2020, endYear: 2021, monthlySalary: 10000, wageGrowthRate: 0 }
  ];

  const partitioned = partitionSegmentsByPolicyBoundaries(shuffled, mockPolicyConfig);

  assert.deepEqual(
    partitioned.map((part) => part.id),
    ["seg-b", "seg-b-eff-2027", "seg-a"],
    "输出顺序应与输入顺序一致，不做全局排序或跨段拼接"
  );
  assert.deepEqual(
    partitioned.map((part) => part.startYear),
    [2026, 2027, 2020]
  );
});

test("跨年切分 - 显式年份重复或乱序传入时应去重升序后再切分", () => {
  const segment = { id: "seg-dup-years", profileKey: "CN_SH_2026", startYear: 2020, endYear: 2030, monthlySalary: 20000, wageGrowthRate: 0 };
  const snapshot = JSON.stringify(segment);

  // 2025 重复三次、2023 在 2025 之后，测试是否先去重排序
  const parts = splitSegmentByPolicyEffectiveYears(segment, realPolicyConfig, [2025, 2025, 2023, 2025]);

  assertUnchanged(segment, snapshot, "切分不应修改入参");
  assert.deepEqual(
    parts.map((part) => [part.startYear, part.endYear]),
    [
      [2020, 2022],
      [2023, 2024],
      [2025, 2030]
    ],
    "重复年份只切一次，乱序年份应按升序生效"
  );
  // 乱序 + 越界混合：超出终点的年份被忽略，不产生空段
  const mixed = splitSegmentByPolicyEffectiveYears(segment, realPolicyConfig, [2028, 2023, 2025, 2035, 2010]);
  assert.deepEqual(
    mixed.map((part) => [part.startYear, part.endYear]),
    [
      [2020, 2022],
      [2023, 2024],
      [2025, 2027],
      [2028, 2030]
    ]
  );
  const covered = mixed.reduce((sum, part) => sum + (part.endYear - part.startYear + 1), 0);
  assert.equal(covered, 11, "切分后年份总数应仍为 11 年，不丢不重");
});


test("跨年切分 - 显式年份乱序重复时数组本身不得被排序或改写，且重复调用结果一致", () => {
  const segment = { id: "seg-unordered-dup", profileKey: "CN_SH_2026", startYear: 2024, endYear: 2030, monthlySalary: 22000, wageGrowthRate: 3 };
  const segmentSnapshot = JSON.stringify(segment);

  const explicitYears = [2029, 2026, 2028, 2026, 2029, 2025];
  const yearsSnapshot = JSON.stringify(explicitYears);

  const parts = splitSegmentByPolicyEffectiveYears(segment, realPolicyConfig, explicitYears);

  // 入参不可变：元素对象、年份数组（含顺序与重复项）都必须原样保留
  assertUnchanged(segment, segmentSnapshot, "分段对象不应被切分改写");
  assertUnchanged(explicitYears, yearsSnapshot, "生效年份数组不应被去重排序就地改写");
  assert.equal(explicitYears.length, 6, "原数组长度不变，去重只发生在内部副本上");

  assert.deepEqual(
    parts.map((part) => [part.startYear, part.endYear]),
    [
      [2024, 2024],
      [2025, 2025],
      [2026, 2027],
      [2028, 2028],
      [2029, 2030]
    ]
  );
  // 起点年标记：首段不来自切分（该路径下为 undefined，进 calculator 后才归一为 null），
  // 其余段标记为触发切分的生效年
  assert.deepEqual(parts.map((part) => part.splitFromPolicyYear), [undefined, 2025, 2026, 2028, 2029]);

  // 连续性：后一段起点 = 前一段终点 + 1，总数仍为 7 年
  for (let i = 1; i < parts.length; i += 1) {
    assert.equal(parts[i].startYear, parts[i - 1].endYear + 1, "子段之间必须连续衔接，无重叠也无缺口");
  }
  assert.equal(parts.reduce((sum, part) => sum + (part.endYear - part.startYear + 1), 0), 7);

  // 幂等：同一数组再切一次结果完全一致（说明内部没有消费/清空状态）
  const again = splitSegmentByPolicyEffectiveYears(segment, realPolicyConfig, explicitYears);
  assert.deepEqual(again.map((part) => [part.startYear, part.endYear]), parts.map((part) => [part.startYear, part.endYear]));
});

test("跨年切分 - 第二个参数必须是 policyConfig，误传年份数组会静默返回未切分的单段", () => {
  const segment = { id: "seg-arity-trap", profileKey: "CN_SH_2026", startYear: 2024, endYear: 2030, monthlySalary: 22000, wageGrowthRate: 3 };
  const explicitYears = [2026, 2028];

  // 正确写法：三参
  assert.equal(splitSegmentByPolicyEffectiveYears(segment, realPolicyConfig, explicitYears).length, 3);

  // 常见误用：把显式年份数组当成 policyConfig 传入
  const misused = splitSegmentByPolicyEffectiveYears(segment, explicitYears);
  assert.equal(misused.length, 1, "误传时不会抛错，而是原样返回单段——调用方拿不到任何切分效果");
  assert.deepEqual([misused[0].startYear, misused[0].endYear], [2024, 2030]);
  assert.equal(misused[0].splitFromPolicyYear, undefined);
});

test("批量切分 - policyConfig 与分段数组均不可变，多段多档案时应按入参顺序逐段升序切分", () => {
  const config = {
    profiles: {
      DE_DRV_2026: { country: "DE", region: "DRV", currency: "EUR", effectiveFromYear: 2026, effectiveToYear: 2026 },
      DE_DRV_2030: { country: "DE", region: "DRV", currency: "EUR", effectiveFromYear: 2030, effectiveToYear: 2030 }
    }
  };
  const configSnapshot = JSON.stringify(config);

  const segments = [
    { id: "de-1", profileKey: "DE_DRV_2026", startYear: 2024, endYear: 2032, monthlySalary: 4500, wageGrowthRate: 2 },
    { id: "de-2", profileKey: "DE_DRV_2030", startYear: 2029, endYear: 2031, monthlySalary: 5000, wageGrowthRate: 2 }
  ];
  const segmentsSnapshot = JSON.stringify(segments);

  const partitioned = partitionSegmentsByPolicyBoundaries(segments, config);

  assertUnchanged(config, configSnapshot, "policyConfig 不应被批量切分修改");
  assertUnchanged(segments, segmentsSnapshot, "分段数组与元素不应被就地修改");
  assert.equal(segments.length, 2);

  // 边界按"国家 + 地区"整条时间序列收集：DE_DRV_2030 的 2030 也会切开 de-1，
  // 所以 de-1 在 2026、2030 两处断点处共切成 5 段；切分后的段 id 带 -eff-<年份> 后缀
  assert.deepEqual(
    partitioned.map((part) => [part.id, part.startYear, part.endYear]),
    [
      ["de-1", 2024, 2025],
      ["de-1-eff-2026", 2026, 2026],
      ["de-1-eff-2027", 2027, 2029],
      ["de-1-eff-2030", 2030, 2030],
      ["de-1-eff-2031", 2031, 2032],
      ["de-2", 2029, 2029],
      ["de-2-eff-2030", 2030, 2030],
      ["de-2-eff-2031", 2031, 2031]
    ],
    "应按原分段顺序输出，段内按生效年升序切分，且 id 不得与原始段同名"
  );
  assert.equal(partitioned.reduce((sum, part) => sum + (part.endYear - part.startYear + 1), 0), 9 + 3, "切分不丢年也不重复计年");
  // 每段起点标记：由切分产生的段标记触发年份，未切分的原始首段为 undefined
  assert.deepEqual(partitioned.map((part) => part.splitFromPolicyYear), [undefined, 2026, 2027, 2030, 2031, undefined, 2030, 2031]);

  // 报告里假设的 revisions / effectiveYear 并非 policies.json 的字段，属于未知字段：
  // 两者都不参与边界收集，应被静默忽略（不切分），而不是按报告期望切出三段
  const legacySchemaConfig = {
    profiles: {
      DE_DRV_2026: {
        country: "DE",
        effectiveYear: 2020,
        revisions: [
          { effectiveYear: 2028 },
          { effectiveYear: 2026 },
          { effectiveYear: 2028 }
        ]
      }
    }
  };
  const legacySegments = [{ id: "de-legacy", profileKey: "DE_DRV_2026", startYear: 2025, endYear: 2029, monthlySalary: 4500, wageGrowthRate: 2 }];
  const legacyParts = partitionSegmentsByPolicyBoundaries(legacySegments, legacySchemaConfig);
  assert.equal(legacyParts.length, 1, "revisions / effectiveYear 不被识别，因此不会产生任何切分");
  assert.deepEqual([legacyParts[0].startYear, legacyParts[0].endYear], [2025, 2029]);
  assert.deepEqual(collectPolicyEffectiveYears(legacySchemaConfig, legacySegments[0]), [], "未知 schema 的生效年集合为空");
});




test("批量切分开关 - autoSplitByPolicy 开启（默认）切三段，关闭时原样返回且输入均不可变", () => {
  // 真实 schema 只有 effectiveFromYear / effectiveToYear（报告里的 revisions / effectiveYear 不存在）。
  // 单档案 2026-2026 会贡献 2026 与 2027 两个断点，把 2024-2030 切成三段。
  const config = {
    profiles: {
      CN_SH_2026: {
        country: "CN",
        region: "SH",
        currency: "CNY",
        effectiveFromYear: 2026,
        effectiveToYear: 2026
      }
    }
  };
  const configSnapshot = JSON.stringify(config);

  const segments = [
    { id: "seg-auto-split-toggle", profileKey: "CN_SH_2026", startYear: 2024, endYear: 2030, monthlySalary: 22000, wageGrowthRate: 3 }
  ];
  const segmentsSnapshot = JSON.stringify(segments);

  const enabled = partitionSegmentsByPolicyBoundaries(segments, config, { autoSplitByPolicy: true });
  const byDefault = partitionSegmentsByPolicyBoundaries(segments, config);
  const disabled = partitionSegmentsByPolicyBoundaries(segments, config, { autoSplitByPolicy: false });

  // 三个分支都不许动入参
  assertUnchanged(config, configSnapshot, "policyConfig 不应被切分修改");
  assertUnchanged(segments, segmentsSnapshot, "分段数组与元素不应被就地修改");
  assert.equal(segments.length, 1);

  // 开启：首段沿用原 id，后续派生 id 带 -eff-<起始年>，并标记切分触发年
  assert.equal(enabled.length, 3);
  assert.deepEqual(
    enabled.map((part) => [part.id, part.startYear, part.endYear, part.splitFromPolicyYear]),
    [
      ["seg-auto-split-toggle", 2024, 2025, undefined],
      ["seg-auto-split-toggle-eff-2026", 2026, 2026, 2026],
      ["seg-auto-split-toggle-eff-2027", 2027, 2030, 2027]
    ]
  );
  // 未显式传选项时默认就是切分，与显式 true 完全一致
  assert.deepEqual(byDefault, enabled, "默认行为应等价于显式 true");
  assert.equal(enabled.reduce((sum, part) => sum + (part.endYear - part.startYear + 1), 0), 7, "切分不丢年也不重复计年");

  // 关闭：区间原样保留，不产生派生段，id 不被加后缀
  assert.equal(disabled.length, 1);
  assert.deepEqual(
    disabled.map((part) => [part.id, part.startYear, part.endYear, part.splitFromPolicyYear]),
    [["seg-auto-split-toggle", 2024, 2030, undefined]]
  );
  assert.notEqual(disabled[0], segments[0], "关闭切分也应返回新对象，而不是直接引用原分段");
  assert.deepEqual(disabled[0], segments[0], "关闭切分时字段应与原分段逐一相同");

  // 关闭后再改返回值，不得回流到原分段（浅拷贝足够，因为字段都是原始值）
  disabled[0].startYear = 1999;
  assert.equal(segments[0].startYear, 2024, "返回对象与原分段不得共享可变状态");
});

test("批量切分开关 - 关闭切分时多段顺序与未识别档案也应原样透传", () => {
  const config = {
    profiles: {
      CN_SH_2026: { country: "CN", region: "SH", currency: "CNY", effectiveFromYear: 2026, effectiveToYear: 2026 }
    }
  };
  const segments = [
    { id: "a", profileKey: "CN_SH_2026", startYear: 2020, endYear: 2030, monthlySalary: 10000, wageGrowthRate: 3 },
    { id: "b", profileKey: "UNKNOWN_PROFILE", startYear: 2024, endYear: 2028, monthlySalary: 8000, wageGrowthRate: 3 }
  ];
  const snapshot = JSON.stringify(segments);

  const off = partitionSegmentsByPolicyBoundaries(segments, config, { autoSplitByPolicy: false });
  assert.deepEqual(off.map((part) => [part.id, part.startYear, part.endYear]), [
    ["a", 2020, 2030],
    ["b", 2024, 2028]
  ], "关闭时应严格保持入参顺序与区间，未知档案也不报错");
  assertUnchanged(segments, snapshot);

  // 同一批输入在开启后会分别按各自档案的边界展开，数量应大于原分段数
  const on = partitionSegmentsByPolicyBoundaries(segments, config);
  assert.equal(on.length, 4, "已知档案切成 3 段，未知档案无边界保持 1 段");
  assert.deepEqual(on.map((part) => part.id), ["a", "a-eff-2026", "a-eff-2027", "b"]);
});



// ---------------------------------------------------------------------------
// 时间轴检测：扫描"已覆盖最远年份"而不是只比相邻两项
// ---------------------------------------------------------------------------

test("时间轴检测 - 长跨度分段包裹多段时应完整检出跨段重叠与真实缺口", () => {
  const segments = [
    { id: "seg-span-long", profileKey: "CN_SH_2026", startYear: 2022, endYear: 2030, monthlySalary: 22000, wageGrowthRate: 3 },
    { id: "seg-span-short-1", profileKey: "SG_CPF_2026_FRS", startYear: 2024, endYear: 2025, monthlySalary: 7000, wageGrowthRate: 2 },
    { id: "seg-span-short-2", profileKey: "DE_DRV_2026", startYear: 2027, endYear: 2028, monthlySalary: 4500, wageGrowthRate: 2 },
    { id: "seg-after-gap", profileKey: "CN_SH_2026", startYear: 2033, endYear: 2035, monthlySalary: 26000, wageGrowthRate: 3 }
  ];
  const snapshot = JSON.stringify(segments);

  const issues = detectTimelineIssues(segments);

  // 原分段数组顺序与内容不可变（内部只对副本排序）
  assertUnchanged(segments, snapshot);

  assert.equal(issues.overlaps.length, 2, "长段与两个内嵌短段的重叠都应被检出，不能只比相邻项");
  assert.deepEqual(
    issues.overlaps.map((o) => [o.firstSegment, o.secondSegment, o.overlapStart, o.overlapEnd]),
    [
      [1, 2, 2024, 2025],
      [1, 3, 2027, 2028]
    ]
  );

  assert.equal(issues.gaps.length, 1, "只应有一处真实缺口");
  assert.deepEqual(
    { start: issues.gaps[0].gapStart, end: issues.gaps[0].gapEnd, years: issues.gaps[0].gapYears },
    { start: 2031, end: 2032, years: 2 },
    "缺口应基于已覆盖最远年份 2030 计算，而不是内嵌短段的 2028"
  );

  // 相邻比较的实现会在这里报出 2026 的假缺口、并报出 2029-2032 的错误区间
  const notices = issues.notices.join("\n");
  assert.equal(notices.includes("2026-2026"), false, "被长段覆盖的 2026 不构成缺口");
  assert.equal(notices.includes("2029-2032"), false, "2029-2030 已被长段覆盖");
  assert.match(notices, /2031-2032 年/);
});

test("时间轴检测 - 重叠区间按最远覆盖段配对，嵌套与跨段覆盖不重复报缺口", () => {
  const segments = [
    { id: "n-outer", profileKey: "CN_SH_2026", startYear: 2020, endYear: 2030 },
    { id: "n-inner", profileKey: "SG_CPF_2026_FRS", startYear: 2022, endYear: 2023 },
    { id: "n-tail", profileKey: "DE_DRV_2026", startYear: 2025, endYear: 2035 },
    { id: "n-far", profileKey: "CN_SH_2026", startYear: 2038, endYear: 2040 }
  ];

  const issues = detectTimelineIssues(segments);

  assert.equal(issues.overlaps.length, 2);
  assert.deepEqual(
    issues.overlaps.map((o) => [o.firstSegment, o.secondSegment, o.overlapStart, o.overlapEnd]),
    [
      [1, 2, 2022, 2023],
      [1, 3, 2025, 2030]
    ]
  );
  assert.equal(issues.gaps.length, 1);
  assert.deepEqual(
    [issues.gaps[0].firstSegment, issues.gaps[0].gapStart, issues.gaps[0].gapEnd],
    [3, 2036, 2037],
    "缺口应从当前最远覆盖段（n-tail 的 2035）之后起算"
  );
});

test("时间轴检测 - 合法分段不足两段时返回空结果，且不因非法分段崩溃", () => {
  assert.deepEqual(detectTimelineIssues([]), { overlaps: [], gaps: [], notices: [] });
  assert.deepEqual(detectTimelineIssues(undefined), { overlaps: [], gaps: [], notices: [] });
  assert.deepEqual(
    detectTimelineIssues([{ id: "x", startYear: 2030, endYear: 2020 }]),
    { overlaps: [], gaps: [], notices: [] }
  );
});
