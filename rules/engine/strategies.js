import { getDivisorMonths } from "./policy-resolver.js";

function calcTwoPillarCN(segment, profile, context) {
  const years = Math.max(0, Number(segment.endYear) - Number(segment.startYear) + 1);
  if (years <= 0) return { years: 0, monthly: 0 };

  const p = profile.params;
  const g = (Number(segment.wageGrowthRate) || 0) / 100;
  const baseSalary = Number(segment.monthlySalary) || 0;

  let sumRatio = 0;
  let accountBalance = 0;

  for (let y = 0; y < years; y++) {
    const wageY = baseSalary * Math.pow(1 + g, y);
    const avgWageY = p.baseWageMonthly * Math.pow(1 + g * 0.7, y);
    const contribBase = Math.min(Math.max(wageY, p.minBase), p.maxBase);
    sumRatio += contribBase / avgWageY;
    accountBalance =
      (accountBalance + contribBase * 12 * p.personalAccountRate) * (1 + p.accountInterestRate);
  }

  const avgIndex = sumRatio / years;
  const lastAvgWage = p.baseWageMonthly * Math.pow(1 + g * 0.7, Math.max(0, years - 1));
  const basicPension = lastAvgWage * ((1 + avgIndex) / 2) * years * p.accrualPerYear;
  const divisor = getDivisorMonths(context.retireAge, context.divisorMap);
  const personalPension = accountBalance / divisor;

  return { years, monthly: basicPension + personalPension };
}

function calcSgCpf2026(segment, profile, context) {
  const years = Math.max(0, Number(segment.endYear) - Number(segment.startYear) + 1);
  if (years <= 0) return { years: 0, monthly: 0 };

  const p = profile.params;
  const g = (Number(segment.wageGrowthRate) || 0) / 100;
  const baseSalary = Number(segment.monthlySalary) || 0;

  let totalCappedAnnual = 0;
  for (let y = 0; y < years; y++) {
    const cappedMonthly = Math.min(baseSalary * Math.pow(1 + g, y), p.salaryCeilingMonthly);
    totalCappedAnnual += cappedMonthly * 12;
  }

  const estPool = totalCappedAnnual * (p.retirementPoolRatio ?? 0.35);
  const ratioToFrs = estPool / p.frs2026;
  // 目标退休存款档位（BRS/FRS/ERS）决定终身入息上限：该档位金额相对 FRS 的倍数
  const tierRatio =
    Number.isFinite(Number(p.targetRetirementSum)) && Number(p.frs2026) > 0
      ? Number(p.targetRetirementSum) / Number(p.frs2026)
      : Number.POSITIVE_INFINITY;
  const cappedRatio = Math.min(ratioToFrs, tierRatio);
  const retireAge = Number(context.retireAge) || 65;
  const deferFactor = retireAge > 65 ? 1 + (retireAge - 65) * (p.deferralBonusPerYear ?? 0.06) : 1;

  return {
    years,
    monthly: cappedRatio * p.refPayoutAtFrs65 * deferFactor
  };
}

function calcDePoints2026(segment, profile) {
  const years = Math.max(0, Number(segment.endYear) - Number(segment.startYear) + 1);
  if (years <= 0) return { years: 0, monthly: 0 };

  const p = profile.params;
  const g = (Number(segment.wageGrowthRate) || 0) / 100;
  const baseSalary = Number(segment.monthlySalary) || 0;

  let totalPoints = 0;
  for (let y = 0; y < years; y++) {
    const annualGross = baseSalary * 12 * Math.pow(1 + g, y);
    const annualAvg = p.avgIncomeAnnual * Math.pow(1 + g * 0.7, y);
    totalPoints += annualGross / annualAvg;
  }

  return {
    years,
    monthly: totalPoints * p.pointValueMonthly
  };
}

function calcUsSsa2026(segment, profile, context) {
  const years = Math.max(0, Number(segment.endYear) - Number(segment.startYear) + 1);
  if (years <= 0) return { years: 0, monthly: 0 };

  const p = profile.params;
  const g = (Number(segment.wageGrowthRate) || 0) / 100;
  const baseMonthlySalary = Number(segment.monthlySalary) || 0;
  const maxMonthlyCap = (Number(p.wageBaseCapAnnual) || 184500) / 12;

  let sumCappedMonthly = 0;
  for (let y = 0; y < years; y++) {
    const monthlyWageY = baseMonthlySalary * Math.pow(1 + g, y);
    sumCappedMonthly += Math.min(monthlyWageY, maxMonthlyCap);
  }

  // 以本段参保年份均值近似 AIME；若参保不足 35 年按 35 年分母摊薄体现工龄权重
  const divisorYears = Math.max(years, 35);
  const aime = sumCappedMonthly / divisorYears;

  const b1 = Number(p.bendPoint1Monthly) || 1286;
  const b2 = Number(p.bendPoint2Monthly) || 7749;
  const r1 = Number(p.rateTier1) ?? 0.9;
  const r2 = Number(p.rateTier2) ?? 0.32;
  const r3 = Number(p.rateTier3) ?? 0.15;

  const tier1 = Math.min(aime, b1) * r1;
  const tier2 = Math.max(0, Math.min(aime, b2) - b1) * r2;
  const tier3 = Math.max(0, aime - b2) * r3;
  const pia = tier1 + tier2 + tier3;

  const fra = Number(p.fullRetirementAge) || 67;
  const retireAge = Number(context.retireAge) || fra;
  let ageFactor = 1;
  if (retireAge < fra) {
    ageFactor = Math.max(0.7, 1 - (fra - retireAge) * 0.0667);
  } else if (retireAge > fra) {
    ageFactor = 1 + Math.min(3, retireAge - fra) * 0.08;
  }

  return { years, monthly: pia * ageFactor };
}

function calcJpKosei2026(segment, profile) {
  const years = Math.max(0, Number(segment.endYear) - Number(segment.startYear) + 1);
  if (years <= 0) return { years: 0, monthly: 0 };

  const p = profile.params;
  const g = (Number(segment.wageGrowthRate) || 0) / 100;
  const baseMonthlySalary = Number(segment.monthlySalary) || 0;
  const capMonthly = Number(p.standardRemunerationCapMonthly) || 650000;
  const multiplier = (Number(p.benefitMultiplierPerThousand) || 5.481) / 1000;

  let sumStandardMonthly = 0;
  for (let y = 0; y < years; y++) {
    const monthlyWageY = baseMonthlySalary * Math.pow(1 + g, y);
    sumStandardMonthly += Math.min(monthlyWageY, capMonthly);
  }

  const avgStandardMonthly = sumStandardMonthly / years;
  const months = years * 12;
  const annualBenefit = avgStandardMonthly * multiplier * months;

  return { years, monthly: annualBenefit / 12 };
}

function calcUkStatePension2026(segment, profile) {
  const years = Math.max(0, Number(segment.endYear) - Number(segment.startYear) + 1);
  if (years <= 0) return { years: 0, monthly: 0 };

  const p = profile.params;
  const fullWeekly = Number(p.fullWeeklyAmount) || 241.3;
  const fullYears = Number(p.fullQualifyingYears) || 35;
  const minYears = Number(p.minQualifyingYears) || 10;

  if (years < minYears) {
    return { years, monthly: 0 };
  }

  const ratio = Math.min(years, fullYears) / fullYears;
  const fullMonthly = (fullWeekly * 52) / 12;

  return {
    years,
    monthly: fullMonthly * ratio
  };
}

export const STRATEGIES = {
  TWO_PILLAR_CN: calcTwoPillarCN,
  SG_CPF_2026: calcSgCpf2026,
  DE_POINTS_2026: calcDePoints2026,
  US_SSA_2026: calcUsSsa2026,
  JP_KOSEI_2026: calcJpKosei2026,
  UK_STATE_PENSION_2026: calcUkStatePension2026
};


export function runStrategy(strategyId, segment, profile, context) {
  const fn = STRATEGIES[strategyId];
  if (!fn) {
    throw new Error(`未注册的计算策略: ${strategyId}`);
  }
  return fn(segment, profile, context);
}