/**
 * 告警展示层：把引擎输出的 warnings 拆分并渲染为 HTML 片段。
 * 纯字符串拼接，不依赖 DOM，便于在 node --test 中直接断言。
 */

/**
 * 将引擎输出的 warnings 拆分为：
 * - timelineNotices：时间段重叠 / 跨年缺口提醒
 * - otherWarnings：政策有效期、无效年份区间等常规告警（去重且不与 timelineNotices 重复）
 */
export function partitionCalculationAlerts(calcResult = {}) {
  const timelineNotices = Array.isArray(calcResult?.timelineIssues?.notices)
    ? [...calcResult.timelineIssues.notices]
    : [];

  const timelineSet = new Set(timelineNotices);
  const rawWarnings = Array.isArray(calcResult?.warnings) ? calcResult.warnings : [];

  const otherWarnings = [];
  const seenOther = new Set();

  for (const w of rawWarnings) {
    if (typeof w !== "string" || w.length === 0) continue;
    if (timelineSet.has(w) || seenOther.has(w)) continue;
    seenOther.add(w);
    otherWarnings.push(w);
  }

  return { timelineNotices, otherWarnings };
}

/**
 * 把文本里的“第 N 段”替换为可点击的分段定位按钮。
 */
export function linkifySegmentRefs(text) {
  return String(text).replace(
    /第\s*(\d+)\s*段/g,
    (_, num) =>
      `<button type="button" class="segment-jump-btn" data-segment-index="${num}" title="定位并高亮第 ${num} 段经历" aria-label="定位并高亮第 ${num} 段经历">第 ${num} 段</button>`
  );
}

function buildOverlapActionsHtml(overlap, segmentCount = 0, segments = []) {
  if (!overlap || typeof overlap !== "object") return "";
  const secondIdx = Number(overlap.secondSegment);
  const overlapEnd = Number(overlap.overlapEnd);
  if (!Number.isInteger(secondIdx) || secondIdx < 1 || !Number.isFinite(overlapEnd)) {
    return "";
  }

  const nextStartYear = overlapEnd + 1;
  const canDelete = segmentCount > 1;

  const firstIdx = Number(overlap.firstSegment);
  const overlapStart = Number(overlap.overlapStart);
  const prevSeg = Number.isInteger(firstIdx) && firstIdx >= 1 ? segments[firstIdx - 1] : undefined;
  const nextSeg = segments[secondIdx - 1];

  // 一键裁剪：把前序段尾巴收到重叠起点前一年，彻底消掉重叠且不制造缺口
  const trimmedEndYear = overlapStart - 1;
  const canTrim =
    Boolean(prevSeg?.id) &&
    Number.isFinite(trimmedEndYear) &&
    Number.isFinite(Number(prevSeg.startYear)) &&
    trimmedEndYear >= Number(prevSeg.startYear);

  // 一键拆分：把后段的"重叠头"单独切成一段，便于改规则或直接删除
  const splitYear = overlapEnd + 1;
  const canSplit =
    Boolean(nextSeg?.id) &&
    splitYear > Number(nextSeg.startYear) &&
    splitYear <= Number(nextSeg.endYear);

  return [
    '<span class="overlap-actions">',
    canTrim
      ? `<button type="button" class="overlap-action-btn" data-action="trim-end" data-segment-id="${escapeHtml(prevSeg.id)}" data-end-year="${trimmedEndYear}" title="将第 ${firstIdx} 段结束年份裁剪至 ${trimmedEndYear} 年以消除重叠">裁剪第 ${firstIdx} 段至 ${trimmedEndYear} 年</button>`
      : "",
    canSplit
      ? `<button type="button" class="overlap-action-btn" data-action="split-segment" data-segment-id="${escapeHtml(nextSeg.id)}" data-split-year="${splitYear}" title="在 ${splitYear} 年把第 ${secondIdx} 段拆成两段，重叠部分单独成段便于调整">在 ${splitYear} 年拆分第 ${secondIdx} 段</button>`
      : "",
    `<button type="button" class="overlap-action-btn" data-action="shift-start" data-second-segment="${secondIdx}" data-next-start="${nextStartYear}" title="将第 ${secondIdx} 段开始年份顺延至 ${nextStartYear} 年">顺延第 ${secondIdx} 段至 ${nextStartYear} 年</button>`,
    canDelete
      ? `<button type="button" class="overlap-action-btn danger" data-action="delete-second" data-second-segment="${secondIdx}" title="删除重叠的后一段（第 ${secondIdx} 段）">删除第 ${secondIdx} 段</button>`
      : "",
    "</span>"
  ].join("");
}

function buildGapActionsHtml(gap) {
  if (!gap || typeof gap !== "object") return "";
  const gapStart = Number(gap.gapStart);
  const gapEnd = Number(gap.gapEnd);
  if (!Number.isFinite(gapStart) || !Number.isFinite(gapEnd) || gapEnd < gapStart) {
    return "";
  }

  const firstSeg = Number(gap.firstSegment) || 1;
  const secondSeg = Number(gap.secondSegment) || 0;
  const yearLabel = gapStart === gapEnd ? `${gapStart} 年` : `${gapStart}-${gapEnd} 年`;

  return [
    '<span class="overlap-actions">',
    `<button type="button" class="overlap-action-btn" data-action="insert-gap-draft" data-gap-start="${gapStart}" data-gap-end="${gapEnd}" data-first-segment="${firstSeg}" data-second-segment="${secondSeg}" title="插入 ${yearLabel} 参保草稿分段">插入 ${yearLabel} 草稿分段</button>`,
    "</span>"
  ].join("");
}

/**
 * 生成时间轴提醒条与常规告警框的 HTML 片段。
 * 支持传入 overlaps / gaps 与 segmentCount，为重叠提示渲染快捷调整/删除按钮、为缺口提示渲染插入草稿按钮。
 */
export function buildAlertBoxesHtml({
  timelineNotices = [],
  otherWarnings = [],
  overlaps = [],
  gaps = [],
  segmentCount = 0,
  segments = []
} = {}) {
  const overlapList = Array.isArray(overlaps) ? overlaps : [];
  const gapList = Array.isArray(gaps) ? gaps : [];

  const timelineHtml = timelineNotices.length
    ? [
        '<div class="timeline-alert-box" role="alert">',
        '<div class="timeline-alert-title">参保时间轴提醒（重叠 / 缺口定位，点击分段编号可快速定位）</div>',
        "<ul>",
        ...timelineNotices.map((notice) => {
          const matchedOverlap = overlapList.find((ov) =>
            notice.includes(`在 ${ov.overlapStart}-${ov.overlapEnd} 年存在重叠`)
          );
          const matchedGap = gapList.find((g) =>
            notice.includes(`未覆盖区间（${g.gapStart}-${g.gapEnd} 年）`)
          );
          const actionsHtml =
            buildOverlapActionsHtml(
              matchedOverlap,
              segmentCount || (Array.isArray(segments) ? segments.length : 0),
              Array.isArray(segments) ? segments : []
            ) + buildGapActionsHtml(matchedGap);
          // 先转义再插按钮：提醒文案本身不含标签，但导入方案里的 id / 规则名等字段可能带
          // <、&、" 等字符，直接拼进 <li> 会变成活标签（存储型注入）。转义在前保证文本安全，
          // linkify 在后生成的 <button> 仍保持为标签。
          return `<li>${linkifySegmentRefs(escapeHtml(notice))}${actionsHtml}</li>`;
        }),
        "</ul>",
        "</div>"
      ].join("")
    : "";

  const warningsHtml = otherWarnings.length
    ? [
        '<div class="warning-box">',
        "<ul>",
        ...otherWarnings.map((w) => `<li>${linkifySegmentRefs(escapeHtml(w))}</li>`),
        "</ul>",
        "</div>"
      ].join("")
    : "";

  return { timelineHtml, warningsHtml };
}

function formatCountryYearsMeta(countries = {}) {
  const entries = Object.entries(countries || {});
  if (!entries.length) return "";
  return entries.map(([country, years]) => `${country}: ${years} 年`).join(" / ");
}

function renderAgreementCard(match) {
  const isExemption = match.mode === "exemption_only";
  const isNoTotalization = match.mode === "no_totalization";
  const badgeClass = isExemption
    ? "info"
    : isNoTotalization
      ? "muted"
      : match.eligibleByTotalization
        ? "ok"
        : "warn";
  const badgeText = isExemption
    ? "派驻免缴提示"
    : isNoTotalization
      ? "无总计协定"
      : match.eligibleByTotalization
        ? "协定资格达标"
        : "未达累计门槛";

  const countryMeta = formatCountryYearsMeta(match.countries);
  const combinedMeta =
    typeof match.combinedYears === "number" ? `累计年限：${match.combinedYears} 年` : "";
  const reqMeta =
    !isExemption &&
    !isNoTotalization &&
    match.requiredMinYears &&
    typeof match.requiredMinYears.combined === "number"
      ? `参考合计门槛：${match.requiredMinYears.combined} 年`
      : "";

  const metaItems = [countryMeta, combinedMeta, reqMeta].filter(Boolean);

  return [
    `<div class="totalization-card" data-agreement-id="${match.agreementId || ""}">`,
    '<div class="totalization-card-header">',
    `<span class="totalization-card-title">${match.name || match.agreementId || "双边协定"}</span>`,
    `<span class="totalization-badge ${badgeClass}">${badgeText}</span>`,
    "</div>",
    metaItems.length
      ? `<div class="totalization-meta">${metaItems.map((m) => `<span>${m}</span>`).join("")}</div>`
      : "",
    match.summary ? `<p class="totalization-note">${match.summary}</p>` : "",
    "</div>"
  ].join("");
}

/**
 * 将 totalization 评估结果渲染为结构化协定卡片列表 HTML。
 */
export function buildTotalizationHtml(totalization = {}) {
  const matches = Array.isArray(totalization?.matches) ? totalization.matches : [];
  if (matches.length > 0) {
    return `<div class="totalization-list">${matches.map(renderAgreementCard).join("")}</div>`;
  }

  if (typeof totalization?.summary === "string" && totalization.summary.trim().length > 0) {
    return [
      '<div class="totalization-list">',
      '<div class="totalization-card">',
      '<div class="totalization-card-header"><span class="totalization-card-title">社保协定提示</span></div>',
      `<p class="totalization-note">${totalization.summary}</p>`,
      "</div>",
      "</div>"
    ].join("");
  }

  return "";
}

function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    // 单引号不影响当前"双引号属性 + 文本节点"的用法，但属性一旦改成单引号包裹就会破口，
    // 顺手转义掉，避免后续改模板时留下隐患
    .replace(/'/g, "&#39;");
}

function formatOverrideSideHtml(label, sideInfo = {}) {
  const keys = Array.isArray(sideInfo?.appliedProfileKeys) ? sideInfo.appliedProfileKeys : [];
  const notes = Array.isArray(sideInfo?.notes) ? sideInfo.notes.filter(Boolean) : [];

  if (keys.length === 0 && notes.length === 0) {
    return `<li><strong>${label}：</strong>使用基准规则（无政策覆盖）</li>`;
  }

  const keyPart = keys.length > 0 ? `[${keys.map(escapeHtml).join(", ")}] ` : "";
  const notePart = notes.length > 0 ? notes.map(escapeHtml).join("；") : "已应用参数覆盖";
  return `<li><strong>${label}：</strong>${keyPart}${notePart}</li>`;
}

function buildLaborStartAgeDiffsHtml(diffs = []) {
  const list = Array.isArray(diffs) ? diffs.filter((d) => d && d.profileKey) : [];
  if (list.length === 0) return "";

  return [
    '<div class="comparison-labor-start-box">',
    '<p class="comparison-labor-start-title">国家/地区开始劳动年龄差异</p>',
    '<ul class="comparison-labor-start-list">',
    ...list.map((entry) => {
      const key = escapeHtml(entry.profileKey);
      // 展示用国名（comparison.js 已解析好），data-profile-key 仍保留机器键用于溯源
      const label = escapeHtml(entry.label || entry.profileKey);
      const a = Number.isFinite(Number(entry.planA)) ? `${Number(entry.planA)} 岁` : "未配置";
      const b = Number.isFinite(Number(entry.planB)) ? `${Number(entry.planB)} 岁` : "未配置";
      return `<li data-profile-key="${key}"><strong>${label}</strong>：方案 A ${a} → 方案 B ${b}</li>`;
    }),
    "</ul>",
    "</div>"
  ].join("");
}

/**
 * 将 buildComparisonDiff 输出渲染为对比区域的 HTML（摘要 + 双方政策覆盖说明 + 国别劳动起始年龄差异）。
 * 无摘要、无覆盖、无劳动年龄差异时返回空字符串，便于调用方直接 innerHTML 覆盖。
 */
export function buildComparisonDiffHtml(diff = {}) {
  if (!diff || typeof diff !== "object") return "";

  const summaryText = typeof diff.summary === "string" ? diff.summary.trim() : "";
  const overrideA = diff.policyOverrides?.A || {};
  const overrideB = diff.policyOverrides?.B || {};
  const hasOverrides =
    (Array.isArray(overrideA.notes) && overrideA.notes.length > 0) ||
    (Array.isArray(overrideB.notes) && overrideB.notes.length > 0) ||
    (Array.isArray(overrideA.appliedProfileKeys) && overrideA.appliedProfileKeys.length > 0) ||
    (Array.isArray(overrideB.appliedProfileKeys) && overrideB.appliedProfileKeys.length > 0);
  const laborHtml = buildLaborStartAgeDiffsHtml(diff.laborStartAgeDiffs);

  if (!summaryText && !hasOverrides && !laborHtml) return "";

  return [
    '<div class="comparison-diff-box" data-testid="comparison-diff-box">',
    summaryText ? `<p class="comparison-diff-summary">${escapeHtml(summaryText)}</p>` : "",
    '<ul class="comparison-override-list">',
    formatOverrideSideHtml("方案 A", overrideA),
    formatOverrideSideHtml("方案 B", overrideB),
    "</ul>",
    laborHtml,
    "</div>"
  ].join("");
}

