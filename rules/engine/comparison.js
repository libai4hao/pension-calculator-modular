function roundTwoDecimals(value) {
  return Number(Number(value).toFixed(2));
}

function collectPolicyOverrideInfo(result = {}, meta = {}) {
  const keys = new Set(Array.isArray(meta?.appliedProfileKeys) ? meta.appliedProfileKeys : []);
  const notes = new Set(
    (Array.isArray(meta?.notes) ? meta.notes : []).filter((n) => typeof n === "string" && n.trim())
  );

  const items = Array.isArray(result?.items) ? result.items : [];
  for (const item of items) {
    const profileKey = item?.profileKey;
    const overrides = Array.isArray(item?.appliedOverrides) ? item.appliedOverrides : [];
    if (overrides.length > 0 && profileKey) {
      keys.add(profileKey);
    }
    for (const entry of overrides) {
      const scenarioNote = typeof entry?.scenarioNote === "string" ? entry.scenarioNote.trim() : "";
      if (scenarioNote) {
        notes.add(scenarioNote);
      } else if (profileKey) {
        // scenarioNote 是覆盖元数据而非业务字段，回退文案里不展示，避免"覆盖字段：minBase, scenarioNote"这类噪声
        const fields = Array.isArray(entry?.fields)
          ? entry.fields.filter((f) => f && f !== "scenarioNote")
          : [];
        if (fields.length > 0) notes.add(`${profileKey} 覆盖字段：${fields.join(", ")}`);
      }
    }
  }

  return { appliedProfileKeys: [...keys], notes: [...notes] };
}

// 摘要给人看，不用 profileKey 这种机器键；未登记的国别退回 ISO 代码
const COUNTRY_LABELS = {
  CN: "中国",
  SG: "新加坡",
  DE: "德国",
  US: "美国",
  JP: "日本",
  GB: "英国"
};

function countryLabelOf(profileKey, country) {
  const code = typeof country === "string" && country ? country : String(profileKey || "").slice(0, 2);
  return COUNTRY_LABELS[code] || code || "未知地区";
}

function collectLaborStartAgeByProfile(result = {}) {
  const map = {};
  const items = Array.isArray(result?.items) ? result.items : [];
  for (const item of items) {
    const profileKey = item?.profileKey;
    const age = Number(item?.laborStartAge);
    if (!profileKey || !Number.isFinite(age)) continue;
    // 同一 profile 可能有多段（切分后），取首次出现的解析值即可，口径一致
    if (!(profileKey in map)) {
      // 手工构造的 items 可能没有 country，用 profileKey 前缀兜底，保证摘要仍能出可读国名
      const country = item?.country ?? String(profileKey).slice(0, 2);
      map[profileKey] = { age, country, label: countryLabelOf(profileKey, country) };
    }
  }
  return map;
}

/**
 * 对比两套方案解析出的国别开始劳动年龄（items[].laborStartAge）。
 * 只有双方都解析出数值且不相等时才记录，避免一侧未配置时刷出无意义差异。
 */
function collectLaborStartAgeDiffs(resA = {}, resB = {}) {
  const mapA = collectLaborStartAgeByProfile(resA);
  const mapB = collectLaborStartAgeByProfile(resB);
  const profileKeys = [...new Set([...Object.keys(mapA), ...Object.keys(mapB)])].sort();
  const diffs = [];
  for (const profileKey of profileKeys) {
    const planA = mapA[profileKey]?.age;
    const planB = mapB[profileKey]?.age;
    if (!Number.isFinite(planA) || !Number.isFinite(planB)) continue;
    if (planA === planB) continue;
    const ref = mapA[profileKey] || mapB[profileKey];
    diffs.push({ profileKey, country: ref?.country ?? null, label: ref?.label ?? profileKey, planA, planB });
  }
  return diffs;
}

function formatSignedNumber(diff, currency) {
  if (typeof diff !== "number" || Number.isNaN(diff)) return null;
  const sign = diff > 0 ? "+" : "";
  return `${sign}${diff.toFixed(2)} ${currency}`;
}

/**
 * 计算方案 B 相对方案 A 的核心差额与币种一致性说明。
 * resA / resB 为 calculatePensionPlan 的返回结果。
 * options.overrideMetaA / options.overrideMetaB 可显式传入 { appliedProfileKeys, notes }；
 * 未传时自动扫描 result.items 上由 applyPolicyOverrides 写入的 appliedOverrides。
 */
export function buildComparisonDiff(resA, resB, options = {}) {
  const currencyA = resA?.displayCurrency || "CNY";
  const currencyB = resB?.displayCurrency || "CNY";
  const sameDisplayCurrency = currencyA === currencyB;

  const yearsDiff = roundTwoDecimals((Number(resB?.totalYears) || 0) - (Number(resA?.totalYears) || 0));
  const yearsToRetireDiff = roundTwoDecimals(
    (Number(resB?.yearsToRetire) || 0) - (Number(resA?.yearsToRetire) || 0)
  );

  const policyOverrides = {
    A: collectPolicyOverrideInfo(resA, options?.overrideMetaA),
    B: collectPolicyOverrideInfo(resB, options?.overrideMetaB)
  };
  const laborStartAgeDiffs = collectLaborStartAgeDiffs(resA, resB);
  // 劳龄差异单独成段追加到摘要尾部：只有在确实存在差异时才出现，不改变既有摘要前缀的断言
  const laborStartPart =
    laborStartAgeDiffs.length > 0
      ? `国家/地区开始劳动年龄差异：${laborStartAgeDiffs
          .map((d) => `${d.label} ${d.planA}→${d.planB} 岁`)
          .join("、")}`
      : "";
  const extraParts = laborStartPart ? [laborStartPart] : [];

  const overrideParts = [];
  if (policyOverrides.A.notes.length > 0) {
    overrideParts.push(`方案 A 政策覆盖：${policyOverrides.A.notes.join("；")}`);
  }
  if (policyOverrides.B.notes.length > 0) {
    overrideParts.push(`方案 B 政策覆盖：${policyOverrides.B.notes.join("；")}`);
  }

  if (!sameDisplayCurrency) {
    const summary = [
      `展示币种不同（A: ${currencyA} / B: ${currencyB}），金额差额未直接相减`,
      `累计参保年限差异 ${yearsDiff > 0 ? "+" : ""}${yearsDiff} 年`,
      ...overrideParts,
      ...extraParts
    ].join("；");

    return {
      sameDisplayCurrency: false,
      currencies: {
        planA: currencyA,
        planB: currencyB
      },
      yearsDiff,
      yearsToRetireDiff,
      totalYearsDiff: yearsDiff,
      nominalMonthlyDiff: null,
      presentValueMonthlyDiff: null,
      policyOverrides,
      laborStartAgeDiffs,
      summary,
      note: "方案 A 与方案 B 展示币种不同，未直接计算金额差额"
    };
  }

  const nominalMonthlyDiff = roundTwoDecimals(
    (Number(resB?.totalDisplayMonthly) || 0) - (Number(resA?.totalDisplayMonthly) || 0)
  );
  const presentValueMonthlyDiff = roundTwoDecimals(
    (Number(resB?.presentValueMonthly) || 0) - (Number(resA?.presentValueMonthly) || 0)
  );

  const summary = [
    `名义月领差异 ${formatSignedNumber(nominalMonthlyDiff, currencyA)}，折现月领差异 ${formatSignedNumber(presentValueMonthlyDiff, currencyA)}`,
    `累计参保年限差异 ${yearsDiff > 0 ? "+" : ""}${yearsDiff} 年`,
    ...overrideParts,
    ...extraParts
  ].join("；");

  return {
    sameDisplayCurrency: true,
    currency: currencyA,
    currencies: {
      planA: currencyA,
      planB: currencyB
    },
    yearsDiff,
    yearsToRetireDiff,
    totalYearsDiff: yearsDiff,
    nominalMonthlyDiff,
    presentValueMonthlyDiff,
    policyOverrides,
    laborStartAgeDiffs,
    summary,
    note: "差额口径为：方案 B 减 方案 A"
  };
}


