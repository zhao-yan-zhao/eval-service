import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { after, describe } from 'node:test';
import { EvalSqliteStore } from '../src/adapters/sqlite-store.ts';
import { DagNodeCache } from '../src/engine/dag-executor.ts';
import {
  PythonWorkerPool,
  createPythonWorkerPool,
  disposeDefaultPythonWorkerPool,
} from '../src/engine/python-worker.ts';
import { V4OperatorExecutionService } from '../src/operators/v4/execution-service.ts';
import { V4_MISSION_COMBAT_COST_OPERATORS } from '../src/operators/v4/mission-combat-cost.ts';
import { V4_ISR_C2_EW_AIR_DEFENSE_OPERATORS } from '../src/operators/v4/isr-c2-ew-air-defense.ts';
import { V4OperatorStore } from '../src/operators/v4/store.ts';
import { runV4Operator, runV4OperatorDag } from '../src/operators/v4/v4-operator-runner.ts';

function writeDoubleBomCsv(
  filePath: string,
  headers: string[],
  rows: Array<Array<string | number | boolean>>,
): void {
  const lines = [
    headers.join(','),
    ...rows.map((r) =>
      r
        .map((cell) => {
          const s = String(cell);
          return s.includes(',') || s.includes('"') ? `"${s.replace(/"/g, '""')}"` : s;
        })
        .join(','),
    ),
  ];
  const bom = Buffer.from([0xef, 0xbb, 0xbf, 0xef, 0xbb, 0xbf]);
  const body = Buffer.from(lines.join('\n') + '\n', 'utf8');
  fs.writeFileSync(filePath, Buffer.concat([bom, body]));
}

describe('V4 Monte Carlo Slicing, parse_f1_time & V4OperatorExecutionService', () => {
  const pools: PythonWorkerPool[] = [];
  const services: V4OperatorExecutionService[] = [];
  const tempDirs: string[] = [];

  function trackPool(pool: PythonWorkerPool): PythonWorkerPool {
    pools.push(pool);
    return pool;
  }

  function trackService(svc: V4OperatorExecutionService): V4OperatorExecutionService {
    services.push(svc);
    return svc;
  }

  function makeTempDir(prefix: string): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
    tempDirs.push(dir);
    return dir;
  }

  after(async () => {
    for (const svc of services) {
      await svc.dispose();
    }
    for (const p of pools) {
      await p.dispose();
    }
    await disposeDefaultPythonWorkerPool();
    for (const d of tempDirs) {
      fs.rmSync(d, { recursive: true, force: true });
    }
  });

  test('1) multi-run single-file CSV slicing by targetTimelineId and mcRun with zero contamination and DagNodeCache isolation', async () => {
    const csvDir = makeTempDir('f1-v4-mc-slice-');

    // Static table without TimelineID or MC_Run -> must pass through unchanged
    writeDoubleBomCsv(
      path.join(csvDir, 'SideCreated.csv'),
      ['SideName', 'SideID'],
      [
        ['红方', 'S_RED'],
        ['蓝方', 'S_BLUE'],
      ],
    );

    // Multi-run UnitCreated with deliberately overlapping UnitIDs across 3 runs
    writeDoubleBomCsv(
      path.join(csvDir, 'UnitCreated.csv'),
      ['TimelineID', 'MC_Run', 'UnitID', 'UnitName', 'UnitType', 'UnitClass', 'UnitSide'],
      [
        // Run 1: Red has 2 aircraft, Blue has 1 ship
        ['TL-RUN-1', 1, 'R1', 'J-20 #1', 'Aircraft', 'J-20', '红方'],
        ['TL-RUN-1', 1, 'R2', 'J-20 #2', 'Aircraft', 'J-20', '红方'],
        ['TL-RUN-1', 1, 'B1', 'DDG #1', 'Ship', 'DDG-51', '蓝方'],
        // Run 2: Red has 1 aircraft, Blue has 2 ships
        ['TL-RUN-2', 2, 'R1', 'J-20 #1', 'Aircraft', 'J-20', '红方'],
        ['TL-RUN-2', 2, 'B1', 'DDG #1', 'Ship', 'DDG-51', '蓝方'],
        ['TL-RUN-2', 2, 'B2', 'DDG #2', 'Ship', 'DDG-51', '蓝方'],
        // Run 3: Red has 3 aircraft, Blue has 0 ships
        ['TL-RUN-3', 3, 'R1', 'J-20 #1', 'Aircraft', 'J-20', '红方'],
        ['TL-RUN-3', 3, 'R2', 'J-20 #2', 'Aircraft', 'J-20', '红方'],
        ['TL-RUN-3', 3, 'R3', 'J-20 #3', 'Aircraft', 'J-20', '红方'],
      ],
    );

    // Multi-run WeaponFired with different shot counts per run
    writeDoubleBomCsv(
      path.join(csvDir, 'WeaponFired.csv'),
      ['TimelineID', 'MC_Run', 'WeaponID', 'FiringUnitID', 'FiringUnitName', 'FiringUnitSide', 'WeaponClass'],
      [
        ['TL-RUN-1', 1, 'W1', 'R1', 'J-20 #1', '红方', 'PL-15'],
        ['TL-RUN-2', 2, 'W1', 'R1', 'J-20 #1', '红方', 'PL-15'],
        ['TL-RUN-2', 2, 'W2', 'R1', 'J-20 #1', '红方', 'PL-15'],
        ['TL-RUN-2', 2, 'W3', 'R1', 'J-20 #1', '红方', 'PL-15'],
        ['TL-RUN-3', 3, 'W1', 'R1', 'J-20 #1', '红方', 'PL-15'],
        ['TL-RUN-3', 3, 'W2', 'R2', 'J-20 #2', '红方', 'PL-15'],
      ],
    );

    // Table using MonteCarloIteration (no TimelineID / MC_Run) to verify fallback alias
    writeDoubleBomCsv(
      path.join(csvDir, 'Losses.csv'),
      ['MonteCarloIteration', 'SubjectID'],
      [
        [1, 'B1'],
        [2, 'B1'],
        [2, 'B2'],
        [3, 'R3'],
      ],
    );

    const pool = trackPool(createPythonWorkerPool({ timeoutMs: 30_000 }));
    const cache = new DagNodeCache();

    // Operator whose tableColumns intentionally OMIT TimelineID, MC_Run, and MonteCarloIteration!
    const sliceSpec = {
      id: 'test.mc_slice_probe',
      name: 'MC 切片探针',
      chapter: 9,
      category: 'effectiveness' as const,
      militaryLevel: 'MOP' as const,
      domainTag: 'firepower' as const,
      description: 'Verifies disk cache + memory slicing without cross-run contamination',
      requiredTables: ['UnitCreated', 'WeaponFired', 'SideCreated', 'Losses'],
      tableColumns: {
        UnitCreated: ['UnitID', 'UnitSide'],
        WeaponFired: ['WeaponID', 'FiringUnitSide'],
        SideCreated: ['SideName'],
        Losses: ['SubjectID'],
      },
      parameterPorts: [],
      outputColumns: ['redUnits', 'blueUnits', 'shots', 'staticSides', 'losses'],
      pythonCode: `
import pandas as pd
u = T("UnitCreated")
w = T("WeaponFired")
s = T("SideCreated")
l = T("Losses")
output_df = pd.DataFrame([{
    "redUnits": int((u["UnitSide"] == "红方").sum()) if not u.empty else 0,
    "blueUnits": int((u["UnitSide"] == "蓝方").sum()) if not u.empty else 0,
    "shots": int(len(w)),
    "staticSides": int(len(s)),
    "losses": int(len(l)),
}])
`.trim(),
    };

    // Slice by targetTimelineId (case-insensitive + surrounding spaces)
    const run1ByTid = await runV4Operator(sliceSpec, [sliceSpec], {
      runId: 'shared_mc_run_id',
      csvDir,
      targetTimelineId: '  tl-run-1 ',
      cache,
      pythonPool: pool,
    });
    assert.equal(run1ByTid.status, 'valid', run1ByTid.missingDataReason);
    assert.deepEqual(run1ByTid.dataset?.rows[0], {
      redUnits: 2,
      blueUnits: 1,
      shots: 1,
      staticSides: 2,
      losses: 4, // Losses has only MonteCarloIteration and mcRun was omitted -> static pass-through
    });

    // Slice Run 2 with SAME runId and SAME cache -> must NOT hit Run 1 cache!
    const run2ByTid = await runV4Operator(sliceSpec, [sliceSpec], {
      runId: 'shared_mc_run_id',
      csvDir,
      targetTimelineId: 'TL-RUN-2',
      cache,
      pythonPool: pool,
    });
    assert.equal(run2ByTid.status, 'valid', run2ByTid.missingDataReason);
    assert.notEqual(run2ByTid.cacheKey, run1ByTid.cacheKey, 'DagNodeCache keys must isolate targetTimelineId');
    assert.deepEqual(run2ByTid.dataset?.rows[0], {
      redUnits: 1,
      blueUnits: 2,
      shots: 3,
      staticSides: 2,
      losses: 4,
    });

    // Slice by mcRun=2 -> slices UnitCreated/WeaponFired by MC_Run AND Losses by MonteCarloIteration
    const run2ByMc = await runV4Operator(sliceSpec, [sliceSpec], {
      runId: 'shared_mc_run_id',
      csvDir,
      mcRun: 2,
      cache,
      pythonPool: pool,
    });
    assert.equal(run2ByMc.status, 'valid', run2ByMc.missingDataReason);
    assert.notEqual(run2ByMc.cacheKey, run2ByTid.cacheKey, 'DagNodeCache keys must distinguish targetTimelineId vs mcRun');
    assert.deepEqual(run2ByMc.dataset?.rows[0], {
      redUnits: 1,
      blueUnits: 2,
      shots: 3,
      staticSides: 2,
      losses: 2,
    });

    // Slice by mcRun=3
    const run3ByMc = await runV4Operator(sliceSpec, [sliceSpec], {
      runId: 'shared_mc_run_id',
      csvDir,
      mcRun: 3,
      cache,
      pythonPool: pool,
    });
    assert.equal(run3ByMc.status, 'valid', run3ByMc.missingDataReason);
    assert.deepEqual(run3ByMc.dataset?.rows[0], {
      redUnits: 3,
      blueUnits: 0,
      shots: 2,
      staticSides: 2,
      losses: 1,
    });

    // Verify _CSV_CACHE was NOT mutated: unsliced query still sees all 3 runs combined
    const unsliced = await runV4Operator(sliceSpec, [sliceSpec], {
      runId: 'shared_mc_run_id',
      csvDir,
      cache,
      pythonPool: pool,
    });
    assert.equal(unsliced.status, 'valid', unsliced.missingDataReason);
    assert.deepEqual(unsliced.dataset?.rows[0], {
      redUnits: 6,
      blueUnits: 3,
      shots: 6,
      staticSides: 2,
      losses: 4,
    });

    // Repeating Run 2 by mcRun must hit DagNodeCache
    const dagRepeat = await runV4OperatorDag([sliceSpec.id], [sliceSpec], {
      runId: 'shared_mc_run_id',
      csvDir,
      mcRun: 2,
      cache,
      pythonPool: pool,
    });
    assert.equal(dagRepeat.cacheHits, 1);
    assert.equal(dagRepeat.cacheMisses, 0);

    // Builtin V4 operator (weapon.platform_launch_status) automatically gets isolated per run without code changes
    const launchSpec = V4_MISSION_COMBAT_COST_OPERATORS.find((s) => s.id === 'weapon.platform_launch_status')!;
    const launchRun1 = await runV4Operator(launchSpec, V4_MISSION_COMBAT_COST_OPERATORS, {
      runId: 'mc_builtin_test',
      csvDir,
      targetTimelineId: 'TL-RUN-1',
      cache,
      pythonPool: pool,
    });
    const launchRun2 = await runV4Operator(launchSpec, V4_MISSION_COMBAT_COST_OPERATORS, {
      runId: 'mc_builtin_test',
      csvDir,
      targetTimelineId: 'TL-RUN-2',
      cache,
      pythonPool: pool,
    });
    assert.equal(launchRun1.status, 'valid', launchRun1.missingDataReason);
    assert.equal(launchRun2.status, 'valid', launchRun2.missingDataReason);
    assert.equal(launchRun1.dataset?.rows[0]['发射数量'], 1);
    assert.equal(launchRun2.dataset?.rows[0]['发射数量'], 3);
  });

  test('2) parse_f1_time handles cross-day TimeSpan, same-day TimeSpan, ISO-8601, MM/dd/yyyy, numeric seconds, and .NET ticks', async () => {
    const pool = trackPool(createPythonWorkerPool({ timeoutMs: 30_000 }));

    // 2a. Direct sandbox parse_f1_time verification (Series, scalar, Index, empty, resample("5s"), subtraction)
    const directRes = await pool.execute({
      code: `
import pandas as pd

# Cross-day & same-day C# TimeSpan in one Series
ts_ser = pd.Series(["00:15:30.500", "1.02:00:00", "1.02:00:05", "00:02:04.8000000"])
parsed_ts = parse_f1_time(ts_ser)
delta_cross_day = float((parsed_ts.iloc[1] - parsed_ts.iloc[0]).total_seconds())

# Verify .resample("5s") works directly on cross-day TimeSpan parsed timestamps
df_r = pd.DataFrame({"Time": parse_f1_time(pd.Series(["1.02:00:00", "1.02:00:05", "1.02:00:10"])), "v": [1, 1, 1]})
bins = int((df_r.set_index("Time").resample("5s").size() > 0).sum())

# ISO-8601 & MM/dd/yyyy HH:mm:ss.fff
iso_ser = parse_f1_time(pd.Series(["2026-06-01T04:00:00Z", "2026-06-01T04:01:30.500Z"]))
iso_delta = float((iso_ser.iloc[1] - iso_ser.iloc[0]).total_seconds())

us_ser = parse_f1_time(pd.Series(["06/01/2026 04:00:00.500", "06/01/2026 04:01:00.500"]))
us_delta = float((us_ser.iloc[1] - us_ser.iloc[0]).total_seconds())

# Numeric seconds & .NET DateTime.Ticks (2026-06-01 04:00:00 UTC = 639159696000000000 ticks)
sec_ser = parse_f1_time(pd.Series([0, 90.5]))
sec_delta = float((sec_ser.iloc[1] - sec_ser.iloc[0]).total_seconds())

ticks_scalar = parse_f1_time("639159696000000000")
ticks_int_ser = parse_f1_time(pd.Series([639159696000000000, 639159696600000000]))
ticks_delta = float((ticks_int_ser.iloc[1] - ticks_int_ser.iloc[0]).total_seconds())

# Scalar, Index & empty Series safety
scalar_cross = parse_f1_time("1.02:00:00")
idx_parsed = parse_f1_time(pd.Index(["00:00:10", "1.00:00:10"]))
idx_delta = float((idx_parsed[1] - idx_parsed[0]).total_seconds())
empty_fmt = parse_f1_time(pd.Series([], dtype="object")).dt.strftime("%Y-%m-%d %H:%M:%S")

output_df = pd.DataFrame([{
    "crossDayIso": parsed_ts.iloc[1].strftime("%Y-%m-%d %H:%M:%S"),
    "sameDayIso": parsed_ts.iloc[0].strftime("%Y-%m-%d %H:%M:%S.%f")[:23],
    "deltaCrossDay": delta_cross_day,
    "resampleBins": bins,
    "isoDelta": iso_delta,
    "usDelta": us_delta,
    "secDelta": sec_delta,
    "ticksYear": int(ticks_scalar.year),
    "ticksDelta": ticks_delta,
    "scalarCrossIso": scalar_cross.strftime("%Y-%m-%d %H:%M:%S"),
    "idxDelta": idx_delta,
    "emptyLen": int(len(empty_fmt)),
}])
`,
    });

    assert.equal(directRes.success, true, directRes.error);
    const row = directRes.dataset?.rows[0];
    assert.ok(row);
    assert.equal(row.crossDayIso, '2000-01-02 02:00:00');
    assert.equal(row.sameDayIso, '2000-01-01 00:15:30.500');
    assert.equal(row.deltaCrossDay, 92669.5); // (26h - 15m30.5s) = 93600 - 930.5
    assert.equal(row.resampleBins, 3);
    assert.equal(row.isoDelta, 90.5);
    assert.equal(row.usDelta, 60);
    assert.equal(row.secDelta, 90.5);
    assert.equal(row.ticksYear, 2026);
    assert.equal(row.ticksDelta, 60);
    assert.equal(row.scalarCrossIso, '2000-01-02 02:00:00');
    assert.equal(row.idxDelta, 86400);
    assert.equal(row.emptyLen, 0);

    // 2b. End-to-end check on real mission/combat & ISR operators with cross-day C# TimeSpan timestamps
    const strikeOp = V4_MISSION_COMBAT_COST_OPERATORS.find((s) => s.id === 'strike.single_mission_metrics')!;
    const strikeRes = await runV4Operator(strikeOp, V4_MISSION_COMBAT_COST_OPERATORS, {
      runId: 'cross_day_strike',
      pythonPool: pool,
      inputDfDict: {
        MissionChanged: [
          { MissionID: 'M1', MissionName: '跨日突击', Side: '红方', MissionClass: 'Strike', SubClass: 'Naval' },
        ],
        MissionUnitRelationChanged: [
          { MissionID: 'M1', UnitID: 'U1', Type: 'Assigned' },
          { MissionID: 'M1', UnitID: 'T1', Type: 'StrikeActiveUnit' },
        ],
        UnitPositions: [
          { Time: '1.02:00:00', UnitID: 'U1' },
          { Time: '1.02:00:05', UnitID: 'U1' },
          { Time: '1.02:00:10', UnitID: 'U1' },
        ],
        Losses: [{ SubjectID: 'T1' }],
      },
    });
    assert.equal(strikeRes.status, 'valid', strikeRes.missingDataReason);
    assert.equal(strikeRes.dataset?.rows[0]['持续时间'], 10);

    const idtOp = V4_ISR_C2_EW_AIR_DEFENSE_OPERATORS.find((s) => s.id === 'isr.identification_latency')!;
    const idtRes = await runV4Operator(idtOp, V4_ISR_C2_EW_AIR_DEFENSE_OPERATORS, {
      runId: 'cross_day_idt',
      pythonPool: pool,
      inputDfDict: {
        DetectionIdentificationChanged: [
          {
            Time: '00:15:30.500',
            ContactID: 'C1',
            IdentificationStatus: 'KnownDomain',
            ContactActualUnitID: 'TGT1',
            SensorPlatformID: 'RAD1',
          },
          {
            Time: '1.02:00:00',
            ContactID: 'C1',
            IdentificationStatus: 'PreciseID',
            ContactActualUnitID: 'TGT1',
            SensorPlatformID: 'RAD1',
          },
        ],
        UnitCreated: [
          { UnitID: 'RAD1', UnitName: 'AWACS-1', UnitSide: '蓝方' },
          { UnitID: 'TGT1', UnitName: 'Target-1', UnitSide: '红方' },
        ],
      },
    });
    assert.equal(idtRes.status, 'valid', idtRes.missingDataReason);
    assert.equal(idtRes.dataset?.rows.length, 1);
    assert.equal(idtRes.dataset?.rows[0]['识别时间_秒'], 92669.5);
  });

  test('3) V4OperatorExecutionService dynamically runs custom & updated builtin operators while reusing one shared Python pool', async () => {
    const sqliteStore = new EvalSqliteStore(':memory:', { autoSeed: true });
    const operatorStore = new V4OperatorStore(sqliteStore);
    const service = trackService(
      new V4OperatorExecutionService({
        operatorStore,
        poolSize: 1,
        timeoutMs: 30_000,
      }),
    );

    assert.equal(service.hasOperator('weapon.platform_launch_status'), true);
    assert.equal(service.hasOperator('custom.nonexistent_op'), false);
    assert.ok(service.getSpec('weapon.platform_launch_status'));
    assert.ok(service.listSpecs().length >= 42);

    const sampleInput = {
      WeaponFired: [
        {
          WeaponID: 'W1',
          FiringUnitID: 'U1',
          FiringUnitName: 'J-16 #1',
          FiringUnitSide: '红方',
          WeaponClass: 'PL-15',
        },
      ],
    };

    // Call 1: Builtin operator initializes shared worker
    const res1 = await service.runOperator('weapon.platform_launch_status', {
      runId: 'exec_svc_run_1',
      inputDfDict: sampleInput,
    });
    assert.equal(res1.status, 'valid', res1.missingDataReason);
    assert.equal(res1.dataset?.rows[0]['发射数量'], 1);

    const statsAfter1 = service.getPoolStats();
    assert.equal(statsAfter1.length, 1);
    const sharedPid = statsAfter1[0].pid;
    assert.ok(typeof sharedPid === 'number' && sharedPid > 0, 'expected warm worker PID');

    // Upsert a brand-new custom V4 operator AND a downstream custom operator
    operatorStore.upsert(
      {
        id: 'custom.salvo_counter',
        name: '自定义齐射计数器',
        chapter: 9,
        category: 'effectiveness',
        militaryLevel: 'MOP',
        domainTag: 'firepower',
        layer: 'fact',
        engineKind: 'python_script',
        description: 'Custom V4 operator upserted at runtime',
        requiredTables: ['WeaponFired'],
        parameterPorts: [
          {
            key: 'multiplier',
            label: '倍率',
            dataType: 'number',
            defaultValue: 2,
          },
        ],
        outputColumns: ['分方', '加权发射数'],
        pythonCode: `
import pandas as pd
wf = T("WeaponFired")
mult = float(params.get("multiplier", 2))
output_df = pd.DataFrame([{"分方": "红方", "加权发射数": float(len(wf)) * mult}])
`.trim(),
      },
      false,
    );

    operatorStore.upsert(
      {
        id: 'custom.salvo_doubler',
        name: '自定义下游翻倍器',
        chapter: 9,
        category: 'effectiveness',
        militaryLevel: 'MOE',
        domainTag: 'firepower',
        layer: 'fact',
        engineKind: 'python_script',
        description: 'Downstream custom operator reading prev_output_df',
        upstreamOperatorId: 'custom.salvo_counter',
        requiredTables: ['WeaponFired'],
        parameterPorts: [],
        outputColumns: ['分方', '终值'],
        pythonCode: `
import pandas as pd
prev = prev_output_df.copy()
prev["终值"] = prev["加权发射数"] + 10.0
output_df = prev[["分方", "终值"]]
`.trim(),
      },
      false,
    );

    assert.equal(service.hasOperator('custom.salvo_counter'), true);

    // Call 2: Run newly upserted custom operator -> immediately visible and reuses same PID
    const customRes = await service.runOperator('custom.salvo_counter', {
      runId: 'exec_svc_run_1',
      inputDfDict: sampleInput,
      paramOverrides: { multiplier: 5 },
    });
    assert.equal(customRes.status, 'valid', customRes.missingDataReason);
    assert.equal(customRes.dataset?.rows[0]['加权发射数'], 5);
    assert.equal(service.getPoolStats()[0].pid, sharedPid, 'must reuse shared Python worker PID');

    // Call 3: Run DAG targeting downstream custom operator -> executes upstream + downstream on same pool
    const dagRes = await service.runDag(['custom.salvo_doubler'], {
      runId: 'exec_svc_run_1',
      inputDfDict: sampleInput,
    });
    assert.deepEqual(dagRes.topologicalOrder, ['custom.salvo_counter', 'custom.salvo_doubler']);
    assert.equal(dagRes.results['custom.salvo_doubler']?.status, 'valid');
    assert.equal(dagRes.results['custom.salvo_doubler']?.dataset?.rows[0]['终值'], 12);
    assert.equal(service.getPoolStats()[0].pid, sharedPid, 'DAG run must reuse shared Python worker PID');

    // Call 4: Update an existing builtin operator in store -> specVersionHash changes so updated code executes immediately
    operatorStore.update('weapon.platform_launch_status', {
      pythonCode: `
import pandas as pd
wf = T("WeaponFired")
output_df = pd.DataFrame([{
    "分方": "红方",
    "发射单元": "UPDATED_BUILTIN",
    "武器型号": "PL-15",
    "发射数量": int(len(wf)) + 99,
    "自身毁伤": 0,
}])
`.trim(),
    });

    const updatedRes = await service.runOperator('weapon.platform_launch_status', {
      runId: 'exec_svc_run_1',
      inputDfDict: sampleInput,
    });
    assert.equal(updatedRes.status, 'valid', updatedRes.missingDataReason);
    assert.equal(updatedRes.dataset?.rows[0]['发射单元'], 'UPDATED_BUILTIN');
    assert.equal(updatedRes.dataset?.rows[0]['发射数量'], 100);
    assert.equal(service.getPoolStats()[0].pid, sharedPid, 'updated builtin run must reuse shared Python worker PID');

    // Invalidate cache & dispose
    assert.ok(service.getCache().size() > 0);
    service.invalidateCache();
    assert.equal(service.getCache().size(), 0);

    await service.dispose();
    assert.deepEqual(service.getPoolStats(), []);
  });
});
