import React, { useMemo, useRef } from 'react';
import type { DagGraphKind } from '../../../core/types.ts';
import {
  DAG_GRAPH_ISOLATION_META,
  DEFAULT_DAG_NODE_HEIGHT,
  DEFAULT_DAG_NODE_WIDTH,
  type DagCanvasEdge,
  type DagCanvasNode,
  type DagViewportState,
} from './types.ts';

export interface DagMinimapProps {
  nodes: DagCanvasNode[];
  edges: DagCanvasEdge[];
  graphKind: DagGraphKind;
  viewport: DagViewportState;
  canvasSize: { width: number; height: number };
  selectedNodeId?: string | null;
  selectedNodeIds?: Set<string>;
  onPanTo: (panX: number, panY: number) => void;
}

const MAP_WIDTH = 176;
const MAP_HEIGHT = 112;
const MAP_PADDING = 12;

export function DagMinimap({
  nodes,
  edges,
  graphKind,
  viewport,
  canvasSize,
  selectedNodeId,
  selectedNodeIds,
  onPanTo,
}: DagMinimapProps) {
  const svgRef = useRef<SVGSVGElement | null>(null);
  const meta = DAG_GRAPH_ISOLATION_META[graphKind];

  const bounds = useMemo(() => {
    if (nodes.length === 0) {
      return { minX: 0, minY: 0, width: 1000, height: 600, scale: 0.15, offsetX: 0, offsetY: 0 };
    }
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    for (const n of nodes) {
      const w = n.width ?? DEFAULT_DAG_NODE_WIDTH;
      const h = n.height ?? DEFAULT_DAG_NODE_HEIGHT;
      minX = Math.min(minX, n.position.x);
      maxX = Math.max(maxX, n.position.x + w);
      minY = Math.min(minY, n.position.y);
      maxY = Math.max(maxY, n.position.y + h);
    }
    // 包含当前视口范围以便小地图框不跑偏
    const vpLeft = -viewport.panX / (viewport.zoom || 1);
    const vpTop = -viewport.panY / (viewport.zoom || 1);
    const vpRight = vpLeft + (canvasSize.width || 800) / (viewport.zoom || 1);
    const vpBottom = vpTop + (canvasSize.height || 500) / (viewport.zoom || 1);

    minX = Math.min(minX, vpLeft) - 80;
    maxX = Math.max(maxX, vpRight) + 80;
    minY = Math.min(minY, vpTop) - 80;
    maxY = Math.max(maxY, vpBottom) + 80;

    const width = Math.max(maxX - minX, 200);
    const height = Math.max(maxY - minY, 120);
    const usableW = MAP_WIDTH - MAP_PADDING * 2;
    const usableH = MAP_HEIGHT - MAP_PADDING * 2;
    const scale = Math.min(usableW / width, usableH / height);
    const offsetX = MAP_PADDING + (usableW - width * scale) / 2;
    const offsetY = MAP_PADDING + (usableH - height * scale) / 2;

    return { minX, minY, width, height, scale, offsetX, offsetY };
  }, [nodes, viewport, canvasSize]);

  const toMapX = (wx: number) => bounds.offsetX + (wx - bounds.minX) * bounds.scale;
  const toMapY = (wy: number) => bounds.offsetY + (wy - bounds.minY) * bounds.scale;

  const nodeMap = useMemo(() => new Map(nodes.map((n) => [n.id, n])), [nodes]);

  const vpLeftWorld = -viewport.panX / (viewport.zoom || 1);
  const vpTopWorld = -viewport.panY / (viewport.zoom || 1);
  const vpWidthWorld = (canvasSize.width || 800) / (viewport.zoom || 1);
  const vpHeightWorld = (canvasSize.height || 500) / (viewport.zoom || 1);

  const vpRectX = toMapX(vpLeftWorld);
  const vpRectY = toMapY(vpTopWorld);
  const vpRectW = Math.max(vpWidthWorld * bounds.scale, 12);
  const vpRectH = Math.max(vpHeightWorld * bounds.scale, 8);

  const panFromClientPoint = (clientX: number, clientY: number) => {
    if (!svgRef.current) return;
    const rect = svgRef.current.getBoundingClientRect();
    const mx = clientX - rect.left;
    const my = clientY - rect.top;
    const worldX = bounds.minX + (mx - bounds.offsetX) / bounds.scale;
    const worldY = bounds.minY + (my - bounds.offsetY) / bounds.scale;
    const nextPanX = Math.round((canvasSize.width || 800) / 2 - worldX * viewport.zoom);
    const nextPanY = Math.round((canvasSize.height || 500) / 2 - worldY * viewport.zoom);
    onPanTo(nextPanX, nextPanY);
  };

  const handleMouseDown = (e: React.MouseEvent<SVGSVGElement>) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    panFromClientPoint(e.clientX, e.clientY);

    const onMove = (ev: MouseEvent) => panFromClientPoint(ev.clientX, ev.clientY);
    const onUp = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  return (
    <div
      onMouseDown={(e) => e.stopPropagation()}
      className="pointer-events-auto overflow-hidden rounded-xl border border-[#30363d] bg-[#0d1117]/92 shadow-2xl backdrop-blur-md"
      title="点击或拖动小地图快速平移视口"
    >
      <svg
        ref={svgRef}
        width={MAP_WIDTH}
        height={MAP_HEIGHT}
        onMouseDown={handleMouseDown}
        className="block cursor-crosshair"
      >
        {/* 边缩略线 */}
        {edges.map((e) => {
          if (e.isVirtualCollapsed) return null;
          const src = nodeMap.get(e.sourceNodeId);
          const tgt = nodeMap.get(e.targetNodeId);
          if (!src || !tgt) return null;
          const sx = toMapX(src.position.x + (src.width ?? DEFAULT_DAG_NODE_WIDTH));
          const sy = toMapY(src.position.y + (src.height ?? DEFAULT_DAG_NODE_HEIGHT) / 2);
          const tx = toMapX(tgt.position.x);
          const ty = toMapY(tgt.position.y + (tgt.height ?? DEFAULT_DAG_NODE_HEIGHT) / 2);
          return (
            <line
              key={e.id}
              x1={sx}
              y1={sy}
              x2={tx}
              y2={ty}
              stroke="#475569"
              strokeWidth={1}
              strokeOpacity={0.55}
            />
          );
        })}

        {/* 节点缩略块 */}
        {nodes.map((n) => {
          const w = Math.max((n.width ?? DEFAULT_DAG_NODE_WIDTH) * bounds.scale, 6);
          const h = Math.max((n.height ?? DEFAULT_DAG_NODE_HEIGHT) * bounds.scale, 4);
          const x = toMapX(n.position.x);
          const y = toMapY(n.position.y);
          const isSel = selectedNodeId === n.id || Boolean(selectedNodeIds?.has(n.id));
          let fill = meta.edgeBaseHex;
          if (n.status === 'violated') fill = '#f43f5e';
          else if (n.status === 'unavailable' || n.status === 'degraded') fill = '#f59e0b';
          else if (n.status === 'valid') fill = meta.edgeGradStartHex;

          return (
            <rect
              key={n.id}
              x={x}
              y={y}
              width={w}
              height={h}
              rx={2}
              fill={fill}
              fillOpacity={isSel ? 1 : 0.72}
              stroke={isSel ? '#ffffff' : 'none'}
              strokeWidth={isSel ? 1.2 : 0}
            />
          );
        })}

        {/* 当前视口框 */}
        <rect
          x={vpRectX}
          y={vpRectY}
          width={vpRectW}
          height={vpRectH}
          rx={2}
          fill={meta.edgeFlowHex}
          fillOpacity={0.1}
          stroke={meta.edgeFlowHex}
          strokeWidth={1.25}
        />
      </svg>
    </div>
  );
}
