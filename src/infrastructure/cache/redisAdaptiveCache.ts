import { randomUUID } from 'node:crypto';
import type { ICacheWithGenerations, CacheRead, CacheGenerationScope, ProblemCacheInvalidation } from "../../interfaces/cache.js";
import { CACHE_STAT_COUNTERS, CACHE_STAT_GAUGES, type RedisAdaptiveCacheStats } from './cacheStats.js';

/** The caller owns the connection and loads the function library before use. */
export interface RedisFunctionClient {
  fcall(functionName: string, numberOfKeys: number, ...args: string[]): Promise<unknown>;
}

export interface RedisAdaptiveOptions {
  capacity: number;
  initialLruRatio?: number;
  promotionThreshold?: number;
  ghostCapacity?: number;
  lruTtlMs?: number;
  lfuTtlMs?: number;
  ghostHalfLifeMs?: number;
  cleanupBatchSize?: number;
  /** Share invalidation scopes across related cache namespaces on one Redis. */
  generationNamespace?: string;
}


const uuidPattern = '[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}';
const tokenPattern = new RegExp(`^[0-9]{1,19}:${uuidPattern}:[0-9]{1,19}:${uuidPattern}$`);

type CacheOperation = 'get' | 'put' | 'delete' | 'clear' | 'cleanup' | 'stats' | 'resetStats'
  | 'getGeneration' | 'getWithToken' | 'putIfToken' | 'invalidate' | 'invalidateProblem';

export const REDIS_ADAPTIVE_FUNCTION = 'adaptive_cache_v4_execute';

/** Shared adaptive LRU/LFU cache. Values must survive a JSON round trip. */
export class RedisAdaptiveCache<V> implements ICacheWithGenerations<V> {
  private readonly keys: string[];
  private readonly config: string[];
  private readonly cleanupBatchSize: number;

  constructor(
    private readonly redis: RedisFunctionClient,
    namespace: string = "algosense",
    options: RedisAdaptiveOptions,
  ) {
    const {
      capacity,
      initialLruRatio = 0.3,
      promotionThreshold = 3,
      ghostCapacity = capacity,
      lruTtlMs = 60_000,
      lfuTtlMs = 300_000,
      ghostHalfLifeMs = 300_000,
      cleanupBatchSize = 20,
      generationNamespace = namespace,
    } = options;

    if (typeof namespace !== 'string' || !namespace || /[{}]/.test(namespace)) {
      throw new Error('Invalid cache namespace');
    }
    if (typeof generationNamespace !== 'string' || !generationNamespace || /[{}]/.test(generationNamespace)) {
      throw new Error('Invalid cache generation namespace');
    }
    if (
      !Number.isSafeInteger(capacity) || capacity < 2 ||
      !Number.isFinite(initialLruRatio) || initialLruRatio < 0 || initialLruRatio > 1 ||
      !Number.isSafeInteger(promotionThreshold) || promotionThreshold < 2 ||
      !Number.isSafeInteger(ghostCapacity) || ghostCapacity < 1 ||
      !Number.isSafeInteger(lruTtlMs) || lruTtlMs < 1 ||
      !Number.isSafeInteger(lfuTtlMs) || lfuTtlMs < lruTtlMs ||
      !Number.isSafeInteger(ghostHalfLifeMs) || ghostHalfLifeMs < 1 ||
      !Number.isSafeInteger(cleanupBatchSize) || cleanupBatchSize < 1 || cleanupBatchSize > 1_000
    ) {
      throw new Error('Invalid cache options');
    }

    const target = Math.max(1, Math.min(capacity - 1, Math.round(capacity * initialLruRatio)));
    this.config = [capacity, target, promotionThreshold, ghostCapacity,
      lruTtlMs, lfuTtlMs, ghostHalfLifeMs, cleanupBatchSize].map(String);
    this.cleanupBatchSize = cleanupBatchSize;
    // All members of a generation family share a cluster slot. Each cache keeps
    // independent policy hashes, while the generation registry is shared.
    const prefix = `{${generationNamespace}}:v4:cache:${namespace}`;
    this.keys = [
      'data', 'freq', 'state', 'lists', 'prev', 'next', 'heads', 'tails',
      'sizes', 'bucketPrev', 'bucketNext', 'hotTime',
      'lastUsed', 'expiresAt', 'expiryPrev', 'expiryNext', 'expiryHeads', 'expiryTails', 'expiryLists',
    ].map(suffix => `${prefix}:${suffix}`);
    this.keys.push(`{${generationNamespace}}:v4:generations`, `${prefix}:entryTokens`, `${prefix}:entryScopes`);
  }

  async get(key: string): Promise<V | undefined> {
    const result = await this.execute('get', key);
    if (result === null || result === undefined) return undefined;
    if (typeof result !== 'string') throw new Error('Unexpected Redis cache response');
    return JSON.parse(result) as V;
  }

  /** Return the current scope generation, initializing it only when absent. */
  async getGeneration(key: string, scope: CacheGenerationScope = 'key'): Promise<string> {
    this.validateScope(scope);
    const result = await this.execute('getGeneration', key, '', randomUUID(), scope);
    return this.parseToken(result);
  }

  /** Capture a value/miss and its generation in one FCALL before the DB read. */
  async getWithToken(key: string, scope: CacheGenerationScope = 'key'): Promise<CacheRead<V>> {
    this.validateScope(scope);
    const result = await this.execute('getWithToken', key, '', randomUUID(), scope);
    if (!Array.isArray(result) || result.length !== 2) throw new Error('Unexpected Redis cache response');
    const token = this.parseToken(result[1]);
    const encoded: unknown = result[0];
    if (encoded === null || encoded === undefined) return { value: undefined, token };
    if (typeof encoded !== 'string') throw new Error('Unexpected Redis cache response');
    return { value: JSON.parse(encoded) as V, token };
  }

  /** Reject fills whose scope changed, including after a clear or Redis reset. */
  async putIfToken(key: string, value: V, expectedToken: string, scope: CacheGenerationScope = 'key'): Promise<boolean> {
    this.validateScope(scope);
    if (typeof expectedToken !== 'string' || !tokenPattern.test(expectedToken)) {
      throw new Error('Invalid cache generation token');
    }
    const encoded = JSON.stringify(value);
    if (encoded === undefined) throw new Error('Value must be JSON serializable');
    const result = await this.execute('putIfToken', key, encoded, expectedToken, scope);
    if (result !== 0 && result !== 1) throw new Error('Unexpected Redis cache response');
    return result === 1;
  }

  /** Rotate a scope and forget this key locally. Search/list scopes affect all their results. */
  async invalidate(key: string, scope: CacheGenerationScope = 'key'): Promise<void> {
    this.validateScope(scope);
    const result = await this.execute('invalidate', key, '', randomUUID(), scope);
    if (result !== 1) throw new Error('Unexpected Redis cache response');
  }

  /** Invalidate details and shared search/list scopes after a problem DB commit. */
  async invalidateProblem(problem: ProblemCacheInvalidation): Promise<void> {
    if (!problem || typeof problem.id !== 'string' || !problem.id ||
      [problem.oldSlug, problem.newSlug].some(slug => slug !== undefined && (typeof slug !== 'string' || !slug))) {
      throw new Error('Invalid problem cache invalidation');
    }
    const keys = [...new Set([
      `id:${problem.id}`,
      ...[problem.oldSlug, problem.newSlug].filter((slug): slug is string => slug !== undefined).map(slug => `slug:${slug}`),
    ])];
    const result = await this.execute('invalidateProblem', '', '', randomUUID(), 'key', keys);
    if (result !== 1) throw new Error('Unexpected Redis cache response');
  }

  async put(key: string, value: V): Promise<void> {
    const encoded = JSON.stringify(value);
    if (encoded === undefined) throw new Error('Value must be JSON serializable');
    const result = await this.execute('put', key, encoded, randomUUID());
    if (result !== 1) throw new Error('Unexpected Redis cache response');
  }

  /** Forget all history. Returns whether a live cached value was removed. */
  async delete(key: string, scope: CacheGenerationScope = 'key'): Promise<boolean> {
    this.validateScope(scope);
    const result = await this.execute('delete', key, '', randomUUID(), scope);
    if (result !== 0 && result !== 1) throw new Error('Unexpected Redis cache response');
    return result === 1;
  }

  /** Process at most cleanupBatchSize expirations, including during idle periods. */
  async cleanupExpired(): Promise<number> {
    const result = await this.execute('cleanup', '');
    if (typeof result !== 'number' || !Number.isInteger(result) || result < 0 || result > this.cleanupBatchSize) {
      throw new Error('Unexpected Redis cache response');
    }
    return result;
  }

  /** Read an atomic snapshot across every client using this namespace. */
  async getStats(): Promise<RedisAdaptiveCacheStats> {
    const result = await this.execute('stats', '');
    const fields = [...CACHE_STAT_COUNTERS, ...CACHE_STAT_GAUGES];
    if (!Array.isArray(result) || result.length !== fields.length * 2) {
      throw new Error('Unexpected Redis cache stats response');
    }
    const entries = fields.map((field, index) => {
      const value: unknown = result[index * 2 + 1];
      if (result[index * 2] !== field || typeof value !== 'number' ||
        !Number.isSafeInteger(value) || value < 0) {
        throw new Error('Unexpected Redis cache stats response');
      }
      return [field, value] as const;
    });
    const stats = Object.fromEntries(entries) as Omit<RedisAdaptiveCacheStats, 'hitRate'>;
    return { ...stats, hitRate: stats.gets === 0 ? 0 : stats.hits / stats.gets };
  }

  /** Reset shared counters without changing values, history, targets, or TTLs. */
  async resetStats(): Promise<void> {
    const result = await this.execute('resetStats', '');
    if (result !== 1) throw new Error('Unexpected Redis cache response');
  }

  /** Reset this namespace, including its configuration and eviction history. */
  async clear(): Promise<void> {
    const result = await this.execute('clear', '', '', randomUUID());
    if (result !== 1) throw new Error('Unexpected Redis cache response');
  }

  private validateScope(scope: CacheGenerationScope): void {
    if (scope !== 'key' && scope !== 'search' && scope !== 'list') throw new Error('Invalid cache generation scope');
  }

  private parseToken(result: unknown): string {
    if (typeof result !== 'string' || !tokenPattern.test(result)) throw new Error('Unexpected Redis cache token response');
    return result;
  }

  private execute(operation: CacheOperation, key: string, value = '', token = '', scope: CacheGenerationScope = 'key', invalidatedKeys: string[] = []): Promise<unknown> {
    if (typeof key !== 'string') throw new Error('Cache key must be a string');
    return this.redis.fcall(
      REDIS_ADAPTIVE_FUNCTION,
      this.keys.length,
      ...this.keys,
      operation,
      key,
      value,
      ...this.config,
      token,
      scope,
      ...invalidatedKeys,
    );
  }
}
