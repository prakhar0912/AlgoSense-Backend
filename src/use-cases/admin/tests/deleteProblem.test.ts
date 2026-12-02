import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import DeleteProblem from '../deleteProblem.js';
import type { IProblemDAO } from '../../../interfaces/problem/problemDAO.js';
import type { ICacheWithGenerations } from '../../../interfaces/cache.js';
import type { Problem } from '../../../entities/problem.js';

type PublicProblemCache = ICacheWithGenerations<Omit<Problem, 'approaches' | 'hints' | 'evaluation_criteria'>>;

describe('DeleteProblem', () => {
  let deleteProblemDAO: jest.MockedFunction<IProblemDAO['delete']>;
  let problemDAO: IProblemDAO;
  let deleteProblem: DeleteProblem;
  let invalidateProblem: jest.MockedFunction<PublicProblemCache['invalidateProblem']>;

  beforeEach(() => {
    deleteProblemDAO = jest.fn<IProblemDAO['delete']>();
    problemDAO = { delete: deleteProblemDAO } as unknown as IProblemDAO;
    invalidateProblem = jest.fn<PublicProblemCache['invalidateProblem']>().mockResolvedValue(undefined);
    deleteProblem = new DeleteProblem(problemDAO, { invalidateProblem } as unknown as PublicProblemCache);
  });

  afterEach(() => jest.restoreAllMocks());

  describe('successful deletion', () => {
    it('returns true when the DAO deletes the problem successfully', async () => {
      // Arrange
      deleteProblemDAO.mockResolvedValueOnce({ id: 'problem-123', slug: 'two-sum', success: true });

      // Act
      const result = await deleteProblem.call('problem-123');

      // Assert
      expect(deleteProblemDAO).toHaveBeenCalledTimes(1);
      expect(deleteProblemDAO).toHaveBeenCalledWith('problem-123');
      expect(result).toBe(true);
      expect(invalidateProblem).toHaveBeenCalledWith({ id: 'problem-123', oldSlug: 'two-sum' });
    });

    it('returns false when the DAO reports that nothing was deleted', async () => {
      // Arrange
      deleteProblemDAO.mockResolvedValueOnce({ id: 'problem-123', slug: '', success: false });

      // Act
      const result = await deleteProblem.call('problem-123');

      // Assert
      expect(deleteProblemDAO).toHaveBeenCalledTimes(1);
      expect(deleteProblemDAO).toHaveBeenCalledWith('problem-123');
      expect(result).toBe(false);
      expect(invalidateProblem).not.toHaveBeenCalled();
    });

    it.each([
      ['a normal problem id', 'problem-123'],
      ['an empty problem id', ''],
      ['a whitespace problem id', '   '],
      ['a long problem id', 'problem-' + 'x'.repeat(64)],
      ['a unicode problem id', 'problem-Δειγμα'],
      ['a numeric-looking problem id', '000123'],
    ])('forwards %s unchanged to the DAO', async (_label, problemId) => {
      // Arrange
      deleteProblemDAO.mockResolvedValueOnce({ id: problemId, slug: 'two-sum', success: true });

      // Act
      const result = await deleteProblem.call(problemId);

      // Assert
      expect(deleteProblemDAO).toHaveBeenCalledTimes(1);
      expect(deleteProblemDAO).toHaveBeenCalledWith(problemId);
      expect(result).toBe(true);
    });
  });

  it('keeps a successful deletion successful if cache invalidation fails', async () => {
    const log = jest.spyOn(console, 'log').mockImplementation(() => {});
    deleteProblemDAO.mockResolvedValueOnce({ id: 'problem-123', slug: 'two-sum', success: true });
    invalidateProblem.mockRejectedValueOnce(new Error('Redis unavailable'));

    await expect(deleteProblem.call('problem-123')).resolves.toBe(true);
    expect(log).toHaveBeenCalledWith('Unable to invalidate cache keys pertaining to this deletion');
  });

  it('waits for deletion to finish before invalidating the returned ID and slug', async () => {
    let complete!: (result: Awaited<ReturnType<IProblemDAO['delete']>>) => void;
    deleteProblemDAO.mockImplementationOnce(() => new Promise(resolve => { complete = resolve; }));
    const pending = deleteProblem.call('requested-id');
    expect(invalidateProblem).not.toHaveBeenCalled();

    complete({ id: 'returned-id', slug: 'deleted-slug', success: true });
    await expect(pending).resolves.toBe(true);
    expect(invalidateProblem).toHaveBeenCalledTimes(1);
    expect(invalidateProblem).toHaveBeenCalledWith({ id: 'returned-id', oldSlug: 'deleted-slug' });
  });

  describe('dao failure', () => {
    it('wraps an Error thrown by the DAO in an InternalServerError and keeps the original error', async () => {
      // Arrange
      const originalError = new Error('database unavailable');
      deleteProblemDAO.mockRejectedValueOnce(originalError);

      // Act
      const promise = deleteProblem.call('problem-123');

      // Assert
      await expect(promise).rejects.toMatchObject({
        name: 'InternalServerError',
        message: 'Unable to delete the problem in the DB',
        httpStatusCode: 500,
        originalError,
      });
      expect(deleteProblemDAO).toHaveBeenCalledTimes(1);
      expect(deleteProblemDAO).toHaveBeenCalledWith('problem-123');
    });

    it('wraps a non-Error rejection from the DAO in an InternalServerError and keeps the original value', async () => {
      // Arrange
      const originalError = 'database failure';
      deleteProblemDAO.mockRejectedValueOnce(originalError);

      // Act
      const promise = deleteProblem.call('problem-123');

      // Assert
      await expect(promise).rejects.toMatchObject({
        name: 'InternalServerError',
        message: 'Unable to delete the problem in the DB',
        httpStatusCode: 500,
        originalError,
      });
      expect(deleteProblemDAO).toHaveBeenCalledTimes(1);
      expect(deleteProblemDAO).toHaveBeenCalledWith('problem-123');
    });

    it.each([
      ['empty string id', ''],
      ['whitespace id', '   '],
    ])('still wraps DAO failures for %s', async (_label, problemId) => {
      // Arrange
      const originalError = new Error('database unavailable');
      deleteProblemDAO.mockRejectedValueOnce(originalError);

      // Act
      const promise = deleteProblem.call(problemId);

      // Assert
      await expect(promise).rejects.toMatchObject({
        name: 'InternalServerError',
        message: 'Unable to delete the problem in the DB',
        httpStatusCode: 500,
        originalError,
      });
      expect(deleteProblemDAO).toHaveBeenCalledWith(problemId);
    });
  });
});
