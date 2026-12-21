import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import type { Problem } from '../../../entities/index.js';
import type { IProblemCAO, IProblemDAO } from '../../../interfaces/index.js';
import GetProblemByIdForUser from '../getProblemById.js';

const problem: Omit<Problem, 'approaches' | 'hints' | 'evaluation_criteria'> = {
  id: 'problem-123',
  title: 'Two Sum',
  description: 'Find two numbers that add up to a target.',
  rating: 1200,
  slug: 'two-sum',
  primary_topics: ['array'],
  secondary_topics: ['hashTable'],
  similar_problems: [],
  difficulty: 'easy',
  deleted_at: null,
};

describe('GetProblemByIdForUser', () => {
  let findByIdForUsers: jest.MockedFunction<IProblemDAO['findByIdForUsers']>;
  let getProblem: jest.MockedFunction<IProblemCAO['getProblem']>;
  let putProblem: jest.MockedFunction<IProblemCAO['putProblem']>;
  let useCase: GetProblemByIdForUser;

  beforeEach(() => {
    findByIdForUsers = jest.fn<IProblemDAO['findByIdForUsers']>();
    getProblem = jest.fn<IProblemCAO['getProblem']>().mockResolvedValue({ value: undefined, token: 'generation' });
    putProblem = jest.fn<IProblemCAO['putProblem']>().mockResolvedValue(true);
    useCase = new GetProblemByIdForUser(
      { findByIdForUsers } as unknown as IProblemDAO,
      { getProblem, putProblem } as unknown as IProblemCAO,
    );
  });

  it('returns the cached problem without a database lookup or a second write', async () => {
    // Arrange
    getProblem.mockResolvedValueOnce({ value: problem, token: 'hit' });

    // Act
    const result = await useCase.call(problem.id);

    // Assert
    expect(result).toBe(problem);
    expect(getProblem).toHaveBeenCalledTimes(1);
    expect(getProblem).toHaveBeenCalledWith(problem.id, 'id');
    expect(findByIdForUsers).not.toHaveBeenCalled();
    expect(putProblem).not.toHaveBeenCalled();
  });

  it.each([
    ['normal', problem.id], ['empty', ''], ['whitespace', '   '],
    ['numeric-looking', '000123'], ['long', 'x'.repeat(500)], ['Unicode', '\u0394\u03b5\u03af\u03b3\u03bc\u03b1'],
  ])('forwards a %s ID and fills the cache with the original token', async (_label, id) => {
    // Arrange
    const found = { ...problem, id };
    findByIdForUsers.mockResolvedValueOnce(found);

    // Act
    const result = await useCase.call(id);

    // Assert
    expect(result).toBe(found);
    expect(getProblem).toHaveBeenCalledWith(id, 'id');
    expect(findByIdForUsers).toHaveBeenCalledTimes(1);
    expect(findByIdForUsers).toHaveBeenCalledWith(id);
    expect(putProblem).toHaveBeenCalledTimes(1);
    expect(putProblem).toHaveBeenCalledWith(id, 'id', found, 'generation');
    expect(getProblem.mock.invocationCallOrder[0]!).toBeLessThan(findByIdForUsers.mock.invocationCallOrder[0]!);
    expect(findByIdForUsers.mock.invocationCallOrder[0]!).toBeLessThan(putProblem.mock.invocationCallOrder[0]!);
  });

  it.each([12345, false, null, undefined, {}, []])('rejects non-string ID %j before lookup', async (invalid) => {
    // Arrange
    const id = invalid as unknown as string;

    // Act
    const pending = useCase.call(id);

    // Assert
    await expect(pending).rejects.toMatchObject({
      name: 'ValidationError', message: 'Problem ID must be a valid string', httpStatusCode: 400,
    });
    expect(getProblem).not.toHaveBeenCalled();
    expect(findByIdForUsers).not.toHaveBeenCalled();
    expect(putProblem).not.toHaveBeenCalled();
  });

  it.each(['read', 'write', 'stale token'])('keeps the database result on cache %s failure', async (failure) => {
    // Arrange
    findByIdForUsers.mockResolvedValueOnce(problem);
    if (failure === 'read') getProblem.mockRejectedValueOnce(new Error('offline'));
    if (failure === 'write') putProblem.mockRejectedValueOnce(new Error('offline'));
    if (failure === 'stale token') putProblem.mockResolvedValueOnce(false);

    // Act
    const result = await useCase.call(problem.id);

    // Assert
    expect(result).toBe(problem);
    expect(findByIdForUsers).toHaveBeenCalledTimes(1);
    expect(putProblem).toHaveBeenCalledTimes(failure === 'read' ? 0 : 1);
  });

  it.each([new Error('DB connection failed'), 'DB failure'])('wraps database failure %p', async (originalError) => {
    // Arrange
    findByIdForUsers.mockRejectedValueOnce(originalError);

    // Act
    const pending = useCase.call(problem.id);

    // Assert
    await expect(pending).rejects.toMatchObject({
      name: 'InternalServerError', message: 'Unable to fetch problem from DB', httpStatusCode: 500, originalError,
    });
    expect(findByIdForUsers).toHaveBeenCalledTimes(1);
    expect(putProblem).not.toHaveBeenCalled();
  });

  it.each(['missing-id', ''])('reports a missing problem for ID %j', async (id) => {
    // Arrange
    findByIdForUsers.mockResolvedValueOnce(null);

    // Act
    const pending = useCase.call(id);

    // Assert
    await expect(pending).rejects.toMatchObject({
      name: 'NotFoundError', message: 'Problem not found in DB', httpStatusCode: 404,
    });
    expect(findByIdForUsers).toHaveBeenCalledWith(id);
    expect(putProblem).not.toHaveBeenCalled();
  });
});
