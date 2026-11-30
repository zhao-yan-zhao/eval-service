import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import {
  discoverCsvDirectoryRuns,
  locateCsvDirectory,
  readCsvTable,
  resolveCanonicalCsvEventName,
  type DiscoveredCsvRun,
} from './csv-adapter.ts';

export const EVAL_SERVICE_ROOT = path.resolve(import.meta.dirname, '..', '..');
export const REPO_ROOT = path.resolve(EVAL_SERVICE_ROOT, '..');
export const DEFAULT_SIMULATIONS_DIR = path.join(EVAL_SERVICE_ROOT, 'data', 'simulations');

export function ensureSimulationsDir(): string {
  fs.mkdirSync(DEFAULT_SIMULATIONS_DIR, { recursive: true });
  return DEFAULT_SIMULATIONS_DIR;
}

/**
 * 判断路径是否位于系统临时目录下（测试残留或临时仿真导出目录）
 */
export function isEphemeralTempPath(rawPath: string): boolean {
  const norm = rawPath.trim().replace(/\\/g, '/').toLowerCase();
  if (!norm) return false;
  const osTmp = os.tmpdir().replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
  if (osTmp && (norm === osTmp || norm.startsWith(`${osTmp}/`))) {
    return true;
  }
  return norm.includes('/appdata/local/temp/') || norm.includes('/temp/f1-mc-active-');
}

/**
 * 将磁盘物理路径转为可移植的相对路径（优先相对 eval-service，其次相对 repoRoot）
 */
export function toPortablePath(targetPath: string): string {
  const resolved = path.resolve(targetPath.trim());
  const relToService = path.relative(EVAL_SERVICE_ROOT, resolved);
  if (relToService && !relToService.startsWith('..') && !path.isAbsolute(relToService)) {
    return relToService.split(path.sep).join('/');
  }
  const relToRepo = path.relative(REPO_ROOT, resolved);
  if (relToRepo && !relToRepo.startsWith('..') && !path.isAbsolute(relToRepo)) {
    return relToRepo.split(path.sep).join('/');
  }
  return resolved;
}

/**
 * 智能路径解析：支持相对路径、跨机器工程自带目录自动映射，以及专用仓同名备份查找
 */
export function resolvePhysicalPath(storedPath: string, sourceId?: string): string {
  if (!storedPath || !storedPath.trim()) return storedPath;
  const clean = storedPath.trim();

  // 1. 如果是相对路径，先尝试相对于 eval-service，再尝试相对于 repoRoot
  if (!path.isAbsolute(clean)) {
    const inService = path.resolve(EVAL_SERVICE_ROOT, clean);
    if (fs.existsSync(inService)) return inService;
    const inRepo = path.resolve(REPO_ROOT, clean);
    if (fs.existsSync(inRepo)) return inRepo;
    return inService;
  }

  // 2. 如果是绝对路径且当前机器存在，直接返回
  if (fs.existsSync(clean)) {
    return clean;
  }

  // 3. 跨机器自愈：历史绝对路径包含 LabConsole/ 或 demo-ui/ 等工程内置子目录时，自动重映射到当前 repoRoot
  const normalizedSlash = clean.replace(/\\/g, '/');
  for (const anchor of ['/LabConsole/', '/demo-ui/', '/eval-service/data/simulations/']) {
    const idx = normalizedSlash.toLowerCase().indexOf(anchor.toLowerCase());
    if (idx !== -1) {
      const tail = normalizedSlash.slice(idx + 1);
      const remapped = path.resolve(REPO_ROOT, tail);
      if (fs.existsSync(remapped)) {
        return remapped;
      }
    }
  }

  // 4. 若提供了 sourceId，检查专用仿真数据仓中是否存在对应目录或文件
  if (sourceId) {
    const dedicatedDir = path.join(DEFAULT_SIMULATIONS_DIR, sourceId);
    if (fs.existsSync(dedicatedDir)) return dedicatedDir;
    const dedicatedJsonl = path.join(DEFAULT_SIMULATIONS_DIR, `${sourceId}.jsonl`);
    if (fs.existsSync(dedicatedJsonl)) return dedicatedJsonl;
  }

  return clean;
}

export function checkDedicatedBackup(sourceId: string, kind: 'csv_dir' | 'jsonl_file'): string | undefined {
  const dirPath = path.join(DEFAULT_SIMULATIONS_DIR, sourceId);
  if (kind === 'csv_dir' && fs.existsSync(dirPath) && fs.statSync(dirPath).isDirectory()) {
    return toPortablePath(dirPath);
  }
  const filePath = path.join(DEFAULT_SIMULATIONS_DIR, `${sourceId}.jsonl`);
  if (kind === 'jsonl_file' && fs.existsSync(filePath) && fs.statSync(filePath).isFile()) {
    return toPortablePath(filePath);
  }
  return undefined;
}

export interface SimulationDataSource {
  id: string;
  name: string;
  kind: 'csv_dir' | 'jsonl_file';
  path: string;
  description?: string;
  isBuiltin?: boolean;
  enabled?: boolean;
  scenarioName?: string;
  createdAt: string;
  updatedAt: string;
}

export interface DataSourceProbeResult {
  accessible: boolean;
  path: string;
  resolvedPath?: string;
  kind?: 'csv_dir' | 'jsonl_file';
  scenarioName?: string;
  timelineId?: string;
  isMonteCarlo?: boolean;
  monteCarloId?: string;
  detectedRunCount?: number;
  detectedRuns?: DiscoveredCsvRun[];
  fileCount?: number;
  totalSizeBytes?: number;
  tablesFound?: string[];
  error?: string;
}

export interface DataSourceStatus {
  source: SimulationDataSource;
  accessible: boolean;
  resolvedPath?: string;
  isArchived?: boolean;
  dedicatedBackupPath?: string;
  fileCount?: number;
  totalSizeBytes?: number;
  scenarioName?: string;
  timelineId?: string;
  tablesFound?: string[];
  importedRunId?: string;
  error?: string;
}

export function probeSimulationPath(inputPath: string, sourceId?: string): DataSourceProbeResult {
  if (!inputPath || !inputPath.trim()) {
    return { accessible: false, path: inputPath, error: '路径不能为空' };
  }
  const rawTrimmed = inputPath.trim();
  const cleanPath = resolvePhysicalPath(rawTrimmed, sourceId);
  if (!fs.existsSync(cleanPath)) {
    return {
      accessible: false,
      path: rawTrimmed,
      resolvedPath: cleanPath,
      error: `磁盘路径不存在或无法访问: ${cleanPath}`,
    };
  }

  const stat = fs.statSync(cleanPath);
  if (stat.isDirectory()) {
    const csvDir = locateCsvDirectory(cleanPath);
    let files: string[] = [];
    try {
      files = fs.readdirSync(csvDir).filter((f) => f.toLowerCase().endsWith('.csv'));
    } catch (err) {
      return {
        accessible: false,
        path: cleanPath,
        error: `读取目录失败: ${err instanceof Error ? err.message : String(err)}`,
      };
    }

    if (files.length === 0) {
      return {
        accessible: true,
        path: cleanPath,
        kind: 'csv_dir',
        fileCount: 0,
        totalSizeBytes: 0,
        tablesFound: [],
        error: '目录内未找到任何 .csv 文件',
      };
    }

    let totalSizeBytes = 0;
    const tables: string[] = [];
    let scenarioName: string | undefined;
    let timelineId: string | undefined;

    for (const f of files) {
      const full = path.join(csvDir, f);
      try {
        const s = fs.statSync(full);
        totalSizeBytes += s.size;
        const canon = resolveCanonicalCsvEventName(f);
        if (!tables.includes(canon)) tables.push(canon);

        if (canon === 'SimInfo') {
          const simInfo = readCsvTable(full, { maxRows: 1 });
          const row = simInfo.rows[0]?.data;
          if (row) {
            scenarioName = row.ScnName || scenarioName;
            timelineId = row.TimelineID || timelineId;
          }
        }
      } catch {
        // 忽略单文件探针异常
      }
    }

    let discoveredRuns: DiscoveredCsvRun[] = [];
    let isMonteCarlo = false;
    let monteCarloId: string | undefined;
    try {
      const disc = discoverCsvDirectoryRuns(csvDir);
      discoveredRuns = disc.runs;
      isMonteCarlo = disc.isMonteCarlo;
      monteCarloId = disc.monteCarloId;
      if (!scenarioName) {
        scenarioName = discoveredRuns.find((r) => r.scenarioName)?.scenarioName;
      }
      if (!timelineId && discoveredRuns.length > 0) {
        timelineId = discoveredRuns[0].timelineId;
      }
    } catch {
      // 忽略探针异常
    }

    return {
      accessible: true,
      path: rawTrimmed,
      resolvedPath: cleanPath,
      kind: 'csv_dir',
      fileCount: files.length,
      totalSizeBytes,
      scenarioName,
      timelineId,
      isMonteCarlo,
      ...(monteCarloId ? { monteCarloId } : {}),
      detectedRunCount: discoveredRuns.length > 0 ? discoveredRuns.length : 1,
      ...(discoveredRuns.length > 0 ? { detectedRuns: discoveredRuns } : {}),
      tablesFound: tables.sort(),
    };
  }

  if (stat.isFile()) {
    const isJsonl = cleanPath.toLowerCase().endsWith('.jsonl');
    let scenarioName: string | undefined;
    if (isJsonl) {
      try {
        const fd = fs.openSync(cleanPath, 'r');
        const buf = Buffer.alloc(4096);
        const bytesRead = fs.readSync(fd, buf, 0, buf.length, null);
        fs.closeSync(fd);
        const head = buf.toString('utf8', 0, bytesRead);
        const firstLine = head.split(/\r?\n/)[0];
        if (firstLine?.trim()) {
          const parsed = JSON.parse(firstLine);
          scenarioName = parsed.scenarioName || parsed.scnName || path.basename(cleanPath);
        }
      } catch {
        // 忽略探针解析错误
      }
    }

    return {
      accessible: true,
      path: rawTrimmed,
      resolvedPath: cleanPath,
      kind: 'jsonl_file',
      fileCount: 1,
      totalSizeBytes: stat.size,
      scenarioName: scenarioName ?? path.basename(cleanPath),
    };
  }

  return { accessible: false, path: rawTrimmed, resolvedPath: cleanPath, error: '不支持的文件类型（仅支持目录或 .jsonl 文件）' };
}

const execFileAsync = promisify(execFile);

export interface PickPathResult {
  cancelled: boolean;
  path?: string;
  probe?: DataSourceProbeResult;
}

export interface DiscoveredDataSourceCandidate {
  path: string;
  portablePath: string;
  kind: 'csv_dir' | 'jsonl_file';
  scenarioName?: string;
  fileCount?: number;
  totalSizeBytes?: number;
  isMonteCarlo?: boolean;
  detectedRunCount?: number;
  alreadyRegistered: boolean;
}

/**
 * 弹出系统原生文件夹/文件选择框，选中后自动执行路径探测
 */
export async function pickLocalSimulationPath(options?: {
  mode?: 'directory' | 'file';
  initialDir?: string;
}): Promise<PickPathResult> {
  const mode = options?.mode === 'file' ? 'file' : 'directory';
  const rawInitial = options?.initialDir?.trim();
  const resolvedInitial = rawInitial ? resolvePhysicalPath(rawInitial) : '';
  const safeInitialDir =
    resolvedInitial && fs.existsSync(resolvedInitial)
      ? fs.statSync(resolvedInitial).isDirectory()
        ? resolvedInitial
        : path.dirname(resolvedInitial)
      : '';

  let selectedPath = '';

  if (process.platform === 'win32') {
    const escapedInitial = safeInitialDir.replace(/'/g, "''");
    const psLines = [
      '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8',
      'Add-Type -AssemblyName System.Windows.Forms',
      '$owner = New-Object System.Windows.Forms.Form',
      '$owner.TopMost = $true',
    ];
    if (mode === 'file') {
      psLines.push(
        '$dlg = New-Object System.Windows.Forms.OpenFileDialog',
        "$dlg.Title = '选择仿真状态帧文件 (.jsonl)'",
        "$dlg.Filter = 'JSONL 状态帧 (*.jsonl)|*.jsonl|所有文件 (*.*)|*.*'",
        ...(escapedInitial ? [`$dlg.InitialDirectory = '${escapedInitial}'`] : []),
        '$res = $dlg.ShowDialog($owner)',
        'if ($res -eq [System.Windows.Forms.DialogResult]::OK) { [Console]::WriteLine($dlg.FileName) }',
      );
    } else {
      psLines.push(
        '$dlg = New-Object System.Windows.Forms.FolderBrowserDialog',
        "$dlg.Description = '选择仿真输出目录 (EventExport_CSV 或含 .csv 的场景目录)'",
        '$dlg.ShowNewFolderButton = $false',
        ...(escapedInitial ? [`$dlg.SelectedPath = '${escapedInitial}'`] : []),
        '$res = $dlg.ShowDialog($owner)',
        'if ($res -eq [System.Windows.Forms.DialogResult]::OK) { [Console]::WriteLine($dlg.SelectedPath) }',
      );
    }
    psLines.push('$owner.Dispose()');
    const encoded = Buffer.from(psLines.join('\n'), 'utf16le').toString('base64');
    const { stdout } = await execFileAsync(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-STA', '-EncodedCommand', encoded],
      { timeout: 120000, windowsHide: true },
    );
    selectedPath = stdout.trim();
  } else if (process.platform === 'darwin') {
    const script =
      mode === 'file'
        ? 'POSIX path of (choose file of type {"jsonl"} with prompt "选择仿真状态帧文件 (.jsonl)")'
        : 'POSIX path of (choose folder with prompt "选择仿真输出目录")';
    try {
      const { stdout } = await execFileAsync('osascript', ['-e', script], { timeout: 120000 });
      selectedPath = stdout.trim();
    } catch {
      return { cancelled: true };
    }
  } else {
    const args =
      mode === 'file'
        ? ['--file-selection', '--title=选择仿真状态帧文件 (.jsonl)', '--file-filter=*.jsonl']
        : ['--file-selection', '--directory', '--title=选择仿真输出目录'];
    try {
      const { stdout } = await execFileAsync('zenity', args, { timeout: 120000 });
      selectedPath = stdout.trim();
    } catch {
      return { cancelled: true };
    }
  }

  if (!selectedPath) {
    return { cancelled: true };
  }

  const probe = probeSimulationPath(selectedPath);
  return {
    cancelled: false,
    path: selectedPath,
    probe,
  };
}

const SKIP_DISCOVERY_DIRS = new Set([
  'node_modules',
  '.git',
  '.hg',
  '.svn',
  'dist',
  'dist-ui',
  'build',
  'windows',
  'program files',
  'program files (x86)',
  '$recycle.bin',
  'system volume information',
  'appdata',
  'programdata',
  'recovery',
  'msocache',
]);

const SIM_TABLE_MARKERS = new Set([
  'SimInfo',
  'SideCreated',
  'UnitCreated',
  'WeaponFired',
  'FuelConsumed',
  'Engagement',
  'Detected',
  'SensorDetection',
  'UnitPositions',
]);

const DRIVE_SIM_DIR_PATTERN = /eventexport|想定|simulation|simdata|f1|cmo/i;

/**
 * 懒人一键发现：扫描常见本地目录与工程仿真目录，自动识别可挂载的 EventExport_CSV 与 .jsonl 数据源
 */
export function discoverLocalSimulationSources(options?: {
  extraRoots?: string[];
  existingPaths?: string[];
  maxDepth?: number;
  maxResults?: number;
  scanSystemRoots?: boolean;
}): DiscoveredDataSourceCandidate[] {
  const maxResults = Math.max(1, options?.maxResults ?? 24);
  const maxDepthDefault = Math.max(1, options?.maxDepth ?? 3);
  const scanSystemRoots = options?.scanSystemRoots !== false;

  const existingKeys = new Set<string>();
  for (const p of options?.existingPaths ?? []) {
    if (!p?.trim()) continue;
    existingKeys.add(path.resolve(resolvePhysicalPath(p)).toLowerCase());
  }

  const roots: Array<{ dir: string; depth: number }> = [];
  const rootSeen = new Set<string>();
  const addRoot = (dirPath: string | undefined, depth: number) => {
    if (!dirPath?.trim()) return;
    const resolved = path.resolve(dirPath.trim());
    const key = resolved.toLowerCase();
    if (rootSeen.has(key)) return;
    try {
      if (!fs.existsSync(resolved) || !fs.statSync(resolved).isDirectory()) return;
    } catch {
      return;
    }
    rootSeen.add(key);
    roots.push({ dir: resolved, depth });
  };

  for (const r of options?.extraRoots ?? []) {
    addRoot(r, maxDepthDefault);
  }

  if (scanSystemRoots) {
    addRoot(DEFAULT_SIMULATIONS_DIR, 2);
    addRoot(path.join(REPO_ROOT, 'LabConsole', 'outputs'), 4);
    addRoot(path.join(REPO_ROOT, 'demo-ui', 'proxy', 'testdata'), 2);
    addRoot(path.join(REPO_ROOT, 'data'), 3);

    const envDirs = process.env.EVAL_SIM_DATA_DIRS;
    if (envDirs) {
      for (const p of envDirs.split(/[;,]/)) {
        addRoot(p, 2);
      }
    }

    const tmpNorm = os.tmpdir().replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
    for (const p of options?.existingPaths ?? []) {
      if (!p?.trim()) continue;
      const resolved = path.resolve(resolvePhysicalPath(p));
      const parent = path.dirname(resolved);
      const parentNorm = parent.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
      if (parent && parent !== path.parse(parent).root && (!tmpNorm || !parentNorm.startsWith(tmpNorm))) {
        addRoot(parent, 2);
      }
    }

    const home = os.homedir();
    for (const sub of ['Desktop', 'Downloads', 'Documents']) {
      addRoot(path.join(home, sub), 2);
    }

    if (process.platform === 'win32') {
      for (let code = 67; code <= 90; code += 1) {
        const driveRoot = `${String.fromCharCode(code)}:\\`;
        try {
          if (!fs.existsSync(driveRoot)) continue;
          const entries = fs.readdirSync(driveRoot, { withFileTypes: true });
          for (const ent of entries) {
            if (!ent.isDirectory()) continue;
            const lower = ent.name.toLowerCase();
            if (SKIP_DISCOVERY_DIRS.has(lower) || lower.startsWith('.')) continue;
            if (DRIVE_SIM_DIR_PATTERN.test(ent.name)) {
              addRoot(path.join(driveRoot, ent.name), 2);
            }
          }
        } catch {
          // 忽略无权限或未就绪盘符
        }
      }
    }
  }

  const results: DiscoveredDataSourceCandidate[] = [];
  const hitKeys = new Set<string>();
  let visitedDirs = 0;
  const maxVisitedDirs = 600;

  const recordCandidate = (candidatePath: string) => {
    if (results.length >= maxResults) return;
    const probe = probeSimulationPath(candidatePath);
    if (!probe.accessible || !probe.kind) return;
    if (probe.kind === 'csv_dir' && (probe.fileCount ?? 0) === 0) return;
    if (probe.kind === 'jsonl_file' && (probe.totalSizeBytes ?? 0) === 0) return;

    const resolved = path.resolve(probe.resolvedPath ?? candidatePath);
    const key = resolved.toLowerCase();
    if (hitKeys.has(key)) return;
    hitKeys.add(key);

    results.push({
      path: resolved,
      portablePath: toPortablePath(resolved),
      kind: probe.kind,
      scenarioName: probe.scenarioName,
      fileCount: probe.fileCount,
      totalSizeBytes: probe.totalSizeBytes,
      isMonteCarlo: probe.isMonteCarlo,
      detectedRunCount: probe.detectedRunCount,
      alreadyRegistered: existingKeys.has(key),
    });
  };

  const scanDir = (dir: string, remainingDepth: number) => {
    if (results.length >= maxResults || visitedDirs >= maxVisitedDirs) return;
    visitedDirs += 1;

    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }

    const csvFiles: string[] = [];
    const subDirs: string[] = [];

    for (const ent of entries) {
      if (ent.isFile()) {
        const lower = ent.name.toLowerCase();
        if (lower.endsWith('.csv')) {
          csvFiles.push(ent.name);
        } else if (lower.endsWith('.jsonl')) {
          recordCandidate(path.join(dir, ent.name));
        }
      } else if (ent.isDirectory()) {
        const lower = ent.name.toLowerCase();
        if (!SKIP_DISCOVERY_DIRS.has(lower) && !lower.startsWith('.')) {
          subDirs.push(path.join(dir, ent.name));
        }
      }
    }

    if (csvFiles.length > 0) {
      const hasSimMarker =
        /eventexport/i.test(path.basename(dir)) ||
        csvFiles.some((f) => SIM_TABLE_MARKERS.has(resolveCanonicalCsvEventName(f)));
      if (hasSimMarker) {
        recordCandidate(dir);
        return;
      }
    }

    if (remainingDepth <= 0) return;
    for (const sub of subDirs) {
      if (results.length >= maxResults || visitedDirs >= maxVisitedDirs) break;
      scanDir(sub, remainingDepth - 1);
    }
  };

  for (const root of roots) {
    if (results.length >= maxResults || visitedDirs >= maxVisitedDirs) break;
    scanDir(root.dir, root.depth);
  }

  return results.sort((a, b) => {
    if (a.alreadyRegistered !== b.alreadyRegistered) {
      return a.alreadyRegistered ? 1 : -1;
    }
    if ((b.fileCount ?? 0) !== (a.fileCount ?? 0)) {
      return (b.fileCount ?? 0) - (a.fileCount ?? 0);
    }
    return a.portablePath.localeCompare(b.portablePath);
  });
}

export class DataSourceStore {
  private filePath: string;
  private sources = new Map<string, SimulationDataSource>();
  private activeSourceId: string | null = null;
  private dismissedBuiltinIds = new Set<string>();

  constructor(filePath?: string, builtinSamples?: { gj11CsvDir?: string; bsSampleJsonl?: string }) {
    ensureSimulationsDir();
    this.filePath =
      filePath ?? path.resolve(import.meta.dirname, '..', '..', 'data', 'simulation-data-sources.json');
    this.initDefaults(builtinSamples);
    this.load();
    this.loadEnvDirs();
  }

  private initDefaults(builtin?: { gj11CsvDir?: string; bsSampleJsonl?: string }): void {
    const now = new Date().toISOString();

    const gj11Path = builtin?.gj11CsvDir
      ? toPortablePath(builtin.gj11CsvDir)
      : 'LabConsole/outputs/m6-verify-runs/39c47807bece4e0690feb0598f7a92d1/GJ11-PL15试射-90nm正对-80nm-1/EventExport_CSV';

    const bsPath = builtin?.bsSampleJsonl
      ? toPortablePath(builtin.bsSampleJsonl)
      : 'demo-ui/proxy/testdata/bs-frames-sample.jsonl';

    const presets: SimulationDataSource[] = [
      {
        id: 'gj11_bvr_real',
        name: 'GJ-11 vs HaveRaider BVR 实测 (LabConsole 双BOM全表)',
        kind: 'csv_dir',
        path: gj11Path,
        description: '既有 LabConsole 验证运行基准输出，包含武器交战与命中实证',
        isBuiltin: true,
        enabled: true,
        scenarioName: 'GJ-11 vs HaveRaider BVR实测CSV (双BOM全表)',
        createdAt: now,
        updatedAt: now,
      },
      {
        id: 'bs_frames_sample',
        name: 'BS 状态帧基准集群样例 (bs-frames-sample.jsonl)',
        kind: 'jsonl_file',
        path: bsPath,
        description: 'demo-ui 既有态势状态帧样本，包含 7 族状态与近岸集群轨迹',
        isBuiltin: true,
        enabled: true,
        scenarioName: 'BS 状态帧基准集群样例 (bs-frames-sample.jsonl)',
        createdAt: now,
        updatedAt: now,
      },
    ];

    for (const p of presets) {
      this.sources.set(p.id, p);
    }
  }

  private normalizePathKey(p: string, id?: string): string {
    return path.resolve(resolvePhysicalPath(p, id)).toLowerCase();
  }

  private normalizeCaseDirKey(p: string, id?: string): string {
    return path
      .resolve(resolvePhysicalPath(p, id))
      .replace(/[\\/]EventExport_CSV[\\/]?$/i, '')
      .replace(/[\\/]+$/, '')
      .toLowerCase();
  }

  findByPath(targetPath: string): SimulationDataSource | undefined {
    const exactKey = this.normalizePathKey(targetPath);
    const dirKey = this.normalizeCaseDirKey(targetPath);
    for (const s of this.sources.values()) {
      if (
        this.normalizePathKey(s.path, s.id) === exactKey ||
        this.normalizeCaseDirKey(s.path, s.id) === dirKey
      ) {
        return s;
      }
    }
    return undefined;
  }

  private load(): void {
    if (!fs.existsSync(this.filePath)) return;
    try {
      const raw = fs.readFileSync(this.filePath, 'utf-8');
      const parsed = JSON.parse(raw) as
        | SimulationDataSource[]
        | { activeSourceId?: string; dismissedBuiltinIds?: string[]; sources?: SimulationDataSource[] };
      const list = Array.isArray(parsed) ? parsed : (parsed.sources ?? []);
      if (!Array.isArray(parsed)) {
        if (parsed.activeSourceId) {
          this.activeSourceId = parsed.activeSourceId;
        }
        if (Array.isArray(parsed.dismissedBuiltinIds)) {
          for (const id of parsed.dismissedBuiltinIds) {
            if (typeof id === 'string' && id.trim()) {
              this.dismissedBuiltinIds.add(id.trim());
              this.sources.delete(id.trim());
            }
          }
        }
      }
      const seenPaths = new Map<string, string>();
      for (const existing of this.sources.values()) {
        seenPaths.set(this.normalizePathKey(existing.path, existing.id), existing.id);
      }
      let pruned = false;
      if (Array.isArray(list)) {
        for (const item of list) {
          if (!item?.id || !item?.path) continue;
          if (this.dismissedBuiltinIds.has(item.id)) {
            if (this.activeSourceId === item.id) {
              this.activeSourceId = null;
            }
            pruned = true;
            continue;
          }
          // 55th_taihai_csv 不再作为内置数据源：若历史配置中仍带 isBuiltin 标记则降级为普通自定义数据源
          if (item.id === '55th_taihai_csv' && item.isBuiltin) {
            item.isBuiltin = false;
            pruned = true;
          }
          // 自动清理已失效的系统临时目录非内置数据源（避免测试或临时目录污染列表）
          const resolved = resolvePhysicalPath(item.path, item.id);
          const existsOnDisk = fs.existsSync(resolved);
          if (!item.isBuiltin && isEphemeralTempPath(item.path) && !existsOnDisk) {
            if (this.activeSourceId === item.id) {
              this.activeSourceId = null;
            }
            pruned = true;
            continue;
          }
          // 跨机器自愈：如果历史绝对路径可映射到当前工程相对路径，自动修正存储形式
          if (existsOnDisk) {
            const portable = toPortablePath(resolved);
            if (portable !== item.path && !path.isAbsolute(portable)) {
              item.path = portable;
            }
          }
          const pKey = this.normalizePathKey(item.path, item.id);
          const dupId = seenPaths.get(pKey);
          if (dupId && dupId !== item.id) {
            if (this.activeSourceId === item.id) {
              this.activeSourceId = dupId;
            }
            continue;
          }
          seenPaths.set(pKey, item.id);
          this.sources.set(item.id, item);
        }
      }
      if (pruned) {
        this.save();
      }
    } catch {
      // 容错读取
    }
  }

  private loadEnvDirs(): void {
    const envDirs = process.env.EVAL_SIM_DATA_DIRS;
    if (!envDirs) return;
    const paths = envDirs
      .split(/[;,]/)
      .map((p) => p.trim())
      .filter(Boolean);
    const now = new Date().toISOString();
    for (let i = 0; i < paths.length; i += 1) {
      const p = paths[i];
      const id = `env_dir_${i + 1}`;
      if (!this.sources.has(id)) {
        this.sources.set(id, {
          id,
          name: `环境变量数据源 ${i + 1}: ${path.basename(p)}`,
          kind: 'csv_dir',
          path: p,
          description: '通过 EVAL_SIM_DATA_DIRS 环境变量配置的数据源目录',
          isBuiltin: false,
          enabled: true,
          createdAt: now,
          updatedAt: now,
        });
      }
    }
  }

  private save(): void {
    try {
      fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
      const payload = {
        activeSourceId: this.getActiveSourceId(),
        ...(this.dismissedBuiltinIds.size > 0
          ? { dismissedBuiltinIds: Array.from(this.dismissedBuiltinIds) }
          : {}),
        sources: Array.from(this.sources.values()),
      };
      fs.writeFileSync(this.filePath, JSON.stringify(payload, null, 2), 'utf-8');
    } catch {
      // 容错写入
    }
  }

  resolveRunIdForSource(sourceId: string, mcRun?: number): string {
    let baseRunId = sourceId;
    if (sourceId === 'gj11_bvr_real') baseRunId = 'gj11_pl15_bvr_real';
    else if (sourceId === 'bs_frames_sample') baseRunId = 'bs_sample_swarm_demo';
    if (mcRun !== undefined && Number.isFinite(mcRun)) {
      return `${baseRunId}__mc_${Math.trunc(mcRun)}`;
    }
    return baseRunId;
  }

  getActiveSourceId(): string {
    if (this.activeSourceId && this.sources.has(this.activeSourceId)) {
      const activeSrc = this.sources.get(this.activeSourceId)!;
      if (fs.existsSync(resolvePhysicalPath(activeSrc.path, activeSrc.id))) {
        return this.activeSourceId;
      }
    }
    if (this.sources.has('gj11_bvr_real')) return 'gj11_bvr_real';
    return this.activeSourceId ?? Array.from(this.sources.keys())[0] ?? '';
  }

  getResolvedPath(id: string): string | undefined {
    const src = this.sources.get(id);
    if (!src) return undefined;
    return resolvePhysicalPath(src.path, src.id);
  }

  setActiveSourceId(id: string): SimulationDataSource {
    const existing = this.sources.get(id);
    if (!existing) {
      throw new Error(`未找到数据源: ${id}`);
    }
    this.activeSourceId = id;
    this.save();
    return existing;
  }

  listAll(knownRunIds?: Set<string>, knownRunPaths?: Map<string, string>): DataSourceStatus[] {
    const result: DataSourceStatus[] = [];
    for (const src of this.sources.values()) {
      const probe = probeSimulationPath(src.path, src.id);
      const canonicalRunId = this.resolveRunIdForSource(src.id);
      const mcPrefix = `${canonicalRunId}__mc_`;
      const mcRunId = knownRunIds
        ? Array.from(knownRunIds)
            .filter((id) => id.startsWith(mcPrefix))
            .sort((a, b) => {
              const na = Number.parseInt(a.slice(mcPrefix.length), 10);
              const nb = Number.parseInt(b.slice(mcPrefix.length), 10);
              return (Number.isFinite(na) ? na : Number.MAX_SAFE_INTEGER) - (Number.isFinite(nb) ? nb : Number.MAX_SAFE_INTEGER);
            })[0]
        : undefined;
      const pathMatchedRunId =
        knownRunPaths?.get(this.normalizePathKey(src.path, src.id)) ??
        knownRunPaths?.get(this.normalizeCaseDirKey(src.path, src.id));
      const isImported =
        Boolean(pathMatchedRunId) ||
        (knownRunIds &&
          (knownRunIds.has(canonicalRunId) ||
            knownRunIds.has(src.id) ||
            Boolean(mcRunId) ||
            (probe.timelineId && knownRunIds.has(`csv-${probe.timelineId}`)) ||
            (probe.timelineId && knownRunIds.has(probe.timelineId))));
      const resolvedImportedRunId = isImported
        ? (knownRunIds?.has(canonicalRunId)
            ? canonicalRunId
            : mcRunId ?? pathMatchedRunId ?? canonicalRunId)
        : undefined;

      const resolved = probe.resolvedPath ?? resolvePhysicalPath(src.path, src.id);
      const isArchived = resolved
        ? path.resolve(resolved).toLowerCase().startsWith(DEFAULT_SIMULATIONS_DIR.toLowerCase())
        : false;
      const dedicatedBackupPath = !probe.accessible
        ? checkDedicatedBackup(src.id, src.kind)
        : undefined;

      result.push({
        source: src,
        accessible: probe.accessible,
        resolvedPath: resolved,
        isArchived,
        dedicatedBackupPath,
        fileCount: probe.fileCount,
        totalSizeBytes: probe.totalSizeBytes,
        scenarioName: probe.scenarioName ?? src.scenarioName,
        timelineId: probe.timelineId,
        tablesFound: probe.tablesFound,
        importedRunId: resolvedImportedRunId,
        error: probe.error,
      });
    }
    return result;
  }

  get(id: string): SimulationDataSource | undefined {
    return this.sources.get(id);
  }

  upsert(source: Omit<SimulationDataSource, 'createdAt' | 'updatedAt'>): SimulationDataSource {
    const now = new Date().toISOString();
    const portable = toPortablePath(resolvePhysicalPath(source.path, source.id));
    const samePathExisting = this.findByPath(portable);
    const existing = this.sources.get(source.id) ?? samePathExisting;
    const item: SimulationDataSource = {
      ...existing,
      ...source,
      path: portable,
      id: existing?.id ?? source.id,
      isBuiltin: existing?.isBuiltin ?? source.isBuiltin,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };
    this.dismissedBuiltinIds.delete(item.id);
    this.sources.set(item.id, item);
    this.save();
    return item;
  }

  relocateSourcePath(id: string, newPath: string): SimulationDataSource {
    const existing = this.sources.get(id);
    if (!existing) {
      throw new Error(`未找到数据源: ${id}`);
    }
    const cleanNewPath = newPath.trim();
    if (!cleanNewPath) {
      throw new Error('新路径不能为空');
    }
    const resolved = resolvePhysicalPath(cleanNewPath, id);
    if (!fs.existsSync(resolved)) {
      throw new Error(`目标路径不存在或不可访问: ${resolved}`);
    }
    const probe = probeSimulationPath(resolved, id);
    if (!probe.accessible) {
      throw new Error(probe.error || `目标路径探测失败: ${resolved}`);
    }
    const updated: SimulationDataSource = {
      ...existing,
      kind: probe.kind ?? existing.kind,
      path: toPortablePath(resolved),
      scenarioName: probe.scenarioName ?? existing.scenarioName,
      updatedAt: new Date().toISOString(),
    };
    this.sources.set(id, updated);
    this.save();
    return updated;
  }

  delete(id: string): boolean {
    const existing = this.sources.get(id);
    if (!existing) return false;
    if (existing.isBuiltin) {
      const isOnline = fs.existsSync(resolvePhysicalPath(existing.path, existing.id));
      if (isOnline) {
        throw new Error(`内置测试数据源 [${id}] 当前在线且受系统保护，禁止直接删除`);
      }
      this.dismissedBuiltinIds.add(id);
    }
    const res = this.sources.delete(id);
    if (res) {
      if (this.activeSourceId === id) {
        this.activeSourceId = null;
      }
      this.save();
    }
    return res;
  }
}
