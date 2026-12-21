import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import { User } from '../../../entities/index.js';
import type { IUserDAO, IValidator } from '../../../interfaces/index.js';
import RegisterUser from '../register.js';

type Payload = Parameters<RegisterUser['call']>[0];
const payload: Payload = {
  id: 'user-abc-123',
  email: 'newuser@example.com',
  first_name: 'Ada',
  last_name: 'Lovelace',
  created_at: '2026-07-09T10:30:00.000Z',
  email_verified: false,
  email_notifications_enabled: false,
  role: 'user',
};

describe('RegisterUser use-case', () => {
  let create: jest.MockedFunction<IUserDAO['create']>;
  let validate: jest.MockedFunction<IValidator<Payload>['validate']>;
  let useCase: RegisterUser;

  beforeEach(() => {
    create = jest.fn<IUserDAO['create']>();
    validate = jest.fn<IValidator<Payload>['validate']>();
    useCase = new RegisterUser({ create } as unknown as IUserDAO, { validate });
  });

  describe('successful registration', () => {
    it.each([
      ['explicit false settings', payload, 'Ada', 'Lovelace', false],
      ['verified admin', { ...payload, role: 'admin', email_verified: true, email_notifications_enabled: true }, 'Ada', 'Lovelace', true],
      ['missing optional fields', { ...payload, first_name: undefined, last_name: undefined, email_notifications_enabled: undefined }, 'Johney', '', true],
      ['omitted last name and disabled notifications', { ...payload, last_name: undefined }, 'Ada', '', false],
      ['empty names', { ...payload, first_name: '', last_name: '' }, '', '', false],
    ] as const)('persists validated data and initializes scores for %s', async (_label, data, first, last, notifications) => {
      // Arrange
      const input = { ...data, email: ' NEWUSER@example.com ' };
      const persisted = Object.assign(new User(), data);
      validate.mockReturnValueOnce({ success: true, data });
      create.mockResolvedValueOnce(persisted);

      // Act
      const result = await useCase.call(input);

      // Assert
      expect(validate).toHaveBeenCalledTimes(1);
      expect(validate).toHaveBeenCalledWith(input);
      expect(create).toHaveBeenCalledTimes(1);
      expect(validate.mock.invocationCallOrder[0]!).toBeLessThan(create.mock.invocationCallOrder[0]!);
      expect(create).toHaveBeenCalledWith({
        ...data,
        first_name: first,
        last_name: last,
        email_notifications_enabled: notifications,
        banned: false,
        scores: {
          initial_elo_rating: 1500, elo_rating: 1500, topic_ratings: {},
          approaches_score: 0, edge_case_score: 0, consistency_score: 0, total_score: 0, days_logged_in: [],
        },
      });
      expect(result).toBe(persisted);
    });
  });

  describe('validation', () => {
    it.each([new Error('validator crashed'), 'validator crashed'])('wraps a validator failure %p', async (error) => {
      // Arrange
      validate.mockImplementationOnce(() => { throw error; });

      // Act
      const pending = useCase.call(payload);

      // Assert
      await expect(pending).rejects.toMatchObject({
        name: 'InternalServerError', message: 'User Input Validation Function Failed', httpStatusCode: 500,
      });
      expect(create).not.toHaveBeenCalled();
    });

    it.each<[string, boolean, { field: string; message: string }[] | undefined]>([
      ['invalid fields', false, [{ field: 'email', message: 'invalid email' }, { field: 'id', message: 'id is required' }]],
      ['failure without details', false, undefined],
      ['success without data', true, undefined],
    ])('rejects %s', async (_label, success, errors) => {
      // Arrange
      validate.mockReturnValueOnce(errors ? { success, errors } : { success });

      // Act
      const pending = useCase.call(payload);

      // Assert
      await expect(pending).rejects.toMatchObject({
        name: 'ValidationError', message: 'Invalid user registration data', httpStatusCode: 400, details: errors,
      });
      expect(create).not.toHaveBeenCalled();
    });
  });

  describe('DAO failures', () => {
    it.each([
      Object.assign(new Error('duplicate email'), { code: '23505' }),
      new Error('database unavailable'),
      'database failure',
    ])('wraps creation failure %p and keeps the cause', async (originalError) => {
      // Arrange
      validate.mockReturnValueOnce({ success: true, data: payload });
      create.mockRejectedValueOnce(originalError);

      // Act
      const pending = useCase.call(payload);

      // Assert
      await expect(pending).rejects.toMatchObject({
        name: 'InternalServerError', message: 'Error in creating user', httpStatusCode: 500, originalError,
      });
      expect(create).toHaveBeenCalledTimes(1);
    });
  });
});
