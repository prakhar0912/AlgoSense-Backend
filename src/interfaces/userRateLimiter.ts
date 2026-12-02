export interface IUserRateLimiter<T> {
  consume(userId: T): Promise<void>
  close(): Promise<void>
  isReady(): Promise<boolean>
}
