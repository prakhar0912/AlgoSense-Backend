import type { IError } from "../interfaces/error.js";

export default class ServiceUnavailableError extends Error implements IError {
  public name = 'ServiceUnavailableError';
  public httpStatusCode = 503;

  constructor(
    public message: string = "The service you are querying is temporarily unavailable. Please try again later.",
  ) {
    super(message);
  }
}
