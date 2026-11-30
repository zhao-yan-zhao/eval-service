import {
  ArrowLeft,
  CheckSquare,
  FolderSearch,
  Layers,
  Play,
  Plus,
  RefreshCw,
  Sparkles,
  Star,
  X,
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
  scanBarOpen: boolean;
  onToggleScanBar: (open?: boolean) => void;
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
  scanBarOpen,
  onToggleScanBar,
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
  const [scanDirInput, setScanDirInput] = useState('G:\\Eventexport');
  const [scanning, setScanning] = useState(false);
  const [scanError, setScanError] = useState<string | null>(null);

  const totalSelectedRuns = selectedGroups.reduce((s, g) => s + g.selectedRuns.length, 0);

  const modeBadge = (() => {
    if (drillTarget) {
      return {
        label: '单局详情',
        cls: 'border-cyan-500/50 bg-cyan-500/15 text-cyan-200',
      };
    }
    if (mode === 'multi_case_compare') {
      return {
        label: `多变量案对照 (${selectedGroups.length}×N)`,
        cls: 'border-violet-500/50 bg-violet-500/15 text-violet-200',
      };
    }
    if (mode === 'single_case_mc') {
      return {
        label: `蒙特卡洛 (1×${totalSelectedRuns})`,
        cls: 'border-cyan-500/50 bg-cyan-500/15 text-cyan-200',
      };
    }
    if (mode === 'single_run') {
      return {
        label: '单局复盘',
        cls: 'border-emerald-500/45 bg-emerald-500/15 text-emerald-200',
      };
    }
    return {
      label: '待选方案',
      cls: 'border-slate-700 bg-slate-800 text-slate-300',
    };
  })();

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

  const singleCurrentGroup =
    caseGroups.find((g) => g.caseId === selectedGroups[0]?.caseId) ?? caseGroups[0];
  const currentSelectedRuns =
    selectedGroups.find((s) => s.caseId === singleCurrentGroup?.caseId)?.selectedRuns ?? [];

  const availableCasesToAdd = caseGroups.filter(
    (g) => !selectedGroups.some((s) => s.caseId === g.caseId),
  );

  const selectCaseWithAllRuns = (group: CaseGroupItem) => {
    onChangeSelectedGroups([
      {
        caseId: group.caseId,
        caseName: group.caseName,
        factorTag: '对照基线',
        dirPath: group.dirPath,
        csvDir: group.csvDir,
        isMonteCarlo: group.isMonteCarlo,
        monteCarloId: group.monteCarloId,
        isBaseline: true,
        selectedRuns: [...group.runs],
      },
    ]);
  };

  const toggleRunChip = (group: CaseGroupItem, runId: string) => {
    const runObj = group.runs.find((r) => r.runId === runId);
    if (!runObj) return;
    const existing = selectedGroups.find((g) => g.caseId === group.caseId);
    if (!existing) {
      onChangeSelectedGroups([
        {
          caseId: group.caseId,
          caseName: group.caseName,
          factorTag: '对照基线',
          dirPath: group.dirPath,
          csvDir: group.csvDir,
          isMonteCarlo: group.isMonteCarlo,
          monteCarloId: group.monteCarloId,
          isBaseline: true,
          selectedRuns: [runObj],
        },
      ]);
      return;
    }
    const exists = existing.selectedRuns.some((r) => r.runId === runId);
    if (exists && existing.selectedRuns.length <= 1) {
      return;
    }
    const updatedRuns = exists
      ? existing.selectedRuns.filter((r) => r.runId !== runId)
      : [...existing.selectedRuns, runObj].sort((a, b) => a.mcRun - b.mcRun);
    onChangeSelectedGroups([
      {
        ...existing,
        selectedRuns: updatedRuns,
      },
    ]);
  };

  const addCompareCase = (caseId: string) => {
    const g = caseGroups.find((x) => x.caseId === caseId);
    if (!g) return;
    const baseGroups =
      selectedGroups.length > 0
        ? selectedGroups
        : singleCurrentGroup
          ? [
              {
                caseId: singleCurrentGroup.caseId,
                caseName: singleCurrentGroup.caseName,
                factorTag: '对照基线',
                dirPath: singleCurrentGroup.dirPath,
                csvDir: singleCurrentGroup.csvDir,
                isMonteCarlo: singleCurrentGroup.isMonteCarlo,
                monteCarloId: singleCurrentGroup.monteCarloId,
                isBaseline: true,
                selectedRuns: [...singleCurrentGroup.runs],
              },
            ]
          : [];
    const isFirst = baseGroups.length === 0;
    onChangeSelectedGroups([
      ...baseGroups,
      {
        caseId: g.caseId,
        caseName: g.caseName,
        factorTag: isFirst ? '对照基线' : `变量方案 ${baseGroups.length}`,
        dirPath: g.dirPath,
        csvDir: g.csvDir,
        isMonteCarlo: g.isMonteCarlo,
        monteCarloId: g.monteCarloId,
        isBaseline: isFirst,
        selectedRuns: [...g.runs],
      },
    ]);
  };

  const removeCompareCase = (caseId: string) => {
    const next = selectedGroups.filter((g) => g.caseId !== caseId);
    if (next.length > 0 && !next.some((g) => g.isBaseline)) {
      next[0] = { ...next[0]!, isBaseline: true };
    }
    onChangeSelectedGroups(next);
  };

  return (
    <div className="sticky top-0 z-30 space-y-2.5 rounded-xl border border-slate-800 bg-slate-900/95 p-3 backdrop-blur">
      {/* Row 1: 唯一全局工具栏（自动识别状态徽章 + 体系 + 视角 + 扫描/历史/执行） */}
      <div className="flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex flex-wrap items-center gap-2.5">
          {/* 自动识别模式徽章 */}
          <span
            title="根据所选方案与局次数自动识别：单局复盘 / 蒙特卡洛 1×N / 多变量案对照 M×N"
            className={`inline-flex h-8 items-center gap-1.5 rounded-lg border px-2.5 text-xs font-semibold ${modeBadge.cls}`}
          >
            <Sparkles className="h-3.5 w-3.5" />
            <span>{modeBadge.label}</span>
          </span>

          {/* 唯一评估体系选择器 */}
          <label className="flex items-center gap-1.5 text-xs">
            <span className="text-[11px] text-slate-400">体系:</span>
            <select
              aria-label="评估体系"
              value={selectedSystemId}
              onChange={(e) => onSelectSystemId(e.target.value)}
              className="h-8 max-w-[260px] rounded-lg border border-slate-700 bg-slate-950 px-2.5 text-xs text-slate-100 focus:border-cyan-500 focus:outline-none cursor-pointer"
            >
              {systems.map((s) => (
                <option key={s.systemId} value={s.systemId}>
                  {s.name}
                </option>
              ))}
            </select>
          </label>

          {/* 唯一阵营视角选择器 */}
          <select
            aria-label="评估视角"
            value={targetSide}
            onChange={(e) => onChangeTargetSide(e.target.value)}
            className="h-8 rounded-lg border border-slate-700 bg-slate-950 px-2.5 text-xs text-slate-100 focus:border-cyan-500 focus:outline-none cursor-pointer"
          >
            <option value="ALL">红蓝双方</option>
            <option value="红方">红方视角</option>
            <option value="蓝方">蓝方视角</option>
          </select>
        </div>

        {/* 右侧操作组：扫描目录 + 历史研究 + 唯一执行评估按钮 */}
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => onToggleScanBar()}
            className={`inline-flex h-8 items-center gap-1.5 rounded-lg border px-2.5 text-xs font-medium transition cursor-pointer ${
              scanBarOpen
                ? 'border-cyan-500/60 bg-cyan-500/20 text-cyan-200'
                : 'border-slate-700 bg-slate-950 text-slate-200 hover:border-cyan-500/50'
            }`}
          >
            <FolderSearch className="h-3.5 w-3.5 text-cyan-400" />
            <span>扫描目录</span>
          </button>

          {savedStudies.length > 0 && (
            <select
              aria-label="加载历史实验研究"
              value={activeStudyId}
              onChange={(e) => {
                if (e.target.value) {
                  onSelectSavedStudy(e.target.value);
                }
              }}
              className="h-8 max-w-[200px] rounded-lg border border-slate-700 bg-slate-950 px-2 text-xs text-slate-200 cursor-pointer"
            >
              <option value="">历史研究 ({savedStudies.length})</option>
              {savedStudies.map((st) => (
                <option key={st.studyId} value={st.studyId}>
                  {st.name} ({st.caseCount}方案)
                </option>
              ))}
            </select>
          )}

          <button
            type="button"
            disabled={evaluating || totalSelectedRuns === 0}
            title={totalSelectedRuns === 0 ? '请先选择评估方案或推演局' : '执行评估计算'}
            onClick={onRunEvaluation}
            className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-cyan-500 px-3.5 text-xs font-semibold text-slate-950 hover:bg-cyan-400 disabled:cursor-not-allowed disabled:opacity-45 cursor-pointer"
          >
            {evaluating ? (
              <RefreshCw className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Play className="h-3.5 w-3.5 fill-current" />
            )}
            <span>{evaluating ? '评估执行中...' : '执行评估'}</span>
          </button>
        </div>
      </div>

      {/* 可折叠内联目录扫描条 */}
      {scanBarOpen && (
        <div className="flex flex-wrap items-center gap-2 rounded-lg border border-cyan-500/35 bg-slate-950/90 px-3 py-2">
          <FolderSearch className="h-4 w-4 shrink-0 text-cyan-400" />
          <input
            value={scanDirInput}
            onChange={(e) => setScanDirInput(e.target.value)}
            placeholder="输入父目录扫描方案，如 G:\Eventexport"
            className="min-w-[240px] flex-1 rounded border border-slate-700 bg-slate-900 px-2.5 py-1 text-xs text-slate-100 focus:border-cyan-500 focus:outline-none"
          />
          <button
            type="button"
            disabled={scanning}
            onClick={() => void handleScanDirectory()}
            className="inline-flex items-center gap-1.5 rounded bg-cyan-500/20 border border-cyan-500/50 px-3 py-1 text-xs font-medium text-cyan-200 hover:bg-cyan-500/30 disabled:opacity-50 cursor-pointer"
          >
            {scanning ? '扫描中...' : '扫描并导入方案'}
          </button>
          <button
            type="button"
            onClick={() => onToggleScanBar(false)}
            className="rounded p-1 text-slate-400 hover:text-slate-200 cursor-pointer"
            title="收起目录扫描"
          >
            <X className="h-3.5 w-3.5" />
          </button>
          {scanError && (
            <div className="w-full text-[11px] text-rose-300">{scanError}</div>
          )}
        </div>
      )}

      {/* 原位下钻面包屑返回条 / 统一外置方案槽位条 */}
      {drillTarget ? (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-cyan-500/40 bg-cyan-950/25 px-3 py-1.5 text-xs">
          <div className="flex items-center gap-2 text-cyan-100">
            <button
              type="button"
              onClick={onExitDrill}
              className="inline-flex items-center gap-1 rounded bg-cyan-500/20 px-2 py-0.5 font-medium text-cyan-200 hover:bg-cyan-500/35 cursor-pointer"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              返回{drillTarget.fromMode === 'multi_case_compare' ? '多变量案对照' : '蒙特卡洛稳定性分析'}
              {drillTarget.studyName ? `（${drillTarget.studyName}）` : ''}
            </button>
            <span className="text-slate-400">›</span>
            <span className="font-medium text-slate-200">{drillTarget.caseName}</span>
            <span className="text-slate-400">›</span>
            <span className="text-cyan-300">第 {drillTarget.mcRun} 局</span>
          </div>
          <span className="text-[11px] text-slate-400">单局详情 · 点击左侧按钮返回上层对比</span>
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-2 border-t border-slate-800/80 pt-2 text-xs">
          {selectedGroups.length <= 1 ? (
            <>
              <span className="inline-flex items-center gap-1 text-[11px] text-slate-400">
                <Layers className="h-3.5 w-3.5 text-cyan-400" />
                推演样本：
              </span>
              <select
                aria-label="选择推演样本"
                value={
                  singleCurrentGroup
                    ? singleCurrentGroup.runs.length === 1
                      ? singleCurrentGroup.runs[0]!.runId
                      : singleCurrentGroup.caseId
                    : ''
                }
                onChange={(e) => {
                  const val = e.target.value;
                  const g = caseGroups.find(
                    (x) =>
                      x.caseId === val ||
                      (x.runs.length === 1 && x.runs[0]?.runId === val),
                  );
                  if (g) selectCaseWithAllRuns(g);
                }}
                className="h-7 max-w-[300px] rounded border border-slate-700 bg-slate-950 px-2 text-xs text-slate-100 cursor-pointer"
              >
                {caseGroups.map((g) => (
                  <option
                    key={g.caseId}
                    value={g.runs.length === 1 ? g.runs[0]!.runId : g.caseId}
                  >
                    {g.caseName} ({g.runs.length} 局)
                  </option>
                ))}
              </select>

              {singleCurrentGroup && singleCurrentGroup.runs.length > 1 && (
                <div className="flex flex-wrap items-center gap-1">
                  {singleCurrentGroup.runs.map((r) => {
                    const active = currentSelectedRuns.some((sr) => sr.runId === r.runId);
                    return (
                      <button
                        key={r.runId}
                        type="button"
                        onClick={() => toggleRunChip(singleCurrentGroup, r.runId)}
                        className={`rounded border px-2 py-0.5 text-[11px] transition cursor-pointer ${
                          active
                            ? 'border-cyan-500/60 bg-cyan-500/20 text-cyan-100'
                            : 'border-slate-800 bg-slate-950 text-slate-500 hover:text-slate-300'
                        }`}
                      >
                        {r.label}
                      </button>
                    );
                  })}
                  {currentSelectedRuns.length < singleCurrentGroup.runs.length && (
                    <button
                      type="button"
                      onClick={() => selectCaseWithAllRuns(singleCurrentGroup)}
                      className="inline-flex items-center gap-1 rounded border border-slate-700 bg-slate-950 px-2 py-0.5 text-[11px] text-slate-300 hover:border-cyan-500/50 cursor-pointer"
                    >
                      <CheckSquare className="h-3 w-3 text-cyan-400" />
                      全选
                    </button>
                  )}
                  <span className="ml-1 text-[11px] text-slate-400">
                    已选 <b className="text-cyan-300">{currentSelectedRuns.length}</b>/{singleCurrentGroup.runs.length} 局
                  </span>
                </div>
              )}

              {singleCurrentGroup?.hasRolloverFiles && (
                <span className="rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] text-amber-300">
                  跨零点续写已拼接
                </span>
              )}

              <div className="ml-auto flex items-center gap-2">
                {availableCasesToAdd.length > 0 ? (
                  <div className="inline-flex h-7 items-center gap-1 rounded-lg border border-dashed border-slate-700 bg-slate-950/70 px-2">
                    <Plus className="h-3.5 w-3.5 text-cyan-400" />
                    <select
                      aria-label="添加对比方案"
                      value=""
                      onChange={(e) => {
                        if (e.target.value) addCompareCase(e.target.value);
                      }}
                      className="bg-transparent text-xs text-cyan-200 focus:outline-none cursor-pointer"
                    >
                      <option value="" className="bg-slate-950 text-slate-300">
                        添加对比方案...
                      </option>
                      {availableCasesToAdd.map((g) => (
                        <option key={g.caseId} value={g.caseId} className="bg-slate-950 text-slate-100">
                          {g.caseName} ({g.runs.length} 局)
                        </option>
                      ))}
                    </select>
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={() => onToggleScanBar(true)}
                    className="inline-flex h-7 items-center gap-1 rounded-lg border border-dashed border-cyan-500/45 bg-cyan-500/10 px-2.5 text-[11px] text-cyan-200 hover:bg-cyan-500/20 cursor-pointer"
                  >
                    <Plus className="h-3 w-3" />
                    <span>扫描导入对比方案</span>
                  </button>
                )}
              </div>
            </>
          ) : (
            <div className="flex w-full flex-wrap items-center gap-2">
              <span className="text-[11px] text-slate-400">对比槽位：</span>
              {selectedGroups.map((sel, idx) => (
                <div key={sel.caseId} className="flex items-center gap-2">
                  {idx > 0 && <span className="text-[10px] font-bold text-slate-500">VS</span>}
                  <div
                    className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs ${
                      sel.isBaseline
                        ? 'border-cyan-500/50 bg-cyan-950/30 text-cyan-100'
                        : 'border-slate-700 bg-slate-950 text-slate-200'
                    }`}
                  >
                    <button
                      type="button"
                      title={sel.isBaseline ? '当前为对照基线' : '设为对照基线'}
                      onClick={() =>
                        onChangeSelectedGroups(
                          selectedGroups.map((x) => ({
                            ...x,
                            isBaseline: x.caseId === sel.caseId,
                          })),
                        )
                      }
                      className={`inline-flex items-center gap-0.5 rounded px-1 py-0.5 text-[10px] cursor-pointer ${
                        sel.isBaseline
                          ? 'bg-cyan-500/25 text-cyan-200'
                          : 'bg-slate-800 text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      <Star className="h-2.5 w-2.5" />
                      {sel.isBaseline ? '基线' : '设基线'}
                    </button>
                    <span className="max-w-[160px] truncate font-medium">{sel.caseName}</span>
                    <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] text-slate-300">
                      {sel.selectedRuns.length}局
                    </span>
                    <input
                      aria-label={`${sel.caseName}变量标签`}
                      value={sel.factorTag}
                      onChange={(e) => {
                        const val = e.target.value;
                        onChangeSelectedGroups(
                          selectedGroups.map((x) =>
                            x.caseId === sel.caseId ? { ...x, factorTag: val } : x,
                          ),
                        );
                      }}
                      placeholder="变量标签"
                      className="w-20 rounded border border-slate-700 bg-slate-900 px-1.5 py-0.5 text-[10px] text-slate-200"
                    />
                    <button
                      type="button"
                      title="移除该方案"
                      onClick={() => removeCompareCase(sel.caseId)}
                      className="rounded p-0.5 text-slate-400 hover:text-rose-300 cursor-pointer"
                    >
                      <X className="h-3 w-3" />
                    </button>
                  </div>
                </div>
              ))}

              {availableCasesToAdd.length > 0 && (
                <div className="inline-flex h-7 items-center gap-1 rounded-lg border border-dashed border-slate-700 bg-slate-950/60 px-2">
                  <Plus className="h-3.5 w-3.5 text-cyan-400" />
                  <select
                    aria-label="添加对比方案"
                    value=""
                    onChange={(e) => {
                      if (e.target.value) addCompareCase(e.target.value);
                    }}
                    className="bg-transparent text-xs text-cyan-200 focus:outline-none cursor-pointer"
                  >
                    <option value="" className="bg-slate-950 text-slate-300">
                      添加对比方案...
                    </option>
                    {availableCasesToAdd.map((g) => (
                      <option key={g.caseId} value={g.caseId} className="bg-slate-950 text-slate-100">
                        {g.caseName} ({g.runs.length} 局)
                      </option>
                    ))}
                  </select>
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
