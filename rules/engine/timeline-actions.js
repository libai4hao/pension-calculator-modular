/**
 * 时间轴快捷操作的纯函数实现：一律返回新的分段数组，不修改入参。
 */

/**
 * 将指定序号（1-based）的分段开始年份顺延至目标年份，并返回新的分段数组。
 * 若顺延后目标开始年份大于原结束年份，则同步将结束年份提升至目标开始年份以保持区间有效。
 */
export function shiftSegmentStartYear(segments = [], segmentIndex, nextStartYear) {
  const list = Array.isArray(segments) ? segments : [];
  const idx = Number(segmentIndex) - 1;
  const targetStart = Number(nextStartYear);

  if (!Number.isInteger(idx) || idx < 0 || idx >= list.length || !Number.isFinite(targetStart)) {
    return list.map((seg) => ({ ...seg }));
  }

  return list.map((seg, i) => {
    if (i !== idx) return { ...seg };
    const currentEnd = Number(seg.endYear);
    const nextEnd =
      Number.isFinite(currentEnd) && currentEnd < targetStart ? targetStart : seg.endYear;
    return {
      ...seg,
      startYear: targetStart,
      endYear: nextEnd
    };
  });
}

/**
 * 删除指定序号（1-based）的分段并返回新的分段数组。
 * 至少保留 1 段经历，避免删除后导致列表为空。
 */
export function removeSegmentAtIndex(segments = [], segmentIndex) {
  const list = Array.isArray(segments) ? segments : [];
  const idx = Number(segmentIndex) - 1;

  if (list.length <= 1 || !Number.isInteger(idx) || idx < 0 || idx >= list.length) {
    return list.map((seg) => ({ ...seg }));
  }

  return list.filter((_, i) => i !== idx).map((seg) => ({ ...seg }));
}

/**
 * 生成草稿分段 id。`uuid` 只给测试用：传函数可直接替换随机源，传 null 则强制走回退分支
 * （不再需要临时改写 globalThis.crypto）。注意必须保留 crypto.randomUUID() 的成员调用写法，
 * 把方法取出后再调用会丢 this，抛 "Value of this must be of type Crypto"。
 */
export function createDraftSegmentId({ uuid } = {}) {
  if (uuid === undefined) {
    const cryptoObj = globalThis.crypto;
    if (typeof cryptoObj?.randomUUID === "function") {
      return cryptoObj.randomUUID();
    }
  } else if (typeof uuid === "function") {
    return uuid();
  }
  return `draft-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
}

/**
 * 根据跨年缺口信息（{ gapStart, gapEnd, firstSegment, secondSegment }）生成并插入草稿分段。
 * 草稿复用缺口前一段的 profileKey / 月薪 / 薪资增长率，并按 startYear 升序插入。
 * 返回 { segments: nextSegments, insertedIndex: oneBasedIndex }，不修改入参。
 */
export function insertGapDraftSegment(segments = [], gap = {}, options = {}) {
  const list = Array.isArray(segments) ? segments : [];
  const gapStart = Number(gap?.gapStart);
  const gapEnd = Number(gap?.gapEnd);

  if (!Number.isFinite(gapStart) || !Number.isFinite(gapEnd) || gapEnd < gapStart) {
    return {
      segments: list.map((seg) => ({ ...seg })),
      insertedIndex: -1
    };
  }

  const prevIdx = Number(gap?.firstSegment) - 1;
  const referenceSeg =
    Number.isInteger(prevIdx) && prevIdx >= 0 && prevIdx < list.length
      ? list[prevIdx]
      : list[list.length - 1] || {};

  const fallbackProfileKey =
    typeof options.fallbackProfileKey === "string" && options.fallbackProfileKey.trim().length > 0
      ? options.fallbackProfileKey.trim()
      : "CN_SH_2026";

  const profileKey =
    typeof referenceSeg.profileKey === "string" && referenceSeg.profileKey.trim().length > 0
      ? referenceSeg.profileKey
      : fallbackProfileKey;

  const monthlySalary = Number.isFinite(Number(referenceSeg.monthlySalary))
    ? Number(referenceSeg.monthlySalary)
    : 15000;

  const wageGrowthRate = Number.isFinite(Number(referenceSeg.wageGrowthRate))
    ? Number(referenceSeg.wageGrowthRate)
    : 0;

  const createId = typeof options.createId === "function" ? options.createId : () => createDraftSegmentId();

  const draftSegment = {
    id: createId(),
    profileKey,
    startYear: gapStart,
    endYear: gapEnd,
    monthlySalary,
    wageGrowthRate
  };

  const nextSegments = list.map((seg) => ({ ...seg }));
  let insertPos = nextSegments.findIndex((seg) => Number(seg.startYear) > gapStart);
  if (insertPos === -1) {
    insertPos = nextSegments.length;
  }

  nextSegments.splice(insertPos, 0, draftSegment);

  return {
    segments: nextSegments,
    insertedIndex: insertPos + 1
  };
}

function cloneSegments(segments = []) {
  return Array.isArray(segments) ? segments.map((seg) => ({ ...seg })) : [];
}

function toIntegerYear(value) {
  const num = Number(value);
  return Number.isInteger(num) ? num : null;
}

function isValidYearRange(startYear, endYear) {
  return (
    Number.isInteger(startYear) && Number.isInteger(endYear) && startYear <= endYear
  );
}

/**
 * 把"重叠描述 + 侧别"换算为（目标分段, 裁剪后的起止年份）。
 * side = "head"：保留重叠的后一段，起点推到 overlapEnd + 1（裁掉重叠的头）。
 * side = "tail"：保留重叠的前一段，终点收到 overlapStart - 1（裁掉重叠的尾巴）。
 */
function resolveOverlapTrimTarget(list, overlap, side) {
  const isHead = side === "head";
  const oneBased = Number(isHead ? overlap.secondSegment : overlap.firstSegment);
  const seg = Number.isInteger(oneBased) ? list[oneBased - 1] : undefined;
  if (!seg) return null;

  const boundary = Number(isHead ? overlap.overlapEnd : overlap.overlapStart);
  if (!Number.isFinite(boundary)) return null;

  return {
    segmentId: seg.id,
    startYear: isHead ? boundary + 1 : toIntegerYear(seg.startYear),
    endYear: isHead ? toIntegerYear(seg.endYear) : boundary - 1
  };
}

/**
 * 裁剪指定分段的起止年份以消除重叠，返回新的分段数组（不修改入参）。
 * 两种调用方式：
 * - 显式区间：trimOverlappingSegmentEnd(segments, "seg-1", { startYear: 2020, endYear: 2023 })
 * - 重叠描述：trimOverlappingSegmentEnd(segments, overlap, { side: "head" | "tail" })
 * 裁剪后区间非法（startYear > endYear、非整数）或找不到目标分段时，原样返回拷贝。
 */
export function trimOverlappingSegmentEnd(segments = [], target, options = {}) {
  const list = cloneSegments(segments);

  let targetId;
  let startYear;
  let endYear;

  if (target && typeof target === "object") {
    const resolved = resolveOverlapTrimTarget(list, target, options.side || "head");
    if (!resolved) return list;
    targetId = resolved.segmentId;
    startYear = resolved.startYear;
    endYear = resolved.endYear;
  } else {
    targetId = typeof target === "string" ? target : null;
    startYear = toIntegerYear(options.startYear);
    endYear = toIntegerYear(options.endYear);
  }

  if (!targetId || !isValidYearRange(startYear, endYear)) {
    return list;
  }

  const index = list.findIndex((seg) => seg.id === targetId);
  if (index === -1) {
    return list;
  }

  list[index] = { ...list[index], startYear, endYear };
  return list;
}

function buildPartId(baseId, takenIds, splitYear) {
  const root = `${baseId}-part2`;
  if (!takenIds.has(root)) return root;
  const withYear = `${baseId}-split-${splitYear}`;
  if (!takenIds.has(withYear)) return withYear;

  let seq = 3;
  while (takenIds.has(`${baseId}-part${seq}`)) seq += 1;
  return `${baseId}-part${seq}`;
}

/**
 * 按切分年份把目标分段拆成两个连续子段，返回新的分段数组（不修改入参）。
 * 第一段 [startYear, splitYear - 1]，第二段 [splitYear, endYear]，继承原分段参数并分配新 id。
 * splitYear 必须落在 (startYear, endYear] 内，否则原样返回拷贝，不产生空段或倒置段。
 */
export function splitOverlappingSegment(segments = [], segmentId, splitYear) {
  const list = cloneSegments(segments);
  const year = toIntegerYear(splitYear);
  const index = segmentId ? list.findIndex((seg) => seg.id === segmentId) : -1;
  if (index === -1 || year === null) {
    return list;
  }

  const target = list[index];
  const startYear = toIntegerYear(target.startYear);
  const endYear = toIntegerYear(target.endYear);
  if (!isValidYearRange(startYear, endYear) || year <= startYear || year > endYear) {
    return list;
  }

  const takenIds = new Set(list.map((seg) => seg.id));
  const firstPart = { ...target, startYear, endYear: year - 1 };
  const secondPart = {
    ...target,
    id: buildPartId(String(target.id), takenIds, year),
    startYear: year,
    endYear
  };

  return [...list.slice(0, index), firstPart, secondPart, ...list.slice(index + 1)];
}
