import {
  ArrowLeft,
  ChevronDown,
  ChevronRight,
  FolderSearch,
  Layers,
  Play,
  RefreshCw,
  Star,
} from 'lucide-react';
import { useState } from 'react';
import type { EvaluationSystemDag } from '../../../core/types.ts';
import { evalApi } from '../../api.ts';
import type {
  CaseGroupItem,
  CockpitViewMode,
  DrillBreadcrumb,
  SelectedCaseGroup,
} from './cockpit-grouping.ts';

interface CockpitControlBarProps {
  caseGroups: CaseGroupItem[];
  selectedGroups: SelectedCaseGroup[];
  onChangeSelectedGroups: (next: SelectedCaseGroup[]) => void;
  onAddScannedCases: (scannedCases: CaseGroupItem[]) => void;
  savedStudies: Array<{ studyId: string; name: string; caseCount: number; status: string }>;
  activeStudyId: string;
  onSelectSavedStudy: (studyId: string) => void;
  systems: EvaluationSystemDag[];
  selectedSystemId: string;
  onSelectSystemId: (id: string) => void;
  targetSide: string;
  onChangeTargetSide: (side: string) => void;
  mode: CockpitViewMode;
  drillTarget: DrillBreadcrumb | null;
  onExitDrill: () => void;
  evaluating: boolean;
  onRunEvaluation: () => void;
}

export function CockpitControlBar({
  caseGroups,
  selectedGroups,
  onChangeSelectedGroups,
  onAddScannedCases,
  savedStudies,
  activeStudyId,
  onSelectSavedStudy,
  systems,
  selectedSystemId,
  onSelectSystemId,
  targetSide,
  onChangeTargetSide,
  mode,
  drillTarget,
  onExitDrill,
  evaluating,
  onRunEvaluation,
}: CockpitControlBarProps) {
  const [popoverOpen, setPopoverOpen] = useState(false);
  const [expandedCases, setExpandedCases] = useState<Set<string>>(() => new Set());
  const [scanDirInput, setScanDirInput] = useState('G:\\Eventexport');
  const [scanning, setScanning] = useState(false);
  const [scanError, setScanError] = useState<string | null>(null);

  const totalSelectedRuns = selectedGroups.reduce((s, g) => s + g.selectedRuns.length, 0);

  const selectionSummary = (() => {
    if (selectedGroups.length === 0 || totalSelectedRuns === 0) {
      return '请选择评估方案或推演局';
    }
    if (selectedGroups.length === 1) {
      const g = selectedGroups[0]!;
      if (g.selectedRuns.length === 1) {
        return `${g.caseName} · ${g.selectedRuns[0]!.label}`;
      }
      return `${g.caseName} (${g.selectedRuns.length} 局)`;
    }
    return `${selectedGroups.length} 个方案 · 共 ${totalSelectedRuns} 局`;
  })();

  const modeBadgeLabel = (() => {
    if (mode === 'single_run') return '单局对抗复盘';
    if (mode === 'single_case_mc') return '单方案稳定性分析';
    if (mode === 'multi_case_compare') return '多变量案对照实验';
    return '待选对象';
  })();

  const toggleWholeCase = (group: CaseGroupItem) => {
    const existingIdx = selectedGroups.findIndex((g) => g.caseId === group.caseId);
    if (existingIdx >= 0) {
      const next = selectedGroups.filter((g) => g.caseId !== group.caseId);
      if (next.length > 0 && !next.some((g) => g.isBaseline)) {
        next[0] = { ...next[0]!, isBaseline: true };
      }
      onChangeSelectedGroups(next);
      return;
    }
    // 默认全选该方案全部局次
    const isFirst = selectedGroups.length === 0;
    const newItem: SelectedCaseGroup = {
      caseId: group.caseId,
      caseName: group.caseName,
      factorTag: isFirst ? '对照基线' : '变量方案',
      dirPath: group.dirPath,
      csvDir: group.csvDir,
      isMonteCarlo: group.isMonteCarlo,
      monteCarloId: group.monteCarloId,
      isBaseline: isFirst,
      selectedRuns: [...group.runs],
    };
    onChangeSelectedGroups([...selectedGroups, newItem]);
  };

  const toggleSingleRun = (group: CaseGroupItem, runId: string) => {
    const runObj = group.runs.find((r) => r.runId === runId);
    if (!runObj) return;
    const existing = selectedGroups.find((g) => g.caseId === group.caseId);
    if (!existing) {
      const isFirst = selectedGroups.length === 0;
      onChangeSelectedGroups([
        ...selectedGroups,
        {
          caseId: group.caseId,
          caseName: group.caseName,
          factorTag: isFirst ? '对照基线' : '变量方案',
          dirPath: group.dirPath,
          csvDir: group.csvDir,
          isMonteCarlo: group.isMonteCarlo,
          monteCarloId: group.monteCarloId,
          isBaseline: isFirst,
          selectedRuns: [runObj],
        },
      ]);
      return;
    }
    const hasRun = existing.selectedRuns.some((r) => r.runId === runId);
    const updatedRuns = hasRun
      ? existing.selectedRuns.filter((r) => r.runId !== runId)
      : [...existing.selectedRuns, runObj].sort((a, b) => a.mcRun - b.mcRun);

    if (updatedRuns.length === 0) {
      const next = selectedGroups.filter((g) => g.caseId !== group.caseId);
      if (next.length > 0 && !next.some((g) => g.isBaseline)) {
        next[0] = { ...next[0]!, isBaseline: true };
      }
      onChangeSelectedGroups(next);
      return;
    }
    onChangeSelectedGroups(
      selectedGroups.map((g) =>
        g.caseId === group.caseId ? { ...g, selectedRuns: updatedRuns } : g,
      ),
    );
  };

  const handleScanDirectory = async () => {
    if (!scanDirInput.trim()) return;
    setScanning(true);
    setScanError(null);
    try {
      const res = await evalApi.scanStudyDir(scanDirInput.trim());
      const scannedGroups: CaseGroupItem[] = (res.cases ?? []).map((c) => {
        const runs = Array.from({ length: Math.max(1, c.runCount) }, (_, idx) => ({
          runId: `scan_${c.caseId}_mc${idx + 1}`,
          mcRun: idx + 1,
          label: `第 ${idx + 1} 局`,
          scenarioName: `${c.caseName} 第${idx + 1}局`,
        }));
        return {
          caseId: c.caseId,
          caseName: c.caseName,
          dirPath: c.dirPath,
          csvDir: c.csvDir,
          isMonteCarlo: c.isMonteCarlo,
          monteCarloId: c.monteCarloId,
          hasRolloverFiles: c.hasRolloverFiles,
          csvFileCount: c.csvFileCount,
          runs,
        };
      });
      if (scannedGroups.length === 0) {
        setScanError(`未在 ${scanDirInput} 下发现有效推演 CSV 方案`);
      } else {
        onAddScannedCases(scannedGroups);
      }
    } catch (err) {
      setScanError(err instanceof Error ? err.message : String(err));
    } finally {
      setScanning(false);
    }
  };

  return (
    <div className="sticky top-0 z-30 space-y-2 rounded-xl border border-slate-800 bg-slate-900/95 p-3 backdrop-blur">
      <div className="flex flex-wrap items-center justify-between gap-2.5">
        {/* 左侧：统一对象选择器 + 体系 + 视角 */}
        <div className="relative flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setPopoverOpen((v) => !v)}
            className="inline-flex items-center gap-2 rounded-lg border border-cyan-500/40 bg-slate-950 px-3 py-1.5 text-xs text-slate-100 hover:border-cyan-400"
          >
            <Layers className="h-3.5 w-3.5 text-cyan-400" />
            <span className="max-w-[260px] truncate font-medium">{selectionSummary}</span>
            <span className="rounded bg-cyan-500/15 px-1.5 py-0.5 text-[10px] text-cyan-300">
              {modeBadgeLabel}
            </span>
            <ChevronDown className="h-3.5 w-3.5 text-slate-400" />
          </button>

          <select
            aria-label="评估体系"
            value={selectedSystemId}
            onChange={(e) => onSelectSystemId(e.target.value)}
            className="rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-slate-100"
          >
            {systems.map((s) => (
              <option key={s.systemId} value={s.systemId}>
                {s.name}
              </option>
            ))}
          </select>

          <select
            aria-label="评估视角"
            value={targetSide}
            onChange={(e) => onChangeTargetSide(e.target.value)}
            className="rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-slate-100"
          >
            <option value="红方">红方视角</option>
            <option value="蓝方">蓝方视角</option>
            <option value="ALL">双边全景</option>
          </select>

          {/* 对象分组选择器弹窗 */}
          {popoverOpen && (
            <div className="absolute left-0 top-11 z-50 w-[560px] max-w-[92vw] rounded-xl border border-slate-700 bg-slate-950 p-3.5 shadow-2xl">
              <div className="mb-2.5 flex items-center justify-between border-b border-slate-800 pb-2">
                <span className="text-xs font-semibold text-slate-100">
                  选择评估对象（勾选方案默认全选全部局次）
                </span>
                <button
                  type="button"
                  onClick={() => setPopoverOpen(false)}
                  className="text-[11px] text-slate-400 hover:text-slate-200"
                >
                  完成
                </button>
              </div>

              {/* 快捷扫描目录导入 */}
              <div className="mb-2.5 space-y-1.5 rounded-lg border border-slate-800 bg-slate-900/60 p-2">
                <div className="flex gap-1.5">
                  <input
                    value={scanDirInput}
                    onChange={(e) => setScanDirInput(e.target.value)}
                    placeholder="输入父目录扫描方案，如 G:\Eventexport"
                    className="w-full rounded border border-slate-700 bg-slate-950 px-2.5 py-1 text-xs text-slate-100"
                  />
                  <button
                    type="button"
                    disabled={scanning}
                    onClick={() => void handleScanDirectory()}
                    className="inline-flex shrink-0 items-center gap-1 rounded border border-cyan-500/50 bg-cyan-500/15 px-2.5 py-1 text-xs text-cyan-200 hover:bg-cyan-500/25 disabled:opacity-50"
                  >
                    <FolderSearch className="h-3.5 w-3.5" />
                    {scanning ? '扫描中...' : '扫描目录导入方案'}
                  </button>
                </div>
                {savedStudies.length > 0 && (
                  <select
                    value={activeStudyId}
                    onChange={(e) => {
                      if (e.target.value) {
                        onSelectSavedStudy(e.target.value);
                        setPopoverOpen(false);
                      }
                    }}
                    className="w-full rounded border border-slate-800 bg-slate-950 px-2 py-1 text-[11px] text-slate-300"
                  >
                    <option value="">-- 加载已保存的实验研究 ({savedStudies.length}) --</option>
                    {savedStudies.map((st) => (
                      <option key={st.studyId} value={st.studyId}>
                        {st.name} ({st.caseCount}方案 · {st.status})
                      </option>
                    ))}
                  </select>
                )}
                {scanError && <div className="text-[11px] text-rose-300">{scanError}</div>}
              </div>

              {/* 分组复选树 */}
              <div className="max-h-[280px] space-y-1.5 overflow-y-auto pr-1">
                {caseGroups.map((g) => {
                  const sel = selectedGroups.find((s) => s.caseId === g.caseId);
                  const isChecked = Boolean(sel && sel.selectedRuns.length === g.runs.length);
                  const isPartial = Boolean(
                    sel && sel.selectedRuns.length > 0 && sel.selectedRuns.length < g.runs.length,
                  );
                  const isExpanded = expandedCases.has(g.caseId);

                  return (
                    <div key={g.caseId} className="rounded-lg border border-slate-800 bg-slate-900/40 p-2">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() =>
                              setExpandedCases((prev) => {
                                const next = new Set(prev);
                                if (next.has(g.caseId)) next.delete(g.caseId);
                                else next.add(g.caseId);
                                return next;
                              })
                            }
                            className="text-slate-400 hover:text-slate-200"
                          >
                            {isExpanded ? (
                              <ChevronDown className="h-3.5 w-3.5" />
                            ) : (
                              <ChevronRight className="h-3.5 w-3.5" />
                            )}
                          </button>
                          <label className="flex cursor-pointer items-center gap-1.5 text-xs font-medium text-slate-100">
                            <input
                              type="checkbox"
                              checked={isChecked}
                              ref={(el) => {
                                if (el) el.indeterminate = isPartial;
                              }}
                              onChange={() => toggleWholeCase(g)}
                            />
                            <span>{g.caseName}</span>
                          </label>
                          <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] text-slate-300">
                            {g.runs.length} 局
                          </span>
                          {g.hasRolloverFiles && (
                            <span className="rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] text-amber-300">
                              跨零点续写
                            </span>
                          )}
                        </div>

                        {sel && selectedGroups.length >= 2 && (
                          <div className="flex items-center gap-1.5">
                            <input
                              value={sel.factorTag}
                              onChange={(e) => {
                                const val = e.target.value;
                                onChangeSelectedGroups(
                                  selectedGroups.map((x) =>
                                    x.caseId === g.caseId ? { ...x, factorTag: val } : x,
                                  ),
                                );
                              }}
                              placeholder="变量标签"
                              className="w-24 rounded border border-slate-700 bg-slate-950 px-1.5 py-0.5 text-[10px] text-slate-200"
                            />
                            <button
                              type="button"
                              onClick={() =>
                                onChangeSelectedGroups(
                                  selectedGroups.map((x) => ({
                                    ...x,
                                    isBaseline: x.caseId === g.caseId,
                                  })),
                                )
                              }
                              className={`inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 text-[10px] ${
                                sel.isBaseline
                                  ? 'bg-cyan-500/25 text-cyan-200'
                                  : 'bg-slate-800 text-slate-400 hover:text-slate-200'
                              }`}
                            >
                              <Star className="h-2.5 w-2.5" />
                              基线
                            </button>
                          </div>
                        )}
                      </div>

                      {isExpanded && (
                        <div className="mt-2 flex flex-wrap gap-1.5 pl-5">
                          {g.runs.map((r) => {
                            const rChecked = Boolean(
                              sel?.selectedRuns.some((sr) => sr.runId === r.runId),
                            );
                            return (
                              <label
                                key={r.runId}
                                className={`flex cursor-pointer items-center gap-1 rounded border px-2 py-0.5 text-[11px] ${
                                  rChecked
                                    ? 'border-cyan-500/50 bg-cyan-500/15 text-cyan-100'
                                    : 'border-slate-800 bg-slate-950 text-slate-400'
                                }`}
                              >
                                <input
                                  type="checkbox"
                                  checked={rChecked}
                                  onChange={() => toggleSingleRun(g, r.runId)}
                                />
                                {r.label}
                              </label>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>

        {/* 右侧：统一执行评估按钮 */}
        <div className="flex items-center gap-2">
          <button
            type="button"
            disabled={evaluating || totalSelectedRuns === 0}
            onClick={() => {
              setPopoverOpen(false);
              onRunEvaluation();
            }}
            className="inline-flex items-center gap-1.5 rounded-lg bg-cyan-500 px-3.5 py-1.5 text-xs font-semibold text-slate-950 hover:bg-cyan-400 disabled:opacity-50"
          >
            {evaluating ? (
              <RefreshCw className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Play className="h-3.5 w-3.5" />
            )}
            {evaluating ? '评估执行中...' : '执行评估'}
          </button>
        </div>
      </div>

      {/* 原位下钻面包屑返回条 */}
      {drillTarget && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-cyan-500/40 bg-cyan-950/25 px-3 py-1.5 text-xs">
          <div className="flex items-center gap-2 text-cyan-100">
            <button
              type="button"
              onClick={onExitDrill}
              className="inline-flex items-center gap-1 rounded bg-cyan-500/20 px-2 py-0.5 font-medium text-cyan-200 hover:bg-cyan-500/35"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              返回{drillTarget.fromMode === 'multi_case_compare' ? '多方案对比' : '稳定性分析'}
              {drillTarget.studyName ? `（${drillTarget.studyName}）` : ''}
            </button>
            <span className="text-slate-400">›</span>
            <span className="font-medium text-slate-200">{drillTarget.caseName}</span>
            <span className="text-slate-400">›</span>
            <span className="text-cyan-300">第 {drillTarget.mcRun} 局</span>
          </div>
          <span className="text-[11px] text-slate-400">原位下钻视图 · 点击左侧按钮秒回上层对比</span>
        </div>
      )}
    </div>
  );
}
