import type { Redis } from "ioredis"
import { RedisAdaptiveCache } from "../redisAdaptiveCache.js"
import type { Problem } from "../../../entities/index.js"
import type { IProblemCAO, FilterProblemPayload, IPaginated, CacheRead, ICacheWithGenerations } from "../../../interfaces/index.js"

export default class ProblemCAO implements IProblemCAO {
  private problemCache: ICacheWithGenerations<Omit<Problem, 'approaches' | 'hints' | 'evaluation_criteria'>>
  private searchCache: ICacheWithGenerations<IPaginated<Omit<Problem, 'approaches' | 'hints' | 'evaluation_criteria' | 'deleted_at' | 'similar_problems' | 'description'>>>
  private listCache: ICacheWithGenerations<IPaginated<Omit<Problem, 'approaches' | 'hints' | 'evaluation_criteria'>>>


  constructor(
    private readonly redis: Redis,
    private readonly generationName: string
  ) {
    this.problemCache = new RedisAdaptiveCache<Omit<Problem, 'approaches' | 'hints' | 'evaluation_criteria'>>(
      this.redis,
      'algosense:problem:public',
      {
        capacity: 1_000,
        initialLruRatio: 0.3,
        promotionThreshold: 3,
        ghostCapacity: 400,
        invalidatedCapacity: 600,
        lruTtlMs: 1 * 60_000,
        lfuTtlMs: 60 * 60_000,
        ghostHalfLifeMs: 60 * 60_000,
        cleanupBatchSize: 20,
        generationName: this.generationName,
        invalidationMode: 'key',
      }
    )



    this.searchCache = new RedisAdaptiveCache<IPaginated<Omit<Problem, 'approaches' | 'hints' | 'evaluation_criteria' | 'deleted_at' | 'similar_problems' | 'description'>>>(
      this.redis,
      'algosense:problem:search',
      {
        capacity: 1_000,
        initialLruRatio: 0.3,
        promotionThreshold: 3,
        ghostCapacity: 400,
        invalidatedCapacity: 600,
        lruTtlMs: 1 * 60_000,
        lfuTtlMs: 60 * 60_000,
        ghostHalfLifeMs: 60 * 60_000,
        cleanupBatchSize: 20,
        generationName: this.generationName,
        invalidationMode: 'cache',
      }
    )


    this.listCache = new RedisAdaptiveCache<IPaginated<Omit<Problem, 'approaches' | 'hints' | 'evaluation_criteria'>>>(
      this.redis,
      'algosense:problem:list',
      {
        capacity: 1_000,
        initialLruRatio: 0.3,
        promotionThreshold: 3,
        ghostCapacity: 400,
        invalidatedCapacity: 600,
        lruTtlMs: 1 * 60_000,
        lfuTtlMs: 60 * 60_000,
        ghostHalfLifeMs: 60 * 60_000,
        cleanupBatchSize: 20,
        generationName: this.generationName,
        invalidationMode: 'cache',
      }
    )
  }

  private normalizeUuid(id: string): string {
    if (typeof id !== 'string' || id.length > 41) {
      throw new Error('Invalid problem UUID')
    }

    const value = id.startsWith('{') && id.endsWith('}') ? id.slice(1, -1) : id
    const hex = value.replaceAll('-', '').toLowerCase()
    // PostgreSQL permits optional braces and hyphens after any four hex digits.
    if (hex.length !== 32 || !/^[0-9a-f]{4}(?:-?[0-9a-f]{4}){7}$/i.test(value)) {
      throw new Error('Invalid problem UUID')
    }

    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
  }

  async getProblem(id: string, type: 'slug' | 'id'): Promise<CacheRead<Omit<Problem, 'approaches' | 'hints' | 'evaluation_criteria'>>> {
    let cacheKey: string
    if (type === 'id') {
      cacheKey = `id:${this.normalizeUuid(id)}`
    }
    else {
      cacheKey = `slug:${id}`
    }

    return await this.problemCache.getWithToken(cacheKey)

  }
  async getSearch(searchTerm: string, page: number, perPage: number): Promise<CacheRead<IPaginated<Omit<Problem, 'approaches' | 'hints' | 'evaluation_criteria' | 'deleted_at' | 'similar_problems' | 'description'>>>> {
    const cacheKey = `search:${searchTerm}:${page}:${perPage}`
    return await this.searchCache.getWithToken(cacheKey)
  }
  async getList(filters: FilterProblemPayload, page: number, perPage: number): Promise<CacheRead<IPaginated<Omit<Problem, 'approaches' | 'hints' | 'evaluation_criteria'>>>> {
    const cacheKey = JSON.stringify([
      filters.difficulty ?? null,
      filters.primary_topics ?? null,
      filters.secondary_topics ?? null,
      page,
      perPage,
    ]);
    return await this.listCache.getWithToken(cacheKey)
  }


  async putProblem(id: string, type: 'id' | 'slug', value: Omit<Problem, 'approaches' | 'hints' | 'evaluation_criteria'>, token: string): Promise<boolean> {
    let cacheKey: string
    if (type === 'id') {
      cacheKey = `id:${this.normalizeUuid(id)}`
    }
    else {
      cacheKey = `slug:${id}`
    }

    return await this.problemCache.putIfToken(
      cacheKey,
      value,
      token
    )
  }
  async putSearch(searchTerm: string, page: number, perPage: number, value: IPaginated<Omit<Problem, 'approaches' | 'hints' | 'evaluation_criteria' | 'deleted_at' | 'similar_problems' | 'description'>>, token: string): Promise<boolean> {
    const cacheKey = `search:${searchTerm}:${page}:${perPage}`
    return await this.searchCache.putIfToken(
      cacheKey,
      value,
      token
    )
  }
  async putList(filters: FilterProblemPayload, page: number, perPage: number, value: IPaginated<Omit<Problem, 'approaches' | 'hints' | 'evaluation_criteria'>>, token: string): Promise<boolean> {
    const cacheKey = JSON.stringify([
      filters.difficulty ?? null,
      filters.primary_topics ?? null,
      filters.secondary_topics ?? null,
      page,
      perPage,
    ]);
    return await this.listCache.putIfToken(
      cacheKey,
      value,
      token
    )
  }

  async invalidateProblem(id: string, oldSlug: string, newSlug?: string): Promise<void> {

    const keys = [
      `id:${this.normalizeUuid(id)}`,
      `slug:${oldSlug}`
    ]
    if (newSlug) {
      keys.push(`slug:${newSlug}`)
    }

    return await this.problemCache.invalidateMany([
      {
        namespace: this.problemCache.namespace,
        keys,        /** Rotate the cache epoch, invalidating every key without a scan. */
        all: false,
      }, {
        namespace: this.searchCache.namespace,
        all: true
      }, {
        namespace: this.listCache.namespace,
        all: true
      }
    ])
  }

  async invalidateSearchAndList(): Promise<void> {
    return await this.problemCache.invalidateMany([
      {
        namespace: this.searchCache.namespace,
        all: true
      }, {
        namespace: this.listCache.namespace,
        all: true
      }
    ])
  }

}
