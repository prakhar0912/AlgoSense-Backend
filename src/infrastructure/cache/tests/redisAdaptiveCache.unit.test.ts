import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import {
  RedisAdaptiveCache,
  REDIS_ADAPTIVE_FUNCTION,
  type RedisAdaptiveOptions,
  type RedisFunctionClient,
} from '../index.js';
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
      22,
      ...['data', 'freq', 'state', 'lists', 'prev', 'next', 'heads', 'tails',
        'sizes', 'bucketPrev', 'bucketNext', 'hotTime', 'lastUsed', 'expiresAt',
        'expiryPrev', 'expiryNext', 'expiryHeads', 'expiryTails', 'expiryLists']
        .map(suffix => `{test:public:v1}:v4:cache:test:public:v1:${suffix}`),
      '{test:public:v1}:v4:generations',
      '{test:public:v1}:v4:cache:test:public:v1:entryTokens',
      '{test:public:v1}:v4:cache:test:public:v1:entryScopes',
      'get', 'id:123', '', '10', '3', '3', '10', '60000', '300000', '300000', '20',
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
    expect(fcall.mock.calls[0]?.slice(24, 27)).toEqual([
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
    await expect(cache.invalidateProblem({ id: '123' })).rejects.toBe(error);
  });

  it('maps delete acknowledgments and sends a namespace reset', async () => {
    fcall.mockResolvedValueOnce(1).mockResolvedValueOnce(0).mockResolvedValueOnce(1);
    await expect(cache.delete('present')).resolves.toBe(true);
    await expect(cache.delete('missing')).resolves.toBe(false);
    await cache.clear();
    expect(fcall.mock.calls[2]?.slice(24, 27)).toEqual(['clear', '', '']);
  });

  it('validates bounded cleanup counts', async () => {
    fcall.mockResolvedValueOnce(0).mockResolvedValueOnce(20)
      .mockResolvedValueOnce(21).mockResolvedValueOnce(-1);
    await expect(cache.cleanupExpired()).resolves.toBe(0);
    await expect(cache.cleanupExpired()).resolves.toBe(20);
    await expect(cache.cleanupExpired()).rejects.toThrow('Unexpected Redis cache response');
    await expect(cache.cleanupExpired()).rejects.toThrow('Unexpected Redis cache response');
    expect(fcall.mock.calls[0]?.slice(24, 27)).toEqual(['cleanup', '', '']);
  });

  const uuid = '12345678-1234-4123-8123-123456789abc';
  const token = `0:${uuid}:1:${uuid}`;

  it('captures tokens and distinguishes cached null from a token-aware miss', async () => {
    fcall.mockResolvedValueOnce(token).mockResolvedValueOnce([null, token]).mockResolvedValueOnce(['null', token]);
    await expect(cache.getGeneration('id:123')).resolves.toBe(token);
    await expect(cache.getWithToken('id:123')).resolves.toEqual({ value: undefined, token });
    await expect(cache.getWithToken('query', 'search')).resolves.toEqual({ value: null, token });
    expect(fcall.mock.calls[2]?.slice(-2)).toEqual([expect.stringMatching(/^[0-9a-f-]{36}$/), 'search']);
  });

  it('sends conditional fills and keeps UUID generation inside invalidation methods', async () => {
    fcall.mockResolvedValueOnce(1).mockResolvedValueOnce(0).mockResolvedValueOnce(1).mockResolvedValueOnce(1);
    await expect(cache.putIfToken('id:123', { id: '123' }, token)).resolves.toBe(true);
    await expect(cache.putIfToken('id:123', {}, token)).resolves.toBe(false);
    await cache.invalidateProblem({ id: '123', oldSlug: 'two-sum', newSlug: 'two-sum' });
    await cache.invalidate('id:123');
    expect(fcall.mock.calls[0]?.slice(-2)).toEqual([token, 'key']);
    const invalidation = fcall.mock.calls[2]!;
    expect(invalidation.slice(-4)).toEqual([expect.stringMatching(/^[0-9a-f-]{36}$/), 'key', 'id:123', 'slug:two-sum']);
    expect(invalidation[35]).not.toBe(fcall.mock.calls[3]![35]);
  });

  it('rejects malformed token replies and inputs before any mutation', async () => {
    fcall.mockResolvedValueOnce('bad').mockResolvedValueOnce(['{}', 'bad']).mockResolvedValueOnce([42, token]);
    await expect(cache.getGeneration('a')).rejects.toThrow('token response');
    await expect(cache.getWithToken('a')).rejects.toThrow('token response');
    await expect(cache.getWithToken('a')).rejects.toThrow('Unexpected Redis cache response');
    fcall.mockClear();
    await expect(cache.putIfToken('a', {}, 'bad')).rejects.toThrow('Invalid cache generation token');
    await expect(cache.getGeneration('a', 'bad' as never)).rejects.toThrow('Invalid cache generation scope');
    await expect(cache.invalidateProblem({ id: '' })).rejects.toThrow('Invalid problem cache invalidation');
    await expect(cache.invalidateProblem({ id: '1', oldSlug: '' })).rejects.toThrow('Invalid problem cache invalidation');
    expect(fcall).not.toHaveBeenCalled();
  });

  it('decodes a stats snapshot and computes a fractional hit rate', async () => {
    const values: Record<string, number> = { gets: 4, hits: 3, misses: 1, sinceMs: 1000, sampledAtMs: 2000 };
    const reply = [...CACHE_STAT_COUNTERS, ...CACHE_STAT_GAUGES].flatMap(field => [field, values[field] ?? 0]);
    fcall.mockResolvedValueOnce(reply).mockResolvedValueOnce(1);
    await expect(cache.getStats()).resolves.toMatchObject({ ...values, hitRate: 0.75 });
    await cache.resetStats();
    expect(fcall.mock.calls[0]?.slice(24, 27)).toEqual(['stats', '', '']);
    expect(fcall.mock.calls[1]?.slice(24, 27)).toEqual(['resetStats', '', '']);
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
    { capacity: 10, lruTtlMs: 0 },
    { capacity: 10, lruTtlMs: 1000, lfuTtlMs: 999 },
    { capacity: 10, lfuTtlMs: Number.NaN },
    { capacity: 10, ghostHalfLifeMs: 0 },
    { capacity: 10, cleanupBatchSize: 0 },
    { capacity: 10, cleanupBatchSize: 1001 },
  ])('rejects invalid options before any Redis calls: %j', options => {
    expect(() => new RedisAdaptiveCache({ fcall }, 'test', options)).toThrow('Invalid cache options');
    expect(fcall).not.toHaveBeenCalled();
  });

  it.each(['', 'cache{other}', 'cache}'])('rejects namespaces that could change the hash slot: %s', namespace => {
    expect(() => new RedisAdaptiveCache({ fcall }, namespace, { capacity: 10 }))
      .toThrow('Invalid cache namespace');
  });

  it('rejects invalid generation families', () => {
    expect(() => new RedisAdaptiveCache({ fcall }, 'test', { capacity: 10, generationNamespace: '' }))
      .toThrow('Invalid cache generation namespace');
  });
});
