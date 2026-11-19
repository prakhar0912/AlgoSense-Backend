import type { IError } from "../interfaces/error.js";

export default class ForbiddenError extends Error implements IError {
  public name = 'ForbiddenError';
  public httpStatusCode = 403;

  constructor(
    public message: string = 'Forbidden',
    public details?: unknown
  ) {
    super(message);
    // this.originalError = originalError
  }
}
