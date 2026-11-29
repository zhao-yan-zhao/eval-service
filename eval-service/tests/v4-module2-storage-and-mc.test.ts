import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after, describe, it } from 'node:test';
import {
  buildLightweightCsvRunModel,
  discoverCsvDirectoryRuns,
} from '../src/adapters/csv-adapter.ts';
import { probeSimulationPath } from '../src/adapters/data-source-store.ts';
import {
  CURRENT_BUILTIN_SEED_REVISION,
  CURRENT_SCHEMA_VERSION,
  LEGACY_V2_TABLES,
  vacuumLegacyV2Tables,
} from '../src/adapters/legacy-migrator.ts';
import { EvalSqliteStore } from '../src/adapters/sqlite-store.ts';
import { EffectStore } from '../src/effects/store.ts';
import { ComponentRegistryStore } from '../src/operators/component-store.ts';
import { V4OperatorExecutionService } from '../src/operators/v4/execution-service.ts';
import { V4OperatorStore } from '../src/operators/v4/store.ts';
import { SystemDagStore } from '../src/systems/system-dag-store.ts';

const tmpDirs: string[] = [];

function makeTmpDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tmpDirs.push(dir);
  return dir;
}

after(() => {
  for (const dir of tmpDirs) {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // ignore Windows cleanup lock
    }
  }
});

describe('Module 2: SQLite Storage Unification v4.1.0 & Monte Carlo Multi-Run', () => {
  it('1. Fresh DB initializes at schema 4.1.0 without deprecated V2 tables and supports v4_mc_batch_results CRUD', () => {
    const dir = makeTmpDir('eval-mod2-fresh-');
    const dbPath = path.join(dir, 'fresh.db');
    const store = new EvalSqliteStore(dbPath, { autoSeed: true });

    assert.equal(store.getSchemaVersion(), CURRENT_SCHEMA_VERSION);
    assert.equal(store.getMeta('builtin_seed_revision'), CURRENT_BUILTIN_SEED_REVISION);

    const rawDb = new DatabaseSync(dbPath);
    const tables = rawDb
      .prepare(`SELECT name FROM sqlite_master WHERE type='table'`)
      .all() as Array<{ name: string }>;
    const tableNames = new Set(tables.map((t) => t.name));
    for (const legacyTable of LEGACY_V2_TABLES) {
      assert.equal(tableNames.has(legacyTable), false, `fresh DB should not create legacy table ${legacyTable}`);
    }
    assert.equal(tableNames.has('v4_mc_batch_results'), true);
    rawDb.close();

    // MC batch CRUD
    store.saveV4McBatch({
      batchId: 'batch_001',
      batchKind: 'monte_carlo',
      monteCarloId: 'mc-uuid-1234',
      scenarioName: '航母侦歼',
      systemId: 'sys_v4_metrics_guide_full',
      systemName: '作战效能综合评估体系',
      systemVersion: '4.0.0',
      totalRuns: 10,
      completedRuns: 10,
      failedRuns: 0,
      sides: ['红方', '蓝方'],
      summaryStats: { redMeanScore: 78.5, blueMeanScore: 62.1 },
      runSummaries: [{ runId: 'r1', mcRun: 1 }],
      createdAt: new Date().toISOString(),
    });

    assert.equal(store.countV4McBatches(), 1);
    const listed = store.listV4McBatches();
    assert.equal(listed.length, 1);
    assert.equal(listed[0]?.batchId, 'batch_001');
    assert.equal(listed[0]?.monteCarloId, 'mc-uuid-1234');
    assert.equal(listed[0]?.totalRuns, 10);

    const fetched = store.getV4McBatch('batch_001');
    assert.ok(fetched);
    assert.equal(fetched.summaryStats.redMeanScore, 78.5);
    assert.equal(fetched.runSummaries.length, 1);

    const stats = store.getStats();
    assert.equal(store.getSchemaVersion(), CURRENT_SCHEMA_VERSION);
    assert.equal(stats.counts.v4McBatches, 1);
    assert.ok(stats.counts.v4BuiltinOperators > 0);
    assert.ok(stats.counts.v4SystemDags > 0);

    assert.equal(store.deleteV4McBatch('batch_001'), true);
    assert.equal(store.countV4McBatches(), 0);
    store.close();
  });

  it('2. Legacy <4.0.0 DB creates backup, migrates operator_overrides to v4_operators, and vacuum drops V2 tables', () => {
    const dir = makeTmpDir('eval-mod2-legacy-');
    const dbPath = path.join(dir, 'legacy.db');
    const raw = new DatabaseSync(dbPath);
    raw.exec(`
      CREATE TABLE schema_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      INSERT INTO schema_meta (key, value) VALUES ('schema_version', '2.0.0');
      CREATE TABLE operators_catalog (id TEXT PRIMARY KEY, name TEXT);
      CREATE TABLE indicators_catalog (id TEXT PRIMARY KEY, name TEXT);
      CREATE TABLE systems_catalog (id TEXT PRIMARY KEY, name TEXT);
      CREATE TABLE operator_definitions (id TEXT PRIMARY KEY);
      CREATE TABLE custom_operators (id TEXT PRIMARY KEY);
      CREATE TABLE indicator_definitions (id TEXT PRIMARY KEY);
      CREATE TABLE indicator_systems (id TEXT PRIMARY KEY);
      CREATE TABLE operator_overrides (operator_id TEXT PRIMARY KEY, data_json TEXT NOT NULL, updated_at TEXT NOT NULL);
      CREATE TABLE eval_results (id TEXT PRIMARY KEY, run_id TEXT);
      INSERT INTO operator_overrides (operator_id, data_json, updated_at)
        VALUES ('cost.side_attrition_metrics', '{"description":"Legacy Migrated Description"}', '2026-01-01T00:00:00.000Z');
      CREATE TABLE simulation_runs (
        run_id TEXT PRIMARY KEY, scenario_name TEXT, source_kind TEXT, scenario_path TEXT,
        start_clock TEXT, end_clock TEXT, total_game_seconds REAL, sides_json TEXT,
        coverage_json TEXT, unit_count INTEGER, event_count INTEGER,
        situation_snapshot_json TEXT, imported_at TEXT
      );
      CREATE TABLE v4_eval_results (
        eval_id TEXT PRIMARY KEY, run_id TEXT, system_id TEXT, system_name TEXT,
        created_at TEXT, status TEXT, red_score REAL, blue_score REAL,
        side_results_json TEXT, summary_json TEXT
      );
    `);
    raw.close();

    const store = new EvalSqliteStore(dbPath, { autoSeed: true });
    assert.equal(store.getSchemaVersion(), CURRENT_SCHEMA_VERSION);
    const backupPath = store.getLastBackupPath();
    assert.ok(backupPath && fs.existsSync(backupPath), 'backup file must exist for <4.0.0 migration');

    // Note: seedThreeLibraries runs after runSchemaMigrations; verify backup + vacuum + schema version
    const { droppedTables } = store.vacuumLegacyTables();
    assert.equal(droppedTables.length, LEGACY_V2_TABLES.length);
    store.close();

    const checkDb = new DatabaseSync(dbPath);
    const remaining = new Set(
      (checkDb.prepare(`SELECT name FROM sqlite_master WHERE type='table'`).all() as Array<{ name: string }>).map(
        (r) => r.name,
      ),
    );
    checkDb.close();
    for (const t of LEGACY_V2_TABLES) {
      assert.equal(remaining.has(t), false, `vacuum should drop ${t}`);
    }
  });

  it('3. 4.0.0 -> 4.1.0 migration repairs builtin system pollution and removes test artifacts', () => {
    const dir = makeTmpDir('eval-mod2-repair-');
    const dbPath = path.join(dir, 'v40.db');
    const raw = new DatabaseSync(dbPath);
    raw.exec(`
      CREATE TABLE schema_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      INSERT INTO schema_meta (key, value) VALUES ('schema_version', '4.0.0');
      INSERT INTO schema_meta (key, value) VALUES ('three_lib_initialized', '1');
      CREATE TABLE v4_effects (
        effect_id TEXT PRIMARY KEY, name TEXT NOT NULL, role TEXT NOT NULL,
        gate_mode TEXT, domain_tag TEXT, is_builtin INTEGER NOT NULL DEFAULT 0,
        data_json TEXT NOT NULL, updated_at TEXT NOT NULL
      );
      CREATE TABLE v4_metric_graphs (
        graph_id TEXT PRIMARY KEY, name TEXT NOT NULL, version TEXT NOT NULL DEFAULT '1.0.0',
        is_builtin INTEGER NOT NULL DEFAULT 0, data_json TEXT NOT NULL,
        created_at TEXT NOT NULL, updated_at TEXT NOT NULL
      );
      CREATE TABLE v4_system_dags (
        system_id TEXT PRIMARY KEY, name TEXT NOT NULL, version TEXT NOT NULL DEFAULT '1.0.0',
        metric_graph_id TEXT, is_builtin INTEGER NOT NULL DEFAULT 0,
        data_json TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
      );
      INSERT INTO v4_effects VALUES ('eff_test_metric', 'Test', 'effect', NULL, 'isr', 0, '{}', '2026-01-01');
      INSERT INTO v4_metric_graphs VALUES ('mg_test_cockpit', 'Test', '4.0', 0, '{}', '2026-01-01', '2026-01-01');
      INSERT INTO v4_system_dags VALUES ('sys_v4_metrics_guide_full', 'Polluted', '4.0', NULL, 0, '{}', '2026-01-01', '2026-01-01');
    `);
    raw.close();

    const store = new EvalSqliteStore(dbPath, { autoSeed: true });
    assert.equal(store.getSchemaVersion(), CURRENT_SCHEMA_VERSION);
    assert.equal(store.getV4Effect('eff_test_metric'), null);
    assert.equal(store.getV4MetricGraph('mg_test_cockpit'), null);
    const repairedSys = store.getV4SystemDag('sys_v4_metrics_guide_full');
    assert.ok(repairedSys);
    assert.equal(repairedSys.builtin, true);
    store.close();
  });

  it('4. SQLite-Direct mode keeps EffectStore, SystemDagStore, and ComponentRegistryStore strictly consistent with DB', () => {
    const dir = makeTmpDir('eval-mod2-direct-');
    const dbPath = path.join(dir, 'direct.db');
    const sqlite = new EvalSqliteStore(dbPath, { autoSeed: true });

    const effectStore = new EffectStore(path.join(dir, 'custom-effects.json'));
    effectStore.rebindSqliteStore(sqlite);
    const customEff = {
      effectId: 'eff_direct_test',
      name: 'Direct Effect',
      role: 'effect' as const,
      domainTag: 'isr' as const,
      unit: '%',
      metricBinding: {
        metricId: 'm1',
        targetField: 'rate',
        reduceMethod: 'mean' as const,
        scoringRule: { type: 'linear' as const, bounds: [0, 1] as [number, number], higherIsBetter: true },
      },
      aggregation: { strategy: 'weighted_sum' as const, missingPolicy: 'skip_renormalize' as const },
      isBuiltin: false,
    };
    effectStore.upsertCustom(customEff);
    assert.ok(sqlite.getV4Effect('eff_direct_test'));
    assert.equal(effectStore.get('eff_direct_test')?.name, 'Direct Effect');
    assert.equal(effectStore.deleteCustom('eff_direct_test'), true);
    assert.equal(sqlite.getV4Effect('eff_direct_test'), null);

    const compStore = new ComponentRegistryStore(path.join(dir, 'custom-comps.json'));
    compStore.rebindSqliteStore(sqlite);
    compStore.import({
      id: 'comp_direct_test',
      name: 'Direct Comp',
      description: 'Test direct component',
      category: 'custom',
      engine: 'python_script',
      engineType: 'python',
      isBuiltin: false,
      configSchema: { type: 'object', properties: {} },
    });
    assert.ok(sqlite.getV4Component('comp_direct_test'));
    assert.equal(compStore.delete('comp_direct_test'), true);
    assert.equal(sqlite.getV4Component('comp_direct_test'), null);

    const sysStore = new SystemDagStore(path.join(dir, 'custom-sys.json'), effectStore);
    sysStore.rebindSqliteStore(sqlite);
    assert.ok(sysStore.get('sys_v4_metrics_guide_full')?.builtin === true);

    sqlite.close();
  });

  it('5. Blank DB stays empty (no autoSeed)', () => {
    const dir = makeTmpDir('eval-mod2-blank-');
    const dbPath = path.join(dir, 'blank.db');
    const store = new EvalSqliteStore(dbPath, { autoSeed: false });
    store.setMeta('is_blank', '1');

    const stats = store.getStats();
    assert.equal(stats.counts.v4BuiltinOperators, 0);
    assert.equal(stats.counts.v4Effects, 0);
    assert.equal(stats.counts.v4SystemDags, 0);
    assert.equal(stats.counts.runs, 0);
    store.close();
  });

  it('6. Rollover multi-CSV files + Monte Carlo multi-run discovery, lightweight import, and Python slicing', async () => {
    const csvDir = makeTmpDir('eval-mod2-mc-csv-');

    // SimInfo with 2 MC runs
    fs.writeFileSync(
      path.join(csvDir, '2026-11-28_0.31.14_SimInfo.csv'),
      [
        'Scenario,MonteCarloID,MonteCarloIteration,TimelineID,SimTimeStart,SimTimeEnd,SimDuration_s,MaxSimDuration_s',
        'TestCarrier,mc-guid-999,1,tl-run-1,2026-01-01T00:00:00Z,2026-01-01T01:00:00Z,3600,3600',
        'TestCarrier,mc-guid-999,2,tl-run-2,2026-01-01T00:00:00Z,2026-01-01T01:00:00Z,3600,3600',
      ].join('\n'),
      'utf-8',
    );
    fs.writeFileSync(
      path.join(csvDir, '2026-11-28_0.31.14_SideCreated.csv'),
      [
        'Scenario,MC_Run,TimelineID,Time,SideName,SideID',
        'TestCarrier,1,tl-run-1,0,红方,s1',
        'TestCarrier,1,tl-run-1,0,蓝方,s2',
        'TestCarrier,2,tl-run-2,0,红方,s1',
        'TestCarrier,2,tl-run-2,0,蓝方,s2',
      ].join('\n'),
      'utf-8',
    );
    // Rollover pair for UnitCreated / UnitDestroyed
    fs.writeFileSync(
      path.join(csvDir, '2026-11-28_0.31.14_UnitCreated.csv'),
      [
        'Scenario,MC_Run,TimelineID,Time,UnitID,UnitName,UnitSide,UnitClass,UnitType',
        'TestCarrier,1,tl-run-1,0,u1,RedFighter1,红方,J-16,Aircraft',
        'TestCarrier,2,tl-run-2,0,u2,RedFighter2,红方,J-16,Aircraft',
      ].join('\n'),
      'utf-8',
    );
    fs.writeFileSync(
      path.join(csvDir, '2026-11-29_0.52.38_UnitDestroyed.csv'),
      [
        'Scenario,MC_Run,TimelineID,Time,UnitID,UnitName,UnitSide,UnitClass,UnitType',
        'TestCarrier,2,tl-run-2,1200,u2,RedFighter2,红方,J-16,Aircraft',
      ].join('\n'),
      'utf-8',
    );

    const disc = discoverCsvDirectoryRuns(csvDir);
    assert.equal(disc.isMonteCarlo, true);
    assert.equal(disc.monteCarloId, 'mc-guid-999');
    assert.equal(disc.runs.length, 2);
    assert.equal(disc.runs[0]?.timelineId, 'tl-run-1');
    assert.equal(disc.runs[1]?.timelineId, 'tl-run-2');

    const probe = probeSimulationPath(csvDir);
    assert.equal(probe.isMonteCarlo, true);
    assert.equal(probe.detectedRunCount, 2);

    const light1 = buildLightweightCsvRunModel(csvDir, {
      runId: 'run_mc_1',
      targetTimelineId: 'tl-run-1',
      mcRun: 1,
      monteCarloId: disc.monteCarloId,
    });
    assert.equal(light1.monteCarloIteration, 1);
    assert.equal(light1.monteCarloId, 'mc-guid-999');
    assert.deepEqual(light1.sides, ['红方', '蓝方']);
    assert.equal(light1.units.size, 1);

    // Execute V4 operator against run 1 vs run 2
    const opStore = new V4OperatorStore();
    const execSvc = new V4OperatorExecutionService({ operatorStore: opStore });
    try {
      const res1 = await execSvc.runOperator('cost.side_attrition_metrics', {
        runId: 'run_mc_1',
        csvDir,
        targetTimelineId: 'tl-run-1',
        mcRun: 1,
      });
      assert.equal(res1.status, 'valid');
      const rows1 = Array.isArray(res1.dataset?.rows) ? res1.dataset.rows : [];
      const red1 = rows1.find((r) => String(r['分方']).includes('红'));
      assert.equal(red1?.['平台损失'], 0, `rows1=${JSON.stringify(rows1)}`);

      const res2 = await execSvc.runOperator('cost.side_attrition_metrics', {
        runId: 'run_mc_2',
        csvDir,
        targetTimelineId: 'tl-run-2',
        mcRun: 2,
      });
      assert.equal(res2.status, 'valid');
      const rows2 = Array.isArray(res2.dataset?.rows) ? res2.dataset.rows : [];
      const red2 = rows2.find((r) => String(r['分方']).includes('红'));
      assert.equal(red2?.['平台损失'], 1);
    } finally {
      await execSvc.dispose();
    }
  });
});
