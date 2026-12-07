export function getDivisorMonths(retireAge, divisorMap = {}) {
  const age = Math.min(65, Math.max(50, Math.round(Number(retireAge) || 60)));
  if (divisorMap[String(age)]) return Number(divisorMap[String(age)]);
  return Math.max(90, Math.round(139 - (age - 60) * 7.5));
}

export function resolvePolicyProfile(profileKey, profiles = {}, fallbackKey = "CN_SH_2026") {
  return profiles[profileKey] || profiles[fallbackKey] || null;
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function clonePlainObject(value) {
  if (typeof structuredClone === "function") {
    return structuredClone(value);
  }
  return JSON.parse(JSON.stringify(value));
}

/**
 * 把一层覆盖合并进 profile 副本。
 * 空值规则（与 `0` 严格区分）：
 * - `undefined` 与 `null` 都视为"未提供"，直接跳过并记入 ignoredKeys，不覆盖原值；
 *   这样表单里清空的输入框不会把 minBase/maxBase 静默清零（清零请显式传 `0`）。
 */
function mergePatchInto(base, patch) {
  const next = clonePlainObject(base);
  const appliedKeys = [];
  const ignoredKeys = [];
  for (const [field, value] of Object.entries(patch || {})) {
    if (value === undefined) continue;
    if (value === null) {
      ignoredKeys.push(field);
      continue;
    }
    if (isPlainObject(value)) {
      if (isPlainObject(next[field])) {
        const nested = mergePatchInto(next[field], value);
        next[field] = nested.next;
        ignoredKeys.push(...nested.ignoredKeys.map((key) => `${field}.${key}`));
        // 记录叶子路径（params.minBase），与 ignoredFields 口径对齐——顶层键"params"看不出改了哪一项
        appliedKeys.push(...nested.appliedKeys.map((key) => `${field}.${key}`));
        continue;
      }
      // 原配置没有这个对象：只保留真正有值的键，避免凭空造出 { minBase: null }
      const cleaned = stripNullish(value);
      const cleanedKeys = Object.keys(cleaned);
      if (cleanedKeys.length === 0) continue;
      next[field] = cleaned;
      appliedKeys.push(...cleanedKeys.map((key) => `${field}.${key}`));
      continue;
    }
    if (Array.isArray(value)) {
      next[field] = [...value];
    } else {
      next[field] = value;
    }
    appliedKeys.push(field);
  }
  return { next, appliedKeys, ignoredKeys };
}

function stripNullish(value) {
  if (!isPlainObject(value)) return value;
  const cleaned = {};
  for (const [key, item] of Object.entries(value)) {
    if (item === undefined || item === null) continue;
    cleaned[key] = stripNullish(item);
  }
  return cleaned;
}

/**
 * 在不修改原始 policyConfig 的前提下，按 profileKey 应用局部参数覆盖。
 * - 只覆盖传入的字段，未传入字段保留原值；嵌套对象（如 params）递归合并，数组整体替换。
 * - `undefined` / `null` 视为未提供：保留原值并记入 ignoredFields，**不静默转 0**；
 *   需要清零请显式传 `0`。
 * - 未知 profileKey 记入 unmatchedProfileKeys，不报错、不新增 profile。
 * - 覆盖记录写入 profile.appliedOverrides，便于界面/报告标注"这是模拟口径"。
 * 返回 { policyConfig, appliedProfileKeys, unmatchedProfileKeys }。
 */
export function applyPolicyOverrides(policyConfig = {}, overrides = {}) {
  const baseConfig = isPlainObject(policyConfig) ? clonePlainObject(policyConfig) : {};
  if (!isPlainObject(baseConfig.profiles)) {
    baseConfig.profiles = {};
  }

  const overrideMap = isPlainObject(overrides) ? overrides : {};
  const appliedProfileKeys = [];
  const unmatchedProfileKeys = [];

  for (const [profileKey, patch] of Object.entries(overrideMap)) {
    if (!Object.prototype.hasOwnProperty.call(baseConfig.profiles, profileKey)) {
      unmatchedProfileKeys.push(profileKey);
      continue;
    }
    const patchForMerge = isPlainObject(patch) ? { ...patch } : {};
    // scenarioNote 是覆盖元数据，不写入 profile 字段，也不混入 fields 列表
    delete patchForMerge.scenarioNote;
    const { next, appliedKeys, ignoredKeys = [] } = mergePatchInto(baseConfig.profiles[profileKey], patchForMerge);
    // 只要有字段被写入、或有 null 被忽略，就留一条记录：
    // 前者用于标注"已覆盖哪些字段"，后者让界面能提示"这些空值被忽略了"。
    if (appliedKeys.length > 0 || ignoredKeys.length > 0) {
      const history = Array.isArray(next.appliedOverrides) ? [...next.appliedOverrides] : [];
      const entry = {
        fields: appliedKeys,
        scenarioNote: typeof patch?.scenarioNote === "string" ? patch.scenarioNote.trim() : ""
      };
      if (ignoredKeys.length > 0) entry.ignoredFields = ignoredKeys;
      history.push(entry);
      next.appliedOverrides = history;
    }
    baseConfig.profiles[profileKey] = next;
    appliedProfileKeys.push(profileKey);
  }

  return { policyConfig: baseConfig, appliedProfileKeys, unmatchedProfileKeys };
}

export function checkYearCoverage(startYear, endYear, profile) {  if (!profile) return { valid: false, warning: "未找到对应政策配置" };
  const s = Number(startYear);
  const e = Number(endYear);
  if (!s || !e || e < s) {
    return { valid: false, warning: "起止年份无效（结束年份需大于等于开始年份）" };
  }
  const from = profile.effectiveFromYear;
  const to = profile.effectiveToYear;
  if ((from && s < from) || (to && e > to)) {
    return {
      valid: true,
      warning: `当前阶段（${s}-${e}）超出政策标注生效区间（${from || "不限"}-${to || "不限"}），计算将沿用该模板参数。`
    };
  }
  return { valid: true, warning: null };
}

/**
 * 解析某分段适用的"开始劳动年龄"（纯函数，不修改入参）。
 * 优先级：segment.laborStartAge → profile.laborStartAge
 *        → policyConfig.laborStartAgeByCountry[country] → policyConfig.defaultLaborStartAge
 *        → fallbackAge（默认 18）。
 * 只接受有限数值；字符串、NaN、Infinity、负数一律视为"未配置"继续向下回退。
 */
export function resolveLaborStartAge(segment = {}, policyConfig = {}, { fallbackAge = 18, planLaborStartAge } = {}) {
  const isAge = (value) => typeof value === "number" && Number.isFinite(value) && value >= 0;

  if (isAge(segment?.laborStartAge)) {
    return { laborStartAge: segment.laborStartAge, source: "segment" };
  }

  // 方案级设置在 profile 之上：方案是用户当下的显式意图，profile 只是规则默认值
  if (isAge(planLaborStartAge)) {
    return { laborStartAge: planLaborStartAge, source: "plan" };
  }

  const profiles =
    policyConfig?.profiles && typeof policyConfig.profiles === "object" ? policyConfig.profiles : {};
  const profile = segment?.profileKey ? profiles[segment.profileKey] : null;

  if (isAge(profile?.laborStartAge)) {
    return { laborStartAge: profile.laborStartAge, source: "profile" };
  }

  const country = profile?.country || segment?.country || null;
  const byCountry =
    policyConfig?.laborStartAgeByCountry && typeof policyConfig.laborStartAgeByCountry === "object"
      ? policyConfig.laborStartAgeByCountry
      : null;

  if (country && byCountry && isAge(byCountry[country])) {
    return { laborStartAge: byCountry[country], source: "country" };
  }

  if (isAge(policyConfig?.defaultLaborStartAge)) {
    return { laborStartAge: policyConfig.defaultLaborStartAge, source: "default" };
  }

  return { laborStartAge: fallbackAge, source: "fallback" };
}

function readEffectiveWindow(profile) {
  const from = Number(profile?.effectiveFromYear);
  const to = Number(profile?.effectiveToYear);
  return {
    from: Number.isInteger(from) ? from : null,
    to: Number.isInteger(to) ? to : null
  };
}

/**
 * 收集与指定分段相关的政策生效边界年份（升序去重）。
 * 边界取“新规则开始生效的年份”：profile 的 effectiveFromYear，以及 effectiveToYear + 1
 * （生效区间是闭区间，结束年的下一年同样是口径切换点）。
 * 同 country + region 的其他 profile 视为同一地区的时间序列，一并取用；
 * 仅同国家不同地区（如上海与北京）不互相贡献边界。
 */
export function collectPolicyEffectiveYears(policyConfig, segment) {
  if (!isPlainObject(policyConfig) || !isPlainObject(segment)) return [];
  const profiles = isPlainObject(policyConfig.profiles) ? policyConfig.profiles : {};
  const target = segment.profileKey ? profiles[segment.profileKey] : null;
  const candidates = [];

  if (isPlainObject(target)) {
    candidates.push(target);
    for (const [key, prof] of Object.entries(profiles)) {
      if (key === segment.profileKey || !isPlainObject(prof)) continue;
      const sameSeries =
        prof.country === target.country &&
        prof.region === target.region &&
        prof.country !== undefined;
      if (sameSeries) candidates.push(prof);
    }
  }

  const years = new Set();
  for (const prof of candidates) {
    const { from, to } = readEffectiveWindow(prof);
    if (from !== null) years.add(from);
    if (to !== null) years.add(to + 1);
  }
  return [...years].sort((a, b) => a - b);
}

/**
 * 按政策生效年份切分单个跨年经历（纯函数，不修改原对象）。
 * 切分点严格落在 (startYear, endYear] 内；首段沿用原 id，其余子段 id 为 `${baseId}-eff-${该段起始年}`，
 * 并带 splitFromPolicyYear 标记起始年，便于界面提示“此段因政策口径切换而被拆出”。
 */
export function splitSegmentByPolicyEffectiveYears(segment, policyConfig, explicitYears = null) {
  if (!isPlainObject(segment)) return [];

  const start = Number(segment.startYear);
  const end = Number(segment.endYear);
  if (!Number.isInteger(start) || !Number.isInteger(end) || end < start) {
    return [{ ...segment }];
  }

  const rawYears = Array.isArray(explicitYears)
    ? explicitYears
    : collectPolicyEffectiveYears(policyConfig, segment);
  const points = [
    ...new Set(
      rawYears.filter((year) => Number.isInteger(year) && year > start && year <= end)
    )
  ].sort((a, b) => a - b);

  if (points.length === 0) {
    return [{ ...segment }];
  }

  const baseId = segment.id || segment.profileKey || "segment";
  const parts = [];
  let cursor = start;

  points.forEach((boundaryYear, index) => {
    if (cursor <= boundaryYear - 1) {
      const part = { ...segment, startYear: cursor, endYear: boundaryYear - 1 };
      if (index > 0) {
        part.id = `${baseId}-eff-${cursor}`;
        part.splitFromPolicyYear = cursor;
      }
      parts.push(part);
    }
    cursor = boundaryYear;
  });

  if (cursor <= end) {
    parts.push({
      ...segment,
      id: `${baseId}-eff-${cursor}`,
      startYear: cursor,
      endYear: end,
      splitFromPolicyYear: cursor
    });
  }

  return parts;
}

function claimSegmentId(id, takenIds) {
  if (!takenIds.has(id)) {
    takenIds.add(id);
    return id;
  }
  let seq = 2;
  while (takenIds.has(`${id}-${seq}`)) seq += 1;
  const unique = `${id}-${seq}`;
  takenIds.add(unique);
  return unique;
}

/**
 * 批量按政策生效年份切分经历列表（纯函数，不修改原数组与原元素）。
 * 展开后仍保持原分段的先后顺序；派生 id 与已存在的 id 冲突时依次退让为 `-2`、`-3`。
 *
 * options.autoSplitByPolicy 默认 true —— 本函数的存在意义就是按边界切分，
 * 需要"只归一化不切分"的调用方（如测算入口关闭切分时）应显式传 false，
 * 或直接用 calculatePensionPlan 的 autoSplitByPolicy 总开关（那里的默认是 false）。
 */
export function partitionSegmentsByPolicyBoundaries(segments = [], policyConfig, { autoSplitByPolicy = true } = {}) {
  if (!Array.isArray(segments)) return [];

  const takenIds = new Set(
    segments.filter((seg) => isPlainObject(seg) && typeof seg.id === "string").map((seg) => seg.id)
  );
  const output = [];

  for (const seg of segments) {
    const parts = autoSplitByPolicy
      ? splitSegmentByPolicyEffectiveYears(seg, policyConfig)
      : [isPlainObject(seg) ? { ...seg } : seg];
    for (const part of parts) {
      const keepsOriginalId = isPlainObject(seg) && part.id === seg.id;
      if (!keepsOriginalId && typeof part.id === "string") {
        part.id = claimSegmentId(part.id, takenIds);
      }
      output.push(part);
    }
  }

  return output;
}

/**
 * 检测参保经历分段之间的时间段重叠（含边界重合年份）与跨年缺口。
 * 仅检查起止年份合法（endYear >= startYear）的分段。
 */
export function detectTimelineIssues(segments = []) {
  const validSegments = (segments || [])
    .map((seg, idx) => ({
      index: idx + 1,
      startYear: Number(seg?.startYear),
      endYear: Number(seg?.endYear),
      profileKey: seg?.profileKey || ""
    }))
    .filter(
      (s) =>
        Number.isFinite(s.startYear) &&
        Number.isFinite(s.endYear) &&
        s.endYear >= s.startYear
    );

  if (validSegments.length < 2) {
    return { overlaps: [], gaps: [], notices: [] };
  }

  const sorted = [...validSegments].sort((a, b) =>
    a.startYear !== b.startYear ? a.startYear - b.startYear : a.endYear - b.endYear
  );

  const overlaps = [];
  const gaps = [];
  const notices = [];

  // 扫描线：维护"已覆盖到的最远年份"及其所属分段，而不是只比相邻两项。
  // 只比相邻项时，长跨度分段（如 2022-2030）会漏掉与后续短段的重叠，
  // 还会在其内部短段结束处报出假缺口、把真实缺口区间算错。
  let maxEndYear = sorted[0].endYear;
  let maxEndSegment = sorted[0];

  for (let i = 1; i < sorted.length; i++) {
    const curr = sorted[i];

    if (curr.startYear <= maxEndYear) {
      const overlapStart = curr.startYear;
      const overlapEnd = Math.min(maxEndYear, curr.endYear);
      overlaps.push({
        firstSegment: maxEndSegment.index,
        secondSegment: curr.index,
        overlapStart,
        overlapEnd
      });
      notices.push(
        `时间段重叠提示：第 ${maxEndSegment.index} 段（${maxEndSegment.startYear}-${maxEndSegment.endYear}）与第 ${curr.index} 段（${curr.startYear}-${curr.endYear}）在 ${overlapStart}-${overlapEnd} 年存在重叠，请确认是否重复计入或跨国/兼职并行。`
      );
      if (curr.endYear > maxEndYear) {
        maxEndYear = curr.endYear;
        maxEndSegment = curr;
      }
      continue;
    }

    if (curr.startYear > maxEndYear + 1) {
      const gapStart = maxEndYear + 1;
      const gapEnd = curr.startYear - 1;
      const gapYears = gapEnd - gapStart + 1;
      gaps.push({
        firstSegment: maxEndSegment.index,
        secondSegment: curr.index,
        gapStart,
        gapEnd,
        gapYears
      });
      notices.push(
        `跨年缺口提示：第 ${maxEndSegment.index} 段（${maxEndSegment.startYear}-${maxEndSegment.endYear}）与第 ${curr.index} 段（${curr.startYear}-${curr.endYear}）之间存在 ${gapYears} 年未覆盖区间（${gapStart}-${gapEnd} 年）。`
      );
    }

    maxEndYear = curr.endYear;
    maxEndSegment = curr;
  }

  return { overlaps, gaps, notices };
}