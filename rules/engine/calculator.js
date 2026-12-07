import { resolvePolicyProfile, checkYearCoverage, detectTimelineIssues, partitionSegmentsByPolicyBoundaries, resolveLaborStartAge } from "./policy-resolver.js";
import { runStrategy } from "./strategies.js";
import { buildLedgers } from "./ledger.js";
import { isLedgerStrategySupported, runLedgerStrategy } from "./ledger-strategies.js";
import { evaluateTotalization } from "./totalization.js";

/**
 * 计算多段参保经历覆盖的年份并集（纯函数，不修改入参）。
 * 重叠或包含的区间只计一次：例如 2024-2028 与 2026-2030 的并集是 7 年，而不是 5+5=10 年。
 * 与协定累计口径无关——协定资格按国别累计年限单独判定（见 totalization.js）。
 */
export function countUnionYears(segments = []) {
  const ranges = (Array.isArray(segments) ? segments : [])
    .map((seg) => [Number(seg?.startYear), Number(seg?.endYear)])
    .filter(([start, end]) => Number.isInteger(start) && Number.isInteger(end) && end >= start)
    .sort((a, b) => a[0] - b[0] || a[1] - b[1]);

  let total = 0;
  let currentStart = null;
  let currentEnd = null;
  for (const [start, end] of ranges) {
    if (currentStart === null) {
      currentStart = start;
      currentEnd = end;
      continue;
    }
    if (start <= currentEnd + 1) {
      // 相邻（start === currentEnd + 1）也算连续覆盖，直接并进来
      currentEnd = Math.max(currentEnd, end);
    } else {
      total += currentEnd - currentStart + 1;
      currentStart = start;
      currentEnd = end;
    }
  }
  if (currentStart !== null) total += currentEnd - currentStart + 1;
  return total;
}

/**
 * 汇率表合并（纯函数，不修改入参）：以 baseRates 打底，overrideRates 覆盖局部币种。
 * 基准币种 CNY 恒为 1；非法值（非数字 / ≤0 / NaN）一律视为"未提供"，交给上层降级。
 */
export function mergeRatesToCNY(baseRates = {}, overrideRates = {}) {
  const merged = { ...baseRates, ...overrideRates };
  const cleaned = { CNY: 1 };
  for (const [currency, rate] of Object.entries(merged)) {
    if (currency === "CNY") continue; // 基准币种恒为 1
    const numeric = Number(rate);
    if (Number.isFinite(numeric) && numeric > 0) {
      cleaned[currency] = numeric;
    }
  }
  return cleaned;
}

export function convertCurrency(amount, fromCurr, toCurr, ratesToCNY) {
  if (fromCurr === toCurr) return amount;
  const fromRate = Number(ratesToCNY?.[fromCurr]);
  const toRate = Number(ratesToCNY?.[toCurr]);
  // 缺汇率或非法汇率不再静默按 1:1 处理——那样会给出一个看似正常却完全错误的数字
  if (!Number.isFinite(fromRate) || fromRate <= 0) return null;
  if (!Number.isFinite(toRate) || toRate <= 0) return null;
  const inCNY = amount * fromRate;
  return inCNY / toRate;
}

function readRate(currency, ratesToCNY) {
  const rate = Number(ratesToCNY?.[currency]);
  return Number.isFinite(rate) && rate > 0 ? rate : null;
}

/**
 * 准备参与测算的分段列表（纯函数，不修改入参）。
 * 每个分段都会补上 sourceSegmentId（指回原始分段），便于 UI 标注"这几段来自同一段经历"。
 * autoSplitByPolicy 默认 false：切分会重置各段的工资增长与记账复利，进而改变测算金额，
 * 详见 README「已知限制」；显式开启后才按政策生效年份切分。
 */
export function prepareCalculationSegments(segments = [], policyConfig, { autoSplitByPolicy = false } = {}) {
  if (!Array.isArray(segments) || segments.length === 0) {
    return [];
  }

  const normalized = segments.map((seg) => ({
    ...seg,
    sourceSegmentId: seg?.sourceSegmentId ?? seg?.id ?? null
  }));

  if (!autoSplitByPolicy || !policyConfig) {
    return normalized;
  }

  return partitionSegmentsByPolicyBoundaries(normalized, policyConfig);
}

export function calculatePensionPlan({
  segments,
  policyConfig,
  currentAge,
  retireAge,
  inflationRatePercent,
  displayCurrency,
  ratesToCNY,
  autoSplitByPolicy = false,
  currentYear = null,
  laborStartAge = null,
  engineMode = "legacy"
}) {
  if (engineMode !== "legacy" && engineMode !== "ledger") {
    throw new TypeError(`未知的 engineMode: ${engineMode}（可选 legacy / ledger）`);
  }

  const profiles = policyConfig.profiles || {};
  const divisorMap = policyConfig.divisorByRetireAge || {};
  // 汇率先归一：非法值（0 / 负数 / NaN / 字符串垃圾）视为未提供，避免静默按 1:1 折算
  const effectiveRates = mergeRatesToCNY({}, ratesToCNY);

  const workingSegments = prepareCalculationSegments(segments, policyConfig, { autoSplitByPolicy });

  // 出生年份只在调用方给出 currentYear 时才可确定；缺省时不做劳动起始年校验（避免用本机时钟引入不确定性）
  const numericCurrentAge = Number(currentAge);
  const numericCurrentYear = Number(currentYear);
  const hasCurrentYear =
    currentYear !== null && currentYear !== undefined && currentYear !== "" && Number.isInteger(numericCurrentYear);
  const birthYear = hasCurrentYear && Number.isFinite(numericCurrentAge) ? numericCurrentYear - numericCurrentAge : null;

  if (engineMode === "ledger") {
    return calculatePensionPlanWithLedgers({
      workingSegments,
      policyConfig,
      profiles,
      divisorMap,
      effectiveRates,
      displayCurrency,
      retireAge,
      currentAge,
      inflationRatePercent,
      laborStartAge,
      birthYear
    });
  }

  let totalYearsSum = 0;
  let totalDisplayMonthly = 0;
  const warnings = [];
  const laborStartAgeIssues = [];
  const laborBoundaryWarnedProfiles = new Set();

  const items = workingSegments.map((seg, index) => {
    const profile = resolvePolicyProfile(seg.profileKey, profiles);
    const coverage = checkYearCoverage(seg.startYear, seg.endYear, profile);
    if (coverage.warning) {
      warnings.push(`第 ${index + 1} 段：${coverage.warning}`);
    }

    const result = profile
      ? runStrategy(profile.strategyId, seg, profile, { retireAge, divisorMap })
      : { years: 0, monthly: 0 };

    const nativeCurrency = profile ? profile.currency : "CNY";
    const needsConversion = nativeCurrency !== displayCurrency;
    const missingRateCurrency = needsConversion
      ? !readRate(nativeCurrency, effectiveRates)
        ? nativeCurrency
        : !readRate(displayCurrency, effectiveRates)
          ? displayCurrency
          : null
      : null;

    const convertedMonthly = missingRateCurrency
      ? null
      : convertCurrency(result.monthly, nativeCurrency, displayCurrency, effectiveRates);

    if (missingRateCurrency) {
      warnings.push(
        `第 ${index + 1} 段：缺少 ${missingRateCurrency} 币种汇率，该段未计入合计（原币金额 ${result.monthly.toFixed(2)} ${nativeCurrency}）。`
      );
    }

    totalYearsSum += result.years;
    if (convertedMonthly !== null) {
      totalDisplayMonthly += convertedMonthly;
    }

    // 劳动起始年龄：按 分段 → profile → 国别 → 全局默认 → 18 的顺序解析，只做校验与标注，不裁剪参保年限
    const labor = resolveLaborStartAge(seg, policyConfig, { planLaborStartAge: laborStartAge });
    const laborStartYear = birthYear === null ? null : birthYear + labor.laborStartAge;
    const startsBeforeLaborAge =
      laborStartYear !== null && Number.isFinite(Number(seg.startYear)) && Number(seg.startYear) < laborStartYear;

    // 规则自检：劳动起始年不早于退休年时，该 profile 的缴费窗口为空，单独提示一次（不逐段刷屏）
    const retireYear = birthYear === null ? null : birthYear + (Number(retireAge) || 60);
    if (
      laborStartYear !== null &&
      retireYear !== null &&
      laborStartYear >= retireYear &&
      !laborBoundaryWarnedProfiles.has(seg.profileKey)
    ) {
      laborBoundaryWarnedProfiles.add(seg.profileKey);
      warnings.push(
        `规则自检：${seg.profileKey} 的劳动起始年龄 ${labor.laborStartAge} 岁不早于退休年龄 ${Number(retireAge) || 60} 岁（起算年 ${laborStartYear} ≥ 退休年 ${retireYear}），缴费窗口为空，请检查规则配置。`
      );
    }

    if (startsBeforeLaborAge) {
      const message = `第 ${index + 1} 段：起始年 ${seg.startYear} 早于该国劳动起始年 ${laborStartYear}（出生年 ${birthYear} + 劳动起始年龄 ${labor.laborStartAge}），年限仍按原区间计入，未做裁剪。`;
      warnings.push(message);
      laborStartAgeIssues.push({
        index: index + 1,
        sourceSegmentId: seg.sourceSegmentId ?? null,
        profileKey: seg.profileKey,
        laborStartAge: labor.laborStartAge,
        laborStartAgeSource: labor.source,
        laborStartYear,
        startYear: Number(seg.startYear),
        message
      });
    }

    return {
      index: index + 1,
      profileKey: seg.profileKey,
      sourceSegmentId: seg.sourceSegmentId ?? null,
      splitFromPolicyYear: seg.splitFromPolicyYear ?? null,
      startYear: seg.startYear,
      endYear: seg.endYear,
      country: profile ? profile.country : null,
      region: profile ? profile.region : "未知地区",
      policyLabel: profile ? profile.label : seg.profileKey,
      currency: nativeCurrency,
      years: result.years,
      nativeMonthly: result.monthly,
      displayMonthly: convertedMonthly,
      // 政策情景覆盖痕迹（applyPolicyOverrides 写入 profile），供对比报告标注模拟口径
      appliedOverrides: Array.isArray(profile?.appliedOverrides)
        ? profile.appliedOverrides.map((entry) => ({ ...entry, fields: [...(entry?.fields || [])] }))
        : [],
      laborStartAge: labor.laborStartAge,
      laborStartAgeSource: labor.source,
      laborStartYear
    };
  });

  const timelineIssues = detectTimelineIssues(workingSegments);
  warnings.push(...timelineIssues.notices);

  // 参保总年限按年份并集去重：重叠/包含的区间只计一次，避免同一年被两段各算一遍。
  // totalYearsSum 保留"逐段直接相加"的口径，仅用于对照排查，不参与任何展示。
  const totalYears = countUnionYears(workingSegments);

  const yearsToRetire = Math.max(0, (Number(retireAge) || 60) - (Number(currentAge) || 35));
  const inflation = (Number(inflationRatePercent) || 0) / 100;
  const presentValueMonthly = totalDisplayMonthly / Math.pow(1 + inflation, yearsToRetire);
  const totalization = evaluateTotalization(items);

  return {
    items,
    workingSegments,
    totalYears,
    totalYearsSum,
    totalDisplayMonthly,
    presentValueMonthly,
    yearsToRetire,
    displayCurrency,
    warnings,
    timelineIssues,
    totalization,
    birthYear,
    laborStartAgeIssues
  };
}

/**
 * 账本模式（D1 阶段二，PR2）：每个账本只算一次。
 * CN/US 走 `ledger-strategies.js`；尚未迁移的制度回退到 legacy 逐段策略，
 * 这样默认方案（CN + SG + DE）在 ledger 模式下仍可运行，金额也与 legacy 一致。
 */
export function calculatePensionPlanWithLedgers({
  workingSegments = [],
  policyConfig,
  profiles = policyConfig?.profiles ?? {},
  divisorMap = policyConfig?.divisorByRetireAge ?? {},
  effectiveRates = {},
  displayCurrency,
  retireAge,
  currentAge,
  inflationRatePercent,
  laborStartAge = null,
  birthYear = null
} = {}) {
  const buildResult = buildLedgers(workingSegments, policyConfig);
  const warnings = buildResult.warnings.map((warning) => warning.message);
  const ledgerWarnings = [...buildResult.warnings];

  const segmentById = new Map();
  const segmentIndexById = new Map();
  for (const [segmentIndex, segment] of workingSegments.entries()) {
    if (segment?.sourceSegmentId !== null && segment?.sourceSegmentId !== undefined) {
      segmentById.set(segment.sourceSegmentId, segment);
      segmentIndexById.set(segment.sourceSegmentId, segmentIndex + 1);
    }
  }

  const items = [];
  const ledgerQualifications = [];
  let totalYearsSum = 0;
  let totalDisplayMonthly = 0;
  let index = 0;

  const convert = (amount, currency, label) => {
    if (currency === displayCurrency) return amount;
    const missingCurrency = !readRate(currency, effectiveRates)
      ? currency
      : !readRate(displayCurrency, effectiveRates)
        ? displayCurrency
        : null;
    if (missingCurrency) {
      warnings.push(`${label}：缺少 ${missingCurrency} 币种汇率，该账本未计入合计（原币金额 ${amount.toFixed(2)} ${currency}）。`);
      return null;
    }
    return convertCurrency(amount, currency, displayCurrency, effectiveRates);
  };

  for (const ledger of buildResult.ledgers) {
    for (const warning of ledger.warnings) {
      ledgerWarnings.push({ ...warning, ledgerKey: ledger.key });
      warnings.push(`${ledger.regionLabel ?? ledger.key}：${warning.message}`);
    }

    const primaryProfile = profiles[ledger.primaryProfileKey] ?? {};

    if (isLedgerStrategySupported(ledger.schemeId)) {
      const result = runLedgerStrategy(ledger.schemeId, ledger, {
        retireAge,
        divisorMap,
        profiles
      });
      index += 1;

      const nativeCurrency = ledger.currency ?? primaryProfile.currency ?? "CNY";
      const convertedMonthly = convert(result.monthly, nativeCurrency, `账本 ${ledger.regionLabel ?? ledger.key}`);
      const firstSegment = segmentById.get(ledger.sourceSegmentIds?.[0]);
      const labor = resolveLaborStartAge(
        firstSegment ?? { profileKey: ledger.primaryProfileKey },
        policyConfig,
        { planLaborStartAge: laborStartAge }
      );
      const laborStartYear = birthYear === null ? null : birthYear + labor.laborStartAge;

      items.push({
        index,
        profileKey: ledger.primaryProfileKey,
        ledgerKey: ledger.key,
        sourceSegmentId: ledger.sourceSegmentIds?.[0] ?? null,
        sourceSegmentIds: [...(ledger.sourceSegmentIds ?? [])],
        splitFromPolicyYear: null,
        startYear: ledger.careerStartYear,
        endYear: ledger.lastYear,
        country: ledger.country,
        region: ledger.regionLabel ?? primaryProfile.region ?? "未知地区",
        regionGroup: ledger.regionGroup,
        policyLabel: primaryProfile.label ?? ledger.primaryProfileKey,
        currency: nativeCurrency,
        years: result.years,
        nativeMonthly: result.monthly,
        displayMonthly: convertedMonthly,
        appliedOverrides: Array.isArray(ledger.appliedOverrides)
          ? ledger.appliedOverrides.map((entry) => ({ ...entry, fields: [...(entry?.fields || [])] }))
          : [],
        laborStartAge: labor.laborStartAge,
        laborStartAgeSource: labor.source,
        laborStartYear,
        diagnostics: result.diagnostics ?? [],
        qualification: result.qualification ?? null
      });

      totalYearsSum += result.years;
      if (convertedMonthly !== null) totalDisplayMonthly += convertedMonthly;

      ledgerQualifications.push({
        ledgerKey: ledger.key,
        country: ledger.country,
        regionGroup: ledger.regionGroup,
        regionLabel: ledger.regionLabel,
        currency: nativeCurrency,
        years: result.years,
        minYears: result.qualification?.minYears ?? null,
        qualified: result.qualification?.qualified ?? null,
        nativeMonthly: result.monthly,
        displayMonthly: convertedMonthly,
        supported: true
      });
      continue;
    }

    // 未迁移制度：按来源分段回退到 legacy，保证金额与旧路径一致。
    let fallbackYears = 0;
    let fallbackNativeMonthly = 0;
    let fallbackDisplayMonthly = 0;
    let fallbackConvertedAll = true;
    for (const segmentId of ledger.sourceSegmentIds ?? []) {
      const segment = segmentById.get(segmentId);
      if (!segment) continue;

      const profile = resolvePolicyProfile(segment.profileKey, profiles);
      index += 1;
      const originalIndex = segmentIndexById.get(segmentId) ?? index;
      const result = profile
        ? runStrategy(profile.strategyId, segment, profile, { retireAge, divisorMap })
        : { years: 0, monthly: 0 };
      const nativeCurrency = profile ? profile.currency : "CNY";
      const convertedMonthly = convert(result.monthly, nativeCurrency, `第 ${originalIndex} 段`);
      const labor = resolveLaborStartAge(segment, policyConfig, { planLaborStartAge: laborStartAge });
      const laborStartYear = birthYear === null ? null : birthYear + labor.laborStartAge;

      items.push({
        index,
        profileKey: segment.profileKey,
        ledgerKey: ledger.key,
        sourceSegmentId: segment.sourceSegmentId ?? null,
        sourceSegmentIds: [segment.sourceSegmentId].filter((value) => value !== null && value !== undefined),
        splitFromPolicyYear: segment.splitFromPolicyYear ?? null,
        startYear: segment.startYear,
        endYear: segment.endYear,
        country: profile ? profile.country : null,
        region: profile ? profile.region : "未知地区",
        regionGroup: ledger.regionGroup,
        policyLabel: profile ? profile.label : segment.profileKey,
        currency: nativeCurrency,
        years: result.years,
        nativeMonthly: result.monthly,
        displayMonthly: convertedMonthly,
        appliedOverrides: Array.isArray(profile?.appliedOverrides)
          ? profile.appliedOverrides.map((entry) => ({ ...entry, fields: [...(entry?.fields || [])] }))
          : [],
        laborStartAge: labor.laborStartAge,
        laborStartAgeSource: labor.source,
        laborStartYear,
        diagnostics: [],
        qualification: null
      });

      fallbackYears += result.years;
      fallbackNativeMonthly += result.monthly;
      if (convertedMonthly === null) {
        fallbackConvertedAll = false;
      } else {
        fallbackDisplayMonthly += convertedMonthly;
      }
      totalYearsSum += result.years;
      if (convertedMonthly !== null) totalDisplayMonthly += convertedMonthly;
    }

    ledgerQualifications.push({
      ledgerKey: ledger.key,
      country: ledger.country,
      regionGroup: ledger.regionGroup,
      regionLabel: ledger.regionLabel,
      currency: ledger.currency,
      years: fallbackYears,
      minYears: null,
      qualified: null,
      nativeMonthly: fallbackNativeMonthly,
      displayMonthly: fallbackConvertedAll ? fallbackDisplayMonthly : null,
      supported: false
    });
  }

  // 劳动起始年校验：账本模式下仍按原始分段逐条检查，避免多段账本只校验首段。
  const laborStartAgeIssues = [];
  const laborBoundaryWarnedProfiles = new Set();
  for (const [segmentIndex, segment] of workingSegments.entries()) {
    const labor = resolveLaborStartAge(segment, policyConfig, { planLaborStartAge: laborStartAge });
    const laborStartYear = birthYear === null ? null : birthYear + labor.laborStartAge;
    const startsBeforeLaborAge =
      laborStartYear !== null && Number.isFinite(Number(segment.startYear)) && Number(segment.startYear) < laborStartYear;

    const retireYear = birthYear === null ? null : birthYear + (Number(retireAge) || 60);
    if (
      laborStartYear !== null &&
      retireYear !== null &&
      laborStartYear >= retireYear &&
      !laborBoundaryWarnedProfiles.has(segment.profileKey)
    ) {
      laborBoundaryWarnedProfiles.add(segment.profileKey);
      warnings.push(
        `规则自检：${segment.profileKey} 的劳动起始年龄 ${labor.laborStartAge} 岁不早于退休年龄 ${Number(retireAge) || 60} 岁（起算年 ${laborStartYear} ≥ 退休年 ${retireYear}），缴费窗口为空，请检查规则配置。`
      );
    }

    if (startsBeforeLaborAge) {
      const message = `第 ${segmentIndex + 1} 段：起始年 ${segment.startYear} 早于该国劳动起始年 ${laborStartYear}（出生年 ${birthYear} + 劳动起始年龄 ${labor.laborStartAge}），年限仍按原区间计入，未做裁剪。`;
      warnings.push(message);
      laborStartAgeIssues.push({
        index: segmentIndex + 1,
        sourceSegmentId: segment.sourceSegmentId ?? null,
        profileKey: segment.profileKey,
        laborStartAge: labor.laborStartAge,
        laborStartAgeSource: labor.source,
        laborStartYear,
        startYear: Number(segment.startYear),
        message
      });
    }
  }

  // CN 按城市分账的边界提示：国家汇总年限不能当作任一城市的门槛结论。
  const cnLedgers = ledgerQualifications.filter((entry) => entry.country === "CN" && entry.supported);
  if (cnLedgers.length > 1) {
    const totalCnYears = Math.round(cnLedgers.reduce((sum, entry) => sum + entry.years, 0) * 100) / 100;
    const minYears = cnLedgers.find((entry) => Number.isFinite(entry.minYears))?.minYears ?? 15;
    warnings.push(
      `CN 按城市分账：${cnLedgers.map((entry) => `${entry.regionLabel} ${entry.years} 年`).join("、")}；全国合计 ${totalCnYears} 年不代表任一城市达到单城门槛（${minYears} 年），跨城不合并、不互认。`
    );
  }
  for (const entry of cnLedgers) {
    if (entry.qualified === false) {
      warnings.push(
        `CN 账本（${entry.regionLabel}）：账本 ${entry.years} 年，未达单城 ${entry.minYears} 年门槛；金额仍按公式给出，资格结论以逐城为准。`
      );
    }
  }

  const totalYears = countUnionYears(workingSegments);
  const yearsToRetire = Math.max(0, (Number(retireAge) || 60) - (Number(currentAge) || 35));
  const inflation = (Number(inflationRatePercent) || 0) / 100;
  const presentValueMonthly = totalDisplayMonthly / Math.pow(1 + inflation, yearsToRetire);

  return {
    items,
    workingSegments,
    totalYears,
    totalYearsSum,
    totalDisplayMonthly,
    presentValueMonthly,
    yearsToRetire,
    displayCurrency,
    warnings,
    timelineIssues: detectTimelineIssues(workingSegments),
    totalization: evaluateTotalization(items),
    birthYear,
    laborStartAgeIssues,
    engineMode: "ledger",
    ledgerQualifications,
    ledgerWarnings
  };
}



