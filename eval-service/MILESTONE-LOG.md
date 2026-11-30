# F1 推演评估中台 (`eval-service`) 最小阶段演进与验收日志

> 严格遵循 [`docs/推演评估中台总体设计方案.md`](../docs/推演评估中台总体设计方案.md)“先立三库，后接链路；数据驱动，证据溯源；绝不修改既有主干源码”原则，以及 [`sim-output-fields/`](../sim-output-fields/README.md) 实证字段契约。  
> 每完成一个最小可运行、可验证阶段即在此追加一条记录（含实现范围、引用开源组件、实测验证命令与通过数据、已知边界），供次日逐项验收。

---

## Stage 0：独立工程骨架、依赖与测试基础设施（已完成 ✅）

- **开始时间**：2026-11-12 01:18 ｜ **验收时间**：2026-11-12 01:20
- **执行目标**：在顶层独立目录 `eval-service/` 建立 TypeScript + Vite React 19 + Node 24 (`node:sqlite`) + Python (`metrics.py` / `scipy` / `numpy`) 混编工程骨架，确保与既有 `demo-ui/`、`LabConsole/`、`CMO-netcore-src/` 物理隔离。
- **核心选型与开源依赖**：
  - 地理与几何算法：`@turf/distance`、`@turf/boolean-point-in-polygon`、`@turf/helpers`（WGS84 测地距与多边形走廊判定）
  - 可视化图表：`echarts`（Apache 2.0，用于多维体系雷达图、评分映射预览曲线、时空散点航迹、对比柱图、时序轴）
  - 前端与图标：`react` 19、`tailwindcss` v4、`lucide-react`、`markdown-it`
  - 存储与运筹算法：Node 24 原生 `node:sqlite` (`DatabaseSync`) + Python 3.10 (`pandas 2.0.3` / `numpy` / `scipy` 实现 AHP、熵权法、TOPSIS 及对接 `LabConsole/tools/metrics/metrics.py`)
  - 浏览器视觉与交互自检：`playwright-core` 驱动本机 Microsoft Edge
- **产出文件**：`eval-service/package.json`、`eval-service/tsconfig.json`、`eval-service/vite.config.ts`、`eval-service/.gitignore`、`eval-service/MILESTONE-LOG.md`。
- **实测结果**：`npm install` 安装 112 个依赖包成功；`node:sqlite` 与 `pandas 2.0.3`/`scipy`/`numpy` 均已在本地环境确认可用。

---

## Stage 1：三库领域契约、真机字段适配底座与评分纯函数（已完成 ✅）

- **完成时间**：2026-11-12 01:22
- **实现范围**：
  - [`src/core/types.ts`](src/core/types.ts)：定义算子 (`MetricAtomMeta/Context/Result`)、指标 (`IndicatorDefinition/ScoringRule`)、体系 (`IndicatorSystem`)、`SituationModel`、`TelemetryCoverage`、`EvalSummaryV2`、`TacticalFeedbackPayload` 全套强类型契约。
  - [`src/core/time-utils.ts`](src/core/time-utils.ts)：统一兼容 ISO-8601、18 位 `.NET Ticks` 串、C# `TimeSpan 'c'`（含跨天 `[d.]hh:mm:ss`）以及美式 `MM/dd/yyyy HH:mm:ss.fff`。
  - [`src/core/scoring-functions.ts`](src/core/scoring-functions.ts)：实现 `linear` / `smaller_is_better` / `larger_is_better` / `step` / `boolean` 归一化纯函数及曲线采样预览，对 `null`/非有限数严格 fail-closed 返回 `null`。
  - [`src/adapters/frame-adapter.ts`](src/adapters/frame-adapter.ts)：直接复用 `demo-ui/proxy/bs-diff.mjs`（保留容器缺失防误报、单调事件 ID 与敏感键脱敏），并补足真机 Q-077 `unwrapEntity` 单键剥壳、字符串数值转换 (`CH/CS/CA/LonLR/LatLR`)、`SideID -> SideName` 映射、`Sensors[].Sensor.Active` 与任务参考点多边形解析。
  - [`src/adapters/csv-adapter.ts`](src/adapters/csv-adapter.ts)：针对 `sim-output-fields` 核查结果，自动剥除引擎原始 CSV 的**双 UTF-8 BOM**、兼容 `UnitDamaged.csv`/`Damage.csv` 别名、剥离 `WeaponName` 的 `#\d+` 实例序号后缀、强制按单 `TimelineID` 隔离并附带精确物理行号 (`CSV:<file>#L<line>`)。
  - [`src/core/situation-model.ts`](src/core/situation-model.ts)：统一支持 BS JSONL、EventExporter CSV 与 Hybrid 融合构建。
- **实测验证**：
  - `npx tsc --noEmit`：通过（退出码 `0`）。
  - `npx tsx --test tests/stage1-core.test.ts`：**5/5 通过**，覆盖 `demo-ui/proxy/testdata/bs-frames-sample.jsonl`、模拟真机 Q-077 包装帧，以及仓内真实双 BOM BVR 试验目录 `LabConsole/outputs/m6-verify-runs/.../GJ11-PL15试射-90nm正对-80nm-1`。
- **已知边界**：实测 `LabConsole/tools/csv_normalize/csv_normalize.py` 依赖 `event_semantics/registry.json` 白名单（未包含 `Expenditures.csv`、`WeaponEndgame.csv` 等全量事件），后续 Stage 2 Python 适配器需只将白名单内表分阶段投喂 `metrics.py`，其余原生表由 `csv-adapter.ts` 全量接管。


---

## Stage 2：一库全量 21 算子、科学适配链路与 Python MCDA 引擎（已完成 ✅）

- **完成时间**：2026-11-12 01:38
- **实现范围**：
  - **21 个独立核心算子**（按 5 大能力域分包实现并在 [`src/operators/registry.ts`](src/operators/registry.ts) 注册）：
    - 时效域 [`src/operators/time/index.ts`](src/operators/time/index.ts)（6 个）：`time.first_detection`、`time.first_weapon_fire`、`time.detect_to_fire_latency`、`time.first_target_hit`、`time.combat_duration`、`time.blind_zone_duration`。
    - 效能域 [`src/operators/effectiveness/index.ts`](src/operators/effectiveness/index.ts)（6 个）：`eff.mission_success_rate`（Wilson 95% CI，严格拒绝无判据造假）、`eff.hit_rate`（按 `WeaponID` 归并终态，避免 `POINTDEF:FAILURE` 重复行误计数）、`eff.kill_efficiency`、`eff.attrition_balance`、`eff.engagement_cycles_count`（60s 波次切片）、`eff.target_penetration_rate`（Batch B，过滤 `"No point defence systems employed"` 虚构分母）。
    - 态势域 [`src/operators/situation/index.ts`](src/operators/situation/index.ts)（4 个）：基于 `@turf/distance` 与 `@turf/boolean-point-in-polygon` 实现 `sit.standoff_advantage`、`sit.formation_dispersion`、`sit.geometry_arrival_delta`、`sit.area_coverage_ratio`。
    - 合规域 [`src/operators/compliance/index.ts`](src/operators/compliance/index.ts)（3 个）：`comp.corridor_compliance`、`comp.wra_compliance`、`comp.emcon_silence_discipline`。
    - 成本域 [`src/operators/cost/index.ts`](src/operators/cost/index.ts)（2 个）：`cost.munitions_cost_total`、`cost.economic_exchange_ratio`（严格识别中文原生 `UnitType="武器"` 防止导弹与平台价值混算，无单价时 fail-closed）。
  - **既有科学链路复用与真机 CSV RFC4180 修复**：
    - [`src/operators/effectiveness/metrics-py-adapter.ts`](src/operators/effectiveness/metrics-py-adapter.ts)：在临时隔离目录中暂存白名单 CSV 并做新版列名向 `registry.json column_aliases` 的无损投影，实测成功驱动 `LabConsole/tools/csv_normalize/csv_normalize.py` -> `metrics.py`。
    - 实测真机 `WeaponEndgame.csv` 发现第 9-10 行引号内含换行及 `UnitDestroyed` 输出中文 `"武器"` 后，已在 [`src/adapters/csv-adapter.ts`](src/adapters/csv-adapter.ts) 升级为全状态 RFC4180 多行切分器 (`splitCsvRecords`)，并在 [`src/operators/helpers.ts`](src/operators/helpers.ts) 抽离共享 `isWeaponType` / `isNonWeaponDamageEvent`。
  - **多准则决策分析 (MCDA) 算法引擎**：
    - [`python/mcda_algorithms.py`](python/mcda_algorithms.py) + [`src/operators/mcda-adapter.ts`](src/operators/mcda-adapter.ts)：使用 `numpy 1.25.2` + `scipy 1.15.3` 实现 AHP 特征根权重及 Saaty `CR < 0.10` 一致性检验、Shannon 信息熵权法 (`entropy_weights`) 及 TOPSIS 逼近理想解排序 (`topsis_rank`)。
- **实测验证**：
  - `npx tsc --noEmit`：通过（退出码 `0`）。
  - `npx tsx --test tests/stage1-core.test.ts tests/stage2-operators.test.ts`：**10/10 通过**（Stage 1 5 个 + Stage 2 5 个，覆盖真实 `GJ11-PL15` 全流程、`metrics.py` 子进程联动、BS 样本、`@turf` 空间几何及 AHP/熵权/TOPSIS 验证）。
- **经验记录**：真机新版 `EventExporter` 的 `WeaponFired.csv` 多出 `FiringUnitID` 等 29 列，且 `UnitType` 为中文 `"武器"`；在独立服务中以临时投影+通用类型识别解决，主仓库零改动。


---

## Stage 3：二库指标库、三库四套预置体系、树校验与合成评估引擎（已完成 ✅）

- **完成时间**：2026-11-12 01:40
- **实现范围**：
  - [`src/indicators/catalog.json`](src/indicators/catalog.json) 与 [`src/indicators/store.ts`](src/indicators/store.ts)：内置覆盖全 21 算子的标准指标库，支持自定义指标 CRUD、持久化至 `data/custom-indicators.json`，并严格校验 `atomRef` 存在性与评分参数范围。
  - [`src/systems/presets/`](src/systems/presets/)（4 套预置体系 JSON）：
    - [`bvr-air-combat.json`](src/systems/presets/bvr-air-combat.json)：超视距空战 (BVR) 杀伤链与费效评估体系
    - [`littoral-swarm.json`](src/systems/presets/littoral-swarm.json)：无人艇/机近岸集群饱和突击评估体系
    - [`air-defense.json`](src/systems/presets/air-defense.json)：区域防空反导体系拦截评估体系
    - [`asw-barrier.json`](src/systems/presets/asw-barrier.json)：海上反潜巡逻与航道封锁评估体系
  - [`src/systems/validator.ts`](src/systems/validator.ts) 与 [`src/systems/store.ts`](src/systems/store.ts)：实现同级权重 `∑ = 1.0 ± 1e-4`、无环引用、底层算子与指标完整性校验、自动归一化助手 (`normalizeSystemWeights`) 与自定义体系存储。
  - [`src/systems/evaluator.ts`](src/systems/evaluator.ts)：实现自底向上树形加权聚合、缺数维度有效权重重归一与可信度标注（`availableWeightRatio`）、并同步输出完全兼容 `demo-ui` 的 `eval-summary.json v2` 契约 (`kpis / bars / radar / evidenceTimeline / conclusion`)。
- **实测验证**：
  - `npx tsc --noEmit`：通过（退出码 `0`）。
  - `npx tsx --test tests/stage1-core.test.ts tests/stage2-operators.test.ts tests/stage3-systems.test.ts`：**13/13 通过**（Stage 1~3 全回归通过），实测 `sys_bvr_air_combat_v1` 评估真实 `GJ11-PL15` 顺利生成总分、四维雷达与证据时间轴，`sys_littoral_swarm_v1` 评估 BS 帧样本时 Batch B 缺省算子保持 `unavailable` 且权重合法重归一。



---

## Stage 4：冷热存储 SQLite、报告与反馈生成、NL-to-Metrics、实时 Q-109 引擎与 REST/SSE 服务（已完成 ✅）

- **完成时间**：2026-11-12 08:15
- **实现范围**：
  - [`src/adapters/sqlite-store.ts`](src/adapters/sqlite-store.ts)：基于 Node 24 原生 `node:sqlite` (`DatabaseSync`, `WAL` 模式 + `foreign_keys`) 实现冷热分层持久化，管理 `simulation_runs`、`simulation_events`、`unit_states`、`eval_results`、`realtime_cards` 五张核心表。
  - [`src/reports/report-generator.ts`](src/reports/report-generator.ts) 与 [`src/reports/feedback-generator.ts`](src/reports/feedback-generator.ts)：严格执行“观察事实 / 模型推断 / 证据依据”三栏隔离输出 Markdown 评估报告，并生成符合 `https://f1-ai.schema/tactical-feedback/v1.json` 契约的战术反馈与 `recommendedDoctrinePatches`（附置信度与可追溯证据引用）。
  - [`src/nl/intent-mapper.ts`](src/nl/intent-mapper.ts)：实现确定性 NL-to-Metrics 意图解析器，将自然语言作战评估需求直接映射为通过校验器检查的 `IndicatorSystem` DSL 草案。
  - [`src/realtime/monitor.ts`](src/realtime/monitor.ts)：复用 `initFrameIngestion` / `ingestFrameLine` 实现增量帧摄取与 Q-109 实时监测引擎，内置阈值触发、300s (5 分钟) 防刷屏冷却、minor → major 升级唤醒、倍速回放控制以及 HITL 三态人工响应（`observe` / `pause_inspect` / `ignore_expected`）。
  - [`src/server.ts`](src/server.ts)：独立 HTTP + SSE 服务（默认 `127.0.0.1:7280`），空库首次启动自动播种 `gj11_pl15_bvr_real` 与 `bs_sample_swarm_demo` 双模态样本，提供完整一/二/三库管理、评估计算、TOPSIS 对比、NL 解析、AHP 定权、Q-109 SSE 实时流及静态 `dist-ui/` SPA 托管。
- **实测验证**：
  - `npx tsx --test tests/stage4-engine-api.test.ts` 与全量 Stages 1~4 回归：**14/14 通过**（覆盖真实与仿真回放样本自动入库、TOPSIS 对比、Markdown 报告/战术反馈 JSON、NL-to-Metrics 草案及 Q-109 防刷屏+升级+HITL 闭环）。


---

## Stage 5：战术指挥台 Web UI 构建（已完成 ✅）

- **完成时间**：2026-11-12 08:25
- **实现范围**：
  - [`index.html`](index.html)、[`src/ui/styles.css`](src/ui/styles.css)、[`src/ui/main.tsx`](src/ui/main.tsx)、[`src/ui/App.tsx`](src/ui/App.tsx) 与 [`src/ui/api.ts`](src/ui/api.ts)：构建深色战术态势主题（`color-scheme: dark`、`accent-color: #22d3ee`、`scrollbar-gutter: stable`、响应式横向滚动表格 `tabindex="0"`、标准 `<dialog>` 原生模态与 `aria-selected`/`hidden` 无障碍标签页架构）。
  - [`src/ui/components/EChartPanel.tsx`](src/ui/components/EChartPanel.tsx)：封装 ECharts 6 响应式图表面板，支持雷达图、柱状图、时序评分曲线、目标航迹散点与因果时间轴渲染。
  - 六大核心交互工作台视图（[`src/ui/components/`](src/ui/components/)）：
    1. [`CockpitView.tsx`](src/ui/components/CockpitView.tsx)：评估总控台（KPI 卡片、四维雷达与红蓝条形图、证据溯源 `<dialog>`、多方案 TOPSIS 排序对比、Markdown 报告与战术反馈补丁面板）。
    2. [`OperatorLibraryView.tsx`](src/ui/components/OperatorLibraryView.tsx)：算子工作台（一库 21 算子可排序检索表、批次/可用性过滤与单算子在线试算沙箱）。
    3. [`IndicatorStudioView.tsx`](src/ui/components/IndicatorStudioView.tsx)：指标工坊（二库指标清单、分段评分曲线实时 ECharts 预览与自定义指标新增表单）。
    4. [`SystemDesignerView.tsx`](src/ui/components/SystemDesignerView.tsx)：体系编排器（三库树形体系编辑、同级权重一键归一化、Python SciPy AHP 成对矩阵一致性 `<dialog>` 与 NL-to-Metrics 意图草案生成器）。
    5. [`DataExplorerView.tsx`](src/ui/components/DataExplorerView.tsx)：数据资产浏览（冷热 SQLite 场次/事件检索、`unit_states` 航迹图及 `D1-D9` 主仓库真值差距清单）。
    6. [`RealtimeMonitorView.tsx`](src/ui/components/RealtimeMonitorView.tsx)：实时伴随监视 Q-109（SSE 实时流连接、倍速控制、异常帧注入演示、300s 防刷屏计数与 HITL 三态处置卡片）。
- **实测验证**：
  - `npx tsc --noEmit`：通过（退出码 `0`）。
  - `npm run build:ui`（`vite build`）：通过，产出 `dist-ui/index.html`、`dist-ui/assets/index-DXIxeCR_.css` (`47.92 kB`) 与 `dist-ui/assets/index-CjsbG2Bl.js` (`1,579.54 kB`)。


---

## Stage 6：全栈交互闭环、无头浏览器端到端验收与工程文档交付（已完成 ✅）

- **完成时间**：2026-11-12 08:42
- **实现范围**：
  - [`tests/stage5-ui-e2e.test.ts`](tests/stage5-ui-e2e.test.ts)：基于 `playwright-core` 驱动本机无头 Microsoft Edge 启动隔离端口与临时 `SQLite` 数据库实例，完整走通六大工作台核心人机交互路径：
    1. **评估驾驶舱**：验证 ECharts 雷达图与柱状图 canvas 渲染、Python NumPy/SciPy 多方案 TOPSIS 排序、证据时间轴子页签与原生 `<dialog>` 溯源弹窗开关。
    2. **算子工作台**：验证表格按钮排序与单算子在线沙箱试算反馈。
    3. **指标工坊**：验证评分曲线实时渲染、`HTMLInputElement` 现代 ES2024 `/v` 正则合法性及自定义指标创建落库回显。
    4. **体系编排器**：验证 NL-to-Metrics 意图草案生成与 AHP 成对比较矩阵 `<dialog>` 调用 Python SciPy 完成 `λmax / CI / CR` 计算及关窗。
    5. **数据与 `eval.db`**：验证 `unit_states` 航迹图、`simulation_events` 事件明细表及 `D1–D9` 主仓库真值差距清单展示。
    6. **实时 Q-109 研判**：修复在线注帧负载结构以严格对齐 `bs-frames-sample.jsonl` 与 `bs-diff.mjs`（嵌套 `frame.Scenario` + `DamageState: "destroyed"` 状态跳变），验证 Q-109 卡片弹出、300s 防骚扰冷却抑制计数增长及 `observe` HITL 人工裁决状态同步；同步完成 `1440×900` 桌面与 `430×900` 窄屏零水平溢出及截图逐帧核查（已清理临时截图目录并保留 `dist-ui/` 与 [`README.md`](README.md)）。
  - [`README.md`](README.md)：编写独立评估中台架构总览、三库+双引擎说明、REST/SSE 路由清单及启动/测试命令指南。
- **UI 走查顺带打磨**：
  - 修复柱状图在 `unavailable (fail-closed)` 维度下误显 `0 分` 的视觉歧义，明确标注 `不可用 (fail-closed)`；
  - 消除 JSX 展示标题中残留的反引号字面符与 Markdown 报告表格中的 `<br/>` 原文，移除驾驶舱主标题 `truncate` 截断并确保移动端下底部面板正常渲染。


---

## Stage 7：基础底座升级 —— 离线来源表与 BS JSONL 路径可视化统计（已完成 ✅）

- **完成时间**：2026-11-12 11:26
- **实现范围**：
  - [`src/core/types.ts`](src/core/types.ts) 与 [`src/adapters/source-profiler.ts`](src/adapters/source-profiler.ts)：实现零复制只读剖析器 `buildRunSourceProfile`（结合 `isSafePreviewQuery` 与符号链接目录越界防护），直连所选 Run 磁盘路径并对账 [`sim-output-fields/schemas/f1-output-catalog.json`](../sim-output-fields/schemas/f1-output-catalog.json)：
    - **EventExporter CSV 全量对照（44 类标准事件）**：统计磁盘 `.csv` 文件数、总行数、体积、双 UTF-8 BOM 检测（GJ11 实测 `11/11` 双 BOM、`124` 行 `UnitPositions`、`5` 行 `WeaponFired`）、区分「已产出·有行 / 已生成·空表 / 未产出 / 死枚举 D5 (`5` 项) / 引擎占位 (`2` 项)」、比对实有列与规范字段差异，支持 `previewTable` 按行切片预览并自动映射驱动算子。
    - **BS JSONL 帧路径命中统计（7 族 `scenario_paths` + 11 Topics）**：逐帧统计 `bs-frames-sample.jsonl`（实测 `6` 帧：`Time/GlobalWeather/Sides/ActiveUnits/Kinematics/DamageState/Weapons` 为 `6/6`，`Contacts[]` 为 `3/6`，`Events[]` 为 `2/6`，而 `Sensors[].Active`、`Missions[]`、`NonActiveUnits` 等为 `0/6`，直观解释 Batch B 算子 fail-closed 原因），统计 D2 字符串标量与单键包装分布；对纯文本上传 `<uploaded.jsonl>` 不落盘复制并诚实降级提示。
  - [`src/server.ts`](src/server.ts) 与 [`src/ui/api.ts`](src/ui/api.ts)：新增 `GET /api/runs/:id/source-profile`（支持 `previewTable`、`previewLimit` 与非法路径 `400`/未知 Run `404` 校验），并收口 `jsonl_text` 导入路径始终标记 `<uploaded.jsonl>`。
  - [`src/ui/components/DataExplorerView.tsx`](src/ui/components/DataExplorerView.tsx)、[`src/ui/components/SourceProfilePanel.tsx`](src/ui/components/SourceProfilePanel.tsx) 与 [`src/ui/styles.css`](src/ui/styles.css)：保留六大主标签架构，在「数据与 eval.db」下增设「来源表与 BS JSONL 统计」和「航迹、事件与 eval.db」二级无障碍子标签（支持 `role="tablist"` 键盘方向键切换与底部 3px 边框选中线）及 Run 快速切换栏；渲染 44 标准事件分布环图、CSV 行数柱图、BS 跨帧命中率横向柱图、可检索 44 表矩阵 + 内联字段/前 50 行原始预览，以及原生 `<details>` 7 族路径手风琴。
- **实测验证**：
  - `npm run typecheck` (`tsc --noEmit`) 与 `npm run build:ui` (`vite build`)：通过（退出码 `0`）。
  - [`tests/stage7-source-profile.test.ts`](tests/stage7-source-profile.test.ts) 与更新后的 [`tests/stage5-ui-e2e.test.ts`](tests/stage5-ui-e2e.test.ts)：验证 `gj11_pl15_bvr_real` 44 表对账与 `WeaponFired` 预览、`bs_sample_swarm_demo` 7 族路径统计与 `Sensors` `0/6` 空缺、`<uploaded.jsonl>` 诚实降级、路径穿越 `400` 拦截，以及 Playwright 无头 Edge 在 `1440×900` 和 `430×900` 下的双子标签 ECharts 渲染、零水平溢出与零控制台/HTTP 异常，全量 **16/16 测试通过**。

---

## Stage 8：全局仿真输出规范目录升级（已完成 ✅）

- **完成时间**：2026-11-12 18:25
- **设计定位修正**：根据交互对齐结果，明确将「数据与 eval.db」主标签拆分并突出**不绑定具体推演 Run 的 F1 仿真引擎全量输出数据规范定义**，与单局推演产物剖析、SQLite 明细排查彻底解耦：
  1. **Sub-tab 1（默认）：`仿真输出规范目录` (`#data-subtab-catalog`)**：由新组件 [`src/ui/components/SimulationCatalogPanel.tsx`](src/ui/components/SimulationCatalogPanel.tsx) 承载，顶栏隐藏 Run 选择器，直接展示来自 [`sim-output-fields/schemas/f1-output-catalog.json`](../sim-output-fields/schemas/f1-output-catalog.json) 与 21 个算子契约的全局标准：
     - 全局 KPI 条：`7` 大引擎输出通道、`44` 类 EventExporter 标准事件（`37` 活跃 / `5` 死枚举 D5 / `2` 占位 / `36` DB 表 / `11` Tacview）、`333` 个业务字段（`string 251 / float 37 / double 27 / int 14 / DateTime 4`）+ `4` 个 `shared_make_paras_dict_prefix`、BS `7` 族 `74` 条规范路径 + `11` MQTT Topics + `8` 条跨表 Join 链路 + `9` 项 D1–D9 实证偏差。
     - 全局跨表跨通道字段检索引擎（`WeaponID`、`Sensors`、`Longitude`、`DBID` 等）支持双向定位 CSV 表字段、BS 路径与依赖算子 ID。
     - 3 组全局 ECharts 图表：EventExporter 业务字段密度排行（支持 Top 18 / 全部字段表切换）、44 事件导出能力分布与 333 字段类型/单位统计、BS MQTT 7 族 74 路径规模分布图。
     - 可筛选 44 表 EventExporter 结构字典（行内展开 `字段` 查看全字段列表、`cs_type`/`db_type`/`max_len`、单位、源码 `call_sites`、门控条件 `gating`、`side_split_key` 与关联算子）、BS 7 族路径手风琴，以及可折叠 `7 大输出通道（含 HTTP Bridge / TCP / DIS PDUs）`、`8 组 Join 配方` 与 `D1–D9` 实证偏差清单。
  2. **Sub-tab 2：`单局源文件剖析` (`#data-subtab-sources`)**：保留并聚焦 Stage 7 离线 CSV / BS JSONL 盘点面板（[`SourceProfilePanel.tsx`](src/ui/components/SourceProfilePanel.tsx)），按需切换具体 Run。
  3. **Sub-tab 3：`航迹、事件与 eval.db` (`#data-subtab-sqlite`)**：保留入库统计、`unit_states` 航迹图、`simulation_events` 与上传导入能力。
- **契约与测试同步**：
  - [`src/core/types.ts`](src/core/types.ts)、[`src/adapters/source-profiler.ts`](src/adapters/source-profiler.ts) 与 [`src/ui/api.ts`](src/ui/api.ts) 统一共享强类型 `CatalogEventSpec`、`CatalogChannelSpec`、`CatalogJoinRecipe`、`F1OutputCatalog`。
  - **独立一级入口升级（`#tab-catalog` · 2026-11-12 18:35）**：按最终 `/grill-me` 对齐，将「仿真输出规范」升级为顶部主导航第 5 个独立一级入口（共 7 个一级 Tab），由 [`src/ui/App.tsx`](src/ui/App.tsx) 在初始化阶段统一拉取一次 `/api/fields-catalog` 传入 [`SimulationCatalogPanel.tsx`](src/ui/components/SimulationCatalogPanel.tsx)（补充独立全局标题栏，不绑定具体 Run）；原 `#tab-data` 更名为「单局数据与 eval.db」，内部专注保留「单局源文件剖析（默认）」与「航迹、事件与 eval.db」2 个子标签。
  - [`tests/stage5-ui-e2e.test.ts`](tests/stage5-ui-e2e.test.ts) 补齐 7 个顶部一级 Tab 校验、`#tab-catalog` 独立渲染与无 Run 下拉框验证、3 张 ECharts Canvas 渲染验证、`"WeaponID"` 全局字段检索与算子反查断言，以及桌面 (`1440×900`) / 移动端 (`430×900`) 截图走查；`npm run typecheck`、`npm run build:ui` 与全量 `npm test` 均通过（16/16 pass）。

---

## Stage 9：算子库扩容（21 → 36）与全功能工作台升级（已完成 ✅）

- **底层数据适配器扩容**：
  - [`src/adapters/csv-adapter.ts`](src/adapters/csv-adapter.ts) 新增 `WeaponLost`、`WeaponImpact`、`FuelConsumed`、`AirOps` 及传感器/通信类型枚举 (`SensorClassUsed`, `CommClassUsed`) 解析；[`src/adapters/frame-adapter.ts`](src/adapters/frame-adapter.ts) 新增 BS JSONL `Fuel.FuelRec.{CQ,MQ}` 通道提取。
  - [`src/core/types.ts`](src/core/types.ts) 扩展 `SituationModel` 与 `MetricAtomMeta`（`isCustom`、`customDef`），新增 `CustomOperatorDefinition`、`OperatorSweepPoint`、`OperatorComparisonRow` 契约。
- **内置算子库扩容（21 → 36）与安全自定义衍生算子引擎**：
  - 5 大领域新增 15 个内置算子：时间域 (`time.bvr_flight_avg`、`time.kill_chain_total_latency`、`time.strike_wave_interval`)、效能域 (`eff.weapon_loss_ratio`、`eff.damage_severity_index`、`eff.salvo_efficiency`、`eff.air_ops_sortie_completion`)、态势域 (`sit.kinematic_speed_avg`、`sit.altitude_envelope_advantage`、`sit.centroid_separation_nm`、`sit.hull_containment_area`)、合规域 (`comp.friendly_fire_safety`、`comp.engagement_range_discipline`)、成本域 (`cost.fuel_remaining_ratio`、`cost.unit_munitions_intensity`)。
  - 新增 [`src/operators/formula-engine.ts`](src/operators/formula-engine.ts)（零 `eval`/`Function` 递归下降四则与函数公式解析器，支持 `min/max/abs/sqrt/avg/clamp/round` 与依赖环路/缺失值拦截）与 [`src/operators/custom-store.ts`](src/operators/custom-store.ts)（持久化于 `data/custom-operators.json`）。
  - [`src/operators/registry.ts`](src/operators/registry.ts)、[`src/indicators/store.ts`](src/indicators/store.ts)、[`src/systems/evaluator.ts`](src/systems/evaluator.ts) 与 [`src/server.ts`](src/server.ts) 全面打通自定义算子求值、二/三库动态联动、引用删除保护（`409` / `400`），并新增 `POST /api/operators/preview-formula`、`POST /api/operators/compare-runs` 与 `POST /api/operators/:id/sweep`。
- **一库全功能三子页工作台升级**：
  - 重构 [`src/ui/components/OperatorLibraryView.tsx`](src/ui/components/OperatorLibraryView.tsx)，新增 [`OperatorBenchmarkPanel.tsx`](src/ui/components/OperatorBenchmarkPanel.tsx) 与 [`OperatorStudioSubpanel.tsx`](src/ui/components/OperatorStudioSubpanel.tsx)：
    1. `目录与单算子沙箱` (`#op-subtab-catalog`)：5 域筛选/排序/搜索、F1 数据契约、**二库/三库下游血缘徽章**、扩展参数沙箱 (`minRangeNm`, `expectedSpacingNm`)、`details` JSON 展开、以及 **ECharts 参数敏感性扫描曲线**。
    2. `全库批量基准与对比` (`#op-subtab-benchmark`)：双 Run 全库对照矩阵、5 域 ECharts 图表，以及 **JSON / BOM-CSV 导出**。
    3. `自定义算子工坊` (`#op-subtab-studio`)：快捷模板、变量绑定、公式实时预览试算、保存/加载/删除并实时同步至全库 UI。
- **沙箱就地修改、数据源契约编辑与直连聚合引擎补强（2026-11-12）**：
  - 新增 [`src/operators/override-store.ts`](src/operators/override-store.ts)（持久化于 `data/operator-overrides.json`）与 [`src/operators/source-extractor.ts`](src/operators/source-extractor.ts)（数据源直连聚合引擎，支持 EventExporter CSV 表/列与 BS JSONL 嵌套/单键包装路径的 `count_rows` / `count_non_empty` / `count_distinct` / `sum` / `avg` / `min` / `max` / `first_num` / `last_num` 与 `${targetSide}` 过滤，严格 fail-closed）。
  - 联动 [`src/operators/registry.ts`](src/operators/registry.ts)、[`src/operators/custom-store.ts`](src/operators/custom-store.ts)、[`src/systems/evaluator.ts`](src/systems/evaluator.ts) 与 [`src/server.ts`](src/server.ts)，开放 `PUT /api/operators/:id` 与 `DELETE /api/operators/:id/override`，并支持实时反哺 `source-profile` 与规范目录关联反查。
  - 升级 [`OperatorInlineEditor.tsx`](src/ui/components/OperatorInlineEditor.tsx)、[`OperatorContractAndBindingFields.tsx`](src/ui/components/OperatorContractAndBindingFields.tsx) 与 [`OperatorStudioSubpanel.tsx`](src/ui/components/OperatorStudioSubpanel.tsx)：
    1. 内置算子可就地覆写名称/单位/方向/口径、`defaultParams` 以及 **`f1FieldContract` (`csvTables` / `csvColumns` / `bsFramePaths` / `discrepancyNotes`)**，并支持「恢复默认」与「克隆为自定义算子」。
    2. 自定义算子全面支持 **Formula DSL** 与 **数据源直连提取 (`source_binding`)** 双模式（带 `f1-output-catalog` 自动补全提示），直连提取出的自定义算子还可直接作为底层变量参与公式二次组合及二/三库评估。
- **测试覆盖**：新增 [`tests/stage9-operator-studio.test.ts`](tests/stage9-operator-studio.test.ts)，并在 [`tests/stage5-ui-e2e.test.ts`](tests/stage5-ui-e2e.test.ts) 补齐沙箱就地修改（含契约字段）、恢复/克隆与 CSV 直连提取端到端流，`npm run typecheck`、`npm run build:ui` 与全量 `npm test` 全部通过（19/19 pass）。

---

## Stage 10：AST 公式计算引擎与行级衍生计算内核（已完成 ✅）

- **完成时间**：2026-11-14 04:15
- **实现范围**：
  - [`src/engine/libformula/tokenizer.ts`](src/engine/libformula/tokenizer.ts)：基于词法状态机实现完整的四则运算 `+ - * / ^`、分号/逗号参数分隔符、关系运算符 `>= <= != == > <`、多类型字面量（数值、带引号字符串、布尔值、空值）与合法变量标识符提取。
  - [`src/engine/libformula/parser.ts`](src/engine/libformula/parser.ts)：纯 TypeScript 递归下降语法树（AST）构建器，严格管理运算符优先级、括号结合律与多参数函数调用节点树。
  - [`src/engine/libformula/functions/`](src/engine/libformula/functions/)：构建内置高可靠函数库：
    - **逻辑分支**：`IF`、`AND`、`OR`、`NOT`、`SWITCH`、`COALESCE`、`IFNULL`；
    - **数学运算**：`ROUND`、`TRUNC`、`ABS`、`SQRT`、`MOD`、`POWER`、`CLAMP`、`CEIL`、`FLOOR`、`MAX`、`MIN`、`AVG`；
    - **文本处理**：`CONCATENATE`、`LEFT`、`RIGHT`、`MID`、`LEN`、`LOWER`、`UPPER`、`TRIM`；
    - **日期时间**：`DATEDIFF`、`DATEADD`、`YEAR`、`MONTH`、`DAY`。
  - [`src/engine/libformula/evaluator.ts`](src/engine/libformula/evaluator.ts)：基于 AST 的安全求值器，内建除零防御（返回 `null`）、空值安全传播、Kahn 算法拓扑依赖排序与自循环/相互依赖环路检测。
  - [`src/engine/libformula/index.ts`](src/engine/libformula/index.ts)：提供 `evaluateFormulaDataset`（多列行内衍生计算流水线）、`validateFormula` 语法静态检查及 `extractVariableReferences` 变量依赖逆向提取。
- **实测验证**：
  - [`tests/stage10-libformula.test.ts`](tests/stage10-libformula.test.ts)：10 个子项测试 **10/10 100% 通过**，覆盖四则/幂运算优先级、20+ 逻辑/数学/文本/日期内置函数、除零与空值安全防御、拓扑依赖自动排序以及数据集行级批量衍生。

---

## Stage 11：流式多主键跨行分组聚合引擎（已完成 ✅）

- **完成时间**：2026-11-14 12:15
- **实现范围**：
  - [`src/engine/aggregation.ts`](src/engine/aggregation.ts)：
    - **全表标量归约**：当 `groupKeys` 为空时，自动将 N 行数据集聚合归约为单行标量度量；
    - **复合多主键分组**：支持任意复合主键列表（如 `[MissionID, MissionName]`），通过流式哈希键完成多维分组与子集切片；
    - **11 种统计度量方法**：全量实现 `AVERAGE`、`SUM`、`MAX`、`MIN`、`COUNT_ALL`、`COUNT_DISTINCT`、`COUNT_NON_EMPTY`、`STDEV`（样本标准差）、`STDEVP`（总体标准差）、`FIRST`、`LAST`；
    - **严苛边界安全防御**：空表/全空列安全降级、非数值列自动转换与配置合法性校验器（`validateAggregationConfig`）。
  - [`src/engine/api.ts`](src/engine/api.ts)：实现 `executeFormulaOrAggPreview` 纯内存 Dry-Run 试算推演 API，支持一库算子流水线中行内公式与跨行聚合的双模态即时试算与差异列 (`diffCols`) 标亮。
- **实测验证**：
  - [`tests/stage11-aggregation.test.ts`](tests/stage11-aggregation.test.ts)：6 个子项测试 **6/6 100% 通过**，覆盖单/复合键分组、11 类聚合算式精度、空表与畸形字段防御、聚合参数校验与即时 Dry-Run 试算。

---

## Stage 12：三库全链路闭环与可视化算法流水线画布编排（已完成 ✅）

- **完成时间**：2026-11-15 02:30
- **实现范围**：
  - [`src/ui/components/pipeline-canvas/PipelineCanvasStudio.tsx`](src/ui/components/pipeline-canvas/PipelineCanvasStudio.tsx)：重构可视化算法流水线画布，支持自适应全貌居中、节点贝塞尔曲线连线、多源表并行输入汇聚与多分支下游消费拓扑。
  - **6 大核心 DAG 节点类型**：
    1. `data_input`：44 类规范 CSV 底表与 BS JSONL 状态流输入，支持动态字段选择与 `${targetSide}` 阵营过滤；
    2. `inline_calc`：基于 Stage 10 AST 引擎的多列行内公式衍生计算；
    3. `group_agg`：基于 Stage 11 引擎的跨行多主键流式分组汇总；
    4. `spatial`：集成 `@turf/*` WGS84 测地几何的 4D 动态航路走廊空间安全裕度与停留时长判定；
    5. `python_script`：挂载 Python 3.10+ / 3.12 科学计算算法模型；
    6. `result_output`：算子终态指标输出，直通挂载至二库指标。
  - [`src/ui/components/pipeline-canvas/lineage-analyzer.ts`](src/ui/components/pipeline-canvas/lineage-analyzer.ts)：全链路 I/O 契约与血缘依赖分析器，支持自动推导输入端口消费状态、纯净输出隔离与直接下游消费追踪。
  - [`src/ui/components/pipeline-canvas/CanvasInspectorDrawer.tsx`](src/ui/components/pipeline-canvas/CanvasInspectorDrawer.tsx) 与 [`CanvasPreviewTable.tsx`](src/ui/components/pipeline-canvas/CanvasPreviewTable.tsx)：右侧属性与算法配置抽屉，配合底部数据切片表格，实现节点点击即看输出预览与新增/衍生列标亮。
  - **三库完整闭环**：打通 一库算子流水线 ➔ 二库指标库 `targetField` 聚合与映射曲线 ➔ 三库评估体系 AHP/MCDA 层次赋权决策出数。
- **实测验证**：
  - [`tests/stage12-three-library-e2e.test.ts`](tests/stage12-three-library-e2e.test.ts)：4 个子项测试 **4/4 100% 通过**，端到端验证一库流水线行内衍生与聚合贯通、二库指标绑定出分、三库体系树加权评估及全量 REST API 接口调用。

---

## Stage 13：算子契约自动推导、单一真相源双向同步与全量 38 算子结构化/实证审计闭环（已完成 ✅）

- **完成时间**：2026-11-16 20:30
- **核心痛点解决**：
  - 根治【画布编排】与【算子配置】“两套逻辑”割裂：彻底解决用户在画布编排节点后、配置弹窗未自动同步（旧表/0 字段）以及数据汇总节点预览跨域串台的痛点。
- **实现范围**：
  - **契约自动反推内核**：[`src/operators/pipeline-utils.ts`](src/operators/pipeline-utils.ts) 实现 `deriveContractFromNodes(nodes)`，从任意复杂 DAG 拓扑中自动解析涉及的 CSV 底表、字段列、空间参数（如 `minSafeMarginKm`）及输出度量。
  - **后端单一真相源自动写回**：升级 [`src/server.ts`](src/server.ts) 的 `POST /api/operator-pipelines`，画布保存时自动同步写回 `operatorOverrideStore`（内置算子）与 `customOperatorStore`（自定义算子），实现单一真相源持久化；`GET /api/operator-pipelines/:opId` 同步返回预置蓝图与最新推导契约。
  - **配置弹窗一键自动同步**：升级 [`OperatorInlineEditor.tsx`](src/ui/components/OperatorInlineEditor.tsx) 与 [`OperatorContractAndBindingFields.tsx`](src/ui/components/OperatorContractAndBindingFields.tsx)，新增 `[⚡ 从画布节点自动同步]` 快捷通道，检测到算子已有编排画布时高亮提示一键拉取。
  - **动态阵营多语言自适应**：在 [`src/operators/helpers.ts`](src/operators/helpers.ts) 引入 `matchSide`，兼容中英文阵营标记（`'红方' / 'Red'`、`'蓝方' / 'Blue'`），移除走廊合规算子硬编码 `'Blue'` 限制。
  - **38 个内置算子元数据与实证字段契约全量结构化审计**：覆盖时间域 9 个、效能域 12 个、态势域 8 个、合规域 5 个、成本域 4 个，100% 结构化对账 `f1FieldContract`；并在真实 `GJ11-PL15` CSV 与 BS 帧样本上 100% 运行出数且遵循 fail-closed 门控降级。
- **实测验证**：
  - [`tests/stage13-operator-pipeline-sync.test.ts`](tests/stage13-operator-pipeline-sync.test.ts)：4 个子阶段测试 **4/4 100% 通过**；
  - **全量回归测试套件**：覆盖 Stages 1~13 全链路，总计 **50/50 项测试全量通过（0 失败、0 取消）**；
  - **生产编译与后台常驻验证**：`npm run build:ui` 产物更新完成，后台服务（端口 `7280`）稳定监听与响应。

---

## Stage 14 ~ Stage 15：MCDA 运筹学扩展与二库全覆盖实测标定（已完成 ✅）

- **完成时间**：2026-11-18
- **实现范围**：
  - **Stage 14**：在 [`python/mcda_algorithms.py`](python/mcda_algorithms.py)、[`src/operators/mcda-adapter.ts`](src/operators/mcda-adapter.ts) 与 [`src/server.ts`](src/server.ts) 完成持久化守护进程（Daemon）、Entropy/CRITIC/Combined 权重算法、TOPSIS 绝对基准与 VIKOR 折中排序算法，以及受限白名单 Python 沙箱；[`tests/stage14-mcda-advanced.test.ts`](tests/stage14-mcda-advanced.test.ts) 4/4 通过。
  - **Stage 15**：二库内置指标由 21 项扩容至 38 项（100% 覆盖 38 个内置算子），补全 `step`/`boolean`/`target_range`/`linear` 全规则校验，新增 `POST /api/indicators/backtest` 与 `POST /api/indicators/import` 实测回测与极值自动推荐；[`tests/stage15-indicators.test.ts`](tests/stage15-indicators.test.ts) 2/2 通过。

---

## Stage 16 ~ Stage 18：三库高级定权与对比中心、跨天零降级兼容、实时流外部挂载（已完成 ✅）

- **完成时间**：2026-11-18 23:40
- **Stage 16（三库高级定权、局部 AHP 与 TOPSIS+VIKOR 对比中心）**：
  - 后端 [`src/server.ts`](src/server.ts) 与 [`src/adapters/sqlite-store.ts`](src/adapters/sqlite-store.ts) 新增 `POST /api/systems/objective-weights`（支持 Entropy/CRITIC/Combined 与局部 `dimensionIds` 赋权，少于 2 局方案严格 fail-closed）与 `DELETE /api/evaluations/:evalId`。
  - 前端 [`src/ui/App.tsx`](src/ui/App.tsx) 维护跨工作台跳转焦点，实现三库树一键直达一库算子/二库指标详情。
  - [`src/ui/components/SystemDesignerView.tsx`](src/ui/components/SystemDesignerView.tsx) 升级支持任意多子节点维度的局部 AHP 定权、客观/组合赋权弹窗、入页自动同步最近评估得分、体系克隆与 JSON 导入。
  - [`src/ui/components/CockpitView.tsx`](src/ui/components/CockpitView.tsx) 升级为多方案 MCDA 对比工作台（TOPSIS $C_i$ + VIKOR $S_i/R_i/Q_i$ 与 C1/C2 准则同屏展示、多方案雷达叠加、Markdown 对比简报导出与历史评估记录删除）。
  - [`tests/stage16-systems-mcda.test.ts`](tests/stage16-systems-mcda.test.ts) 验证通过。
- **Stage 17（跨天长推演 `metrics.py` 零降级兼容）**：
  - [`src/operators/effectiveness/metrics-py-adapter.ts`](src/operators/effectiveness/metrics-py-adapter.ts) 在暂存投影层无损识别 C# 跨天 `TimeSpan`（如 `1.00:03:04.1000000`）并换算为纯数值场景秒，零修改 `LabConsole/` 即可消除跨天解析崩溃。
  - [`tests/stage17-long-scenario.test.ts`](tests/stage17-long-scenario.test.ts) 验证通过。
- **Stage 18（实时伴随监控外部流挂载与审计导出）**：
  - [`src/server.ts`](src/server.ts) 扩展 `POST /api/realtime/sessions` 支持已注册 `sourceId`（`jsonl_file`）与内联 `jsonlLines`，并拦截未注册 `jsonlFile` 路径越界；[`src/ui/components/RealtimeMonitorView.tsx`](src/ui/components/RealtimeMonitorView.tsx) 新增数据源选择、本地 JSONL 上传回放与 HITL 审计报告导出（`.md` / `.json`）。
  - [`tests/stage18-realtime-source.test.ts`](tests/stage18-realtime-source.test.ts) 验证通过。
- **全量回归与构建交付**：
  - `npm --prefix eval-service run build:ui` 构建成功；
  - `npm --prefix eval-service test` 全量 **60/60 项测试 100% 通过（0 fail）**。

---

## Stage 19：三库统一入库 SQLite (`eval.db`) 与自闭环架构升级（已完成 ✅）

- **完成时间**：2026-11-19 10:55
- **实现范围**：
  - **SQLite 存储扩展 ([`src/adapters/sqlite-store.ts`](src/adapters/sqlite-store.ts))**：
    - 新增 5 张专用关系表：`custom_operators`（自定义算子定义）、`operator_overrides`（内置算子默认参数与契约覆写）、`operator_pipelines`（算子专属 DAG 画布流水线）、`indicator_definitions`（二库指标定义及 `is_builtin` 隔离）、`indicator_systems`（三库评估体系树及 `is_builtin` 隔离）。
    - 数据库启动自动执行 `seedThreeLibraries()`：首次或库表为空时自动将 `data/operator-overrides.json`、`data/custom-operators.json`、`data/operator-pipelines.json`、`catalog.json`、`presets/*.json` 完整种子化迁移至 SQLite，保持开箱即用。
    - 扩展 `getStats()` 全量输出 `customOperators`、`operatorOverrides`、`operatorPipelines`、`indicators`、`systems` 统计项，直连 `/api/health` 监控。
  - **三库 Store 适配器无缝融合**：
    - [`src/operators/custom-store.ts`](src/operators/custom-store.ts)、[`src/operators/override-store.ts`](src/operators/override-store.ts)、[`src/indicators/store.ts`](src/indicators/store.ts)、[`src/systems/store.ts`](src/systems/store.ts) 均支持注入 `sqliteStore`，实现优先读写 SQLite，同时保持与单测沙箱隔离文件模式的 100% 向后兼容。
    - [`src/server.ts`](src/server.ts) 在 `createEvalApp()` 中自动注入 `sqliteStore` 至所有底层 Store，并对 `/api/operator-pipelines` 读写全面收敛至 SQLite 表结构。
  - **实测验证**：
    - 新增专用端到端测试 [`tests/stage19-sqlite-three-library.test.ts`](tests/stage19-sqlite-three-library.test.ts)：覆盖建表与种子迁移、一库算子/流水线 SQLite CRUD、二库指标与三库体系内置与自定义隔离 CRUD、以及 HTTP REST API 全链路入库自闭环。
    - `npm --prefix eval-service run build:ui`：生产打包通过（`dist-ui/` 正常生成，零 TypeScript 阻断）。
    - `npm --prefix eval-service test`：全量 **69/69 项测试 100% 通过（0 fail，0 skipped）**。

---

## Stage 20 ~ Stage 26：Operators v2/v3 体系、多层级聚合画布与数据库隔离（已完成 ✅）

- **完成时间**：2026-11-22（对应提交 `a4ec89ed`）
- **实现范围**：
  - **Operators v2/v3 体系与组件库扩展**：引入 [`src/operators/blueprints.ts`](src/operators/blueprints.ts)、[`src/operators/component-store.ts`](src/operators/component-store.ts)、[`src/operators/table-sample-catalog.ts`](src/operators/table-sample-catalog.ts) 及 v2/v3 分域算子包（后续在 V4 原生架构重构中已统一收敛至 V4 体系）。
  - **多层级聚合画布与数据关系图谱**：新增 [`src/systems/aggregation-strategies.ts`](src/systems/aggregation-strategies.ts)、[`src/systems/formula-codegen.ts`](src/systems/formula-codegen.ts)、[`src/ui/components/DataRelationGraphView.tsx`](src/ui/components/DataRelationGraphView.tsx)、[`src/ui/components/GlobalSettingsModal.tsx`](src/ui/components/GlobalSettingsModal.tsx) 及多层级体系聚合画布组件。
  - **数据库隔离与实证测试**：新增 `tests/stage20-operators-v2.test.ts` 至 `tests/stage26-scenario-bound-dryrun.test.ts`，覆盖算子蓝图、数据库隔离、多层级组合聚合、画布试算回测与组件注册表校验。

---

## V4 原生 DAG 引擎与三库工作台（已完成 ✅）

- **完成时间**：2026-11-23（对应提交 `73fc69d0`、`261286ec`、`6c572dee`）
- **实现范围**：
  - **V4 Python 沙箱与 DAG 执行引擎**：
    - [`src/engine/python-worker.ts`](src/engine/python-worker.ts) + [`src/engine/python_worker.py`](src/engine/python_worker.py)：基于 AST 安全沙箱的持久化 Python 算子工作池，支持 `T()`、`C()`、`in_polygon()` 与超时自愈。
    - [`src/engine/dag-executor.ts`](src/engine/dag-executor.ts)：支持拓扑排序、环路/悬空边检测、SHA-256 节点缓存、参数端口优先级解析与 Fail-Closed 缺失传播。
    - [`src/operators/v4/`](src/operators/v4/index.ts)：落地 42 个 V4 算子（覆盖第 1~8 章杀伤链、武器效能、生存率、ROE 合规与误伤门控）。
  - **V4 指标 DAG 与效果 DAG 评估**：
    - [`src/indicators/metric-graph-store.ts`](src/indicators/metric-graph-store.ts)、[`src/effects/store.ts`](src/effects/store.ts)、[`src/systems/system-dag-store.ts`](src/systems/system-dag-store.ts) 与 [`src/systems/dag-evaluator.ts`](src/systems/dag-evaluator.ts)，支持无限深度 DAG、Hard/Soft GATE 门控及 `compare-sides` 全阵营同屏动态发现与对比。
    - [`src/engine/v4-routes.ts`](src/engine/v4-routes.ts)：提供 `/api/v4/*` 全套 API 路由。
  - **V4 三库 DAG 工作台 UI**：新增 [`src/ui/components/dag-canvas/`](src/ui/components/dag-canvas/index.ts) 通用 DAG 画布、[`src/ui/components/v4/MetricDagStudioPanel.tsx`](src/ui/components/v4/MetricDagStudioPanel.tsx)（含指标清单与全阵营对比表格视图）、[`src/ui/components/v4/SystemDagStudioPanel.tsx`](src/ui/components/v4/SystemDagStudioPanel.tsx) 及 [`src/ui/components/v4/V4TablePivotPreview.tsx`](src/ui/components/v4/V4TablePivotPreview.tsx)。
  - **配套文档与评测**：新增 [`docs/V4-DAG-Evaluation-Architecture-Design.md`](docs/V4-DAG-Evaluation-Architecture-Design.md) 与 [`reports/55th-taihai-evaluation-report.md`](reports/55th-taihai-evaluation-report.md)。

---

## DAG 画布自动排版引擎与统一资产选择器（已完成 ✅）

- **完成时间**：2026-11-24（对应提交 `2ff7a027`）
- **实现范围**：
  - **自动排版引擎**：新增 [`src/ui/components/dag-canvas/dag-layout.ts`](src/ui/components/dag-canvas/dag-layout.ts) 与 [`src/ui/components/pipeline-canvas/pipeline-layout.ts`](src/ui/components/pipeline-canvas/pipeline-layout.ts)，解决多节点重叠与 1:1 代理边水平对齐问题，并补充 [`tests/dag-layout.test.ts`](tests/dag-layout.test.ts) 与 [`tests/pipeline-layout.test.ts`](tests/pipeline-layout.test.ts)。
  - **统一资产选择器与工作台收敛**：新增 [`src/ui/components/v4/UnifiedAssetSelector.tsx`](src/ui/components/v4/UnifiedAssetSelector.tsx)，并将指标/体系工作台全面收敛至 V4 DAG Studio 面板。
  - **工程规范同步**：新增 [`docs/dag-canvas-auto-layout-handoff.md`](docs/dag-canvas-auto-layout-handoff.md)，同步更新 `AGENTS.md` 与 `.cursorrules`。

---

## 评估总览 V4 真数接通与多推演快照持久化（已完成 ✅）

- **完成时间**：2026-11-26（对应提交 `a10c1683`）
- **实现范围**：
  - **总览工作台 V4 实证接通**：重构 [`src/ui/components/CockpitView.tsx`](src/ui/components/CockpitView.tsx) 并拆分 [`src/ui/components/cockpit/CockpitChartsSection.tsx`](src/ui/components/cockpit/CockpitChartsSection.tsx)、[`src/ui/components/cockpit/CockpitMcdaDrawer.tsx`](src/ui/components/cockpit/CockpitMcdaDrawer.tsx)、[`src/ui/components/cockpit/CockpitMetricTablesTab.tsx`](src/ui/components/cockpit/CockpitMetricTablesTab.tsx) 与 [`src/ui/components/cockpit/cockpit-v4-helpers.ts`](src/ui/components/cockpit/cockpit-v4-helpers.ts)，实现评估总览与 V4 真数指标/效果评估接通及图表下钻。
  - **历史多推演快照持久化**：扩展 [`src/adapters/sqlite-store.ts`](src/adapters/sqlite-store.ts)、[`src/engine/v4-routes.ts`](src/engine/v4-routes.ts) 与 [`src/ui/api.ts`](src/ui/api.ts)，支持评估快照入库存储与回溯对比；新增 [`tests/v4-cockpit-eval-history.test.ts`](tests/v4-cockpit-eval-history.test.ts)。

---

## V4 原生架构全面收敛、冷启动体验与数据源可移植性（已完成 ✅）

- **完成时间**：2026-11-27（对应提交 `0d57ece1`、`347680fa`、`fd84c381`、`e1d01496`）
- **实现范围**：
  - **V4 原生架构重构与旧轨清理 (`0d57ece1`)**：废弃历史 V1/V2/V3 算子与旧版双轨冗余代码（`src/operators/v2/`、`v3/`、`registry.ts`、`indicators/store.ts`、`nl/intent-mapper.ts` 等），将 SQLite 存储升级至 `schema_version 4.0.0`（支持旧库自动备份迁移与 `is_blank` 空白库隔离），V4 算子/指标/效果三库全面入库持久化。
  - **冷启动骨架屏与引导优化 (`347680fa`)**：优化 [`OperatorLibraryView.tsx`](src/ui/components/OperatorLibraryView.tsx)、[`MetricDagStudioPanel.tsx`](src/ui/components/v4/MetricDagStudioPanel.tsx) 与 [`SystemDagStudioPanel.tsx`](src/ui/components/v4/SystemDagStudioPanel.tsx) 冷启动加载骨架屏与引导横幅。
  - **智能体规范建设 (`fd84c381`)**：在工作区根目录建立 [`../ANTIGRAVITY.md`](../ANTIGRAVITY.md) 工程规范，并恢复各规范文件中的“每次改完代码同步更新文档”铁律。
  - **推演数据源导入与可移植性管理 (`e1d01496`)**：
    - 新增 [`src/adapters/import-job-manager.ts`](src/adapters/import-job-manager.ts) 实现异步分块导入、重启中断标记与断点续传；
    - 升级 [`src/adapters/data-source-store.ts`](src/adapters/data-source-store.ts)、[`src/adapters/sqlite-store.ts`](src/adapters/sqlite-store.ts) 与 [`src/ui/components/GlobalSettingsModal.tsx`](src/ui/components/GlobalSettingsModal.tsx)，支持相对路径解析、跨机路径自愈/重定位与数据源管理 UI 增强；
    - 新增 [`tests/data-source-portability.test.ts`](tests/data-source-portability.test.ts) 验证可移植性与 SQLite `import_jobs` 断点导入链路。
- **实测验证（2026-11-27 基线）**：
  - `npm --prefix eval-service test`：全量 **128/128 项测试（13 个套件）100% 通过（0 fail，0 skipped）**。


---

## V4 模块一：算子执行收口、蒙特卡洛多 Run 切片、Tier-1 算子补齐与三库资产对齐（已完成 ✅）

- **完成时间**：2026-11-28
- **实现范围**：
  - **统一执行门面与常驻进程池收口（§1.1）**：
    - 新增 [`src/operators/v4/execution-service.ts`](src/operators/v4/execution-service.ts)（`V4OperatorExecutionService`），并在 [`src/operators/v4/index.ts`](src/operators/v4/index.ts) 导出；执行期动态读取 `V4OperatorStore`（自定义与覆写算子立即生效），全局复用单一常驻 `PythonWorkerPool` 与 `DagNodeCache`，彻底消除 `POST /api/v4/operators/run` 逐请求冷启动。
    - [`src/server.ts`](src/server.ts)、[`src/engine/v4-routes.ts`](src/engine/v4-routes.ts) 与 [`src/realtime/monitor.ts`](src/realtime/monitor.ts) 全链路收口至 `V4OperatorExecutionService`；算子 CRUD / 覆写重置 / 画布保存 / 数据库切换时自动触发缓存失效，`app.close()` 时干净释放常驻池。
  - **蒙特卡洛单文件多 Run 透明切片与跨天时间解析（§1.2）**：
    - [`src/engine/python_worker.py`](src/engine/python_worker.py)、[`src/engine/python-worker.ts`](src/engine/python-worker.ts)、[`src/operators/v4/v4-operator-runner.ts`](src/operators/v4/v4-operator-runner.ts) 与 [`src/engine/v4-routes.ts`](src/engine/v4-routes.ts)：`_load_csv_with_cache()` 升级为“整表读盘缓存 + `targetTimelineId`/`mcRun` 内存无污染切片”双层架构，并将切片维度纳入 `computeDataSourceSignature()` 保证 `DagNodeCache` 严格隔离；全链路透传可选 `targetTimelineId` / `mcRun`。
    - 在 `python_worker.py` 与 [`python/mcda_algorithms.py`](python/mcda_algorithms.py) 沙箱统一注入 `parse_f1_time()`（兼容绝对时间、C# 跨天 `TimeSpan` 如 `1.02:00:00`、纯秒数与 .NET Ticks）及 `T`/`C`/`params`/`in_polygon` 沙箱辅助函数（保持 AST 安全门控不降级），将 [`src/operators/v4/scripts-part1.ts`](src/operators/v4/scripts-part1.ts) 与 [`src/operators/v4/scripts-part2.ts`](src/operators/v4/scripts-part2.ts) 全部 `pd.to_datetime()` 替换为 `parse_f1_time()`。
  - **Ch.8 走廊合规修复与 Tier-1 5 项实证算子补齐（§1.3 & §1.4）**：
    - [`src/operators/v4/scripts-part3.ts`](src/operators/v4/scripts-part3.ts)：为 `roe.corridor_spatial_compliance` 补齐基于 `parse_f1_time()` 的 `MissionUnitRelationChanged` Assign/Unassign 在勤时间窗切片，并使 `minSafeMarginKm` 三态判定（`合规` / `边沿预警` / `越界告警`）真实生效。
    - 新增 [`src/operators/v4/scripts-part4.ts`](src/operators/v4/scripts-part4.ts)（接入 `ALL_V4_OPERATOR_SCRIPTS` 后共 **47 项**内置算子、35 项 `layer: 'fact'`）：补齐 `roe.wra_engagement_compliance`、`roe.emcon_emission_discipline`、`roe.pid_before_fire_rate`、`cost.fuel_reserve_min_ratio`、`cost.monetary_exchange_ratio`，全量遵循 Fail-Closed、武器实体过滤（`UnitType == "武器"`）与规范底表名，并在 [`src/reports/feedback-generator.ts`](src/reports/feedback-generator.ts) 补齐全部 5 项战术反哺词条（47/47 覆盖）。
  - **画布真相源双向同步、蓝图精简与 V4 三库资产对齐（§1.4）**：
    - 增强 [`src/operators/pipeline-utils.ts`](src/operators/pipeline-utils.ts)（`deriveContractFromNodes()` 额外提取 `tableColumns`、`outputColumns`、单核 `pythonCode`）并接入 [`src/server.ts`](src/server.ts) `POST /api/operator-pipelines`（同步前执行 `UNSAFE_PYTHON_PATTERNS` 校验并清理缓存）；修复 `GET /api/runs/:runId/source-profile` 错将 `outputColumns` 当作 `f1FieldContract.csvColumns` 的问题（改为展平 `op.tableColumns`）。
    - [`src/indicators/metric-graph-store.ts`](src/indicators/metric-graph-store.ts)、[`src/effects/presets.json`](src/effects/presets.json)、[`src/systems/system-dag-store.ts`](src/systems/system-dag-store.ts)：在 `mg_v4_metrics_guide_full` 补全 Ch.8 ROE 与 5 项 Tier-1 L0 节点（38 节点零断链），新增 6 项效果预设（共 25 项）及专项预设 `mg_v4_corridor_compliance` + `sys_v4_corridor_compliance`（入边权重严格 $\sum = 1.0000$）；[`data/operator-pipelines.json`](data/operator-pipelines.json) 补齐 47/47 1:1 流水线；[`src/operators/blueprints.ts`](src/operators/blueprints.ts) 清理遗留 V2 死蓝图与 `WeaponFire.csv` 拼写错误并保留走廊样本隔离。
  - **新增自动化测试**：[`tests/v4-mc-slicing-and-exec.test.ts`](tests/v4-mc-slicing-and-exec.test.ts)、[`tests/v4-operators-part4.test.ts`](tests/v4-operators-part4.test.ts)、[`tests/v4-asset-consistency.test.ts`](tests/v4-asset-consistency.test.ts)。
- **实测验证（2026-11-28）**：
  - `npm --prefix eval-service test`：全量 **144/144 项测试（16 个套件）100% 通过（0 fail，0 skipped）**（含 `stage14.5` 全部 46 个 Python 算子沙箱实测与 `stage5` Playwright UI E2E）。
  - `npm --prefix eval-service run build:ui`：生产构建通过（`2835 modules transformed`，0 阻断）。
  - `npm --prefix eval-service run typecheck`：全部后端、算子、资产与测试文件 **0 errors**。

---

### Stage 28：UI 文案优化（“血缘”统一更名为“链路” / “上下游链路”）
- **完成时间**：2026-11-29
- **核心改动**：
  - [`src/ui/components/dag-canvas/DagCanvasBoard.tsx`](src/ui/components/dag-canvas/DagCanvasBoard.tsx)：画布工具栏聚焦开关按钮文案由 `血缘` 改为 `链路`，对应提示文案更新为“开启/关闭上下游链路聚焦（选中节点时高亮其完整上下游并降暗无关节点）”。
  - [`src/ui/components/v4/MetricDagStudioPanel.tsx`](src/ui/components/v4/MetricDagStudioPanel.tsx)：V4 指标 DAG 视图范围切换 Tab 文案由 `血缘链路 (N)` 改为 `上下游链路 (N)`。
- **实测验证（2026-11-29）**：
  - `npm --prefix eval-service run build:ui`：生产构建通过（`2835 modules transformed`，0 阻断）。
  - `npm --prefix eval-service test`：全量 **144/144 项测试（16 个套件）100% 通过（0 fail，0 skipped）**。


---

## V4 模块二：SQLite 存储统一化（v4.1.0）、旧库迁移收口与蒙特卡洛多 Run 轻量化入库（已完成 ✅）

- **完成时间**：2026-11-29
- **实现范围**：
  - **跨零点 / 多前缀 Rollover CSV 全量合并加载（实证数据适配增强）**：
    - 实测 `G:\Eventexport\航母侦歼\EventExport_CSV` 发现跨零点推演会产生多前缀同名事件文件（如 `2026-11-28_0.31.14_UnitPositions.csv` 512MB + `2026-11-29_0.52.38_UnitPositions.csv` 78MB）。
    - [`src/engine/python_worker.py`](src/engine/python_worker.py)（`_resolve_csv_entries()`、`_load_single_csv_cached()`、`_load_csv_with_cache()`）与 [`src/operators/v4/v4-operator-runner.ts`](src/operators/v4/v4-operator-runner.ts)（`resolveCsvFilesFromScan()`）升级为按时间排序加载并拼接全部匹配的 Rollover CSV 文件，缓存键精确绑定 `(abs_filepath, mtime_ns, norm_wanted)`，同时支持 `targetTimelineId` / `mcRun` 切片。
  - **Schema v4.1.0 统一、旧库自动备份迁移与冗余 V2 清理（§2.1 & §2.2）**：
    - 新增 [`src/adapters/legacy-migrator.ts`](src/adapters/legacy-migrator.ts)（`CURRENT_SCHEMA_VERSION = '4.1.0'`、`CURRENT_BUILTIN_SEED_REVISION = '2026.11.v4.1'`）：对 `< 4.0.0` 旧库自动创建 `.bak` 备份并将 `operator_overrides` 迁移至 `v4_operators`；对 `4.0.0` 升级库修复内置体系污染（恢复 `sys_v4_metrics_guide_full` 等 `is_builtin = 1` 并清理 `eff_test_metric` / `mg_test_cockpit` 测试残留）；提供 `vacuumLegacyV2Tables()` 与 CLI 脚本 `npm --prefix eval-service run db:vacuum-legacy`。
    - [`src/adapters/sqlite-store.ts`](src/adapters/sqlite-store.ts)：`initSchema()` 不再创建 6 张已废弃 V2 表并移除 22 个死 V2 CRUD 方法；新增 `v4_mc_batch_results` 表及 `simulation_runs` / `v4_eval_results` 的蒙特卡洛列（`monte_carlo_id` / `mc_run` / `batch_id`）与索引；`seedThreeLibraries()` 升级为按 `builtin_seed_revision` 事务化增量 upsert（`INSERT OR IGNORE` / `ON CONFLICT DO UPDATE WHERE is_builtin = 1`），`getStats()` 统一返回 V4 计数。
  - **V4 资产仓储 SQLite-Direct 统一与双库/空白库隔离修复（§2.3 & §2.4）**：
    - [`src/effects/store.ts`](src/effects/store.ts)、[`src/systems/system-dag-store.ts`](src/systems/system-dag-store.ts)、[`src/operators/component-store.ts`](src/operators/component-store.ts) 在绑定 SQLite 后全面切换为 SQLite-Direct 直读写，消除双份内存副本不一致；`loadFromSqlite()` 不再反向导入磁盘冲突 JSON。
    - [`src/server.ts`](src/server.ts)：修复 `/api/db/create` 与 `/api/db/clone`（`type === 'all'`）写入 `db_type = 'hybrid'`；修复 `GET /api/operator-pipelines/:opId` 在 `is_blank = '1'` 空白库下向磁盘 `operator-pipelines.json` 自动回写的问题。
  - **蒙特卡洛多 Run 发现、轻量化元数据入库与真机双想定调试（§2.5）**：
    - [`src/adapters/csv-adapter.ts`](src/adapters/csv-adapter.ts) 新增 `discoverCsvDirectoryRuns()` 与 `buildLightweightCsvRunModel()`；[`src/adapters/data-source-store.ts`](src/adapters/data-source-store.ts) 扩展 `probeSimulationPath()` 返回 `isMonteCarlo` / `monteCarloId` / `detectedRunCount` / `detectedRuns`；[`src/adapters/import-job-manager.ts`](src/adapters/import-job-manager.ts) 与 [`src/server.ts`](src/server.ts)（`POST /api/data-sources/:id/import` & `POST /api/runs/import`）支持多 Run 轻量化入库（不灌注百万行明文事件，按需由 Python 沙箱直读切片）。
  - **新增自动化测试**：[`tests/v4-module2-storage-and-mc.test.ts`](tests/v4-module2-storage-and-mc.test.ts)（6 项端到端用例），同步更新 [`tests/stage19-sqlite-three-library.test.ts`](tests/stage19-sqlite-three-library.test.ts) 预期 `schema_version = '4.1.0'`。
- **真机实测调试（`G:\Eventexport` 航母侦歼基础案 + 变量案，各 10 局 MC）**：
  - 20 局蒙特卡洛数据（含 512MB+78MB Rollover `UnitPositions.csv`）轻量化入库耗时 **836ms**、SQLite 体积 **3.4 MB**。
  - 7 项代表性 V4 算子（`cost.side_attrition_metrics`、`weapon.munition_engagement_status`、`isr.detection_rate`、`cost.fuel_reserve_min_ratio`、`roe.wra_engagement_compliance`、`roe.emcon_emission_discipline`、`cost.monetary_exchange_ratio`）在基础案 MC#1/MC#2 与变量案 MC#1 上均稳定返回 `status=valid`，正确完成 `TimelineID` 隔离与 Rollover CSV 拼接。
- **实测验证（2026-11-29）**：
  - `npm --prefix eval-service test`：全量 **150/150 项测试（17 个套件）100% 通过（0 fail，0 skipped）**。
  - `npm --prefix eval-service run build:ui`：生产构建通过（`2835 modules transformed`，0 阻断）。
  - `npm --prefix eval-service run typecheck`：全部新增与修改文件 **0 errors**。


### 补充修复：真机实测暴露的 2 项 Tier-1 算子逻辑缺陷修复（已完成 ✅）

- **完成时间**：2026-11-29
- **核心改动**：
  - [`src/operators/v4/scripts-part4.ts`](src/operators/v4/scripts-part4.ts)：
    - `cost.monetary_exchange_ratio`：针对 `G:\Eventexport` 真机 `Losses.csv` 无 `MC_Run` 且 `TimelineID` 与单局主时间线不一致的问题，改为优先读取带规范 `TimelineID`/`MC_Run` 的 `UnitDestroyed.csv`（保留 `UnitCreated` 与 `Reason` 武器过滤），仅在 `UnitDestroyed` 为空时回退 `Losses.csv`。
    - `cost.fuel_reserve_min_ratio`：移除“无 `FuelRemaining` 且无 `InitialFuel` 时用 `min(FuelQuantity)/max(FuelQuantity)` 估算”的伪造回退，严格返回 `status: "unavailable"`（Fail-Closed）；同步新增 `unitInitialFuelTableJson` 参数端口支持外部注入各机型初始油量映射。
  - [`tests/v4-operators-part4.test.ts`](tests/v4-operators-part4.test.ts)：补齐增量油耗 Fail-Closed、`unitInitialFuelTableJson` 映射及 `UnitDestroyed` 主路径（空 `Losses`）单元测试。
- **真机与全量验证**：
  - `G:\Eventexport` 复测：`cost.monetary_exchange_ratio` 在基础案 MC#1/MC#2 与变量案 MC#1 上均算出真实平台战损价值与交换比（红方 9.1932 / 9.5427 / 7.4355）；`cost.fuel_reserve_min_ratio` 无初始油量时严格返回 `unavailable`，注入 `unitInitialFuelTableJson` 后正常返回 `valid`。
  - `npm --prefix eval-service test`：全量自动化测试 **100% 通过（0 fail）**；`npm --prefix eval-service run typecheck`：本次改动文件 **0 errors**。


---

## V4 模块三：多变量案对比研究工作台（Study Workbench）与蒙特卡洛统计检验（已完成 ✅）

- **完成时间**：2026-11-29
- **实现范围**：
  - **父目录多方案发现与 SQLite 持久化**：
    - [`src/adapters/csv-adapter.ts`](src/adapters/csv-adapter.ts)：新增 `scanParentDirectoryForCases()`，支持一次性扫描父目录（如 `G:\Eventexport`）下全部基础案与变量案子目录，自动识别 `MC × N` 局数、CSV 数量及跨零点 Rollover 文件状态。
    - [`src/adapters/sqlite-store.ts`](src/adapters/sqlite-store.ts)：新增 `v4_studies` 表及 `saveV4Study` / `listV4Studies` / `getV4Study` / `deleteV4Study` / `countV4Studies` 完整 CRUD（纳入 `getStats().counts.v4Studies`）。
  - **蒙特卡洛统计显著性与对比引擎**：
    - 新增 [`src/engine/mc-statistics.ts`](src/engine/mc-statistics.ts)：纯 TypeScript 实现描述统计（均值、标准差、标准误、中位数、Q1/Q3、Student-t 95% 置信区间）、不等方差双尾 **Welch's t-test**（正则化不完全 Beta 函数精确计算 $p$ 值与 `***`/`**`/`*`/`n.s.` 显著性分级）、**Mann-Whitney U** 非参数检验（含 tie 修正）、**Cohen's d** 效应量、**帕累托最优前沿**（`computeParetoFrontier`）与 `buildStudyComparison()` 分层差分对比矩阵及 Markdown 报告生成。
  - **批量执行编排与 REST API**：
    - 新增 [`src/engine/mc-study-service.ts`](src/engine/mc-study-service.ts)（`startStudyBatchJob`、`getStudyBatchJob`）：异步非阻塞执行「方案 × MC 局号」矩阵，自动轻量化入库、复用 `V4OperatorExecutionService` 与 `DagNodeCache`，单局失败隔离不阻断整批，同步落库 `v4_eval_results` 与 `v4_mc_batch_results`。
    - [`src/engine/v4-routes.ts`](src/engine/v4-routes.ts)：抽离复用 `executeSystemCompareSidesInternal()`（并将 `buildV4MetricSnapshots` 提升至模块作用域），新增 `/api/v4/studies/scan-dir`、`/api/v4/studies`、`/api/v4/studies/:id`、`/api/v4/studies/:id/run`、`/api/v4/studies/:id/job`、`/api/v4/studies/:id/report`。
  - **多方案对比 4 联工作台前端**：
    - [`src/ui/api.ts`](src/ui/api.ts)、[`src/ui/components/v4/StudyCompareWorkbench.tsx`](src/ui/components/v4/StudyCompareWorkbench.tsx)、[`src/ui/components/v4/index.ts`](src/ui/components/v4/index.ts)、[`src/ui/App.tsx`](src/ui/App.tsx)：新增一级导航 Tab **「多方案对比」**，提供父目录扫描、基线指定、变量标签、矩阵进度板、方案胜负显著性总览卡、ECharts 多方案能力雷达图 + MC 分布箱线散点图（点击散点下钻单局并支持一键跳转评估总览）、分层差分热力矩阵（支持 $p < 0.05$ 过滤）、帕累托权衡散点图与 `.md` 报告导出。
  - **新增与更新测试**：[`tests/v4-module3-study-compare.test.ts`](tests/v4-module3-study-compare.test.ts)（3 项），同步更新 [`tests/stage5-ui-e2e.test.ts`](tests/stage5-ui-e2e.test.ts) 顶部导航一级入口数量断言（7 -> 8）。
- **真机实测验证（`G:\Eventexport` 航母侦歼基础案 vs 变量案，每案前 3 局 MC）**：
  - 自动扫描发现 `航母侦歼`（10 局，37 个 CSV，含跨零点续写）与 `航母侦歼-变量案`（10 局，34 个 CSV）。
  - 实机批量执行 6 局 `sys_v4_metrics_guide_full` 全部 `PASS`（0 失败）：红方综合效能均值 `航母侦歼` `50.63 ± 5.32` vs `航母侦歼-变量案` `50.84 ± 7.69`（$\Delta = +0.21$，$p = 0.9715$ `n.s.`）；同时在差分矩阵中清晰定位变量案在侦察预警协同（`+8.07`）、主战武器命中（`+9.38`）与态势完整度（`+10.63`）上的增益及对地/海突击达成（`-33.33`）的回落。
- **全量自动化验收（2026-11-29）**：
  - `npm --prefix eval-service test`：全量 **153/153 项测试（18 个套件）100% 通过（0 fail，0 skipped）**。
  - `npm --prefix eval-service run build:ui`：生产构建通过（`2836 modules transformed`，0 阻断）。
  - `npm --prefix eval-service run typecheck`：全部新增与修改文件 **0 errors**。

---

## 修复：多局蒙特卡洛（MC）CSV 目录激活报错与混合旧格式 CSV 行列错位防御（已完成 ✅）

- **完成时间**：2026-11-29 21:54
- **实现范围**：
  - [`src/adapters/csv-adapter.ts`](src/adapters/csv-adapter.ts)：提取 `mapCsvColsToRow()` 与 `hasScenarioMcPrefixHeaders()`，在 `readCsvTable()` 的小文件快路径、流式主循环与尾块处理三处统一防御 `Scenario,MC_Run,TimelineID,...` 表头下混入缺失前两列的旧格式记录，避免 `UnitID` 错位污染 `TimelineID` 集合。
  - [`src/server.ts`](src/server.ts)：补齐 `POST/PUT /api/data-sources/active` 对 `csv_dir` 的多局 MC 自动识别（先调用 `discoverCsvDirectoryRuns()`，多局时逐局通过 `buildLightweightCsvRunModel` 与 `saveSituationRunMetadata` 轻量入库并默认激活 MC #1；单局时显式传入 `targetTimelineId`），并在 `GET /api/data-sources` 中兼容将 `activeRunId` 解析至 `${baseRunId}__mc_1`。
  - [`src/adapters/data-source-store.ts`](src/adapters/data-source-store.ts)：在 `listAll()` 中兼容匹配 `${canonicalRunId}__mc_*` 前缀，修复多局 MC 数据源入库后的 `importedRunId` / 已入库状态识别。
  - [`src/ui/api.ts`](src/ui/api.ts)、[`src/ui/components/GlobalSettingsModal.tsx`](src/ui/components/GlobalSettingsModal.tsx)：扩展 `setActiveDataSource` 返回类型，激活多局 MC 数据源时明确提示已识别局数、当前默认激活 MC #1 及后台「SQLite 全量入库」入口。
  - [`tests/mc-active-and-csv-shift.test.ts`](tests/mc-active-and-csv-shift.test.ts)：新增端到端自动化测试，覆盖旧格式混入行对齐与多局 MC `csv_dir` 激活流程。
- **实测验证**：
  - `npx --prefix eval-service tsx --test eval-service/tests/mc-active-and-csv-shift.test.ts`：**1/1 通过**。
  - `npm --prefix eval-service run build:ui`：Vite 生产构建通过（`2755 modules transformed`，0 阻断）。
  - `npm --prefix eval-service test`：**153/154 通过**（仅既有未提交改动涉及的 `tests/stage5-ui-e2e.test.ts` 因 `#panel-cockpit` 选择器超时失败，其余 153 项全绿）。
  - `npm --prefix eval-service run typecheck`：本次修改文件 **0 errors**（既有未提交文件 `v4-routes.ts`、`App.tsx`、`cockpit-grouping.ts` 存在 12 处类型报错）。


---

## V4 模块三深化重构：对象驱动的统一评估驾驶舱（Unified Evaluation Cockpit）（已完成 ✅）

- **完成时间**：2026-11-29
- **设计文档**：[`docs/unified-evaluation-cockpit-design.md`](docs/unified-evaluation-cockpit-design.md)
- **核心架构升级**：
  - **顶栏回归 7 个纯净一级入口**：移除独立的「多方案对比」一级 Tab，由统一的 **「评估总览（UnifiedCockpitView）」** 承载全部事后评估工作流（单局对抗复盘、单方案稳定性分析、多变量案对照实验与 MCDA 排序）。
  - **统一对象分组选择器与三态自适应画布**：
    - 新增 [`src/ui/components/cockpit/cockpit-grouping.ts`](src/ui/components/cockpit/cockpit-grouping.ts) 与 [`src/ui/components/cockpit/CockpitControlBar.tsx`](src/ui/components/cockpit/CockpitControlBar.tsx)：自动将平铺 Run 按 `monteCarloId` / 路径折叠为方案组，中文统一展示为 `第 1 局`、`第 2 局`；保留内置「扫描目录导入方案」并默认全选方案下全部局次。
    - 新增 [`src/ui/components/cockpit/UnifiedCockpitView.tsx`](src/ui/components/cockpit/UnifiedCockpitView.tsx)：按选中集合自动演进 **1×1 单局复盘态**、**1×N 单方案稳定性态**（均值±SD、CV%、极差、极值局下钻）与 **M×N 多变量案对照态**（显著性总览卡、叠加雷达、箱线散点、差分热力矩阵、门控风险对比、帕累托与 MCDA 排序），支持**点击散点/格子原位下钻**与**顶部面包屑一键秒回**（零上下文丢失）。
  - **MCDA 排序收编与历史结果缓存复用**：
    - [`src/engine/mc-study-service.ts`](src/engine/mc-study-service.ts)：当 `forceRefresh !== true` 时自动检索复用 `v4_eval_results` 中已评估局（`cached: true`，0ms 跳过重复计算）。
    - [`src/engine/v4-routes.ts`](src/engine/v4-routes.ts) 与 [`src/ui/components/cockpit/CockpitParetoMcdaTab.tsx`](src/ui/components/cockpit/CockpitParetoMcdaTab.tsx)：新增 `POST /api/v4/studies/:studyId/rank`，将 TOPSIS / VIKOR 综合排序与帕累托权衡前沿统一收编为多方案对比原生 Tab。
- **实测验证（2026-11-29）**：
  - `npm --prefix eval-service run build:ui`：生产构建通过（`2840 modules transformed`，0 阻断）。
  - `npx --prefix eval-service tsx --test eval-service/tests/v4-module3-study-compare.test.ts`：**4/4 通过**（含缓存复用 `cached=4/4`、`/rank` TOPSIS 排序、`cockpit-grouping` 三态派生）。
  - `npm --prefix eval-service run typecheck`：全部新增及修改文件 **0 errors**。

---

## 工程规范重构：去阶段化命名与业务域归位（已完成 ✅）

- **完成时间**：2026-11-29 23:03
- **重构范围（严格限定在 `eval-service/` 内）**：
  - **V4 一库算子脚本按业务域重命名**：
    - `src/operators/v4/scripts-part1.ts` → [`src/operators/v4/mission-combat-cost.ts`](src/operators/v4/mission-combat-cost.ts)（`V4_MISSION_COMBAT_COST_OPERATORS`）
    - `src/operators/v4/scripts-part2.ts` → [`src/operators/v4/isr-c2-ew-air-defense.ts`](src/operators/v4/isr-c2-ew-air-defense.ts)（`V4_ISR_C2_EW_AIR_DEFENSE_OPERATORS`）
    - `src/operators/v4/scripts-part3.ts` → [`src/operators/v4/roe-spatial-safety.ts`](src/operators/v4/roe-spatial-safety.ts)（`V4_ROE_SPATIAL_SAFETY_OPERATORS`）
    - `src/operators/v4/scripts-part4.ts` → [`src/operators/v4/roe-discipline-logistics.ts`](src/operators/v4/roe-discipline-logistics.ts)（`V4_ROE_DISCIPLINE_LOGISTICS_OPERATORS`）
    - 同步更新 [`src/operators/v4/index.ts`](src/operators/v4/index.ts) 与 [`tests/v4-mc-slicing-and-exec.test.ts`](tests/v4-mc-slicing-and-exec.test.ts)。
  - **测试套件按功能职责重命名（共 25 个文件）**：将原 `stage*.test.ts`（18 个）、`v4-wave3-integration.test.ts`、`v4-module2-storage-and-mc.test.ts`、`v4-module3-study-compare.test.ts` 及 `v4-operators-part1~4.test.ts` 全部重命名为业务功能名（如 `core-adapters.test.ts`、`ui-e2e.test.ts`、`v4-integration.test.ts`、`v4-operators-mission-combat-cost.test.ts` 等），并清理测试标题、临时目录前缀与注释中的阶段编号。
  - **源码注释与文档清理**：清理 `source-profiler.ts`、`types.ts`、`formula-engine.ts`、`aggregation-engine.ts`、`pipeline-engine.ts`、`styles.css` 中的 `Stage N` 注释；将 `NEXT-STAGE-EXECUTION-PLAN.md` 与 `PARALLEL-TRACK-PLAN.md` 归档至 [`docs/archive/`](docs/archive/)；同步更新 [`AGENTS.md`](AGENTS.md)、[`README.md`](README.md) 与 [`docs/dag-canvas-auto-layout-handoff.md`](docs/dag-canvas-auto-layout-handoff.md)。
- **实测验证**：
  - 全量扫描 `eval-service/src` 与 `eval-service/tests`：`Bad filenames: 0`、`Bad refs: 0`。
  - `npm --prefix eval-service run build:ui`：Vite 生产构建通过（`2840 modules transformed`，0 阻断）。
  - `npm --prefix eval-service test`：全量 **155/155 项测试（18 个套件）100% 通过（0 fail，0 skipped）**。
  - `npm --prefix eval-service run typecheck`：本次修改文件 **0 errors**（既有未提交文件 `src/ui/App.tsx` 第 239/251 行存在 2 处 `TS2686` 报错）。

---

## 体验优化：统一评估驾驶舱单顶栏收口、纯自动识别模式与 Fail-Closed 实证引导（已完成 ✅）

- **完成时间**：2026-11-30
- **核心改动**：
  - **消除双顶栏割裂**：[`src/ui/components/CockpitView.tsx`](src/ui/components/CockpitView.tsx) 新增 `embedded` 受控嵌入模式与外部同步属性（`externalSystemId`、`externalFocusSide`、`externalEvalTrigger`、`onSwitchSystemId`、`onRequestScanDir`、`onEvaluatingChange`），在驾驶舱嵌入单局复盘态时隐藏重复样本/体系下拉与旧版「多方案优选」按钮，仅保留紧凑历史评估胶囊、`导出简报`与`编辑体系`快捷入口，彻底解决顶栏与内层体系状态不一致问题。
  - **纯自动识别模式与外置方案槽位条**：重构 [`src/ui/components/cockpit/CockpitControlBar.tsx`](src/ui/components/cockpit/CockpitControlBar.tsx) 与 [`src/ui/components/cockpit/UnifiedCockpitView.tsx`](src/ui/components/cockpit/UnifiedCockpitView.tsx)，移除手动 3-Tab 切换，改由 `deriveCockpitMode()` 随所选方案与局次数纯自动派生并在顶栏左侧展示只读状态徽章（`单局复盘` / `蒙特卡洛 (1×N)` / `多变量案对照 (M×N)`）；第二行始终外置方案槽位条（单方案时支持样本切换、多局胶囊勾删与右侧 `+ 添加对比方案` / `扫描导入对比方案`；≥2 个方案时自动展开 `★ 基线 VS 变量方案` 横向对比槽位）。
  - **Fail-Closed 状态纠偏与缺数引导卡**：[`src/ui/components/CockpitView.tsx`](src/ui/components/CockpitView.tsx) 新增 `isAllUnavailable()` 判定，全缺数（`overallScore === null && availableWeightRatio === 0`）时主状态与分方卡显示琥珀色 `数据缺失`、安全门控显示 `未实证（数据缺失）`（绝不误报绿色 `PASS`），并将空白双栏图表替换为可操作的「实证数据缺失诊断卡片」（展示缺数原因，提供一键切换至适配 BS 帧的专项体系、扫描导入 CSV 目录或跳转缺数明细）。
  - **图表可读性提升**：[`src/ui/components/cockpit/CockpitChartsSection.tsx`](src/ui/components/cockpit/CockpitChartsSection.tsx) 优化雷达图与柱状图一级能力维度短名格式化及双行换行策略，Tooltip 悬停展示完整全称。
  - **E2E 用例对齐**：同步更新 [`tests/ui-e2e.test.ts`](tests/ui-e2e.test.ts) 验证单局复盘 ↔ 多变量案对照的自动识别流转。
- **实测验证（2026-11-30）**：
  - `npm --prefix d:\Projects\F1-AI-feat-eval-service\eval-service run build:ui`：Vite 生产构建通过（`2840 modules transformed`，耗时 `9.71s`，0 阻断）。
  - `npx --prefix d:\Projects\F1-AI-feat-eval-service\eval-service tsx --test tests/ui-e2e.test.ts tests/v4-study-compare.test.ts`：**5/5 通过（0 fail）**。
  - 说明：此前全量测试中另有 2 项既有 Python 环境断言失败（[`tests/python-worker.test.ts`](tests/python-worker.test.ts) 预期 `^3\.10\.` 而本机为 `3.12.10`，及 [`tests/v4-operators-mission-combat-cost.test.ts`](tests/v4-operators-mission-combat-cost.test.ts) Pandas `DatetimeArray` 转换），与本次 UI 改造无关，未作改动。

---

## 完善：多局 / 多方案层次树骨架对齐与客观指标实证统计（已完成 ✅）

- **完成时间**：2026-11-30
- **核心改动**：
  - **客观指标 `rawValue` 统计与权重透传**：[`src/engine/mc-statistics.ts`](src/engine/mc-statistics.ts) 扩展 `StudyRunNodeValue` 与 `StudyDiffMatrixRow`（新增 `weight`、`isObjectiveMetric`），针对无百分制 `score` 的底层 `metric` 节点自动基于 `rawValue` 统计 `均值 ± SD`、`Δ`、`Welch t-test` 与 `Cohen's d`，并同步灌入 `nodeScores` 供箱线图点击联动。
  - **自顶向下 DFS 树序提取**：[`src/engine/mc-study-service.ts`](src/engine/mc-study-service.ts) 重构 `extractNodeValuesFromEval()`，从 `terminalEffectNodeId` 沿 `edges` 做 DFS 展开（`体系总分 → 一级能力域 → 二级效果 → 客观指标`），透传边权重与 `parentId`，并自动过滤门控节点以免污染雷达图维度。
  - **可折叠树形表与雷达图短名换行**：[`src/ui/components/cockpit/UnifiedCockpitView.tsx`](src/ui/components/cockpit/UnifiedCockpitView.tsx) 为单方案稳定性「分层统计树」与多变量案「分层差分热力矩阵」统一补齐父子折叠按钮、`[全部展开 / 仅看能力域与效果]` 一键切换、权重百分比胶囊与 `客观指标` 徽标，并对雷达图长轴标签进行短名换行与全称 Tooltip 优化。
- **实测验证（2026-11-30）**：
  - `npm --prefix d:\Projects\F1-AI-feat-eval-service\eval-service run build:ui`：生产构建通过（`2840 modules transformed`，耗时 `7.27s`，0 阻断）。
  - `npx --prefix d:\Projects\F1-AI-feat-eval-service\eval-service tsx --test tests/v4-study-compare.test.ts tests/ui-e2e.test.ts`：**5/5 通过（0 fail）**（含新增客观指标 `rawValue` 统计与 `weight` 透传断言）。

---

## 体验与交互全模块巡检修复及文案工程化规范（已完成 ✅）

- **完成时间**：2026-11-30
- **实现范围**（围绕浏览器端到端实测暴露的 21 项交互/布局/数据展示缺陷与文案去 AI 化）：
  - **样本命名消歧与配置面板口径统一**：
    - [`src/ui/api.ts`](src/ui/api.ts)、[`src/ui/App.tsx`](src/ui/App.tsx)、[`src/ui/components/cockpit/cockpit-grouping.ts`](src/ui/components/cockpit/cockpit-grouping.ts)：新增 `formatRunDisplayName()` 自动为同名推演批次追加来源目录/ID 短标识后缀，消除顶部样本与驾驶舱分组重名歧义；`App.tsx` 改用 `Fragment` 消除 JSX UMD `React` 类型报错。
    - [`src/ui/components/GlobalSettingsModal.tsx`](src/ui/components/GlobalSettingsModal.tsx)：双库状态改为动态比对 `operatorDbStats.dbPath !== scenarioDbStats.dbPath`（区分「已隔离（双库）」与「单库共用」），内置算子数改为动态读取，失效数据源补充「路径不可达」与「清理」标签，替换裸 LaTeX 符号（`α` / `v`）。
  - **驾驶舱、MC 统计树与图表防遮挡**：
    - [`src/engine/mc-study-service.ts`](src/engine/mc-study-service.ts)：修复 `extractNodeValuesFromEval()` 对仅承载 `TableDataset` 的 `metric` 节点通过 `metricSnapshots`（按 `proxyNodeId` / `metricId`）及父级 `rawValue` 回填标量实测值，解决客观指标列批量显示 `缺数` 问题。
    - [`src/ui/styles.css`](src/ui/styles.css) 与 [`src/ui/components/cockpit/UnifiedCockpitView.tsx`](src/ui/components/cockpit/UnifiedCockpitView.tsx)、[`src/ui/components/cockpit/CockpitControlBar.tsx`](src/ui/components/cockpit/CockpitControlBar.tsx)、[`src/ui/components/CockpitView.tsx`](src/ui/components/CockpitView.tsx)：补齐 `.markdown-report` 暗色表格排版样式；修复「仅看能力域与效果」误折叠整棵树的问题；同步单方案 MC 样本切换回父级；复盘子标签切换自动复位滚动位置；补全胶囊门控图例与中文化状态文案（效应量/门控/批次状态）。
    - [`src/ui/components/cockpit/CockpitParetoMcdaTab.tsx`](src/ui/components/cockpit/CockpitParetoMcdaTab.tsx)、[`CockpitChartsSection.tsx`](src/ui/components/cockpit/CockpitChartsSection.tsx)：增大边距与 `labelLayout.moveOverlap` 防止 Y 轴标题与散点标签重叠。
  - **算子库、编排画布与 V4 二库/三库工作台**：
    - [`src/ui/components/OperatorLibraryView.tsx`](src/ui/components/OperatorLibraryView.tsx)、[`OperatorInlineEditor.tsx`](src/ui/components/OperatorInlineEditor.tsx)：列表右侧操作列固定粘性定位（`sticky right-0`），传入 `catalog` 解决内联编辑器可选 CSV 表数量为 0 的问题。
    - [`src/ui/components/pipeline-canvas/PipelineCanvasStudio.tsx`](src/ui/components/pipeline-canvas/PipelineCanvasStudio.tsx)、[`CanvasInspectorDrawer.tsx`](src/ui/components/pipeline-canvas/CanvasInspectorDrawer.tsx)、[`SchemaDictionaryModal.tsx`](src/ui/components/pipeline-canvas/SchemaDictionaryModal.tsx)：真实场景数据透传溯源元信息避免回退硬编码样例；调整抽屉响应式断点与弹窗 `Escape`/遮罩关闭及 `v4RunModalOpen` 声明顺序。
    - [`src/ui/components/dag-canvas/DagCanvasBoard.tsx`](src/ui/components/dag-canvas/DagCanvasBoard.tsx)、[`DagNodeItem.tsx`](src/ui/components/dag-canvas/DagNodeItem.tsx)、[`src/ui/components/v4/MetricDagStudioPanel.tsx`](src/ui/components/v4/MetricDagStudioPanel.tsx)、[`SystemDagStudioPanel.tsx`](src/ui/components/v4/SystemDagStudioPanel.tsx)：修复小地图遮挡按钮与全貌多列排布防止 38 节点纵向堆叠；`metric_proxy` 节点展示实测数值与本地化诊断提示；体系 DAG 同步 `/api/v4/evaluations` 已存结论，统一 `EvaluationDagOutput` 必填字段与有效权重覆盖/门控告警提示。
  - **数据拓扑、字段字典、源文件剖析、数据库浏览与实时监测**：
    - [`src/ui/components/DataRelationGraphView.tsx`](src/ui/components/DataRelationGraphView.tsx)、[`SimulationCatalogPanel.tsx`](src/ui/components/SimulationCatalogPanel.tsx)、[`SourceProfilePanel.tsx`](src/ui/components/SourceProfilePanel.tsx)、[`DataExplorerView.tsx`](src/ui/components/DataExplorerView.tsx)：补齐布局图标并在中宽屏显示文案、修复关联抽屉溢出；字段字典补充算子中文名（保留算子 ID）与列宽换行；CSV 行数条形图固定 `interval: 0` + 滚动容器及粘性「查看」列；数据库浏览区分双库实际状态、应用样本消歧并补充空航迹/空事件与 CSV 标签引导；清理 `GlobalSettingsModal.tsx` 与 `PythonCodeEditor.tsx` 中的营销/AI 化文案。
    - [`src/realtime/monitor.ts`](src/realtime/monitor.ts) 与 [`src/ui/components/RealtimeMonitorView.tsx`](src/ui/components/RealtimeMonitorView.tsx)：无定时器手动注入异常帧后置为 `paused` 避免锁定播放与单步按钮；去重内置 JSONL 源，本地化流状态/毁伤/事件类型/告警严重度文案，规范 `.json` 导出按钮，并保留 E2E 人工处置状态文本契约。
- **实测验证（2026-11-30）**：
  - `npm run typecheck`（`tsc --noEmit`）：通过（0 errors）。
  - `npm run build:ui`（`vite build`）：通过（`2840 modules transformed`，产物输出至 `dist-ui/`）。
  - `npm test`（`tsx --test tests/**/*.test.ts`）：**155/157 通过（18 个套件，0 skipped）**；仅余 2 项既有本机 Python 3.12 环境断言失败（[`tests/python-worker.test.ts`](tests/python-worker.test.ts) 预期 `^3\.10\.` 实际 `3.12.10`，及 [`tests/v4-operators-mission-combat-cost.test.ts`](tests/v4-operators-mission-combat-cost.test.ts) Pandas `DatetimeArray` 转换），其余全数通过。

---

## 修复：蒙特卡洛方案重复局次膨胀（10 局变 20 局）（已完成 ✅）

- **完成时间**：2026-11-30 11:09
- **核心改动**：
  - [`src/engine/mc-study-service.ts`](src/engine/mc-study-service.ts)：重构 `makeStableRunId()`，移除 `studyId` 与 `caseId` 依赖，改为按规范化目录路径/`monteCarloId` + `timelineId` 生成跨 Study 稳定 `runId`，防止重复创建 Study 时同一局反复入库并提升跨研究缓存命中率。
  - [`src/ui/components/cockpit/cockpit-grouping.ts`](src/ui/components/cockpit/cockpit-grouping.ts)：在 `groupRunsIntoCases()` 中增加按 `timelineId`（及 MC `mcRun` 兜底）的物理局次去重，自动折叠历史重复写入的 `study_*` 记录，保持真实局数显示。
  - [`tests/v4-study-compare.test.ts`](tests/v4-study-compare.test.ts)：在 `cockpit-grouping` 单测补充跨 `runId` 同 `timelineId` 去重断言。
- **实测验证（2026-11-30）**：
  - `npm --prefix d:\Projects\F1-AI-feat-eval-service\eval-service run build:ui`：Vite 生产构建通过（`2840 modules transformed`，耗时 `9.59s`，0 阻断）。
  - `npx --prefix d:\Projects\F1-AI-feat-eval-service\eval-service tsx --test tests/v4-study-compare.test.ts tests/ui-e2e.test.ts`：**5/5 通过（0 fail）**。

---

## 修复：评估加载/扫描目录与系统设置数据源双向同步（已完成 ✅）

- **完成时间**：2026-11-30 11:36
- **核心改动**：
  - [`src/adapters/data-source-store.ts`](src/adapters/data-source-store.ts)：导出 `isEphemeralTempPath()`，新增 `findByPath()`（兼容目录根与 `/EventExport_CSV` 等价路径匹配），扩展 `listAll(knownRunIds, knownRunPaths)` 使 Study 导入目录正确识别 `importedRunId` 与「已入库 SQLite」状态。
  - [`src/engine/v4-routes.ts`](src/engine/v4-routes.ts)、[`src/engine/mc-study-service.ts`](src/engine/mc-study-service.ts)、[`src/server.ts`](src/server.ts)：为 `V4RouteDeps` 新增 `syncDataSource` 钩子；在 `/api/v4/studies/scan-dir` 与 `startStudyBatchJob()` 时自动将方案目录挂载进 `DataSourceStore` 并激活基线方案；在 `GET /api/data-sources` 时自动回填已入库的历史有效本地目录（跳过临时测试路径），确保 `航母侦歼` 等目录立即可见。
  - [`src/ui/components/GlobalSettingsModal.tsx`](src/ui/components/GlobalSettingsModal.tsx)：优化 `displayActiveSourceId` 判定，优先按 `importedRunId` 与规范化 `scenarioPath` 匹配当前 `selectedRunId`，消除「当前基准数据」与下方「正在使用/已生效」数据源卡片打架的问题。
  - [`tests/v4-study-compare.test.ts`](tests/v4-study-compare.test.ts)：在 Study 全链路集成测试中增加 `GET /api/data-sources` 双向同步与基线激活断言。
- **实测验证（2026-11-30）**：
  - `npm --prefix d:\Projects\F1-AI-feat-eval-service\eval-service run build:ui`：Vite 生产构建通过（`2840 modules transformed`，耗时 `6.15s`，0 阻断）。
  - `npx --prefix d:\Projects\F1-AI-feat-eval-service\eval-service tsx --test tests/v4-study-compare.test.ts tests/ui-e2e.test.ts tests/data-source-portability.test.ts`：**9/9 通过（0 fail）**。

---

## 修复：多方案评估秒出 0% 覆盖空结果与重复评估按钮清理（已完成 ✅）

- **完成时间**：2026-11-30 13:16
- **问题根因**：
  - 驾驶舱从既有入库局组装 `SelectedCaseGroup` 时 `csvDir` 为父目录（如 `D:\F1\EventExport\航母侦歼`，不含 `\EventExport_CSV`），而 `runV4OperatorDag()` 未调用 `locateCsvDirectory()` 导致全部底表判缺，写入了 `availableWeightRatio = 0` 的脏缓存；后续 Study 执行又盲目复用该缓存导致“秒过但无数据”。
  - 同时 `UnifiedCockpitView` 空白引导卡额外保留了「立即执行批量评估」按钮，与顶栏右上角「执行评估」重复。
- **核心改动**：
  - [`src/operators/v4/v4-operator-runner.ts`](src/operators/v4/v4-operator-runner.ts)：在 `runV4OperatorDag()` 入口对 `ctx.csvDir` 自动执行 `locateCsvDirectory()` 解析 `EventExport_CSV` 子目录。
  - [`src/engine/mc-study-service.ts`](src/engine/mc-study-service.ts)：`startStudyBatchJob()` 复用历史缓存增加有效实证门控（仅当 `availableWeightRatio > 0 || overallScore !== null` 时复用，自动重算 0% 覆盖脏缓存），并对 `executeSystemCompareSidesInternal` 传入 `locateCsvDirectory()` 后的目录。
  - [`src/ui/components/cockpit/UnifiedCockpitView.tsx`](src/ui/components/cockpit/UnifiedCockpitView.tsx)：移除空白引导区重复的「立即执行批量评估」按钮，全页唯一保留顶栏右上角「执行评估」主按钮。
  - [`tests/v4-study-compare.test.ts`](tests/v4-study-compare.test.ts)：在 Study 全链路测试中刻意传入不含 `EventExport_CSV` 后缀的父目录并校验非空实证均值。
- **实测验证（2026-11-30）**：
  - `npm --prefix d:\Projects\F1-AI-feat-eval-service\eval-service run build:ui`：Vite 生产构建通过（`2840 modules transformed`，耗时 `8.86s`，0 阻断）。
  - `npx --prefix d:\Projects\F1-AI-feat-eval-service\eval-service tsx --test tests/v4-study-compare.test.ts tests/ui-e2e.test.ts`：**5/5 通过（0 fail）**。

---

## 重构：评估驾驶舱「历史档案只读浏览」与「新建/重跑任务配置」交互解耦与视觉降噪（已完成 ✅）

- **完成时间**：2026-11-30 15:01
- **核心改动**：
  - [`src/ui/components/cockpit/CockpitArchiveSidebar.tsx`](src/ui/components/cockpit/CockpitArchiveSidebar.tsx)：新建可折叠左侧统一档案栏，聚合 `v4_studies`（多方案&MC）与非 `study_*` 单局 `v4_eval_results` 档案，支持按类型筛选（全部 / 多方案&MC / 单局）、Inline 重命名、删除及 `[＋ 新建评估]` 触发。
  - [`src/ui/components/cockpit/CockpitEvalConfigPanel.tsx`](src/ui/components/cockpit/CockpitEvalConfigPanel.tsx)：新建可收起评估任务配置抽屉，提供方案勾选、基线标记（`★`）、单方案内嵌 MC 局次胶囊选择、可收起目录扫描导入、评估体系/视角/自动区分体系与时间的档案名配置，以及重复已存配置检测（`直接查看旧结果` / `强制重新计算`）。
  - [`src/ui/components/CockpitView.tsx`](src/ui/components/CockpitView.tsx)：新增 `externalEvalId` 与 `onEvaluated` 回调，使单局档案浏览与保存与外层总控台档案栏同步。
  - [`src/ui/components/cockpit/UnifiedCockpitView.tsx`](src/ui/components/cockpit/UnifiedCockpitView.tsx)：移除易引发状态冲突的可编辑 `CockpitControlBar`，改为单行只读档案顶栏（含 `[↻ 调整并重跑]` 与 `[＋ 新建评估]`）、新建任务强制分配新 `studyId`、矩阵完成态自动折叠为单行汇总且采用低饱和度暗底色与圆点状态标识、2 方案概览改为 `md:grid-cols-2` 满宽排版，并移除与热力矩阵重复的底部「门控风险对比」页签。
  - [`tests/ui-e2e.test.ts`](tests/ui-e2e.test.ts)：同步更新首屏 Cockpit E2E 用例，覆盖档案栏、新建评估配置抽屉选择 GJ11 执行评估、指标联动，以及新建抽屉多方案预览取消不破坏只读报告态。
- **实测验证（2026-11-30）**：
  - `npx tsc --noEmit`：通过（exit code 0）。
  - `npm --prefix d:\Projects\F1-AI-feat-eval-service\eval-service run build:ui`：Vite 生产构建通过（`2841 modules transformed`，耗时 `7.06s`，产物输出至 `dist-ui/`）。
  - `npx tsx --test tests/ui-e2e.test.ts tests/v4-study-compare.test.ts`：**5/5 通过（0 fail）**。

---

## 修复：重复扫描导入目录导致方案膨胀为 4 个（已完成 ✅）

- **完成时间**：2026-11-30 15:15
- **问题根因**：
  - 已入库局次在 `groupRunsIntoCases()` 中生成 `mc:...` / `path:...` 格式的 `caseId`，而 `/api/v4/studies/scan-dir` 返回的方案携带扫描生成的 `caseId`。此前 `CockpitEvalConfigPanel` 以 `s.caseId === g.caseId` 判定选中状态，导致二次扫描导入或载入含 `scan_` / `mc:` 混用 ID 的历史配置时，旧 `selectedGroups` 项与新扫描项无法命中去重，出现「界面看似勾选 2 个方案、实际携带 4 个方案（40/40 局）」的问题。
- **核心改动**：
  - [`src/ui/components/cockpit/cockpit-grouping.ts`](src/ui/components/cockpit/cockpit-grouping.ts)：导出 `normalizePathKey()` 并新增统一物理方案等价判定工具 `isSameCaseIdentity()`（按 `caseId`、规范 `monteCarloId`、去 `EventExport_CSV` 后缀与统一斜杠的目录路径三级匹配）。
  - [`src/ui/components/cockpit/CockpitEvalConfigPanel.tsx`](src/ui/components/cockpit/CockpitEvalConfigPanel.tsx)：新增 `canonicalizeSelectedGroups()` 对齐规范 `caseId` 并在面板打开时去重；`handleScanDirectory()` 先通过 `isSameCaseIdentity()` 复用既有目录 `CaseGroupItem` 仅追加真正新增的方案；`toggleGroup()`、`toggleRunChip()`、设基线、全选及选中卡片渲染统一改用 `isSameCaseIdentity()` 判定。
  - [`src/ui/components/cockpit/UnifiedCockpitView.tsx`](src/ui/components/cockpit/UnifiedCockpitView.tsx)：`caseGroups` 合并、`onAddScannedCases` 回调及 `handleLoadSavedStudy()` 全部改用 `isSameCaseIdentity()` 规范化 `caseId` 与去重（防止打开旧脏存档重跑继续携带重复方案）。
  - [`tests/v4-study-compare.test.ts`](tests/v4-study-compare.test.ts)：在 `cockpit-grouping` 单测中补充跨 `caseId` 同 `monteCarloId`、同目录不同斜杠与 `/EventExport_CSV` 后缀的 `isSameCaseIdentity()` 断言。
- **实测验证（2026-11-30）**：
  - `npx tsc --noEmit`：通过（exit code 0）。
  - `npm run build:ui`：Vite 生产构建通过（`2841 modules transformed`，耗时 `9.87s`，产物输出至 `dist-ui/`）。
  - `npx tsx --test tests/v4-study-compare.test.ts tests/ui-e2e.test.ts`：**5/5 通过（0 fail）**。

---

## 优化：「新建评估」默认空白态与「调整并重跑」预填语义分离（已完成 ✅）

- **完成时间**：2026-11-30 15:29
- **核心改动**：
  - [`src/ui/components/cockpit/UnifiedCockpitView.tsx`](src/ui/components/cockpit/UnifiedCockpitView.tsx)：定义稳定引用常量 `EMPTY_SELECTED_GROUPS`；当配置抽屉模式为 `新建评估` 时传入空数组，仅 `基于当前配置调整并重跑` 才预填当前查看态的 `selectedGroups`。
  - [`src/ui/components/cockpit/CockpitEvalConfigPanel.tsx`](src/ui/components/cockpit/CockpitEvalConfigPanel.tsx)：空选方案时 `autoGeneratedName` 返回空字符串并用 `placeholder` 引导，不再预填任务名称或触发重复档案告警；在面板初始化 `useEffect` 依赖中加入 `modeTitle`，支持抽屉展开状态下直接在「新建评估」与「调整并重跑」间切换同步。
  - [`tests/ui-e2e.test.ts`](tests/ui-e2e.test.ts)：在 Cockpit E2E 用例补充打开「新建评估」后可见「请至少选择 1 个推演方案」空白态的断言，并适配空勾选后的多方案切换验证。
- **实测验证（2026-11-30）**：
  - `npx tsc --noEmit`：通过（exit code 0）。
  - `npm run build:ui`：Vite 生产构建通过（`2841 modules transformed`，耗时 `10.08s`，产物输出至 `dist-ui/`）。
  - `npx tsx --test tests/v4-study-compare.test.ts tests/ui-e2e.test.ts`：**5/5 通过（0 fail）**。

---

## 优化：「新建评估」先选目录/数据源再显示可选场景（已完成 ✅）

- **完成时间**：2026-11-30 15:36
- **核心改动**：
  - [`src/ui/components/cockpit/CockpitEvalConfigPanel.tsx`](src/ui/components/cockpit/CockpitEvalConfigPanel.tsx)：新增 `visibleCases` 与 `showLibraryPicker` 状态，`scanDirInput` 改为记住上次成功扫描路径（`localStorage` `f1_eval_last_scan_dir`，初始为空）；「新建评估」打开时默认清空 `visibleCases` 与 `selectedGroups` 并展开目录扫描栏，未加载目录或未点击「从已入库样本中选择 (N)」前不渲染任何历史场景卡片（仅显示空态引导框）；扫描成功后仅展示本次扫描目录的去重场景并保持扫描栏可用；「调整并重跑」则仅回显当前配置涉及的场景并预勾选。
  - [`tests/ui-e2e.test.ts`](tests/ui-e2e.test.ts)：更新 Cockpit E2E 用例，先断言打开「新建评估」后场景复选框数为 `0` 且展示空态引导提示，再点击「从已入库样本中选择」加载并执行 `GJ11` 评估及多方案预览。
- **实测验证（2026-11-30）**：
  - `npx tsc --noEmit`：通过（exit code 0）。
  - `npm run build:ui`：Vite 生产构建通过（`2841 modules transformed`，耗时 `11.53s`，产物输出至 `dist-ui/`）。
  - `npx tsx --test tests/v4-study-compare.test.ts tests/ui-e2e.test.ts`：**5/5 通过（0 fail）**。


---

## 修复：三库页面宽度统一居中、视口锁定与列表内单层滚动（已完成 ✅）

- **完成时间**：2026-11-30 15:44
- **核心改动**：
  - [`src/ui/App.tsx`](src/ui/App.tsx)：移除算子库、指标库、评估体系三库标签页 `<main>` 的 `w-full` 特殊全宽分支，全站统一 `mx-auto max-w-[1440px] px-4 py-4` 居中宽度；在三库标签页激活时将外层根容器锁定为 `flex h-dvh flex-col overflow-hidden`，`<header>`、面包屑与错误横幅标记 `shrink-0`，`<main>` 与活动 `<section>` 启用 `flex-1 min-h-0 flex-col overflow-hidden`，彻底消除外层页面滚动条。
  - [`src/ui/components/OperatorLibraryView.tsx`](src/ui/components/OperatorLibraryView.tsx)、[`src/ui/components/v4/MetricDagStudioPanel.tsx`](src/ui/components/v4/MetricDagStudioPanel.tsx)、[`src/ui/components/v4/SystemDagStudioPanel.tsx`](src/ui/components/v4/SystemDagStudioPanel.tsx)：外层工作台容器、顶部工具栏/横幅（`shrink-0`）与表格包裹层通过 `flex-1 min-h-0` 逐级传递剩余视口高度，并将唯一垂直+横向滚动条收口到列表/体系总览表格容器内（`flex-1 min-h-0 overflow-auto`），恢复 `listScrollRef` / `overviewScrollRef` 精确滚动位置记忆与 `sticky` 表头效果。
  - [`src/ui/components/pipeline-canvas/PipelineCanvasStudio.tsx`](src/ui/components/pipeline-canvas/PipelineCanvasStudio.tsx)、[`src/ui/components/v4/MetricDagStudioPanel.tsx`](src/ui/components/v4/MetricDagStudioPanel.tsx)、[`src/ui/components/v4/SystemDagStudioPanel.tsx`](src/ui/components/v4/SystemDagStudioPanel.tsx)：非全屏画布改为 `flex-1 min-h-0` 自适应剩余视口高度，不再使用硬编码 `calc(100dvh-...)` 像素估算。
- **实测验证（2026-11-30）**：
  - `npx tsc --noEmit`：通过（exit code 0）。
  - `npm --prefix d:\Projects\F1-AI-feat-eval-service\eval-service run build:ui`：Vite 生产构建通过（`2841 modules transformed`，耗时 `11.10s`，产物输出至 `dist-ui/`）。
  - `npx tsx --test tests/ui-e2e.test.ts`：**1/1 通过（0 fail）**。

---

## 修复：评估总控台重复新建按钮、「调整并重跑」重算状态及多局场次勾选交互（已完成 ✅）

- **完成时间**：2026-11-30 15:54
- **核心改动**：
  - [`src/ui/components/cockpit/CockpitArchiveSidebar.tsx`](src/ui/components/cockpit/CockpitArchiveSidebar.tsx)、[`src/ui/components/cockpit/UnifiedCockpitView.tsx`](src/ui/components/cockpit/UnifiedCockpitView.tsx)：移除左侧档案栏头部重复的 `[+ 新建评估]` 按钮，全屏唯一保留主工作区右上角 `[+ 新建评估]` 主按钮；启动多方案/MC 批量评估时立即清空旧图表 `comparison` 与 `jobState`，确保页面立刻切换为实时进度矩阵（如任务秒级完成则立即拉取结果刷新视图）。
  - [`src/ui/components/cockpit/CockpitEvalConfigPanel.tsx`](src/ui/components/cockpit/CockpitEvalConfigPanel.tsx)：
    - 「调整并重跑」模式默认 `forceRefresh: true`，不再展示冗余的「档案库中已存在相同配置结果 / 强制重新计算」提示，提交按钮显示为「重新评估」。
    - 重构多局方案的场次选择交互：卡片网格使用 `items-start` 避免旁边未选卡片被拉高留白；允许自由取消至 0 局（不再静默拦截最后 1 局点击），空局次方案显示「请至少勾选 1 个局次」并禁用提交；新增 `已选 X/N 局` + `[全选]` + `[清空]` 快捷条，一键清空后即可点选单局或部分局次；多方案对照下支持通过 `[选局次 ▾ / 收起局次 ▴]` 按需展开各方案局次。
  - [`tests/ui-e2e.test.ts`](tests/ui-e2e.test.ts)：补充无头浏览器 E2E 断言，实测单「新建评估」按钮唯一性、「调整并重跑」隐藏「强制重新计算」与「重新评估」按钮，以及构造 3 局 MC 样例目录扫描后 `[清空]` → 空局次禁用提交 → 单选 `第 2 局` → `[全选]` → 多方案 `[选局次]` 全链路交互。
- **实测验证（2026-11-30）**：
  - `npx tsc --noEmit`：通过（exit code 0）。
  - `npm run build:ui`：Vite 生产构建通过（`2841 modules transformed`，耗时 `6.58s`，产物输出至 `dist-ui/`）。
  - `npx tsx --test tests/v4-study-compare.test.ts tests/ui-e2e.test.ts`：**5/5 通过（0 fail）**。

---

## 优化：评估工具界面文案去 AI 味（已完成 ✅）

- **完成时间**：2026-11-30 16:52
- **核心改动**：
  - 清理 UI 组件中的装饰性 Emoji 符号（`📊`、`📝`、`🚀`、`⚡`、`🎨`、`✅`、`❌`、`⚠️`、`⚪` 等）与感叹号结尾提示，改为简洁工程化文案：[`AlgorithmOutputVisualizer.tsx`](src/ui/components/AlgorithmOutputVisualizer.tsx)、[`OperatorContractAndBindingFields.tsx`](src/ui/components/OperatorContractAndBindingFields.tsx)、[`PythonCodeEditor.tsx`](src/ui/components/PythonCodeEditor.tsx)、[`CanvasInspectorDrawer.tsx`](src/ui/components/pipeline-canvas/CanvasInspectorDrawer.tsx)、[`NodeLineageCard.tsx`](src/ui/components/pipeline-canvas/NodeLineageCard.tsx)、[`SchemaDictionaryModal.tsx`](src/ui/components/pipeline-canvas/SchemaDictionaryModal.tsx)。
  - 将内部架构术语（如「一库 / 二库 / 三库」「中台」「驾驶舱」「底座」「基底」「透传」「双边全景」「沉浸式工作台」）替换为直观业务表述（如「算子库 / 指标库 / 评估体系」「标准资产库」「红蓝双方」「Python 脚本编辑器」）：[`App.tsx`](src/ui/App.tsx)、[`CreateOperatorModal.tsx`](src/ui/components/CreateOperatorModal.tsx)、[`DataExplorerView.tsx`](src/ui/components/DataExplorerView.tsx)、[`GlobalSettingsModal.tsx`](src/ui/components/GlobalSettingsModal.tsx)、[`OperatorLibraryView.tsx`](src/ui/components/OperatorLibraryView.tsx)、[`SimulationCatalogPanel.tsx`](src/ui/components/SimulationCatalogPanel.tsx)、[`CockpitView.tsx`](src/ui/components/CockpitView.tsx)、[`CockpitArchiveSidebar.tsx`](src/ui/components/cockpit/CockpitArchiveSidebar.tsx)、[`CockpitControlBar.tsx`](src/ui/components/cockpit/CockpitControlBar.tsx)、[`CockpitEvalConfigPanel.tsx`](src/ui/components/cockpit/CockpitEvalConfigPanel.tsx)、[`UnifiedCockpitView.tsx`](src/ui/components/cockpit/UnifiedCockpitView.tsx)、[`CanvasPreviewTable.tsx`](src/ui/components/pipeline-canvas/CanvasPreviewTable.tsx)、[`PipelineCanvasStudio.tsx`](src/ui/components/pipeline-canvas/PipelineCanvasStudio.tsx)、[`MetricDagStudioPanel.tsx`](src/ui/components/v4/MetricDagStudioPanel.tsx)、[`SystemDagStudioPanel.tsx`](src/ui/components/v4/SystemDagStudioPanel.tsx)。
- **实测验证（2026-11-30）**：
  - `npx tsc --noEmit`：通过（exit code 0）。
  - `npm run build:ui`：Vite 生产构建通过（`2841 modules transformed`，耗时 `10.46s`，产物输出至 `dist-ui/`）。
  - `npm test`：155/157 通过（含 `tests/ui-e2e.test.ts` 全栈浏览器端到端测试通过；2 项失败为本机 Python 3.12 环境与测试预设 Python 3.10 / pandas dtype 差异所致，与本次 UI 文案改动无关）。

---

## 优化：替换「下钻」与「评估档案」等界面表述（已完成 ✅）

- **完成时间**：2026-11-30 16:56
- **核心改动**：
  - 将「下钻指标 / 下钻算子 / 下钻溯源 / 原位下钻 / 单局下钻」等表述统一改为「查看指标 / 查看算子 / 查看详情 / 单局详情」：[`CockpitView.tsx`](src/ui/components/CockpitView.tsx)、[`CockpitControlBar.tsx`](src/ui/components/cockpit/CockpitControlBar.tsx)、[`UnifiedCockpitView.tsx`](src/ui/components/cockpit/UnifiedCockpitView.tsx)、[`DagNodeItem.tsx`](src/ui/components/dag-canvas/DagNodeItem.tsx)、[`MetricDagStudioPanel.tsx`](src/ui/components/v4/MetricDagStudioPanel.tsx)、[`StudyCompareWorkbench.tsx`](src/ui/components/v4/StudyCompareWorkbench.tsx)、[`SystemDagStudioPanel.tsx`](src/ui/components/v4/SystemDagStudioPanel.tsx)。
  - 将「评估档案 / 档案栏 / 档案名称」替换为「评估记录 / 历史记录 / 任务名称」：[`CockpitArchiveSidebar.tsx`](src/ui/components/cockpit/CockpitArchiveSidebar.tsx)、[`CockpitEvalConfigPanel.tsx`](src/ui/components/cockpit/CockpitEvalConfigPanel.tsx)、[`UnifiedCockpitView.tsx`](src/ui/components/cockpit/UnifiedCockpitView.tsx)。
- **实测验证（2026-11-30）**：
  - `npx tsc --noEmit`：通过（exit code 0）。
  - `npm run build:ui`：Vite 生产构建通过（`2841 modules transformed`，耗时 `9.99s`）。
  - `npx tsx --test tests/ui-e2e.test.ts`：1/1 通过（0 fail）。

---

## 修复：DAG 画布子图折叠方向与可折叠节点判定（已完成 ✅）

- **完成时间**：2026-11-30 17:00
- **问题根因**：`computeVisibleDagSubgraph` 原本按 `outgoingMap`（下游后继）折叠节点，且 `DagCanvasBoard` 按 `outCounts > 0` 判定可折叠，与三库/二库/一库画布“从左到右汇聚（上游输入/子效果 ➔ 目标效果）”拓扑方向相反；导致点击如「空中巡逻掩护效果」等中间节点折叠时，下游多入边节点无法满足全入边折叠条件，`localHidden.size === 0`，出现“卡片显示 `>` 与 `已折叠子图` 但画布实际未隐藏任何节点”的假折叠现象。
- **核心改动**：
  - [`src/ui/components/dag-canvas/types.ts`](src/ui/components/dag-canvas/types.ts)：重构 `computeVisibleDagSubgraph`，改为按逆拓扑序（`[...order].reverse()`）遍历 `incomingMap` 隐藏独占上游前驱节点，保留跨分支共享节点，并将外部可见节点通向折叠子图内部的边桥接为 `外部可见节点 -> 折叠锚点` 虚拟连线。
  - [`src/ui/components/dag-canvas/DagCanvasBoard.tsx`](src/ui/components/dag-canvas/DagCanvasBoard.tsx)：修正 `collapsibleNodeIds` 判定逻辑，仅对拥有至少一个独占上游前驱（`outTargetsBySource.get(srcId).size <= 1`）或显式分组子节点的节点展示折叠按钮。
  - [`tests/dag-layout.test.ts`](tests/dag-layout.test.ts)：新增 2 个 `computeVisibleDagSubgraph` 单元测试，覆盖独占上游折叠、跨分支共享节点保留、虚拟桥接边生成以及嵌套折叠逆拓扑序处理。
- **实测验证（2026-11-30）**：
  - `npx tsc --noEmit`：通过（exit code 0）。
  - `npx tsx --test tests/dag-layout.test.ts`：**8/8 通过（0 fail）**。
  - `npm run build:ui`：Vite 生产构建通过。

---

## 优化：进一步清理开发术语与生硬界面表述（已完成 ✅）

- **完成时间**：2026-11-30 17:01
- **核心改动**：
  - 将「契约」「透视」「实证」「标量归约」「挂载 / 下挂」「持久化」「裁决」「终态」「工坊」「反查」等偏开发或生硬表述替换为自然业务用语（如「输入输出字段」「结果预览」「数据缺失 / 数据完整度」「全表汇总」「已添加 / 启用」「保存」「人工处理 / 门控结果」「最终输出」「画布编辑器」「引用查询」）：
    [`AlgorithmOutputVisualizer.tsx`](src/ui/components/AlgorithmOutputVisualizer.tsx)、[`CockpitView.tsx`](src/ui/components/CockpitView.tsx)、[`DataExplorerView.tsx`](src/ui/components/DataExplorerView.tsx)、[`DataRelationGraphView.tsx`](src/ui/components/DataRelationGraphView.tsx)、[`GlobalSettingsModal.tsx`](src/ui/components/GlobalSettingsModal.tsx)、[`OperatorContractAndBindingFields.tsx`](src/ui/components/OperatorContractAndBindingFields.tsx)、[`OperatorInlineEditor.tsx`](src/ui/components/OperatorInlineEditor.tsx)、[`OperatorLibraryView.tsx`](src/ui/components/OperatorLibraryView.tsx)、[`PythonCodeEditor.tsx`](src/ui/components/PythonCodeEditor.tsx)、[`RealtimeMonitorView.tsx`](src/ui/components/RealtimeMonitorView.tsx)、[`UnifiedCockpitView.tsx`](src/ui/components/cockpit/UnifiedCockpitView.tsx)、[`cockpit-v4-helpers.ts`](src/ui/components/cockpit/cockpit-v4-helpers.ts)、[`CanvasInspectorDrawer.tsx`](src/ui/components/pipeline-canvas/CanvasInspectorDrawer.tsx)、[`CanvasNodeCard.tsx`](src/ui/components/pipeline-canvas/CanvasNodeCard.tsx)、[`PipelineCanvasStudio.tsx`](src/ui/components/pipeline-canvas/PipelineCanvasStudio.tsx)、[`SchemaDictionaryModal.tsx`](src/ui/components/pipeline-canvas/SchemaDictionaryModal.tsx)、[`MetricDagStudioPanel.tsx`](src/ui/components/v4/MetricDagStudioPanel.tsx)、[`SystemDagStudioPanel.tsx`](src/ui/components/v4/SystemDagStudioPanel.tsx)、[`V4TablePivotPreview.tsx`](src/ui/components/v4/V4TablePivotPreview.tsx)。
- **实测验证（2026-11-30）**：
  - `npx tsc --noEmit`：通过（exit code 0）。
  - `npm run build:ui`：Vite 生产构建通过（`2841 modules transformed`，耗时 `11.86s`）。
  - `npx tsx --test tests/ui-e2e.test.ts`：1/1 通过（0 fail）。

---

## V5-F1 接入 M0/M1 后端切片：schema 4.2.0 + 异步 ingest/jobs/summary（已完成 ✅）

- **完成时间**：2026-11-30 17:55
- **实现范围**：
  - **M0 契约与迁移**：
    - 新增 [`src/v5/f1-bridge-types.ts`](src/v5/f1-bridge-types.ts)：`F1TaskContext` / `F1EvalBinding` / `F1RunIngestRequest` / `CsvHealthReport` / `F1EvalSummaryLink` / `F1RoundCompareResult` 与轻量运行时规范化。
    - 新增 [`src/v5/f1-path-policy.ts`](src/v5/f1-path-policy.ts)：allowlist + realpath 校验、`EventExport_CSV` 嵌套探测、多候选歧义与文件数/大小上限。
    - [`src/adapters/legacy-migrator.ts`](src/adapters/legacy-migrator.ts)：拆分 `SCHEMA_V41` / `SCHEMA_V42`，修复 4.1 块提前写最新版本戳的隐患；新增 4.2 分段迁移（自动备份 + 事务），创建 `f1_task_bindings`、`f1_task_links`、`f1_ingest_jobs`、`v4_eval_feedback` 与索引，`ALTER TABLE v4_eval_results ADD COLUMN summary_v2_json`。
    - [`src/adapters/sqlite-store.ts`](src/adapters/sqlite-store.ts)：新增 F1 binding / 1:N links（partial unique `is_latest`）/ ingest job / feedback / summary 缓存 CRUD；保留迁移备份路径。
    - [`docs/schema-4.2.0-f1-bridge.sql`](docs/schema-4.2.0-f1-bridge.sql)：DDL 草案与 schema 代码保持同源字段。
  - **M1 接入与摘要**：
    - 新增 [`src/v5/csv-health.ts`](src/v5/csv-health.ts)：复用同一次 `parseCsvDirectoryToSituation` 的 `tableCounts`/BOM，按 catalog gating 输出缺失表与 D6 疑似提示，不二次扫描。
    - 新增 [`src/v5/summary-builder.ts`](src/v5/summary-builder.ts)：确定性 `EvalSummaryV2`（KPI/维度棒图/雷达/结论/证据时间线），benchmark 优先级 `system.baselineScores` → 上一轮 → 空数组，禁止默认分。
    - 新增 [`src/v5/v5-service.ts`](src/v5/v5-service.ts) 与 [`src/v5/v5-routes.ts`](src/v5/v5-routes.ts)：`POST /api/v5/ingest/run`（202 + jobId，幂等/409）、`GET /api/v5/jobs/:jobId`、`GET /api/v5/tasks/:taskId/rounds/:roundId/summary`（含 202 evaluating）、`POST /api/v5/tasks/:taskId/compare-rounds`（版本/图/阵营可比性守卫）、`GET /api/v5/health`。
    - [`src/server.ts`](src/server.ts)：挂载 `/api/v5/*` 并在 app 返回对象暴露 `v5Service`。
    - 新增 [`tests/v5-f1-bridge.test.ts`](tests/v5-f1-bridge.test.ts)：迁移、路径安全、体检、store CRUD、摘要构建、summary/compare 守卫、HTTP 异步 ingest 幂等共 8 个测试。
- **实测验证（2026-11-30）**：
  - `npm --prefix eval-service run typecheck`：通过（exit code 0）。
  - `node --test --test-isolation=none tests/v5-f1-bridge.test.ts`：**8/8 通过（0 fail）**。
  - `node --test --test-isolation=none` + 迁移用例名过滤 `tests/v4-storage-and-mc.test.ts`：5/5 通过（第 6 个用例依赖 Python 进程，本机沙箱 spawn 受限）。
  - `node --test --test-isolation=none tests/v4-sqlite-store.test.ts`：3/3 通过。
  - 说明：本机 DSH 沙箱禁止 `tsx`/`node --test` 子进程与 piped stdio，`npm test`（`tsx --test`）无法在沙箱内完整执行；上述用例改用 Node 24 原生 type stripping + `--test-isolation=none` 在同进程运行。Python 算子/浏览器 E2E 类用例仍受沙箱 spawn 限制，非本次改动引入。
- **已知边界（待 M2/M3/M4 补齐）**：
  - 未实现 `POST /api/v5/ingest/batch`（Study 批量建组）、`archive-scan`、`live_push` 实时协议、`eval_alarm` 通道、F1 proxy 侧 `eval-bridge/eval-paths` 与 StatBoard 状态机。
  - 自动评估依赖体系已有 `metricGraphId`；缺失时 job 标记 `degraded` 并给出 warning，不伪造分数。
  - `TacticalFeedbackPayload` 持久化表已建，但反馈生成/跨轮注入与 `v4_eval_feedback` 写入仍属 M3。

---

## V5-F1 M1 补齐：批跑 Study 建组与 archive-scan（已完成 ✅）

- **完成时间**：2026-11-30 19:25
- **核心改动**：
  - [`src/v5/f1-bridge-types.ts`](src/v5/f1-bridge-types.ts)：新增 `F1BatchIngestRequest`、`F1ArchiveEntry`，以及 `normalizeBatchIngestRequest` / `normalizeArchiveEntries` / `archiveEntryToRunRequest`。
  - [`src/v5/v5-service.ts`](src/v5/v5-service.ts)：
    - `ingestBatch`：202 + jobId；按 `task+round+batch-cases` 幂等；`payload` 变化 409。
    - `runBatchJob`：逐 case 做 allowlist/realpath 校验 → 绑定 → `saveV4Study` → `startStudyBatchJob` → 轮询 `getStudyBatchJob` 进度；任一 case 路径非法快速失败，不建 Study。
    - `archiveScan`：只消费 proxy 清单（`entries`），不扫盘；支持 `dryRun` 返回 `would=create/skip/invalid`，真实执行复用 `ingestRun` 幂等。
  - [`src/v5/v5-routes.ts`](src/v5/v5-routes.ts)：挂载 `POST /api/v5/ingest/batch`、`POST /api/v5/ingest/archive-scan`。
  - [`tests/v5-f1-bridge.test.ts`](tests/v5-f1-bridge.test.ts)：新增 batch 越界快速失败与 archive-scan dryRun 断言。
- **实测验证（2026-11-30）**：
  - `npm --prefix eval-service run typecheck`：通过（exit code 0）。
  - `node --test --test-isolation=none tests/v5-f1-bridge.test.ts`：**8/8 通过（0 fail）**。
- **已知边界**：`runBatchJob` 的进度轮询在进程重启后不会自动恢复（job 会停留在 evaluating）；M4 需补持久化恢复/取消。

---

## V5-F1 M2：live_push 实时会话与 NDJSON 入口（已完成 ✅）

- **完成时间**：2026-11-30 19:45
- **核心改动**：
  - [`src/realtime/monitor.ts`](src/realtime/monitor.ts)：
    - `ActiveRealtimeSession` 增加 `mode/liveSessionId/taskId/roundId/serverId/expiresAt/maxFrames/maxFrameBytes/totalFrames/framesReceived/framesApplied/framesDropped/truncated`。
    - 新增 `createLiveSession` / `getLiveSession` / `heartbeatLiveSession` / `pushLiveFrame` / `finishLiveSession`，默认 `idleTtl=120s`、`maxSessions=8`、`maxFrames=200k`；live 模式使用 200 帧环形缓冲，不再无限 `s.lines.push`。
    - 新增 `LiveSessionError`（404/410/413/429 语义）与 30s 过期清扫。
    - 新增 `pushLiveAlarms`：`F1_ALARM_PUSH_ENABLED=1` 时把 `severity=major` 卡片 POST 到 `F1_PROXY_URL/api/eval-alarms`，3 次退避，失败仅日志。
  - 新增 [`src/realtime/live-sessions-route.ts`](src/realtime/live-sessions-route.ts)：`POST/GET /api/realtime/live-sessions`、`heartbeat`、`finish`、`frames`；NDJSON 流式逐行解析，单行超限 413、坏行跳过计数、单请求 >100 帧 429。
  - [`src/server.ts`](src/server.ts)：在 `/api/realtime/*` 前挂载 live-sessions 路由。
  - [`tests/v5-f1-bridge.test.ts`](tests/v5-f1-bridge.test.ts)：新增 live_push 测试（NDJSON 帧、坏行、心跳、finish 后 410、超帧 413、会话不存在 404）。
- **实测验证（2026-11-30）**：
  - `npm --prefix eval-service run typecheck`：通过（exit code 0）。
  - `node --test --test-isolation=none tests/v5-f1-bridge.test.ts`：**9/9 通过（0 fail）**。
- **已知边界**：
  - proxy 侧 `/api/eval-alarms` 接收端尚未实现，`F1_ALARM_PUSH_ENABLED` 默认 `0`，当前不会实际推送。
  - live 会话在进程重启后不恢复；过期会话保留在内存用于状态查询，后续需加 LRU/清理。

---

## V5-F1 M3（eval 侧）：反馈持久化与 D6 可比性守卫（已完成 ✅）

- **完成时间**：2026-11-30 20:05
- **核心改动**：
  - 新增 [`src/v5/feedback-builder.ts`](src/v5/feedback-builder.ts)：从 `EvaluationDagOutput + EvaluationSystemDag + SituationModel` 确定性生成 `TacticalFeedbackPayload`（弱项诊断、directives、doctrine patches，零 LLM）。
  - [`src/v5/v5-service.ts`](src/v5/v5-service.ts)：单局自动评估成功后写入 `v4_eval_feedback` 并登记 `feedback` 链接；`summary` 自动返回 `tacticalFeedback`。
  - `compare-rounds` 新增 `coverage_changed` 守卫：比较两轮 run link 的 `missingRecommendedTables + d6SuspectedMissing`，覆盖度变化时 `comparable:false`。
  - [`tests/v5-f1-bridge.test.ts`](tests/v5-f1-bridge.test.ts)：新增反馈构建单测，并在 compare 用例中断言 `coverage_changed`。
- **实测验证（2026-11-30）**：
  - `npm --prefix eval-service run typecheck`：通过（exit code 0）。
  - `node --test --test-isolation=none tests/v5-f1-bridge.test.ts`：**10/10 通过（0 fail）**。
- **已知边界**：proxy 侧 `eval.*` 工具、`StatBoard` 状态机与跨轮服务端注入仍待下一批（会触及 `demo-ui/`，需按施工边界单独授权）。

---

## V5-F1（F1 proxy 侧）：eval-paths / eval-bridge / eval-alarms 接入层（已完成 ✅）

- **完成时间**：2026-11-30 20:20
- **核心改动（`demo-ui/proxy/`，按 V5 方案 §1 边界仅新增薄适配层）**：
  - [`eval-paths.mjs`](../demo-ui/proxy/eval-paths.mjs)：与 eval 侧同算法的 `resolveF1CsvDir`（allowlist/realpath/嵌套 `EventExport_CSV`/歧义/上限）。
  - [`eval-bridge.mjs`](../demo-ui/proxy/eval-bridge.mjs)：eval-service HTTP 客户端（2s 健康缓存、3s 超时、`X-Eval-Token`、ingest/job/summary/compare/archive/体系列表，失败返回结构化错误不抛出）。
  - [`eval-alarms.mjs`](../demo-ui/proxy/eval-alarms.mjs)：独立 `eval_alarm` 通道（按 cardId 去重、按 runId 限流、jsonl 持久化、ack/action 状态）。
  - [`server.mjs`](../demo-ui/proxy/server.mjs)：新增 `/api/eval/status`、`/api/eval/summary`、`/api/eval/systems`、`/api/eval/compare-rounds`、`/api/eval/ingest-run|batch`、`/api/eval/archive-scan`、`/api/eval/jobs/:id`；新增 `/api/eval-alarms`（POST/GET/ack/action）。
  - `action=pause_simulation`：校验 `guardLeaseGate('simulation.stop', sessionId)` → `guardSlotOf` → `invokeBridge('simulation.stop')` → `guardOnStop`/`cancelRunWatcher` 写审计；非租约持有者 409，桥失败 502。
  - 新增 [`eval-paths.test.mjs`](../demo-ui/proxy/eval-paths.test.mjs)、[`eval-alarms.test.mjs`](../demo-ui/proxy/eval-alarms.test.mjs)。
- **实测验证（2026-11-30）**：
  - `node --check`：`server.mjs` / `eval-bridge.mjs` / `eval-alarms.mjs` / `eval-paths.mjs` 全部通过。
  - `node --test --test-isolation=none eval-paths.test.mjs eval-alarms.test.mjs`：**2/2 通过（0 fail）**。
- **已知边界**：`run-watcher` 完局自动 ingest、`bs-listener` 实时推流、`eval.*` 工具、StatBoard 状态机与跨轮注入尚未接线（下一批）。

---

## V5-F1（F1 旁路）：完局自动 ingest 与 BS 帧 live_push（已完成 ✅）

- **完成时间**：2026-11-30 20:40
- **核心改动（`demo-ui/proxy/`）**：
  - 新增 [`eval-ingest-hook.mjs`](../demo-ui/proxy/eval-ingest-hook.mjs)：终态 facts 取 `exportDirRef/csvDir` → `eval-paths` 解析 → `readManifest().evalBinding` 组装 taskContext → `ingestRun`；按 `taskId:roundId:runId` 去重，离线/无导出目录只跳过不阻塞。
  - [`run-watcher.mjs`](../demo-ui/proxy/run-watcher.mjs)：从 `simulation.status` 提取 `export_dir_ref/csv_dir` 并入 facts；`recordTerminalFact` 后 fire-and-forget 调 `notifyEvalTerminal`。
  - 新增 [`eval-live-push.mjs`](../demo-ui/proxy/eval-live-push.mjs)：按任务复用 live session；普通帧 `everyN` 抽样、事件卡帧必推、队列上限 32、满队丢普通帧；30s 心跳；失败丢批次不反压。
  - [`eval-bridge.mjs`](../demo-ui/proxy/eval-bridge.mjs)：新增 live-session create/frames/heartbeat/finish 客户端（NDJSON）。
  - [`bs-listener.mjs`](../demo-ui/proxy/bs-listener.mjs)：新增 `setBsEvalLiveSink` 只读旁路；`emitFrame` 把 `(taskId, record, cards)` 交给旁路，异常不打断监听主链。
  - [`server.mjs`](../demo-ui/proxy/server.mjs)：启动时注册 `setBsEvalLiveSink(handleBsFrameForEval)`；默认 `F1_LIVE_PUSH_ENABLED` 未开启时为零开销。
- **实测验证（2026-11-30）**：
  - `node --check`：server / bs-listener / eval-live-push / eval-ingest-hook / eval-bridge 全部通过。
  - `node --test --test-isolation=none bs-listener.test.mjs`：**14/14 通过**。
  - `node --test --test-isolation=none run-watcher-recover.test.mjs`：**5/5 通过**。
- **已知边界**：offline outbox 尚未落盘（当前只 warn 跳过）；`F1_LIVE_PUSH_ENABLED` 默认关闭，需在 M4 联调后开启。

---

## V5-F1（F1 前端/工具）：eval.* 工具、StatBoard 状态机与跨轮注入（已完成 ✅）

- **完成时间**：2026-11-30 21:05
- **核心改动（`demo-ui/`）**：
  - [`tools.mjs`](../demo-ui/proxy/tools.mjs)：登记 6 个 `eval.*` 工具（全部 `mutating:false`/READ），新增 `EVAL_TOOL_STAGES` 分阶段白名单；③段物理禁用，②段仅 list/bind/draft，④段全部；续办白名单加入 `eval.get_summary/compare_rounds`。
  - [`eval-bridge.mjs`](../demo-ui/proxy/eval-bridge.mjs)：新增 `draftEvalSystemNL`。
  - [`server.mjs`](../demo-ui/proxy/server.mjs)：`executeToolInner` 接入 `eval.*` 执行（不进入 guard 租约）；`POST /api/conversations/rounds` 支持 `includeEvalFeedback`，由服务端拉取上一轮 `tacticalFeedback`，裁剪为 ≤8 条 / ≤4KB 写入新轮 `manifest.continuationContext`；①段系统提示以 fenced JSON + 数据参考声明注入。
  - [`App.tsx`](../demo-ui/src/App.tsx)/[`conversation.ts`](../demo-ui/src/lib/conversation.ts)：新建轮次时确认是否带入上一轮反馈。
  - 新增 [`useEvalSummary.ts`](../demo-ui/src/hooks/useEvalSummary.ts)：loading/evaluating/not_ready/offline/error 状态机，202 自动 2.5s 轮询，abort 清理。
  - [`StatBoard.tsx`](../demo-ui/src/components/StatBoard.tsx)：live 模式移除静态假数据，渲染真实 KPI/维度/雷达/结论/体检徽章/深链；离线明确提示；保留 `live=false` 演示模式。
  - [`StagePanel.tsx`](../demo-ui/src/components/StagePanel.tsx)：向 StatBoard 传入 taskId/roundId/proxyUrl。
  - 新增 [`eval-tools.test.mjs`](../demo-ui/proxy/eval-tools.test.mjs)：工具注册、阶段门、续办白名单断言。
- **实测验证（2026-11-30）**：
  - `node --check`：server/tools/eval-bridge 通过。
  - `node --test --test-isolation=none eval-tools.test.mjs`：**1/1 通过**。
  - `node --test --test-isolation=none tools.test.mjs`：**21/21 通过**。
  - `demo-ui` 未安装 `node_modules`，无法在沙箱内执行 `tsc -b` / Vite 构建；TS 改动待有依赖环境补验。
- **已知边界**：`demo-ui` 未安装 `node_modules`，无法在沙箱内执行 `tsc -b`/Vite 构建，TS 改动仅经 esbuild 语法校验；offline outbox 仍待 M4。

---

## V5-F1 M4：offline outbox 与历史导出索引（已完成 ✅）

- **完成时间**：2026-11-30 21:25
- **核心改动（`demo-ui/proxy/`）**：
  - 新增 [`eval-outbox.mjs`](../demo-ui/proxy/eval-outbox.mjs)：离线 ingest 按 `identityKey` 去重落盘 `eval-outbox.jsonl`；`replayEvalOutbox` 在健康恢复后重放，成功/409 出队、离线保持 pending。
  - [`eval-ingest-hook.mjs`](../demo-ui/proxy/eval-ingest-hook.mjs)：离线或 `eval_service_offline` 时自动入 outbox。
  - 新增 [`export-index.mjs`](../demo-ui/proxy/export-index.mjs)：只扫 `PANEL_DATA_ROOT/<task>/round-*/阶段0x`，从 tool-calls/events/messages 提取 `run_id`/`export_dir_ref`，可选经 `F1_EVENT_EXPORT_ROOT` 解析为 `csvDir`。
  - [`server.mjs`](../demo-ui/proxy/server.mjs)：新增 `GET /api/f1/export-index`、`GET /api/eval/outbox`、`POST /api/eval/outbox/replay`。
  - 新增 [`eval-outbox.test.mjs`](../demo-ui/proxy/eval-outbox.test.mjs)、[`export-index.test.mjs`](../demo-ui/proxy/export-index.test.mjs)。
  - 新增 `recoverInterruptedJobs`：服务重启把未终态 `f1_ingest_jobs` 标记为 `failed/f1_job_interrupted`，避免永久 evaluating。
  - `archive-scan` 真实执行用例：非 dryRun 建 job 并轮询到 done/degraded。
  - 新增 [`eval-bridge-integration.test.mjs`](../demo-ui/proxy/eval-bridge-integration.test.mjs)：真实起 eval-service HTTP，验证 proxy `checkEvalHealth → ingestRun → getEvalJob → getEvalSummary` 契约闭环。
  - 新增 [`eval-routes.test.mjs`](../demo-ui/proxy/eval-routes.test.mjs)：真实 proxy `createApp()` HTTP，验证 `/api/eval/status|summary`、`/api/eval-alarms` 创建/列表/ack、`/api/f1/export-index` 路由接线。
  - 新增 [`tests/v5-f1-ui-e2e.test.ts`](tests/v5-f1-ui-e2e.test.ts)：本地 Edge + 真实 `demo-ui/dist` + 真实 proxy `createApp()` + mock eval-service；从任务概览进入监控，点④段，断言真实 StatBoard 摘要（KPI/维度/结论/深链）且无页面异常。
  - `tests/v5-f1-bridge.test.ts` 增加 90 帧 compact-frame 9Hz 烟测（单请求 90 帧，<10s，无 429）。
- **实测验证（2026-11-30）**：
  - `npm --prefix eval-service run typecheck`：通过。
  - `node --test --test-isolation=none tests/v5-f1-bridge.test.ts`：**11/11 通过**。
  - `node --check server.mjs / export-index.mjs / eval-outbox.mjs / eval-ingest-hook.mjs`：通过。
  - `node --test --test-isolation=none eval-outbox.test.mjs export-index.test.mjs`：**3/3 通过**（含 online replay 出队）。
  - `node --test --test-isolation=none eval-bridge-integration.test.mjs`：**1/1 通过**。
  - `node --test --test-isolation=none eval-routes.test.mjs`：**1/1 通过**。
- **已知边界**：Playwright 浏览器端到端未执行（沙箱禁止 esbuild/browser spawn）；9Hz 压测未执行；`archive-scan` 真实归档目录联调待有数据环境补验。

### 补充：全量构建与回归（2026-11-30 21:55）

- 在 workspace 内 `npm --prefix demo-ui install --ignore-scripts --cache .artifacts/npm-cache` 安装 194 个依赖（未改锁文件）。
- `demo-ui/node_modules/.bin/tsc -b`：**通过（exit 0）**。
- `npm --prefix demo-ui run build`（TEMP 指向 workspace）：**通过**，1994 modules，`dist/index.html + assets` 正常产出。
- `npm --prefix demo-ui run test:panel`：**222/222 通过**。
- `npm --prefix eval-service test`（全量 172 项，含 V5 UI E2E）：**170/172 通过**；2 项失败为本机环境差异：
  1. `python-worker.test.ts` 断言 Python `3.10.x`，本机为 `3.12.10`；
  2. `v4-operators-mission-combat-cost.test.ts` 的 `DatetimeArray`/pandas dtype 兼容差异。
- `node --test --test-isolation=none tests/v5-f1-ui-e2e.test.ts`：**1/1 通过**（本地 Edge 无头浏览器）。
- 9Hz 烟测：90 个 compact frame 单请求处理耗时 ~0.37s，无背压（0.8MB 真实帧吞吐仍未压测）。
- `docx`/浏览器 Playwright 端到端：仍未执行；`archive-scan` 真实归档目录联调待补。

---

## V5-F1 验收修复与收口闭环（已完成 ✅）

- **完成时间**：2026-11-30 20:55
- **修复与完善内容**：
  1. **修复 E2E 测试 TypeScript 类型报错**：[`tests/v5-f1-ui-e2e.test.ts`](tests/v5-f1-ui-e2e.test.ts) 补齐 `AddressInfo` 窄化、数组/参数类型注解及代理动态导入类型注解，消除 9 处 `tsc --noEmit` 报错。
  2. **评估中台 URL 深链定位与 F1-AI 归档同步**：
     - [`src/ui/App.tsx`](src/ui/App.tsx) 与 [`src/ui/components/cockpit/UnifiedCockpitView.tsx`](src/ui/components/cockpit/UnifiedCockpitView.tsx)：解析 `window.location.search` 中的 `tab`、`runId`、`evalId`、`studyId`，支持从 F1-AI `StatBoard` 深链直达对应页签与评估档案。
     - [`src/v5/v5-routes.ts`](src/v5/v5-routes.ts)、[`src/ui/api.ts`](src/ui/api.ts) 与 [`src/ui/components/DataExplorerView.tsx`](src/ui/components/DataExplorerView.tsx)：新增 `POST /api/v5/ingest/sync-from-f1`（从 `F1_PROXY_URL/api/f1/export-index` 拉取索引并执行幂等 `archiveScan`），并在「推演数据」工作台提供「同步 F1-AI 归档」按钮。
  3. **`demo-ui` 独立 `eval_alarm` 告警横幅与暂停闭环**：新增 [`demo-ui/src/hooks/useEvalAlarms.ts`](../demo-ui/src/hooks/useEvalAlarms.ts) 与 [`demo-ui/src/components/EvalAlarmBanner.tsx`](../demo-ui/src/components/EvalAlarmBanner.tsx)，并在 [`demo-ui/src/pages/FullPage.tsx`](../demo-ui/src/pages/FullPage.tsx) 挂载，支持轮询未确认 Q-109 告警、跳转实时研判深链、「继续观察」以及校验租约后的「确认暂停推演」。
  4. **④段 `stats_done` 自动批跑 Study 钩子**：[`demo-ui/proxy/stats.mjs`](../demo-ui/proxy/stats.mjs) 在 `registerDetachedStatsJob` 记录规范化 `producedPaths`；[`demo-ui/proxy/eval-ingest-hook.mjs`](../demo-ui/proxy/eval-ingest-hook.mjs) 新增 `notifyEvalBatchDone` 并在 [`demo-ui/proxy/server.mjs`](../demo-ui/proxy/server.mjs) 的 `stats_done` 续办入口自动触发 `ingestBatch`。
- **实测验证（2026-11-30）**：
  - `npm --prefix eval-service run typecheck`：通过（0 errors）。
  - `npm --prefix eval-service run build:ui`：通过（`2841 modules transformed`）。
  - `npm --prefix demo-ui run build`（`tsc -b && vite build`）：通过（`1996 modules transformed`）。
  - `node --test --test-isolation=none eval-service/tests/v5-f1-bridge.test.ts`：**12/12 通过**。
  - `npx --prefix eval-service tsx --test eval-service/tests/v5-f1-ui-e2e.test.ts`：**1/1 通过**。
  - `node --test demo-ui/proxy/eval-*.test.mjs demo-ui/proxy/tools.test.mjs demo-ui/proxy/bs-listener.test.mjs`：**42/42 通过**。
