/**
 * 双边/多边社保协定规则（结构化配置）。
 * - mode: "totalization" 表示可合并年限评估资格门槛；"exemption_only" 表示派驻免缴、不合并计发；
 *   "no_totalization" 表示两国之间无总计协定，仅作提示（年限绝不合并）。
 * - minYearsPerCountry：参与总计的各国自身最低年限（协定门槛）。
 * - combinedMinYears：合并年限参考门槛（exemption_only 为 null）。
 * - standaloneMinYears：用于单国达标判定的本国独立门槛（缺省按 10 年参考）。
 */
export const BILATERAL_AGREEMENTS = [
  {
    id: "US-DE",
    pair: ["US", "DE"],
    mode: "totalization",
    name: "美德社会保障总计协定（US-DE Totalization）",
    minYearsPerCountry: { US: 1.5, DE: 1.5 },
    combinedMinYears: 10,
    standaloneMinYears: { US: 10, DE: 5 },
    note: "美德累计年限可用于满足最低参保资格门槛，并按各自参保年限比例计发。"
  },
  {
    id: "US-GB",
    pair: ["US", "GB"],
    mode: "totalization",
    name: "美英社会保障总计协定（US-UK Totalization）",
    minYearsPerCountry: { US: 1.5, GB: 1 },
    combinedMinYears: 10,
    standaloneMinYears: { US: 10, GB: 10 },
    note: "美英累计年限可用于满足领取资格门槛；各国仍按本国参保记录独立核定养老金。"
  },
  {
    id: "DE-GB",
    pair: ["DE", "GB"],
    mode: "totalization",
    name: "德英跨境社保协调规则（DE-UK Coordination）",
    minYearsPerCountry: { DE: 1, GB: 1 },
    combinedMinYears: 10,
    standaloneMinYears: { DE: 5, GB: 10 },
    note: "德英跨境参保年限可合并评估资格门槛，具体待遇由德国 DRV 与英国 DWP 分别核定。"
  },
  {
    id: "CN-DE",
    pair: ["CN", "DE"],
    mode: "exemption_only",
    name: "中德社会保障协定（CN-DE Posting Exemption）",
    minYearsPerCountry: {},
    combinedMinYears: null,
    standaloneMinYears: {},
    note: "中德协定主要用于跨境派驻期间免除双重缴费，不将两国参保年限合并计发养老金。"
  },
  {
    id: "JP-CN",
    pair: ["JP", "CN"],
    mode: "exemption_only",
    name: "中日社会保障协定（JP-CN Posting Exemption）",
    minYearsPerCountry: {},
    combinedMinYears: null,
    standaloneMinYears: {},
    note: "中日协定主要用于跨境派遣人员免除双重缴费（首次免缴通常最长 5 年），不包含合并参保年限计发养老金的总计条款。"
  },
  {
    id: "US-JP",
    pair: ["US", "JP"],
    mode: "totalization",
    name: "美日社会保障总计协定（US-JP Totalization）",
    minYearsPerCountry: { US: 1.5, JP: 1 },
    combinedMinYears: 10,
    standaloneMinYears: { US: 10, JP: 10 },
    note: "美日参保年限可合并用于满足最低领取资格门槛（合计 10 年参考），各国仍按本国参保年限独立计发。"
  },
  {
    id: "DE-JP",
    pair: ["DE", "JP"],
    mode: "totalization",
    name: "德日社会保障总计协定（DE-JP Totalization）",
    minYearsPerCountry: { DE: 1, JP: 1 },
    combinedMinYears: 10,
    standaloneMinYears: { DE: 5, JP: 10 },
    note: "德日参保期可合并用于满足最低领取资格门槛，各国仍按本国参保记录独立核定养老金。"
  },
  {
    id: "SG-US",
    pair: ["SG", "US"],
    mode: "no_totalization",
    name: "新加坡 CPF 与美国社保衔接提示（SG-US No Totalization）",
    minYearsPerCountry: {},
    combinedMinYears: null,
    standaloneMinYears: {},
    note: "新加坡 CPF 属个人储蓄账户制，与美国社保之间无总计协定，CPF 缴存年限不合并计入美国社保资格门槛。"
  },
  {
    id: "SG-GB",
    pair: ["SG", "GB"],
    mode: "no_totalization",
    name: "新加坡 CPF 与英国国民保险衔接提示（SG-GB No Totalization）",
    minYearsPerCountry: {},
    combinedMinYears: null,
    standaloneMinYears: {},
    note: "新加坡 CPF 与英国养老金无总计协定，CPF 期间不累计为英国国民保险（NI）资格年数。"
  },
  {
    id: "SG-IN",
    pair: ["SG", "IN"],
    mode: "exemption_only",
    name: "新印跨境社保免缴衔接（SG-IN Exemption）",
    minYearsPerCountry: {},
    combinedMinYears: null,
    standaloneMinYears: {},
    note: "新印框架（CECA）侧重跨境派驻社保/公积金免缴衔接，不将两国参保年限合并计发养老金。"
  }
];

const DEFAULT_STANDALONE_MIN_YEARS = 10;
const DEFAULT_MIN_OWN_YEARS = 1.5;

/**
 * 汇总各国家/地区的参保年限。
 */
export function summarizeYearsByCountry(items = []) {
  const byCountry = {};
  for (const item of Array.isArray(items) ? items : []) {
    const country = item?.country;
    const years = Number(item?.years) || 0;
    if (!country || years <= 0) continue;
    byCountry[country] = (byCountry[country] || 0) + years;
  }
  return byCountry;
}

function findAgreementsForCountry(country, presentCountries) {
  return BILATERAL_AGREEMENTS.filter((ag) =>
    ag.pair.includes(country) &&
    ag.pair.some((c) => c !== country && presentCountries.includes(c))
  ).map((ag) => ({ agreement: ag, partner: ag.pair.find((c) => c !== country) }));
}

/**
 * 协定级评估：两国均有参保记录时给出合并年限、是否达到门槛与结论。
 */
function evaluateAgreement(agreement, byCountry) {
  const [c1, c2] = agreement.pair;
  const y1 = Number(byCountry[c1] || 0);
  const y2 = Number(byCountry[c2] || 0);

  if (y1 <= 0 || y2 <= 0) {
    return null;
  }

  const combinedYears = Number((y1 + y2).toFixed(2));

  if (agreement.mode === "exemption_only" || agreement.mode === "no_totalization") {
    return {
      agreementId: agreement.id,
      name: agreement.name,
      mode: agreement.mode,
      countries: { [c1]: y1, [c2]: y2 },
      combinedYears,
      eligibleByTotalization: false,
      summary: `【${agreement.id}】${agreement.name}：${c1} ${y1} 年、${c2} ${y2} 年。${agreement.note}`
    };
  }

  const req1 = Number(agreement.minYearsPerCountry?.[c1] ?? 0);
  const req2 = Number(agreement.minYearsPerCountry?.[c2] ?? 0);
  const reqCombined = Number(agreement.combinedMinYears ?? 0);

  const meetsCountryMin = y1 >= req1 && y2 >= req2;
  const meetsCombinedMin = combinedYears >= reqCombined;
  const eligibleByTotalization = meetsCountryMin && meetsCombinedMin;

  const statusText = eligibleByTotalization
    ? `已达到协定累计参考门槛（合计 ${combinedYears} 年 >= ${reqCombined} 年）`
    : `未达到协定累计参考门槛（合计 ${combinedYears} 年，需 ${c1}>=${req1} 年、${c2}>=${req2} 年且合计>=${reqCombined} 年）`;

  return {
    agreementId: agreement.id,
    name: agreement.name,
    mode: agreement.mode,
    countries: { [c1]: y1, [c2]: y2 },
    combinedYears,
    requiredMinYears: {
      [c1]: req1,
      [c2]: req2,
      combined: reqCombined
    },
    eligibleByTotalization,
    summary: `【${agreement.id}】${agreement.name}：${c1} ${y1} 年、${c2} ${y2} 年，${statusText}。${agreement.note}`
  };
}

/**
 * 评估各国家/地区参保年限达标情况、协定合并资格及双边待遇提示。
 * 返回：
 * - yearsByCountry / evaluations / notices：单国达标与合并资格明细（页面国家评估网格使用）
 * - matches / summary：协定级命中结果（可同时命中多条协定）
 */
export function evaluateTotalization(items = []) {
  const yearsByCountry = summarizeYearsByCountry(items);
  const countriesPresent = Object.keys(yearsByCountry);
  const evaluations = [];
  const notices = [];

  // 账本模式下 items 带 ledgerKey：单国评估按账本各判一次（CN 城市各自判门槛）；
  // legacy items 没有 ledgerKey，仍按国家聚合，保持旧输出不变。
  const evaluationUnits = [];
  const unitMap = new Map();
  const hasLedgerItems = (Array.isArray(items) ? items : []).some((item) => item?.ledgerKey);
  for (const item of Array.isArray(items) ? items : []) {
    if (!item?.country) continue;
    const key = hasLedgerItems ? item.ledgerKey ?? `country:${item.country}` : `country:${item.country}`;
    let unit = unitMap.get(key);
    if (!unit) {
      unit = {
        key,
        ledgerKey: item.ledgerKey ?? null,
        country: item.country,
        regionGroup: item.regionGroup ?? null,
        regionLabel: item.region ?? null,
        basis: item.qualification?.basis ?? null,
        minYears: item.qualification?.minYears ?? null,
        years: 0
      };
      unitMap.set(key, unit);
      evaluationUnits.push(unit);
    }
    unit.years += Number(item.years) || 0;
    if (unit.minYears === null && item.qualification?.minYears !== null && item.qualification?.minYears !== undefined) {
      unit.minYears = item.qualification.minYears;
    }
  }

  // 单一聚合源：先把协定级合并资格算一次，单国评估与协定卡片都只读这份结果。
  // 之前两处各自判定（单国用 standaloneMinYears、协定用 combinedMinYears），
  // 同一方案会在网格里显示"已合并达标"、在协定卡片里显示"未达门槛"。
  const matches = [];
  for (const agreement of BILATERAL_AGREEMENTS) {
    const evaluated = evaluateAgreement(agreement, yearsByCountry);
    if (evaluated) {
      matches.push(evaluated);
    }
  }
  const agreementById = new Map(matches.map((m) => [m.agreementId, m]));

  for (const unit of evaluationUnits) {
    const country = unit.country;
    const ownYears = unit.years;
    const matched = findAgreementsForCountry(country, countriesPresent);
    const totalizationMatches = matched.filter((m) => m.agreement.mode === "totalization");
    const exemptionMatches = matched.filter((m) => m.agreement.mode === "exemption_only");
    const noTotalizationMatches = matched.filter((m) => m.agreement.mode === "no_totalization");

    let rule = null;
    let standaloneMin = Number(unit.minYears ?? DEFAULT_STANDALONE_MIN_YEARS);
    let minOwnForTotalization = DEFAULT_MIN_OWN_YEARS;
    let partnerYears = 0;

    if (totalizationMatches.length > 0) {
      rule = totalizationMatches[0].agreement;
      standaloneMin = Number(unit.minYears ?? rule.standaloneMinYears?.[country] ?? DEFAULT_STANDALONE_MIN_YEARS);
      minOwnForTotalization = Number(rule.minYearsPerCountry?.[country] ?? DEFAULT_MIN_OWN_YEARS);
      partnerYears = totalizationMatches.reduce(
        (sum, m) => sum + (yearsByCountry[m.partner] || 0),
        0
      );
    }

    const combinedYears = ownYears + partnerYears;
    const standaloneQualified = ownYears >= standaloneMin;
    // 合并资格直接复用协定卡片已算出的 eligibleByTotalization（同一份合并门槛），
    // 不再用 standaloneMinYears 另判一次。
    const agreementEligible = rule ? Boolean(agreementById.get(rule.id)?.eligibleByTotalization) : false;
    const combinedMinYears = rule
      ? Number(agreementById.get(rule.id)?.requiredMinYears?.combined ?? standaloneMin)
      : standaloneMin;
    const canTotalize =
      Boolean(rule) &&
      !standaloneQualified &&
      ownYears >= minOwnForTotalization &&
      agreementEligible;

    const qualified = standaloneQualified || canTotalize;

    evaluations.push({
      country,
      ownYears,
      ...(unit.ledgerKey
        ? {
            ledgerKey: unit.ledgerKey,
            regionGroup: unit.regionGroup,
            regionLabel: unit.regionLabel,
            basis: unit.basis
          }
        : {}),
      partnerYears,
      combinedYears,
      standaloneMinYears: standaloneMin,
      combinedMinYears,
      standaloneQualified,
      agreementEligible,
      canTotalize,
      qualified,
      agreementName: rule
        ? rule.name
        : exemptionMatches.length
          ? exemptionMatches[0].agreement.name
          : noTotalizationMatches.length
            ? noTotalizationMatches[0].agreement.name
            : null,
      agreementMode: rule
        ? rule.mode
        : exemptionMatches.length
          ? exemptionMatches[0].agreement.mode
          : noTotalizationMatches.length
            ? noTotalizationMatches[0].agreement.mode
            : null
    });

    const noticePrefix = unit.ledgerKey && unit.regionLabel
      ? `【${country}】（${unit.regionLabel}账本）`
      : `【${country}】`;

    if (standaloneQualified) {
      notices.push(
        `${noticePrefix}累计参保 ${ownYears} 年，已达到独立申请最低门槛（${standaloneMin} 年），可按本国记录独立核算待遇。`
      );
    } else if (canTotalize) {
      notices.push(
        `${noticePrefix}本国参保 ${ownYears} 年未达独立门槛（${standaloneMin} 年），但满足 ${rule.name} 合并条件（本国 ≥ ${minOwnForTotalization} 年且合并协定年限 ${combinedYears} 年 ≥ ${combinedMinYears} 年），可合并认定资格并按本国参保段计发对应待遇。`
      );
    } else if (rule) {
      notices.push(
        `${noticePrefix}本国参保 ${ownYears} 年、合并协定年限 ${combinedYears} 年，暂未满足独立门槛（${standaloneMin} 年）或协定合并条件（本国需 ≥ ${minOwnForTotalization} 年且合并 ≥ ${combinedMinYears} 年）。`
      );
    } else if (exemptionMatches.length > 0) {
      const ag = exemptionMatches[0].agreement;
      notices.push(
        `${noticePrefix}累计参保 ${ownYears} 年（默认参考独立门槛 ${standaloneMin} 年）；已匹配${ag.name}，${ag.note}`
      );
    } else if (noTotalizationMatches.length > 0) {
      const ag = noTotalizationMatches[0].agreement;
      notices.push(
        `${noticePrefix}累计参保 ${ownYears} 年（默认参考独立门槛 ${standaloneMin} 年）；${ag.note}`
      );
    } else {
      notices.push(
        `${noticePrefix}累计参保 ${ownYears} 年（默认参考独立门槛 ${standaloneMin} 年），当前未匹配已配置双边协定。`
      );
    }
  }

  const qualifiedCountries = [...new Set(evaluations.filter((e) => e.qualified).map((e) => e.country))];
  if (qualifiedCountries.length >= 2) {
    notices.push(
      `双边/多边待遇提示：已在 ${qualifiedCountries.join("、")} 满足领取资格，各国通常按本国参保记录分别计发待遇，不会将年限转移至单一国家合并发放。`
    );
  }

  return {
    yearsByCountry,
    evaluations,
    notices,
    matches,
    summary: matches.map((m) => m.summary).join(" | ")
  };
}
