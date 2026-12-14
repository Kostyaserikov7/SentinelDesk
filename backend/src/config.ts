import { z } from "zod";

const configSchema = z.object({
  DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }),
  PUBLIC_ORIGIN: z.url({ protocol: /^https$/ }).refine((value) => new URL(value).origin === value),
  SESSION_SECRET: z.string().min(48),
  TOTP_KEY: z.string().regex(/^[a-f0-9]{64}$/i),
  TOTP_KEYS: z.string().default("{}"),
  TOTP_ACTIVE_KID: z.string().regex(/^[A-Za-z0-9_-]{1,32}$/).default("derived"),
  TOTP_READ_LEGACY: z.enum(["true", "false"]).default("false"),
  APP_HOST: z.string().default("127.0.0.1"),
  APP_PORT: z.coerce.number().int().min(1).max(65535).default(3080),
  APP_PROXY_IP: z.ipv4().default("127.0.0.1"),
  DEMO_MODE: z.enum(["true", "false"]).default("false"),
});

export function readConfig(environment = process.env) {
  const parsed = configSchema.safeParse(environment);
  if (!parsed.success) {
    const fields = parsed.error.issues.map((issue) => issue.path.join("."));
    throw new Error("Проверьте параметры окружения: " + fields.join(", "));
  }
  const config = parsed.data;
  const database = new URL(config.DATABASE_URL).pathname.slice(1);
  if (config.DEMO_MODE === "true" && database !== "sentineldesk_demo" && database !== "sentineldesk_test") {
    throw new Error("DEMO_MODE требует отдельную БД sentineldesk_demo или sentineldesk_test.");
  }
  return config;
}

export type Config = ReturnType<typeof readConfig>;
