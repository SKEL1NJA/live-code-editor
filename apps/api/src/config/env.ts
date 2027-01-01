import { config as loadDotenv } from "dotenv";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";

const currentDir = path.dirname(fileURLToPath(import.meta.url));
if (process.env.NODE_ENV !== "test") {
  loadDotenv({ path: path.resolve(currentDir, "../../../../.env") });
}

const EnvSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  HOST: z.string().min(1).default("0.0.0.0"),
  DATABASE_URL: z.string().min(1),
  SESSION_TTL_DAYS: z.coerce.number().int().min(1).max(90).default(7),
  CORS_ORIGIN: z.string().min(1).default("http://localhost:5173"),
  SANDBOX_IMAGE: z.string().min(1).default("live-code-editor-sandbox:latest"),
  EXECUTION_TIMEOUT_MS: z.coerce.number().int().min(500).max(30000).default(5000),
  GEMINI_API_KEY: z.string().trim().optional(),
  GEMINI_MODEL: z.string().trim().min(1).default("gemini-flash-lite-latest"),
  REVIEW_TIMEOUT_MS: z.coerce.number().int().min(1000).max(120000).default(45000),
}).superRefine((data, ctx) => {
  if (data.NODE_ENV !== "production") {
    return;
  }

  let parsed: URL;
  try {
    parsed = new URL(data.DATABASE_URL);
  } catch {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["DATABASE_URL"],
      message: "DATABASE_URL must be a valid URL in production",
    });
    return;
  }

  const password = decodeURIComponent(parsed.password);
  const lower = password.toLowerCase();
  if (
    !password ||
    lower === "postgres" ||
    lower === "password" ||
    lower.includes("change_me")
  ) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["DATABASE_URL"],
      message:
        "DATABASE_URL must not use weak default or placeholder passwords in production",
    });
  }
});

export type Env = z.infer<typeof EnvSchema>;

export function loadEnv(source: NodeJS.ProcessEnv = process.env): Env {
  const parsed = EnvSchema.safeParse(source);
  if (!parsed.success) {
    const details = parsed.error.issues
      .map((issue) => `${issue.path.join(".")}: ${issue.message}`)
      .join("; ");
    throw new Error(`Invalid environment configuration: ${details}`);
  }
  return parsed.data;
}
