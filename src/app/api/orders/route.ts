import { z } from 'zod';
import { prisma } from '@/lib/prisma';
import { handler, ok, parsePaging } from '@/lib/server/api';
import { normalizePhone } from '@/lib/phone';
import { addTag, SYSTEM_TAGS } from '@/lib/bot/conversation-service';
export const runtime = 'nodejs';

export const GET = handler(async ({ req }) => {
  const { page, pageSize, skip, take, q } = parsePaging(req);
  const status = new URL(req.url).searchParams.get('status');
  const where = {
    ...(status && status !== 'ALL' ? { status: status as never } : {}),
    ...(q ? { OR: [{ orderNumber: { contains: q, mode: 'insensitive' as const } }, { phone: { contains: q } }, { customerName: { contains: q, mode: 'insensitive' as const } }] } : {}),
  };
  const [items, total] = await Promise.all([
    prisma.order.findMany({ where, skip, take, orderBy: { placedAt: 'desc' }, include: { items: true, customer: { select: { id: true, name: true, phone: true } } } }),
    prisma.order.count({ where }),
  ]);
  return ok({ items, total, page, pageSize, pages: Math.ceil(total / pageSize) });
});

const schema = z.object({
  phone: z.string().min(6),
  customerName: z.string().optional(),
  address: z.string().optional(),
  city: z.string().optional(),
  paymentMethod: z.enum(['COD', 'BKASH', 'NAGAD', 'CARD', 'BANK', 'OTHER']).default('COD'),
  deliveryFee: z.number().min(0).default(0),
  discount: z.number().min(0).default(0),
  notes: z.string().optional(),
  items: z.array(z.object({ productId: z.string().optional(), name: z.string(), size: z.string().optional(), color: z.string().optional(), quantity: z.number().int().min(1).default(1), unitPrice: z.number().min(0) })).min(1),
});

export const POST = handler(async ({ body }) => {
  const parsed = normalizePhone(body.phone);
  if (!parsed.ok) return ok({ error: 'Invalid phone number' }, { status: 422 });
  const customer = await prisma.customer.upsert({
    where: { phone: parsed.phone },
    create: { phone: parsed.phone, name: body.customerName ?? null, source: 'order' },
    update: { name: body.customerName ?? undefined },
  });
  const subtotal = body.items.reduce((s, i) => s + i.unitPrice * i.quantity, 0);
  const total = subtotal + body.deliveryFee - body.discount;
  const orderNumber = `SZ${Date.now().toString().slice(-8)}`;

  const order = await prisma.order.create({
    data: {
      orderNumber, customerId: customer.id, phone: parsed.phone, customerName: body.customerName ?? customer.name,
      address: body.address, city: body.city, paymentMethod: body.paymentMethod,
      subtotal, deliveryFee: body.deliveryFee, discount: body.discount, total, notes: body.notes,
      items: { create: body.items.map((i) => ({ productId: i.productId ?? null, name: i.name, size: i.size, color: i.color, quantity: i.quantity, unitPrice: i.unitPrice, total: i.unitPrice * i.quantity })) },
    },
    include: { items: true },
  });

  const agg = await prisma.order.aggregate({ where: { customerId: customer.id, status: { notIn: ['CANCELLED', 'RETURNED'] } }, _count: true, _sum: { total: true } });
  await prisma.customer.update({ where: { id: customer.id }, data: { totalOrders: agg._count, totalSpent: agg._sum.total ?? 0 } });
  await addTag(customer.id, agg._count > 1 ? SYSTEM_TAGS.REPEAT : SYSTEM_TAGS.ORDERED);
  return ok(order);
}, { schema, roles: ['OWNER', 'ADMIN', 'AGENT'] });
