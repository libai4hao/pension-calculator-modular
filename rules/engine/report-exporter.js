import { buildComparisonDiff } from "./comparison.js";

const roundTwo = (value) => Number((Number(value) || 0).toFixed(2));

function summarizeTotalization(totalization) {
  if (!totalization || typeof totalization !== "object") {
    return { matches: [], summary: "", evaluations: [], notices: [] };
  }

  return {
    matches: Array.isArray(totalization.matches)
      ? totalization.matches.map((m) => ({
          ...m,
          countries: m?.countries ? { ...m.countries } : {},
          requiredMinYears: m?.requiredMinYears ? { ...m.requiredMinYears } : undefined
        }))
      : [],
    summary: typeof totalization.summary === "string" ? totalization.summary : "",
    evaluations: Array.isArray(totalization.evaluations)
      ? totalization.evaluations.map((e) => ({ ...e }))
      : [],
    notices: Array.isArray(totalization.notices) ? [...totalization.notices] : []
  };
}

function summarizePlanResult(plan = {}, result = {}) {
  const items = Array.isArray(result?.items) ? result.items : [];
  let engineMode = result?.engineMode;
  if (!engineMode) {
    engineMode = "legacy";
    for (const item of items) {
      if (item?.ledgerKey) {
        engineMode = "ledger";
        break;
      }
    }
  }

  return {
    name: plan?.name || "",
    engineMode,
    settings: plan?.settings && typeof plan.settings === "object" ? { ...plan.settings } : {},
    segments: Array.isArray(plan?.segments) ? plan.segments.map((s) => ({ ...s })) : [],
    metrics: {
      totalYears: Number(result?.totalYears) || 0,
      yearsToRetire: Number(result?.yearsToRetire) || 0,
      displayCurrency: result?.displayCurrency || plan?.settings?.displayCurrency || "CNY",
      totalDisplayMonthly: roundTwo(result?.totalDisplayMonthly),
      presentValueMonthly: roundTwo(result?.presentValueMonthly)
    },
    items: Array.isArray(result?.items)
      ? result.items.map((item) => ({
          ...item,
          nativeMonthly: roundTwo(item.nativeMonthly),
          displayMonthly:
            item.displayMonthly === null || item.displayMonthly === undefined
              ? null
              : roundTwo(item.displayMonthly)
        }))
      : [],
    warnings: Array.isArray(result?.warnings) ? [...result.warnings] : [],
    timelineIssues: {
      overlaps: Array.isArray(result?.timelineIssues?.overlaps)
        ? result.timelineIssues.overlaps.map((o) => ({ ...o }))
        : [],
      gaps: Array.isArray(result?.timelineIssues?.gaps)
        ? result.timelineIssues.gaps.map((g) => ({ ...g }))
        : [],
      notices: Array.isArray(result?.timelineIssues?.notices)
        ? [...result.timelineIssues.notices]
        : []
    },
    totalization: summarizeTotalization(result?.totalization)
  };
}

/**
 * 生成多方案对比 JSON 报告对象（同时用于文件导出与剪贴板复制）。
 * v2 起携带 `policyOverrides`（覆盖补丁本体）与 `baseConfigVersion`（当时的规则库版本），
 * 使模拟情景能被原样回放重算，而不只是留下 appliedOverrides 痕迹。
 */
export function buildComparisonReport({
  activePlanKey = "A",
  planA = {},
  planB = {},
  resultA = {},
  resultB = {},
  policyOverrides = {},
  baseConfigVersion = null,
  exportedAt = new Date().toISOString()
} = {}) {
  const normalizedActiveKey = activePlanKey === "B" ? "B" : "A";
  const diff = buildComparisonDiff(resultA, resultB);
  const overrides =
    policyOverrides && typeof policyOverrides === "object" && !Array.isArray(policyOverrides)
      ? JSON.parse(JSON.stringify(policyOverrides))
      : {};

  return {
    schema: "pension-calculator-comparison-report.v2",
    schemaVersion: 2,
    exportedAt,
    activePlanKey: normalizedActiveKey,
    // 规则库版本只作提示：版本不一致时导入端会警告，但仍允许按补丁回放
    baseConfigVersion: typeof baseConfigVersion === "string" ? baseConfigVersion : null,
    policyOverrides: overrides,
    diff,
    plans: {
      A: summarizePlanResult(planA, resultA),
      B: summarizePlanResult(planB, resultB)
    }
  };
}

/**
 * 序列化对比 JSON 报告文本。
 */
export function serializeComparisonReport(options = {}) {
  return JSON.stringify(buildComparisonReport(options), null, 2);
}
