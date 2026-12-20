import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import {
  RedisAdaptiveCache,
  REDIS_ADAPTIVE_FUNCTION,
  REDIS_ADAPTIVE_INVALIDATE_FUNCTION,
  type RedisAdaptiveOptions,
  type RedisFunctionClient,
} from '../redisAdaptiveCache.js';
import { CACHE_STAT_COUNTERS, CACHE_STAT_GAUGES } from '../cacheStats.js';

describe('RedisAdaptiveCache client contract', () => {
  let fcall: jest.MockedFunction<RedisFunctionClient['fcall']>;
  let cache: RedisAdaptiveCache<unknown>;

  beforeEach(() => {
    fcall = jest.fn<RedisFunctionClient['fcall']>();
    cache = new RedisAdaptiveCache({ fcall }, 'test:public:v1', { capacity: 10 });
  });

  it('passes the versioned hash keys and effective options to FCALL', async () => {
    fcall.mockResolvedValueOnce('{"id":"123"}');
    await expect(cache.get('id:123')).resolves.toEqual({ id: '123' });
    expect(fcall).toHaveBeenCalledWith(
      REDIS_ADAPTIVE_FUNCTION,
      21,
      ...['data', 'freq', 'state', 'lists', 'prev', 'next', 'heads', 'tails',
        'sizes', 'bucketPrev', 'bucketNext', 'hotTime', 'lastUsed', 'expiresAt',
        'expiryPrev', 'expiryNext', 'expiryHeads', 'expiryTails', 'expiryLists']
        .map(suffix => `{test:public:v1}:v7:cache:test:public:v1:${suffix}`),
      '{test:public:v1}:v7:cache:test:public:v1:generations',
      '{test:public:v1}:v7:cache:test:public:v1:entryTokens',
      'get', 'id:123', '', '10', '3', '3', '10', '60000', '300000', '300000', '20', '10',
      '', 'key',
    );
  });

  it('distinguishes a miss from a cached JSON null', async () => {
    fcall.mockResolvedValueOnce(null).mockResolvedValueOnce('null');
    await expect(cache.get('missing')).resolves.toBeUndefined();
    await expect(cache.get('nullable')).resolves.toBeNull();
  });

  it('preserves JSON serialization and rejects unserializable values before Redis', async () => {
    fcall.mockResolvedValueOnce(1);
    await cache.put('id:123', { title: 'Two Sum', topics: ['arrays'] });
    expect(fcall.mock.calls[0]?.slice(23, 26)).toEqual([
      'put', 'id:123', '{"title":"Two Sum","topics":["arrays"]}',
    ]);
    fcall.mockClear();
    await expect(cache.put('undefined', undefined)).rejects.toThrow('JSON serializable');
    await expect(cache.put('bigint', 1n)).rejects.toThrow(TypeError);
    expect(fcall).not.toHaveBeenCalled();
  });

  it('rejects invalid replies and malformed JSON', async () => {
    fcall.mockResolvedValueOnce(42).mockResolvedValueOnce('{bad json}').mockResolvedValueOnce('OK');
    await expect(cache.get('unexpected')).rejects.toThrow('Unexpected Redis cache response');
    await expect(cache.get('malformed')).rejects.toThrow(SyntaxError);
    await expect(cache.put('wrong-ack', {})).rejects.toThrow('Unexpected Redis cache response');
  });

  it('propagates missing-function and connection failures for caller-controlled fallback', async () => {
    const error = new Error('ERR Function not found');
    fcall.mockRejectedValue(error);
    await expect(cache.get('id:123')).rejects.toBe(error);
    await expect(cache.put('id:123', {})).rejects.toBe(error);
    await expect(cache.delete('id:123')).rejects.toBe(error);
    await expect(cache.clear()).rejects.toBe(error);
    await expect(cache.cleanupExpired()).rejects.toBe(error);
    await expect(cache.getStats()).rejects.toBe(error);
    await expect(cache.resetStats()).rejects.toBe(error);
    await expect(cache.getGeneration('a')).rejects.toBe(error);
    await expect(cache.getWithToken('a')).rejects.toBe(error);
    await expect(cache.invalidate('a')).rejects.toBe(error);
    await expect(cache.invalidateMany([{ namespace: 'other', all: true }])).rejects.toBe(error);
  });

  it('maps delete acknowledgments and sends a namespace reset', async () => {
    fcall.mockResolvedValueOnce(1).mockResolvedValueOnce(0).mockResolvedValueOnce(1);
    await expect(cache.delete('present')).resolves.toBe(true);
    await expect(cache.delete('missing')).resolves.toBe(false);
    await cache.clear();
    expect(fcall.mock.calls[2]?.slice(23, 26)).toEqual(['clear', '', '']);
  });

  it('validates bounded cleanup counts', async () => {
    fcall.mockResolvedValueOnce(0).mockResolvedValueOnce(20)
      .mockResolvedValueOnce(21).mockResolvedValueOnce(-1);
    await expect(cache.cleanupExpired()).resolves.toBe(0);
    await expect(cache.cleanupExpired()).resolves.toBe(20);
    await expect(cache.cleanupExpired()).rejects.toThrow('Unexpected Redis cache response');
    await expect(cache.cleanupExpired()).rejects.toThrow('Unexpected Redis cache response');
    expect(fcall.mock.calls[0]?.slice(23, 26)).toEqual(['cleanup', '', '']);
  });

  const uuid = '12345678-1234-4123-8123-123456789abc';
  const token = `0:${uuid}:1:${uuid}`;
  const epoch = `0:${uuid}`;

  it('captures tokens and distinguishes cached null from a token-aware miss', async () => {
    fcall.mockResolvedValueOnce(token).mockResolvedValueOnce([null, token]).mockResolvedValueOnce(['null', token]);
    await expect(cache.getGeneration('id:123')).resolves.toBe(token);
    await expect(cache.getWithToken('id:123')).resolves.toEqual({ value: undefined, token });
    await expect(cache.getWithToken('query')).resolves.toEqual({ value: null, token });
    expect(fcall.mock.calls[2]?.slice(-2)).toEqual([expect.stringMatching(/^[0-9a-f-]{36}$/), 'key']);
  });

  it('sends conditional fills and keeps UUID generation inside invalidation methods', async () => {
    fcall.mockResolvedValueOnce(1).mockResolvedValueOnce(0).mockResolvedValueOnce(1).mockResolvedValueOnce(1);
    await expect(cache.putIfToken('id:123', { id: '123' }, token)).resolves.toBe(true);
    await expect(cache.putIfToken('id:123', {}, token)).resolves.toBe(false);
    await cache.invalidateMany([
      { namespace: 'test:public:v1', keys: ['id:123', 'slug:two-sum', 'slug:two-sum'] },
      { namespace: 'search', all: true },
    ]);
    await cache.invalidate('id:123');
    expect(fcall.mock.calls[0]?.slice(-2)).toEqual([token, 'key']);
    const invalidation = fcall.mock.calls[2]!;
    expect(invalidation).toEqual([
      REDIS_ADAPTIVE_INVALIDATE_FUNCTION, 2,
      '{test:public:v1}:v7:cache:test:public:v1:generations',
      '{test:public:v1}:v7:cache:search:generations',
      expect.stringMatching(/^[0-9a-f-]{36}$/),
      JSON.stringify([['key:id:123', 'key:slug:two-sum'], ['epoch']]),
    ]);
    expect(invalidation.at(-2)).not.toBe(fcall.mock.calls[3]![35]);
  });

  it('rejects malformed token replies and inputs before any mutation', async () => {
    fcall.mockResolvedValueOnce('bad').mockResolvedValueOnce(['{}', 'bad']).mockResolvedValueOnce([42, token]);
    await expect(cache.getGeneration('a')).rejects.toThrow('token response');
    await expect(cache.getWithToken('a')).rejects.toThrow('token response');
    await expect(cache.getWithToken('a')).rejects.toThrow('Unexpected Redis cache response');
    fcall.mockClear();
    await expect(cache.putIfToken('a', {}, 'bad')).rejects.toThrow('Invalid cache generation token');
    await expect(cache.getGeneration(null as never)).rejects.toThrow('Cache key must be a string');
    await expect(cache.getWithToken(42 as never)).rejects.toThrow('Cache key must be a string');
    await expect(cache.invalidate()).rejects.toThrow('Cache key must be a string');
    expect(fcall).not.toHaveBeenCalled();
  });

  it('decodes a stats snapshot and computes a fractional hit rate', async () => {
    const values: Record<string, number> = { gets: 4, hits: 3, misses: 1, sinceMs: 1000, sampledAtMs: 2000 };
    const reply = [...CACHE_STAT_COUNTERS, ...CACHE_STAT_GAUGES].flatMap(field => [field, values[field] ?? 0]);
    fcall.mockResolvedValueOnce(reply).mockResolvedValueOnce(1);
    await expect(cache.getStats()).resolves.toMatchObject({ ...values, hitRate: 0.75 });
    await cache.resetStats();
    expect(fcall.mock.calls[0]?.slice(23, 26)).toEqual(['stats', '', '']);
    expect(fcall.mock.calls[1]?.slice(23, 26)).toEqual(['resetStats', '', '']);
  });

  it('returns a zero hit rate before any requests and rejects malformed stats', async () => {
    const reply = [...CACHE_STAT_COUNTERS, ...CACHE_STAT_GAUGES].flatMap(field => [field, 0]);
    fcall.mockResolvedValueOnce(reply);
    await expect(cache.getStats()).resolves.toMatchObject({ gets: 0, hitRate: 0 });
    for (const invalid of [null, [], reply.slice(2), ['wrong', ...reply.slice(1)],
      [reply[0], '0', ...reply.slice(2)], [reply[0], -1, ...reply.slice(2)],
      [reply[0], Number.MAX_SAFE_INTEGER + 1, ...reply.slice(2)]]) {
      fcall.mockResolvedValueOnce(invalid);
      await expect(cache.getStats()).rejects.toThrow('Unexpected Redis cache stats response');
    }
    fcall.mockResolvedValueOnce('OK');
    await expect(cache.resetStats()).rejects.toThrow('Unexpected Redis cache response');
  });

  it.each<RedisAdaptiveOptions>([
    { capacity: 1 },
    { capacity: 2.5 },
    { capacity: Number.NaN },
    { capacity: 10, initialLruRatio: -0.1 },
    { capacity: 10, initialLruRatio: 1.1 },
    { capacity: 10, promotionThreshold: 1 },
    { capacity: 10, ghostCapacity: 0 },
    { capacity: 10, invalidatedCapacity: 0 },
    { capacity: 10, invalidatedCapacity: 1.5 },
    { capacity: 10, invalidatedCapacity: Number.NaN },
    { capacity: 10, lruTtlMs: 0 },
    { capacity: 10, lruTtlMs: 1000, lfuTtlMs: 999 },
    { capacity: 10, lfuTtlMs: Number.NaN },
    { capacity: 10, ghostHalfLifeMs: 0 },
    { capacity: 10, cleanupBatchSize: 0 },
    { capacity: 10, cleanupBatchSize: 1001 },
    { capacity: 10, invalidationMode: 'search' as never },
  ])('rejects invalid options before any Redis calls: %j', options => {
    expect(() => new RedisAdaptiveCache({ fcall }, 'test', options)).toThrow('Invalid cache options');
    expect(fcall).not.toHaveBeenCalled();
  });

  it.each(['', 'cache{other}', 'cache}'])('rejects namespaces that could change the hash slot: %s', namespace => {
    expect(() => new RedisAdaptiveCache({ fcall }, namespace, { capacity: 10 }))
      .toThrow('Invalid cache namespace');
  });

  it.each(['', 'other{slot}', 'other}'])('rejects invalid generation names: %s', generationName => {
    expect(() => new RedisAdaptiveCache({ fcall }, 'test', { capacity: 10, generationName }))
      .toThrow('Invalid cache generation name');
  });

  it('keeps registries separate when two caches use the same generationName', async () => {
    const first = new RedisAdaptiveCache({ fcall }, 'first', { capacity: 10, generationName: 'family' });
    const second = new RedisAdaptiveCache({ fcall }, 'second', { capacity: 10, generationName: 'family' });
    fcall.mockResolvedValue(null);
    await first.get('a');
    await second.get('a');
    expect(fcall.mock.calls[0]?.[21]).toBe('{family}:v7:cache:first:generations');
    expect(fcall.mock.calls[1]?.[21]).toBe('{family}:v7:cache:second:generations');
    expect(fcall.mock.calls[0]?.[1]).toBe(21);
    expect(fcall.mock.calls[1]?.[1]).toBe(21);
  });

  it('passes a separate invalidated-history capacity without changing normal ghost capacity', async () => {
    const configured = new RedisAdaptiveCache({ fcall }, 'custom', {
      capacity: 10, ghostCapacity: 3, invalidatedCapacity: 7,
    });
    fcall.mockResolvedValueOnce(null);
    await configured.get('key');
    expect(fcall.mock.calls[0]?.slice(26, 35)).toEqual([
      '10', '3', '3', '3', '60000', '300000', '300000', '20', '7',
    ]);
  });

  it('configures epoch-only reads, fills and invalidation once in the constructor', async () => {
    const wholeCache = new RedisAdaptiveCache({ fcall }, 'searches', { capacity: 10, invalidationMode: 'cache' });
    fcall.mockResolvedValueOnce([null, epoch]).mockResolvedValueOnce(1).mockResolvedValueOnce(1);
    const read = await wholeCache.getWithToken('users:page:1');
    await expect(wholeCache.putIfToken('users:page:1', [], read.token)).resolves.toBe(true);
    await wholeCache.invalidate();
    expect(fcall.mock.calls.map(call => call.at(-1))).toEqual(['cache', 'cache', 'cache']);
    expect(fcall.mock.calls[1]?.slice(-2)).toEqual([epoch, 'cache']);
  });

  it('rejects tokens for the wrong mode and individual-key targets in cache mode', async () => {
    const wholeCache = new RedisAdaptiveCache({ fcall }, 'searches', { capacity: 10, invalidationMode: 'cache' });
    await expect(wholeCache.putIfToken('query', [], token)).rejects.toThrow('Invalid cache generation token');
    await expect(cache.putIfToken('id:1', {}, epoch)).rejects.toThrow('Invalid cache generation token');
    await expect(wholeCache.invalidateMany([{ namespace: 'searches', keys: ['query'] }]))
      .rejects.toThrow('Cache mode requires whole-cache invalidation');
    expect(fcall).not.toHaveBeenCalled();
    fcall.mockResolvedValueOnce(token);
    await expect(wholeCache.getGeneration('query')).rejects.toThrow('Unexpected Redis cache token response');
  });

  it('merges targets and lets whole-cache invalidation supersede keys', async () => {
    fcall.mockResolvedValueOnce(1);
    await cache.invalidateMany([
      { namespace: 'first', keys: ['a', 'a', ''] },
      { namespace: 'first', keys: ['b'] },
      { namespace: 'second', keys: ['a'] },
      { namespace: 'second', all: true },
      { namespace: 'second', keys: ['ignored-by-epoch'] },
      { namespace: 'third', generationName: 'application-supplied-slot', all: true },
    ]);
    expect(fcall).toHaveBeenCalledWith(
      REDIS_ADAPTIVE_INVALIDATE_FUNCTION, 3,
      '{test:public:v1}:v7:cache:first:generations',
      '{test:public:v1}:v7:cache:second:generations',
      '{application-supplied-slot}:v7:cache:third:generations',
      expect.stringMatching(/^[0-9a-f-]{36}$/),
      JSON.stringify([['key:a', 'key:', 'key:b'], ['epoch'], ['epoch']]),
    );
  });

  it('skips an empty invalidation batch and rejects unexpected acknowledgments', async () => {
    await cache.invalidateMany([]);
    expect(fcall).not.toHaveBeenCalled();
    fcall.mockResolvedValueOnce('OK');
    await expect(cache.invalidateMany([{ namespace: 'first', all: true }]))
      .rejects.toThrow('Unexpected Redis cache response');
  });

  it.each([
    null,
    [null],
    [{ namespace: 'bad{slot}', all: true }],
    [{ namespace: 'other', generationName: '', all: true }],
    [{ namespace: 'other' }],
    [{ namespace: 'other', keys: 'a' }],
    [{ namespace: 'other', keys: [42] }],
    [{ namespace: 'other', groups: [''] }],
    [{ namespace: 'other', groups: ['key'] }],
    [{ namespace: 'other', all: 'true' }],
    [{ namespace: 'other', all: true, keys: ['a'] }],
    [{ namespace: 'other', keys: Array(1025).fill('a') }],
    Array.from({ length: 65 }, (_, i) => ({ namespace: `cache:${i}`, all: true })),
  ].map(targets => [targets]))('validates the entire invalidation batch before Redis: %#', async targets => {
    await expect(cache.invalidateMany(targets as never)).rejects.toThrow();
    expect(fcall).not.toHaveBeenCalled();
  });
});
