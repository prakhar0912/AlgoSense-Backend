import type { IError } from "../interfaces/error.js";

export default class RateLimitError extends Error implements IError {
  public name = 'RateLimitError';
  public httpStatusCode = 429;

  constructor(
    public message: string = "You have sent too many requests in a short period. Please try again after the retryAfterMs",
    public retryAfterMs: number
  ) {
    super(message);
  }
}
