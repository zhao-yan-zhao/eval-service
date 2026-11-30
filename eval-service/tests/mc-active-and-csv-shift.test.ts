import assert from 'node:assert/strict';
import fs from 'node:fs';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { readCsvTable } from '../src/adapters/csv-adapter.ts';
import { createEvalApp } from '../src/server.ts';

test('MC 数据源激活与混合旧格式 CSV 行列错位防御', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'f1-mc-active-'));
  const csvDir = path.join(tmpDir, 'EventExport_CSV');
  fs.mkdirSync(csvDir, { recursive: true });

  // 1) 验证 readCsvTable 在 Scenario,MC_Run,TimelineID 表头下遇到缺失前两列的旧格式行时能自动对齐
  const fuelCsvPath = path.join(csvDir, '2026-11-29_0.52.38_FuelConsumed.csv');
  const tid1 = '5e2de362-2788-4e4b-aa4b-19ef8d3c49b5';
  const tid2 = '16f3b117-39bd-4696-a072-8b77295976c6';
  fs.writeFileSync(
    fuelCsvPath,
    '\uFEFF' +
      [
        'Scenario,MC_Run,TimelineID,Time,UnitID,UnitName,UnitClass,UnitSide,FuelQuantity,FuelType,MiscInfo',
        `航母侦歼,1,${tid1},11/05/2026 02:22:24.000,ZYKT0G-0HNPPGRAQ5C6C,Z-20F,Z-20F,红方,0.015,2001,`,
        `${tid2},11/18/2024 13:01:29.049,QOO9MJ-0HN87Q43PPOI4,MiG-31K Foxhound,MiG-31K Foxhound,2,0.146,2001,`,
      ].join('\n'),
    'utf8',
  );

  const parsedFuel = readCsvTable(fuelCsvPath);
  assert.equal(parsedFuel.rows.length, 2);
  assert.equal(parsedFuel.rows[0].data.TimelineID, tid1);
  assert.equal(parsedFuel.rows[0].data.UnitID, 'ZYKT0G-0HNPPGRAQ5C6C');
  assert.equal(parsedFuel.rows[1].data.TimelineID, tid2);
  assert.equal(parsedFuel.rows[1].data.UnitID, 'QOO9MJ-0HN87Q43PPOI4');
  assert.equal(parsedFuel.rows[1].data.Scenario, '');
  assert.equal(parsedFuel.rows[1].data.MC_Run, '');

  // 流式大文件/限行路径同样验证
  const parsedStream = readCsvTable(fuelCsvPath, { maxRows: 10 });
  assert.equal(parsedStream.rows.length, 2);
  assert.equal(parsedStream.rows[1].data.TimelineID, tid2);
  assert.equal(parsedStream.rows[1].data.UnitID, 'QOO9MJ-0HN87Q43PPOI4');

  // 2) 构造包含 2 局 MC 的标准 CSV 目录，验证 POST /api/data-sources/active 不再报错
  fs.unlinkSync(fuelCsvPath);
  const mcTid1 = '7d1cf357-9471-4f95-90d2-eb152006e75f';
  const mcTid2 = '8878537e-c879-488c-a3c3-1ad233cb722e';
  const mcId = '36503733-f1bd-4058-b1b4-4894a15e53f4';

  fs.writeFileSync(
    path.join(csvDir, '2026-11-28_0.31.14_SimInfo.csv'),
    '\uFEFF' +
      [
        'TimelineID,Time,MonteCarloID,MonteCarloIteration,ScnName,ReferenceTime',
        `${mcTid1},11/05/2026 02:22:18,${mcId},1,航母侦歼,11/05/2026 02:22:19`,
        `${mcTid2},11/05/2026 02:22:18,${mcId},2,航母侦歼,11/05/2026 02:22:19`,
      ].join('\n'),
    'utf8',
  );
  fs.writeFileSync(
    path.join(csvDir, '2026-11-28_0.31.14_SideCreated.csv'),
    '\uFEFF' +
      [
        'Scenario,MC_Run,TimelineID,Time,SideID,SideName',
        `航母侦歼,1,${mcTid1},11/05/2026 02:22:18,side-red,红方`,
        `航母侦歼,1,${mcTid1},11/05/2026 02:22:18,side-blue,蓝方`,
        `航母侦歼,2,${mcTid2},11/05/2026 02:22:18,side-red,红方`,
        `航母侦歼,2,${mcTid2},11/05/2026 02:22:18,side-blue,蓝方`,
      ].join('\n'),
    'utf8',
  );
  fs.writeFileSync(
    path.join(csvDir, '2026-11-28_0.31.14_UnitCreated.csv'),
    '\uFEFF' +
      [
        'Scenario,MC_Run,TimelineID,Time,UnitID,UnitName,UnitType,UnitClass,UnitSide',
        `航母侦歼,1,${mcTid1},11/05/2026 02:22:18,u1,J-15,飞机,J-15,红方`,
        `航母侦歼,2,${mcTid2},11/05/2026 02:22:18,u2,F-35C,飞机,F-35C,蓝方`,
      ].join('\n'),
    'utf8',
  );

  const app = await createEvalApp({
    dbPath: path.join(tmpDir, 'eval.db'),
    dataSourcesPath: path.join(tmpDir, 'simulation-data-sources.json'),
    autoSeed: false,
  });
  await new Promise<void>((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  const { port } = app.server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    const sourceId = 'ds_mc_test';
    const upsertRes = await fetch(`${baseUrl}/api/data-sources`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: sourceId,
        name: '航母侦歼',
        kind: 'csv_dir',
        path: tmpDir,
        enabled: true,
      }),
    });
    assert.equal(upsertRes.status, 200);

    const activeRes = await fetch(`${baseUrl}/api/data-sources/active`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sourceId }),
    });
    const activeJson = (await activeRes.json()) as {
      ok: boolean;
      activeSourceId: string;
      runId: string;
      isMonteCarlo?: boolean;
      importedRunCount?: number;
      dataSources: Array<{ source: { id: string }; importedRunId?: string }>;
    };

    assert.equal(activeRes.status, 200);
    assert.equal(activeJson.ok, true);
    assert.equal(activeJson.activeSourceId, sourceId);
    assert.equal(activeJson.isMonteCarlo, true);
    assert.equal(activeJson.importedRunCount, 2);
    assert.equal(activeJson.runId, `${sourceId}__mc_1`);

    const dsStatus = activeJson.dataSources.find((d) => d.source.id === sourceId);
    assert.ok(dsStatus);
    assert.equal(dsStatus.importedRunId, `${sourceId}__mc_1`);

    const listRes = await fetch(`${baseUrl}/api/data-sources`);
    const listJson = (await listRes.json()) as {
      ok: boolean;
      activeSourceId: string;
      activeRunId: string;
    };
    assert.equal(listRes.status, 200);
    assert.equal(listJson.activeRunId, `${sourceId}__mc_1`);
  } finally {
    await new Promise<void>((resolve) => app.server.close(() => resolve()));
    app.sqliteStore.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
