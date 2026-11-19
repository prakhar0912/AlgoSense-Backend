import dotenv from 'dotenv';
import configValidator from '../infrastructure/validation/zod/config/keys.js';
import type { KeysConfig } from '../infrastructure/validation/zod/config/keys.js';
import type { IValidatorResult } from '../interfaces/validator.js';
import ValidationError from '../errors/validationError.js';
import InternalServerError from '../errors/internalServerError.js';

dotenv.config();

let result: IValidatorResult<KeysConfig>

try {
  result = configValidator.validate({
    api: {
      port: process.env.API_PORT as unknown as number,
    },

    worker: {
      healthPort: process.env.WORKER_HEALTH_PORT as unknown as number,
    },

    mcp: {
      publicUrl: process.env.MCP_PUBLIC_URL as string,
      resourceHost: process.env.MCP_RESOURCE_HOST as string,
      port: process.env.MCP_PORT as unknown as number,
    },

    redis: {
      host: process.env.REDIS_HOST as string,
      port: process.env.REDIS_PORT as unknown as number,
    },

    load_test_parameters: {
      load_testing: process.env.LOAD_TEST as unknown as boolean,
      clientId: process.env.CLIENTID,
      domain: process.env.DOMAIN,
      clientSecret: process.env.CLIENTSECRET,
      test_users_passwords: process.env.TEST_USERS_PASSWORD,
    },

    env: process.env.NODE_ENV as "development" | "production" | "test",
    open_router_key: process.env.OPEN_ROUTER_KEY as unknown as string,

    database: {
      host: process.env.PGHOST as string,
      port: process.env.PGPORT as unknown as number,
      user: process.env.PGUSER as string,
      password: process.env.PGPASSWORD as string,
      dbName: process.env.PGDATABASE as string,
    },

    auth0: {
      base_url: process.env.API_PUBLIC_URL as string,
      issuer_base_url: process.env.ISSUER_BASE_URL as string,
      audience: process.env.AUDIENCE as string,
      client_id: process.env.CLIENT_ID as string,
      client_secret: process.env.CLIENT_SECRET as string,
      session_secret: process.env.SESSION_SECRET as string,
      frontend_origin: process.env.FRONTEND_ORIGIN as string,
    },
  });

}
catch (e) {
  throw new InternalServerError("Failed to validate Application Environment Keys", e)
}

if (!result.success || !result.data) {
  throw new ValidationError('Invalid Application Keys in Environment files', result.errors)
}

const configExports = result.data;

export default configExports
