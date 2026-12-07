# 单元测试编写规范

本文件约束 `rules/tests/*.test.js` 的写法。所有示例均取自仓库中真实存在的函数与断言，可直接复制。

## 1. 框架与导入

**只用 `node:test` + `node:assert/strict`，不引入 `bun:test` 的 `expect`。**

```js
import test from "node:test";
import assert from "node:assert/strict";
```

理由不是风格偏好，而是兼容性：`bun test` 能直接跑 `node:test` 风格的测试文件，反过来不行——`import { expect } from "bun:test"` 会让 `node --test` 直接报模块解析失败。仓库卖点是"引擎不绑定运行时"，CI 又刻意保留 `test-node` 与 `test-bun` 两个 job，一旦引入 `expect`，跨运行时验证就断了。

当前 13 个测试文件全部符合此约定（`node:test` 13 次、`node:assert/strict` 13 次、`expect(` 0 次），新增用例请勿破坏。

**导入路径**：引擎在 `rules/engine/`，测试在 `rules/tests/`，因此一律写 `../engine/<module>.js`。文档或报告里出现的 `src/engine/`、`src/app.js`、`tests/` 都是旧路径，不是真实位置。

**导入名必须是真实导出名**，不留"按实际导出函数名调整"之类占位注释。改动引擎导出后，同步改测试同名导入。

## 2. 不可变性断言

纯函数的卖点是"不改入参、返回新结构"，这两件事要分开断言，缺一不可。

```js
const source = [{ id: "seg-1", startYear: 2022, endYear: 2028, monthlySalary: 20000 }];
const snapshot = JSON.stringify(source);

const result = splitOverlappingSegment(source, "seg-1", 2026);

assert.equal(JSON.stringify(source), snapshot, "原数组不应被就地修改");
assert.notStrictEqual(result, source, "返回值必须是新数组");
assert.notStrictEqual(result[0], source[0], "元素也应是浅拷贝而非同一引用");
```

- 快照用 `JSON.stringify`，不要 `assert.deepEqual(source, before)`——后者在入参被原地改动但值恰好相同时又相等时无法区分。
- `notStrictEqual` 专门用来锁"引用是否换新"，`deepEqual` 锁不住这一点。
- **已知限制**：`timeline-actions.js` 里的 `cloneSegments` 是 `{ ...seg }` 浅拷贝。分段目前是扁平结构（`id / profileKey / startYear / endYear / monthlySalary / wageGrowthRate`），浅拷贝够用；**如果将来给分段加嵌套对象字段（例如 `params: {...}`），必须先改成深拷贝**，否则新旧数组会共享同一个嵌套对象，上述断言会假通过。

## 3. 边界与异常输入

每个引擎模块至少覆盖下列一类边界，已有用例可作参照：

| 类型 | 要求 | 参照用例所在文件 |
| --- | --- | --- |
| 零薪资 / 空分段 | 返回 0 而不抛错，年限不出现 `NaN` | `engine.test.js` |
| 起止年份倒置 | 视为无效输入，返回拷贝或不计入，不产出倒置区间 | `timeline-actions.test.js` |
| 重叠与缺口并存 | `overlaps` 与 `gaps` 同时非空，且渲染层两类按钮都在 | `timeline-actions.test.js`、`alert-presenter.test.js` |
| 缺币种汇率 | 该段 `displayMonthly` 为 `null`、不计入合计、写入告警，不静默按 1 折算 | `engine.test.js` |
| 非法 JSON / 非对象根值 | `importPlanOrReport` 返回 `{ ok: false, errorCode }`，不抛未捕获异常 | `plan-importer.test.js` |
| 不兼容 schema 版本 | 返回 `UNSUPPORTED_VERSION` / `SCHEMA_MISMATCH` | `plan-importer.test.js` |
| 渲染层缺字段 | 不输出按钮，也不输出 `NaN` 之类半截参数 | `alert-presenter.test.js` |

异常断言分两档，别混用：

- **结构化失败是首选**：`importPlanOrReport` 这类面向 UI 的入口返回 `{ ok, error, errorCode }`，用 `assert.equal(res.ok, false)` + `assert.equal(typeof res.error, "string")` 断言，**不要**用 `assert.throws`。
- **`assert.throws` 只用于明确约定抛错的严格校验函数**（如 `normalizeImportedPlan`），且必须带匹配器（正则或错误类），不要写裸 `assert.throws(fn)`。

## 4. 用例独立性与命名

- 每个 `test()` 自带输入；不得依赖其他用例的执行顺序，也不得写入任何全局可变状态。
- 规则配置统一从 `rules/tests/helpers/fixtures.js` 引入，**测试文件里不再出现 `fs.readFileSync` 或 `__dirname`**：
  ```js
  import { policyConfig, fxConfig, runPlan, assertUnchanged, approxEqual } from "./helpers/fixtures.js";
  ```
  该模块导出 `policyConfig`（别名 `realPolicyConfig` / `rawPolicyConfig`）、`fxConfig`、`ratesToCNY`、`PLAN_DEFAULTS`、`runPlan(segments, overrides)`（默认 32 岁 / 65 岁 / 2% / CNY）、`round2`、`approxEqual`（**绝对**容差，默认 `1e-2`）、`snapshotOf`、`assertUnchanged`。需要一份可改的副本时用 `loadPolicyConfig()` / `loadFxConfig()` 重新解析，不要直接改共享对象。
- 规则配置是**模块级只读夹具**，所有用例共享同一个对象。**任何用例都不得修改它**；确实需要改动时先 `structuredClone(policyConfig)` 再改。`applyPolicyOverrides` 内部自己深拷贝，可以直接把共享对象传进去。
- 标题格式：`模块/场景 - 输入条件 - 预期行为`，例如
  `时间轴分段拆分：越界取值或未知 id 时返回拷贝，且不产生空段`。
  测试失败时标题就是唯一线索，标题里写"应正确"这类空话等于没写。

## 5. 渲染层断言

`alert-presenter.js` 的函数返回**对象**（`{ timelineHtml, warningsHtml }`）或**字符串**（如 `buildTotalizationHtml`），断言前先看清返回类型——把对象当字符串 `.includes` 会直接抛 `TypeError`。

HTML 断言三原则：

1. **锁属性串不锁裸值**：写 `data-action="trim-end" data-segment-id="seg-1" data-end-year="2023"`，不要只写 `includes("2023")`——后者会被文案里的同名数字骗过。
2. **正向之外必须有反向**：有效数据断言按钮在，缺字段/非法区间断言按钮不在，并且断言没有 `data-end-year="NaN"` 这类半截参数。
3. **文案断言用按钮闭合标签**：`">裁剪第 1 段至 2023 年</button>"`，避免只匹配到 `title` 属性里的同名文字。

## 6. 断言对照表

左列是本项目唯一允许的写法，右列列出 `bun:test` 的等价物**仅供对照，禁止使用**（原因见第 1 节）。

| 校验意图 | 本项目写法（node:assert/strict） | 使用建议 | bun:test 等价（不用） |
| --- | --- | --- | --- |
| 严格相等（基础值） | `assert.equal(actual, expected)` | 默认写法 | `expect(actual).toBe(expected)` |
| 深度结构相等 | `assert.deepEqual(actual, expected)` | 结构体整体比对 | `expect(actual).toEqual(expected)` |
| 引用必须不同 | `assert.notStrictEqual(result, source)` | 锁"返回新数组 / 元素也是拷贝" | 需 `expect(a).not.toBe(b)` |
| 真值 / 条件成立 | `assert.ok(cond, "说明")` | 说明里写清被验证的条件 | `expect(cond).toBeTruthy()` |
| 包含子串 | `assert.ok(text.includes("x"))` | 文案类断言，优先锁完整属性串 | `expect(text).toContain("x")` |
| 不包含子串 | `assert.ok(!html.includes("x"))` | 反向断言，与正向成对出现 | `expect(html).not.toContain("x")` |
| 正则匹配 | `assert.match(str, /^draft-\d+/)` | 动态 id、错误消息 | `expect(str).toMatch(/.../)` |
| 不抛异常 | `assert.doesNotThrow(() => fn(input))` | 严格校验函数的正常路径 | `expect(() => fn(input)).not.toThrow()` |
| 抛预期异常 | `assert.throws(() => fn(bad), /消息/)` | 必须带匹配器，禁止裸调用 | `expect(() => fn(bad)).toThrow()` |
| 数值安全 | `assert.equal(Number.isFinite(v), true)` / `assert.equal(Number.isNaN(v), false)` | 金额、年限一律先验有限性 | `expect(Number.isFinite(v)).toBe(true)` |
| null / undefined 区分 | `assert.strictEqual(v, null)` | 只在必须区分 `null` 与 `undefined` 时用；其余场景用 `assert.equal`（`node:assert/strict` 下两者等价），现状 7 处都属这类 | `toBe` |

表里原有一列"现使用次数"已删除：用例一涨数字就失真（215 条时实测 `assert.equal` 874 次、`assert.deepEqual` 243 次、`assert.ok` 273 次、`assert.strictEqual` 7 次），逐轮维护没有收益。真要统计，对 `rules/tests/*.test.js` 做文本计数即可，别把数字写进文档当契约。

`assert.equal` 在 `node:assert/strict` 下已是严格比较（`Object.is` 之外的 `==` 不会发生），因此不需要改用 `strictEqual`。

## 7. 字段契约（源码产出 ↔ 测试断言）

断言写错字段名是"绿着漏测"的常见来源（例如把 `nominalMonthlyDiff` 写成 `monthlyDiff`、把 `otherWarnings` 写成 `notices`）。下表是跨模块字段的唯一口径，改动任一侧都必须同步这里。

| 字段 | 产出方 | 消费方 / 断言位置 |
| --- | --- | --- |
| `items[].laborStartAge` / `laborStartAgeSource` | `calculator.js`（经 `resolveLaborStartAge`；`source` 取值为 `segment / plan / profile / country / default / fallback`，方案级可早于或晚于 profile） | `comparison.js` 读它算差异；`labor-start-age.test.js`、`engine.test.js` 直接断言 |
| `items[].laborStartYear` | `calculator.js`（`出生年 + laborStartAge`，无 `currentYear` 时为 `null`） | `labor-start-age.test.js`、`engine.test.js` |
| `laborStartAgeIssues[]` | `calculator.js`（分段起算早于劳动起始年） | `engine.test.js`、`labor-start-age.test.js` |
| `birthYear` | `calculator.js`（`currentYear - currentAge`，缺 `currentYear` 为 `null`） | 同上 |
| `laborStartAgeDiffs[]` | `comparison.js`（`{ profileKey, country, label, planA, planB }`，按 key 升序，单侧缺失不报；`label` 是摘要与卡片用的可读国名） | `alert-presenter.js` 渲染；`comparison.test.js`、`alert-presenter.test.js` |
| `policyOverrides.A/B` | `comparison.js`（`{ appliedProfileKeys, notes }` 对象，不是字符串数组） | `alert-presenter.js` 的 `formatOverrideSideHtml` |
| `workingSegments[]` / `items[].sourceSegmentId` | `calculator.js`（切分后用于测算与溯源） | `engine.test.js`、`policy-overrides.test.js` |
| `totalization.{yearsByCountry,evaluations,matches,notices,summary}` | `totalization.js` | `totalization.test.js`、`totalization-agreements.test.js`、`alert-presenter.js` |
| `totalYears` / `totalYearsSum` | `calculator.js`（分别是年份并集 `countUnionYears` 与逐段相加） | `engine.test.js`、`comparison.js`（`totalYearsDiff`）、`app.js` 的 KPI 与对比列（两者都展示，不等时补“有重叠年份”说明） |
| `evaluations[].{combinedMinYears,agreementEligible,canTotalize,qualified}` | `totalization.js`（引用 `matches[].eligibleByTotalization`，同一份合计门槛） | `totalization.test.js`、`totalization-agreements.test.js`、`engine.test.js` |
| `countUnionYears` / `mergeRatesToCNY` / `convertCurrency` | `calculator.js` 导出的纯函数 | `engine.test.js`（并集、打底合并、非法汇率降级） |
| `profile.appliedOverrides[].ignoredFields` | `policy-resolver.js`（`null` / `undefined` 覆盖被跳过时记录叶子路径；全空 patch 留 `fields: []` 的记录） | `policy-overrides.test.js` |
| `laborStartAge` / `defaultLaborStartAge` / `laborStartAgeBasis` | `policies.json`（12 个 profile 全量显式配置） | `labor-start-age.test.js`、`comparison.test.js` |
| `window.__pensionApp.{setPolicyOverrides,clearPolicyOverrides,getPolicyOverrides,getLastOverrideReport}` | `app.js`（页面侧覆盖入口，视图层不参与计算） | 浏览器手测，不在 Node 用例内 |
| 覆盖面板 / 删除二次确认 / 撤销条 | `app.js`（`initOverridePanel`、`renderRemovedSegmentUndo`、`renderSegments` 内的两段式确认） | 浏览器手测：应用覆盖后摘要与「现行 vs 模拟」出现、删段后撤销条可复原、按钮 `aria-label` 非空 |
| `#autoSplitToggle` / `#autoSplitLabel` / `#splitNote` | `app.js`（`state.autoSplitByPolicy` 传给 `calculatePensionPlan`；页面 ledger 时隐藏该开关；legacy 对照下切分后子段多于原始段时提示序号口径） | 浏览器手测：账本模式不显示开关，勾选前后均 11944.27；legacy 直接调用时 3 段拆 5 子段，11944.27 → 11714.58 |
| `#thresholdBasisBox` | `app.js`（`renderThresholdBasis` 按制度去重，输出 `<details>`；默认无 `open` 属性，即默认收起；SG 的 0 年门槛显示“达标（无最低年限）”；文案来自 `policies.json.qualificationBasisByStrategy`） | DOM harness：默认方案含 CN/US 两条依据，`details` 无 `open`；展开后可见《社会保险法》与 40 credits 文案 |
| `#longCareerNote` | `app.js`（`renderLongCareerNote` 只在 US 账本 `years > 35` 时显示） | DOM harness：默认方案隐藏；45 年 US 账本显示“美国长工龄说明”并写入 45 年 |
| `#timelineStatus` | `app.js`（`focusSegmentRow` 写入“已定位到第 N 段：地区 年份”，容器为 `role="status"` + `aria-live="polite"` 的视觉隐藏元素） | 浏览器手测 / 屏幕阅读器：点“第 N 段”应播报一次且焦点落在该段行内输入框 |
| `createDraftSegmentId({ uuid })` | `timeline-actions.js`（测试注入口：传 `null` 走 `draft-时间戳-随机串` 回退，传函数直接采用其返回值；缺省仍用 `crypto.randomUUID()`） | `timeline-actions.test.js` |

两处易混点：`buildAlertBoxesHtml` 的参数是 `timelineNotices` 与 `otherWarnings`（**没有** `notices`，传错会静默返回空串，且它返回 `{ timelineHtml, warningsHtml }` 对象而不是字符串）；`buildComparisonDiff` 的入参是 `calculatePensionPlan` 的**结果对象**，不是带 `policyConfig` 的方案定义。

## 8. 已踩实的坑

1. **`bun test` 的位置参数是文件名过滤词，不是目录。** `bun test rules/tests` 能跑，是因为路径里含 `rules/tests`；`bun test tests/` 也能跑，是因为路径里含 `tests/` 这个子串。两者都不是"扫描该目录"。过滤词一个都匹配不到时 Bun 报错退出 1（不会假通过），但写成 `tests/` 属于靠巧合工作，禁止。
2. **`node --test "tests/**/*.test.js"` 这类错误 glob 会以 0 个用例、退出码 0 通过**。这是最危险的一种"绿着漏测"，CI 的 `verify-config` job 用 `fs.readdirSync` 数测试文件数量来挡它，本地也请别手写 glob。
3. **改完 `rules/**` 后浏览器验证必须带 `?v=` 强刷**，ES module 有缓存，否则页面跑的是旧代码。注意只给页面 URL 加 `?v=` 不换脚本地址是没用的——模块 URL 没变仍走缓存；验证时临时把 `index.html` 的 `src` 改成 `app.js?v=...`，验完再改回。
4. **`tab.typeText` 在重渲染后常失效**，改 `evaluate` 直接设 `input.value` + `dispatchEvent(new Event('change', { bubbles: true }))`。
5. **`evaluate` 与页面主世界隔离**：`window.__pensionApp` 在页面里存在，但 `evaluate` 读不到。验证时要注入 `<script type="module">` 到 `document.head`，用**与 script 标签完全相同的 URL** `import`（同 specifier 才命中模块缓存、不会二次执行 `init()`），再调用钩子；之后用 DOM 文本断言结果。
6. **覆盖里的 `null` 不是 `0`**：`undefined` / `null` 一律跳过并记 `ignoredFields`，要清零必须显式传 `0`。`Number(null) === 0` 这个语言特性会把它静默变成"下限 0"。全 `null` 的 patch 仍会留一条 `fields: []` + `ignoredFields` 的记录（不写配置，但界面能提示"被忽略"）；全 `undefined` 的 patch 连记录都不留。
7. **`laborStartAge` 改动只需改数据**：12 个 profile 都有显式值，测试断言的是"值与 `laborStartAgeBasis` 口径一致、来源为 `profile`"，换数值不需要改用例逻辑（`labor-start-age.test.js` 里 `expectedByCountry` 同步即可）。
8. **`renderSegments` 里 `map()` 回调的局部变量不能带出去用**：`prof` / `idx` 只在拼 HTML 的模板串里可见，后面 `querySelectorAll(...).forEach` 的绑定块若引用它们会抛 `ReferenceError`。而 `forEach` 一旦抛错就整段中断——后续所有事件绑定（含删除、下拉、输入）全部失效，页面看起来正常但点了没反应。改完这类渲染函数必须看控制台，别只看页面是否渲染出来。
9. **`crypto.randomUUID` 不能先取出方法再调用**：`const fn = globalThis.crypto?.randomUUID; fn()` 会抛 `TypeError: Value of "this" must be of type Crypto`。必须写成 `globalThis.crypto.randomUUID()` 的成员调用形式；要替换随机源就走 `createDraftSegmentId({ uuid })` 注入，别 monkey-patch `globalThis.crypto`（会污染同进程内其它用例）。
10. **事件委托别绑在兄弟容器之一**：`#timelineAlertsBox`、`#warningsBox`、`#totalizationBox` 是三个并列容器，同样的「第 N 段」按钮两边都会渲染。委托只挂在 `#timelineAlertsBox` 上时，"超出政策生效区间"提醒（在 `#warningsBox`）里的按钮全部点了没反应——DOM 看着正常、控制台也不报错，极难发现。这类跨容器交互一律委托到 `document`，再用 `closest()` 限定。手工验证时不要只点第一处按钮，按容器分别数一遍。

## 9. 模板

```js
import test from "node:test";
import assert from "node:assert/strict";

import { splitOverlappingSegment } from "../engine/timeline-actions.js";

test("时间轴分段拆分：合法切分年份应拆为连续两段且不修改原数组", () => {
  const source = [
    { id: "seg-1", profileKey: "CN_SH_2026", startYear: 2022, endYear: 2028, monthlySalary: 20000, wageGrowthRate: 3 }
  ];
  const snapshot = JSON.stringify(source);

  const result = splitOverlappingSegment(source, "seg-1", 2026);

  assert.equal(JSON.stringify(source), snapshot, "原数组不应被就地修改");
  assert.notStrictEqual(result, source);
  assert.equal(result.length, 2);
  assert.deepEqual(
    result.map((item) => [item.startYear, item.endYear]),
    [
      [2022, 2025],
      [2026, 2028]
    ]
  );
  assert.equal(result[1].startYear, result[0].endYear + 1, "两段应首尾相接");
});
```

二段拆分后的新 id 是 `seg-1-part2`；若该 id 已被占用会退让为 `seg-1-split-<年>` 再退让到 `seg-1-part3`，断言 id 时用 `assert.match` 或只断言唯一性，不要写死。

## 10. 执行命令

在**仓库根目录**执行（`rules/tests/` 是相对根目录的路径）：

```shell
# 全量测试，Node 22 原生
node --test "rules/tests/**/*.test.js"

# 全量测试，Bun（同一套文件，已验证 Bun 1.4.4）
bun test rules/tests

# 单文件
node --test rules/tests/alert-presenter.test.js

# 按用例名过滤（正则匹配标题，Bun 没有 --filter 参数）
bun test -t "缺口"

# 覆盖率：两个运行器都有，但口径不同、数字不可互相替代
node --test --test-concurrency=1 --experimental-test-coverage
bun test --coverage rules/tests

# 真实浏览器冒烟：需本机有 Chrome/Chromium；CI 由 browser-smoke job 执行
node scripts/browser-smoke.mjs
```

当前基线：**266 条用例 / 13 个文件，Node 与 Bun 双跑全绿**；Node 覆盖率 行 99.80% / 分支 91.07% / 函数 98.84%，`rules/src/app.js` 因不加载 DOM 不在统计内。

默认引擎已切 `ledger`；需要锁定 legacy 逐段口径的用例应显式传 `engineMode: "legacy"`，默认行为由 `engine.test.js` 的“默认引擎”用例单独覆盖。

CI 四个 job（`.github/workflows/test.yml`）：`verify-config` 校验规则 JSON 可解析并守卫测试文件数量、`test-node`、`test-bun`、`browser-smoke`（本地静态服务 + headless Chrome 校验默认页面关键 DOM）。工作流级配置了 `permissions: contents: read`（只读）、`concurrency` + `cancel-in-progress`（同分支连续推送时取消旧运行），每个 job 有 5–10 分钟超时；`bun-version` 钉在本地验证过的 `1.4.4`，升级时需同步改工作流与本节基线。无 `package.json`，故没有 `npm test` 之类的脚本别名可用。




































