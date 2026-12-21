import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import type { ServerContext } from '@modelcontextprotocol/server';
import type { IJobQueue, INotifier, IProblemDAO, ISubmissionDAO, IValidator } from '../../../interfaces/index.js';
import SubmitSolution from '../submitSolution.js';

const input = 'Use a map to remember the indices.';
const submission = {
  id: 'submission-123',
  user_id: 'user-123',
  problem_id: 'problem-123',
  user_input: input,
  submitted_at: '2026-01-01T00:00:00.000Z',
  status: 'pending' as const,
  hints_used: [],
  timer: null,
};
const failures = [new Error('unavailable'), 'unavailable'];

describe('SubmitSolution', () => {
  let validate: jest.MockedFunction<IValidator<string>['validate']>;
  let exists: jest.MockedFunction<IProblemDAO['checkExistanceById']>;
  let createInitial: jest.MockedFunction<ISubmissionDAO['createInitial']>;
  let addJob: jest.MockedFunction<IJobQueue<string>['addJob']>;
  let notify: jest.MockedFunction<INotifier['notify']>;
  let useCase: SubmitSolution;

  beforeEach(() => {
    validate = jest.fn<IValidator<string>['validate']>().mockReturnValue({ success: true, data: input });
    exists = jest.fn<IProblemDAO['checkExistanceById']>().mockResolvedValue(true);
    createInitial = jest.fn<ISubmissionDAO['createInitial']>().mockResolvedValue(submission);
    addJob = jest.fn<IJobQueue<string>['addJob']>().mockResolvedValue({ id: 'job-123', body: submission.id });
    notify = jest.fn<INotifier['notify']>().mockResolvedValue(undefined);
    useCase = new SubmitSolution(
      { checkExistanceById: exists } as unknown as IProblemDAO,
      { createInitial } as unknown as ISubmissionDAO,
      { validate },
      {
        addJob,
        close: jest.fn<IJobQueue<string>['close']>(),
        rateLimit: jest.fn<IJobQueue<string>['rateLimit']>(),
        isReady: jest.fn<IJobQueue<string>['isReady']>(),
      },
      { notify },
    );
  });

  describe('pending submissions', () => {
    it.each([
      ['normal', 'user-123', 'problem-123', input],
      ['numeric-looking', '001', '0007', '123'],
      ['surrounding whitespace', ' user ', ' problem ', '  raw explanation  '],
      ['long', 'u'.repeat(100), 'p'.repeat(100), 'x'.repeat(3000)],
      ['Unicode', '\u0394', '\u03c0', '\u6570\u7ec4'],
    ])('preserves %s inputs and queues only the saved ID', async (_label, userId, problemId, raw) => {
      // Arrange
      const start = Date.now();
      validate.mockReturnValueOnce({ success: true, data: raw.trim() });

      // Act
      const result = await useCase.call(userId, problemId, raw);

      // Assert
      expect(validate).toHaveBeenCalledTimes(1);
      expect(validate).toHaveBeenCalledWith(raw);
      expect(exists).toHaveBeenCalledTimes(1);
      expect(exists).toHaveBeenCalledWith(problemId);
      expect(notify).not.toHaveBeenCalled();
      expect(createInitial).toHaveBeenCalledTimes(1);
      expect(createInitial).toHaveBeenCalledWith({
        user_id: userId, problem_id: problemId, user_input: raw, status: 'pending',
        hints_used: [], timer: null, submitted_at: expect.any(String),
      });
      const timestamp = Date.parse(createInitial.mock.calls[0]![0].submitted_at!);
      expect(timestamp).toBeGreaterThanOrEqual(start);
      expect(timestamp).toBeLessThanOrEqual(Date.now());
      expect(addJob).toHaveBeenCalledTimes(1);
      expect(addJob).toHaveBeenCalledWith('submission-evaluation-job', submission.id);
      expect(validate.mock.invocationCallOrder[0]!).toBeLessThan(exists.mock.invocationCallOrder[0]!);
      expect(exists.mock.invocationCallOrder[0]!).toBeLessThan(createInitial.mock.invocationCallOrder[0]!);
      expect(createInitial.mock.invocationCallOrder[0]!).toBeLessThan(addJob.mock.invocationCallOrder[0]!);
      expect(result).toEqual({ submission_id: submission.id });
    });

    it('reports MCP progress after the lookup and before saving', async () => {
      // Arrange
      const context = {} as ServerContext;

      // Act
      const result = await useCase.call('user-123', 'problem-123', input, context);

      // Assert
      expect(notify).toHaveBeenCalledTimes(1);
      expect(notify).toHaveBeenCalledWith(context, 3, 6, expect.stringContaining('Calculating Scores and Metrics'));
      expect(exists.mock.invocationCallOrder[0]!).toBeLessThan(notify.mock.invocationCallOrder[0]!);
      expect(notify.mock.invocationCallOrder[0]!).toBeLessThan(createInitial.mock.invocationCallOrder[0]!);
      expect(result).toEqual({ submission_id: submission.id });
    });
  });

  describe.each(['User', 'Problem'])('%s ID validation', (field) => {
    it.each(['', '   ', 123, false, null, undefined])('rejects %p before touching dependencies', async (value) => {
      // Arrange
      const userId = field === 'User' ? value : 'user-123';
      const problemId = field === 'Problem' ? value : 'problem-123';

      // Act
      const pending = useCase.call(userId as string, problemId as string, input);

      // Assert
      await expect(pending).rejects.toMatchObject({
        name: 'ValidationError', message: field + ' ID value invalid', httpStatusCode: 400,
      });
      expect(validate).not.toHaveBeenCalled();
      expect(exists).not.toHaveBeenCalled();
      expect(notify).not.toHaveBeenCalled();
      expect(createInitial).not.toHaveBeenCalled();
      expect(addJob).not.toHaveBeenCalled();
    });
  });

  describe('explanation validation', () => {
    const errors = [{ field: 'userInput', message: 'invalid input' }];
    it.each([
      ['failure without data', { success: false }],
      ['failure with details', { success: false, errors }],
      ['failure with data', { success: false, data: input }],
      ['success with errors', { success: true, data: input, errors }],
      ['null data', { success: true, data: null }],
      ['undefined data', { success: true, data: undefined }],
      ['empty string', { success: true, data: '' }],
    ] as const)('rejects %s without looking up a problem', async (_label, response) => {
      // Arrange
      validate.mockReturnValueOnce(response as ReturnType<typeof validate>);

      // Act
      const pending = useCase.call('user-123', 'problem-123', input);

      // Assert
      await expect(pending).rejects.toMatchObject({
        name: 'ValidationError', message: 'User Input Invalid', httpStatusCode: 400,
        details: 'errors' in response ? errors : undefined,
      });
      expect(exists).not.toHaveBeenCalled();
      expect(createInitial).not.toHaveBeenCalled();
      expect(addJob).not.toHaveBeenCalled();
    });

    it.each(failures)('wraps a validator crash %p', async (error) => {
      // Arrange
      validate.mockImplementationOnce(() => { throw error; });

      // Act
      const pending = useCase.call('user-123', 'problem-123', input);

      // Assert
      await expect(pending).rejects.toMatchObject({
        name: 'InternalServerError', message: 'Error validating user input', httpStatusCode: 500,
      });
      expect(exists).not.toHaveBeenCalled();
      expect(createInitial).not.toHaveBeenCalled();
      expect(addJob).not.toHaveBeenCalled();
    });
  });

  describe('dependency failures', () => {
    it.each([false, null])('stops when the problem lookup returns %p', async (missing) => {
      // Arrange
      exists.mockResolvedValueOnce(missing);

      // Act
      const pending = useCase.call('user-123', 'missing', input, {} as ServerContext);

      // Assert
      await expect(pending).rejects.toMatchObject({
        name: 'NotFoundError', message: 'Problem not found in DB', httpStatusCode: 404,
      });
      expect(exists).toHaveBeenCalledWith('missing');
      expect(notify).not.toHaveBeenCalled();
      expect(createInitial).not.toHaveBeenCalled();
      expect(addJob).not.toHaveBeenCalled();
    });

    it.each(failures)('wraps a failed problem lookup %p', async (error) => {
      // Arrange
      exists.mockRejectedValueOnce(error);

      // Act
      const pending = useCase.call('user-123', 'problem-123', input, {} as ServerContext);

      // Assert
      await expect(pending).rejects.toMatchObject({
        name: 'InternalServerError', message: 'Error while fetching problem from DB', httpStatusCode: 500,
      });
      expect(notify).not.toHaveBeenCalled();
      expect(createInitial).not.toHaveBeenCalled();
      expect(addJob).not.toHaveBeenCalled();
    });

    it.each(failures)('propagates a progress notification failure %p', async (error) => {
      // Arrange
      notify.mockRejectedValueOnce(error);

      // Act
      const pending = useCase.call('user-123', 'problem-123', input, {} as ServerContext);

      // Assert
      await expect(pending).rejects.toBe(error);
      expect(createInitial).not.toHaveBeenCalled();
      expect(addJob).not.toHaveBeenCalled();
    });

    it.each(failures)('does not enqueue after a failed insert %p', async (originalError) => {
      // Arrange
      createInitial.mockRejectedValueOnce(originalError);

      // Act
      const pending = useCase.call('user-123', 'problem-123', input);

      // Assert
      await expect(pending).rejects.toMatchObject({
        name: 'InternalServerError', message: 'Failed to add submission to database', httpStatusCode: 500, originalError,
      });
      expect(addJob).not.toHaveBeenCalled();
    });

    it('does not enqueue a submission without an ID', async () => {
      // Arrange
      createInitial.mockResolvedValueOnce({ ...submission, id: '' });

      // Act
      const pending = useCase.call('user-123', 'problem-123', input);

      // Assert
      await expect(pending).rejects.toMatchObject({
        name: 'InternalServerError', message: 'Failed to add submission to database', httpStatusCode: 500,
      });
      expect(addJob).not.toHaveBeenCalled();
    });

    it.each(failures)('wraps a failed enqueue %p without inserting again', async (originalError) => {
      // Arrange
      addJob.mockRejectedValueOnce(originalError);

      // Act
      const pending = useCase.call('user-123', 'problem-123', input);

      // Assert
      await expect(pending).rejects.toMatchObject({
        name: 'InternalServerError', message: 'Error when trying to submit job', httpStatusCode: 500, originalError,
      });
      expect(createInitial).toHaveBeenCalledTimes(1);
      expect(addJob).toHaveBeenCalledTimes(1);
      expect(addJob).toHaveBeenCalledWith('submission-evaluation-job', submission.id);
    });
  });
});
