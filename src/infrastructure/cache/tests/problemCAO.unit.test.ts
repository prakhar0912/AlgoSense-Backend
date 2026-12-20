import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import type { Redis } from 'ioredis';
import type { Problem } from '../../../entities/problem.js';
import type { IPaginated } from '../../../interfaces/paginated.js';
import type { FilterProblemPayload } from '../../../interfaces/problem/problemDAO.js';
import ProblemCAO from '../caos/problemCAO.js';
import { REDIS_ADAPTIVE_INVALIDATE_FUNCTION, type RedisFunctionClient } from '../redisAdaptiveCache.js';

type PublicProblem = Omit<Problem, 'approaches' | 'hints' | 'evaluation_criteria'>;

const canonicalId = '8deea521-9764-466f-922d-8fe590fe1861';
const candidate = '12345678-1234-4123-8123-123456789abc';
const token = `0:${candidate}:0:${candidate}`;
const problem: PublicProblem = {
  id: canonicalId,
  title: 'Two Sum',
  description: 'Find two numbers.',
  rating: 1,
  slug: 'two-sum',
  primary_topics: [],
  secondary_topics: [],
  similar_problems: [],
  difficulty: 'easy',
  deleted_at: null,
};

describe('ProblemCAO UUID cache keys', () => {
  let fcall: jest.MockedFunction<RedisFunctionClient['fcall']>;
  let cao: ProblemCAO;

  beforeEach(() => {
    fcall = jest.fn<RedisFunctionClient['fcall']>();
    cao = new ProblemCAO({ fcall } as unknown as Redis, 'test:problem-generations');
  });

  it.each([
    [canonicalId, canonicalId],
    [canonicalId.toUpperCase(), canonicalId],
    [canonicalId.replaceAll('-', ''), canonicalId],
    [`{${canonicalId.toUpperCase()}}`, canonicalId],
    [`{${canonicalId.replaceAll('-', '')}}`, canonicalId],
    ['8dee-a521-9764-466f-922d-8fe5-90fe-1861', canonicalId],
    ['{8DEE-A5219764-466F922D8FE5-90FE1861}', canonicalId],
    ['{8DEE-A521-9764-466F-922D-8FE5-90FE-1861}', canonicalId],
    ['019b0000000070008000000000000001', '019b0000-0000-7000-8000-000000000001'],
    ['00000000000000000000000000000000', '00000000-0000-0000-0000-000000000000'],
    ['FFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFF', 'ffffffff-ffff-ffff-ffff-ffffffffffff'],
  ])('uses the same canonical UUID for lookup, fill, and invalidation: %s', async (input, expected) => {
    fcall.mockResolvedValueOnce([null, token]).mockResolvedValueOnce(1).mockResolvedValueOnce(1);

    const read = await cao.getProblem(input, 'id');
    expect(await cao.putProblem(input, 'id', { ...problem, id: expected }, read.token)).toBe(true);
    await cao.invalidateProblem(input, 'Old-Slug', 'New-Slug');

    expect(fcall.mock.calls[0]?.[24]).toBe(`id:${expected}`);
    expect(fcall.mock.calls[1]?.[24]).toBe(`id:${expected}`);
    expect(fcall.mock.calls[1]?.slice(-2)).toEqual([read.token, 'key']);
    expect(JSON.parse(fcall.mock.calls[2]!.at(-1) as string)).toEqual([
      [`key:id:${expected}`, 'key:slug:Old-Slug', 'key:slug:New-Slug'],
      ['epoch'],
      ['epoch'],
    ]);
  });

  it('normalizes every allowed optional-hyphen arrangement to the same key', async () => {
    fcall.mockResolvedValue([null, token]);
    const groups = canonicalId.replaceAll('-', '').match(/.{4}/g)!;
    for (let mask = 0; mask < 128; mask++) {
      let input = groups.map((group, i) => `${i > 0 && (mask & (1 << (i - 1))) ? '-' : ''}${group}`).join('');
      if (mask % 2 === 0) input = input.toUpperCase();
      if (mask % 3 === 0) input = `{${input}}`;
      await cao.getProblem(input, 'id');
      expect(fcall.mock.calls.at(-1)?.[24]).toBe(`id:${canonicalId}`);
    }
  });

  it.each([
    '', 'not-a-uuid', '123',
    canonicalId.replaceAll('-', '').slice(1),
    `${canonicalId}0`,
    `{${canonicalId}`, `${canonicalId}}`, `{{${canonicalId}}}`,
    ` ${canonicalId}`, `${canonicalId} `, `${canonicalId}\n`,
    `${canonicalId}\r\n`, `${canonicalId}\0`,
    `-${canonicalId}`, `${canonicalId}-`, canonicalId.replace('-', '--'),
    '8d-eea521-9764-466f-922d-8fe590fe1861',
    canonicalId.replace('8d', '8g'),
    null, undefined, 42,
  ])('rejects malformed UUIDs before any Redis command: %p', async input => {
    await expect(cao.getProblem(input as string, 'id')).rejects.toThrow('Invalid problem UUID');
    await expect(cao.putProblem(input as string, 'id', problem, token)).rejects.toThrow('Invalid problem UUID');
    await expect(cao.invalidateProblem(input as string, 'old-slug')).rejects.toThrow('Invalid problem UUID');
    expect(fcall).not.toHaveBeenCalled();
  });

  it('preserves slug spelling even when it resembles a UUID', async () => {
    const slug = `{${canonicalId.toUpperCase()}}`;
    fcall.mockResolvedValueOnce([null, token]).mockResolvedValueOnce(1);
    const read = await cao.getProblem(slug, 'slug');
    await cao.putProblem(slug, 'slug', problem, read.token);
    expect(fcall.mock.calls[0]?.[24]).toBe(`slug:${slug}`);
    expect(fcall.mock.calls[1]?.[24]).toBe(`slug:${slug}`);
  });
});

describe('ProblemCAO cache routing and invalidation', () => {
  const generationName = 'test:problem-generations';
  const epoch = `0:${candidate}`;
  const registry = (name: string) => `{${generationName}}:v7:cache:algosense:problem:${name}:generations`;
  const page: IPaginated<PublicProblem> = { data: [problem], pagination: { page: 2, perPage: 10 } };
  let fcall: jest.MockedFunction<RedisFunctionClient['fcall']>;
  let cao: ProblemCAO;

  beforeEach(() => {
    fcall = jest.fn<RedisFunctionClient['fcall']>();
    cao = new ProblemCAO({ fcall } as unknown as Redis, generationName);
  });

  it('uses per-key generations for details and separate cache epochs for search and lists', async () => {
    fcall.mockResolvedValueOnce([JSON.stringify(problem), token])
      .mockResolvedValueOnce([null, epoch])
      .mockResolvedValueOnce([null, epoch]);

    await expect(cao.getProblem(canonicalId, 'id')).resolves.toEqual({ value: problem, token });
    await expect(cao.getSearch('two sum', 2, 10)).resolves.toEqual({ value: undefined, token: epoch });
    await expect(cao.getList({}, 2, 10)).resolves.toEqual({ value: undefined, token: epoch });

    expect(fcall.mock.calls.map(call => call[21])).toEqual(['public', 'search', 'list'].map(registry));
    expect(fcall.mock.calls.map(call => call[23])).toEqual(['getWithToken', 'getWithToken', 'getWithToken']);
    expect(fcall.mock.calls.map(call => call.at(-1))).toEqual(['key', 'cache', 'cache']);
  });

  it('uses the same search key and epoch for lookup and conditional fill', async () => {
    const result = {
      data: [{ id: canonicalId, title: 'Two Sum', slug: 'two-sum', rating: 1,
        primary_topics: [], secondary_topics: [], difficulty: 'easy' as const }],
      pagination: { page: 2, perPage: 10 },
    };
    fcall.mockResolvedValueOnce([null, epoch]).mockResolvedValueOnce(1);

    const read = await cao.getSearch('Two: Sum', 2, 10);
    await expect(cao.putSearch('Two: Sum', 2, 10, result, read.token)).resolves.toBe(true);

    expect(fcall.mock.calls.map(call => call[21])).toEqual([registry('search'), registry('search')]);
    expect(fcall.mock.calls.map(call => call[24])).toEqual(['search:Two: Sum:2:10', 'search:Two: Sum:2:10']);
    expect(fcall.mock.calls[1]?.[23]).toBe('putIfToken');
    expect(fcall.mock.calls[1]?.[25]).toBe(JSON.stringify(result));
    expect(fcall.mock.calls[1]?.slice(-2)).toEqual([read.token, 'cache']);
  });

  it.each<FilterProblemPayload>([
    {},
    { difficulty: 'easy' },
    { primary_topics: 'arrays', secondary_topics: 'hash:tables' },
    { difficulty: 'hard', primary_topics: 'graphs', secondary_topics: 'shortest path' },
  ])('uses identical list keys for reading and filling filters %p', async filters => {
    fcall.mockResolvedValueOnce([null, epoch]).mockResolvedValueOnce(1);

    const read = await cao.getList(filters, 2, 10);
    await expect(cao.putList(filters, 2, 10, page, read.token)).resolves.toBe(true);

    expect(fcall.mock.calls[0]?.[21]).toBe(registry('list'));
    expect(fcall.mock.calls[1]?.[21]).toBe(registry('list'));
    expect(fcall.mock.calls[1]?.[24]).toBe(fcall.mock.calls[0]?.[24]);
    expect(fcall.mock.calls[1]?.[25]).toBe(JSON.stringify(page));
    expect(fcall.mock.calls[1]?.slice(-2)).toEqual([read.token, 'cache']);
  });

  it('separates filter values, search terms, pages, and page sizes without depending on filter property order', async () => {
    fcall.mockResolvedValue([null, epoch]);
    await cao.getList({ primary_topics: 'arrays', difficulty: 'easy' }, 1, 10);
    await cao.getList({ difficulty: 'easy', primary_topics: 'arrays' }, 1, 10);
    expect(fcall.mock.calls[0]?.[24]).toBe(fcall.mock.calls[1]?.[24]);
    fcall.mockClear();

    await cao.getList({}, 1, 10);
    await cao.getList({ primary_topics: 'null' }, 1, 10);
    await cao.getList({ primary_topics: 'a:b', secondary_topics: 'c' }, 1, 10);
    await cao.getList({ primary_topics: 'a', secondary_topics: 'b:c' }, 1, 10);
    await cao.getList({}, 2, 10);
    await cao.getList({}, 1, 20);
    await cao.getSearch('two sum', 1, 10);
    await cao.getSearch('three sum', 1, 10);
    await cao.getSearch('two sum', 2, 10);
    await cao.getSearch('two sum', 1, 20);
    expect(new Set(fcall.mock.calls.map(call => call[24])).size).toBe(10);
  });

  it.each([
    ['old-slug', 'new-slug', ['key:slug:old-slug', 'key:slug:new-slug']],
    ['deleted-slug', undefined, ['key:slug:deleted-slug']],
    ['same-slug', 'same-slug', ['key:slug:same-slug']],
  ])('invalidates detail aliases and both collection epochs for %s → %s', async (oldSlug, newSlug, aliases) => {
    fcall.mockResolvedValueOnce(1);

    await cao.invalidateProblem(canonicalId, oldSlug, newSlug);

    expect(fcall).toHaveBeenCalledTimes(1);
    expect(fcall).toHaveBeenCalledWith(
      REDIS_ADAPTIVE_INVALIDATE_FUNCTION, 3,
      registry('public'), registry('search'), registry('list'),
      expect.stringMatching(/^[0-9a-f-]{36}$/),
      JSON.stringify([[`key:id:${canonicalId}`, ...aliases], ['epoch'], ['epoch']]),
    );
  });

  it('invalidates only search and list epochs on creation', async () => {
    fcall.mockResolvedValueOnce(1);
    await cao.invalidateSearchAndList();
    expect(fcall).toHaveBeenCalledTimes(1);
    expect(fcall).toHaveBeenCalledWith(
      REDIS_ADAPTIVE_INVALIDATE_FUNCTION, 2,
      registry('search'), registry('list'), expect.stringMatching(/^[0-9a-f-]{36}$/),
      JSON.stringify([['epoch'], ['epoch']]),
    );
  });

  it('returns rejected conditional fills so callers can detect invalidated reads', async () => {
    fcall.mockResolvedValue(0);
    await expect(cao.putProblem(canonicalId, 'id', problem, token)).resolves.toBe(false);
    await expect(cao.putSearch('two sum', 2, 10, page, epoch)).resolves.toBe(false);
    await expect(cao.putList({}, 2, 10, page, epoch)).resolves.toBe(false);
    expect(fcall).toHaveBeenCalledTimes(3);
  });

  it.each([
    (cache: ProblemCAO) => cache.getProblem(canonicalId, 'id'),
    (cache: ProblemCAO) => cache.putProblem(canonicalId, 'id', problem, token),
    (cache: ProblemCAO) => cache.invalidateProblem(canonicalId, 'old-slug', 'new-slug'),
    (cache: ProblemCAO) => cache.invalidateSearchAndList(),
  ])('propagates Redis failures for caller-controlled fallback: %#', async operation => {
    const error = new Error('Redis unavailable');
    fcall.mockRejectedValueOnce(error);
    await expect(operation(cao)).rejects.toBe(error);
    expect(fcall).toHaveBeenCalledTimes(1);
  });
});
