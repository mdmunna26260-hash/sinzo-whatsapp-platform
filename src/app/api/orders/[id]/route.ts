import { z } from 'zod';
import { prisma } from '@/lib/prisma';
import { handler, ok, fail } from '@/lib/server/api';
import { audit } from '@/lib/logger';
export const runtime = 'nodejs';

export const GET = handler(async ({ params }) => {
  const order = await prisma.order.findFirst({
    where: { OR: [{ id: params.id }, { orderNumber: params.id }] },
    include: { items: true, customer: { select: { id: true, name: true, phone: true } } },
  });
  if (!order) return fail('Order not found', 404);
  return ok(order);
});

const schema = z.object({
  status: z.enum(['PENDING', 'CONFIRMED', 'PROCESSING', 'SHIPPED', 'DELIVERED', 'CANCELLED', 'RETURNED']).optional(),
  trackingCode: z.string().optional().nullable(),
  trackingUrl: z.string().optional().nullable(),
  courier: z.string().optional().nullable(),
  paymentStatus: z.string().optional(),
});
export const PATCH = handler(async ({ params, body, user, ip }) => {
  const order = await prisma.order.update({ where: { id: params.id }, data: body, include: { items: true } });
  await audit({ userId: user.id, action: 'order.update', entity: 'Order', entityId: order.id, meta: body, ip });
  return ok(order);
}, { schema, roles: ['OWNER', 'ADMIN', 'AGENT'] });
