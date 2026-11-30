/**
 * V5 F1-AI ↔ eval-service 双向桥接契约（M0 冻结层）
 *
 * 说明：
 * - 本文件只定义 DTO 与轻量运行时校验，不依赖 HTTP/DB。
 * - `EvalSummaryV2` / `TacticalFeedbackPayload` 复用 core/types.ts 的既有契约。
 * - proxy（demo-ui）侧使用同名 JSON 字段；字段名一旦发布按 contractVersion 演进。
 */

import type {
  EvalSummaryV2,
  TacticalFeedbackPayload,
} from '../core/types.ts';

export const F1_BRIDGE_CONTRACT_VERSION = 'v5.0' as const;

export type F1ContractVersion = typeof F1_BRIDGE_CONTRACT_VERSION;

export interface F1EvalBinding {
  systemId: string;
  systemVersion?: string;
  focusSide?: string;
  boundAt: string;
  boundBy: 'operator' | 'ai';
  status?: 'active' | 'stale';
}

export interface F1TaskContext {
  contractVersion: F1ContractVersion;
  sourceInstance: string;
  taskId: string;
  roundId: string;
  roundNumber: number;
  baseRoundId?: string;
  taskName?: string;
  stage: 1 | 2 | 3 | 4;
  sessionId?: string;
  conversationId?: string;
  goalText?: string;
  acceptanceCriteria?: string[];
  experimentVars?: Record<string, string | number | boolean>;
  binding?: F1EvalBinding;
  scenarioPath?: string;
  scenarioName?: string;
}

export type F1SourceKind = 'single_run' | 'mc_batch' | 'matrix_batch';

export type F1TerminalOutcome = 'done' | 'stopped' | 'timed_out' | 'failed';

export interface F1BatchCase {
  caseId: string;
  caseName: string;
  csvDir: string;
  isBaseline?: boolean;
}

export interface F1RunIngestRequest {
  contractVersion: F1ContractVersion;
  idempotencyKey?: string;
  taskContext: F1TaskContext;
  runId: string;
  timelineId?: string;
  exportDirRef?: string;
  /** 绝对路径；proxy 负责解析并做 allowlist 校验 */
  csvDir?: string;
  sourceKind: F1SourceKind;
  terminalOutcome: F1TerminalOutcome;
  partial?: boolean;
  startClock?: string;
  endClock?: string;
  elapsedGameSeconds?: number;
  batchCases?: F1BatchCase[];
  forceRefresh?: boolean;
  requestedEval?: {
    systemId?: string;
    focusSide?: string;
    auto?: boolean;
  };
}

/** ④段批跑/矩阵完成后，按 case 批量建 Study 并启动评估。 */
export interface F1BatchIngestRequest {
  contractVersion: F1ContractVersion;
  idempotencyKey?: string;
  taskContext: F1TaskContext;
  sourceKind: 'mc_batch' | 'matrix_batch';
  batchCases: F1BatchCase[];
  systemId: string;
  focusSide?: string;
  studyName?: string;
  maxRunsPerCase?: number;
  forceRefresh?: boolean;
}

export interface F1ArchiveEntry {
  sourceInstance?: string;
  taskId: string;
  taskName?: string;
  roundId: string;
  roundNumber?: number;
  runId: string;
  csvDir: string;
  exportDirRef?: string;
  terminalOutcome?: F1TerminalOutcome;
  completedAt?: string;
  evidenceSource?: string;
}

export interface CsvHealthReport {
  csvDir: string;
  totalFiles: number;
  totalBytes: number;
  tableCounts: Record<string, number>;
  nonEmptyTables: string[];
  missingRecommendedTables: string[];
  missingGatedTables: Array<{ table: string; gating: string }>;
  bomCount: number;
  d6SuspectedMissing: boolean;
  warnings: string[];
}

export interface F1IngestJobView {
  jobId: string;
  status: string;
  stage: string;
  progress: number;
  identityKey: string;
  taskId: string;
  roundId: string;
  runId: string | null;
  evalId: string | null;
  studyId: string | null;
  health?: CsvHealthReport;
  warnings: string[];
  errorCode: string | null;
  errorMessage: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface F1DeepLinks {
  cockpit: string;
  realtime?: string;
  data: string;
}

export interface F1EvalSummaryLink {
  contractVersion: F1ContractVersion;
  taskId: string;
  roundId: string;
  runId: string;
  evalId: string;
  studyId?: string;
  systemId: string;
  systemVersion: string;
  focusSide?: string;
  status: 'ready' | 'degraded' | 'evaluating' | 'failed';
  overallScore: number | null;
  rawOverallScore?: number | null;
  gateVerdict: 'PASS' | 'WARNING' | 'DISQUALIFIED' | null;
  availableWeightRatio: number;
  summaryV2: EvalSummaryV2;
  tacticalFeedback?: TacticalFeedbackPayload;
  health: CsvHealthReport;
  deepLink: F1DeepLinks;
  generatedAt: string;
  freshness: {
    csvMtime: string;
    ingestedAt: string;
    evaluatedAt: string | null;
    stale: boolean;
  };
}

export interface F1RoundCompareDelta {
  dimensionId: string;
  label: string;
  base: number | null;
  target: number | null;
  delta: number | null;
  deltaPct: number | null;
  status: 'improved' | 'regressed' | 'flat' | 'unavailable';
  degraded?: boolean;
}

export interface F1RoundCompareResult {
  comparable: boolean;
  reasons: string[];
  base: { roundId: string; evalId: string; overallScore: number | null };
  target: { roundId: string; evalId: string; overallScore: number | null };
  deltas: F1RoundCompareDelta[];
  radar?: { dimensions: string[]; base: number[]; target: number[] };
  summary: string;
}

export type F1BridgeErrorCode =
  | 'f1_export_root_unset'
  | 'f1_path_outside_allowlist'
  | 'f1_csv_not_found'
  | 'f1_ambiguous_export'
  | 'f1_export_too_large'
  | 'f1_invalid_request'
  | 'f1_job_conflict'
  | 'f1_job_not_found'
  | 'f1_summary_not_found'
  | 'f1_binding_stale'
  | 'f1_eval_incomparable'
  | 'f1_eval_failed';

const TASK_ID_RE = /^[A-Za-z0-9._-]{1,64}$/;
const ROUND_ID_RE = /^[A-Za-z0-9._-]{1,64}$/;

export function isValidTaskId(value: unknown): value is string {
  return typeof value === 'string' && TASK_ID_RE.test(value);
}

export function isValidRoundId(value: unknown): value is string {
  return typeof value === 'string' && ROUND_ID_RE.test(value);
}

export function asNonEmptyString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

export function asNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

export function asBoolean(value: unknown): boolean | undefined {
  return typeof value === 'boolean' ? value : undefined;
}

function normalizeBinding(raw: unknown): F1EvalBinding | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const b = raw as Record<string, unknown>;
  const systemId = asNonEmptyString(b.systemId);
  if (!systemId) return undefined;
  const boundBy = b.boundBy === 'ai' ? 'ai' : 'operator';
  return {
    systemId,
    ...(asNonEmptyString(b.systemVersion) ? { systemVersion: asNonEmptyString(b.systemVersion) } : {}),
    ...(asNonEmptyString(b.focusSide) ? { focusSide: asNonEmptyString(b.focusSide) } : {}),
    boundAt: asNonEmptyString(b.boundAt) ?? new Date().toISOString(),
    boundBy,
    ...(b.status === 'stale' ? { status: 'stale' as const } : { status: 'active' as const }),
  };
}

/**
 * 轻量规范化：只接受契约内字段，坏字段丢弃而不是抛错；
 * 身份字段（taskId/roundId/runId）非法时返回 null，由调用方回 400。
 */
export function normalizeTaskContext(raw: unknown): F1TaskContext | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  if (!isValidTaskId(r.taskId) || !isValidRoundId(r.roundId)) return null;
  const roundNumberRaw = asNumber(r.roundNumber);
  const roundNumber =
    roundNumberRaw !== undefined && roundNumberRaw >= 1 ? Math.trunc(roundNumberRaw) : 1;
  const stageRaw = asNumber(r.stage);
  const stage = ([1, 2, 3, 4].includes(stageRaw ?? -1) ? stageRaw : 3) as 1 | 2 | 3 | 4;
  const criteria = Array.isArray(r.acceptanceCriteria)
    ? r.acceptanceCriteria
        .filter((x): x is string => typeof x === 'string' && x.trim().length > 0)
        .slice(0, 20)
        .map((x) => x.slice(0, 512))
    : undefined;
  const varsRaw = r.experimentVars;
  const experimentVars: Record<string, string | number | boolean> | undefined =
    varsRaw && typeof varsRaw === 'object' && !Array.isArray(varsRaw)
      ? Object.fromEntries(
          Object.entries(varsRaw as Record<string, unknown>)
            .filter(([, v]) => ['string', 'number', 'boolean'].includes(typeof v))
            .slice(0, 100) as Array<[string, string | number | boolean]>,
        )
      : undefined;
  const binding = normalizeBinding(r.binding);
  return {
    contractVersion: F1_BRIDGE_CONTRACT_VERSION,
    sourceInstance: asNonEmptyString(r.sourceInstance) ?? 'local',
    taskId: r.taskId,
    roundId: r.roundId,
    roundNumber,
    ...(asNonEmptyString(r.baseRoundId) ? { baseRoundId: asNonEmptyString(r.baseRoundId) } : {}),
    ...(asNonEmptyString(r.taskName) ? { taskName: asNonEmptyString(r.taskName) } : {}),
    stage,
    ...(asNonEmptyString(r.sessionId) ? { sessionId: asNonEmptyString(r.sessionId) } : {}),
    ...(asNonEmptyString(r.conversationId)
      ? { conversationId: asNonEmptyString(r.conversationId) }
      : {}),
    ...(asNonEmptyString(r.goalText) ? { goalText: asNonEmptyString(r.goalText)!.slice(0, 4096) } : {}),
    ...(criteria && criteria.length ? { acceptanceCriteria: criteria } : {}),
    ...(experimentVars && Object.keys(experimentVars).length ? { experimentVars } : {}),
    ...(binding ? { binding } : {}),
    ...(asNonEmptyString(r.scenarioPath) ? { scenarioPath: asNonEmptyString(r.scenarioPath) } : {}),
    ...(asNonEmptyString(r.scenarioName) ? { scenarioName: asNonEmptyString(r.scenarioName) } : {}),
  };
}

export function normalizeRunIngestRequest(raw: unknown): F1RunIngestRequest | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const taskContext = normalizeTaskContext(r.taskContext);
  if (!taskContext) return null;
  const runId = asNonEmptyString(r.runId);
  if (!runId) return null;
  const sourceKind = ['single_run', 'mc_batch', 'matrix_batch'].includes(String(r.sourceKind))
    ? (String(r.sourceKind) as F1SourceKind)
    : 'single_run';
  const terminalOutcome = ['done', 'stopped', 'timed_out', 'failed'].includes(
    String(r.terminalOutcome),
  )
    ? (String(r.terminalOutcome) as F1TerminalOutcome)
    : 'done';
  const batchCases = Array.isArray(r.batchCases)
    ? r.batchCases
        .map((c) => {
          if (!c || typeof c !== 'object') return null;
          const rawCase = c as Record<string, unknown>;
          const caseId = asNonEmptyString(rawCase.caseId);
          const csvDir = asNonEmptyString(rawCase.csvDir);
          if (!caseId || !csvDir) return null;
          return {
            caseId,
            caseName: asNonEmptyString(rawCase.caseName) ?? caseId,
            csvDir,
            ...(rawCase.isBaseline === true ? { isBaseline: true } : {}),
          };
        })
        .filter((x): x is F1BatchCase => Boolean(x))
        .slice(0, 500)
    : undefined;
  const requestedEvalRaw =
    r.requestedEval && typeof r.requestedEval === 'object'
      ? (r.requestedEval as Record<string, unknown>)
      : undefined;
  const requestedEval = requestedEvalRaw
    ? {
        ...(asNonEmptyString(requestedEvalRaw.systemId)
          ? { systemId: asNonEmptyString(requestedEvalRaw.systemId) }
          : {}),
        ...(asNonEmptyString(requestedEvalRaw.focusSide)
          ? { focusSide: asNonEmptyString(requestedEvalRaw.focusSide) }
          : {}),
        ...(requestedEvalRaw.auto === false ? { auto: false } : { auto: true }),
      }
    : undefined;
  return {
    contractVersion: F1_BRIDGE_CONTRACT_VERSION,
    ...(asNonEmptyString(r.idempotencyKey) ? { idempotencyKey: asNonEmptyString(r.idempotencyKey) } : {}),
    taskContext,
    runId,
    ...(asNonEmptyString(r.timelineId) ? { timelineId: asNonEmptyString(r.timelineId) } : {}),
    ...(asNonEmptyString(r.exportDirRef) ? { exportDirRef: asNonEmptyString(r.exportDirRef) } : {}),
    ...(asNonEmptyString(r.csvDir) ? { csvDir: asNonEmptyString(r.csvDir) } : {}),
    sourceKind,
    terminalOutcome,
    partial: r.partial === true,
    ...(asNonEmptyString(r.startClock) ? { startClock: asNonEmptyString(r.startClock) } : {}),
    ...(asNonEmptyString(r.endClock) ? { endClock: asNonEmptyString(r.endClock) } : {}),
    ...(asNumber(r.elapsedGameSeconds) !== undefined
      ? { elapsedGameSeconds: asNumber(r.elapsedGameSeconds) }
      : {}),
    ...(batchCases && batchCases.length ? { batchCases } : {}),
    forceRefresh: r.forceRefresh === true,
    ...(requestedEval ? { requestedEval } : {}),
  };
}

export function buildIdentityKey(taskContext: F1TaskContext, runId: string): string {
  return [
    taskContext.sourceInstance || 'local',
    taskContext.taskId,
    taskContext.roundId,
    runId,
  ].join(':');
}

const MAX_BATCH_CASES = 500;

export function normalizeBatchIngestRequest(raw: unknown): F1BatchIngestRequest | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const taskContext = normalizeTaskContext(r.taskContext);
  if (!taskContext) return null;
  const systemId = asNonEmptyString(r.systemId);
  if (!systemId) return null;
  const casesRaw = Array.isArray(r.batchCases) ? r.batchCases : [];
  const batchCases: F1BatchCase[] = [];
  for (const c of casesRaw) {
    if (!c || typeof c !== 'object') continue;
    const rawCase = c as Record<string, unknown>;
    const caseId = asNonEmptyString(rawCase.caseId);
    const csvDir = asNonEmptyString(rawCase.csvDir);
    if (!caseId || !csvDir) continue;
    batchCases.push({
      caseId,
      caseName: asNonEmptyString(rawCase.caseName) ?? caseId,
      csvDir,
      ...(rawCase.isBaseline === true ? { isBaseline: true } : {}),
    });
    if (batchCases.length >= MAX_BATCH_CASES) break;
  }
  if (batchCases.length === 0) return null;
  const maxRuns = asNumber(r.maxRunsPerCase);
  return {
    contractVersion: F1_BRIDGE_CONTRACT_VERSION,
    ...(asNonEmptyString(r.idempotencyKey)
      ? { idempotencyKey: asNonEmptyString(r.idempotencyKey) }
      : {}),
    taskContext,
    sourceKind: r.sourceKind === 'matrix_batch' ? 'matrix_batch' : 'mc_batch',
    batchCases,
    systemId,
    ...(asNonEmptyString(r.focusSide) ? { focusSide: asNonEmptyString(r.focusSide) } : {}),
    ...(asNonEmptyString(r.studyName) ? { studyName: asNonEmptyString(r.studyName) } : {}),
    ...(maxRuns !== undefined && maxRuns > 0 ? { maxRunsPerCase: Math.trunc(maxRuns) } : {}),
    forceRefresh: r.forceRefresh === true,
  };
}

export function normalizeArchiveEntries(raw: unknown): {
  entries: F1ArchiveEntry[];
  skipped: number;
} {
  const list = Array.isArray(raw) ? raw : [];
  const entries: F1ArchiveEntry[] = [];
  let skipped = 0;
  for (const item of list) {
    if (entries.length >= MAX_BATCH_CASES) {
      skipped += 1;
      continue;
    }
    if (!item || typeof item !== 'object') {
      skipped += 1;
      continue;
    }
    const r = item as Record<string, unknown>;
    const taskId = asNonEmptyString(r.taskId);
    const roundId = asNonEmptyString(r.roundId);
    const runId = asNonEmptyString(r.runId);
    const csvDir = asNonEmptyString(r.csvDir);
    if (!taskId || !roundId || !runId || !csvDir) {
      skipped += 1;
      continue;
    }
    const roundNumber = asNumber(r.roundNumber);
    const outcome = ['done', 'stopped', 'timed_out', 'failed'].includes(String(r.terminalOutcome))
      ? (String(r.terminalOutcome) as F1TerminalOutcome)
      : 'done';
    entries.push({
      ...(asNonEmptyString(r.sourceInstance)
        ? { sourceInstance: asNonEmptyString(r.sourceInstance) }
        : {}),
      taskId,
      ...(asNonEmptyString(r.taskName) ? { taskName: asNonEmptyString(r.taskName) } : {}),
      roundId,
      ...(roundNumber !== undefined && roundNumber >= 1
        ? { roundNumber: Math.trunc(roundNumber) }
        : {}),
      runId,
      csvDir,
      ...(asNonEmptyString(r.exportDirRef) ? { exportDirRef: asNonEmptyString(r.exportDirRef) } : {}),
      terminalOutcome: outcome,
      ...(asNonEmptyString(r.completedAt) ? { completedAt: asNonEmptyString(r.completedAt) } : {}),
      ...(asNonEmptyString(r.evidenceSource)
        ? { evidenceSource: asNonEmptyString(r.evidenceSource) }
        : {}),
    });
  }
  return { entries, skipped };
}

export function archiveEntryToRunRequest(entry: F1ArchiveEntry): F1RunIngestRequest {
  return {
    contractVersion: F1_BRIDGE_CONTRACT_VERSION,
    taskContext: {
      contractVersion: F1_BRIDGE_CONTRACT_VERSION,
      sourceInstance: entry.sourceInstance ?? 'local',
      taskId: entry.taskId,
      roundId: entry.roundId,
      roundNumber: entry.roundNumber ?? 1,
      ...(entry.taskName ? { taskName: entry.taskName } : {}),
      stage: 3,
    },
    runId: entry.runId,
    ...(entry.exportDirRef ? { exportDirRef: entry.exportDirRef } : {}),
    csvDir: entry.csvDir,
    sourceKind: 'single_run',
    terminalOutcome: entry.terminalOutcome ?? 'done',
    partial: (entry.terminalOutcome ?? 'done') !== 'done',
    forceRefresh: false,
  };
}
