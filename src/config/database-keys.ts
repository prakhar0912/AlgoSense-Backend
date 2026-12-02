import dotenv from 'dotenv';
import { type DatabaseKeys, databaseKeysValidator } from '../infrastructure/validation/zod/config/database-keys.js';
import type { IValidatorResult } from '../interfaces/validator.js';
import { ValidationError, InternalServerError } from '../errors/index.js';

dotenv.config();

let result: IValidatorResult<DatabaseKeys>

try {
  result = databaseKeysValidator.validate({
    redis: {
      host: process.env.REDIS_HOST as string,
      port: process.env.REDIS_PORT as unknown as number,
    },

    env: process.env.NODE_ENV as "development" | "production" | "test",
    database: {
      host: process.env.PGHOST as string,
      port: process.env.PGPORT as unknown as number,
      user: process.env.PGUSER as string,
      password: process.env.PGPASSWORD as string,
      dbName: process.env.PGDATABASE as string,
    },
  });

}
catch (e) {
  throw new InternalServerError("Failed to validate Application Environment Keys", e)
}

if (!result.success || !result.data) {
  throw new ValidationError('Invalid Application Keys in Environment files', result.errors)
}

const databaseKeys = result.data;

export default databaseKeys 
