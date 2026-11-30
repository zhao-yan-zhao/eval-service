/**
 * V4 蒙特卡洛多方案统计检验与对比分析引擎 (mc-statistics.ts)
 *
 * 严格遵循 Fail-Closed 原则：空样本或非有限数值返回 null，不伪造统计显著性。
 * 内置纯 TypeScript 实现的：
 *  - 描述统计（均值、样本标准差、标准误、中位数、Q1/Q3、极值、Student-t 95% 置信区间）
 *  - Welch's t-test（不等方差双样本双尾检验，基于正则化不完全 Beta 函数精确计算 p 值）
 *  - Mann-Whitney U 检验（含结值 tie 修正）
 *  - Cohen's d 效应量（pooled SD）
 *  - 帕累托最优前沿计算（Pareto Frontier）
 */

export type SignificanceLabel = '***' | '**' | '*' | 'n.s.';

export interface DescriptiveStats {
  n: number;
  mean: number;
  std: number;
  se: number;
  median: number;
  q1: number;
  q3: number;
  min: number;
  max: number;
  ci95: [number, number];
}

export interface WelchTTestResult {
  tStat: number;
  df: number;
  pValue: number;
  sigLabel: SignificanceLabel;
}

export interface MannWhitneyResult {
  uStat: number;
  zStat: number;
  pValue: number;
  sigLabel: SignificanceLabel;
}

export interface CohensDResult {
  d: number;
  magnitude: 'negligible' | 'small' | 'medium' | 'large';
}

export interface ParetoPointInput {
  id: string;
  label: string;
  x: number;
  y: number;
}

export interface ParetoPointOutput extends ParetoPointInput {
  isParetoOptimal: boolean;
  dominatedBy: string[];
}

function roundTo(val: number, digits = 4): number {
  const f = 10 ** digits;
  return Math.round(val * f) / f;
}

function filterFinite(values: number[]): number[] {
  return values.filter((v) => typeof v === 'number' && Number.isFinite(v));
}

export function pValueToSigLabel(p: number): SignificanceLabel {
  if (!Number.isFinite(p)) return 'n.s.';
  if (p < 0.001) return '***';
  if (p < 0.01) return '**';
  if (p < 0.05) return '*';
  return 'n.s.';
}

// Lanczos approximation for ln(Gamma(z))
function logGamma(z: number): number {
  const g = 7;
  const p = [
    0.99999999999980993,
    676.5203681218851,
    -1259.1392167224028,
    771.32342877765313,
    -176.61502916214059,
    12.507343278686905,
    -0.13857109526572012,
    9.9843695780195716e-6,
    1.5056327351493116e-7,
  ];
  if (z < 0.5) {
    return Math.log(Math.PI / Math.sin(Math.PI * z)) - logGamma(1 - z);
  }
  const zm1 = z - 1;
  let x = p[0]!;
  for (let i = 1; i < g + 2; i += 1) {
    x += p[i]! / (zm1 + i);
  }
  const t = zm1 + g + 0.5;
  return 0.5 * Math.log(2 * Math.PI) + (zm1 + 0.5) * Math.log(t) - t + Math.log(x);
}

function betacf(a: number, b: number, x: number): number {
  const MAXIT = 200;
  const EPS = 3e-12;
  const FPMIN = 1e-30;
  const qab = a + b;
  const qap = a + 1;
  const qam = a - 1;
  let c = 1;
  let d = 1 - (qab * x) / qap;
  if (Math.abs(d) < FPMIN) d = FPMIN;
  d = 1 / d;
  let h = d;
  for (let m = 1; m <= MAXIT; m += 1) {
    const m2 = 2 * m;
    let aa = (m * (b - m) * x) / ((qam + m2) * (a + m2));
    d = 1 + aa * d;
    if (Math.abs(d) < FPMIN) d = FPMIN;
    c = 1 + aa / c;
    if (Math.abs(c) < FPMIN) c = FPMIN;
    d = 1 / d;
    h *= d * c;
    aa = (-(a + m) * (qab + m) * x) / ((a + m2) * (qap + m2));
    d = 1 + aa * d;
    if (Math.abs(d) < FPMIN) d = FPMIN;
    c = 1 + aa / c;
    if (Math.abs(c) < FPMIN) c = FPMIN;
    d = 1 / d;
    const del = d * c;
    h *= del;
    if (Math.abs(del - 1) < EPS) break;
  }
  return h;
}

/** Regularized incomplete beta function I_x(a, b) */
export function betaInc(a: number, b: number, x: number): number {
  if (x <= 0) return 0;
  if (x >= 1) return 1;
  const bt = Math.exp(logGamma(a + b) - logGamma(a) - logGamma(b) + a * Math.log(x) + b * Math.log(1 - x));
  if (x < (a + 1) / (a + b + 2)) {
    return (bt * betacf(a, b, x)) / a;
  }
  return 1 - (bt * betacf(b, a, 1 - x)) / b;
}

/** Two-tailed p-value from Student-t distribution */
export function studentTTwoTailedP(tAbs: number, df: number): number {
  if (!Number.isFinite(tAbs) || !Number.isFinite(df) || df <= 0) return 1;
  if (tAbs === 0) return 1;
  const x = df / (df + tAbs * tAbs);
  return Math.max(0, Math.min(1, betaInc(df / 2, 0.5, x)));
}

/** Inverse Student-t critical value for two-tailed alpha=0.05 via bisection */
function tCritical95(df: number): number {
  if (df <= 1) return 12.7062;
  if (df >= 1000) return 1.96;
  let lo = 1.9;
  let hi = 13.0;
  for (let i = 0; i < 40; i += 1) {
    const mid = (lo + hi) / 2;
    const p = studentTTwoTailedP(mid, df);
    if (p > 0.05) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}

/** Standard normal two-tailed p-value via Abramowitz & Stegun erfc approximation */
function normalTwoTailedP(zAbs: number): number {
  const x = Math.abs(zAbs) / Math.SQRT2;
  const t = 1 / (1 + 0.3275911 * x);
  const poly =
    (((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t);
  const erfcVal = poly * Math.exp(-x * x);
  return Math.max(0, Math.min(1, erfcVal));
}

function quantileSorted(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  if (sorted.length === 1) return sorted[0]!;
  const idx = (sorted.length - 1) * p;
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  const frac = idx - lo;
  return sorted[lo]! * (1 - frac) + sorted[hi]! * frac;
}

export function computeDescriptiveStats(rawValues: number[]): DescriptiveStats | null {
  const values = filterFinite(rawValues);
  const n = values.length;
  if (n === 0) return null;

  const sorted = [...values].sort((a, b) => a - b);
  const sum = values.reduce((acc, v) => acc + v, 0);
  const mean = sum / n;
  let variance = 0;
  if (n > 1) {
    let sq = 0;
    for (const v of values) {
      sq += (v - mean) ** 2;
    }
    variance = sq / (n - 1);
  }
  const std = Math.sqrt(variance);
  const se = n > 0 ? std / Math.sqrt(n) : 0;
  const tCrit = n > 1 ? tCritical95(n - 1) : 0;
  const halfWidth = tCrit * se;

  return {
    n,
    mean: roundTo(mean, 4),
    std: roundTo(std, 4),
    se: roundTo(se, 4),
    median: roundTo(quantileSorted(sorted, 0.5), 4),
    q1: roundTo(quantileSorted(sorted, 0.25), 4),
    q3: roundTo(quantileSorted(sorted, 0.75), 4),
    min: roundTo(sorted[0]!, 4),
    max: roundTo(sorted[n - 1]!, 4),
    ci95: [roundTo(mean - halfWidth, 4), roundTo(mean + halfWidth, 4)],
  };
}

export function welchTTest(rawA: number[], rawB: number[]): WelchTTestResult | null {
  const a = filterFinite(rawA);
  const b = filterFinite(rawB);
  if (a.length < 2 || b.length < 2) return null;

  const n1 = a.length;
  const n2 = b.length;
  const m1 = a.reduce((s, v) => s + v, 0) / n1;
  const m2 = b.reduce((s, v) => s + v, 0) / n2;
  const v1 = a.reduce((s, v) => s + (v - m1) ** 2, 0) / (n1 - 1);
  const v2 = b.reduce((s, v) => s + (v - m2) ** 2, 0) / (n2 - 1);

  const se2 = v1 / n1 + v2 / n2;
  if (se2 <= 1e-18) {
    const identical = Math.abs(m2 - m1) <= 1e-12;
    return {
      tStat: identical ? 0 : m2 > m1 ? 999 : -999,
      df: n1 + n2 - 2,
      pValue: identical ? 1 : 0,
      sigLabel: identical ? 'n.s.' : '***',
    };
  }

  const tStat = (m2 - m1) / Math.sqrt(se2);
  const num = se2 * se2;
  const den = (v1 / n1) ** 2 / (n1 - 1) + (v2 / n2) ** 2 / (n2 - 1);
  const df = den > 0 ? num / den : n1 + n2 - 2;
  const pValue = studentTTwoTailedP(Math.abs(tStat), df);

  return {
    tStat: roundTo(tStat, 4),
    df: roundTo(df, 2),
    pValue: roundTo(pValue, 6),
    sigLabel: pValueToSigLabel(pValue),
  };
}

export function mannWhitneyU(rawA: number[], rawB: number[]): MannWhitneyResult | null {
  const a = filterFinite(rawA);
  const b = filterFinite(rawB);
  if (a.length < 1 || b.length < 1) return null;

  const n1 = a.length;
  const n2 = b.length;
  const combined = [
    ...a.map((v) => ({ v, grp: 0 })),
    ...b.map((v) => ({ v, grp: 1 })),
  ].sort((x, y) => x.v - y.v);

  let rankSumA = 0;
  let tieCorrection = 0;
  let i = 0;
  while (i < combined.length) {
    let j = i;
    while (j + 1 < combined.length && combined[j + 1]!.v === combined[i]!.v) {
      j += 1;
    }
    const count = j - i + 1;
    const avgRank = (i + 1 + (j + 1)) / 2;
    for (let k = i; k <= j; k += 1) {
      if (combined[k]!.grp === 0) rankSumA += avgRank;
    }
    if (count > 1) {
      tieCorrection += count ** 3 - count;
    }
    i = j + 1;
  }

  const u1 = rankSumA - (n1 * (n1 + 1)) / 2;
  const u2 = n1 * n2 - u1;
  const uStat = Math.min(u1, u2);

  const N = n1 + n2;
  const mu = (n1 * n2) / 2;
  const varU = ((n1 * n2) / 12) * (N + 1 - tieCorrection / (N * (N - 1) || 1));
  if (varU <= 1e-18) {
    return { uStat: roundTo(uStat, 2), zStat: 0, pValue: 1, sigLabel: 'n.s.' };
  }
  const zStat = (u1 - mu) / Math.sqrt(varU);
  const pValue = normalTwoTailedP(Math.abs(zStat));

  return {
    uStat: roundTo(uStat, 2),
    zStat: roundTo(zStat, 4),
    pValue: roundTo(pValue, 6),
    sigLabel: pValueToSigLabel(pValue),
  };
}

export function cohensD(rawA: number[], rawB: number[]): CohensDResult | null {
  const a = filterFinite(rawA);
  const b = filterFinite(rawB);
  if (a.length < 2 || b.length < 2) return null;

  const n1 = a.length;
  const n2 = b.length;
  const m1 = a.reduce((s, v) => s + v, 0) / n1;
  const m2 = b.reduce((s, v) => s + v, 0) / n2;
  const v1 = a.reduce((s, v) => s + (v - m1) ** 2, 0) / (n1 - 1);
  const v2 = b.reduce((s, v) => s + (v - m2) ** 2, 0) / (n2 - 1);
  const pooledVar = ((n1 - 1) * v1 + (n2 - 1) * v2) / (n1 + n2 - 2);
  const pooledSd = Math.sqrt(Math.max(0, pooledVar));

  if (pooledSd <= 1e-12) {
    return { d: 0, magnitude: 'negligible' };
  }
  const d = (m2 - m1) / pooledSd;
  const absD = Math.abs(d);
  let magnitude: CohensDResult['magnitude'] = 'negligible';
  if (absD >= 0.8) magnitude = 'large';
  else if (absD >= 0.5) magnitude = 'medium';
  else if (absD >= 0.2) magnitude = 'small';

  return { d: roundTo(d, 4), magnitude };
}

export function computeParetoFrontier(
  points: ParetoPointInput[],
  opts: { xHigherIsBetter: boolean; yHigherIsBetter: boolean },
): ParetoPointOutput[] {
  return points.map((pt) => {
    const dominatedBy: string[] = [];
    for (const other of points) {
      if (other.id === pt.id) continue;
      const xBetterOrEq = opts.xHigherIsBetter ? other.x >= pt.x : other.x <= pt.x;
      const yBetterOrEq = opts.yHigherIsBetter ? other.y >= pt.y : other.y <= pt.y;
      const xStrictlyBetter = opts.xHigherIsBetter ? other.x > pt.x : other.x < pt.x;
      const yStrictlyBetter = opts.yHigherIsBetter ? other.y > pt.y : other.y < pt.y;
      if (xBetterOrEq && yBetterOrEq && (xStrictlyBetter || yStrictlyBetter)) {
        dominatedBy.push(other.id);
      }
    }
    return {
      ...pt,
      isParetoOptimal: dominatedBy.length === 0,
      dominatedBy,
    };
  });
}

// ──────────────────── Study 多方案对比汇总构造器 ────────────────────

export interface StudyCaseMeta {
  caseId: string;
  caseName: string;
  factorTag?: string;
  dirPath: string;
  csvDir: string;
  isBaseline?: boolean;
}

export interface StudyRunNodeValue {
  nodeId: string;
  label: string;
  nodeType: 'root' | 'domain' | 'effect' | 'metric';
  depth: number;
  parentId?: string;
  weight?: number | null;
  isObjectiveMetric?: boolean;
  score: number | null;
  rawValue?: number | null;
  unit?: string;
}

export interface StudyRunEvalInput {
  caseId: string;
  runId: string;
  mcRun: number;
  timelineId?: string;
  evalId?: string;
  status: 'done' | 'warning' | 'disqualified' | 'failed';
  overallScore: number | null;
  rawOverallScore: number | null;
  gateVerdict?: 'PASS' | 'WARNING' | 'DISQUALIFIED';
  errorMessage?: string;
  nodes: StudyRunNodeValue[];
}

export interface StudyOverviewCard {
  caseId: string;
  caseName: string;
  factorTag: string;
  isBaseline: boolean;
  totalRuns: number;
  completedRuns: number;
  failedRuns: number;
  disqualifiedCount: number;
  warningCount: number;
  stats: DescriptiveStats | null;
  deltaFromBaseline: number | null;
  welch: WelchTTestResult | null;
  mannWhitney: MannWhitneyResult | null;
  cohensD: CohensDResult | null;
  runPoints: Array<{
    runId: string;
    mcRun: number;
    timelineId?: string;
    evalId?: string;
    status: string;
    gateVerdict?: string;
    overallScore: number | null;
    rawOverallScore: number | null;
    nodeScores: Record<string, number | null>;
  }>;
}

export interface StudyDiffMatrixCell {
  stats: DescriptiveStats | null;
  delta: number | null;
  welch: WelchTTestResult | null;
  cohensD: CohensDResult | null;
  direction: 'better' | 'worse' | 'neutral' | 'na';
}

export interface StudyDiffMatrixRow {
  nodeId: string;
  label: string;
  nodeType: 'root' | 'domain' | 'effect' | 'metric';
  depth: number;
  parentId?: string;
  weight?: number | null;
  isObjectiveMetric?: boolean;
  unit?: string;
  cells: Record<string, StudyDiffMatrixCell>;
}

export interface StudyRadarDimension {
  nodeId: string;
  label: string;
  valuesByCase: Record<string, number | null>;
}

export interface StudyComparisonOutput {
  studyId: string;
  studyName: string;
  systemId: string;
  systemName: string;
  targetSide?: string;
  baselineCaseId: string;
  generatedAt: string;
  overviewCards: StudyOverviewCard[];
  diffMatrix: StudyDiffMatrixRow[];
  radarDimensions: StudyRadarDimension[];
  paretoAxes: Array<{ nodeId: string; label: string }>;
  paretoValuesByCase: Record<string, Record<string, number>>;
  markdownReport: string;
}

function extractNodeComparableValue(nd: StudyRunNodeValue | undefined): number | null {
  if (!nd) return null;
  if (typeof nd.score === 'number' && Number.isFinite(nd.score)) return nd.score;
  if (nd.nodeType === 'metric' && typeof nd.rawValue === 'number' && Number.isFinite(nd.rawValue)) {
    return nd.rawValue;
  }
  return null;
}

export function buildStudyComparison(params: {
  studyId: string;
  studyName: string;
  systemId: string;
  systemName: string;
  targetSide?: string;
  baselineCaseId: string;
  cases: StudyCaseMeta[];
  runEvals: StudyRunEvalInput[];
}): StudyComparisonOutput {
  const { studyId, studyName, systemId, systemName, targetSide, cases, runEvals } = params;
  const baselineCaseId =
    cases.find((c) => c.caseId === params.baselineCaseId)?.caseId ?? cases[0]?.caseId ?? '';

  const runsByCase = new Map<string, StudyRunEvalInput[]>();
  for (const c of cases) runsByCase.set(c.caseId, []);
  for (const r of runEvals) {
    const arr = runsByCase.get(r.caseId);
    if (arr) arr.push(r);
    else runsByCase.set(r.caseId, [r]);
  }

  // Ordered cases: baseline first, then others
  const orderedCases = [
    ...cases.filter((c) => c.caseId === baselineCaseId),
    ...cases.filter((c) => c.caseId !== baselineCaseId),
  ];

  const baselineRuns = runsByCase.get(baselineCaseId) ?? [];
  const baselineOverallScores = baselineRuns
    .map((r) => r.overallScore)
    .filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
  const baselineOverallStats = computeDescriptiveStats(baselineOverallScores);

  const overviewCards: StudyOverviewCard[] = orderedCases.map((c) => {
    const runs = (runsByCase.get(c.caseId) ?? []).slice().sort((a, b) => a.mcRun - b.mcRun);
    const isBase = c.caseId === baselineCaseId;
    const validScores = runs
      .map((r) => r.overallScore)
      .filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
    const stats = computeDescriptiveStats(validScores);
    const deltaFromBaseline =
      !isBase && stats && baselineOverallStats
        ? roundTo(stats.mean - baselineOverallStats.mean, 4)
        : isBase
          ? 0
          : null;

    return {
      caseId: c.caseId,
      caseName: c.caseName,
      factorTag: c.factorTag || (isBase ? '对照基线' : '变量方案'),
      isBaseline: isBase,
      totalRuns: runs.length,
      completedRuns: runs.filter((r) => r.status !== 'failed').length,
      failedRuns: runs.filter((r) => r.status === 'failed').length,
      disqualifiedCount: runs.filter((r) => r.gateVerdict === 'DISQUALIFIED' || r.status === 'disqualified').length,
      warningCount: runs.filter((r) => r.gateVerdict === 'WARNING' || r.status === 'warning').length,
      stats,
      deltaFromBaseline,
      welch: isBase ? null : welchTTest(baselineOverallScores, validScores),
      mannWhitney: isBase ? null : mannWhitneyU(baselineOverallScores, validScores),
      cohensD: isBase ? null : cohensD(baselineOverallScores, validScores),
      runPoints: runs.map((r) => {
        const nodeScores: Record<string, number | null> = {
          __overall__: r.overallScore,
        };
        for (const nd of r.nodes) {
          nodeScores[nd.nodeId] = extractNodeComparableValue(nd);
        }
        return {
          runId: r.runId,
          mcRun: r.mcRun,
          timelineId: r.timelineId,
          evalId: r.evalId,
          status: r.status,
          gateVerdict: r.gateVerdict,
          overallScore: r.overallScore,
          rawOverallScore: r.rawOverallScore,
          nodeScores,
        };
      }),
    };
  });

  // Collect node catalog preserving hierarchy order
  const nodeCatalog = new Map<
    string,
    {
      nodeId: string;
      label: string;
      nodeType: StudyRunNodeValue['nodeType'];
      depth: number;
      parentId?: string;
      weight?: number | null;
      isObjectiveMetric?: boolean;
      unit?: string;
    }
  >();
  nodeCatalog.set('__overall__', {
    nodeId: '__overall__',
    label: '体系综合效能得分',
    nodeType: 'root',
    depth: 0,
    weight: 1,
    isObjectiveMetric: false,
    unit: '分',
  });
  for (const r of runEvals) {
    for (const nd of r.nodes) {
      if (!nodeCatalog.has(nd.nodeId)) {
        nodeCatalog.set(nd.nodeId, {
          nodeId: nd.nodeId,
          label: nd.label,
          nodeType: nd.nodeType,
          depth: nd.depth,
          parentId: nd.parentId,
          weight: nd.weight ?? null,
          isObjectiveMetric: nd.isObjectiveMetric ?? nd.nodeType === 'metric',
          unit: nd.unit,
        });
      }
    }
  }

  const diffMatrix: StudyDiffMatrixRow[] = [];
  for (const meta of nodeCatalog.values()) {
    const baseValues = baselineRuns
      .map((r) =>
        meta.nodeId === '__overall__'
          ? r.overallScore
          : extractNodeComparableValue(r.nodes.find((n) => n.nodeId === meta.nodeId)),
      )
      .filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
    const baseStats = computeDescriptiveStats(baseValues);

    const cells: Record<string, StudyDiffMatrixCell> = {};
    for (const c of orderedCases) {
      const isBase = c.caseId === baselineCaseId;
      const runs = runsByCase.get(c.caseId) ?? [];
      const vals = runs
        .map((r) =>
          meta.nodeId === '__overall__'
            ? r.overallScore
            : extractNodeComparableValue(r.nodes.find((n) => n.nodeId === meta.nodeId)),
        )
        .filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
      const stats = computeDescriptiveStats(vals);
      const delta = !isBase && stats && baseStats ? roundTo(stats.mean - baseStats.mean, 4) : isBase ? 0 : null;
      const welch = isBase ? null : welchTTest(baseValues, vals);
      const cd = isBase ? null : cohensD(baseValues, vals);
      let direction: StudyDiffMatrixCell['direction'] = 'na';
      if (stats) {
        if (isBase || delta === null) {
          direction = 'neutral';
        } else if (welch && welch.pValue < 0.05) {
          direction = delta > 0 ? 'better' : delta < 0 ? 'worse' : 'neutral';
        } else if (Math.abs(delta) > 0.01 && !welch) {
          direction = delta > 0 ? 'better' : 'worse';
        } else {
          direction = 'neutral';
        }
      }
      cells[c.caseId] = { stats, delta, welch, cohensD: cd, direction };
    }

    diffMatrix.push({
      nodeId: meta.nodeId,
      label: meta.label,
      nodeType: meta.nodeType,
      depth: meta.depth,
      parentId: meta.parentId,
      weight: meta.weight ?? null,
      isObjectiveMetric: meta.isObjectiveMetric ?? meta.nodeType === 'metric',
      unit: meta.unit,
      cells,
    });
  }

  // Radar dimensions: domain rows (or fallback to effect rows)
  let radarRows = diffMatrix.filter((r) => r.nodeType === 'domain');
  if (radarRows.length < 3) {
    radarRows = diffMatrix.filter((r) => r.nodeType === 'effect').slice(0, 8);
  }
  const radarDimensions: StudyRadarDimension[] = radarRows.map((row) => {
    const valuesByCase: Record<string, number | null> = {};
    for (const c of orderedCases) {
      valuesByCase[c.caseId] = row.cells[c.caseId]?.stats?.mean ?? null;
    }
    return { nodeId: row.nodeId, label: row.label, valuesByCase };
  });

  // Pareto axes & values
  const paretoAxes = diffMatrix
    .filter((r) => r.nodeType === 'root' || r.nodeType === 'domain' || r.nodeType === 'effect')
    .map((r) => ({ nodeId: r.nodeId, label: r.label }));
  const paretoValuesByCase: Record<string, Record<string, number>> = {};
  for (const c of orderedCases) {
    const map: Record<string, number> = {};
    for (const ax of paretoAxes) {
      const row = diffMatrix.find((r) => r.nodeId === ax.nodeId);
      const mean = row?.cells[c.caseId]?.stats?.mean;
      if (typeof mean === 'number' && Number.isFinite(mean)) {
        map[ax.nodeId] = mean;
      }
    }
    paretoValuesByCase[c.caseId] = map;
  }

  // Markdown Report
  const mdLines: string[] = [
    `# 多方案蒙特卡洛对比评估报告：${studyName}`,
    '',
    `- **评估体系**：${systemName} (\`${systemId}\`)`,
    `- **评估视角**：${targetSide || '全阵营'}`,
    `- **生成时间**：${new Date().toISOString()}`,
    '',
    '## 一、 方案总览与统计显著性检验',
    '',
    '| 方案名称 | 角色/标签 | 有效局数 | 均值 ± 标准差 | 95% 置信区间 | 相对基线 Δ | Welch p 值 (显著性) | Cohen\'s d | 红线触发 |',
    '| :--- | :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: |',
  ];

  for (const card of overviewCards) {
    const meanStr = card.stats ? `${card.stats.mean.toFixed(2)} ± ${card.stats.std.toFixed(2)}` : 'N/A';
    const ciStr = card.stats ? `[${card.stats.ci95[0].toFixed(2)}, ${card.stats.ci95[1].toFixed(2)}]` : 'N/A';
    const deltaStr = card.isBaseline
      ? '基线'
      : card.deltaFromBaseline !== null
        ? `${card.deltaFromBaseline >= 0 ? '+' : ''}${card.deltaFromBaseline.toFixed(2)}`
        : 'N/A';
    const pStr = card.isBaseline
      ? '-'
      : card.welch
        ? `${card.welch.pValue.toFixed(4)} (${card.welch.sigLabel})`
        : '样本不足';
    const dStr = card.isBaseline ? '-' : card.cohensD ? `${card.cohensD.d.toFixed(2)} (${card.cohensD.magnitude})` : '-';
    mdLines.push(
      `| ${card.caseName} | ${card.factorTag} | ${card.completedRuns}/${card.totalRuns} | ${meanStr} | ${ciStr} | ${deltaStr} | ${pStr} | ${dStr} | ${card.disqualifiedCount}/${card.totalRuns} |`,
    );
  }

  mdLines.push('', '## 二、 分层指标差分矩阵（仅列显著变化项与顶层维度）', '');
  const headerCols = orderedCases.map((c) => c.caseName).join(' | ');
  const sepCols = orderedCases.map(() => ':---:').join(' | ');
  mdLines.push(`| 层级/指标 | ${headerCols} |`, `| :--- | ${sepCols} |`);
  for (const row of diffMatrix) {
    if (row.depth > 2) continue;
    const prefix = row.depth === 0 ? '**' : row.depth === 1 ? '▸ ' : '  · ';
    const suffix = row.depth === 0 ? '**' : '';
    const vals = orderedCases.map((c) => {
      const cell = row.cells[c.caseId];
      if (!cell?.stats) return 'N/A';
      if (c.caseId === baselineCaseId) return `${cell.stats.mean.toFixed(2)}±${cell.stats.std.toFixed(2)}`;
      const dStr = cell.delta !== null ? `${cell.delta >= 0 ? '+' : ''}${cell.delta.toFixed(2)}` : '';
      const sig = cell.welch ? ` ${cell.welch.sigLabel}` : '';
      return `${cell.stats.mean.toFixed(2)} (${dStr}${sig})`;
    });
    mdLines.push(`| ${prefix}${row.label}${suffix} | ${vals.join(' | ')} |`);
  }

  return {
    studyId,
    studyName,
    systemId,
    systemName,
    targetSide,
    baselineCaseId,
    generatedAt: new Date().toISOString(),
    overviewCards,
    diffMatrix,
    radarDimensions,
    paretoAxes,
    paretoValuesByCase,
    markdownReport: mdLines.join('\n'),
  };
}
