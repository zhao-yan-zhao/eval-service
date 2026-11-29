import crypto from 'node:crypto';
import {
  buildLightweightCsvRunModel,
  discoverCsvDirectoryRuns,
} from '../adapters/csv-adapter.ts';
import type { StoredV4EvalRecord } from '../adapters/sqlite-store.ts';
import type { EvaluationDagOutput } from '../core/types.ts';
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

function makeStableRunId(studyId: string, caseId: string, mcRun: number, timelineId: string): string {
  const hash = crypto
    .createHash('sha1')
    .update(`${studyId}|${caseId}|${timelineId}`)
    .digest('hex')
    .slice(0, 8);
  return `study_${hash}_mc${mcRun}`;
}

function extractNodeValuesFromEval(
  evalOut: EvaluationDagOutput,
  systemDag: {
    nodes: Array<{ id?: string; nodeId?: string; label?: string; kind?: string; nodeType?: string; refId?: string }>;
  },
): StudyRunNodeValue[] {
  const nodeMap = new Map<string, (typeof systemDag.nodes)[number]>();
  for (const n of systemDag.nodes) {
    const key = n.nodeId ?? n.id ?? '';
    if (key) nodeMap.set(key, n);
  }
  const resultMap = evalOut.nodeResults ?? {};
  const list: StudyRunNodeValue[] = [];

  for (const node of systemDag.nodes) {
    const nid = node.nodeId ?? node.id ?? '';
    const ntype = node.nodeType ?? node.kind ?? 'effect';
    if (!nid || ntype === 'root') continue;
    const nr = resultMap[nid];
    const score =
      nr && typeof nr.score === 'number' && Number.isFinite(nr.score)
        ? nr.score
        : null;
    const mappedType: StudyRunNodeValue['nodeType'] =
      ntype === 'domain' || ntype === 'aggregation'
        ? 'domain'
        : ntype === 'effect' || ntype === 'gate'
          ? 'effect'
          : 'metric';
    const depth = mappedType === 'domain' ? 1 : mappedType === 'effect' ? 2 : 3;
    list.push({
      nodeId: nid,
      label: node.label || nid,
      nodeType: mappedType,
      depth,
      rawValue:
        nr && typeof nr.rawValue === 'number' && Number.isFinite(nr.rawValue)
          ? nr.rawValue
          : null,
      score,
    });
  }

  // Fallback if nodeResults contains keys not in systemDag.nodes
  for (const [nid, nr] of Object.entries(resultMap)) {
    if (nodeMap.has(nid) || nid === 'root') continue;
    list.push({
      nodeId: nid,
      label: nr.label || nid,
      nodeType: 'effect',
      depth: 2,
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
      const runId = makeStableRunId(studyId, c.caseId, mcRun, r.timelineId);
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
          let resolvedEvalId: string | undefined;
          let wasCached = false;

          if (opts.forceRefresh !== true) {
            const existingList = store.listV4Evaluations(task.runId, 20);
            const matched = existingList.find(
              (ev) =>
                ev.systemId === study.systemId &&
                (!study.metricGraphId || !ev.metricGraphId || ev.metricGraphId === study.metricGraphId),
            );
            if (matched) {
              const fullRec = store.getV4Evaluation(matched.evalId);
              if (fullRec) {
                chosenOutput =
                  targetSide && targetSide !== 'ALL' && fullRec.bySide?.[targetSide]
                    ? fullRec.bySide[targetSide]!
                    : fullRec.overall;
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
                csvDir: task.caseCfg.csvDir || task.caseCfg.dirPath,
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
            nodes: extractNodeValuesFromEval(chosenOutput, systemDag),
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
