import { z } from 'zod';

const schema = z.object({
  DATABASE_URL: z.string().min(1),
  APP_URL: z.string().url().default('http://localhost:3000'),
  AUTH_SECRET: z.string().min(32, 'AUTH_SECRET must be at least 32 characters'),
  ENCRYPTION_KEY: z.string().min(32, 'ENCRYPTION_KEY must be at least 32 characters'),
  SINZO_SITE_URL: z.string().url().default('https://sinzooffcial.com'),
  SINZO_API_URL: z.string().optional().default(''),
  // Read-only connection to the SINZO ecommerce Postgres database. Optional:
  // when unset, website-connected audiences are disabled and the CRM keeps
  // working on its own data.
  COMMERCE_DATABASE_URL: z.string().optional().default(''),
  SINZO_API_KEY: z.string().optional().default(''),
  WA_SESSION_DIR: z.string().default('./data/wa-sessions'),
  MEDIA_DIR: z.string().default('./data/media'),
  AI_PROVIDER: z.enum(['none', 'openai', 'anthropic', 'gemini']).default('none'),
  AI_API_KEY: z.string().optional().default(''),
  // Left blank on purpose: each provider resolves its own sensible default
  // (see DEFAULT_MODEL in src/lib/bot/ai.ts). Set this only to override.
  AI_MODEL: z.string().optional().default(''),
  LOG_LEVEL: z.string().default('info'),
  WORKER_CONCURRENCY: z.coerce.number().int().min(1).max(20).default(3),
});

let cached: z.infer<typeof schema> | null = null;

export function env() {
  if (cached) return cached;
  const parsed = schema.safeParse(process.env);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
    throw new Error(`Invalid environment configuration -> ${issues}`);
  }
  cached = parsed.data;
  return cached;
}

/** Server-only guard: never let secrets leak into a client bundle. */
export const isServer = typeof window === 'undefined';
