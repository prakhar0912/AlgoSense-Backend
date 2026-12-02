/** Fixed-size wire schema shared with the stats branch in adaptiveCache.lua. */
export const CACHE_STAT_COUNTERS = [
  'gets', 'hits', 'misses', 'lruHits', 'lfuHits',
  'b1Misses', 'b2Misses', 'coldMisses', 'expiredMisses',
  'puts', 'inserts', 'updates', 'b1Restores', 'b2Restores', 'ghostDecays',
  'promotions', 'demotions', 'lruEvictions', 'lfuEvictions',
  'lruExpirations', 'lfuExpirations', 'ghostPrunes',
  'deletes', 'deletedEntries', 'cleanupCalls', 'cleanupExpiredEntries',
  'bucketSearches', 'bucketSearchSteps',
] as const;

export const CACHE_STAT_GAUGES = [
  'residentEntries', 'lruEntries', 'lfuEntries', 'b1Entries', 'b2Entries',
  'frequencyBuckets', 'lruTarget', 'lfuTarget', 'capacity', 'ghostCapacity',
  'promotionThreshold', 'lruTtlMs', 'lfuTtlMs', 'ghostHalfLifeMs', 'cleanupBatchSize',
  'oldestLruExpiryAtMs', 'oldestLfuExpiryAtMs', 'sinceMs', 'sampledAtMs',
] as const;

/**
 * Atomic namespace-wide snapshot. Counters begin at sinceMs (0 before any
 * collection). Stored occupancy includes expired or generation-invalid entries
 * awaiting maintenance/access.
 * Timestamp gauges use Unix milliseconds; absent expiry heads are reported as 0.
 */
export type RedisAdaptiveCacheStats = Record<
  typeof CACHE_STAT_COUNTERS[number] | typeof CACHE_STAT_GAUGES[number], number
> & {
  /** hits / gets, in [0, 1]; 0 when no gets have been recorded. */
  hitRate: number;
};
