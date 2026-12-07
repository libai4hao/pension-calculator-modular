/**
 * 阶段二：按账本一次性计算的制度策略（D1 两阶段重构）。
 *
 * 与 `strategies.js` 的逐段策略并存：本模块只消费 `ledger.js` 产出的 Ledger，
 * 不按分段重复累计。已覆盖 CN/US/GB/SG/DE/JP 六个制度，未注册策略由调用方报错。
 *
 * 口径：
 * - CN：同一城市账本内累计指数和与个人账户，跨城不合并；
 * - US：取年度应税收入最高的 35 年算 AIME，不足 35 年按 35 年分母；
 * - UK/SG/DE/JP：分别按合格年数、CPF 池子、积分、标准报酬累计；
 * - 单段时与 legacy 逐段结果一致，多段/长工龄的差异是预期变化。
 */

import { getDivisorMonths } from "./policy-resolver.js";
import { buildLedgers } from "./ledger.js";

const US_AIME_DIVISOR_MONTHS = 420;

function round2(value) {
  return Math.round(value * 100) / 100;
}

function round4(value) {
  return Math.round(value * 10000) / 10000;
}

function paramsOf(record, profiles, fallback = {}) {
  return profiles[record?.paramProfileKey]?.params ?? fallback ?? {};
}

/**
 * 中国城镇职工基本养老：一个城市账本算一次。
 * 单段时与 legacy `calcTwoPillarCN` 完全一致；同城多段合并后只累计一次。
 */
function calcCnLedger(ledger, context = {}) {
  const records = Array.isArray(ledger?.years) ? ledger.years : [];
  if (records.length === 0) {
    return { years: 0, monthly: 0, diagnostics: [], qualification: null };
  }

  const profiles = context.profiles ?? {};
  const firstRecord = records[0];
  const firstProfile = profiles[firstRecord.paramProfileKey] ?? profiles[ledger.primaryProfileKey] ?? {};
  const firstParams = firstProfile.params ?? {};
  const baseWage = Number(firstParams.baseWageMonthly) || 0;
  const growthRate = (Number(ledger.wageGrowthRate ?? firstRecord.wageGrowthRate) || 0) / 100;
  const careerStartYear = Number(ledger.careerStartYear ?? firstRecord.year);
  const lastYear = Number(ledger.lastYear ?? records[records.length - 1].year);
  const byYear = new Map(records.map((record) => [record.year, record]));

  let balance = 0;
  let sumRatio = 0;
  let totalMonths = 0;
  let lastParams = firstParams;

  // 从首次缴费年到末次缴费年连续遍历；缺口年只计息、不缴费（见设计稿 4.2(4)）。
  for (let year = careerStartYear; year <= lastYear; year += 1) {
    const record = byYear.get(year);
    const params = record ? paramsOf(record, profiles, lastParams) : lastParams;
    const interestRate = Number(params.accountInterestRate) || 0;

    if (!record) {
      balance *= 1 + interestRate;
      continue;
    }

    const avgWageY = baseWage * Math.pow(1 + growthRate * 0.7, year - careerStartYear);
    const minBase = Number(params.minBase) || 0;
    const maxBase = Number.isFinite(Number(params.maxBase)) ? Number(params.maxBase) : Number.POSITIVE_INFINITY;
    const contribBase = Math.min(Math.max(record.monthlyEarnings, minBase), maxBase);

    if (avgWageY > 0) {
      sumRatio += (contribBase * record.months) / avgWageY;
    }
    totalMonths += record.months;
    balance =
      (balance + contribBase * record.months * (Number(params.personalAccountRate) || 0)) *
      (1 + interestRate);
    lastParams = params;
  }

  const avgIndex = totalMonths > 0 ? sumRatio / totalMonths : 0;
  const lastAvgWage = baseWage * Math.pow(1 + growthRate * 0.7, lastYear - careerStartYear);
  const accrualPerYear = Number(lastParams.accrualPerYear ?? firstParams.accrualPerYear) || 0;
  const basicPension = lastAvgWage * ((1 + avgIndex) / 2) * (totalMonths / 12) * accrualPerYear;
  const divisor = getDivisorMonths(context.retireAge, context.divisorMap);
  const personalPension = divisor > 0 ? balance / divisor : 0;
  const years = round2(totalMonths / 12);
  const minYears = Number(lastParams.minQualifyingYears ?? firstParams.minQualifyingYears ?? 15);

  return {
    years,
    monthly: basicPension + personalPension,
    diagnostics: [
      {
        code: "CN_CITY_LEDGER",
        careerStartYear,
        lastYear,
        totalMonths,
        years,
        avgIndex: round4(avgIndex),
        accountBalance: round2(balance),
        basicPension: round2(basicPension),
        personalPension: round2(personalPension),
        gapYears: Math.max(0, lastYear - careerStartYear + 1 - records.length)
      }
    ],
    qualification: {
      basis: "city",
      minYears,
      qualified: years >= minYears
    }
  };
}

/**
 * 美国 OASDI：年度应税收入取 top-35，除以 420 得 AIME，再套三档 PIA。
 * 不足 35 年时等价于 legacy 的 `sum / 35`；超过 35 年取最高 35 年（SSA 口径）。
 */
function calcUsLedger(ledger, context = {}) {
  const records = Array.isArray(ledger?.years) ? ledger.years : [];
  if (records.length === 0) {
    return { years: 0, monthly: 0, diagnostics: [], qualification: null };
  }

  const profiles = context.profiles ?? {};
  const p = profiles[ledger.primaryProfileKey]?.params ?? {};
  const annualCap = Number(p.wageBaseCapAnnual) || 184500;

  const cappedAnnual = records.map((record) => Math.min(record.annualEarnings, annualCap));
  const topAnnual = [...cappedAnnual].sort((a, b) => b - a).slice(0, 35);
  const aime = topAnnual.reduce((sum, value) => sum + value, 0) / US_AIME_DIVISOR_MONTHS;

  const b1 = Number(p.bendPoint1Monthly) || 1286;
  const b2 = Number(p.bendPoint2Monthly) || 7749;
  const r1 = Number(p.rateTier1 ?? 0.9);
  const r2 = Number(p.rateTier2 ?? 0.32);
  const r3 = Number(p.rateTier3 ?? 0.15);

  const pia =
    Math.min(aime, b1) * r1 +
    Math.max(0, Math.min(aime, b2) - b1) * r2 +
    Math.max(0, aime - b2) * r3;

  const fra = Number(p.fullRetirementAge) || 67;
  const retireAge = Number(context.retireAge) || fra;
  let ageFactor = 1;
  if (retireAge < fra) {
    ageFactor = Math.max(0.7, 1 - (fra - retireAge) * 0.0667);
  } else if (retireAge > fra) {
    ageFactor = 1 + Math.min(3, retireAge - fra) * 0.08;
  }

  const minYears = Number(p.minQualifyingYears ?? 10);
  const years = Number(ledger.qualifyingYears) || 0;

  return {
    years,
    monthly: pia * ageFactor,
    diagnostics: [
      {
        code: "US_TOP35_LEDGER",
        qualifyingYears: years,
        topYearsUsed: topAnnual.length,
        aime: round2(aime),
        pia: round2(pia),
        ageFactor: round4(ageFactor),
        annualCap
      }
    ],
    qualification: {
      basis: "country",
      minYears,
      qualified: years >= minYears
    }
  };
}

/**
 * 英国 New State Pension：合格年数只数一次，10 年门槛、35 年封顶各判一次。
 */
function calcUkLedger(ledger, context = {}) {
  const years = Number(ledger?.qualifyingYears) || 0;
  const p = context.profiles?.[ledger?.primaryProfileKey]?.params ?? {};
  const fullWeekly = Number(p.fullWeeklyAmount) || 241.3;
  const fullYears = Number(p.fullQualifyingYears) || 35;
  const minYears = Number(p.minQualifyingYears) || 10;

  if (years < minYears) {
    return {
      years,
      monthly: 0,
      diagnostics: [{ code: "UK_QUALIFYING_YEARS", years, minYears, fullYears, qualified: false }],
      qualification: { basis: "country", minYears, qualified: false }
    };
  }

  const fullMonthly = (fullWeekly * 52) / 12;
  return {
    years,
    monthly: fullMonthly * (Math.min(years, fullYears) / fullYears),
    diagnostics: [{ code: "UK_QUALIFYING_YEARS", years, minYears, fullYears, qualified: true }],
    qualification: { basis: "country", minYears, qualified: true }
  };
}

/**
 * 新加坡 CPF：一个账本只取一个档位；年度缴存封顶后汇总，再按档位上限折算终身入息。
 * BRS/FRS/ERS 混用时 `buildLedgers` 已告警，这里取缴费月数最多的档位（primaryProfileKey）。
 */
function calcSgLedger(ledger, context = {}) {
  const records = Array.isArray(ledger?.years) ? ledger.years : [];
  if (records.length === 0) {
    return { years: 0, monthly: 0, diagnostics: [], qualification: null };
  }

  const p = context.profiles?.[ledger.primaryProfileKey]?.params ?? {};
  const ceiling = Number(p.salaryCeilingMonthly) || 0;
  const frs = Number(p.frs2026) || 0;
  const poolRatio = Number(p.retirementPoolRatio ?? 0.35);
  const refPayout = Number(p.refPayoutAtFrs65) || 1780;
  const target = Number(p.targetRetirementSum);

  let totalCappedAnnual = 0;
  for (const record of records) {
    const cappedMonthly = Math.min(record.monthlyEarnings, ceiling);
    totalCappedAnnual += cappedMonthly * record.months;
  }

  const estPool = totalCappedAnnual * poolRatio;
  const ratioToFrs = frs > 0 ? estPool / frs : 0;
  const tierRatio = Number.isFinite(target) && frs > 0 ? target / frs : Number.POSITIVE_INFINITY;
  const cappedRatio = Math.min(ratioToFrs, tierRatio);
  const retireAge = Number(context.retireAge) || 65;
  const deferFactor = retireAge > 65 ? 1 + (retireAge - 65) * (Number(p.deferralBonusPerYear ?? 0.06)) : 1;

  const tierWarnings = (ledger.warnings ?? []).filter((warning) => warning.code === "SG_TIER_CONFLICT");

  return {
    years: Number(ledger.totalYears) || 0,
    monthly: cappedRatio * refPayout * deferFactor,
    diagnostics: [
      {
        code: "SG_CPF_LEDGER",
        totalCappedAnnual: round2(totalCappedAnnual),
        estPool: round2(estPool),
        ratioToFrs: round4(ratioToFrs),
        tierRatio: Number.isFinite(tierRatio) ? round4(tierRatio) : "Infinity",
        targetRetirementSum: Number.isFinite(target) ? target : null,
        tierConflict: tierWarnings.length > 0
      }
    ],
    qualification: { basis: "country", minYears: 0, qualified: (Number(ledger.totalYears) || 0) > 0 }
  };
}

/**
 * 德国法定养老金：年度积分可加，跨段连续；年度收入按缴费上限截断。
 */
function calcDeLedger(ledger, context = {}) {
  const records = Array.isArray(ledger?.years) ? ledger.years : [];
  if (records.length === 0) {
    return { years: 0, monthly: 0, diagnostics: [], qualification: null };
  }

  const profiles = context.profiles ?? {};
  const p = profiles[ledger.primaryProfileKey]?.params ?? {};
  const growthRate = (Number(ledger.wageGrowthRate) || 0) / 100;
  const careerStartYear = Number(ledger.careerStartYear ?? records[0].year);
  let totalPoints = 0;

  for (const record of records) {
    const params = profiles[record.paramProfileKey]?.params ?? p;
    const annualGross = Number(record.annualEarnings) || 0;
    const ceiling = Number(params.contributionCeilingAnnual);
    const cappedGross = Number.isFinite(ceiling) ? Math.min(annualGross, ceiling) : annualGross;
    const annualAvg = Number(params.avgIncomeAnnual ?? p.avgIncomeAnnual) *
      Math.pow(1 + growthRate * 0.7, record.year - careerStartYear);
    if (annualAvg > 0) {
      totalPoints += cappedGross / annualAvg;
    }
  }

  const lastRecord = records[records.length - 1];
  const lastParams = profiles[lastRecord.paramProfileKey]?.params ?? p;
  const pointValue = Number(lastParams.pointValueMonthly ?? p.pointValueMonthly) || 0;
  const minYears = Number(p.minQualifyingYears ?? 5);

  return {
    years: Number(ledger.totalYears) || 0,
    monthly: totalPoints * pointValue,
    diagnostics: [
      {
        code: "DE_POINTS_LEDGER",
        totalPoints: round4(totalPoints),
        pointValueMonthly: pointValue,
        contributionCeilingAnnual: Number.isFinite(Number(p.contributionCeilingAnnual))
          ? Number(p.contributionCeilingAnnual)
          : null
      }
    ],
    qualification: {
      basis: "country",
      minYears,
      qualified: (Number(ledger.totalYears) || 0) >= minYears
    }
  };
}

/**
 * 日本厚生年金：年度标准报酬月额上下限按年应用，总报酬 × 乘率。
 */
function calcJpLedger(ledger, context = {}) {
  const records = Array.isArray(ledger?.years) ? ledger.years : [];
  if (records.length === 0) {
    return { years: 0, monthly: 0, diagnostics: [], qualification: null };
  }

  const profiles = context.profiles ?? {};
  const p = profiles[ledger.primaryProfileKey]?.params ?? {};
  const defaultCap = Number(p.standardRemunerationCapMonthly) || 650000;
  const defaultFloor = Number(p.standardRemunerationFloorMonthly) || 0;
  const multiplier = (Number(p.benefitMultiplierPerThousand) || 5.481) / 1000;

  let sumStandardMonths = 0;
  for (const record of records) {
    const params = profiles[record.paramProfileKey]?.params ?? p;
    const cap = Number(params.standardRemunerationCapMonthly) || defaultCap;
    const floor = Number(params.standardRemunerationFloorMonthly) || defaultFloor;
    const standard = Math.min(Math.max(record.monthlyEarnings, floor), cap);
    sumStandardMonths += standard * record.months;
  }

  const years = Number(ledger.totalYears) || 0;
  const minYears = Number(p.minQualifyingYears ?? 10);

  return {
    years,
    monthly: (sumStandardMonths * multiplier) / 12,
    diagnostics: [
      {
        code: "JP_KOSEI_LEDGER",
        sumStandardMonths: round2(sumStandardMonths),
        multiplierPerThousand: round4(multiplier * 1000),
        monthlyCap: defaultCap,
        monthlyFloor: defaultFloor
      }
    ],
    qualification: { basis: "country", minYears, qualified: years >= minYears }
  };
}

export const LEDGER_STRATEGIES = {
  TWO_PILLAR_CN: calcCnLedger,
  US_SSA_2026: calcUsLedger,
  UK_STATE_PENSION_2026: calcUkLedger,
  SG_CPF_2026: calcSgLedger,
  DE_POINTS_2026: calcDeLedger,
  JP_KOSEI_2026: calcJpLedger
};

export function isLedgerStrategySupported(strategyId) {
  return Object.prototype.hasOwnProperty.call(LEDGER_STRATEGIES, strategyId);
}

export function runLedgerStrategy(strategyId, ledger, context = {}) {
  const fn = LEDGER_STRATEGIES[strategyId];
  if (!fn) {
    throw new Error(`未注册的账本计算策略: ${strategyId}`);
  }
  return fn(ledger, context);
}

/**
 * 单段适配器：把一段经历包成一份账本，供迁移期对比或旧测试使用。
 * 账本仍会展开为年度记录，不是“只保留一年”。
 */
export function legacySegmentToLedger(segment, policyConfig) {
  const { ledgers, warnings } = buildLedgers([segment], policyConfig);
  if (ledgers.length === 0) return null;
  return {
    ...ledgers[0],
    warnings: [...ledgers[0].warnings, ...warnings]
  };
}
