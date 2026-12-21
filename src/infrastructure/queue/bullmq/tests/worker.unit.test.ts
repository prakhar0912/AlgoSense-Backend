import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import type { Job } from 'bullmq';
import type { Problem, ShortSubmission, Submission, User } from '../../../../entities/index.js';
import type { IProblemDAO, ISubmissionDAO, IUserDAO, IValidator, ModelResponse } from '../../../../interfaces/index.js';
import type UserDAO from '../../../data-access/userDAO.js';
import { OpenRouterRateLimitError } from '../../../../errors/index.js';

// Exercise the registered processor without opening Redis, PostgreSQL or HTTP connections.
type Processor = (job: Pick<Job<string>, 'data' | 'attemptsStarted'>, token?: string, signal?: AbortSignal) => Promise<void>;
let processJob: Processor;
const rateLimited = new Error('rate limited');
class Worker {
  constructor(_name: string, processor: Processor) {
    processJob = processor;
  }
  on = jest.fn();
  static RateLimitError = () => rateLimited;
}
class UnrecoverableError extends Error {}

const transactionClient = {};
const runInTransaction = jest.fn(async (work: (client: object) => Promise<void>) => work(transactionClient));
const updateStatus = jest.fn<ISubmissionDAO['updateStatus']>();
const findByIdForSubmission = jest.fn<IProblemDAO['findByIdForSubmission']>();
const askJev = jest.fn<(problem: Problem, input: string, signal?: AbortSignal) => Promise<ModelResponse>>();
const validate = jest.fn<IValidator<ModelResponse>['validate']>();
const findByIdForUpdate = jest.fn<UserDAO['findByIdForUpdate']>();
const viewScoresByUser = jest.fn<ISubmissionDAO['viewScoresByUser']>();
const viewNumberOfSubmissionsPerUserPerProblem = jest.fn<ISubmissionDAO['viewNumberOfSubmissionsPerUserPerProblem']>();
const createFinalSubmission = jest.fn<ISubmissionDAO['createFinalSubmission']>();
const setUserScores = jest.fn<IUserDAO['setUserScores']>();
const setSubmissionsInProfile = jest.fn<IUserDAO['setSubmissionsInProfile']>();
const rateLimit = jest.fn<(ms: number) => Promise<void>>();
const userDAO = jest.fn((_client: object) => ({ findByIdForUpdate, setUserScores, setSubmissionsInProfile }));
const submissionDAO = jest.fn((_client?: object) => ({
  updateStatus, viewScoresByUser, viewNumberOfSubmissionsPerUserPerProblem, createFinalSubmission,
}));

jest.unstable_mockModule('bullmq', () => ({ Worker, UnrecoverableError }));
jest.unstable_mockModule('express', () => ({ default: () => ({ listen: jest.fn() }) }));
jest.unstable_mockModule('../../../health-probes/workerProbe.js', () => ({
  createWorkerProbe: () => ({ attach: jest.fn() }),
}));
jest.unstable_mockModule('../../../data-access/client.js', () => ({ default: {}, runInTransaction }));
jest.unstable_mockModule('../../../../config/worker-keys.js', () => ({ default: { worker: { healthPort: 3002 } } }));
jest.unstable_mockModule('../../../../config/database-keys.js', () => ({ default: { redis: {} } }));
jest.unstable_mockModule('../../../../config/worker-services.js', () => ({
  default: {
    dao: { user: userDAO, submission: submissionDAO, problem: jest.fn(() => ({ findByIdForSubmission })) },
    utils: { askJev },
    validators: { problem: { modelResponseValidator: { validate } } },
    queue: { evaluationQueue: { rateLimit } },
  },
}));
await import('../worker.js');

const job = { data: 'submission-123', attemptsStarted: 1 };
const problem: Problem = {
  id: 'problem-123', title: 'Two Sum', difficulty: 'easy', slug: 'two-sum', rating: 1500,
  description: 'Find the pair.', hints: [], primary_topics: ['array'], secondary_topics: ['math'],
  approaches: [], evaluation_criteria: [], similar_problems: [], deleted_at: null,
};
const submission: Submission = {
  id: job.data, user_id: 'user-123', problem_id: problem.id, user_input: '  Use a map.  ',
  timer: null, hints_used: [], status: 'evaluating', submitted_at: '2026-01-10T00:00:00.000Z',
};
const model: ModelResponse = {
  user_explanation_identified_apporach: 'Hash map',
  user_explanation_rating: 'optimal',
  user_explanation_pass: true,
  missing_points_in_user_explanation: '',
  edge_cases: [{ case: 'duplicate values', importance: 'critical', coverage: 'correct' }],
};
const user: User = {
  id: submission.user_id, email: 'user@example.test', role: 'user', banned: false,
  created_at: '2025-01-01T00:00:00.000Z', email_verified: true, email_notifications_enabled: false,
  deleted_at: null, last_5_submissions: null,
};

function previous(day: number): ShortSubmission {
  return {
    submission_id: 'old-' + day, problem_id: problem.id, problem_title: problem.title,
    difficulty: 'easy', approach_score: 50, identified_approach: 'Brute force',
    edge_case_score: 0, pass: false, submitted_at: new Date(Date.UTC(2026, 0, day)).toISOString(),
  };
}

describe('Submission evaluation worker', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    updateStatus.mockResolvedValue(submission);
    findByIdForSubmission.mockResolvedValue(problem);
    askJev.mockResolvedValue(model);
    validate.mockReturnValue({ success: true, data: model });
    findByIdForUpdate.mockResolvedValue(user);
    viewScoresByUser.mockResolvedValue([]);
    viewNumberOfSubmissionsPerUserPerProblem.mockResolvedValue(1);
    createFinalSubmission.mockImplementation(async (data) => ({ ...submission, ...data }));
    setUserScores.mockImplementation(async (_id, patch) => ({
      approaches_score: 0, edge_case_score: 0, consistency_score: 0, total_score: 0,
      initial_elo_rating: 1500, elo_rating: 1500, days_logged_in: [], topic_ratings: {}, ...patch,
    }));
    setSubmissionsInProfile.mockResolvedValue([]);
  });

  it.each([
    ['no history', null, []],
    ['empty history', [], []],
    ['one submission', [1], ['old-1']],
    ['unsorted history', [3, 1, 6, 2, 5, 4], ['old-6', 'old-5', 'old-4', 'old-3']],
  ] as const)('scores a submission and prepends it to %s', async (_label, days, expectedIds) => {
    // Arrange
    findByIdForUpdate.mockResolvedValueOnce({ ...user, last_5_submissions: days?.map(previous) ?? null });

    // Act
    await processJob(job);

    // Assert
    expect(updateStatus).toHaveBeenCalledWith(job.data, 'evaluating');
    expect(findByIdForSubmission).toHaveBeenCalledWith(problem.id);
    expect(askJev).toHaveBeenCalledWith(problem, submission.user_input, undefined);
    expect(validate).toHaveBeenCalledWith(model);
    expect(runInTransaction).toHaveBeenCalledTimes(1);
    expect(submissionDAO).toHaveBeenLastCalledWith(transactionClient);
    expect(userDAO).toHaveBeenCalledWith(transactionClient);
    expect(findByIdForUpdate).toHaveBeenCalledWith(user.id);
    expect(viewScoresByUser).toHaveBeenCalledWith(user.id);
    expect(viewNumberOfSubmissionsPerUserPerProblem).toHaveBeenCalledWith(user.id, problem.id);
    expect(createFinalSubmission).toHaveBeenCalledWith(expect.objectContaining({
      id: job.data, status: 'completed', approach_score: 100, edge_case_score: 100,
      identified_approach: 'Hash map', pass: true, problem_title: problem.title,
      edge_cases: [{ description: 'duplicate values', importance: 'critical', coverage: 'correct' }],
      elo_diff: expect.closeTo(4.08, 8),
    }));
    expect(setUserScores).toHaveBeenCalledWith(user.id, {
      approaches_score: 100, edge_case_score: 100, total_score: 80,
      elo_rating: expect.closeTo(1504.08, 8), topic_ratings: {},
    });
    expect(setSubmissionsInProfile).toHaveBeenCalledTimes(1);
    const [id, history] = setSubmissionsInProfile.mock.calls[0]!;
    expect(id).toBe(user.id);
    expect(history.map(item => item?.submission_id)).toEqual([job.data, ...expectedIds]);
    expect(history[0]).toMatchObject({ problem_id: problem.id, approach_score: 100, pass: true });
    expect(createFinalSubmission.mock.invocationCallOrder[0]!).toBeLessThan(setUserScores.mock.invocationCallOrder[0]!);
    expect(setUserScores.mock.invocationCallOrder[0]!).toBeLessThan(setSubmissionsInProfile.mock.invocationCallOrder[0]!);
  });

  it.each([
    ['optimal', 100, 'correct', 'critical', 100],
    ['correct', 75, 'partial', 'high', 60],
    ['partially_correct', 50, 'incorrect', 'medium', 20],
    ['incorrect', 0, 'missing', 'low', 0],
    // Floating-point noise must not increase an exact 20 percent score.
    ['partially_correct', 50, 'incorrect', 'high', 20],
  ] as const)('scores a %s approach (%i) with %s coverage of a %s case', async (rating, approach, coverage, importance, edge) => {
    // Arrange
    validate.mockReturnValueOnce({ success: true, data: {
      ...model, user_explanation_rating: rating, edge_cases: [{ case: 'zero', importance, coverage }],
    } });

    // Act
    await processJob(job);

    // Assert
    expect(createFinalSubmission).toHaveBeenCalledWith(expect.objectContaining({
      approach_score: approach, edge_case_score: edge,
    }));
    expect(setUserScores).toHaveBeenCalledWith(user.id, expect.objectContaining({
      approaches_score: approach, edge_case_score: edge,
    }));
  });

  it('merges earlier scores by difficulty and includes consistency when ratings exist', async () => {
    // Arrange
    findByIdForUpdate.mockResolvedValueOnce({
      ...user,
      scores: {
        initial_elo_rating: 1500, elo_rating: 1500, approaches_score: 40, edge_case_score: 10,
        days_logged_in: [], consistency_score: 20, total_score: 25.5, topic_ratings: { array: 1500, math: 1500 },
      },
    });
    viewScoresByUser.mockResolvedValueOnce([{
      problem_id: 'earlier', difficulty: 'medium', approach_score: 40, edge_case_score: 10,
      submitted_at: '2026-01-01T00:00:00.000Z',
    }]);

    // Act
    await processJob(job);

    // Assert
    expect(setUserScores).toHaveBeenCalledWith(user.id, {
      approaches_score: 60, edge_case_score: 40, total_score: 45, elo_rating: expect.closeTo(1504.08, 8),
      topic_ratings: { array: expect.closeTo(1504.08, 8), math: expect.closeTo(1502.04, 8) },
    });
  });

  it('skips a submission that is already finalized', async () => {
    // Arrange
    updateStatus.mockResolvedValueOnce(null);

    // Act
    await processJob(job);

    // Assert
    expect(findByIdForSubmission).not.toHaveBeenCalled();
    expect(askJev).not.toHaveBeenCalled();
    expect(runInTransaction).not.toHaveBeenCalled();
  });

  it.each(['validation error', 'missing data', 'validator crash'])('stops before scoring on %s', async (failure) => {
    // Arrange
    if (failure === 'validator crash') validate.mockImplementationOnce(() => { throw new Error('invalid'); });
    else if (failure === 'validation error') validate.mockReturnValueOnce({
      success: false, errors: [{ field: 'edge_cases', message: 'invalid' }],
    });
    else validate.mockReturnValueOnce({ success: true });

    // Act
    const pending = processJob(job);

    // Assert
    await expect(pending).rejects.toMatchObject({
      name: 'InternalServerError',
      message: failure === 'validator crash' ? 'Error while validating model response' : 'The model responded incorrectly',
    });
    expect(runInTransaction).not.toHaveBeenCalled();
    expect(createFinalSubmission).not.toHaveBeenCalled();
    expect(setUserScores).not.toHaveBeenCalled();
  });

  it.each([
    ['submission', 'Failed to add submission to database'],
    ['scores', 'Unable to store new Scores.'],
    ['history', 'Unable to store new Submission Data to Database.'],
  ])('rejects the transaction on a failed %s write', async (stage, message) => {
    // Arrange
    const error = new Error('write failed');
    if (stage === 'submission') createFinalSubmission.mockRejectedValueOnce(error);
    if (stage === 'scores') setUserScores.mockRejectedValueOnce(error);
    if (stage === 'history') setSubmissionsInProfile.mockRejectedValueOnce(error);

    // Act
    const pending = processJob(job);

    // Assert
    await expect(pending).rejects.toMatchObject({ name: 'InternalServerError', httpStatusCode: 500, message });
    expect(runInTransaction).toHaveBeenCalledTimes(1);
    expect(createFinalSubmission).toHaveBeenCalledTimes(1);
    expect(setUserScores).toHaveBeenCalledTimes(stage === 'submission' ? 0 : 1);
    expect(setSubmissionsInProfile).toHaveBeenCalledTimes(stage === 'history' ? 1 : 0);
  });

  it.each([[undefined, 60000], [500, 1000], [3000, 3000]] as const)(
    'delays the queue when the provider asks for %p ms', async (delay, expected) => {
      // Arrange
      askJev.mockRejectedValueOnce(new OpenRouterRateLimitError('slow down', delay));

      // Act
      const pending = processJob(job);

      // Assert
      await expect(pending).rejects.toBe(rateLimited);
      expect(rateLimit).toHaveBeenCalledWith(expected);
      expect(runInTransaction).not.toHaveBeenCalled();
    },
  );
});
