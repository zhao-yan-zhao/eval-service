/**
 * V5 live_push HTTP 路由：
 * - 复用 RealtimeMonitor 的 replay/stepFrame 能力，不另建会话注册表。
 * - frames 使用 NDJSON 流式逐行解析，单行超限 413、坏行跳过并计数。
 */

import type { IncomingMessage, ServerResponse } from 'node:http';
import {
  LiveSessionError,
  type LiveSessionInfo,
  type RealtimeMonitor,
} from './monitor.ts';

type ReadJsonBody = (req: IncomingMessage) => Promise<Record<string, unknown>>;
type SendJson = (res: ServerResponse, status: number, payload: unknown) => void;

const DEFAULT_MAX_FRAME_BYTES = 262_144;
const MAX_LINES_PER_REQUEST = 100;

function sendLiveError(sendJson: SendJson, res: ServerResponse, err: unknown): void {
  if (err instanceof LiveSessionError) {
    sendJson(res, err.statusCode, { ok: false, errorCode: err.code, errorMessage: err.message });
    return;
  }
  sendJson(res, 500, {
    ok: false,
    errorCode: 'live_internal_error',
    errorMessage: err instanceof Error ? err.message : String(err),
  });
}

interface ParsedFrames {
  framLines: string[];
  dropped: number;
  tooLarge: boolean;
  tooMany: boolean;
}

/**
 * 从请求流读取 NDJSON：每行允许两种形态：
 *   1) { frameLine: "<原始 BS JSON 字符串>", receivedAt?, serverId?, scenarioTime? }
 *   2) { frame: {...} } 或直接原始帧 JSON
 * 超过 maxFrameBytes 立即中止并返回 tooLarge。
 */
async function readNdjsonFrames(
  req: IncomingMessage,
  maxFrameBytes: number,
): Promise<ParsedFrames> {
  let buffer = '';
  const framLines: string[] = [];
  let dropped = 0;
  let tooLarge = false;
  let tooMany = false;

  const handleLine = (rawLine: string): boolean => {
    const line = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine;
    if (!line.trim()) return true;
    if (framLines.length >= MAX_LINES_PER_REQUEST) {
      tooMany = true;
      return false;
    }
    let frameLine = line;
    try {
      const parsed = JSON.parse(line) as Record<string, unknown>;
      if (typeof parsed.frameLine === 'string') {
        frameLine = parsed.frameLine;
      } else if (parsed.frame && typeof parsed.frame === 'object') {
        frameLine = JSON.stringify(parsed.frame);
      }
    } catch {
      dropped += 1;
      return true;
    }
    if (Buffer.byteLength(frameLine, 'utf8') > maxFrameBytes) {
      tooLarge = true;
      return false;
    }
    framLines.push(frameLine);
    return true;
  };

  for await (const chunk of req) {
    buffer += Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk);
    let newline = buffer.indexOf('\n');
    while (newline >= 0) {
      const rawLine = buffer.slice(0, newline);
      buffer = buffer.slice(newline + 1);
      if (!handleLine(rawLine)) break;
      newline = buffer.indexOf('\n');
    }
    if (tooLarge || tooMany) break;
    if (Buffer.byteLength(buffer, 'utf8') > maxFrameBytes) {
      tooLarge = true;
      break;
    }
  }
  if (!tooLarge && !tooMany && buffer.trim()) {
    handleLine(buffer);
  }
  return { framLines, dropped, tooLarge, tooMany };
}

export async function handleLiveSessionsRequest(
  req: IncomingMessage,
  res: ServerResponse,
  pathname: string,
  readJsonBody: ReadJsonBody,
  sendJson: SendJson,
  monitor: RealtimeMonitor,
): Promise<boolean> {
  const method = req.method || 'GET';

  if (method === 'POST' && pathname === '/api/realtime/live-sessions') {
    try {
      const body = await readJsonBody(req);
      const taskId = typeof body.taskId === 'string' ? body.taskId.trim() : '';
      const roundId = typeof body.roundId === 'string' ? body.roundId.trim() : '';
      const serverId = typeof body.serverId === 'string' ? body.serverId.trim() : '';
      if (!taskId || !roundId || !serverId) {
        sendJson(res, 400, {
          ok: false,
          errorCode: 'f1_invalid_request',
          errorMessage: 'taskId / roundId / serverId 必填',
        });
        return true;
      }
      const sampling =
        body.sampling && typeof body.sampling === 'object'
          ? (body.sampling as Record<string, unknown>)
          : {};
      const maxFrameBytes =
        typeof sampling.maxFrameBytes === 'number' && sampling.maxFrameBytes > 0
          ? Math.trunc(sampling.maxFrameBytes)
          : DEFAULT_MAX_FRAME_BYTES;
      const info = monitor.createLiveSession({
        taskId,
        roundId,
        ...(typeof body.runId === 'string' && body.runId.trim()
          ? { runId: body.runId.trim() }
          : {}),
        ...(typeof body.systemId === 'string' && body.systemId.trim()
          ? { systemId: body.systemId.trim() }
          : {}),
        serverId,
        maxFrameBytes,
      });
      sendJson(res, 201, { ok: true, session: info, ...info });
    } catch (err) {
      sendLiveError(sendJson, res, err);
    }
    return true;
  }

  const match = pathname.match(/^\/api\/realtime\/live-sessions\/([^/]+)(?:\/(heartbeat|finish|frames))?$/);
  if (!match) return false;
  const sessionId = decodeURIComponent(match[1]!);
  const action = match[2];

  try {
    if (method === 'GET' && !action) {
      sendJson(res, 200, { ok: true, session: monitor.getLiveSession(sessionId) });
      return true;
    }
    if (method === 'POST' && action === 'heartbeat') {
      sendJson(res, 200, { ok: true, session: monitor.heartbeatLiveSession(sessionId) });
      return true;
    }
    if (method === 'POST' && action === 'finish') {
      let reason = 'done';
      try {
        const body = await readJsonBody(req);
        if (typeof body.reason === 'string' && body.reason) reason = body.reason;
      } catch {
        // finish 允许空 body
      }
      const info = monitor.finishLiveSession(sessionId);
      sendJson(res, 200, { ok: true, session: info, reason });
      return true;
    }
    if (method === 'POST' && action === 'frames') {
      const session = monitor.getLiveSession(sessionId) as LiveSessionInfo;
      const parsed = await readNdjsonFrames(req, session.maxFrameBytes);
      if (parsed.tooLarge) {
        sendJson(res, 413, {
          ok: false,
          errorCode: 'frame_too_large',
          errorMessage: `单帧超过 ${session.maxFrameBytes} 字节`,
        });
        return true;
      }
      if (parsed.tooMany) {
        sendJson(res, 429, {
          ok: false,
          errorCode: 'frame_backpressure',
          errorMessage: `单次请求最多 ${MAX_LINES_PER_REQUEST} 帧`,
        });
        return true;
      }
      let applied = 0;
      let truncated = false;
      for (const frameLine of parsed.framLines) {
        const result = await monitor.pushLiveFrame(sessionId, frameLine);
        if (result.applied) applied += 1;
        if (result.truncated) {
          truncated = true;
          break;
        }
      }
      const latest = monitor.getLiveSession(sessionId);
      sendJson(res, 200, {
        ok: true,
        applied,
        dropped: parsed.dropped,
        truncated,
        session: latest,
      });
      return true;
    }
  } catch (err) {
    sendLiveError(sendJson, res, err);
    return true;
  }
  return false;
}
