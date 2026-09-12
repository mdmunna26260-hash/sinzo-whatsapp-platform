import { prisma } from '@/lib/prisma';
import { handler, ok, fail } from '@/lib/server/api';
import { audit } from '@/lib/logger';
export const runtime = 'nodejs';

export const GET = handler(async ({ params }) => {
  const campaign = await prisma.campaign.findUnique({
    where: { id: params.id },
    include: {
      analytics: true, media: true, template: true,
      product: { select: { id: true, name: true, url: true, price: true } },
      createdBy: { select: { name: true } },
      messages: { take: 50, orderBy: { createdAt: 'desc' }, include: { customer: { select: { name: true, phone: true } } } },
    },
  });
  if (!campaign) return fail('Campaign not found', 404);
  return ok(campaign);
});

export const DELETE = handler(async ({ params, user, ip }) => {
  const c = await prisma.campaign.findUnique({ where: { id: params.id } });
  if (!c) return fail('Campaign not found', 404);
  if (c.status === 'RUNNING') return fail('Cancel the campaign before deleting it', 409);
  await prisma.campaign.delete({ where: { id: params.id } });
  await audit({ userId: user.id, action: 'campaign.delete', entity: 'Campaign', entityId: params.id, ip });
  return ok({ deleted: true });
}, { roles: ['OWNER', 'ADMIN'] });
