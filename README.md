# 多国多地区多政策阶段养老金测算与方案对比工具

零外部运行时依赖、模块化、可测试的养老金测算与方案对比应用：配置驱动规则 + 纯函数引擎 + 轻量展示层 + `node:test` 单元测试。

核心能力：跨地区参保经历建模、多币种折算与通胀折现、双边社会保障协定评估、参保时间轴完整性校验与快捷修复、A/B 方案差异对比、结构化报告导出与方案导入。

> 本项目用于规划测算与政策模拟，不作为待遇核定依据。协定门槛、费率、基数与退休存款档位均为参考参数，最终待遇以各主管机构官方核定为准。

## 快速开始

无需安装依赖（仓库不含 `package.json`，Node.js 22 自带 `node:test` 与 ESM 支持）。

```shell
# 运行全量单元测试（Node 22 原生）
node --test "rules/tests/**/*.test.js"

# 同一套测试也可用 Bun 运行（已验证 Bun 1.4.4，node:test 风格无需改写）
bun test rules/tests

# 本地起一个静态服务器后打开 index.html
npx --yes serve . -l 8080
# 或用任意静态服务器指向仓库根目录
```

页面通过 `fetch` 读取 `rules/policies.json` 与 `rules/fx-defaults.json`，因此必须经 HTTP 访问；直接双击 `index.html`（`file://`）会被浏览器拦截。

## 目录结构

```text
.
├── index.html                     # 页面骨架、内联样式、表单与结果区
├── rules/
│   ├── policies.json              # 多国/多地区规则库（strategyId + 生效区间 + params + 门槛依据 qualificationBasisByStrategy）
│   ├── fx-defaults.json           # 默认参考汇率（ratesToCNY）
│   ├── engine/
│   │   ├── policy-resolver.js     # 规则解析、生效区间校验、时间轴问题检测、政策覆盖、政策边界切分
│   │   ├── ledger.js              # D1 阶段一：年度缴费账本（城市分账、政策年度、同账本合并）
│   │   ├── ledger-strategies.js   # D1 阶段二：六制度账本策略（页面默认 engineMode="ledger"）
│   │   ├── strategies.js          # 制度计算策略注册表
│   │   ├── calculator.js          # 多段经历遍历、币种折算、通胀折现、汇总
│   │   ├── totalization.js        # 双边/多边社保协定评估
│   │   ├── timeline-actions.js    # 时间轴修复纯函数（平移/删除/插入草稿段/重叠裁剪/拆分）
│   │   ├── plan-importer.js       # 方案 / 报告 JSON 导入解析与容错
│   │   ├── comparison.js          # A/B 方案差异与政策覆盖说明
│   │   ├── report-exporter.js     # 对比报告构建与序列化
│   │   └── alert-presenter.js     # 告警、协定卡片、对比差异的 HTML 渲染
│   ├── src/
│   │   └── app.js                 # 状态管理、事件绑定、DOM 渲染
│   └── tests/                     # 13 个测试文件，共 266 条用例
│       └── helpers/fixtures.js    # 共享夹具：配置加载、runPlan 默认参数、快照断言
├── scripts/browser-smoke.mjs      # 真实浏览器冒烟（静态服务 + headless Chrome + CDP）
└── .github/workflows/test.yml     # CI：配置校验 → Node/Bun 双运行时测试 → 真实浏览器冒烟
```

单元测试的写法约定、断言对照表与已踩实的坑见 [TESTING.md](TESTING.md)。

注意：引擎与页面代码都在 `rules/` 下，根目录只放 `index.html` 与配置。历史上文档里写的 `src/engine/`、`tests/` 均为旧路径，不是真实位置。

## 架构分层

1. **规则配置层** `rules/*.json`
   每个 `profile` 由 `strategyId`（计算策略）与 `params`（制度参数）组成，并带 `effectiveFromYear / effectiveToYear` 标注适用年度。策略一律只读 `params`，写在 profile 顶层同名字段会被静默忽略。
   可选字段 `laborStartAge`（开始劳动年龄）由 `resolveLaborStartAge` 按 `segment.laborStartAge → plan.laborStartAge → profile.laborStartAge → policyConfig.laborStartAgeByCountry[country] → policyConfig.defaultLaborStartAge → 18` 的顺序解析，结果写入 `items[].laborStartAge / laborStartAgeSource / laborStartYear`；`laborStartAgeSource` 的取值依次是 `segment / plan / profile / country / default / fallback`。方案级（`plan.laborStartAge`）**可早于也可晚于** profile 的值，不做单向限制——它代表「这个人实际几岁开始工作」的情景假设，比规则默认值更贴近用户意图。`policies.json` 里有两个容易混淆的表：`laborStartAgeByCountry`（CN 20 / SG 19 / DE 17 / US 19 / JP 22 / GB 18）是**估算的「首次实际缴费年龄」**，按各国离校年龄与升学结构推算，可用作国别兜底，但**不是制度值**；`legalMinWorkingAgeByCountry`（CN 16 / SG 13 / DE 15 / US 14 / JP 15 / GB 16，ILO C138 口径）只是法定最低就业年龄对照，**不参与测算**。12 个 profile 均已显式配置 `laborStartAge`，取值与国别估算一致，`defaultLaborStartAge` 为 18，依据写在 `laborStartAgeBasis` 字段里。只有传入 `currentYear` 时才用 `出生年 = currentYear - currentAge` 校验各段起算年，早于劳动起始年只记 `laborStartAgeIssues` 与告警，**不裁剪参保年限、不改变任何金额**。当 `laborStartAge + 出生年 ≥ 退休年`（即劳动起始年不早于退休年、缴费窗口为空）时，额外产生一条 `规则自检` 告警，避免静默给出一个看似正常的数字。
2. **测算与解析层** `rules/engine/*.js`
   纯函数、无全局状态。`calculatePensionPlan` 的 `engineMode` 默认已切为 `"ledger"`：由 `buildLedgers` 建年度账本，六个制度（CN/US/GB/SG/DE/JP）统一走 `ledger-strategies.js` 的账本策略，遇到未注册的 `strategyId` 直接报错而不是静默回退；返回值额外带 `ledgerQualifications / ledgerWarnings`。legacy 路径保留为显式对照，传 `engineMode: "legacy"` 才启用，逐段解析 profile → 调用策略 → 按 `ratesToCNY` 折算 → 通胀折现 → 汇总 `warnings / timelineIssues / totalization`。
3. **展示层** `index.html` + `rules/src/app.js`
   仅做状态与 DOM 绑定，不做制度计算；所有可复用 HTML 片段由 `alert-presenter.js` 产出。
4. **测试与 CI**
   `node:test` 覆盖引擎计算、规则完整性、时间轴操作、协定评估、政策覆盖、对比与报告、渲染函数；CI 分四个 job：`verify-config` 校验 JSON 可解析并守卫 `rules/tests` 下确实存在 `*.test.js`（避免"路径变更导致 0 个用例却绿着通过"），`test-node` 用 Node 22 跑全量，`test-bun` 用 Bun 跑同一套测试验证运行时无关性，`browser-smoke` 启动本地静态服务 + headless Chrome 校验默认页面关键 DOM。
   覆盖率（`node --test --test-concurrency=1 --experimental-test-coverage`）：行 99.80%、分支 91.07%、函数 98.84%；`rules/src/app.js`（视图层）不在覆盖率内，因为测试不加载 DOM。

### 模块依赖方向

```text
app.js
 ├─→ calculator.js ─→ policy-resolver.js / strategies.js / totalization.js
 ├─→ comparison.js ─→ 只消费 calculatePensionPlan 的结果对象
 ├─→ alert-presenter.js ─→ 只消费数据对象，纯渲染
 ├─→ plan-importer.js
 └─→ report-exporter.js

timeline-actions.js  ← 独立原语，被视图层直接调用，不反向依赖上层
```

`rules/engine/*` 不引用 `rules/src/app.js`，不读写 DOM 与文件，配置一律由调用方传参——这是 266 条用例能直接调用它们的前提。

### 核心数据流

1. **归一化与切分**：`prepareCalculationSegments` → `partitionSegmentsByPolicyBoundaries` 可按政策生效年份切分（`autoSplitByPolicy`：测算入口默认 `false`，底层原语默认 `true`）。账本模式固定不切分，避免重置工资路径；切分只在 legacy 对照下生效。
2. **局部覆盖**：`applyPolicyOverrides(segments 所在配置, overrides)` 在 `params` 层递归合并；`undefined` / `null` 视为未提供，保留原值并记入 `ignoredFields`，`0` 才是有效清零。整份 patch 都是空值时配置不动，但会留一条 `fields: []` + `ignoredFields` 的记录，页面据此提示「空值已忽略」。**必须先覆盖再切分**，否则子段不带覆盖参数。
3. **测算**：legacy 逐段 `runStrategy`；页面默认 ledger 先 `buildLedgers` 建年度账本，再按制度 `runLedgerStrategy` 一次算完 → 按 `ratesToCNY` 折算 → 汇总。`totalYears` 是年份并集（`countUnionYears`），`totalYearsSum` 是逐段/逐账本相加的对照口径。
4. **聚合**：`evaluateTotalization` 先算协定级 `matches[]`，单国 `evaluations[]` 复用其 `eligibleByTotalization` 与 `combinedMinYears`，页面网格与协定卡片因此共用一份门槛。
5. **对比与渲染**：`buildComparisonDiff(resA, resB)` 产出差异与摘要 → `alert-presenter` 输出转义后的 HTML 与修复动作标识。

### 不可变性约定

- 入参（`segments`、`policyConfig`、`ratesToCNY`、覆盖对象）调用前后必须字节一致；测试统一用 `assertUnchanged(value, snapshot, msg)`。
- 需要排序的地方（时间轴检测）只对副本排序，不改原数组顺序。
- 覆盖、切分、时间轴编辑都返回新对象；`cloneSegments` 是浅拷贝 + 逐字段复制，嵌套 `params` 在覆盖时深拷贝。
- 汇率经 `mergeRatesToCNY(base, override)` 生成新表，`CNY` 恒为 `1`；缺汇率或为 `0` / 负数 / `NaN` 时该段不计入合计并告警，不按 `1:1` 兜底。

### 政策情景覆盖的页面接入

`rules/src/app.js` 只持有一份原始 `state.policyConfig`，每次测算前用 `getEffectivePolicyConfig()` 派生配置，绝不改写原始规则。页面第 2 节下方有「政策情景覆盖（模拟）」面板（选档案/字段/模拟值 → 应用，可逐条移除或全部清除，并能一键对比现行 vs 模拟）；控制台/自动化入口仍然保留：

```js
__pensionApp.setPolicyOverrides({ CN_SH_2026: { params: { minBase: 30000 }, scenarioNote: "强制下限" } });
__pensionApp.getPolicyOverrides();     // 当前生效的覆盖补丁
__pensionApp.getLastOverrideReport();  // { appliedProfileKeys, unmatchedProfileKeys }，含 ignoredFields 痕迹
__pensionApp.clearPolicyOverrides();   // 回到基准规则
```

生效后页面会在协定卡片上方插入一条「政策情景覆盖已生效」提示，列出覆盖字段与被忽略的空值字段。

> 历史上的 `REME.md`（`README` 的误写文件名）内容已合并到本文件，该文件已移入回收站，避免两份结构说明长期分叉。

## 测试与质量保障

### 命令

所有命令都在**仓库根目录**执行，测试位于 `rules/tests/`（不是 `tests/`）。

| 目的 | 命令 |
| --- | --- |
| 全量（Node 22 原生） | `node --test "rules/tests/**/*.test.js"` |
| 全量（Bun，同一套文件） | `bun test rules/tests` |
| 单个文件 | `node --test rules/tests/alert-presenter.test.js` |
| 按用例名过滤 | `bun test -t "缺口"`（正则匹配用例标题，当前命中 24 条） |
| 覆盖率（Node） | `node --test --test-concurrency=1 --experimental-test-coverage` |
| 覆盖率（Bun） | `bun test --coverage rules/tests` |
| 真实浏览器冒烟 | `node scripts/browser-smoke.mjs`（需本机 Chrome/Chromium） |

两个运行器的口径差异要注意：

- `bun test` 的位置参数是**测试文件路径模式 / 名称过滤**，不是"扫描该目录"。`bun test rules/tests` 是明确写法；`bun test tests/` 能跑通纯属路径里含 `tests/` 子串，别依赖它。
- Bun **没有 `--filter` 参数**（那是 `bun install` 的工作区过滤），按名称筛用例用 `-t, --test-name-pattern=<regex>`。
- 两份覆盖率**不可互相替代**：Node 的百分比统计包含未被任何测试加载的文件，Bun 只统计被加载的文件，同一仓库两边数字不会相等。对外引用一律注明来源命令。

### 断言规范

统一 `node:test` + `node:assert/strict`，禁止 `bun:test` 的 `expect`（会让 `node --test` 无法加载）。纯函数一律"快照 + `notStrictEqual` + 深比较"三条一起断言，缺字段的渲染输入必须验证不产出按钮与 `NaN` 参数。完整规范（含断言对照表、已踩实的坑、模板）见 [TESTING.md](TESTING.md)。

### CI 检查清单

`.github/workflows/test.yml` 现状逐项核对：

- [x] **Bun 版本对齐**：`oven-sh/setup-bun@v2`，`bun-version: "1.4.4"`（与本地验证版本一致，升级需同步改此处与 TESTING.md 基线）
- [x] **执行命令**：`bun test rules/tests`；同时保留 `test-node` 跑 `node --test "rules/tests/**/*.test.js"` 验证运行时无关性；`browser-smoke` 跑 `node scripts/browser-smoke.mjs`
- [x] **触发与并发**：`push` 全分支 + `pull_request`；`concurrency` 按 `workflow-ref` 分组、`cancel-in-progress: true`
- [x] **权限与超时**：`permissions: contents: read`；`verify-config` 5 分钟、三个测试 job 各 10 分钟
- [x] **测试发现守卫**：`verify-config` 数 `rules/tests/**/*.test.js` 数量，为 0 直接失败（挡"0 个用例却绿着通过"）
- [x] **浏览器冒烟**：`browser-smoke` 用 headless Chrome 校验默认页面 3 行账本、合计 11944.27、门槛折叠区默认收起、autoSplit 隐藏
- [ ] **本地预检**：推送前在根目录跑 `bun test rules/tests` 与 `node --test "rules/tests/**/*.test.js"` 双跑（人工步骤，CI 无法代替）

## 规则库现状

| profileKey | 制度 / 地区 | 币种 | 策略 |
| --- | --- | --- | --- |
| `CN_SH_2026` | 中国 · 上海 职工养老 | CNY | `TWO_PILLAR_CN` |
| `CN_BJ_2026` | 中国 · 北京 职工养老 | CNY | `TWO_PILLAR_CN` |
| `CN_GZ_2026` | 中国 · 广州 职工养老 | CNY | `TWO_PILLAR_CN` |
| `CN_SZ_2026` | 中国 · 深圳 职工养老 | CNY | `TWO_PILLAR_CN` |
| `SG_CPF_2026_FRS` | 新加坡 CPF（FRS 档） | SGD | `SG_CPF_2026` |
| `SG_CPF_2026_BRS` | 新加坡 CPF（BRS 档） | SGD | `SG_CPF_2026` |
| `SG_CPF_2026_ERS` | 新加坡 CPF（ERS 档） | SGD | `SG_CPF_2026` |
| `DE_DRV_2026` | 德国 法定养老金（DRV） | EUR | `DE_POINTS_2026` |
| `US_SSA_2026` | 美国 社会保障（SSA） | USD | `US_SSA_2026` |
| `JP_KOSEI_2026` | 日本 厚生年金（全国统一） | JPY | `JP_KOSEI_2026` |
| `JP_TOKYO_KOSEI_2026` | 日本 厚生年金（东京档位） | JPY | `JP_KOSEI_2026` |
| `UK_STATE_PENSION_2026` | 英国 New State Pension | GBP | `UK_STATE_PENSION_2026` |

默认汇率（`ratesToCNY`）：CNY 1、SGD 5.4、EUR 7.8、USD 7.2、JPY 0.048、GBP 9.2。

## 双边协定清单

| id | 国家对 | 模式 | 说明 |
| --- | --- | --- | --- |
| `US-DE` | US / DE | totalization | 合并年限满足资格门槛，按各自记录计发 |
| `US-GB` | US / GB | totalization | 同上（US ≥ 1.5 年、GB ≥ 1 年，合计 ≥ 10 年） |
| `DE-GB` | DE / GB | totalization | 德英跨境协调 |
| `DE-JP` | DE / JP | totalization | 德日总计协定 |
| `US-JP` | US / JP | totalization | 美日总计协定 |
| `CN-DE` | CN / DE | exemption_only | 派驻免缴，不合并计发 |
| `JP-CN` | JP / CN | exemption_only | 派驻免缴（首次通常最长 5 年） |
| `SG-IN` | SG / IN | exemption_only | CECA 框架下免缴衔接（仓库暂无 IN 规则，仅评估函数可达） |
| `SG-US` | SG / US | no_totalization | CPF 为个人账户制，无总计协定 |
| `SG-GB` | SG / GB | no_totalization | CPF 年限不计入英国 NI 资格年数 |

三种模式的差异只体现在结论与展示：`totalization` 参与资格门槛计算；`exemption_only` 与 `no_totalization` 一律 `eligibleByTotalization: false`，区别是前者"有协定但不合并计发"、后者"根本没有协定"。

## 政策情景覆盖（无源文件改动）

`applyPolicyOverrides(policyConfig, overrides)` 返回新的 `policyConfig` 与 `{ appliedProfileKeys, unmatchedProfileKeys }`：

```js
import { applyPolicyOverrides } from "./rules/engine/policy-resolver.js";

const { policyConfig } = applyPolicyOverrides(rawPolicyConfig, {
  CN_BJ_2026: { params: { maxBase: 80000 }, scenarioNote: "模拟取消缴费基数上限" }
});
```

- 不可变：深拷贝，原始配置不被修改。
- 只覆盖传入字段：嵌套 `params` 递归合并，数组整体替换。
- `undefined` / `null` 视为未提供：保留原值，并把叶子路径记入 `appliedOverrides[].ignoredFields`；要清零必须显式传 `0`。全空 patch 仍留一条 `fields: []` 的记录——改不动配置，但界面要能提示被忽略。
- 必须写在 `params` 下（策略只读 `params`），写错层级不会报错但完全无效。
- 覆盖痕迹写入 `profile.appliedOverrides`，并随 `items[]` 进入对比摘要与导出报告。

页面侧已全部接通：`__pensionApp` 暴露 `setPolicyOverrides / clearPolicyOverrides / getPolicyOverrides / getLastOverrideReport`，第 2 节下方有独立的「政策情景覆盖（模拟）」面板——选规则档案、选数值字段（`params.*` 与生效年份都可选）、填模拟值，「应用覆盖」按同一档案深合并，「清除全部政策情景覆盖」一键还原；已应用项列在摘要区，可逐条移除。「对比现行规则与模拟覆盖下的测算结果」会把基准与生效各算一次，并排给出名义月领与年限差额。面板只影响本轮测算，不改写 `rules/policies.json`，补丁随报告一起导出。

## 报告格式

导出的对比报告 `schema` 为 `pension-calculator-comparison-report.v2`（`schemaVersion: 2`），结构：

```text
{ schema, schemaVersion, exportedAt, activePlanKey, baseConfigVersion,
  policyOverrides,                        // 本次生效的覆盖补丁深拷贝，可直接回放
  diff: { sameDisplayCurrency, currencies, yearsDiff, yearsToRetireDiff, totalYearsDiff,
          nominalMonthlyDiff, presentValueMonthlyDiff, policyOverrides, summary, note },
  plans: { A: { name, engineMode, settings, segments, metrics, items, warnings, timelineIssues, totalization }, B: {...} } }
```

导入侧只校验 `schema` 前缀与核心结构，遇到未知扩展字段忽略而不中断。v1 报告仍可导入（补丁为空、版本回落为 1），导入 v2 会先把 `policyOverrides` 恢复到当前情景再重算，并与 `baseConfigVersion` 比对——规则库版本与本机不一致时给出提示而不是静默套用旧口径。

页面默认走账本模式，因此 `plans[].items` 是**账本行**（带 `ledgerKey / regionGroup / sourceSegmentIds`），不是逐段行；`plans[].segments` 仍是用户输入的经历分段。legacy 对照模式下 `items` 才是逐段行。`plans[].engineMode` 记录本次使用的引擎（`legacy` / `ledger`）；旧报告缺该字段时，导入端不依赖它。

导入提供两种入口（`rules/engine/plan-importer.js`）：

- `normalizeImportedPlan(input, profiles, fallbackProfileKey)`：抛异常，适合已有 try/catch 的调用方。
- `importPlanOrReport(input, profiles, fallbackProfileKey)`：不抛异常，返回 `{ ok, error, errorCode, data }`，错误码为
  `INVALID_JSON`（文本无法解析）、`INVALID_SCHEMA`（根节点不是对象）、`MISSING_REQUIRED_FIELDS`（缺 `segments` 或必要字段）、
  `SCHEMA_MISMATCH`（非本系统 schema）、`UNSUPPORTED_VERSION`（版本号不兼容）。
  允许的 schema 白名单：`pension-calculator-plan.v1`、`pension-calculator-comparison-report.v1`、`pension-calculator-comparison-report.v2`；不带 `schema` 的单方案对象视为合法。v2 额外返回 `schemaVersion / policyOverrides / baseConfigVersion`，非法补丁条目（非对象、未知档案等）逐条丢弃而不是整份拒绝。

## 已知限制

- **逐段独立计算导致结果不可加（D1，页面已默认账本模式）**：legacy 路径仍按分段独立累计工资增长、个人账户复利与资格年限，同一段历史拆成两段会改变总额，方向也不一致——US 连续 20 年 1,477.31 vs 2×10 年 2,057.14（+39%）、UK 12 年 358.50 vs 2×6 年 0、SG BRS 20 年 890 vs 2×10 年 1,780、CN 20 年 11,383.81 vs 2×10 年 8,193.23（−28%）。这不是舍入误差，而是逐段结果不可加、路径依赖。`rules/engine/ledger.js` 已落地阶段一账本原语，`rules/engine/ledger-strategies.js` 已实现 CN/US/GB/SG/DE/JP 六个制度的账本策略；页面与引擎 API 默认都已切到 `engineMode: "ledger"`，legacy 仅作显式对照保留。账本模式下默认方案 A 仍为 11,944.27 CNY，六个制度的单段与切分不变性已由测试锁定；账本模式忽略政策年自动切分开关，避免切分重置工资路径。迁移步骤见评审设计草案（不随仓库发布）。
- **账本内缺口年与增长率口径**：CN 个人账户从首次缴费年到末次缴费年连续计息，缺口年只计息、不缴费；同一账本多段增长率不一致时取最早一段，并产生 `GROWTH_RATE_CONFLICT` 告警。两者只影响多段结果，单段不变。
- **`totalYears` 按年份并集去重**：重叠/包含的分段只计一次（`countUnionYears`），跨年并行参保不会把同一年算两遍。同时返回 `totalYearsSum`（逐段相加）用于对照；跨国并行且两国各自记一年时，两个数字会不同。页面两个都展示：主数字是 `totalYears`（年份并集，参与合计），副行小字是 `totalYearsSum`（逐段合计），两者不等时补一句「有重叠年份，未重复计入合计」，避免用户以为其中一个算错。
- **时间轴检测为扫描线实现**：`detectTimelineIssues` 维护"已覆盖最远年份"，长段包住多个短段时能报出全部重叠，并按最远覆盖段计算真实缺口（不再出现内嵌短段造成的假缺口）。配对只给出"最远覆盖段 × 当前段"，不对重叠区间做合并渲染。
- **协定合并资格单一聚合源**：`evaluateTotalization` 先算协定级 `matches[].eligibleByTotalization`，单国评估的 `canTotalize / qualified` 直接复用它，`combinedMinYears` 一并下放到 `evaluations[]`。此前网格按本国独立门槛、卡片按协定合计门槛，会出现"网格达标 / 卡片未达标"的相反结论。
- **单国独立门槛仍是参考值**：legacy 的 `standaloneMinYears` 来自协定表参考门槛（缺省 10 年），未接入各国法定最低缴费年限；ledger 模式已按 profile 的 `params.minQualifyingYears` 逐账本判定（CN 四城为 15 年），页面明细按城市一行、单国评估网格显示各城达标状态；门槛的法定依据与例外情形已在明细表下以“门槛依据与例外（参考）”折叠区展示，默认收起、可展开。`exemption_only` / `no_totalization` 协定恒不合并年限。
- **页面汇率只走一个入口**：`readFxRateFromForm` 按"输入框 → `state.fxConfig`（`fx-defaults.json`）→ 内置兜底"取值；引擎侧缺汇率或汇率为 0/负数/NaN 时该段不计入合计并告警（`displayMonthly: null`），不再静默按 1:1 折算。
- **政策边界切分仅保留为 legacy 对照**：`splitSegmentByPolicyEffectiveYears` / `partitionSegmentsByPolicyBoundaries` 已实现，`calculatePensionPlan` 的 `autoSplitByPolicy` 默认 **false**。legacy 路径仍会切分，而策略按段独立累计工资增长与记账复利，切分等同截断连续缴费史——同一段 2020-2030 上海经历，切分后月领从 4,656.75 降到 3,806.57（−18%）。账本模式按年累计、逐年在账本内取参数，已忽略这个开关；页面在 ledger 模式下隐藏该开关，避免无效控件。两层默认值刻意不同：底层 `partitionSegmentsByPolicyBoundaries` 的 `autoSplitByPolicy` 默认 **true**（它的存在意义就是切分），需要只归一化时显式传 `false`；上层测算入口默认 **false**。
- **SG 混档取缴费月数最多档位**：同一账本混用 BRS/FRS/ERS 时取缴费月数最多的 `primaryProfileKey`，月数打平按 `profileKey` 字典序，并产生 `SG_TIER_CONFLICT` 告警；金额只按选定档位封顶，不跨档相加。
- **美国长工龄按 top-35**：US 账本计入超过 35 年时，模型按收入最高的 35 年计算 AIME；页面命中时显示“美国长工龄说明”，提示金额可能低于全期平均的旧口径，这是 SSA 规则而非漏算。
- **`JP_TOKYO_KOSEI_2026` 与全国版参数相同**：厚生年金全国统一费率与上限，两者目前仅地区标签不同。
- **删除分段为两段式确认 + 可撤销**：第一次点「删除」只把按钮变成「确认删除？」（深红态，4 秒后自动复原），再点才真正删除；删除后列表上方出现撤销条（`#segmentUndoBox`），点「撤销删除」按原索引插回。切换方案时不显示撤销条。未用 `window.confirm`——它在自动化/无头环境会被直接 dismiss，点击静默失效且无法验证。
- **`SG-IN` 协定规则存在但界面不可达**：缺 `IN_*_2026` 规则档案与 INR 汇率，只能靠引擎侧手写调用触发；已登记到 PRD Roadmap 第 9 项。
- 仓库无 `package.json`，`node --test` 依赖 Node 22 内置能力；已初始化 git（`main`），暂无远端。

## 后续方向

1. legacy 清理：账本模式已支持跨段连续累计，`autoSplitByPolicy` 不再参与测算；按 2026-12-07 决定先保留隐藏的 legacy 分支与开关，暂不设删除时点。
2. 规则库与过渡期参数扩展（分阶段爬坡、领取年龄调整系数）。
3. `laborStartAge` 的估算值（CN 20 / SG 19 / DE 17 / US 19 / JP 22 / GB 18）仍缺权威公开统计支撑，若拿到 OECD / 各国社保机构的「首次缴费年龄」口径，可替换 `laborStartAgeByCountry` 与 12 个 profile 的取值，换算逻辑无需改动。












































