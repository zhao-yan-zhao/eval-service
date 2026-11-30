/**
 * V5 EvalSummaryV2 确定性构建器（零 LLM 参与）
 *
 * 输入是运行时真实的 EvaluationDagOutput（nodeResults 树）+ EvaluationSystemDag，
 * 输出与 core/types.ts 的 EvalSummaryV2 完全对齐；缺数时显式降级，不伪造默认分。
 */

import type {
  EvalSummaryV2,
  EvaluationDagOutput,
  EvaluationSystemDag,
  EvidenceRef,
  EvaluatedEffectNode,
} from '../core/types.ts';

export interface BuildEvalSummaryInput {
  /** 运行时 EvaluationDagRunOutput 或持久化后的 EvaluationDagOutput 均可 */
  evaluation: EvaluationDagOutput;
  dag: EvaluationSystemDag;
  focusSide?: string;
  /** 上一轮同维度得分，按 dimensions 顺序对齐；用于 benchmarkSource='previous_round' */
  previousDimensionScores?: number[];
  /** 覆盖 compareNote 的额外说明（如体检警告） */
  coverageNote?: string;
}

function formatValue(value: number | boolean | null | undefined): string {
  if (value === null || value === undefined) return 'N/A';
  if (typeof value === 'boolean') return value ? '是' : '否';
  if (!Number.isFinite(value)) return 'N/A';
  const fixed = value.toFixed(2);
  return fixed.replace(/\.00$/, '').replace(/(\.\d)0$/, '$1');
}

function gradeFor(score: number | null): 'A' | 'B+' | 'B' | 'C' | 'D' | 'INCOMPLETE' {
  if (score === null || !Number.isFinite(score)) return 'INCOMPLETE';
  if (score >= 85) return 'A';
  if (score >= 75) return 'B+';
  if (score >= 60) return 'B';
  if (score >= 45) return 'C';
  return 'D';
}

function unique<T>(items: T[]): T[] {
  return Array.from(new Set(items));
}

/**
 * 终端节点的直接前驱 effect 节点 = 体系一级维度。
 * 若体系没有显式边（单节点），退化为所有有分数的 effect 节点。
 */
function resolveDimensionNodeIds(
  evaluation: EvaluationDagOutput,
  dag: EvaluationSystemDag,
): string[] {
  const terminal = dag.terminalEffectNodeId;
  const direct = dag.edges
    .filter((e) => e.targetNodeId === terminal)
    .map((e) => e.sourceNodeId);
  const usable = unique(direct).filter((id) => {
    const node = evaluation.nodeResults[id];
    return node && node.role !== 'metric_proxy' && node.score !== null;
  });
  if (usable.length > 0) return usable.slice(0, 6);
  const fallback = Object.values(evaluation.nodeResults)
    .filter((n) => n.role !== 'metric_proxy' && n.score !== null && n.nodeId !== terminal)
    .sort((a, b) => (a.depth ?? 0) - (b.depth ?? 0));
  return fallback.slice(0, 6).map((n) => n.nodeId);
}

/** 终端节点反向可达的 metric_proxy 节点（用于 KPI）。 */
function resolveKpiNodeIds(
  evaluation: EvaluationDagOutput,
  dag: EvaluationSystemDag,
): string[] {
  const incoming = new Map<string, string[]>();
  for (const edge of dag.edges) {
    const arr = incoming.get(edge.targetNodeId) ?? [];
    arr.push(edge.sourceNodeId);
    incoming.set(edge.targetNodeId, arr);
  }
  const seen = new Set<string>();
  const queue = [dag.terminalEffectNodeId];
  const proxies: string[] = [];
  while (queue.length) {
    const id = queue.shift()!;
    if (seen.has(id)) continue;
    seen.add(id);
    const node = evaluation.nodeResults[id];
    if (node?.role === 'metric_proxy') {
      proxies.push(id);
      continue;
    }
    for (const parent of incoming.get(id) ?? []) queue.push(parent);
  }
  return proxies.slice(0, 6);
}

function evidenceFrom(
  evaluation: EvaluationDagOutput,
  dimIds: string[],
): EvidenceRef[] {
  const refs: EvidenceRef[] = [];
  for (const dimId of dimIds) {
    const node = evaluation.nodeResults[dimId];
    if (node?.evidenceRefs) refs.push(...node.evidenceRefs);
  }
  for (const node of Object.values(evaluation.nodeResults)) {
    if (refs.length >= 12) break;
    if (node.evidenceRefs?.length) refs.push(...node.evidenceRefs);
  }
  const out: EvidenceRef[] = [];
  const seen = new Set<string>();
  for (const ref of refs) {
    const key = `${ref.source}:${ref.ref}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(ref);
    if (out.length >= 12) break;
  }
  return out;
}

export function buildEvalSummaryV2(input: BuildEvalSummaryInput): EvalSummaryV2 {
  const { evaluation, dag } = input;
  const dimIds = resolveDimensionNodeIds(evaluation, dag);
  const dimNodes: EvaluatedEffectNode[] = dimIds
    .map((id) => evaluation.nodeResults[id])
    .filter((n): n is EvaluatedEffectNode => Boolean(n));
  const dimLabels = dimNodes.map((n) => n.label || n.nodeId);
  const dimScores = dimNodes.map((n) => (n.score === null ? 0 : n.score));

  const kpiIds = resolveKpiNodeIds(evaluation, dag);
  const kpis = kpiIds.map((nodeId) => {
    const node = evaluation.nodeResults[nodeId]!;
    const dagNode = dag.nodes.find((n) => n.id === nodeId);
    const atomRef =
      dagNode?.refId ||
      (typeof dagNode?.params?.metricId === 'string' ? dagNode.params.metricId : '') ||
      nodeId;
    return {
      label: node.label || atomRef,
      value: formatValue(node.rawValue ?? null),
      status: node.status,
      atomRef,
    };
  });

  const benchmark: number[] = [];
  let benchmarkSource: 'system_baseline' | 'previous_round' | 'none' = 'none';
  const baseline = dag.baselineScores;
  if (baseline && dimIds.every((id) => Number.isFinite(baseline[id]))) {
    for (const id of dimIds) benchmark.push(Number(baseline[id]));
    benchmarkSource = 'system_baseline';
  } else if (
    input.previousDimensionScores &&
    input.previousDimensionScores.length === dimScores.length
  ) {
    benchmark.push(...input.previousDimensionScores.map((n) => (Number.isFinite(n) ? n : 0)));
    benchmarkSource = 'previous_round';
  }

  const grade = gradeFor(evaluation.overallScore);
  const gate = evaluation.gateVerdict ?? 'PASS';
  const weakDims = dimNodes
    .filter((n) => n.score !== null && n.score < 75)
    .sort((a, b) => (a.score ?? 100) - (b.score ?? 100))
    .slice(0, 3);
  const conclusion =
    weakDims.length === 0
      ? '各一级维度均达到 75 分基准；建议结合证据链复核边界样本后再固化战术方案。'
      : `主要弱项集中在 ${weakDims
          .map((n) => `${n.label}（${n.score?.toFixed(1)} 分）`)
          .join('、')}；建议优先针对上述维度调整任务规划与交战规则参数。`;
  const missingDims = dimNodes.filter((n) => n.status === 'unavailable').length;
  const confidence =
    evaluation.availableWeightRatio >= 0.8
      ? 'high'
      : evaluation.availableWeightRatio >= 0.5
        ? 'medium'
        : 'low';
  const judgement = `门控裁决 ${gate}；数据置信度 ${confidence}；有效权重覆盖 ${(
    evaluation.availableWeightRatio * 100
  ).toFixed(1)}%${missingDims ? `；${missingDims} 个维度缺数` : ''}。`;

  const evidence = evidenceFrom(evaluation, dimIds).map((ref) => ({
    scenarioClock: ref.scenarioClock,
    event: ref.description,
    ref: String(ref.ref),
    desc: `${ref.source} 证据`,
  }));

  const coverageNote =
    input.coverageNote ??
    `${dag.name || dag.systemId} v${dag.version || '1.0.0'} · ${input.focusSide ?? '全阵营'}`;

  return {
    kpis,
    compareNote: coverageNote,
    bars: dimLabels.map((label, i) => ({
      label,
      value: dimScores[i] ?? 0,
      unit: '分',
    })),
    radar: {
      dimensions: dimLabels,
      scores: dimScores,
      benchmark,
      benchmarkSource,
    },
    conclusionTitle: `${grade === 'INCOMPLETE' ? '不完整' : `${grade} 级`} · ${gate}`,
    conclusion,
    judgement,
    evidenceTimeline: evidence,
  };
}
