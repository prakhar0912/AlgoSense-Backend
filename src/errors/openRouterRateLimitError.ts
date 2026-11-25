import OpenRouterError from "./openRouterError.js"

export default class OpenRouterRateLimitError extends OpenRouterError {
  constructor(
    message: string,
    retryAfterMs?: number,
    status = 429
  ) {
    super(message, true, status, retryAfterMs)
    this.name = 'OpenRouterRateLimitError'
  }
}
