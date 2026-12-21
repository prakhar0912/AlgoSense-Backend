import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from '@jest/globals';
import { Redis } from 'ioredis';
import { RedisAdaptiveCache, REDIS_ADAPTIVE_FUNCTION, REDIS_ADAPTIVE_INVALIDATE_FUNCTION, type RedisAdaptiveOptions } from '../redisAdaptiveCache.js';

const testUrl = process.env.CACHE_REDIS_TEST_URL;
const describeRedis = testUrl ? describe : describe.skip;
const suffixes = ['data', 'freq', 'state', 'lists', 'prev', 'next', 'heads', 'tails',
  'sizes', 'bucketPrev', 'bucketNext', 'hotTime', 'lastUsed', 'expiresAt',
  'expiryPrev', 'expiryNext', 'expiryHeads', 'expiryTails', 'expiryLists',
  'generations', 'entryTokens'];
const referenceSuffixes = ['data', 'lru', 'lfu', 'freq', 'state', 'b1', 'b2', 'order'];

describeRedis('RedisAdaptiveCache with real Redis Functions', () => {
  let redis: Redis;
  let secondRedis: Redis | undefined;
  let namespace: string;
  const namespaces = new Set<string>();
  const referenceNamespaces = new Set<string>();
  const families = new Map<string, string>();
  const key = (suffix: string, ns = namespace) => {
    const family = families.get(ns) ?? ns;
    return `{${family}}:v7:cache:${ns}:${suffix}`;
  };
  const keys = (ns = namespace) => suffixes.map(suffix => key(suffix, ns));
  const ownedKeys = (ns = namespace) => suffixes.filter(suffix => suffix !== 'generations').map(suffix => key(suffix, ns));
  const referenceKeys = (ns = namespace) => referenceSuffixes.map(suffix => `{${ns}}:${suffix}`);
  const createCache = (options: RedisAdaptiveOptions, ns = namespace, client = redis) => {
    namespaces.add(ns);
    families.set(ns, options.generationName ?? ns);
    return new RedisAdaptiveCache<unknown>(client, ns, options);
  };

  // Advance the namespace's monotonic clock, which production clamps against
  // Redis TIME. Tests use real functions without sleeps or a public fake-clock API.
  async function advanceTo(timestamp: number) {
    const previous = Number(await redis.hget(key('state'), 'lastNow'));
    expect(timestamp).toBeGreaterThanOrEqual(previous);
    await redis.hset(key('state'), 'lastNow', timestamp);
  }

  beforeAll(async () => {
    redis = new Redis(testUrl!, {
      lazyConnect: true,
      retryStrategy: null,
      maxRetriesPerRequest: 0,
      connectTimeout: 2_000,
      commandTimeout: 3_000,
    });
    redis.on('error', () => {});
    await redis.connect();
    const source = await readFile(new URL('../adaptiveCache.lua', import.meta.url), 'utf8');
    await redis.call('FUNCTION', 'LOAD', 'REPLACE', source);
    const reference = await readFile(new URL('./fixtures/sortedSetCacheV1.lua', import.meta.url), 'utf8');
    await redis.call('FUNCTION', 'LOAD', 'REPLACE', reference);
    secondRedis = redis.duplicate();
    secondRedis.on('error', () => {});
    await secondRedis.connect();
  });

  beforeEach(() => {
    namespace = `cache-functions-test:${randomUUID()}`;
    namespaces.add(namespace);
  });

  afterAll(async () => {
    if (!redis) return;
    try {
      if (redis.status === 'ready') {
        for (const ns of namespaces) await redis.del(...keys(ns));
        for (const ns of referenceNamespaces) await redis.del(...referenceKeys(ns));
        await redis.quit();
      }
    } finally {
      redis.disconnect();
      secondRedis?.disconnect();
    }
  });

  type Hashes = Record<string, Record<string, string>>;

  async function metadata(): Promise<Hashes> {
    const rows = await Promise.all(suffixes.map(suffix => redis.hgetall(key(suffix))));
    return Object.fromEntries(suffixes.map((suffix, i) => [suffix, rows[i]!]));
  }

  function walk(hashes: Hashes, list: string): string[] {
    const result: string[] = [];
    let entry = hashes.heads![list];
    let previous: string | undefined;
    while (entry !== undefined) {
      expect(result).not.toContain(entry); // cycles and duplicate nodes
      expect(hashes.lists![entry]).toBe(list);
      expect(hashes.prev![entry]).toBe(previous);
      result.push(entry);
      previous = entry;
      entry = hashes.next![entry];
    }
    expect(hashes.tails![list]).toBe(previous);
    expect(Number(hashes.sizes![list] ?? 0)).toBe(result.length);
    return result;
  }

  function hotOrder(hashes: Hashes): string[] {
    const result: string[] = [];
    let f = hashes.state!.firstBucket;
    let previous: string | undefined;
    const buckets: string[] = [];
    while (f !== undefined) {
      expect(buckets).not.toContain(f);
      expect(hashes.bucketPrev![f]).toBe(previous);
      if (previous !== undefined) expect(Number(f)).toBeGreaterThan(Number(previous));
      buckets.push(f);
      const entries = walk(hashes, `hot:${f}`);
      expect(entries.length).toBeGreaterThan(0);
      let lastTime = -1;
      for (const entry of entries) {
        expect(hashes.freq![entry]).toBe(f);
        const time = Number(hashes.hotTime![entry]);
        expect(time).toBeGreaterThan(lastTime);
        lastTime = time;
      }
      result.push(...entries);
      previous = f;
      f = hashes.bucketNext![f];
    }
    expect(hashes.state!.lastBucket).toBe(previous);
    expect(Object.keys(hashes.bucketPrev!).length).toBe(Math.max(0, buckets.length - 1));
    expect(Object.keys(hashes.bucketNext!).length).toBe(Math.max(0, buckets.length - 1));
    expect(Number(hashes.state!.hotSize ?? 0)).toBe(result.length);
    return result;
  }

  async function expectConsistent(capacity: number, ghostCapacity = capacity, invalidatedCapacity = capacity) {
    const hashes = await metadata();
    const resident = Object.keys(hashes.data!);
    const cold = walk(hashes, 'lru');
    const hot = hotOrder(hashes);
    const ghost1 = walk(hashes, 'b1');
    const ghost2 = walk(hashes, 'b2');
    const invalidated = walk(hashes, 'invalidated');
    expect(resident.length).toBeLessThanOrEqual(capacity);
    expect(new Set([...cold, ...hot])).toEqual(new Set(resident));
    expect(cold.length + hot.length).toBe(resident.length);
    expect(new Set(Object.keys(hashes.hotTime!))).toEqual(new Set(hot));
    expect(ghost1.length).toBeLessThanOrEqual(ghostCapacity);
    expect(ghost2.length).toBeLessThanOrEqual(ghostCapacity);
    expect(invalidated.length).toBeLessThanOrEqual(invalidatedCapacity);
    const all = [...resident, ...ghost1, ...ghost2, ...invalidated];
    expect(new Set(all).size).toBe(all.length);
    expect(new Set(Object.keys(hashes.freq!))).toEqual(new Set(all));
    expect(new Set(Object.keys(hashes.lastUsed!))).toEqual(new Set(all));
    const scheduled: string[] = [];
    for (const partition of ['lru', 'lfu']) {
      let entry = hashes.expiryHeads![partition];
      let previous: string | undefined;
      let lastDeadline = 0;
      const entries: string[] = [];
      while (entry !== undefined) {
        expect(entries).not.toContain(entry);
        expect(hashes.expiryLists![entry]).toBe(partition);
        expect(hashes.expiryPrev![entry]).toBe(previous);
        const deadline = Number(hashes.expiresAt![entry]);
        expect(Number.isSafeInteger(deadline)).toBe(true);
        expect(deadline).toBeGreaterThanOrEqual(lastDeadline);
        expect(hashes.lists![entry]?.startsWith('hot:')).toBe(partition === 'lfu');
        entries.push(entry);
        previous = entry;
        lastDeadline = deadline;
        entry = hashes.expiryNext![entry];
      }
      expect(hashes.expiryTails![partition]).toBe(previous);
      scheduled.push(...entries);
    }
    expect(new Set(scheduled)).toEqual(new Set(resident));
    expect(scheduled.length).toBe(resident.length);
    expect(new Set(Object.keys(hashes.expiryLists!))).toEqual(new Set(resident));
    expect(new Set(Object.keys(hashes.expiresAt!))).toEqual(new Set(resident));
    expect(new Set(Object.keys(hashes.entryTokens!))).toEqual(new Set(resident));
    for (const hash of ['expiryPrev', 'expiryNext']) {
      for (const [entry, neighbor] of Object.entries(hashes[hash]!)) {
        expect(hashes.expiryLists![entry]).toBeDefined();
        expect(hashes.expiryLists![neighbor]).toBe(hashes.expiryLists![entry]);
      }
    }
    expect(new Set(Object.keys(hashes.lists!))).toEqual(new Set(all));
    const populated = Object.entries(hashes.sizes!).map(([list, value]) => {
      expect(Number(value)).toBeGreaterThan(0);
      return list;
    });
    expect(new Set(Object.keys(hashes.heads!))).toEqual(new Set(populated));
    expect(new Set(Object.keys(hashes.tails!))).toEqual(new Set(populated));
    for (const hash of ['prev', 'next']) {
      for (const [entry, neighbor] of Object.entries(hashes[hash]!)) {
        expect(hashes.lists![entry]).toBeDefined();
        expect(hashes.lists![neighbor]).toBe(hashes.lists![entry]);
      }
    }
  }

  it('round-trips JSON, distinguishes null from misses, and supports arbitrary logical keys', async () => {
    const cache = createCache({ capacity: 10 });
    await expect(cache.get('missing')).resolves.toBeUndefined();
    for (const [logicalKey, value] of [
      ['', null], ['unicode:🔑:{x}', { title: 'Two Sum', topics: ['arrays'] }],
      ['false', false], ['zero', 0], ['string', 'hello'],
    ] as const) {
      await cache.put(logicalKey, value);
      await expect(cache.get(logicalKey)).resolves.toEqual(value);
    }
    await expectConsistent(10);
  });

  it('initializes shared per-key tokens atomically and supports token-aware null values', async () => {
    const cache = createCache({ capacity: 4 });
    const second = createCache({ capacity: 4 }, namespace, secondRedis!);
    const tokens = await Promise.all(Array.from({ length: 30 }, (_, i) => (i % 2 ? cache : second).getGeneration('id:1')));
    expect(new Set(tokens).size).toBe(1);
    expect(await cache.getGeneration('id:2')).not.toBe(tokens[0]);
    const miss = await cache.getWithToken('id:1');
    expect(miss).toEqual({ value: undefined, token: tokens[0] });
    expect(await cache.putIfToken('id:1', null, miss.token)).toBe(true);
    expect(await second.getWithToken('id:1')).toEqual({ value: null, token: miss.token });
    await expectConsistent(4);
  });

  it.each(['key', 'cache'] as const)('restores invalidated hot/cold popularity without moving targets in %s mode', async invalidationMode => {
    const cache = createCache({ capacity: 8, promotionThreshold: 2, invalidationMode });
    await cache.put('hot', 'old hot');
    for (let i = 1; i < 6; i++) await cache.get('hot');
    await cache.put('cold', 'old cold');
    const oldToken = await cache.getGeneration('hot');
    const before = await metadata();
    await advanceTo(Number(before.state!.lastNow) + 100);
    await cache.invalidateMany([invalidationMode === 'key'
      ? { namespace, keys: ['hot', 'cold'] } : { namespace, all: true }]);
    const hotRead = await cache.getWithToken('hot');
    const coldRead = await cache.getWithToken('cold');
    expect(hotRead.value).toBeUndefined();
    expect(coldRead.value).toBeUndefined();
    const ghosts = await metadata();
    expect(walk(ghosts, 'invalidated')).toEqual(['hot', 'cold']);
    expect(ghosts.freq).toEqual(before.freq);
    expect(ghosts.lastUsed).toEqual(before.lastUsed);
    expect(ghosts.data).toEqual({});
    expect(ghosts.entryTokens).toEqual({});
    expect(ghosts.expiresAt).toEqual({});
    expect(ghosts.state!.target).toBe(before.state!.target);
    expect(await cache.getStats()).toMatchObject({ invalidatedEntries: 2, frequencyBuckets: 0 });
    await expectConsistent(8);
    expect(await cache.putIfToken('hot', 'stale', oldToken)).toBe(false);
    expect(await metadata()).toEqual(ghosts);
    expect(await cache.putIfToken('hot', 'fresh hot', hotRead.token)).toBe(true);
    expect(await cache.putIfToken('cold', 'fresh cold', coldRead.token)).toBe(true);
    const restored = await metadata();
    expect(restored.freq!.hot).toBe('7');
    expect(restored.freq!.cold).toBe('2');
    expect(restored.lists!.hot).toBe('hot:7');
    expect(restored.state!.target).toBe(before.state!.target);
    expect(await cache.getStats()).toMatchObject({
      invalidatedRemovals: 2, invalidatedMisses: 2, invalidatedRestores: 2,
      invalidatedEntries: 0, b1Restores: 0, b2Restores: 0, frequencyBuckets: 2,
    });
    await expectConsistent(8);
  });

  it.each([8, 80])('decays invalidation history from lastUsed before refilling frequency %i', async frequency => {
    const cache = createCache({ capacity: 4, ghostHalfLifeMs: 1000 });
    await cache.put('popular', 'old');
    for (let i = 1; i < frequency; i++) await cache.get('popular');
    const before = await metadata();
    await cache.invalidate('popular');
    expect(await redis.hget(key('lastUsed'), 'popular')).toBe(before.lastUsed!.popular);
    await advanceTo(Number(before.lastUsed!.popular) + 3000);
    const read = await cache.getWithToken('popular');
    expect(await cache.putIfToken('popular', 'fresh', read.token)).toBe(true);
    expect(await redis.hget(key('freq'), 'popular')).toBe(String(Math.floor(frequency / 8) + 1));
    expect(await redis.hget(key('lists'), 'popular')).toBe(frequency === 8 ? 'lru' : 'hot:11');
    expect(await redis.hget(key('state'), 'target')).toBe(before.state!.target);
    expect(await cache.getStats()).toMatchObject({ invalidatedRestores: 1, ghostDecays: 1 });
    await expectConsistent(4);
  });

  async function prepareNormalGhosts(invalidatedCapacity = 4) {
    const cache = createCache({ capacity: 4, initialLruRatio: 0.25, promotionThreshold: 2, invalidatedCapacity });
    for (const name of ['a', 'b', 'c']) {
      await cache.put(name, name);
      await cache.get(name);
    }
    for (const name of ['d', 'e', 'd', 'f']) await cache.put(name, name);
    const hashes = await metadata();
    expect(walk(hashes, 'b1')).toEqual(['e']);
    expect(walk(hashes, 'b2')).toEqual(['a']);
    return cache;
  }

  it('keeps invalidation history outside normal b1/b2 adjustment ratios', async () => {
    const cache = await prepareNormalGhosts();
    const before = await metadata();
    await cache.invalidateMany([{ namespace, keys: ['b', 'd'] }]);
    for (const name of ['b', 'd']) await cache.getWithToken(name);
    const token = await cache.getGeneration('b');
    expect(await cache.putIfToken('b', 'fresh', token)).toBe(true);
    let hashes = await metadata();
    expect(walk(hashes, 'invalidated')).toEqual(['d']);
    expect(walk(hashes, 'b1')).toEqual(walk(before, 'b1'));
    expect(walk(hashes, 'b2')).toEqual(walk(before, 'b2'));
    expect(hashes.state!.target).toBe(before.state!.target);
    const initialTarget = Number(hashes.state!.target);
    await cache.put('e', 'normal b1 refill');
    hashes = await metadata();
    expect(Number(hashes.state!.target)).toBe(initialTarget + 1);
    const n1 = Number(hashes.sizes!.b1 ?? 0), n2 = Number(hashes.sizes!.b2);
    const expectedTarget = Math.max(1, Number(hashes.state!.target) - Math.max(1, Math.floor(n1 / n2)));
    await cache.put('a', 'normal b2 refill');
    expect(await redis.hget(key('state'), 'target')).toBe(String(expectedTarget));
    expect(await cache.getStats()).toMatchObject({ invalidatedEntries: 1, invalidatedRestores: 1, b1Restores: 2, b2Restores: 1 });
    await expectConsistent(4);
  });

  it('prunes only invalidation history at its independent limit and falls back to cold admission', async () => {
    const cache = await prepareNormalGhosts(1);
    const before = await metadata();
    await cache.invalidate('b');
    await cache.invalidate('d');
    const hashes = await metadata();
    expect(walk(hashes, 'invalidated')).toEqual(['d']);
    expect(hashes.freq!.b).toBeUndefined();
    expect(hashes.lastUsed!.b).toBeUndefined();
    expect(walk(hashes, 'b1')).toEqual(walk(before, 'b1'));
    expect(walk(hashes, 'b2')).toEqual(walk(before, 'b2'));
    const read = await cache.getWithToken('b');
    expect(await cache.putIfToken('b', 'cold refill', read.token)).toBe(true);
    expect(await redis.hget(key('freq'), 'b')).toBe('1');
    expect(await redis.hget(key('state'), 'target')).toBe(before.state!.target);
    expect(await cache.getStats()).toMatchObject({ invalidatedEntries: 1, invalidatedPrunes: 1, invalidatedRestores: 0, invalidatedCapacity: 1 });
    await expectConsistent(4, 4, 1);
  });

  it('routes expired invalidated entries separately while normal expiry still uses b1/b2', async () => {
    const cache = createCache({ capacity: 6, promotionThreshold: 2, cleanupBatchSize: 2, lruTtlMs: 10000, lfuTtlMs: 20000 });
    for (const name of ['cold-invalid', 'cold-valid', 'hot-invalid', 'hot-valid']) {
      await cache.put(name, name);
      if (name.startsWith('hot')) await cache.get(name);
    }
    const before = await metadata();
    await cache.invalidateMany([{ namespace, keys: ['cold-invalid', 'hot-invalid'] }]);
    await advanceTo(Math.max(...Object.values(before.expiresAt!).map(Number)));
    expect(await cache.cleanupExpired()).toBe(2);
    expect(await cache.cleanupExpired()).toBe(2);
    const hashes = await metadata();
    expect(walk(hashes, 'invalidated')).toEqual(['cold-invalid', 'hot-invalid']);
    expect(walk(hashes, 'b1')).toEqual(['cold-valid']);
    expect(walk(hashes, 'b2')).toEqual(['hot-valid']);
    expect(hashes.freq).toEqual(before.freq);
    expect(hashes.lastUsed).toEqual(before.lastUsed);
    expect(hashes.state!.target).toBe(before.state!.target);
    expect(await cache.getStats()).toMatchObject({ invalidatedRemovals: 2, cleanupExpiredEntries: 4, lruExpirations: 2, lfuExpirations: 2 });
    await expectConsistent(6);
  });

  it('classifies a stale cold capacity victim using its own generation', async () => {
    const cache = createCache({ capacity: 3, promotionThreshold: 100 });
    for (const name of ['a', 'b', 'c']) await cache.put(name, name);
    await cache.invalidateMany([{ namespace, keys: ['a'] }]);
    await cache.put('d', 'd');
    expect(await redis.hget(key('lists'), 'a')).toBe('invalidated');
    expect(await cache.get('b')).toBe('b');
    expect(await cache.getStats()).toMatchObject({ invalidatedRemovals: 1, invalidatedEntries: 1, b1Entries: 0, lruEvictions: 1 });
    await expectConsistent(3);
  });

  it('routes a stale LFU capacity victim to invalidation history', async () => {
    const cache = createCache({ capacity: 4, initialLruRatio: 0.25, promotionThreshold: 3 });
    for (const name of ['a', 'b', 'c']) {
      await cache.put(name, name);
      await cache.get(name);
      await cache.get(name);
    }
    await cache.put('d', 'd');
    await cache.put('e', 'e');
    await cache.invalidateMany([{ namespace, keys: ['a'] }]);
    await cache.put('d', 'normal b1 restore');
    expect(await redis.hget(key('lists'), 'a')).toBe('invalidated');
    expect(await cache.getStats()).toMatchObject({ invalidatedRemovals: 1, invalidatedEntries: 1, b2Entries: 0, lfuEvictions: 1, lruTarget: 2 });
    await expectConsistent(4);
  });

  it('removes an invalidated LFU promotion victim even when its retained frequency is higher', async () => {
    const cache = createCache({ capacity: 2, promotionThreshold: 2 });
    await cache.put('hot', 'hot');
    for (let i = 1; i < 5; i++) await cache.get('hot');
    await cache.put('candidate', 'candidate');
    const before = await metadata();
    await cache.invalidateMany([{ namespace, keys: ['hot'] }]);
    await cache.get('candidate');
    const hashes = await metadata();
    expect(hashes.lists!.hot).toBe('invalidated');
    expect(hashes.lists!.candidate).toBe('hot:2');
    expect(hashes.freq!.hot).toBe('5');
    expect(hashes.lastUsed!.hot).toBe(before.lastUsed!.hot);
    expect(hashes.state!.target).toBe(before.state!.target);
    expect(await cache.getStats()).toMatchObject({ invalidatedRemovals: 1, demotions: 0, lfuExpirations: 0, b2Entries: 0, frequencyBuckets: 1 });
    await expectConsistent(2);
  });

  it.each(['put', 'putIfToken'] as const)('preserves stale resident history when %s runs without a preceding value lookup', async operation => {
    const cache = createCache({ capacity: 4, promotionThreshold: 2 });
    await cache.put('hot', 'old');
    for (let i = 1; i < 4; i++) await cache.get('hot');
    const oldToken = await cache.getGeneration('hot');
    await cache.invalidateMany([{ namespace, keys: ['hot'] }]);
    const before = await metadata();
    expect(await cache.putIfToken('hot', 'stale', oldToken)).toBe(false);
    expect(await metadata()).toEqual(before);
    if (operation === 'put') await cache.put('hot', 'fresh');
    else expect(await cache.putIfToken('hot', 'fresh', await cache.getGeneration('hot'))).toBe(true);
    expect(await redis.hget(key('freq'), 'hot')).toBe('5');
    expect(await redis.hget(key('state'), 'target')).toBe(before.state!.target);
    expect(await cache.getStats()).toMatchObject({ invalidatedRemovals: 1, invalidatedRestores: 1, invalidatedEntries: 0 });
    await expectConsistent(4);
  });

  it('keeps repeated misses stable and deletes/clears invalidation history including empty-string keys', async () => {
    const cache = createCache({ capacity: 4, promotionThreshold: 2 });
    for (const name of ['', 'invalidated', 'tail']) await cache.put(name, name);
    for (const name of ['', 'invalidated', 'tail']) await cache.invalidate(name);
    const before = await metadata();
    await cache.getWithToken('');
    await cache.getWithToken('');
    expect((await metadata()).freq).toEqual(before.freq);
    expect((await metadata()).lastUsed).toEqual(before.lastUsed);
    expect(walk(await metadata(), 'invalidated')).toEqual(['', 'invalidated', 'tail']);
    expect(await cache.delete('invalidated')).toBe(false);
    expect(await cache.delete('')).toBe(false);
    expect(walk(await metadata(), 'invalidated')).toEqual(['tail']);
    await expectConsistent(4);
    const token = await cache.getGeneration('tail');
    await cache.clear();
    expect(await redis.exists(...ownedKeys())).toBe(0);
    expect(await cache.putIfToken('tail', 'stale', token)).toBe(false);
  });

  it('discards an explicitly deleted expired/stale entry without pruning unrelated invalidation history', async () => {
    const cache = createCache({ capacity: 3, invalidatedCapacity: 1, lruTtlMs: 10000 });
    await cache.put('retained', 'retained');
    await cache.invalidate('retained');
    await cache.put('deleted', 'deleted');
    await cache.invalidateMany([{ namespace, keys: ['deleted'] }]);
    await advanceTo(Number(await redis.hget(key('expiresAt'), 'deleted')));
    expect(await cache.delete('deleted')).toBe(false);
    const hashes = await metadata();
    expect(walk(hashes, 'invalidated')).toEqual(['retained']);
    expect(hashes.freq!.deleted).toBeUndefined();
    expect(hashes.lastUsed!.deleted).toBeUndefined();
    expect(await cache.getStats()).toMatchObject({ invalidatedPrunes: 0, invalidatedRemovals: 1, lruExpirations: 1 });
    await expectConsistent(3, 3, 1);
  });

  it.each(['key', 'cache'] as const)('preserves all list invariants through mixed invalidations, fills, expiry, and pruning in %s mode', async invalidationMode => {
    const cache = createCache({
      capacity: 8, ghostCapacity: 3, invalidatedCapacity: 2, invalidationMode,
      cleanupBatchSize: 2, lruTtlMs: 10000, lfuTtlMs: 30000, ghostHalfLifeMs: 1000,
    });
    let seed = 62471;
    const random = () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed;
    };
    const names = ['', 'invalidated', 'hot:1', 'a', 'b', 'c', 'd', 'e', 'f'];
    for (let i = 0; i < 180; i++) {
      const before = await metadata();
      const now = Number(before.state!.lastNow ?? Date.now()) + random() % 8001;
      await advanceTo(now);
      const logicalKey = names[random() % names.length]!;
      const operation = random() % 10;
      if (operation < 4) {
        const raw = before.data![logicalKey];
        const generation = invalidationMode === 'cache' ? before.generations!.epoch
          : `${before.generations!.epoch}:${before.generations![`key:${logicalKey}`]}`;
        const live = raw !== undefined && Number(before.expiresAt![logicalKey]) > now &&
          before.entryTokens![logicalKey] === generation;
        const read = await cache.getWithToken(logicalKey);
        expect(read.value).toEqual(live ? JSON.parse(raw!) : undefined);
        if (read.value === undefined) {
          const invalidateBeforeFill = random() % 3 === 0;
          if (invalidateBeforeFill) await cache.invalidate(logicalKey);
          expect(await cache.putIfToken(logicalKey, { i }, read.token)).toBe(!invalidateBeforeFill);
        }
      } else if (operation < 6) {
        await cache.put(logicalKey, { i });
      } else if (operation === 6) {
        await cache.invalidate(logicalKey);
      } else if (operation === 7) {
        await cache.invalidateMany([invalidationMode === 'cache'
          ? { namespace, all: true } : { namespace, keys: [logicalKey, names[random() % names.length]!] }]);
      } else if (operation === 8) {
        await cache.delete(logicalKey);
      } else {
        expect(await cache.cleanupExpired()).toBeLessThanOrEqual(2);
      }
      await expectConsistent(8, 3, 2);
      if (i % 20 === 0) {
        const stats = await cache.getStats();
        expect(stats.gets).toBe(stats.hits + stats.misses);
        expect(stats.misses).toBe(stats.b1Misses + stats.b2Misses + stats.invalidatedMisses + stats.coldMisses);
      }
    }
  }, 30000);

  it('keeps invalidation-history bounds and links valid across concurrent clients and cache-epoch changes', async () => {
    const options = { capacity: 8, ghostCapacity: 3, invalidatedCapacity: 2, invalidationMode: 'cache' as const };
    const first = createCache(options);
    const second = createCache(options, namespace, secondRedis!);
    await first.put('seed', 'seed');
    await first.invalidate();
    await first.get('seed');
    await Promise.all(Array.from({ length: 90 }, async (_, i) => {
      const cache = i % 2 ? first : second;
      const logicalKey = `query:${i % 13}`;
      const read = await cache.getWithToken(logicalKey);
      if (i % 7 === 0) await cache.invalidate();
      await cache.putIfToken(logicalKey, { i }, read.token);
      if (i % 11 === 0) await cache.delete(logicalKey);
    }));
    await expectConsistent(8, 3, 2);
    expect(await first.getStats()).toMatchObject({ invalidatedCapacity: 2 });
  });

  it('rejects stale fills even when invalidation happens before any value is cached', async () => {
    const cache = createCache({ capacity: 4 });
    const beforeRead = await cache.getWithToken('id:123');
    await cache.put('id:456', 'unrelated');
    const unrelated = await cache.getGeneration('id:456');
    await cache.invalidateMany([{ namespace, keys: ['id:123', 'slug:old', 'slug:new'] }]);
    const afterInvalidation = await metadata();
    expect(await cache.putIfToken('id:123', 'stale database read', beforeRead.token)).toBe(false);
    expect(await metadata()).toEqual(afterInvalidation); // rejected writes do no policy work
    expect(await cache.getGeneration('id:456')).toBe(unrelated);
    expect(await cache.get('id:456')).toBe('unrelated');
    const fresh = await cache.getWithToken('id:123');
    expect(fresh.token).not.toBe(beforeRead.token);
    expect(await cache.putIfToken('id:123', 'fresh', fresh.token)).toBe(true);
    expect(await cache.putIfToken('id:123', 'late stale overwrite', beforeRead.token)).toBe(false);
    expect(await cache.get('id:123')).toBe('fresh');
    await expectConsistent(4);
  });

  it('rotates requested keys without scanning policy, then retains stale history separately on access', async () => {
    const cache = createCache({ capacity: 4, promotionThreshold: 2 });
    for (const name of ['id:123', 'slug:old', 'slug:new']) await cache.put(name, name);
    await cache.get('id:123'); // hot removal must reconnect frequency buckets
    const before = await metadata();
    await cache.invalidateMany([{ namespace, keys: ['id:123', 'slug:old', 'slug:new'] }]);
    const registry = await redis.hgetall(key('generations'));
    const fields = ['key:id:123', 'key:slug:old', 'key:slug:new'];
    expect(new Set(fields.map(field => registry[field])).size).toBe(1);
    expect(registry['key:id:123']).toBeDefined();
    const after = await metadata();
    for (const suffix of suffixes.filter(suffix => suffix !== 'generations')) {
      expect(after[suffix]).toEqual(before[suffix]);
    }
    for (const name of ['id:123', 'slug:old', 'slug:new']) {
      expect(await cache.get(name)).toBeUndefined();
      expect(await redis.hget(key('data'), name)).toBeNull();
      expect(await redis.hget(key('lists'), name)).toBe('invalidated');
      expect(await redis.hget(key('expiresAt'), name)).toBeNull();
      expect(await redis.hget(key('freq'), name)).toBe(before.freq![name]);
      expect(await redis.hget(key('lastUsed'), name)).toBe(before.lastUsed![name]);
    }
    await expectConsistent(4);
  });

  it('atomically invalidates separate detail/search/list registries while preserving unrelated caches', async () => {
    const details = createCache({ capacity: 4 });
    const searchNamespace = `${namespace}:search`;
    const listNamespace = `${namespace}:list`;
    const search = createCache({ capacity: 8, generationName: namespace, invalidationMode: 'cache' }, searchNamespace, secondRedis!);
    const list = createCache({ capacity: 8, generationName: namespace, invalidationMode: 'cache' }, listNamespace);
    const other = createCache({ capacity: 8, generationName: namespace }, `${namespace}:other`);
    await other.put('query:arrays', 'unrelated');
    const otherRead = await other.getWithToken('query:arrays');
    const detailRead = await details.getWithToken('id:123');
    const searchRead = await search.getWithToken('query:arrays');
    const listRead = await list.getWithToken('page:1');
    expect(await search.putIfToken('query:arrays', ['old'], searchRead.token)).toBe(true);
    expect(await list.putIfToken('page:1', ['old'], listRead.token)).toBe(true);
    await details.invalidateMany([
      { namespace, keys: ['id:123'] },
      { namespace: searchNamespace, all: true },
      { namespace: listNamespace, all: true },
    ]);
    expect(await redis.hget(key('generations'), 'serial')).toBe('1');
    expect(await redis.hget(key('generations', searchNamespace), 'serial')).toBe('1');
    expect(await redis.hget(key('generations', listNamespace), 'serial')).toBe('1');
    expect(await details.putIfToken('id:123', 'stale', detailRead.token)).toBe(false);
    expect(await other.getWithToken('query:arrays')).toEqual(otherRead);
    expect(await search.get('query:arrays')).toBeUndefined();
    expect(await list.getWithToken('page:1')).toMatchObject({ value: undefined });
    expect(await search.putIfToken('query:arrays', ['stale'], searchRead.token)).toBe(false);
    expect(await list.putIfToken('page:1', ['stale'], listRead.token)).toBe(false);
    const fresh = await search.getWithToken('query:arrays');
    expect(await search.putIfToken('query:arrays', ['new'], fresh.token)).toBe(true);
    expect(await search.get('query:arrays')).toEqual(['new']);
  });

  it.each(['key', 'cache'] as const)('retains generations through expiry/pruning and rotates them on deletion in %s mode', async invalidationMode => {
    const cache = createCache({ capacity: 2, ghostCapacity: 1, lruTtlMs: 10000, lfuTtlMs: 30000, invalidationMode });
    const read = await cache.getWithToken('');
    await cache.putIfToken('', 'a', read.token);
    await advanceTo(Number(await redis.hget(key('expiresAt'), '')));
    await cache.cleanupExpired();
    expect(await cache.getGeneration('')).toBe(read.token);
    for (const name of ['b', 'c', 'd', 'e']) await cache.put(name, name);
    expect(await redis.hget(key('freq'), '')).toBeNull();
    expect(await cache.getGeneration('')).toBe(read.token);
    await cache.delete('');
    expect(await cache.putIfToken('', 'stale', read.token)).toBe(false);
    await expectConsistent(2, 1);
  });

  it('isolates whole-cache epochs in separate registries sharing one hash tag', async () => {
    const first = createCache({ capacity: 4, invalidationMode: 'cache' });
    const secondNamespace = `${namespace}:second`;
    const second = createCache({ capacity: 4, generationName: namespace, invalidationMode: 'cache' }, secondNamespace);
    const firstRead = await first.getWithToken('same-key');
    const secondRead = await second.getWithToken('same-key');
    await first.putIfToken('same-key', 'first', firstRead.token);
    await second.putIfToken('same-key', 'second', secondRead.token);
    const otherRead = await first.getWithToken('other-key');
    expect(otherRead.token).toBe(firstRead.token);
    await first.invalidateMany([{ namespace, all: true }]);
    expect(await first.get('same-key')).toBeUndefined();
    expect(await first.putIfToken('same-key', 'stale', firstRead.token)).toBe(false);
    expect(await first.putIfToken('other-key', 'stale', otherRead.token)).toBe(false);
    expect(await second.getWithToken('same-key')).toEqual({ value: 'second', token: secondRead.token });
    expect(key('generations')).not.toBe(key('generations', secondNamespace));
  });

  it('can invalidate whole caches and absent keys before their first lookup', async () => {
    const cache = createCache({ capacity: 4 });
    const otherNamespace = `${namespace}:other`;
    const other = createCache({ capacity: 4, generationName: namespace, invalidationMode: 'cache' }, otherNamespace);
    await cache.invalidateMany([
      { namespace, keys: ['not-yet-read'] },
      { namespace: otherNamespace, all: true },
    ]);
    const before = await redis.hgetall(key('generations'));
    const otherBefore = await redis.hgetall(key('generations', otherNamespace));
    const read = await cache.getWithToken('not-yet-read');
    const otherRead = await other.getWithToken('new-key');
    expect(read.token.endsWith(before['key:not-yet-read']!)).toBe(true);
    expect(otherRead.token).toBe(otherBefore.epoch);
    expect(await cache.putIfToken('not-yet-read', 'fresh', read.token)).toBe(true);
    expect(await other.putIfToken('new-key', 'fresh', otherRead.token)).toBe(true);
  });

  it('keeps cache-mode generation storage constant across distinct queries and evictions', async () => {
    const cache = createCache({ capacity: 4, invalidationMode: 'cache' });
    const reads = await Promise.all(Array.from({ length: 128 }, (_, i) => cache.getWithToken(`query:${i}`)));
    expect(new Set(reads.map(read => read.token)).size).toBe(1);
    for (let i = 0; i < 16; i++) {
      expect(await cache.putIfToken(`query:${i}`, i, reads[i]!.token)).toBe(true);
    }
    let registry = await redis.hgetall(key('generations'));
    expect(Object.keys(registry).sort()).toEqual(['epoch', 'mode']);
    expect(registry.mode).toBe('cache');
    expect(registry.epoch).toBe(reads[0]!.token);
    await cache.invalidate();
    registry = await redis.hgetall(key('generations'));
    expect(Object.keys(registry).sort()).toEqual(['epoch', 'mode', 'serial']);
    expect(registry.epoch).not.toBe(reads[0]!.token);
    expect(await cache.putIfToken('query:0', 'stale', reads[0]!.token)).toBe(false);
    expect(await cache.get('query:15')).toBeUndefined();
    await expectConsistent(4);
  });

  it('rejects incompatible modes even before a first fill, without modifying state', async () => {
    const perKey = createCache({ capacity: 4, invalidationMode: 'key' });
    await perKey.getGeneration('id:1');
    const wholeCache = createCache({ capacity: 4, invalidationMode: 'cache' });
    const before = await metadata();
    for (const operation of [
      () => wholeCache.get('query'),
      () => wholeCache.getGeneration('query'),
      () => wholeCache.getWithToken('query'),
      () => wholeCache.put('query', 'wrong mode'),
      () => wholeCache.invalidate(),
      () => wholeCache.delete('query'),
      () => wholeCache.clear(),
      () => wholeCache.getStats(),
    ]) {
      await expect(operation()).rejects.toThrow('CACHE_CONFIG_MISMATCH');
      expect(await metadata()).toEqual(before);
    }
  });

  it('rejects per-key batch targets for a cache-mode registry before rotating any earlier target', async () => {
    const details = createCache({ capacity: 4 });
    const otherNamespace = `${namespace}:searches`;
    const searches = createCache({ capacity: 4, generationName: namespace, invalidationMode: 'cache' }, otherNamespace);
    await details.put('id:1', 'keep details');
    await searches.put('query', 'keep search');
    const before = await metadata();
    const otherBefore = await redis.hgetall(key('generations', otherNamespace));
    await expect(details.invalidateMany([
      { namespace, keys: ['id:1'] },
      { namespace: otherNamespace, keys: ['query'] },
    ])).rejects.toThrow('CACHE_INVALIDATION_MODE_MISMATCH');
    expect(await metadata()).toEqual(before);
    expect(await redis.hgetall(key('generations', otherNamespace))).toEqual(otherBefore);
    expect(await searches.get('query')).toBe('keep search');
  });

  it('validates every batch field before changing any registry', async () => {
    const cache = createCache({ capacity: 4 });
    const secondNamespace = `${namespace}:second`;
    createCache({ capacity: 4, generationName: namespace }, secondNamespace);
    await cache.put('a', 'keep');
    const before = await metadata();
    const registries = [key('generations'), key('generations', secondNamespace)];
    for (const fields of [
      [['key:a'], ['invalid-field']],
      [['key:a'], ['scope:']],
      [['key:a'], ['scope:key']],
      [['key:a'], ['epoch', 'key:a']],
      [['key:a'], []],
      [['key:a'], [42]],
      [['key:a'], null],
      [['key:a']],
      [['key:a'], Array(1024).fill('key:b')],
    ]) {
      await expect(redis.fcall(REDIS_ADAPTIVE_INVALIDATE_FUNCTION, 2, ...registries,
        randomUUID(), JSON.stringify(fields))).rejects.toThrow('CACHE_INVALID_ARGUMENTS');
      expect(await metadata()).toEqual(before);
      expect(await redis.exists(registries[1]!)).toBe(0);
    }
    await expect(redis.fcall(REDIS_ADAPTIVE_INVALIDATE_FUNCTION, 1, registries[0]!, randomUUID(), '{bad json'))
      .rejects.toThrow('CACHE_INVALID_ARGUMENTS');
    await expect(redis.fcall(REDIS_ADAPTIVE_INVALIDATE_FUNCTION, 2, registries[0]!, registries[0]!,
      randomUUID(), JSON.stringify([['epoch'], ['epoch']]))).rejects.toThrow('CACHE_INVALID_ARGUMENTS');
    expect(await metadata()).toEqual(before);
  });

  it('preflights registry types and serial overflow before writing earlier targets', async () => {
    const cache = createCache({ capacity: 4 });
    const otherNamespace = `${namespace}:other`;
    createCache({ capacity: 4, generationName: namespace }, otherNamespace);
    await cache.put('a', 'keep');
    const before = await metadata();
    const otherRegistry = key('generations', otherNamespace);
    const invalidate = () => cache.invalidateMany([
      { namespace, keys: ['a'] }, { namespace: otherNamespace, all: true },
    ]);
    await redis.set(otherRegistry, 'wrong-type');
    await expect(invalidate()).rejects.toThrow('CACHE_INVALID_GENERATION_REGISTRY');
    expect(await metadata()).toEqual(before);
    await redis.del(otherRegistry);
    for (const serial of ['invalid', '01', '-1', '9223372036854775807']) {
      await redis.hset(otherRegistry, 'serial', serial);
      await expect(invalidate()).rejects.toThrow('CACHE_INVALID_GENERATION_SERIAL');
      expect(await metadata()).toEqual(before);
      expect(await redis.hgetall(otherRegistry)).toEqual({ serial });
    }
  });

  it('accepts the bounded registry and field limits', async () => {
    const cache = createCache({ capacity: 4 });
    const logicalKeys = Array.from({ length: 1024 }, (_, i) => `key:${i}`);
    await cache.invalidateMany([{ namespace, keys: logicalKeys }]);
    expect(await redis.hlen(key('generations'))).toBe(1026); // fields plus mode and serial
    const targets = Array.from({ length: 64 }, (_, i) => {
      const ns = `${namespace}:target:${i}`;
      createCache({ capacity: 4, generationName: namespace }, ns);
      return { namespace: ns, all: true };
    });
    await cache.invalidateMany(targets);
    for (const target of targets) {
      expect(await redis.hget(key('generations', target.namespace), 'epoch')).toMatch(/^1:/);
    }
  });

  it('invalidates the configured whole cache without a key, including pending fills', async () => {
    const cache = createCache({ capacity: 4, invalidationMode: 'cache' });
    const first = await cache.getWithToken('first');
    const second = await cache.getWithToken('second');
    await cache.putIfToken('first', 'first', first.token);
    await cache.invalidate();
    expect(await cache.get('first')).toBeUndefined();
    expect(await cache.putIfToken('second', 'stale', second.token)).toBe(false);
    const fresh = await cache.getWithToken('first');
    await cache.putIfToken('first', 'fresh', fresh.token);
    await cache.putIfToken('second', 'another resident', fresh.token);
    expect(await cache.delete('first')).toBe(true);
    expect(await cache.putIfToken('first', 'stale', fresh.token)).toBe(false);
    expect(await cache.putIfToken('second', 'stale', fresh.token)).toBe(false);
    expect(await cache.get('second')).toBeUndefined();
    await expectConsistent(4);
  });

  it.each(['key', 'cache'] as const)('clears one cache, preserves other registries, and rejects pre-clear/reset fills in %s mode', async invalidationMode => {
    const cache = createCache({ capacity: 4, invalidationMode });
    const other = createCache({ capacity: 4, generationName: namespace, invalidationMode }, `${namespace}:other`);
    const read = await cache.getWithToken('id:1');
    const otherRead = await other.getWithToken('query');
    await other.putIfToken('query', 'other', otherRead.token);
    await cache.clear();
    expect(await redis.exists(...ownedKeys())).toBe(0);
    expect(await cache.putIfToken('id:1', 'stale', read.token)).toBe(false);
    expect(await cache.getGeneration('id:1')).not.toBe(read.token);
    expect(await other.getWithToken('query')).toEqual({ value: 'other', token: otherRead.token });
    // A Redis reset/missing registry must never allow a captured fill to recreate its token.
    const latest = await cache.getGeneration('id:1');
    await redis.del(key('generations'));
    expect(await cache.putIfToken('id:1', 'stale after reset', latest)).toBe(false);
    expect(await cache.getGeneration('id:1')).not.toBe(latest);
  });

  it('does not restore an earlier generation when an invalidation or clear command is replayed', async () => {
    const cache = createCache({ capacity: 4 });
    const config = ['4', '1', '3', '4', '60000', '300000', '300000', '20', '4'];
    const candidate = randomUUID();
    const command = () => redis.fcall(REDIS_ADAPTIVE_INVALIDATE_FUNCTION, 1, key('generations'),
      candidate, JSON.stringify([['key:query']]));
    await command();
    const first = await cache.getWithToken('query');
    await cache.putIfToken('query', 'old generation', first.token);
    await cache.invalidateMany([{ namespace, keys: ['query'] }]);
    await command(); // same UUID must still produce a new generation
    expect(await cache.getGeneration('query')).not.toBe(first.token);
    expect(await cache.get('query')).toBeUndefined();
    const clear = () => redis.fcall(REDIS_ADAPTIVE_FUNCTION, keys().length, ...keys(),
      'clear', '', '', ...config, candidate, 'key');
    await clear();
    const beforeReplay = await cache.getGeneration('id:1');
    await cache.clear();
    await clear();
    expect(await cache.putIfToken('id:1', 'stale', beforeReplay)).toBe(false);
  });

  it('keeps registry-local serials exact above Lua integer precision when a multi-registry command is replayed', async () => {
    const cache = createCache({ capacity: 4 });
    const otherNamespace = `${namespace}:other`;
    const other = createCache({ capacity: 4, generationName: namespace }, otherNamespace);
    const registry = key('generations');
    const otherRegistry = key('generations', otherNamespace);
    const candidate = randomUUID();
    await redis.hset(otherRegistry, 'serial', '9007199254740992');
    const command = () => redis.fcall(REDIS_ADAPTIVE_INVALIDATE_FUNCTION, 2, registry, otherRegistry,
      candidate, JSON.stringify([['epoch'], ['epoch']]));
    await command();
    expect(await redis.hget(registry, 'epoch')).toBe(`1:${candidate}`);
    expect(await redis.hget(otherRegistry, 'epoch')).toBe(`9007199254740993:${candidate}`);
    const first = await cache.getWithToken('a');
    const second = await other.getWithToken('a');
    await command();
    expect(await redis.hget(registry, 'epoch')).toBe(`2:${candidate}`);
    expect(await redis.hget(otherRegistry, 'epoch')).toBe(`9007199254740994:${candidate}`);
    expect(await cache.putIfToken('a', 'stale', first.token)).toBe(false);
    expect(await other.putIfToken('a', 'stale', second.token)).toBe(false);
  });

  it('rejects malformed token operations before changing registry or cache state', async () => {
    const cache = createCache({ capacity: 4 });
    await cache.put('id:1', 'keep');
    const before = await metadata();
    const config = ['4', '1', '3', '4', '60000', '300000', '300000', '20', '4'];
    for (const [operation, token, mode, extra] of [
      ['getWithToken', 'bad', 'key', []],
      ['putIfToken', 'bad', 'key', []],
      ['getGeneration', randomUUID(), '', []],
      ['invalidate', randomUUID(), 'key', ['unexpected-extra-argument']],
    ] as const) {
      await expect(redis.fcall(REDIS_ADAPTIVE_FUNCTION, keys().length, ...keys(),
        operation, 'id:1', '"bad"', ...config, token, mode, ...extra)).rejects.toThrow('CACHE_');
      expect(await metadata()).toEqual(before);
    }
  });

  it('reads empty statistics without creating keys and resets an unused namespace', async () => {
    const cache = createCache({ capacity: 10 });
    const stats = await cache.getStats();
    expect(stats).toMatchObject({
      gets: 0, hits: 0, misses: 0, hitRate: 0, sinceMs: 0,
      residentEntries: 0, lruEntries: 0, lfuEntries: 0, b1Entries: 0, b2Entries: 0,
      frequencyBuckets: 0, lruTarget: 3, lfuTarget: 7, capacity: 10, ghostCapacity: 10,
      promotionThreshold: 3, lruTtlMs: 60000, lfuTtlMs: 300000,
      ghostHalfLifeMs: 300000, cleanupBatchSize: 20,
      oldestLruExpiryAtMs: 0, oldestLfuExpiryAtMs: 0,
    });
    expect(stats.sampledAtMs).toBeGreaterThan(0);
    expect(await redis.exists(...ownedKeys())).toBe(0);
    await cache.resetStats();
    expect((await cache.getStats()).sinceMs).toBeGreaterThan(0);
    await cache.put('a', 'a');
    expect(await cache.get('a')).toBe('a');
    await expectConsistent(10);
  });

  it('counts shared requests, hits before promotion, replacements, and deletions', async () => {
    const options = { capacity: 4, initialLruRatio: 0.25, promotionThreshold: 2 };
    const first = createCache(options);
    const second = createCache(options, namespace, secondRedis!);
    await first.get('missing');
    await first.put('a', null);
    await expect(second.get('a')).resolves.toBeNull(); // LRU hit, promotes
    await first.get('a'); // LFU hit
    await second.put('a', { revision: 2 });
    await first.put('b', 'b');
    await second.get('b'); // LRU hit, promotes
    await first.delete('b');
    await second.delete('missing');
    const before = await metadata();
    const stats = await first.getStats();
    expect(stats).toMatchObject({
      gets: 4, hits: 3, misses: 1, hitRate: 0.75, coldMisses: 1,
      lruHits: 2, lfuHits: 1, puts: 3, inserts: 2, updates: 1,
      promotions: 2, demotions: 0, deletes: 2, deletedEntries: 1,
      residentEntries: 1, lruEntries: 0, lfuEntries: 1, frequencyBuckets: 1,
    });
    expect(await metadata()).toEqual(before);
    expect(await second.getStats()).toMatchObject({ gets: 4, hits: 3, puts: 3 });
    await expectConsistent(4);
  });

  it('counts concurrent traffic once per Redis execution and isolates namespaces', async () => {
    const first = createCache({ capacity: 4, promotionThreshold: 2 });
    const second = createCache({ capacity: 4, promotionThreshold: 2 }, namespace, secondRedis!);
    const other = createCache({ capacity: 4 }, `${namespace}:searches`);
    await first.put('a', 'a');
    await Promise.all(Array.from({ length: 80 }, (_, i) => {
      const client = i % 2 ? first : second;
      return client.get(i % 4 ? 'a' : 'missing');
    }));
    await other.get('missing');
    expect(await first.getStats()).toMatchObject({ gets: 80, hits: 60, misses: 20, hitRate: 0.75 });
    expect(await other.getStats()).toMatchObject({ gets: 1, misses: 1, hits: 0 });
    await first.resetStats();
    expect(await second.getStats()).toMatchObject({ gets: 0, hits: 0, misses: 0 });
    expect(await other.getStats()).toMatchObject({ gets: 1, misses: 1 });
    await expectConsistent(4);
  });

  it('resets only counters and preserves values, targets, history, and deadlines', async () => {
    const cache = createCache({ capacity: 3, promotionThreshold: 2 });
    await cache.put('a', 'a');
    await cache.get('a');
    for (const name of ['b', 'c', 'd']) await cache.put(name, name);
    await cache.put('b', 'refill'); // adapt target using ghost history
    const before = await metadata();
    const beforeStats = await cache.getStats();
    await cache.resetStats();
    const after = await metadata();
    const withoutCounters = (hashes: Hashes) => ({
      ...hashes,
      state: Object.fromEntries(Object.entries(hashes.state!).filter(([field]) => !field.startsWith('stats:'))),
    });
    expect(withoutCounters(after)).toEqual(withoutCounters(before));
    const stats = await cache.getStats();
    expect(stats).toMatchObject({
      gets: 0, hits: 0, puts: 0, promotions: 0, b1Restores: 0,
      lruTarget: beforeStats.lruTarget, residentEntries: beforeStats.residentEntries,
      b1Entries: beforeStats.b1Entries, b2Entries: beforeStats.b2Entries,
      oldestLruExpiryAtMs: beforeStats.oldestLruExpiryAtMs,
      oldestLfuExpiryAtMs: beforeStats.oldestLfuExpiryAtMs,
    });
    expect(stats.sinceMs).toBeGreaterThanOrEqual(beforeStats.sinceMs);
    await cache.clear();
    expect(await redis.exists(...ownedKeys())).toBe(0);
    expect(await cache.getStats()).toMatchObject({ gets: 0, puts: 0, sinceMs: 0, residentEntries: 0 });
  });

  it('starts counters on existing v7 data without losing policy state', async () => {
    const cache = createCache({ capacity: 4 });
    await cache.put('a', 'a');
    const statsFields = Object.keys(await redis.hgetall(key('state'))).filter(field => field.startsWith('stats:'));
    await redis.hdel(key('state'), ...statsFields); // emulate a namespace populated by the old library
    expect(await cache.getStats()).toMatchObject({ sinceMs: 0, gets: 0, residentEntries: 1 });
    await cache.get('a');
    expect(await cache.getStats()).toMatchObject({ gets: 1, hits: 1, puts: 0, lruEntries: 1 });
    await expectConsistent(4);
  });

  it('observes overdue queue heads without renewing or expiring entries', async () => {
    const cache = createCache({ capacity: 4, lruTtlMs: 10000, lfuTtlMs: 30000 });
    await cache.put('a', 'a');
    const deadline = Number(await redis.hget(key('expiresAt'), 'a'));
    await advanceTo(deadline);
    const before = await metadata();
    expect(await cache.getStats()).toMatchObject({
      residentEntries: 1, oldestLruExpiryAtMs: deadline, lruExpirations: 0, sampledAtMs: deadline,
    });
    expect(await metadata()).toEqual(before);
    await cache.get('a');
    expect(await cache.getStats()).toMatchObject({
      gets: 1, misses: 1, b1Misses: 1, expiredMisses: 1, lruExpirations: 1,
      lruEvictions: 0, residentEntries: 0, b1Entries: 1, oldestLruExpiryAtMs: 0,
    });
  });

  it('shares a namespace across clients and overwrites values without duplicating metadata', async () => {
    const first = createCache({ capacity: 4 });
    const second = createCache({ capacity: 4 }, namespace, secondRedis!);
    await first.put('a', { revision: 1 });
    await expect(second.get('a')).resolves.toEqual({ revision: 1 });
    await second.put('a', { revision: 2 });
    await expect(first.get('a')).resolves.toEqual({ revision: 2 });
    expect(await redis.hlen(key('data'))).toBe(1);
    await expectConsistent(4);
  });

  it('promotes frequent entries and evicts the least recent cold entry', async () => {
    const cache = createCache({ capacity: 4, initialLruRatio: 0.25 });
    await cache.put('hot', 1);
    await cache.get('hot');
    await cache.get('hot');
    expect(await redis.hget(key('lists'), 'hot')).toBe('hot:3');
    for (const name of ['b', 'c', 'd', 'e']) await cache.put(name, name);
    await expect(cache.get('b')).resolves.toBeUndefined();
    await expect(cache.get('hot')).resolves.toBe(1);
    expect(await redis.hget(key('lists'), 'b')).toBe('b1');
    await expectConsistent(4);
  });

  it('adapts the partition in both directions and breaks LFU ties by recency', async () => {
    const cache = createCache({
      capacity: 4, initialLruRatio: 0.25, promotionThreshold: 2,
    });
    for (const name of ['a', 'b', 'c']) {
      await cache.put(name, name);
      await cache.get(name);
    }
    await cache.put('d', 'd');
    await cache.put('e', 'e');
    expect(await redis.hget(key('lists'), 'd')).toBe('b1');
    await expect(cache.get('d')).resolves.toBeUndefined();
    await expect(cache.get('d')).resolves.toBeUndefined();
    await cache.put('d', 'restored');
    expect(await redis.hget(key('state'), 'target')).toBe('2');
    // All three hot entries had frequency 2; a was accessed least recently.
    expect(await redis.hget(key('lists'), 'a')).toBe('b2');
    await expect(cache.get('a')).resolves.toBeUndefined();
    await cache.put('a', 'restored');
    expect(await redis.hget(key('state'), 'target')).toBe('1');
    expect(await cache.getStats()).toMatchObject({
      b1Restores: 1, b2Restores: 1, lruEvictions: 2, lfuEvictions: 1,
      b1Misses: 2, b2Misses: 1, lruTarget: 1, lfuTarget: 3,
    });
    await expectConsistent(4);
  });

  it('bounds ghost history and removes forgotten frequency metadata', async () => {
    const cache = createCache({ capacity: 2, ghostCapacity: 1 });
    for (let i = 0; i < 20; i++) await cache.put(`item:${i}`, i);
    expect(await redis.hget(key('sizes'), 'b1')).toBe('1');
    expect(await redis.hlen(key('freq'))).toBe(3);
    expect(await cache.getStats()).toMatchObject({ puts: 20, inserts: 20, lruEvictions: 18, ghostPrunes: 17 });
    await expectConsistent(2, 1);
  });

  it('invalidates hot, cold, and ghost entries without leaving metadata', async () => {
    const cache = createCache({ capacity: 3, promotionThreshold: 2 });
    await cache.put('hot', 1);
    await cache.get('hot');
    for (const name of ['a', 'b', 'c']) await cache.put(name, name);
    expect(await redis.hget(key('lists'), 'a')).toBe('b1');
    await expect(cache.delete('hot')).resolves.toBe(true);
    await expect(cache.delete('b')).resolves.toBe(true);
    await expect(cache.delete('a')).resolves.toBe(false); // ghost is forgotten too
    await expect(cache.get('hot')).resolves.toBeUndefined();
    for (const name of ['hot', 'b', 'a']) {
      expect(await redis.hexists(key('freq'), name)).toBe(0);
      expect(await redis.hget(key('lists'), name)).toBeNull();
    }
    await expectConsistent(3);
  });

  it('rejects mismatched configuration without changing data and resets only one namespace', async () => {
    const cache = createCache({ capacity: 4 });
    const incompatible = createCache({ capacity: 8 });
    const other = createCache({ capacity: 4 }, `${namespace}:other`);
    await cache.put('a', 'original');
    await other.put('a', 'isolated');
    const before = await metadata();
    await expect(incompatible.put('a', 'wrong')).rejects.toThrow('CACHE_CONFIG_MISMATCH');
    await expect(incompatible.getStats()).rejects.toThrow('CACHE_CONFIG_MISMATCH');
    await expect(incompatible.resetStats()).rejects.toThrow('CACHE_CONFIG_MISMATCH');
    expect(await metadata()).toEqual(before);
    await expect(cache.get('a')).resolves.toBe('original');
    await incompatible.clear();
    expect(await redis.exists(...ownedKeys())).toBe(0);
    await expect(other.get('a')).resolves.toBe('isolated');
    await incompatible.put('a', 'new config');
    await expect(incompatible.get('a')).resolves.toBe('new config');
  });

  it('rejects malformed direct FCALL requests before writing namespace state', async () => {
    await expect(redis.fcall(REDIS_ADAPTIVE_FUNCTION, 0))
      .rejects.toThrow('CACHE_INVALID_ARGUMENTS');
    for (const args of [
      ['unknown', 'a', '', '4', '1', '3', '4', '60000', '300000', '300000', '20'],
      ['put', 'a', '1', '1', '1', '3', '4', '60000', '300000', '300000', '20'],
      ['put', 'a', '1', '4', '4', '3', '4', '60000', '300000', '300000', '20'],
    ]) {
      await expect(redis.fcall(REDIS_ADAPTIVE_FUNCTION, keys().length, ...keys(), ...args, '4', randomUUID(), 'key')).rejects.toThrow('CACHE_');
    }
    expect(await redis.exists(...ownedKeys())).toBe(0);
  });

  it('handles empty-string nodes and removes singleton, head, tail, and final buckets', async () => {
    const cache = createCache({ capacity: 8, initialLruRatio: 0, promotionThreshold: 2 });
    const names = ['', 'hot:2', 'lru', 'b1', 'firstBucket', 'unicode:🔑'];
    for (const name of names) {
      await cache.put(name, name);
      await cache.get(name);
    }
    expect((await metadata()).heads!['hot:2']).toBe('');
    await cache.get(''); // empty ID becomes the only node in frequency bucket 3
    await expectConsistent(8);
    await cache.delete('');
    for (const name of ['lru', 'hot:2', 'unicode:🔑', 'b1', 'firstBucket']) {
      await cache.delete(name);
      await expectConsistent(8);
    }
    const hashes = await metadata();
    expect(hashes.state!.firstBucket).toBeUndefined();
    expect(hashes.state!.lastBucket).toBeUndefined();
    for (const suffix of suffixes.filter(suffix => suffix !== 'state' && suffix !== 'generations')) {
      expect(hashes[suffix]).toEqual({});
    }
  });

  async function populateHotFrequencies(cache: RedisAdaptiveCache<unknown>) {
    for (const [name, frequency] of [['a', 4], ['b', 4], ['c', 7], ['d', 9]] as const) {
      await cache.put(name, name);
      for (let i = 1; i < frequency; i++) await cache.get(name);
    }
  }

  it('inserts an arbitrary cold promotion between existing frequency buckets', async () => {
    const cache = createCache({
      capacity: 8, initialLruRatio: 0.5, promotionThreshold: 2,
    });
    await populateHotFrequencies(cache);
    await cache.put('candidate', 'candidate');
    for (let i = 0; i < 4; i++) await cache.get('candidate');
    expect(await redis.hget(key('lists'), 'candidate')).toBe('hot:5');
    expect(await redis.hget(key('bucketPrev'), '5')).toBe('4');
    expect(await redis.hget(key('bucketNext'), '5')).toBe('7');
    expect(await redis.hget(key('lists'), 'a')).toBe('lru');
    expect(await cache.getStats()).toMatchObject({ demotions: 1, bucketSearches: 1, bucketSearchSteps: 0 });
    await expectConsistent(8);
  });

  it('restores retained ghost frequency before promotion and exact hot eviction', async () => {
    const cache = createCache({
      capacity: 8, initialLruRatio: 0.5, promotionThreshold: 2,
    });
    await populateHotFrequencies(cache);
    await cache.put('candidate', 'candidate');
    for (let i = 0; i < 3; i++) await cache.get('candidate');
    for (const name of ['e', 'f', 'g', 'h']) await cache.put(name, name);
    expect(await redis.hget(key('lists'), 'candidate')).toBe('b1');
    expect(await redis.hget(key('freq'), 'candidate')).toBe('4');
    await cache.put('candidate', 'restored');
    expect(await redis.hget(key('lists'), 'candidate')).toBe('hot:5');
    expect(await redis.hget(key('lists'), 'b')).toBe('b2');
    expect(await redis.hget(key('state'), 'target')).toBe('5');
    await expectConsistent(8);
  });

  it('counts bucket traversal on a decayed ghost promotion between surviving hot buckets', async () => {
    const cache = createCache({
      capacity: 8, initialLruRatio: 0.5, promotionThreshold: 2,
      lruTtlMs: 10000, lfuTtlMs: 30000, ghostHalfLifeMs: 30000,
    });
    await populateHotFrequencies(cache);
    for (let i = 4; i < 16; i++) await cache.get('a');
    const lastUse = Number(await redis.hget(key('lastUsed'), 'a'));
    await advanceTo(lastUse + 20000);
    for (const name of ['b', 'c', 'd']) await cache.get(name); // frequencies 5, 8, 10
    await cache.resetStats();
    await advanceTo(lastUse + 30000);
    await expect(cache.get('a')).resolves.toBeUndefined();
    await cache.put('a', 'refilled'); // floor(16/2) + 1 = 9
    expect(await redis.hget(key('lists'), 'a')).toBe('hot:9');
    expect(await cache.getStats()).toMatchObject({
      gets: 1, misses: 1, b2Misses: 1, b2Restores: 1, ghostDecays: 1,
      promotions: 1, bucketSearches: 1, bucketSearchSteps: 1, frequencyBuckets: 4,
    });
    await expectConsistent(8);
  });

  it('isolates the v7 layout and clear operation from v1 data in the same namespace', async () => {
    referenceNamespaces.add(namespace);
    await redis.fcall('adaptive_cache_v1_execute', 8, ...referenceKeys(),
      'put', 'a', '"v1"', '4', '1', '3', '100', '4');
    const cache = createCache({ capacity: 4 });
    await expect(cache.get('a')).resolves.toBeUndefined();
    await cache.put('a', 'v3');
    await cache.clear();
    expect(await redis.hget(`{${namespace}}:data`, 'a')).toBe('"v1"');
    expect(await redis.exists(...ownedKeys())).toBe(0);
  });

  it('expires cold values at the deadline and preserves their last use as b1 history', async () => {
    const cache = createCache({ capacity: 4, lruTtlMs: 10000, lfuTtlMs: 30000 });
    await cache.put('a', 'a');
    const lastUse = await redis.hget(key('lastUsed'), 'a');
    const deadline = Number(await redis.hget(key('expiresAt'), 'a'));
    await advanceTo(deadline);
    await expect(cache.get('a')).resolves.toBeUndefined();
    expect(await redis.hget(key('lists'), 'a')).toBe('b1');
    expect(await redis.hget(key('lastUsed'), 'a')).toBe(lastUse);
    expect(await redis.hget(key('freq'), 'a')).toBe('1');
    expect(await redis.hget(key('expiresAt'), 'a')).toBeNull();
    await expectConsistent(4);
  });

  it('renews on hits and replacements without duplicate expiration nodes', async () => {
    const cache = createCache({
      capacity: 4, promotionThreshold: 100, lruTtlMs: 10000, lfuTtlMs: 30000,
    });
    await cache.put('a', 'first');
    await cache.put('b', 'b');
    const oldDeadline = Number(await redis.hget(key('expiresAt'), 'a'));
    await advanceTo(oldDeadline - 1);
    await expect(cache.get('a')).resolves.toBe('first');
    const renewed = Number(await redis.hget(key('expiresAt'), 'a'));
    expect(renewed).toBe(oldDeadline - 1 + 10000);
    expect(await redis.hget(key('expiryTails'), 'lru')).toBe('a');
    await advanceTo(oldDeadline);
    await expect(cache.get('a')).resolves.toBe('first');
    const frequency = await redis.hget(key('freq'), 'a');
    await advanceTo(oldDeadline + 1000);
    await cache.put('a', 'replacement');
    expect(await redis.hget(key('freq'), 'a')).toBe(frequency);
    expect(Number(await redis.hget(key('expiresAt'), 'a'))).toBe(oldDeadline + 11000);
    await expectConsistent(4);
  });

  it('uses the longer TTL on promotion and resets the shorter TTL on demotion', async () => {
    const cache = createCache({
      capacity: 2, promotionThreshold: 2, lruTtlMs: 10000, lfuTtlMs: 30000,
    });
    await cache.put('hot', 'hot');
    await cache.get('hot');
    expect(await redis.hget(key('expiryLists'), 'hot')).toBe('lfu');
    const hotUse = Number(await redis.hget(key('lastUsed'), 'hot'));
    expect(Number(await redis.hget(key('expiresAt'), 'hot'))).toBe(hotUse + 30000);
    await advanceTo(hotUse + 5000);
    await cache.put('candidate', 'candidate');
    await cache.get('candidate'); // equal frequency: remains cold
    await cache.get('candidate'); // stronger: demotes hot and promotes candidate
    expect(await redis.hget(key('lists'), 'hot')).toBe('lru');
    expect(await redis.hget(key('expiryLists'), 'hot')).toBe('lru');
    expect(Number(await redis.hget(key('expiresAt'), 'hot'))).toBe(hotUse + 15000);
    expect(await redis.hget(key('expiryLists'), 'candidate')).toBe('lfu');
    expect(Number(await redis.hget(key('expiresAt'), 'candidate'))).toBe(hotUse + 35000);
    expect(Number(await redis.hget(key('lastUsed'), 'hot'))).toBe(hotUse);
    expect(await cache.getStats()).toMatchObject({ promotions: 2, demotions: 1, lruEvictions: 0, lfuEvictions: 0 });
    await expectConsistent(2);
  });

  it('decays a ghost from its previous lastUsed time before considering hot promotion', async () => {
    const cache = createCache({
      capacity: 4, promotionThreshold: 3, lruTtlMs: 10000, lfuTtlMs: 30000, ghostHalfLifeMs: 10000,
    });
    await cache.put('popular', 'popular');
    for (let i = 1; i < 80; i++) await cache.get('popular');
    const lastUse = Number(await redis.hget(key('lastUsed'), 'popular'));
    await advanceTo(lastUse + 30000);
    await expect(cache.get('popular')).resolves.toBeUndefined();
    expect(await redis.hget(key('lists'), 'popular')).toBe('b2');
    expect(Number(await redis.hget(key('lastUsed'), 'popular'))).toBe(lastUse);
    await cache.put('popular', 'refilled');
    expect(await redis.hget(key('freq'), 'popular')).toBe('11'); // floor(80 / 8) + refill
    expect(await redis.hget(key('lists'), 'popular')).toBe('hot:11');
    expect(Number(await redis.hget(key('lastUsed'), 'popular'))).toBe(lastUse + 30000);
    expect(await cache.getStats()).toMatchObject({
      lfuExpirations: 1, b2Misses: 1, expiredMisses: 1, b2Restores: 1,
      ghostDecays: 1, inserts: 2, updates: 0, lfuEvictions: 0,
    });
    await expectConsistent(4);
  });

  it('lets very old ghost history decay to a cold admission without exponent overflow', async () => {
    const cache = createCache({
      capacity: 4, promotionThreshold: 2, lruTtlMs: 10000, lfuTtlMs: 30000, ghostHalfLifeMs: 1000,
    });
    await cache.put('old', 'old');
    await cache.get('old');
    const lastUse = Number(await redis.hget(key('lastUsed'), 'old'));
    await advanceTo(lastUse + 100000);
    await cache.cleanupExpired();
    await cache.put('old', 'returned');
    expect(await redis.hget(key('freq'), 'old')).toBe('1');
    expect(await redis.hget(key('lists'), 'old')).toBe('lru');
    expect(Number(await redis.hget(key('expiresAt'), 'old'))).toBe(lastUse + 110000);
    await expectConsistent(4);
  });

  it('bounds each cleanup batch and checks an accessed expired key beyond that budget', async () => {
    const cache = createCache({
      capacity: 8, ghostCapacity: 8, cleanupBatchSize: 2, lruTtlMs: 10000, lfuTtlMs: 30000,
    });
    for (let i = 0; i < 7; i++) await cache.put(`key:${i}`, i);
    const deadline = Number(await redis.hget(key('expiresAt'), 'key:6'));
    await advanceTo(deadline);
    await expect(cache.cleanupExpired()).resolves.toBe(2);
    expect(await redis.hlen(key('data'))).toBe(5);
    await expect(cache.get('key:6')).resolves.toBeUndefined(); // target plus two queued entries
    expect(await redis.hlen(key('data'))).toBe(2);
    await expect(cache.cleanupExpired()).resolves.toBe(2);
    await expect(cache.cleanupExpired()).resolves.toBe(0);
    expect(await redis.hlen(key('data'))).toBe(0);
    expect(await cache.getStats()).toMatchObject({
      cleanupCalls: 3, cleanupExpiredEntries: 6, lruExpirations: 7,
      expiredMisses: 1, lruEvictions: 0,
    });
    await expectConsistent(8);
  });

  it('cleans both expiry queues in deadline order and forgets pruned ghost timestamps', async () => {
    const cache = createCache({
      capacity: 6, ghostCapacity: 1, promotionThreshold: 2,
      lruTtlMs: 10000, lfuTtlMs: 30000, cleanupBatchSize: 2,
    });
    await cache.put('hot', 'hot');
    await cache.get('hot');
    for (const name of ['cold1', 'cold2', 'cold3']) await cache.put(name, name);
    const coldDeadline = Number(await redis.hget(key('expiresAt'), 'cold3'));
    await advanceTo(coldDeadline);
    await expect(cache.cleanupExpired()).resolves.toBe(2);
    expect(await redis.hget(key('lists'), 'cold2')).toBe('b1');
    expect(await redis.hget(key('lastUsed'), 'cold1')).toBeNull();
    await expect(cache.cleanupExpired()).resolves.toBe(1);
    expect(await redis.hget(key('expiryHeads'), 'lfu')).toBe('hot');
    await advanceTo(Number(await redis.hget(key('expiresAt'), 'hot')));
    await expect(cache.cleanupExpired()).resolves.toBe(1);
    expect(await redis.hget(key('lists'), 'hot')).toBe('b2');
    await expectConsistent(6, 1);
  });

  it('refills an expired value through the ghost path rather than renewing its old score', async () => {
    const cache = createCache({
      capacity: 4, promotionThreshold: 2, lruTtlMs: 10000, lfuTtlMs: 30000, ghostHalfLifeMs: 10000,
    });
    await cache.put('a', 'first');
    await cache.get('a');
    await advanceTo(Number(await redis.hget(key('expiresAt'), 'a')));
    await cache.put('a', 'fresh');
    expect(await redis.hget(key('freq'), 'a')).toBe('1');
    expect(await redis.hget(key('lists'), 'a')).toBe('lru');
    await expect(cache.get('a')).resolves.toBe('fresh');
    await expectConsistent(4);
  });

  it('keeps resident scores intact across maintenance calls and large idle gaps', async () => {
    const cache = createCache({ capacity: 4, lruTtlMs: 1000000, lfuTtlMs: 3000000 });
    await cache.put('a', 'a');
    for (let i = 1; i < 20; i++) await cache.get('a');
    const lastUse = Number(await redis.hget(key('lastUsed'), 'a'));
    await advanceTo(lastUse + 500000);
    await expect(cache.cleanupExpired()).resolves.toBe(0);
    expect(await redis.hget(key('freq'), 'a')).toBe('20');
    await expect(cache.get('a')).resolves.toBe('a');
    expect(await redis.hget(key('freq'), 'a')).toBe('21');
    expect(await redis.hget(key('state'), 'ticks')).toBeNull();
    await expectConsistent(4);
  });

  it('deletes expired history and all deadline links, and clear also removes expiry state', async () => {
    const cache = createCache({ capacity: 4 });
    await cache.put('', 'empty ID');
    await cache.put('b', 'b');
    await advanceTo(Number(await redis.hget(key('expiresAt'), '')));
    await expect(cache.delete('')).resolves.toBe(false);
    expect(await redis.hget(key('lastUsed'), '')).toBeNull();
    expect(await redis.hget(key('freq'), '')).toBeNull();
    await expectConsistent(4);
    await cache.clear();
    expect(await redis.exists(...ownedKeys())).toBe(0);
  });

  it('keeps an unprocessed expired hot victim as a ghost rather than renewing it on demotion', async () => {
    const cache = createCache({
      capacity: 8, initialLruRatio: 0.875, promotionThreshold: 2, cleanupBatchSize: 1,
      lruTtlMs: 10000, lfuTtlMs: 30000,
    });
    // Three older cold deadlines keep the foreground cleanup budget occupied.
    for (const name of ['c1', 'c2', 'c3']) await cache.put(name, name);
    await cache.put('hot', 'hot');
    await cache.get('hot');
    const deadline = Number(await redis.hget(key('expiresAt'), 'hot'));
    // Create a live candidate just before hot expires, while expiring at most
    // one earlier cold entry on each call.
    await advanceTo(deadline - 1);
    await cache.put('candidate', 'candidate');
    await advanceTo(deadline);
    await cache.get('candidate');
    expect(await redis.hget(key('lists'), 'hot')).toBe('b2');
    expect(await redis.hget(key('data'), 'hot')).toBeNull();
    expect(await redis.hget(key('expiresAt'), 'hot')).toBeNull();
    expect(await cache.getStats()).toMatchObject({
      lruExpirations: 2, lfuExpirations: 1, cleanupExpiredEntries: 2,
      promotions: 2, demotions: 0, lfuEvictions: 0,
    });
    await expectConsistent(8);
  });

  it('preserves all links through seeded renewals, expirations, refills, and cleanup calls', async () => {
    const cache = createCache({
      capacity: 8, ghostCapacity: 4, promotionThreshold: 2, cleanupBatchSize: 2,
      lruTtlMs: 100, lfuTtlMs: 300, ghostHalfLifeMs: 50,
    });
    await cache.put('prime', 'prime');
    await advanceTo(Number(await redis.hget(key('state'), 'lastNow')) + 100000);
    let seed = 881;
    const random = () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed;
    };
    for (let i = 0; i < 120; i++) {
      const hashes = await metadata();
      const now = Number(hashes.state!.lastNow) + random() % 81;
      await advanceTo(now);
      const logicalKey = ['', 'a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'][random() % 9]!;
      const operation = random() % 10;
      if (operation < 4) {
        await cache.put(logicalKey, { i });
      } else if (operation < 8) {
        const raw = hashes.data![logicalKey];
        const live = raw !== undefined && Number(hashes.expiresAt![logicalKey]) > now;
        await expect(cache.get(logicalKey)).resolves.toEqual(live ? JSON.parse(raw!) : undefined);
      } else if (operation === 8) {
        await cache.delete(logicalKey);
      } else {
        expect(await cache.cleanupExpired()).toBeLessThanOrEqual(2);
      }
      await expectConsistent(8, 4);
    }
  }, 30000);

  it.each([
    { capacity: 2, initialLruRatio: 0.5, promotionThreshold: 2, ghostCapacity: 1 },
    { capacity: 7, initialLruRatio: 0.3, promotionThreshold: 3, ghostCapacity: 3 },
    { capacity: 12, initialLruRatio: 0.5, promotionThreshold: 2, ghostCapacity: 12 },
  ])('matches non-expiring v1 decisions with global aging disabled through a seeded mixed trace: %j', async options => {
    referenceNamespaces.add(namespace);
    const target = Math.max(1, Math.min(options.capacity - 1,
      Math.round(options.capacity * options.initialLruRatio)));
    const config = [options.capacity, target, options.promotionThreshold,
      options.ghostCapacity, 60000, 300000, 300000, 20, options.capacity].map(String);
    const referenceConfig = [options.capacity, target, options.promotionThreshold,
      1000000000, options.ghostCapacity].map(String);
    let seed = 2917 + options.capacity;
    const random = () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed;
    };
    for (let i = 0; i < 350; i++) {
      const roll = random() % 100;
      const operation = roll < 40 ? 'put' : roll < 90 ? 'get' : roll < 99 ? 'delete' : 'clear';
      const logicalKey = ['', '0', 'b1', 'hot:1', 'firstBucket', '🔑', 'x', 'y', 'z'][random() % 9]!;
      const args = [operation, logicalKey, operation === 'put' ? JSON.stringify({ i }) : ''];
      const actual = await redis.fcall(REDIS_ADAPTIVE_FUNCTION, keys().length, ...keys(), ...args, ...config, randomUUID(), 'key');
      const expected = await redis.fcall('adaptive_cache_v1_execute', 8, ...referenceKeys(), ...args, ...referenceConfig);
      expect({ operation: i, result: actual }).toEqual({ operation: i, result: expected });

      const [hashes, oldData, oldFreq, oldState, cold, ghosts1, ghosts2, hot] = await Promise.all([
        metadata(),
        redis.hgetall(`{${namespace}}:data`),
        redis.hgetall(`{${namespace}}:freq`),
        redis.hgetall(`{${namespace}}:state`),
        redis.zrange(`{${namespace}}:lru`, '0', '-1'),
        redis.zrange(`{${namespace}}:b1`, '0', '-1'),
        redis.zrange(`{${namespace}}:b2`, '0', '-1'),
        redis.zrange(`{${namespace}}:lfu`, '0', '-1'),
      ]);
      expect({ operation: i, data: hashes.data, frequencies: hashes.freq })
        .toEqual({ operation: i, data: oldData, frequencies: oldFreq });
      for (const field of ['target', 'clock']) {
        expect(hashes.state![field]).toBe(oldState[field]);
      }
      expect(walk(hashes, 'lru')).toEqual(cold);
      expect(walk(hashes, 'b1')).toEqual(ghosts1);
      expect(walk(hashes, 'b2')).toEqual(ghosts2);
      expect(hotOrder(hashes)).toEqual(hot.map(member => member.slice(17)));
    }
    await expectConsistent(options.capacity, options.ghostCapacity);
  }, 30_000);

  it('preserves capacity and metadata invariants under concurrent mixed operations', async () => {
    const first = createCache({ capacity: 8, ghostCapacity: 3 });
    const second = createCache({ capacity: 8, ghostCapacity: 3 }, namespace, secondRedis!);
    await Promise.all(Array.from({ length: 120 }, async (_, i) => {
      const cache = i % 2 ? first : second;
      const logicalKey = `key:${i % 19}`;
      await cache.put(logicalKey, { i });
      await cache.get(logicalKey);
      if (i % 7 === 0) await cache.delete(logicalKey);
    }));
    await expectConsistent(8, 3);
  });
});
