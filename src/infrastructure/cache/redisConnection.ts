import { Redis } from "ioredis"
import appKeys from "../../config/keys.js"

export const redisCacheConnection = new Redis(
  appKeys.redis_cache_connection.port,
  appKeys.redis_cache_connection.host,
  {
    enableOfflineQueue: false,
    maxRetriesPerRequest: 1,
    connectTimeout: 1_000,
    commandTimeout: 1_000
  }
)

redisCacheConnection.on('error', () => {
  console.error("Cache Redis connection Failed")
})


export async function closeRedisCacheConnection(): Promise<void> {
  try {
    if (redisCacheConnection.status === "ready") {
      await redisCacheConnection.quit();
    }
  } finally {
    redisCacheConnection.disconnect();
  }
}
