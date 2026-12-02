import { Redis } from "ioredis"
import { RateLimiterRedis, RateLimiterRes } from "rate-limiter-flexible"
import type { IUserRateLimiter } from "../../../interfaces/index.js"
import { RateLimitError, ServiceUnavailableError } from "../../../errors/index.js"
import databaseKeys from "../../../config/database-keys.js";


export default class UserRateLimiter implements IUserRateLimiter<string> {
  private readonly limiter: RateLimiterRedis
  private readonly redisConnection: Redis
  constructor(
    keyPrefix: string,
    points: number,
    durationSeconds: number,
  ) {

    this.redisConnection = new Redis(
      databaseKeys.redis.port,
      databaseKeys.redis.host,
      {
        enableOfflineQueue: false,
        maxRetriesPerRequest: 1,
        connectTimeout: 1_000,
        commandTimeout: 1_000
      }
    )

    this.redisConnection.on("error", () => {
      console.error("Rate-limit Redis connection failed");
    });

    this.limiter = new RateLimiterRedis({
      storeClient: this.redisConnection,
      keyPrefix,
      points,
      duration: durationSeconds,
      rejectIfRedisNotReady: true
    })
  }

  async consume(userId: string): Promise<void> {
    try {
      await this.limiter.consume(userId)
    }
    catch (error: unknown) {
      if (error instanceof RateLimiterRes) {
        throw new RateLimitError(
          "You have sent too many requests in a short period. Please try again after the retryAfterMs",
          Math.max(1, error.msBeforeNext)
        )
      }
      throw new ServiceUnavailableError()
    }
  }

  async close(): Promise<void> {
    try {
      if (this.redisConnection.status === "ready") {
        await this.redisConnection.quit()
      }
    }
    finally {
      this.redisConnection.disconnect()
    }
  }

  async isReady(): Promise<boolean> {
    if (this.redisConnection.status !== "ready") {
      return false
    }

    try {
      return await this.redisConnection.ping() === "PONG"
    }
    catch {
      return false
    }
  }

}
