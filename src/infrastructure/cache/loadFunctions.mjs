import { readFile } from 'node:fs/promises';
import { Redis } from 'ioredis';

// Deployment-only entry point. Does not import application config or connect to
// the BullMQ Redis endpoint, and never prints credentials or connection URLs.
async function main() {
  const source = await readFile(new URL('./adaptiveCache.lua', import.meta.url), 'utf8');
  const options = {
    lazyConnect: true,
    enableOfflineQueue: false,
    retryStrategy: null,
    maxRetriesPerRequest: 0,
    connectTimeout: 5_000,
    commandTimeout: 5_000,
  };

  let redis;
  if (process.env.CACHE_REDIS_URL) {
    const url = new URL(process.env.CACHE_REDIS_URL);
    if (url.protocol !== 'redis:' && url.protocol !== 'rediss:') {
      throw new Error('CACHE_REDIS_URL must use redis: or rediss:');
    }
    redis = new Redis(process.env.CACHE_REDIS_URL, options);
  } else {
    const host = process.env.CACHE_REDIS_HOST;
    const port = Number(process.env.CACHE_REDIS_PORT ?? '6379');
    if (!host || !Number.isInteger(port) || port < 1 || port > 65_535) {
      throw new Error('Set CACHE_REDIS_URL or a valid CACHE_REDIS_HOST/CACHE_REDIS_PORT');
    }
    redis = new Redis({
      ...options,
      host,
      port,
      ...(process.env.CACHE_REDIS_USERNAME ? { username: process.env.CACHE_REDIS_USERNAME } : {}),
      ...(process.env.CACHE_REDIS_PASSWORD ? { password: process.env.CACHE_REDIS_PASSWORD } : {}),
    });
  }

  redis.on('error', () => {});
  try {
    await redis.connect();
    // Only this versioned library is replaced; data and other libraries stay.
    const library = await redis.call('FUNCTION', 'LOAD', 'REPLACE', source);
    if (library !== 'adaptive_cache_v4') throw new Error('Unexpected Redis library response');
    console.log(`Loaded Redis function library: ${library}`);
  } finally {
    try {
      if (redis.status === 'ready') await redis.quit();
    } finally {
      redis.disconnect();
    }
  }
}

main().catch(() => {
  // Client errors can include credentials. Keep connection details out of logs.
  console.error('Cache function deployment failed. Check cache connection settings, Redis 7+, FUNCTION LOAD permission, and the Lua library.');
  process.exitCode = 1;
});
