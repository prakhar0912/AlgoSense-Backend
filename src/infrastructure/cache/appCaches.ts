import { RedisAdaptiveCache } from "./redisAdaptiveCache.js";
import { redis } from "./redisConnection.js";
import { Problem } from "../../entities/problem.js";
import type { IPaginated } from "../../interfaces/index.js";

const generationNamespace = "algosense:problems"

export const problemCache = new RedisAdaptiveCache<Omit<Problem, 'approaches' | 'hints' | 'evaluation_criteria'>>(
  redis,
  'algosense:problem:public',
  {
    capacity: 1_000,
    lruTtlMs: 60_000,
    lfuTtlMs: 5 * 60_000,
    generationNamespace
  }
)

export const searchCache = new RedisAdaptiveCache<IPaginated<Omit<Problem, 'approaches' | 'hints' | 'evaluation_criteria' | 'deleted_at' | 'similar_problems' | 'description'>>>(
  redis,
  'algosense:problem:search',
  {
    capacity: 1_000,
    lruTtlMs: 60_000,
    lfuTtlMs: 5 * 60_000,
    generationNamespace
  }

)

export const listCache = new RedisAdaptiveCache<IPaginated<Omit<Problem, 'approaches' | 'hints' | 'evaluation_criteria'>>>(
  redis,
  'algosense:problem:list',
  {
    capacity: 1_000,
    lruTtlMs: 60_000,
    lfuTtlMs: 5 * 60_000,
    generationNamespace
  }
)



