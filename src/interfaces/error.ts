export interface IError {
  name: string
  message: string
  httpStatusCode: number
  details?: any
  originalError?: any
  retryable?: boolean
  retryAfterMs?: number | undefined
}
