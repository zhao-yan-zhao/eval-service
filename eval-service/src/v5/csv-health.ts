/**
 * V5 CSV 体检：复用同一次 csv-adapter 解析结果（tableCounts / bomCount），
 * 不再二次扫描 44 张表；缺失表按 catalog 的 gating 映射到“可能未开启的导出开关”。
 */

import fs from 'node:fs';
import path from 'node:path';
import type { CsvHealthReport } from './f1-bridge-types.ts';

interface CatalogEvent {
  name?: string;
  status?: string;
  gating?: string;
  db_table?: boolean;
}

interface OutputCatalog {
  event_exporter?: {
    events?: CatalogEvent[];
  };
}

const CATALOG_PATH = path.resolve(
  import.meta.dirname,
  '..',
  '..',
  '..',
  'sim-output-fields',
  'schemas',
  'f1-output-catalog.json',
);

let cachedCatalog: CatalogEvent[] | null = null;

function loadCatalogEvents(): CatalogEvent[] {
  if (cachedCatalog) return cachedCatalog;
  try {
    const parsed = JSON.parse(fs.readFileSync(CATALOG_PATH, 'utf8')) as OutputCatalog;
    cachedCatalog = (parsed.event_exporter?.events ?? []).filter(
      (e): e is CatalogEvent => typeof e?.name === 'string' && e.name.length > 0,
    );
  } catch {
    cachedCatalog = [];
  }
  return cachedCatalog;
}

const RECOMMENDED_CORE_TABLES = [
  'SimInfo',
  'UnitCreated',
  'UnitPositions',
  'WeaponFired',
  'WeaponEndgame',
  'UnitDamaged',
  'UnitDestroyed',
  'Expenditures',
  'Losses',
];

const D6_CORE_TABLES = ['Tick', 'Factors'];

function countCsvFiles(csvDir: string): { totalFiles: number; totalBytes: number } {
  let totalFiles = 0;
  let totalBytes = 0;
  try {
    for (const name of fs.readdirSync(csvDir)) {
      if (!name.toLowerCase().endsWith('.csv')) continue;
      totalFiles += 1;
      try {
        totalBytes += fs.statSync(path.join(csvDir, name)).size;
      } catch {
        // 单个文件不可读时不计入字节；缺失会在解析阶段体现
      }
    }
  } catch {
    // 目录不可读则由上层返回 f1_csv_not_found
  }
  return { totalFiles, totalBytes };
}

export interface BuildCsvHealthInput {
  csvDir: string;
  tableCounts: Record<string, number>;
  bomCount?: number;
  warnings?: string[];
}

export function buildCsvHealthReport(input: BuildCsvHealthInput): CsvHealthReport {
  const events = loadCatalogEvents();
  const counts = input.tableCounts ?? {};
  const nonEmptyTables = Object.entries(counts)
    .filter(([, n]) => Number(n) > 0)
    .map(([name]) => name)
    .sort();

  const missingRecommendedTables = RECOMMENDED_CORE_TABLES.filter(
    (name) => !Number(counts[name] ?? 0),
  );

  const gatedEvents = events.filter(
    (e) => typeof e.gating === 'string' && e.gating.includes('IsExportExperimentEvaluation'),
  );
  const missingGatedTables = gatedEvents
    .filter((e) => !Number(counts[e.name!] ?? 0))
    .map((e) => ({ table: e.name!, gating: e.gating! }));

  const hasTick = Number(counts.Tick ?? 0) > 0;
  const hasFactors = Number(counts.Factors ?? 0) > 0;
  const hasSensorOrComm = Object.keys(counts).some(
    (name) => /^Sensor/.test(name) || /^Comm/.test(name),
  );
  const d6SuspectedMissing =
    !hasTick && !hasFactors && !hasSensorOrComm && missingGatedTables.length > 0;

  const { totalFiles, totalBytes } = countCsvFiles(input.csvDir);
  const bomCount = Number(input.bomCount ?? 0);
  const warnings = [...(input.warnings ?? [])];
  if (bomCount > 1) {
    warnings.push(`检测到 ${bomCount} 个 UTF-8 BOM（引擎双 BOM 已知问题，解析器已剥离）`);
  }
  if (missingRecommendedTables.length) {
    warnings.push(`缺少推荐核心表：${missingRecommendedTables.join(', ')}`);
  }
  if (d6SuspectedMissing) {
    warnings.push(
      '疑似未开启 EventExportExtra.ini 的 IsExportExperimentEvaluation（Tick/Factors/Sensor*/Comm* 均缺失）',
    );
  } else if (missingGatedTables.length) {
    warnings.push(
      `部分实验评估表缺失（可能未开启对应导出开关）：${missingGatedTables
        .slice(0, 8)
        .map((x) => x.table)
        .join(', ')}${missingGatedTables.length > 8 ? ' …' : ''}`,
    );
  }

  return {
    csvDir: input.csvDir,
    totalFiles,
    totalBytes,
    tableCounts: counts,
    nonEmptyTables,
    missingRecommendedTables,
    missingGatedTables,
    bomCount,
    d6SuspectedMissing,
    warnings,
  };
}
