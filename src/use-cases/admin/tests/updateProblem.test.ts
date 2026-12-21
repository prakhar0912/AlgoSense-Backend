import { beforeEach, describe, expect, it, jest } from '@jest/globals';

import { Problem } from '../../../entities/index.js';
import InternalServerError from '../../../errors/internalServerError.js';
import { ValidationError } from '../../../errors/index.js';
import type { IProblemCAO, IProblemDAO, IValidator } from '../../../interfaces/index.js';
import UpdateProblem from '../updateProblem.js';

type ProblemPayload = Partial<Problem>;

function createProblemPayload(overrides: ProblemPayload = {}): ProblemPayload {
  return {
    title: 'Sample Problem',
    description: 'Solve the sample problem',
    slug: 'sample-problem',
    rating: 1200,
    difficulty: 'easy',
    approaches: [
      {
        type: 'two pointers',
        primary_technique: 'sliding window',
        time_complexity: 'O(n)',
        space_complexity: 'O(1)',
        req_or_constraints: 'Array input',
        steps: ['Initialize pointers', 'Move pointers toward each other'],
        explanation: 'A simple linear scan with two moving pointers.',
        edge_cases: [
          { case: 'empty array', importance: 'critical' },
        ],
      },
    ],
    evaluation_criteria: ['Correctness', 'Efficiency'],
    ...overrides,
  };
}

function createProblem(overrides: Partial<Problem> = {}): Problem {
  return Object.assign(new Problem(), {
    id: 'problem-123',
    title: 'Sample Problem',
    description: 'Solve the sample problem',
    slug: 'sample-problem',
    rating: 1200,
    difficulty: 'easy' as const,
    hints: [],
    primary_topics: [],
    secondary_topics: [],
    similar_problems: [],
    deleted_at: null,
    approaches: [],
    evaluation_criteria: ['Correctness'],
    ...overrides,
  });
}

describe('UpdateProblem', () => {
  let update: jest.MockedFunction<IProblemDAO['update']>;
  let validateProblem: jest.MockedFunction<IValidator<Problem>['validate']>;
  let problemDAO: IProblemDAO;
  let validator: IValidator<Problem>;
  let invalidateProblem: jest.MockedFunction<IProblemCAO['invalidateProblem']>;
  let updateProblem: UpdateProblem;

  beforeEach(() => {
    update = jest.fn<IProblemDAO['update']>();
    validateProblem = jest.fn<IValidator<Problem>['validate']>();
    problemDAO = { update } as unknown as IProblemDAO;
    validator = { validate: validateProblem } as unknown as IValidator<Problem>;
    invalidateProblem = jest.fn<IProblemCAO['invalidateProblem']>().mockResolvedValue(undefined);
    updateProblem = new UpdateProblem(problemDAO, validator, { invalidateProblem } as unknown as IProblemCAO);
  });

  describe('successful update', () => {
    it('returns the exact problem created by the DAO when validation succeeds', async () => {
      // Arrange
      const problemId = 'problem-123';
      const payload = createProblemPayload();
      const validatedProblem = createProblem({ id: problemId });
      validateProblem.mockReturnValueOnce({
        success: true,
        data: validatedProblem,
      });
      update.mockResolvedValueOnce({ problem: validatedProblem, oldSlug: 'old-slug' });

      // Act
      const result = await updateProblem.call(problemId, payload);

      // Assert
      expect(validateProblem).toHaveBeenCalledTimes(1);
      expect(validateProblem).toHaveBeenCalledWith(payload);
      expect(update).toHaveBeenCalledTimes(1);
      expect(update).toHaveBeenCalledWith(problemId, validatedProblem);
      expect(result).toBe(validatedProblem);
      expect(invalidateProblem).toHaveBeenCalledTimes(1);
      expect(invalidateProblem).toHaveBeenCalledWith(validatedProblem.id, 'old-slug', validatedProblem.slug);
    });

    it.each(['easy', 'medium', 'hard', 'expert'] as const)('accepts difficulty %s', async (difficulty) => {
      // Arrange
      const problemId = 'problem-123';
      const payload = createProblemPayload({ difficulty });
      const validatedProblem = createProblem({ id: problemId, difficulty });
      validateProblem.mockReturnValueOnce({
        success: true,
        data: validatedProblem,
      });
      update.mockResolvedValueOnce({ problem: validatedProblem, oldSlug: 'old-slug' });

      // Act
      const result = await updateProblem.call(problemId, payload);

      // Assert
      expect(validateProblem).toHaveBeenCalledWith(payload);
      expect(update).toHaveBeenCalledWith(problemId, validatedProblem);
      expect(result).toBe(validatedProblem);
      expect(invalidateProblem).toHaveBeenCalledTimes(1);
      expect(invalidateProblem).toHaveBeenCalledWith(validatedProblem.id, 'old-slug', validatedProblem.slug);
    });

    it.each(['missing old slug', 'cache failure'])('keeps the saved problem on %s', async (scenario) => {
      // Arrange
      const problem = createProblem();
      const payload = { slug: problem.slug };
      const oldSlug = scenario === 'missing old slug' ? '' : 'previous-slug';
      validateProblem.mockReturnValueOnce({ success: true, data: problem });
      update.mockResolvedValueOnce({ problem, oldSlug });
      invalidateProblem.mockRejectedValueOnce(new Error('Redis unavailable'));

      // Act
      const result = await updateProblem.call(problem.id, payload);

      // Assert
      expect(result).toBe(problem);
      expect(update).toHaveBeenCalledWith(problem.id, problem);
      if (oldSlug) {
        expect(invalidateProblem).toHaveBeenCalledWith(problem.id, oldSlug, problem.slug);
      } else {
        expect(invalidateProblem).not.toHaveBeenCalled();
      }
    });

    it('forwards a payload with an omitted primary_technique in an approach', async () => {
      // Arrange
      const problemId = 'problem-123';
      const payload = createProblemPayload({
        approaches: [
          {
            type: 'dynamic programming',
            time_complexity: 'O(n^2)',
            space_complexity: 'O(n)',
            req_or_constraints: 'String input',
            steps: ['Build table', 'Fill table'],
            explanation: 'Use overlapping subproblems.',
            edge_cases: [{ case: 'empty string', importance: 'medium' }],
          },
        ],
      });
      const validatedProblem = createProblem({ id: problemId });
      validateProblem.mockReturnValueOnce({
        success: true,
        data: validatedProblem,
      });
      update.mockResolvedValueOnce({ problem: validatedProblem, oldSlug: 'old-slug' });

      // Act
      const result = await updateProblem.call(problemId, payload);

      // Assert
      expect(validateProblem).toHaveBeenCalledWith(payload);
      expect(update).toHaveBeenCalledWith(problemId, validatedProblem);
      expect(result).toBe(validatedProblem);
      expect(invalidateProblem).toHaveBeenCalledTimes(1);
      expect(invalidateProblem).toHaveBeenCalledWith(validatedProblem.id, 'old-slug', validatedProblem.slug);
    });

    it.each([
      ['a normal problem id', 'problem-123'],
      ['an empty problem id', ''],
      ['a whitespace problem id', '   '],
      ['a numeric-looking problem id', '000123'],
      ['a long problem id', 'problem-' + 'x'.repeat(64)],
      ['a unicode problem id', 'problem-Δειγμα'],
    ])('forwards %s unchanged to the DAO', async (_label, problemId) => {
      // Arrange
      const payload = createProblemPayload();
      const validatedProblem = createProblem({ id: `validated-${problemId || 'empty'}` });
      validateProblem.mockReturnValueOnce({
        success: true,
        data: validatedProblem,
      });
      update.mockResolvedValueOnce({ problem: validatedProblem, oldSlug: 'old-slug' });

      // Act
      const result = await updateProblem.call(problemId, payload);

      // Assert
      expect(validateProblem).toHaveBeenCalledWith(payload);
      expect(update).toHaveBeenCalledWith(problemId, validatedProblem);
      expect(result).toBe(validatedProblem);
      expect(invalidateProblem).toHaveBeenCalledTimes(1);
      expect(invalidateProblem).toHaveBeenCalledWith(validatedProblem.id, 'old-slug', validatedProblem.slug);
    });
  });

  describe('validation', () => {
    it('wraps a validator crash in an InternalServerError and preserves the original error', async () => {
      // Arrange
      const originalError = new Error('validator crashed');
      validateProblem.mockImplementation(() => {
        throw originalError;
      });

      // Act
      const promise = updateProblem.call('problem-123', createProblemPayload());

      // Assert
      await expect(promise).rejects.toMatchObject({
        name: 'InternalServerError',
        message: 'Problem validator function failed',
        httpStatusCode: 500,
        originalError,
      });
      expect(update).not.toHaveBeenCalled();
      expect(invalidateProblem).not.toHaveBeenCalled();
    });

    it('wraps a non-Error validator failure in an InternalServerError and preserves the original value', async () => {
      // Arrange
      const originalError = 'validator crashed';
      validateProblem.mockImplementation(() => {
        throw originalError;
      });

      // Act
      const promise = updateProblem.call('problem-123', createProblemPayload());

      // Assert
      await expect(promise).rejects.toMatchObject({
        name: 'InternalServerError',
        message: 'Problem validator function failed',
        httpStatusCode: 500,
        originalError,
      });
      expect(update).not.toHaveBeenCalled();
      expect(invalidateProblem).not.toHaveBeenCalled();
    });

    it.each([
      ['success false without errors', { success: false }],
      ['success false with errors', {
        success: false,
        errors: [{ field: 'title', message: 'title is required' }],
      }],
      ['success true without data', {
        success: true,
        data: undefined,
      }],
      ['success true with null data', {
        success: true,
        data: null,
      }],
      ['success true with errors array', {
        success: true,
        data: createProblemPayload(),
        errors: [{ field: 'difficulty', message: 'difficulty is invalid' }],
      }],
    ])('throws ValidationError when %s', async (_label, validationResult) => {
      // Arrange
      const problemId = 'problem-123';
      const payload = createProblemPayload();
      validateProblem.mockReturnValueOnce(validationResult as ReturnType<typeof validateProblem>);

      // Act
      const promise = updateProblem.call(problemId, payload);

      // Assert
      await expect(promise).rejects.toMatchObject({
        name: 'ValidationError',
        message: 'Problem Data Invalid.',
        httpStatusCode: 400,
      });
      expect(validateProblem).toHaveBeenCalledTimes(1);
      expect(validateProblem).toHaveBeenCalledWith(payload);
      expect(update).not.toHaveBeenCalled();
      expect(invalidateProblem).not.toHaveBeenCalled();
    });
  });

  describe('database persistence', () => {
    it('wraps an Error thrown by the DAO in an InternalServerError and preserves the original error', async () => {
      // Arrange
      const problemId = 'problem-123';
      const payload = createProblemPayload();
      const validatedProblem = createProblem({ id: problemId });
      const originalError = new Error('database unavailable');
      validateProblem.mockReturnValueOnce({
        success: true,
        data: validatedProblem,
      });
      update.mockRejectedValueOnce(originalError);

      // Act
      const promise = updateProblem.call(problemId, payload);

      // Assert
      await expect(promise).rejects.toMatchObject({
        name: 'InternalServerError',
        message: 'Unable to update the problem to the DB',
        httpStatusCode: 500,
        originalError,
      });
      expect(update).toHaveBeenCalledTimes(1);
      expect(update).toHaveBeenCalledWith(problemId, validatedProblem);
    });

    it('wraps a non-Error rejection from the DAO in an InternalServerError and preserves the original value', async () => {
      // Arrange
      const problemId = 'problem-123';
      const payload = createProblemPayload();
      const validatedProblem = createProblem({ id: problemId });
      const originalError = 'database failure';
      validateProblem.mockReturnValueOnce({
        success: true,
        data: validatedProblem,
      });
      update.mockRejectedValueOnce(originalError);

      // Act
      const promise = updateProblem.call(problemId, payload);

      // Assert
      await expect(promise).rejects.toMatchObject({
        name: 'InternalServerError',
        message: 'Unable to update the problem to the DB',
        httpStatusCode: 500,
        originalError,
      });
      expect(update).toHaveBeenCalledTimes(1);
      expect(update).toHaveBeenCalledWith(problemId, validatedProblem);
    });
  });
});
