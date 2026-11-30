import * as echarts from 'echarts';
import { Award, Download, RefreshCw } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { StudyComparisonOutput } from '../../../engine/mc-statistics.ts';
import { evalApi } from '../../api.ts';

interface CockpitParetoMcdaTabProps {
  studyId?: string;
  comparison: StudyComparisonOutput;
}

export function CockpitParetoMcdaTab({ studyId, comparison }: CockpitParetoMcdaTabProps) {
  const [paretoXNode, setParetoXNode] = useState<string>('');
  const [paretoYNode, setParetoYNode] = useState<string>('__overall__');
  const [mcdaMethod, setMcdaMethod] = useState<'topsis' | 'vikor'>('topsis');
  const [rankLoading, setRankLoading] = useState(false);
  const [rankError, setRankError] = useState<string | null>(null);
  const [rankResult, setRankResult] = useState<{
    method: 'topsis' | 'vikor';
    criteria: string[];
    ranking: Array<{ alternative: string; score: number; rank: number }>;
  } | null>(null);

  const paretoRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!paretoXNode || !comparison.paretoAxes.some((a) => a.nodeId === paretoXNode)) {
      const cand = comparison.paretoAxes.find((a) => a.nodeId !== '__overall__') ?? comparison.paretoAxes[0];
      if (cand) setParetoXNode(cand.nodeId);
    }
  }, [comparison, paretoXNode]);

  const paretoPoints = useMemo(() => {
    if (!paretoXNode || !paretoYNode) return [];
    const pts = comparison.overviewCards
      .map((c) => {
        const x = comparison.paretoValuesByCase[c.caseId]?.[paretoXNode];
        const y = comparison.paretoValuesByCase[c.caseId]?.[paretoYNode];
        if (typeof x !== 'number' || typeof y !== 'number') return null;
        return { id: c.caseId, label: c.caseName, x, y, isBaseline: c.isBaseline };
      })
      .filter((v): v is NonNullable<typeof v> => v !== null);
    return pts.map((pt) => {
      const dominated = pts.some(
        (o) => o.id !== pt.id && o.x >= pt.x && o.y >= pt.y && (o.x > pt.x || o.y > pt.y),
      );
      return { ...pt, isParetoOptimal: !dominated };
    });
  }, [comparison, paretoXNode, paretoYNode]);

  useEffect(() => {
    if (!paretoRef.current || paretoPoints.length === 0) return;
    const chart = echarts.init(paretoRef.current);
    const xLabel = comparison.paretoAxes.find((a) => a.nodeId === paretoXNode)?.label ?? paretoXNode;
    const yLabel = comparison.paretoAxes.find((a) => a.nodeId === paretoYNode)?.label ?? paretoYNode;

    chart.setOption({
      backgroundColor: 'transparent',
      tooltip: {
        trigger: 'item',
        formatter: (params: unknown) => {
          const p = params as { data?: { name: string; value: [number, number]; optimal: boolean } };
          if (!p.data) return '';
          return `<b>${p.data.name}</b><br/>${xLabel}: ${p.data.value[0].toFixed(2)}<br/>${yLabel}: ${p.data.value[1].toFixed(2)}<br/>${p.data.optimal ? '★ 帕累托最优' : '被支配方案'}`;
        },
      },
      grid: { left: 66, right: 36, top: 38, bottom: 44 },
      xAxis: {
        name: xLabel,
        nameLocation: 'middle',
        nameGap: 26,
        nameTextStyle: { color: '#94a3b8', fontSize: 11 },
        axisLabel: { color: '#94a3b8', fontSize: 11 },
        splitLine: { lineStyle: { color: 'rgba(148,163,184,0.15)' } },
      },
      yAxis: {
        name: yLabel,
        nameLocation: 'middle',
        nameGap: 46,
        nameTextStyle: { color: '#94a3b8', fontSize: 11 },
        axisLabel: { color: '#94a3b8', fontSize: 11 },
        splitLine: { lineStyle: { color: 'rgba(148,163,184,0.15)' } },
      },
      series: [
        {
          type: 'scatter',
          symbolSize: 16,
          label: { show: true, position: 'top', distance: 6, color: '#e2e8f0', fontSize: 11, formatter: '{b}' },
          labelLayout: { hideOverlap: false, moveOverlap: 'shiftY' },
          data: paretoPoints.map((pt) => ({
            name: pt.isParetoOptimal ? `★ ${pt.label}` : pt.label,
            value: [pt.x, pt.y],
            optimal: pt.isParetoOptimal,
            itemStyle: {
              color: pt.isParetoOptimal ? '#34d399' : '#64748b',
              borderColor: pt.isBaseline ? '#22d3ee' : '#e2e8f0',
              borderWidth: pt.isBaseline ? 3 : 1,
            },
          })),
        },
      ],
    });
    const onResize = () => chart.resize();
    window.addEventListener('resize', onResize);
    return () => {
      window.removeEventListener('resize', onResize);
      chart.dispose();
    };
  }, [comparison, paretoPoints, paretoXNode, paretoYNode]);

  const handleRunMcda = async (method: 'topsis' | 'vikor') => {
    if (!studyId) return;
    setMcdaMethod(method);
    setRankLoading(true);
    setRankError(null);
    try {
      const res = await evalApi.rankStudy(studyId, { method });
      const rawList =
        (res.result as { ranking?: Array<{ name?: string; alternative?: string; closeness?: number; q?: number; rank: number }> }).ranking ?? [];
      setRankResult({
        method,
        criteria: res.criteria ?? [],
        ranking: rawList.map((r) => ({
          alternative: r.name ?? r.alternative ?? '未知方案',
          score: typeof r.closeness === 'number' ? r.closeness : Number(r.q ?? 0),
          rank: r.rank,
        })),
      });
    } catch (err) {
      setRankError(err instanceof Error ? err.message : String(err));
    } finally {
      setRankLoading(false);
    }
  };

  return (
    <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
      {/* 左：帕累托权衡散点图 */}
      <div className="rounded-xl border border-slate-800 bg-slate-900/75 p-4">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span className="font-semibold text-slate-100">帕累托权衡前沿</span>
            <select
              value={paretoXNode}
              onChange={(e) => setParetoXNode(e.target.value)}
              className="rounded border border-slate-700 bg-slate-950 px-2 py-1 text-xs text-slate-200"
            >
              {comparison.paretoAxes.map((ax) => (
                <option key={ax.nodeId} value={ax.nodeId}>
                  X: {ax.label}
                </option>
              ))}
            </select>
            <select
              value={paretoYNode}
              onChange={(e) => setParetoYNode(e.target.value)}
              className="rounded border border-slate-700 bg-slate-950 px-2 py-1 text-xs text-slate-200"
            >
              {comparison.paretoAxes.map((ax) => (
                <option key={ax.nodeId} value={ax.nodeId}>
                  Y: {ax.label}
                </option>
              ))}
            </select>
          </div>
          {studyId && (
            <a
              href={evalApi.getStudyReportUrl(studyId)}
              download={`${studyId}.md`}
              className="inline-flex items-center gap-1 rounded-lg border border-cyan-500/40 bg-cyan-500/15 px-2.5 py-1 text-xs text-cyan-200 hover:bg-cyan-500/25"
            >
              <Download className="h-3.5 w-3.5" />
              导出报告
            </a>
          )}
        </div>
        <div ref={paretoRef} className="h-[260px] w-full" />
      </div>

      {/* 右：TOPSIS / VIKOR 多准则综合排序 */}
      <div className="rounded-xl border border-slate-800 bg-slate-900/75 p-4">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Award className="h-4 w-4 text-amber-400" />
            <span className="text-xs font-semibold text-slate-100">
              MCDA 多方案综合排序 (TOPSIS / VIKOR)
            </span>
          </div>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              disabled={!studyId || rankLoading}
              onClick={() => void handleRunMcda('topsis')}
              className={`rounded-lg border px-2.5 py-1 text-xs font-medium transition ${
                mcdaMethod === 'topsis' && rankResult
                  ? 'border-cyan-400 bg-cyan-500/20 text-cyan-200'
                  : 'border-slate-700 bg-slate-950 text-slate-300 hover:border-cyan-500/50'
              }`}
            >
              {rankLoading && mcdaMethod === 'topsis' ? (
                <RefreshCw className="inline h-3 w-3 animate-spin" />
              ) : (
                '计算 TOPSIS'
              )}
            </button>
            <button
              type="button"
              disabled={!studyId || rankLoading}
              onClick={() => void handleRunMcda('vikor')}
              className={`rounded-lg border px-2.5 py-1 text-xs font-medium transition ${
                mcdaMethod === 'vikor' && rankResult
                  ? 'border-violet-400 bg-violet-500/20 text-violet-200'
                  : 'border-slate-700 bg-slate-950 text-slate-300 hover:border-violet-500/50'
              }`}
            >
              {rankLoading && mcdaMethod === 'vikor' ? (
                <RefreshCw className="inline h-3 w-3 animate-spin" />
              ) : (
                '计算 VIKOR'
              )}
            </button>
          </div>
        </div>

        {rankError && (
          <div className="mb-2 rounded border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-200">
            {rankError}
          </div>
        )}

        {rankResult ? (
          <div className="space-y-2">
            <div className="text-[11px] text-slate-400">
              参与评估公共维度（{rankResult.criteria.length} 项）：{rankResult.criteria.join('、')}
            </div>
            <table className="w-full border-collapse text-xs">
              <thead>
                <tr className="border-b border-slate-800 text-left text-slate-400">
                  <th className="py-1.5">名次</th>
                  <th className="py-1.5">方案名称</th>
                  <th className="py-1.5 text-right">
                    {rankResult.method === 'topsis' ? '相对贴近度 Ci (越高越优)' : '妥协指数 Qi (越低越优)'}
                  </th>
                </tr>
              </thead>
              <tbody>
                {rankResult.ranking.map((r) => (
                  <tr key={r.alternative} className="border-b border-slate-800/60">
                    <td className="py-2 font-semibold text-amber-300">#{r.rank}</td>
                    <td className="py-2 text-slate-100">{r.alternative}</td>
                    <td className="py-2 text-right font-mono text-cyan-200">{r.score.toFixed(4)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="flex h-[220px] flex-col items-center justify-center rounded-lg border border-dashed border-slate-800 text-center text-xs text-slate-400">
            <p>基于各方案在所有有效能力域的蒙特卡洛均值构造决策矩阵，</p>
            <p className="mt-1">点击上方「计算 TOPSIS」或「计算 VIKOR」执行多准则综合排序。</p>
          </div>
        )}
      </div>
    </div>
  );
}
