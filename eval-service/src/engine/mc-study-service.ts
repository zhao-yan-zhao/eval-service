import crypto from 'node:crypto';
import {
  buildLightweightCsvRunModel,
  discoverCsvDirectoryRuns,
  locateCsvDirectory,
} from '../adapters/csv-adapter.ts';
import type { StoredV4EvalRecord } from '../adapters/sqlite-store.ts';
import type { EvaluationDagOutput, V4MetricSnapshotItem } from '../core/types.ts';
import {
  buildStudyComparison,
  computeDescriptiveStats,
  type StudyCaseMeta,
  type StudyRunEvalInput,
  type StudyRunNodeValue,
} from './mc-statistics.ts';
import {
  executeSystemCompareSidesInternal,
  type V4RouteDeps,
} from './v4-routes.ts';

export interface StudyCaseConfig extends StudyCaseMeta {
  monteCarloId?: string;
  selectedTimelineIds?: string[];
}

export interface StudyRunCellStatus {
  caseId: string;
  caseName: string;
  runId: string;
  mcRun: number;
  timelineId: string;
  status: 'pending' | 'running' | 'done' | 'warning' | 'disqualified' | 'failed';
  cached?: boolean;
  overallScore?: number | null;
  gateVerdict?: 'PASS' | 'WARNING' | 'DISQUALIFIED';
  evalId?: string;
  error?: string;
  latencyMs?: number;
}

export interface StudyBatchJob {
  jobId: string;
  studyId: string;
  status: 'running' | 'completed' | 'failed';
  totalCells: number;
  completedCells: number;
  failedCells: number;
  startedAt: string;
  finishedAt?: string;
  error?: string;
  cells: StudyRunCellStatus[];
}

const activeStudyJobs = new Map<string, StudyBatchJob>();

export function getStudyBatchJob(studyId: string): StudyBatchJob | null {
  return activeStudyJobs.get(studyId) ?? null;
}

function normalizeStudyDirKey(dirPath: string): string {
  return dirPath
    .replace(/\\/g, '/')
    .replace(/\/EventExport_CSV\/?$/i, '')
    .replace(/\/+$/, '')
    .toLowerCase();
}

function makeStableRunId(
  dirPath: string,
  monteCarloId: string | undefined,
  mcRun: number,
  timelineId: string,
): string {
  const scopeKey = monteCarloId?.trim().toLowerCase() || normalizeStudyDirKey(dirPath);
  const hash = crypto
    .createHash('sha1')
    .update(`${scopeKey}|${timelineId.trim().toLowerCase()}`)
    .digest('hex')
    .slice(0, 8);
  return `study_${hash}_mc${mcRun}`;
}

interface SystemDagLike {
  terminalEffectNodeId?: string;
  nodes: Array<{
    id?: string;
    nodeId?: string;
    label?: string;
    kind?: string;
    nodeType?: string;
    refId?: string;
    inlineEffect?: { name?: string; role?: string };
  }>;
  edges?: Array<{
    sourceNodeId: string;
    targetNodeId: string;
    weight?: number;
  }>;
}

function extractNodeValuesFromEval(
  evalOut: EvaluationDagOutput,
  systemDag: SystemDagLike,
  metricSnapshots?: V4MetricSnapshotItem[],
  targetSide?: string,
): StudyRunNodeValue[] {
  const nodeMap = new Map<string, SystemDagLike['nodes'][number]>();
  for (const n of systemDag.nodes) {
    const key = n.nodeId ?? n.id ?? '';
    if (key) nodeMap.set(key, n);
  }
  const snapshotByNodeOrMetric = new Map<string, V4MetricSnapshotItem>();
  for (const snap of metricSnapshots ?? []) {
    if (snap.proxyNodeId) snapshotByNodeOrMetric.set(snap.proxyNodeId, snap);
    if (snap.metricId) snapshotByNodeOrMetric.set(snap.metricId, snap);
  }
  const resultMap = evalOut.nodeResults ?? {};
  const terminalId = systemDag.terminalEffectNodeId || evalOut.terminalEffectNodeId || '';

  const isGate = (nid: string): boolean => {
    const dagNode = nodeMap.get(nid);
    if (dagNode?.kind === 'gate' || dagNode?.nodeType === 'gate' || dagNode?.inlineEffect?.role === 'gate') {
      return true;
    }
    return resultMap[nid]?.role === 'gate';
  };

  const isMetricProxy = (nid: string): boolean => {
    const dagNode = nodeMap.get(nid);
    if (
      dagNode?.kind === 'metric_proxy' ||
      dagNode?.kind === 'metric' ||
      dagNode?.nodeType === 'metric_input' ||
      dagNode?.nodeType === 'metric'
    ) {
      return true;
    }
    return resultMap[nid]?.role === 'metric_proxy';
  };

  const list: StudyRunNodeValue[] = [];
  const included = new Set<string>();

  const pushEntry = (
    nid: string,
    nodeType: StudyRunNodeValue['nodeType'],
    depth: number,
    parentId: string | undefined,
    weight: number | null,
  ) => {
    included.add(nid);
    const dagNode = nodeMap.get(nid);
    const nr = resultMap[nid];
    const score =
      nr && typeof nr.score === 'number' && Number.isFinite(nr.score)
        ? nr.score
        : null;
    let rawValue: number | null =
      nr && typeof nr.rawValue === 'number' && Number.isFinite(nr.rawValue)
        ? nr.rawValue
        : null;
    let unit: string | undefined;

    if (nodeType === 'metric') {
      const refMetricId = dagNode?.refId?.trim();
      const snap =
        snapshotByNodeOrMetric.get(nid) ??
        (refMetricId ? snapshotByNodeOrMetric.get(refMetricId) : undefined);
      if (snap) {
        if (rawValue === null) {
          const slice =
            targetSide && targetSide !== 'ALL'
              ? snap.bySide?.[targetSide] ?? snap.overall
              : snap.overall;
          if (typeof slice?.value === 'number' && Number.isFinite(slice.value)) {
            rawValue = slice.value;
          } else if (typeof slice?.value === 'boolean') {
            rawValue = slice.value ? 1 : 0;
          }
        }
      }
      if (rawValue === null && parentId) {
        const parentRaw = resultMap[parentId]?.rawValue;
        if (typeof parentRaw === 'number' && Number.isFinite(parentRaw)) {
          rawValue = parentRaw;
        }
      }
    }

    list.push({
      nodeId: nid,
      label: nr?.label || dagNode?.label || dagNode?.inlineEffect?.name || nid,
      nodeType,
      depth,
      parentId,
      weight,
      isObjectiveMetric: nodeType === 'metric',
      ...(unit ? { unit } : {}),
      rawValue,
      score,
    });
  };

  const edges = systemDag.edges ?? [];
  if (terminalId && edges.length > 0) {
    const incomingMap = new Map<string, Array<{ sourceNodeId: string; weight: number | null }>>();
    for (const edge of edges) {
      if (!incomingMap.has(edge.targetNodeId)) incomingMap.set(edge.targetNodeId, []);
      incomingMap.get(edge.targetNodeId)!.push({
        sourceNodeId: edge.sourceNodeId,
        weight: typeof edge.weight === 'number' ? edge.weight : null,
      });
    }

    const walk = (
      nid: string,
      depth: number,
      parentId: string,
      weight: number | null,
      visited: Set<string>,
    ) => {
      if (visited.has(nid)) return;
      const nextVisited = new Set(visited);
      nextVisited.add(nid);

      const metricNode = isMetricProxy(nid);
      const nodeType: StudyRunNodeValue['nodeType'] = metricNode
        ? 'metric'
        : depth === 1
          ? 'domain'
          : 'effect';

      pushEntry(nid, nodeType, depth, parentId, weight);

      const children = (incomingMap.get(nid) ?? []).filter((c) => !isGate(c.sourceNodeId));
      for (const ch of children) {
        walk(ch.sourceNodeId, depth + 1, nid, ch.weight, nextVisited);
      }
    };

    const topChildren = (incomingMap.get(terminalId) ?? []).filter(
      (c) => !isGate(c.sourceNodeId),
    );
    for (const ch of topChildren) {
      walk(ch.sourceNodeId, 1, '__overall__', ch.weight, new Set([terminalId]));
    }
  } else {
    // 兜底：无边拓扑时按 domain -> effect -> metric 顺序排列
    const bucket: Array<{
      nid: string;
      nodeType: StudyRunNodeValue['nodeType'];
      depth: number;
    }> = [];
    for (const node of systemDag.nodes) {
      const nid = node.nodeId ?? node.id ?? '';
      const ntype = node.nodeType ?? node.kind ?? 'effect';
      if (!nid || ntype === 'root' || nid === terminalId || isGate(nid)) continue;
      const nodeType: StudyRunNodeValue['nodeType'] = isMetricProxy(nid)
        ? 'metric'
        : ntype === 'domain' || ntype === 'aggregation'
          ? 'domain'
          : 'effect';
      const depth = nodeType === 'domain' ? 1 : nodeType === 'effect' ? 2 : 3;
      bucket.push({ nid, nodeType, depth });
    }
    bucket.sort((a, b) => a.depth - b.depth);
    for (const item of bucket) {
      pushEntry(
        item.nid,
        item.nodeType,
        item.depth,
        item.depth === 1 ? '__overall__' : undefined,
        null,
      );
    }
  }

  // Fallback if nodeResults contains extra non-gate keys not reached above
  for (const [nid, nr] of Object.entries(resultMap)) {
    if (included.has(nid) || nid === 'root' || nid === terminalId || isGate(nid)) continue;
    const nodeType: StudyRunNodeValue['nodeType'] = isMetricProxy(nid)
      ? 'metric'
      : nr.depth === 1
        ? 'domain'
        : 'effect';
    const depth = typeof nr.depth === 'number' && nr.depth > 0 ? nr.depth : nodeType === 'domain' ? 1 : nodeType === 'effect' ? 2 : 3;
    list.push({
      nodeId: nid,
      label: nr.label || nid,
      nodeType,
      depth,
      isObjectiveMetric: nodeType === 'metric',
      score: typeof nr.score === 'number' && Number.isFinite(nr.score) ? nr.score : null,
      rawValue: typeof nr.rawValue === 'number' && Number.isFinite(nr.rawValue) ? nr.rawValue : null,
    });
  }

  return list;
}

export function startStudyBatchJob(
  studyId: string,
  deps: V4RouteDeps,
  opts: { maxRunsPerCase?: number; forceRefresh?: boolean } = {},
): StudyBatchJob {
  const store = deps.getEvalStore?.();
  if (!store) {
    throw new Error('SQLite 存储未就绪，无法启动多方案批量评估');
  }
  const study = store.getV4Study(studyId);
  if (!study) {
    throw new Error(`未找到实验研究 (Study): ${studyId}`);
  }
  const existingJob = activeStudyJobs.get(studyId);
  if (existingJob && existingJob.status === 'running') {
    return existingJob;
  }

  const cases = (study.cases ?? []) as unknown as StudyCaseConfig[];
  if (cases.length === 0) {
    throw new Error('实验研究未配置任何方案目录');
  }

  const systemDag = deps.systemDagStore.get(study.systemId);
  if (!systemDag) {
    throw new Error(`未找到评估体系: ${study.systemId}`);
  }

  const maxRuns =
    typeof opts.maxRunsPerCase === 'number' && opts.maxRunsPerCase > 0
      ? Math.floor(opts.maxRunsPerCase)
      : undefined;

  const cells: StudyRunCellStatus[] = [];
  const caseRunTasks: Array<{
    caseCfg: StudyCaseConfig;
    mcRun: number;
    timelineId: string;
    monteCarloId?: string;
    scenarioName?: string;
    runId: string;
    cellIndex: number;
  }> = [];

  for (const c of cases) {
    deps.syncDataSource?.({
      dirPath: c.dirPath || c.csvDir,
      name: c.caseName,
      setActive: c.caseId === study.baselineCaseId,
    });
    const disc = discoverCsvDirectoryRuns(c.csvDir || c.dirPath);
    const wantedSet =
      Array.isArray(c.selectedTimelineIds) && c.selectedTimelineIds.length > 0
        ? new Set(c.selectedTimelineIds.map((t) => t.trim().toLowerCase()))
        : null;
    const filtered = wantedSet
      ? disc.runs.filter((r) => wantedSet.has(r.timelineId.trim().toLowerCase()))
      : disc.runs;
    const runsToUse = maxRuns ? filtered.slice(0, maxRuns) : filtered;
    for (let i = 0; i < runsToUse.length; i += 1) {
      const r = runsToUse[i]!;
      const mcRun = r.mcRun ?? i + 1;
      const resolvedMcId = r.monteCarloId ?? disc.monteCarloId ?? c.monteCarloId;
      const runId = makeStableRunId(c.dirPath || c.csvDir, resolvedMcId, mcRun, r.timelineId);
      const cellIndex = cells.length;
      cells.push({
        caseId: c.caseId,
        caseName: c.caseName,
        runId,
        mcRun,
        timelineId: r.timelineId,
        status: 'pending',
      });
      caseRunTasks.push({
        caseCfg: c,
        mcRun,
        timelineId: r.timelineId,
        monteCarloId: r.monteCarloId ?? disc.monteCarloId ?? c.monteCarloId,
        scenarioName: r.scenarioName ?? c.caseName,
        runId,
        cellIndex,
      });
    }
  }

  const job: StudyBatchJob = {
    jobId: `sjob_${Date.now()}_${crypto.randomUUID().slice(0, 6)}`,
    studyId,
    status: 'running',
    totalCells: cells.length,
    completedCells: 0,
    failedCells: 0,
    startedAt: new Date().toISOString(),
    cells,
  };
  activeStudyJobs.set(studyId, job);

  store.saveV4Study({
    studyId: study.studyId,
    name: study.name,
    description: study.description,
    systemId: study.systemId,
    systemName: study.systemName ?? systemDag.name,
    metricGraphId: study.metricGraphId,
    targetSide: study.targetSide,
    baselineCaseId: study.baselineCaseId,
    cases: study.cases,
    status: 'running',
  });

  // 异步后台执行矩阵（单局失败不阻断其余局）
  void (async () => {
    const runEvals: StudyRunEvalInput[] = [];
    const batchIdByCase = new Map<string, string>();
    for (const c of cases) {
      batchIdByCase.set(c.caseId, `mcb_${studyId}_${c.caseId}_${Date.now()}`);
    }

    try {
      for (const task of caseRunTasks) {
        const cell = job.cells[task.cellIndex]!;
        cell.status = 'running';
        const t0 = Date.now();
        try {
          const lightSit = buildLightweightCsvRunModel(task.caseCfg.csvDir || task.caseCfg.dirPath, {
            runId: task.runId,
            targetTimelineId: task.timelineId,
            mcRun: task.mcRun,
            monteCarloId: task.monteCarloId,
            scenarioName: `${task.caseCfg.caseName} 第${task.mcRun}局`,
            scenarioPath: task.caseCfg.dirPath,
          });
          store.saveSituationRunMetadata(lightSit);

          const targetSide = study.targetSide?.trim();
          let chosenOutput: EvaluationDagOutput | null = null;
          let resolvedMetricSnapshots: V4MetricSnapshotItem[] | undefined;
          let resolvedEvalId: string | undefined;
          let wasCached = false;

          if (opts.forceRefresh !== true) {
            const existingList = store.listV4Evaluations(task.runId, 20);
            const matched = existingList.find(
              (ev) =>
                ev.systemId === study.systemId &&
                (!study.metricGraphId || !ev.metricGraphId || ev.metricGraphId === study.metricGraphId) &&
                (ev.availableWeightRatio > 0 || ev.overallScore !== null),
            );
            if (matched) {
              const fullRec = store.getV4Evaluation(matched.evalId);
              if (fullRec && (fullRec.availableWeightRatio > 0 || fullRec.overallScore !== null)) {
                chosenOutput =
                  targetSide && targetSide !== 'ALL' && fullRec.bySide?.[targetSide]
                    ? fullRec.bySide[targetSide]!
                    : fullRec.overall;
                resolvedMetricSnapshots = fullRec.metricSnapshots;
                resolvedEvalId = fullRec.evalId;
                wasCached = true;
              }
            }
          }

          if (!chosenOutput) {
            const batchId = batchIdByCase.get(task.caseCfg.caseId);
            const evalRes = await executeSystemCompareSidesInternal(
              study.systemId,
              {
                runId: task.runId,
                csvDir: locateCsvDirectory(task.caseCfg.csvDir || task.caseCfg.dirPath),
                targetTimelineId: task.timelineId,
                mcRun: task.mcRun,
                monteCarloId: task.monteCarloId,
                batchId,
                metricGraphId: study.metricGraphId,
                persist: true,
              },
              deps,
            );

            if (!evalRes.ok) {
              throw new Error(evalRes.error);
            }

            const payload = evalRes.payload;
            chosenOutput =
              targetSide && targetSide !== 'ALL' && payload.bySide[targetSide]
                ? payload.bySide[targetSide]!
                : payload.overall;
            resolvedMetricSnapshots = payload.metricSnapshots;
            resolvedEvalId = payload.evalId;
          }

          const verdict = chosenOutput.gateVerdict ?? 'PASS';
          const status: StudyRunEvalInput['status'] =
            verdict === 'DISQUALIFIED'
              ? 'disqualified'
              : verdict === 'WARNING'
                ? 'warning'
                : 'done';

          cell.status = status;
          cell.cached = wasCached;
          cell.overallScore = chosenOutput.overallScore ?? null;
          cell.gateVerdict = verdict;
          cell.evalId = resolvedEvalId;
          cell.latencyMs = Date.now() - t0;
          job.completedCells += 1;

          runEvals.push({
            caseId: task.caseCfg.caseId,
            runId: task.runId,
            mcRun: task.mcRun,
            timelineId: task.timelineId,
            evalId: resolvedEvalId,
            status,
            overallScore: chosenOutput.overallScore ?? null,
            rawOverallScore: chosenOutput.rawOverallScore ?? null,
            gateVerdict: verdict,
            nodes: extractNodeValuesFromEval(
              chosenOutput,
              systemDag,
              resolvedMetricSnapshots,
              targetSide,
            ),
          });
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          cell.status = 'failed';
          cell.error = msg;
          cell.latencyMs = Date.now() - t0;
          job.failedCells += 1;
          job.completedCells += 1;
          runEvals.push({
            caseId: task.caseCfg.caseId,
            runId: task.runId,
            mcRun: task.mcRun,
            timelineId: task.timelineId,
            status: 'failed',
            overallScore: null,
            rawOverallScore: null,
            errorMessage: msg,
            nodes: [],
          });
        }
      }

      // 为每个方案持久化 v4_mc_batch_results
      for (const c of cases) {
        const cRuns = runEvals.filter((r) => r.caseId === c.caseId);
        const scores = cRuns
          .map((r) => r.overallScore)
          .filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
        const stats = computeDescriptiveStats(scores);
        store.saveV4McBatch({
          batchId: batchIdByCase.get(c.caseId)!,
          batchKind: 'monte_carlo',
          monteCarloId: c.monteCarloId,
          scenarioName: c.caseName,
          systemId: study.systemId,
          systemName: systemDag.name,
          systemVersion: systemDag.version || '4.0.0',
          metricGraphId: study.metricGraphId ?? systemDag.metricGraphId,
          totalRuns: cRuns.length,
          completedRuns: cRuns.filter((r) => r.status !== 'failed').length,
          failedRuns: cRuns.filter((r) => r.status === 'failed').length,
          sides: study.targetSide ? [study.targetSide] : [],
          summaryStats: stats ? (stats as unknown as Record<string, unknown>) : {},
          runSummaries: cRuns.map((r) => ({
            runId: r.runId,
            mcRun: r.mcRun,
            timelineId: r.timelineId,
            evalId: r.evalId,
            status: r.status,
            overallScore: r.overallScore,
            gateVerdict: r.gateVerdict,
          })),
          createdAt: new Date().toISOString(),
        });
      }

      const comparison = buildStudyComparison({
        studyId: study.studyId,
        studyName: study.name,
        systemId: study.systemId,
        systemName: systemDag.name,
        targetSide: study.targetSide,
        baselineCaseId: study.baselineCaseId,
        cases,
        runEvals,
      });

      store.saveV4Study({
        studyId: study.studyId,
        name: study.name,
        description: study.description,
        systemId: study.systemId,
        systemName: systemDag.name,
        metricGraphId: study.metricGraphId ?? systemDag.metricGraphId,
        targetSide: study.targetSide,
        baselineCaseId: study.baselineCaseId,
        cases: study.cases,
        status: 'completed',
        comparison: comparison as unknown as Record<string, unknown>,
      });

      job.status = 'completed';
      job.finishedAt = new Date().toISOString();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      job.status = 'failed';
      job.error = msg;
      job.finishedAt = new Date().toISOString();
      store.saveV4Study({
        studyId: study.studyId,
        name: study.name,
        description: study.description,
        systemId: study.systemId,
        systemName: study.systemName,
        metricGraphId: study.metricGraphId,
        targetSide: study.targetSide,
        baselineCaseId: study.baselineCaseId,
        cases: study.cases,
        status: 'failed',
      });
    }
  })();

  return job;
}
