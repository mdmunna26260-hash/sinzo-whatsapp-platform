import { z } from 'zod';
import { handler, ok } from '@/lib/server/api';
import { previewAudience } from '@/lib/marketing/audience';
import type { RuleNode } from '@/lib/marketing/rules';
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// The rule tree is recursive, so it is validated structurally rather than by
// enumerating every shape; compileRules ignores anything it does not recognise.
const schema = z.object({
  rules: z.any().nullable().optional(),
  sampleSize: z.number().int().min(0).max(100).optional(),
});

/**
 * Preview only — this endpoint never enqueues or sends anything (spec §5).
 * The admin must explicitly create the campaign afterwards.
 */
export const POST = handler(
  async ({ body }) => ok(await previewAudience((body.rules ?? null) as RuleNode | null, body.sampleSize ?? 25)),
  { schema, rateLimit: { limit: 60, windowMs: 60_000 } },
);
