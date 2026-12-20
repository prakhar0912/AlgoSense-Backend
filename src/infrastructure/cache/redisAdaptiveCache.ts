import { randomUUID } from 'node:crypto';
import type { ICache, CacheRead, CacheInvalidationMode, ICacheWithGenerations } from "../../interfaces/cache.js";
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
  /** Maximum invalidated histories, independent of b1/b2. Defaults to capacity. */
  invalidatedCapacity?: number;
  lruTtlMs?: number;
  lfuTtlMs?: number;
  ghostHalfLifeMs?: number;
  cleanupBatchSize?: number;
  /** Redis hash tag. The application must co-locate caches invalidated together. */
  generationName?: string;
  /** Individual key generations plus epoch, or the cache epoch alone. Default: key. */
  invalidationMode?: CacheInvalidationMode;
}

export interface RedisCacheInvalidation {
  namespace: string;
  /** Defaults to the calling cache's generationName. */
  generationName?: string;
  keys?: readonly string[];
  /** Rotate the cache epoch, invalidating every key without a scan. */
  all?: boolean;
}

const maxInvalidationRegistries = 64;
const maxInvalidationFields = 1_024;

function cachePrefix(namespace: string, generationName: string): string {
  if (typeof namespace !== 'string' || !namespace || /[{}]/.test(namespace)) {
    throw new Error('Invalid cache namespace');
  }
  if (typeof generationName !== 'string' || !generationName || /[{}]/.test(generationName)) {
    throw new Error('Invalid cache generation name');
  }
  return `{${generationName}}:v7:cache:${namespace}`;
}

const uuidPattern = '[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}';
const epochPattern = new RegExp(`^[0-9]{1,19}:${uuidPattern}$`);
const keyTokenPattern = new RegExp(`^[0-9]{1,19}:${uuidPattern}:[0-9]{1,19}:${uuidPattern}$`);

type CacheOperation = 'get' | 'put' | 'delete' | 'clear' | 'cleanup' | 'stats' | 'resetStats'
  | 'getGeneration' | 'getWithToken' | 'putIfToken' | 'invalidate';

export const REDIS_ADAPTIVE_FUNCTION = 'adaptive_cache_v7_execute';
export const REDIS_ADAPTIVE_INVALIDATE_FUNCTION = 'adaptive_cache_v7_invalidate';

/** Shared adaptive LRU/LFU cache. Values must survive a JSON round trip. */
export class RedisAdaptiveCache<V> implements ICacheWithGenerations<V> {
  private readonly keys: string[];
  private readonly config: string[];
  private readonly cleanupBatchSize: number;
  public readonly generationName: string;
  private readonly invalidationMode: CacheInvalidationMode;

  constructor(
    private readonly redis: RedisFunctionClient,
    public readonly namespace: string = "algosense",
    options: RedisAdaptiveOptions,
  ) {
    const {
      capacity,
      initialLruRatio = 0.3,
      promotionThreshold = 3,
      ghostCapacity = capacity,
      invalidatedCapacity = capacity,
      lruTtlMs = 60_000,
      lfuTtlMs = 300_000,
      ghostHalfLifeMs = 300_000,
      cleanupBatchSize = 20,
      generationName = namespace,
      invalidationMode = 'key',
    } = options;

    const prefix = cachePrefix(namespace, generationName);
    if (
      !Number.isSafeInteger(capacity) || capacity < 2 ||
      !Number.isFinite(initialLruRatio) || initialLruRatio < 0 || initialLruRatio > 1 ||
      !Number.isSafeInteger(promotionThreshold) || promotionThreshold < 2 ||
      !Number.isSafeInteger(ghostCapacity) || ghostCapacity < 1 ||
      !Number.isSafeInteger(invalidatedCapacity) || invalidatedCapacity < 1 ||
      !Number.isSafeInteger(lruTtlMs) || lruTtlMs < 1 ||
      !Number.isSafeInteger(lfuTtlMs) || lfuTtlMs < lruTtlMs ||
      !Number.isSafeInteger(ghostHalfLifeMs) || ghostHalfLifeMs < 1 ||
      !Number.isSafeInteger(cleanupBatchSize) || cleanupBatchSize < 1 || cleanupBatchSize > 1_000 ||
      (invalidationMode !== 'key' && invalidationMode !== 'cache')
    ) {
      throw new Error('Invalid cache options');
    }

    const target = Math.max(1, Math.min(capacity - 1, Math.round(capacity * initialLruRatio)));
    this.config = [capacity, target, promotionThreshold, ghostCapacity,
      lruTtlMs, lfuTtlMs, ghostHalfLifeMs, cleanupBatchSize, invalidatedCapacity].map(String);
    this.cleanupBatchSize = cleanupBatchSize;
    this.generationName = generationName;
    this.invalidationMode = invalidationMode;
    // Every logical cache owns its registry, even when hash tags are identical.
    this.keys = [
      'data', 'freq', 'state', 'lists', 'prev', 'next', 'heads', 'tails',
      'sizes', 'bucketPrev', 'bucketNext', 'hotTime',
      'lastUsed', 'expiresAt', 'expiryPrev', 'expiryNext', 'expiryHeads', 'expiryTails', 'expiryLists',
    ].map(suffix => `${prefix}:${suffix}`);
    this.keys.push(`${prefix}:generations`, `${prefix}:entryTokens`);
  }

  async get(key: string): Promise<V | undefined> {
    const result = await this.execute('get', key);
    if (result === null || result === undefined) return undefined;
    if (typeof result !== 'string') throw new Error('Unexpected Redis cache response');
    return JSON.parse(result) as V;
  }

  /** Return the current token for this cache's configured invalidation mode. */
  async getGeneration(key: string): Promise<string> {
    const result = await this.execute('getGeneration', key, '', randomUUID());
    return this.parseToken(result);
  }

  /** Capture a value/miss and its generation in one FCALL before the DB read. */
  async getWithToken(key: string): Promise<CacheRead<V>> {
    const result = await this.execute('getWithToken', key, '', randomUUID());
    if (!Array.isArray(result) || result.length !== 2) throw new Error('Unexpected Redis cache response');
    const token = this.parseToken(result[1]);
    const encoded: unknown = result[0];
    if (encoded === null || encoded === undefined) return { value: undefined, token };
    if (typeof encoded !== 'string') throw new Error('Unexpected Redis cache response');
    return { value: JSON.parse(encoded) as V, token };
  }

  /** Reject fills superseded by invalidation, clear, or a Redis reset. */
  async putIfToken(key: string, value: V, expectedToken: string): Promise<boolean> {
    if (typeof expectedToken !== 'string' || !this.tokenPattern().test(expectedToken)) {
      throw new Error('Invalid cache generation token');
    }
    const encoded = JSON.stringify(value);
    if (encoded === undefined) throw new Error('Value must be JSON serializable');
    const result = await this.execute('putIfToken', key, encoded, expectedToken);
    if (result !== 0 && result !== 1) throw new Error('Unexpected Redis cache response');
    return result === 1;
  }

  /** Key mode requires a key; cache mode rotates the whole epoch, with no scan. */
  async invalidate(key?: string): Promise<void> {
    if ((this.invalidationMode === 'key' && key === undefined) ||
      (key !== undefined && typeof key !== 'string')) throw new Error('Cache key must be a string');
    const result = await this.execute('invalidate', key ?? '', '', randomUUID());
    if (result !== 1) throw new Error('Unexpected Redis cache response');
  }

  /** Atomically rotate supplied registries. Values and policy history are removed lazily. */
  async invalidateMany(targets: readonly RedisCacheInvalidation[]): Promise<void> {
    if (!Array.isArray(targets) || targets.length > maxInvalidationRegistries) {
      throw new Error('Invalid cache invalidation batch');
    }
    if (targets.length === 0) return;

    const registries = new Map<string, Set<string>>();
    let fieldCount = 0;
    for (const target of targets) {
      if (!target || typeof target !== 'object' ||
        (target.all !== undefined && typeof target.all !== 'boolean') ||
        (target.keys !== undefined && !Array.isArray(target.keys)) || 'groups' in target) {
        throw new Error('Invalid cache invalidation target');
      }
      const prefix = cachePrefix(target.namespace, target.generationName ?? this.generationName);
      const keys: readonly string[] = target.keys ?? [];
      if (keys.some(key => typeof key !== 'string') ||
        (target.all && keys.length > 0) || (!target.all && keys.length === 0)) {
        throw new Error('Invalid cache invalidation target');
      }
      fieldCount += target.all ? 1 : keys.length;
      if (fieldCount > maxInvalidationFields) throw new Error('Cache invalidation batch is too large');

      const registry = `${prefix}:generations`;
      if (registry === this.keys[19] && this.invalidationMode === 'cache' && !target.all) {
        throw new Error('Cache mode requires whole-cache invalidation');
      }
      const fields = registries.get(registry) ?? new Set<string>();
      if (target.all) {
        fields.clear();
        fields.add('epoch');
      } else if (!fields.has('epoch')) {
        for (const key of keys) fields.add(`key:${key}`);
      }
      registries.set(registry, fields);
    }
    const result = await this.redis.fcall(
      REDIS_ADAPTIVE_INVALIDATE_FUNCTION,
      registries.size,
      ...registries.keys(),
      randomUUID(),
      JSON.stringify([...registries.values()].map(fields => [...fields])),
    );
    if (result !== 1) throw new Error('Unexpected Redis cache response');
  }

  async put(key: string, value: V): Promise<void> {
    const encoded = JSON.stringify(value);
    if (encoded === undefined) throw new Error('Value must be JSON serializable');
    const result = await this.execute('put', key, encoded, randomUUID());
    if (result !== 1) throw new Error('Unexpected Redis cache response');
  }

  /** Remove this key; cache mode also rotates the whole epoch to reject pending fills. */
  async delete(key: string): Promise<boolean> {
    const result = await this.execute('delete', key, '', randomUUID());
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

  private tokenPattern(): RegExp {
    return this.invalidationMode === 'cache' ? epochPattern : keyTokenPattern;
  }

  private parseToken(result: unknown): string {
    if (typeof result !== 'string' || !this.tokenPattern().test(result)) throw new Error('Unexpected Redis cache token response');
    return result;
  }

  private execute(operation: CacheOperation, key: string, value = '', token = ''): Promise<unknown> {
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
      this.invalidationMode,
    );
  }
}
