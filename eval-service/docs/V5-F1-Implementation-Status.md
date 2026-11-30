# V5-F1 接入实现状态（M0/M1 后端切片）

> 对应方案：[`V5-F1-Integration-Architecture-Plan.md`](V5-F1-Integration-Architecture-Plan.md)
> 更新：2026-11-30；范围仅 `eval-service` 后端，**proxy / StatBoard / 实时 / 告警尚未实现**。

## 已实现

### Schema 4.2.0

- `SCHEMA_V41 = 4.1.0`、`SCHEMA_V42 = 4.2.0` 分段迁移；4.1 块不再提前写最新版本戳。
- 新表：`f1_task_bindings`、`f1_task_links`（1:N + `is_latest` 部分唯一索引）、`f1_ingest_jobs`、`v4_eval_feedback`。
- `v4_eval_results` 新增 `summary_v2_json`。
- 4.1 → 4.2 自动备份：`<db>.4.1.0-to-4.2.0-<ts>.bak`。
- DDL 草案：[`schema-4.2.0-f1-bridge.sql`](schema-4.2.0-f1-bridge.sql)。

### HTTP（挂载于 `server.ts`）

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/v5/health` | 服务/DB/契约版本与 allowlist 摘要 |
| POST | `/api/v5/ingest/run` | 202 + `jobId`；同 identity+payload 幂等 200；payload 变化 409 |
| POST | `/api/v5/ingest/batch` | 202 + `jobId`；逐 case 路径校验 → `v4_studies` 建组 → `startStudyBatchJob` |
| POST | `/api/v5/ingest/archive-scan` | 消费 proxy 清单；`dryRun` 返回 would=create/skip/invalid |
| POST | `/api/realtime/live-sessions` | 创建/幂等复用 live_push 会话（TTL/上限） |
| POST | `/api/realtime/live-sessions/:id/frames` | NDJSON 逐行；413 超帧 / 429 背压 / 坏行计数 |
| POST | `/api/realtime/live-sessions/:id/heartbeat` | 续期 |
| POST | `/api/realtime/live-sessions/:id/finish` | 幂等结束，保留卡片 |
| GET | `/api/v5/jobs/:jobId` | `status/stage/progress/health/warnings/error` |
| GET | `/api/v5/tasks/:taskId/rounds/:roundId/summary` | `F1EvalSummaryLink`；无评估 404；评估中 202 |
| POST | `/api/v5/tasks/:taskId/compare-rounds` | 版本/图/阵营/覆盖度可比性守卫 + 维度差分 |

### 运行时行为

- ingest job 状态机：`queued → ingesting → health_checking → binding → evaluating → feedback → done/degraded/failed/canceled`。
- CSV 体检复用同一次 `parseCsvDirectoryToSituation` 的 `tableCounts/bomCountDetected`；按 catalog `IsExportExperimentEvaluation` gating 生成缺失表提示。
- 自动评估仅在 `systemId` 存在、`auto !== false`、`focusSide` 在实测 Sides 中时执行；失败只降级为 warning，不把 job 打成 failed。
- 摘要构建零 LLM：KPI/维度棒图/雷达/结论/证据时间线均由 `EvaluationDagOutput` 确定性映射；`benchmark` 无基线时为空数组。

## 环境变量

| 变量 | 默认 | 说明 |
|---|---|---|
| `F1_EVENT_EXPORT_ROOT` | 空 | CSV 根（与 allowlist 二选一/并用） |
| `F1_EVENT_EXPORT_ALLOWLIST` | 空 | 分号/逗号分隔可信根；eval 侧复验 |
| `EVAL_SERVICE_PUBLIC_URL` | `http://127.0.0.1:${PORT}` | summary 深链基地址 |
| `F1_LIVE_IDLE_TTL_MS` | `120000` | live 会话空闲过期 |
| `F1_LIVE_MAX_SESSIONS` | `8` | live 会话上限 |
| `F1_LIVE_MAX_FRAMES` | `200000` | 单会话帧上限 |
| `F1_ALARM_PUSH_ENABLED` | `0` | Q-109 告警推送开关 |
| `F1_PROXY_URL` | `http://127.0.0.1:7177` | 告警推送目标 |
| `HOST` / `PORT` | `127.0.0.1` / `7280` | 现有 |

## F1 proxy（2026-11-30 已接入）

- `eval-paths.mjs` / `eval-bridge.mjs` / `eval-alarms.mjs` / `eval-outbox.mjs` / `export-index.mjs` 已落在 `demo-ui/proxy/`。
- 新路由：`/api/eval/status|summary|systems|compare-rounds|ingest-run|ingest-batch|archive-scan|jobs/:id|outbox[/replay]`、`/api/eval-alarms/*`、`/api/f1/export-index`。
- `run-watcher` 完局自动 ingest（离线落 outbox）；`bs-listener` live sink 抽样推流；`eval.*` 工具 6 个（阶段门 + 续办白名单）；StatBoard 状态机 + 跨轮注入。
- 真实 HTTP 集成用例：`demo-ui/proxy/eval-bridge-integration.test.mjs`（health → ingest → job → summary → archive dryRun）。

## 待办（M4 收尾）

- Playwright 浏览器端到端与 9Hz 压测（当前环境无 `demo-ui/node_modules`/浏览器）。
- `archive-scan` 真实归档目录联调（当前仅 fixture/sample CSV）。
- Q-109 告警推送联调（`F1_ALARM_PUSH_ENABLED=1` + 真实 major 卡片）。

## 已知限制

- 本机 DSH 沙箱禁止 `tsx` 子进程与 piped stdio，`npm test` 无法在沙箱内完整执行；当前用 Node 24 原生 type stripping + `--test-isolation=none` 验证。
- 自动评估要求体系具备 `metricGraphId`；缺失时 summary 不可用，job 为 `degraded`。
