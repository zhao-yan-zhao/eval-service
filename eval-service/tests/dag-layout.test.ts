import test from 'node:test';
import assert from 'node:assert/strict';
import type { DagCanvasEdge, DagCanvasNode } from '../src/ui/components/dag-canvas/types.ts';
import {
  DEFAULT_DAG_NODE_HEIGHT,
  computeIncomingWeightSummary,
  computeLineageNodeIds,
  computeVisibleDagSubgraph,
  normalizeIncomingEdgeWeights,
} from '../src/ui/components/dag-canvas/types.ts';
import {
  DAG_GAP_Y,
  autoLayoutDagNodes,
  ensureNonOverlappingDagLayout,
  hasOverlappingDagNodes,
} from '../src/ui/components/dag-canvas/dag-layout.ts';

function makeDagNode(id: string, x: number, y: number): DagCanvasNode {
  return {
    id,
    kind: 'metric',
    label: id,
    position: { x, y },
    status: 'idle',
  };
}

test('dag-layout: detects overlapping nodes and auto-layouts without overlaps', () => {
  const nodes: DagCanvasNode[] = [
    makeDagNode('m1', 60, 60),
    makeDagNode('m2', 60, 120),
    makeDagNode('m3', 60, 180),
    makeDagNode('agg1', 420, 120),
  ];
  const edges: DagCanvasEdge[] = [
    { id: 'e1', sourceNodeId: 'm1', targetNodeId: 'agg1' },
    { id: 'e2', sourceNodeId: 'm2', targetNodeId: 'agg1' },
    { id: 'e3', sourceNodeId: 'm3', targetNodeId: 'agg1' },
  ];

  assert.equal(hasOverlappingDagNodes(nodes), true);
  const layouted = autoLayoutDagNodes(nodes, edges);
  assert.equal(hasOverlappingDagNodes(layouted), false);

  const minStepY = DEFAULT_DAG_NODE_HEIGHT + DAG_GAP_Y;
  assert.ok(layouted[1].position.y - layouted[0].position.y >= minStepY);
  assert.ok(layouted[2].position.y - layouted[1].position.y >= minStepY);
  assert.ok(layouted[3].position.x > layouted[0].position.x);
  assert.equal(layouted[3].position.y, layouted[1].position.y);
});

test('dag-layout: ensureNonOverlappingDagLayout preserves non-overlapping custom positions', () => {
  const nodes: DagCanvasNode[] = [
    makeDagNode('a', 100, 100),
    makeDagNode('b', 500, 160),
  ];
  const edges: DagCanvasEdge[] = [
    { id: 'e1', sourceNodeId: 'a', targetNodeId: 'b' },
  ];

  assert.equal(hasOverlappingDagNodes(nodes), false);
  assert.equal(ensureNonOverlappingDagLayout(nodes, edges), nodes);
});

test('dag-layout: handles cycles and dangling edges safely without overlaps', () => {
  const nodes: DagCanvasNode[] = [
    makeDagNode('a', 60, 60),
    makeDagNode('b', 60, 60),
    makeDagNode('c', 60, 60),
  ];
  const edges: DagCanvasEdge[] = [
    { id: 'e1', sourceNodeId: 'a', targetNodeId: 'b' },
    { id: 'e2', sourceNodeId: 'b', targetNodeId: 'a' },
    { id: 'e3', sourceNodeId: 'missing', targetNodeId: 'c' },
  ];

  const layouted = autoLayoutDagNodes(nodes, edges);
  assert.equal(layouted.length, 3);
  assert.equal(hasOverlappingDagNodes(layouted), false);
});

test('dag-layout: sys_v4_metrics_guide_full aligns 1:1 input proxy edges horizontally without vertical skew', async () => {
  const { defaultSystemDagStore } = await import('../src/systems/system-dag-store.ts');
  const sys = defaultSystemDagStore.get('sys_v4_metrics_guide_full');
  assert.ok(sys);

  const canvasNodes: DagCanvasNode[] = sys.nodes.map((n) => ({
    id: n.id,
    kind: n.kind as DagCanvasNode['kind'],
    label: n.label,
    position: n.position,
    width: 260,
    height: 100,
    status: 'idle',
  }));

  const canvasEdges: DagCanvasEdge[] = sys.edges.map((e) => ({
    id: e.id,
    sourceNodeId: e.sourceNodeId,
    targetNodeId: e.targetNodeId,
    weight: e.weight,
  }));

  const layouted = autoLayoutDagNodes(canvasNodes, canvasEdges);
  assert.equal(hasOverlappingDagNodes(layouted), false);

  const nodeMap = new Map(layouted.map((n) => [n.id, n]));

  // 1:1 绑定的输入代理节点与对应效果节点在垂直 Y 轴上严格水平对齐（diffY === 0）
  const expectedParallelPairs = [
    ['px_strike', 'ef_strike'],
    ['px_patrol', 'ef_patrol'],
    ['px_support', 'ef_support'],
    ['px_detection', 'ef_detection'],
    ['px_killchain', 'ef_killchain'],
    ['px_weapon', 'ef_weapon'],
    ['px_cost_exchange', 'ef_cost_exchange'],
    ['px_cost_survival', 'ef_cost_survival'],
    ['px_cost_attrition', 'gt_attrition_hard'],
    ['px_recon', 'ef_recon'],
    ['px_c2', 'ef_c2'],
    ['px_ew', 'ef_ew'],
    ['px_ad', 'ef_ad'],
  ];

  for (const [srcId, tgtId] of expectedParallelPairs) {
    const srcNode = nodeMap.get(srcId);
    const tgtNode = nodeMap.get(tgtId);
    assert.ok(srcNode, `Missing ${srcId}`);
    assert.ok(tgtNode, `Missing ${tgtId}`);
    assert.equal(
      srcNode.position.y,
      tgtNode.position.y,
      `Expected ${srcId} (y=${srcNode.position.y}) and ${tgtId} (y=${tgtNode.position.y}) to be horizontally aligned`,
    );
  }
});

test('dag-canvas: computeLineageNodeIds collects full upstream and downstream chain while excluding unrelated branches', () => {
  const edges: DagCanvasEdge[] = [
    { id: 'e1', sourceNodeId: 'src_a', targetNodeId: 'mid_a' },
    { id: 'e2', sourceNodeId: 'mid_a', targetNodeId: 'out_a' },
    { id: 'e3', sourceNodeId: 'src_b', targetNodeId: 'out_b' },
  ];

  const lineage = computeLineageNodeIds('mid_a', edges);
  assert.deepEqual(Array.from(lineage).sort(), ['mid_a', 'out_a', 'src_a']);
  assert.equal(lineage.has('src_b'), false);
  assert.equal(lineage.has('out_b'), false);
});

test('dag-canvas: normalizeIncomingEdgeWeights balances proportional and all-zero incoming edges to 1.0', () => {
  const proportionalEdges: DagCanvasEdge[] = [
    { id: 'e1', sourceNodeId: 'a', targetNodeId: 'root', weight: 2 },
    { id: 'e2', sourceNodeId: 'b', targetNodeId: 'root', weight: 3 },
    { id: 'e3', sourceNodeId: 'x', targetNodeId: 'other', weight: 0.4 },
  ];
  const balanced1 = normalizeIncomingEdgeWeights('root', proportionalEdges);
  const sum1 = computeIncomingWeightSummary('root', balanced1);
  assert.equal(sum1.isBalanced, true);
  assert.equal(balanced1.find((e) => e.id === 'e1')?.weight, 0.4);
  assert.equal(balanced1.find((e) => e.id === 'e2')?.weight, 0.6);
  assert.equal(balanced1.find((e) => e.id === 'e3')?.weight, 0.4);

  const zeroEdges: DagCanvasEdge[] = [
    { id: 'z1', sourceNodeId: 'a', targetNodeId: 'root', weight: 0 },
    { id: 'z2', sourceNodeId: 'b', targetNodeId: 'root', weight: 0 },
    { id: 'z3', sourceNodeId: 'c', targetNodeId: 'root', weight: 0 },
  ];
  const balanced2 = normalizeIncomingEdgeWeights('root', zeroEdges);
  const sum2 = computeIncomingWeightSummary('root', balanced2);
  assert.equal(sum2.isBalanced, true);
  assert.ok(Math.abs(sum2.sum - 1.0) <= 1e-4);
});

test('dag-canvas: computeVisibleDagSubgraph collapses exclusive upstream subgraph while preserving downstream and shared branches', () => {
  const nodes: DagCanvasNode[] = [
    makeDagNode('px_patrol', 60, 60),
    makeDagNode('px_shared', 60, 200),
    makeDagNode('ef_sub', 320, 60),
    { ...makeDagNode('ef_patrol', 580, 60), collapsed: true },
    makeDagNode('ef_other', 580, 200),
    makeDagNode('ef_terminal', 840, 120),
  ];
  const edges: DagCanvasEdge[] = [
    { id: 'e1', sourceNodeId: 'px_patrol', targetNodeId: 'ef_sub' },
    { id: 'e2', sourceNodeId: 'px_shared', targetNodeId: 'ef_sub' },
    { id: 'e3', sourceNodeId: 'ef_sub', targetNodeId: 'ef_patrol' },
    { id: 'e4', sourceNodeId: 'px_shared', targetNodeId: 'ef_other' },
    { id: 'e5', sourceNodeId: 'ef_patrol', targetNodeId: 'ef_terminal' },
    { id: 'e6', sourceNodeId: 'ef_other', targetNodeId: 'ef_terminal' },
  ];

  const res = computeVisibleDagSubgraph(nodes, edges);

  // 独占上游 px_patrol 与 ef_sub 被折叠进 ef_patrol；跨分支共享节点 px_shared 与下游 ef_terminal 保持可见
  assert.equal(res.hiddenNodeIds.has('px_patrol'), true);
  assert.equal(res.hiddenNodeIds.has('ef_sub'), true);
  assert.equal(res.hiddenNodeIds.has('px_shared'), false);
  assert.equal(res.hiddenNodeIds.has('ef_patrol'), false);
  assert.equal(res.hiddenNodeIds.has('ef_terminal'), false);
  assert.equal(res.collapsedCountByNodeId.get('ef_patrol'), 2);
  assert.equal(res.collapsedAnchorByHiddenId.get('px_patrol'), 'ef_patrol');
  assert.equal(res.collapsedAnchorByHiddenId.get('ef_sub'), 'ef_patrol');

  // 跨分支可见节点 px_shared -> 被折叠子图内部 ef_sub 应生成虚拟桥接边 px_shared -> ef_patrol
  const bridge = res.visibleEdges.find((e) => e.isVirtualCollapsed);
  assert.ok(bridge);
  assert.equal(bridge.sourceNodeId, 'px_shared');
  assert.equal(bridge.targetNodeId, 'ef_patrol');
  // ef_patrol 自身的下游输出边 ef_patrol -> ef_terminal 保持完整可见
  assert.ok(
    res.visibleEdges.some((e) => !e.isVirtualCollapsed && e.sourceNodeId === 'ef_patrol' && e.targetNodeId === 'ef_terminal'),
  );
});

test('dag-canvas: computeVisibleDagSubgraph processes nested collapses in reverse topological order', () => {
  const nodes: DagCanvasNode[] = [
    makeDagNode('n1', 60, 60),
    { ...makeDagNode('n2', 320, 60), collapsed: true },
    { ...makeDagNode('n3', 580, 60), collapsed: true },
  ];
  const edges: DagCanvasEdge[] = [
    { id: 'e1', sourceNodeId: 'n1', targetNodeId: 'n2' },
    { id: 'e2', sourceNodeId: 'n2', targetNodeId: 'n3' },
  ];

  const res = computeVisibleDagSubgraph(nodes, edges);
  assert.deepEqual(Array.from(res.hiddenNodeIds).sort(), ['n1', 'n2']);
  assert.equal(res.collapsedCountByNodeId.get('n3'), 2);
  assert.deepEqual(res.visibleNodes.map((n) => n.id), ['n3']);
});
