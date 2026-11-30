import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  GitFork,
  LayoutGrid,
  Map as MapIcon,
  Maximize2,
  PanelLeftClose,
  PanelLeftOpen,
  PanelRightClose,
  PanelRightOpen,
  Redo2,
  Scale,
  ShieldAlert,
  Trash2,
  Undo2,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import type { DagGraphKind } from '../../../core/types.ts';
import { DagEdgeLayer } from './DagEdgeLayer.tsx';
import { DagMinimap } from './DagMinimap.tsx';
import { DagNodeItem } from './DagNodeItem.tsx';
import { DagOutlineSidebar } from './DagOutlineSidebar.tsx';
import { autoLayoutDagNodes, hasOverlappingDagNodes } from './dag-layout.ts';
import {
  canConnectNodes,
  computeDagTopologicalInfo,
  computeIncomingWeightSummary,
  computeLineageNodeIds,
  computeVisibleDagSubgraph,
  DAG_GRAPH_ISOLATION_META,
  DEFAULT_DAG_NODE_HEIGHT,
  DEFAULT_DAG_NODE_WIDTH,
  normalizeIncomingEdgeWeights,
  type ConnectValidationResult,
  type DagCanvasEdge,
  type DagCanvasNode,
  type DagViewportState,
  type QuickSpawnOption,
} from './types.ts';

const MIN_ZOOM = 0.25;
const MAX_ZOOM = 2.5;
const GRID_SNAP_PX = 16;
const MAX_HISTORY = 30;

interface HistorySnapshot {
  nodes: DagCanvasNode[];
  edges: DagCanvasEdge[];
}

export interface DagCanvasBoardProps {
  graphKind: DagGraphKind;
  title?: string;
  nodes: DagCanvasNode[];
  edges: DagCanvasEdge[];
  selectedNodeId?: string | null;
  selectedEdgeId?: string | null;
  showOutline?: boolean;
  outlineSide?: 'left' | 'right';
  readOnly?: boolean;
  autoFitOnMount?: boolean;
  reservedRightWidth?: number;
  emptyStateText?: string;
  toolbarExtra?: React.ReactNode;
  className?: string;
  dropMimeType?: string;
  quickSpawnOptions?: QuickSpawnOption[];
  onDropPayload?: (
    payload: string,
    pos: { x: number; y: number },
    dataTransfer: DataTransfer,
  ) => void;
  onQuickSpawn?: (sourceNodeId: string, targetType: string) => void;
  onSelectNode?: (nodeId: string | null) => void;
  onSelectEdge?: (edgeId: string | null) => void;
  onNodesChange?: (nodes: DagCanvasNode[]) => void;
  onEdgesChange?: (edges: DagCanvasEdge[]) => void;
  onConnect?: (sourceNodeId: string, targetNodeId: string, newEdge: DagCanvasEdge) => void;
  onDeleteNode?: (nodeId: string) => void;
  onDeleteEdge?: (edgeId: string) => void;
  onUpdateEdgeWeight?: (edgeId: string, weight: number) => void;
  onNormalizeIncomingWeights?: (targetNodeId: string) => void;
  onToggleCollapse?: (nodeId: string, collapsed: boolean) => void;
  onDrillDown?: (nodeId: string) => void;
  canConnectValidator?: (
    source: DagCanvasNode,
    target: DagCanvasNode,
    graphKind: DagGraphKind,
    edges: DagCanvasEdge[],
  ) => ConnectValidationResult;
}

export function DagCanvasBoard({
  graphKind,
  title,
  nodes: nodesProp,
  edges: edgesProp,
  selectedNodeId: controlledSelectedNodeId,
  selectedEdgeId: controlledSelectedEdgeId,
  showOutline = false,
  outlineSide = 'left',
  readOnly = false,
  autoFitOnMount = true,
  reservedRightWidth = 0,
  emptyStateText = '当前画布暂无节点',
  toolbarExtra,
  className = '',
  dropMimeType,
  quickSpawnOptions,
  onDropPayload,
  onQuickSpawn,
  onSelectNode,
  onSelectEdge,
  onNodesChange,
  onEdgesChange,
  onConnect,
  onDeleteNode,
  onDeleteEdge,
  onUpdateEdgeWeight,
  onNormalizeIncomingWeights,
  onToggleCollapse,
  onDrillDown,
  canConnectValidator,
}: DagCanvasBoardProps) {
  const isoMeta = DAG_GRAPH_ISOLATION_META[graphKind];

  // 受控 / 非受控双模式兼容
  const [internalNodes, setInternalNodes] = useState<DagCanvasNode[]>(nodesProp);
  const [internalEdges, setInternalEdges] = useState<DagCanvasEdge[]>(edgesProp);
  const [internalSelectedNodeId, setInternalSelectedNodeId] = useState<string | null>(null);
  const [internalSelectedEdgeId, setInternalSelectedEdgeId] = useState<string | null>(null);

  useEffect(() => {
    setInternalNodes(nodesProp);
  }, [nodesProp]);

  useEffect(() => {
    setInternalEdges(edgesProp);
  }, [edgesProp]);

  const nodes = onNodesChange ? nodesProp : internalNodes;
  const edges = onEdgesChange ? edgesProp : internalEdges;
  const selectedNodeId =
    controlledSelectedNodeId !== undefined ? controlledSelectedNodeId : internalSelectedNodeId;
  const selectedEdgeId =
    controlledSelectedEdgeId !== undefined ? controlledSelectedEdgeId : internalSelectedEdgeId;

  const commitNodes = useCallback(
    (next: DagCanvasNode[]) => {
      if (onNodesChange) {
        onNodesChange(next);
      } else {
        setInternalNodes(next);
      }
    },
    [onNodesChange],
  );

  const commitEdges = useCallback(
    (next: DagCanvasEdge[]) => {
      if (onEdgesChange) {
        onEdgesChange(next);
      } else {
        setInternalEdges(next);
      }
    },
    [onEdgesChange],
  );

  const commitSelectNode = useCallback(
    (nodeId: string | null) => {
      if (controlledSelectedNodeId === undefined) {
        setInternalSelectedNodeId(nodeId);
      }
      onSelectNode?.(nodeId);
    },
    [controlledSelectedNodeId, onSelectNode],
  );

  const commitSelectEdge = useCallback(
    (edgeId: string | null) => {
      if (controlledSelectedEdgeId === undefined) {
        setInternalSelectedEdgeId(edgeId);
      }
      onSelectEdge?.(edgeId);
    },
    [controlledSelectedEdgeId, onSelectEdge],
  );

  const [outlineOpen, setOutlineOpen] = useState<boolean>(showOutline);
  const [minimapOpen, setMinimapOpen] = useState<boolean>(nodesProp.length >= 6);
  const [lineageFocusEnabled, setLineageFocusEnabled] = useState<boolean>(false);
  const [viewport, setViewport] = useState<DagViewportState>({ panX: 48, panY: 56, zoom: 1.0 });
  const [canvasSize, setCanvasSize] = useState<{ width: number; height: number }>({
    width: 960,
    height: 560,
  });
  const [highlightedNodeId, setHighlightedNodeId] = useState<string | null>(null);
  const [toast, setToast] = useState<{ kind: 'info' | 'warn'; text: string } | null>(null);
  const [isDragOverCanvas, setIsDragOverCanvas] = useState<boolean>(false);
  const [spacePressed, setSpacePressed] = useState<boolean>(false);

  // 多选与框选状态
  const [multiSelectedIds, setMultiSelectedIds] = useState<Set<string>>(new Set());
  const [marqueeBox, setMarqueeBox] = useState<{
    startX: number;
    startY: number;
    curX: number;
    curY: number;
  } | null>(null);

  // 撤销 / 重做历史栈
  const historyPastRef = useRef<HistorySnapshot[]>([]);
  const historyFutureRef = useRef<HistorySnapshot[]>([]);
  const [historyMeta, setHistoryMeta] = useState<{ canUndo: boolean; canRedo: boolean }>({
    canUndo: false,
    canRedo: false,
  });

  // 连线拖拽状态
  const [connectingFromNodeId, setConnectingFromNodeId] = useState<string | null>(null);
  const [connectingMousePos, setConnectingMousePos] = useState<{ x: number; y: number } | null>(
    null,
  );
  const [hoverTargetNodeId, setHoverTargetNodeId] = useState<string | null>(null);

  const canvasRef = useRef<HTMLDivElement | null>(null);
  const nodesRef = useRef<DagCanvasNode[]>(nodes);
  const edgesRef = useRef<DagCanvasEdge[]>(edges);
  const viewportRef = useRef<DagViewportState>(viewport);
  const multiSelectedRef = useRef<Set<string>>(multiSelectedIds);
  const spacePressedRef = useRef<boolean>(spacePressed);
  const toastTimerRef = useRef<number | null>(null);
  const highlightTimerRef = useRef<number | null>(null);
  const hasAutoFittedRef = useRef<boolean>(false);

  nodesRef.current = nodes;
  edgesRef.current = edges;
  viewportRef.current = viewport;
  multiSelectedRef.current = multiSelectedIds;
  spacePressedRef.current = spacePressed;

  const syncHistoryMeta = useCallback(() => {
    setHistoryMeta({
      canUndo: historyPastRef.current.length > 0,
      canRedo: historyFutureRef.current.length > 0,
    });
  }, []);

  const pushHistorySnapshot = useCallback(
    (snapNodes?: DagCanvasNode[], snapEdges?: DagCanvasEdge[]) => {
      if (readOnly) return;
      const snapshot: HistorySnapshot = {
        nodes: (snapNodes ?? nodesRef.current).map((n) => ({
          ...n,
          position: { ...n.position },
        })),
        edges: (snapEdges ?? edgesRef.current).map((e) => ({ ...e })),
      };
      historyPastRef.current = [...historyPastRef.current.slice(-(MAX_HISTORY - 1)), snapshot];
      historyFutureRef.current = [];
      syncHistoryMeta();
    },
    [readOnly, syncHistoryMeta],
  );

  const showToast = useCallback((kind: 'info' | 'warn', text: string, durationMs = 2600) => {
    setToast({ kind, text });
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = window.setTimeout(() => {
      setToast(null);
      toastTimerRef.current = null;
    }, durationMs);
  }, []);

  const handleUndo = useCallback(() => {
    if (readOnly || historyPastRef.current.length === 0) return;
    const prev = historyPastRef.current[historyPastRef.current.length - 1];
    historyPastRef.current = historyPastRef.current.slice(0, -1);
    historyFutureRef.current = [
      ...historyFutureRef.current,
      {
        nodes: nodesRef.current.map((n) => ({ ...n, position: { ...n.position } })),
        edges: edgesRef.current.map((e) => ({ ...e })),
      },
    ];
    commitNodes(prev.nodes);
    commitEdges(prev.edges);
    syncHistoryMeta();
    showToast('info', '已撤销上一步画布操作', 1600);
  }, [readOnly, commitNodes, commitEdges, syncHistoryMeta, showToast]);

  const handleRedo = useCallback(() => {
    if (readOnly || historyFutureRef.current.length === 0) return;
    const next = historyFutureRef.current[historyFutureRef.current.length - 1];
    historyFutureRef.current = historyFutureRef.current.slice(0, -1);
    historyPastRef.current = [
      ...historyPastRef.current,
      {
        nodes: nodesRef.current.map((n) => ({ ...n, position: { ...n.position } })),
        edges: edgesRef.current.map((e) => ({ ...e })),
      },
    ];
    commitNodes(next.nodes);
    commitEdges(next.edges);
    syncHistoryMeta();
    showToast('info', '已重做画布操作', 1600);
  }, [readOnly, commitNodes, commitEdges, syncHistoryMeta, showToast]);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current);
      if (highlightTimerRef.current !== null) window.clearTimeout(highlightTimerRef.current);
    };
  }, []);

  // 追踪画布容器尺寸（供小地图与 FitView 精确计算）
  useEffect(() => {
    const el = canvasRef.current;
    if (!el) return;
    const updateSize = () => {
      const rect = el.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        setCanvasSize({ width: rect.width, height: rect.height });
      }
    };
    updateSize();
    if (typeof ResizeObserver !== 'undefined') {
      const ro = new ResizeObserver(updateSize);
      ro.observe(el);
      return () => ro.disconnect();
    }
    window.addEventListener('resize', updateSize);
    return () => window.removeEventListener('resize', updateSize);
  }, []);

  // 计算拓扑深度与子图折叠过滤
  const { depthMap } = useMemo(() => computeDagTopologicalInfo(nodes, edges), [nodes, edges]);

  const enrichedNodes = useMemo(
    () =>
      nodes.map((n) => ({
        ...n,
        depth: typeof n.depth === 'number' ? n.depth : (depthMap.get(n.id) ?? 0),
      })),
    [nodes, depthMap],
  );

  const {
    visibleNodes,
    visibleEdges,
    hiddenNodeIds,
    collapsedCountByNodeId,
    collapsedAnchorByHiddenId,
  } = useMemo(() => computeVisibleDagSubgraph(enrichedNodes, edges), [enrichedNodes, edges]);

  // 血缘链路聚焦高亮节点集合
  const lineageHighlightSet = useMemo(() => {
    if (!lineageFocusEnabled || !selectedNodeId) return null;
    return computeLineageNodeIds(selectedNodeId, visibleEdges);
  }, [lineageFocusEnabled, selectedNodeId, visibleEdges]);

  // 计算可折叠判断集合 & 权重和检验汇总
  const { collapsibleNodeIds, weightSummaryMap, imbalancedTargetIds } = useMemo(() => {
    const outTargetsBySource = new Map<string, Set<string>>();
    const inSourcesByTarget = new Map<string, string[]>();
    const groupCounts = new Map<string, number>();
    const parentGroupSet = new Set<string>();

    for (const n of nodes) {
      if (n.groupId) {
        groupCounts.set(n.groupId, (groupCounts.get(n.groupId) ?? 0) + 1);
      }
      if (n.parentGroupNodeId) {
        parentGroupSet.add(n.parentGroupNodeId);
      }
    }
    for (const e of edges) {
      if (e.isVirtualCollapsed) continue;
      if (!outTargetsBySource.has(e.sourceNodeId)) {
        outTargetsBySource.set(e.sourceNodeId, new Set());
      }
      outTargetsBySource.get(e.sourceNodeId)!.add(e.targetNodeId);
      if (!inSourcesByTarget.has(e.targetNodeId)) {
        inSourcesByTarget.set(e.targetNodeId, []);
      }
      inSourcesByTarget.get(e.targetNodeId)!.push(e.sourceNodeId);
    }

    const collapsible = new Set<string>();
    const wMap = new Map<string, ReturnType<typeof computeIncomingWeightSummary>>();
    const nodeMap = new Map(nodes.map((node) => [node.id, node]));
    const imbalancedIds: string[] = [];

    for (const n of nodes) {
      const hasExclusiveUpstream = (inSourcesByTarget.get(n.id) ?? []).some(
        (srcId) => (outTargetsBySource.get(srcId)?.size ?? 0) <= 1,
      );
      if (
        hasExclusiveUpstream ||
        parentGroupSet.has(n.id) ||
        (n.groupId && (groupCounts.get(n.groupId) ?? 0) > 1) ||
        n.collapsed
      ) {
        collapsible.add(n.id);
      }
      if (graphKind === 'system') {
        const isProxyNode =
          n.kind === 'metric_proxy' ||
          n.kind === 'metric' ||
          n.summary?.role === 'metric_proxy';
        if (isProxyNode) continue;

        const incoming = edges.filter(
          (e) => !e.isVirtualCollapsed && e.targetNodeId === n.id,
        );
        const singleSrc =
          incoming.length === 1 ? nodeMap.get(incoming[0].sourceNodeId) : undefined;
        const isPureProxyBinding =
          incoming.length === 1 &&
          incoming[0].weight === undefined &&
          singleSrc &&
          (singleSrc.kind === 'metric_proxy' ||
            singleSrc.kind === 'metric' ||
            singleSrc.summary?.role === 'metric_proxy');
        if (isPureProxyBinding) continue;

        const ws = computeIncomingWeightSummary(n.id, edges);
        wMap.set(n.id, ws);
        if (ws.incomingCount > 0 && !ws.isBalanced) {
          imbalancedIds.push(n.id);
        }
      }
    }

    return {
      collapsibleNodeIds: collapsible,
      weightSummaryMap: wMap,
      imbalancedTargetIds: imbalancedIds,
    };
  }, [nodes, edges, graphKind]);

  // 强隔离 + 防自环 + BFS 环路检测守卫
  const canConnect = useCallback(
    (source: DagCanvasNode, target: DagCanvasNode, kind: DagGraphKind): ConnectValidationResult => {
      if (canConnectValidator) {
        return canConnectValidator(source, target, kind, edgesRef.current);
      }
      return canConnectNodes(source, target, kind, edgesRef.current);
    },
    [canConnectValidator],
  );

  const connectingPreviewValid = useMemo(() => {
    if (!connectingFromNodeId || !hoverTargetNodeId) return null;
    const src = nodes.find((n) => n.id === connectingFromNodeId);
    const tgt = nodes.find((n) => n.id === hoverTargetNodeId);
    if (!src || !tgt) return null;
    return canConnect(src, tgt, graphKind).allowed;
  }, [connectingFromNodeId, hoverTargetNodeId, nodes, canConnect, graphKind]);

  // 自适应全貌居中（支持自动避让右侧属性抽屉 reservedRightWidth）
  const handleFitView = useCallback(() => {
    if (!canvasRef.current) return;
    const targetNodes = visibleNodes.length > 0 ? visibleNodes : enrichedNodes;
    if (targetNodes.length === 0) return;

    const rect = canvasRef.current.getBoundingClientRect();
    if (rect.width < 100 || rect.height < 100) return;

    const padding = 68;
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;

    for (const n of targetNodes) {
      const w = n.width ?? DEFAULT_DAG_NODE_WIDTH;
      const h = n.height ?? DEFAULT_DAG_NODE_HEIGHT;
      minX = Math.min(minX, n.position.x);
      maxX = Math.max(maxX, n.position.x + w);
      minY = Math.min(minY, n.position.y);
      maxY = Math.max(maxY, n.position.y + h);
    }

    const effectiveWidth =
      reservedRightWidth > 0 && rect.width > reservedRightWidth + 240
        ? Math.max(rect.width - reservedRightWidth, 260)
        : rect.width;
    const effectiveHeight = Math.max(rect.height - 48, 160);

    const fitPad = Math.max(padding, 84);
    const graphWidth = Math.max(maxX - minX + fitPad * 2, 120);
    const graphHeight = Math.max(maxY - minY + fitPad * 2, 120);
    const scaleX = effectiveWidth / graphWidth;
    const scaleY = effectiveHeight / graphHeight;
    const nextZoom = Math.min(Math.max(Math.min(scaleX, scaleY), MIN_ZOOM), 1.2);

    const centerX = (minX + maxX) / 2;
    const centerY = (minY + maxY) / 2;
    const nextPanX = effectiveWidth / 2 - centerX * nextZoom;
    const nextPanY = effectiveHeight / 2 - centerY * nextZoom;

    setViewport({
      panX: Math.round(nextPanX),
      panY: Math.round(nextPanY),
      zoom: Math.round(nextZoom * 100) / 100,
    });
  }, [visibleNodes, enrichedNodes, reservedRightWidth]);

  useEffect(() => {
    if (!autoFitOnMount || hasAutoFittedRef.current || nodes.length === 0) return;
    const rafId = window.requestAnimationFrame(() => {
      if (canvasRef.current && canvasRef.current.getBoundingClientRect().width >= 100) {
        handleFitView();
        hasAutoFittedRef.current = true;
      }
    });
    return () => window.cancelAnimationFrame(rafId);
  }, [autoFitOnMount, nodes.length, handleFitView]);

  // 载入防重叠自动拓扑布局
  const autoLayoutCheckedSignaturesRef = useRef<Set<string>>(new Set());
  const isDraggingNodeRef = useRef(false);

  const visibleNodeSignature = useMemo(
    () => `${graphKind}::${visibleNodes.map((n) => n.id).sort().join('|')}`,
    [graphKind, visibleNodes],
  );

  useEffect(() => {
    if (readOnly || isDraggingNodeRef.current || visibleNodes.length <= 1) return;
    if (autoLayoutCheckedSignaturesRef.current.has(visibleNodeSignature)) return;

    autoLayoutCheckedSignaturesRef.current.add(visibleNodeSignature);
    if (hasOverlappingDagNodes(visibleNodes)) {
      const nextNodes = autoLayoutDagNodes(nodes, edges);
      commitNodes(nextNodes);
      window.requestAnimationFrame(() => handleFitView());
    }
  }, [commitNodes, edges, handleFitView, nodes, readOnly, visibleNodeSignature, visibleNodes]);

  const handleAutoLayout = useCallback(() => {
    if (readOnly || nodes.length === 0) return;
    pushHistorySnapshot();
    const nextNodes = autoLayoutDagNodes(nodes, edges);
    commitNodes(nextNodes);
    showToast('info', '已按拓扑层级自动重排节点', 1800);
    window.requestAnimationFrame(() => handleFitView());
  }, [commitNodes, edges, handleFitView, nodes, pushHistorySnapshot, readOnly, showToast]);

  // 一键归一化单个节点入边权重
  const handleNormalizeTarget = useCallback(
    (targetNodeId: string) => {
      if (readOnly) return;
      pushHistorySnapshot();
      if (onNormalizeIncomingWeights) {
        onNormalizeIncomingWeights(targetNodeId);
      } else {
        const nextEdges = normalizeIncomingEdgeWeights(targetNodeId, edgesRef.current);
        commitEdges(nextEdges);
      }
      showToast('info', '已将该节点入边权重一键归一化为 Σw = 1.00', 2200);
    },
    [readOnly, pushHistorySnapshot, onNormalizeIncomingWeights, commitEdges, showToast],
  );

  // 一键归一化所有失衡节点入边权重
  const handleNormalizeAllImbalanced = useCallback(() => {
    if (readOnly || imbalancedTargetIds.length === 0) return;
    pushHistorySnapshot();
    if (onNormalizeIncomingWeights) {
      for (const tid of imbalancedTargetIds) {
        onNormalizeIncomingWeights(tid);
      }
    } else {
      let nextEdges = edgesRef.current;
      for (const tid of imbalancedTargetIds) {
        nextEdges = normalizeIncomingEdgeWeights(tid, nextEdges);
      }
      commitEdges(nextEdges);
    }
    showToast('info', `已一键归一化 ${imbalancedTargetIds.length} 处失衡节点的入边权重`, 2400);
  }, [
    readOnly,
    imbalancedTargetIds,
    pushHistorySnapshot,
    onNormalizeIncomingWeights,
    commitEdges,
    showToast,
  ]);

  // 居中定位并高亮指定节点（大纲联动）
  const focusAndHighlightNode = useCallback(
    (nodeId: string) => {
      commitSelectNode(nodeId);
      commitSelectEdge(null);
      setMultiSelectedIds(new Set());

      let currentTarget = nodeId;
      const anchorsToExpand = new Set<string>();
      const guard = new Set<string>();
      while (collapsedAnchorByHiddenId.has(currentTarget) && !guard.has(currentTarget)) {
        guard.add(currentTarget);
        const anchorId = collapsedAnchorByHiddenId.get(currentTarget)!;
        anchorsToExpand.add(anchorId);
        currentTarget = anchorId;
      }

      if (anchorsToExpand.size > 0) {
        const nextNodes = nodesRef.current.map((n) =>
          anchorsToExpand.has(n.id) ? { ...n, collapsed: false } : n,
        );
        commitNodes(nextNodes);
        anchorsToExpand.forEach((aid) => onToggleCollapse?.(aid, false));
        showToast('info', '已自动展开折叠子图并定位节点', 2000);
      }

      const targetNode = nodesRef.current.find((n) => n.id === nodeId);
      if (targetNode && canvasRef.current) {
        const rect = canvasRef.current.getBoundingClientRect();
        const effectiveWidth =
          reservedRightWidth > 0 && rect.width > reservedRightWidth + 240
            ? rect.width - reservedRightWidth
            : rect.width;
        const w = targetNode.width ?? DEFAULT_DAG_NODE_WIDTH;
        const h = targetNode.height ?? DEFAULT_DAG_NODE_HEIGHT;
        const curZoom = viewportRef.current.zoom;
        const centerX = targetNode.position.x + w / 2;
        const centerY = targetNode.position.y + h / 2;

        setViewport((prev) => ({
          ...prev,
          panX: Math.round(effectiveWidth / 2 - centerX * curZoom),
          panY: Math.round(rect.height / 2 - centerY * curZoom),
        }));
      }

      setHighlightedNodeId(nodeId);
      if (highlightTimerRef.current !== null) {
        window.clearTimeout(highlightTimerRef.current);
      }
      highlightTimerRef.current = window.setTimeout(() => {
        setHighlightedNodeId((prev) => (prev === nodeId ? null : prev));
        highlightTimerRef.current = null;
      }, 1800);
    },
    [
      commitSelectNode,
      commitSelectEdge,
      collapsedAnchorByHiddenId,
      commitNodes,
      onToggleCollapse,
      reservedRightWidth,
      showToast,
    ],
  );

  // 鼠标滚轮以光标位置为不动锚点平滑缩放 (0.25x ~ 2.5x)
  useEffect(() => {
    const el = canvasRef.current;
    if (!el) return;

    const handleNativeWheel = (e: WheelEvent) => {
      e.preventDefault();
      const rect = el.getBoundingClientRect();
      const mouseX = e.clientX - rect.left;
      const mouseY = e.clientY - rect.top;
      const zoomFactor = e.deltaY > 0 ? 0.92 : 1.08;

      setViewport((prev) => {
        const nextZoom = Math.min(Math.max(prev.zoom * zoomFactor, MIN_ZOOM), MAX_ZOOM);
        const nextPanX = mouseX - (mouseX - prev.panX) * (nextZoom / prev.zoom);
        const nextPanY = mouseY - (mouseY - prev.panY) * (nextZoom / prev.zoom);
        return {
          panX: Math.round(nextPanX),
          panY: Math.round(nextPanY),
          zoom: Math.round(nextZoom * 1000) / 1000,
        };
      });
    };

    el.addEventListener('wheel', handleNativeWheel, { passive: false });
    return () => el.removeEventListener('wheel', handleNativeWheel);
  }, []);

  // 画布平移或 Shift 框选多选
  const startPanDrag = useCallback(
    (startX: number, startY: number, clearOnClick: boolean) => {
      const initPanX = viewportRef.current.panX;
      const initPanY = viewportRef.current.panY;
      let dragged = false;

      const onWindowMove = (moveEv: MouseEvent) => {
        const dx = moveEv.clientX - startX;
        const dy = moveEv.clientY - startY;
        if (!dragged && Math.hypot(dx, dy) > 2) {
          dragged = true;
        }
        if (dragged) {
          setViewport((prev) => ({
            ...prev,
            panX: Math.round(initPanX + dx),
            panY: Math.round(initPanY + dy),
          }));
        }
      };

      const onWindowUp = () => {
        window.removeEventListener('mousemove', onWindowMove);
        window.removeEventListener('mouseup', onWindowUp);
        if (!dragged && clearOnClick) {
          commitSelectNode(null);
          commitSelectEdge(null);
          setMultiSelectedIds(new Set());
        }
      };

      window.addEventListener('mousemove', onWindowMove);
      window.addEventListener('mouseup', onWindowUp);
    },
    [commitSelectNode, commitSelectEdge],
  );

  const handleCanvasMouseDown = (e: React.MouseEvent<HTMLDivElement>) => {
    // 鼠标中键或按住 Space 键，在任意位置拖动画布平移
    if (e.button === 1 || (e.button === 0 && spacePressedRef.current)) {
      e.preventDefault();
      startPanDrag(e.clientX, e.clientY, false);
      return;
    }

    if (e.button !== 0) return;
    const target = e.target as HTMLElement;
    if (target.closest('[data-node-id]')) return;

    // Shift + 拖拽触发框选多选
    if (e.shiftKey && canvasRef.current) {
      e.preventDefault();
      const rect = canvasRef.current.getBoundingClientRect();
      const startX = e.clientX - rect.left;
      const startY = e.clientY - rect.top;
      setMarqueeBox({ startX, startY, curX: startX, curY: startY });

      const onMove = (moveEv: MouseEvent) => {
        const curX = moveEv.clientX - rect.left;
        const curY = moveEv.clientY - rect.top;
        setMarqueeBox({ startX, startY, curX, curY });
      };

      const onUp = (upEv: MouseEvent) => {
        window.removeEventListener('mousemove', onMove);
        window.removeEventListener('mouseup', onUp);
        const endX = upEv.clientX - rect.left;
        const endY = upEv.clientY - rect.top;
        setMarqueeBox(null);

        const vp = viewportRef.current;
        const minWx = (Math.min(startX, endX) - vp.panX) / vp.zoom;
        const maxWx = (Math.max(startX, endX) - vp.panX) / vp.zoom;
        const minWy = (Math.min(startY, endY) - vp.panY) / vp.zoom;
        const maxWy = (Math.max(startY, endY) - vp.panY) / vp.zoom;

        const hits = new Set<string>();
        for (const n of nodesRef.current) {
          const w = n.width ?? DEFAULT_DAG_NODE_WIDTH;
          const h = n.height ?? DEFAULT_DAG_NODE_HEIGHT;
          const overlaps =
            n.position.x + w >= minWx &&
            n.position.x <= maxWx &&
            n.position.y + h >= minWy &&
            n.position.y <= maxWy;
          if (overlaps) hits.add(n.id);
        }
        setMultiSelectedIds(hits);
        if (hits.size === 1) {
          const onlyId = Array.from(hits)[0];
          commitSelectNode(onlyId);
          commitSelectEdge(null);
        } else if (hits.size > 1) {
          commitSelectNode(null);
          commitSelectEdge(null);
        }
      };

      window.addEventListener('mousemove', onMove);
      window.addEventListener('mouseup', onUp);
      return;
    }

    startPanDrag(e.clientX, e.clientY, true);
  };

  // 节点拖拽移动（支持 16px 网格吸附，按 Alt 临时关闭；支持多选节点批量拖动）
  const handleNodeDragStart = useCallback(
    (e: React.MouseEvent, nodeId: string) => {
      if (e.button === 1 || (e.button === 0 && spacePressedRef.current)) {
        e.preventDefault();
        startPanDrag(e.clientX, e.clientY, false);
        return;
      }
      if (e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();

      const target = nodesRef.current.find((n) => n.id === nodeId);
      if (!target) return;

      const isBatchDrag = multiSelectedRef.current.has(nodeId) && multiSelectedRef.current.size > 1;
      const dragIds = isBatchDrag ? new Set(multiSelectedRef.current) : new Set([nodeId]);
      const initPositions = new Map<string, { x: number; y: number }>();
      for (const n of nodesRef.current) {
        if (dragIds.has(n.id)) {
          initPositions.set(n.id, { x: n.position.x, y: n.position.y });
        }
      }

      const startX = e.clientX;
      const startY = e.clientY;
      const preDragNodes = nodesRef.current.map((n) => ({ ...n, position: { ...n.position } }));
      const preDragEdges = edgesRef.current.map((ed) => ({ ...ed }));
      let hasMoved = false;

      const onWindowMove = (moveEv: MouseEvent) => {
        const zoom = viewportRef.current.zoom || 1;
        const dx = (moveEv.clientX - startX) / zoom;
        const dy = (moveEv.clientY - startY) / zoom;
        if (!hasMoved && Math.hypot(moveEv.clientX - startX, moveEv.clientY - startY) > 2) {
          hasMoved = true;
        }
        if (hasMoved) {
          const snap = !moveEv.altKey;
          const nextNodes = nodesRef.current.map((n) => {
            const init = initPositions.get(n.id);
            if (!init) return n;
            const rawX = init.x + dx;
            const rawY = init.y + dy;
            const nextX = snap ? Math.round(rawX / GRID_SNAP_PX) * GRID_SNAP_PX : Math.round(rawX);
            const nextY = snap ? Math.round(rawY / GRID_SNAP_PX) * GRID_SNAP_PX : Math.round(rawY);
            return { ...n, position: { x: nextX, y: nextY } };
          });
          commitNodes(nextNodes);
        }
      };

      const onWindowUp = (upEv: MouseEvent) => {
        isDraggingNodeRef.current = false;
        window.removeEventListener('mousemove', onWindowMove);
        window.removeEventListener('mouseup', onWindowUp);
        if (hasMoved) {
          pushHistorySnapshot(preDragNodes, preDragEdges);
        } else {
          if (upEv.shiftKey) {
            setMultiSelectedIds((prev) => {
              const next = new Set(prev);
              if (selectedNodeId && !next.has(selectedNodeId)) next.add(selectedNodeId);
              if (next.has(nodeId)) next.delete(nodeId);
              else next.add(nodeId);
              return next;
            });
          } else {
            setMultiSelectedIds(new Set());
            commitSelectNode(nodeId);
            commitSelectEdge(null);
          }
        }
      };

      isDraggingNodeRef.current = true;
      window.addEventListener('mousemove', onWindowMove);
      window.addEventListener('mouseup', onWindowUp);
    },
    [
      commitNodes,
      commitSelectNode,
      commitSelectEdge,
      pushHistorySnapshot,
      selectedNodeId,
      startPanDrag,
    ],
  );

  // 端口拖拽发起连线
  const handleStartConnect = useCallback((sourceNodeId: string, e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setConnectingFromNodeId(sourceNodeId);

    if (canvasRef.current) {
      const rect = canvasRef.current.getBoundingClientRect();
      const vp = viewportRef.current;
      setConnectingMousePos({
        x: (e.clientX - rect.left - vp.panX) / vp.zoom,
        y: (e.clientY - rect.top - vp.panY) / vp.zoom,
      });
    }

    const onMove = (moveEv: MouseEvent) => {
      if (!canvasRef.current) return;
      const rect = canvasRef.current.getBoundingClientRect();
      const vp = viewportRef.current;
      setConnectingMousePos({
        x: (moveEv.clientX - rect.left - vp.panX) / vp.zoom,
        y: (moveEv.clientY - rect.top - vp.panY) / vp.zoom,
      });
      const hitNodeEl = (moveEv.target as HTMLElement | null)?.closest('[data-node-id]');
      const hitId = hitNodeEl?.getAttribute('data-node-id') || null;
      setHoverTargetNodeId(hitId && hitId !== sourceNodeId ? hitId : null);
    };

    const onUp = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      window.setTimeout(() => {
        setConnectingFromNodeId(null);
        setConnectingMousePos(null);
        setHoverTargetNodeId(null);
      }, 40);
    };

    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  }, []);

  // 端口松手完成连线（含 canConnect 隔离与环路校验）
  const handleEndConnect = useCallback(
    (targetNodeId: string) => {
      if (!connectingFromNodeId) return;
      const sourceNode = nodesRef.current.find((n) => n.id === connectingFromNodeId);
      const targetNode = nodesRef.current.find((n) => n.id === targetNodeId);

      setConnectingFromNodeId(null);
      setConnectingMousePos(null);
      setHoverTargetNodeId(null);

      if (!sourceNode || !targetNode) return;

      const verdict = canConnect(sourceNode, targetNode, graphKind);
      if (!verdict.allowed) {
        showToast('warn', verdict.reason || '当前节点之间无法建立连线', 3200);
        return;
      }

      pushHistorySnapshot();
      const existingIncomingCount = edgesRef.current.filter(
        (e) => !e.isVirtualCollapsed && e.targetNodeId === targetNode.id,
      ).length;
      const newEdge: DagCanvasEdge = {
        id: `edge_${sourceNode.id}_${targetNode.id}_${Date.now().toString(36)}`,
        sourceNodeId: sourceNode.id,
        targetNodeId: targetNode.id,
        graphKind,
        ...(graphKind === 'system'
          ? { weight: existingIncomingCount === 0 ? 1.0 : 0.0 }
          : {}),
      };

      const nextEdges = [...edgesRef.current, newEdge];
      commitEdges(nextEdges);
      onConnect?.(sourceNode.id, targetNode.id, newEdge);
      showToast('info', `已建立连线：${sourceNode.label} → ${targetNode.label}`, 2000);
    },
    [
      connectingFromNodeId,
      canConnect,
      graphKind,
      pushHistorySnapshot,
      showToast,
      commitEdges,
      onConnect,
    ],
  );

  // 删除节点与连线
  const handleDeleteNode = useCallback(
    (nodeId: string) => {
      if (readOnly) return;
      pushHistorySnapshot();
      if (onDeleteNode) {
        onDeleteNode(nodeId);
      } else {
        commitNodes(nodesRef.current.filter((n) => n.id !== nodeId));
        commitEdges(
          edgesRef.current.filter((e) => e.sourceNodeId !== nodeId && e.targetNodeId !== nodeId),
        );
      }
      if (selectedNodeId === nodeId) {
        commitSelectNode(null);
      }
      setMultiSelectedIds((prev) => {
        if (!prev.has(nodeId)) return prev;
        const next = new Set(prev);
        next.delete(nodeId);
        return next;
      });
    },
    [
      readOnly,
      pushHistorySnapshot,
      onDeleteNode,
      commitNodes,
      commitEdges,
      selectedNodeId,
      commitSelectNode,
    ],
  );

  const handleBatchDeleteSelected = useCallback(() => {
    if (readOnly || multiSelectedRef.current.size === 0) return;
    const ids = Array.from(multiSelectedRef.current);
    pushHistorySnapshot();
    if (onDeleteNode) {
      ids.forEach((id) => onDeleteNode(id));
    } else {
      const idSet = new Set(ids);
      commitNodes(nodesRef.current.filter((n) => !idSet.has(n.id)));
      commitEdges(
        edgesRef.current.filter((e) => !idSet.has(e.sourceNodeId) && !idSet.has(e.targetNodeId)),
      );
    }
    setMultiSelectedIds(new Set());
    commitSelectNode(null);
    showToast('info', `已批量删除 ${ids.length} 个选中节点`, 1800);
  }, [readOnly, pushHistorySnapshot, onDeleteNode, commitNodes, commitEdges, commitSelectNode, showToast]);

  const handleDeleteEdge = useCallback(
    (edgeId: string) => {
      if (readOnly) return;
      pushHistorySnapshot();
      if (onDeleteEdge) {
        onDeleteEdge(edgeId);
      } else {
        commitEdges(edgesRef.current.filter((e) => e.id !== edgeId));
      }
      if (selectedEdgeId === edgeId) {
        commitSelectEdge(null);
      }
    },
    [readOnly, pushHistorySnapshot, onDeleteEdge, commitEdges, selectedEdgeId, commitSelectEdge],
  );

  const handleUpdateEdgeWeight = useCallback(
    (edgeId: string, weight: number) => {
      if (readOnly) return;
      if (onUpdateEdgeWeight) {
        onUpdateEdgeWeight(edgeId, weight);
      } else {
        commitEdges(
          edgesRef.current.map((e) => (e.id === edgeId ? { ...e, weight } : e)),
        );
      }
    },
    [readOnly, onUpdateEdgeWeight, commitEdges],
  );

  const handleToggleCollapse = useCallback(
    (nodeId: string, collapsed: boolean) => {
      if (onToggleCollapse) {
        onToggleCollapse(nodeId, collapsed);
      } else {
        commitNodes(
          nodesRef.current.map((n) => (n.id === nodeId ? { ...n, collapsed } : n)),
        );
      }
    },
    [onToggleCollapse, commitNodes],
  );

  // 键盘快捷键监听（含 composedPath + [data-inspector-drawer] 深度防误删隔离）
  useEffect(() => {
    const isProtectedEl = (el: HTMLElement | null) => {
      if (!el) return false;
      const tag = (el.tagName || '').toLowerCase();
      if (tag === 'input' || tag === 'textarea' || tag === 'select') return true;
      if (el.isContentEditable) return true;
      return Boolean(
        el.closest?.(
          '.cm-editor, .cm-content, .cm-line, .monaco-editor, [contenteditable="true"], [data-inspector-drawer="true"], dialog, [role="dialog"], [role="menu"], [role="listbox"], [role="combobox"], .modal',
        ),
      );
    };

    const isProtectedEvent = (e: KeyboardEvent) => {
      if (isProtectedEl(e.target as HTMLElement | null)) return true;
      if (isProtectedEl(document.activeElement as HTMLElement | null)) return true;
      const path = typeof e.composedPath === 'function' ? e.composedPath() : [];
      return path.some((item) => {
        if (!(item instanceof HTMLElement)) return false;
        if (item.isContentEditable) return true;
        const tag = (item.tagName || '').toLowerCase();
        if (tag === 'input' || tag === 'textarea' || tag === 'select') return true;
        return Boolean(
          item.matches?.(
            '.cm-editor, .cm-content, .monaco-editor, [data-inspector-drawer="true"], dialog, [role="dialog"], .modal',
          ),
        );
      });
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (isProtectedEvent(e)) return;

      if (e.code === 'Space' && !e.repeat) {
        setSpacePressed(true);
        return;
      }

      // Ctrl/Cmd + Z 撤销, Ctrl/Cmd + Shift + Z 或 Ctrl + Y 重做
      if ((e.ctrlKey || e.metaKey) && !readOnly) {
        if (e.key.toLowerCase() === 'z' && !e.shiftKey) {
          e.preventDefault();
          handleUndo();
          return;
        }
        if ((e.key.toLowerCase() === 'z' && e.shiftKey) || e.key.toLowerCase() === 'y') {
          e.preventDefault();
          handleRedo();
          return;
        }
      }

      if ((e.key === 'Delete' || e.key === 'Backspace') && !readOnly) {
        if (multiSelectedRef.current.size > 0) {
          e.preventDefault();
          handleBatchDeleteSelected();
        } else if (selectedNodeId) {
          e.preventDefault();
          handleDeleteNode(selectedNodeId);
        } else if (selectedEdgeId) {
          e.preventDefault();
          handleDeleteEdge(selectedEdgeId);
        }
      } else if (e.key === 'Escape') {
        commitSelectNode(null);
        commitSelectEdge(null);
        setMultiSelectedIds(new Set());
        setConnectingFromNodeId(null);
        setConnectingMousePos(null);
        setHoverTargetNodeId(null);
      }
    };

    const handleKeyUp = (e: KeyboardEvent) => {
      if (e.code === 'Space') {
        setSpacePressed(false);
      }
    };

    const handleBlur = () => setSpacePressed(false);

    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('keyup', handleKeyUp);
    window.addEventListener('blur', handleBlur);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('keyup', handleKeyUp);
      window.removeEventListener('blur', handleBlur);
    };
  }, [
    readOnly,
    selectedNodeId,
    selectedEdgeId,
    handleUndo,
    handleRedo,
    handleBatchDeleteSelected,
    handleDeleteNode,
    handleDeleteEdge,
    commitSelectNode,
    commitSelectEdge,
  ]);

  const zoomStep = (delta: number) => {
    setViewport((prev) => ({
      ...prev,
      zoom: Math.round(Math.min(Math.max(prev.zoom + delta, MIN_ZOOM), MAX_ZOOM) * 100) / 100,
    }));
  };

  const outlinePanel = outlineOpen ? (
    <DagOutlineSidebar
      nodes={enrichedNodes}
      edges={edges}
      graphKind={graphKind}
      selectedNodeId={selectedNodeId}
      hiddenNodeIds={hiddenNodeIds}
      side={outlineSide}
      readOnly={readOnly}
      onSelectNode={focusAndHighlightNode}
      onSelectEdge={(eid) => {
        commitSelectEdge(eid);
        if (eid) commitSelectNode(null);
      }}
      onUpdateEdgeWeight={handleUpdateEdgeWeight}
      onClose={() => setOutlineOpen(false)}
    />
  ) : null;

  return (
    <div
      className={`flex h-full min-h-[520px] w-full flex-col overflow-hidden rounded-xl border border-[#30363d] bg-[#0d1117] text-slate-100 select-none ${className}`}
    >
      {/* 主体区域：无二级顶栏，最大化纵向画布空间 */}
      <div className="relative flex flex-1 overflow-hidden">
        {outlineSide === 'left' && outlinePanel}

        {/* 无限网格交互画布 */}
        <div
          ref={canvasRef}
          onMouseDown={handleCanvasMouseDown}
          onDragOver={(e) => {
            if (!onDropPayload || readOnly) return;
            e.preventDefault();
            e.dataTransfer.dropEffect = 'copy';
            if (!isDragOverCanvas) setIsDragOverCanvas(true);
          }}
          onDragLeave={(e) => {
            if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
            setIsDragOverCanvas(false);
          }}
          onDrop={(e) => {
            setIsDragOverCanvas(false);
            if (!onDropPayload || readOnly || !canvasRef.current) return;
            e.preventDefault();
            const payload = dropMimeType
              ? e.dataTransfer.getData(dropMimeType) || e.dataTransfer.getData('text/plain')
              : e.dataTransfer.getData('text/plain');
            if (!payload) return;
            const rect = canvasRef.current.getBoundingClientRect();
            const vp = viewportRef.current;
            const worldX =
              Math.round(((e.clientX - rect.left - vp.panX) / vp.zoom - DEFAULT_DAG_NODE_WIDTH / 2) / GRID_SNAP_PX) *
              GRID_SNAP_PX;
            const worldY =
              Math.round(((e.clientY - rect.top - vp.panY) / vp.zoom - DEFAULT_DAG_NODE_HEIGHT / 2) / GRID_SNAP_PX) *
              GRID_SNAP_PX;
            pushHistorySnapshot();
            onDropPayload(payload, { x: worldX, y: worldY }, e.dataTransfer);
          }}
          className={`relative flex-1 overflow-hidden bg-[#0d1117] transition-[box-shadow] ${
            spacePressed ? 'cursor-grabbing' : 'cursor-grab active:cursor-grabbing'
          } ${isDragOverCanvas ? 'ring-2 ring-inset ring-cyan-400/60' : ''}`}
          style={{
            backgroundImage: 'radial-gradient(#21262d 1.1px, transparent 1.1px)',
            backgroundSize: `${24 * viewport.zoom}px ${24 * viewport.zoom}px`,
            backgroundPosition: `${viewport.panX}px ${viewport.panY}px`,
          }}
        >
          {/* 左上角按需悬浮操作胶囊（仅在存在权重失衡、多选批量操作或外部扩展时显示） */}
          {((graphKind === 'system' && imbalancedTargetIds.length > 0) ||
            multiSelectedIds.size > 1 ||
            Boolean(toolbarExtra)) && (
            <div
              onMouseDown={(e) => e.stopPropagation()}
              className="pointer-events-auto absolute top-3 left-3 z-30 flex flex-wrap items-center gap-1.5 max-w-[calc(100%-24px)]"
            >
              <div className="flex flex-wrap items-center gap-1.5 rounded-xl border border-[#30363d]/90 bg-[#161b22]/90 px-2.5 py-1.5 shadow-xl backdrop-blur-md">
                {graphKind === 'system' && imbalancedTargetIds.length > 0 && (
                  <button
                    type="button"
                    disabled={readOnly}
                    onClick={handleNormalizeAllImbalanced}
                    title="点击一键将所有失衡节点的入边权重归一化至 Σw = 1.00"
                    className="inline-flex items-center gap-1 rounded-md border border-amber-500/60 bg-amber-500/15 px-2 py-0.5 font-mono text-[10px] font-semibold text-amber-200 transition hover:bg-amber-500/25 cursor-pointer disabled:cursor-default"
                  >
                    <Scale className="h-3 w-3" />
                    <span>{imbalancedTargetIds.length} 处权重未平衡 · 一键归一</span>
                  </button>
                )}

                {multiSelectedIds.size > 1 && (
                  <div className="inline-flex items-center gap-1.5 rounded-md border border-sky-500/50 bg-sky-500/15 px-2 py-0.5 text-[10px] font-semibold text-sky-200">
                    <span>已多选 {multiSelectedIds.size} 节点</span>
                    {!readOnly && (
                      <button
                        type="button"
                        onClick={handleBatchDeleteSelected}
                        title="批量删除选中节点"
                        className="inline-flex items-center gap-0.5 rounded bg-rose-500/20 px-1 py-0.5 text-rose-300 hover:bg-rose-500/40 cursor-pointer"
                      >
                        <Trash2 className="h-2.5 w-2.5" />
                        删除
                      </button>
                    )}
                  </div>
                )}

                {toolbarExtra}
              </div>
            </div>
          )}

          {/* 提示 Toast（含环路拦截、强隔离警告、连线成功、撤销提示） */}
          {toast && (
            <div
              className={`pointer-events-none absolute top-14 left-1/2 -translate-x-1/2 z-40 flex items-center gap-2 rounded-lg border px-3.5 py-2 text-xs font-medium shadow-2xl backdrop-blur-md ${
                toast.kind === 'warn'
                  ? 'border-rose-500/60 bg-rose-950/90 text-rose-200'
                  : 'border-emerald-500/50 bg-emerald-950/90 text-emerald-200'
              }`}
            >
              {toast.kind === 'warn' ? (
                <ShieldAlert className="h-4 w-4 shrink-0 text-rose-400" />
              ) : (
                <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-400" />
              )}
              <span>{toast.text}</span>
            </div>
          )}

          {/* 空状态占位 */}
          {nodes.length === 0 && (
            <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-2 text-slate-500">
              <AlertTriangle className="h-6 w-6 text-slate-600" />
              <span className="text-xs">{emptyStateText}</span>
            </div>
          )}

          {/* Shift 框选矩形 */}
          {marqueeBox && (
            <div
              className="pointer-events-none absolute z-30 rounded border border-sky-400/80 bg-sky-500/15"
              style={{
                left: `${Math.min(marqueeBox.startX, marqueeBox.curX)}px`,
                top: `${Math.min(marqueeBox.startY, marqueeBox.curY)}px`,
                width: `${Math.abs(marqueeBox.curX - marqueeBox.startX)}px`,
                height: `${Math.abs(marqueeBox.curY - marqueeBox.startY)}px`,
              }}
            />
          )}

          {/* 平移缩放变换层 */}
          <div
            style={{
              transform: `translate(${viewport.panX}px, ${viewport.panY}px) scale(${viewport.zoom})`,
              transformOrigin: '0 0',
            }}
            className="pointer-events-none absolute inset-0"
          >
            {/* SVG 贝塞尔连线与权重叠加层 */}
            <DagEdgeLayer
              nodes={visibleNodes}
              edges={visibleEdges}
              graphKind={graphKind}
              selectedEdgeId={selectedEdgeId}
              highlightedNodeIds={lineageHighlightSet}
              readOnly={readOnly}
              onSelectEdge={(eid) => {
                commitSelectEdge(eid);
                if (eid) {
                  commitSelectNode(null);
                  setMultiSelectedIds(new Set());
                }
              }}
              onDeleteEdge={handleDeleteEdge}
              onUpdateEdgeWeight={handleUpdateEdgeWeight}
              connectingFromNodeId={connectingFromNodeId}
              connectingMousePos={connectingMousePos}
              connectingPreviewValid={connectingPreviewValid}
            />

            {/* DOM 节点卡片层 */}
            <div className="pointer-events-auto">
              {visibleNodes.map((node) => {
                const isConnectSource = connectingFromNodeId === node.id;
                let isConnectTargetValid: boolean | null = null;
                if (connectingFromNodeId && !isConnectSource) {
                  const src = nodes.find((n) => n.id === connectingFromNodeId);
                  if (src) {
                    isConnectTargetValid = canConnect(src, node, graphKind).allowed;
                  }
                }

                const hasInputPort =
                  node.meta?.noInputPort !== true &&
                  !(graphKind === 'operator' && node.kind === 'data_input') &&
                  !(
                    graphKind === 'system' &&
                    (node.kind === 'metric_proxy' || node.summary?.role === 'metric_proxy')
                  );
                const hasOutputPort =
                  node.meta?.noOutputPort !== true &&
                  !(graphKind === 'operator' && node.kind === 'result_output');

                const isDimmed =
                  Boolean(lineageHighlightSet) && !lineageHighlightSet!.has(node.id);

                return (
                  <DagNodeItem
                    key={node.id}
                    node={node}
                    graphKind={graphKind}
                    isSelected={selectedNodeId === node.id}
                    isMultiSelected={multiSelectedIds.has(node.id)}
                    isHighlighted={highlightedNodeId === node.id}
                    isDimmed={isDimmed}
                    isConnecting={Boolean(connectingFromNodeId)}
                    isConnectSource={isConnectSource}
                    isConnectTargetValid={isConnectTargetValid}
                    readOnly={readOnly}
                    hasInputPort={hasInputPort}
                    hasOutputPort={hasOutputPort}
                    hasCollapsibleChildren={collapsibleNodeIds.has(node.id)}
                    collapsedDescendantCount={collapsedCountByNodeId.get(node.id) ?? 0}
                    incomingWeightSummary={weightSummaryMap.get(node.id)}
                    quickSpawnOptions={quickSpawnOptions}
                    onSelect={(nid, shiftKey) => {
                      if (shiftKey) {
                        setMultiSelectedIds((prev) => {
                          const next = new Set(prev);
                          if (selectedNodeId && !next.has(selectedNodeId)) next.add(selectedNodeId);
                          if (next.has(nid)) next.delete(nid);
                          else next.add(nid);
                          return next;
                        });
                      } else {
                        setMultiSelectedIds(new Set());
                        commitSelectNode(nid);
                        commitSelectEdge(null);
                      }
                    }}
                    onDelete={readOnly ? undefined : handleDeleteNode}
                    onStartConnect={handleStartConnect}
                    onEndConnect={handleEndConnect}
                    onToggleCollapse={handleToggleCollapse}
                    onDrillDown={onDrillDown}
                    onQuickSpawn={
                      onQuickSpawn
                        ? (sourceId, targetType) => {
                            pushHistorySnapshot();
                            onQuickSpawn(sourceId, targetType);
                          }
                        : undefined
                    }
                    onNormalizeIncomingWeights={
                      graphKind === 'system' && !readOnly ? handleNormalizeTarget : undefined
                    }
                    onDragStart={handleNodeDragStart}
                  />
                );
              })}
            </div>
          </div>

          {/* 折叠子图状态提示 */}
          {hiddenNodeIds.size > 0 && (
            <div className="pointer-events-none absolute bottom-14 left-3 z-20 rounded-md border border-amber-500/40 bg-[#161b22]/90 px-2.5 py-1 font-mono text-[10px] text-amber-200 shadow-lg">
              已折叠隐藏 {hiddenNodeIds.size} 个子节点 · 可在节点卡片或大纲面板展开
            </div>
          )}

          {/* 左下角统一悬浮视口控制岛 */}
          <div
            onMouseDown={(e) => e.stopPropagation()}
            className="pointer-events-auto absolute bottom-3 left-3 z-30 flex flex-wrap items-center gap-1 rounded-xl border border-[#30363d] bg-[#161b22]/92 px-2 py-1.5 shadow-2xl backdrop-blur-md text-xs"
          >
            {/* Undo / Redo */}
            {!readOnly && (
              <>
                <button
                  type="button"
                  disabled={!historyMeta.canUndo}
                  onClick={handleUndo}
                  title="撤销 (Ctrl+Z)"
                  className="rounded-md p-1 text-slate-300 transition hover:bg-[#21262d] hover:text-white disabled:opacity-35 disabled:hover:bg-transparent cursor-pointer"
                >
                  <Undo2 className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  disabled={!historyMeta.canRedo}
                  onClick={handleRedo}
                  title="重做 (Ctrl+Shift+Z)"
                  className="rounded-md p-1 text-slate-300 transition hover:bg-[#21262d] hover:text-white disabled:opacity-35 disabled:hover:bg-transparent cursor-pointer"
                >
                  <Redo2 className="h-3.5 w-3.5" />
                </button>
                <div className="mx-0.5 h-3.5 w-px bg-[#30363d]" />
              </>
            )}

            {/* 缩放控制器 (0.25x ~ 2.5x) */}
            <button
              type="button"
              onClick={() => zoomStep(-0.15)}
              title="缩小画布"
              className="rounded-md p-1 text-slate-300 transition hover:bg-[#21262d] hover:text-white cursor-pointer"
            >
              <ZoomOut className="h-3.5 w-3.5" />
            </button>
            <span className="w-11 text-center font-mono text-[11px] text-slate-200 tabular-nums">
              {Math.round(viewport.zoom * 100)}%
            </span>
            <button
              type="button"
              onClick={() => zoomStep(0.15)}
              title="放大画布"
              className="rounded-md p-1 text-slate-300 transition hover:bg-[#21262d] hover:text-white cursor-pointer"
            >
              <ZoomIn className="h-3.5 w-3.5" />
            </button>

            <div className="mx-0.5 h-3.5 w-px bg-[#30363d]" />

            <button
              type="button"
              onClick={() => setViewport({ panX: 48, panY: 56, zoom: 1.0 })}
              title="复位 1:1 视口"
              className="rounded-md px-1.5 py-0.5 font-mono text-[11px] text-slate-300 transition hover:bg-[#21262d] hover:text-white cursor-pointer"
            >
              1:1
            </button>

            <button
              type="button"
              onClick={handleFitView}
              title="自适应全貌居中"
              className="inline-flex items-center gap-1 rounded-md border border-[#30363d] bg-[#0d1117] px-2 py-0.5 text-[11px] text-slate-200 transition hover:border-cyan-500/60 hover:text-cyan-200 cursor-pointer"
            >
              <Maximize2 className="h-3 w-3" />
              <span>全貌</span>
            </button>

            {!readOnly && nodes.length > 0 && (
              <button
                type="button"
                onClick={handleAutoLayout}
                title="按拓扑层级自动重排节点并消除重叠"
                className="inline-flex items-center gap-1 rounded-md border border-[#30363d] bg-[#0d1117] px-2 py-0.5 text-[11px] text-cyan-200 transition hover:border-cyan-500/60 hover:bg-cyan-500/10 cursor-pointer"
              >
                <LayoutGrid className="h-3 w-3" />
                <span>布局</span>
              </button>
            )}

            <div className="mx-0.5 h-3.5 w-px bg-[#30363d]" />

            {/* 上下游链路聚焦高亮开关 */}
            <button
              type="button"
              onClick={() => setLineageFocusEnabled((prev) => !prev)}
              title={
                lineageFocusEnabled
                  ? '关闭上下游链路聚焦（恢复全部节点高亮）'
                  : '开启上下游链路聚焦（选中节点时高亮其完整上下游并降暗无关节点）'
              }
              className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[11px] transition cursor-pointer ${
                lineageFocusEnabled
                  ? 'border-emerald-500/60 bg-emerald-500/15 text-emerald-200'
                  : 'border-[#30363d] bg-[#0d1117] text-slate-300 hover:border-slate-500 hover:text-white'
              }`}
            >
              <GitFork className="h-3 w-3" />
              <span>链路</span>
            </button>

            {/* 大纲面板开关 */}
            <button
              type="button"
              onClick={() => setOutlineOpen((prev) => !prev)}
              title={outlineOpen ? '隐藏大纲侧边栏' : '显示大纲侧边栏'}
              className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[11px] transition cursor-pointer ${
                outlineOpen
                  ? 'border-cyan-500/50 bg-cyan-500/15 text-cyan-200'
                  : 'border-[#30363d] bg-[#0d1117] text-slate-300 hover:border-slate-500 hover:text-white'
              }`}
            >
              {outlineSide === 'left' ? (
                outlineOpen ? (
                  <PanelLeftClose className="h-3.5 w-3.5" />
                ) : (
                  <PanelLeftOpen className="h-3.5 w-3.5" />
                )
              ) : outlineOpen ? (
                <PanelRightClose className="h-3.5 w-3.5" />
              ) : (
                <PanelRightOpen className="h-3.5 w-3.5" />
              )}
              <span>{graphKind === 'system' ? '大纲/权重' : '大纲'}</span>
            </button>

            {/* 小地图开关 */}
            <button
              type="button"
              onClick={() => setMinimapOpen((prev) => !prev)}
              title={minimapOpen ? '隐藏右下角小地图' : '显示右下角小地图'}
              className={`inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 text-[11px] transition cursor-pointer ${
                minimapOpen
                  ? 'border-cyan-500/50 bg-cyan-500/15 text-cyan-200'
                  : 'border-[#30363d] bg-[#0d1117] text-slate-300 hover:border-slate-500 hover:text-white'
              }`}
            >
              <MapIcon className="h-3 w-3" />
            </button>
          </div>

          {/* 右下角可折叠小地图（置于控制岛上方，避免遮挡小地图开关按钮） */}
          {minimapOpen && visibleNodes.length > 0 && (
            <div className="pointer-events-none absolute right-3 bottom-14 z-20">
              <DagMinimap
                nodes={visibleNodes}
                edges={visibleEdges}
                graphKind={graphKind}
                viewport={viewport}
                canvasSize={canvasSize}
                selectedNodeId={selectedNodeId}
                selectedNodeIds={multiSelectedIds}
                onPanTo={(panX, panY) => setViewport((prev) => ({ ...prev, panX, panY }))}
              />
            </div>
          )}
        </div>

        {outlineSide === 'right' && outlinePanel}
      </div>
    </div>
  );
}
