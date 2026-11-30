/**
 * V5 F1-AI 接入编排（M1）：异步 ingest job + 摘要 + 跨轮复评。
 *
 * 约束：
 * - HTTP 只负责受理/查询；入库、体检、评估在 job 内推进。
 * - CSV 体检复用同一次 parseCsvDirectoryToSituation 结果，不二次扫描。
 * - 自动评估失败不把 job 打成 failed，而是 degraded + warning（数据仍可查）。
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { EvalSqliteStore, F1IngestJobRecord, F1TaskLinkRecord } from '../adapters/sqlite-store.ts';
import type { EvalSummaryV2, EvaluationSystemDag, SituationModel } from '../core/types.ts';
import { parseCsvDirectoryToSituation } from '../adapters/csv-adapter.ts';
import {
  executeSystemCompareSidesInternal,
  type V4RouteDeps,
} from '../engine/v4-routes.ts';
import { buildCsvHealthReport } from './csv-health.ts';
import {
  archiveEntryToRunRequest,
  buildIdentityKey,
  F1_BRIDGE_CONTRACT_VERSION,
  normalizeArchiveEntries,
  normalizeBatchIngestRequest,
  normalizeRunIngestRequest,
  type CsvHealthReport,
  type F1BatchIngestRequest,
  type F1EvalSummaryLink,
  type F1IngestJobView,
  type F1RoundCompareDelta,
  type F1RoundCompareResult,
  type F1RunIngestRequest,
  type F1TaskContext,
} from './f1-bridge-types.ts';
import { resolveF1CsvDir } from './f1-path-policy.ts';
import { buildEvalSummaryV2 } from './summary-builder.ts';
import { buildTacticalFeedback } from './feedback-builder.ts';
import { getStudyBatchJob, startStudyBatchJob } from '../engine/mc-study-service.ts';

export interface V5ServiceDeps {
  store: EvalSqliteStore;
  v4RouteDeps: V4RouteDeps;
  publicBaseUrl: string;
}

export interface V5Result<T> {
  ok: true;
  status: number;
  payload: T;
}

export interface V5Failure {
  ok: false;
  status: number;
  errorCode: string;
  errorMessage: string;
  extra?: Record<string, unknown>;
}

function nowIso(): string {
  return new Date().toISOString();
}

function hashPayload(payload: unknown): string {
  return crypto.createHash('sha1').update(JSON.stringify(payload)).digest('hex');
}

function linkId(identityKey: string, suffix: string): string {
  return `${identityKey}#${suffix}`;
}

function deepLinks(base: string, taskId: string, roundId: string, evalId?: string) {
  const root = base.replace(/\/+$/, '');
  const make = (params: Record<string, string | undefined>) => {
    const u = new URL(`${root}/`);
    for (const [k, v] of Object.entries(params)) {
      if (v) u.searchParams.set(k, v);
    }
    return u.toString();
  };
  return {
    cockpit: make({ tab: 'cockpit', taskId, roundId, ...(evalId ? { evalId } : {}) }),
    data: make({ tab: 'data', taskId, roundId }),
  };
}

export class V5Service {
  private readonly deps: V5ServiceDeps;

  constructor(deps: V5ServiceDeps) {
    this.deps = deps;
  }

  private get store(): EvalSqliteStore {
    return this.deps.store;
  }

  private get v4(): V4RouteDeps {
    return this.deps.v4RouteDeps;
  }

  private jobView(record: F1IngestJobRecord): F1IngestJobView {
    return {
      jobId: record.jobId,
      status: record.status,
      stage: record.stage,
      progress: record.progress,
      identityKey: record.identityKey,
      taskId: record.taskId,
      roundId: record.roundId,
      runId: record.runId ?? null,
      evalId: record.evalId ?? null,
      studyId: record.studyId ?? null,
      ...(record.healthReport ? { health: record.healthReport as CsvHealthReport } : {}),
      warnings: record.warnings ?? [],
      errorCode: record.errorCode ?? null,
      errorMessage: record.errorMessage ?? null,
      createdAt: record.createdAt,
      updatedAt: record.updatedAt,
    } satisfies F1IngestJobView;
  }

  private touchJob(
    job: F1IngestJobRecord,
    patch: Partial<F1IngestJobRecord>,
  ): F1IngestJobRecord {
    const next: F1IngestJobRecord = {
      ...job,
      ...patch,
      updatedAt: nowIso(),
    };
    this.store.saveF1IngestJob(next);
    return next;
  }

  private saveBinding(
    taskContext: F1TaskContext,
    input: {
      systemId?: string;
      systemVersion?: string;
      focusSide?: string;
      scenarioPath?: string;
      scenarioName?: string;
      boundBy?: 'operator' | 'ai';
    },
  ): void {
    const existing = this.store.getF1TaskBinding(
      taskContext.sourceInstance,
      taskContext.taskId,
      taskContext.roundId,
    );
    const systemId = input.systemId ?? taskContext.binding?.systemId ?? existing?.systemId ?? null;
    if (!systemId) return;
    const now = nowIso();
    this.store.saveF1TaskBinding({
      sourceInstance: taskContext.sourceInstance,
      taskId: taskContext.taskId,
      roundId: taskContext.roundId,
      roundNumber: taskContext.roundNumber,
      baseRoundId: taskContext.baseRoundId ?? existing?.baseRoundId ?? null,
      taskName: taskContext.taskName ?? existing?.taskName ?? null,
      stage: taskContext.stage,
      sessionId: taskContext.sessionId ?? existing?.sessionId ?? null,
      conversationId: taskContext.conversationId ?? existing?.conversationId ?? null,
      goalText: taskContext.goalText ?? existing?.goalText ?? null,
      criteria: taskContext.acceptanceCriteria ?? existing?.criteria,
      experimentVars: taskContext.experimentVars ?? existing?.experimentVars,
      systemId,
      systemVersion:
        input.systemVersion ?? taskContext.binding?.systemVersion ?? existing?.systemVersion ?? null,
      focusSide: input.focusSide ?? taskContext.binding?.focusSide ?? existing?.focusSide ?? null,
      scenarioPath: input.scenarioPath ?? existing?.scenarioPath ?? null,
      scenarioName: input.scenarioName ?? existing?.scenarioName ?? null,
      boundBy: input.boundBy ?? taskContext.binding?.boundBy ?? existing?.boundBy ?? 'operator',
      boundAt: existing?.boundAt ?? taskContext.binding?.boundAt ?? now,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    });
  }

  async ingestRun(raw: unknown): Promise<V5Result<Record<string, unknown>> | V5Failure> {
    const request = normalizeRunIngestRequest(raw);
    if (!request) {
      return {
        ok: false,
        status: 400,
        errorCode: 'f1_invalid_request',
        errorMessage: '缺少/非法的 taskContext、taskId、roundId 或 runId',
      };
    }
    const identityKey = buildIdentityKey(request.taskContext, request.runId);
    const payloadHash = hashPayload(request);
    const existing = this.store.findF1IngestJobByIdentity(identityKey);
    if (existing && existing.payloadHash === payloadHash) {
      return {
        ok: true,
        status: 200,
        payload: {
          ok: true,
          idempotent: true,
          jobId: existing.jobId,
          identityKey,
          status: existing.status,
        },
      };
    }
    if (existing && !request.forceRefresh) {
      return {
        ok: false,
        status: 409,
        errorCode: 'f1_job_conflict',
        errorMessage: '同一 run 的 payload 已变化；如需重导请显式 forceRefresh=true',
        extra: { existingJobId: existing.jobId },
      };
    }

    const now = nowIso();
    const job: F1IngestJobRecord = {
      jobId: `f1job_${Date.now()}_${crypto.randomUUID().slice(0, 6)}`,
      identityKey,
      sourceInstance: request.taskContext.sourceInstance,
      taskId: request.taskContext.taskId,
      roundId: request.taskContext.roundId,
      runId: request.runId,
      status: 'queued',
      stage: 'queued',
      progress: 0,
      healthReport: undefined,
      warnings: [],
      errorCode: null,
      errorMessage: null,
      payloadHash,
      createdAt: now,
      updatedAt: now,
    };
    this.store.saveF1IngestJob(job);
    setImmediate(() => {
      void this.runJob(job.jobId, request).catch((err) => {
        console.error('[v5] ingest job crashed:', err);
      });
    });
    return {
      ok: true,
      status: 202,
      payload: {
        ok: true,
        jobId: job.jobId,
        identityKey,
        status: 'queued',
      },
    };
  }

  async ingestBatch(raw: unknown): Promise<V5Result<Record<string, unknown>> | V5Failure> {
    const request = normalizeBatchIngestRequest(raw);
    if (!request) {
      return {
        ok: false,
        status: 400,
        errorCode: 'f1_invalid_request',
        errorMessage: '缺少/非法的 taskContext、systemId 或 batchCases',
      };
    }
    const identityKey = `${request.taskContext.sourceInstance}:${request.taskContext.taskId}:${request.taskContext.roundId}:batch:${hashPayload(
      request.batchCases,
    )}`;
    const payloadHash = hashPayload(request);
    const existing = this.store.findF1IngestJobByIdentity(identityKey);
    if (existing && existing.payloadHash === payloadHash) {
      return {
        ok: true,
        status: 200,
        payload: {
          ok: true,
          idempotent: true,
          jobId: existing.jobId,
          identityKey,
          status: existing.status,
        },
      };
    }
    if (existing && !request.forceRefresh) {
      return {
        ok: false,
        status: 409,
        errorCode: 'f1_job_conflict',
        errorMessage: '同一批次的 payload 已变化；如需重导请显式 forceRefresh=true',
        extra: { existingJobId: existing.jobId },
      };
    }
    const now = nowIso();
    const job: F1IngestJobRecord = {
      jobId: `f1job_${Date.now()}_${crypto.randomUUID().slice(0, 6)}`,
      identityKey,
      sourceInstance: request.taskContext.sourceInstance,
      taskId: request.taskContext.taskId,
      roundId: request.taskContext.roundId,
      runId: null,
      status: 'queued',
      stage: 'queued',
      progress: 0,
      warnings: [],
      errorCode: null,
      errorMessage: null,
      payloadHash,
      createdAt: now,
      updatedAt: now,
    };
    this.store.saveF1IngestJob(job);
    setImmediate(() => {
      void this.runBatchJob(job.jobId, request).catch((err) => {
        console.error('[v5] batch ingest job crashed:', err);
      });
    });
    return {
      ok: true,
      status: 202,
      payload: {
        ok: true,
        jobId: job.jobId,
        identityKey,
        status: 'queued',
      },
    };
  }

  async runBatchJob(jobId: string, request: F1BatchIngestRequest): Promise<void> {
    let job = this.store.getF1IngestJob(jobId);
    if (!job) return;
    try {
      job = this.touchJob(job, { status: 'ingesting', stage: 'ingesting', progress: 0.1 });
      const resolvedCases: Array<{
        caseId: string;
        caseName: string;
        csvDir: string;
        dirPath: string;
        isBaseline?: boolean;
      }> = [];
      for (const c of request.batchCases) {
        const resolved = resolveF1CsvDir(c.csvDir);
        if (!resolved.ok) {
          this.touchJob(job, {
            status: 'failed',
            stage: 'ingesting',
            progress: 0,
            errorCode: resolved.errorCode,
            errorMessage: `${c.caseName}: ${resolved.errorMessage}`,
          });
          return;
        }
        resolvedCases.push({
          caseId: c.caseId,
          caseName: c.caseName,
          csvDir: resolved.csvDir,
          dirPath: resolved.csvDir,
          ...(c.isBaseline ? { isBaseline: true } : {}),
        });
      }

      job = this.touchJob(job, { status: 'binding', stage: 'binding', progress: 0.25 });
      this.saveBinding(request.taskContext, {
        systemId: request.systemId,
        focusSide: request.focusSide,
        boundBy: 'operator',
      });

      const systemDag = this.v4.systemDagStore.get(request.systemId);
      if (!systemDag) {
        this.touchJob(job, {
          status: 'failed',
          stage: 'binding',
          progress: 0,
          errorCode: 'f1_eval_failed',
          errorMessage: `评估体系不存在：${request.systemId}`,
        });
        return;
      }
      const studyId = `f1study_${Date.now()}_${crypto.randomUUID().slice(0, 6)}`;
      const baseline = resolvedCases.find((c) => c.isBaseline) ?? resolvedCases[0]!;
      this.store.saveV4Study({
        studyId,
        name: request.studyName ?? `${request.taskContext.taskName ?? request.taskContext.taskId} · V5 批跑`,
        systemId: request.systemId,
        systemName: systemDag.name,
        ...(request.focusSide ? { targetSide: request.focusSide } : {}),
        baselineCaseId: baseline.caseId,
        cases: resolvedCases,
        status: 'draft',
      });
      this.store.saveF1TaskLink({
        identityKey: linkId(job.identityKey, `study:${studyId}`),
        sourceInstance: request.taskContext.sourceInstance,
        taskId: request.taskContext.taskId,
        roundId: request.taskContext.roundId,
        roundNumber: request.taskContext.roundNumber,
        studyId,
        linkKind: 'study',
        systemId: request.systemId,
        systemVersion: systemDag.version,
        focusSide: request.focusSide ?? null,
        isLatest: true,
        createdAt: job.createdAt,
        updatedAt: nowIso(),
      });

      job = this.touchJob(job, {
        status: 'evaluating',
        stage: 'evaluating',
        progress: 0.3,
        studyId,
      });
      let studyJob;
      try {
        studyJob = startStudyBatchJob(studyId, this.v4, {
          ...(request.maxRunsPerCase ? { maxRunsPerCase: request.maxRunsPerCase } : {}),
          forceRefresh: request.forceRefresh === true,
        });
      } catch (err) {
        this.touchJob(job, {
          status: 'failed',
          stage: 'evaluating',
          progress: 0.3,
          errorCode: 'f1_eval_failed',
          errorMessage: err instanceof Error ? err.message : String(err),
        });
        return;
      }

      const startedAt = Date.now();
      const timeoutMs = 30 * 60 * 1000;
      while (true) {
        const current = getStudyBatchJob(studyId) ?? studyJob;
        const ratio =
          current.totalCells > 0 ? current.completedCells / current.totalCells : 0;
        const failedWarnings =
          current.failedCells > 0 ? [`批跑存在 ${current.failedCells} 个失败单元`] : [];
        job = this.touchJob(job, {
          progress: Math.min(0.99, 0.3 + 0.7 * ratio),
          warnings: failedWarnings,
        });
        if (current.status === 'completed') {
          const degraded = current.failedCells > 0;
          this.touchJob(job, {
            status: degraded ? 'degraded' : 'done',
            stage: degraded ? 'degraded' : 'done',
            progress: 1,
            studyId,
            warnings: failedWarnings,
          });
          return;
        }
        if (current.status === 'failed') {
          this.touchJob(job, {
            status: 'failed',
            stage: 'evaluating',
            progress: Math.min(0.99, 0.3 + 0.7 * ratio),
            errorCode: 'f1_eval_failed',
            errorMessage: current.error ?? 'Study 批跑失败',
          });
          return;
        }
        if (Date.now() - startedAt > timeoutMs) {
          this.touchJob(job, {
            status: 'failed',
            stage: 'evaluating',
            progress: Math.min(0.99, 0.3 + 0.7 * ratio),
            errorCode: 'f1_eval_failed',
            errorMessage: 'Study 批跑超时（30 分钟）',
          });
          return;
        }
        await new Promise((resolve) => setTimeout(resolve, 500));
      }
    } catch (err) {
      this.touchJob(job, {
        status: 'failed',
        stage: 'failed',
        progress: 0,
        errorCode: 'f1_eval_failed',
        errorMessage: err instanceof Error ? err.message : String(err),
      });
    }
  }

  async archiveScan(
    raw: Record<string, unknown>,
  ): Promise<V5Result<Record<string, unknown>> | V5Failure> {
    const dryRun = raw.dryRun === true;
    const { entries, skipped: invalid } = normalizeArchiveEntries(raw.entries ?? raw);
    if (entries.length === 0) {
      return {
        ok: false,
        status: 400,
        errorCode: 'f1_invalid_request',
        errorMessage: 'entries 为空或全部缺少 taskId/roundId/runId/csvDir',
      };
    }
    const results: Array<Record<string, unknown>> = [];
    let created = 0;
    let skipped = 0;
    let failed = 0;
    for (const entry of entries) {
      const request = archiveEntryToRunRequest(entry);
      const identityKey = buildIdentityKey(request.taskContext, request.runId);
      if (dryRun) {
        const resolved = resolveF1CsvDir(request.csvDir);
        const existing = this.store.findF1IngestJobByIdentity(identityKey);
        const would = !resolved.ok ? 'invalid' : existing ? 'skip' : 'create';
        if (would === 'create') created += 1;
        else if (would === 'skip') skipped += 1;
        else failed += 1;
        results.push({
          runId: request.runId,
          would,
          ...(resolved.ok ? { csvDir: resolved.csvDir } : { errorMessage: resolved.errorMessage }),
        });
        continue;
      }
      const result = await this.ingestRun(request);
      if (result.ok) {
        created += 1;
        results.push({ runId: request.runId, jobId: result.payload.jobId, status: result.payload.status });
      } else if (result.errorCode === 'f1_job_conflict') {
        skipped += 1;
        results.push({ runId: request.runId, status: 'conflict' });
      } else {
        failed += 1;
        results.push({
          runId: request.runId,
          errorCode: result.errorCode,
          errorMessage: result.errorMessage,
        });
      }
    }
    return {
      ok: true,
      status: 200,
      payload: {
        ok: true,
        dryRun,
        total: entries.length,
        invalid,
        created,
        skipped,
        failed,
        results,
      },
    };
  }

  async runJob(jobId: string, request: F1RunIngestRequest): Promise<void> {
    let job = this.store.getF1IngestJob(jobId);
    if (!job) return;
    try {
      job = this.touchJob(job, { status: 'ingesting', stage: 'ingesting', progress: 0.1 });
      const resolved = resolveF1CsvDir(request.csvDir);
      if (!resolved.ok) {
        this.touchJob(job, {
          status: 'failed',
          stage: 'ingesting',
          progress: 0,
          errorCode: resolved.errorCode,
          errorMessage: resolved.errorMessage,
          warnings: resolved.candidates ?? [],
        });
        return;
      }
      const csvDir = resolved.csvDir;
      const parsed = parseCsvDirectoryToSituation(csvDir, {
        runId: request.runId,
        ...(request.timelineId ? { targetTimelineId: request.timelineId } : {}),
        scenarioPath: csvDir,
      });
      const model: SituationModel = parsed.model;
      model.runId = request.runId;
      model.isPartial = request.partial === true || request.terminalOutcome !== 'done';
      if (request.taskContext.scenarioName) model.scenarioName = request.taskContext.scenarioName;
      this.store.saveSituationRun(model);

      job = this.touchJob(job, {
        status: 'health_checking',
        stage: 'health_checking',
        progress: 0.35,
      });
      const health = buildCsvHealthReport({
        csvDir,
        tableCounts: parsed.tableCounts,
        bomCount: model.coverage?.bomCountDetected ?? 0,
      });
      const warnings = [...health.warnings];
      if (model.isPartial) warnings.push('该局为部分/非正常终态，自动评估仅作降级参考');
      job = this.touchJob(job, { healthReport: health, warnings });

      job = this.touchJob(job, { status: 'binding', stage: 'binding', progress: 0.5 });
      const binding = request.taskContext.binding;
      const requestedSystemId = request.requestedEval?.systemId ?? binding?.systemId;
      const requestedFocusSide = request.requestedEval?.focusSide ?? binding?.focusSide;
      this.saveBinding(request.taskContext, {
        systemId: requestedSystemId,
        systemVersion: binding?.systemVersion,
        focusSide: requestedFocusSide,
        scenarioPath: model.scenarioPath,
        scenarioName: model.scenarioName,
        boundBy: binding?.boundBy ?? (request.requestedEval?.systemId ? 'ai' : 'operator'),
      });

      const roundNumber = request.taskContext.roundNumber;
      const runLink: F1TaskLinkRecord = {
        identityKey: linkId(job.identityKey, 'run'),
        sourceInstance: request.taskContext.sourceInstance,
        taskId: request.taskContext.taskId,
        roundId: request.taskContext.roundId,
        roundNumber,
        runId: request.runId,
        linkKind: 'run',
        isLatest: true,
        healthReport: health,
        createdAt: job.createdAt,
        updatedAt: nowIso(),
      };
      this.store.saveF1TaskLink(runLink);

      const focusSideValid =
        !requestedFocusSide || model.sides.includes(requestedFocusSide);
      if (requestedFocusSide && !focusSideValid) {
        warnings.push(
          `focusSide=${requestedFocusSide} 不在实测阵营 [${model.sides.join(', ')}] 中，已跳过自动评估`,
        );
      }

      let evalId: string | null = null;
      let evalDegraded = false;
      if (requestedSystemId && request.requestedEval?.auto !== false && focusSideValid) {
        job = this.touchJob(job, { status: 'evaluating', stage: 'evaluating', progress: 0.7 });
        try {
          const result = await executeSystemCompareSidesInternal(
            requestedSystemId,
            {
              runId: request.runId,
              csvDir,
              ...(request.timelineId ? { targetTimelineId: request.timelineId } : {}),
              persist: true,
            },
            this.v4,
          );
          if (!result.ok) {
            warnings.push(`自动评估失败：${result.error}`);
            evalDegraded = true;
          } else {
            evalId = result.payload.evalId;
            const dag = this.v4.systemDagStore.get(requestedSystemId);
            const evaluation =
              (requestedFocusSide && result.payload.bySide[requestedFocusSide]) ||
              result.payload.overall;
            if (dag) {
              const summary = buildEvalSummaryV2({
                evaluation,
                dag,
                ...(requestedFocusSide ? { focusSide: requestedFocusSide } : {}),
                coverageNote: `${dag.name} v${dag.version || '1.0.0'} · ${
                  requestedFocusSide ?? '全阵营'
                } · 体检缺失 ${health.missingRecommendedTables.length} 表`,
              });
              this.store.saveV4EvaluationSummaryV2(evalId, summary);
            }
            this.store.saveF1TaskLink({
              identityKey: linkId(job.identityKey, `eval:${evalId}`),
              sourceInstance: request.taskContext.sourceInstance,
              taskId: request.taskContext.taskId,
              roundId: request.taskContext.roundId,
              roundNumber,
              runId: request.runId,
              evalId,
              linkKind: 'evaluation',
              systemId: result.payload.systemId,
              systemVersion: result.payload.systemVersion,
              focusSide: requestedFocusSide ?? null,
              isLatest: true,
              healthReport: health,
              createdAt: job.createdAt,
              updatedAt: nowIso(),
            });
            if (dag) {
              const feedback = buildTacticalFeedback({
                evaluation,
                dag,
                situation: model,
                runId: request.runId,
                ...(requestedFocusSide ? { focusSide: requestedFocusSide } : {}),
              });
              this.store.saveV4EvalFeedback(evalId, feedback);
              this.store.saveF1TaskLink({
                identityKey: linkId(job.identityKey, `feedback:${evalId}`),
                sourceInstance: request.taskContext.sourceInstance,
                taskId: request.taskContext.taskId,
                roundId: request.taskContext.roundId,
                roundNumber,
                runId: request.runId,
                evalId,
                linkKind: 'feedback',
                systemId: result.payload.systemId,
                systemVersion: result.payload.systemVersion,
                focusSide: requestedFocusSide ?? null,
                isLatest: true,
                feedback,
                createdAt: job.createdAt,
                updatedAt: nowIso(),
              });
            }
          }
        } catch (err) {
          warnings.push(`自动评估异常：${err instanceof Error ? err.message : String(err)}`);
          evalDegraded = true;
        }
      } else if (requestedSystemId) {
        evalDegraded = true;
      }

      const degraded =
        evalDegraded ||
        warnings.length > 0 ||
        health.missingRecommendedTables.length > 0 ||
        health.d6SuspectedMissing ||
        model.isPartial;
      this.touchJob(job, {
        status: degraded ? 'degraded' : 'done',
        stage: degraded ? 'degraded' : 'done',
        progress: 1,
        evalId,
        warnings,
      });
    } catch (err) {
      this.touchJob(job, {
        status: 'failed',
        stage: 'failed',
        progress: 0,
        errorCode: 'f1_eval_failed',
        errorMessage: err instanceof Error ? err.message : String(err),
      });
    }
  }

  getJob(jobId: string): F1IngestJobView | null {
    const job = this.store.getF1IngestJob(jobId);
    return job ? this.jobView(job) : null;
  }

  getSummary(
    sourceInstance: string,
    taskId: string,
    roundId: string,
    runId?: string,
  ): V5Result<F1EvalSummaryLink | Record<string, unknown>> | V5Failure {
    const binding = this.store.getF1TaskBinding(sourceInstance, taskId, roundId);
    const links = this.store.listF1TaskLinks(sourceInstance, taskId, roundId, 'evaluation');
    const link = runId
      ? links.find((l) => l.isLatest && l.runId === runId)
      : links.find((l) => l.isLatest);
    if (!link?.evalId) {
      const jobs = this.store.listF1TaskLinks(sourceInstance, taskId, roundId, 'run');
      const latestRun = jobs.find((l) => l.isLatest);
      const job = latestRun?.runId
        ? this.store.findF1IngestJobByIdentity(
            buildIdentityKey(
              {
                contractVersion: F1_BRIDGE_CONTRACT_VERSION,
                sourceInstance,
                taskId,
                roundId,
                roundNumber: latestRun.roundNumber ?? 1,
                stage: 4,
              },
              latestRun.runId,
            ),
          )
        : null;
      if (job && !['done', 'degraded', 'failed', 'canceled'].includes(job.status)) {
        return {
          ok: true,
          status: 202,
          payload: {
            ok: true,
            status: 'evaluating',
            jobId: job.jobId,
            retryAfterMs: 2000,
          },
        };
      }
      return {
        ok: false,
        status: 404,
        errorCode: 'f1_summary_not_found',
        errorMessage: '该任务轮次尚无可用的评估摘要',
      };
    }

    const evalRecord = this.store.getV4Evaluation(link.evalId);
    if (!evalRecord) {
      return {
        ok: false,
        status: 404,
        errorCode: 'f1_summary_not_found',
        errorMessage: `评估记录不存在：${link.evalId}`,
      };
    }
    const focusSide = link.focusSide ?? binding?.focusSide ?? undefined;
    const evaluation =
      (focusSide && evalRecord.bySide[focusSide]) || evalRecord.overall;
    const dag = this.v4.systemDagStore.get(evalRecord.systemId);
    const storedSummary = this.store.getV4EvaluationSummaryV2(link.evalId);
    let summaryV2: EvalSummaryV2 | null = storedSummary;
    if (!summaryV2 && dag) {
      summaryV2 = buildEvalSummaryV2({
        evaluation,
        dag,
        ...(focusSide ? { focusSide } : {}),
      });
      this.store.saveV4EvaluationSummaryV2(link.evalId, summaryV2);
    }
    if (!summaryV2) {
      return {
        ok: false,
        status: 500,
        errorCode: 'f1_eval_failed',
        errorMessage: `评估体系不存在，无法构建摘要：${evalRecord.systemId}`,
      };
    }

    const runLink =
      this.store
        .listF1TaskLinks(sourceInstance, taskId, roundId, 'run')
        .find((l) => l.isLatest && (!runId || l.runId === runId)) ?? null;
    const health =
      (runLink?.healthReport as CsvHealthReport | undefined) ??
      ({
        csvDir: '',
        totalFiles: 0,
        totalBytes: 0,
        tableCounts: {},
        nonEmptyTables: [],
        missingRecommendedTables: [],
        missingGatedTables: [],
        bomCount: 0,
        d6SuspectedMissing: false,
        warnings: [],
      } satisfies CsvHealthReport);

    const situation = this.store.getRunSituation(evalRecord.runId);
    let csvMtime = link.createdAt;
    try {
      if (situation?.scenarioPath && fs.existsSync(situation.scenarioPath)) {
        csvMtime = fs.statSync(situation.scenarioPath).mtime.toISOString();
      }
    } catch {
      // 保留 link.createdAt 作为兜底
    }
    const degraded =
      health.missingRecommendedTables.length > 0 ||
      health.d6SuspectedMissing ||
      evaluation.availableWeightRatio < 0.5;
    const payload: F1EvalSummaryLink = {
      contractVersion: F1_BRIDGE_CONTRACT_VERSION,
      taskId,
      roundId,
      runId: evalRecord.runId,
      evalId: link.evalId,
      ...(link.studyId ? { studyId: link.studyId } : {}),
      systemId: evalRecord.systemId,
      systemVersion: evalRecord.systemVersion,
      ...(focusSide ? { focusSide } : {}),
      status: degraded ? 'degraded' : 'ready',
      overallScore: evaluation.overallScore,
      rawOverallScore: evaluation.rawOverallScore ?? null,
      gateVerdict: evaluation.gateVerdict ?? null,
      availableWeightRatio: evaluation.availableWeightRatio,
      summaryV2,
      ...(this.store.getV4EvalFeedback(link.evalId)
        ? { tacticalFeedback: this.store.getV4EvalFeedback(link.evalId) as never }
        : {}),
      health,
      deepLink: deepLinks(this.deps.publicBaseUrl, taskId, roundId, link.evalId),
      generatedAt: nowIso(),
      freshness: {
        csvMtime,
        ingestedAt: link.createdAt,
        evaluatedAt: evalRecord.createdAt,
        stale: csvMtime > evalRecord.createdAt,
      },
    };
    return { ok: true, status: 200, payload };
  }

  compareRounds(
    sourceInstance: string,
    taskId: string,
    baseRoundId: string,
    targetRoundId: string,
    systemId?: string,
    focusSide?: string,
  ): V5Result<F1RoundCompareResult> | V5Failure {
    const base = this.store.getLatestF1TaskLink(sourceInstance, taskId, baseRoundId, 'evaluation');
    const target = this.store.getLatestF1TaskLink(sourceInstance, taskId, targetRoundId, 'evaluation');
    if (!base?.evalId || !target?.evalId) {
      return {
        ok: false,
        status: 404,
        errorCode: 'f1_summary_not_found',
        errorMessage: '基准轮或目标轮缺少评估记录',
      };
    }
    const baseRecord = this.store.getV4Evaluation(base.evalId);
    const targetRecord = this.store.getV4Evaluation(target.evalId);
    if (!baseRecord || !targetRecord) {
      return {
        ok: false,
        status: 404,
        errorCode: 'f1_summary_not_found',
        errorMessage: '评估记录不存在',
      };
    }
    const reasons: string[] = [];
    if (baseRecord.systemId !== targetRecord.systemId) reasons.push('system_changed');
    if (baseRecord.systemVersion !== targetRecord.systemVersion) reasons.push('version_changed');
    if ((baseRecord.metricGraphId ?? '') !== (targetRecord.metricGraphId ?? '')) {
      reasons.push('graph_changed');
    }
    const baseSide = focusSide ?? base.focusSide ?? undefined;
    const targetSide = focusSide ?? target.focusSide ?? undefined;
    if ((baseSide ?? '') !== (targetSide ?? '')) reasons.push('side_changed');
    if (systemId && (baseRecord.systemId !== systemId || targetRecord.systemId !== systemId)) {
      reasons.push('system_changed');
    }
    const coverageKey = (roundId: string, runId: string | null): string => {
      const link = this.store
        .listF1TaskLinks(sourceInstance, taskId, roundId, 'run')
        .find((l) => l.isLatest && (!runId || l.runId === runId));
      const health = link?.healthReport as CsvHealthReport | undefined;
      if (!health) return 'unknown';
      return JSON.stringify([
        [...(health.missingRecommendedTables ?? [])].sort(),
        health.d6SuspectedMissing === true,
      ]);
    };
    const baseCoverage = coverageKey(baseRoundId, base.runId ?? null);
    const targetCoverage = coverageKey(targetRoundId, target.runId ?? null);
    if (baseCoverage !== targetCoverage) reasons.push('coverage_changed');
    const comparable = reasons.length === 0 && (!focusSide || baseSide === targetSide);

    const baseSummary = this.summaryForRecord(baseRecord, base.focusSide ?? undefined);
    const targetSummary = this.summaryForRecord(targetRecord, target.focusSide ?? undefined);
    const baseBars = baseSummary?.summaryV2.bars ?? [];
    const targetBars = targetSummary?.summaryV2.bars ?? [];
    const labels = Array.from(
      new Set([...baseBars.map((b) => b.label), ...targetBars.map((b) => b.label)]),
    );
    const deltas: F1RoundCompareDelta[] = labels.map((label) => {
      const b = baseBars.find((x) => x.label === label)?.value ?? null;
      const t = targetBars.find((x) => x.label === label)?.value ?? null;
      const delta = b !== null && t !== null ? t - b : null;
      const deltaPct = delta !== null && b ? (delta / Math.abs(b)) * 100 : null;
      const status: F1RoundCompareDelta['status'] =
        delta === null
          ? 'unavailable'
          : delta > 2
            ? 'improved'
            : delta < -2
              ? 'regressed'
              : 'flat';
      return {
        dimensionId: label,
        label,
        base: b,
        target: t,
        delta,
        deltaPct,
        status: comparable ? status : 'unavailable',
        ...(comparable ? {} : { degraded: true }),
      };
    });
    const radar =
      baseSummary && targetSummary &&
      baseSummary.summaryV2.radar.dimensions.join('|') ===
        targetSummary.summaryV2.radar.dimensions.join('|')
        ? {
            dimensions: baseSummary.summaryV2.radar.dimensions,
            base: baseSummary.summaryV2.radar.scores,
            target: targetSummary.summaryV2.radar.scores,
          }
        : undefined;
    const summary = comparable
      ? `两轮评估可比：${deltas
          .filter((d) => d.status !== 'unavailable')
          .map((d) => `${d.label} ${d.delta! >= 0 ? '+' : ''}${d.delta!.toFixed(1)}`)
          .join('；') || '无维度差异'}`
      : `不可比（${reasons.join(', ')}）；仅展示数值，不输出改善/退化结论。`;

    return {
      ok: true,
      status: 200,
      payload: {
        comparable,
        reasons,
        base: { roundId: baseRoundId, evalId: base.evalId, overallScore: baseRecord.overallScore },
        target: {
          roundId: targetRoundId,
          evalId: target.evalId,
          overallScore: targetRecord.overallScore,
        },
        deltas,
        ...(radar ? { radar } : {}),
        summary,
      },
    };
  }

  private summaryForRecord(
    record: ReturnType<EvalSqliteStore['getV4Evaluation']>,
    focusSide?: string,
  ): { summaryV2: EvalSummaryV2 } | null {
    if (!record) return null;
    const stored = this.store.getV4EvaluationSummaryV2(record.evalId);
    if (stored) return { summaryV2: stored };
    const dag = this.v4.systemDagStore.get(record.systemId);
    if (!dag) return null;
    const evaluation =
      (focusSide && record.bySide[focusSide]) || record.overall;
    return {
      summaryV2: buildEvalSummaryV2({
        evaluation,
        dag,
        ...(focusSide ? { focusSide } : {}),
      }),
    };
  }

  health(): Record<string, unknown> {
    return {
      ok: true,
      service: 'f1-eval-service',
      contractVersion: F1_BRIDGE_CONTRACT_VERSION,
      schemaVersion: this.store.getSchemaVersion(),
      db: this.store.getStats(),
      f1Bridge: {
        publicBaseUrl: this.deps.publicBaseUrl,
        exportRoots: (process.env.F1_EVENT_EXPORT_ALLOWLIST ?? process.env.F1_EVENT_EXPORT_ROOT ?? '')
          .split(/[;,]/)
          .map((s) => s.trim())
          .filter(Boolean),
      },
    };
  }

  /** 启动恢复：进程重启后，未终态的 job 不可能继续执行，显式标记 interrupted。 */
  recoverInterruptedJobs(): number {
    const active = this.store.listActiveF1IngestJobs();
    for (const job of active) {
      this.touchJob(job, {
        status: 'failed',
        stage: 'failed',
        errorCode: 'f1_job_interrupted',
        errorMessage: 'eval-service 重启导致 job 中断；可重新 ingest（同 payload 幂等）或 forceRefresh',
      });
    }
    return active.length;
  }
}

export function createV5Service(deps: V5ServiceDeps): V5Service {
  return new V5Service(deps);
}

export function isSystemDag(value: EvaluationSystemDag | undefined): value is EvaluationSystemDag {
  return Boolean(value);
}
