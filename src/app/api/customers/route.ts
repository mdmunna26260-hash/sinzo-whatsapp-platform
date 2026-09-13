import { z } from 'zod';
import { prisma } from '@/lib/prisma';
import { handler, ok, parsePaging } from '@/lib/server/api';
import { normalizePhone } from '@/lib/phone';
import { addTag } from '@/lib/bot/conversation-service';
import { buildAudienceWhere, type AudienceFilter } from '@/lib/marketing/segments';
export const runtime = 'nodejs';

export const GET = handler(async ({ req }) => {
  const { page, pageSize, skip, take, q } = parsePaging(req);
  const url = new URL(req.url);
  const filter: AudienceFilter = { type: (url.searchParams.get('segment') as AudienceFilter['type']) ?? 'all', tags: url.searchParams.getAll('tag'), search: q };
  const base = buildAudienceWhere(filter, url.searchParams.get('includeOptedOut') !== '1');
  // Optional reachability filter, e.g. ?eligibility=NOT_ON_WHATSAPP
  const elig = url.searchParams.get('eligibility');
  const where = elig && elig !== 'ALL'
    ? { AND: [base, elig === 'OPTED_OUT' ? { optedOut: true } : { waEligibility: elig as never }] }
    : base;
  const [items, total] = await Promise.all([
    prisma.customer.findMany({
      where, skip, take, orderBy: { lastContactAt: 'desc' },
      include: { tags: { include: { tag: true } }, _count: { select: { orders: true, conversations: true } } },
    }),
    prisma.customer.count({ where }),
  ]);
  return ok({ items, total, page, pageSize, pages: Math.ceil(total / pageSize) });
});

const createSchema = z.object({
  name: z.string().min(1).max(120),
  phone: z.string().min(6),
  email: z.string().email().optional().or(z.literal('')),
  city: z.string().optional(),
  tags: z.array(z.string()).optional(),
  notes: z.string().max(2000).optional(),
  marketingConsent: z.boolean().optional(),
});
export const POST = handler(async ({ body }) => {
  const parsed = normalizePhone(body.phone);
  if (!parsed.ok) return ok({ error: `Invalid phone number (${parsed.reason})` }, { status: 422 });
  const customer = await prisma.customer.upsert({
    where: { phone: parsed.phone },
    create: {
      phone: parsed.phone, name: body.name, email: body.email || null, city: body.city || null,
      notes: body.notes || null, source: 'manual', marketingConsent: body.marketingConsent ?? false,
      consentSource: body.marketingConsent ? 'admin-entry' : null,
    },
    update: { name: body.name, email: body.email || null, city: body.city || null, notes: body.notes || null },
  });
  for (const t of body.tags ?? []) await addTag(customer.id, t);
  return ok(customer);
}, { schema: createSchema, roles: ['OWNER', 'ADMIN', 'AGENT'] });
