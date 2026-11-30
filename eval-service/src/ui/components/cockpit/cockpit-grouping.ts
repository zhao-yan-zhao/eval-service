import type { StoredRunSummary } from '../../api.ts';

export type CockpitViewMode =
  | 'empty'
  | 'single_run'
  | 'single_case_mc'
  | 'multi_case_compare';

export interface CaseRunOption {
  runId: string;
  mcRun: number;
  timelineId?: string;
  label: string;
  scenarioName: string;
}

export interface CaseGroupItem {
  caseId: string;
  caseName: string;
  dirPath: string;
  csvDir: string;
  isMonteCarlo: boolean;
  monteCarloId?: string;
  hasRolloverFiles?: boolean;
  csvFileCount?: number;
  runs: CaseRunOption[];
}

export interface SelectedCaseGroup {
  caseId: string;
  caseName: string;
  factorTag: string;
  dirPath: string;
  csvDir: string;
  isMonteCarlo: boolean;
  monteCarloId?: string;
  isBaseline: boolean;
  selectedRuns: CaseRunOption[];
}

export interface DrillBreadcrumb {
  fromMode: 'single_case_mc' | 'multi_case_compare';
  studyId?: string;
  studyName?: string;
  caseName: string;
  mcRun: number;
  runId: string;
  evalId?: string;
}

function cleanScenarioGroupName(rawName: string, scenarioPath?: string): string {
  const stripped = rawName
    .replace(/\s*\[MC\s*#?\d+\]\s*$/i, '')
    .replace(/\s*第\s*\d+\s*局\s*$/i, '')
    .trim();
  if (stripped) return stripped;
  if (scenarioPath) {
    const parts = scenarioPath.replace(/\\/g, '/').split('/').filter(Boolean);
    const last = parts[parts.length - 1];
    if (last && last.toLowerCase() === 'eventexport_csv' && parts.length >= 2) {
      return parts[parts.length - 2]!;
    }
    if (last) return last;
  }
  return '未命名方案';
}

export function normalizePathKey(p?: string): string {
  if (!p) return '';
  return p
    .replace(/\\/g, '/')
    .replace(/\/EventExport_CSV\/?$/i, '')
    .replace(/\/+$/, '')
    .toLowerCase();
}

export interface CaseIdentityLike {
  caseId?: string;
  monteCarloId?: string;
  dirPath?: string;
  csvDir?: string;
}

/**
 * 统一判断两个方案是否为同一物理方案（兼容已入库 mc:/path: caseId 与扫描返回的 scan_caseId）。
 */
export function isSameCaseIdentity(a: CaseIdentityLike, b: CaseIdentityLike): boolean {
  if (a.caseId && b.caseId && a.caseId === b.caseId) return true;
  const mcA = a.monteCarloId?.trim();
  const mcB = b.monteCarloId?.trim();
  if (mcA && mcB && mcA === mcB) return true;
  const pathA = normalizePathKey(a.dirPath || a.csvDir);
  const pathB = normalizePathKey(b.dirPath || b.csvDir);
  if (pathA && pathB && pathA === pathB) return true;
  return false;
}

export function groupRunsIntoCases(runs: StoredRunSummary[]): CaseGroupItem[] {
  const groups = new Map<string, CaseGroupItem>();

  for (const r of runs) {
    const mcId = r.monteCarloId?.trim();
    const pathKey = normalizePathKey(r.scenarioPath);
    const groupKey = mcId
      ? `mc:${mcId}`
      : pathKey
        ? `path:${pathKey}`
        : `run:${r.runId}`;

    const existing = groups.get(groupKey);
    const mcNum =
      typeof r.mcRun === 'number' && Number.isFinite(r.mcRun) && r.mcRun > 0
        ? r.mcRun
        : (existing?.runs.length ?? 0) + 1;

    const runOpt: CaseRunOption = {
      runId: r.runId,
      mcRun: mcNum,
      timelineId: r.timelineId ?? undefined,
      label: r.mcRun ? `第 ${mcNum} 局` : cleanScenarioGroupName(r.scenarioName, r.scenarioPath),
      scenarioName: r.scenarioName,
    };

    if (existing) {
      const normTid = runOpt.timelineId?.trim().toLowerCase();
      const isDuplicate = existing.runs.some((x) => {
        if (x.runId === runOpt.runId) return true;
        if (normTid && x.timelineId) {
          return x.timelineId.trim().toLowerCase() === normTid;
        }
        if (existing.isMonteCarlo || typeof r.mcRun === 'number') {
          return x.mcRun === runOpt.mcRun;
        }
        return false;
      });
      if (!isDuplicate) {
        existing.runs.push(runOpt);
      }
      if (existing.runs.length > 1) {
        existing.isMonteCarlo = true;
      }
    } else {
      const dirPath = r.scenarioPath
        ? r.scenarioPath.replace(/[\\/]EventExport_CSV[\\/]?$/i, '')
        : '';
      groups.set(groupKey, {
        caseId: groupKey,
        caseName: cleanScenarioGroupName(r.scenarioName, r.scenarioPath),
        dirPath,
        csvDir: r.scenarioPath || '',
        isMonteCarlo: Boolean(mcId) || typeof r.mcRun === 'number',
        monteCarloId: mcId || undefined,
        runs: [runOpt],
      });
    }
  }

  for (const g of groups.values()) {
    g.runs.sort((a, b) => a.mcRun - b.mcRun);
    if (g.runs.length > 1 || g.isMonteCarlo) {
      g.runs = g.runs.map((it, idx) => ({
        ...it,
        label: `第 ${it.mcRun || idx + 1} 局`,
      }));
    }
  }

  const result = [...groups.values()];
  const nameCounts = new Map<string, number>();
  for (const g of result) {
    nameCounts.set(g.caseName, (nameCounts.get(g.caseName) ?? 0) + 1);
  }
  for (const g of result) {
    if ((nameCounts.get(g.caseName) ?? 0) > 1) {
      const parentSeg = g.dirPath
        .replace(/\\/g, '/')
        .split('/')
        .filter(Boolean)
        .filter((seg) => seg !== g.caseName)
        .slice(-1)[0];
      const tag = parentSeg || g.monteCarloId?.slice(-8) || g.caseId.slice(-6);
      g.caseName = `${g.caseName} [${tag}]`;
    }
  }

  return result;
}

export function deriveCockpitMode(
  selectedGroups: SelectedCaseGroup[],
  drillTarget: DrillBreadcrumb | null,
): CockpitViewMode {
  if (drillTarget) {
    return 'single_run';
  }
  const active = selectedGroups.filter((g) => g.selectedRuns.length > 0);
  if (active.length === 0) return 'empty';
  if (active.length === 1) {
    return active[0]!.selectedRuns.length === 1 ? 'single_run' : 'single_case_mc';
  }
  return 'multi_case_compare';
}
