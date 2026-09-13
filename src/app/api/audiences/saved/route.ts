import { z } from 'zod';
import { prisma } from '@/lib/prisma';
import { handler, ok, fail } from '@/lib/server/api';
import { countAudience } from '@/lib/marketing/audience';
import { describeRules, type RuleNode } from '@/lib/marketing/rules';
import { audit } from '@/lib/logger';
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * Saved audiences recompute their count on read, so they follow the website
 * data instead of freezing a contact list (spec §6).
 */
export const GET = handler(async ({ req }) => {
  const refresh = new URL(req.url).searchParams.get('refresh') === '1';
  const items = await prisma.savedAudience.findMany({ orderBy: { createdAt: 'desc' } });
  if (!refresh) return ok({ items });

  const withCounts = await Promise.all(
    items.map(async (a) => {
      const count = await countAudience(a.rules as RuleNode | null);
      await prisma.savedAudience.update({ where: { id: a.id }, data: { lastCount: count, lastCountAt: new Date() } });
      return { ...a, lastCount: count, lastCountAt: new Date() };
    }),
  );
  return ok({ items: withCounts });
});

const schema = z.object({
  name: z.string().min(2).max(120),
  description: z.string().max(500).optional().nullable(),
  rules: z.any(),
});

export const POST = handler(
  async ({ body, user, ip }) => {
    const exists = await prisma.savedAudience.findUnique({ where: { name: body.name } });
    if (exists) return fail('An audience with that name already exists', 409);

    const rules = (body.rules ?? null) as RuleNode | null;
    const count = await countAudience(rules);
    const created = await prisma.savedAudience.create({
      data: {
        name: body.name,
        description: body.description ?? describeRules(rules),
        rules: (body.rules ?? {}) as object,
        lastCount: count,
        lastCountAt: new Date(),
        createdById: user.id,
      },
    });
    await audit({ userId: user.id, action: 'audience.create', entity: 'SavedAudience', entityId: created.id, meta: { name: body.name, count }, ip });
    return ok(created, { status: 201 });
  },
  { schema, roles: ['OWNER', 'ADMIN', 'AGENT'] },
);
