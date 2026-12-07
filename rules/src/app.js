import { calculatePensionPlan } from "../engine/calculator.js";
import { applyPolicyOverrides } from "../engine/policy-resolver.js";
import { buildComparisonDiff } from "../engine/comparison.js";
import { importPlanOrReport } from "../engine/plan-importer.js";
import { partitionCalculationAlerts, buildAlertBoxesHtml, buildTotalizationHtml, buildComparisonDiffHtml } from "../engine/alert-presenter.js";
import { shiftSegmentStartYear, removeSegmentAtIndex, insertGapDraftSegment, trimOverlappingSegmentEnd, splitOverlappingSegment } from "../engine/timeline-actions.js";
import { serializeComparisonReport } from "../engine/report-exporter.js";

// 页面统一走账本引擎；legacy 仅保留给导入兼容与旧口径对照
const PAGE_ENGINE_MODE = "ledger";

const DEFAULT_SETTINGS = {
  currentAge: 35,
  retireAge: 63,
  inflationRate: 2.0,
  displayCurrency: "CNY",
  ratesToCNY: { CNY: 1, SGD: 5.4, EUR: 7.8, USD: 7.2, JPY: 0.048, GBP: 9.2 }
};

function createDefaultPlan(name, overrides = {}) {
  return {
    name,
    settings: {
      ...DEFAULT_SETTINGS,
      ...(overrides.settings || {}),
      ratesToCNY: {
        ...DEFAULT_SETTINGS.ratesToCNY,
        ...((overrides.settings && overrides.settings.ratesToCNY) || {})
      }
    },
    segments: overrides.segments || [
      {
        id: crypto.randomUUID(),
        profileKey: "CN_SH_2026",
        startYear: 2020,
        endYear: 2026,
        monthlySalary: 18000,
        wageGrowthRate: 4.0
      },
      {
        id: crypto.randomUUID(),
        profileKey: "SG_CPF_2026_FRS",
        startYear: 2026,
        endYear: 2030,
        monthlySalary: 7500,
        wageGrowthRate: 3.5
      }
    ]
  };
}

const state = {
  policyConfig: null,
  // 政策情景覆盖：形如 { CN_SH_2026: { params: { maxBase: 46000 }, scenarioNote: "..." } }
  // 原始规则永不改写，每次测算前由 applyPolicyOverrides 派生一份新配置。
  policyOverrides: {},
  lastOverrideReport: null,
  // 最近一次删除的分段快照，用于"撤销删除"
  lastRemovedSegment: null,
  // 删除按钮的两段式确认定时器
  removeConfirmTimer: null,
  // legacy 对照用的政策年切分开关；账本模式按制度/城市合并，计算时忽略该值
  autoSplitByPolicy: false,
  fxConfig: null,
  activePlanKey: "A",
  plans: {
    A: createDefaultPlan("方案 A", {
      segments: [
        {
          id: crypto.randomUUID(),
          profileKey: "CN_SH_2026",
          startYear: 2020,
          endYear: 2026,
          monthlySalary: 18000,
          wageGrowthRate: 4.0
        },
        {
          id: crypto.randomUUID(),
          profileKey: "SG_CPF_2026_FRS",
          startYear: 2026,
          endYear: 2030,
          monthlySalary: 7500,
          wageGrowthRate: 3.5
        },
        {
          id: crypto.randomUUID(),
          profileKey: "DE_DRV_2026",
          startYear: 2031,
          endYear: 2036,
          monthlySalary: 4600,
          wageGrowthRate: 2.5
        }
      ]
    }),
    B: createDefaultPlan("方案 B", {
      settings: { retireAge: 65, inflationRate: 2.0 },
      segments: [
        {
          id: crypto.randomUUID(),
          profileKey: "CN_SH_2026",
          startYear: 2020,
          endYear: 2026,
          monthlySalary: 18000,
          wageGrowthRate: 4.0
        },
        {
          id: crypto.randomUUID(),
          profileKey: "DE_DRV_2026",
          startYear: 2026,
          endYear: 2032,
          monthlySalary: 4800,
          wageGrowthRate: 2.5
        }
      ]
    })
  }
};

function getActivePlan() {
  return state.plans[state.activePlanKey];
}

/**
 * 派生当前生效的规则配置：原始 state.policyConfig 不被改写，
 * 每次调用都基于覆盖生成新对象（纯函数），并把覆盖结果记录到 state.lastOverrideReport。
 */
function getEffectivePolicyConfig() {
  if (!state.policyConfig) return null;
  const overrides = state.policyOverrides || {};
  if (Object.keys(overrides).length === 0) {
    state.lastOverrideReport = null;
    return state.policyConfig;
  }
  const applied = applyPolicyOverrides(state.policyConfig, overrides);
  state.lastOverrideReport = {
    appliedProfileKeys: applied.appliedProfileKeys,
    unmatchedProfileKeys: applied.unmatchedProfileKeys
  };
  return applied.policyConfig;
}

/**
 * 设置/清除政策情景覆盖（页面上的表单控件尚未定型，先开放这个入口）。
 * 返回 { appliedProfileKeys, unmatchedProfileKeys }，便于调用方判断是否命中。
 */
function setPolicyOverrides(overrides = {}) {
  state.policyOverrides = overrides && typeof overrides === "object" && !Array.isArray(overrides) ? overrides : {};
  recalculate();
  return state.lastOverrideReport || { appliedProfileKeys: [], unmatchedProfileKeys: [] };
}

function clearPolicyOverrides() {
  state.policyOverrides = {};
  recalculate();
}

function getOtherPlanKey() {
  return state.activePlanKey === "A" ? "B" : "A";
}

async function init() {
  const [policyRes, fxRes] = await Promise.all([
    fetch("./rules/policies.json"),
    fetch("./rules/fx-defaults.json")
  ]);
  state.policyConfig = await policyRes.json();
  state.fxConfig = await fxRes.json();

  // 以 fx-defaults.json 为基准刷新两套方案的默认汇率（未自定义过时保持同步）
  for (const key of ["A", "B"]) {
    const plan = state.plans[key];
    plan.settings.ratesToCNY = {
      ...plan.settings.ratesToCNY,
      ...state.fxConfig.ratesToCNY
    };
  }

  bindEvents();
  // 页面固定 ledger，政策年切分开关不参与测算；隐藏避免成为无效控件
  const autoSplitLabel = document.getElementById("autoSplitLabel");
  if (autoSplitLabel && PAGE_ENGINE_MODE === "ledger") autoSplitLabel.hidden = true;
  syncFormFromPlan(getActivePlan());
  initOverridePanel();
  renderPlanTabs();
  renderSegments();
  recalculate();

  // 政策情景覆盖的调用入口。表单控件尚未定型，先开放给控制台/自动化验证：
  //   __pensionApp.setPolicyOverrides({ CN_SH_2026: { params: { maxBase: 46000 } } })
  //   __pensionApp.clearPolicyOverrides()
  window.__pensionApp = Object.freeze({
    setPolicyOverrides,
    clearPolicyOverrides,
    getPolicyOverrides: () => structuredClone(state.policyOverrides),
    getLastOverrideReport: () => structuredClone(state.lastOverrideReport)
  });
}

function applyOverlapAction(action, secondSegmentIndex, nextStartYear) {
  const activePlan = getActivePlan();
  const idx = Number(secondSegmentIndex) - 1;
  if (!Number.isInteger(idx) || idx < 0 || idx >= activePlan.segments.length) return;

  if (action === "shift-start") {
    const targetStart = Number(nextStartYear);
    if (!Number.isFinite(targetStart)) return;

    activePlan.segments = shiftSegmentStartYear(
      activePlan.segments,
      secondSegmentIndex,
      targetStart
    );

    renderSegments();
    recalculate();
    focusSegmentRow(idx + 1);
  } else if (action === "delete-second") {
    if (activePlan.segments.length <= 1) return;

    activePlan.segments = removeSegmentAtIndex(activePlan.segments, secondSegmentIndex);
    renderSegments();
    recalculate();
  }
}

function applyOverlapTrimSplit(action, segmentId, value) {
  const activePlan = getActivePlan();
  if (!segmentId || !Array.isArray(activePlan.segments)) return;

  const target = activePlan.segments.find((seg) => seg.id === segmentId);
  if (!target) return;

  let nextSegments;
  if (action === "trim-end") {
    nextSegments = trimOverlappingSegmentEnd(activePlan.segments, segmentId, {
      startYear: Number(target.startYear),
      endYear: value
    });
  } else {
    nextSegments = splitOverlappingSegment(activePlan.segments, segmentId, value);
  }

  // 纯函数在非法输入下原样返回，用它来判断是否真的发生了变更，避免无效重算
  if (JSON.stringify(nextSegments) === JSON.stringify(activePlan.segments)) {
    return;
  }

  activePlan.segments = nextSegments;
  renderSegments();
  recalculate();

  const focusIndex = nextSegments.findIndex((seg) => seg.id === segmentId) + 1;
  if (focusIndex > 0) {
    focusSegmentRow(focusIndex);
  }
}

function handleTimelineActionButton(btn) {
  const action = btn.dataset.action;
  const activePlan = getActivePlan();
  const fallbackProfileKey = Object.keys(state.policyConfig?.profiles || {})[0] || "CN_SH_2026";

  if (action === "insert-gap-draft") {
    const gap = {
      gapStart: Number(btn.dataset.gapStart),
      gapEnd: Number(btn.dataset.gapEnd),
      firstSegment: Number(btn.dataset.firstSegment),
      secondSegment: Number(btn.dataset.secondSegment)
    };
    const { segments, insertedIndex } = insertGapDraftSegment(activePlan.segments, gap, {
      fallbackProfileKey
    });
    if (insertedIndex > 0) {
      activePlan.segments = segments;
      renderSegments();
      recalculate();
      focusSegmentRow(insertedIndex);
    }
    return;
  }

  if (action === "trim-end") {
    const endYear = Number(btn.dataset.endYear);
    if (!Number.isInteger(endYear)) return;
    applyOverlapTrimSplit(action, btn.dataset.segmentId, endYear);
    return;
  }

  if (action === "split-segment") {
    const splitYear = Number(btn.dataset.splitYear);
    if (!Number.isInteger(splitYear)) return;
    applyOverlapTrimSplit(action, btn.dataset.segmentId, splitYear);
    return;
  }

  applyOverlapAction(action, btn.dataset.secondSegment, btn.dataset.nextStart);
}

function bindEvents() {
  document.getElementById("addSegmentBtn").addEventListener("click", () => {
    const plan = getActivePlan();
    const last = plan.segments[plan.segments.length - 1];
    const nextStart = last ? Number(last.endYear) + 1 : 2026;
    plan.segments.push({
      id: crypto.randomUUID(),
      profileKey: "CN_BJ_2026",
      startYear: nextStart,
      endYear: nextStart + 5,
      monthlySalary: 16000,
      wageGrowthRate: 3.5
    });
    renderSegments();
    recalculate();
  });

  document.getElementById("recalcBtn").addEventListener("click", recalculate);

  const autoSplitToggle = document.getElementById("autoSplitToggle");
  if (autoSplitToggle) {
    autoSplitToggle.checked = state.autoSplitByPolicy;
    autoSplitToggle.addEventListener("change", (e) => {
      state.autoSplitByPolicy = Boolean(e.target.checked);
      recalculate();
    });
  }

  document.getElementById("switchPlanABtn").addEventListener("click", () => switchPlan("A"));
  document.getElementById("switchPlanBBtn").addEventListener("click", () => switchPlan("B"));
  document.getElementById("cloneToOtherPlanBtn").addEventListener("click", cloneActivePlanToOther);

  document.getElementById("exportPlanBtn").addEventListener("click", exportComparisonReportJson);
  document.getElementById("copyReportBtn").addEventListener("click", copyComparisonReportJson);
  document.getElementById("importPlanBtn").addEventListener("click", () => {
    document.getElementById("importPlanInput").click();
  });
  document.getElementById("importPlanInput").addEventListener("change", (e) => {
    const file = e.target.files?.[0];
    importPlanJson(file);
  });

  ["currentAge", "retireAge", "inflationRate", "displayCurrency", "fxSgdToCny", "fxEurToCny"].forEach((id) => {
    document.getElementById(id).addEventListener("change", recalculate);
  });

  // 定位按钮与修复按钮分布在 #timelineAlertsBox、#warningsBox、#totalizationBox 三个兄弟容器里，
  // 早先只把委托绑在 #timelineAlertsBox 上，导致"超出政策生效区间"等提醒里的「第 N 段」点了没反应。
  document.addEventListener("click", (event) => {
    const actionBtn = event.target.closest(".overlap-action-btn");
    if (actionBtn) {
      handleTimelineActionButton(actionBtn);
      return;
    }

    const jumpBtn = event.target.closest(".segment-jump-btn");
    if (jumpBtn) {
      focusSegmentRow(jumpBtn.dataset.segmentIndex);
    }
  });
}

/**
 * 页面汇率读取的唯一入口：输入框 → state.fxConfig（fx-defaults.json）→ 内置兜底。
 * 之前每个字段各自写死 `|| 5.4` / `|| 7.2` 之类，值与 fx-defaults.json 重复且容易漂移。
 */
function readFxRateFromForm(inputId, currency) {
  const raw = Number(document.getElementById(inputId)?.value);
  if (Number.isFinite(raw) && raw > 0) return raw;
  const fromFxConfig = Number(state.fxConfig?.ratesToCNY?.[currency]);
  if (Number.isFinite(fromFxConfig) && fromFxConfig > 0) return fromFxConfig;
  return DEFAULT_SETTINGS.ratesToCNY[currency];
}

function syncFormFromPlan(plan) {
  const s = plan.settings;
  document.getElementById("currentAge").value = s.currentAge ?? 35;
  document.getElementById("retireAge").value = s.retireAge ?? 63;
  document.getElementById("inflationRate").value = s.inflationRate ?? 2.0;
  document.getElementById("displayCurrency").value = s.displayCurrency || "CNY";
  for (const [inputId, currency] of [
    ["fxSgdToCny", "SGD"],
    ["fxEurToCny", "EUR"],
    ["fxUsdToCny", "USD"],
    ["fxJpyToCny", "JPY"],
    ["fxGbpToCny", "GBP"]
  ]) {
    const input = document.getElementById(inputId);
    if (!input) continue;
    input.value =
      s.ratesToCNY?.[currency] ?? state.fxConfig?.ratesToCNY?.[currency] ?? DEFAULT_SETTINGS.ratesToCNY[currency];
  }
}

function captureFormToPlan(plan) {
  plan.settings = {
    currentAge: Number(document.getElementById("currentAge").value) || 35,
    retireAge: Number(document.getElementById("retireAge").value) || 63,
    inflationRate: Number(document.getElementById("inflationRate").value) || 0,
    displayCurrency: document.getElementById("displayCurrency").value,
    ratesToCNY: {
      CNY: 1,
      SGD: readFxRateFromForm("fxSgdToCny", "SGD"),
      EUR: readFxRateFromForm("fxEurToCny", "EUR"),
      USD: readFxRateFromForm("fxUsdToCny", "USD"),
      JPY: readFxRateFromForm("fxJpyToCny", "JPY"),
      GBP: readFxRateFromForm("fxGbpToCny", "GBP")
    }
  };
}

function switchPlan(key) {
  if (!state.plans[key] || key === state.activePlanKey) return;
  captureFormToPlan(getActivePlan());
  state.activePlanKey = key;
  syncFormFromPlan(getActivePlan());
  renderPlanTabs();
  renderSegments();
  recalculate();
}

function cloneActivePlanToOther() {
  captureFormToPlan(getActivePlan());
  const source = getActivePlan();
  const targetKey = getOtherPlanKey();
  const cloned = structuredClone(source);
  cloned.name = `方案 ${targetKey}`;
  cloned.segments = cloned.segments.map((seg) => ({ ...seg, id: crypto.randomUUID() }));
  state.plans[targetKey] = cloned;
  recalculate();
}

function runSinglePlanCalculation(plan) {
  const s = plan.settings;
  return calculatePensionPlan({
    segments: plan.segments,
    policyConfig: getEffectivePolicyConfig(),
    currentAge: s.currentAge,
    retireAge: s.retireAge,
    inflationRatePercent: s.inflationRate,
    displayCurrency: s.displayCurrency,
    ratesToCNY: s.ratesToCNY,
    autoSplitByPolicy: state.autoSplitByPolicy,
    engineMode: PAGE_ENGINE_MODE
  });
}

function formatSigned(val, unit = "") {
  const sign = val > 0 ? "+" : "";
  return `${sign}${val.toFixed(2)}${unit ? ` ${unit}` : ""}`;
}

function normalizeImportedSettings(input = {}, fallback) {
  const base = structuredClone(fallback.settings);
  const num = (value, def) => (Number.isFinite(Number(value)) ? Number(value) : def);

  base.currentAge = num(input.currentAge, base.currentAge);
  base.retireAge = num(input.retireAge, base.retireAge);
  base.inflationRate = num(input.inflationRate, base.inflationRate);
  if (["CNY", "SGD", "EUR"].includes(input.displayCurrency)) {
    base.displayCurrency = input.displayCurrency;
  }

  const rates = input.ratesToCNY || {};
  for (const key of ["SGD", "EUR", "USD", "JPY", "GBP"]) {
    if (Number.isFinite(Number(rates[key]))) {
      base.ratesToCNY[key] = Number(rates[key]);
    }
  }
  return base;
}

function createCurrentComparisonReportText() {
  const activePlan = getActivePlan();
  captureFormToPlan(activePlan);

  const resultA = runSinglePlanCalculation(state.plans.A);
  const resultB = runSinglePlanCalculation(state.plans.B);

  return serializeComparisonReport({
    activePlanKey: state.activePlanKey,
    planA: state.plans.A,
    planB: state.plans.B,
    resultA,
    resultB,
    policyOverrides: state.policyOverrides,
    baseConfigVersion: state.policyConfig?.version ?? null
  });
}

let copyStatusTimer = null;

function setCopyStatus(message, isError = false) {
  const el = document.getElementById("copyStatus");
  if (!el) return;

  el.textContent = message;
  el.classList.toggle("error", Boolean(isError));
  el.classList.add("visible");

  if (copyStatusTimer) {
    clearTimeout(copyStatusTimer);
  }
  copyStatusTimer = setTimeout(() => {
    el.classList.remove("visible", "error");
    el.textContent = "";
  }, 3000);
}

async function copyTextToClipboard(text) {
  if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
    await navigator.clipboard.writeText(text);
    return;
  }

  const textarea = document.createElement("textarea");
  textarea.value = text;
  textarea.setAttribute("readonly", "");
  textarea.style.position = "fixed";
  textarea.style.opacity = "0";
  document.body.appendChild(textarea);
  textarea.select();

  const ok = document.execCommand("copy");
  document.body.removeChild(textarea);
  if (!ok) {
    throw new Error("当前浏览器环境不支持剪贴板写入");
  }
}

async function copyComparisonReportJson() {
  if (!state.policyConfig) return;

  try {
    const jsonStr = createCurrentComparisonReportText();
    await copyTextToClipboard(jsonStr);
    setCopyStatus("已复制方案对比 JSON 报告到剪贴板");
  } catch (err) {
    setCopyStatus(`复制失败：${err.message}`, true);
  }
}

function exportComparisonReportJson() {
  if (!state.policyConfig) return;

  const jsonStr = createCurrentComparisonReportText();
  const blob = new Blob([jsonStr], { type: "application/json;charset=utf-8" });
  const url = URL.createObjectURL(blob);

  const link = document.createElement("a");
  link.href = url;
  link.download = "pension-comparison-report.json";
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}

async function importPlanJson(file) {
  if (!file) return;
  try {
    const text = await file.text();
    const profiles = state.policyConfig?.profiles || {};
    const result = importPlanOrReport(text, profiles, "CN_SH_2026");
    if (!result.ok) {
      throw new Error(result.error || "导入失败");
    }

    const data = result.data;
    // v2 报告会带上覆盖补丁：先恢复补丁，再按生效配置重算，模拟情景才能原样复现
    if (data.policyOverrides && Object.keys(data.policyOverrides).length > 0) {
      state.policyOverrides = data.policyOverrides;
      const incomingVersion = data.baseConfigVersion;
      const currentVersion = state.policyConfig?.version;
      if (incomingVersion && currentVersion && incomingVersion !== currentVersion) {
        setCopyStatus(
          `报告基于规则库 ${incomingVersion}，当前为 ${currentVersion}，补丁已按当前规则重算`,
          true
        );
      }
    } else {
      state.policyOverrides = {};
    }
    if (data.plans) {
      // 完整对比报告：A/B 双方案一起恢复，并按 activePlanKey 切到激活方案
      for (const key of ["A", "B"]) {
        const incoming = data.plans[key];
        if (!incoming) continue;
        const plan = state.plans[key];
        if (incoming.name) plan.name = incoming.name;
        if (incoming.settings && Object.keys(incoming.settings).length > 0) {
          plan.settings = normalizeImportedSettings(incoming.settings, plan);
        }
        plan.segments = incoming.segments;
      }
      state.activePlanKey = data.activePlanKey === "B" ? "B" : "A";
      renderPlanTabs();
    } else {
      const plan = getActivePlan();
      if (data.settings && Object.keys(data.settings).length > 0) {
        plan.settings = normalizeImportedSettings(data.settings, plan);
      }
      plan.segments = data.segments;
    }

    syncFormFromPlan(getActivePlan());
    renderOverrideSummary();
    renderSegments();
    recalculate();
  } catch (err) {
    alert(`导入方案 JSON 失败：${err.message}`);
  } finally {
    document.getElementById("importPlanInput").value = "";
  }
}

function renderPlanTabs() {
  document.getElementById("switchPlanABtn").classList.toggle("active-plan", state.activePlanKey === "A");
  document.getElementById("switchPlanBBtn").classList.toggle("active-plan", state.activePlanKey === "B");
}

function renderSegments() {
  const profiles = state.policyConfig.profiles;
  const container = document.getElementById("segmentsContainer");
  const plan = getActivePlan();

  container.innerHTML = plan.segments.map((seg, idx) => {
    const prof = profiles[seg.profileKey] || Object.values(profiles)[0];
    return `
      <div class="segment-item segment-row" data-id="${seg.id}" data-segment-index="${idx + 1}">
        <div class="segment-top">
          <div>
            <strong>第 ${idx + 1} 段</strong>
            <span class="badge" aria-label="地区：${prof.region}">${prof.region}</span>
            <span class="badge" aria-label="策略：${prof.strategyId}">策略: ${prof.strategyId}</span>
            <span class="badge" aria-label="币种：${prof.currency}">币种: ${prof.currency}</span>
          </div>
          <button type="button" class="danger remove-seg-btn">删除</button>
        </div>
        <div class="grid">
          <label>
            国家/地区/政策阶段
            <select class="seg-profile">
              ${Object.entries(profiles).map(([k, v]) =>
                `<option value="${k}" ${k === seg.profileKey ? "selected" : ""}>${v.label}</option>`
              ).join("")}
            </select>
          </label>
          <label>
            开始年份
            <input class="seg-start" type="number" value="${seg.startYear}" />
          </label>
          <label>
            结束年份（含）
            <input class="seg-end" type="number" value="${seg.endYear}" />
          </label>
          <label>
            起始月收入（${prof.currency}）
            <input class="seg-salary" type="number" value="${seg.monthlySalary}" />
          </label>
          <label>
            年均工资增长率（%）
            <input class="seg-growth" type="number" step="0.1" value="${seg.wageGrowthRate}" />
          </label>
        </div>
        <div class="meta-note">${prof.note || ""}</div>
      </div>
    `;
  }).join("");

  renderRemovedSegmentUndo(plan);

  container.querySelectorAll(".segment-item").forEach((el) => {
    const id = el.dataset.id;
    const seg = plan.segments.find((s) => s.id === id);
    if (!seg) return;
    // 行序号来自 data-segment-index（1 起），渲染回调里的 idx / prof 不在这个作用域
    const idx = Number(el.dataset.segmentIndex) - 1;
    const prof = profiles[seg.profileKey] || Object.values(profiles)[0];

    const removeBtn = el.querySelector(".remove-seg-btn");
    const resetRemoveBtn = () => {
      removeBtn.dataset.confirming = "";
      removeBtn.textContent = "删除";
      removeBtn.classList.remove("confirming");
    };
    removeBtn.setAttribute("aria-label", `删除第 ${idx + 1} 段（${prof.region} ${seg.startYear}-${seg.endYear}）`);
    removeBtn.addEventListener("click", () => {
      if (plan.segments.length <= 1) return;
      // 两段式确认：第一次点击只把按钮变成"确认删除？"，4 秒内再点才真正删除
      if (removeBtn.dataset.confirming !== "1") {
        removeBtn.dataset.confirming = "1";
        removeBtn.textContent = "确认删除？";
        removeBtn.classList.add("confirming");
        removeBtn.setAttribute("aria-label", `再次点击确认删除第 ${idx + 1} 段（${prof.region}）`);
        clearTimeout(state.removeConfirmTimer);
        state.removeConfirmTimer = setTimeout(resetRemoveBtn, 4000);
        return;
      }
      clearTimeout(state.removeConfirmTimer);
      resetRemoveBtn();
      state.lastRemovedSegment = {
        planKey: state.activePlanKey,
        index: idx,
        segment: structuredClone(seg)
      };
      plan.segments = plan.segments.filter((s) => s.id !== id);
      renderSegments();
      recalculate();
    });
    el.querySelector(".seg-profile").addEventListener("change", (e) => {
      seg.profileKey = e.target.value;
      renderSegments();
      recalculate();
    });
    el.querySelector(".seg-start").addEventListener("change", (e) => {
      seg.startYear = Number(e.target.value);
      recalculate();
    });
    el.querySelector(".seg-end").addEventListener("change", (e) => {
      seg.endYear = Number(e.target.value);
      recalculate();
    });
    el.querySelector(".seg-salary").addEventListener("change", (e) => {
      seg.monthlySalary = Number(e.target.value);
      recalculate();
    });
    el.querySelector(".seg-growth").addEventListener("change", (e) => {
      seg.wageGrowthRate = Number(e.target.value);
      recalculate();
    });
  });
}

let highlightTimer = null;

/** 删除分段后的撤销条：只保留最近一次删除，切换方案后不再显示 */
function renderRemovedSegmentUndo(plan) {
  const box = document.getElementById("segmentUndoBox");
  if (!box) return;
  const removed = state.lastRemovedSegment;
  if (!removed || removed.planKey !== state.activePlanKey) {
    box.innerHTML = "";
    box.hidden = true;
    return;
  }
  box.hidden = false;
  const seg = removed.segment;
  const label = state.policyConfig?.profiles?.[seg.profileKey]?.region || seg.profileKey;
  box.innerHTML = `
    <div class="info-card undo-card" role="status">
      <span>已删除第 ${removed.index + 1} 段（${escapeText(label)} ${seg.startYear}-${seg.endYear}），共 ${plan.segments.length} 段。</span>
      <button id="undoRemoveSegBtn" type="button" aria-label="撤销删除，恢复刚刚删除的分段">撤销删除</button>
    </div>
  `;
  box.querySelector("#undoRemoveSegBtn")?.addEventListener("click", () => {
    if (removed.planKey !== state.activePlanKey) return;
    const target = state.plans[removed.planKey];
    const next = [...target.segments];
    next.splice(Math.min(removed.index, next.length), 0, removed.segment);
    target.segments = next;
    state.lastRemovedSegment = null;
    renderSegments();
    recalculate();
  });
}

function focusSegmentRow(segmentIndex) {
  const idx = Number(segmentIndex);
  if (!Number.isInteger(idx) || idx < 1) return;

  const row = document.querySelector(
    `#segmentsContainer .segment-row[data-segment-index="${idx}"]`
  );
  if (!row) return;

  document
    .querySelectorAll("#segmentsContainer .segment-row.is-highlighted")
    .forEach((el) => el.classList.remove("is-highlighted"));

  row.classList.add("is-highlighted");
  row.scrollIntoView({ behavior: "smooth", block: "center" });

  // 聚焦行内起止年份输入框，方便直接修改
  const focusable = row.querySelector("input.seg-start") || row.querySelector("input, select");
  if (focusable && typeof focusable.focus === "function") {
    focusable.focus({ preventScroll: true });
  }

  // 高亮是纯视觉的，读屏用户感知不到"定位到哪一段"，这里同步播报一次
  const status = document.getElementById("timelineStatus");
  if (status) {
    const seg = getActivePlan()?.segments?.[idx - 1];
    const region = seg
      ? state.policyConfig?.profiles?.[seg.profileKey]?.region || seg.profileKey || ""
      : "";
    status.textContent = seg
      ? `已定位到第 ${idx} 段：${region} ${seg.startYear}-${seg.endYear}`
      : `已定位到第 ${idx} 段`;
  }

  if (highlightTimer) {
    clearTimeout(highlightTimer);
  }
  highlightTimer = setTimeout(() => {
    row.classList.remove("is-highlighted");
  }, 2500);
}

function renderStatusTag(ev) {
  if (ev.standaloneQualified) {
    return `<span class="status-tag status-ok" aria-label="达标状态：独立达标">独立达标</span>`;
  }
  if (ev.canTotalize) {
    return `<span class="status-tag status-totalized" aria-label="达标状态：协定合并达标">协定合并达标</span>`;
  }
  return `<span class="status-tag status-pending" aria-label="达标状态：未达标">未达标</span>`;
}

// 参保年限有两个口径：totalYears 是年份并集（用于合计），totalYearsSum 是逐段相加（用于对照）。
// 页面两个都展示，只有数值不同才补一句说明，避免用户以为其中一个是错的。
function yearsSumOf(result) {
  const sum = Number(result?.totalYearsSum);
  return Number.isFinite(sum) ? sum : Number(result?.totalYears) || 0;
}

function yearsSumNote(result) {
  const union = Number(result?.totalYears) || 0;
  const sum = yearsSumOf(result);
  return sum === union ? "" : "（有重叠年份，未重复计入合计）";
}

function renderComparison(resA, resB) {
  const section = document.getElementById("comparisonSection");
  if (!section) return;

  const comparisonDiff = buildComparisonDiff(resA, resB);

  const renderCol = (label, plan, res) => `
    <div class="compare-col">
      <div class="compare-col-title">
        <span>${label}${state.activePlanKey === label.slice(-1) ? "（当前编辑）" : ""}</span>
        <span class="badge">退休 ${plan.settings.retireAge} 岁 · 通胀 ${plan.settings.inflationRate}%</span>
      </div>
      <div class="compare-metric">
        <span>累计参保年限（年份并集）</span>
        <strong>${res.totalYears} 年<span class="compare-sub">逐段合计 ${yearsSumOf(res)} 年${yearsSumNote(res)}</span></strong>
      </div>
      <div class="compare-metric">
        <span>合计估算月领（名义值）</span>
        <strong>${res.totalDisplayMonthly.toFixed(2)} ${res.displayCurrency}</strong>
      </div>
      <div class="compare-metric">
        <span>购买力现值（距退休 ${res.yearsToRetire} 年）</span>
        <strong>${res.presentValueMonthly.toFixed(2)} ${res.displayCurrency}</strong>
      </div>
      <div class="compare-metric">
        <span>经历段数 / 达标国家</span>
        <strong>${res.items.length} 段 / ${(res.totalization?.evaluations || []).filter((e) => e.qualified).map((e) => e.country).join("、") || "无"}</strong>
      </div>
    </div>
  `;

  // 差额只在这一处出现：原先顶部横幅与对比框各写一遍，同一组数字重复两次
  section.innerHTML = `
    <div id="comparisonDiffBox" aria-live="polite">${buildComparisonDiffHtml(comparisonDiff)}</div>
    <div class="compare-grid" role="group" aria-label="方案 A 与方案 B 测算结果对比">
      ${renderCol("方案 A", state.plans.A, resA)}
      ${renderCol("方案 B", state.plans.B, resB)}
    </div>
  `;
}

function escapeText(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** 门槛的法定依据与例外说明：按制度去重，默认收起，避免挤压明细表。 */
function qualificationBasisText(strategyId, minYears) {
  const years = Number(minYears);
  switch (strategyId) {
    case "TWO_PILLAR_CN":
      return "《社会保险法》第十六条：累计缴费满 15 年可按月领取基本养老金；国家已公布 2030 年起逐步提高最低缴费年限，本模型按 2026 年口径、未模拟过渡。表中按城市分账判定，法定资格实际按全国累计缴费年限计算，城市分账只是测算假设。";
    case "US_SSA_2026":
      return "需 40 个 Social Security credits（约 10 年，每年最多 4 个）才具备退休金资格；模型按账本计入年限 ≥ 10 年判定。";
    case "UK_STATE_PENSION_2026":
      return "New State Pension 至少 10 个 qualifying years 才能领取，满 35 年拿全额；不足 10 年通常为 0。";
    case "SG_CPF_2026":
      return "CPF LIFE 没有最低缴费年限门槛，有 CPF 缴存即可参加；金额取决于退休存款档位（BRS/FRS/ERS），表中“无最低年限”指资格门槛，不是金额门槛。";
    case "DE_POINTS_2026":
      return "法定养老金常规老年养老金等待期 5 年（SGB VI）；长期工龄养老金另有 35 年等待期，模型只按 5 年判门槛。";
    case "JP_KOSEI_2026":
      return "老齢基礎年金受给资格一般需 10 年（120 月）缴费；厚生年金以基础年金资格为前提，模型按 10 年判门槛，且只估算報酬比例部分。";
    default:
      return years > 0 ? `按账本计入年限 ≥ ${years} 年判定。` : "该制度未设最低缴费年限门槛。";
  }
}

function renderThresholdBasis(items) {
  const box = document.getElementById("thresholdBasisBox");
  if (!box) return;

  const rows = [];
  const seen = new Set();
  for (const item of items) {
    if (!item.qualification) continue;
    const profile = state.policyConfig?.profiles?.[item.profileKey];
    const strategyId = profile?.strategyId ?? "";
    if (!strategyId) continue;
    const minYears = Number(item.qualification.minYears);
    const key = `${strategyId}|${Number.isFinite(minYears) ? minYears : ""}`;
    if (seen.has(key)) continue;
    seen.add(key);

    const title = Number.isFinite(minYears) && minYears > 0
      ? `${item.country} · 门槛 ${minYears} 年`
      : `${item.country} · 无最低年限`;
    rows.push(`<li><strong>${escapeText(title)}</strong>：${qualificationBasisText(strategyId, minYears)}</li>`);
  }

  box.innerHTML = rows.length
    ? `<details class="meta-note"><summary>门槛依据与例外（参考）</summary><ul>${rows.join("")}</ul><p>以上为制度参考口径，不构成法律意见；实际资格以当地社保机构核定为准。</p></details>`
    : "";
}

/** 美国长工龄说明：只在命中 US 账本且计入年限 >35 年时出现。 */
function renderLongCareerNote(items) {
  const box = document.getElementById("longCareerNote");
  if (!box) return;

  const usLong = items.filter(
    (item) => item.country === "US" && item.ledgerKey && Number(item.years) > 35
  );
  if (usLong.length === 0) {
    box.hidden = true;
    box.textContent = "";
    return;
  }

  const maxYears = Math.max(...usLong.map((item) => Number(item.years)));
  box.hidden = false;
  box.textContent = `美国长工龄说明：本方案美国账本计入 ${maxYears} 年，超过 OASDI 计算 AIME 的 35 年上限。模型按收入最高的 35 年计算，超过 35 年的低收入年份不计入；因此结果可能低于“全部年份平均”的旧口径，这是 SSA 规则，不是漏算。`;
}

/** 已应用的政策情景覆盖提示（没有覆盖时返回空串） */
function buildOverrideNoticeHtml() {
  const report = state.lastOverrideReport;
  if (!report || (report.appliedProfileKeys.length === 0 && report.unmatchedProfileKeys.length === 0)) return "";

  const effective = getEffectivePolicyConfig();
  const rows = report.appliedProfileKeys
    .map((key) => {
      const profile = effective?.profiles?.[key];
      const history = Array.isArray(profile?.appliedOverrides) ? profile.appliedOverrides : [];
      const last = history[history.length - 1] || {};
      const note = last.scenarioNote ? `（${escapeText(last.scenarioNote)}）` : "";
      const ignored = Array.isArray(last.ignoredFields) && last.ignoredFields.length > 0
        ? `，空值已忽略：${escapeText(last.ignoredFields.join("、"))}`
        : "";
      return `<li>${escapeText(key)}${note}：覆盖字段 ${escapeText((last.fields || []).join("、") || "无")}${ignored}</li>`;
    })
    .join("");

  const unmatched = report.unmatchedProfileKeys.length
    ? `<li>未匹配的 profileKey：${escapeText(report.unmatchedProfileKeys.join("、"))}</li>`
    : "";

  return `
    <div class="info-card">
      <div class="info-card-title">政策情景覆盖已生效（模拟口径，原始规则未修改）</div>
      <ul>${rows}${unmatched}</ul>
    </div>
  `;
}

/** 覆盖面板的字段候选：profile 顶层数值字段 + params.* 数值字段 */
function collectNumericFields(profile = {}) {
  const fields = [];
  for (const [key, value] of Object.entries(profile)) {
    if (key === "params" || typeof value !== "number") continue;
    fields.push(key);
  }
  for (const [key, value] of Object.entries(profile.params || {})) {
    if (typeof value === "number") fields.push(`params.${key}`);
  }
  return fields;
}

function readOverrideFormPatch() {
  const profileKey = document.getElementById("ovProfile")?.value;
  const field = document.getElementById("ovField")?.value;
  const raw = document.getElementById("ovValue")?.value;
  const note = document.getElementById("ovNote")?.value?.trim() || "";
  if (!profileKey || !field) return null;
  const value = Number(raw);
  if (raw === "" || !Number.isFinite(value)) return null;
  const patch = field.startsWith("params.")
    ? { params: { [field.slice("params.".length)]: value } }
    : { [field]: value };
  if (note) patch.scenarioNote = note;
  return { profileKey, patch };
}

/** 同一档案多次应用时深合并，避免后一次把前一次的字段抹掉 */
function mergeOverrideDraft(draft, profileKey, patch) {
  const next = structuredClone(draft || {});
  const current = next[profileKey] || {};
  if (patch.params) {
    current.params = { ...(current.params || {}), ...patch.params };
  }
  for (const [key, value] of Object.entries(patch)) {
    if (key === "params") continue;
    current[key] = value;
  }
  next[profileKey] = current;
  return next;
}

function renderOverrideSummary() {
  const box = document.getElementById("overrideSummary");
  if (!box) return;
  const entries = Object.entries(state.policyOverrides || {});
  if (entries.length === 0) {
    box.innerHTML = "当前没有覆盖，测算使用基准规则。";
    return;
  }
  const rows = entries
    .map(([profileKey, patch]) => {
      const { scenarioNote, ...fields } = patch || {};
      const pairs = [];
      for (const [key, value] of Object.entries(fields)) {
        if (key === "params" && value && typeof value === "object") {
          for (const [sub, subValue] of Object.entries(value)) pairs.push(`params.${sub}=${subValue}`);
        } else {
          pairs.push(`${key}=${value}`);
        }
      }
      const note = scenarioNote ? `（${escapeText(String(scenarioNote))}）` : "";
      return `<div class="override-item"><span>${escapeText(profileKey)}：${escapeText(pairs.join("、"))}${note}</span>
        <button type="button" class="danger" data-remove-profile="${escapeText(profileKey)}" aria-label="移除 ${escapeText(profileKey)} 的覆盖">移除</button></div>`;
    })
    .join("");
  box.innerHTML = `<div>已应用 ${entries.length} 个档案的覆盖（原始规则未修改）：</div>${rows}`;
  box.querySelectorAll("[data-remove-profile]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const key = btn.dataset.removeProfile;
      const next = structuredClone(state.policyOverrides);
      delete next[key];
      setPolicyOverrides(next);
      renderOverrideSummary();
      renderScenarioCompare();
    });
  });
}

function refreshOverrideFieldOptions() {
  const profileSelect = document.getElementById("ovProfile");
  const fieldSelect = document.getElementById("ovField");
  if (!profileSelect || !fieldSelect) return;
  const profile = state.policyConfig?.profiles?.[profileSelect.value] || {};
  const fields = collectNumericFields(profile);
  fieldSelect.innerHTML = fields.map((f) => `<option value="${f}">${f}</option>`).join("");
  const valueInput = document.getElementById("ovValue");
  const current = profile?.params?.maxBase ?? profile?.maxBase;
  if (valueInput && document.activeElement !== valueInput) {
    valueInput.value = fields.includes("params.maxBase") && current !== undefined ? current : "";
  }
}

/** 「现行 vs 模拟」：同一份方案分别用基准配置与生效配置各算一次，只展示差额 */
function renderScenarioCompare() {
  const box = document.getElementById("scenarioCompareBox");
  if (!box) return;
  const plan = getActivePlan();
  captureFormToPlan(plan);
  const effective = getEffectivePolicyConfig();
  if (!effective || Object.keys(state.policyOverrides || {}).length === 0) {
    box.innerHTML = "先应用至少一处覆盖，再对比现行规则与模拟结果。";
    return;
  }
  const build = (policyConfig) =>
    calculatePensionPlan({
      segments: plan.segments,
      policyConfig,
      currentAge: plan.settings.currentAge,
      retireAge: plan.settings.retireAge,
      inflationRatePercent: plan.settings.inflationRate,
      displayCurrency: plan.settings.displayCurrency,
      ratesToCNY: plan.settings.ratesToCNY,
      autoSplitByPolicy: state.autoSplitByPolicy,
      engineMode: PAGE_ENGINE_MODE
    });
  const baseline = build(state.policyConfig);
  const simulated = build(effective);
  const monthlyDelta = simulated.totalDisplayMonthly - baseline.totalDisplayMonthly;
  const yearsDelta = simulated.totalYears - baseline.totalYears;
  box.innerHTML = `
    <div class="info-card scenario-diff" role="status">
      <div class="info-card-title">现行规则 vs 模拟（${escapeText(plan.name)}）</div>
      <div>名义月领：现行 ${baseline.totalDisplayMonthly.toFixed(2)} → 模拟 ${simulated.totalDisplayMonthly.toFixed(2)} ${simulated.displayCurrency}（${formatSigned(monthlyDelta)}）</div>
      <div>参保年限：现行 ${baseline.totalYears} 年 → 模拟 ${simulated.totalYears} 年（${yearsDelta > 0 ? "+" : ""}${yearsDelta} 年）</div>
    </div>
  `;
}

function initOverridePanel() {
  const profileSelect = document.getElementById("ovProfile");
  if (!profileSelect) return;
  const profiles = state.policyConfig?.profiles || {};
  profileSelect.innerHTML = Object.entries(profiles)
    .map(([key, p]) => `<option value="${key}">${escapeText(p.label)}</option>`)
    .join("");
  profileSelect.addEventListener("change", refreshOverrideFieldOptions);
  refreshOverrideFieldOptions();
  document.getElementById("applyOverrideBtn")?.addEventListener("click", () => {
    const parsed = readOverrideFormPatch();
    if (!parsed) return;
    const next = mergeOverrideDraft(state.policyOverrides, parsed.profileKey, parsed.patch);
    setPolicyOverrides(next);
    renderOverrideSummary();
    renderScenarioCompare();
    const noteInput = document.getElementById("ovNote");
    if (noteInput) noteInput.value = "";
  });
  document.getElementById("clearOverridesBtn")?.addEventListener("click", () => {
    clearPolicyOverrides();
    renderOverrideSummary();
    renderScenarioCompare();
  });
  document.getElementById("scenarioCompareBtn")?.addEventListener("click", renderScenarioCompare);
  renderOverrideSummary();
}

function recalculate() {
  if (!state.policyConfig) return;

  const activePlan = getActivePlan();
  captureFormToPlan(activePlan);

  const resA = runSinglePlanCalculation(state.plans.A);
  const resB = runSinglePlanCalculation(state.plans.B);
  const result = state.activePlanKey === "A" ? resA : resB;

  renderComparison(resA, resB);

  document.getElementById("summaryCards").innerHTML = `
    <div class="kpi">
      <div class="kpi-label">当前编辑方案（${activePlan.name}）累计计入参保年限（年份并集）</div>
      <div class="kpi-value">${result.totalYears} 年</div>
      <div class="kpi-sub">逐段合计 ${yearsSumOf(result)} 年${yearsSumNote(result)}</div>
    </div>
    <div class="kpi">
      <div class="kpi-label">合计估算月领（名义值）</div>
      <div class="kpi-value">${result.totalDisplayMonthly.toFixed(2)} ${result.displayCurrency}</div>
    </div>
    <div class="kpi">
      <div class="kpi-label">按通胀折算购买力（距退休 ${result.yearsToRetire} 年）</div>
      <div class="kpi-value">${result.presentValueMonthly.toFixed(2)} ${result.displayCurrency}</div>
    </div>
  `;

  const { timelineNotices, otherWarnings } = partitionCalculationAlerts(result);
  const { timelineHtml, warningsHtml } = buildAlertBoxesHtml({
    timelineNotices,
    otherWarnings,
    overlaps: result.timelineIssues?.overlaps || [],
    gaps: result.timelineIssues?.gaps || [],
    segmentCount: activePlan.segments.length,
    segments: activePlan.segments
  });

  const timelineAlertsBox = document.getElementById("timelineAlertsBox");
  if (timelineAlertsBox) {
    timelineAlertsBox.innerHTML = timelineHtml;
  }

  document.getElementById("warningsBox").innerHTML = warningsHtml;

  const totalizationBox = document.getElementById("totalizationBox");
  const evaluations = result.totalization?.evaluations || [];
  const notices = result.totalization?.notices || [];
  const agreementCardsHtml = buildTotalizationHtml(result.totalization);

  totalizationBox.innerHTML = buildOverrideNoticeHtml() + agreementCardsHtml + (evaluations.length || notices.length
    ? `
      <div class="info-card">
        <div class="info-card-title">跨国参保年限合并与双边待遇提示（${activePlan.name}）</div>
        ${evaluations.length ? `
          <div class="country-eval-list">
            ${evaluations.map((ev) => `
              <div class="country-eval-item">
                <div class="country-eval-head">
                  <span>国家/地区：${ev.country}</span>
                  ${renderStatusTag(ev)}
                </div>
                <div>已参保年限：<strong>${ev.ownYears} 年</strong>（独立门槛 ${ev.standaloneMinYears} 年）</div>
                <div>合并后年限：<strong>${ev.combinedYears} 年</strong>${
                  ev.agreementName
                    ? ev.agreementMode === "exemption_only"
                      ? `（${ev.agreementName}，派驻免缴不合并年限）`
                      : `（${ev.agreementName}）`
                    : ""
                }</div>
              </div>
            `).join("")}
          </div>
        ` : ""}
        ${notices.length ? `
          <ul>
            ${notices.map((notice) => `<li>${notice}</li>`).join("")}
          </ul>
        ` : ""}
      </div>
    `
    : "");

  document.getElementById("breakdownBody").innerHTML = result.items.map((item) => {
    const qualification = item.qualification;
    let qualificationText = "—";
    if (qualification && Number(qualification.minYears) > 0) {
      qualificationText = qualification.qualified
        ? `达标（${qualification.minYears} 年）`
        : `未达标（${qualification.minYears} 年）`;
    } else if (qualification?.qualified) {
      qualificationText = Number(qualification.minYears) === 0 ? "达标（无最低年限）" : "达标";
    }

    return `
    <tr>
      <td>
        ${item.ledgerKey ? `${escapeText(item.region)}` : `第 ${item.index} 段`}
        <div class="muted">${item.startYear}-${item.endYear}</div>
      </td>
      <td>${item.ledgerKey ? `${escapeText(item.country ?? "")}${item.regionGroup && item.regionGroup !== item.country ? `<div class="muted">${escapeText(item.regionGroup)}</div>` : ""}` : escapeText(item.region)}</td>
      <td>${escapeText(item.policyLabel ?? "")}</td>
      <td>${item.years} 年</td>
      <td>${qualificationText}</td>
      <td>${item.nativeMonthly.toFixed(2)} ${item.currency}</td>
      <td>${item.displayMonthly === null || item.displayMonthly === undefined ? '<span class="missing-rate">缺少汇率，未计入</span>' : `${item.displayMonthly.toFixed(2)} ${result.displayCurrency}`}</td>
    </tr>
  `;
  }).join("");

  renderThresholdBasis(result.items);
  renderLongCareerNote(result.items);

  // 账本模式下一个制度/城市只有一行，政策切分不再改变金额；旧逐段模式仍需提示序号错位
  const splitNote = document.getElementById("splitNote");
  const rawCount = getActivePlan().segments.length;
  const working = Array.isArray(result.workingSegments) ? result.workingSegments.length : rawCount;
  if (splitNote) {
    if (result.engineMode === "ledger" || result.items.some((item) => item.ledgerKey)) {
      splitNote.hidden = false;
      splitNote.textContent = "明细按制度/城市合并为账本行：同一账本内跨政策年、跨分段连续累计，政策切分不改变合计月领。";
    } else if (state.autoSplitByPolicy && working > rawCount) {
      splitNote.hidden = false;
      splitNote.textContent = `已按政策生效年份切分：${rawCount} 段经历拆为 ${working} 个测算子段，上表序号是子段序号；切分会重置各子段的工资增长与复利起点，因此合计月领低于不切分口径。`;
    } else {
      splitNote.hidden = true;
      splitNote.textContent = "";
    }
  }

  const ledgerSourceBox = document.getElementById("ledgerSourceBox");
  if (ledgerSourceBox) {
    const ledgerItems = result.items.filter((item) => item.ledgerKey);
    if (ledgerItems.length === 0) {
      ledgerSourceBox.innerHTML = "";
    } else {
      const segmentById = new Map(
        (result.workingSegments || []).map((segment, index) => [segment.id, { ...segment, order: index + 1 }])
      );
      const rows = ledgerItems.map((item) => {
        const sources = (item.sourceSegmentIds || [])
          .map((id) => segmentById.get(id))
          .filter(Boolean);
        const detail = sources.length
          ? sources
              .map((segment) => {
                const profile = state.policyConfig?.profiles?.[segment.profileKey];
                const currency = profile?.currency ?? "";
                const salary = Number(segment.monthlySalary);
                const growth = Number(segment.wageGrowthRate);
                const salaryText = Number.isFinite(salary) ? `${salary} ${currency}` : "—";
                const growthText = Number.isFinite(growth) ? `${growth}%` : "—";
                return `第 ${segment.order} 段 ${segment.startYear}-${segment.endYear}（${segment.profileKey}，起薪 ${salaryText}，增长 ${growthText}）`;
              })
              .join("、")
          : "—";
        return `<li><strong>${escapeText(item.region)}</strong>：${escapeText(detail)}</li>`;
      }).join("");
      ledgerSourceBox.innerHTML = `<details class="meta-note"><summary>来源分段（只读）</summary><ul>${rows}</ul></details>`;
    }
  }
}

init();

