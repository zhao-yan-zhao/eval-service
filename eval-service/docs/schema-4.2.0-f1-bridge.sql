-- =============================================================================
-- eval-service schema 4.2.0 — F1-AI 双向桥接（草案）
-- -----------------------------------------------------------------------------
-- 目标库：eval-service/data/eval.db（SQLite, node:sqlite DatabaseSync）
-- 基线：4.1.0
-- 用法：由 legacy-migrator.ensureV42TablesAndIndexes(db) 在已开启的事务内逐条执行；
--       本文件是 DDL 草案/审阅用，不直接用于生产手工执行。
-- 注意：
--   1) 必须先执行 4.1 升级块并把 schema_version 写为 '4.1.0'，
--      再执行本文件，最后写 '4.2.0'；否则 4.1 块可能提前把版本写成 4.2.0。
--   2) 本文件不包含 BEGIN/COMMIT：调用方负责事务边界。
--   3) 末尾 ALTER TABLE 在列已存在时会抛错，调用方需单独 try/catch 执行。
--   4) 所有时间字段为 ISO-8601 UTC 字符串（应用层写入）。
--   5) identity_key 由应用层生成，避免 SQLite 表达式索引在 ON CONFLICT 中的限制。
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1) F1 任务/轮次绑定（②段 systemId/focusSide 与 ①②段上下文快照）
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS f1_task_bindings (
  source_instance      TEXT    NOT NULL DEFAULT 'local',
  task_id              TEXT    NOT NULL,
  round_id             TEXT    NOT NULL,
  round_number         INTEGER NOT NULL DEFAULT 1,
  base_round_id        TEXT,
  task_name            TEXT,
  stage                INTEGER,
  session_id           TEXT,
  conversation_id      TEXT,
  goal_text            TEXT,
  criteria_json        TEXT,
  experiment_vars_json TEXT,
  system_id            TEXT,
  system_version       TEXT,
  focus_side           TEXT,
  scenario_path        TEXT,
  scenario_name        TEXT,
  bound_by             TEXT,
  bound_at             TEXT,
  created_at           TEXT    NOT NULL,
  updated_at           TEXT    NOT NULL,
  PRIMARY KEY (source_instance, task_id, round_id)
);

CREATE INDEX IF NOT EXISTS idx_f1_bindings_system
  ON f1_task_bindings (system_id, updated_at DESC);

CREATE INDEX IF NOT EXISTS idx_f1_bindings_updated
  ON f1_task_bindings (updated_at DESC);

-- -----------------------------------------------------------------------------
-- 2) 1:N 链接表（run / evaluation / study / feedback / archive）
--    identity_key = sourceInstance|taskId|roundId|linkKind|runId|evalId|studyId
--    is_latest=1 表示该 (task,round,link_kind) 的最新一条；
--    写入 newer 记录时，应用层需在同一事务内把旧记录置 0。
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS f1_task_links (
  identity_key       TEXT    PRIMARY KEY,
  source_instance    TEXT    NOT NULL,
  task_id            TEXT    NOT NULL,
  round_id           TEXT    NOT NULL,
  round_number       INTEGER,
  run_id             TEXT,
  eval_id            TEXT,
  study_id           TEXT,
  link_kind          TEXT    NOT NULL
                     CHECK (link_kind IN ('run','evaluation','study','feedback','archive','latest_summary')),
  system_id          TEXT,
  system_version     TEXT,
  focus_side         TEXT,
  is_latest          INTEGER NOT NULL DEFAULT 0 CHECK (is_latest IN (0,1)),
  health_report_json TEXT,
  feedback_json      TEXT,
  created_at         TEXT    NOT NULL,
  updated_at         TEXT    NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_f1_links_task_round
  ON f1_task_links (source_instance, task_id, round_id, link_kind, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_f1_links_run
  ON f1_task_links (run_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_f1_links_eval
  ON f1_task_links (eval_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_f1_links_study
  ON f1_task_links (study_id, created_at DESC);

-- 每个 (source_instance, task_id, round_id, link_kind) 最多一条 latest
CREATE UNIQUE INDEX IF NOT EXISTS uq_f1_links_latest
  ON f1_task_links (source_instance, task_id, round_id, link_kind)
  WHERE is_latest = 1;

-- -----------------------------------------------------------------------------
-- 3) 异步 ingest job（重启后可查询/恢复；进度与错误可见）
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS f1_ingest_jobs (
  job_id             TEXT    PRIMARY KEY,
  identity_key       TEXT    NOT NULL,
  source_instance    TEXT    NOT NULL,
  task_id            TEXT    NOT NULL,
  round_id           TEXT    NOT NULL,
  run_id             TEXT,
  status             TEXT    NOT NULL
                     CHECK (status IN ('queued','ingesting','health_checking','binding',
                                       'evaluating','feedback','done','degraded',
                                       'failed','canceled')),
  stage              TEXT    NOT NULL,
  progress           REAL    NOT NULL DEFAULT 0 CHECK (progress >= 0 AND progress <= 1),
  eval_id            TEXT,
  study_id           TEXT,
  health_report_json TEXT,
  warnings_json      TEXT,
  error_code         TEXT,
  error_message      TEXT,
  payload_hash       TEXT,
  created_at         TEXT    NOT NULL,
  updated_at         TEXT    NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_f1_jobs_identity
  ON f1_ingest_jobs (identity_key, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_f1_jobs_status
  ON f1_ingest_jobs (status, updated_at DESC);

CREATE INDEX IF NOT EXISTS idx_f1_jobs_task
  ON f1_ingest_jobs (source_instance, task_id, round_id, updated_at DESC);

-- -----------------------------------------------------------------------------
-- 4) TacticalFeedbackPayload 持久化（1:1 评估）
--    说明：SQLite 默认未开启 foreign_keys，删除评估时由应用层同步删除本表行。
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS v4_eval_feedback (
  eval_id       TEXT PRIMARY KEY,
  feedback_json TEXT NOT NULL,
  created_at    TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_v4_eval_feedback_created
  ON v4_eval_feedback (created_at DESC);

-- -----------------------------------------------------------------------------
-- 5) 可选：评估摘要缓存（避免 summary 请求重复构建）
--    已存在时由应用层 try/catch 跳过。
-- -----------------------------------------------------------------------------
-- 注意：列已存在时此处会抛错，应用层需 try/catch 单独执行。
ALTER TABLE v4_eval_results ADD COLUMN summary_v2_json TEXT;

-- =============================================================================
-- 附：清理（由应用层定时执行，不在迁移事务内）
--   DELETE FROM f1_ingest_jobs
--    WHERE updated_at < datetime('now', '-30 days');
--   -- 或每 task 保留最近 500 条：
--   DELETE FROM f1_ingest_jobs
--    WHERE job_id IN (
--      SELECT job_id FROM (
--        SELECT job_id,
--               ROW_NUMBER() OVER (PARTITION BY source_instance, task_id
--                                  ORDER BY updated_at DESC) AS rn
--          FROM f1_ingest_jobs
--      ) WHERE rn > 500
--    );
-- =============================================================================
