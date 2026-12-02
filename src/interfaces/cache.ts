export interface ICache<T> {
  get(key: string): Promise<T | undefined>
  put(key: string, value: T): Promise<void>
  delete(key: string): Promise<boolean>
  clear(): Promise<void>
  getStats(): Promise<unknown>
  resetStats(): Promise<void>
}

export type CacheGenerationScope = 'key' | 'search' | 'list';

export interface CacheRead<V> {
  value: V | undefined;
  /** Opaque token captured atomically with the lookup, before reading the DB. */
  token: string;
}

export interface ProblemCacheInvalidation {
  id: string;
  oldSlug?: string;
  newSlug?: string;
}

export interface ICacheWithGenerations<V> extends ICache<V> {
  getWithToken(key: string, scope?: CacheGenerationScope): Promise<CacheRead<V>>
  putIfToken(key: string, value: V, expectedToken: string, scope: CacheGenerationScope): Promise<boolean>
  invalidateProblem(problem: ProblemCacheInvalidation): Promise<void>
}
