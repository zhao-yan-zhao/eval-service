import assert from 'node:assert/strict';
import fs from 'node:fs';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { EvalSqliteStore } from '../src/adapters/sqlite-store.ts';
import { CURRENT_SCHEMA_VERSION } from '../src/adapters/legacy-migrator.ts';
import type { EvaluationDagOutput, EvaluationSystemDag } from '../src/core/types.ts';
import { buildCsvHealthReport } from '../src/v5/csv-health.ts';
import { buildTacticalFeedback } from '../src/v5/feedback-builder.ts';
import { resolveF1CsvDir } from '../src/v5/f1-path-policy.ts';
import { buildEvalSummaryV2 } from '../src/v5/summary-builder.ts';
import { createV5Service } from '../src/v5/v5-service.ts';

function tmpDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function writeCsv(file: string, header = 'Time,Value'): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${header}\n00:00:00,1\n`, 'utf8');
}

test('V5 schema 4.2.0: fresh DB creates F1 bridge tables and stamps 4.2.0', () => {
  const dir = tmpDir('v5-schema-fresh-');
  const dbPath = path.join(dir, 'eval.db');
  const store = new EvalSqliteStore(dbPath, { autoSeed: false });
  try {
    assert.equal(CURRENT_SCHEMA_VERSION, '4.2.0');
    assert.equal(store.getSchemaVersion(), '4.2.0');
    const raw = new DatabaseSync(dbPath);
    const tables = new Set(
      (raw.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as Array<{
        name: string;
      }>).map((t) => t.name),
    );
    const cols = (
      raw.prepare('PRAGMA table_info(v4_eval_results)').all() as Array<{ name: string }>
    ).map((c) => c.name);
    raw.close();
    for (const t of ['f1_task_bindings', 'f1_task_links', 'f1_ingest_jobs', 'v4_eval_feedback']) {
      assert.equal(tables.has(t), true, `missing table ${t}`);
    }
    assert.equal(cols.includes('summary_v2_json'), true);
  } finally {
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('V5 schema 4.2.0: 4.1.0 DB upgrades without data loss and does not double-stamp', () => {
  const dir = tmpDir('v5-schema-upgrade-');
  const dbPath = path.join(dir, 'eval-4.1.db');
  const raw = new DatabaseSync(dbPath);
  raw.exec(`
    CREATE TABLE store_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    INSERT INTO store_meta (key, value) VALUES
      ('schema_version', '4.1.0'),
      ('is_initialized', '1'),
      ('is_blank', '0'),
      ('builtin_seed_revision', '2026.11.v4.1');
    CREATE TABLE v4_eval_results (
      eval_id TEXT PRIMARY KEY,
      run_id TEXT NOT NULL,
      system_id TEXT NOT NULL,
      system_name TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    INSERT INTO v4_eval_results VALUES ('eval_old_1', 'run_old_1', 'sys_old', 'Old Sys', '2026-01-01T00:00:00Z');
  `);
  raw.close();

  const store = new EvalSqliteStore(dbPath, { autoSeed: false });
  try {
    assert.equal(store.getSchemaVersion(), '4.2.0');
    const backup = store.getLastBackupPath();
    assert.ok(backup && fs.existsSync(backup), '4.1 -> 4.2 should create a backup');
    const check = new DatabaseSync(dbPath);
    const row = check
      .prepare('SELECT COUNT(*) AS c FROM v4_eval_results')
      .get() as { c: number };
    check.close();
    assert.equal(row.c, 1, 'old evaluation row must be preserved');
  } finally {
    store.close();
  }

  const reopened = new EvalSqliteStore(dbPath, { autoSeed: false });
  try {
    assert.equal(reopened.getSchemaVersion(), '4.2.0');
    assert.equal(reopened.getLastBackupPath(), null, 'already 4.2.0 must not create another backup');
  } finally {
    reopened.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('V5 path policy: nested EventExport_CSV, allowlist, ambiguity and caps', () => {
  const root = tmpDir('v5-path-root-');
  const other = tmpDir('v5-path-other-');
  try {
    const nested = path.join(root, 'run1', 'scenarioA', 'EventExport_CSV');
    writeCsv(path.join(nested, 'SimInfo.csv'));
    writeCsv(path.join(nested, 'UnitCreated.csv'));

    const ok = resolveF1CsvDir(path.join(root, 'run1'), { roots: [root] });
    assert.equal(ok.ok, true);
    if (ok.ok) {
      assert.equal(ok.csvDir, fs.realpathSync(nested));
      assert.equal(ok.totalFiles, 2);
    }

    writeCsv(path.join(other, 'x', 'EventExport_CSV', 'SimInfo.csv'));
    const outside = resolveF1CsvDir(path.join(other, 'x'), { roots: [root] });
    assert.equal(outside.ok, false);
    if (!outside.ok) assert.equal(outside.errorCode, 'f1_path_outside_allowlist');

    const missing = resolveF1CsvDir(path.join(root, 'nope'), { roots: [root] });
    assert.equal(missing.ok, false);
    if (!missing.ok) assert.equal(missing.errorCode, 'f1_csv_not_found');

    const ambiguousRoot = path.join(root, 'ambiguous');
    writeCsv(path.join(ambiguousRoot, 'a', 'EventExport_CSV', 'SimInfo.csv'));
    writeCsv(path.join(ambiguousRoot, 'b', 'EventExport_CSV', 'SimInfo.csv'));
    const ambiguous = resolveF1CsvDir(ambiguousRoot, { roots: [root] });
    assert.equal(ambiguous.ok, false);
    if (!ambiguous.ok) {
      assert.equal(ambiguous.errorCode, 'f1_ambiguous_export');
      assert.equal(ambiguous.candidates?.length, 2);
    }

    const tooMany = resolveF1CsvDir(path.join(root, 'run1'), { roots: [root], maxFiles: 1 });
    assert.equal(tooMany.ok, false);
    if (!tooMany.ok) assert.equal(tooMany.errorCode, 'f1_export_too_large');

    const noRoots = resolveF1CsvDir(nested, { roots: [] });
    assert.equal(noRoots.ok, false);
    if (!noRoots.ok) assert.equal(noRoots.errorCode, 'f1_export_root_unset');

    // 另一个根存在但不在 allowlist
    writeCsv(path.join(other, 'x', 'EventExport_CSV', 'SimInfo.csv'));
    const otherOutside = resolveF1CsvDir(path.join(other, 'x'), { roots: [root] });
    assert.equal(otherOutside.ok, false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(other, { recursive: true, force: true });
  }
});

test('V5 CSV health: missing tables map to gating and D6 suspicion', () => {
  const dir = tmpDir('v5-health-');
  try {
    writeCsv(path.join(dir, 'SimInfo.csv'));
    writeCsv(path.join(dir, 'UnitCreated.csv'));
    const report = buildCsvHealthReport({
      csvDir: dir,
      tableCounts: { SimInfo: 1, UnitCreated: 1 },
      bomCount: 2,
    });
    assert.equal(report.totalFiles, 2);
    assert.equal(report.d6SuspectedMissing, true);
    assert.ok(report.missingRecommendedTables.includes('WeaponFired'));
    assert.ok(report.missingGatedTables.length > 0);
    assert.ok(report.warnings.some((w) => w.includes('BOM')));

    const withD6 = buildCsvHealthReport({
      csvDir: dir,
      tableCounts: { SimInfo: 1, UnitCreated: 1, Tick: 1, Factors: 1, CommCreated: 1 },
      bomCount: 0,
    });
    assert.equal(withD6.d6SuspectedMissing, false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function sampleDag(): EvaluationSystemDag {
  return {
    systemId: 'sys_test',
    name: '测试体系',
    version: '1.0.0',
    nodes: [
      { id: 'eff_total', kind: 'effect', label: '综合效能', position: { x: 0, y: 0 } },
      { id: 'eff_a', kind: 'effect', label: '火力', position: { x: 0, y: 0 } },
      { id: 'eff_b', kind: 'effect', label: '生存', position: { x: 0, y: 0 } },
      { id: 'mp1', kind: 'metric_proxy', label: '弹药消耗', position: { x: 0, y: 0 }, refId: 'weapon.munition' },
    ],
    edges: [
      { id: 'e1', sourceNodeId: 'eff_a', targetNodeId: 'eff_total', weight: 0.5 },
      { id: 'e2', sourceNodeId: 'eff_b', targetNodeId: 'eff_total', weight: 0.5 },
      { id: 'e3', sourceNodeId: 'mp1', targetNodeId: 'eff_a' },
    ],
    terminalEffectNodeId: 'eff_total',
  };
}

function sampleEval(): EvaluationDagOutput {
  const node = (nodeId: string, label: string, score: number | null, role: 'effect' | 'metric_proxy') => ({
    nodeId,
    label,
    role,
    score,
    status: score === null ? ('unavailable' as const) : ('valid' as const),
    availableWeightRatio: score === null ? 0 : 1,
    effectiveWeights: {},
    evidenceRefs: [
      { source: 'csv' as const, ref: 'WeaponFired.csv:2', scenarioClock: '00:01:02', description: '首发' },
    ],
    incomingEdgeIds: [],
    depth: role === 'metric_proxy' ? 2 : 1,
  });
  return {
    evalId: 'eval_test_1',
    runId: 'run_test_1',
    systemId: 'sys_test',
    systemName: '测试体系',
    systemVersion: '1.0.0',
    createdAt: '2026-11-30T00:00:00.000Z',
    terminalEffectNodeId: 'eff_total',
    overallScore: 72,
    rawOverallScore: 72,
    gateVerdict: 'WARNING',
    gateAudit: [],
    availableWeightRatio: 0.8,
    nodeResults: {
      eff_total: node('eff_total', '综合效能', 72, 'effect'),
      eff_a: node('eff_a', '火力', 68, 'effect'),
      eff_b: node('eff_b', '生存', 76, 'effect'),
      mp1: node('mp1', '弹药消耗', null, 'metric_proxy'),
    },
    topologicalOrder: ['mp1', 'eff_a', 'eff_b', 'eff_total'],
  };
}

test('V5 store CRUD: binding, 1:N links with single latest, and job identity lookup', () => {
  const store = new EvalSqliteStore(':memory:', { autoSeed: false });
  try {
    store.saveF1TaskBinding({
      sourceInstance: 'local',
      taskId: 'task-crud',
      roundId: 'round-002',
      roundNumber: 2,
      taskName: 'CRUD',
      stage: 2,
      goalText: '测试目标',
      criteria: ['a', 'b'],
      systemId: 'sys_crud',
      systemVersion: '1.0.0',
      focusSide: '蓝方',
      boundBy: 'operator',
      createdAt: '2026-11-30T00:00:00.000Z',
      updatedAt: '2026-11-30T00:00:00.000Z',
    });
    const binding = store.getF1TaskBinding('local', 'task-crud', 'round-002');
    assert.equal(binding?.systemId, 'sys_crud');
    assert.deepEqual(binding?.criteria, ['a', 'b']);

    const base = {
      sourceInstance: 'local',
      taskId: 'task-crud',
      roundId: 'round-002',
      roundNumber: 2,
      runId: 'run-crud',
      linkKind: 'evaluation' as const,
      isLatest: true,
      createdAt: '2026-11-30T00:00:00.000Z',
      updatedAt: '2026-11-30T00:00:00.000Z',
    };
    store.saveF1TaskLink({ ...base, identityKey: 'k1', evalId: 'eval-1' });
    store.saveF1TaskLink({ ...base, identityKey: 'k2', evalId: 'eval-2' });
    const links = store.listF1TaskLinks('local', 'task-crud', 'round-002', 'evaluation');
    assert.equal(links.length, 2);
    assert.equal(links.filter((l) => l.isLatest).length, 1);
    assert.equal(store.getLatestF1TaskLink('local', 'task-crud', 'round-002', 'evaluation')?.evalId, 'eval-2');

    store.saveF1IngestJob({
      jobId: 'job-crud',
      identityKey: 'local:task-crud:round-002:run-crud',
      sourceInstance: 'local',
      taskId: 'task-crud',
      roundId: 'round-002',
      runId: 'run-crud',
      status: 'queued',
      stage: 'queued',
      progress: 0,
      warnings: [],
      createdAt: '2026-11-30T00:00:00.000Z',
      updatedAt: '2026-11-30T00:00:00.000Z',
    });
    assert.equal(store.getF1IngestJob('job-crud')?.status, 'queued');
    assert.equal(
      store.findF1IngestJobByIdentity('local:task-crud:round-002:run-crud')?.jobId,
      'job-crud',
    );

    store.saveV4EvalFeedback('eval-2', { grade: 'B' });
    assert.deepEqual(store.getV4EvalFeedback('eval-2'), { grade: 'B' });
  } finally {
    store.close();
  }
});

test('V5 live_push (HTTP): NDJSON frame, heartbeat, finish, oversize 413 and bad-line drop', async (t) => {
  const sampleFile = path.resolve(
    import.meta.dirname,
    '..',
    '..',
    'demo-ui',
    'proxy',
    'testdata',
    'bs-frames-sample.jsonl',
  );
  if (!fs.existsSync(sampleFile)) {
    t.skip('no BS frame sample');
    return;
  }
  const sampleLine = fs
    .readFileSync(sampleFile, 'utf8')
    .split(/\r?\n/)
    .find((l) => l.trim().length > 0);
  assert.ok(sampleLine);
  const dir = tmpDir('v5-live-');
  const { createEvalApp } = await import('../src/server.ts');
  const app = await createEvalApp({ dbPath: path.join(dir, 'eval.db'), autoSeed: false });
  await new Promise<void>((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  const { port } = app.server.address() as AddressInfo;
  const base = `http://127.0.0.1:${port}`;
  try {
    const createRes = await fetch(`${base}/api/realtime/live-sessions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        taskId: 'task-live',
        roundId: 'round-001',
        serverId: 's1',
        sampling: { everyN: 1, maxFrameBytes: 262144 },
      }),
    });
    assert.equal(createRes.status, 201);
    const created = (await createRes.json()) as {
      sessionId: string;
      session: { framesApplied: number; totalFrames: number };
    };
    assert.ok(created.sessionId);

    const framesRes = await fetch(
      `${base}/api/realtime/live-sessions/${created.sessionId}/frames`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-ndjson' },
        body: `${JSON.stringify({ frameLine: sampleLine })}\nnot-json\n`,
      },
    );
    assert.equal(framesRes.status, 200);
    const framesJson = (await framesRes.json()) as {
      applied: number;
      dropped: number;
      session: { framesApplied: number; framesReceived: number; totalFrames: number };
    };
    assert.equal(framesJson.applied, 1);
    assert.equal(framesJson.dropped, 1);
    assert.equal(framesJson.session.framesApplied, 1);
    assert.equal(framesJson.session.framesReceived, 1);

    const hb = await fetch(
      `${base}/api/realtime/live-sessions/${created.sessionId}/heartbeat`,
      { method: 'POST' },
    );
    assert.equal(hb.status, 200);

    const finish = await fetch(
      `${base}/api/realtime/live-sessions/${created.sessionId}/finish`,
      { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' },
    );
    assert.equal(finish.status, 200);
    const afterFinish = await fetch(
      `${base}/api/realtime/live-sessions/${created.sessionId}/frames`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-ndjson' },
        body: `${JSON.stringify({ frameLine: sampleLine })}\n`,
      },
    );
    assert.equal(afterFinish.status, 410);

    // 小上限会话：超帧应 413
    const tiny = await fetch(`${base}/api/realtime/live-sessions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        taskId: 'task-live-2',
        roundId: 'round-001',
        serverId: 's2',
        sampling: { everyN: 1, maxFrameBytes: 64 },
      }),
    });
    const tinyJson = (await tiny.json()) as { sessionId: string };
    const tooLarge = await fetch(
      `${base}/api/realtime/live-sessions/${tinyJson.sessionId}/frames`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-ndjson' },
        body: `${JSON.stringify({ frameLine: sampleLine })}\n`,
      },
    );
    assert.equal(tooLarge.status, 413);

    const missing = await fetch(`${base}/api/realtime/live-sessions/nope/frames`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-ndjson' },
      body: 'x\n',
    });
    assert.equal(missing.status, 404);
  } finally {
    await app.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('V5 summary + compare service: evaluation link drives summary and version guard', () => {
  const store = new EvalSqliteStore(':memory:', { autoSeed: false });
  const service = createV5Service({
    store,
    v4RouteDeps: {
      systemDagStore: { get: () => sampleDag() },
    } as any,
    publicBaseUrl: 'http://127.0.0.1:7280',
  });
  const evalRecord = (evalId: string, runId: string, version: string) => ({
    evalId,
    runId,
    systemId: 'sys_test',
    systemName: '测试体系',
    systemVersion: version,
    sides: ['蓝方'],
    overallScore: 72,
    gateVerdict: 'WARNING' as const,
    availableWeightRatio: 0.8,
    sideSummaries: [],
    overall: sampleEval(),
    bySide: { 蓝方: sampleEval() },
    createdAt: '2026-11-30T00:00:00.000Z',
  });
  try {
    store.saveV4Evaluation(evalRecord('eval-a', 'run-a', '1.0.0'));
    store.saveV4Evaluation(evalRecord('eval-b', 'run-b', '2.0.0'));
    const baseLink = {
      sourceInstance: 'local',
      taskId: 'task-svc',
      roundNumber: 1,
      linkKind: 'evaluation' as const,
      isLatest: true,
      focusSide: '蓝方',
      createdAt: '2026-11-30T00:00:00.000Z',
      updatedAt: '2026-11-30T00:00:00.000Z',
    };
    store.saveF1TaskLink({
      ...baseLink,
      identityKey: 'ks1',
      roundId: 'round-001',
      runId: 'run-a',
      evalId: 'eval-a',
      systemId: 'sys_test',
      systemVersion: '1.0.0',
    });
    store.saveF1TaskLink({
      ...baseLink,
      identityKey: 'ks2',
      roundId: 'round-002',
      runId: 'run-b',
      evalId: 'eval-b',
      systemId: 'sys_test',
      systemVersion: '2.0.0',
    });
    store.saveF1TaskLink({
      ...baseLink,
      identityKey: 'kr1',
      roundId: 'round-001',
      runId: 'run-a',
      linkKind: 'run',
      healthReport: { missingRecommendedTables: ['Tick'], d6SuspectedMissing: true },
    });
    store.saveF1TaskLink({
      ...baseLink,
      identityKey: 'kr2',
      roundId: 'round-002',
      runId: 'run-b',
      linkKind: 'run',
      healthReport: { missingRecommendedTables: [], d6SuspectedMissing: false },
    });

    const summary = service.getSummary('local', 'task-svc', 'round-001');
    assert.equal(summary.ok, true);
    if (summary.ok) {
      const payload = summary.payload as any;
      assert.equal(payload.overallScore, 72);
      assert.deepEqual(payload.summaryV2.radar.dimensions, ['火力', '生存']);
      assert.ok(String(payload.deepLink.cockpit).includes('evalId=eval-a'));
    }

    const compare = service.compareRounds('local', 'task-svc', 'round-001', 'round-002');
    assert.equal(compare.ok, true);
    if (compare.ok) {
      assert.equal(compare.payload.comparable, false);
      assert.ok(compare.payload.reasons.includes('version_changed'));
      assert.ok(compare.payload.reasons.includes('coverage_changed'));
      assert.ok(compare.payload.deltas.every((d) => d.degraded === true));
      assert.ok(compare.payload.summary.includes('不可比'));
    }
  } finally {
    store.close();
  }
});

test('V5 tactical feedback: deterministic grade/diagnostics from EvaluationDagOutput', () => {
  const feedback = buildTacticalFeedback({
    evaluation: sampleEval(),
    dag: sampleDag(),
    situation: { sides: ['蓝方'] } as any,
    runId: 'run_feedback',
    focusSide: '蓝方',
  });
  assert.equal(feedback.tacticalGrade, 'B');
  assert.equal(feedback.evaluatedSide, '蓝方');
  assert.equal(feedback.runId, 'run_feedback');
  assert.ok(feedback.weaknessDiagnostics.length >= 1);
  assert.ok(feedback.weaknessDiagnostics.every((w) => w.benchmarkValue === 80));
  assert.ok(feedback.weaknessDiagnostics.some((w) => w.dimension === '火力'));
  assert.ok(Object.keys(feedback.recommendedDoctrinePatches).length > 0);
});

test('V5 ingest job recovery marks non-terminal jobs interrupted on restart', () => {
  const store = new EvalSqliteStore(':memory:', { autoSeed: false });
  const service = createV5Service({
    store,
    v4RouteDeps: { systemDagStore: { get: () => sampleDag() } } as any,
    publicBaseUrl: 'http://127.0.0.1:7280',
  });
  try {
    store.saveF1IngestJob({
      jobId: 'job-interrupted',
      identityKey: 'local:task:round-001:run-x',
      sourceInstance: 'local',
      taskId: 'task',
      roundId: 'round-001',
      runId: 'run-x',
      status: 'evaluating',
      stage: 'evaluating',
      progress: 0.7,
      warnings: [],
      createdAt: '2026-11-30T00:00:00.000Z',
      updatedAt: '2026-11-30T00:00:00.000Z',
    });
    assert.equal(service.recoverInterruptedJobs(), 1);
    const recovered = store.getF1IngestJob('job-interrupted');
    assert.equal(recovered?.status, 'failed');
    assert.equal(recovered?.errorCode, 'f1_job_interrupted');
  } finally {
    store.close();
  }
});

test('V5 live_push 9Hz smoke: 90 compact frames accepted without backpressure', async (t) => {
  const dir = tmpDir('v5-live-perf-');
  const { createEvalApp } = await import('../src/server.ts');
  const app = await createEvalApp({ dbPath: path.join(dir, 'eval.db'), autoSeed: false });
  await new Promise<void>((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  const { port } = app.server.address() as AddressInfo;
  const base = `http://127.0.0.1:${port}`;
  try {
    const created = await fetch(`${base}/api/realtime/live-sessions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        taskId: 'task-perf',
        roundId: 'round-001',
        serverId: 's1',
        sampling: { everyN: 1, maxFrameBytes: 262144 },
      }),
    });
    const session = (await created.json()) as { sessionId: string };
    assert.ok(session.sessionId);

    const frameLine = JSON.stringify({
      receivedAt: '2026-11-30T00:00:00.000Z',
      serverId: 's1',
      scenarioTime: '2026-06-01T04:00:00Z',
      frame: {
        Scenario: {
          Time: '2026-06-01T04:00:00Z',
          Sides: [
            { Name: '红方', Contacts: [] },
            { Name: '蓝方', Contacts: [] },
          ],
          ActiveUnits: [],
        },
      },
    });
    const ndjson = Array.from({ length: 90 }, () => JSON.stringify({ frameLine })).join('\n') + '\n';
    const startedAt = Date.now();
    const res = await fetch(
      `${base}/api/realtime/live-sessions/${session.sessionId}/frames`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-ndjson' },
        body: ndjson,
      },
    );
    const elapsed = Date.now() - startedAt;
    assert.equal(res.status, 200, '90 帧单请求不应触发 429 背压');
    const json = (await res.json()) as { applied: number; session: { framesApplied: number } };
    assert.equal(json.applied, 90);
    assert.equal(json.session.framesApplied, 90);
    assert.ok(elapsed < 10_000, `90 帧处理耗时 ${elapsed}ms，超过 10s 烟测阈值`);
  } finally {
    await app.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('V5 summary builder: deterministic mapping and no fake benchmark', () => {
  const summary = buildEvalSummaryV2({ evaluation: sampleEval(), dag: sampleDag() });
  assert.deepEqual(summary.radar.dimensions, ['火力', '生存']);
  assert.deepEqual(summary.radar.scores, [68, 76]);
  assert.equal(summary.radar.benchmarkSource, 'none');
  assert.deepEqual(summary.radar.benchmark, []);
  assert.equal(summary.bars.length, 2);
  assert.ok(summary.conclusionTitle.includes('B'));
  assert.ok(summary.conclusionTitle.includes('WARNING'));
  assert.ok(summary.conclusion.includes('火力'));
  assert.ok(summary.kpis.some((k) => k.atomRef === 'weapon.munition'));

  const withBaseline = buildEvalSummaryV2({
    evaluation: sampleEval(),
    dag: { ...sampleDag(), baselineScores: { eff_a: 80, eff_b: 80 } },
  });
  assert.equal(withBaseline.radar.benchmarkSource, 'system_baseline');
  assert.deepEqual(withBaseline.radar.benchmark, [80, 80]);
});

function findSampleCsvDir(): string | null {
  const base = path.resolve(import.meta.dirname, '..', '..', 'LabConsole', 'outputs', 'm6-verify-runs');
  if (!fs.existsSync(base)) return null;
  const stack = [base];
  while (stack.length) {
    const dir = stack.pop()!;
    if (path.basename(dir) === 'EventExport_CSV') {
      try {
        if (fs.readdirSync(dir).some((f) => f.toLowerCase().endsWith('.csv'))) return dir;
      } catch {
        // ignore
      }
    }
    let entries: fs.Dirent[] = [];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of entries) {
      if (e.isDirectory() && !e.isSymbolicLink()) stack.push(path.join(dir, e.name));
    }
  }
  return null;
}

test('V5 ingest run (HTTP): async job persists run + health, summary clearly 404 before eval', async (t) => {
  const sample = findSampleCsvDir();
  if (!sample) {
    t.skip('no sample CSV directory available');
    return;
  }
  const root = path.resolve(sample, '..', '..', '..', '..');
  const outsideBatch = tmpDir('v5-batch-outside-');
  const dir = tmpDir('v5-ingest-');
  const prevAllow = process.env.F1_EVENT_EXPORT_ALLOWLIST;
  process.env.F1_EVENT_EXPORT_ALLOWLIST = root;
  const { createEvalApp } = await import('../src/server.ts');
  const app = await createEvalApp({
    dbPath: path.join(dir, 'eval.db'),
    autoSeed: false,
  });
  await new Promise<void>((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  const { port } = app.server.address() as AddressInfo;
  const base = `http://127.0.0.1:${port}`;
  try {
    const body = {
      taskContext: {
        contractVersion: 'v5.0',
        sourceInstance: 'test',
        taskId: 'task-v5-1',
        roundId: 'round-001',
        roundNumber: 1,
        stage: 3,
        scenarioName: 'sample',
      },
      runId: 'run-v5-1',
      csvDir: sample,
      sourceKind: 'single_run',
      terminalOutcome: 'done',
      partial: false,
    };
    const res = await fetch(`${base}/api/v5/ingest/run`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    assert.equal(res.status, 202);
    const accepted = (await res.json()) as { jobId: string };
    assert.ok(accepted.jobId);

    // 幂等重放
    const replay = await fetch(`${base}/api/v5/ingest/run`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    assert.equal(replay.status, 200);
    const replayJson = (await replay.json()) as { idempotent?: boolean; jobId?: string };
    assert.equal(replayJson.idempotent, true);
    assert.equal(replayJson.jobId, accepted.jobId);

    let job: any = null;
    for (let i = 0; i < 100; i += 1) {
      const r = await fetch(`${base}/api/v5/jobs/${accepted.jobId}`);
      job = (await r.json()) as { job: any };
      if (['done', 'degraded', 'failed'].includes(job?.job?.status)) break;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    assert.ok(job?.job, 'job view must be available');
    assert.ok(['done', 'degraded'].includes(job.job.status), `unexpected status ${job.job.status}`);
    assert.ok(job.job.health.totalFiles > 0);
    assert.equal(job.job.runId, 'run-v5-1');

    const runs = await fetch(`${base}/api/runs`).then((r) => r.json());
    assert.ok(
      (runs.runs as Array<{ runId: string }>).some((r) => r.runId === 'run-v5-1'),
      'run should be persisted',
    );

    const summary = await fetch(
      `${base}/api/v5/tasks/task-v5-1/rounds/round-001/summary`,
    );
    assert.equal(summary.status, 404);
    const summaryJson = (await summary.json()) as { errorCode?: string };
    assert.equal(summaryJson.errorCode, 'f1_summary_not_found');

    // batch：路径安全失败应快速失败，不进入 Study 建组
    writeCsv(path.join(outsideBatch, 'EventExport_CSV', 'SimInfo.csv'));
    const batchRes = await fetch(`${base}/api/v5/ingest/batch`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        taskContext: {
          contractVersion: 'v5.0',
          sourceInstance: 'test',
          taskId: 'task-v5-batch',
          roundId: 'round-001',
          roundNumber: 1,
          stage: 4,
        },
        sourceKind: 'mc_batch',
        systemId: 'sys_missing',
        batchCases: [
          {
            caseId: 'case-outside',
            caseName: 'outside',
            csvDir: outsideBatch,
          },
        ],
      }),
    });
    assert.equal(batchRes.status, 202);
    const batchAccepted = (await batchRes.json()) as { jobId: string };
    let batchJob: any = null;
    for (let i = 0; i < 50; i += 1) {
      const r = await fetch(`${base}/api/v5/jobs/${batchAccepted.jobId}`);
      batchJob = (await r.json()) as { job: any };
      if (['done', 'degraded', 'failed'].includes(batchJob?.job?.status)) break;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    assert.equal(batchJob?.job?.status, 'failed');
    assert.equal(batchJob?.job?.errorCode, 'f1_path_outside_allowlist');

    // archive-scan dryRun：清单来自 proxy，不扫盘
    const archiveRes = await fetch(`${base}/api/v5/ingest/archive-scan`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        dryRun: true,
        entries: [
          {
            sourceInstance: 'test',
            taskId: 'task-v5-1',
            roundId: 'round-001',
            runId: 'run-archive-1',
            csvDir: sample,
            terminalOutcome: 'done',
          },
        ],
      }),
    });
    assert.equal(archiveRes.status, 200);
    const archiveJson = (await archiveRes.json()) as {
      created: number;
      invalid: number;
      results: Array<{ would?: string }>;
    };
    assert.equal(archiveJson.created, 1);
    assert.equal(archiveJson.invalid, 0);
    assert.equal(archiveJson.results[0]?.would, 'create');

    const archiveReal = await fetch(`${base}/api/v5/ingest/archive-scan`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        entries: [
          {
            sourceInstance: 'test',
            taskId: 'task-v5-1',
            roundId: 'round-001',
            runId: 'run-archive-2',
            csvDir: sample,
            terminalOutcome: 'done',
          },
        ],
      }),
    });
    assert.equal(archiveReal.status, 200);
    const realJson = (await archiveReal.json()) as {
      created: number;
      results: Array<{ jobId?: string }>;
    };
    assert.equal(realJson.created, 1);
    const archiveJobId = realJson.results[0]?.jobId;
    assert.ok(archiveJobId);
    let archiveJob: any = null;
    for (let i = 0; i < 100; i += 1) {
      const r = await fetch(`${base}/api/v5/jobs/${archiveJobId}`);
      archiveJob = (await r.json()) as { job: any };
      if (['done', 'degraded', 'failed'].includes(archiveJob?.job?.status)) break;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    assert.ok(['done', 'degraded'].includes(archiveJob?.job?.status));
  } finally {
    if (prevAllow === undefined) delete process.env.F1_EVENT_EXPORT_ALLOWLIST;
    else process.env.F1_EVENT_EXPORT_ALLOWLIST = prevAllow;
    await app.close();
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(outsideBatch, { recursive: true, force: true });
  }
});
