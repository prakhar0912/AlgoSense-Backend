import { Redis } from "ioredis"
import appKeys from "../../config/keys.js"

export const redis = new Redis(
  appKeys.redis_cache_connection.port,
  appKeys.redis_cache_connection.host,
  {
    enableOfflineQueue: false,
    maxRetriesPerRequest: 1,
    connectTimeout: 1_000,
    commandTimeout: 1_000
  }
)

redis.on('error', () => {
  console.error("Cache Redis connection Failed")
})
