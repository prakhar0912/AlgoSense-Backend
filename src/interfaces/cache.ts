export interface ICache<T> {
  namespace: string
  get(key: string): Promise<T | undefined>
  put(key: string, value: T): Promise<void>
  delete(key: string): Promise<boolean>
  clear(): Promise<void>
  getStats(): Promise<unknown>
  resetStats(): Promise<void>
}

export type CacheInvalidationMode = 'key' | 'cache';

export interface CacheRead<V> {
  value: V | undefined;
  /** Opaque token captured atomically with the lookup, before reading the DB. */
  token: string;
}

export interface RedisCacheInvalidation {
  namespace: string;
  /** Defaults to the calling cache's generationName. */
  generationName?: string;
  keys?: readonly string[];
  /** Rotate the cache epoch, invalidating every key without a scan. */
  all?: boolean;
}

export interface ICacheWithGenerations<V> extends ICache<V> {
  generationName: string
  getWithToken(key: string): Promise<CacheRead<V>>
  putIfToken(key: string, value: V, expectedToken: string): Promise<boolean>
  invalidateMany(targets: RedisCacheInvalidation[]): Promise<void>
}
