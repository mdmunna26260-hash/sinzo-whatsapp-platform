import { z } from 'zod';
import { prisma } from '@/lib/prisma';
import { handler, ok, fail } from '@/lib/server/api';
import { addTag, removeTag, optOutCustomer, optInCustomer } from '@/lib/bot/conversation-service';
import { audit } from '@/lib/logger';
export const runtime = 'nodejs';

export const GET = handler(async ({ params }) => {
  const customer = await prisma.customer.findUnique({
    where: { id: params.id },
    include: {
      tags: { include: { tag: true } },
      orders: { orderBy: { placedAt: 'desc' }, take: 20, include: { items: true } },
      interests: { include: { product: { select: { id: true, name: true, url: true } } }, orderBy: { lastSeenAt: 'desc' }, take: 10 },
      conversations: { orderBy: { lastMessageAt: 'desc' }, take: 5 },
      campaignMsgs: { orderBy: { createdAt: 'desc' }, take: 10, include: { campaign: { select: { id: true, name: true } } } },
      optOutEvents: { orderBy: { createdAt: 'desc' }, take: 5 },
    },
  });
  if (!customer) return fail('Customer not found', 404);
  return ok(customer);
});

const patchSchema = z.object({
  name: z.string().max(120).optional(),
  email: z.string().email().or(z.literal('')).optional(),
  city: z.string().optional(),
  notes: z.string().max(4000).optional(),
  status: z.enum(['ACTIVE', 'BLOCKED', 'ARCHIVED']).optional(),
  addTags: z.array(z.string()).optional(),
  removeTags: z.array(z.string()).optional(),
  optedOut: z.boolean().optional(),
});
export const PATCH = handler(async ({ params, body, user, ip }) => {
  const { addTags, removeTags, optedOut, ...data } = body;
  const clean = Object.fromEntries(Object.entries(data).filter(([, v]) => v !== undefined));
  if (Object.keys(clean).length) await prisma.customer.update({ where: { id: params.id }, data: clean });
  for (const t of addTags ?? []) await addTag(params.id, t);
  for (const t of removeTags ?? []) await removeTag(params.id, t);
  if (optedOut === true) await optOutCustomer(params.id, { source: 'admin' });
  if (optedOut === false) await optInCustomer(params.id, 'admin');
  await audit({ userId: user.id, action: 'customer.update', entity: 'Customer', entityId: params.id, ip });
  return ok(await prisma.customer.findUnique({ where: { id: params.id }, include: { tags: { include: { tag: true } } } }));
}, { schema: patchSchema, roles: ['OWNER', 'ADMIN', 'AGENT'] });

export const DELETE = handler(async ({ params, user, ip }) => {
  await prisma.customer.delete({ where: { id: params.id } });
  await audit({ userId: user.id, action: 'customer.delete', entity: 'Customer', entityId: params.id, ip });
  return ok({ deleted: true });
}, { roles: ['OWNER', 'ADMIN'] });
