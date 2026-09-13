import { z } from 'zod';
import { prisma } from '@/lib/prisma';
import { handler, ok, fail } from '@/lib/server/api';
import { countAudience } from '@/lib/marketing/audience';
import type { RuleNode } from '@/lib/marketing/rules';
import { audit } from '@/lib/logger';
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export const GET = handler(async ({ params }) => {
  const item = await prisma.savedAudience.findUnique({ where: { id: params.id } });
  if (!item) return fail('Audience not found', 404);
  const count = await countAudience(item.rules as RuleNode | null);
  return ok({ ...item, lastCount: count });
});

const schema = z.object({
  name: z.string().min(2).max(120).optional(),
  description: z.string().max(500).optional().nullable(),
  rules: z.any().optional(),
});

export const PATCH = handler(
  async ({ params, body, user, ip }) => {
    const item = await prisma.savedAudience.findUnique({ where: { id: params.id } });
    if (!item) return fail('Audience not found', 404);
    if (item.isSystem) return fail('System audiences cannot be edited', 403);

    const rules = (body.rules ?? item.rules) as RuleNode | null;
    const updated = await prisma.savedAudience.update({
      where: { id: params.id },
      data: {
        ...(body.name ? { name: body.name } : {}),
        ...(body.description !== undefined ? { description: body.description } : {}),
        ...(body.rules !== undefined ? { rules: body.rules as object } : {}),
        lastCount: await countAudience(rules),
        lastCountAt: new Date(),
      },
    });
    await audit({ userId: user.id, action: 'audience.update', entity: 'SavedAudience', entityId: params.id, meta: { name: updated.name }, ip });
    return ok(updated);
  },
  { schema, roles: ['OWNER', 'ADMIN'] },
);

export const DELETE = handler(
  async ({ params, user, ip }) => {
    const item = await prisma.savedAudience.findUnique({ where: { id: params.id } });
    if (!item) return fail('Audience not found', 404);
    if (item.isSystem) return fail('System audiences cannot be deleted', 403);
    await prisma.savedAudience.delete({ where: { id: params.id } });
    await audit({ userId: user.id, action: 'audience.delete', entity: 'SavedAudience', entityId: params.id, meta: { name: item.name }, ip });
    return ok({ deleted: true });
  },
  { roles: ['OWNER', 'ADMIN'] },
);
