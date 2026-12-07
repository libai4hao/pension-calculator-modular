/**
 * 测试共享夹具：统一加载规则/汇率配置、提供测算快捷入口与快照断言。
 *
 * 只有这一个文件知道 policies.json / fx-defaults.json 放在哪；
 * 其余测试文件一律 `import { policyConfig, fxConfig, runPlan, ... } from "./helpers/fixtures.js"`。
 *
 * 配置加载用工厂函数 + 每模块一份实例：同一文件内共享（与过去一致），
 * 跨文件在 Bun 共享模块缓存时也不会互相污染——因为只读，且需要改动的用例
 * 都会自行 `{ ...policyConfig, profiles: { ... } }` 另建副本。
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";

import { calculatePensionPlan } from "../../engine/calculator.js";

const helpersDir = path.dirname(fileURLToPath(import.meta.url));
const rulesDir = path.resolve(helpersDir, "../..");

/** 每次调用都重新解析，返回全新的配置对象（供需要隔离的用例使用） */
export function loadPolicyConfig() {
  return JSON.parse(fs.readFileSync(path.join(rulesDir, "policies.json"), "utf8"));
}

/** 每次调用都重新解析，返回全新的汇率表（供需要隔离的用例使用） */
export function loadFxConfig() {
  return JSON.parse(fs.readFileSync(path.join(rulesDir, "fx-defaults.json"), "utf8"));
}

/** 默认共享实例；历史上各文件分别叫 policyConfig / realPolicyConfig / rawPolicyConfig，这里统一导出别名 */
export const policyConfig = loadPolicyConfig();
export const realPolicyConfig = policyConfig;
export const rawPolicyConfig = policyConfig;

export const fxConfig = loadFxConfig();
export const ratesToCNY = fxConfig.ratesToCNY;

/** 规范化的测算默认参数：currentAge 32 / retireAge 65 / 通胀 2% / CNY 展示 */
export const PLAN_DEFAULTS = Object.freeze({
  currentAge: 32,
  retireAge: 65,
  inflationRatePercent: 2,
  displayCurrency: "CNY"
});

/**
 * 用规范默认参数跑一次测算，overrides 覆盖任意入参。
 * 需要不同默认值的用例（如 engine.test.js 的 35 岁）直接传 overrides，不要另建助手。
 */
export function runPlan(segments, overrides = {}) {
  return calculatePensionPlan({
    segments,
    policyConfig,
    ratesToCNY,
    ...PLAN_DEFAULTS,
    ...overrides
  });
}

/** 金额统一保留两位的辅助（注意：是四舍五入到 2 位，不是截断） */
export const round2 = (value) => Math.round(value * 100) / 100;

/**
 * 浮点近似比较：**绝对容差**（与各文件原有的本地实现保持一致）。
 * 默认 1e-2，金额类断言传入更小的值（如 1e-9）时按绝对值比较。
 */
export function approxEqual(actual, expected, tolerance = 1e-2, message = "") {
  assert.ok(
    Math.abs(actual - expected) <= tolerance,
    `${message} 期望约 ${expected}，实际得到 ${actual}（允许误差 ${tolerance}）`
  );
}

/** 取快照：统一用 JSON.stringify，避免各文件各写一种序列化 */
export const snapshotOf = (value) => JSON.stringify(value);

/** 断言对象自快照以来未被原地修改 */
export function assertUnchanged(value, snapshot, message = "输入不应被原地修改") {
  assert.equal(JSON.stringify(value), snapshot, message);
}
