/**
 * V5 HTTP 路由（M1）
 *
 * 挂载点：server.ts 在 V4 路由之后调用 handleV5ApiRequest。
 * 不在这里直接读 body 流；复用 server.ts 的 readJsonBody/sendJson。
 */

import type { IncomingMessage, ServerResponse } from 'node:http';
import {
  asNonEmptyString,
  isValidRoundId,
  isValidTaskId,
} from './f1-bridge-types.ts';
import { V5Service } from './v5-service.ts';

type ReadJsonBody = (req: IncomingMessage) => Promise<Record<string, unknown>>;
type SendJson = (res: ServerResponse, status: number, payload: unknown) => void;

function sendFailure(
  sendJson: SendJson,
  res: ServerResponse,
  failure: { status: number; errorCode: string; errorMessage: string; extra?: Record<string, unknown> },
): void {
  sendJson(res, failure.status, {
    ok: false,
    errorCode: failure.errorCode,
    errorMessage: failure.errorMessage,
    ...(failure.extra ?? {}),
  });
}

export async function handleV5ApiRequest(
  req: IncomingMessage,
  res: ServerResponse,
  pathname: string,
  readJsonBody: ReadJsonBody,
  sendJson: SendJson,
  service: V5Service,
): Promise<boolean> {
  if (!pathname.startsWith('/api/v5')) return false;

  const method = req.method || 'GET';

  if (method === 'GET' && pathname === '/api/v5/health') {
    sendJson(res, 200, service.health());
    return true;
  }

  if (method === 'POST' && pathname === '/api/v5/ingest/run') {
    const body = await readJsonBody(req);
    const result = await service.ingestRun(body);
    if (!result.ok) {
      sendFailure(sendJson, res, result);
      return true;
    }
    sendJson(res, result.status, result.payload);
    return true;
  }

  if (method === 'POST' && pathname === '/api/v5/ingest/batch') {
    const body = await readJsonBody(req);
    const result = await service.ingestBatch(body);
    if (!result.ok) {
      sendFailure(sendJson, res, result);
      return true;
    }
    sendJson(res, result.status, result.payload);
    return true;
  }

  if (method === 'POST' && pathname === '/api/v5/ingest/archive-scan') {
    const body = await readJsonBody(req);
    const result = await service.archiveScan(body);
    if (!result.ok) {
      sendFailure(sendJson, res, result);
      return true;
    }
    sendJson(res, result.status, result.payload);
    return true;
  }

  const jobMatch = pathname.match(/^\/api\/v5\/jobs\/([^/]+)$/);
  if (method === 'GET' && jobMatch) {
    const jobId = decodeURIComponent(jobMatch[1]!);
    const job = service.getJob(jobId);
    if (!job) {
      sendFailure(sendJson, res, {
        status: 404,
        errorCode: 'f1_job_not_found',
        errorMessage: `job 不存在：${jobId}`,
      });
      return true;
    }
    sendJson(res, 200, { ok: true, job });
    return true;
  }

  const summaryMatch = pathname.match(
    /^\/api\/v5\/tasks\/([^/]+)\/rounds\/([^/]+)\/summary$/,
  );
  if (method === 'GET' && summaryMatch) {
    const taskId = decodeURIComponent(summaryMatch[1]!);
    const roundId = decodeURIComponent(summaryMatch[2]!);
    if (!isValidTaskId(taskId) || !isValidRoundId(roundId)) {
      sendFailure(sendJson, res, {
        status: 400,
        errorCode: 'f1_invalid_request',
        errorMessage: '非法的 taskId / roundId',
      });
      return true;
    }
    const url = new URL(req.url || pathname, 'http://127.0.0.1');
    const sourceInstance = asNonEmptyString(url.searchParams.get('sourceInstance')) ?? 'local';
    const runId = asNonEmptyString(url.searchParams.get('runId'));
    const result = service.getSummary(sourceInstance, taskId, roundId, runId);
    if (!result.ok) {
      sendFailure(sendJson, res, result);
      return true;
    }
    sendJson(res, result.status, result.payload);
    return true;
  }

  const compareMatch = pathname.match(/^\/api\/v5\/tasks\/([^/]+)\/compare-rounds$/);
  if (method === 'POST' && compareMatch) {
    const taskId = decodeURIComponent(compareMatch[1]!);
    if (!isValidTaskId(taskId)) {
      sendFailure(sendJson, res, {
        status: 400,
        errorCode: 'f1_invalid_request',
        errorMessage: '非法的 taskId',
      });
      return true;
    }
    const body = await readJsonBody(req);
    const baseRoundId = asNonEmptyString(body.baseRoundId);
    const targetRoundId = asNonEmptyString(body.targetRoundId);
    if (!baseRoundId || !targetRoundId || !isValidRoundId(baseRoundId) || !isValidRoundId(targetRoundId)) {
      sendFailure(sendJson, res, {
        status: 400,
        errorCode: 'f1_invalid_request',
        errorMessage: '必须提供合法的 baseRoundId 与 targetRoundId',
      });
      return true;
    }
    const sourceInstance = asNonEmptyString(body.sourceInstance) ?? 'local';
    const result = service.compareRounds(
      sourceInstance,
      taskId,
      baseRoundId,
      targetRoundId,
      asNonEmptyString(body.systemId),
      asNonEmptyString(body.focusSide),
    );
    if (!result.ok) {
      sendFailure(sendJson, res, result);
      return true;
    }
    sendJson(res, result.status, result.payload);
    return true;
  }

  if (method === 'POST' && pathname === '/api/v5/ingest/sync-from-f1') {
    const body = await readJsonBody(req);
    const proxyBase = String(process.env.F1_PROXY_URL || 'http://127.0.0.1:7177').replace(/\/+$/, '');
    const dryRun = Boolean(body.dryRun);
    try {
      const resp = await fetch(`${proxyBase}/api/f1/export-index?limit=200`, {
        signal: AbortSignal.timeout(4000),
      });
      if (!resp.ok) {
        sendFailure(sendJson, res, {
          status: 502,
          errorCode: 'f1_proxy_error',
          errorMessage: `F1 代理返回 HTTP ${resp.status}`,
        });
        return true;
      }
      const data = (await resp.json()) as { entries?: unknown[] };
      const entries = Array.isArray(data?.entries) ? data.entries : [];
      const scanRes = await service.archiveScan({ entries, dryRun });
      if (!scanRes.ok) {
        sendFailure(sendJson, res, scanRes);
        return true;
      }
      sendJson(res, scanRes.status, { ...((scanRes.payload as Record<string, unknown>) ?? {}), totalIndexed: entries.length });
    } catch (err) {
      sendFailure(sendJson, res, {
        status: 502,
        errorCode: 'f1_proxy_offline',
        errorMessage: `无法连接 F1 代理 (${proxyBase})：${err instanceof Error ? err.message : String(err)}`,
      });
    }
    return true;
  }

  return false;
}
