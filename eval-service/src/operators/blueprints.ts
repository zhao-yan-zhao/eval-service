/**
 * 算子专属算法流水线蓝图库 (Operator Pipeline Blueprints)
 *
 * 单一真相源架构：
 * - 领域隔离蓝图：保留 `roe.corridor_spatial_compliance` 专属 4 表空间几何走廊样本与蓝图（严禁回退至通用武器交战样本）
 * - 持久化流水线：`data/operator-pipelines.json` 为全部 V4 内置算子提供 1:1 真实业务编排拓扑
 * - 动态回退生成器：`getOperatorPipelineBlueprint()` 为任意 V4 算子或用户自定义算子自动生成规范 4 节点流水线（无废弃 V2 残留、无硬编码阵营过滤、底表名严格遵循 f1-output-catalog.json）
 */

import persistentPipelines from '../../data/operator-pipelines.json' with { type: 'json' };
import type { CanvasNodeRuntimeState, PipelineNodeType } from '../ui/components/pipeline-canvas/canvas-types.ts';
import type { DatasetColumn, TableDataset } from '../core/types.ts';
import { ALL_V4_OPERATOR_SCRIPTS } from './v4/index.ts';

type BlueprintTableDataset = Omit<TableDataset, 'columns' | 'schema'> & {
  columns?: DatasetColumn[];
  schema: DatasetColumn[];
};

export interface CanvasNodeBlueprint {
  id: string;
  type: PipelineNodeType;
  title: string;
  description?: string;
  x: number;
  y: number;
  config: Record<string, any>;
  runtime?: Omit<CanvasNodeRuntimeState, 'outputDataset'> & {
    outputDataset?: BlueprintTableDataset;
  };
}

export interface CanvasEdgeBlueprint {
  id: string;
  sourceNodeId: string;
  targetNodeId: string;
  label?: string;
}

export interface OperatorPipelineBlueprint {
  operatorId: string;
  name: string;
  category: 'compliance' | 'cost' | 'situation' | 'effectiveness' | 'time';
  primaryAlgorithm: PipelineNodeType;
  algorithmLabel: string;
  algorithmSummary: string;
  defaultDataset?: BlueprintTableDataset;
  nodes: CanvasNodeBlueprint[];
  edges: CanvasEdgeBlueprint[];
}

// ═══════════════════════════════════════════════════════════════
// 1. 空间合规域专属推演数据集定义 (AGENTS.md §2.3 蓝图样本强隔离)
// ═══════════════════════════════════════════════════════════════

// (1) 任务定义与状态流 (MissionChanged)
const CORRIDOR_MISSION_CHANGED_DATASET: BlueprintTableDataset = {
  id: 'dataset_mission_changed',
  schema: [
    { name: 'MissionID', displayName: '任务编号', type: 'string' },
    { name: 'MissionName', displayName: '任务名称', type: 'string' },
    { name: 'Side', displayName: '所属阵营', type: 'string' },
    { name: 'Category', displayName: '任务类型 (Category)', type: 'string' },
    { name: 'StartTime', displayName: '任务生效时标', type: 'string' },
    { name: 'EndTime', displayName: '任务截止时标', type: 'string' },
  ],
  rows: [
    { MissionID: 'MSN_CAP_01', MissionName: '东海防空战巡走廊-A', Side: '红方', Category: 'CombatAirPatrol', StartTime: '00:05:00', EndTime: '00:35:00' },
    { MissionID: 'MSN_STRIKE_02', MissionName: '低空穿透突防通道-B', Side: '红方', Category: 'Strike', StartTime: '00:10:00', EndTime: '00:30:00' },
  ],
  totalRows: 2,
};

// (2) 任务关联空间几何多参考点序列 (MissionRefPointRelationChanged)
const CORRIDOR_REFPOINTS_DATASET: BlueprintTableDataset = {
  id: 'dataset_mission_refpoints',
  schema: [
    { name: 'Time', displayName: '时标', type: 'string' },
    { name: 'MissionID', displayName: '任务编号', type: 'string' },
    { name: 'Type', displayName: '参考点操作 (Type)', type: 'string' },
    { name: 'PointIndex', displayName: '顶点序号', type: 'number' },
    { name: 'Longitude', displayName: '经度 (°E)', type: 'number' },
    { name: 'Latitude', displayName: '纬度 (°N)', type: 'number' },
  ],
  rows: [
    { Time: '00:05:00', MissionID: 'MSN_CAP_01', Type: 'Create', PointIndex: 1, Longitude: 121.20, Latitude: 31.10 },
    { Time: '00:05:00', MissionID: 'MSN_CAP_01', Type: 'Create', PointIndex: 2, Longitude: 122.20, Latitude: 31.10 },
    { Time: '00:05:00', MissionID: 'MSN_CAP_01', Type: 'Create', PointIndex: 3, Longitude: 122.50, Latitude: 31.60 },
    { Time: '00:05:00', MissionID: 'MSN_CAP_01', Type: 'Create', PointIndex: 4, Longitude: 121.30, Latitude: 31.60 },
    { Time: '00:10:00', MissionID: 'MSN_STRIKE_02', Type: 'Create', PointIndex: 1, Longitude: 120.80, Latitude: 30.80 },
    { Time: '00:10:00', MissionID: 'MSN_STRIKE_02', Type: 'Create', PointIndex: 2, Longitude: 121.60, Latitude: 30.90 },
    { Time: '00:10:00', MissionID: 'MSN_STRIKE_02', Type: 'Create', PointIndex: 3, Longitude: 121.90, Latitude: 31.40 },
    { Time: '00:10:00', MissionID: 'MSN_STRIKE_02', Type: 'Create', PointIndex: 4, Longitude: 121.00, Latitude: 31.30 },
  ],
  totalRows: 8,
};

// (3) 单元-任务生命周期关系流 (MissionUnitRelationChanged)
const CORRIDOR_UNIT_RELATION_DATASET: BlueprintTableDataset = {
  id: 'dataset_mission_unit_relation',
  schema: [
    { name: 'Time', displayName: '时标', type: 'string' },
    { name: 'UnitID', displayName: '作战单元标识', type: 'string' },
    { name: 'MissionID', displayName: '任务编号', type: 'string' },
    { name: 'Type', displayName: '生命周期动作 (Type)', type: 'string' },
    { name: 'StationWindowSec', displayName: '在勤设计时宽 (s)', type: 'number' },
  ],
  rows: [
    { Time: '00:06:00', UnitID: 'GJ11_01', MissionID: 'MSN_CAP_01', Type: 'Assign', StationWindowSec: 1800 },
    { Time: '00:06:00', UnitID: 'GJ11_02', MissionID: 'MSN_CAP_01', Type: 'Assign', StationWindowSec: 1800 },
    { Time: '00:08:00', UnitID: 'J20_LEAD', MissionID: 'MSN_CAP_01', Type: 'Assign', StationWindowSec: 1800 },
    { Time: '00:11:00', UnitID: 'J20_WING', MissionID: 'MSN_STRIKE_02', Type: 'Assign', StationWindowSec: 1200 },
    { Time: '00:28:00', UnitID: 'GJ11_02', MissionID: 'MSN_CAP_01', Type: 'Unassign', StationWindowSec: 1800 },
  ],
  totalRows: 5,
};

// (4) 作战单元航迹时序点流 (UnitPositions)
const CORRIDOR_POSITIONS_DATASET: BlueprintTableDataset = {
  id: 'dataset_unit_positions_corridor',
  schema: [
    { name: 'Time', displayName: '采样时标', type: 'string' },
    { name: 'UnitID', displayName: '战机标识', type: 'string' },
    { name: 'UnitName', displayName: '战机名称', type: 'string' },
    { name: 'UnitSide', displayName: '所属阵营', type: 'string' },
    { name: 'UnitLongitude', displayName: '航迹经度 (°E)', type: 'number' },
    { name: 'UnitLatitude', displayName: '航迹纬度 (°N)', type: 'number' },
    { name: 'UnitAltitude_m', displayName: '飞行高度 (m)', type: 'number' },
  ],
  rows: [
    { Time: '00:10:00', UnitID: 'GJ11_01', UnitName: '攻击-11长机', UnitSide: '红方', UnitLongitude: 121.40, UnitLatitude: 31.20, UnitAltitude_m: 8200 },
    { Time: '00:15:00', UnitID: 'GJ11_01', UnitName: '攻击-11长机', UnitSide: '红方', UnitLongitude: 121.80, UnitLatitude: 31.35, UnitAltitude_m: 8200 },
    { Time: '00:20:00', UnitID: 'GJ11_01', UnitName: '攻击-11长机', UnitSide: '红方', UnitLongitude: 122.10, UnitLatitude: 31.45, UnitAltitude_m: 8150 },
    { Time: '00:25:00', UnitID: 'GJ11_01', UnitName: '攻击-11长机', UnitSide: '红方', UnitLongitude: 121.70, UnitLatitude: 31.30, UnitAltitude_m: 8100 },
    { Time: '00:10:00', UnitID: 'GJ11_02', UnitName: '攻击-11僚机', UnitSide: '红方', UnitLongitude: 121.35, UnitLatitude: 31.18, UnitAltitude_m: 8300 },
    { Time: '00:15:00', UnitID: 'GJ11_02', UnitName: '攻击-11僚机', UnitSide: '红方', UnitLongitude: 121.75, UnitLatitude: 31.32, UnitAltitude_m: 8300 },
    { Time: '00:20:00', UnitID: 'GJ11_02', UnitName: '攻击-11僚机', UnitSide: '红方', UnitLongitude: 122.40, UnitLatitude: 31.55, UnitAltitude_m: 8250 },
    { Time: '00:25:00', UnitID: 'GJ11_02', UnitName: '攻击-11僚机', UnitSide: '红方', UnitLongitude: 122.65, UnitLatitude: 31.75, UnitAltitude_m: 8200 },
    { Time: '00:12:00', UnitID: 'J20_LEAD', UnitName: '歼-20指挥机', UnitSide: '红方', UnitLongitude: 121.50, UnitLatitude: 31.25, UnitAltitude_m: 9500 },
    { Time: '00:18:00', UnitID: 'J20_LEAD', UnitName: '歼-20指挥机', UnitSide: '红方', UnitLongitude: 122.00, UnitLatitude: 31.40, UnitAltitude_m: 9500 },
    { Time: '00:15:00', UnitID: 'J20_WING', UnitName: '歼-20伴随僚机', UnitSide: '红方', UnitLongitude: 121.10, UnitLatitude: 31.00, UnitAltitude_m: 7800 },
    { Time: '00:22:00', UnitID: 'J20_WING', UnitName: '歼-20伴随僚机', UnitSide: '红方', UnitLongitude: 121.45, UnitLatitude: 31.20, UnitAltitude_m: 7700 },
  ],
  totalRows: 12,
};

// (5) 空间几何判定纯净输出 (9 列标准业务输出，杜绝上游底表列污染)
const CORRIDOR_SPATIAL_SOLVER_SCHEMA = [
  { name: 'MissionID', displayName: '任务编号', type: 'string' as const },
  { name: 'MissionName', displayName: '任务名称', type: 'string' as const },
  { name: 'UnitID', displayName: '作战单元标识', type: 'string' as const },
  { name: 'UnitName', displayName: '战机名称', type: 'string' as const },
  { name: 'ActiveDuration_s', displayName: '在勤总时长 (s)', type: 'number' as const },
  { name: 'InCorridorDuration_s', displayName: '走廊内停留时长 (s)', type: 'number' as const },
  { name: 'UnitComplianceRate', displayName: '单装空间遵从率 (0-1)', type: 'number' as const },
  { name: 'MinMargin_km', displayName: '最小走廊安全裕度 (km)', type: 'number' as const },
  { name: 'ComplianceStatus', displayName: '空间合规状态判定', type: 'string' as const },
];

const CORRIDOR_SPATIAL_SOLVER_DATASET: BlueprintTableDataset = {
  id: 'dataset_spatial_solver_corridor',
  schema: CORRIDOR_SPATIAL_SOLVER_SCHEMA,
  columns: CORRIDOR_SPATIAL_SOLVER_SCHEMA,
  rows: [
    { MissionID: 'MSN_CAP_01', MissionName: '东海防空战巡走廊-A', UnitID: 'GJ11_01', UnitName: '攻击-11长机', ActiveDuration_s: 1200, InCorridorDuration_s: 1200, UnitComplianceRate: 1.000, MinMargin_km: 18.5, ComplianceStatus: '合规' },
    { MissionID: 'MSN_CAP_01', MissionName: '东海防空战巡走廊-A', UnitID: 'GJ11_02', UnitName: '攻击-11僚机', ActiveDuration_s: 1200, InCorridorDuration_s: 1020, UnitComplianceRate: 0.850, MinMargin_km: -2.3, ComplianceStatus: '越界告警' },
    { MissionID: 'MSN_CAP_01', MissionName: '东海防空战巡走廊-A', UnitID: 'J20_LEAD', UnitName: '歼-20指挥机', ActiveDuration_s: 1080, InCorridorDuration_s: 1080, UnitComplianceRate: 1.000, MinMargin_km: 24.2, ComplianceStatus: '合规' },
    { MissionID: 'MSN_STRIKE_02', MissionName: '低空穿透突防通道-B', UnitID: 'J20_WING', UnitName: '歼-20伴随僚机', ActiveDuration_s: 900, InCorridorDuration_s: 855, UnitComplianceRate: 0.950, MinMargin_km: 12.8, ComplianceStatus: '边沿预警' },
  ],
  totalRows: 4,
};

// (6) 任务级分组聚合输出
const CORRIDOR_MISSION_AGG_SCHEMA = [
  { name: 'MissionID', displayName: '任务编号', type: 'string' as const },
  { name: 'MissionName', displayName: '任务名称', type: 'string' as const },
  { name: 'MissionComplianceRate', displayName: '任务走廊平均遵从率', type: 'number' as const },
  { name: 'AssignedUnitsCount', displayName: '执行战机总数 (架)', type: 'number' as const },
  { name: 'MissionMinMargin_km', displayName: '任务空域最小裕度 (km)', type: 'number' as const },
  { name: 'TotalInCorridorSec', displayName: '总走廊在勤时间 (s)', type: 'number' as const },
];

const CORRIDOR_MISSION_AGG_DATASET: BlueprintTableDataset = {
  id: 'dataset_mission_agg_corridor',
  schema: CORRIDOR_MISSION_AGG_SCHEMA,
  columns: CORRIDOR_MISSION_AGG_SCHEMA,
  rows: [
    { MissionID: 'MSN_CAP_01', MissionName: '东海防空战巡走廊-A', MissionComplianceRate: 0.950, AssignedUnitsCount: 3, MissionMinMargin_km: -2.3, TotalInCorridorSec: 3300 },
    { MissionID: 'MSN_STRIKE_02', MissionName: '低空穿透突防通道-B', MissionComplianceRate: 0.950, AssignedUnitsCount: 1, MissionMinMargin_km: 12.8, TotalInCorridorSec: 855 },
  ],
  totalRows: 2,
};

// (7) 全局指标结果输出 (对齐 V4 roe.corridor_spatial_compliance)
const CORRIDOR_OUTPUT_SCHEMA = [
  { name: '分方', displayName: '所属阵营', type: 'string' as const },
  { name: '任务ID', displayName: '任务编号', type: 'string' as const },
  { name: '任务名', displayName: '任务名称', type: 'string' as const },
  { name: '遵从率', displayName: '任务走廊空间遵从率', type: 'number' as const },
  { name: '最小安全裕度_km', displayName: '最小安全裕度 (km)', type: 'number' as const },
  { name: '合规状态', displayName: '合规状态判定', type: 'string' as const },
];

const CORRIDOR_OUTPUT_DATASET: BlueprintTableDataset = {
  id: 'dataset_res_corridor',
  schema: CORRIDOR_OUTPUT_SCHEMA,
  columns: CORRIDOR_OUTPUT_SCHEMA,
  rows: [
    {
      分方: '红方',
      任务ID: 'MSN_CAP_01',
      任务名: '东海防空战巡走廊-A',
      遵从率: 0.950,
      最小安全裕度_km: 18.5,
      合规状态: '合规',
    },
  ],
  totalRows: 1,
};

// ═══════════════════════════════════════════════════════════════
// 2. 算子流水线蓝图全集（V4 领域隔离蓝图 + 持久化流水线 + 自动派生）
// ═══════════════════════════════════════════════════════════════

const CORRIDOR_SPATIAL_BLUEPRINT: OperatorPipelineBlueprint = {
  operatorId: 'roe.corridor_spatial_compliance',
  name: '任务航路走廊空间遵从率',
  category: 'compliance',
  primaryAlgorithm: 'spatial',
  algorithmLabel: '空间几何判定与任务级聚合 (Turf.js + GroupBy)',
  algorithmSummary:
    '接入 4 张规范事件表：多参考点构建走廊多边形，对齐单元在勤生命周期时间窗，计算有效窗口内空间遵从率与安全裕度，并按任务/分方聚合输出',
  defaultDataset: CORRIDOR_OUTPUT_DATASET,
  nodes: [
    {
      id: 'node_input_mission',
      type: 'data_input',
      title: '表输入：MissionChanged 任务定义与状态流',
      description: '抽取任务编号、任务名称、所属阵营 (Side) 与任务生命周期时标（阵营中立，不做源头硬过滤）',
      x: 60,
      y: 40,
      config: {
        sourceType: 'csv',
        csvTable: 'MissionChanged.csv',
        selectedColumns: ['MissionName', 'MissionID', 'Side', 'Category', 'StartTime', 'EndTime'],
      },
      runtime: {
        status: 'success',
        rowCount: 2,
        columnCount: 6,
        latencyMs: 1.1,
        outputDataset: CORRIDOR_MISSION_CHANGED_DATASET,
      },
    },
    {
      id: 'node_input_refpoints',
      type: 'data_input',
      title: '表输入：MissionRefPointRelationChanged 走廊参考点流',
      description: '抽取任务关联的多个参考点经纬度 (Longitude/Latitude)，用于动态构建空域多边形',
      x: 60,
      y: 220,
      config: {
        sourceType: 'csv',
        csvTable: 'MissionRefPointRelationChanged.csv',
        selectedColumns: ['Time', 'MissionID', 'Type', 'PointIndex', 'Longitude', 'Latitude'],
      },
      runtime: {
        status: 'success',
        rowCount: 8,
        columnCount: 6,
        latencyMs: 1.3,
        outputDataset: CORRIDOR_REFPOINTS_DATASET,
      },
    },
    {
      id: 'node_input_unit_relation',
      type: 'data_input',
      title: '表输入：MissionUnitRelationChanged 单元任务关系流',
      description: '抽取战机单元加入任务 (Assign)、脱离 (Unassign) 时标，对齐在勤时间窗口',
      x: 60,
      y: 400,
      config: {
        sourceType: 'csv',
        csvTable: 'MissionUnitRelationChanged.csv',
        selectedColumns: ['Time', 'UnitID', 'MissionID', 'Type', 'StationWindowSec'],
      },
      runtime: {
        status: 'success',
        rowCount: 5,
        columnCount: 5,
        latencyMs: 1.0,
        outputDataset: CORRIDOR_UNIT_RELATION_DATASET,
      },
    },
    {
      id: 'node_input_positions',
      type: 'data_input',
      title: '表输入：UnitPositions 作战单元航迹时序点流',
      description: '无偏抽取全阵营参战战机时序经度、纬度、高度与阵营标记',
      x: 60,
      y: 580,
      config: {
        sourceType: 'csv',
        csvTable: 'UnitPositions.csv',
        selectedColumns: ['Time', 'UnitID', 'UnitName', 'UnitSide', 'UnitType', 'UnitLongitude', 'UnitLatitude', 'UnitAltitude_m'],
      },
      runtime: {
        status: 'success',
        rowCount: 12,
        columnCount: 7,
        latencyMs: 1.5,
        outputDataset: CORRIDOR_POSITIONS_DATASET,
      },
    },
    {
      id: 'node_spatial_corridor',
      type: 'spatial',
      title: '空间几何：任务走廊空间安全裕度判定',
      description: '基于任务多边形走廊，按 Assign/Unassign 对齐在勤时间窗口，计算空间遵从率与安全裕度',
      x: 480,
      y: 310,
      config: {
        spatialRule: 'corridor_check',
        geomSourceMode: 'dynamic_table',
        geomTable: 'MissionRefPointRelationChanged.csv',
        geomLonField: 'Longitude',
        geomLatField: 'Latitude',
        geomGroupField: 'MissionID',
        geomOrderField: 'PointIndex',
        minSafeMarginKm: 15.0,
        missionIdField: 'MissionID',
        unitIdField: 'UnitID',
        lonField: 'UnitLongitude',
        latField: 'UnitLatitude',
        altField: 'UnitAltitude_m',
        stationAlignmentMode: 'lifecycle_slice',
        outputContainmentCol: 'in_corridor',
        outputMarginCol: 'min_margin_km',
        corridorBounds: [
          [121.20, 31.10],
          [122.20, 31.10],
          [122.50, 31.60],
          [121.30, 31.60],
        ],
      },
      runtime: {
        status: 'success',
        rowCount: 4,
        columnCount: 9,
        latencyMs: 4.2,
        outputDataset: CORRIDOR_SPATIAL_SOLVER_DATASET,
        diffCols: ['UnitComplianceRate', 'MinMargin_km', 'ComplianceStatus'],
      },
    },
    {
      id: 'node_agg_mission',
      type: 'group_agg',
      title: '数据汇总：按任务分组聚合遵从率',
      description: '对多机在勤战效进行任务级聚拢，求取任务平均遵从率、任务执行机数与空域最小安全裕度',
      x: 880,
      y: 310,
      config: {
        groupKeys: ['MissionID', 'MissionName'],
        aggregations: [
          { outputField: 'MissionComplianceRate', sourceField: 'UnitComplianceRate', method: 'AVERAGE' },
          { outputField: 'AssignedUnitsCount', sourceField: 'UnitID', method: 'COUNT_ALL' },
          { outputField: 'MissionMinMargin_km', sourceField: 'MinMargin_km', method: 'MIN' },
          { outputField: 'TotalInCorridorSec', sourceField: 'InCorridorDuration_s', method: 'SUM' },
        ],
      },
      runtime: {
        status: 'success',
        rowCount: 2,
        columnCount: 6,
        latencyMs: 1.8,
        outputDataset: CORRIDOR_MISSION_AGG_DATASET,
        diffCols: ['MissionComplianceRate', 'AssignedUnitsCount', 'MissionMinMargin_km', 'TotalInCorridorSec'],
      },
    },
    {
      id: 'node_output_corridor',
      type: 'result_output',
      title: '结果输出：任务航路走廊空间遵从率',
      description: '输出任务航路走廊空间遵从率指标，挂载至 V4 指标图与专项评估体系',
      x: 1280,
      y: 310,
      config: {
        targetField: '遵从率',
        indicatorId: 'roe.corridor_spatial_compliance',
        indicatorName: '任务航路走廊空间遵从率',
        indicatorUnit: 'ratio',
        optimalDirection: 'larger_is_better',
        thresholdLow: 0.85,
        thresholdHigh: 0.95,
        targetSystemId: 'sys_v4_corridor_compliance',
      },
      runtime: {
        status: 'success',
        rowCount: 1,
        columnCount: 6,
        latencyMs: 0.4,
        outputDataset: CORRIDOR_OUTPUT_DATASET,
        diffCols: ['遵从率', '最小安全裕度_km', '合规状态'],
      },
    },
  ],
  edges: [
    { id: 'edge_mission_to_spatial', sourceNodeId: 'node_input_mission', targetNodeId: 'node_spatial_corridor', label: '任务与阵营数据流' },
    { id: 'edge_refpoints_to_spatial', sourceNodeId: 'node_input_refpoints', targetNodeId: 'node_spatial_corridor', label: '多参考点动态几何序列' },
    { id: 'edge_unit_rel_to_spatial', sourceNodeId: 'node_input_unit_relation', targetNodeId: 'node_spatial_corridor', label: '单元任务生命周期对齐' },
    { id: 'edge_positions_to_spatial', sourceNodeId: 'node_input_positions', targetNodeId: 'node_spatial_corridor', label: '高精度航迹时序点流' },
    { id: 'edge_spatial_to_agg', sourceNodeId: 'node_spatial_corridor', targetNodeId: 'node_agg_mission', label: '单元级在勤空间遵从明细' },
    { id: 'edge_agg_to_output', sourceNodeId: 'node_agg_mission', targetNodeId: 'node_output_corridor', label: '任务级聚合流' },
  ],
};

export const OPERATOR_PIPELINE_BLUEPRINTS: Record<string, OperatorPipelineBlueprint> = {
  'roe.corridor_spatial_compliance': CORRIDOR_SPATIAL_BLUEPRINT,
};

/**
 * 根据算子元数据获取其对应的专属流水线蓝图，若尚未配置则生成正交的标准回退蓝图
 */
export function getOperatorPipelineBlueprint(
  operatorId: string,
  opName?: string,
): OperatorPipelineBlueprint | null {
  if (operatorId === 'roe.corridor_spatial_compliance') {
    const bp = OPERATOR_PIPELINE_BLUEPRINTS['roe.corridor_spatial_compliance'] ?? CORRIDOR_SPATIAL_BLUEPRINT;
    return {
      ...bp,
      operatorId,
      name: opName || bp.name || '任务航路走廊空间遵从率',
    };
  }
  if (OPERATOR_PIPELINE_BLUEPRINTS[operatorId]) {
    return OPERATOR_PIPELINE_BLUEPRINTS[operatorId];
  }
  const v4Spec = ALL_V4_OPERATOR_SCRIPTS.find((s) => s.id === operatorId);
  if (v4Spec) {
    const primaryTable = v4Spec.requiredTables[0] ?? 'UnitPositions';
    const inputCols =
      v4Spec.tableColumns?.[primaryTable] && v4Spec.tableColumns[primaryTable].length > 0
        ? v4Spec.tableColumns[primaryTable]
        : ['Time', 'UnitID'];
    const keyOutCol = v4Spec.outputColumns[v4Spec.outputColumns.length - 1] ?? v4Spec.outputColumns[0] ?? 'value';
    const safeId = operatorId.replace(/[^a-zA-Z0-9]/g, '_');
    return {
      operatorId,
      name: opName || v4Spec.name,
      category: v4Spec.category,
      primaryAlgorithm: (v4Spec.engineKind as PipelineNodeType) || 'python_script',
      algorithmLabel: `${v4Spec.militaryLevel} · V4 Ch.${v4Spec.chapter} 标准算法`,
      algorithmSummary: v4Spec.description,
      nodes: [
        {
          id: `node_in_${safeId}`,
          type: 'data_input',
          title: `数据源表：${primaryTable}.csv`,
          x: 60,
          y: 120,
          config: {
            sourceType: 'csv',
            csvTable: `${primaryTable}.csv`,
            selectedColumns: inputCols.slice(0, 10),
          },
          runtime: { status: 'idle' },
        },
        {
          id: `node_calc_${safeId}`,
          type: v4Spec.engineKind === 'spatial' ? 'spatial' : 'python_script',
          title: `核心计算：${v4Spec.name}`,
          x: 420,
          y: 120,
          config: {
            militaryLevel: v4Spec.militaryLevel,
            domainTag: v4Spec.domainTag,
            outputColumns: v4Spec.outputColumns,
            pythonScriptCode: v4Spec.pythonCode,
          },
          runtime: { status: 'idle' },
        },
        {
          id: `node_out_${safeId}`,
          type: 'result_output',
          title: `指标输出：${opName || v4Spec.name}`,
          x: 780,
          y: 120,
          config: {
            targetField: keyOutCol,
            indicatorName: opName || v4Spec.name,
            evalRole: v4Spec.militaryLevel,
          },
          runtime: { status: 'idle' },
        },
      ],
      edges: [
        { id: `edge_1_2_${safeId}`, sourceNodeId: `node_in_${safeId}`, targetNodeId: `node_calc_${safeId}` },
        { id: `edge_2_3_${safeId}`, sourceNodeId: `node_calc_${safeId}`, targetNodeId: `node_out_${safeId}` },
      ],
    };
  }

  // 通用正交回退：为自定义算子自动生成清晰的 4 节点标准流水线（严格采用规范表名 WeaponFired.csv）
  const safeId = operatorId.replace(/[^a-zA-Z0-9]/g, '_');
  return {
    operatorId,
    name: opName || operatorId,
    category: 'effectiveness',
    primaryAlgorithm: 'inline_calc',
    algorithmLabel: '通用公式衍生与指标计算流水线',
    algorithmSummary: '标准输入、行内计算、聚合归约与指标挂载流水线',
    nodes: [
      {
        id: `node_in_${safeId}`,
        type: 'data_input',
        title: `数据源表：${operatorId} 输入流`,
        x: 60,
        y: 120,
        config: {
          sourceType: 'csv',
          csvTable: 'WeaponFired.csv',
          selectedColumns: [
            'Time',
            'WeaponID',
            'FiringUnitID',
            'FiringUnitSide',
            'TargetContactRangeHoriz_nm',
          ],
        },
        runtime: { status: 'idle' },
      },
      {
        id: `node_calc_${safeId}`,
        type: 'inline_calc',
        title: '公式计算：业务特征衍生',
        x: 420,
        y: 120,
        config: {
          derivedColumns: [
            { name: 'score_flag', dataType: 'number', expression: 'IF(TargetContactRangeHoriz_nm > 0; 1; 0)' },
          ],
        },
        runtime: { status: 'idle' },
      },
      {
        id: `node_agg_${safeId}`,
        type: 'group_agg',
        title: '数据汇总：指标聚合统计',
        x: 780,
        y: 120,
        config: {
          groupKeys: ['FiringUnitSide'],
          aggregations: [
            { method: 'AVERAGE', sourceField: 'score_flag', outputField: 'metric_value' },
          ],
        },
        runtime: { status: 'idle' },
      },
      {
        id: `node_out_${safeId}`,
        type: 'result_output',
        title: `指标输出：${opName || operatorId}`,
        x: 1140,
        y: 120,
        config: {
          targetField: 'metric_value',
          indicatorName: opName || operatorId,
        },
        runtime: { status: 'idle' },
      },
    ],
    edges: [
      {
        id: `edge_1_2_${safeId}`,
        sourceNodeId: `node_in_${safeId}`,
        targetNodeId: `node_calc_${safeId}`,
      },
      {
        id: `edge_2_3_${safeId}`,
        sourceNodeId: `node_calc_${safeId}`,
        targetNodeId: `node_agg_${safeId}`,
      },
      {
        id: `edge_3_4_${safeId}`,
        sourceNodeId: `node_agg_${safeId}`,
        targetNodeId: `node_out_${safeId}`,
      },
    ],
  };
}

// 优先加载持久化 operator-pipelines.json 真实业务流水线（保留走廊空间隔离蓝图）
try {
  for (const [k, v] of Object.entries((persistentPipelines || {}) as Record<string, any>)) {
    const p = v as any;
    if (p && Array.isArray(p.nodes) && p.nodes.length > 0) {
      if (k === 'roe.corridor_spatial_compliance') {
        OPERATOR_PIPELINE_BLUEPRINTS[k] = {
          ...CORRIDOR_SPATIAL_BLUEPRINT,
          name: p.pipelineTitle || CORRIDOR_SPATIAL_BLUEPRINT.name,
          algorithmLabel: p.pipelineTitle || CORRIDOR_SPATIAL_BLUEPRINT.algorithmLabel,
          nodes: p.nodes,
          edges: p.edges || CORRIDOR_SPATIAL_BLUEPRINT.edges,
          defaultDataset: p.dataset || CORRIDOR_SPATIAL_BLUEPRINT.defaultDataset,
        };
      } else {
        OPERATOR_PIPELINE_BLUEPRINTS[k] = {
          operatorId: k,
          name: p.pipelineTitle || k,
          category: 'effectiveness',
          primaryAlgorithm: p.nodes[1]?.type || 'python_script',
          algorithmLabel: p.pipelineTitle || k,
          algorithmSummary: '',
          nodes: p.nodes,
          edges: p.edges || [],
          defaultDataset: p.dataset,
        };
      }
    }
  }
} catch {}

// 自动填充 Operators v4 算子蓝图，确保 OPERATOR_PIPELINE_BLUEPRINTS 索引完备
for (const spec of ALL_V4_OPERATOR_SCRIPTS) {
  if (!OPERATOR_PIPELINE_BLUEPRINTS[spec.id]) {
    const bp = getOperatorPipelineBlueprint(spec.id);
    if (bp) OPERATOR_PIPELINE_BLUEPRINTS[spec.id] = bp;
  }
}
