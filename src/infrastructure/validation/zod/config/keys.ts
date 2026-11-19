import ZodValidator from "../validator.js";
import z from 'zod'

const requiredString = z.string().trim().min(1);

// Check that secrets are nonempty without modifying their values.
const requiredSecret = z.string().refine(
  value => value.trim().length > 0,
  "Must not be blank",
);

const port = z.coerce.number().int().min(1).max(65535);

const httpUrl = z.url({
  protocol: /^https?$/,
})

const configSchema = z.object({
  api: z.object({
    port,
  }),

  worker: z.object({
    healthPort: port.default(3002),
  }),

  mcp: z.object({
    publicUrl: httpUrl,
    resourceHost: requiredString,
    port,
  }),

  redis: z.object({
    host: requiredString,
    port,
  }),

  load_test_parameters: z.object({
    load_testing: z.enum(["true", "false"])
      .default("false")
      .transform(value => value === "true"),

    clientId: requiredString.optional(),
    domain: requiredString.optional(),
    clientSecret: requiredSecret.optional(),
    test_users_passwords: requiredSecret.optional(),
  }).superRefine((settings, ctx) => {
    if (!settings.load_testing) return;

    for (const field of [
      "clientId",
      "domain",
      "clientSecret",
      "test_users_passwords",
    ] as const) {
      if (settings[field] === undefined) {
        ctx.addIssue({
          code: "custom",
          path: [field],
          message: "Required when LOAD_TEST=true",
        });
      }
    }
  }),

  env: z.enum([
    "development",
    "test",
    "production",
  ]).default("development"),

  open_router_key: requiredSecret,

  database: z.object({
    host: requiredString,
    port,
    user: requiredString,
    password: requiredSecret,
    dbName: requiredString,
  }),

  auth0: z.object({
    base_url: httpUrl,
    issuer_base_url: httpUrl,
    audience: requiredString,
    client_id: requiredString,
    client_secret: requiredSecret,
    session_secret: requiredSecret.min(32),

    // CORS expects an origin, without a path or trailing slash.
    frontend_origin: httpUrl.transform(value => new URL(value).origin),
  }),
});

export type KeysConfig = z.infer<typeof configSchema>

export default new ZodValidator(configSchema)
