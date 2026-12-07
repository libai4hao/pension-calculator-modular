/**
 * 年度缴费账本（D1 两阶段重构的“阶段一”）。
 *
 * 这个模块只做“把分段展开成年度记录、按账本聚合”，不计算养老金、不读写 DOM。
 * 阶段二的策略后续会消费 Ledger；在此之前，这个模块不接入 calculatePensionPlan。
 *
 * 关键口径（2026-12-07 已确认）：
 * - 账本键 = country | schemeId | regionGroup；
 * - CN 的 regionGroup 是城市代码（CN_SH / CN_BJ / CN_GZ / CN_SZ），按城市分账；
 * - SG 的 regionGroup 是国家（BRS/FRS/ERS 是情景档位，不拆账本）；
 * - 同一账本同一年：月数上限 12，年收入求和，月收入按月数加权平均。
 */

const MONTHS_PER_YEAR = 12;
const CN_CITY_PROFILE_PATTERN = /_\d{4}$/;

/** 四舍五入到 2 位，统一金额/年限的浮点尾差 */
function round2(value) {
  return Math.round(value * 100) / 100;
}

/**
 * 取账本分组用的 regionGroup。
 * - 优先使用 profile 上显式配置的 regionGroup；
 * - CN 回退到 profileKey 去掉年份后缀（CN_SH_2026 -> CN_SH），避免用展示文案做键；
 * - 其他国家回退到 country（JP 的东京/全国、SG 的 BRS/FRS/ERS 都不拆账本）。
 */
export function getRegionGroup(profile, profileKey = profile?.profileKey) {
  if (!profile) return null;
  if (profile.regionGroup) return profile.regionGroup;
  if (profile.country === "CN" && profileKey) {
    return String(profileKey).replace(CN_CITY_PROFILE_PATTERN, "");
  }
  return profile.country ?? null;
}

/**
 * 按年度解析应使用的政策档案（纯函数）。
 * 先在同一 country + schemeId + regionGroup 的候选里找；优先保留分段自己的 profileKey，
 * 这样 JP 东京档、SG 的 BRS/FRS/ERS 档位不会因为“取最新”被串档。
 *
 * @returns {{ key: string|null, profile: object, warning: string|null }}
 */
export function resolveProfileForYear(profile, year, policyConfig, options = {}) {
  const profileKey = options.profileKey ?? profile?.profileKey ?? null;
  const regionGroup = options.regionGroup ?? getRegionGroup(profile, profileKey);
  const profiles = policyConfig?.profiles ?? {};

  const candidates = Object.entries(profiles).filter(([key, candidate]) => {
    if (!candidate || !profile) return false;
    return candidate.country === profile.country
      && candidate.strategyId === profile.strategyId
      && getRegionGroup(candidate, key) === regionGroup
      && Number(candidate.effectiveFromYear) <= year
      && year <= Number(candidate.effectiveToYear);
  });

  if (profileKey) {
    const preferred = candidates.find(([key]) => key === profileKey);
    if (preferred) {
      return { key: preferred[0], profile: preferred[1], warning: null };
    }
  }

  if (candidates.length > 0) {
    candidates.sort((a, b) => Number(b[1].effectiveFromYear) - Number(a[1].effectiveFromYear));
    return {
      key: candidates[0][0],
      profile: candidates[0][1],
      warning: candidates.length > 1
        ? `同一年度命中 ${candidates.length} 个规则档案，已取生效年份最新的 ${candidates[0][0]}`
        : null
    };
  }

  return {
    key: profileKey,
    profile,
    warning: `年份 ${year} 超出 ${profileKey ?? "当前档案"} 的政策区间，沿用该档案`
  };
}

/**
 * 把一段连续经历按指定年份拆成两段，并让后一段的起薪按原增长率续算。
 * 这是“切分不变性”的输入辅助：直接用相同起薪拆段等于降薪，不能拿来证明引擎错误。
 *
 * @param {object} segment 原分段（monthlySalary 是 startYear 年的月收入）
 * @param {number} splitYear 新一段的起始年，必须满足 startYear < splitYear <= endYear
 * @returns {[object, object]}
 */
export function splitSegmentPreservingSalaryPath(segment, splitYear) {
  const startYear = Number(segment?.startYear);
  const endYear = Number(segment?.endYear);
  const monthlySalary = Number(segment?.monthlySalary);
  const growthRate = Number(segment?.wageGrowthRate ?? 0);

  if (!Number.isInteger(startYear) || !Number.isInteger(endYear) || endYear < startYear) {
    throw new TypeError("splitSegmentPreservingSalaryPath：分段起止年份无效");
  }
  if (!Number.isInteger(splitYear) || splitYear <= startYear || splitYear > endYear) {
    throw new RangeError("splitSegmentPreservingSalaryPath：splitYear 必须满足 startYear < splitYear <= endYear");
  }
  if (!Number.isFinite(monthlySalary) || !Number.isFinite(growthRate)) {
    throw new TypeError("splitSegmentPreservingSalaryPath：月收入或工资增长率无效");
  }

  const part1 = { ...segment, endYear: splitYear - 1 };
  const part2 = {
    ...segment,
    startYear: splitYear,
    monthlySalary: round2(monthlySalary * Math.pow(1 + growthRate / 100, splitYear - startYear))
  };
  return [part1, part2];
}

function normalizeYear(value) {
  const year = Number(value);
  return Number.isInteger(year) ? year : null;
}

function uniquePush(list, value) {
  if (value !== null && value !== undefined && !list.includes(value)) {
    list.push(value);
  }
}

/**
 * 构建年度账本（纯函数，不修改入参）。
 *
 * @param {Array<object>} segments 分段列表；每段至少含 profileKey/startYear/endYear/monthlySalary
 * @param {object} policyConfig 规则配置（profiles 为 profileKey -> profile）
 * @param {object} [options]
 * @returns {{ ledgers: Array<object>, warnings: Array<object> }}
 */
export function buildLedgers(segments = [], policyConfig, options = {}) {
  const globalWarnings = [];
  const profiles = policyConfig?.profiles ?? {};
  const list = Array.isArray(segments) ? segments : [];
  const entries = [];

  for (const segment of list) {
    if (!segment) continue;

    const startYear = normalizeYear(segment.startYear);
    const endYear = normalizeYear(segment.endYear);
    const segmentId = segment.sourceSegmentId ?? segment.id ?? null;

    if (startYear === null || endYear === null || endYear < startYear) {
      globalWarnings.push({
        code: "INVALID_SEGMENT",
        segmentId,
        message: "分段起止年份无效，已跳过"
      });
      continue;
    }

    const profileKey = segment.profileKey;
    const profile = profiles[profileKey];
    if (!profile) {
      globalWarnings.push({
        code: "UNKNOWN_PROFILE",
        segmentId,
        profileKey: profileKey ?? null,
        message: `未知的规则档案 ${profileKey ?? "(空)"}，已跳过`
      });
      continue;
    }

    const regionGroup = getRegionGroup(profile, profileKey);
    const currency = profile.currency;
    const growthRate = Number(segment.wageGrowthRate ?? 0);
    const monthlySalary = Number(segment.monthlySalary);

    if (!Number.isFinite(monthlySalary) || !Number.isFinite(growthRate)) {
      globalWarnings.push({
        code: "INVALID_SEGMENT",
        segmentId,
        message: "月收入或工资增长率不是有限数，已跳过"
      });
      continue;
    }

    const fallbackYears = [];
    for (let year = startYear; year <= endYear; year += 1) {
      const resolved = resolveProfileForYear(profile, year, policyConfig, {
        profileKey,
        regionGroup
      });
      if (resolved.warning) fallbackYears.push(year);

      const monthlyEarnings = monthlySalary * Math.pow(1 + growthRate / 100, year - startYear);
      entries.push({
        year,
        country: profile.country,
        schemeId: profile.strategyId,
        regionGroup,
        regionLabel: profile.region ?? null,
        currency: resolved.profile?.currency ?? currency,
        monthlyEarnings,
        months: MONTHS_PER_YEAR,
        wageGrowthRate: growthRate,
        paramProfileKey: resolved.key,
        sourceSegmentId: segmentId
      });
    }

    if (fallbackYears.length > 0) {
      globalWarnings.push({
        code: "POLICY_YEAR_FALLBACK",
        segmentId,
        profileKey,
        years: fallbackYears,
        message: `分段 ${startYear}-${endYear} 有 ${fallbackYears.length} 个年份超出政策区间，已沿用 ${profileKey}`
      });
    }
  }

  // 先按 country + schemeId + regionGroup + year 合并年度子记录
  const buckets = new Map();
  for (const entry of entries) {
    const bucketKey = `${entry.country}|${entry.schemeId}|${entry.regionGroup}|${entry.year}`;
    if (!buckets.has(bucketKey)) {
      buckets.set(bucketKey, { key: bucketKey, entries: [] });
    }
    buckets.get(bucketKey).entries.push(entry);
  }

  const records = [];
  for (const bucket of buckets.values()) {
    const first = bucket.entries[0];
    const currencies = new Set(bucket.entries.map((entry) => entry.currency));
    if (currencies.size > 1) {
      throw new Error(
        `同一账本 ${first.country}|${first.schemeId}|${first.regionGroup} 的币种不一致：${[...currencies].join(" / ")}`
      );
    }

    const rawMonths = bucket.entries.reduce((sum, entry) => sum + entry.months, 0);
    const months = Math.min(MONTHS_PER_YEAR, rawMonths);
    const weightedMonthly = rawMonths > 0
      ? bucket.entries.reduce((sum, entry) => sum + entry.monthlyEarnings * entry.months, 0) / rawMonths
      : 0;
    const annualEarnings = bucket.entries.reduce(
      (sum, entry) => sum + entry.monthlyEarnings * entry.months,
      0
    );
    const dominant = bucket.entries.reduce(
      (best, entry) => (entry.months > best.months ? entry : best),
      bucket.entries[0]
    );

    const sourceSegmentIds = [];
    for (const entry of bucket.entries) uniquePush(sourceSegmentIds, entry.sourceSegmentId);

    const warnings = [];
    if (rawMonths > MONTHS_PER_YEAR) {
      warnings.push({
        code: "SAME_YEAR_OVERLAP",
        year: first.year,
        rawMonths,
        message: `同账本 ${first.year} 年缴费月数 ${rawMonths} 超过 12，已按 12 计`
      });
    }

    records.push({
      year: first.year,
      country: first.country,
      schemeId: first.schemeId,
      regionGroup: first.regionGroup,
      regionLabel: first.regionLabel,
      currency: first.currency,
      months,
      rawMonths,
      monthlyEarnings: weightedMonthly,
      annualEarnings,
      wageGrowthRate: dominant.wageGrowthRate,
      paramProfileKey: dominant.paramProfileKey,
      entries: bucket.entries.map((entry) => ({ ...entry })),
      sourceSegmentIds,
      warnings
    });
  }

  records.sort((a, b) => a.year - b.year);

  // 再按账本键聚合
  const ledgerMap = new Map();
  for (const record of records) {
    const ledgerKey = `${record.country}|${record.schemeId}|${record.regionGroup}`;
    if (!ledgerMap.has(ledgerKey)) {
      ledgerMap.set(ledgerKey, {
        key: ledgerKey,
        country: record.country,
        schemeId: record.schemeId,
        regionGroup: record.regionGroup,
        regionLabel: record.regionLabel,
        currency: record.currency,
        years: []
      });
    }
    ledgerMap.get(ledgerKey).years.push(record);
  }

  const ledgers = [];
  for (const ledger of ledgerMap.values()) {
    ledger.years.sort((a, b) => a.year - b.year);

    const totalMonths = ledger.years.reduce((sum, record) => sum + record.months, 0);
    const profileMonths = new Map();
    const sourceSegmentIds = [];
    const appliedOverrides = [];
    const seenOverrides = new Set();

    for (const record of ledger.years) {
      profileMonths.set(
        record.paramProfileKey,
        (profileMonths.get(record.paramProfileKey) ?? 0) + record.months
      );
      for (const segmentId of record.sourceSegmentIds) uniquePush(sourceSegmentIds, segmentId);
      for (const applied of profiles[record.paramProfileKey]?.appliedOverrides ?? []) {
        const signature = JSON.stringify(applied);
        if (!seenOverrides.has(signature)) {
          seenOverrides.add(signature);
          appliedOverrides.push(applied);
        }
      }
    }

    const primaryProfileKey = [...profileMonths.entries()]
      .sort((a, b) => b[1] - a[1] || String(a[0]).localeCompare(String(b[0])))[0]?.[0] ?? null;
    const primaryProfile = profiles[primaryProfileKey] ?? {};

    const warnings = [];
    for (const record of ledger.years) warnings.push(...record.warnings);

    if (ledger.country === "SG") {
      const tiers = new Set(
        [...profileMonths.keys()]
          .map((key) => Number(profiles[key]?.params?.targetRetirementSum))
          .filter((value) => Number.isFinite(value))
      );
      if (tiers.size > 1) {
        warnings.push({
          code: "SG_TIER_CONFLICT",
          message: `同一 SG 账本混用了多个 CPF 档位（${[...tiers].join(" / ")}），已取缴费月数最多的档位 ${primaryProfileKey}`
        });
      }
    }

    const growthRates = new Set(ledger.years.map((record) => Number(record.wageGrowthRate) || 0));
    if (growthRates.size > 1) {
      warnings.push({
        code: "GROWTH_RATE_CONFLICT",
        message: `同一账本混用了多个工资增长率（${[...growthRates].join(" / ")}%），社平序列取首段 ${ledger.years[0]?.wageGrowthRate ?? 0}%`
      });
    }

    ledgers.push({
      key: ledger.key,
      country: ledger.country,
      schemeId: ledger.schemeId,
      regionGroup: ledger.regionGroup,
      regionLabel: primaryProfile.region ?? ledger.regionLabel,
      currency: ledger.currency,
      years: ledger.years,
      careerStartYear: ledger.years[0]?.year ?? null,
      lastYear: ledger.years[ledger.years.length - 1]?.year ?? null,
      totalMonths,
      totalYears: round2(totalMonths / MONTHS_PER_YEAR),
      wageGrowthRate: ledger.years[0]?.wageGrowthRate ?? 0,
      qualifyingYears: ledger.years.filter((record) => record.months > 0).length,
      primaryProfileKey,
      sourceSegmentIds,
      appliedOverrides,
      warnings
    });
  }

  ledgers.sort((a, b) => a.key.localeCompare(b.key));
  return { ledgers, warnings: globalWarnings };
}
