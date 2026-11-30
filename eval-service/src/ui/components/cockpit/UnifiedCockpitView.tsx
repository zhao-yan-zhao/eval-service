import * as echarts from 'echarts';
import MarkdownIt from 'markdown-it';
import {
  AlertTriangle,
  ArrowLeft,
  ArrowUpRight,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Download,
  PanelLeft,
  Plus,
  RotateCcw,
  Sparkles,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { EvaluationSystemDag } from '../../../core/types.ts';
import type { StudyComparisonOutput, StudyDiffMatrixRow } from '../../../engine/mc-statistics.ts';
import {
  evalApi,
  type StoredRunSummary,
  type StoredV4EvalRecord,
  type StoredV4EvalSummary,
} from '../../api.ts';
import { CockpitView } from '../CockpitView.tsx';
import {
  CockpitArchiveSidebar,
  type SavedStudySummary,
} from './CockpitArchiveSidebar.tsx';
import { CockpitEvalConfigPanel } from './CockpitEvalConfigPanel.tsx';
import { CockpitParetoMcdaTab } from './CockpitParetoMcdaTab.tsx';
import {
  deriveCockpitMode,
  groupRunsIntoCases,
  isSameCaseIdentity,
  type CaseGroupItem,
  type DrillBreadcrumb,
  type SelectedCaseGroup,
} from './cockpit-grouping.ts';

const mdParser = new MarkdownIt({ html: false, linkify: true, breaks: true });
const CASE_COLORS = ['#22d3ee', '#a78bfa', '#34d399', '#fbbf24', '#fb7185', '#60a5fa'];
const EMPTY_SELECTED_GROUPS: SelectedCaseGroup[] = [];

function formatShortDimName(raw: string): string {
  const cleaned = raw
    .replace(/[（(][^）)]*[）)]/g, '')
    .replace(/(综合效能|综合效果|专项评估|效果评估|综合评估|效果)$/g, '')
    .trim();
  return cleaned || raw;
}

function wrapRadarLabel(label: string): string {
  if (label.length <= 6) return label;
  if (label.length <= 12) {
    const mid = Math.ceil(label.length / 2);
    return `${label.slice(0, mid)}\n${label.slice(mid)}`;
  }
  return `${label.slice(0, 6)}\n${label.slice(6, 11)}…`;
}

interface UnifiedCockpitViewProps {
  runs: StoredRunSummary[];
  selectedRunId: string;
  activeSourceId?: string;
  systems: EvaluationSystemDag[];
  initialStudyId?: string;
  initialEvalId?: string;
  onSelectRun: (runId: string) => void;
  onRefreshAll?: () => void;
  onOpenV4SystemCanvas?: () => void;
  onNavigateToTab?: (tab: 'operators' | 'indicators' | 'systems', targetId?: string) => void;
}

type MultiTabKey = 'diff' | 'pareto_mcda' | 'report';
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

function cellDotClass(status: string): string {
  switch (status) {
    case 'done':
      return 'bg-emerald-400';
    case 'warning':
      return 'bg-amber-400';
    case 'disqualified':
    case 'failed':
      return 'bg-rose-400';
    case 'running':
      return 'bg-cyan-400 animate-pulse';
    default:
      return 'bg-slate-500';
  }
}

function formatMetaSide(side?: string): string {
  if (!side || side === 'ALL') return '红蓝双方';
  return side;
}

export function UnifiedCockpitView({
  runs,
  selectedRunId,
  activeSourceId,
  systems,
  onSelectRun,
  initialStudyId,
  initialEvalId,
  onRefreshAll,
  onOpenV4SystemCanvas,
  onNavigateToTab,
}: UnifiedCockpitViewProps) {
  const [scannedExtraCases, setScannedExtraCases] = useState<CaseGroupItem[]>([]);
  const caseGroups = useMemo(() => {
    const fromRuns = groupRunsIntoCases(runs);
    const merged = [...fromRuns];
    for (const sc of scannedExtraCases) {
      if (!merged.some((m) => isSameCaseIdentity(m, sc))) {
        merged.push(sc);
      }
    }
    return merged;
  }, [runs, scannedExtraCases]);

  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [configPanelOpen, setConfigPanelOpen] = useState(false);
  const [configModeTitle, setConfigModeTitle] = useState<'新建评估' | '基于当前配置调整并重跑'>('新建评估');
  const [matrixExpanded, setMatrixExpanded] = useState(false);

  const [selectedGroups, setSelectedGroups] = useState<SelectedCaseGroup[]>([]);
  const [selectedSystemId, setSelectedSystemId] = useState(
    () =>
      systems.find((s) => s.systemId === 'sys_v4_metrics_guide_full')?.systemId ??
      systems[0]?.systemId ??
      'sys_v4_metrics_guide_full',
  );
  const [targetSide, setTargetSide] = useState<string>('ALL');
  const [drillTarget, setDrillTarget] = useState<DrillBreadcrumb | null>(null);
  const [singleEvalTrigger, setSingleEvalTrigger] = useState(0);
  const [singleEvaluating, setSingleEvaluating] = useState(false);

  const [savedStudies, setSavedStudies] = useState<SavedStudySummary[]>([]);
  const [savedSingleEvals, setSavedSingleEvals] = useState<StoredV4EvalSummary[]>([]);
  const [studyCaseIdsById, setStudyCaseIdsById] = useState<Record<string, string[]>>({});
  const [activeStudyId, setActiveStudyId] = useState<string>('');
  const [activeStudyName, setActiveStudyName] = useState<string>('');
  const [activeStudyTime, setActiveStudyTime] = useState<string>('');
  const [activeSingleEvalId, setActiveSingleEvalId] = useState<string>(() => initialEvalId ?? '');
  const appliedDeepLinkStudyRef = useRef<string>('');
  const [comparison, setComparison] = useState<StudyComparisonOutput | null>(null);
  const [jobState, setJobState] = useState<StudyJobState | null>(null);
  const [evaluating, setEvaluating] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const [multiTab, setMultiTab] = useState<MultiTabKey>('diff');
  const [singleMcTab, setSingleMcTab] = useState<SingleMcTabKey>('stats');
  const [onlySignificant, setOnlySignificant] = useState(false);
  const [focusNodeId, setFocusNodeId] = useState<string>('__overall__');
  const [collapsedDiffNodes, setCollapsedDiffNodes] = useState<Set<string>>(() => new Set());
  const [hideObjectiveMetrics, setHideObjectiveMetrics] = useState(false);

  const radarRef = useRef<HTMLDivElement | null>(null);
  const boxplotRef = useRef<HTMLDivElement | null>(null);
  const prevExternalRunIdRef = useRef<string>(selectedRunId);

  // Sync default selection from selectedRunId on initial load or external run switch
  useEffect(() => {
    const externalChanged = selectedRunId !== prevExternalRunIdRef.current;
    prevExternalRunIdRef.current = selectedRunId;
    if (selectedGroups.length > 0 && !externalChanged) return;
    if (caseGroups.length === 0) return;
    if (externalChanged && selectedGroups.some((g) => g.selectedRuns.some((r) => r.runId === selectedRunId))) {
      return;
    }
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
  }, [caseGroups, selectedGroups, selectedRunId]);

  const handleChangeSelectedGroups = useCallback(
    (next: SelectedCaseGroup[]) => {
      setSelectedGroups(next);
      const firstRunId = next[0]?.selectedRuns[0]?.runId;
      if (firstRunId && firstRunId !== selectedRunId && runs.some((r) => r.runId === firstRunId)) {
        prevExternalRunIdRef.current = firstRunId;
        onSelectRun(firstRunId);
      }
    },
    [onSelectRun, runs, selectedRunId],
  );

  useEffect(() => {
    if (systems.length > 0 && !systems.some((s) => s.systemId === selectedSystemId)) {
      const preferred =
        systems.find((s) => s.systemId === 'sys_v4_metrics_guide_full') ?? systems[0]!;
      setSelectedSystemId(preferred.systemId);
    }
  }, [systems, selectedSystemId]);

  const refreshArchives = useCallback(async () => {
    try {
      const [stRes, evRes] = await Promise.all([
        evalApi.listStudies(50).catch(() => ({ ok: true, studies: [] as SavedStudySummary[] })),
        evalApi.listV4Evaluations(undefined, 80).catch(() => ({ ok: true, evaluations: [] as StoredV4EvalSummary[] })),
      ]);
      setSavedStudies(stRes.studies ?? []);
      setSavedSingleEvals(evRes.evaluations ?? []);
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    void refreshArchives();
  }, [refreshArchives]);

  useEffect(() => {
    if (!initialStudyId || appliedDeepLinkStudyRef.current === initialStudyId) return;
    appliedDeepLinkStudyRef.current = initialStudyId;
    void handleLoadSavedStudy(initialStudyId);
  });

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
    setConfigPanelOpen(false);
    try {
      const res = await evalApi.getStudy(studyId);
      const st = res.study;
      setActiveStudyId(st.studyId);
      setActiveStudyName(st.name);
      setActiveStudyTime(st.updatedAt || st.createdAt);
      setActiveSingleEvalId('');
      setSelectedSystemId(st.systemId);
      setTargetSide(st.targetSide || 'ALL');
      setStudyCaseIdsById((prev) => ({
        ...prev,
        [st.studyId]: (st.cases ?? []).map((c) => c.caseId),
      }));
      const rawGroups: SelectedCaseGroup[] = (st.cases ?? []).map((c) => {
        const count = Math.max(1, c.runCount ?? 1);
        const matched = caseGroups.find((cg) => isSameCaseIdentity(cg, c));
        const runsList =
          matched?.runs ??
          Array.from({ length: count }, (_, idx) => ({
            runId: `study_${st.studyId}_${c.caseId}_mc${idx + 1}`,
            mcRun: idx + 1,
            label: `第 ${idx + 1} 局`,
            scenarioName: `${c.caseName} 第${idx + 1}局`,
          }));
        return {
          caseId: matched?.caseId ?? c.caseId,
          caseName: c.caseName,
          factorTag: c.factorTag || (c.caseId === st.baselineCaseId ? '对照基线' : '变量方案'),
          dirPath: c.dirPath,
          csvDir: c.csvDir,
          isMonteCarlo: runsList.length > 1,
          monteCarloId: c.monteCarloId ?? matched?.monteCarloId,
          isBaseline: c.caseId === st.baselineCaseId,
          selectedRuns: runsList,
        };
      });
      const nextGroups: SelectedCaseGroup[] = [];
      for (const item of rawGroups) {
        if (!nextGroups.some((x) => isSameCaseIdentity(x, item))) {
          nextGroups.push(item);
        }
      }
      if (nextGroups.length > 0 && !nextGroups.some((x) => x.isBaseline)) {
        nextGroups[0] = { ...nextGroups[0]!, isBaseline: true, factorTag: '对照基线' };
      }
      setSelectedGroups(nextGroups);
      setComparison(st.comparison ?? null);
      const jRes = await evalApi.getStudyJob(st.studyId);
      const loadedJob = jRes.job ?? null;
      setJobState(loadedJob);
      setMatrixExpanded(loadedJob?.status === 'running');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    }
  };

  const handleSelectSingleEval = useCallback(
    (ev: StoredV4EvalSummary) => {
      setErrorMsg(null);
      setDrillTarget(null);
      setConfigPanelOpen(false);
      setActiveStudyId('');
      setActiveStudyName('');
      setActiveStudyTime('');
      setComparison(null);
      setJobState(null);
      setActiveSingleEvalId(ev.evalId);
      setSelectedSystemId(ev.systemId);
      setTargetSide('ALL');

      const matchGroup = caseGroups.find((g) => g.runs.some((r) => r.runId === ev.runId));
      if (matchGroup) {
        const targetRun =
          matchGroup.runs.find((r) => r.runId === ev.runId) ?? matchGroup.runs[0]!;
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
      }
      prevExternalRunIdRef.current = ev.runId;
      onSelectRun(ev.runId);
    },
    [caseGroups, onSelectRun],
  );

  const handleRenameStudy = useCallback(
    async (studyId: string, newName: string) => {
      try {
        const res = await evalApi.getStudy(studyId);
        const st = res.study;
        await evalApi.saveStudy({
          studyId: st.studyId,
          name: newName,
          description: st.description,
          systemId: st.systemId,
          systemName: st.systemName,
          metricGraphId: st.metricGraphId,
          targetSide: st.targetSide,
          baselineCaseId: st.baselineCaseId,
          cases: st.cases,
        });
        if (activeStudyId === studyId) {
          setActiveStudyName(newName);
        }
        await refreshArchives();
      } catch (err) {
        setErrorMsg(err instanceof Error ? err.message : String(err));
      }
    },
    [activeStudyId, refreshArchives],
  );

  const handleDeleteStudy = useCallback(
    async (studyId: string) => {
      try {
        await evalApi.deleteStudy(studyId);
        if (activeStudyId === studyId) {
          setActiveStudyId('');
          setActiveStudyName('');
          setActiveStudyTime('');
          setComparison(null);
          setJobState(null);
          setDrillTarget(null);
          const fallbackGroup = caseGroups[0];
          const fallbackRun = fallbackGroup?.runs[0];
          if (fallbackGroup && fallbackRun) {
            setSelectedGroups([
              {
                caseId: fallbackGroup.caseId,
                caseName: fallbackGroup.caseName,
                factorTag: '对照基线',
                dirPath: fallbackGroup.dirPath,
                csvDir: fallbackGroup.csvDir,
                isMonteCarlo: fallbackGroup.isMonteCarlo,
                monteCarloId: fallbackGroup.monteCarloId,
                isBaseline: true,
                selectedRuns: [fallbackRun],
              },
            ]);
          }
        }
        await refreshArchives();
      } catch (err) {
        setErrorMsg(err instanceof Error ? err.message : String(err));
      }
    },
    [activeStudyId, caseGroups, refreshArchives],
  );

  const handleDeleteSingleEval = useCallback(
    async (evalId: string) => {
      try {
        await evalApi.deleteV4Evaluation(evalId);
        if (activeSingleEvalId === evalId) {
          setActiveSingleEvalId('');
        }
        await refreshArchives();
      } catch (err) {
        setErrorMsg(err instanceof Error ? err.message : String(err));
      }
    },
    [activeSingleEvalId, refreshArchives],
  );

  const handleStartFromPanel = async (cfg: {
    selectedGroups: SelectedCaseGroup[];
    systemId: string;
    targetSide: string;
    taskName: string;
    forceRefresh: boolean;
  }) => {
    setErrorMsg(null);
    setDrillTarget(null);
    const active = cfg.selectedGroups.filter((g) => g.selectedRuns.length > 0);
    if (active.length === 0) return;

    setSelectedSystemId(cfg.systemId);
    setTargetSide(cfg.targetSide);
    handleChangeSelectedGroups(active);

    const nextMode = deriveCockpitMode(active, null);
    if (nextMode === 'single_run') {
      const targetId = active[0]?.selectedRuns[0]?.runId || selectedRunId;
      if (!targetId) return;
      setActiveStudyId('');
      setActiveStudyName('');
      setActiveStudyTime('');
      setComparison(null);
      setJobState(null);
      setActiveSingleEvalId('');
      if (targetId !== selectedRunId) {
        prevExternalRunIdRef.current = targetId;
        onSelectRun(targetId);
      }
      setConfigPanelOpen(false);
      setSingleEvalTrigger((n) => n + 1);
      return;
    }

    // 1×N MC 或 M×N 多变量案对照：始终创建新档案，立即清空旧图展示实时进度矩阵
    setComparison(null);
    setJobState(null);
    setEvaluating(true);
    setMatrixExpanded(true);
    setConfigPanelOpen(false);
    try {
      const baseCase = active.find((c) => c.isBaseline) ?? active[0]!;
      const sysObj = systems.find((s) => s.systemId === cfg.systemId);
      const saveRes = await evalApi.saveStudy({
        studyId: undefined,
        name: cfg.taskName,
        systemId: cfg.systemId,
        systemName: sysObj?.name,
        metricGraphId: (sysObj as { metricGraphId?: string } | undefined)?.metricGraphId,
        targetSide: cfg.targetSide,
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
      setActiveStudyName(cfg.taskName);
      setActiveStudyTime(new Date().toISOString());
      setActiveSingleEvalId('');
      setStudyCaseIdsById((prev) => ({
        ...prev,
        [sid]: active.map((c) => c.caseId),
      }));
      const runRes = await evalApi.runStudy(sid, { forceRefresh: cfg.forceRefresh });
      setJobState(runRes.job);
      if (runRes.job.status !== 'running') {
        setMatrixExpanded(false);
        setEvaluating(false);
        try {
          const st = await evalApi.getStudy(sid);
          setComparison(st.study.comparison ?? null);
        } catch {
          // ignore fetch fallback
        }
      }
      void refreshArchives();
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
            setMatrixExpanded(false);
            const st = await evalApi.getStudy(activeStudyId);
            setComparison(st.study.comparison ?? null);
            void refreshArchives();
            onRefreshAll?.();
          }
        }
      } catch {
        // ignore transient poll error
      }
    }, 1200);
    return () => window.clearInterval(timer);
  }, [activeStudyId, jobState?.status, onRefreshAll, refreshArchives]);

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
      tooltip: {
        trigger: 'item',
        formatter: (params: unknown) => {
          const p = params as { name?: string; value?: number[] };
          const vals = Array.isArray(p.value) ? p.value : [];
          const lines = dims.map((d, idx) => `${d.label}: <b>${vals[idx] ?? '--'}</b>`);
          return `<b>${p.name ?? ''}</b><br/>${lines.join('<br/>')}`;
        },
      },
      legend: {
        bottom: 0,
        textStyle: { color: '#cbd5e1', fontSize: 11 },
        data: cards.map((c) => c.caseName),
      },
      radar: {
        radius: '58%',
        center: ['50%', '46%'],
        indicator: dims.map((d) => ({
          name: wrapRadarLabel(formatShortDimName(d.label)),
          max: 100,
        })),
        axisName: { color: '#cbd5e1', fontSize: 11, lineHeight: 14 },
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
        text: `${focusTitle} — 局次分布（点击散点查看单局）`,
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

  const diffTreeMeta = useMemo(() => {
    const rows = comparison?.diffMatrix ?? [];
    const childParentIds = new Set<string>();
    const childrenByParent = new Set<string>();
    const hasChildrenMap = new Map<string, boolean>();
    const effectWithMetrics = new Set<string>();

    for (let i = 0; i < rows.length; i++) {
      const r = rows[i]!;
      if (r.parentId) childrenByParent.add(r.parentId);
      if ((r.nodeType === 'metric' || r.isObjectiveMetric) && r.parentId) {
        effectWithMetrics.add(r.parentId);
      }
      const next = rows[i + 1];
      if (next && next.depth > r.depth && r.nodeType !== 'metric') {
        childParentIds.add(r.nodeId);
        if (next.nodeType === 'metric' || next.isObjectiveMetric) {
          effectWithMetrics.add(r.nodeId);
        }
      }
    }
    for (const r of rows) {
      hasChildrenMap.set(
        r.nodeId,
        r.nodeType !== 'metric' && (childrenByParent.has(r.nodeId) || childParentIds.has(r.nodeId)),
      );
    }
    return { hasChildrenMap, effectWithMetrics };
  }, [comparison]);

  const toggleDiffCollapse = useCallback((nodeId: string) => {
    setCollapsedDiffNodes((prev) => {
      const next = new Set(prev);
      if (next.has(nodeId)) next.delete(nodeId);
      else next.add(nodeId);
      return next;
    });
  }, []);

  const visibleHierarchyRows = useMemo(() => {
    const rows = comparison?.diffMatrix ?? [];
    const out: StudyDiffMatrixRow[] = [];
    const stack: Array<{ depth: number; collapsed: boolean }> = [];
    for (const row of rows) {
      while (stack.length > 0 && stack[stack.length - 1]!.depth >= row.depth) {
        stack.pop();
      }
      const hiddenByAncestor = stack.some((s) => s.collapsed);
      const isMetric = row.nodeType === 'metric' || row.isObjectiveMetric;
      if (!hiddenByAncestor && !(hideObjectiveMetrics && isMetric)) {
        out.push(row);
      }
      stack.push({
        depth: row.depth,
        collapsed: hiddenByAncestor || collapsedDiffNodes.has(row.nodeId),
      });
    }
    return out;
  }, [comparison, collapsedDiffNodes, hideObjectiveMetrics]);

  const filteredDiffRows = useMemo(() => {
    if (!comparison) return [];
    if (!onlySignificant) return visibleHierarchyRows;
    return comparison.diffMatrix.filter((row) => {
      if (row.depth === 0) return true;
      const isMetric = row.nodeType === 'metric' || row.isObjectiveMetric;
      if (hideObjectiveMetrics && isMetric) return false;
      return Object.entries(row.cells).some(
        ([cid, cell]) => cid !== comparison.baselineCaseId && cell.welch && cell.welch.pValue < 0.05,
      );
    });
  }, [comparison, onlySignificant, visibleHierarchyRows, hideObjectiveMetrics]);

  const metricsAreCollapsed = hideObjectiveMetrics;

  const toggleMetricsCollapsed = useCallback(() => {
    setHideObjectiveMetrics((prev) => !prev);
  }, []);

  const renderHierarchyNodeLabel = (row: StudyDiffMatrixRow) => {
    const hasChildren = Boolean(diffTreeMeta.hasChildrenMap.get(row.nodeId));
    const isCollapsed = collapsedDiffNodes.has(row.nodeId);
    const isMetric = row.nodeType === 'metric' || row.isObjectiveMetric;
    return (
      <div
        className="flex items-center gap-1.5"
        style={{ paddingLeft: `${row.depth * 16}px` }}
      >
        {hasChildren ? (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              toggleDiffCollapse(row.nodeId);
            }}
            title={isCollapsed ? '展开子节点' : '折叠子节点'}
            className="rounded p-0.5 text-slate-400 hover:bg-slate-800 hover:text-slate-100 cursor-pointer"
          >
            {isCollapsed ? (
              <ChevronRight className="h-3.5 w-3.5" />
            ) : (
              <ChevronDown className="h-3.5 w-3.5" />
            )}
          </button>
        ) : (
          <span className="inline-block w-4 text-center text-slate-500">
            {row.depth === 0 ? '◆' : '·'}
          </span>
        )}
        <span
          className={
            row.depth === 0
              ? 'font-semibold text-slate-50'
              : row.depth === 1
                ? 'font-medium text-cyan-100'
                : isMetric
                  ? 'text-slate-300'
                  : 'text-slate-200'
          }
        >
          {row.label}
        </span>
        {typeof row.weight === 'number' && row.weight > 0 && row.depth > 0 && !isMetric && (
          <span className="rounded bg-slate-800 px-1.5 py-0.5 font-mono text-[10px] text-slate-400">
            {(row.weight * 100).toFixed(0)}%
          </span>
        )}
        {isMetric && (
          <span className="rounded border border-cyan-500/35 bg-cyan-500/10 px-1.5 py-0.5 text-[10px] text-cyan-300">
            客观指标
          </span>
        )}
      </div>
    );
  };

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

  const isEvaluating = mode === 'single_run' ? singleEvaluating : evaluating;
  const visibleSingleCount = savedSingleEvals.filter((e) => !e.runId.startsWith('study_')).length;
  const totalArchiveCount = savedStudies.length + visibleSingleCount;
  const activeArchiveKey =
    mode !== 'single_run' && activeStudyId
      ? `study:${activeStudyId}`
      : activeSingleEvalId
        ? `single:${activeSingleEvalId}`
        : '';

  const currentSystemName =
    systems.find((s) => s.systemId === selectedSystemId)?.name ?? selectedSystemId;

  const currentRunMeta = runs.find((r) => r.runId === singleTargetRunId);
  const currentHeaderTitle =
    mode !== 'single_run' && activeStudyName
      ? activeStudyName
      : currentRunMeta?.scenarioName ||
        selectedGroups[0]?.caseName ||
        '评估报告视图';

  const currentModePill =
    drillTarget
      ? '单局详情'
      : mode === 'multi_case_compare'
        ? `${selectedGroups.length}方案对照`
        : mode === 'single_case_mc'
          ? `MC稳定性 (${selectedGroups[0]?.selectedRuns.length ?? 0}局)`
          : '单局复盘';

  const openNewEvalPanel = () => {
    setConfigModeTitle('新建评估');
    setConfigPanelOpen(true);
  };

  const openRerunPanel = () => {
    setConfigModeTitle('基于当前配置调整并重跑');
    setConfigPanelOpen(true);
  };

  return (
    <div className="flex flex-col gap-4 lg:flex-row lg:items-start">
      <CockpitArchiveSidebar
        open={sidebarOpen}
        onClose={() => setSidebarOpen(false)}
        studies={savedStudies}
        singleEvals={savedSingleEvals}
        runs={runs}
        systems={systems}
        activeArchiveKey={activeArchiveKey}
        onSelectStudy={(sid) => void handleLoadSavedStudy(sid)}
        onSelectSingleEval={handleSelectSingleEval}
        onRenameStudy={handleRenameStudy}
        onDeleteStudy={handleDeleteStudy}
        onDeleteSingleEval={handleDeleteSingleEval}
      />

      <div className="min-w-0 flex-1 space-y-4">
        {/* 极简只读报告顶栏：只呈现当前正在查阅的档案口径，绝不混放编辑表单 */}
        <header className="flex flex-wrap items-center justify-between gap-2.5 rounded-xl border border-slate-800 bg-slate-900/90 px-3.5 py-2.5">
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setSidebarOpen((v) => !v)}
              title={sidebarOpen ? '收起历史记录' : '展开历史记录'}
              className={`inline-flex h-8 items-center gap-1.5 rounded-lg border px-2.5 text-xs transition cursor-pointer ${
                sidebarOpen
                  ? 'border-slate-700 bg-slate-950 text-slate-200 hover:border-slate-500'
                  : 'border-cyan-500/50 bg-cyan-500/15 text-cyan-200'
              }`}
            >
              <PanelLeft className="h-3.5 w-3.5" />
              <span>记录 ({totalArchiveCount})</span>
            </button>

            <h2
              className="max-w-[340px] truncate text-sm font-semibold text-slate-100"
              title={currentHeaderTitle}
            >
              {currentHeaderTitle}
            </h2>

            <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
              <span className="rounded-md border border-slate-700/80 bg-slate-950 px-2 py-0.5 text-slate-300">
                {currentModePill}
              </span>
              <span
                className="max-w-[200px] truncate rounded-md border border-slate-800 bg-slate-950/70 px-2 py-0.5 text-slate-400"
                title={currentSystemName}
              >
                {currentSystemName}
              </span>
              <span className="rounded-md border border-slate-800 bg-slate-950/70 px-2 py-0.5 text-slate-400">
                {formatMetaSide(targetSide)}
              </span>
              {activeStudyTime && mode !== 'single_run' && (
                <span className="font-mono text-[10px] text-slate-500">
                  {new Date(activeStudyTime).toLocaleString('zh-CN', {
                    month: '2-digit',
                    day: '2-digit',
                    hour: '2-digit',
                    minute: '2-digit',
                  })}
                </span>
              )}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {mode !== 'single_run' && activeStudyId && comparison && (
              <a
                href={evalApi.getStudyReportUrl(activeStudyId)}
                download={`${activeStudyId}.md`}
                className="inline-flex h-8 items-center gap-1 rounded-lg border border-slate-700 bg-slate-950 px-2.5 text-xs text-slate-200 hover:border-slate-500"
              >
                <Download className="h-3.5 w-3.5 text-slate-400" />
                <span>导出简报</span>
              </a>
            )}
            <button
              type="button"
              onClick={openRerunPanel}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-950 px-2.5 text-xs text-slate-200 hover:border-cyan-500/50 cursor-pointer"
            >
              <RotateCcw className="h-3.5 w-3.5 text-slate-400" />
              <span>调整并重跑</span>
            </button>
            <button
              type="button"
              onClick={openNewEvalPanel}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-cyan-500 px-3 text-xs font-semibold text-slate-950 hover:bg-cyan-400 cursor-pointer"
            >
              <Plus className="h-3.5 w-3.5" />
              <span>新建评估</span>
            </button>
          </div>
        </header>

        {/* 原位下钻面包屑返回条 */}
        {drillTarget && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-cyan-500/40 bg-cyan-950/25 px-3 py-1.5 text-xs">
            <div className="flex items-center gap-2 text-cyan-100">
              <button
                type="button"
                onClick={() => setDrillTarget(null)}
                className="inline-flex items-center gap-1 rounded bg-cyan-500/20 px-2 py-0.5 font-medium text-cyan-200 hover:bg-cyan-500/35 cursor-pointer"
              >
                <ArrowLeft className="h-3.5 w-3.5" />
                返回{drillTarget.fromMode === 'multi_case_compare' ? '多变量案对照' : '蒙特卡洛稳定性分析'}
                {drillTarget.studyName ? `（${drillTarget.studyName}）` : ''}
              </button>
              <span className="text-slate-400">›</span>
              <span className="font-medium text-slate-200">{drillTarget.caseName}</span>
              <span className="text-slate-400">›</span>
              <span className="text-cyan-300">第 {drillTarget.mcRun} 局</span>
            </div>
            <span className="text-[11px] text-slate-400">单局详情 · 点击左侧按钮返回上层对比</span>
          </div>
        )}

        {/* 独立新建 / 调整重跑配置面板（按需展开，运行后自动收起） */}
        <CockpitEvalConfigPanel
          open={configPanelOpen}
          modeTitle={configModeTitle}
          caseGroups={caseGroups}
          initialSelectedGroups={configModeTitle === '新建评估' ? EMPTY_SELECTED_GROUPS : selectedGroups}
          initialSystemId={selectedSystemId}
          initialTargetSide={targetSide}
          systems={systems}
          savedStudies={savedStudies}
          studyCaseIdsById={studyCaseIdsById}
          singleEvals={savedSingleEvals}
          onAddScannedCases={(scanned) => {
            setScannedExtraCases((prev) => {
              const merged = [...prev];
              for (const g of scanned) {
                if (!merged.some((m) => isSameCaseIdentity(m, g))) {
                  merged.push(g);
                }
              }
              return merged;
            });
          }}
          onViewExistingStudy={(sid) => void handleLoadSavedStudy(sid)}
          onViewExistingSingle={handleSelectSingleEval}
          onStartEvaluation={handleStartFromPanel}
          onCancel={() => setConfigPanelOpen(false)}
          evaluating={isEvaluating}
        />

        {errorMsg && (
          <div className="flex items-center gap-2 rounded-xl border border-rose-500/40 bg-rose-500/10 px-4 py-2.5 text-xs text-rose-200">
            <AlertTriangle className="h-4 w-4 shrink-0" />
            <span>{errorMsg}</span>
          </div>
        )}

        {/* 态 1（单局复盘 或 原位下钻态）：嵌入模式隐藏重复顶栏 */}
        {mode === 'single_run' && (
          <CockpitView
            embedded
            externalSystemId={selectedSystemId}
            externalFocusSide={targetSide}
            externalEvalTrigger={singleEvalTrigger}
            externalEvalId={activeSingleEvalId || undefined}
            onEvaluated={(rec: StoredV4EvalRecord) => {
              setActiveSingleEvalId(rec.evalId);
              void refreshArchives();
            }}
            onEvaluatingChange={setSingleEvaluating}
            onSwitchSystemId={(sysId) => {
              setSelectedSystemId(sysId);
            }}
            onRequestScanDir={openNewEvalPanel}
            runs={runs}
            selectedRunId={singleTargetRunId}
            activeSourceId={activeSourceId}
            onSelectRun={onSelectRun}
            onOpenV4SystemCanvas={onOpenV4SystemCanvas}
            onNavigateToTab={onNavigateToTab}
          />
        )}

        {/* 态 2 & 态 3 批量矩阵进度：运行中展开，完成后自动折叠为单行摘要条，展开时使用低饱和深底圆点胶囊 */}
        {(mode === 'single_case_mc' || mode === 'multi_case_compare') && jobState && (
          <div className="rounded-xl border border-slate-800 bg-slate-900/75 px-3.5 py-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <div className="flex flex-wrap items-center gap-2">
                {jobState.status === 'completed' ? (
                  <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-400" />
                ) : (
                  <Sparkles className="h-4 w-4 shrink-0 text-cyan-400 animate-pulse" />
                )}
                <span className="font-semibold text-slate-200">
                  {jobState.status === 'running'
                    ? `评估执行中：${jobState.completedCells} / ${jobState.totalCells}`
                    : `${jobState.completedCells} / ${jobState.totalCells} 局已完成`}
                </span>
                {jobState.failedCells > 0 && (
                  <span className="text-rose-400">（失败 {jobState.failedCells}）</span>
                )}
                {casesInJob.map((row) => {
                  const passCount = row.cells.filter((c) => c.status === 'done').length;
                  const warnCount = row.cells.filter((c) => c.status === 'warning').length;
                  const disqCount = row.cells.filter(
                    (c) => c.status === 'disqualified' || c.status === 'failed',
                  ).length;
                  return (
                    <span
                      key={`sum-${row.caseId}`}
                      className="rounded border border-slate-800 bg-slate-950/80 px-2 py-0.5 text-[11px] text-slate-300"
                    >
                      {row.caseName}：{passCount}通过
                      {warnCount > 0 ? ` · ${warnCount}预警` : ''}
                      {disqCount > 0 ? ` · ${disqCount}异常` : ''}
                    </span>
                  );
                })}
              </div>

              <button
                type="button"
                onClick={() => setMatrixExpanded((v) => !v)}
                className="inline-flex items-center gap-1 rounded border border-slate-700 bg-slate-950 px-2 py-1 text-[11px] text-slate-300 hover:border-cyan-500/50 cursor-pointer"
              >
                <span>{matrixExpanded ? '收起单局明细' : '展开单局明细'}</span>
                {matrixExpanded ? (
                  <ChevronDown className="h-3.5 w-3.5" />
                ) : (
                  <ChevronRight className="h-3.5 w-3.5" />
                )}
              </button>
            </div>

            {matrixExpanded && (
              <div className="mt-3 space-y-2 border-t border-slate-800/80 pt-2.5">
                <div className="flex flex-wrap items-center gap-3 text-[10px] text-slate-400">
                  <span>状态说明（点击单局查看详情）：</span>
                  <span className="inline-flex items-center gap-1">
                    <span className="h-2 w-2 rounded-full bg-emerald-400" />
                    通过
                  </span>
                  <span className="inline-flex items-center gap-1">
                    <span className="h-2 w-2 rounded-full bg-amber-400" />
                    预警
                  </span>
                  <span className="inline-flex items-center gap-1">
                    <span className="h-2 w-2 rounded-full bg-rose-400" />
                    红线否决/失败
                  </span>
                </div>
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
                              : `第${cell.mcRun}局 | 得分: ${cell.overallScore ?? 'N/A'} | 门控: ${cell.gateVerdict ?? 'PASS'} | ${cell.cached ? '缓存命中' : `${cell.latencyMs ?? 0}ms`} — 点击下钻复盘`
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
                          className="inline-flex min-w-[74px] items-center gap-1.5 rounded-md border border-slate-700/80 bg-slate-950 px-2 py-1 text-[11px] font-medium text-slate-200 transition hover:border-cyan-500/60 cursor-pointer"
                        >
                          <span className={`h-2 w-2 shrink-0 rounded-full ${cellDotClass(cell.status)}`} />
                          <span>第{cell.mcRun}局</span>
                          {typeof cell.overallScore === 'number' && (
                            <span className="font-mono text-slate-400">
                              {cell.overallScore.toFixed(1)}
                            </span>
                          )}
                        </button>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {/* 态 2 & 态 3 未执行前引导 */}
        {(mode === 'single_case_mc' || mode === 'multi_case_compare') && !comparison && !evaluating && (
          <div className="flex flex-col items-center justify-center rounded-xl border border-dashed border-slate-800 bg-slate-900/40 px-4 py-12 text-center">
            <Sparkles className="mb-2 h-7 w-7 text-cyan-400" />
            <p className="text-sm font-medium text-slate-200">
              {mode === 'single_case_mc'
                ? `已选中「${selectedGroups[0]?.caseName}」共 ${selectedGroups[0]?.selectedRuns.length ?? 0} 局`
                : `已选中 ${selectedGroups.length} 个方案`}
            </p>
            <p className="mt-1 text-xs text-slate-400">
              点击右上角「新建评估」或「调整并重跑」确认体系与视角后即可开始计算。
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
                <div className="text-xs text-slate-400">极值局快速查看</div>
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
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 pb-2 text-xs">
                <div className="flex gap-2">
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

                {singleMcTab === 'stats' && diffTreeMeta.effectWithMetrics.size > 0 && (
                  <button
                    type="button"
                    onClick={toggleMetricsCollapsed}
                    className="rounded border border-slate-700 bg-slate-950 px-2.5 py-1 text-[11px] text-slate-300 hover:border-cyan-500/50 cursor-pointer"
                  >
                    {metricsAreCollapsed ? '全部展开（含客观指标）' : '仅看能力域与效果'}
                  </button>
                )}
              </div>

              {singleMcTab === 'stats' && (
                <div className="overflow-x-auto">
                  <table className="w-full text-xs">
                    <thead>
                      <tr className="border-b border-slate-800 text-left text-slate-400">
                        <th className="py-2">体系 / 能力域 / 效果指标（点击切换箱线图焦点）</th>
                        <th className="py-2 text-center">均值 ± SD</th>
                        <th className="py-2 text-center">中位数</th>
                        <th className="py-2 text-center">区间 (Min ~ Max)</th>
                      </tr>
                    </thead>
                    <tbody>
                      {visibleHierarchyRows.map((row) => {
                        const st = row.cells[card.caseId]?.stats;
                        const isMetric = row.nodeType === 'metric' || row.isObjectiveMetric;
                        const unitSuffix = isMetric && row.unit ? ` ${row.unit}` : '';
                        return (
                          <tr
                            key={row.nodeId}
                            onClick={() => setFocusNodeId(row.nodeId)}
                            className={`cursor-pointer border-b border-slate-800/60 hover:bg-slate-800/40 ${focusNodeId === row.nodeId ? 'bg-cyan-950/30' : ''}`}
                          >
                            <td className="py-2 pr-3 text-slate-200">
                              {renderHierarchyNodeLabel(row)}
                            </td>
                            <td className="py-2 text-center font-mono text-slate-100">
                              {st ? `${st.mean.toFixed(2)} ± ${st.std.toFixed(2)}${unitSuffix}` : '缺数'}
                            </td>
                            <td className="py-2 text-center font-mono text-slate-300">
                              {st ? `${st.median.toFixed(2)}${unitSuffix}` : '-'}
                            </td>
                            <td className="py-2 text-center font-mono text-slate-400">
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
                        <th className="py-2">门控结果</th>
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
                  className="markdown-report overflow-x-auto max-w-none"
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
          {/* A. 方案胜负与显著性总览卡（2方案自动2列等宽铺满，>=3方案3列） */}
          <div
            className={`grid grid-cols-1 gap-3 ${
              comparison.overviewCards.length === 2
                ? 'md:grid-cols-2'
                : 'md:grid-cols-2 xl:grid-cols-3'
            }`}
          >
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
                        ? `${card.cohensD.d.toFixed(2)} (${
                            card.cohensD.magnitude === 'large'
                              ? '显著大'
                              : card.cohensD.magnitude === 'medium'
                                ? '中等'
                                : card.cohensD.magnitude === 'small'
                                  ? '较小'
                                  : '可忽略'
                          })`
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

          {/* C. 3 个核心明细 Tab（去重门控风险对比，单局门控已收纳于上方可展开进度摘要） */}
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
                  onClick={() => setMultiTab('report')}
                  className={`rounded-lg px-3 py-1.5 font-medium ${multiTab === 'report' ? 'bg-cyan-500/20 text-cyan-200' : 'text-slate-400 hover:text-slate-200'}`}
                >
                  多方案评审报告
                </button>
              </div>

              {multiTab === 'diff' && (
                <div className="flex flex-wrap items-center gap-3">
                  {diffTreeMeta.effectWithMetrics.size > 0 && (
                    <button
                      type="button"
                      onClick={toggleMetricsCollapsed}
                      className="rounded border border-slate-700 bg-slate-950 px-2.5 py-1 text-[11px] text-slate-300 hover:border-cyan-500/50 cursor-pointer"
                    >
                      {metricsAreCollapsed ? '全部展开（含客观指标）' : '仅看能力域与效果'}
                    </button>
                  )}
                  <label className="flex cursor-pointer items-center gap-1.5 text-xs text-slate-300">
                    <input
                      type="checkbox"
                      checked={onlySignificant}
                      onChange={(e) => setOnlySignificant(e.target.checked)}
                    />
                    仅看显著差异项 (p &lt; 0.05)
                  </label>
                </div>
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
                    {filteredDiffRows.map((row) => {
                      const isMetric = row.nodeType === 'metric' || row.isObjectiveMetric;
                      const unitSuffix = isMetric && row.unit ? ` ${row.unit}` : '';
                      return (
                        <tr
                          key={row.nodeId}
                          onClick={() => setFocusNodeId(row.nodeId)}
                          className={`cursor-pointer border-b border-slate-800/60 transition hover:bg-slate-800/40 ${
                            focusNodeId === row.nodeId ? 'bg-cyan-950/30' : ''
                          }`}
                        >
                          <td className="py-2 pr-3 text-slate-200">
                            {renderHierarchyNodeLabel(row)}
                          </td>
                          {comparison.overviewCards.map((c) => {
                            const cell = row.cells[c.caseId];
                            if (!cell?.stats) {
                              return (
                                <td key={c.caseId} className="px-3 py-2 text-center text-slate-500">
                                  缺数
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
                              <td key={c.caseId} className={`px-3 py-2 text-center font-mono ${tint}`}>
                                <div className="font-medium">
                                  {cell.stats.mean.toFixed(2)} ± {cell.stats.std.toFixed(2)}{unitSuffix}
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
            )}

            {multiTab === 'pareto_mcda' && (
              <CockpitParetoMcdaTab studyId={activeStudyId} comparison={comparison} />
            )}

            {multiTab === 'report' && (
              <div
                className="markdown-report overflow-x-auto max-w-none"
                dangerouslySetInnerHTML={{ __html: reportHtml }}
              />
            )}
          </div>
        </div>
      )}
      </div>
    </div>
  );
}
