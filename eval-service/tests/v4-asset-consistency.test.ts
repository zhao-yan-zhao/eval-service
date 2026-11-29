/**
 * V4 资产一致性与契约闭合回归测试 (Module 1 §1.4)
 *
 * 强制校验：
 * 1. 所有内置 System DAG 通过 validateSystemDag，所有 metric_proxy 存在于绑定 MetricGraph，所有 effect/gate 存在于 EffectStore；
 * 2. 所有内置 Effect/Gate 预设的 metricBinding.metricId 存在于 mg_v4_metrics_guide_full（零断链）；
 * 3. 所有内置 MetricGraph 的 from_operator 节点指向有效 V4 算子 ID，且 targetField 存在于算子 outputColumns；
 * 4. ALL_V4_OPERATOR_SCRIPTS (47 项) 与 data/operator-pipelines.json 实现 100% 1:1 覆盖；
 * 5. deriveContractFromNodes 准确提取 tableColumns、outputColumns 与单核心 pythonCode；
 * 6. blueprints.ts 清理废弃 V2 蓝图与拼写错误 WeaponFire.csv，保留空间走廊领域隔离蓝图。
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { EffectStore, loadBuiltinEffectPresets } from '../src/effects/store.ts';
import {
  BUILTIN_METRIC_GRAPHS,
  validateMetricGraph,
} from '../src/indicators/metric-graph-store.ts';
import {
  OPERATOR_PIPELINE_BLUEPRINTS,
  getOperatorPipelineBlueprint,
} from '../src/operators/blueprints.ts';
import { deriveContractFromNodes } from '../src/operators/pipeline-utils.ts';
import { ALL_V4_OPERATOR_SCRIPTS, V4_OPERATOR_SPEC_MAP } from '../src/operators/v4/index.ts';
import { validateSystemDag } from '../src/systems/dag-evaluator.ts';
import { BUILTIN_SYSTEM_DAGS } from '../src/systems/system-dag-store.ts';

const PIPELINES_JSON_PATH = path.resolve(
  import.meta.dirname,
  '..',
  'data',
  'operator-pipelines.json',
);

const TIER1_NEW_OPERATOR_IDS = [
  'roe.wra_engagement_compliance',
  'roe.emcon_emission_discipline',
  'roe.pid_before_fire_rate',
  'cost.fuel_reserve_min_ratio',
  'cost.monetary_exchange_ratio',
] as const;

describe('V4 Asset Consistency & Contract Closure (§1.4)', () => {
  it('1. every builtin System DAG validates cleanly and has zero dangling metric_proxy / effect / gate references', () => {
    const effectStore = new EffectStore(path.join(import.meta.dirname, '__nonexistent_custom_effects__.json'));
    const metricGraphById = new Map(BUILTIN_METRIC_GRAPHS.map((g) => [g.graphId, g]));

    assert.ok(BUILTIN_SYSTEM_DAGS.length >= 3, '应至少包含 3 套内置 V4 评估体系 DAG');
    assert.ok(
      BUILTIN_SYSTEM_DAGS.some((s) => s.systemId === 'sys_v4_corridor_compliance'),
      '必须包含专项预设体系 sys_v4_corridor_compliance',
    );

    for (const sys of BUILTIN_SYSTEM_DAGS) {
      const validation = validateSystemDag(sys, effectStore);
      assert.equal(
        validation.valid,
        true,
        `内置体系 ${sys.systemId} 校验失败: ${validation.errors.join('; ')}`,
      );
      assert.equal(validation.errors.length, 0);

      assert.ok(sys.metricGraphId, `内置体系 ${sys.systemId} 必须显式绑定 metricGraphId`);
      const boundGraph = metricGraphById.get(sys.metricGraphId);
      assert.ok(
        boundGraph,
        `内置体系 ${sys.systemId} 绑定的 metricGraphId="${sys.metricGraphId}" 不存在于 BUILTIN_METRIC_GRAPHS`,
      );

      const boundMetricIds = new Set(
        boundGraph.nodes.map((n) => n.metricConfig?.metricId).filter(Boolean),
      );

      for (const node of sys.nodes) {
        if (node.kind === 'metric_proxy') {
          assert.ok(
            node.refId && boundMetricIds.has(node.refId),
            `体系 ${sys.systemId} 的代理节点 ${node.id} refId="${node.refId}" 不存在于绑定指标图 ${sys.metricGraphId}`,
          );
        } else if (node.kind === 'effect' || node.kind === 'gate') {
          if (!node.inlineEffect) {
            assert.ok(
              node.refId && effectStore.get(node.refId),
              `体系 ${sys.systemId} 的 ${node.kind} 节点 ${node.id} refId="${node.refId}" 不存在于 EffectStore`,
            );
          }
        }
      }

      // 验证所有聚合入边权重和严格等于 1.0000 ± 1e-4
      const weightSumByTarget = new Map<string, number>();
      for (const edge of sys.edges) {
        if (typeof edge.weight === 'number') {
          weightSumByTarget.set(
            edge.targetNodeId,
            (weightSumByTarget.get(edge.targetNodeId) ?? 0) + edge.weight,
          );
        }
      }
      for (const [targetId, sum] of weightSumByTarget.entries()) {
        assert.ok(
          Math.abs(sum - 1.0) <= 1e-4,
          `体系 ${sys.systemId} 节点 ${targetId} 入边权重之和=${sum}，违反 Σ=1.0000±1e-4`,
        );
      }
    }

    // 专项核查 sys_v4_corridor_compliance 挂载双轨门控
    const corridorSys = BUILTIN_SYSTEM_DAGS.find(
      (s) => s.systemId === 'sys_v4_corridor_compliance',
    )!;
    assert.equal(corridorSys.metricGraphId, 'mg_v4_corridor_compliance');
    const gateRefIds = corridorSys.nodes.filter((n) => n.kind === 'gate').map((n) => n.refId);
    assert.ok(gateRefIds.includes('gate_fratricide_zero'), '走廊合规体系必须包含硬门控 gate_fratricide_zero');
    assert.ok(gateRefIds.includes('gate_roe_corridor'), '走廊合规体系必须包含软门控 gate_roe_corridor');
  });

  it('2. every builtin effect preset validates cleanly and its metricBinding.metricId exists in mg_v4_metrics_guide_full', () => {
    const effectStore = new EffectStore(path.join(import.meta.dirname, '__nonexistent_custom_effects__.json'));
    const presets = loadBuiltinEffectPresets();
    assert.ok(presets.length >= 25, `内置效果预设应包含原有 19 项 + 新增 6 项，实际=${presets.length}`);

    const fullGraph = BUILTIN_METRIC_GRAPHS.find((g) => g.graphId === 'mg_v4_metrics_guide_full');
    assert.ok(fullGraph, 'mg_v4_metrics_guide_full 必须存在');
    const fullMetricIds = new Set(
      fullGraph.nodes.map((n) => n.metricConfig?.metricId).filter(Boolean),
    );

    const seenEffectIds = new Set<string>();
    for (const eff of presets) {
      assert.equal(seenEffectIds.has(eff.effectId), false, `效果预设 ID 重复: ${eff.effectId}`);
      seenEffectIds.add(eff.effectId);

      const check = effectStore.validateEffect(eff);
      assert.equal(
        check.valid,
        true,
        `效果预设 ${eff.effectId} 校验失败: ${check.errors.join('; ')}`,
      );

      if (eff.metricBinding?.metricId) {
        assert.ok(
          fullMetricIds.has(eff.metricBinding.metricId),
          `效果预设 ${eff.effectId} 绑定的 metricId="${eff.metricBinding.metricId}" 在 mg_v4_metrics_guide_full 中缺失（会导致 draft-nl 断链）`,
        );
      }
    }
  });

  it('3. every from_operator node in every builtin MetricGraph references a valid V4 operator and valid outputColumn', () => {
    assert.ok(BUILTIN_METRIC_GRAPHS.length >= 3, '应至少包含 3 套内置 V4 指标图');
    assert.ok(
      BUILTIN_METRIC_GRAPHS.some((g) => g.graphId === 'mg_v4_corridor_compliance'),
      '必须包含专项指标图 mg_v4_corridor_compliance',
    );

    for (const graph of BUILTIN_METRIC_GRAPHS) {
      const val = validateMetricGraph(graph);
      assert.equal(
        val.valid,
        true,
        `内置指标图 ${graph.graphId} 校验失败: ${val.errors.join('; ')}`,
      );

      for (const node of graph.nodes) {
        const mc = node.metricConfig;
        if (mc?.mode !== 'from_operator') continue;

        const opId = mc.sourceRef ?? '';
        const opSpec = V4_OPERATOR_SPEC_MAP.get(opId);
        assert.ok(
          opSpec,
          `指标图 ${graph.graphId} 节点 ${node.id} 的 sourceRef="${opId}" 不存在于 V4 算子注册表`,
        );
        assert.ok(
          mc.targetField && mc.targetField.trim().length > 0,
          `指标图 ${graph.graphId} 节点 ${node.id} 必须声明 targetField`,
        );
        assert.ok(
          opSpec.outputColumns.includes(mc.targetField),
          `指标图 ${graph.graphId} 节点 ${node.id} 的 targetField="${mc.targetField}" 不在算子 ${opId} 的 outputColumns=${JSON.stringify(opSpec.outputColumns)} 中`,
        );
      }
    }
  });

  it('4. 100% 1:1 alignment between ALL_V4_OPERATOR_SCRIPTS (47 ops) and data/operator-pipelines.json', () => {
    const rawJson = fs.readFileSync(PIPELINES_JSON_PATH, 'utf-8');
    const pipelines = JSON.parse(rawJson) as Record<string, {
      operatorId: string;
      nodes: Array<{ id: string; type: string; config?: Record<string, unknown> }>;
      edges: unknown[];
    }>;

    const v4Ids = ALL_V4_OPERATOR_SCRIPTS.map((s) => s.id).sort();
    const pipelineIds = Object.keys(pipelines).sort();

    assert.equal(v4Ids.length, 47, `ALL_V4_OPERATOR_SCRIPTS 应包含全部 47 个 V4 算子，实际=${v4Ids.length}`);
    assert.equal(pipelineIds.length, 47, `operator-pipelines.json 应包含全部 47 条流水线，实际=${pipelineIds.length}`);
    assert.deepEqual(pipelineIds, v4Ids, 'ALL_V4_OPERATOR_SCRIPTS 与 operator-pipelines.json 必须严格 1:1 对齐');

    for (const id of TIER1_NEW_OPERATOR_IDS) {
      assert.ok(V4_OPERATOR_SPEC_MAP.has(id), `Tier-1 新算子 ${id} 必须已注册`);
      assert.ok(pipelines[id], `Tier-1 新算子 ${id} 必须在 operator-pipelines.json 中有对应流水线`);
    }

    for (const [opId, pipe] of Object.entries(pipelines)) {
      assert.equal(pipe.operatorId, opId);
      assert.ok(Array.isArray(pipe.nodes) && pipe.nodes.length >= 3, `流水线 ${opId} 至少包含 3 个节点`);
      assert.ok(Array.isArray(pipe.edges) && pipe.edges.length >= 2, `流水线 ${opId} 至少包含 2 条连线`);
      for (const node of pipe.nodes) {
        if (node.type === 'data_input') {
          const ff = node.config?.filterField;
          assert.notEqual(ff, 'Side', `流水线 ${opId} 禁止在 data_input 层硬过滤 Side`);
          assert.notEqual(ff, 'UnitSide', `流水线 ${opId} 禁止在 data_input 层硬过滤 UnitSide`);
          assert.notEqual(ff, 'FiringUnitSide', `流水线 ${opId} 禁止在 data_input 层硬过滤 FiringUnitSide`);
        }
      }
    }
  });

  it('5. deriveContractFromNodes extracts tableColumns, outputColumns, and single-core pythonCode', () => {
    // (a) Single core python_script pipeline
    const pyNodes = [
      {
        id: 'n_in_1',
        type: 'data_input',
        config: {
          csvTable: 'WeaponFired.csv',
          selectedColumns: ['Time', 'WeaponID', 'FiringUnitSide', 'TargetContactRangeHoriz_nm'],
          filterField: 'WeaponClass',
        },
      },
      {
        id: 'n_in_2',
        type: 'data_input',
        config: {
          csvTable: 'DetectionIdentificationChanged',
          selectedColumns: ['Time', 'ContactID', 'IdentificationStatus'],
        },
      },
      {
        id: 'n_py',
        type: 'python_script',
        title: 'PID 内核',
        config: {
          pythonScriptCode: 'import pandas as pd\noutput_df = pd.DataFrame([{"分方": "红方", "PID开火合规率": 1.0}])',
          outputColumns: ['分方', '开火总次数', '明确识别后开火次数', 'PID开火合规率'],
        },
      },
      {
        id: 'n_out',
        type: 'result_output',
        config: {
          targetField: 'PID开火合规率',
          indicatorUnit: 'ratio',
          optimalDirection: 'larger_is_better',
        },
      },
    ];

    const derivedPy = deriveContractFromNodes(pyNodes);
    assert.deepEqual(derivedPy.csvTables, ['WeaponFired', 'DetectionIdentificationChanged']);
    assert.deepEqual(derivedPy.tableColumns, {
      WeaponFired: ['Time', 'WeaponID', 'FiringUnitSide', 'TargetContactRangeHoriz_nm', 'WeaponClass'],
      DetectionIdentificationChanged: ['Time', 'ContactID', 'IdentificationStatus'],
    });
    assert.deepEqual(derivedPy.outputColumns, ['分方', '开火总次数', '明确识别后开火次数', 'PID开火合规率']);
    assert.ok(derivedPy.pythonCode?.includes('output_df = pd.DataFrame'));

    // (b) Multiple python_script nodes -> pythonCode must be undefined
    const multiPy = deriveContractFromNodes([
      { id: 'p1', type: 'python_script', config: { pythonCode: 'a = 1', outputColumns: ['A'] } },
      { id: 'p2', type: 'python_script', config: { pythonCode: 'b = 2', outputColumns: ['B'] } },
    ]);
    assert.equal(multiPy.pythonCode, undefined);
    assert.deepEqual(multiPy.outputColumns, ['B']);

    // (c) Spatial + group_agg pure output columns (no upstream column leakage)
    const aggDerived = deriveContractFromNodes([
      {
        id: 'in1',
        type: 'data_input',
        config: { csvTable: 'UnitPositions.csv', selectedColumns: ['Time', 'UnitID', 'UnitLongitude', 'UnitLatitude'] },
      },
      {
        id: 'sp1',
        type: 'spatial',
        config: { geomTable: 'MissionRefPointRelationChanged.csv', geomLonField: 'Longitude', geomLatField: 'Latitude', minSafeMarginKm: 15 },
      },
      {
        id: 'agg1',
        type: 'group_agg',
        config: {
          groupKeys: ['MissionID', 'MissionName'],
          aggregations: [{ sourceField: 'UnitComplianceRate', method: 'AVERAGE', outputField: 'MissionComplianceRate' }],
        },
      },
      { id: 'out1', type: 'result_output', config: { targetField: 'MissionComplianceRate' } },
    ]);
    assert.deepEqual(aggDerived.outputColumns, ['MissionID', 'MissionName', 'MissionComplianceRate']);
    assert.deepEqual(aggDerived.tableColumns.UnitPositions, ['Time', 'UnitID', 'UnitLongitude', 'UnitLatitude']);
    assert.deepEqual(aggDerived.tableColumns.MissionRefPointRelationChanged, ['Longitude', 'Latitude']);
    assert.equal(aggDerived.pythonCode, undefined);

    // (d) Spatial terminal without group_agg -> canonical 9 spatial columns
    const spatialOnly = deriveContractFromNodes([
      { id: 'sp', type: 'spatial', config: { spatialRule: 'corridor_check' } },
      { id: 'out', type: 'result_output', config: {} },
    ]);
    assert.equal(spatialOnly.outputColumns.length, 9);
    assert.ok(spatialOnly.outputColumns.includes('UnitComplianceRate'));
    assert.ok(spatialOnly.outputColumns.includes('MinMargin_km'));
  });

  it('6. blueprints.ts removes legacy V2 dead blueprints & WeaponFire.csv typo while keeping corridor isolation', () => {
    const legacyDeadIds = [
      'comp.corridor_compliance',
      'comp.wra_compliance',
      'comp.emcon_silence_discipline',
      'comp.friendly_fire_safety',
      'cost.economic_exchange_ratio',
      'cost.fuel_remaining_ratio',
    ];
    for (const deadId of legacyDeadIds) {
      assert.equal(
        OPERATOR_PIPELINE_BLUEPRINTS[deadId],
        undefined,
        `废弃 V2 蓝图 ${deadId} 应已从 OPERATOR_PIPELINE_BLUEPRINTS 移除`,
      );
    }

    const corridorBp = getOperatorPipelineBlueprint('roe.corridor_spatial_compliance');
    assert.ok(corridorBp, 'roe.corridor_spatial_compliance 必须保留专属空间走廊蓝图');
    assert.equal(corridorBp.primaryAlgorithm, 'spatial');
    const corridorTables = deriveContractFromNodes(corridorBp.nodes).csvTables;
    assert.ok(corridorTables.includes('MissionChanged'));
    assert.ok(corridorTables.includes('MissionRefPointRelationChanged'));
    assert.ok(corridorTables.includes('MissionUnitRelationChanged'));
    assert.ok(corridorTables.includes('UnitPositions'));

    const customFallback = getOperatorPipelineBlueprint('custom.brand_new_op', '自定义新算子');
    assert.ok(customFallback);
    const customTables = deriveContractFromNodes(customFallback.nodes).csvTables;
    assert.ok(customTables.includes('WeaponFired'), '自定义回退蓝图必须使用规范表名 WeaponFired.csv');
    assert.ok(!customTables.includes('WeaponFire'), '禁止出现拼写错误表名 WeaponFire');

    const bpSrc = fs.readFileSync(
      path.resolve(import.meta.dirname, '..', 'src', 'operators', 'blueprints.ts'),
      'utf-8',
    );
    assert.equal(bpSrc.includes('WeaponFire.csv'), false, 'blueprints.ts 严禁残留拼写错误 WeaponFire.csv');
    assert.equal(bpSrc.includes('sys_bvr_air_combat_v1'), false, 'blueprints.ts 严禁残留废弃体系 ID sys_bvr_air_combat_v1');
  });
});
