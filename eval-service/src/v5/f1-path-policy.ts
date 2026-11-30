/**
 * V5 F1 CSV 路径信任策略（eval-service 侧复验）
 *
 * 设计：
 * - proxy 负责把 `export_dir_ref` 解析为绝对 `csvDir`；eval-service 只接受绝对路径。
 * - 这里再次做 allowlist + realpath 复验，防止越权/符号链接逃逸。
 * - 允许 `<run>/<scenario>/EventExport_CSV` 这种真实机嵌套布局，但最多下探 3 层。
 */

import fs from 'node:fs';
import path from 'node:path';

export type F1PathErrorCode =
  | 'f1_export_root_unset'
  | 'f1_path_outside_allowlist'
  | 'f1_csv_not_found'
  | 'f1_ambiguous_export'
  | 'f1_export_too_large';

export interface F1PathError {
  ok: false;
  errorCode: F1PathErrorCode;
  errorMessage: string;
  candidates?: string[];
}

export interface F1PathOk {
  ok: true;
  csvDir: string;
  matchedRoot: string;
  totalFiles: number;
  totalBytes: number;
}

export type F1PathResult = F1PathOk | F1PathError;

const DEFAULT_MAX_FILES = 2000;
const DEFAULT_MAX_BYTES = 20 * 1024 * 1024 * 1024;
const MAX_PROBE_DEPTH = 3;

function splitRoots(raw: string | undefined): string[] {
  if (!raw) return [];
  return raw
    .split(/[;,]/)
    .map((s) => s.trim())
    .filter(Boolean);
}

export function getF1ExportRoots(env: NodeJS.ProcessEnv = process.env): string[] {
  const allowlist = splitRoots(env.F1_EVENT_EXPORT_ALLOWLIST);
  const root = (env.F1_EVENT_EXPORT_ROOT ?? '').trim();
  const roots = allowlist.length ? allowlist : root ? [root] : [];
  const out: string[] = [];
  for (const r of roots) {
    try {
      const real = fs.realpathSync(path.resolve(r));
      if (!out.includes(real)) out.push(real);
    } catch {
      // 不存在的根静默跳过；调用方最终会拿到 f1_export_root_unset
    }
  }
  return out;
}

function isInside(root: string, target: string): boolean {
  const normalizedRoot = root.toLowerCase().replace(/[\\/]+$/, '');
  const normalizedTarget = target.toLowerCase().replace(/[\\/]+$/, '');
  return (
    normalizedTarget === normalizedRoot ||
    normalizedTarget.startsWith(`${normalizedRoot}${path.sep}`)
  );
}

function listCsvFiles(dir: string): string[] {
  try {
    return fs
      .readdirSync(dir)
      .filter((name) => name.toLowerCase().endsWith('.csv'))
      .map((name) => path.join(dir, name));
  } catch {
    return [];
  }
}

function collectCandidateDirs(dir: string, depth: number): string[] {
  if (depth > MAX_PROBE_DEPTH) return [];
  const direct = path.join(dir, 'EventExport_CSV');
  if (fs.existsSync(direct) && fs.statSync(direct).isDirectory()) {
    return [fs.realpathSync(direct)];
  }
  if (listCsvFiles(dir).length > 0) {
    return [fs.realpathSync(dir)];
  }
  let entries: fs.Dirent[] = [];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  const found: string[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.isSymbolicLink()) continue;
    const child = path.join(dir, entry.name);
    found.push(...collectCandidateDirs(child, depth + 1));
    if (found.length > 1) break;
  }
  return found;
}

function measureCsvDir(dir: string): { totalFiles: number; totalBytes: number } {
  const files = listCsvFiles(dir);
  let totalBytes = 0;
  for (const file of files) {
    try {
      totalBytes += fs.statSync(file).size;
    } catch {
      // 读取失败的文件不计入；后续解析会给出缺数
    }
  }
  return { totalFiles: files.length, totalBytes };
}

/**
 * 复验并解析 csvDir。`opts.roots` 仅用于单测注入。
 */
export function resolveF1CsvDir(
  csvDirRaw: string | undefined,
  opts?: { roots?: string[]; maxFiles?: number; maxBytes?: number },
): F1PathResult {
  const roots = opts?.roots ?? getF1ExportRoots();
  if (!roots.length) {
    return {
      ok: false,
      errorCode: 'f1_export_root_unset',
      errorMessage:
        '未配置 F1_EVENT_EXPORT_ROOT / F1_EVENT_EXPORT_ALLOWLIST，无法校验 CSV 路径',
    };
  }
  if (!csvDirRaw || !path.isAbsolute(csvDirRaw)) {
    return {
      ok: false,
      errorCode: 'f1_path_outside_allowlist',
      errorMessage: `csvDir 必须是绝对路径：${csvDirRaw ?? '(missing)'}`,
    };
  }

  let realBase: string;
  try {
    realBase = fs.realpathSync(csvDirRaw);
  } catch {
    return {
      ok: false,
      errorCode: 'f1_csv_not_found',
      errorMessage: `CSV 路径不存在：${csvDirRaw}`,
    };
  }

  const matchedRoot = roots.find((root) => isInside(root, realBase));
  if (!matchedRoot) {
    return {
      ok: false,
      errorCode: 'f1_path_outside_allowlist',
      errorMessage: `CSV 路径不在 allowlist 根之下：${csvDirRaw}`,
    };
  }

  let candidates: string[] = [];
  if (fs.statSync(realBase).isDirectory()) {
    candidates = collectCandidateDirs(realBase, 0);
  }
  candidates = Array.from(new Set(candidates));
  if (candidates.length === 0) {
    return {
      ok: false,
      errorCode: 'f1_csv_not_found',
      errorMessage: `目录下未找到 CSV/EventExport_CSV：${realBase}`,
    };
  }
  if (candidates.length > 1) {
    return {
      ok: false,
      errorCode: 'f1_ambiguous_export',
      errorMessage: `发现多个候选 CSV 目录，请显式指定：${candidates.join(' | ')}`,
      candidates,
    };
  }

  const csvDir = candidates[0]!;
  const { totalFiles, totalBytes } = measureCsvDir(csvDir);
  if (totalFiles === 0) {
    return {
      ok: false,
      errorCode: 'f1_csv_not_found',
      errorMessage: `候选目录中没有 CSV 文件：${csvDir}`,
    };
  }
  const maxFiles = opts?.maxFiles ?? DEFAULT_MAX_FILES;
  const maxBytes = opts?.maxBytes ?? DEFAULT_MAX_BYTES;
  if (totalFiles > maxFiles || totalBytes > maxBytes) {
    return {
      ok: false,
      errorCode: 'f1_export_too_large',
      errorMessage: `CSV 目录超限（${totalFiles} 文件 / ${totalBytes} 字节），上限 ${maxFiles} / ${maxBytes}`,
    };
  }

  return {
    ok: true,
    csvDir,
    matchedRoot,
    totalFiles,
    totalBytes,
  };
}
