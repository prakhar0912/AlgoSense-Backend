export default class OpenRouterError extends Error {
  constructor(
    message: string,
    public readonly retryable?: boolean,
    public readonly status?: number,
    public readonly retryAfterMs?: number
  ) {
    super(message)
    this.name = 'OpenRouterError'
  }
}
