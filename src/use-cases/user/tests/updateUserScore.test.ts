import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import type { UserScores } from '../../../entities/index.js';
import type { IUserDAO } from '../../../interfaces/index.js';
import UpdateUserScore from '../updateUserScore.js';

const userId = 'user-abc-123';

function existingScores(overrides: Partial<UserScores> = {}): UserScores {
  return {
    initial_elo_rating: 1500,
    elo_rating: 1500,
    topic_ratings: {},
    approaches_score: 50,
    consistency_score: 0,
    edge_case_score: 40,
    total_score: 0,
    days_logged_in: [],
    ...overrides,
  };
}

describe('UpdateUserScore', () => {
  let useCase: UpdateUserScore;
  let setUserScores: jest.MockedFunction<IUserDAO['setUserScores']>;

  beforeEach(() => {
    setUserScores = jest.fn<IUserDAO['setUserScores']>();
    useCase = new UpdateUserScore({ setUserScores } as unknown as IUserDAO);
  });

  describe('initial scores and boundaries', () => {
    it.each([
      ['ordinary scores', 8, 7, 8, 7],
      ['zero scores', 0, 0, 0, 0],
      ['tiny positive values', 0.001, 0.001, 0.001, 0.001],
      ['exactly ten', 10, 10, 10, 10],
      ['approach above ten', 15, 5, 15, 5],
      ['edge cases above ten', 3, 12, 3, 12],
      ['both above ten', 20, 15, 20, 15],
      ['at the upper boundary', 100, 100, 100, 100],
      ['negative approach', -5, 7, 0, 7],
      ['negative edge cases', 7, -3, 7, 0],
      ['both negative', -10, -100, 0, 0],
      // The current use case assigns 10 when a score exceeds 100.
      ['approach above 100', 101, 7, 10, 7],
      ['edge cases above 100', 8, 100.01, 8, 10],
      ['both above 100', 110, 150, 10, 10],
      ['opposite extremes', -Infinity, Infinity, 0, 10],
      ['NaN inputs', NaN, NaN, NaN, NaN],
    ] as const)('persists %s', async (_label, approach, edge, expectedApproach, expectedEdge) => {
      // Arrange
      const patch = { approaches_score: expectedApproach, edge_case_score: expectedEdge };
      const persisted = existingScores(patch);
      setUserScores.mockResolvedValueOnce(persisted);

      // Act
      const result = await useCase.call(userId, null, approach, edge);

      // Assert
      expect(setUserScores).toHaveBeenCalledTimes(1);
      expect(setUserScores).toHaveBeenCalledWith(userId, {
        ...patch,
        approaches_score: Number.isFinite(expectedApproach) ? expect.closeTo(expectedApproach, 10) : expectedApproach,
      });
      expect(result).toBe(persisted);
    });

    it('also initializes an undefined score record', async () => {
      // Arrange
      const patch = { approaches_score: 7, edge_case_score: 6 };
      const persisted = existingScores(patch);
      setUserScores.mockResolvedValueOnce(persisted);

      // Act
      const result = await useCase.call(userId, undefined, 7, 6);

      // Assert
      expect(setUserScores).toHaveBeenCalledWith(userId, { approaches_score: expect.closeTo(7, 10), edge_case_score: 6 });
      expect(result).toBe(persisted);
    });
  });

  describe('existing scores', () => {
    it.each([
      ['averages both components', 50, 400, 8, 7, 29, 203.5],
      ['preserves identical scores', 80, 70, 80, 70, 80, 70],
      ['includes zero scores', 50, 40, 0, 0, 25, 20],
      ['applies bounds before averaging', 50, 40, -1, 101, 25, 25],
    ] as const)('%s', async (_label, oldApproach, oldEdge, approach, edge, expectedApproach, expectedEdge) => {
      // Arrange
      const previous = existingScores({ approaches_score: oldApproach, edge_case_score: oldEdge });
      const patch = { approaches_score: expectedApproach, edge_case_score: expectedEdge };
      const persisted = existingScores(patch);
      setUserScores.mockResolvedValueOnce(persisted);

      // Act
      const result = await useCase.call(userId, previous, approach, edge);

      // Assert
      expect(setUserScores).toHaveBeenCalledTimes(1);
      expect(setUserScores).toHaveBeenCalledWith(userId, patch);
      expect(result).toBe(persisted);
    });
  });

  describe.each(['Approach', 'Edge Case'])('%s score validation', (field) => {
    it.each([null, undefined, '5', false, {}])('rejects %p without saving', async (invalid) => {
      // Arrange
      const approach = field === 'Approach' ? invalid : 5;
      const edge = field === 'Edge Case' ? invalid : 7;

      // Act
      const pending = useCase.call(userId, existingScores(), approach as number, edge as number);

      // Assert
      await expect(pending).rejects.toMatchObject({
        name: 'InternalServerError', message: field + ' Score not sent', httpStatusCode: 500,
      });
      expect(setUserScores).not.toHaveBeenCalled();
    });
  });

  it.each([new Error('DB connection lost'), 'string rejection'])('wraps a DAO failure %p', async (error) => {
    // Arrange
    setUserScores.mockRejectedValueOnce(error);

    // Act
    const pending = useCase.call(userId, null, 8, 7);

    // Assert
    await expect(pending).rejects.toMatchObject({
      name: 'InternalServerError', message: 'Unable to store new Scores.', httpStatusCode: 500,
    });
    expect(setUserScores).toHaveBeenCalledTimes(1);
    expect(setUserScores).toHaveBeenCalledWith(userId, { approaches_score: 8, edge_case_score: 7 });
  });
});
