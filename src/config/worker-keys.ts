import dotenv from 'dotenv';
import { type WorkerKeys, workerKeysValidator } from '../infrastructure/validation/zod/config/worker-keys.js';
import type { IValidatorResult } from '../interfaces/validator.js';
import { ValidationError, InternalServerError } from '../errors/index.js';

dotenv.config();

let result: IValidatorResult<WorkerKeys>

try {
  result = workerKeysValidator.validate({
    worker: {
      healthPort: process.env.WORKER_HEALTH_PORT as unknown as number,
    },
    env: process.env.NODE_ENV as "development" | "production" | "test",
    open_router_key: process.env.OPEN_ROUTER_KEY as unknown as string,
    load_testing_mode: process.env.LOAD_TEST as unknown as boolean,
  });
}
catch (e) {
  throw new InternalServerError("Failed to validate Worker Environment Keys", e)
}

if (!result.success || !result.data) {
  throw new ValidationError('Invalid Worker Keys in Environment files', result.errors)
}

const workerKeys = result.data;

export default workerKeys 
