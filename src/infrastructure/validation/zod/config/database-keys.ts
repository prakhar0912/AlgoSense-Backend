import ZodValidator from "../validator.js";
import z from 'zod'

const requiredString = z.string().trim().min(1);

// Check that secrets are nonempty without modifying their values.
const requiredSecret = z.string().refine(
  value => value.trim().length > 0,
  "Must not be blank",
);

const port = z.coerce.number().int().min(1).max(65535);

const databaseKeysSchema = z.object({
  redis: z.object({
    host: requiredString,
    port,
  }),

  env: z.enum([
    "development",
    "test",
    "production",
  ]).default("development"),

  database: z.object({
    host: requiredString,
    port,
    user: requiredString,
    password: requiredSecret,
    dbName: requiredString,
  }),
});

export type DatabaseKeys = z.infer<typeof databaseKeysSchema>

export const databaseKeysValidator = new ZodValidator(databaseKeysSchema)
