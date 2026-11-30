/**
 * V5 TacticalFeedbackPayload 确定性构建器。
 *
 * 现有 reports/feedback-generator.ts 依赖 SystemEvaluationOutput（含 rootTree），
 * 运行时 V4 输出是 EvaluationDagOutput（nodeResults 树）；这里做等价映射，
 * 不生成任何 LLM 文本、不补默认分。
 */

import type {
  EvaluationDagOutput,
  EvaluationSystemDag,
  SituationModel,
  TacticalFeedbackPayload,
} from '../core/types.ts';
import { buildDirectivesForAtom } from '../reports/feedback-generator.ts';

export interface BuildTacticalFeedbackInput {
  evaluation: EvaluationDagOutput;
  dag: EvaluationSystemDag;
  situation: SituationModel;
  runId: string;
  focusSide?: string;
}

function gradeFor(score: number | null): TacticalFeedbackPayload['tacticalGrade'] {
  if (score === null || !Number.isFinite(score)) return 'INCOMPLETE';
  if (score >= 85) return 'A';
  if (score >= 75) return 'B+';
  if (score >= 60) return 'B';
  if (score >= 45) return 'C';
  return 'D';
}

function dimensionLabelFor(
  dag: EvaluationSystemDag,
  nodeId: string,
  fallback: string,
): string {
  const parentIds = dag.edges
    .filter((e) => e.targetNodeId === nodeId)
    .map((e) => e.sourceNodeId);
  for (const parentId of parentIds) {
    const parent = dag.nodes.find((n) => n.id === parentId);
    if (parent && !String(parent.kind).includes('metric')) return parent.label;
  }
  return fallback;
}

export function buildTacticalFeedback(
  input: BuildTacticalFeedbackInput,
): TacticalFeedbackPayload {
  const { evaluation, dag, situation } = input;
  const weakNodes = Object.values(evaluation.nodeResults)
    .filter((n) => n.role !== 'metric_proxy' && n.score !== null && n.score < 80)
    .sort((a, b) => (a.score ?? 100) - (b.score ?? 100))
    .slice(0, 5);

  const mergedPatches: Record<string, unknown> = {};
  const weaknessDiagnostics = weakNodes.map((node, idx) => {
    const dagNode = dag.nodes.find((n) => n.id === node.nodeId);
    const atomRef =
      dagNode?.refId ||
      (typeof dagNode?.params?.metricId === 'string' ? dagNode.params.metricId : '') ||
      node.nodeId;
    const directives = buildDirectivesForAtom(atomRef);
    Object.assign(mergedPatches, directives.patches);
    return {
      code: `WEAK_${String(idx + 1).padStart(2, '0')}_${atomRef.replace(/[^A-Za-z0-9_]/g, '_').toUpperCase()}`,
      dimension: dimensionLabelFor(dag, node.nodeId, node.label || '综合'),
      metricAtom: atomRef,
      observedValue: typeof node.rawValue === 'number' ? node.rawValue : null,
      benchmarkValue: 80,
      score: node.score,
      diagnosis: `${node.label || atomRef} 实测得分 ${
        node.score?.toFixed(1) ?? 'N/A'
      }，低于基准 80 分，为该维度主要薄弱指标。`,
      evidenceRefs: (node.evidenceRefs ?? []).slice(0, 4),
      suggestedDirectives: directives.directives,
    };
  });

  return {
    $schema: 'https://f1-ai.schema/tactical-feedback/v1.json',
    runId: input.runId,
    evaluatedSide: input.focusSide ?? situation.sides[0] ?? '红方',
    overallScore: evaluation.overallScore,
    tacticalGrade: gradeFor(evaluation.overallScore),
    weaknessDiagnostics,
    recommendedDoctrinePatches: mergedPatches,
  };
}
