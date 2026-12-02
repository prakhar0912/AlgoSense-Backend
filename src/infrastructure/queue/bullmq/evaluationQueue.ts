import { BullMqQueue } from "./queue.js"
import keys from '../../../config/database-keys.js'

export const evaluationQueue = new BullMqQueue<string>('submission-evaluation-queue', {
  connection: {
    host: keys.redis.host,
    port: keys.redis.port
  },
  defaultJobOptions: {
    attempts: 5,
    backoff: {
      type: 'exponential',
      delay: 5_000,
    },
    removeOnComplete: {
      age: 24 * 60 * 60,
      count: 10_000
    },
    removeOnFail: {
      age: 7 * 24 * 60 * 60,
      count: 10_000,
    }
  }
})
