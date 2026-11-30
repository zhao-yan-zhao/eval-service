import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  DEFAULT_SIMULATIONS_DIR,
  DataSourceStore,
  REPO_ROOT,
  discoverLocalSimulationSources,
  probeSimulationPath,
  resolvePhysicalPath,
  toPortablePath,
} from '../src/adapters/data-source-store.ts';
import { ImportJobManager } from '../src/adapters/import-job-manager.ts';
import { EvalSqliteStore } from '../src/adapters/sqlite-store.ts';

function createTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test('DataSource Portability: relative path resolution, cross-machine repo healing & relocate', () => {
  const tmpDir = createTempDir('f1-ds-port-');
  const jsonFile = path.join(tmpDir, 'sources.json');
  const simDirA = path.join(tmpDir, 'sim_a');
  const simDirB = path.join(tmpDir, 'sim_b');
  fs.mkdirSync(simDirA, { recursive: true });
  fs.mkdirSync(simDirB, { recursive: true });
  fs.writeFileSync(path.join(simDirA, 'SimInfo.csv'), 'ScnName,TimelineID\nTestScnA,tl_1\n', 'utf-8');
  fs.writeFileSync(path.join(simDirB, 'SimInfo.csv'), 'ScnName,TimelineID\nTestScnB,tl_2\n', 'utf-8');

  // 1. 跨机器路径自愈：将其他电脑的绝对路径映射到当前 repoRoot 下的 demo-ui
  const fakeOldPcPath = 'Z:\\SomeOtherPC\\Workspace\\demo-ui\\proxy\\testdata\\bs-frames-sample.jsonl';
  const expectedRealPath = path.join(REPO_ROOT, 'demo-ui', 'proxy', 'testdata', 'bs-frames-sample.jsonl');
  if (fs.existsSync(expectedRealPath)) {
    const resolved = resolvePhysicalPath(fakeOldPcPath);
    assert.equal(path.resolve(resolved), path.resolve(expectedRealPath));
    assert.equal(toPortablePath(resolved), 'demo-ui/proxy/testdata/bs-frames-sample.jsonl');
  }

  // 2. DataSourceStore 路径重定向与探测
  const store = new DataSourceStore(jsonFile);
  store.upsert({
    id: 'custom_test_ds',
    name: '自定义测试数据源',
    kind: 'csv_dir',
    path: simDirA,
    enabled: true,
  });

  const beforeProbe = probeSimulationPath(simDirA, 'custom_test_ds');
  assert.equal(beforeProbe.accessible, true);
  assert.equal(beforeProbe.scenarioName, 'TestScnA');

  const relocated = store.relocateSourcePath('custom_test_ds', simDirB);
  assert.equal(relocated.scenarioName, 'TestScnB');
  assert.equal(path.resolve(store.getResolvedPath('custom_test_ds')!), path.resolve(simDirB));

  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('SQLite import_jobs: restart interruption marking, archive resume & chunked sqlite import', async () => {
  const tmpDir = createTempDir('f1-job-mgr-');
  const dbPath = path.join(tmpDir, 'test.db');
  const dsJsonPath = path.join(tmpDir, 'ds.json');
  const srcCsvDir = path.join(tmpDir, 'src_csv');
  const testSourceId = `test_arch_${Date.now().toString(36)}`;
  const dedicatedTarget = path.join(DEFAULT_SIMULATIONS_DIR, testSourceId);

  fs.mkdirSync(srcCsvDir, { recursive: true });
  fs.writeFileSync(path.join(srcCsvDir, 'SimInfo.csv'), 'ScnName,TimelineID\nResumeScn,tl_99\n', 'utf-8');
  fs.writeFileSync(
    path.join(srcCsvDir, 'SideCreated.csv'),
    'Time,SideID,SideName\n00:00:00,1,蓝方\n00:00:00,2,红方\n',
    'utf-8',
  );

  let sqliteStore: EvalSqliteStore | null = null;
  let sqliteStoreInitial: EvalSqliteStore | null = null;
  try {
    // 1. 验证重启自动把 running 任务转为 interrupted
    sqliteStoreInitial = new EvalSqliteStore(dbPath, { autoSeed: false });
    sqliteStoreInitial.upsertImportJob({
      jobId: 'job_crash_1',
      sourceId: testSourceId,
      sourceName: 'Crash Test',
      jobType: 'archive',
      status: 'running',
      totalFiles: 2,
      processedFiles: 1,
      totalBytes: 200,
      processedBytes: 100,
      completedFiles: ['SimInfo.csv'],
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });
    sqliteStoreInitial.close?.();

    // 重新打开数据库模拟服务重启
    sqliteStore = new EvalSqliteStore(dbPath, { autoSeed: false });
    const recoveredJob = sqliteStore.getImportJob('job_crash_1');
    assert.ok(recoveredJob);
    assert.equal(recoveredJob.status, 'interrupted');
    assert.deepEqual(recoveredJob.completedFiles, ['SimInfo.csv']);

    // 2. 验证从断点恢复归档任务（跳过已完成文件并最终将路径指向专用仓）
    const dsStore = new DataSourceStore(dsJsonPath);
    dsStore.upsert({
      id: testSourceId,
      name: 'Resume Archive Test',
      kind: 'csv_dir',
      path: srcCsvDir,
      enabled: true,
    });

    const events: string[] = [];
    const manager = new ImportJobManager({
      getSqliteStore: () => sqliteStore!,
      dataSourceStore: dsStore,
      broadcast: (evt) => events.push(evt),
    });

    const resumed = await manager.resumeJob('job_crash_1');
    assert.equal(resumed.jobId, 'job_crash_1');

    // 等待后台异步完成
    for (let i = 0; i < 40; i += 1) {
      const cur = manager.getJob('job_crash_1');
      if (cur && (cur.status === 'completed' || cur.status === 'failed')) break;
      await new Promise((r) => setTimeout(r, 50));
    }

    const finished = manager.getJob('job_crash_1');
    assert.equal(finished?.status, 'completed');
    assert.equal(finished?.percent, 100);
    assert.ok(fs.existsSync(path.join(dedicatedTarget, 'SideCreated.csv')));

    // 验证数据源路径已自动转为专用仓相对路径
    const updatedDs = dsStore.get(testSourceId);
    assert.equal(updatedDs?.path, `data/simulations/${testSourceId}`);

    // 3. 验证 SQLite 分批入库任务
    const sqlJob = await manager.startSqliteImportJob(testSourceId);
    for (let i = 0; i < 40; i += 1) {
      const cur = manager.getJob(sqlJob.jobId);
      if (cur && (cur.status === 'completed' || cur.status === 'failed')) break;
      await new Promise((r) => setTimeout(r, 50));
    }
    const sqlFinished = manager.getJob(sqlJob.jobId);
    assert.equal(sqlFinished?.status, 'completed');
    const savedRun = sqliteStore.getRunSituation(testSourceId);
    assert.ok(savedRun);
    assert.equal(savedRun.scenarioName, 'Resume Archive Test');

    // 4. 验证 deleteRun 级联删除该场次数据
    const deleted = sqliteStore.deleteRun(testSourceId);
    assert.equal(deleted, true);
    assert.equal(sqliteStore.getRunSituation(testSourceId), null);
    assert.equal(sqliteStore.listRuns().length, 0);
  } finally {
    try {
      sqliteStoreInitial?.close?.();
      sqliteStore?.close?.();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {
      // Windows 句柄延迟释放容错
    }
    if (fs.existsSync(dedicatedTarget)) {
      fs.rmSync(dedicatedTarget, { recursive: true, force: true });
    }
  }
});

test('DataSourceStore: offline builtin deletion, dismissedBuiltinIds, temp auto-prune & 55th preset guard', () => {
  const tmpDir = createTempDir('f1-ds-cleanup-');
  const jsonFile = path.join(tmpDir, 'sources.json');
  const onlineBuiltinDir = path.join(tmpDir, 'online_gj11');
  const offlineBuiltinDir = path.join(tmpDir, 'missing_gj11');
  const onlineJsonl = path.join(tmpDir, 'online_bs.jsonl');
  const missingTempDir = path.join(os.tmpdir(), `f1-mc-active-missing-${Date.now().toString(36)}`);

  try {
    fs.mkdirSync(onlineBuiltinDir, { recursive: true });
    fs.writeFileSync(path.join(onlineBuiltinDir, 'SimInfo.csv'), 'ScnName,TimelineID\nOnlineScn,tl_on\n', 'utf-8');
    fs.writeFileSync(onlineJsonl, '{"frame":1}\n', 'utf-8');

    // 1. 在线内置数据源仍禁止直接删除
    const storeOnline = new DataSourceStore(jsonFile, {
      gj11CsvDir: onlineBuiltinDir,
      bsSampleJsonl: onlineJsonl,
    });
    assert.throws(() => storeOnline.delete('gj11_bvr_real'), /禁止直接删除/);

    // 5. 55th_taihai_csv 不再作为内置数据源注入；历史带 isBuiltin 的条目加载后会降级为普通数据源且可直接删除
    assert.equal(storeOnline.get('55th_taihai_csv'), undefined);

    const legacy55thDir = path.join(tmpDir, 'legacy_55th');
    fs.mkdirSync(legacy55thDir, { recursive: true });
    const legacy55thFile = path.join(tmpDir, 'sources-legacy-55th.json');
    fs.writeFileSync(
      legacy55thFile,
      JSON.stringify(
        {
          activeSourceId: 'bs_frames_sample',
          sources: [
            {
              id: '55th_taihai_csv',
              name: '55所台海场景想定全量事件导出 (EventExport_CSV)',
              kind: 'csv_dir',
              path: legacy55thDir,
              isBuiltin: true,
              enabled: true,
              createdAt: new Date().toISOString(),
              updatedAt: new Date().toISOString(),
            },
          ],
        },
        null,
        2,
      ),
      'utf-8',
    );
    const legacyStore = new DataSourceStore(legacy55thFile, {
      gj11CsvDir: onlineBuiltinDir,
      bsSampleJsonl: onlineJsonl,
    });
    const downgraded = legacyStore.get('55th_taihai_csv');
    assert.ok(downgraded);
    assert.equal(downgraded.isBuiltin, false);
    assert.equal(legacyStore.delete('55th_taihai_csv'), true);
    assert.equal(legacyStore.get('55th_taihai_csv'), undefined);

    // 2. 离线内置数据源允许删除，且重启加载后不会复活
    const jsonOfflineFile = path.join(tmpDir, 'sources-offline.json');
    const offlineBuiltinId = `offline_builtin_${Date.now().toString(36)}`;
    fs.writeFileSync(
      jsonOfflineFile,
      JSON.stringify(
        {
          activeSourceId: 'bs_frames_sample',
          sources: [
            {
              id: offlineBuiltinId,
              name: 'Offline Builtin Test',
              kind: 'csv_dir',
              path: offlineBuiltinDir,
              isBuiltin: true,
              enabled: true,
              createdAt: new Date().toISOString(),
              updatedAt: new Date().toISOString(),
            },
          ],
        },
        null,
        2,
      ),
      'utf-8',
    );
    const storeOffline = new DataSourceStore(jsonOfflineFile, {
      gj11CsvDir: onlineBuiltinDir,
      bsSampleJsonl: onlineJsonl,
    });
    assert.equal(storeOffline.delete(offlineBuiltinId), true);
    assert.equal(storeOffline.get(offlineBuiltinId), undefined);

    const offlinePersisted = JSON.parse(fs.readFileSync(jsonOfflineFile, 'utf-8')) as {
      dismissedBuiltinIds?: string[];
    };
    assert.ok(offlinePersisted.dismissedBuiltinIds?.includes(offlineBuiltinId));

    const reloaded = new DataSourceStore(jsonOfflineFile, {
      gj11CsvDir: onlineBuiltinDir,
      bsSampleJsonl: onlineJsonl,
    });
    assert.equal(reloaded.get(offlineBuiltinId), undefined);

    // 3. 重新 upsert 该 id 后恢复且不再被屏蔽
    fs.mkdirSync(offlineBuiltinDir, { recursive: true });
    fs.writeFileSync(path.join(offlineBuiltinDir, 'SimInfo.csv'), 'ScnName,TimelineID\nRestoredScn,tl_res\n', 'utf-8');
    const restored = reloaded.upsert({
      id: offlineBuiltinId,
      name: 'Restored Offline Builtin',
      kind: 'csv_dir',
      path: offlineBuiltinDir,
      isBuiltin: true,
      enabled: true,
    });
    assert.equal(restored.id, offlineBuiltinId);

    const afterRestorePersisted = JSON.parse(fs.readFileSync(jsonOfflineFile, 'utf-8')) as {
      dismissedBuiltinIds?: string[];
    };
    assert.equal(afterRestorePersisted.dismissedBuiltinIds?.includes(offlineBuiltinId) ?? false, false);

    const reloadedAfterRestore = new DataSourceStore(jsonOfflineFile, {
      gj11CsvDir: onlineBuiltinDir,
      bsSampleJsonl: onlineJsonl,
    });
    assert.ok(reloadedAfterRestore.get(offlineBuiltinId));

    // 4. 指向 os.tmpdir() 且已不存在的非内置数据源在加载时自动清理并落盘
    const jsonPruneFile = path.join(tmpDir, 'sources-prune.json');
    fs.writeFileSync(
      jsonPruneFile,
      JSON.stringify(
        {
          activeSourceId: 'ds_stale_tmp',
          sources: [
            {
              id: 'ds_stale_tmp',
              name: '临时残留数据源',
              kind: 'csv_dir',
              path: missingTempDir,
              enabled: true,
              createdAt: new Date().toISOString(),
              updatedAt: new Date().toISOString(),
            },
          ],
        },
        null,
        2,
      ),
      'utf-8',
    );

    const prunedStore = new DataSourceStore(jsonPruneFile, {
      gj11CsvDir: onlineBuiltinDir,
      bsSampleJsonl: onlineJsonl,
    });
    assert.equal(prunedStore.get('ds_stale_tmp'), undefined);

    const persisted = JSON.parse(fs.readFileSync(jsonPruneFile, 'utf-8')) as {
      activeSourceId?: string;
      sources?: Array<{ id: string }>;
    };
    assert.equal(
      (persisted.sources ?? []).some((s) => s.id === 'ds_stale_tmp'),
      false,
    );
    assert.notEqual(persisted.activeSourceId, 'ds_stale_tmp');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('discoverLocalSimulationSources: discovers EventExport_CSV & JSONL and marks alreadyRegistered', () => {
  const tmpDir = createTempDir('f1-ds-discover-');
  const exportDir = path.join(tmpDir, 'carrier_op', 'EventExport_CSV');
  const jsonlFile = path.join(tmpDir, 'swarm_sample.jsonl');
  const unrelatedCsvDir = path.join(tmpDir, 'notes');

  try {
    fs.mkdirSync(exportDir, { recursive: true });
    fs.writeFileSync(path.join(exportDir, 'SimInfo.csv'), 'ScnName,TimelineID\n航母演训想定,tl_disc_1\n', 'utf-8');
    fs.writeFileSync(path.join(exportDir, 'SideCreated.csv'), 'Time,SideID,SideName\n00:00:00,1,红方\n', 'utf-8');

    fs.writeFileSync(jsonlFile, JSON.stringify({ scenarioName: '近岸集群演训帧', frame: 1 }) + '\n', 'utf-8');

    // 不含仿真标记表的普通 csv 目录不应被误识别
    fs.mkdirSync(unrelatedCsvDir, { recursive: true });
    fs.writeFileSync(path.join(unrelatedCsvDir, 'random.csv'), 'a,b\n1,2\n', 'utf-8');

    const items = discoverLocalSimulationSources({
      extraRoots: [tmpDir],
      existingPaths: [jsonlFile],
      scanSystemRoots: false,
    });

    assert.equal(items.length, 2);

    const csvItem = items.find((i) => i.kind === 'csv_dir');
    assert.ok(csvItem);
    assert.equal(path.resolve(csvItem.path), path.resolve(exportDir));
    assert.equal(csvItem.scenarioName, '航母演训想定');
    assert.equal(csvItem.fileCount, 2);
    assert.equal(csvItem.alreadyRegistered, false);

    const jsonlItem = items.find((i) => i.kind === 'jsonl_file');
    assert.ok(jsonlItem);
    assert.equal(path.resolve(jsonlItem.path), path.resolve(jsonlFile));
    assert.equal(jsonlItem.scenarioName, '近岸集群演训帧');
    assert.equal(jsonlItem.fileCount, 1);
    assert.equal(jsonlItem.alreadyRegistered, true);

    // 未挂载项应排在已挂载项前面
    assert.equal(items[0].alreadyRegistered, false);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
