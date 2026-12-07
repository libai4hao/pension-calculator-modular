function createSegmentId() {
  const cryptoApi = globalThis.crypto;
  if (cryptoApi && typeof cryptoApi.randomUUID === "function") {
    return cryptoApi.randomUUID();
  }
  return `seg-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

const SUPPORTED_SCHEMAS = {
  "pension-calculator-plan": 1,
  // 报告 v2 携带 policyOverrides；仍兼容 v1（无补丁）的旧文件
  "pension-calculator-comparison-report": 2
};

function importerError(code, message) {
  const err = new Error(message);
  err.code = code;
  return err;
}

function parseJsonText(raw) {
  try {
    return JSON.parse(raw);
  } catch {
    throw importerError("INVALID_JSON", "非法 JSON 格式：无法解析文本内容");
  }
}

function isPlainObjectValue(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

/**
 * 校验报告 schema 版本。单个方案对象通常不带 schema，视为合法。
 * 返回 { code, message } 或 null。
 */
function validateSchemaVersion(parsed) {
  if (parsed?.schema === undefined) return null;

  const matched = /^(.+)\.(v\d+)$/.exec(String(parsed.schema));
  if (!matched) {
    return {
      code: "SCHEMA_MISMATCH",
      message: `schema 标识格式非法：${String(parsed.schema)}，期望形如 pension-calculator-comparison-report.v1`
    };
  }

  const [, schemaName, versionText] = matched;
  const supportedMajor = SUPPORTED_SCHEMAS[schemaName];
  if (supportedMajor === undefined) {
    return {
      code: "SCHEMA_MISMATCH",
      message: `不支持的 schema 标识：${parsed.schema}，仅支持 ${Object.keys(SUPPORTED_SCHEMAS).map((k) => `${k}.v1`).join(" 与 ")}`
    };
  }

  const major = Number(versionText.slice(1));
  // 允许读取同标识的旧版本（如报告 v1），只是缺少新字段；未来版本不兼容
  if (!Number.isInteger(major) || major < 1 || major > supportedMajor) {
    return {
      code: "UNSUPPORTED_VERSION",
      message: `不兼容的报告版本：${parsed.schema}，当前支持 ${schemaName}.v1 至 ${schemaName}.v${supportedMajor}`
    };
  }

  return null;
}

/**
 * 统一的导入入口：不抛异常，返回 { ok, error, errorCode, data }。
 * - INVALID_JSON：文本无法解析
 * - INVALID_SCHEMA：根节点类型非法
 * - MISSING_REQUIRED_FIELDS：缺少 segments 或必要字段
 * - SCHEMA_MISMATCH / UNSUPPORTED_VERSION：报告版本不兼容
 */
export function importPlanOrReport(input, profiles = {}, fallbackProfileKey = "CN_SH_2026") {
  let parsed;
  try {
    parsed = typeof input === "string" ? parseJsonText(input) : input;
  } catch (err) {
    return { ok: false, error: err.message, errorCode: err.code || "INVALID_JSON", data: null };
  }

  // 根节点必须是对象：null / 数组 / 数字 / 字符串（含 JSON 字符串字面量）一律拒绝，
  // 否则把已解析的字符串再交给 normalizeImportedPlan 会被二次 JSON.parse 误判为 INVALID_JSON。
  if (!isPlainObjectValue(parsed)) {
    return { ok: false, error: "方案根结构必须是 JSON 对象", errorCode: "INVALID_SCHEMA", data: null };
  }

  try {
    const data = buildImportResult(parsed, profiles, fallbackProfileKey);
    return { ok: true, error: null, errorCode: null, data };
  } catch (err) {
    return { ok: false, error: err.message, errorCode: err.code || "INVALID_SCHEMA", data: null };
  }
}

/**
 * 构建导入结果：单方案返回 { name, settings, segments }；
 * 对比报告额外返回 { activePlanKey, plans: { A, B } }，并让顶层 settings/segments 指向激活方案，兼容单方案调用方。
 */
function detectSchemaVersion(parsed) {
  const declared = Number(parsed?.schemaVersion);
  if (Number.isInteger(declared) && declared > 0) return declared;
  const matched = /^.+\.v(\d+)$/.exec(String(parsed?.schema || ""));
  return matched ? Number(matched[1]) : 1;
}

/** 只接受 "profileKey -> 普通对象" 的补丁；非法条目直接丢弃，不让导入因补丁报错 */
function normalizeReportOverrides(value) {
  if (!isPlainObjectValue(value)) return {};
  const out = {};
  for (const [profileKey, patch] of Object.entries(value)) {
    if (!isPlainObjectValue(patch)) continue;
    out[profileKey] = JSON.parse(JSON.stringify(patch));
  }
  return out;
}

function buildImportResult(parsed, profiles, fallbackProfileKey) {
  const schemaIssue = validateSchemaVersion(parsed);
  if (schemaIssue) {
    throw importerError(schemaIssue.code, schemaIssue.message);
  }

  if (!isPlainObjectValue(parsed.plans)) {
    return normalizeSinglePlan(parsed, profiles, fallbackProfileKey);
  }

  const plans = {};
  for (const key of ["A", "B"]) {
    if (isPlainObjectValue(parsed.plans[key])) {
      plans[key] = normalizeSinglePlan(parsed.plans[key], profiles, fallbackProfileKey);
    }
  }

  if (Object.keys(plans).length === 0) {
    throw importerError("MISSING_REQUIRED_FIELDS", "对比报告缺少可恢复的方案对象");
  }

  const activePlanKey = plans[parsed.activePlanKey] ? parsed.activePlanKey : Object.keys(plans)[0];
  const activePlan = plans[activePlanKey];

  return {
    activePlanKey,
    plans,
    // v2：补丁本体 + 规则库版本，供页面导入后原样回放
    schemaVersion: detectSchemaVersion(parsed),
    policyOverrides: normalizeReportOverrides(parsed.policyOverrides),
    baseConfigVersion:
      typeof parsed.baseConfigVersion === "string" ? parsed.baseConfigVersion : null,
    name: activePlan.name,
    settings: activePlan.settings,
    segments: activePlan.segments
  };
}

/**
 * 解析并校验导入的方案 JSON 文本或对象，返回归一化后的 { settings, segments }。
 * 若格式非法或核心数值字段缺失/无效，抛出明确 Error。
 */
export function normalizeImportedPlan(input, profiles = {}, fallbackProfileKey = "CN_SH_2026") {
  let parsed;
  if (typeof input === "string") {
    try {
      parsed = JSON.parse(input);
    } catch {
      throw importerError("INVALID_JSON", "非法 JSON 格式：无法解析文本内容");
    }
  } else {
    parsed = input;
  }

  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw importerError("INVALID_SCHEMA", "方案根结构必须是 JSON 对象");
  }

  const schemaIssue = validateSchemaVersion(parsed);
  if (schemaIssue) {
    throw importerError(schemaIssue.code, schemaIssue.message);
  }

  // 兼容单方案结构与嵌套在 plans[activePlanKey] 中的对比报告结构
  const activeKey = resolveActivePlanKey(parsed);
  const candidatePlan = activeKey ? parsed.plans[activeKey] : parsed;

  return normalizeSinglePlan(candidatePlan, profiles, fallbackProfileKey);
}

function resolveActivePlanKey(parsed) {
  if (typeof parsed.activePlanKey === "string" && parsed.plans?.[parsed.activePlanKey]) {
    return parsed.activePlanKey;
  }
  return parsed.plans?.A ? "A" : null;
}

function normalizeSinglePlan(candidatePlan, profiles = {}, fallbackProfileKey = "CN_SH_2026") {
  if (!candidatePlan || typeof candidatePlan !== "object" || Array.isArray(candidatePlan)) {
    throw importerError("MISSING_REQUIRED_FIELDS", "缺少有效的方案对象");
  }

  // 允许空 segments（[]）：作为"空方案"合法导入，引擎会测算为 0 年 0 元；
  // 但 segments 缺失或不是数组仍视为结构错误，避免把 undefined 当成空方案静默吃掉。
  if (!Array.isArray(candidatePlan.segments)) {
    throw importerError("MISSING_REQUIRED_FIELDS", "JSON 缺少有效的 segments 数组");
  }

  const profileKeys = Object.keys(profiles || {});
  const defaultKey =
    profiles && Object.prototype.hasOwnProperty.call(profiles, fallbackProfileKey)
      ? fallbackProfileKey
      : profileKeys[0] || "CN_SH_2026";

  const normalizedSegments = candidatePlan.segments.map((seg, idx) => {
    if (!seg || typeof seg !== "object" || Array.isArray(seg)) {
      throw importerError("MISSING_REQUIRED_FIELDS", `第 ${idx + 1} 段经历格式无效`);
    }

    if (
      seg.startYear === undefined ||
      seg.startYear === null ||
      seg.startYear === "" ||
      seg.endYear === undefined ||
      seg.endYear === null ||
      seg.endYear === "" ||
      seg.monthlySalary === undefined ||
      seg.monthlySalary === null ||
      seg.monthlySalary === ""
    ) {
      throw importerError("MISSING_REQUIRED_FIELDS", `第 ${idx + 1} 段经历缺少起止年份或月收入字段`);
    }

    const startYear = Number(seg.startYear);
    const endYear = Number(seg.endYear);
    const monthlySalary = Number(seg.monthlySalary);

    if (!Number.isFinite(startYear) || !Number.isFinite(endYear) || !Number.isFinite(monthlySalary)) {
      throw importerError("MISSING_REQUIRED_FIELDS", `第 ${idx + 1} 段经历包含非合法数值`);
    }

    const rawGrowth =
      seg.wageGrowthRate === undefined || seg.wageGrowthRate === null || seg.wageGrowthRate === ""
        ? 0
        : Number(seg.wageGrowthRate);
    const wageGrowthRate = Number.isFinite(rawGrowth) ? rawGrowth : 0;

    const hasKnownProfile =
      typeof seg.profileKey === "string" &&
      Object.prototype.hasOwnProperty.call(profiles || {}, seg.profileKey);
    const profileKey = hasKnownProfile ? seg.profileKey : defaultKey;

    const id =
      typeof seg.id === "string" && seg.id.trim().length > 0
        ? seg.id.trim()
        : createSegmentId();

    return {
      id,
      profileKey,
      startYear,
      endYear,
      monthlySalary,
      wageGrowthRate
    };
  });

  const settings =
    candidatePlan.settings && typeof candidatePlan.settings === "object" && !Array.isArray(candidatePlan.settings)
      ? candidatePlan.settings
      : {};

  const name = typeof candidatePlan.name === "string" ? candidatePlan.name : "";

  return {
    name,
    settings,
    segments: normalizedSegments
  };
}

