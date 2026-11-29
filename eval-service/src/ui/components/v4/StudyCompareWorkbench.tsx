import * as echarts from 'echarts';
import {
  AlertTriangle,
  ArrowUpRight,
  CheckCircle2,
  Download,
  FolderSearch,
  GitCompare,
  Play,
  RefreshCw,
  ShieldAlert,
  Sparkles,
  Trash2,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { EvaluationSystemDag } from '../../../core/types.ts';
import type {
  StudyComparisonOutput,
  StudyOverviewCard,
} from '../../../engine/mc-statistics.ts';
import { evalApi } from '../../api.ts';

interface StudyCompareWorkbenchProps {
  systems: EvaluationSystemDag[];
  onDrillToRun?: (runId: string) => void;
}

interface DraftCaseItem {
  caseId: string;
  caseName: string;
  factorTag: string;
  dirPath: string;
  csvDir: string;
  isMonteCarlo: boolean;
  monteCarloId?: string;
  runCount: number;
  csvFileCount: number;
  hasRolloverFiles: boolean;
  selected: boolean;
}

interface StudyJobState {
  jobId: string;
  studyId: string;
  status: 'running' | 'completed' | 'failed';
  totalCells: number;
  completedCells: number;
  failedCells: number;
  cells: Array<{
    caseId: string;
    caseName: string;
    runId: string;
    mcRun: number;
    timelineId: string;
    status: 'pending' | 'running' | 'done' | 'warning' | 'disqualified' | 'failed';
    overallScore?: number | null;
    gateVerdict?: string;
    evalId?: string;
    error?: string;
    latencyMs?: number;
  }>;
}

const CASE_COLORS = ['#22d3ee', '#a78bfa', '#34d399', '#fbbf24', '#fb7185', '#60a5fa'];

function sigBadgeStyle(sig?: string): string {
  if (sig === '***') return 'border-emerald-400/60 bg-emerald-500/20 text-emerald-200';
  if (sig === '**') return 'border-cyan-400/60 bg-cyan-500/20 text-cyan-200';
  if (sig === '*') return 'border-amber-400/60 bg-amber-500/20 text-amber-200';
  return 'border-slate-700 bg-slate-800/70 text-slate-400';
}

function cellStatusClass(status: string): string {
  switch (status) {
    case 'done':
      return 'bg-emerald-500/80 border-emerald-400 text-emerald-950';
    case 'warning':
      return 'bg-amber-400/85 border-amber-300 text-amber-950';
    case 'disqualified':
      return 'bg-rose-500/85 border-rose-300 text-white';
    case 'failed':
      return 'bg-red-700/90 border-red-400 text-white';
    case 'running':
      return 'bg-cyan-400 animate-pulse border-cyan-200 text-slate-950';
    default:
      return 'bg-slate-800 border-slate-700 text-slate-400';
  }
}

export function StudyCompareWorkbench({
  systems,
  onDrillToRun,
}: StudyCompareWorkbenchProps) {
  const [parentDir, setParentDir] = useState('G:\\Eventexport');
  const [studyName, setStudyName] = useState('航母侦歼多变量案对比研究');
  const [selectedSystemId, setSelectedSystemId] = useState(
    () => systems[0]?.systemId ?? 'sys_v4_metrics_guide_full',
  );
  const [targetSide, setTargetSide] = useState<string>('红方');
  const [maxRunsPerCase, setMaxRunsPerCase] = useState<number>(0); // 0 = 全部
  const [draftCases, setDraftCases] = useState<DraftCaseItem[]>([]);
  const [baselineCaseId, setBaselineCaseId] = useState<string>('');

  const [savedStudies, setSavedStudies] = useState<
    Array<{
      studyId: string;
      name: string;
      systemId: string;
      caseCount: number;
      status: string;
      updatedAt: string;
    }>
  >([]);
  const [activeStudyId, setActiveStudyId] = useState<string>('');
  const [comparison, setComparison] = useState<StudyComparisonOutput | null>(null);
  const [jobState, setJobState] = useState<StudyJobState | null>(null);

  const [scanning, setScanning] = useState(false);
  const [running, setRunning] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const [onlySignificant, setOnlySignificant] = useState(false);
  const [focusNodeId, setFocusNodeId] = useState<string>('__overall__');
  const [paretoXNode, setParetoXNode] = useState<string>('');
  const [paretoYNode, setParetoYNode] = useState<string>('__overall__');
  const [drillRunPoint, setDrillRunPoint] = useState<{
    caseName: string;
    runId: string;
    mcRun: number;
    overallScore: number | null;
    gateVerdict?: string;
    evalId?: string;
    nodeScores: Record<string, number | null>;
  } | null>(null);

  const radarRef = useRef<HTMLDivElement | null>(null);
  const boxplotRef = useRef<HTMLDivElement | null>(null);
  const paretoRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (systems.length > 0 && !systems.some((s) => s.systemId === selectedSystemId)) {
      setSelectedSystemId(systems[0]!.systemId);
    }
  }, [systems, selectedSystemId]);

  const refreshStudyList = useCallback(async () => {
    try {
      const res = await evalApi.listStudies(50);
      setSavedStudies(res.studies ?? []);
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    void refreshStudyList();
  }, [refreshStudyList]);

  const loadStudyById = useCallback(async (studyId: string) => {
    if (!studyId) return;
    setErrorMsg(null);
    try {
      const res = await evalApi.getStudy(studyId);
      const st = res.study;
      setActiveStudyId(st.studyId);
      setStudyName(st.name);
      setSelectedSystemId(st.systemId);
      setTargetSide(st.targetSide || '红方');
      setBaselineCaseId(st.baselineCaseId);
      setDraftCases(
        (st.cases ?? []).map((c) => ({
          caseId: c.caseId,
          caseName: c.caseName,
          factorTag: c.factorTag || (c.caseId === st.baselineCaseId ? '对照基线' : '变量方案'),
          dirPath: c.dirPath,
          csvDir: c.csvDir,
          isMonteCarlo: true,
          monteCarloId: c.monteCarloId,
          runCount: c.runCount ?? 0,
          csvFileCount: 0,
          hasRolloverFiles: false,
          selected: true,
        })),
      );
      setComparison(st.comparison ?? null);
      setDrillRunPoint(null);
      const jobRes = await evalApi.getStudyJob(st.studyId);
      setJobState(jobRes.job ?? null);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    }
  }, []);

  const handleScanDir = async () => {
    if (!parentDir.trim()) return;
    setScanning(true);
    setErrorMsg(null);
    try {
      const res = await evalApi.scanStudyDir(parentDir.trim());
      const items: DraftCaseItem[] = (res.cases ?? []).map((c, idx) => ({
        caseId: c.caseId,
        caseName: c.caseName,
        factorTag: idx === 0 ? '对照基线' : '变量方案',
        dirPath: c.dirPath,
        csvDir: c.csvDir,
        isMonteCarlo: c.isMonteCarlo,
        monteCarloId: c.monteCarloId,
        runCount: c.runCount,
        csvFileCount: c.csvFileCount,
        hasRolloverFiles: c.hasRolloverFiles,
        selected: true,
      }));
      setDraftCases(items);
      if (items.length > 0) {
        const base =
          items.find((i) => i.caseName.includes('基础') || i.caseName.toLowerCase().includes('base')) ??
          items[0]!;
        setBaselineCaseId(base.caseId);
      }
      if (items.length === 0) {
        setErrorMsg(`目录 ${parentDir} 下未扫描到包含有效 EventExport CSV 的子方案`);
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setScanning(false);
    }
  };

  const handleRunStudy = async () => {
    const selected = draftCases.filter((c) => c.selected);
    if (selected.length === 0) {
      setErrorMsg('请至少勾选 1 个方案再启动评估');
      return;
    }
    setRunning(true);
    setErrorMsg(null);
    setDrillRunPoint(null);
    try {
      const baseId = selected.some((c) => c.caseId === baselineCaseId)
        ? baselineCaseId
        : selected[0]!.caseId;
      const sysObj = systems.find((s) => s.systemId === selectedSystemId);
      const saveRes = await evalApi.saveStudy({
        studyId: activeStudyId || undefined,
        name: studyName.trim() || '多方案对比研究',
        systemId: selectedSystemId,
        systemName: sysObj?.name,
        metricGraphId: (sysObj as { metricGraphId?: string } | undefined)?.metricGraphId,
        targetSide,
        baselineCaseId: baseId,
        cases: selected.map((c) => ({
          caseId: c.caseId,
          caseName: c.caseName,
          factorTag: c.factorTag,
          dirPath: c.dirPath,
          csvDir: c.csvDir,
          isBaseline: c.caseId === baseId,
          monteCarloId: c.monteCarloId,
          runCount: c.runCount,
        })),
      });
      const sid = saveRes.study.studyId;
      setActiveStudyId(sid);
      const runRes = await evalApi.runStudy(sid, {
        maxRunsPerCase: maxRunsPerCase > 0 ? maxRunsPerCase : undefined,
      });
      setJobState(runRes.job);
      await refreshStudyList();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
      setRunning(false);
    }
  };

  // Poll running study job
  useEffect(() => {
    if (!activeStudyId || jobState?.status !== 'running') {
      if (jobState && jobState.status !== 'running') {
        setRunning(false);
      }
      return;
    }
    const timer = window.setInterval(async () => {
      try {
        const res = await evalApi.getStudyJob(activeStudyId);
        if (res.job) {
          setJobState(res.job);
          if (res.job.status !== 'running') {
            setRunning(false);
            const st = await evalApi.getStudy(activeStudyId);
            setComparison(st.study.comparison ?? null);
            void refreshStudyList();
          }
        }
      } catch {
        // ignore transient poll errors
      }
    }, 1200);
    return () => window.clearInterval(timer);
  }, [activeStudyId, jobState?.status, refreshStudyList]);

  // Default Pareto X axis
  useEffect(() => {
    if (!comparison) return;
    if (!paretoXNode || !comparison.paretoAxes.some((a) => a.nodeId === paretoXNode)) {
      const candidate =
        comparison.paretoAxes.find((a) => a.nodeId !== '__overall__') ?? comparison.paretoAxes[0];
      if (candidate) setParetoXNode(candidate.nodeId);
    }
  }, [comparison, paretoXNode]);

  // 1) ECharts Radar Chart
  useEffect(() => {
    if (!radarRef.current || !comparison || comparison.radarDimensions.length === 0) return;
    const chart = echarts.init(radarRef.current);
    const dims = comparison.radarDimensions;
    const cards = comparison.overviewCards;

    chart.setOption({
      backgroundColor: 'transparent',
      tooltip: { trigger: 'item' },
      legend: {
        bottom: 0,
        textStyle: { color: '#cbd5e1', fontSize: 11 },
        data: cards.map((c) => c.caseName),
      },
      radar: {
        radius: '64%',
        center: ['50%', '46%'],
        indicator: dims.map((d) => ({ name: d.label, max: 100 })),
        axisName: { color: '#94a3b8', fontSize: 11 },
        splitArea: { areaStyle: { color: ['rgba(15,23,42,0.4)', 'rgba(30,41,59,0.35)'] } },
        splitLine: { lineStyle: { color: 'rgba(148,163,184,0.2)' } },
        axisLine: { lineStyle: { color: 'rgba(148,163,184,0.2)' } },
      },
      series: [
        {
          type: 'radar',
          data: cards.map((c, idx) => ({
            name: c.caseName,
            value: dims.map((d) => {
              const v = d.valuesByCase[c.caseId];
              return typeof v === 'number' && Number.isFinite(v) ? Number(v.toFixed(2)) : 0;
            }),
            lineStyle: {
              width: c.isBaseline ? 2 : 2.5,
              type: c.isBaseline ? 'dashed' : 'solid',
              color: CASE_COLORS[idx % CASE_COLORS.length],
            },
            itemStyle: { color: CASE_COLORS[idx % CASE_COLORS.length] },
            areaStyle: { opacity: c.isBaseline ? 0.08 : 0.16 },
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
  }, [comparison]);

  // 2) ECharts Boxplot + Scatter (clickable outlier drill-down)
  useEffect(() => {
    if (!boxplotRef.current || !comparison) return;
    const chart = echarts.init(boxplotRef.current);
    const cards = comparison.overviewCards;
    const focusRow = comparison.diffMatrix.find((r) => r.nodeId === focusNodeId);
    const focusTitle = focusRow?.label ?? '体系综合效能得分';

    const boxData = cards.map((c) => {
      const cell = focusRow?.cells[c.caseId]?.stats ?? c.stats;
      if (!cell) return [0, 0, 0, 0, 0];
      return [cell.min, cell.q1, cell.median, cell.q3, cell.max];
    });

    const scatterData: Array<{
      value: [number, number];
      itemStyle: { color: string };
      meta: {
        caseName: string;
        runId: string;
        mcRun: number;
        overallScore: number | null;
        gateVerdict?: string;
        evalId?: string;
        nodeScores: Record<string, number | null>;
      };
    }> = [];
    cards.forEach((c, idx) => {
      const col = CASE_COLORS[idx % CASE_COLORS.length]!;
      c.runPoints.forEach((rp, rIdx) => {
        const yVal = rp.nodeScores[focusNodeId] ?? rp.overallScore;
        if (typeof yVal !== 'number' || !Number.isFinite(yVal)) return;
        const jitter = ((rIdx % 5) - 2) * 0.06;
        scatterData.push({
          value: [idx + jitter, Number(yVal.toFixed(2))],
          itemStyle: { color: rp.gateVerdict === 'DISQUALIFIED' ? '#fb7185' : col },
          meta: {
            caseName: c.caseName,
            runId: rp.runId,
            mcRun: rp.mcRun,
            overallScore: rp.overallScore,
            gateVerdict: rp.gateVerdict,
            evalId: rp.evalId,
            nodeScores: rp.nodeScores,
          },
        });
      });
    });

    chart.setOption({
      backgroundColor: 'transparent',
      title: {
        text: `${focusTitle} — MC 分布（点击散点下钻单局）`,
        left: 'center',
        top: 2,
        textStyle: { color: '#e2e8f0', fontSize: 12, fontWeight: 600 },
      },
      tooltip: {
        trigger: 'item',
        formatter: (params: unknown) => {
          const p = params as { seriesType?: string; data?: { meta?: { caseName: string; mcRun: number; gateVerdict?: string }; value?: number[] } };
          if (p.seriesType === 'scatter' && p.data?.meta) {
            return `${p.data.meta.caseName} MC#${p.data.meta.mcRun}<br/>得分: <b>${p.data.value?.[1]}</b><br/>门控: ${p.data.meta.gateVerdict ?? 'PASS'}<br/><span style="color:#22d3ee">点击查看单局详情</span>`;
          }
          if (p.seriesType === 'boxplot' && Array.isArray(p.data?.value)) {
            const v = p.data.value;
            return `Min: ${v[1]} | Q1: ${v[2]} | Med: ${v[3]} | Q3: ${v[4]} | Max: ${v[5]}`;
          }
          return '';
        },
      },
      grid: { left: 44, right: 20, top: 38, bottom: 32 },
      xAxis: {
        type: 'category',
        data: cards.map((c) => c.caseName),
        axisLabel: { color: '#cbd5e1', fontSize: 11 },
        axisLine: { lineStyle: { color: '#334155' } },
      },
      yAxis: {
        type: 'value',
        axisLabel: { color: '#94a3b8', fontSize: 11 },
        splitLine: { lineStyle: { color: 'rgba(148,163,184,0.15)' } },
      },
      series: [
        {
          name: '分布箱线',
          type: 'boxplot',
          data: boxData,
          itemStyle: {
            color: 'rgba(34,211,238,0.12)',
            borderColor: '#38bdf8',
          },
        },
        {
          name: '单局散点',
          type: 'scatter',
          symbolSize: 9,
          data: scatterData,
        },
      ],
    });

    chart.on('click', (params: unknown) => {
      const p = params as { seriesType?: string; data?: { meta?: typeof drillRunPoint } };
      if (p.seriesType === 'scatter' && p.data?.meta) {
        setDrillRunPoint(p.data.meta);
      }
    });

    const onResize = () => chart.resize();
    window.addEventListener('resize', onResize);
    return () => {
      window.removeEventListener('resize', onResize);
      chart.dispose();
    };
  }, [comparison, focusNodeId]);

  // 3) ECharts Pareto Frontier
  const paretoPoints = useMemo(() => {
    if (!comparison || !paretoXNode || !paretoYNode) return [];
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
    if (!paretoRef.current || !comparison || paretoPoints.length === 0) return;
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
      grid: { left: 50, right: 24, top: 24, bottom: 40 },
      xAxis: {
        name: xLabel,
        nameLocation: 'middle',
        nameGap: 24,
        nameTextStyle: { color: '#94a3b8', fontSize: 11 },
        axisLabel: { color: '#94a3b8', fontSize: 11 },
        splitLine: { lineStyle: { color: 'rgba(148,163,184,0.15)' } },
      },
      yAxis: {
        name: yLabel,
        nameTextStyle: { color: '#94a3b8', fontSize: 11 },
        axisLabel: { color: '#94a3b8', fontSize: 11 },
        splitLine: { lineStyle: { color: 'rgba(148,163,184,0.15)' } },
      },
      series: [
        {
          type: 'scatter',
          symbolSize: 16,
          label: { show: true, position: 'top', color: '#e2e8f0', fontSize: 11, formatter: '{b}' },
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

  const filteredDiffRows = useMemo(() => {
    if (!comparison) return [];
    if (!onlySignificant) return comparison.diffMatrix;
    return comparison.diffMatrix.filter((row) => {
      if (row.depth === 0) return true;
      return Object.entries(row.cells).some(
        ([cid, cell]) => cid !== comparison.baselineCaseId && cell.welch && cell.welch.pValue < 0.05,
      );
    });
  }, [comparison, onlySignificant]);

  const casesInJob = useMemo(() => {
    if (!jobState) return [];
    const map = new Map<string, { caseId: string; caseName: string; cells: StudyJobState['cells'] }>();
    for (const c of jobState.cells) {
      const entry = map.get(c.caseId) ?? { caseId: c.caseId, caseName: c.caseName, cells: [] };
      entry.cells.push(c);
      map.set(c.caseId, entry);
    }
    return [...map.values()];
  }, [jobState]);

  return (
    <div className="space-y-4">
      {/* 顶部配置与父目录扫描 */}
      <div className="rounded-xl border border-slate-800 bg-slate-900/75 p-4">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800 pb-3">
          <div className="flex items-center gap-2">
            <GitCompare className="h-5 w-5 text-cyan-400" />
            <div>
              <h2 className="text-sm font-semibold text-slate-100">
                多变量案蒙特卡洛对比工作台 (Study Workbench)
              </h2>
              <p className="text-xs text-slate-400">
                一次扫描基础案与多个变量案目录，批量执行体系评估并进行 Welch&apos;s t 显著性检验、差分热力分析与单局下钻。
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <select
              value={activeStudyId}
              onChange={(e) => {
                if (e.target.value) void loadStudyById(e.target.value);
              }}
              className="rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-slate-200"
            >
              <option value="">-- 选择已保存的实验研究 ({savedStudies.length}) --</option>
              {savedStudies.map((s) => (
                <option key={s.studyId} value={s.studyId}>
                  {s.name} ({s.caseCount}案 · {s.status})
                </option>
              ))}
            </select>
            {activeStudyId && (
              <button
                type="button"
                onClick={async () => {
                  await evalApi.deleteStudy(activeStudyId);
                  setActiveStudyId('');
                  setComparison(null);
                  setJobState(null);
                  await refreshStudyList();
                }}
                className="inline-flex items-center gap-1 rounded-lg border border-rose-500/40 bg-rose-500/10 px-2.5 py-1.5 text-xs text-rose-300 hover:bg-rose-500/20"
              >
                <Trash2 className="h-3.5 w-3.5" />
                删除
              </button>
            )}
          </div>
        </div>

        {/* 扫描控制行 */}
        <div className="mt-3 grid grid-cols-1 gap-3 lg:grid-cols-12">
          <div className="lg:col-span-5">
            <label className="mb-1 block text-[11px] text-slate-400">实验父目录（含基础案与变量案子目录）</label>
            <div className="flex gap-2">
              <input
                value={parentDir}
                onChange={(e) => setParentDir(e.target.value)}
                placeholder="例如 G:\Eventexport"
                className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 text-xs text-slate-100 focus:border-cyan-500 focus:outline-none"
              />
              <button
                type="button"
                disabled={scanning}
                onClick={() => void handleScanDir()}
                className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-cyan-500/50 bg-cyan-500/15 px-3 py-1.5 text-xs font-medium text-cyan-200 hover:bg-cyan-500/25 disabled:opacity-50"
              >
                <FolderSearch className="h-3.5 w-3.5" />
                {scanning ? '扫描中...' : '扫描子方案'}
              </button>
            </div>
          </div>

          <div className="lg:col-span-3">
            <label className="mb-1 block text-[11px] text-slate-400">实验研究名称</label>
            <input
              value={studyName}
              onChange={(e) => setStudyName(e.target.value)}
              className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 text-xs text-slate-100"
            />
          </div>

          <div className="lg:col-span-2">
            <label className="mb-1 block text-[11px] text-slate-400">评估体系</label>
            <select
              value={selectedSystemId}
              onChange={(e) => setSelectedSystemId(e.target.value)}
              className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-slate-100"
            >
              {systems.map((s) => (
                <option key={s.systemId} value={s.systemId}>
                  {s.name}
                </option>
              ))}
            </select>
          </div>

          <div className="flex gap-2 lg:col-span-2">
            <div className="flex-1">
              <label className="mb-1 block text-[11px] text-slate-400">评估视角</label>
              <select
                value={targetSide}
                onChange={(e) => setTargetSide(e.target.value)}
                className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2 py-1.5 text-xs text-slate-100"
              >
                <option value="红方">红方</option>
                <option value="蓝方">蓝方</option>
                <option value="ALL">全阵营</option>
              </select>
            </div>
            <div className="flex-1">
              <label className="mb-1 block text-[11px] text-slate-400">每案局数</label>
              <select
                value={maxRunsPerCase}
                onChange={(e) => setMaxRunsPerCase(Number(e.target.value))}
                className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2 py-1.5 text-xs text-slate-100"
              >
                <option value={0}>全部 MC</option>
                <option value={3}>前 3 局</option>
                <option value={5}>前 5 局</option>
                <option value={10}>前 10 局</option>
              </select>
            </div>
          </div>
        </div>

        {/* 扫描到的方案卡片 */}
        {draftCases.length > 0 && (
          <div className="mt-4 space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-xs font-medium text-slate-300">
                已发现 {draftCases.length} 个方案（勾选参与对比并指定 1 个对照基线）
              </span>
              <button
                type="button"
                disabled={running}
                onClick={() => void handleRunStudy()}
                className="inline-flex items-center gap-1.5 rounded-lg bg-cyan-500 px-4 py-1.5 text-xs font-semibold text-slate-950 hover:bg-cyan-400 disabled:opacity-50"
              >
                {running ? <RefreshCw className="h-3.5 w-3.5 animate-spin" /> : <Play className="h-3.5 w-3.5" />}
                {running ? '批量评估执行中...' : '开始多方案批量评估'}
              </button>
            </div>

            <div className="grid grid-cols-1 gap-2.5 md:grid-cols-2 xl:grid-cols-3">
              {draftCases.map((c) => {
                const isBase = baselineCaseId === c.caseId;
                return (
                  <div
                    key={c.caseId}
                    className={`rounded-lg border p-3 transition ${
                      c.selected
                        ? isBase
                          ? 'border-cyan-500/60 bg-cyan-950/20'
                          : 'border-slate-700 bg-slate-950/70'
                        : 'border-slate-800/70 bg-slate-950/30 opacity-60'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <label className="flex cursor-pointer items-center gap-2 text-xs font-semibold text-slate-100">
                        <input
                          type="checkbox"
                          checked={c.selected}
                          onChange={(e) => {
                            const checked = e.target.checked;
                            setDraftCases((prev) =>
                              prev.map((it) => (it.caseId === c.caseId ? { ...it, selected: checked } : it)),
                            );
                          }}
                        />
                        {c.caseName}
                      </label>
                      <label className="flex cursor-pointer items-center gap-1 text-[11px] text-cyan-300">
                        <input
                          type="radio"
                          name="study_baseline"
                          checked={isBase}
                          onChange={() => setBaselineCaseId(c.caseId)}
                        />
                        设为基线
                      </label>
                    </div>
                    <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-[11px] text-slate-400">
                      <span className="rounded bg-slate-800 px-1.5 py-0.5 text-slate-200">
                        MC × {c.runCount}
                      </span>
                      {c.hasRolloverFiles && (
                        <span className="rounded bg-amber-500/15 px-1.5 py-0.5 text-amber-300">
                          跨零点续写CSV
                        </span>
                      )}
                      {c.csvFileCount > 0 && <span>{c.csvFileCount} 个CSV</span>}
                    </div>
                    <input
                      value={c.factorTag}
                      onChange={(e) => {
                        const val = e.target.value;
                        setDraftCases((prev) =>
                          prev.map((it) => (it.caseId === c.caseId ? { ...it, factorTag: val } : it)),
                        );
                      }}
                      placeholder="输入变量标签，如：预警机前推50km"
                      className="mt-2 w-full rounded border border-slate-800 bg-slate-900 px-2 py-1 text-[11px] text-slate-200"
                    />
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {errorMsg && (
          <div className="mt-3 flex items-center gap-2 rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-200">
            <AlertTriangle className="h-4 w-4 shrink-0" />
            <span>{errorMsg}</span>
          </div>
        )}
      </div>

      {/* 矩阵式实时进度板 */}
      {jobState && (
        <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-4">
          <div className="mb-2 flex items-center justify-between text-xs">
            <span className="font-semibold text-slate-200">
              批量评估矩阵进度：{jobState.completedCells} / {jobState.totalCells}
              {jobState.failedCells > 0 && (
                <span className="ml-2 text-rose-400">（失败 {jobState.failedCells}）</span>
              )}
            </span>
            <span className="text-slate-400">状态：{jobState.status}</span>
          </div>
          <div className="space-y-2">
            {casesInJob.map((row) => (
              <div key={row.caseId} className="flex flex-wrap items-center gap-2">
                <span className="w-36 truncate text-xs font-medium text-slate-300">{row.caseName}</span>
                <div className="flex flex-wrap gap-1.5">
                  {row.cells.map((cell) => (
                    <button
                      key={cell.runId}
                      type="button"
                      title={
                        cell.error
                          ? `MC#${cell.mcRun} 失败: ${cell.error}`
                          : `MC#${cell.mcRun} | 得分: ${cell.overallScore ?? 'N/A'} | ${cell.gateVerdict ?? cell.status}`
                      }
                      onClick={() => {
                        if (onDrillToRun && cell.status !== 'pending' && cell.status !== 'running') {
                          onDrillToRun(cell.runId);
                        }
                      }}
                      className={`min-w-[54px] rounded border px-1.5 py-0.5 text-[11px] font-medium transition hover:opacity-90 ${cellStatusClass(cell.status)}`}
                    >
                      #{cell.mcRun}
                      {typeof cell.overallScore === 'number' ? ` · ${cell.overallScore.toFixed(1)}` : ''}
                    </button>
                  ))}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* 4 联对比分析看板 */}
      {comparison && (
        <div className="space-y-4">
          {/* A. 方案胜负与显著性总览卡 */}
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
            {comparison.overviewCards.map((card: StudyOverviewCard, idx: number) => (
              <div
                key={card.caseId}
                className={`rounded-xl border p-4 ${
                  card.isBaseline
                    ? 'border-cyan-500/50 bg-slate-900/90'
                    : 'border-slate-800 bg-slate-900/75'
                }`}
              >
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <div className="flex items-center gap-2">
                      <span
                        className="inline-block h-2.5 w-2.5 rounded-full"
                        style={{ backgroundColor: CASE_COLORS[idx % CASE_COLORS.length] }}
                      />
                      <h3 className="text-sm font-semibold text-slate-100">{card.caseName}</h3>
                      {card.isBaseline && (
                        <span className="rounded bg-cyan-500/20 px-1.5 py-0.5 text-[10px] text-cyan-200">
                          基线
                        </span>
                      )}
                    </div>
                    <div className="mt-0.5 text-[11px] text-slate-400">{card.factorTag}</div>
                  </div>
                  {!card.isBaseline && card.welch && (
                    <span
                      className={`rounded-full border px-2 py-0.5 text-[11px] font-medium ${sigBadgeStyle(card.welch.sigLabel)}`}
                    >
                      {card.welch.sigLabel} (p={card.welch.pValue.toFixed(3)})
                    </span>
                  )}
                </div>

                <div className="mt-3 flex items-baseline justify-between">
                  <div>
                    <span className="text-2xl font-bold text-slate-50">
                      {card.stats ? card.stats.mean.toFixed(2) : 'N/A'}
                    </span>
                    {card.stats && (
                      <span className="ml-1.5 text-xs text-slate-400">
                        ± {card.stats.std.toFixed(2)}
                      </span>
                    )}
                  </div>
                  {!card.isBaseline && card.deltaFromBaseline !== null && (
                    <span
                      className={`text-sm font-semibold ${
                        card.deltaFromBaseline >= 0 ? 'text-emerald-400' : 'text-rose-400'
                      }`}
                    >
                      {card.deltaFromBaseline >= 0 ? '+' : ''}
                      {card.deltaFromBaseline.toFixed(2)}
                    </span>
                  )}
                </div>

                <div className="mt-2 grid grid-cols-2 gap-2 text-[11px] text-slate-400">
                  <div>
                    95% CI:{' '}
                    {card.stats
                      ? `[${card.stats.ci95[0].toFixed(1)}, ${card.stats.ci95[1].toFixed(1)}]`
                      : 'N/A'}
                  </div>
                  <div>
                    有效局数: {card.completedRuns}/{card.totalRuns}
                  </div>
                  <div>
                    效应量 d:{' '}
                    {card.isBaseline
                      ? '-'
                      : card.cohensD
                        ? `${card.cohensD.d.toFixed(2)} (${card.cohensD.magnitude})`
                        : 'N/A'}
                  </div>
                  <div className={card.disqualifiedCount > 0 ? 'text-rose-300' : 'text-emerald-300'}>
                    红线触发: {card.disqualifiedCount}/{card.totalRuns}
                  </div>
                </div>
              </div>
            ))}
          </div>

          {/* B. 能力雷达 + MC 分布箱线散点图 */}
          <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
            <div className="rounded-xl border border-slate-800 bg-slate-900/75 p-4">
              <div className="mb-2 flex items-center justify-between">
                <span className="text-xs font-semibold text-slate-200">多方案能力维度叠加雷达</span>
                <span className="text-[11px] text-slate-400">虚线=基线，实线=变量案</span>
              </div>
              <div ref={radarRef} className="h-[320px] w-full" />
            </div>

            <div className="rounded-xl border border-slate-800 bg-slate-900/75 p-4">
              <div ref={boxplotRef} className="h-[320px] w-full" />
            </div>
          </div>

          {/* 离群局/典型局下钻详情卡 */}
          {drillRunPoint && (
            <div className="rounded-xl border border-cyan-500/40 bg-cyan-950/20 p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-xs">
                  <Sparkles className="h-4 w-4 text-cyan-300" />
                  <span className="font-semibold text-slate-100">
                    单局下钻：{drillRunPoint.caseName} · MC #{drillRunPoint.mcRun}
                  </span>
                  <span className="rounded bg-slate-800 px-2 py-0.5 text-slate-300">
                    综合得分 {drillRunPoint.overallScore?.toFixed(2) ?? 'N/A'}
                  </span>
                  <span
                    className={`inline-flex items-center gap-1 rounded px-2 py-0.5 ${
                      drillRunPoint.gateVerdict === 'DISQUALIFIED'
                        ? 'bg-rose-500/20 text-rose-200'
                        : 'bg-emerald-500/20 text-emerald-200'
                    }`}
                  >
                    {drillRunPoint.gateVerdict === 'DISQUALIFIED' ? (
                      <ShieldAlert className="h-3 w-3" />
                    ) : (
                      <CheckCircle2 className="h-3 w-3" />
                    )}
                    {drillRunPoint.gateVerdict ?? 'PASS'}
                  </span>
                </div>
                {onDrillToRun && (
                  <button
                    type="button"
                    onClick={() => onDrillToRun(drillRunPoint.runId)}
                    className="inline-flex items-center gap-1 rounded-lg bg-cyan-500 px-3 py-1 text-xs font-semibold text-slate-950 hover:bg-cyan-400"
                  >
                    在评估总览中查看该局证据链
                    <ArrowUpRight className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
            </div>
          )}

          {/* C. 差分热力矩阵表 */}
          <div className="rounded-xl border border-slate-800 bg-slate-900/75 p-4">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="text-xs font-semibold text-slate-100">
                  分层指标差分热力矩阵（点击任意行切换上方箱线图焦点）
                </h3>
              </div>
              <label className="flex cursor-pointer items-center gap-1.5 text-xs text-slate-300">
                <input
                  type="checkbox"
                  checked={onlySignificant}
                  onChange={(e) => setOnlySignificant(e.target.checked)}
                />
                仅看显著差异项 (p &lt; 0.05)
              </label>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-xs">
                <thead>
                  <tr className="border-b border-slate-800 text-left text-slate-400">
                    <th className="py-2 pr-3">体系 / 能力域 / 效果指标</th>
                    {comparison.overviewCards.map((c) => (
                      <th key={c.caseId} className="px-3 py-2 text-center">
                        {c.caseName} {c.isBaseline ? '(基线)' : ''}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {filteredDiffRows.map((row) => {
                    const isFocused = focusNodeId === row.nodeId;
                    return (
                      <tr
                        key={row.nodeId}
                        onClick={() => setFocusNodeId(row.nodeId)}
                        className={`cursor-pointer border-b border-slate-800/60 transition hover:bg-slate-800/40 ${
                          isFocused ? 'bg-cyan-950/30' : ''
                        }`}
                      >
                        <td className="py-2 pr-3 text-slate-200">
                          <span style={{ paddingLeft: `${row.depth * 14}px` }}>
                            {row.depth === 0 ? '◆ ' : row.depth === 1 ? '▸ ' : '· '}
                            {row.label}
                          </span>
                        </td>
                        {comparison.overviewCards.map((c) => {
                          const cell = row.cells[c.caseId];
                          if (!cell?.stats) {
                            return (
                              <td key={c.caseId} className="px-3 py-2 text-center text-slate-500">
                                N/A
                              </td>
                            );
                          }
                          const tint =
                            cell.direction === 'better'
                              ? 'bg-emerald-500/10 text-emerald-200'
                              : cell.direction === 'worse'
                                ? 'bg-rose-500/10 text-rose-200'
                                : 'text-slate-200';
                          return (
                            <td key={c.caseId} className={`px-3 py-2 text-center ${tint}`}>
                              <div className="font-medium">
                                {cell.stats.mean.toFixed(2)} ± {cell.stats.std.toFixed(2)}
                              </div>
                              {!c.isBaseline && cell.delta !== null && (
                                <div className="text-[10px] opacity-85">
                                  Δ {cell.delta >= 0 ? '+' : ''}
                                  {cell.delta.toFixed(2)} {cell.welch ? `(${cell.welch.sigLabel})` : ''}
                                </div>
                              )}
                            </td>
                          );
                        })}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>

          {/* D. 帕累托权衡图 + 导出报告 */}
          <div className="rounded-xl border border-slate-800 bg-slate-900/75 p-4">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <span className="font-semibold text-slate-100">帕累托权衡散点图</span>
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
              {activeStudyId && (
                <a
                  href={evalApi.getStudyReportUrl(activeStudyId)}
                  download={`${activeStudyId}.md`}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-cyan-500/40 bg-cyan-500/15 px-3 py-1.5 text-xs font-medium text-cyan-200 hover:bg-cyan-500/25"
                >
                  <Download className="h-3.5 w-3.5" />
                  导出多方案对比报告 (.md)
                </a>
              )}
            </div>
            <div ref={paretoRef} className="h-[260px] w-full" />
          </div>
        </div>
      )}
    </div>
  );
}
