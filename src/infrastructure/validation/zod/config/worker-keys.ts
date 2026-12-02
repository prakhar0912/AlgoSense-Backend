import ZodValidator from "../validator.js";
import z from 'zod'

// Check that secrets are nonempty without modifying their values.
const requiredSecret = z.string().refine(
  value => value.trim().length > 0,
  "Must not be blank",
);

const port = z.coerce.number().int().min(1).max(65535);


const workerKeysSchema = z.object({
  worker: z.object({
    healthPort: port.default(3002),
  }),

  env: z.enum([
    "development",
    "test",
    "production",
  ]).default("development"),

  open_router_key: requiredSecret,
  load_testing_mode: z.enum(["true", "false"])
    .default("false")
    .transform(value => value === "true"),

});

export type WorkerKeys = z.infer<typeof workerKeysSchema>

export const workerKeysValidator = new ZodValidator(workerKeysSchema)
