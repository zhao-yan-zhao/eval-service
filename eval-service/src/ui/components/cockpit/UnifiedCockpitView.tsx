import * as echarts from 'echarts';
import MarkdownIt from 'markdown-it';
import {
  AlertTriangle,
  ArrowUpRight,
  Download,
  ShieldAlert,
  Sparkles,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { EvaluationSystemDag } from '../../../core/types.ts';
import type { StudyComparisonOutput } from '../../../engine/mc-statistics.ts';
import { evalApi, type StoredRunSummary } from '../../api.ts';
import { CockpitView } from '../CockpitView.tsx';
import { CockpitControlBar } from './CockpitControlBar.tsx';
import { CockpitParetoMcdaTab } from './CockpitParetoMcdaTab.tsx';
import {
  deriveCockpitMode,
  groupRunsIntoCases,
  type CaseGroupItem,
  type DrillBreadcrumb,
  type SelectedCaseGroup,
} from './cockpit-grouping.ts';

const mdParser = new MarkdownIt({ html: false, linkify: true, breaks: true });
const CASE_COLORS = ['#22d3ee', '#a78bfa', '#34d399', '#fbbf24', '#fb7185', '#60a5fa'];

interface UnifiedCockpitViewProps {
  runs: StoredRunSummary[];
  selectedRunId: string;
  activeSourceId?: string;
  systems: EvaluationSystemDag[];
  onSelectRun: (runId: string) => void;
  onRefreshAll?: () => void;
  onOpenV4SystemCanvas?: () => void;
  onNavigateToTab?: (tab: 'operators' | 'indicators' | 'systems', targetId?: string) => void;
}

type MultiTabKey = 'diff' | 'pareto_mcda' | 'gates' | 'report';
type SingleMcTabKey = 'stats' | 'runs' | 'report';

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
    cached?: boolean;
    overallScore?: number | null;
    gateVerdict?: string;
    evalId?: string;
    error?: string;
    latencyMs?: number;
  }>;
}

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

export function UnifiedCockpitView({
  runs,
  selectedRunId,
  activeSourceId,
  systems,
  onSelectRun,
  onRefreshAll,
  onOpenV4SystemCanvas,
  onNavigateToTab,
}: UnifiedCockpitViewProps) {
  const [scannedExtraCases, setScannedExtraCases] = useState<CaseGroupItem[]>([]);
  const caseGroups = useMemo(() => {
    const fromRuns = groupRunsIntoCases(runs);
    const merged = [...fromRuns];
    for (const sc of scannedExtraCases) {
      const dup = merged.some(
        (m) =>
          (sc.monteCarloId && m.monteCarloId === sc.monteCarloId) ||
          (sc.dirPath && m.dirPath.toLowerCase() === sc.dirPath.toLowerCase()),
      );
      if (!dup) merged.push(sc);
    }
    return merged;
  }, [runs, scannedExtraCases]);

  const [selectedGroups, setSelectedGroups] = useState<SelectedCaseGroup[]>([]);
  const [selectedSystemId, setSelectedSystemId] = useState(
    () => systems[0]?.systemId ?? 'sys_v4_metrics_guide_full',
  );
  const [targetSide, setTargetSide] = useState<string>('红方');
  const [drillTarget, setDrillTarget] = useState<DrillBreadcrumb | null>(null);

  const [savedStudies, setSavedStudies] = useState<
    Array<{ studyId: string; name: string; systemId: string; caseCount: number; status: string }>
  >([]);
  const [activeStudyId, setActiveStudyId] = useState<string>('');
  const [activeStudyName, setActiveStudyName] = useState<string>('');
  const [comparison, setComparison] = useState<StudyComparisonOutput | null>(null);
  const [jobState, setJobState] = useState<StudyJobState | null>(null);
  const [evaluating, setEvaluating] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const [multiTab, setMultiTab] = useState<MultiTabKey>('diff');
  const [singleMcTab, setSingleMcTab] = useState<SingleMcTabKey>('stats');
  const [onlySignificant, setOnlySignificant] = useState(false);
  const [focusNodeId, setFocusNodeId] = useState<string>('__overall__');

  const radarRef = useRef<HTMLDivElement | null>(null);
  const boxplotRef = useRef<HTMLDivElement | null>(null);

  // Sync default selection from selectedRunId on initial load
  useEffect(() => {
    if (selectedGroups.length > 0 || caseGroups.length === 0) return;
    const matchGroup =
      caseGroups.find((g) => g.runs.some((r) => r.runId === selectedRunId)) ?? caseGroups[0];
    if (!matchGroup) return;
    const targetRun =
      matchGroup.runs.find((r) => r.runId === selectedRunId) ?? matchGroup.runs[0];
    if (!targetRun) return;
    setSelectedGroups([
      {
        caseId: matchGroup.caseId,
        caseName: matchGroup.caseName,
        factorTag: '对照基线',
        dirPath: matchGroup.dirPath,
        csvDir: matchGroup.csvDir,
        isMonteCarlo: matchGroup.isMonteCarlo,
        monteCarloId: matchGroup.monteCarloId,
        isBaseline: true,
        selectedRuns: [targetRun],
      },
    ]);
  }, [caseGroups, selectedGroups.length, selectedRunId]);

  useEffect(() => {
    if (systems.length > 0 && !systems.some((s) => s.systemId === selectedSystemId)) {
      setSelectedSystemId(systems[0]!.systemId);
    }
  }, [systems, selectedSystemId]);

  const refreshStudies = useCallback(async () => {
    try {
      const res = await evalApi.listStudies(50);
      setSavedStudies(res.studies ?? []);
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    void refreshStudies();
  }, [refreshStudies]);

  const mode = useMemo(
    () => deriveCockpitMode(selectedGroups, drillTarget),
    [selectedGroups, drillTarget],
  );

  const singleTargetRunId = useMemo(() => {
    if (drillTarget) return drillTarget.runId;
    if (mode === 'single_run' && selectedGroups[0]?.selectedRuns[0]) {
      return selectedGroups[0].selectedRuns[0].runId;
    }
    return selectedRunId;
  }, [drillTarget, mode, selectedGroups, selectedRunId]);

  const handleLoadSavedStudy = async (studyId: string) => {
    setErrorMsg(null);
    setDrillTarget(null);
    try {
      const res = await evalApi.getStudy(studyId);
      const st = res.study;
      setActiveStudyId(st.studyId);
      setActiveStudyName(st.name);
      setSelectedSystemId(st.systemId);
      setTargetSide(st.targetSide || '红方');
      const nextGroups: SelectedCaseGroup[] = (st.cases ?? []).map((c) => {
        const count = Math.max(1, c.runCount ?? 1);
        const matched = caseGroups.find(
          (cg) =>
            (c.monteCarloId && cg.monteCarloId === c.monteCarloId) ||
            (c.dirPath && cg.dirPath.toLowerCase() === c.dirPath.toLowerCase()),
        );
        const runsList =
          matched?.runs ??
          Array.from({ length: count }, (_, idx) => ({
            runId: `study_${st.studyId}_${c.caseId}_mc${idx + 1}`,
            mcRun: idx + 1,
            label: `第 ${idx + 1} 局`,
            scenarioName: `${c.caseName} 第${idx + 1}局`,
          }));
        return {
          caseId: c.caseId,
          caseName: c.caseName,
          factorTag: c.factorTag || (c.caseId === st.baselineCaseId ? '对照基线' : '变量方案'),
          dirPath: c.dirPath,
          csvDir: c.csvDir,
          isMonteCarlo: runsList.length > 1,
          monteCarloId: c.monteCarloId,
          isBaseline: c.caseId === st.baselineCaseId,
          selectedRuns: runsList,
        };
      });
      setSelectedGroups(nextGroups);
      setComparison(st.comparison ?? null);
      const jRes = await evalApi.getStudyJob(st.studyId);
      setJobState(jRes.job ?? null);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    }
  };

  const handleRunEvaluation = async () => {
    setErrorMsg(null);
    setDrillTarget(null);
    if (mode === 'single_run') {
      // 单局模式下调用 compare-sides 立即刷新
      const targetId = selectedGroups[0]?.selectedRuns[0]?.runId;
      if (!targetId) return;
      onSelectRun(targetId);
      setEvaluating(true);
      try {
        await evalApi.compareV4SystemSides(selectedSystemId, {
          runId: targetId,
          persist: true,
        });
        onRefreshAll?.();
      } catch (err) {
        setErrorMsg(err instanceof Error ? err.message : String(err));
      } finally {
        setEvaluating(false);
      }
      return;
    }

    // 单方案多局 (1×N) 或 多变量案 (M×N) 统一走 Study 批量编排（带缓存复用）
    const active = selectedGroups.filter((g) => g.selectedRuns.length > 0);
    if (active.length === 0) return;
    setEvaluating(true);
    try {
      const baseCase = active.find((c) => c.isBaseline) ?? active[0]!;
      const sysObj = systems.find((s) => s.systemId === selectedSystemId);
      const autoName =
        active.length === 1
          ? `${active[0]!.caseName} (${active[0]!.selectedRuns.length}局稳定性)`
          : `${active.map((a) => a.caseName).join(' vs ')}`;
      const saveRes = await evalApi.saveStudy({
        studyId: activeStudyId || undefined,
        name: autoName,
        systemId: selectedSystemId,
        systemName: sysObj?.name,
        metricGraphId: (sysObj as { metricGraphId?: string } | undefined)?.metricGraphId,
        targetSide,
        baselineCaseId: baseCase.caseId,
        cases: active.map((c) => ({
          caseId: c.caseId,
          caseName: c.caseName,
          factorTag: c.factorTag,
          dirPath: c.dirPath || c.csvDir,
          csvDir: c.csvDir || c.dirPath,
          isBaseline: c.caseId === baseCase.caseId,
          monteCarloId: c.monteCarloId,
          runCount: c.selectedRuns.length,
          selectedTimelineIds: c.selectedRuns
            .map((r) => r.timelineId)
            .filter((t): t is string => Boolean(t)),
        })),
      });
      const sid = saveRes.study.studyId;
      setActiveStudyId(sid);
      setActiveStudyName(autoName);
      const runRes = await evalApi.runStudy(sid, { forceRefresh: false });
      setJobState(runRes.job);
      void refreshStudies();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
      setEvaluating(false);
    }
  };

  // Poll study batch job
  useEffect(() => {
    if (!activeStudyId || jobState?.status !== 'running') {
      if (jobState && jobState.status !== 'running') {
        setEvaluating(false);
      }
      return;
    }
    const timer = window.setInterval(async () => {
      try {
        const res = await evalApi.getStudyJob(activeStudyId);
        if (res.job) {
          setJobState(res.job);
          if (res.job.status !== 'running') {
            setEvaluating(false);
            const st = await evalApi.getStudy(activeStudyId);
            setComparison(st.study.comparison ?? null);
            void refreshStudies();
            onRefreshAll?.();
          }
        }
      } catch {
        // ignore transient poll error
      }
    }, 1200);
    return () => window.clearInterval(timer);
  }, [activeStudyId, jobState?.status, onRefreshAll, refreshStudies]);

  // ECharts Radar for State 2 & State 3
  useEffect(() => {
    if (
      (mode !== 'single_case_mc' && mode !== 'multi_case_compare') ||
      !radarRef.current ||
      !comparison ||
      comparison.radarDimensions.length === 0
    ) {
      return;
    }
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
              type: c.isBaseline && cards.length > 1 ? 'dashed' : 'solid',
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
  }, [comparison, mode]);

  // ECharts Boxplot + Clickable Scatter (in-place drill-down)
  useEffect(() => {
    if (
      (mode !== 'single_case_mc' && mode !== 'multi_case_compare') ||
      !boxplotRef.current ||
      !comparison
    ) {
      return;
    }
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
      meta: DrillBreadcrumb;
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
            fromMode: mode === 'single_case_mc' ? 'single_case_mc' : 'multi_case_compare',
            studyId: activeStudyId,
            studyName: activeStudyName,
            caseName: c.caseName,
            mcRun: rp.mcRun,
            runId: rp.runId,
            evalId: rp.evalId,
          },
        });
      });
    });

    chart.setOption({
      backgroundColor: 'transparent',
      title: {
        text: `${focusTitle} — 局次分布（点击散点原位下钻）`,
        left: 'center',
        top: 2,
        textStyle: { color: '#e2e8f0', fontSize: 12, fontWeight: 600 },
      },
      tooltip: {
        trigger: 'item',
        formatter: (params: unknown) => {
          const p = params as {
            seriesType?: string;
            data?: { meta?: DrillBreadcrumb; value?: number[] };
          };
          if (p.seriesType === 'scatter' && p.data?.meta) {
            return `${p.data.meta.caseName} · 第 ${p.data.meta.mcRun} 局<br/>得分: <b>${p.data.value?.[1]}</b><br/><span style="color:#22d3ee">点击原位进入单局复盘</span>`;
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
          itemStyle: { color: 'rgba(34,211,238,0.12)', borderColor: '#38bdf8' },
        },
        {
          name: '单局散点',
          type: 'scatter',
          symbolSize: 10,
          data: scatterData,
        },
      ],
    });

    chart.on('click', (params: unknown) => {
      const p = params as { seriesType?: string; data?: { meta?: DrillBreadcrumb } };
      if (p.seriesType === 'scatter' && p.data?.meta) {
        onSelectRun(p.data.meta.runId);
        setDrillTarget(p.data.meta);
      }
    });

    const onResize = () => chart.resize();
    window.addEventListener('resize', onResize);
    return () => {
      window.removeEventListener('resize', onResize);
      chart.dispose();
    };
  }, [activeStudyId, activeStudyName, comparison, focusNodeId, mode, onSelectRun]);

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

  const reportHtml = useMemo(() => {
    if (!comparison?.markdownReport) return '';
    return mdParser.render(comparison.markdownReport);
  }, [comparison?.markdownReport]);

  return (
    <div className="space-y-4">
      <CockpitControlBar
        caseGroups={caseGroups}
        selectedGroups={selectedGroups}
        onChangeSelectedGroups={(next) => {
          setDrillTarget(null);
          setSelectedGroups(next);
        }}
        onAddScannedCases={(scanned) => {
          setScannedExtraCases((prev) => [...prev, ...scanned]);
          const nextSel: SelectedCaseGroup[] = scanned.map((g, idx) => ({
            caseId: g.caseId,
            caseName: g.caseName,
            factorTag: idx === 0 ? '对照基线' : '变量方案',
            dirPath: g.dirPath,
            csvDir: g.csvDir,
            isMonteCarlo: g.isMonteCarlo,
            monteCarloId: g.monteCarloId,
            isBaseline: idx === 0,
            selectedRuns: [...g.runs], // 默认全选全部局次
          }));
          setDrillTarget(null);
          setSelectedGroups(nextSel);
          setActiveStudyId('');
        }}
        savedStudies={savedStudies}
        activeStudyId={activeStudyId}
        onSelectSavedStudy={(sid) => void handleLoadSavedStudy(sid)}
        systems={systems}
        selectedSystemId={selectedSystemId}
        onSelectSystemId={setSelectedSystemId}
        targetSide={targetSide}
        onChangeTargetSide={setTargetSide}
        mode={mode}
        drillTarget={drillTarget}
        onExitDrill={() => setDrillTarget(null)}
        evaluating={evaluating}
        onRunEvaluation={() => void handleRunEvaluation()}
      />

      {errorMsg && (
        <div className="flex items-center gap-2 rounded-xl border border-rose-500/40 bg-rose-500/10 px-4 py-2.5 text-xs text-rose-200">
          <AlertTriangle className="h-4 w-4 shrink-0" />
          <span>{errorMsg}</span>
        </div>
      )}

      {/* 态 1（单局复盘 或 原位下钻态）：完整保留原有 CockpitView 实证内核 */}
      {mode === 'single_run' && (
        <CockpitView
          runs={runs}
          selectedRunId={singleTargetRunId}
          activeSourceId={activeSourceId}
          onSelectRun={onSelectRun}
          onOpenV4SystemCanvas={onOpenV4SystemCanvas}
          onNavigateToTab={onNavigateToTab}
        />
      )}

      {/* 态 2 & 态 3 批量矩阵进度条 */}
      {(mode === 'single_case_mc' || mode === 'multi_case_compare') && jobState && (
        <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-3.5">
          <div className="mb-2 flex items-center justify-between text-xs">
            <span className="font-semibold text-slate-200">
              评估矩阵进度：{jobState.completedCells} / {jobState.totalCells}
              {jobState.failedCells > 0 && (
                <span className="ml-2 text-rose-400">（失败 {jobState.failedCells}）</span>
              )}
            </span>
            <span className="text-slate-400">
              {jobState.cells.some((c) => c.cached) && '含缓存秒过局 · '}状态：{jobState.status}
            </span>
          </div>
          <div className="space-y-2">
            {casesInJob.map((row) => (
              <div key={row.caseId} className="flex flex-wrap items-center gap-2">
                <span className="w-36 truncate text-xs font-medium text-slate-300">
                  {row.caseName}
                </span>
                <div className="flex flex-wrap gap-1.5">
                  {row.cells.map((cell) => (
                    <button
                      key={cell.runId}
                      type="button"
                      title={
                        cell.error
                          ? `第${cell.mcRun}局 失败: ${cell.error}`
                          : `第${cell.mcRun}局 | 得分: ${cell.overallScore ?? 'N/A'} | ${cell.cached ? '缓存命中' : `${cell.latencyMs ?? 0}ms`} — 点击原位下钻`
                      }
                      onClick={() => {
                        if (cell.status !== 'pending' && cell.status !== 'running') {
                          onSelectRun(cell.runId);
                          setDrillTarget({
                            fromMode: mode === 'single_case_mc' ? 'single_case_mc' : 'multi_case_compare',
                            studyId: activeStudyId,
                            studyName: activeStudyName,
                            caseName: cell.caseName,
                            mcRun: cell.mcRun,
                            runId: cell.runId,
                            evalId: cell.evalId,
                          });
                        }
                      }}
                      className={`min-w-[66px] rounded border px-1.5 py-0.5 text-[11px] font-medium transition hover:opacity-90 ${cellStatusClass(cell.status)}`}
                    >
                      第{cell.mcRun}局
                      {typeof cell.overallScore === 'number' ? ` · ${cell.overallScore.toFixed(1)}` : ''}
                    </button>
                  ))}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* 态 2 & 态 3 未执行前引导 */}
      {(mode === 'single_case_mc' || mode === 'multi_case_compare') && !comparison && !evaluating && (
        <div className="flex flex-col items-center justify-center rounded-xl border border-dashed border-slate-800 bg-slate-900/40 py-14 text-center">
          <Sparkles className="mb-2 h-7 w-7 text-cyan-400" />
          <p className="text-sm font-medium text-slate-200">
            {mode === 'single_case_mc'
              ? `已选中「${selectedGroups[0]?.caseName}」共 ${selectedGroups[0]?.selectedRuns.length} 局（单方案稳定性模式）`
              : `已选中 ${selectedGroups.length} 个方案参与对照实验（多变量案对比模式）`}
          </p>
          <p className="mt-1 text-xs text-slate-400">
            点击右上角「执行评估」即可启动批量计算（已算过的局自动命中缓存秒过）。
          </p>
        </div>
      )}

      {/* 态 2：单方案 MC 稳定性分析主画布 */}
      {mode === 'single_case_mc' && comparison && comparison.overviewCards[0] && (() => {
        const card = comparison.overviewCards[0]!;
        const cv =
          card.stats && card.stats.mean !== 0
            ? ((card.stats.std / Math.abs(card.stats.mean)) * 100).toFixed(1)
            : 'N/A';
        const sortedPts = card.runPoints
          .filter((p) => typeof p.overallScore === 'number')
          .sort((a, b) => (b.overallScore ?? 0) - (a.overallScore ?? 0));
        const bestPt = sortedPts[0];
        const worstPt = sortedPts[sortedPts.length - 1];

        return (
          <div className="space-y-4">
            <div className="grid grid-cols-1 gap-3 md:grid-cols-4">
              <div className="rounded-xl border border-cyan-500/40 bg-slate-900/85 p-4">
                <div className="text-xs text-slate-400">综合效能（均值 ± 标准差）</div>
                <div className="mt-1 text-2xl font-bold text-slate-50">
                  {card.stats ? `${card.stats.mean.toFixed(2)} ± ${card.stats.std.toFixed(2)}` : 'N/A'}
                </div>
                <div className="mt-1 text-[11px] text-slate-400">
                  95% CI: {card.stats ? `[${card.stats.ci95[0].toFixed(1)}, ${card.stats.ci95[1].toFixed(1)}]` : 'N/A'}
                </div>
              </div>
              <div className="rounded-xl border border-slate-800 bg-slate-900/75 p-4">
                <div className="text-xs text-slate-400">稳定性与极差</div>
                <div className="mt-1 text-2xl font-bold text-cyan-300">CV {cv}%</div>
                <div className="mt-1 text-[11px] text-slate-400">
                  区间: {card.stats ? `${card.stats.min.toFixed(1)} ~ ${card.stats.max.toFixed(1)}` : 'N/A'}
                </div>
              </div>
              <div className="rounded-xl border border-slate-800 bg-slate-900/75 p-4">
                <div className="text-xs text-slate-400">安全红线触发率</div>
                <div
                  className={`mt-1 text-2xl font-bold ${
                    card.disqualifiedCount > 0 ? 'text-rose-400' : 'text-emerald-400'
                  }`}
                >
                  {card.disqualifiedCount} / {card.totalRuns}
                </div>
                <div className="mt-1 text-[11px] text-slate-400">
                  有效局数：{card.completedRuns}/{card.totalRuns}
                </div>
              </div>
              <div className="rounded-xl border border-slate-800 bg-slate-900/75 p-4">
                <div className="text-xs text-slate-400">极值局快捷下钻</div>
                <div className="mt-2 flex flex-col gap-1.5 text-xs">
                  {bestPt && (
                    <button
                      type="button"
                      onClick={() => {
                        onSelectRun(bestPt.runId);
                        setDrillTarget({
                          fromMode: 'single_case_mc',
                          studyId: activeStudyId,
                          studyName: activeStudyName,
                          caseName: card.caseName,
                          mcRun: bestPt.mcRun,
                          runId: bestPt.runId,
                          evalId: bestPt.evalId,
                        });
                      }}
                      className="flex items-center justify-between rounded bg-emerald-500/15 px-2 py-1 text-emerald-200 hover:bg-emerald-500/25"
                    >
                      <span>最佳：第 {bestPt.mcRun} 局 ({bestPt.overallScore?.toFixed(1)})</span>
                      <ArrowUpRight className="h-3.5 w-3.5" />
                    </button>
                  )}
                  {worstPt && (
                    <button
                      type="button"
                      onClick={() => {
                        onSelectRun(worstPt.runId);
                        setDrillTarget({
                          fromMode: 'single_case_mc',
                          studyId: activeStudyId,
                          studyName: activeStudyName,
                          caseName: card.caseName,
                          mcRun: worstPt.mcRun,
                          runId: worstPt.runId,
                          evalId: worstPt.evalId,
                        });
                      }}
                      className="flex items-center justify-between rounded bg-rose-500/15 px-2 py-1 text-rose-200 hover:bg-rose-500/25"
                    >
                      <span>最差：第 {worstPt.mcRun} 局 ({worstPt.overallScore?.toFixed(1)})</span>
                      <ArrowUpRight className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>
              </div>
            </div>

            <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
              <div className="rounded-xl border border-slate-800 bg-slate-900/75 p-4">
                <div className="mb-2 text-xs font-semibold text-slate-200">能力维度均值雷达</div>
                <div ref={radarRef} className="h-[300px] w-full" />
              </div>
              <div className="rounded-xl border border-slate-800 bg-slate-900/75 p-4">
                <div ref={boxplotRef} className="h-[300px] w-full" />
              </div>
            </div>

            <div className="rounded-xl border border-slate-800 bg-slate-900/75 p-4">
              <div className="mb-3 flex gap-2 border-b border-slate-800 pb-2 text-xs">
                <button
                  type="button"
                  onClick={() => setSingleMcTab('stats')}
                  className={`rounded px-3 py-1 ${singleMcTab === 'stats' ? 'bg-cyan-500/20 text-cyan-200' : 'text-slate-400'}`}
                >
                  分层统计树
                </button>
                <button
                  type="button"
                  onClick={() => setSingleMcTab('runs')}
                  className={`rounded px-3 py-1 ${singleMcTab === 'runs' ? 'bg-cyan-500/20 text-cyan-200' : 'text-slate-400'}`}
                >
                  局次明细表 ({card.runPoints.length})
                </button>
                <button
                  type="button"
                  onClick={() => setSingleMcTab('report')}
                  className={`rounded px-3 py-1 ${singleMcTab === 'report' ? 'bg-cyan-500/20 text-cyan-200' : 'text-slate-400'}`}
                >
                  稳定性报告
                </button>
              </div>

              {singleMcTab === 'stats' && (
                <div className="overflow-x-auto">
                  <table className="w-full text-xs">
                    <thead>
                      <tr className="border-b border-slate-800 text-left text-slate-400">
                        <th className="py-2">体系 / 能力域 / 效果指标</th>
                        <th className="py-2 text-center">均值 ± SD</th>
                        <th className="py-2 text-center">中位数</th>
                        <th className="py-2 text-center">区间 (Min ~ Max)</th>
                      </tr>
                    </thead>
                    <tbody>
                      {comparison.diffMatrix.map((row) => {
                        const st = row.cells[card.caseId]?.stats;
                        return (
                          <tr
                            key={row.nodeId}
                            onClick={() => setFocusNodeId(row.nodeId)}
                            className={`cursor-pointer border-b border-slate-800/60 hover:bg-slate-800/40 ${focusNodeId === row.nodeId ? 'bg-cyan-950/30' : ''}`}
                          >
                            <td className="py-2 text-slate-200">
                              <span style={{ paddingLeft: `${row.depth * 14}px` }}>{row.label}</span>
                            </td>
                            <td className="py-2 text-center text-slate-100">
                              {st ? `${st.mean.toFixed(2)} ± ${st.std.toFixed(2)}` : 'N/A'}
                            </td>
                            <td className="py-2 text-center text-slate-300">{st ? st.median.toFixed(2) : '-'}</td>
                            <td className="py-2 text-center text-slate-400">
                              {st ? `${st.min.toFixed(1)} ~ ${st.max.toFixed(1)}` : '-'}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}

              {singleMcTab === 'runs' && (
                <div className="overflow-x-auto">
                  <table className="w-full text-xs">
                    <thead>
                      <tr className="border-b border-slate-800 text-left text-slate-400">
                        <th className="py-2">局次</th>
                        <th className="py-2">综合得分</th>
                        <th className="py-2">门控裁决</th>
                        <th className="py-2 text-right">操作</th>
                      </tr>
                    </thead>
                    <tbody>
                      {card.runPoints.map((rp) => (
                        <tr key={rp.runId} className="border-b border-slate-800/60">
                          <td className="py-2 text-slate-100">第 {rp.mcRun} 局</td>
                          <td className="py-2 font-mono text-cyan-200">{rp.overallScore?.toFixed(2) ?? 'N/A'}</td>
                          <td className="py-2">{rp.gateVerdict ?? 'PASS'}</td>
                          <td className="py-2 text-right">
                            <button
                              type="button"
                              onClick={() => {
                                onSelectRun(rp.runId);
                                setDrillTarget({
                                  fromMode: 'single_case_mc',
                                  studyId: activeStudyId,
                                  studyName: activeStudyName,
                                  caseName: card.caseName,
                                  mcRun: rp.mcRun,
                                  runId: rp.runId,
                                  evalId: rp.evalId,
                                });
                              }}
                              className="inline-flex items-center gap-1 rounded bg-cyan-500/15 px-2 py-0.5 text-cyan-200 hover:bg-cyan-500/30"
                            >
                              原位复盘
                              <ArrowUpRight className="h-3 w-3" />
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}

              {singleMcTab === 'report' && (
                <div
                  className="prose prose-invert prose-sm max-w-none"
                  dangerouslySetInnerHTML={{ __html: reportHtml }}
                />
              )}
            </div>
          </div>
        );
      })()}

      {/* 态 3：多变量案对照实验主画布 */}
      {mode === 'multi_case_compare' && comparison && (
        <div className="space-y-4">
          {/* A. 方案胜负与显著性总览卡 */}
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
            {comparison.overviewCards.map((card, idx) => (
              <div
                key={card.caseId}
                className={`rounded-xl border p-4 ${
                  card.isBaseline ? 'border-cyan-500/50 bg-slate-900/90' : 'border-slate-800 bg-slate-900/75'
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
                      <span className="ml-1.5 text-xs text-slate-400">± {card.stats.std.toFixed(2)}</span>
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
                        : '样本不足'}
                  </div>
                  <div className={card.disqualifiedCount > 0 ? 'text-rose-300' : 'text-emerald-300'}>
                    红线触发: {card.disqualifiedCount}/{card.totalRuns}
                  </div>
                </div>
              </div>
            ))}
          </div>

          {/* B. 能力雷达 + 箱线散点联动 */}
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

          {/* C. 4 个统一明细 Tab */}
          <div className="rounded-xl border border-slate-800 bg-slate-900/75 p-4">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 pb-2 text-xs">
              <div className="flex flex-wrap gap-1.5">
                <button
                  type="button"
                  onClick={() => setMultiTab('diff')}
                  className={`rounded-lg px-3 py-1.5 font-medium ${multiTab === 'diff' ? 'bg-cyan-500/20 text-cyan-200' : 'text-slate-400 hover:text-slate-200'}`}
                >
                  分层差分热力矩阵
                </button>
                <button
                  type="button"
                  onClick={() => setMultiTab('pareto_mcda')}
                  className={`rounded-lg px-3 py-1.5 font-medium ${multiTab === 'pareto_mcda' ? 'bg-cyan-500/20 text-cyan-200' : 'text-slate-400 hover:text-slate-200'}`}
                >
                  帕累托与 MCDA 排序
                </button>
                <button
                  type="button"
                  onClick={() => setMultiTab('gates')}
                  className={`rounded-lg px-3 py-1.5 font-medium ${multiTab === 'gates' ? 'bg-cyan-500/20 text-cyan-200' : 'text-slate-400 hover:text-slate-200'}`}
                >
                  门控风险对比
                </button>
                <button
                  type="button"
                  onClick={() => setMultiTab('report')}
                  className={`rounded-lg px-3 py-1.5 font-medium ${multiTab === 'report' ? 'bg-cyan-500/20 text-cyan-200' : 'text-slate-400 hover:text-slate-200'}`}
                >
                  多方案评审报告
                </button>
              </div>

              {multiTab === 'diff' && (
                <label className="flex cursor-pointer items-center gap-1.5 text-xs text-slate-300">
                  <input
                    type="checkbox"
                    checked={onlySignificant}
                    onChange={(e) => setOnlySignificant(e.target.checked)}
                  />
                  仅看显著差异项 (p &lt; 0.05)
                </label>
              )}
              {multiTab === 'report' && activeStudyId && (
                <a
                  href={evalApi.getStudyReportUrl(activeStudyId)}
                  download={`${activeStudyId}.md`}
                  className="inline-flex items-center gap-1 rounded-lg border border-cyan-500/40 bg-cyan-500/15 px-2.5 py-1 text-xs text-cyan-200 hover:bg-cyan-500/25"
                >
                  <Download className="h-3.5 w-3.5" />
                  导出 Markdown
                </a>
              )}
            </div>

            {multiTab === 'diff' && (
              <div className="overflow-x-auto">
                <table className="w-full border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-slate-800 text-left text-slate-400">
                      <th className="py-2 pr-3">体系 / 能力域 / 效果指标（点击切换箱线图焦点）</th>
                      {comparison.overviewCards.map((c) => (
                        <th key={c.caseId} className="px-3 py-2 text-center">
                          {c.caseName} {c.isBaseline ? '(基线)' : ''}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {filteredDiffRows.map((row) => (
                      <tr
                        key={row.nodeId}
                        onClick={() => setFocusNodeId(row.nodeId)}
                        className={`cursor-pointer border-b border-slate-800/60 transition hover:bg-slate-800/40 ${
                          focusNodeId === row.nodeId ? 'bg-cyan-950/30' : ''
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
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            {multiTab === 'pareto_mcda' && (
              <CockpitParetoMcdaTab studyId={activeStudyId} comparison={comparison} />
            )}

            {multiTab === 'gates' && (
              <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                {comparison.overviewCards.map((c) => (
                  <div key={c.caseId} className="rounded-lg border border-slate-800 bg-slate-950/60 p-3">
                    <div className="mb-2 flex items-center justify-between text-xs font-semibold text-slate-100">
                      <span>{c.caseName}</span>
                      <span
                        className={`inline-flex items-center gap-1 ${
                          c.disqualifiedCount > 0 ? 'text-rose-300' : 'text-emerald-300'
                        }`}
                      >
                        <ShieldAlert className="h-3.5 w-3.5" />
                        硬红线 {c.disqualifiedCount}/{c.totalRuns} · 预警 {c.warningCount}/{c.totalRuns}
                      </span>
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {c.runPoints.map((rp) => (
                        <button
                          key={rp.runId}
                          type="button"
                          onClick={() => {
                            onSelectRun(rp.runId);
                            setDrillTarget({
                              fromMode: 'multi_case_compare',
                              studyId: activeStudyId,
                              studyName: activeStudyName,
                              caseName: c.caseName,
                              mcRun: rp.mcRun,
                              runId: rp.runId,
                              evalId: rp.evalId,
                            });
                          }}
                          className={`rounded border px-2 py-0.5 text-[11px] ${
                            rp.gateVerdict === 'DISQUALIFIED'
                              ? 'border-rose-500/50 bg-rose-500/20 text-rose-200'
                              : rp.gateVerdict === 'WARNING'
                                ? 'border-amber-500/50 bg-amber-500/20 text-amber-200'
                                : 'border-emerald-500/40 bg-emerald-500/15 text-emerald-200'
                          }`}
                        >
                          第{rp.mcRun}局: {rp.gateVerdict ?? 'PASS'}
                        </button>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            )}

            {multiTab === 'report' && (
              <div
                className="prose prose-invert prose-sm max-w-none"
                dangerouslySetInnerHTML={{ __html: reportHtml }}
              />
            )}
          </div>
        </div>
      )}
    </div>
  );
}
