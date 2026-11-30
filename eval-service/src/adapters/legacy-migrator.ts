import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';

export const SCHEMA_V41 = '4.1.0';
export const SCHEMA_V42 = '4.2.0';
export const CURRENT_SCHEMA_VERSION = SCHEMA_V42;
export const CURRENT_BUILTIN_SEED_REVISION = '2026.11.v4.1';

export const LEGACY_V2_TABLES = [
  'eval_results',
  'operator_definitions',
  'custom_operators',
  'operator_overrides',
  'indicator_definitions',
  'indicator_systems',
] as const;

const BUILTIN_SYSTEM_DAG_IDS = [
  'sys_v4_metrics_guide_full',
  'sys_v4_joint_demo',
  'sys_v4_corridor_compliance',
];

const BUILTIN_METRIC_GRAPH_IDS = [
  'mg_v4_metrics_guide_full',
  'mg_v4_joint_demo',
  'mg_v4_corridor_compliance',
];

const TEST_ARTIFACT_EFFECT_IDS = ['eff_test_metric'];
const TEST_ARTIFACT_GRAPH_IDS = ['mg_test_cockpit'];

export interface SchemaMigrationResult {
  backupPath: string | null;
  migratedOverrides: number;
  repairedPollutedRecords: number;
}

export function compareSemver(a: string, b: string): number {
  const pa = a.split('.').map((n) => Number.parseInt(n, 10) || 0);
  const pb = b.split('.').map((n) => Number.parseInt(n, 10) || 0);
  const len = Math.max(pa.length, pb.length, 3);
  for (let i = 0; i < len; i += 1) {
    const da = pa[i] ?? 0;
    const db = pb[i] ?? 0;
    if (da !== db) return da < db ? -1 : 1;
  }
  return 0;
}

function tableExists(db: DatabaseSync, tableName: string): boolean {
  try {
    const row = db
      .prepare("SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = ?")
      .get(tableName) as { ok?: number } | undefined;
    return Boolean(row?.ok);
  } catch {
    return false;
  }
}

function safeTableCount(db: DatabaseSync, sql: string): number {
  try {
    const row = db.prepare(sql).get() as { c?: number } | undefined;
    return Number(row?.c ?? 0);
  } catch {
    return 0;
  }
}

function getMetaValue(db: DatabaseSync, key: string): string | null {
  try {
    const row = db
      .prepare('SELECT value FROM store_meta WHERE key = ?')
      .get(key) as { value: string } | undefined;
    return row ? row.value : null;
  } catch {
    return null;
  }
}

function setMetaValue(db: DatabaseSync, key: string, value: string): void {
  try {
    db.prepare('INSERT OR REPLACE INTO store_meta (key, value) VALUES (?, ?)').run(key, value);
  } catch {
    // ignore
  }
}

function hasLegacyV2Data(db: DatabaseSync): boolean {
  return (
    safeTableCount(db, 'SELECT COUNT(*) AS c FROM custom_operators') > 0 ||
    safeTableCount(db, 'SELECT COUNT(*) AS c FROM operator_overrides') > 0 ||
    safeTableCount(db, 'SELECT COUNT(*) AS c FROM indicator_definitions WHERE is_builtin = 0') > 0 ||
    safeTableCount(db, 'SELECT COUNT(*) AS c FROM indicator_systems WHERE is_builtin = 0') > 0 ||
    safeTableCount(db, 'SELECT COUNT(*) AS c FROM eval_results') > 0
  );
}

export function ensureV41ColumnsAndIndexes(db: DatabaseSync): void {
  const alterStatements = [
    'ALTER TABLE v4_eval_results ADD COLUMN metric_snapshots_json TEXT',
    'ALTER TABLE simulation_runs ADD COLUMN monte_carlo_id TEXT',
    'ALTER TABLE simulation_runs ADD COLUMN mc_run INTEGER',
    'ALTER TABLE v4_eval_results ADD COLUMN batch_id TEXT',
    'ALTER TABLE v4_eval_results ADD COLUMN monte_carlo_id TEXT',
    'ALTER TABLE v4_eval_results ADD COLUMN mc_run INTEGER',
  ];
  for (const sql of alterStatements) {
    try {
      db.exec(sql);
    } catch {
      // 列已存在时静默跳过
    }
  }
  try {
    db.exec(`
      CREATE INDEX IF NOT EXISTS idx_sim_runs_mc ON simulation_runs (monte_carlo_id, mc_run);
      CREATE INDEX IF NOT EXISTS idx_v4_eval_results_batch ON v4_eval_results (batch_id, mc_run);
    `);
  } catch {
    // 容错
  }
}

export function ensureV42TablesAndIndexes(db: DatabaseSync): void {
  db.exec(`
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
    CREATE UNIQUE INDEX IF NOT EXISTS uq_f1_links_latest
      ON f1_task_links (source_instance, task_id, round_id, link_kind)
      WHERE is_latest = 1;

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

    CREATE TABLE IF NOT EXISTS v4_eval_feedback (
      eval_id       TEXT PRIMARY KEY,
      feedback_json TEXT NOT NULL,
      created_at    TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_v4_eval_feedback_created
      ON v4_eval_feedback (created_at DESC);
  `);
  try {
    db.exec('ALTER TABLE v4_eval_results ADD COLUMN summary_v2_json TEXT');
  } catch {
    // 列已存在时静默跳过（与 4.1 的 ALTER 风格一致）
  }
}


export function backupLegacyDatabaseIfNeeded(
  db: DatabaseSync,
  dbPath: string,
  existedOnDisk: boolean,
): string | null {
  if (!existedOnDisk || dbPath === ':memory:') return null;
  const currentVer = getMetaValue(db, 'schema_version');
  if (currentVer && compareSemver(currentVer, '4.0.0') >= 0) {
    return null;
  }
  if (!hasLegacyV2Data(db)) {
    return null;
  }
  try {
    db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
  } catch {
    // ignore
  }
  try {
    const now = new Date();
    const pad = (n: number, len = 2) => String(n).padStart(len, '0');
    const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}-${pad(now.getMilliseconds(), 3)}`;
    const backupPath = `${dbPath}.v2-backup-${stamp}.bak`;
    fs.copyFileSync(dbPath, backupPath);
    return backupPath;
  } catch (err) {
    console.warn('[legacy-migrator] auto-backup legacy V2 database failed:', err);
    return null;
  }
}

function backupDatabaseForSchemaUpgrade(
  db: DatabaseSync,
  dbPath: string,
  fromVersion: string | null,
  toVersion: string,
): string | null {
  if (dbPath === ':memory:') return null;
  try {
    try {
      db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
    } catch {
      // 非 WAL / 只读句柄等场景跳过 checkpoint，仍尝试文件复制
    }
    const safeFrom = (fromVersion ?? 'legacy').replace(/[^0-9A-Za-z._-]/g, '_');
    const backupPath = `${dbPath}.${safeFrom}-to-${toVersion}-${Date.now()}.bak`;
    fs.copyFileSync(dbPath, backupPath);
    return backupPath;
  } catch (err) {
    console.warn('[legacy-migrator] schema 4.2 backup failed (migration continues):', err);
    return null;
  }
}

export function runSchemaMigrations(
  db: DatabaseSync,
  dbPath: string,
  options?: { existedOnDisk?: boolean; backupPath?: string | null },
): SchemaMigrationResult {
  const result: SchemaMigrationResult = {
    backupPath: options?.backupPath ?? null,
    migratedOverrides: 0,
    repairedPollutedRecords: 0,
  };

  ensureV41ColumnsAndIndexes(db);

  const currentVer = getMetaValue(db, 'schema_version');
  const needsLegacyMigration = !currentVer || compareSemver(currentVer, '4.0.0') < 0;
  const needsV41Upgrade = !currentVer || compareSemver(currentVer, SCHEMA_V41) < 0;

  if (needsLegacyMigration) {
    const legacyCounts: Record<string, number> = {};
    for (const tbl of LEGACY_V2_TABLES) {
      if (tableExists(db, tbl)) {
        legacyCounts[tbl] = safeTableCount(db, `SELECT COUNT(*) AS c FROM ${tbl}`);
      }
    }

    if (tableExists(db, 'operator_overrides') && tableExists(db, 'v4_operators')) {
      try {
        const overrideRows = db
          .prepare('SELECT operator_id, data_json FROM operator_overrides')
          .all() as Array<{ operator_id: string; data_json: string }>;
        for (const row of overrideRows) {
          const v4Row = db
            .prepare('SELECT is_builtin, data_json FROM v4_operators WHERE id = ?')
            .get(row.operator_id) as { is_builtin: number; data_json: string } | undefined;
          if (!v4Row?.data_json) continue;
          const ov = JSON.parse(row.data_json) as Record<string, unknown>;
          const v4Spec = JSON.parse(v4Row.data_json) as Record<string, unknown>;
          let changed = false;

          if (typeof ov.description === 'string' && ov.description.trim()) {
            v4Spec.description = ov.description.trim();
            changed = true;
          }
          const contract = ov.f1FieldContract as Record<string, unknown> | undefined;
          if (contract && Array.isArray(contract.csvTables) && contract.csvTables.length > 0) {
            v4Spec.requiredTables = contract.csvTables.map(String);
            changed = true;
          }
          const defaultParams = ov.defaultParams as Record<string, unknown> | undefined;
          if (defaultParams && Array.isArray(v4Spec.parameterPorts)) {
            v4Spec.parameterPorts = (v4Spec.parameterPorts as Array<Record<string, unknown>>).map((port) => {
              const key = String(port.key ?? '');
              if (key && Object.prototype.hasOwnProperty.call(defaultParams, key)) {
                changed = true;
                return { ...port, defaultValue: defaultParams[key] };
              }
              return port;
            });
          }

          if (changed) {
            const now = new Date().toISOString();
            v4Spec.updatedAt = now;
            db.prepare('UPDATE v4_operators SET data_json = ?, updated_at = ? WHERE id = ?').run(
              JSON.stringify(v4Spec),
              now,
              row.operator_id,
            );
            result.migratedOverrides += 1;
          }
        }
      } catch (err) {
        console.warn('[legacy-migrator] migrate operator_overrides failed:', err);
      }
    }

    const totalLegacyRows = Object.values(legacyCounts).reduce((a, b) => a + b, 0);
    if (totalLegacyRows > 0) {
      setMetaValue(
        db,
        'legacy_migration_report',
        JSON.stringify({
          migratedAt: new Date().toISOString(),
          fromSchemaVersion: currentVer ?? 'legacy',
          backupPath: result.backupPath,
          legacyCounts,
          migratedOverrides: result.migratedOverrides,
        }),
      );
    }
  }

  if (needsV41Upgrade) {
    db.exec('BEGIN');
    try {
      // 修复 4.0.0 已知污染：恢复被外部 JSON 降级为 is_builtin = 0 的内置体系 DAG 与指标图
      for (const sysId of BUILTIN_SYSTEM_DAG_IDS) {
        const row = db
          .prepare('SELECT is_builtin, data_json FROM v4_system_dags WHERE system_id = ?')
          .get(sysId) as { is_builtin: number; data_json: string } | undefined;
        if (row && row.is_builtin === 0) {
          let updatedJson = row.data_json;
          try {
            const parsed = JSON.parse(row.data_json) as Record<string, unknown>;
            parsed.builtin = true;
            updatedJson = JSON.stringify(parsed);
          } catch {
            // keep raw
          }
          db.prepare('UPDATE v4_system_dags SET is_builtin = 1, data_json = ? WHERE system_id = ?').run(
            updatedJson,
            sysId,
          );
          result.repairedPollutedRecords += 1;
        }
      }

      for (const graphId of BUILTIN_METRIC_GRAPH_IDS) {
        const row = db
          .prepare('SELECT is_builtin, data_json FROM v4_metric_graphs WHERE graph_id = ?')
          .get(graphId) as { is_builtin: number; data_json: string } | undefined;
        if (row && row.is_builtin === 0) {
          let updatedJson = row.data_json;
          try {
            const parsed = JSON.parse(row.data_json) as Record<string, unknown>;
            parsed.builtin = true;
            updatedJson = JSON.stringify(parsed);
          } catch {
            // keep raw
          }
          db.prepare('UPDATE v4_metric_graphs SET is_builtin = 1, data_json = ? WHERE graph_id = ?').run(
            updatedJson,
            graphId,
          );
          result.repairedPollutedRecords += 1;
        }
      }

      for (const effId of TEST_ARTIFACT_EFFECT_IDS) {
        const info = db.prepare('DELETE FROM v4_effects WHERE effect_id = ?').run(effId);
        result.repairedPollutedRecords += Number(info.changes ?? 0);
      }

      for (const graphId of TEST_ARTIFACT_GRAPH_IDS) {
        const info = db.prepare('DELETE FROM v4_metric_graphs WHERE graph_id = ?').run(graphId);
        result.repairedPollutedRecords += Number(info.changes ?? 0);
      }

      setMetaValue(db, 'schema_version', SCHEMA_V41);
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  }

  // ── 4.1.0 → 4.2.0：F1 双向桥接表（必须单独分段，避免 4.1 块提前写最新版本戳）──
  const afterV41 = getMetaValue(db, 'schema_version');
  if (!afterV41 || compareSemver(afterV41, SCHEMA_V42) < 0) {
    const v42Backup = backupDatabaseForSchemaUpgrade(db, dbPath, afterV41, SCHEMA_V42);
    if (v42Backup && !result.backupPath) result.backupPath = v42Backup;
    db.exec('BEGIN');
    try {
      ensureV42TablesAndIndexes(db);
      setMetaValue(db, 'schema_version', SCHEMA_V42);
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  }

  return result;
}

export function vacuumLegacyV2Tables(db: DatabaseSync): {
  droppedTables: string[];
} {
  const droppedTables: string[] = [];
  for (const tbl of LEGACY_V2_TABLES) {
    if (tableExists(db, tbl)) {
      db.exec(`DROP TABLE IF EXISTS ${tbl}`);
      droppedTables.push(tbl);
    }
  }
  if (droppedTables.length > 0) {
    try {
      db.exec('VACUUM');
    } catch {
      // ignore vacuum contention
    }
  }
  return { droppedTables };
}

const isMain =
  process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;
if (isMain) {
  const targetDb =
    process.argv[2] || path.resolve(import.meta.dirname, '..', '..', 'data', 'eval.db');
  if (!fs.existsSync(targetDb)) {
    console.error(`[db:vacuum-legacy] 数据库文件不存在: ${targetDb}`);
    process.exit(1);
  }
  const db = new DatabaseSync(targetDb);
  db.exec('PRAGMA busy_timeout = 10000;');
  const mig = runSchemaMigrations(db, targetDb, { existedOnDisk: true });
  const vac = vacuumLegacyV2Tables(db);
  db.close();
  console.log(
    JSON.stringify(
      {
        ok: true,
        dbPath: targetDb,
        schemaVersion: CURRENT_SCHEMA_VERSION,
        ...mig,
        ...vac,
      },
      null,
      2,
    ),
  );
}
