import {
  AlertCircle,
  CheckSquare,
  ChevronDown,
  ChevronUp,
  FolderSearch,
  Play,
  RefreshCw,
  Star,
  X,
} from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import type { EvaluationSystemDag } from '../../../core/types.ts';
import { evalApi, type StoredV4EvalSummary } from '../../api.ts';
import type { SavedStudySummary } from './CockpitArchiveSidebar.tsx';
import {
  deriveCockpitMode,
  isSameCaseIdentity,
  type CaseGroupItem,
  type SelectedCaseGroup,
} from './cockpit-grouping.ts';

interface CockpitEvalConfigPanelProps {
  open: boolean;
  modeTitle: '新建评估' | '基于当前配置调整并重跑';
  caseGroups: CaseGroupItem[];
  initialSelectedGroups: SelectedCaseGroup[];
  initialSystemId: string;
  initialTargetSide: string;
  systems: EvaluationSystemDag[];
  savedStudies: SavedStudySummary[];
  studyCaseIdsById?: Record<string, string[]>;
  singleEvals: StoredV4EvalSummary[];
  onAddScannedCases: (scanned: CaseGroupItem[]) => void;
  onViewExistingStudy: (studyId: string) => void;
  onViewExistingSingle: (evalItem: StoredV4EvalSummary) => void;
  onStartEvaluation: (cfg: {
    selectedGroups: SelectedCaseGroup[];
    systemId: string;
    targetSide: string;
    taskName: string;
    forceRefresh: boolean;
  }) => Promise<void>;
  onCancel: () => void;
  evaluating: boolean;
}

function formatHHMM(d: Date): string {
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

function shortenSystemName(name: string): string {
  return name
    .replace(/[（(][^）)]*[）)]/g, '')
    .replace(/(综合评估体系|专项评估体系|评估体系)$/g, '')
    .trim() || name;
}

/**
 * 将已选方案列表对齐到当前目录的规范 caseId，并按等价物理方案去重。
 */
function canonicalizeSelectedGroups(
  list: SelectedCaseGroup[],
  catalog: CaseGroupItem[],
): SelectedCaseGroup[] {
  const deduped: SelectedCaseGroup[] = [];
  for (const item of list) {
    const matched = catalog.find((cg) => isSameCaseIdentity(cg, item));
    const normalized: SelectedCaseGroup = matched
      ? {
          ...item,
          caseId: matched.caseId,
          dirPath: matched.dirPath || item.dirPath,
          csvDir: matched.csvDir || item.csvDir,
          monteCarloId: matched.monteCarloId ?? item.monteCarloId,
        }
      : item;
    const existingIdx = deduped.findIndex((d) => isSameCaseIdentity(d, normalized));
    if (existingIdx >= 0) {
      if (normalized.isBaseline && !deduped[existingIdx]!.isBaseline) {
        deduped[existingIdx] = { ...deduped[existingIdx]!, isBaseline: true, factorTag: '对照基线' };
      }
      continue;
    }
    deduped.push(normalized);
  }
  if (deduped.length > 0 && !deduped.some((x) => x.isBaseline)) {
    deduped[0] = { ...deduped[0]!, isBaseline: true, factorTag: '对照基线' };
  }
  return deduped;
}

const LAST_SCAN_DIR_STORAGE_KEY = 'f1_eval_last_scan_dir';

export function CockpitEvalConfigPanel({
  open,
  modeTitle,
  caseGroups,
  initialSelectedGroups,
  initialSystemId,
  initialTargetSide,
  systems,
  savedStudies,
  studyCaseIdsById,
  singleEvals,
  onAddScannedCases,
  onViewExistingStudy,
  onViewExistingSingle,
  onStartEvaluation,
  onCancel,
  evaluating,
}: CockpitEvalConfigPanelProps) {
  const [selectedGroups, setSelectedGroups] = useState<SelectedCaseGroup[]>(initialSelectedGroups);
  const [visibleCases, setVisibleCases] = useState<CaseGroupItem[]>([]);
  const [showLibraryPicker, setShowLibraryPicker] = useState(false);
  const [expandedChipCaseIds, setExpandedChipCaseIds] = useState<Set<string>>(() => new Set());
  const [systemId, setSystemId] = useState<string>(initialSystemId);
  const [targetSide, setTargetSide] = useState<string>(initialTargetSide || 'ALL');
  const [taskName, setTaskName] = useState<string>('');
  const [nameEdited, setNameEdited] = useState(false);
  const [forceRefresh, setForceRefresh] = useState(false);

  const [scanOpen, setScanOpen] = useState(false);
  const [scanDirInput, setScanDirInput] = useState(() => {
    try {
      return typeof window !== 'undefined'
        ? window.localStorage.getItem(LAST_SCAN_DIR_STORAGE_KEY) || ''
        : '';
    } catch {
      return '';
    }
  });
  const [scanning, setScanning] = useState(false);
  const [scanError, setScanError] = useState<string | null>(null);

  // Sync defaults whenever panel opens or switches between 新建评估 / 调整并重跑
  useEffect(() => {
    if (!open) return;
    if (modeTitle === '新建评估') {
      setVisibleCases([]);
      setSelectedGroups([]);
      setScanOpen(true);
      setShowLibraryPicker(false);
      setForceRefresh(false);
    } else {
      const canonical = canonicalizeSelectedGroups(initialSelectedGroups, caseGroups);
      setSelectedGroups(canonical);
      const rerunCases: CaseGroupItem[] = [];
      for (const item of canonical) {
        const matched = caseGroups.find((cg) => isSameCaseIdentity(cg, item));
        const itemAsCase: CaseGroupItem = matched ?? {
          caseId: item.caseId,
          caseName: item.caseName,
          dirPath: item.dirPath,
          csvDir: item.csvDir,
          isMonteCarlo: item.isMonteCarlo || item.selectedRuns.length > 1,
          monteCarloId: item.monteCarloId,
          runs: item.selectedRuns,
        };
        if (!rerunCases.some((r) => isSameCaseIdentity(r, itemAsCase))) {
          rerunCases.push(itemAsCase);
        }
      }
      setVisibleCases(rerunCases);
      setScanOpen(false);
      setShowLibraryPicker(false);
      setForceRefresh(true);
    }
    setExpandedChipCaseIds(new Set());
    setSystemId(initialSystemId);
    setTargetSide(initialTargetSide || 'ALL');
    setNameEdited(false);
    setScanError(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, modeTitle, initialSelectedGroups, initialSystemId, initialTargetSide]);

  const detectedMode = useMemo(
    () => deriveCockpitMode(selectedGroups, null),
    [selectedGroups],
  );

  const totalSelectedRuns = selectedGroups.reduce((s, g) => s + g.selectedRuns.length, 0);
  const hasEmptySelectedGroup = selectedGroups.some((g) => g.selectedRuns.length === 0);

  const autoGeneratedName = useMemo(() => {
    const active = selectedGroups.filter((g) => g.selectedRuns.length > 0);
    if (active.length === 0) return '';
    const sysName = shortenSystemName(
      systems.find((s) => s.systemId === systemId)?.name ?? systemId,
    );
    const timeTag = formatHHMM(new Date());
    if (active.length === 1) {
      const g = active[0]!;
      const runTag =
        g.selectedRuns.length === 1
          ? g.selectedRuns[0]!.label
          : `${g.selectedRuns.length}局`;
      return `${g.caseName} (${runTag}) · ${sysName} (${timeTag})`;
    }
    return `${active.map((a) => a.caseName).join(' vs ')} · ${sysName} (${timeTag})`;
  }, [selectedGroups, systemId, systems]);

  useEffect(() => {
    if (!nameEdited) {
      setTaskName(autoGeneratedName);
    }
  }, [autoGeneratedName, nameEdited]);

  // 仅在「新建评估」模式检测重复配置历史档案；「调整并重跑」默认触发重新计算，不再弹冗余告警
  const duplicateArchive = useMemo(() => {
    if (modeTitle !== '新建评估' || detectedMode === 'empty') return null;
    if (detectedMode === 'single_run') {
      const runId = selectedGroups[0]?.selectedRuns[0]?.runId;
      if (!runId) return null;
      const match = singleEvals.find(
        (ev) => ev.runId === runId && ev.systemId === systemId,
      );
      return match ? { kind: 'single' as const, evalItem: match } : null;
    }
    const baseCaseId =
      selectedGroups.find((g) => g.isBaseline)?.caseId ?? selectedGroups[0]?.caseId ?? '';
    const curCaseIds = selectedGroups.map((g) => g.caseId).sort().join('|');
    const match = savedStudies.find((st) => {
      if (st.status !== 'completed') return false;
      if (st.systemId !== systemId) return false;
      if ((st.targetSide || 'ALL') !== targetSide) return false;
      if (st.caseCount !== selectedGroups.length) return false;
      const cachedIds = studyCaseIdsById?.[st.studyId];
      if (cachedIds && cachedIds.length > 0) {
        return [...cachedIds].sort().join('|') === curCaseIds;
      }
      return st.baselineCaseId === baseCaseId;
    });
    return match ? { kind: 'study' as const, study: match } : null;
  }, [detectedMode, modeTitle, savedStudies, selectedGroups, singleEvals, studyCaseIdsById, systemId, targetSide]);

  if (!open) return null;

  const toggleGroup = (g: CaseGroupItem) => {
    const exists = selectedGroups.some((s) => isSameCaseIdentity(s, g));
    if (exists) {
      const next = selectedGroups.filter((s) => !isSameCaseIdentity(s, g));
      if (next.length > 0 && !next.some((x) => x.isBaseline)) {
        next[0] = { ...next[0]!, isBaseline: true, factorTag: '对照基线' };
      }
      setSelectedGroups(next);
      return;
    }
    const isFirst = selectedGroups.length === 0;
    setSelectedGroups([
      ...selectedGroups,
      {
        caseId: g.caseId,
        caseName: g.caseName,
        factorTag: isFirst ? '对照基线' : `变量方案 ${selectedGroups.length}`,
        dirPath: g.dirPath,
        csvDir: g.csvDir,
        isMonteCarlo: g.isMonteCarlo,
        monteCarloId: g.monteCarloId,
        isBaseline: isFirst,
        selectedRuns: [...g.runs],
      },
    ]);
  };

  const toggleRunChip = (g: CaseGroupItem, runId: string) => {
    const runObj = g.runs.find((r) => r.runId === runId);
    if (!runObj) return;
    const existing = selectedGroups.find((s) => isSameCaseIdentity(s, g));
    if (!existing) return;
    const has = existing.selectedRuns.some((r) => r.runId === runId);
    const updatedRuns = has
      ? existing.selectedRuns.filter((r) => r.runId !== runId)
      : [...existing.selectedRuns, runObj].sort((a, b) => a.mcRun - b.mcRun);
    setSelectedGroups(
      selectedGroups.map((s) =>
        isSameCaseIdentity(s, g) ? { ...s, selectedRuns: updatedRuns } : s,
      ),
    );
  };

  const handleScanDirectory = async () => {
    if (!scanDirInput.trim()) return;
    setScanning(true);
    setScanError(null);
    try {
      const res = await evalApi.scanStudyDir(scanDirInput.trim());
      const resolvedGroups: CaseGroupItem[] = [];
      const newExtraCases: CaseGroupItem[] = [];
      for (const c of res.cases ?? []) {
        const existing = caseGroups.find((cg) => isSameCaseIdentity(cg, c));
        const item: CaseGroupItem = existing ?? {
          caseId: c.caseId,
          caseName: c.caseName,
          dirPath: c.dirPath,
          csvDir: c.csvDir,
          isMonteCarlo: c.isMonteCarlo,
          monteCarloId: c.monteCarloId,
          hasRolloverFiles: c.hasRolloverFiles,
          csvFileCount: c.csvFileCount,
          runs: Array.from({ length: Math.max(1, c.runCount) }, (_, idx) => ({
            runId: `scan_${c.caseId}_mc${idx + 1}`,
            mcRun: idx + 1,
            label: `第 ${idx + 1} 局`,
            scenarioName: `${c.caseName} 第${idx + 1}局`,
          })),
        };
        if (!resolvedGroups.some((r) => isSameCaseIdentity(r, item))) {
          resolvedGroups.push(item);
        }
        if (!existing && !newExtraCases.some((n) => isSameCaseIdentity(n, item))) {
          newExtraCases.push(item);
        }
      }
      if (resolvedGroups.length === 0) {
        setScanError(`未在 ${scanDirInput} 下发现有效推演 CSV 方案`);
      } else {
        try {
          window.localStorage.setItem(LAST_SCAN_DIR_STORAGE_KEY, scanDirInput.trim());
        } catch {
          // ignore storage quota errors
        }
        if (newExtraCases.length > 0) {
          onAddScannedCases(newExtraCases);
        }
        if (modeTitle === '新建评估') {
          setVisibleCases(resolvedGroups);
          setShowLibraryPicker(false);
        } else {
          setVisibleCases((prev) => {
            const merged = [...prev];
            for (const g of resolvedGroups) {
              if (!merged.some((m) => isSameCaseIdentity(m, g))) {
                merged.push(g);
              }
            }
            return merged;
          });
        }
        setSelectedGroups(
          resolvedGroups.map((g, idx) => ({
            caseId: g.caseId,
            caseName: g.caseName,
            factorTag: idx === 0 ? '对照基线' : `变量方案 ${idx}`,
            dirPath: g.dirPath,
            csvDir: g.csvDir,
            isMonteCarlo: g.isMonteCarlo,
            monteCarloId: g.monteCarloId,
            isBaseline: idx === 0,
            selectedRuns: [...g.runs],
          })),
        );
      }
    } catch (err) {
      setScanError(err instanceof Error ? err.message : String(err));
    } finally {
      setScanning(false);
    }
  };

  const modeSummaryLabel = hasEmptySelectedGroup
    ? '存在未勾选局次的方案，请至少选择 1 局'
    : detectedMode === 'multi_case_compare'
      ? `将运行：多变量案对照 (${selectedGroups.length}方案 · 共${totalSelectedRuns}局)`
      : detectedMode === 'single_case_mc'
        ? `将运行：蒙特卡洛稳定性 (${totalSelectedRuns}局)`
        : detectedMode === 'single_run'
          ? '将运行：单局对抗复盘'
          : '请至少选择 1 个推演方案';

  return (
    <section
      aria-label="评估任务配置面板"
      className="rounded-xl border border-cyan-500/40 bg-slate-900/95 p-4 shadow-xl space-y-3.5"
    >
      {/* 头部 */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 pb-2.5">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-sm font-semibold text-slate-100">{modeTitle}</span>
          <span className="rounded-md border border-slate-700 bg-slate-950 px-2 py-0.5 text-[11px] text-cyan-300">
            {modeSummaryLabel}
          </span>
        </div>
        <button
          type="button"
          onClick={onCancel}
          className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-slate-100 cursor-pointer"
          aria-label="关闭配置面板"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      {/* 1. 选择推演方案与局次 */}
      <div className="space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-xs font-medium text-slate-300">
            1. 选择推演数据（单选1局为单局复盘；单方案多局为MC稳定性；勾选多个方案自动对照）
          </span>
          <div className="flex flex-wrap items-center gap-2">
            {caseGroups.length > 0 && (
              <button
                type="button"
                onClick={() => {
                  setShowLibraryPicker(true);
                  setVisibleCases((prev) => {
                    const merged = [...prev];
                    for (const g of caseGroups) {
                      if (!merged.some((m) => isSameCaseIdentity(m, g))) {
                        merged.push(g);
                      }
                    }
                    return merged;
                  });
                }}
                className={`inline-flex items-center gap-1 rounded-md border px-2.5 py-1 text-[11px] cursor-pointer ${
                  showLibraryPicker
                    ? 'border-cyan-500/50 bg-cyan-500/15 text-cyan-200'
                    : 'border-slate-700 bg-slate-950 text-slate-300 hover:border-cyan-500/50 hover:text-cyan-200'
                }`}
              >
                <span>
                  {showLibraryPicker
                    ? `已载入已入库样本 (${caseGroups.length})`
                    : `从已入库样本中选择 (${caseGroups.length})`}
                </span>
              </button>
            )}
            <button
              type="button"
              onClick={() => setScanOpen((v) => !v)}
              className="inline-flex items-center gap-1 rounded-md border border-slate-700 bg-slate-950 px-2.5 py-1 text-[11px] text-cyan-200 hover:border-cyan-500/50 cursor-pointer"
            >
              <FolderSearch className="h-3.5 w-3.5 text-cyan-400" />
              <span>{scanOpen ? '收起目录扫描' : '扫描目录导入'}</span>
            </button>
          </div>
        </div>

        {scanOpen && (
          <div className="flex flex-wrap items-center gap-2 rounded-lg border border-cyan-500/35 bg-slate-950/90 px-3 py-2">
            <input
              aria-label="扫描目录路径"
              value={scanDirInput}
              onChange={(e) => setScanDirInput(e.target.value)}
              placeholder="输入推演数据目录，如 D:\F1\EventExport"
              className="min-w-[220px] flex-1 rounded border border-slate-700 bg-slate-900 px-2.5 py-1 text-xs text-slate-100 placeholder:text-slate-600 focus:border-cyan-500 focus:outline-none"
            />
            <button
              type="button"
              disabled={scanning || !scanDirInput.trim()}
              onClick={() => void handleScanDirectory()}
              className="rounded border border-cyan-500/50 bg-cyan-500/20 px-3 py-1 text-xs font-medium text-cyan-200 hover:bg-cyan-500/30 disabled:opacity-50 cursor-pointer"
            >
              {scanning ? '扫描中...' : '扫描并导入'}
            </button>
            {scanError && <div className="w-full text-[11px] text-rose-300">{scanError}</div>}
          </div>
        )}

        {visibleCases.length === 0 ? (
          <div className="rounded-lg border border-dashed border-slate-800 bg-slate-950/40 px-4 py-4 text-center text-xs text-slate-400">
            请先输入推演数据目录并点击「扫描并导入」，加载后将在此展示可选场景
            {caseGroups.length > 0 ? '（也可点击右上角「从已入库样本中选择」）' : ''}。
          </div>
        ) : (
        <div className="grid grid-cols-1 items-start gap-2 sm:grid-cols-2 lg:grid-cols-3">
          {visibleCases.map((g) => {
            const sel = selectedGroups.find((s) => isSameCaseIdentity(s, g));
            const isChecked = Boolean(sel);
            const isMultiCaseChipsExpanded = expandedChipCaseIds.has(g.caseId);
            const showRunChips =
              Boolean(sel) &&
              g.runs.length > 1 &&
              (selectedGroups.length === 1 || isMultiCaseChipsExpanded);
            const isMissingRuns = Boolean(sel && sel.selectedRuns.length === 0);
            return (
              <div
                key={g.caseId}
                className={`rounded-lg border p-2.5 text-xs transition ${
                  isMissingRuns
                    ? 'border-amber-500/60 bg-amber-950/20'
                    : isChecked
                      ? 'border-cyan-500/50 bg-cyan-950/20'
                      : 'border-slate-800 bg-slate-950/60 hover:border-slate-700'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-2">
                    <input
                      type="checkbox"
                      aria-label={`选择方案 ${g.caseName}`}
                      checked={isChecked}
                      onChange={() => toggleGroup(g)}
                    />
                    <span className="truncate font-medium text-slate-100" title={g.caseName}>
                      {g.caseName}
                    </span>
                    <span className="shrink-0 rounded bg-slate-800 px-1.5 py-0.5 text-[10px] text-slate-300">
                      {sel && g.runs.length > 1
                        ? `${sel.selectedRuns.length}/${g.runs.length}局`
                        : `${g.runs.length}局`}
                    </span>
                  </label>

                  <div className="flex shrink-0 items-center gap-1">
                    {sel && g.runs.length > 1 && selectedGroups.length >= 2 && (
                      <button
                        type="button"
                        onClick={() =>
                          setExpandedChipCaseIds((prev) => {
                            const next = new Set(prev);
                            if (next.has(g.caseId)) {
                              next.delete(g.caseId);
                            } else {
                              next.add(g.caseId);
                            }
                            return next;
                          })
                        }
                        className="inline-flex items-center gap-0.5 rounded bg-slate-800 px-1.5 py-0.5 text-[10px] text-slate-300 hover:text-cyan-200 cursor-pointer"
                      >
                        <span>{isMultiCaseChipsExpanded ? '收起局次' : '选局次'}</span>
                        {isMultiCaseChipsExpanded ? (
                          <ChevronUp className="h-2.5 w-2.5" />
                        ) : (
                          <ChevronDown className="h-2.5 w-2.5" />
                        )}
                      </button>
                    )}

                    {sel && selectedGroups.length >= 2 && (
                      <button
                        type="button"
                        onClick={() =>
                          setSelectedGroups(
                            selectedGroups.map((x) => ({
                              ...x,
                              isBaseline: isSameCaseIdentity(x, g),
                              factorTag: isSameCaseIdentity(x, g)
                                ? '对照基线'
                                : x.factorTag || '变量方案',
                            })),
                          )
                        }
                        className={`inline-flex shrink-0 items-center gap-0.5 rounded px-1.5 py-0.5 text-[10px] cursor-pointer ${
                          sel.isBaseline
                            ? 'bg-cyan-500/25 text-cyan-200'
                            : 'bg-slate-800 text-slate-400 hover:text-slate-200'
                        }`}
                      >
                        <Star className="h-2.5 w-2.5" />
                        {sel.isBaseline ? '基线' : '设基线'}
                      </button>
                    )}
                  </div>
                </div>

                {/* 多局方案局次选择区：单方案默认展开，多方案支持按需展开；支持清空与自由反选至0局 */}
                {showRunChips && sel && (
                  <div className="mt-2 space-y-1.5 border-t border-slate-800/80 pt-2">
                    <div className="flex items-center justify-between gap-2 text-[10px]">
                      <span
                        className={
                          sel.selectedRuns.length === 0
                            ? 'font-medium text-amber-300'
                            : 'text-slate-400'
                        }
                      >
                        {sel.selectedRuns.length === 0
                          ? '请至少勾选 1 个局次'
                          : `已选 ${sel.selectedRuns.length}/${g.runs.length} 局`}
                      </span>
                      <div className="flex items-center gap-1.5">
                        {sel.selectedRuns.length < g.runs.length && (
                          <button
                            type="button"
                            onClick={() =>
                              setSelectedGroups(
                                selectedGroups.map((s) =>
                                  isSameCaseIdentity(s, g)
                                    ? { ...s, selectedRuns: [...g.runs] }
                                    : s,
                                ),
                              )
                            }
                            className="inline-flex items-center gap-0.5 rounded border border-slate-700 bg-slate-900 px-1.5 py-0.5 text-[10px] text-slate-300 hover:border-cyan-500/50 cursor-pointer"
                          >
                            <CheckSquare className="h-2.5 w-2.5 text-cyan-400" />
                            全选
                          </button>
                        )}
                        {sel.selectedRuns.length > 0 && (
                          <button
                            type="button"
                            onClick={() =>
                              setSelectedGroups(
                                selectedGroups.map((s) =>
                                  isSameCaseIdentity(s, g) ? { ...s, selectedRuns: [] } : s,
                                ),
                              )
                            }
                            className="rounded border border-slate-700 bg-slate-900 px-1.5 py-0.5 text-[10px] text-slate-400 hover:border-amber-500/50 hover:text-amber-200 cursor-pointer"
                          >
                            清空
                          </button>
                        )}
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-1">
                      {g.runs.map((r) => {
                        const active = sel.selectedRuns.some((sr) => sr.runId === r.runId);
                        return (
                          <button
                            key={r.runId}
                            type="button"
                            onClick={() => toggleRunChip(g, r.runId)}
                            className={`rounded border px-1.5 py-0.5 text-[10px] transition cursor-pointer ${
                              active
                                ? 'border-cyan-500/55 bg-cyan-500/20 text-cyan-100'
                                : 'border-slate-800 bg-slate-900 text-slate-500 hover:border-slate-700 hover:text-slate-300'
                            }`}
                          >
                            {r.label}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
        )}
      </div>

      {/* 2. 选择评估体系、视角与区分任务名称 */}
      <div className="grid grid-cols-1 gap-3 md:grid-cols-12">
        <label className="flex flex-col gap-1 text-xs md:col-span-5">
          <span className="text-[11px] text-slate-400">2. 评估体系</span>
          <select
            aria-label="评估体系"
            value={systemId}
            onChange={(e) => setSystemId(e.target.value)}
            className="h-8 rounded-lg border border-slate-700 bg-slate-950 px-2.5 text-xs text-slate-100 focus:border-cyan-500 focus:outline-none cursor-pointer"
          >
            {systems.map((s) => (
              <option key={s.systemId} value={s.systemId}>
                {s.name}
              </option>
            ))}
          </select>
        </label>

        <label className="flex flex-col gap-1 text-xs md:col-span-2">
          <span className="text-[11px] text-slate-400">评估视角</span>
          <select
            aria-label="评估视角"
            value={targetSide}
            onChange={(e) => setTargetSide(e.target.value)}
            className="h-8 rounded-lg border border-slate-700 bg-slate-950 px-2.5 text-xs text-slate-100 focus:border-cyan-500 focus:outline-none cursor-pointer"
          >
            <option value="ALL">红蓝双方</option>
            <option value="红方">红方视角</option>
            <option value="蓝方">蓝方视角</option>
          </select>
        </label>

        <label className="flex flex-col gap-1 text-xs md:col-span-5">
          <span className="text-[11px] text-slate-400">任务名称（自动区分体系与时间，可自定义）</span>
          <input
            aria-label="任务名称"
            value={taskName}
            placeholder="选择推演方案后自动生成，或手动输入"
            onChange={(e) => {
              setNameEdited(true);
              setTaskName(e.target.value);
            }}
            className="h-8 rounded-lg border border-slate-700 bg-slate-950 px-2.5 text-xs text-slate-100 placeholder:text-slate-600 focus:border-cyan-500 focus:outline-none"
          />
        </label>
      </div>

      {/* 防重复计算提示 */}
      {duplicateArchive && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
          <div className="flex items-center gap-2">
            <AlertCircle className="h-4 w-4 shrink-0 text-amber-400" />
            <span>
              已存在相同配置的评估记录：
              <b className="ml-1 text-amber-100">
                {duplicateArchive.kind === 'study'
                  ? duplicateArchive.study.name
                  : duplicateArchive.evalItem.systemName}
              </b>
            </span>
          </div>
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => {
                if (duplicateArchive.kind === 'study') {
                  onViewExistingStudy(duplicateArchive.study.studyId);
                } else {
                  onViewExistingSingle(duplicateArchive.evalItem);
                }
              }}
              className="rounded-md border border-amber-400/50 bg-amber-500/20 px-2.5 py-1 text-[11px] font-medium text-amber-100 hover:bg-amber-500/30 cursor-pointer"
            >
              直接查看旧结果
            </button>
            <label className="flex cursor-pointer items-center gap-1.5 text-[11px] text-slate-200">
              <input
                type="checkbox"
                checked={forceRefresh}
                onChange={(e) => setForceRefresh(e.target.checked)}
              />
              强制重新计算
            </label>
          </div>
        </div>
      )}

      {/* 底部提交栏 */}
      <div className="flex items-center justify-end gap-2 border-t border-slate-800 pt-2.5">
        <button
          type="button"
          onClick={onCancel}
          className="h-8 rounded-lg border border-slate-700 bg-slate-950 px-3 text-xs text-slate-300 hover:border-slate-500 cursor-pointer"
        >
          取消
        </button>
        <button
          type="button"
          disabled={evaluating || totalSelectedRuns === 0 || hasEmptySelectedGroup}
          onClick={() =>
            void onStartEvaluation({
              selectedGroups,
              systemId,
              targetSide,
              taskName: taskName.trim() || autoGeneratedName || '新建评估任务',
              forceRefresh,
            })
          }
          className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-cyan-500 px-4 text-xs font-semibold text-slate-950 hover:bg-cyan-400 disabled:opacity-45 cursor-pointer"
        >
          {evaluating ? (
            <RefreshCw className="h-3.5 w-3.5 animate-spin" />
          ) : (
            <Play className="h-3.5 w-3.5 fill-current" />
          )}
          <span>
            {evaluating
              ? '执行中...'
              : modeTitle === '基于当前配置调整并重跑'
                ? '重新评估'
                : '开始评估'}
          </span>
        </button>
      </div>
    </section>
  );
}
