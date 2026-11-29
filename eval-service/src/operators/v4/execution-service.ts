/**
 * F1 V4 统一算子执行门面 (V4OperatorExecutionService)
 *
 * 核心职责：
 * 1. 单一真相源：每次执行动态从 V4OperatorStore 读取最新算子定义，用户新建自定义算子或编辑内置算子立即生效；
 * 2. 进程池复用：维护常驻共享 PythonWorkerPool（支持 poolSize 并发配置），彻底消除冷启动；
 * 3. 缓存协同：共享 DagNodeCache，结合 specVersionHash 与 targetTimelineId/mcRun 切片指纹自动隔离与精准失效。
 */

import type { V4StoredOperator } from '../../adapters/sqlite-store.ts';
import type { OperatorNodeExecutionResult } from '../../core/types.ts';
import { DagNodeCache } from '../../engine/dag-executor.ts';
import {
  PythonWorkerPool,
  type PythonWorkerPoolStats,
  createPythonWorkerPool,
} from '../../engine/python-worker.ts';
import type { V4OperatorFilter, V4OperatorStore } from './store.ts';
import {
  type V4OperatorDagRunResult,
  type V4OperatorRunContext,
  type V4OperatorSpecLike,
  runV4Operator,
  runV4OperatorDag,
} from './v4-operator-runner.ts';

export interface V4OperatorExecutionServiceOptions {
  operatorStore: V4OperatorStore;
  cache?: DagNodeCache;
  pythonPool?: PythonWorkerPool;
  poolSize?: number;
  timeoutMs?: number;
}

export class V4OperatorExecutionService {
  private readonly operatorStore: V4OperatorStore;
  private readonly cache: DagNodeCache;
  private readonly externalPool?: PythonWorkerPool;
  private readonly poolSize: number;
  private readonly defaultTimeoutMs?: number;
  private ownedPools: PythonWorkerPool[] = [];
  private disposed = false;

  constructor(options: V4OperatorExecutionServiceOptions) {
    this.operatorStore = options.operatorStore;
    this.cache = options.cache ?? new DagNodeCache();
    this.externalPool = options.pythonPool;
    this.poolSize =
      typeof options.poolSize === 'number' && Number.isFinite(options.poolSize)
        ? Math.max(1, Math.trunc(options.poolSize))
        : 1;
    this.defaultTimeoutMs = options.timeoutMs;
  }

  public hasOperator(id: string): boolean {
    return this.operatorStore.get(id) !== null;
  }

  public getSpec(id: string): V4OperatorSpecLike | undefined {
    return this.operatorStore.get(id) ?? undefined;
  }

  public listSpecs(filter?: V4OperatorFilter): V4StoredOperator[] {
    return this.operatorStore.list(filter);
  }

  public getCache(): DagNodeCache {
    return this.cache;
  }

  public getPoolStats(): PythonWorkerPoolStats[] {
    if (this.externalPool) {
      return [this.externalPool.getStats()];
    }
    return this.ownedPools.map((pool) => pool.getStats());
  }

  private acquirePool(timeoutMs?: number): PythonWorkerPool {
    if (this.disposed) {
      throw new Error('V4OperatorExecutionService has been disposed');
    }
    if (this.externalPool) {
      return this.externalPool;
    }

    this.ownedPools = this.ownedPools.filter((p) => !p.getStats().disposed);

    const idlePool = this.ownedPools.find((p) => {
      const stats = p.getStats();
      return stats.activeRequests === 0 && stats.queuedRequests === 0;
    });
    if (idlePool) {
      return idlePool;
    }

    if (this.ownedPools.length < this.poolSize) {
      const created = createPythonWorkerPool({
        timeoutMs: timeoutMs ?? this.defaultTimeoutMs ?? 30_000,
      });
      this.ownedPools.push(created);
      return created;
    }

    let bestPool = this.ownedPools[0]!;
    let bestLoad = Number.POSITIVE_INFINITY;
    for (const pool of this.ownedPools) {
      const stats = pool.getStats();
      const load = stats.activeRequests + stats.queuedRequests;
      if (load < bestLoad) {
        bestLoad = load;
        bestPool = pool;
      }
    }
    return bestPool;
  }

  public async runOperator(
    operatorId: string,
    ctx: V4OperatorRunContext,
  ): Promise<OperatorNodeExecutionResult> {
    const latestSpecs = this.operatorStore.list();
    const pythonPool = ctx.pythonPool ?? this.acquirePool(ctx.timeoutMs);
    const cache = ctx.cache ?? this.cache;
    return runV4Operator(operatorId, latestSpecs, {
      ...ctx,
      cache,
      pythonPool,
      ...(ctx.timeoutMs !== undefined
        ? { timeoutMs: ctx.timeoutMs }
        : this.defaultTimeoutMs !== undefined
          ? { timeoutMs: this.defaultTimeoutMs }
          : {}),
    });
  }

  public async runDag(
    targetIds: string[],
    ctx: V4OperatorRunContext,
  ): Promise<V4OperatorDagRunResult> {
    const latestSpecs = this.operatorStore.list();
    const pythonPool = ctx.pythonPool ?? this.acquirePool(ctx.timeoutMs);
    const cache = ctx.cache ?? this.cache;
    return runV4OperatorDag(targetIds, latestSpecs, {
      ...ctx,
      cache,
      pythonPool,
      ...(ctx.timeoutMs !== undefined
        ? { timeoutMs: ctx.timeoutMs }
        : this.defaultTimeoutMs !== undefined
          ? { timeoutMs: this.defaultTimeoutMs }
          : {}),
    });
  }

  public invalidateCache(): void {
    this.cache.clear();
  }

  public async dispose(): Promise<void> {
    this.disposed = true;
    const poolsToClose = this.ownedPools;
    this.ownedPools = [];
    await Promise.all(poolsToClose.map((pool) => pool.dispose()));
  }
}
