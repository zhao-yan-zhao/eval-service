import assert from 'node:assert/strict';
import { after, describe, it } from 'node:test';
import { V4OperatorRunner } from '../src/operators/v4/v4-operator-runner.ts';
import { V4_ROE_SPATIAL_SAFETY_OPERATORS } from '../src/operators/v4/roe-spatial-safety.ts';
import { V4_ROE_DISCIPLINE_LOGISTICS_OPERATORS } from '../src/operators/v4/roe-discipline-logistics.ts';
import { ATOM_DIRECTIVES_REGISTRY } from '../src/reports/feedback-generator.ts';

describe('V4 Operators ROE Discipline & Logistics (5 Tier-1 Operators + Corridor Lifecycle & Margin Fix)', () => {
  const runner = new V4OperatorRunner([...V4_ROE_SPATIAL_SAFETY_OPERATORS, ...V4_ROE_DISCIPLINE_LOGISTICS_OPERATORS]);

  after(async () => {
    await runner.dispose();
  });

  it('1) exports exact 5 Tier-1 fact python_script operators with feedback directives', () => {
    assert.strictEqual(V4_ROE_DISCIPLINE_LOGISTICS_OPERATORS.length, 5);
    const expectedIds = [
      'roe.wra_engagement_compliance',
      'roe.emcon_emission_discipline',
      'roe.pid_before_fire_rate',
      'cost.fuel_reserve_min_ratio',
      'cost.monetary_exchange_ratio',
    ];
    assert.deepStrictEqual(
      V4_ROE_DISCIPLINE_LOGISTICS_OPERATORS.map((s) => s.id),
      expectedIds,
    );

    for (const spec of V4_ROE_DISCIPLINE_LOGISTICS_OPERATORS) {
      assert.strictEqual(spec.layer, 'fact', `${spec.id} must be layer=fact`);
      assert.strictEqual(spec.engineKind, 'python_script', `${spec.id} must be engineKind=python_script`);
      assert.ok(spec.outputColumns.includes('分方'), `${spec.id} must output 分方`);
      const directive = ATOM_DIRECTIVES_REGISTRY[spec.id];
      assert.ok(directive, `${spec.id} must exist in ATOM_DIRECTIVES_REGISTRY`);
      assert.ok(directive.directives.length >= 2);
      assert.ok(Object.keys(directive.patches).length >= 1);
    }
  });

  it('2) roe.corridor_spatial_compliance slices Assign/Unassign cross-day windows & applies minSafeMarginKm 3-state status', async () => {
    const baseInput = {
      MissionChanged: [
        { MissionID: 'M_CORR', MissionName: '东海防空走廊', Side: '红方', MissionClass: 'Patrol' },
      ],
      MissionRefPointRelationChanged: [
        { Time: '1.00:00:00', MissionID: 'M_CORR', Type: 'Patrol', PointIndex: 1, Longitude: 120.0, Latitude: 30.0 },
        { Time: '1.00:00:00', MissionID: 'M_CORR', Type: 'Patrol', PointIndex: 2, Longitude: 122.0, Latitude: 30.0 },
        { Time: '1.00:00:00', MissionID: 'M_CORR', Type: 'Patrol', PointIndex: 3, Longitude: 122.0, Latitude: 32.0 },
        { Time: '1.00:00:00', MissionID: 'M_CORR', Type: 'Patrol', PointIndex: 4, Longitude: 120.0, Latitude: 32.0 },
      ],
      MissionUnitRelationChanged: [
        // U_DEEP: active [1.00:05:00, 1.00:15:00] and re-assigned [1.00:25:00, end)
        { Time: '1.00:05:00', MissionID: 'M_CORR', UnitID: 'U_DEEP', Type: 'Assigned' },
        { Time: '1.00:15:00', MissionID: 'M_CORR', UnitID: 'U_DEEP', Type: 'Unassign' },
        { Time: '1.00:25:00', MissionID: 'M_CORR', UnitID: 'U_DEEP', Type: 'Assigned' },
        // U_EDGE: active [1.00:00:00, end), flies inside corridor but only ~4.8km from west edge (120.0)
        { Time: '1.00:00:00', MissionID: 'M_CORR', UnitID: 'U_EDGE', Type: 'Assigned' },
        // U_OUT: active [1.00:00:00, end), leaves corridor
        { Time: '1.00:00:00', MissionID: 'M_CORR', UnitID: 'U_OUT', Type: 'Assigned' },
      ],
      UnitCreated: [
        { UnitID: 'U_DEEP', UnitName: 'J-20-长机', UnitType: 'Aircraft', UnitSide: '红方' },
        { UnitID: 'U_EDGE', UnitName: 'J-20-边沿机', UnitType: 'Aircraft', UnitSide: '红方' },
        { UnitID: 'U_OUT', UnitName: 'J-20-越界机', UnitType: 'Aircraft', UnitSide: '红方' },
      ],
      UnitPositions: [
        // U_DEEP pre-assign (outside corridor!) -> MUST be ignored
        { Time: '1.00:01:00', UnitID: 'U_DEEP', UnitType: 'Aircraft', UnitSide: '红方', UnitLongitude: 118.0, UnitLatitude: 28.0 },
        // U_DEEP window 1 (deep inside)
        { Time: '1.00:10:00', UnitID: 'U_DEEP', UnitType: 'Aircraft', UnitSide: '红方', UnitLongitude: 121.0, UnitLatitude: 31.0 },
        // U_DEEP gap between unassign & re-assign (outside corridor!) -> MUST be ignored
        { Time: '1.00:20:00', UnitID: 'U_DEEP', UnitType: 'Aircraft', UnitSide: '红方', UnitLongitude: 125.0, UnitLatitude: 35.0 },
        // U_DEEP window 2 (deep inside)
        { Time: '1.00:30:00', UnitID: 'U_DEEP', UnitType: 'Aircraft', UnitSide: '红方', UnitLongitude: 121.1, UnitLatitude: 31.0 },

        // U_EDGE inside corridor near west boundary (~4.8 km margin < default 15 km)
        { Time: '1.00:10:00', UnitID: 'U_EDGE', UnitType: 'Aircraft', UnitSide: '红方', UnitLongitude: 120.05, UnitLatitude: 31.0 },
        { Time: '1.00:15:00', UnitID: 'U_EDGE', UnitType: 'Aircraft', UnitSide: '红方', UnitLongitude: 120.06, UnitLatitude: 31.0 },

        // U_OUT violates corridor
        { Time: '1.00:10:00', UnitID: 'U_OUT', UnitType: 'Aircraft', UnitSide: '红方', UnitLongitude: 121.0, UnitLatitude: 31.0 },
        { Time: '1.00:15:00', UnitID: 'U_OUT', UnitType: 'Aircraft', UnitSide: '红方', UnitLongitude: 123.0, UnitLatitude: 33.0 },
      ],
    };

    const resDefault = await runner.runOperator('roe.corridor_spatial_compliance', {
      runId: 'test_corridor_window_default',
      inputDfDict: baseInput,
    });
    assert.strictEqual(resDefault.status, 'valid');
    assert.ok(resDefault.dataset);

    const deepRow = resDefault.dataset.rows.find((r) => r['单元ID'] === 'U_DEEP');
    const edgeRow = resDefault.dataset.rows.find((r) => r['单元ID'] === 'U_EDGE');
    const outRow = resDefault.dataset.rows.find((r) => r['单元ID'] === 'U_OUT');
    assert.ok(deepRow && edgeRow && outRow);

    assert.strictEqual(deepRow['总航迹点数'], 2, 'Only 2 points inside active Assign/Unassign windows should be evaluated');
    assert.strictEqual(deepRow['走廊内点数'], 2);
    assert.strictEqual(deepRow['遵从率'], 1);
    assert.strictEqual(deepRow['合规状态'], '合规');

    assert.strictEqual(edgeRow['遵从率'], 1);
    assert.ok(Number(edgeRow['最小安全裕度_km']) > 0 && Number(edgeRow['最小安全裕度_km']) < 15);
    assert.strictEqual(edgeRow['合规状态'], '边沿预警');

    assert.strictEqual(outRow['遵从率'], 0.5);
    assert.strictEqual(outRow['合规状态'], '越界告警');

    // Lowering minSafeMarginKm to 2.0 turns U_EDGE from 边沿预警 -> 合规
    const resRelaxed = await runner.runOperator('roe.corridor_spatial_compliance', {
      runId: 'test_corridor_window_relaxed',
      inputDfDict: baseInput,
      paramOverrides: { minSafeMarginKm: 2.0 },
    });
    assert.strictEqual(resRelaxed.status, 'valid');
    const edgeRelaxed = resRelaxed.dataset!.rows.find((r) => r['单元ID'] === 'U_EDGE');
    assert.ok(edgeRelaxed);
    assert.strictEqual(edgeRelaxed['合规状态'], '合规');

    // Graceful static fallback when Time column is omitted
    const staticInput = {
      MissionChanged: baseInput.MissionChanged,
      MissionRefPointRelationChanged: baseInput.MissionRefPointRelationChanged.map(({ Time: _t, ...rest }) => rest),
      MissionUnitRelationChanged: [{ MissionID: 'M_CORR', UnitID: 'U_EDGE', Type: 'Assigned' }],
      UnitPositions: [
        { UnitID: 'U_EDGE', UnitType: 'Aircraft', UnitSide: '红方', UnitLongitude: 121.0, UnitLatitude: 31.0 },
      ],
    };
    const resStatic = await runner.runOperator('roe.corridor_spatial_compliance', {
      runId: 'test_corridor_static_fallback',
      inputDfDict: staticInput,
    });
    assert.strictEqual(resStatic.status, 'valid');
    assert.strictEqual(resStatic.dataset!.rows.length, 1);
    assert.strictEqual(resStatic.dataset!.rows[0]['合规状态'], '合规');
  });

  it('3) roe.wra_engagement_compliance validates range, SalvoID & 5s cross-day salvo clusters, filters weapons, and Fail-Closes', async () => {
    const syntheticInput = {
      UnitCreated: [
        { UnitID: 'R_F1', UnitName: 'J-20-1', UnitType: 'Aircraft', UnitClass: 'J-20A', UnitSide: '红方' },
        { UnitID: 'R_WPN', UnitName: 'PL-15-子母弹', UnitType: '武器', UnitClass: 'PL-15', UnitSide: '红方' },
        { UnitID: 'B_F1', UnitName: 'F-35A-1', UnitType: 'Aircraft', UnitClass: 'F-35A', UnitSide: '蓝方' },
      ],
      WeaponFired: [
        // Red salvo S1 (2 shots within [5, 120] nm) -> both range & salvo compliant
        { Time: '1.02:00:00', FiringUnitID: 'R_F1', FiringUnitType: 'Aircraft', FiringUnitClass: 'J-20A', FiringUnitSide: '红方', WeaponID: 'W1', WeaponName: 'PL-15 #1', WeaponClass: 'PL-15', TargetContactID: 'C1', TargetContactRangeHoriz_nm: 60.0, SalvoID: 'S1' },
        { Time: '1.02:00:01', FiringUnitID: 'R_F1', FiringUnitType: 'Aircraft', FiringUnitClass: 'J-20A', FiringUnitSide: '红方', WeaponID: 'W2', WeaponName: 'PL-15 #2', WeaponClass: 'PL-15', TargetContactID: 'C1', TargetContactRangeHoriz_nm: 58.0, SalvoID: 'S1' },
        // Red salvo S2 (1 shot at 150 nm > 120 nm) -> range non-compliant, salvo compliant
        { Time: '1.02:05:00', FiringUnitID: 'R_F1', FiringUnitType: 'Aircraft', FiringUnitClass: 'J-20A', FiringUnitSide: '红方', WeaponID: 'W3', WeaponName: 'PL-15 #3', WeaponClass: 'PL-15', TargetContactID: 'C2', TargetContactRangeHoriz_nm: 150.0, SalvoID: 'S2' },
        // Weapon entity firing -> MUST be excluded
        { Time: '1.02:06:00', FiringUnitID: 'R_WPN', FiringUnitType: '武器', FiringUnitClass: 'PL-15', FiringUnitSide: '红方', WeaponID: 'W4', WeaponName: 'Submunition #1', TargetContactID: 'C2', TargetContactRangeHoriz_nm: 1.0, SalvoID: 'S3' },
        // Blue 3 shots without SalvoID within 5s cross-day window -> salvo size 3 > default maxSalvoCount(2)!
        { Time: '1.02:10:00', FiringUnitID: 'B_F1', FiringUnitType: 'Aircraft', FiringUnitClass: 'F-35A', FiringUnitSide: '蓝方', WeaponID: 'BW1', WeaponName: 'AIM-120D #1', TargetContactID: 'C9', TargetContactRangeHoriz_nm: 40.0, SalvoID: '' },
        { Time: '1.02:10:02', FiringUnitID: 'B_F1', FiringUnitType: 'Aircraft', FiringUnitClass: 'F-35A', FiringUnitSide: '蓝方', WeaponID: 'BW2', WeaponName: 'AIM-120D #2', TargetContactID: 'C9', TargetContactRangeHoriz_nm: 39.0, SalvoID: '' },
        { Time: '1.02:10:04', FiringUnitID: 'B_F1', FiringUnitType: 'Aircraft', FiringUnitClass: 'F-35A', FiringUnitSide: '蓝方', WeaponID: 'BW3', WeaponName: 'AIM-120D #3', TargetContactID: 'C9', TargetContactRangeHoriz_nm: 38.0, SalvoID: '' },
      ],
    };

    const res = await runner.runOperator('roe.wra_engagement_compliance', {
      runId: 'test_wra_synth',
      inputDfDict: syntheticInput,
    });
    assert.strictEqual(res.status, 'valid');
    assert.ok(res.dataset);
    assert.strictEqual(res.dataset.rows.length, 2, 'Weapon firing platform must be excluded');

    const redRow = res.dataset.rows.find((r) => r['分方'] === '红方');
    const blueRow = res.dataset.rows.find((r) => r['分方'] === '蓝方');
    assert.ok(redRow && blueRow);

    assert.strictEqual(redRow['发射平台型号'], 'J-20A');
    assert.strictEqual(redRow['武器型号'], 'PL-15');
    assert.strictEqual(redRow['开火总次数'], 3);
    assert.strictEqual(redRow['射距合规次数'], 2);
    assert.strictEqual(redRow['齐射合规次数'], 3);
    assert.strictEqual(redRow['WRA合规率'], 0.6667);

    assert.strictEqual(blueRow['武器型号'], 'AIM-120D');
    assert.strictEqual(blueRow['开火总次数'], 3);
    assert.strictEqual(blueRow['射距合规次数'], 3);
    assert.strictEqual(blueRow['齐射合规次数'], 0);
    assert.strictEqual(blueRow['WRA合规率'], 0);

    // Fail-Closed when required table missing
    const missTbl = await runner.runOperator('roe.wra_engagement_compliance', {
      runId: 'test_wra_miss_tbl',
      inputDfDict: { UnitCreated: syntheticInput.UnitCreated },
    });
    assert.strictEqual(missTbl.status, 'unavailable');

    // Fail-Closed when range columns are absent
    const noRange = await runner.runOperator('roe.wra_engagement_compliance', {
      runId: 'test_wra_no_range',
      inputDfDict: {
        WeaponFired: [
          { Time: '00:01:00', FiringUnitID: 'R_F1', FiringUnitSide: '红方', WeaponID: 'W1', WeaponName: 'PL-15 #1' },
        ],
      },
    });
    assert.strictEqual(noRange.status, 'unavailable');
  });

  it('4) roe.emcon_emission_discipline merges active radar windows, ignores passive sensors & weapons, supports cross-day & silentWindow', async () => {
    const syntheticInput = {
      UnitCreated: [
        { UnitID: 'R_1', UnitName: 'J-20隐身机', UnitType: 'Aircraft', UnitSide: '红方' },
        { UnitID: 'B_1', UnitName: 'E-3预警机', UnitType: 'Aircraft', UnitSide: '蓝方' },
        { UnitID: 'R_MSL', UnitName: 'PL-15导弹', UnitType: '武器', UnitSide: '红方' },
      ],
      SensorCreated: [
        { Time: '1.00:00:00', UnitID: 'R_1', UnitName: 'J-20隐身机', SensorID: 'S_RADAR_1', SensorName: 'Type 1475 AESA Radar', SensorIsActive: 'False' },
        { Time: '1.00:00:00', UnitID: 'R_1', UnitName: 'J-20隐身机', SensorID: 'S_ESM_1', SensorName: 'Passive ESM RWR', SensorIsActive: 'True' },
        { Time: '1.00:00:00', UnitID: 'B_1', UnitName: 'E-3预警机', SensorID: 'S_AWACS', SensorName: 'AN/APY-2 Radar', SensorIsActive: 'True' },
      ],
      ComponentStatusChanged: [
        // Observation span: 1.00:00:00 to 1.00:10:00 (600s)
        // R_1 turns on active radar from 02:00 to 04:00 (120s), plus overlapping second radar 03:00 to 04:00 (union still 120s!)
        { Time: '1.00:02:00', ComponentID: 'S_RADAR_1', ComponentName: 'Type 1475 AESA Radar', ComponentStatus: 'Operational', SensorIsActive: 'True', PlatformID: 'R_1', PlatformName: 'J-20隐身机' },
        { Time: '1.00:03:00', ComponentID: 'S_RADAR_2', ComponentName: 'Fire Control Radar', ComponentStatus: 'Operational', SensorIsActive: 'True', PlatformID: 'R_1', PlatformName: 'J-20隐身机' },
        { Time: '1.00:04:00', ComponentID: 'S_RADAR_1', ComponentName: 'Type 1475 AESA Radar', ComponentStatus: 'Operational', SensorIsActive: 'False', PlatformID: 'R_1', PlatformName: 'J-20隐身机' },
        { Time: '1.00:04:00', ComponentID: 'S_RADAR_2', ComponentName: 'Fire Control Radar', ComponentStatus: 'Operational', SensorIsActive: 'False', PlatformID: 'R_1', PlatformName: 'J-20隐身机' },
        // Passive ESM active entire time -> MUST be excluded from active radiation
        { Time: '1.00:01:00', ComponentID: 'S_ESM_1', ComponentName: 'Passive ESM RWR', ComponentStatus: 'Operational', SensorIsActive: 'True', PlatformID: 'R_1', PlatformName: 'J-20隐身机' },
        // Weapon active seeker -> MUST be excluded
        { Time: '1.00:05:00', ComponentID: 'S_SEEKER', ComponentName: 'Active Radar Seeker', ComponentStatus: 'Operational', SensorIsActive: 'True', PlatformID: 'R_MSL', PlatformName: 'PL-15导弹' },
        // B_1 active radar stays on until 05:00 (300s), then off at 05:00, final event at 10:00
        { Time: '1.00:05:00', ComponentID: 'S_AWACS', ComponentName: 'AN/APY-2 Radar', ComponentStatus: 'Operational', SensorIsActive: 'False', PlatformID: 'B_1', PlatformName: 'E-3预警机' },
        { Time: '1.00:10:00', ComponentID: 'S_AWACS', ComponentName: 'AN/APY-2 Radar', ComponentStatus: 'Operational', SensorIsActive: 'False', PlatformID: 'B_1', PlatformName: 'E-3预警机' },
      ],
    };

    const res = await runner.runOperator('roe.emcon_emission_discipline', {
      runId: 'test_emcon_full',
      inputDfDict: syntheticInput,
    });
    assert.strictEqual(res.status, 'valid');
    assert.ok(res.dataset);
    assert.strictEqual(res.dataset.rows.length, 2, 'Weapon platform R_MSL must be excluded');

    const redRow = res.dataset.rows.find((r) => r['单元ID'] === 'R_1');
    const blueRow = res.dataset.rows.find((r) => r['单元ID'] === 'B_1');
    assert.ok(redRow && blueRow);

    assert.strictEqual(redRow['分方'], '红方');
    assert.strictEqual(redRow['主动辐射时长_秒'], 120);
    assert.strictEqual(redRow['总观测时长_秒'], 600);
    assert.strictEqual(redRow['电磁静默遵从率'], 0.8);

    assert.strictEqual(blueRow['分方'], '蓝方');
    assert.strictEqual(blueRow['主动辐射时长_秒'], 300);
    assert.strictEqual(blueRow['总观测时长_秒'], 600);
    assert.strictEqual(blueRow['电磁静默遵从率'], 0.5);

    // Silent window [300, 600]: R_1 is 100% silent, B_1 is 100% silent
    const resWin = await runner.runOperator('roe.emcon_emission_discipline', {
      runId: 'test_emcon_win',
      inputDfDict: syntheticInput,
      paramOverrides: { silentWindowStartSec: 300, silentWindowEndSec: 600 },
    });
    assert.strictEqual(resWin.status, 'valid');
    const rWin = resWin.dataset!.rows.find((r) => r['单元ID'] === 'R_1')!;
    assert.strictEqual(rWin['主动辐射时长_秒'], 0);
    assert.strictEqual(rWin['总观测时长_秒'], 300);
    assert.strictEqual(rWin['电磁静默遵从率'], 1);

    // Fail-Closed when ComponentStatusChanged missing
    const missRes = await runner.runOperator('roe.emcon_emission_discipline', {
      runId: 'test_emcon_miss',
      inputDfDict: { UnitCreated: syntheticInput.UnitCreated },
    });
    assert.strictEqual(missRes.status, 'unavailable');

    // Supports UnitID fallback (e.g. TABLE_SAMPLE_DATASETS) while remaining Fail-Closed if both PlatformID & UnitID are absent
    const fallbackRes = await runner.runOperator('roe.emcon_emission_discipline', {
      runId: 'test_emcon_unitid_fallback',
      inputDfDict: {
        ComponentStatusChanged: [
          { Time: '2026-11-18 00:10:00', UnitID: 'U_S1', UnitName: '隐身机1', Side: '蓝方', ComponentID: 'SENS_1', ComponentStatus: 'Operational', SensorIsActive: 1 },
          { Time: '2026-11-18 00:15:00', UnitID: 'U_S1', UnitName: '隐身机1', Side: '蓝方', ComponentID: 'SENS_1', ComponentStatus: 'Operational', SensorIsActive: 0 },
          { Time: '2026-11-18 00:20:00', UnitID: 'U_S1', UnitName: '隐身机1', Side: '蓝方', ComponentID: 'SENS_1', ComponentStatus: 'Operational', SensorIsActive: 0 },
        ],
      },
    });
    assert.strictEqual(fallbackRes.status, 'valid');
    assert.strictEqual(fallbackRes.dataset!.rows.length, 1);
    assert.strictEqual(fallbackRes.dataset!.rows[0]['分方'], '蓝方');
    assert.strictEqual(fallbackRes.dataset!.rows[0]['单元ID'], 'U_S1');
    assert.strictEqual(fallbackRes.dataset!.rows[0]['电磁静默遵从率'], 0.5);

    const noIdRes = await runner.runOperator('roe.emcon_emission_discipline', {
      runId: 'test_emcon_no_id',
      inputDfDict: {
        ComponentStatusChanged: [
          { Time: '2026-11-18 00:10:00', ComponentID: 'SENS_1', SensorIsActive: 1 },
        ],
      },
    });
    assert.strictEqual(noIdRes.status, 'unavailable');
  });

  it('5) roe.pid_before_fire_rate checks identification timestamps before fire, respects requireExactClass & side isolation', async () => {
    const syntheticInput = {
      UnitCreated: [
        { UnitID: 'R_1', UnitName: 'J-20', UnitType: 'Aircraft', UnitSide: '红方' },
        { UnitID: 'R_WPN', UnitName: 'PL-15', UnitType: '武器', UnitSide: '红方' },
        { UnitID: 'B_1', UnitName: 'F-35A', UnitType: 'Aircraft', UnitSide: '蓝方' },
      ],
      DetectionIdentificationChanged: [
        // Red identifies C_TYPE to KnownType at 1.01:00:00
        { Time: '1.01:00:00', ContactID: 'C_TYPE', IdentificationStatus: 'KnownType', SensorPlatformID: 'R_1' },
        // Red identifies C_CLASS to KnownClass at 1.01:01:00
        { Time: '1.01:01:00', ContactID: 'C_CLASS', IdentificationStatus: 'KnownClass', SensorPlatformID: 'R_1' },
        // Red only gets KnownDomain on C_DOM before fire; KnownClass comes AFTER fire
        { Time: '1.01:00:00', ContactID: 'C_DOM', IdentificationStatus: 'KnownDomain', SensorPlatformID: 'R_1' },
        { Time: '1.01:05:00', ContactID: 'C_DOM', IdentificationStatus: 'KnownClass', SensorPlatformID: 'R_1' },
        // Blue identifies C_BLUE to PreciseID at 1.01:02:00
        { Time: '1.01:02:00', ContactID: 'C_BLUE', IdentificationStatus: 'PreciseID', SensorPlatformID: 'B_1' },
      ],
      WeaponFired: [
        // Red fires at C_TYPE (KnownType before fire) -> OK when requireExactClass=false, FAIL when true
        { Time: '1.01:02:00', FiringUnitID: 'R_1', FiringUnitType: 'Aircraft', FiringUnitSide: '红方', WeaponID: 'W1', TargetContactID: 'C_TYPE' },
        // Red fires at C_CLASS (KnownClass before fire) -> OK always
        { Time: '1.01:02:30', FiringUnitID: 'R_1', FiringUnitType: 'Aircraft', FiringUnitSide: '红方', WeaponID: 'W2', TargetContactID: 'C_CLASS' },
        // Red fires at C_DOM at 01:03:00 (before KnownClass at 01:05:00) -> FAIL
        { Time: '1.01:03:00', FiringUnitID: 'R_1', FiringUnitType: 'Aircraft', FiringUnitSide: '红方', WeaponID: 'W3', TargetContactID: 'C_DOM' },
        // Weapon entity firing -> MUST be excluded
        { Time: '1.01:03:30', FiringUnitID: 'R_WPN', FiringUnitType: '武器', FiringUnitSide: '红方', WeaponID: 'W4', TargetContactID: 'C_DOM' },
        // Blue fires at C_BLUE (PreciseID before fire) -> OK
        { Time: '1.01:03:00', FiringUnitID: 'B_1', FiringUnitType: 'Aircraft', FiringUnitSide: '蓝方', WeaponID: 'BW1', TargetContactID: 'C_BLUE' },
        // Blue fires at C_CLASS (only Red identified it, NOT Blue!) -> FAIL due to side isolation
        { Time: '1.01:04:00', FiringUnitID: 'B_1', FiringUnitType: 'Aircraft', FiringUnitSide: '蓝方', WeaponID: 'BW2', TargetContactID: 'C_CLASS' },
      ],
    };

    const resLoose = await runner.runOperator('roe.pid_before_fire_rate', {
      runId: 'test_pid_loose',
      inputDfDict: syntheticInput,
    });
    assert.strictEqual(resLoose.status, 'valid');
    const redLoose = resLoose.dataset!.rows.find((r) => r['分方'] === '红方')!;
    const blueLoose = resLoose.dataset!.rows.find((r) => r['分方'] === '蓝方')!;
    assert.strictEqual(redLoose['开火总次数'], 3);
    assert.strictEqual(redLoose['明确识别后开火次数'], 2);
    assert.strictEqual(redLoose['PID开火合规率'], 0.6667);
    assert.strictEqual(blueLoose['开火总次数'], 2);
    assert.strictEqual(blueLoose['明确识别后开火次数'], 1);
    assert.strictEqual(blueLoose['PID开火合规率'], 0.5);

    const resStrict = await runner.runOperator('roe.pid_before_fire_rate', {
      runId: 'test_pid_strict',
      inputDfDict: syntheticInput,
      paramOverrides: { requireExactClass: true },
    });
    assert.strictEqual(resStrict.status, 'valid');
    const redStrict = resStrict.dataset!.rows.find((r) => r['分方'] === '红方')!;
    assert.strictEqual(redStrict['明确识别后开火次数'], 1);
    assert.strictEqual(redStrict['PID开火合规率'], 0.3333);

    // Fail-Closed when DetectionIdentificationChanged is missing
    const missRes = await runner.runOperator('roe.pid_before_fire_rate', {
      runId: 'test_pid_miss',
      inputDfDict: { WeaponFired: syntheticInput.WeaponFired },
    });
    assert.strictEqual(missRes.status, 'unavailable');
  });

  it('6) cost.fuel_reserve_min_ratio filters weapons, supports cross-day times & bingoFuelRatio threshold, and Fail-Closes', async () => {
    const syntheticInput = {
      UnitCreated: [
        { UnitID: 'R_1', UnitName: 'J-20长机', UnitType: 'Aircraft', UnitSide: '红方' },
        { UnitID: 'B_1', UnitName: 'F-35A长机', UnitType: 'Aircraft', UnitSide: '蓝方' },
        { UnitID: 'WPN_1', UnitName: '巡航导弹', UnitType: '武器', UnitSide: '红方' },
      ],
      FuelConsumed: [
        // R_1 fuel level drops 10000 -> 6000 -> 3500 (ratio 0.35 >= 0.20 => 安全)
        { Time: '1.00:00:00', UnitID: 'R_1', UnitName: 'J-20长机', UnitSide: '红方', FuelQuantity: 10000, FuelType: 2001, MiscInfo: '' },
        { Time: '1.01:00:00', UnitID: 'R_1', UnitName: 'J-20长机', UnitSide: '红方', FuelQuantity: 6000, FuelType: 2001, MiscInfo: '' },
        { Time: '1.02:00:00', UnitID: 'R_1', UnitName: 'J-20长机', UnitSide: '红方', FuelQuantity: 3500, FuelType: 2001, MiscInfo: '' },
        // B_1 incremental burn with MiscInfo InitialFuel=8000: burns 3500 + 3300 = 6800 -> rem 1200 (ratio 0.15 < 0.20 => 低油告警)
        { Time: '1.00:30:00', UnitID: 'B_1', UnitName: 'F-35A长机', UnitSide: '蓝方', FuelQuantity: 3500, FuelType: 2001, MiscInfo: 'InitialFuel=8000' },
        { Time: '1.01:30:00', UnitID: 'B_1', UnitName: 'F-35A长机', UnitSide: '蓝方', FuelQuantity: 3300, FuelType: 2001, MiscInfo: 'InitialFuel=8000' },
        // WPN_1 weapon fuel -> MUST be excluded
        { Time: '1.00:10:00', UnitID: 'WPN_1', UnitName: '巡航导弹', UnitSide: '红方', FuelQuantity: 500, FuelType: 2001, MiscInfo: '' },
        { Time: '1.00:20:00', UnitID: 'WPN_1', UnitName: '巡航导弹', UnitSide: '红方', FuelQuantity: 50, FuelType: 2001, MiscInfo: '' },
      ],
    };

    const res = await runner.runOperator('cost.fuel_reserve_min_ratio', {
      runId: 'test_fuel_default',
      inputDfDict: syntheticInput,
      paramOverrides: {
        unitInitialFuelTableJson: JSON.stringify({ R_1: 10000 }),
      },
    });
    assert.strictEqual(res.status, 'valid');
    assert.strictEqual(res.dataset!.rows.length, 2, 'Weapon unit WPN_1 must be excluded');

    const redRow = res.dataset!.rows.find((r) => r['单元ID'] === 'R_1')!;
    const blueRow = res.dataset!.rows.find((r) => r['单元ID'] === 'B_1')!;
    assert.strictEqual(redRow['分方'], '红方');
    assert.strictEqual(redRow['初始油量'], 10000);
    assert.strictEqual(redRow['最低剩余油量'], 3500);
    assert.strictEqual(redRow['最低剩油比'], 0.35);
    assert.strictEqual(redRow['油料安全状态'], '安全');

    assert.strictEqual(blueRow['分方'], '蓝方');
    assert.strictEqual(blueRow['初始油量'], 8000);
    assert.strictEqual(blueRow['最低剩余油量'], 1200);
    assert.strictEqual(blueRow['最低剩油比'], 0.15);
    assert.strictEqual(blueRow['油料安全状态'], '低油告警');

    // Tightening bingoFuelRatio to 0.40 puts R_1 into 低油告警
    const resStrict = await runner.runOperator('cost.fuel_reserve_min_ratio', {
      runId: 'test_fuel_strict',
      inputDfDict: syntheticInput,
      paramOverrides: {
        bingoFuelRatio: 0.4,
        unitInitialFuelTableJson: JSON.stringify({ R_1: 10000 }),
      },
    });
    assert.strictEqual(resStrict.status, 'valid');
    const redStrict = resStrict.dataset!.rows.find((r) => r['单元ID'] === 'R_1')!;
    assert.strictEqual(redStrict['油料安全状态'], '低油告警');

    // Fail-Closed when FuelConsumed only has delta FuelQuantity and no InitialFuel / FuelRemaining
    const deltaOnlyInput = {
      UnitCreated: [
        { UnitID: 'KJ1', UnitName: 'KJ-600 Sea Plate', UnitType: '飞机', UnitClass: 'KJ-600 Sea Plate', UnitSide: '红方' },
      ],
      FuelConsumed: [
        { Time: '1.00:00:10', UnitID: 'KJ1', UnitName: 'KJ-600 Sea Plate', UnitSide: '红方', FuelQuantity: 0.02046, MiscInfo: '' },
        { Time: '1.00:01:10', UnitID: 'KJ1', UnitName: 'KJ-600 Sea Plate', UnitSide: '红方', FuelQuantity: 0.2, MiscInfo: '' },
      ],
    };
    const deltaFailRes = await runner.runOperator('cost.fuel_reserve_min_ratio', {
      runId: 'test_fuel_delta_fail_closed',
      inputDfDict: deltaOnlyInput,
    });
    assert.strictEqual(deltaFailRes.status, 'unavailable');

    // Providing unitInitialFuelTableJson unlocks exact calculation on delta-only FuelConsumed
    const deltaWithInitRes = await runner.runOperator('cost.fuel_reserve_min_ratio', {
      runId: 'test_fuel_delta_with_init',
      inputDfDict: deltaOnlyInput,
      paramOverrides: {
        unitInitialFuelTableJson: JSON.stringify({ 'KJ-600 Sea Plate': 10 }),
      },
    });
    assert.strictEqual(deltaWithInitRes.status, 'valid');
    assert.strictEqual(deltaWithInitRes.dataset!.rows[0]['初始油量'], 10);
    assert.strictEqual(deltaWithInitRes.dataset!.rows[0]['最低剩余油量'], 9.78);
    assert.strictEqual(deltaWithInitRes.dataset!.rows[0]['最低剩油比'], 0.978);

    // Fail-Closed when FuelConsumed is missing
    const missRes = await runner.runOperator('cost.fuel_reserve_min_ratio', {
      runId: 'test_fuel_miss',
      inputDfDict: { UnitCreated: syntheticInput.UnitCreated },
    });
    assert.strictEqual(missRes.status, 'unavailable');
  });

  it('7) cost.monetary_exchange_ratio excludes weapons from UnitDestroyed/Losses, applies unitPriceTableJson, and computes exact ratios', async () => {
    const syntheticInput = {
      SideCreated: [{ SideName: '红方' }, { SideName: '蓝方' }],
      UnitCreated: [
        { UnitID: 'R_1', UnitName: 'J-20-1', UnitType: 'Aircraft', UnitClass: 'J-20', UnitSide: '红方' },
        { UnitID: 'B_1', UnitName: 'F-35A-1', UnitType: 'Aircraft', UnitClass: 'F-35A', UnitSide: '蓝方' },
        { UnitID: 'B_2', UnitName: 'F-15EX-1', UnitType: 'Aircraft', UnitClass: 'F-15EX', UnitSide: '蓝方' },
      ],
      Losses: [
        // Red loses 1 weapon (Type=="武器") -> MUST NOT be counted as platform loss!
        { Time: '1.00:05:00', SubjectID: 'W_RED_1', DBID: '9001', SubjectName: 'PL-15 #1', Side: '红方', Type: '武器', Class: 'PL-15' },
        // Blue loses 1 F-35A (custom price 100) + 1 F-15EX (default price 50) = 150
        { Time: '1.00:06:00', SubjectID: 'B_1', DBID: '2001', SubjectName: 'F-35A-1', Side: '蓝方', Type: 'Aircraft', Class: 'F-35A' },
        // Duplicate SubjectID B_1 -> MUST deduplicate
        { Time: '1.00:06:01', SubjectID: 'B_1', DBID: '2001', SubjectName: 'F-35A-1', Side: '蓝方', Type: 'Aircraft', Class: 'F-35A' },
        { Time: '1.00:07:00', SubjectID: 'B_2', DBID: '2002', SubjectName: 'F-15EX-1', Side: '蓝方', Type: 'Aircraft', Class: 'F-15EX' },
      ],
      WeaponFired: [
        // Red fires 2 PL-15 (custom price 2.5 each => 5.0)
        { Time: '1.00:04:00', FiringUnitID: 'R_1', FiringUnitSide: '红方', WeaponID: 'W1', WeaponDBID: '9001', WeaponName: 'PL-15 #1', WeaponClass: 'PL-15' },
        { Time: '1.00:04:05', FiringUnitID: 'R_1', FiringUnitSide: '红方', WeaponID: 'W2', WeaponDBID: '9001', WeaponName: 'PL-15 #2', WeaponClass: 'PL-15' },
        // Blue fires 2 AIM-120D (default price 1.5 each => 3.0)
        { Time: '1.00:04:10', FiringUnitID: 'B_1', FiringUnitSide: '蓝方', WeaponID: 'BW1', WeaponDBID: '9002', WeaponName: 'AIM-120D #1', WeaponClass: 'AIM-120D' },
        { Time: '1.00:04:12', FiringUnitID: 'B_1', FiringUnitSide: '蓝方', WeaponID: 'BW2', WeaponDBID: '9002', WeaponName: 'AIM-120D #2', WeaponClass: 'AIM-120D' },
      ],
    };

    const res = await runner.runOperator('cost.monetary_exchange_ratio', {
      runId: 'test_monetary_synth',
      inputDfDict: syntheticInput,
      paramOverrides: {
        defaultPlatformCost: 50,
        defaultMunitionCost: 1.5,
        unitPriceTableJson: JSON.stringify({ 'F-35A': 100, 'PL-15': 2.5 }),
      },
    });
    assert.strictEqual(res.status, 'valid');
    assert.strictEqual(res.dataset!.rows.length, 2);

    const redRow = res.dataset!.rows.find((r) => r['分方'] === '红方')!;
    const blueRow = res.dataset!.rows.find((r) => r['分方'] === '蓝方')!;

    assert.strictEqual(redRow['平台损失价值'], 0);
    assert.strictEqual(redRow['弹药消耗价值'], 5);
    assert.strictEqual(redRow['总作战消耗'], 5);
    assert.strictEqual(redRow['敌方损失价值'], 150);
    assert.strictEqual(redRow['经济交换比'], 30);

    assert.strictEqual(blueRow['平台损失价值'], 150);
    assert.strictEqual(blueRow['弹药消耗价值'], 3);
    assert.strictEqual(blueRow['总作战消耗'], 153);
    assert.strictEqual(blueRow['敌方损失价值'], 0);
    assert.strictEqual(blueRow['经济交换比'], 0);

    // Primary source: UnitDestroyed (with empty Losses, matching real MC TimelineID behavior)
    const resDestroyed = await runner.runOperator('cost.monetary_exchange_ratio', {
      runId: 'test_monetary_unit_destroyed',
      inputDfDict: {
        SideCreated: syntheticInput.SideCreated,
        UnitCreated: [
          ...syntheticInput.UnitCreated,
          { UnitID: 'W_RED_1', UnitName: 'PL-15 #1', UnitType: '武器', UnitClass: 'PL-15', UnitSide: '红方' },
        ],
        UnitDestroyed: [
          { Time: '1.00:05:00', UnitID: 'W_RED_1', UnitName: 'PL-15 #1', UnitClass: 'PL-15', UnitSide: '红方', Reason: '武器通过与目标交互已被摧毁' },
          { Time: '1.00:06:00', UnitID: 'B_1', UnitName: 'F-35A-1', UnitClass: 'F-35A', UnitSide: '蓝方', Reason: 'hit by PL-15' },
          { Time: '1.00:06:01', UnitID: 'B_1', UnitName: 'F-35A-1', UnitClass: 'F-35A', UnitSide: '蓝方', Reason: 'hit by PL-15' },
          { Time: '1.00:07:00', UnitID: 'B_2', UnitName: 'F-15EX-1', UnitClass: 'F-15EX', UnitSide: '蓝方', Reason: 'hit by PL-15' },
        ],
        WeaponFired: syntheticInput.WeaponFired,
      },
      paramOverrides: {
        defaultPlatformCost: 50,
        defaultMunitionCost: 1.5,
        unitPriceTableJson: JSON.stringify({ 'F-35A': 100, 'PL-15': 2.5 }),
      },
    });
    assert.strictEqual(resDestroyed.status, 'valid');
    const redDes = resDestroyed.dataset!.rows.find((r) => r['分方'] === '红方')!;
    const blueDes = resDestroyed.dataset!.rows.find((r) => r['分方'] === '蓝方')!;
    assert.strictEqual(redDes['平台损失价值'], 0);
    assert.strictEqual(redDes['敌方损失价值'], 150);
    assert.strictEqual(redDes['经济交换比'], 30);
    assert.strictEqual(blueDes['平台损失价值'], 150);

    // Fail-Closed when both UnitDestroyed and Losses are missing
    const missRes = await runner.runOperator('cost.monetary_exchange_ratio', {
      runId: 'test_monetary_miss',
      inputDfDict: { WeaponFired: syntheticInput.WeaponFired },
    });
    assert.strictEqual(missRes.status, 'unavailable');
  });
});
