import {
  Check,
  GitCompare,
  Layers,
  Pencil,
  Trash2,
  X,
} from 'lucide-react';
import { useMemo, useState } from 'react';
import type { EvaluationSystemDag } from '../../../core/types.ts';
import type { StoredRunSummary, StoredV4EvalSummary } from '../../api.ts';

export interface SavedStudySummary {
  studyId: string;
  name: string;
  systemId: string;
  systemName?: string;
  targetSide?: string;
  baselineCaseId: string;
  caseCount: number;
  status: string;
  createdAt: string;
  updatedAt: string;
}

type ArchiveFilter = 'all' | 'study' | 'single';

interface CockpitArchiveSidebarProps {
  open: boolean;
  onClose?: () => void;
  studies: SavedStudySummary[];
  singleEvals: StoredV4EvalSummary[];
  runs: StoredRunSummary[];
  systems: EvaluationSystemDag[];
  activeArchiveKey: string;
  onSelectStudy: (studyId: string) => void;
  onSelectSingleEval: (evalItem: StoredV4EvalSummary) => void;
  onRenameStudy: (studyId: string, newName: string) => Promise<void>;
  onDeleteStudy: (studyId: string) => Promise<void>;
  onDeleteSingleEval: (evalId: string) => Promise<void>;
  onOpenNewEval?: () => void;
}

function formatShortTime(iso?: string): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const mi = String(d.getMinutes()).padStart(2, '0');
  return `${mm}-${dd} ${hh}:${mi}`;
}

function sideLabel(side?: string): string {
  if (!side || side === 'ALL') return '红蓝双方';
  return side;
}

export function CockpitArchiveSidebar({
  open,
  onClose,
  studies,
  singleEvals,
  runs,
  systems,
  activeArchiveKey,
  onSelectStudy,
  onSelectSingleEval,
  onRenameStudy,
  onDeleteStudy,
  onDeleteSingleEval,
}: CockpitArchiveSidebarProps) {
  const [filter, setFilter] = useState<ArchiveFilter>('all');
  const [editingStudyId, setEditingStudyId] = useState<string | null>(null);
  const [draftName, setDraftName] = useState('');
  const [busyId, setBusyId] = useState<string | null>(null);

  const visibleSingleEvals = useMemo(
    () => singleEvals.filter((ev) => !ev.runId.startsWith('study_')),
    [singleEvals],
  );

  const mergedItems = useMemo(() => {
    const items: Array<
      | { kind: 'study'; sortAt: string; study: SavedStudySummary }
      | { kind: 'single'; sortAt: string; evalItem: StoredV4EvalSummary }
    > = [];
    if (filter === 'all' || filter === 'study') {
      for (const st of studies) {
        items.push({ kind: 'study', sortAt: st.updatedAt || st.createdAt, study: st });
      }
    }
    if (filter === 'all' || filter === 'single') {
      for (const ev of visibleSingleEvals) {
        items.push({ kind: 'single', sortAt: ev.createdAt, evalItem: ev });
      }
    }
    items.sort((a, b) => (b.sortAt || '').localeCompare(a.sortAt || ''));
    return items;
  }, [filter, studies, visibleSingleEvals]);

  if (!open) return null;

  const commitRename = async (studyId: string) => {
    const trimmed = draftName.trim();
    setEditingStudyId(null);
    if (!trimmed) return;
    setBusyId(studyId);
    try {
      await onRenameStudy(studyId, trimmed);
    } finally {
      setBusyId(null);
    }
  };

  return (
    <aside
      aria-label="评估档案列表"
      className="flex w-full shrink-0 flex-col rounded-xl border border-slate-800 bg-slate-900/90 lg:w-[272px] lg:max-h-[calc(100vh-140px)] lg:sticky lg:top-3"
    >
      {/* 头部：仅展示标题与计数（新建入口统一收口于主工作区右上角） */}
      <div className="flex items-center justify-between border-b border-slate-800 px-3 py-2.5">
        <div className="flex items-center gap-1.5">
          <span className="text-xs font-semibold text-slate-100">评估记录</span>
          <span className="rounded bg-slate-800 px-1.5 py-0.5 font-mono text-[10px] text-slate-400">
            {studies.length + visibleSingleEvals.length}
          </span>
        </div>
        {onClose && (
          <button
            type="button"
            onClick={onClose}
            title="收起侧边栏"
            className="rounded p-1 text-slate-400 hover:text-slate-200 lg:hidden cursor-pointer"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        )}
      </div>

      {/* 过滤切页 */}
      <div className="grid grid-cols-3 gap-1 border-b border-slate-800/80 bg-slate-950/60 p-1.5 text-[11px]">
        {(
          [
            { key: 'all', label: '全部' },
            { key: 'study', label: `多方案&MC (${studies.length})` },
            { key: 'single', label: `单局 (${visibleSingleEvals.length})` },
          ] as const
        ).map((tab) => (
          <button
            key={tab.key}
            type="button"
            onClick={() => setFilter(tab.key)}
            className={`rounded-md px-1.5 py-1 font-medium transition cursor-pointer ${
              filter === tab.key
                ? 'bg-slate-800 text-slate-100'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {/* 档案卡片流 */}
      <div className="flex-1 space-y-1.5 overflow-y-auto p-2">
        {mergedItems.length === 0 ? (
          <div className="rounded-lg border border-dashed border-slate-800 px-3 py-6 text-center text-[11px] text-slate-500">
            暂无评估记录，点击右上角「新建评估」开始。
          </div>
        ) : (
          mergedItems.map((entry) => {
            if (entry.kind === 'study') {
              const st = entry.study;
              const key = `study:${st.studyId}`;
              const isActive = activeArchiveKey === key;
              const isEditing = editingStudyId === st.studyId;
              const sysName =
                st.systemName ||
                systems.find((s) => s.systemId === st.systemId)?.name ||
                st.systemId;
              const typeBadge =
                st.caseCount >= 2 ? `${st.caseCount}方案对照` : 'MC稳定性';

              return (
                <div
                  key={key}
                  onClick={() => {
                    if (!isEditing) onSelectStudy(st.studyId);
                  }}
                  className={`group cursor-pointer rounded-lg border p-2.5 transition ${
                    isActive
                      ? 'border-cyan-500/60 bg-cyan-950/25'
                      : 'border-slate-800/80 bg-slate-950/50 hover:border-slate-700'
                  }`}
                >
                  <div className="flex items-start justify-between gap-1.5">
                    {isEditing ? (
                      <div
                        className="flex flex-1 items-center gap-1"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <input
                          autoFocus
                          aria-label="重命名评估记录"
                          value={draftName}
                          onChange={(e) => setDraftName(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') void commitRename(st.studyId);
                            if (e.key === 'Escape') setEditingStudyId(null);
                          }}
                          onBlur={() => void commitRename(st.studyId)}
                          className="w-full rounded border border-cyan-500/60 bg-slate-900 px-1.5 py-0.5 text-xs text-slate-100 focus:outline-none"
                        />
                        <button
                          type="button"
                          onClick={() => void commitRename(st.studyId)}
                          className="rounded p-0.5 text-emerald-300 hover:bg-slate-800 cursor-pointer"
                          title="保存名称"
                        >
                          <Check className="h-3 w-3" />
                        </button>
                      </div>
                    ) : (
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5">
                          <GitCompare className="h-3 w-3 shrink-0 text-cyan-400" />
                          <span className="truncate text-xs font-medium text-slate-100" title={st.name}>
                            {st.name}
                          </span>
                        </div>
                      </div>
                    )}

                    {!isEditing && (
                      <div
                        className="flex shrink-0 items-center gap-0.5 opacity-0 transition group-hover:opacity-100"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <button
                          type="button"
                          disabled={busyId === st.studyId}
                          aria-label={`重命名记录 ${st.name}`}
                          title="重命名"
                          onClick={() => {
                            setEditingStudyId(st.studyId);
                            setDraftName(st.name);
                          }}
                          className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-slate-100 cursor-pointer"
                        >
                          <Pencil className="h-3 w-3" />
                        </button>
                        <button
                          type="button"
                          disabled={busyId === st.studyId}
                          aria-label={`删除记录 ${st.name}`}
                          title="删除记录"
                          onClick={async () => {
                            setBusyId(st.studyId);
                            try {
                              await onDeleteStudy(st.studyId);
                            } finally {
                              setBusyId(null);
                            }
                          }}
                          className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-rose-400 cursor-pointer"
                        >
                          <Trash2 className="h-3 w-3" />
                        </button>
                      </div>
                    )}
                  </div>

                  <div className="mt-1.5 flex flex-wrap items-center gap-1 text-[10px]">
                    <span className="rounded bg-slate-800 px-1.5 py-0.5 text-cyan-300">
                      {typeBadge}
                    </span>
                    <span className="rounded bg-slate-800/80 px-1.5 py-0.5 text-slate-300">
                      {sideLabel(st.targetSide)}
                    </span>
                    <span className="ml-auto font-mono text-slate-500">
                      {formatShortTime(st.updatedAt || st.createdAt)}
                    </span>
                  </div>
                  <div className="mt-1 truncate text-[10px] text-slate-400" title={sysName}>
                    {sysName}
                  </div>
                </div>
              );
            }

            const ev = entry.evalItem;
            const key = `single:${ev.evalId}`;
            const isActive = activeArchiveKey === key;
            const runMeta = runs.find((r) => r.runId === ev.runId);
            const runLabel = runMeta?.scenarioName || ev.runId;
            const isMissing = ev.availableWeightRatio === 0 && ev.overallScore === null;

            return (
              <div
                key={key}
                onClick={() => onSelectSingleEval(ev)}
                className={`group cursor-pointer rounded-lg border p-2.5 transition ${
                  isActive
                    ? 'border-cyan-500/60 bg-cyan-950/25'
                    : 'border-slate-800/80 bg-slate-950/50 hover:border-slate-700'
                }`}
              >
                <div className="flex items-start justify-between gap-1.5">
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5">
                      <Layers className="h-3 w-3 shrink-0 text-emerald-400" />
                      <span className="truncate text-xs font-medium text-slate-100" title={runLabel}>
                        {runLabel}
                      </span>
                    </div>
                  </div>
                  <button
                    type="button"
                    disabled={busyId === ev.evalId}
                    aria-label={`删除评估 ${ev.evalId}`}
                    title="删除评估记录"
                    onClick={async (e) => {
                      e.stopPropagation();
                      setBusyId(ev.evalId);
                      try {
                        await onDeleteSingleEval(ev.evalId);
                      } finally {
                        setBusyId(null);
                      }
                    }}
                    className="shrink-0 rounded p-1 text-slate-400 opacity-0 transition hover:bg-slate-800 hover:text-rose-400 group-hover:opacity-100 cursor-pointer"
                  >
                    <Trash2 className="h-3 w-3" />
                  </button>
                </div>

                <div className="mt-1.5 flex flex-wrap items-center gap-1 text-[10px]">
                  <span className="rounded bg-slate-800 px-1.5 py-0.5 text-emerald-300">
                    单局
                  </span>
                  <span
                    className={`rounded px-1.5 py-0.5 font-mono ${
                      isMissing
                        ? 'bg-amber-500/15 text-amber-300'
                        : 'bg-slate-800/80 text-slate-200'
                    }`}
                  >
                    {isMissing || ev.overallScore === null
                      ? '缺数'
                      : `${ev.overallScore.toFixed(1)}分`}
                  </span>
                  <span className="ml-auto font-mono text-slate-500">
                    {formatShortTime(ev.createdAt)}
                  </span>
                </div>
                <div className="mt-1 truncate text-[10px] text-slate-400" title={ev.systemName}>
                  {ev.systemName}
                </div>
              </div>
            );
          })
        )}
      </div>
    </aside>
  );
}
