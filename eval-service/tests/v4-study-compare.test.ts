import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import { scanParentDirectoryForCases } from '../src/adapters/csv-adapter.ts';
import { EvalSqliteStore } from '../src/adapters/sqlite-store.ts';
import {
  buildStudyComparison,
  cohensD,
  computeDescriptiveStats,
  computeParetoFrontier,
  mannWhitneyU,
  welchTTest,
} from '../src/engine/mc-statistics.ts';
import { createEvalApp } from '../src/server.ts';
import {
  deriveCockpitMode,
  groupRunsIntoCases,
  isSameCaseIdentity,
  type SelectedCaseGroup,
} from '../src/ui/components/cockpit/cockpit-grouping.ts';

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

function writeSyntheticCaseCsvs(caseDir: string, mcRuns: number, lossEveryRun: boolean): void {
  const csvDir = path.join(caseDir, 'EventExport_CSV');
  fs.mkdirSync(csvDir, { recursive: true });

  const simRows = [
    'Scenario,MonteCarloID,MonteCarloIteration,TimelineID,Time,ReferenceTime',
  ];
  const sideRows = ['Scenario,MC_Run,TimelineID,Time,SideName,SideID'];
  const unitRows = [
    'Scenario,MC_Run,TimelineID,Time,UnitID,UnitName,UnitSide,UnitClass,UnitType',
  ];
  const destRows = [
    'Scenario,MC_Run,TimelineID,Time,UnitID,UnitName,UnitSide,UnitClass,UnitType',
  ];

  for (let i = 1; i <= mcRuns; i += 1) {
    const tid = `tl-${path.basename(caseDir)}-${i}`;
    simRows.push(`TestScn,mc-${path.basename(caseDir)},${i},${tid},0,0`);
    sideRows.push(`TestScn,${i},${tid},0,红方,s1`);
    sideRows.push(`TestScn,${i},${tid},0,蓝方,s2`);
    unitRows.push(`TestScn,${i},${tid},0,r1-${i},Red1,红方,J-16,Aircraft`);
    unitRows.push(`TestScn,${i},${tid},0,b1-${i},Blue1,蓝方,F-35C,Aircraft`);
    unitRows.push(`TestScn,${i},${tid},0,b2-${i},Blue2,蓝方,F-35C,Aircraft`);
    destRows.push(`TestScn,${i},${tid},100,b1-${i},Blue1,蓝方,F-35C,Aircraft`);
    if (lossEveryRun) {
      destRows.push(`TestScn,${i},${tid},120,r1-${i},Red1,红方,J-16,Aircraft`);
    }
  }

  fs.writeFileSync(path.join(csvDir, '2026-11-28_0.31.14_SimInfo.csv'), simRows.join('\n'), 'utf-8');
  fs.writeFileSync(path.join(csvDir, '2026-11-28_0.31.14_SideCreated.csv'), sideRows.join('\n'), 'utf-8');
  fs.writeFileSync(path.join(csvDir, '2026-11-28_0.31.14_UnitCreated.csv'), unitRows.join('\n'), 'utf-8');
  fs.writeFileSync(path.join(csvDir, '2026-11-28_0.31.14_UnitDestroyed.csv'), destRows.join('\n'), 'utf-8');
}

describe('Multi-Variant Study & Monte Carlo Batch Comparison', () => {
  it('1. mc-statistics computes descriptive stats, Welch t-test, Mann-Whitney U, Cohen d, and Pareto frontier accurately', () => {
    const base = [60, 62, 64, 58, 61, 63, 59, 60];
    const variant = [80, 82, 79, 85, 81, 83, 78, 84];

    const sBase = computeDescriptiveStats(base);
    assert.ok(sBase);
    assert.equal(sBase.n, 8);
    assert.equal(sBase.mean, 60.875);
    assert.ok(sBase.ci95[0] < sBase.mean && sBase.ci95[1] > sBase.mean);

    const w = welchTTest(base, variant);
    assert.ok(w);
    assert.ok(w.pValue < 0.001);
    assert.equal(w.sigLabel, '***');

    const mw = mannWhitneyU(base, variant);
    assert.ok(mw);
    assert.ok(mw.pValue < 0.01);

    const cd = cohensD(base, variant);
    assert.ok(cd);
    assert.ok(cd.d > 5);
    assert.equal(cd.magnitude, 'large');

    const pareto = computeParetoFrontier(
      [
        { id: 'A', label: 'A', x: 70, y: 80 },
        { id: 'B', label: 'B', x: 85, y: 75 },
        { id: 'C', label: 'C', x: 65, y: 70 },
      ],
      { xHigherIsBetter: true, yHigherIsBetter: true },
    );
    assert.equal(pareto.find((p) => p.id === 'A')?.isParetoOptimal, true);
    assert.equal(pareto.find((p) => p.id === 'B')?.isParetoOptimal, true);
    assert.equal(pareto.find((p) => p.id === 'C')?.isParetoOptimal, false);

    const cmp = buildStudyComparison({
      studyId: 'st1',
      studyName: 'Test Study',
      systemId: 'sys1',
      systemName: 'Test Sys',
      targetSide: '红方',
      baselineCaseId: 'c1',
      cases: [
        { caseId: 'c1', caseName: 'Base', dirPath: '/a', csvDir: '/a', isBaseline: true },
        { caseId: 'c2', caseName: 'Var1', dirPath: '/b', csvDir: '/b', isBaseline: false },
      ],
      runEvals: [
        ...base.map((sc, idx) => ({
          caseId: 'c1',
          runId: `r1_${idx}`,
          mcRun: idx + 1,
          status: 'done' as const,
          overallScore: sc,
          rawOverallScore: sc,
          gateVerdict: 'PASS' as const,
          nodes: [
            { nodeId: 'd1', label: '态势感知', nodeType: 'domain' as const, depth: 1, weight: 0.4, score: sc },
            { nodeId: 'm1', label: '首次发现距离', nodeType: 'metric' as const, depth: 3, parentId: 'd1', isObjectiveMetric: true, score: null, rawValue: 100 + idx, unit: 'km' },
          ],
        })),
        ...variant.map((sc, idx) => ({
          caseId: 'c2',
          runId: `r2_${idx}`,
          mcRun: idx + 1,
          status: 'done' as const,
          overallScore: sc,
          rawOverallScore: sc,
          gateVerdict: 'PASS' as const,
          nodes: [
            { nodeId: 'd1', label: '态势感知', nodeType: 'domain' as const, depth: 1, weight: 0.4, score: sc },
            { nodeId: 'm1', label: '首次发现距离', nodeType: 'metric' as const, depth: 3, parentId: 'd1', isObjectiveMetric: true, score: null, rawValue: 130 + idx, unit: 'km' },
          ],
        })),
      ],
    });
    assert.equal(cmp.overviewCards.length, 2);
    assert.ok((cmp.overviewCards[1]?.deltaFromBaseline ?? 0) > 15);
    assert.ok(cmp.markdownReport.includes('Test Study'));
    const d1Row = cmp.diffMatrix.find((r) => r.nodeId === 'd1');
    assert.equal(d1Row?.weight, 0.4);
    const m1Row = cmp.diffMatrix.find((r) => r.nodeId === 'm1');
    assert.equal(m1Row?.isObjectiveMetric, true);
    assert.equal(m1Row?.unit, 'km');
    assert.ok((m1Row?.cells['c1']?.stats?.mean ?? 0) > 100);
    assert.equal(m1Row?.cells['c2']?.delta, 30);
  });

  it('2. scanParentDirectoryForCases discovers multiple case folders and v4_studies persists in SQLite', () => {
    const parent = makeTmpDir('eval-mod3-scan-');
    writeSyntheticCaseCsvs(path.join(parent, '基础案'), 2, true);
    writeSyntheticCaseCsvs(path.join(parent, '变量案A'), 2, false);

    const scanned = scanParentDirectoryForCases(parent);
    assert.equal(scanned.cases.length, 2);
    assert.equal(scanned.cases[0]?.runCount, 2);
    assert.equal(scanned.cases[1]?.runCount, 2);

    const dbPath = path.join(parent, 'study.db');
    const sqlite = new EvalSqliteStore(dbPath, { autoSeed: true });
    const saved = sqlite.saveV4Study({
      studyId: 'study_test_1',
      name: 'SQLite Study',
      systemId: 'sys_v4_metrics_guide_full',
      baselineCaseId: scanned.cases[0]!.caseId,
      cases: scanned.cases as unknown as Array<Record<string, unknown>>,
    });
    assert.equal(saved.studyId, 'study_test_1');
    assert.equal(sqlite.listV4Studies().length, 1);
    assert.equal(sqlite.getStats().counts.v4Studies, 1);
    assert.equal(sqlite.deleteV4Study('study_test_1'), true);
    assert.equal(sqlite.listV4Studies().length, 0);
    sqlite.close();
  });

  it('3. REST API /api/v4/studies/* full lifecycle (scan-dir, save, run batch, poll job, report, delete)', async () => {
    const parent = makeTmpDir('eval-mod3-api-');
    writeSyntheticCaseCsvs(path.join(parent, '基础案'), 2, true);
    writeSyntheticCaseCsvs(path.join(parent, '变量案A'), 2, false);

    const dbPath = path.join(parent, 'api-study.db');
    const dataSourcesPath = path.join(parent, 'data-sources.json');
    const app = await createEvalApp({ dbPath, dataSourcesPath });
    await new Promise<void>((resolve) => app.server.listen(0, '127.0.0.1', () => resolve()));
    const addr = app.server.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;
    const baseUrl = `http://127.0.0.1:${port}`;
    try {
      const scanRes = await fetch(`${baseUrl}/api/v4/studies/scan-dir`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ parentDir: parent }),
      });
      assert.equal(scanRes.status, 200);
      const scanJson = (await scanRes.json()) as { ok: boolean; cases: Array<{ caseId: string; caseName: string; dirPath: string; csvDir: string }> };
      assert.equal(scanJson.ok, true);
      assert.equal(scanJson.cases.length, 2);

      const saveRes = await fetch(`${baseUrl}/api/v4/studies`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: 'API E2E Study',
          systemId: 'sys_v4_metrics_guide_full',
          targetSide: '红方',
          baselineCaseId: scanJson.cases[0]!.caseId,
          // 刻意传入不含 EventExport_CSV 后缀的父目录，验证自动 locateCsvDirectory 与非 0% 覆盖实证产出
          cases: scanJson.cases.map((c) => ({ ...c, csvDir: c.dirPath })),
        }),
      });
      assert.equal(saveRes.status, 200);
      const saveJson = (await saveRes.json()) as { ok: boolean; study: { studyId: string } };
      const studyId = saveJson.study.studyId;

      const runRes = await fetch(`${baseUrl}/api/v4/studies/${studyId}/run`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ maxRunsPerCase: 2 }),
      });
      assert.equal(runRes.status, 200);

      // Poll until job completes
      let jobStatus = 'running';
      for (let i = 0; i < 60 && jobStatus === 'running'; i += 1) {
        await new Promise((r) => setTimeout(r, 250));
        const jRes = await fetch(`${baseUrl}/api/v4/studies/${studyId}/job`);
        const jJson = (await jRes.json()) as { job?: { status: string; totalCells: number; completedCells: number } };
        if (jJson.job) {
          jobStatus = jJson.job.status;
        }
      }
      assert.equal(jobStatus, 'completed');

      const getRes = await fetch(`${baseUrl}/api/v4/studies/${studyId}`);
      const getJson = (await getRes.json()) as {
        study: {
          status: string;
          comparison?: {
            overviewCards: Array<{ stats: { mean: number } | null }>;
            markdownReport: string;
          };
        };
      };
      assert.equal(getJson.study.status, 'completed');
      assert.equal(getJson.study.comparison?.overviewCards.length, 2);
      assert.ok(
        getJson.study.comparison?.overviewCards.every((c) => c.stats !== null),
        'Parent dirPath without EventExport_CSV should still evaluate valid non-null scores',
      );
      assert.ok(getJson.study.comparison?.markdownReport.includes('API E2E Study'));

      // Verify scan-dir & study execution synced both cases into DataSourceStore and set baseline active
      const dsRes = await fetch(`${baseUrl}/api/data-sources`);
      assert.equal(dsRes.status, 200);
      const dsJson = (await dsRes.json()) as {
        ok: boolean;
        activeSourceId: string;
        dataSources: Array<{ source: { id: string; name: string }; importedRunId?: string }>;
      };
      const baseDs = dsJson.dataSources.find((d) => d.source.name === '基础案');
      const varDs = dsJson.dataSources.find((d) => d.source.name === '变量案A');
      assert.ok(baseDs, '基础案 should be synced to DataSourceStore');
      assert.ok(varDs, '变量案A should be synced to DataSourceStore');
      assert.ok(baseDs.importedRunId, '基础案 should have importedRunId');
      assert.ok(varDs.importedRunId, '变量案A should have importedRunId');
      const baselineDs = dsJson.dataSources.find(
        (d) => d.source.name === scanJson.cases[0]!.caseName,
      );
      assert.ok(baselineDs, 'baseline case should be synced to DataSourceStore');
      assert.equal(dsJson.activeSourceId, baselineDs.source.id);

      const repRes = await fetch(`${baseUrl}/api/v4/studies/${studyId}/report?format=markdown`);
      assert.equal(repRes.status, 200);
      const repText = await repRes.text();
      assert.ok(repText.includes('# 多方案蒙特卡洛对比评估报告：API E2E Study'));

      // Verify /rank (TOPSIS & VIKOR)
      const rankRes = await fetch(`${baseUrl}/api/v4/studies/${studyId}/rank`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ method: 'topsis' }),
      });
      assert.equal(rankRes.status, 200);
      const rankJson = (await rankRes.json()) as { ok: boolean; method: string; result: { ranking: unknown[] } };
      assert.equal(rankJson.ok, true);
      assert.equal(rankJson.method, 'topsis');
      assert.equal(rankJson.result.ranking.length, 2);

      // Verify second run hits cache (cached === true)
      const run2Res = await fetch(`${baseUrl}/api/v4/studies/${studyId}/run`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ maxRunsPerCase: 2 }),
      });
      assert.equal(run2Res.status, 200);
      let job2Status = 'running';
      let cachedCount = 0;
      for (let i = 0; i < 40 && job2Status === 'running'; i += 1) {
        await new Promise((r) => setTimeout(r, 150));
        const jRes = await fetch(`${baseUrl}/api/v4/studies/${studyId}/job`);
        const jJson = (await jRes.json()) as { job?: { status: string; cells: Array<{ cached?: boolean }> } };
        if (jJson.job) {
          job2Status = jJson.job.status;
          cachedCount = jJson.job.cells.filter((c) => c.cached).length;
        }
      }
      assert.equal(job2Status, 'completed');
      assert.equal(cachedCount, 4);

      const delRes = await fetch(`${baseUrl}/api/v4/studies/${studyId}`, { method: 'DELETE' });
      assert.equal(delRes.status, 200);
    } finally {
      await app.close();
    }
  });

  it('4. cockpit-grouping groups runs into cases and derives empty / single_run / single_case_mc / multi_case_compare / drill modes', () => {
    const groups = groupRunsIntoCases([
      {
        runId: 'r1',
        scenarioName: '航母侦歼 [MC #1]',
        scenarioPath: 'G:\\Eventexport\\航母侦歼\\EventExport_CSV',
        timelineId: 'tl-1',
        monteCarloId: 'mc-base',
        mcRun: 1,
        sourceKind: 'event_csv',
        startClock: '0',
        endClock: '10',
        totalGameSeconds: 10,
        sides: ['红方', '蓝方'],
        unitCount: 10,
        eventCount: 0,
        importedAt: '2026-11-29T00:00:00Z',
      },
      {
        runId: 'r2',
        scenarioName: '航母侦歼 [MC #2]',
        scenarioPath: 'G:\\Eventexport\\航母侦歼\\EventExport_CSV',
        timelineId: 'tl-2',
        monteCarloId: 'mc-base',
        mcRun: 2,
        sourceKind: 'event_csv',
        startClock: '0',
        endClock: '10',
        totalGameSeconds: 10,
        sides: ['红方', '蓝方'],
        unitCount: 10,
        eventCount: 0,
        importedAt: '2026-11-29T00:00:00Z',
      },
      {
        runId: 'study_bbb_mc1',
        scenarioName: '基础案 第1局',
        scenarioPath: 'G:\\Eventexport\\基础案\\EventExport_CSV',
        timelineId: 'tl-1',
        monteCarloId: 'mc-base',
        mcRun: 1,
        sourceKind: 'event_csv',
        startClock: '0',
        endClock: '10',
        totalGameSeconds: 10,
        sides: ['红方', '蓝方'],
        unitCount: 10,
        eventCount: 0,
        importedAt: '2026-11-29T01:00:00Z',
      },
      {
        runId: 'r3',
        scenarioName: '变量案 [MC #1]',
        scenarioPath: 'G:\\Eventexport\\变量案\\EventExport_CSV',
        timelineId: 'tl-3',
        monteCarloId: 'mc-var',
        mcRun: 1,
        sourceKind: 'event_csv',
        startClock: '0',
        endClock: '10',
        totalGameSeconds: 10,
        sides: ['红方', '蓝方'],
        unitCount: 10,
        eventCount: 0,
        importedAt: '2026-11-29T00:00:00Z',
      },
    ]);

    assert.equal(groups.length, 2);
    assert.equal(groups[0]?.runs.length, 2);
    assert.equal(groups[0]?.runs[0]?.label, '第 1 局');
    assert.equal(groups[0]?.runs[1]?.label, '第 2 局');

    assert.equal(deriveCockpitMode([], null), 'empty');

    const oneRun: SelectedCaseGroup[] = [
      {
        caseId: groups[0]!.caseId,
        caseName: groups[0]!.caseName,
        factorTag: '对照基线',
        dirPath: groups[0]!.dirPath,
        csvDir: groups[0]!.csvDir,
        isMonteCarlo: true,
        isBaseline: true,
        selectedRuns: [groups[0]!.runs[0]!],
      },
    ];
    assert.equal(deriveCockpitMode(oneRun, null), 'single_run');

    const oneCaseMulti: SelectedCaseGroup[] = [
      { ...oneRun[0]!, selectedRuns: groups[0]!.runs },
    ];
    assert.equal(deriveCockpitMode(oneCaseMulti, null), 'single_case_mc');

    const twoCases: SelectedCaseGroup[] = [
      oneCaseMulti[0]!,
      {
        caseId: groups[1]!.caseId,
        caseName: groups[1]!.caseName,
        factorTag: '变量方案',
        dirPath: groups[1]!.dirPath,
        csvDir: groups[1]!.csvDir,
        isMonteCarlo: true,
        isBaseline: false,
        selectedRuns: groups[1]!.runs,
      },
    ];
    assert.equal(deriveCockpitMode(twoCases, null), 'multi_case_compare');
    assert.equal(
      deriveCockpitMode(twoCases, {
        fromMode: 'multi_case_compare',
        caseName: '变量案',
        mcRun: 1,
        runId: 'r3',
      }),
      'single_run',
    );

    // 校验跨 caseId（已入库 mc:/path: 与 scan-dir 生成的 caseId）等价判定与路径规范化
    assert.equal(
      isSameCaseIdentity(
        { caseId: 'mc:mc-base', monteCarloId: 'mc-base', dirPath: 'G:\\Eventexport\\航母侦歼' },
        { caseId: 'scan_hash_123', monteCarloId: 'mc-base', dirPath: 'G:\\Eventexport\\航母侦歼' },
      ),
      true,
    );
    assert.equal(
      isSameCaseIdentity(
        { caseId: 'path:g:/eventexport/航母侦歼', dirPath: 'G:\\Eventexport\\航母侦歼\\EventExport_CSV\\' },
        { caseId: 'scan_hash_456', csvDir: 'g:/eventexport/航母侦歼/EventExport_CSV' },
      ),
      true,
    );
    assert.equal(
      isSameCaseIdentity(
        { caseId: 'mc:mc-base', dirPath: 'G:\\Eventexport\\航母侦歼' },
        { caseId: 'scan_hash_var', dirPath: 'G:\\Eventexport\\航母侦歼-变量案' },
      ),
      false,
    );
  });
});
